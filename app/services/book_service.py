"""Book segmentation, persistence and migration services."""
import os
import gc
import json
import asyncio
import tempfile
import logging
from typing import List, Optional, Tuple
from fastapi.responses import JSONResponse

from app.core.database import db_admin, storage, firestore
from app.core.config import (
    SEGMENT_CHAPTER_SIZE,
    SEGMENT_FORMAT_VERSION,
)
from app.parsers import (
    parse_chapters_from_file,
    split_text_into_chunks,
    partition_chapters,
    segment_blob_path,
    toc_blob_path,
    _should_segment_book,
    _build_segment_data,
    reconstruct_text_from_segments,
    write_canonical_text,
)
from app.services.cache_service import (
    _run_blocking,
    _run_storage,
    _run_firestore,
    _invalidate_legacy_source_cache,
)

logger = logging.getLogger("cloud_tts_reader.book_service")

_active_migrations = set()


def _is_stale_migration(migration_time: float) -> bool:
    """Consider migrations older than 5 minutes stale."""
    import time
    return (time.time() - migration_time) > 300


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
    try:
        titles = [chap.get("title") or f"Chương {idx + 1}" for idx, chap in enumerate(chapters)]
        blob = storage.bucket().blob(toc_blob_path(user_id, story_id))
        _upload_json_blob(blob, {"titles": titles, "counts": list(counts)})
    except Exception as exc:
        logger.warning("toc_cache_refresh_failed story_id=%s error=%s", story_id, exc)


async def persist_book_segments(
    user_id: str,
    story_id: str,
    title: str,
    chapters: List[dict],
    request_id: Optional[str] = None
) -> Tuple[int, List[int], int]:
    """Partition chapters into 50-chapter segments and store them in B2/Firebase."""
    bucket = storage.bucket()
    total_chapters = len(chapters)
    segments = partition_chapters(chapters)
    chapter_counts = []

    for i, seg_chapters in enumerate(segments):
        seg_data = []
        for chap in seg_chapters:
            sentences = split_text_into_chunks(chap.get("content", ""))
            chapter_counts.append(len(sentences))
            seg_data.append({"title": chap.get("title", f"Chương {len(chapter_counts)}"), "sentences": sentences})

        seg_blob_path = segment_blob_path(user_id, story_id, i, SEGMENT_FORMAT_VERSION)
        seg_blob = bucket.blob(seg_blob_path)
        await _run_storage(
            f"upload_segment_{i}",
            _upload_json_blob,
            seg_blob,
            seg_data,
            request_id=request_id
        )
        del seg_data
        gc.collect()

    story_metadata = {
        "id": story_id,
        "title": title,
        "totalChapters": total_chapters,
        "isSegmented": True,
        "segmentFormatVersion": SEGMENT_FORMAT_VERSION,
        "segmentSize": SEGMENT_CHAPTER_SIZE,
        "segmentsCount": len(segments),
        "chapterCounts": chapter_counts,
        "updatedAt": firestore.SERVER_TIMESTAMP
    }
    story_ref = db_admin.collection("users").document(user_id).collection("stories").document(story_id)
    await _run_firestore(
        "save_story_metadata",
        story_ref.set,
        story_metadata,
        merge=True,
        request_id=request_id
    )
    return total_chapters, chapter_counts, len(segments)


async def migrate_legacy_book_to_segments(
    user_id: str,
    story_id: str,
    filename: str,
    request_id: Optional[str] = None
):
    """Migrate an unsegmented legacy story into segment JSON layout."""
    story_ref = db_admin.collection("users").document(user_id).collection("stories").document(story_id)
    tmp_path = None
    try:
        bucket = storage.bucket()
        source_blob = bucket.blob(f"users/{user_id}/files/{filename}")
        tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".txt")
        tmp_path = tmp.name
        tmp.close()
        await _run_storage(
            "migration.download_master", source_blob.download_to_filename, tmp_path, request_id=request_id
        )
        chapters = await _run_blocking(
            "migration.parse_master", parse_chapters_from_file, tmp_path, request_id=request_id
        )
        if not chapters:
            raise ValueError("No readable chapters found")

        title = filename.replace(".txt", "")
        await persist_book_segments(user_id, story_id, title, chapters, request_id=request_id)
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def _append_canonical_text(file_path: str, chapters: List[dict]) -> None:
    """Append canonical UTF-8 chapter blocks without reading the existing file into memory."""
    has_content = os.path.exists(file_path) and os.path.getsize(file_path) > 0
    with open(file_path, "a", encoding="utf-8") as target:
        for index, chapter in enumerate(chapters):
            if has_content or index:
                target.write("\n\n===\n\n")
            target.write((chapter.get("content") or "").strip())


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
) -> Optional[dict]:
    """Incrementally append chapters to an already-segmented v2 story using minimal RAM and B2 I/O."""
    story_ref = db_admin.collection("users").document(user_id).collection("stories").document(book_id)
    doc = await _run_firestore("read_story_metadata", story_ref.get, request_id=request_id)
    if not doc or not doc.exists:
        return None
    meta = doc.to_dict() or {}
    if not meta.get("isSegmented") or meta.get("segmentFormatVersion") != SEGMENT_FORMAT_VERSION:
        return None
    existing_counts = meta.get("chapterCounts")
    if not isinstance(existing_counts, list) or not existing_counts:
        return None
    old_total = len(existing_counts)
    if meta.get("totalChapters") != old_total:
        return None

    bucket = storage.bucket()
    toc_blob = bucket.blob(toc_blob_path(user_id, book_id))
    if not await _run_storage("storage.exists_toc", toc_blob.exists, request_id=request_id):
        return None
    try:
        toc_raw = await _run_storage("storage.download_toc", toc_blob.download_as_text, request_id=request_id)
        toc_data = json.loads(toc_raw)
    except Exception:
        return None
    existing_titles = toc_data.get("titles")
    toc_counts = toc_data.get("counts")
    if not isinstance(existing_titles, list) or not isinstance(toc_counts, list):
        return None
    if len(existing_titles) != old_total or len(toc_counts) != old_total:
        return None

    tail_offset = old_total % SEGMENT_CHAPTER_SIZE
    first_seg_index = old_total // SEGMENT_CHAPTER_SIZE
    carry_items = []
    if tail_offset:
        last_seg_blob = bucket.blob(segment_blob_path(user_id, book_id, first_seg_index, SEGMENT_FORMAT_VERSION))
        if not await _run_storage("storage.exists_last_segment", last_seg_blob.exists, request_id=request_id):
            return None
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
    await _run_blocking("storage.download_master", blob.download_to_filename, tmp_path, request_id=request_id)
    await _run_blocking("append_canonical_text", _append_canonical_text, tmp_path, additions, request_id=request_id)
    _report_progress(on_progress, 32, "Đang tải tệp gốc đã nối lên cloud...")
    await _run_blocking("storage.upload_master", blob.upload_from_filename, tmp_path, request_id=request_id)
    _invalidate_legacy_source_cache(user_id, filename)

    new_titles = []
    new_counts = []
    pending_items = list(carry_items)
    segments_to_upload = []
    seg_index = first_seg_index
    for chap in additions:
        title = chap.get("title") or f"Chương {old_total + len(new_titles) + 1}"
        sentences = split_text_into_chunks(chap.get("content", ""))
        new_titles.append(title)
        new_counts.append(len(sentences))
        pending_items.append({"title": title, "sentences": sentences})
        if len(pending_items) == SEGMENT_CHAPTER_SIZE:
            segments_to_upload.append((seg_index, pending_items))
            seg_index += 1
            pending_items = []
    if pending_items:
        segments_to_upload.append((seg_index, pending_items))

    total_uploads = len(segments_to_upload)
    completed_uploads = 0

    async def _upload_one(idx: int, items: list):
        nonlocal completed_uploads
        seg_blob = bucket.blob(segment_blob_path(user_id, book_id, idx, SEGMENT_FORMAT_VERSION))
        await _run_storage(f"upload_segment_{idx}", _upload_json_blob, seg_blob, items, request_id=request_id)
        completed_uploads += 1
        pct = 35 + int((completed_uploads / max(1, total_uploads)) * 15)
        _report_progress(on_progress, pct, f"Đang lưu phân đoạn {completed_uploads}/{total_uploads}...")

    await asyncio.gather(*(_upload_one(idx, items) for idx, items in segments_to_upload))

    all_counts = list(existing_counts) + new_counts
    all_titles = list(existing_titles) + new_titles
    total_chapters = len(all_counts)
    segments_count = (total_chapters + SEGMENT_CHAPTER_SIZE - 1) // SEGMENT_CHAPTER_SIZE

    _report_progress(on_progress, 52, "Đang cập nhật mục lục và metadata...")
    await _run_firestore(
        "save_story_metadata",
        story_ref.set,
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
        toc_blob,
        {"titles": all_titles, "counts": all_counts},
        request_id=request_id,
    )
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
) -> Tuple[Optional[dict], Optional[JSONResponse]]:
    """Append already-reviewed chapters and refresh storage metadata with minimal memory overhead."""
    bucket = storage.bucket()
    blob = bucket.blob(f"users/{user_id}/files/{filename}")
    if not await _run_blocking("storage.exists_master", blob.exists, request_id=request_id):
        return None, JSONResponse({"error": "File not found"}, status_code=404)
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".txt")
    tmp_path = tmp.name
    tmp.close()
    try:
        incremental = await _try_append_segmented_chapters(
            user_id, book_id, filename, blob, additions, tmp_path,
            request_id=request_id, on_progress=on_progress,
        )
        if incremental is not None:
            return incremental, None

        _report_progress(on_progress, 24, "Đang tải tệp gốc để nối chương...")
        await _run_blocking("storage.download_master", blob.download_to_filename, tmp_path, request_id=request_id)
        chapters = await _run_blocking("parse_existing_book", parse_chapters_from_file, tmp_path, request_id=request_id)
        chapters.extend(additions)
        await _run_blocking("write_canonical_text", write_canonical_text, tmp_path, chapters, request_id=request_id)
        _report_progress(on_progress, 32, "Đang tải tệp gốc đã nối lên cloud...")
        await _run_blocking("storage.upload_master", blob.upload_from_filename, tmp_path, request_id=request_id)
        _invalidate_legacy_source_cache(user_id, filename)
        total_chapters = len(chapters)
        story_ref = db_admin.collection("users").document(user_id).collection("stories").document(book_id)

        is_segmented = _should_segment_book(total_chapters)
        segments_count = 0
        if is_segmented:
            title = filename.replace(".txt", "")
            _report_progress(on_progress, 40, "Đang lưu các phân đoạn truyện...")
            _, chapter_counts, segments_count = await persist_book_segments(
                user_id, book_id, title, chapters, request_id=request_id
            )
        else:
            chapters_summary = []
            for chap in chapters:
                sentences = split_text_into_chunks(chap.get("content", ""))
                chapters_summary.append({"title": chap.get("title", ""), "count": len(sentences)})
            await _run_firestore(
                "save_unsegmented_metadata",
                story_ref.set,
                {
                    "totalChapters": total_chapters,
                    "chaptersSummary": chapters_summary,
                    "isSegmented": False,
                    "updatedAt": firestore.SERVER_TIMESTAMP,
                },
                merge=True,
                request_id=request_id,
            )
            chapter_counts = [item["count"] for item in chapters_summary]
        _report_progress(on_progress, 52, "Đang cập nhật mục lục...")
        await _run_blocking(
            "storage.upload_toc", write_toc_cache, user_id, book_id, chapters, chapter_counts,
            request_id=request_id,
        )
        return {
            "ok": True,
            "bookId": book_id,
            "totalChapters": total_chapters,
            "appendedChapters": len(additions),
            "isSegmented": is_segmented,
            "segmentsCount": segments_count,
        }, None
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


_migrate_legacy_story = migrate_legacy_book_to_segments
_append_prepared_chapters = append_prepared_chapters
