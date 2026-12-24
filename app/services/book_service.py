"""Book segmentation, persistence and migration services."""
import os
import json
import time
import asyncio
import hashlib
import functools
import tempfile
import logging
from contextlib import asynccontextmanager
from dataclasses import dataclass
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
    iter_chapters_from_file,
    parse_chapters_from_file,
    parse_chapters_from_text,
    split_text_into_chunks,
    partition_chapters,
    segment_blob_path,
    toc_blob_path,
    _should_segment_book,
    _build_segment_data,
    segment_chapter_text,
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


def write_toc_cache(user_id: str, story_id: str, titles: List[str], counts: List[int]) -> None:
    """Rewrite toc.json after a chapter edit; /toc serves this file before metadata."""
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

    await _save_segment_metadata(
        user_id, story_id, title, len(chapters), chapter_counts, len(segments),
        request_id=request_id, extra_metadata=extra_metadata,
    )
    return len(chapters), chapter_counts, len(segments)


async def _save_segment_metadata(
    user_id: str, story_id: str, title: str, total: int, counts: List[int], segments_count: int,
    request_id: Optional[str] = None, extra_metadata: Optional[dict] = None,
) -> None:
    story_metadata = {
        "id": story_id,
        "totalChapters": total,
        "isSegmented": True,
        "segmentFormatVersion": SEGMENT_FORMAT_VERSION,
        "segmentSize": SEGMENT_CHAPTER_SIZE,
        "segmentsCount": segments_count,
        "chapterCounts": counts,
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


SEGMENT_UPLOAD_CONCURRENCY = 4
CHAPTER_SEPARATOR = "\n\n===\n\n"


@dataclass
class _StagedMaster:
    path: str
    titles: List[str]
    counts: List[int]
    old_total: int


class _BookSession:
    def __init__(self, blob, source: str, target: str):
        self.blob, self.source, self.target = blob, source, target

    def swap(self):
        self.source, self.target = self.target, self.source


def _stage_master(source_path: str, target_path: str, replace: dict, tail_for=None) -> _StagedMaster:
    """Stream the old master into a new one, one chapter at a time; `replace` maps an old index to its replacement."""
    titles: List[str] = []
    counts: List[int] = []
    old_total = 0
    with open(target_path, "w", encoding="utf-8") as target:
        def emit(chapter: dict):
            content = (chapter.get("content") or "").strip()
            if titles:
                target.write(CHAPTER_SEPARATOR)
            target.write(content)
            titles.append(chapter.get("title", ""))
            counts.append(len(split_text_into_chunks(content)))

        for index, chapter in enumerate(iter_chapters_from_file(source_path)):
            old_total = index + 1
            for item in replace.get(index, (chapter,)):
                emit(item)
        for item in (tail_for(old_total) if tail_for else ()):
            emit(item)
    return _StagedMaster(target_path, titles, counts, old_total)


async def _stage_master_async(source_path, target_path, request_id=None, replace=None, tail_for=None) -> _StagedMaster:
    return await _run_blocking(
        "stage_master", _stage_master, source_path, target_path, replace or {}, tail_for, request_id=request_id
    )


def _check_expected_total(expected_total: Optional[int], actual: int) -> None:
    if expected_total is not None and expected_total != actual:
        raise BookEditError("The chapter list changed. Reload the book and try again.", 409)


def _equal_except(old: list, new: list, index: int) -> bool:
    return old[:index] == new[:index] and old[index + 1:] == new[index + 1:]


def _segments_to_write(
    layout: Tuple[List[str], List[int]], titles: List[str], counts: List[int],
    changed_from: int, edit_index: Optional[int],
) -> Tuple[int, bool]:
    """(first segment to rewrite, whether only that one segment changes). Earlier segments are reused only when
    the stored titles and counts match the staged master for every chapter before them."""
    old_titles, old_counts = layout
    if edit_index is not None:
        if (
            len(old_titles) == len(titles)
            and _equal_except(old_titles, titles, edit_index) and _equal_except(old_counts, counts, edit_index)
        ):
            return edit_index // SEGMENT_CHAPTER_SIZE, True
        return 0, False
    segments_count = (len(titles) + SEGMENT_CHAPTER_SIZE - 1) // SEGMENT_CHAPTER_SIZE
    first = min(changed_from // SEGMENT_CHAPTER_SIZE, segments_count)
    upto = first * SEGMENT_CHAPTER_SIZE
    if upto <= min(len(old_titles), len(titles)) and old_titles[:upto] == titles[:upto] and old_counts[:upto] == counts[:upto]:
        return first, False
    return 0, False


def _iter_segment_jobs(staged: _StagedMaster, make_blob, first: int, last: int):
    """Yield (index, upload thunk) for segments first..last-1, reading the staged master once and holding one segment."""
    batch, index, seen = [], 0, 0
    for chapter in iter_chapters_from_file(staged.path):
        seen += 1
        batch.append(chapter)
        if len(batch) == SEGMENT_CHAPTER_SIZE:
            if first <= index < last:
                yield _segment_job(index, batch, staged, make_blob)
            batch, index = [], index + 1
    if batch and first <= index < last:
        yield _segment_job(index, batch, staged, make_blob)
    if seen != len(staged.titles):
        raise RuntimeError("Staged master changed before its segments were written")


def _segment_job(index: int, chapters: List[dict], staged: _StagedMaster, make_blob):
    base = index * SEGMENT_CHAPTER_SIZE
    for offset, chapter in enumerate(chapters):
        chapter["title"] = staged.titles[base + offset]
    expected = staged.counts[base:base + len(chapters)]
    return index, functools.partial(_write_segment_checked, make_blob(index), chapters, expected)


def _write_segment_checked(blob, chapters: List[dict], expected: List[int]) -> None:
    if _build_and_upload_segment(blob, chapters) != expected:
        raise RuntimeError("Staged master changed before its segment was written")


async def _upload_segment_jobs(jobs, request_id: Optional[str] = None, on_done=None) -> int:
    """Run (index, thunk) segment writes SEGMENT_UPLOAD_CONCURRENCY at a time. A failure or cancellation stops new
    jobs, and every started job finishes before this returns or raises."""
    state = {"stop": False, "done": 0}
    pull = asyncio.Lock()

    async def worker():
        while not state["stop"]:
            try:
                async with pull:
                    if state["stop"]:
                        return
                    job = await _run_blocking("segment_job", next, jobs, None, request_id=request_id)
                if job is None:
                    return
                index, thunk = job
                await _run_storage(f"upload_segment_{index}", thunk, request_id=request_id)
            except BaseException:
                state["stop"] = True
                raise
            state["done"] += 1
            if on_done:
                on_done(state["done"])

    tasks = [asyncio.ensure_future(worker()) for _ in range(SEGMENT_UPLOAD_CONCURRENCY)]
    cancelled = False
    try:
        pending = set(tasks)
        while pending:
            try:
                _, pending = await asyncio.wait(pending)
            except asyncio.CancelledError:
                cancelled = True
                state["stop"] = True
    finally:
        close = getattr(jobs, "close", None)
        if close:
            close()
    if cancelled:
        raise asyncio.CancelledError()
    for task in tasks:
        if not task.cancelled() and task.exception() is not None:
            raise task.exception()
    return state["done"]


async def _upload_segments(user_id, book_id, staged: _StagedMaster, first: int, last: int, request_id=None, on_progress=None):
    bucket = storage.bucket()

    def make_blob(index: int):
        return bucket.blob(segment_blob_path(user_id, book_id, index, SEGMENT_FORMAT_VERSION))

    total = last - first

    def progress(done: int):
        _report_progress(on_progress, 40 + int(done / max(1, total) * 12), f"Đang lưu phân đoạn {done}/{total}...")

    await _upload_segment_jobs(_iter_segment_jobs(staged, make_blob, first, last), request_id, progress)


async def _rewrite_book(
    user_id: str,
    book_id: str,
    filename: str,
    blob,
    staged: _StagedMaster,
    request_id: Optional[str] = None,
    *,
    changed_from: int = 0,
    edit_index: Optional[int] = None,
    on_progress=None,
    pending: tuple = ("rewrite", None, None, None),
    record_applied: Optional[str] = None,
) -> Tuple[List[int], int]:
    """Commit a staged master: marker, master, changed segments, metadata and TOC. Returns (chapter counts, segments count)."""
    total = len(staged.titles)
    counts = staged.counts
    titles = [title or f"Chương {index + 1}" for index, title in enumerate(staged.titles)]
    segmented = _should_segment_book(total)
    segments_count = (total + SEGMENT_CHAPTER_SIZE - 1) // SEGMENT_CHAPTER_SIZE if segmented else 0
    first, single = 0, False
    if segmented:
        layout = await _read_segment_layout(user_id, book_id, request_id)
        if layout is not None:
            first, single = _segments_to_write(layout, titles, counts, changed_from, edit_index)

    await _set_dirty(user_id, book_id, *(("edit", None, None, None) if single else pending), request_id=request_id)
    _report_progress(on_progress, 32, "Đang tải tệp gốc đã nối lên cloud...")
    await _run_storage(
        "storage.upload_master", _upload_master, blob, staged.path, user_id, filename, request_id=request_id
    )
    if segmented:
        _report_progress(on_progress, 40, "Đang lưu các phân đoạn truyện...")
        last = first + 1 if single else segments_count
        await _upload_segments(user_id, book_id, staged, first, last, request_id, on_progress)
        if single:
            await _run_firestore(
                "save_story_metadata",
                _story_ref(user_id, book_id).set,
                {"chapterCounts": counts, "updatedAt": firestore.SERVER_TIMESTAMP},
                merge=True,
                request_id=request_id,
            )
        else:
            await _save_segment_metadata(
                user_id, book_id, filename.replace(".txt", ""), total, counts, segments_count, request_id=request_id
            )
    else:
        chapters_summary = [{"title": title, "count": count} for title, count in zip(staged.titles, counts)]
        await _run_firestore(
            "save_unsegmented_metadata",
            _story_ref(user_id, book_id).set,
            {
                "totalChapters": total,
                "chaptersSummary": chapters_summary,
                "isSegmented": False,
                "updatedAt": firestore.SERVER_TIMESTAMP,
            },
            merge=True,
            request_id=request_id,
        )
    _report_progress(on_progress, 52, "Đang cập nhật mục lục...")
    await _run_storage(
        "storage.upload_toc", write_toc_cache, user_id, book_id, titles, counts, request_id=request_id
    )
    await _clear_dirty(user_id, book_id, request_id, record_applied=record_applied)
    return counts, segments_count


def _write_text_from_segments(user_id: str, book_id: str, segments_count: int, format_version: int, target_path: str) -> bool:
    """Stream a master rebuilt from segments to disk one segment at a time; False when there is no chapter."""
    bucket = storage.bucket()
    written = 0
    with open(target_path, "w", encoding="utf-8") as target:
        for index in range(segments_count):
            blob = bucket.blob(segment_blob_path(user_id, book_id, index, format_version))
            if not blob.exists():
                raise MissingSegmentError(f"Segment {index} is missing")
            for chapter in json.loads(blob.download_as_text()):
                if written:
                    target.write(CHAPTER_SEPARATOR)
                target.write(segment_chapter_text(chapter))
                written += 1
    return written > 0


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
    return _write_text_from_segments(
        user_id, book_id, meta["segmentsCount"], int(meta.get("segmentFormatVersion") or 0), target_path
    )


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
    async with book_lock(user_id, book_id), _book_rewrite_semaphore, _temp_text_file() as source, _temp_text_file() as target:
        blob = await _download_book_source(user_id, book_id, filename, source, request_id)
        session = _BookSession(blob, source, target)
        meta = await _read_story_meta(user_id, book_id, request_id)
        if meta.get("dirtyOp"):
            repaired = await _stage_master_async(source, target, request_id)
            await _settle_pending_append(user_id, book_id, meta, repaired.old_total, request_id)
            await _rewrite_book(user_id, book_id, filename, blob, repaired, request_id)
            session.swap()
        yield session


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


async def update_book_chapter(
    user_id: str, book_id: str, filename: str, chapter_index: int, new_content: str,
    request_id: Optional[str] = None, expected_total: Optional[int] = None,
) -> dict:
    async with _edit_book(user_id, book_id, filename, request_id) as session:
        # Content with a "===" line becomes several chapters, blank content none.
        replacement = await _run_blocking(
            "parse_edited_chapter", parse_chapters_from_text, new_content, request_id=request_id
        )
        staged = await _stage_master_async(
            session.source, session.target, request_id, replace={chapter_index: replacement}
        )
        _check_expected_total(expected_total, staged.old_total)
        if not 0 <= chapter_index < staged.old_total:
            raise BookEditError("Chapter index out of range", 400)
        await _rewrite_book(
            user_id, book_id, filename, session.blob, staged, request_id,
            changed_from=chapter_index,
            edit_index=chapter_index if len(replacement) == 1 else None,
        )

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
    async with _edit_book(user_id, book_id, filename, request_id) as session:
        # Indices are positions in the list the client saw; a retry after a slow delete must not hit other chapters.
        staged = await _stage_master_async(
            session.source, session.target, request_id, replace={index: () for index in removed}
        )
        _check_expected_total(expected_total, staged.old_total)
        first_removed = min(
            (index for index in removed if 0 <= index < staged.old_total), default=staged.old_total
        )
        counts, _ = await _rewrite_book(
            user_id, book_id, filename, session.blob, staged, request_id, changed_from=first_removed
        )
    return {
        "title": filename.replace(".txt", ""),
        "chapters": [
            {"title": title, "count": count} for title, count in zip(staged.titles, counts)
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
    jobs = iter(
        (
            idx,
            functools.partial(
                _upload_json_blob,
                bucket.blob(segment_blob_path(user_id, book_id, idx, SEGMENT_FORMAT_VERSION)),
                items,
            ),
        )
        for idx, items in segments_to_upload
    )
    await _upload_segment_jobs(
        jobs, request_id,
        lambda done: _report_progress(
            on_progress, 35 + int((done / max(1, total_uploads)) * 15), f"Đang lưu phân đoạn {done}/{total_uploads}..."
        ),
    )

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
    async with book_lock(user_id, book_id), _temp_text_file() as tmp_path, _temp_text_file() as target_path:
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
            digest = _additions_digest(additions)

            def tail_for(existing_total: int):
                # A failed attempt that reached the master has already appended these chapters; repair instead of repeating it.
                already_appended = applied or (
                    meta.get("dirtyOp") == "append"
                    and meta.get("dirtyDigest") == digest
                    and meta.get("dirtyTotal") == existing_total
                )
                return () if already_appended else additions

            staged = await _stage_master_async(tmp_path, target_path, request_id, tail_for=tail_for)
            await _settle_pending_append(user_id, book_id, meta, staged.old_total, request_id)
            _, segments_count = await _rewrite_book(
                user_id, book_id, filename, blob, staged, request_id,
                changed_from=staged.old_total, on_progress=on_progress,
                pending=("append", len(staged.titles), digest, append_id),
                record_applied=append_id,
            )
        chapters_total = len(staged.titles)
        return {
            "ok": True,
            "bookId": book_id,
            "totalChapters": chapters_total,
            "appendedChapters": len(additions),
            "isSegmented": segments_count > 0,
            "segmentsCount": segments_count,
        }, None


_migrate_legacy_story = migrate_legacy_book_to_segments
_append_prepared_chapters = append_prepared_chapters
