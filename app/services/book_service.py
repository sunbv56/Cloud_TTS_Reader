"""Book segmentation, persistence and migration services."""
import os
import json
import time
import asyncio
import hashlib
import tempfile
import logging
from contextlib import asynccontextmanager
from typing import List, Optional, Tuple
from fastapi.responses import JSONResponse

from app.core.database import db_admin, storage, firestore
from app.core.config import (
    SEGMENT_CHAPTER_SIZE,
    SEGMENT_FORMAT_VERSION,
)
from app.parsers.base import detect_text_encoding
from app.parsers import (
    MissingSegmentError,
    UNTITLED_CHAPTER,
    parse_chapters_from_file,
    parse_chapters_from_text,
    split_text_into_chunks,
    partition_chapters,
    build_chapters_summary,
    segment_blob_path,
    toc_blob_path,
    _should_segment_book,
    _build_segment_data,
    reconstruct_text_from_segments,
    write_canonical_text,
    parse_chapter_at_index,
)
from app.services.cache_service import (
    _run_blocking,
    _run_storage,
    _run_firestore,
    _invalidate_legacy_source_cache,
    _book_rewrite_semaphore,
    book_lock,
)

logger = logging.getLogger("cloud_tts_reader.book_service")

_active_migrations = set()
APPLIED_APPENDS_LIMIT = 20


class BookEditError(Exception):
    def __init__(self, message: str, status_code: int):
        super().__init__(message)
        self.status_code = status_code


def _is_stale_migration(started_at) -> bool:
    """Consider migrations older than 5 minutes, or without a start time, stale."""
    if started_at is None:
        return True
    return time.time() - started_at.timestamp() > 300


def _story_ref(user_id: str, story_id: str):
    return db_admin.collection("users").document(user_id).collection("stories").document(story_id)


@asynccontextmanager
async def _temp_text_file():
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".txt")
    tmp.close()
    try:
        yield tmp.name
    finally:
        if os.path.exists(tmp.name):
            try:
                os.remove(tmp.name)
            except OSError:
                pass


def _image_asset_path(user_id: str, story_id: str, image_id: str) -> str:
    """Generate image asset blob path."""
    return f"users/{user_id}/images/{story_id}/{image_id}"


def _image_manifest_path(user_id: str, story_id: str) -> str:
    """Generate image manifest blob path."""
    return f"users/{user_id}/stories/{story_id}/images_manifest.json"


def convert_firestore_data(data: dict) -> dict:
    """Convert Firestore timestamps to ISO strings or int for JSON serialization."""
    if not isinstance(data, dict):
        return data
    converted = {}
    for k, v in data.items():
        if hasattr(v, "isoformat"):
            converted[k] = v.isoformat()
        elif hasattr(v, "timestamp"):
            converted[k] = int(v.timestamp() * 1000)
        elif isinstance(v, dict):
            converted[k] = convert_firestore_data(v)
        elif isinstance(v, list):
            converted[k] = [convert_firestore_data(item) if isinstance(item, dict) else item for item in v]
        else:
            converted[k] = v
    return converted


def _upload_json_blob(blob, payload: list):
    """Serialize and upload JSON to storage without keeping large strings in memory."""
    serialized = json.dumps(payload, ensure_ascii=False)
    blob.upload_from_string(serialized, content_type="application/json; charset=utf-8")


def write_toc_cache(user_id: str, story_id: str, chapters: List[dict], counts: List[int]) -> None:
    """Rewrite toc.json after a chapter edit; /toc serves this file before metadata."""
    titles = [chap.get("title") or f"Chương {idx + 1}" for idx, chap in enumerate(chapters)]
    blob = storage.bucket().blob(toc_blob_path(user_id, story_id))
    _upload_json_blob(blob, {"titles": titles, "counts": list(counts)})


async def _read_story_meta(user_id: str, book_id: str, request_id: Optional[str] = None) -> dict:
    doc = await _run_firestore("read_story_metadata", _story_ref(user_id, book_id).get, request_id=request_id)
    return (doc.to_dict() or {}) if doc.exists else {}


async def _patch_story(
    user_id: str, book_id: str, fields: dict, request_id: Optional[str] = None,
    record_applied: Optional[str] = None,
) -> None:
    """Merge fields into an existing story doc; a book without one must not gain one from a failed write.
    `record_applied` adds an append id to the bounded list of appends that already reached the master."""
    ref = _story_ref(user_id, book_id)
    doc = await _run_firestore("read_story_for_patch", ref.get, request_id=request_id)
    if not doc.exists:
        return
    data = dict(fields)
    if record_applied:
        done = [item for item in (doc.to_dict() or {}).get("appliedAppends") or [] if item != record_applied]
        data["appliedAppends"] = (done + [record_applied])[-APPLIED_APPENDS_LIMIT:]
    if data:
        await _run_firestore("patch_story", ref.set, data, merge=True, request_id=request_id)


async def _set_dirty(
    user_id: str, book_id: str, op: str, total: Optional[int] = None,
    digest: Optional[str] = None, append_id: Optional[str] = None, request_id: Optional[str] = None,
) -> None:
    """Mark the book unfinished before its master moves; a failed write leaves this for the next mutation to repair."""
    await _patch_story(
        user_id, book_id,
        {"dirtyOp": op, "dirtyTotal": total, "dirtyDigest": digest, "dirtyAppendId": append_id},
        request_id,
    )


async def _clear_dirty(
    user_id: str, book_id: str, request_id: Optional[str] = None, record_applied: Optional[str] = None,
) -> None:
    await _patch_story(
        user_id, book_id,
        {"dirtyOp": None, "dirtyTotal": None, "dirtyDigest": None, "dirtyAppendId": None},
        request_id, record_applied=record_applied,
    )


async def _settle_pending_append(
    user_id: str, book_id: str, meta: dict, chapter_count: int, request_id: Optional[str] = None,
) -> None:
    """A pending append whose chapters already reached the master is done; record it before the marker is replaced."""
    pending_id = meta.get("dirtyAppendId")
    if meta.get("dirtyOp") == "append" and pending_id and meta.get("dirtyTotal") == chapter_count:
        await _patch_story(user_id, book_id, {}, request_id, record_applied=pending_id)


def _upload_master(blob, file_path: str, user_id: str, filename: str) -> None:
    try:
        blob.upload_from_filename(file_path)
    finally:
        # The master may have landed even though the call raised, so the cached copy is stale either way.
        _invalidate_legacy_source_cache(user_id, filename)


def _build_and_upload_segment(blob, chapters: List[dict]) -> List[int]:
    data, counts = _build_segment_data(chapters)
    _upload_json_blob(blob, data)
    return counts


async def persist_book_segments(
    user_id: str,
    story_id: str,
    title: str,
    chapters: List[dict],
    request_id: Optional[str] = None,
    extra_metadata: Optional[dict] = None,
) -> Tuple[int, List[int], int]:
    """Store chapters as 50-chapter segments; `title` is only used if the story has none yet."""
    bucket = storage.bucket()
    segments = partition_chapters(chapters)
    chapter_counts = []
    for i, seg_chapters in enumerate(segments):
        seg_blob = bucket.blob(segment_blob_path(user_id, story_id, i, SEGMENT_FORMAT_VERSION))
        chapter_counts.extend(await _run_storage(
            f"upload_segment_{i}", _build_and_upload_segment, seg_blob, seg_chapters, request_id=request_id
        ))

    story_metadata = {
        "id": story_id,
        "totalChapters": len(chapters),
        "isSegmented": True,
        "segmentFormatVersion": SEGMENT_FORMAT_VERSION,
        "segmentSize": SEGMENT_CHAPTER_SIZE,
        "segmentsCount": len(segments),
        "chapterCounts": chapter_counts,
        "updatedAt": firestore.SERVER_TIMESTAMP,
        **(extra_metadata or {}),
    }
    story_ref = _story_ref(user_id, story_id)
    doc = await _run_firestore("read_story_title", story_ref.get, request_id=request_id)
    if not doc.exists or not (doc.to_dict() or {}).get("title"):
        story_metadata["title"] = title
    await _run_firestore(
        "save_story_metadata",
        story_ref.set,
        story_metadata,
        merge=True,
        request_id=request_id
    )
    return len(chapters), chapter_counts, len(segments)


async def _rewrite_book(
    user_id: str,
    book_id: str,
    filename: str,
    blob,
    tmp_path: str,
    chapters: List[dict],
    request_id: Optional[str] = None,
    on_progress=None,
    pending: tuple = ("rewrite", None, None, None),
    record_applied: Optional[str] = None,
) -> Tuple[List[int], int]:
    """Replace master file, segments, metadata and TOC; returns (chapter counts, segments count)."""
    await _set_dirty(user_id, book_id, *pending, request_id=request_id)
    await _run_blocking("write_canonical_text", write_canonical_text, tmp_path, chapters, request_id=request_id)
    _report_progress(on_progress, 32, "Đang tải tệp gốc đã nối lên cloud...")
    await _run_storage(
        "storage.upload_master", _upload_master, blob, tmp_path, user_id, filename, request_id=request_id
    )
    if _should_segment_book(len(chapters)):
        _report_progress(on_progress, 40, "Đang lưu các phân đoạn truyện...")
        _, chapter_counts, segments_count = await persist_book_segments(
            user_id, book_id, filename.replace(".txt", ""), chapters, request_id=request_id
        )
    else:
        chapters_summary = await _run_blocking(
            "build_chapters_summary", build_chapters_summary, chapters, request_id=request_id
        )
        await _run_firestore(
            "save_unsegmented_metadata",
            _story_ref(user_id, book_id).set,
            {
                "totalChapters": len(chapters),
                "chaptersSummary": chapters_summary,
                "isSegmented": False,
                "updatedAt": firestore.SERVER_TIMESTAMP,
            },
            merge=True,
            request_id=request_id,
        )
        chapter_counts = [item["count"] for item in chapters_summary]
        segments_count = 0
    _report_progress(on_progress, 52, "Đang cập nhật mục lục...")
    await _run_storage(
        "storage.upload_toc", write_toc_cache, user_id, book_id, chapters, chapter_counts, request_id=request_id
    )
    await _clear_dirty(user_id, book_id, request_id, record_applied=record_applied)
    return chapter_counts, segments_count


def _fetch_book_source(user_id: str, book_id: Optional[str], blob, target_path: str) -> bool:
    """Download the master file, or rebuild it from segments when it is gone."""
    if blob.exists():
        blob.download_to_filename(target_path)
        return True
    if not book_id:
        return False
    doc = _story_ref(user_id, book_id).get()
    meta = (doc.to_dict() or {}) if doc.exists else {}
    if not meta.get("isSegmented") or not meta.get("segmentsCount"):
        return False
    text = reconstruct_text_from_segments(
        user_id, book_id, meta["segmentsCount"], int(meta.get("segmentFormatVersion") or 0)
    )
    if not text:
        return False
    with open(target_path, "w", encoding="utf-8") as target:
        target.write(text)
    return True


async def _download_book_source(user_id, book_id, filename, tmp_path, request_id):
    blob = storage.bucket().blob(f"users/{user_id}/files/{filename}")
    try:
        found = await _run_storage(
            "storage.fetch_book_source", _fetch_book_source, user_id, book_id, blob, tmp_path, request_id=request_id
        )
    except MissingSegmentError:
        raise BookEditError("Book segments are incomplete", 409)
    if not found:
        raise BookEditError("File not found", 404)
    return blob


@asynccontextmanager
async def _edit_book(user_id: str, book_id: str, filename: str, request_id: Optional[str]):
    async with book_lock(user_id, book_id), _book_rewrite_semaphore, _temp_text_file() as tmp_path:
        blob = await _download_book_source(user_id, book_id, filename, tmp_path, request_id)
        chapters = await _run_blocking(
            "parse_existing_book", parse_chapters_from_file, tmp_path, request_id=request_id
        )
        # Positions are only meaningful against a book whose master, segments and TOC agree.
        meta = await _read_story_meta(user_id, book_id, request_id)
        if meta.get("dirtyOp"):
            await _settle_pending_append(user_id, book_id, meta, len(chapters), request_id)
            await _rewrite_book(user_id, book_id, filename, blob, tmp_path, chapters, request_id)
        yield blob, tmp_path, chapters


async def read_book_chapter(
    user_id: str, book_id: Optional[str], filename: str, chapter_index: int, request_id: Optional[str] = None
) -> dict:
    async with _temp_text_file() as tmp_path:
        await _download_book_source(user_id, book_id, filename, tmp_path, request_id)
        chapter = await _run_blocking(
            "parse_chapter", parse_chapter_at_index, tmp_path, chapter_index, request_id=request_id
        )
    if chapter is None:
        raise BookEditError("Chapter index out of range", 400)
    return {"content": chapter["content"]}


async def _read_segment_layout(
    user_id: str, book_id: str, request_id: Optional[str] = None
) -> Optional[Tuple[List[str], List[int]]]:
    """(titles, counts) of a v2-segmented story, or None unless metadata and toc.json agree and no write is pending."""
    meta = await _read_story_meta(user_id, book_id, request_id)
    counts = meta.get("chapterCounts")
    if (
        meta.get("dirtyOp")
        or not meta.get("isSegmented")
        or meta.get("segmentFormatVersion") != SEGMENT_FORMAT_VERSION
        or meta.get("segmentSize") != SEGMENT_CHAPTER_SIZE
        or not isinstance(counts, list)
        or not counts
        or meta.get("totalChapters") != len(counts)
    ):
        return None
    toc_blob = storage.bucket().blob(toc_blob_path(user_id, book_id))
    try:
        toc = json.loads(await _run_storage("storage.download_toc", toc_blob.download_as_text, request_id=request_id))
        titles = toc["titles"]
        if toc["counts"] != counts or len(titles) != len(counts):
            return None
    except Exception:
        return None
    return titles, counts


async def _try_update_segment(
    user_id: str, book_id: str, filename: str, blob, tmp_path: str,
    chapters: List[dict], chapter_index: int, request_id: Optional[str] = None,
) -> bool:
    """Save one edited chapter by rewriting only its segment; False means nothing was written."""
    layout = await _read_segment_layout(user_id, book_id, request_id)
    if layout is None:
        return False
    old_titles, old_counts = layout
    segment_index = chapter_index // SEGMENT_CHAPTER_SIZE
    start = segment_index * SEGMENT_CHAPTER_SIZE
    segment, segment_counts = await _run_blocking(
        "build_segment", _build_segment_data, chapters[start:start + SEGMENT_CHAPTER_SIZE], request_id=request_id
    )
    titles = [chapter["title"] for chapter in chapters]
    counts = old_counts[:start] + segment_counts + old_counts[start + SEGMENT_CHAPTER_SIZE:]

    def others(values):
        return values[:chapter_index] + values[chapter_index + 1:]

    if len(titles) != len(old_titles) or others(titles) != others(old_titles) or others(counts) != others(old_counts):
        return False

    await _set_dirty(user_id, book_id, "edit", request_id=request_id)
    await _run_blocking("write_canonical_text", write_canonical_text, tmp_path, chapters, request_id=request_id)
    await _run_storage(
        "storage.upload_master", _upload_master, blob, tmp_path, user_id, filename, request_id=request_id
    )
    segment_blob = storage.bucket().blob(
        segment_blob_path(user_id, book_id, segment_index, SEGMENT_FORMAT_VERSION)
    )
    await _run_storage(
        f"upload_segment_{segment_index}", _upload_json_blob, segment_blob, segment, request_id=request_id
    )
    await _run_firestore(
        "save_story_metadata",
        _story_ref(user_id, book_id).set,
        {"chapterCounts": counts, "updatedAt": firestore.SERVER_TIMESTAMP},
        merge=True,
        request_id=request_id,
    )
    await _run_storage(
        "storage.upload_toc", write_toc_cache, user_id, book_id, chapters, counts, request_id=request_id
    )
    await _clear_dirty(user_id, book_id, request_id)
    return True


async def update_book_chapter(
    user_id: str, book_id: str, filename: str, chapter_index: int, new_content: str,
    request_id: Optional[str] = None, expected_total: Optional[int] = None,
) -> dict:
    async with _edit_book(user_id, book_id, filename, request_id) as (blob, tmp_path, chapters):
        if expected_total is not None and expected_total != len(chapters):
            raise BookEditError("The chapter list changed. Reload the book and try again.", 409)
        if not 0 <= chapter_index < len(chapters):
            raise BookEditError("Chapter index out of range", 400)
        # Content with a "===" line becomes several chapters, blank content none.
        replacement = await _run_blocking(
            "parse_edited_chapter", parse_chapters_from_text, new_content, request_id=request_id
        )
        chapters[chapter_index:chapter_index + 1] = replacement
        if len(replacement) != 1 or not await _try_update_segment(
            user_id, book_id, filename, blob, tmp_path, chapters, chapter_index, request_id
        ):
            await _rewrite_book(user_id, book_id, filename, blob, tmp_path, chapters, request_id)

    saved = replacement[0] if replacement else {"title": UNTITLED_CHAPTER, "content": ""}
    sentences = await _run_blocking(
        "split_chapter", split_text_into_chunks, saved["content"], request_id=request_id
    )
    return {"title": saved["title"], "count": len(sentences), "sentences": sentences}


async def delete_book_chapters(
    user_id: str, book_id: str, filename: str, indices: List[int], request_id: Optional[str] = None,
    expected_total: Optional[int] = None,
) -> dict:
    removed = set(indices)
    async with _edit_book(user_id, book_id, filename, request_id) as (blob, tmp_path, chapters):
        # Indices are positions in the list the client saw; a retry after a slow delete must not hit other chapters.
        if expected_total is not None and expected_total != len(chapters):
            raise BookEditError("The chapter list changed. Reload the book and try again.", 409)
        chapters = [chapter for index, chapter in enumerate(chapters) if index not in removed]
        counts, _ = await _rewrite_book(user_id, book_id, filename, blob, tmp_path, chapters, request_id)
    return {
        "title": filename.replace(".txt", ""),
        "chapters": [
            {"title": chapter["title"], "count": count} for chapter, count in zip(chapters, counts)
        ],
    }


async def migrate_legacy_book_to_segments(
    user_id: str,
    story_id: str,
    filename: str,
    request_id: Optional[str] = None
):
    """Migrate an unsegmented legacy story into segment JSON layout."""
    try:
        async with book_lock(user_id, story_id), _book_rewrite_semaphore, _temp_text_file() as tmp_path:
            story_ref = _story_ref(user_id, story_id)
            doc = await _run_firestore("migration.read_story", story_ref.get, request_id=request_id)
            if not doc.exists:
                logger.info("legacy_migration_skipped_deleted_story story_id=%s", story_id)
                return
            try:
                source_blob = storage.bucket().blob(f"users/{user_id}/files/{filename}")
                await _run_storage(
                    "migration.download_master", source_blob.download_to_filename, tmp_path, request_id=request_id
                )
                chapters = await _run_blocking(
                    "migration.parse_master", parse_chapters_from_file, tmp_path, request_id=request_id
                )
                if not chapters:
                    raise ValueError("No readable chapters found")
                await _settle_pending_append(user_id, story_id, doc.to_dict() or {}, len(chapters), request_id)
                await persist_book_segments(
                    user_id, story_id, filename.replace(".txt", ""), chapters,
                    request_id=request_id,
                    extra_metadata={
                        "segmentationState": "ready",
                        "dirtyOp": None, "dirtyTotal": None, "dirtyDigest": None,
                    },
                )
            except Exception:
                logger.exception("legacy_migration_failed story_id=%s", story_id)
                await _run_firestore(
                    "migration.mark_failed", story_ref.set, {"segmentationState": "failed"},
                    merge=True, request_id=request_id,
                )
    except Exception:
        logger.exception("legacy_migration_aborted story_id=%s", story_id)
    finally:
        _active_migrations.discard((user_id, story_id))


def _append_canonical_text(file_path: str, chapters: List[dict]) -> None:
    """Append canonical UTF-8 chapter blocks without reading the existing file into memory."""
    has_content = os.path.exists(file_path) and os.path.getsize(file_path) > 0
    with open(file_path, "a", encoding="utf-8") as target:
        for index, chapter in enumerate(chapters):
            if has_content or index:
                target.write("\n\n===\n\n")
            target.write((chapter.get("content") or "").strip())


def _additions_digest(additions: List[dict]) -> str:
    payload = json.dumps([[item["title"], item["content"]] for item in additions], ensure_ascii=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _master_is_utf8(file_path: str) -> bool:
    """Appending UTF-8 bytes to any other encoding would corrupt the master, so those books are rewritten."""
    try:
        return detect_text_encoding(file_path) in ("utf-8", "utf-8-sig")
    except UnicodeDecodeError:
        return False


def _report_progress(on_progress, percent: int, message: str) -> None:
    if on_progress:
        try:
            on_progress(percent, message)
        except Exception:
            pass


async def _try_append_segmented_chapters(
    user_id: str,
    book_id: str,
    filename: str,
    blob,
    additions: List[dict],
    tmp_path: str,
    request_id: Optional[str] = None,
    on_progress=None,
    append_id: Optional[str] = None,
) -> Optional[dict]:
    """Incrementally append chapters to an already-segmented v2 story using minimal RAM and B2 I/O."""
    layout = await _read_segment_layout(user_id, book_id, request_id)
    if layout is None:
        return None
    existing_titles, existing_counts = layout
    old_total = len(existing_counts)
    bucket = storage.bucket()

    tail_offset = old_total % SEGMENT_CHAPTER_SIZE
    first_seg_index = old_total // SEGMENT_CHAPTER_SIZE
    carry_items = []
    if tail_offset:
        last_seg_blob = bucket.blob(segment_blob_path(user_id, book_id, first_seg_index, SEGMENT_FORMAT_VERSION))
        try:
            last_seg_raw = await _run_storage(
                "storage.download_last_segment", last_seg_blob.download_as_text, request_id=request_id
            )
            carry_items = json.loads(last_seg_raw)
        except Exception:
            return None
        if not isinstance(carry_items, list) or len(carry_items) != tail_offset:
            return None

    _report_progress(on_progress, 24, "Đang tải tệp gốc để nối chương...")
    await _run_storage("storage.download_master", blob.download_to_filename, tmp_path, request_id=request_id)
    if not await _run_blocking("check_master_encoding", _master_is_utf8, tmp_path, request_id=request_id):
        return None
    await _set_dirty(
        user_id, book_id, "append", old_total + len(additions), _additions_digest(additions), append_id,
        request_id=request_id,
    )
    await _run_blocking("append_canonical_text", _append_canonical_text, tmp_path, additions, request_id=request_id)
    _report_progress(on_progress, 32, "Đang tải tệp gốc đã nối lên cloud...")
    await _run_storage(
        "storage.upload_master", _upload_master, blob, tmp_path, user_id, filename, request_id=request_id
    )

    new_items, new_counts = await _run_blocking(
        "build_segment", _build_segment_data, additions, request_id=request_id
    )
    segments_to_upload = list(enumerate(partition_chapters(carry_items + new_items), first_seg_index))
    total_uploads = len(segments_to_upload)
    completed_uploads = 0

    async def _upload_one(idx: int, items: list):
        nonlocal completed_uploads
        seg_blob = bucket.blob(segment_blob_path(user_id, book_id, idx, SEGMENT_FORMAT_VERSION))
        await _run_storage(f"upload_segment_{idx}", _upload_json_blob, seg_blob, items, request_id=request_id)
        completed_uploads += 1
        pct = 35 + int((completed_uploads / max(1, total_uploads)) * 15)
        _report_progress(on_progress, pct, f"Đang lưu phân đoạn {completed_uploads}/{total_uploads}...")

    outcomes = await asyncio.gather(
        *(_upload_one(idx, items) for idx, items in segments_to_upload), return_exceptions=True
    )
    for outcome in outcomes:
        if isinstance(outcome, BaseException):
            raise outcome

    all_counts = existing_counts + new_counts
    all_titles = existing_titles + [item["title"] for item in new_items]
    total_chapters = len(all_counts)
    segments_count = (total_chapters + SEGMENT_CHAPTER_SIZE - 1) // SEGMENT_CHAPTER_SIZE

    _report_progress(on_progress, 52, "Đang cập nhật mục lục và metadata...")
    await _run_firestore(
        "save_story_metadata",
        _story_ref(user_id, book_id).set,
        {
            "totalChapters": total_chapters,
            "isSegmented": True,
            "segmentFormatVersion": SEGMENT_FORMAT_VERSION,
            "segmentSize": SEGMENT_CHAPTER_SIZE,
            "segmentsCount": segments_count,
            "chapterCounts": all_counts,
            "updatedAt": firestore.SERVER_TIMESTAMP,
        },
        merge=True,
        request_id=request_id,
    )
    await _run_storage(
        "storage.upload_toc",
        _upload_json_blob,
        bucket.blob(toc_blob_path(user_id, book_id)),
        {"titles": all_titles, "counts": all_counts},
        request_id=request_id,
    )
    await _clear_dirty(user_id, book_id, request_id, record_applied=append_id)
    return {
        "ok": True,
        "bookId": book_id,
        "totalChapters": total_chapters,
        "appendedChapters": len(additions),
        "isSegmented": True,
        "segmentsCount": segments_count,
        "updatedSegments": total_uploads,
    }


async def append_prepared_chapters(
    user_id: str,
    book_id: str,
    filename: str,
    additions: List[dict],
    request_id: Optional[str] = None,
    on_progress=None,
    append_id: Optional[str] = None,
) -> Tuple[Optional[dict], Optional[JSONResponse]]:
    """Append already-reviewed chapters and refresh storage metadata with minimal memory overhead."""
    blob = storage.bucket().blob(f"users/{user_id}/files/{filename}")
    async with book_lock(user_id, book_id), _temp_text_file() as tmp_path:
        if not await _run_storage("storage.exists_master", blob.exists, request_id=request_id):
            return None, JSONResponse({"error": "File not found"}, status_code=404)
        meta = await _read_story_meta(user_id, book_id, request_id)
        applied = bool(append_id) and append_id in (meta.get("appliedAppends") or [])
        if applied and not meta.get("dirtyOp"):
            return {
                "ok": True,
                "bookId": book_id,
                "totalChapters": meta.get("totalChapters", 0),
                "appendedChapters": 0,
                "duplicate": True,
                "isSegmented": bool(meta.get("isSegmented")),
                "segmentsCount": meta.get("segmentsCount", 0),
            }, None
        if not applied:
            incremental = await _try_append_segmented_chapters(
                user_id, book_id, filename, blob, additions, tmp_path,
                request_id=request_id, on_progress=on_progress, append_id=append_id,
            )
            if incremental is not None:
                return incremental, None

        async with _book_rewrite_semaphore:
            _report_progress(on_progress, 24, "Đang tải tệp gốc để nối chương...")
            await _run_storage("storage.download_master", blob.download_to_filename, tmp_path, request_id=request_id)
            chapters = await _run_blocking(
                "parse_existing_book", parse_chapters_from_file, tmp_path, request_id=request_id
            )
            digest = _additions_digest(additions)
            await _settle_pending_append(user_id, book_id, meta, len(chapters), request_id)
            # A failed attempt that reached the master has already appended these chapters; repair instead of repeating it.
            already_appended = applied or (
                meta.get("dirtyOp") == "append"
                and meta.get("dirtyDigest") == digest
                and meta.get("dirtyTotal") == len(chapters)
            )
            if not already_appended:
                chapters.extend(additions)
            _, segments_count = await _rewrite_book(
                user_id, book_id, filename, blob, tmp_path, chapters,
                request_id=request_id, on_progress=on_progress,
                pending=("append", len(chapters), digest, append_id),
                record_applied=append_id,
            )
        return {
            "ok": True,
            "bookId": book_id,
            "totalChapters": len(chapters),
            "appendedChapters": len(additions),
            "isSegmented": segments_count > 0,
            "segmentsCount": segments_count,
        }, None


_migrate_legacy_story = migrate_legacy_book_to_segments
_append_prepared_chapters = append_prepared_chapters
