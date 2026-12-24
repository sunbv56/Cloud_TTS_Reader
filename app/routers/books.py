import os
import re
import gc
import json
import uuid
import asyncio
import logging
import tempfile
import time
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Request, Response, Form, UploadFile, File, BackgroundTasks, Query
from fastapi.responses import StreamingResponse, JSONResponse
from starlette.datastructures import UploadFile as FormUploadFile

from app.core import security
from app.core.config import (
    MAX_UPLOAD_BYTES,
    MAX_APPEND_BYTES,
    MAX_APPEND_CHAPTERS,
    MAX_IMAGE_BYTES,
    MAX_NEW_CONTENT_CHARS,
    SEGMENT_CHAPTER_SIZE,
    SEGMENT_FORMAT_VERSION,
    content_search_enabled,
)
from app.core.database import db_admin, storage, firebase_admin_initialized, is_storage_not_found, firestore
from app.core.security import (
    RequestBodyRefused,
    _capped_request,
    _refuse_unauthenticated,
    _request_id,
    _authorization_error_async,
    _serialized_import_route,
    _validate_book_upload,
    _validate_text_upload,
    _validate_supported_text_encoding,
    _valid_image_id,
)
from app.parsers import (
    parse_book_file,
    parse_chapter_at_index,
    sanitize_slug,
    write_canonical_text,
    split_text_into_chunks,
    partition_chapters,
    build_chapters_summary,
    safe_export_filename,
    chapter_from_text,
    parse_chapters_from_file,
    toc_blob_path,
)
from app.services.cache_service import (
    _run_blocking,
    _run_storage,
    _run_firestore,
    _save_upload_with_limit,
    _load_json_file,
    _upload_json_blob,
    _iter_temp_file,
    _get_or_download_legacy_source,
    _invalidate_legacy_source_cache,
    book_lock,
)
from app.services.book_service import (
    segment_blob_path,
    _should_segment_book,
    _build_segment_data,
    convert_firestore_data,
    _image_asset_path,
    _image_manifest_path,
    _is_stale_migration,
    _migrate_legacy_story,
    _active_migrations,
    _append_prepared_chapters,
    BookEditError,
    delete_book_chapters,
    read_book_chapter,
    update_book_chapter,
)
from app.services.image_cache import (
    MISSING,
    etag_matches,
    forget_story,
    image_cache,
    manifest_cache,
)

logger = logging.getLogger("cloud_tts_reader")

router = APIRouter(tags=["Books"])


IMPORT_JOB_TTL_SECONDS = 3600
_import_jobs: dict = {}
MULTIPART_OVERHEAD_BYTES = 1024 * 1024
SMALL_FORM_OVERHEAD_BYTES = 64 * 1024
MAX_CHAPTER_ID_FORM_BYTES = 16 * 1024
MAX_DELETE_FORM_BYTES = 64 * 1024
APPEND_ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{8,64}")
MAX_COVERS_BODY_BYTES = 256 * 1024
MAX_MANIFEST_BODY_BYTES = 256 * 1024


async def _read_import_form(request: Request, max_bytes: int):
    return await _read_form(request, max_bytes, overhead=MULTIPART_OVERHEAD_BYTES)


async def _read_form(request: Request, max_bytes: int, overhead: int = SMALL_FORM_OVERHEAD_BYTES, max_fields: int = 20):
    try:
        return await _capped_request(request, max_bytes + overhead).form(
            max_part_size=max_bytes, max_fields=max_fields
        )
    except RequestBodyRefused as exc:
        return JSONResponse({"error": exc.message}, status_code=exc.status_code)
    except Exception as exc:
        return JSONResponse({"error": f"Form payload error: {exc}"}, status_code=400)


def _form_text(form, name: str) -> Optional[str]:
    value = form.get(name)
    return value if isinstance(value, str) else None


def _form_int(form, name: str, required: bool = True) -> Optional[int]:
    raw = _form_text(form, name)
    if raw is None or raw == "":
        if required:
            raise ValueError(f"{name} is required")
        return None
    try:
        return int(raw)
    except ValueError:
        raise ValueError(f"{name} must be an integer")


async def _read_import_form_with_fields(request: Request, max_bytes: int, max_fields: int):
    try:
        return await _capped_request(request, max_bytes + MULTIPART_OVERHEAD_BYTES).form(
            max_part_size=max_bytes, max_fields=max_fields
        )
    except RequestBodyRefused as exc:
        return JSONResponse({"error": exc.message}, status_code=exc.status_code)
    except Exception as exc:
        logger.warning("append_chapters_form_parse_failed error=%s", exc)
        return JSONResponse({"error": f"Form payload error: {exc}"}, status_code=400)


async def _read_json_body(request: Request, max_bytes: int):
    try:
        return await _capped_request(request, max_bytes).json()
    except RequestBodyRefused as exc:
        return JSONResponse({"error": exc.message}, status_code=exc.status_code)
    except Exception:
        return JSONResponse({"error": "Invalid JSON payload"}, status_code=400)


class _ImportRejected(Exception):
    def __init__(self, message: str, status_code: int):
        super().__init__(message)
        self.status_code = status_code


def _prune_import_jobs():
    cutoff = time.time() - IMPORT_JOB_TTL_SECONDS
    for job_id in [jid for jid, job in _import_jobs.items() if job["status"] != "processing" and job["updatedAt"] < cutoff]:
        del _import_jobs[job_id]


@router.post("/api/upload-story")
@_serialized_import_route
async def upload_story(request: Request):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    form = await _read_import_form(request, MAX_UPLOAD_BYTES)
    if isinstance(form, JSONResponse):
        return form
    userId = str(form.get("userId") or "")
    file = form.get("file")
    background = str(form.get("background") or "").lower() in ("1", "true", "yes")
    if not userId or not isinstance(file, FormUploadFile):
        return JSONResponse({"error": "userId and file are required"}, status_code=400)
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    upload_error = _validate_text_upload(file)
    if upload_error:
        return upload_error

    request_id = _request_id(request)
    logger.info("import_started request_id=%s filename=%s", request_id, file.filename or "-")

    story_title = os.path.splitext(file.filename or "story.txt")[0]
    story_id = sanitize_slug(story_title)
    if not story_id:
        story_id = "story"
    story_id += "_" + uuid.uuid4().hex[:12]

    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".txt")
    tmp_path = tmp.name
    tmp.close()
    owns_tmp = True

    try:
        try:
            await _save_upload_with_limit(file, tmp_path, MAX_UPLOAD_BYTES)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=413)
        if (file.filename or "").lower().endswith(".txt"):
            encoding_error = await _run_blocking(
                "validate_encoding", _validate_supported_text_encoding, tmp_path, request_id=request_id
            )
            if encoding_error:
                return encoding_error

        if background:
            # Parsing and Storage writes can outlast any sane client timeout for
            # large books, so the client polls /api/import-jobs instead of
            # holding this request open.
            _prune_import_jobs()
            job_id = uuid.uuid4().hex
            job = {"userId": userId, "storyId": story_id, "status": "processing", "updatedAt": time.time()}
            _import_jobs[job_id] = job
            job["task"] = asyncio.create_task(
                _run_import_job(job, userId, file.filename, tmp_path, story_id, story_title, request_id)
            )
            owns_tmp = False
            return JSONResponse({"status": "processing", "jobId": job_id, "storyId": story_id}, status_code=202)

        try:
            return JSONResponse(await _import_story(userId, file.filename, tmp_path, story_id, story_title, request_id))
        except _ImportRejected as exc:
            return JSONResponse({"error": str(exc)}, status_code=exc.status_code)
    finally:
        if owns_tmp and os.path.exists(tmp_path):
            os.remove(tmp_path)


async def _run_import_job(job: dict, userId: str, filename, tmp_path: str, story_id: str, story_title: str, request_id: str):
    try:
        async with security._import_semaphore:
            job["result"] = await _import_story(userId, filename, tmp_path, story_id, story_title, request_id)
        job["status"] = "done"
    except _ImportRejected as exc:
        job["status"] = "failed"
        job["error"] = str(exc)
    except Exception:
        logger.exception("import_job_failed request_id=%s story_id=%s", request_id, story_id)
        job["status"] = "failed"
        job["error"] = "Import failed on the server. Please try again."
    finally:
        job["updatedAt"] = time.time()
        job.pop("task", None)
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


@router.get("/api/import-jobs/{jobId}")
async def get_import_job(request: Request, jobId: str, userId: str = Query(...)):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    job = _import_jobs.get(jobId)
    if not job or job["userId"] != userId:
        return JSONResponse({"error": "Import job not found"}, status_code=404)
    payload = {"status": job["status"], "storyId": job["storyId"]}
    if job.get("progress") is not None:
        payload["progress"] = job["progress"]
    if job["status"] == "done":
        payload["result"] = job["result"]
    elif job["status"] == "failed":
        payload["error"] = job["error"]
    return JSONResponse(payload)


async def _import_story(userId: str, filename, tmp_path: str, story_id: str, story_title: str, request_id: str) -> dict:
    try:
        chapters = await _run_blocking(
            "parse_book_file", parse_book_file, tmp_path, filename, request_id=request_id
        )
    except ValueError as exc:
        raise _ImportRejected(str(exc), 422)
    total_chapters = len(chapters)
    canonical_filename = f"{story_id}.txt"
    await _run_blocking("write_canonical_text", write_canonical_text, tmp_path, chapters, request_id=request_id)
    
    story_metadata = {
        "id": story_id,
        "title": story_title,
        "totalChapters": total_chapters,
        "isSegmented": _should_segment_book(total_chapters),
        "createdAt": firestore.SERVER_TIMESTAMP,
        "filename": canonical_filename,
        "sourceFilename": filename,
        "sourceFormat": os.path.splitext(filename or "")[1].lower().lstrip(".") or "txt"
    }

    bucket = storage.bucket()
    master_blob_path = f"users/{userId}/files/{canonical_filename}"
    master_blob = bucket.blob(master_blob_path)
    await _run_blocking(
        "storage.upload_master", master_blob.upload_from_filename, tmp_path, request_id=request_id
    )
    _invalidate_legacy_source_cache(userId, canonical_filename)
    story_metadata["masterPath"] = master_blob_path
    
    if story_metadata["isSegmented"]:
        segments = partition_chapters(chapters)
        story_metadata["segmentsCount"] = len(segments)
        story_metadata["segmentSize"] = SEGMENT_CHAPTER_SIZE
        story_metadata["segmentFormatVersion"] = SEGMENT_FORMAT_VERSION
        chapter_counts = []
        
        for i, seg_chapters in enumerate(segments):
            seg_data, counts = await _run_blocking(
                "build_segment", _build_segment_data, seg_chapters, request_id=request_id
            )
            chapter_counts.extend(counts)
            
            seg_blob_path = segment_blob_path(userId, story_id, i, SEGMENT_FORMAT_VERSION)
            blob = bucket.blob(seg_blob_path)
            await _run_blocking(
                "storage.upload_segment",
                _upload_json_blob,
                blob,
                seg_data,
                content_type="application/json",
                request_id=request_id,
            )
            del seg_data
            gc.collect()
        story_metadata["chapterCounts"] = chapter_counts
    else:
        chapters_summary = await _run_blocking(
            "build_chapters_summary", build_chapters_summary, chapters, request_id=request_id
        )
        story_metadata["chaptersSummary"] = chapters_summary

    # Cache lightweight TOC manifest for instant Table of Contents load
    try:
        toc_titles = [c.get("title", f"Chương {idx+1}") for idx, c in enumerate(chapters)]
        toc_counts = chapter_counts if story_metadata["isSegmented"] else [item.get("count", 0) for item in story_metadata.get("chaptersSummary", [])]
        toc_blob = bucket.blob(toc_blob_path(userId, story_id))
        await _run_blocking(
            "storage.upload_toc",
            _upload_json_blob,
            toc_blob,
            {"titles": toc_titles, "counts": toc_counts},
            content_type="application/json",
            request_id=request_id,
        )
    except Exception as toc_err:
        logger.warning("upload_toc_cache_failed story_id=%s error=%s", story_id, toc_err)

    await _run_blocking(
        "firestore.write_story_metadata",
        db_admin.collection("users").document(userId).collection("stories").document(story_id).set,
        story_metadata,
        request_id=request_id,
    )

    # Register the library entry here: a client that gave up waiting (or an
    # automation upload) never opens the book, which would orphan the story.
    await _run_blocking(
        "firestore.write_library_entry",
        db_admin.collection("users").document(userId).collection("progress").document(story_id).set,
        {
            "title": story_title,
            "filename": canonical_filename,
            "last_listened_at": firestore.SERVER_TIMESTAMP,
            "updated_at": firestore.SERVER_TIMESTAMP,
        },
        merge=True,
        request_id=request_id,
    )

    logger.info("import_completed request_id=%s story_id=%s chapters=%s", request_id, story_id, total_chapters)

    return {
        "status": "ok",
        "storyId": story_id,
        "title": story_title,
        "filename": canonical_filename,
        "isSegmented": story_metadata["isSegmented"],
        "totalChapters": total_chapters,
        "chapters": chapters_summary if not story_metadata["isSegmented"] else [],
        "chaptersSummary": chapters_summary if not story_metadata["isSegmented"] else []
    }


@router.post("/api/parse-import")
@_serialized_import_route
async def parse_import(request: Request):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    form = await _read_import_form(request, MAX_APPEND_BYTES)
    if isinstance(form, JSONResponse):
        return form
    userId = str(form.get("userId") or "")
    file = form.get("file")
    if not userId or not isinstance(file, FormUploadFile):
        return JSONResponse({"error": "userId and file are required"}, status_code=400)
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    upload_error = _validate_book_upload(file)
    if upload_error:
        return upload_error
    request_id = _request_id(request)
    suffix = os.path.splitext(file.filename or "")[1] or ".tmp"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp_path = tmp.name
    try:
        await _save_upload_with_limit(file, tmp_path, MAX_APPEND_BYTES)
        if suffix.lower() == ".txt":
            encoding_error = await _run_blocking(
                "validate_encoding", _validate_supported_text_encoding, tmp_path, request_id=request_id
            )
            if encoding_error:
                return encoding_error
        chapters = await _run_blocking(
            "parse_import_file", parse_book_file, tmp_path, file.filename, request_id=request_id
        )
        if not chapters:
            return JSONResponse({"error": "No readable chapters found"}, status_code=422)
        return JSONResponse({
            "title": os.path.splitext(file.filename or "book")[0],
            "sourceFormat": suffix.lower().lstrip("."),
            "chapters": chapters,
        })
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=422)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


async def _run_append_job(
    job: dict, user_id: str, book_id: str, filename: str, additions: list, request_id: str, append_id=None
):
    def _on_progress(percent: int, message: str):
        job["progress"] = {"percent": percent, "message": message}
        job["updatedAt"] = time.time()

    try:
        async with security._import_semaphore:
            result, error = await _append_prepared_chapters(
                user_id, book_id, filename, additions, request_id=request_id, on_progress=_on_progress,
                append_id=append_id,
            )
        if error:
            job["status"] = "failed"
            try:
                job["error"] = json.loads(error.body).get("error") or "Append failed."
            except Exception:
                job["error"] = "Append failed."
            logger.warning("append_chapters_job_failed request_id=%s book_id=%s error=%s", request_id, book_id, job["error"])
        else:
            job["result"] = result
            job["status"] = "done"
    except Exception:
        logger.exception("append_chapters_job_exception request_id=%s book_id=%s", request_id, book_id)
        job["status"] = "failed"
        job["error"] = "Append failed on the server. Please try again."
    finally:
        job["updatedAt"] = time.time()
        job.pop("task", None)


@router.post("/api/append-chapters")
@_serialized_import_route
async def append_chapters(request: Request):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    content_type = request.headers.get("content-type", "").lower()
    background = False
    if "application/json" in content_type:
        body = await _read_json_body(request, MAX_APPEND_BYTES)
        if isinstance(body, JSONResponse):
            return body
        if not isinstance(body, dict):
            return JSONResponse({"error": "Invalid JSON payload"}, status_code=400)
        user_id = str(body.get("userId") or "")
        book_id = str(body.get("bookId") or "")
        filename = str(body.get("filename") or "")
        raw_chapters = body.get("chapters")
        background = bool(body.get("background"))
        append_id = body.get("appendId")
    else:
        form = await _read_import_form_with_fields(request, MAX_APPEND_BYTES, 2000)
        if isinstance(form, JSONResponse):
            return form
        user_id = str(form.get("userId") or "")
        book_id = str(form.get("bookId") or "")
        filename = str(form.get("filename") or "")
        background = str(form.get("background") or "").lower() in ("1", "true", "yes")
        append_id = form.get("appendId")
        chapters_raw = form.get("chapters")
        if isinstance(chapters_raw, str):
            try:
                raw_chapters = json.loads(chapters_raw)
            except Exception:
                raw_chapters = None
        else:
            raw_chapters = chapters_raw

    if not user_id or not book_id or not filename:
        return JSONResponse({"error": "userId, bookId and filename are required"}, status_code=400)
    if append_id is not None and not (isinstance(append_id, str) and APPEND_ID_PATTERN.fullmatch(append_id)):
        return JSONResponse({"error": "appendId must be 8 to 64 letters, digits, '-' or '_'"}, status_code=400)

    auth_error = await _authorization_error_async(request, user_id)
    if auth_error:
        return auth_error

    try:
        if not isinstance(raw_chapters, list) or not raw_chapters:
            raise ValueError("At least one chapter is required")
        if len(raw_chapters) > MAX_APPEND_CHAPTERS:
            raise ValueError(f"Too many chapters selected (max {MAX_APPEND_CHAPTERS})")
        additions = []
        for raw in raw_chapters:
            if not isinstance(raw, dict):
                raise ValueError("Invalid chapter format")
            chapter = chapter_from_text(str(raw.get("content") or ""), str(raw.get("title") or "Chương không tên"))
            if chapter:
                additions.append(chapter)
        if not additions:
            raise ValueError("No non-empty chapters selected")
    except ValueError as exc:
        logger.warning("append_chapters_validation_failed error=%s", exc)
        return JSONResponse({"error": str(exc)}, status_code=400)

    request_id = _request_id(request)
    if background:
        _prune_import_jobs()
        job_id = uuid.uuid4().hex
        job = {
            "userId": user_id,
            "storyId": book_id,
            "status": "processing",
            "progress": {"percent": 20, "message": "Đang bắt đầu nối chương..."},
            "updatedAt": time.time(),
        }
        _import_jobs[job_id] = job
        job["task"] = asyncio.create_task(
            _run_append_job(job, user_id, book_id, filename, additions, request_id, append_id)
        )
        return JSONResponse({"status": "processing", "jobId": job_id, "storyId": book_id}, status_code=202)

    result, error = await _append_prepared_chapters(
        user_id, book_id, filename, additions, request_id=request_id, append_id=append_id
    )
    if error:
        logger.warning("append_chapters_processing_failed error=%s", error)
    return error or JSONResponse(result)


@router.get("/api/stories/{userId}/{storyId}/metadata")
async def get_story_metadata(request: Request, userId: str, storyId: str):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    
    doc_ref = db_admin.collection("users").document(userId).collection("stories").document(storyId)
    doc = await _run_firestore(
        "firestore.read_story_metadata", doc_ref.get, request_id=_request_id(request)
    )
    if not doc.exists:
        return JSONResponse({"error": "Story not found"}, status_code=404)
    
    return JSONResponse(convert_firestore_data(doc.to_dict()))


@router.post("/api/stories/{userId}/{storyId}/migrate")
async def migrate_legacy_story(
    request: Request,
    background_tasks: BackgroundTasks,
    userId: str,
    storyId: str,
    filename: str = Query(...),
):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None or db_admin is None:
        return JSONResponse({"error": "Storage backend is not configured"}, status_code=503)

    key = (userId, storyId)
    if key in _active_migrations:
        return JSONResponse({"status": "processing", "retryable": True}, status_code=202)
    _active_migrations.add(key)
    queued = False
    try:
        response, queued = await _start_migration(userId, storyId, filename, _request_id(request))
        if queued:
            background_tasks.add_task(_migrate_legacy_story, userId, storyId, filename, _request_id(request))
        return response
    finally:
        if not queued:
            _active_migrations.discard(key)


async def _start_migration(userId: str, storyId: str, filename: str, request_id: str):
    """Mark the story as processing when it needs migrating; returns (response, queued)."""
    processing = JSONResponse({"status": "processing", "retryable": True}, status_code=202)
    story_ref = db_admin.collection("users").document(userId).collection("stories").document(storyId)
    try:
        story_doc = await _run_firestore("migration.read_status", story_ref.get, request_id=request_id)
        existing = story_doc.to_dict() if story_doc.exists else {}
    except Exception:
        logger.exception("legacy_migration_status_read_failed story_id=%s", storyId)
        return JSONResponse({"error": "Migration status unavailable", "retryable": True}, status_code=503), False

    if (
        existing.get("isSegmented")
        and int(existing.get("segmentFormatVersion") or 0) >= SEGMENT_FORMAT_VERSION
        and int(existing.get("segmentSize") or 0) == SEGMENT_CHAPTER_SIZE
    ):
        return JSONResponse({"status": "ready", "isSegmented": True}), False
    if existing.get("segmentationState") == "processing" and not _is_stale_migration(
        existing.get("segmentationStartedAt")
    ):
        return processing, False

    try:
        await _run_firestore(
            "migration.mark_processing",
            story_ref.set,
            {
                "id": storyId,
                "filename": filename,
                "segmentationState": "processing",
                "segmentationStartedAt": firestore.SERVER_TIMESTAMP,
            },
            merge=True,
            request_id=request_id,
        )
    except Exception:
        logger.exception("legacy_migration_status_write_failed story_id=%s", storyId)
        return JSONResponse({"error": "Migration could not start", "retryable": True}, status_code=503), False
    return processing, True


@router.get("/api/stories/{userId}/{storyId}/segments/{segmentIndex}")
async def get_segment_data(
    request: Request,
    userId: str,
    storyId: str,
    segmentIndex: int,
    version: int = Query(0, ge=0, le=SEGMENT_FORMAT_VERSION),
):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    
    bucket = storage.bucket()
    blob_path = segment_blob_path(userId, storyId, segmentIndex, version)
    blob = bucket.blob(blob_path)
    
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".json")
    tmp_path = tmp.name
    tmp.close()
    try:
        try:
            await _run_storage(
                "storage.download_segment", blob.download_to_filename, tmp_path,
                request_id=_request_id(request)
            )
        except Exception as exc:
            if is_storage_not_found(exc):
                return JSONResponse({"error": "Segment not found"}, status_code=404)
            logger.exception("segment_download_failed story_id=%s segment=%s", storyId, segmentIndex)
            return JSONResponse({"error": "Segment storage unavailable", "retryable": True}, status_code=503)
        try:
            data = await _run_blocking(
                "storage.parse_segment", _load_json_file, tmp_path, request_id=_request_id(request)
            )
        except (TypeError, ValueError, json.JSONDecodeError):
            return JSONResponse({"error": "Segment data is invalid"}, status_code=502)
    except Exception as exc:
        logger.exception("segment_download_failed story_id=%s segment=%s", storyId, segmentIndex)
        return JSONResponse({"error": "Segment storage unavailable", "retryable": True}, status_code=503)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    if not isinstance(data, list):
        return JSONResponse({"error": "Segment data is invalid"}, status_code=502)
    return JSONResponse({"chapters": data})


@router.get("/api/stories/{userId}/{storyId}/toc")
async def get_story_toc(request: Request, userId: str, storyId: str):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None:
        return JSONResponse({"error": "Storage unavailable"}, status_code=503)

    bucket = storage.bucket()
    toc_path = toc_blob_path(userId, storyId)
    toc_blob = bucket.blob(toc_path)

    meta = None
    try:
        story_ref = db_admin.collection("users").document(userId).collection("stories").document(storyId)
        story_doc = await _run_firestore(
            "firestore.get_story_for_toc",
            story_ref.get,
            request_id=_request_id(request),
        )
        if not story_doc.exists:
            return JSONResponse({"error": "Story not found"}, status_code=404)
        meta = story_doc.to_dict() or {}
    except Exception as exc:
        logger.warning("toc_metadata_read_failed storyId=%s error=%s", storyId, exc)

    # toc.json from before a chapter edit is stale; the metadata counts are the source of truth.
    expected_counts = None
    if meta:
        expected_counts = (
            meta.get("chapterCounts") if meta.get("isSegmented")
            else [item.get("count", 0) for item in meta.get("chaptersSummary") or []]
        )

    dirty = bool(meta and meta.get("dirtyOp"))

    # 1. Fast path: If pre-generated toc.json exists, return it directly
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".json")
    tmp_path = tmp.name
    tmp.close()
    try:
        try:
            if dirty:
                raise _TocUnavailable("write pending")
            await _run_storage(
                "storage.download_toc", toc_blob.download_to_filename, tmp_path,
                request_id=_request_id(request)
            )
            toc_data = await _run_blocking(
                "storage.parse_toc", _load_json_file, tmp_path, request_id=_request_id(request)
            )
            if isinstance(toc_data, dict) and "titles" in toc_data and (
                not expected_counts or toc_data.get("counts") == expected_counts
            ):
                return JSONResponse(toc_data)
        except _TocUnavailable:
            pass
        except Exception as exc:
            if not is_storage_not_found(exc):
                logger.warning("toc_read_failed storyId=%s error=%s", storyId, exc)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

    # 2. Fallback path for legacy, stale or pending books: rebuild the TOC without caching it unless it is complete
    if meta is None:
        return JSONResponse({"error": "Failed to load TOC", "retryable": True}, status_code=503)
    unavailable = JSONResponse({"error": "Table of contents is temporarily unavailable", "retryable": True}, status_code=503)
    try:
        if dirty and not meta.get("isSegmented") and meta.get("filename"):
            titles, counts = await _toc_from_master(userId, meta, _request_id(request))
        else:
            titles, counts = await _toc_from_metadata(userId, storyId, meta, bucket, _request_id(request))
        toc_payload = {"titles": titles, "counts": counts}
        if titles and not dirty:
            try:
                lock = book_lock(userId, storyId)
                if not lock.locked():
                    async with lock:
                        # An edit that landed since `meta` was read already wrote a fresher toc.json.
                        current = await _run_firestore(
                            "firestore.recheck_story_for_toc", story_ref.get, request_id=_request_id(request)
                        )
                        if current.exists and (current.to_dict() or {}).get("updatedAt") == meta.get("updatedAt"):
                            await _run_storage(
                                "storage.cache_toc",
                                _upload_json_blob,
                                toc_blob,
                                toc_payload,
                                content_type="application/json",
                                request_id=_request_id(request),
                            )
            except Exception as e:
                logger.warning("failed_to_cache_toc storyId=%s error=%s", storyId, e)

        return JSONResponse(toc_payload)
    except _TocUnavailable as exc:
        logger.warning("toc_unavailable storyId=%s error=%s", storyId, exc)
        return unavailable
    except Exception:
        logger.exception("toc_generation_failed storyId=%s", storyId)
        return unavailable


class _TocUnavailable(Exception):
    pass


async def _toc_from_master(userId: str, meta: dict, request_id: str):
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".txt")
    tmp_path = tmp.name
    tmp.close()
    try:
        blob = storage.bucket().blob(f"users/{userId}/files/{meta['filename']}")
        await _run_storage("storage.download_toc_master", blob.download_to_filename, tmp_path, request_id=request_id)
        chapters = await _run_blocking("parse_toc_master", parse_chapters_from_file, tmp_path, request_id=request_id)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return [chapter["title"] for chapter in chapters], [len(split_text_into_chunks(chapter["content"])) for chapter in chapters]


async def _toc_from_metadata(userId: str, storyId: str, meta: dict, bucket, request_id: str):
    titles = []
    counts = []
    if not meta.get("isSegmented") and meta.get("chaptersSummary"):
        for item in meta["chaptersSummary"]:
            titles.append(item.get("title", ""))
            counts.append(item.get("count", 0))
    elif meta.get("isSegmented") and meta.get("segmentsCount"):
        segments_count = int(meta["segmentsCount"])
        version = int(meta.get("segmentFormatVersion") or 0)
        for seg_idx in range(segments_count):
            seg_blob = bucket.blob(segment_blob_path(userId, storyId, seg_idx, version))
            tmp_seg = tempfile.NamedTemporaryFile(delete=False, suffix=".json")
            tmp_seg_path = tmp_seg.name
            tmp_seg.close()
            try:
                await _run_storage(
                    "storage.download_seg_for_toc", seg_blob.download_to_filename, tmp_seg_path, request_id=request_id
                )
                seg_data = await _run_blocking(
                    "storage.parse_seg_for_toc", _load_json_file, tmp_seg_path, request_id=request_id
                )
            except Exception as seg_err:
                raise _TocUnavailable(f"segment {seg_idx}: {seg_err}")
            finally:
                if os.path.exists(tmp_seg_path):
                    os.remove(tmp_seg_path)
            if not isinstance(seg_data, list):
                raise _TocUnavailable(f"segment {seg_idx} is not a list")
            for c in seg_data:
                titles.append(c.get("title", f"Chương {len(titles)+1}"))
                counts.append(len(c.get("sentences", [])))
            del seg_data
    return titles, counts


EMPTY_IMAGE_MANIFEST = {"version": 1, "coverId": None, "images": []}
MAX_COVER_BATCH = 100


def _image_lock(userId: str, storyId: str):
    return book_lock(userId, storyId, "images")


async def _load_manifest_entry(userId: str, storyId: str, req_id: str):
    """(raw bytes, etag, found) for a story's image manifest: memory first,
    then ONE storage GET (a missing object is a 404, never HEAD + GET)."""
    key = (userId, storyId)
    cached = manifest_cache.get(key)
    if cached is not None:
        raw, etag = cached
        return raw, etag, raw != MISSING
    since = manifest_cache.writes
    blob = storage.bucket().blob(_image_manifest_path(userId, storyId))
    try:
        raw = await _run_storage("storage.download_image_manifest", blob.download_as_bytes, request_id=req_id)
    except Exception as exc:
        if not is_storage_not_found(exc):
            raise
        return MISSING, manifest_cache.fill(key, MISSING, False, since), False
    json.loads(raw)  # never cache (or serve as cached) a corrupted manifest
    return raw, manifest_cache.fill(key, raw, True, since), True


def _image_url(userId: str, storyId: str, image: dict) -> str:
    version = str(image.get("updatedAt") or image.get("createdAt") or "")
    url = f"/api/stories/{quote(userId, safe='')}/{quote(storyId, safe='')}/images/{quote(str(image.get('id')), safe='')}"
    return f"{url}?v={quote(version, safe='')}" if version else url


def _manifest_cover(userId: str, storyId: str, manifest) -> Optional[dict]:
    if not isinstance(manifest, dict) or not isinstance(manifest.get("images"), list):
        return None
    images = [image for image in manifest["images"] if isinstance(image, dict) and image.get("id")]
    cover = next((image for image in images if image.get("id") == manifest.get("coverId")), None) or (images[0] if images else None)
    if cover is None:
        return None
    return {
        "id": cover["id"],
        "v": str(cover.get("updatedAt") or cover.get("createdAt") or ""),
        "url": _image_url(userId, storyId, cover),
        "crop": cover.get("coverCrop"),
    }


def _valid_story_id(story_id) -> bool:
    return (
        isinstance(story_id, str)
        and 0 < len(story_id) <= 200
        and "/" not in story_id
        and "\\" not in story_id
        and story_id not in {".", ".."}
    )


@router.get("/api/stories/{userId}/{storyId}/images/manifest")
async def get_image_manifest(request: Request, userId: str, storyId: str):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None:
        return JSONResponse(
            {"error": "Storage backend is not configured", "version": 1, "coverId": None, "images": []},
            status_code=503,
            headers={"X-Storage-Backend": "none", "X-Manifest-Found": "false"}
        )
    backend_name = getattr(storage, "provider_name", "unknown")
    req_id = _request_id(request)
    headers = {"X-Storage-Backend": backend_name}

    try:
        raw, etag, found = await _load_manifest_entry(userId, storyId, req_id)
    except (ValueError, json.JSONDecodeError) as exc:
        logger.error("image_manifest_corrupted story_id=%s error=%s", storyId, exc)
        return JSONResponse({"error": "Image manifest is invalid"}, status_code=502, headers=headers)
    except Exception:
        logger.exception("image_manifest_download_failed story_id=%s backend=%s", storyId, backend_name)
        return JSONResponse(
            {"error": f"Image storage unavailable ({backend_name})", "retryable": True},
            status_code=503,
            headers=headers
        )
    headers.update({
        "X-Manifest-Found": "true" if found else "false",
        "ETag": etag,
        "Cache-Control": "private, no-cache",
    })
    if etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)
    if not found:
        logger.info("image_manifest_not_found story_id=%s user_id=%s backend=%s req_id=%s",
                    storyId, userId, backend_name, req_id)
    data = json.loads(raw) if found else dict(EMPTY_IMAGE_MANIFEST)
    if isinstance(data, dict):
        data["_storage_backend"] = backend_name
        data["_found"] = found
    return JSONResponse(data, headers=headers)


@router.post("/api/stories/{userId}/covers")
async def get_story_covers(request: Request, userId: str):
    """Manifests + cover URLs for many books in one request (Home/library).
    `etags` maps bookId -> the manifest ETag the client already holds; those
    books come back as notModified without the manifest body."""
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    payload = await _read_json_body(request, MAX_COVERS_BODY_BYTES)
    if isinstance(payload, JSONResponse):
        return payload
    if not isinstance(payload, dict):
        return JSONResponse({"error": "Invalid JSON payload"}, status_code=400)
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None:
        return JSONResponse({"error": "Storage backend is not configured"}, status_code=503)
    book_ids = payload.get("bookIds")
    known = payload.get("etags") or {}
    if not isinstance(book_ids, list) or not isinstance(known, dict):
        return JSONResponse({"error": "bookIds must be a list"}, status_code=400)
    if len(book_ids) > MAX_COVER_BATCH:
        return JSONResponse({"error": f"At most {MAX_COVER_BATCH} books per request"}, status_code=413)
    if not all(_valid_story_id(book_id) for book_id in book_ids):
        return JSONResponse({"error": "Invalid book id"}, status_code=400)
    book_ids = list(dict.fromkeys(book_ids))
    backend_name = getattr(storage, "provider_name", "unknown")
    req_id = _request_id(request)

    async def one(story_id: str) -> dict:
        try:
            raw, etag, found = await _load_manifest_entry(userId, story_id, req_id)
            manifest = json.loads(raw) if found else dict(EMPTY_IMAGE_MANIFEST)
        except (ValueError, json.JSONDecodeError):
            logger.error("image_manifest_corrupted story_id=%s", story_id)
            return {"error": "Image manifest is invalid", "retryable": False}
        except Exception:
            logger.exception("image_manifest_download_failed story_id=%s backend=%s", story_id, backend_name)
            return {"error": f"Image storage unavailable ({backend_name})", "retryable": True}
        item = {"found": found, "etag": etag, "cover": _manifest_cover(userId, story_id, manifest)}
        if known.get(story_id) == etag:
            item["notModified"] = True
        else:
            item["manifest"] = manifest
        return item

    results = await asyncio.gather(*(one(book_id) for book_id in book_ids))
    return JSONResponse(
        {"books": dict(zip(book_ids, results))},
        headers={"X-Storage-Backend": backend_name, "Cache-Control": "private, no-store"},
    )


@router.put("/api/stories/{userId}/{storyId}/images/manifest")
async def put_image_manifest(request: Request, userId: str, storyId: str):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    manifest = await _read_json_body(request, MAX_MANIFEST_BODY_BYTES)
    if isinstance(manifest, JSONResponse):
        return manifest
    if not isinstance(manifest, dict):
        return JSONResponse({"error": "Image manifest must be a JSON object"}, status_code=400)
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None:
        return JSONResponse({"error": "Storage backend is not configured"}, status_code=503)
    payload = json.dumps(manifest, ensure_ascii=False)
    raw = payload.encode("utf-8")
    if len(raw) > 100 * 1024:
        return JSONResponse({"error": "Image manifest is too large"}, status_code=413)
    async with _image_lock(userId, storyId):
        try:
            await _run_storage(
                "storage.upload_image_manifest",
                storage.bucket().blob(_image_manifest_path(userId, storyId)).upload_from_string,
                payload,
                content_type="application/json",
                request_id=_request_id(request),
            )
        except Exception:
            manifest_cache.pop((userId, storyId))
            raise
        etag = manifest_cache.put((userId, storyId), raw)
    return JSONResponse({"status": "ok", "etag": etag}, headers={"ETag": etag})


async def _save_image_object(request: Request, userId: str, storyId: str, imageId: str, file: UploadFile):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None:
        return JSONResponse({"error": "Storage backend is not configured"}, status_code=503)
    if not _valid_image_id(imageId):
        return JSONResponse({"error": "Invalid image id"}, status_code=400)
    content_type = (file.content_type or "").lower().split(";", 1)[0].strip()
    if content_type != "image/webp":
        return JSONResponse({"error": "Only WebP images are supported"}, status_code=415)
    data = await file.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES:
        return JSONResponse({"error": f"Image exceeds the {MAX_IMAGE_BYTES} byte limit"}, status_code=413)
    async with _image_lock(userId, storyId):
        try:
            await _run_storage(
                "storage.upload_image",
                storage.bucket().blob(_image_asset_path(userId, storyId, imageId)).upload_from_string,
                data,
                content_type="image/webp",
                request_id=_request_id(request),
            )
        except Exception:
            image_cache.pop((userId, storyId, imageId))
            raise
        image_cache.put((userId, storyId, imageId), data)
    return JSONResponse({
        "status": "ok",
        "id": imageId,
        "path": _image_asset_path(userId, storyId, imageId),
    })


@router.post("/api/stories/{userId}/{storyId}/images")
async def upload_story_image(request: Request, userId: str, storyId: str):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    form = await _read_import_form(request, MAX_IMAGE_BYTES)
    if isinstance(form, JSONResponse):
        return form
    imageId = str(form.get("imageId") or "")
    file = form.get("file")
    if not imageId or not isinstance(file, FormUploadFile):
        return JSONResponse({"error": "imageId and file are required"}, status_code=400)
    return await _save_image_object(request, userId, storyId, imageId, file)


@router.put("/api/stories/{userId}/{storyId}/images/{imageId}")
async def replace_story_image(request: Request, userId: str, storyId: str, imageId: str):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    form = await _read_import_form(request, MAX_IMAGE_BYTES)
    if isinstance(form, JSONResponse):
        return form
    file = form.get("file")
    if not isinstance(file, FormUploadFile):
        return JSONResponse({"error": "file is required"}, status_code=400)
    return await _save_image_object(request, userId, storyId, imageId, file)


@router.get("/api/stories/{userId}/{storyId}/images/{imageId}")
async def get_story_image(request: Request, userId: str, storyId: str, imageId: str):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    backend_name = getattr(storage, "provider_name", "unknown") if storage else "none"
    headers = {"X-Storage-Backend": backend_name}
    if storage is None or not _valid_image_id(imageId):
        return JSONResponse({"error": "Image not found"}, status_code=404, headers=headers)
    key = (userId, storyId, imageId)
    cached = image_cache.get(key)
    if cached is not None:
        data, etag = cached
    else:
        since = image_cache.writes
        asset_path = _image_asset_path(userId, storyId, imageId)
        blob = storage.bucket().blob(asset_path)
        req_id = _request_id(request)
        try:
            data = await _run_storage(
                "storage.download_image", blob.download_as_bytes, request_id=req_id
            )
        except Exception as exc:
            if is_storage_not_found(exc):
                logger.info("story_image_not_found story_id=%s image_id=%s path=%s backend=%s req_id=%s",
                            storyId, imageId, asset_path, backend_name, req_id)
                return JSONResponse({"error": "Image not found"}, status_code=404, headers=headers)
            logger.exception("image_download_failed story_id=%s image_id=%s backend=%s req_id=%s",
                             storyId, imageId, backend_name, req_id)
            return JSONResponse(
                {"error": f"Image storage unavailable ({backend_name})", "retryable": True},
                status_code=503,
                headers=headers
            )
        etag = image_cache.fill(key, data, True, since)
    # ?v= is the manifest's updatedAt/createdAt: a replaced image gets a new URL,
    # so a versioned URL may be reused for a while; a bare one is revalidated.
    headers["ETag"] = etag
    headers["Cache-Control"] = "private, max-age=604800" if request.query_params.get("v") else "private, no-cache"
    if etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)
    return Response(content=data, media_type="image/webp", headers=headers)


@router.delete("/api/stories/{userId}/{storyId}/images/{imageId}")
async def delete_story_image(request: Request, userId: str, storyId: str, imageId: str):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None or not _valid_image_id(imageId):
        return JSONResponse({"status": "ok"})
    async with _image_lock(userId, storyId):
        try:
            await _run_storage(
                "storage.delete_image",
                storage.bucket().blob(_image_asset_path(userId, storyId, imageId)).delete,
                request_id=_request_id(request),
            )
        except Exception as exc:
            if not is_storage_not_found(exc):
                raise
        finally:
            image_cache.pop((userId, storyId, imageId))
    return JSONResponse({"status": "ok"})


@router.delete("/api/stories/{userId}/{storyId}/images")
async def delete_story_images(request: Request, userId: str, storyId: str):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is not None:
        async with _image_lock(userId, storyId):
            try:
                await _run_storage(
                    "storage.delete_images", storage.delete_prefix, f"users/{userId}/images/{storyId}/",
                    request_id=_request_id(request),
                )
            finally:
                image_cache.pop_prefix((userId, storyId))
    return JSONResponse({"status": "ok"})


@router.get("/api/stories/{userId}/{storyId}/file")
async def get_story_file(request: Request, userId: str, storyId: str, filename: str = Query(...)):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None:
        return JSONResponse({"error": "Storage backend is not configured"}, status_code=503)
    blob = storage.bucket().blob(f"users/{userId}/files/{filename}")
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".txt")
    tmp_path = tmp.name
    tmp.close()
    try:
        await _run_storage(
            "storage.download_legacy_file", blob.download_to_filename, tmp_path,
            request_id=_request_id(request)
        )
    except Exception as exc:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        if is_storage_not_found(exc):
            return JSONResponse({"error": "File not found"}, status_code=404)
        logger.exception("legacy_file_download_failed story_id=%s", storyId)
        return JSONResponse({"error": "File storage unavailable", "retryable": True}, status_code=503)
    return StreamingResponse(_iter_temp_file(tmp_path), media_type="text/plain")


@router.get("/api/stories/{userId}/{storyId}/parsed")
async def get_parsed_story(request: Request, userId: str, storyId: str, filename: str = Query(...)):
    """Parse a legacy book straight from storage, warming the disk cache used by per-chapter reads."""
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if storage is None:
        return JSONResponse({"error": "Storage backend is not configured"}, status_code=503)
    request_id = _request_id(request)
    blob = storage.bucket().blob(f"users/{userId}/files/{filename}")
    cached_path, is_cached = None, False
    try:
        try:
            cached_path, is_cached = await _run_storage(
                "storage.cache_legacy_book_source", _get_or_download_legacy_source,
                blob.download_to_filename, userId, filename, request_id=request_id,
            )
        except Exception as exc:
            if is_storage_not_found(exc):
                return JSONResponse({"error": "File not found"}, status_code=404)
            logger.exception("legacy_parse_download_failed story_id=%s", storyId)
            return JSONResponse({"error": "File storage unavailable", "retryable": True}, status_code=503)
        if filename.lower().endswith(".txt"):
            encoding_error = await _run_blocking(
                "validate_encoding", _validate_supported_text_encoding, cached_path, request_id=request_id
            )
            if encoding_error:
                return encoding_error
        try:
            chapters = await _run_blocking(
                "parse_book_file", parse_book_file, cached_path, filename, request_id=request_id
            )
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=422)
        chapters_metadata = await _run_blocking(
            "build_chapters_summary", build_chapters_summary, chapters, request_id=request_id
        )
        return JSONResponse({
            "title": os.path.splitext(filename)[0],
            "chapters": chapters_metadata,
        })
    finally:
        if cached_path and not is_cached and os.path.exists(cached_path):
            os.remove(cached_path)


@router.delete("/api/stories/{userId}/{storyId}/storage")
async def delete_story_storage(request: Request, userId: str, storyId: str, filename: Optional[str] = Query(None)):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    request_id = _request_id(request)
    async with book_lock(userId, storyId), _image_lock(userId, storyId):
        if storage is not None:
            try:
                await _run_storage(
                    "storage.delete_story", _delete_story_objects, userId, storyId, filename, request_id=request_id
                )
            finally:
                forget_story(userId, storyId)
        if db_admin is not None:
            await _run_firestore(
                "firestore.delete_story_metadata",
                db_admin.collection("users").document(userId).collection("stories").document(storyId).delete,
                request_id=request_id,
            )
        if content_search_enabled():
            from app.services.search_service import forget_book
            await asyncio.to_thread(forget_book, userId, storyId)
    return JSONResponse({"status": "ok"})


def _delete_story_objects(userId: str, storyId: str, filename: Optional[str]):
    if filename:
        file_blob = storage.bucket().blob(f"users/{userId}/files/{filename}")
        if file_blob.exists():
            file_blob.delete()
        _invalidate_legacy_source_cache(userId, filename)
    storage.delete_prefix(f"users/{userId}/stories/{storyId}/")
    storage.delete_prefix(f"users/{userId}/images/{storyId}/")


@router.get("/api/stories/{userId}/{storyId}/export-text")
async def export_story_text(userId: str, storyId: str, request: Request):
    """Download the canonical TXT, rebuilding it from segments only as a fallback."""
    if not firebase_admin_initialized or db_admin is None:
        return JSONResponse({"error": "Firebase Admin not initialized"}, status_code=500)

    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error

    story_ref = db_admin.collection("users").document(userId).collection("stories").document(storyId)
    request_id = _request_id(request)
    story_doc = await _run_firestore("export.read_story_metadata", story_ref.get, request_id=request_id)
    if not story_doc.exists:
        return JSONResponse({"error": "Story not found"}, status_code=404)

    metadata = story_doc.to_dict() or {}
    filename = safe_export_filename(metadata, storyId)
    bucket = storage.bucket()
    master_path = metadata.get("masterPath") or f"users/{userId}/files/{metadata.get('filename', filename)}"
    master_blob = bucket.blob(master_path)

    if await _run_storage("export.master_exists", master_blob.exists, request_id=request_id):
        tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".txt")
        tmp_path = tmp.name
        tmp.close()
        try:
            await _run_storage(
                "export.download_master", master_blob.download_to_filename, tmp_path, request_id=request_id
            )
        except Exception as exc:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
            return JSONResponse({"error": f"Unable to read source file: {exc}"}, status_code=502)
        headers = {
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
            "X-Export-Source": "master"
        }
        return StreamingResponse(_iter_temp_file(tmp_path), media_type="text/plain; charset=utf-8", headers=headers)

    segments_count = int(metadata.get("segmentsCount") or 0)
    if not metadata.get("isSegmented") or segments_count <= 0:
        return JSONResponse({"error": "Source text file not found"}, status_code=404)

    segment_blobs = []
    segment_version = int(metadata.get("segmentFormatVersion") or 0)
    for segment_index in range(segments_count):
        blob = bucket.blob(segment_blob_path(userId, storyId, segment_index, segment_version))
        if not await _run_storage("export.segment_exists", blob.exists, request_id=request_id):
            return JSONResponse({
                "error": "Book segments are incomplete",
                "missingSegment": segment_index
            }, status_code=409)
        segment_blobs.append(blob)

    for segment_index, blob in enumerate(segment_blobs):
        try:
            await _run_storage(
                "export.validate_segment", lambda: json.loads(blob.download_as_text()), request_id=request_id
            )
        except Exception as exc:
            logger.error("[Export] Invalid segment %d: %s", segment_index, exc)
            return JSONResponse({
                "error": "Book segments are corrupted",
                "invalidSegment": segment_index
            }, status_code=409)

    def reconstructed_stream():
        first_chapter = True
        try:
            for blob in segment_blobs:
                data = json.loads(blob.download_as_text())
                for chapter in data:
                    if not first_chapter:
                        yield b"\n\n===\n\n"
                    title = str(chapter.get("title") or "Ch\u01b0\u01a1ng kh\u00f4ng t\u00ean").strip()
                    sentences = chapter.get("sentences") or []
                    text = title
                    if sentences:
                        text += "\n" + "\n".join(str(sentence) for sentence in sentences)
                    yield text.encode("utf-8")
                    first_chapter = False
                del data
                gc.collect()
        except Exception as exc:
            logger.error("[Export] Segment reconstruction failed: %s", exc)

    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
        "X-Export-Source": "reconstructed"
    }
    return StreamingResponse(reconstructed_stream(), media_type="text/plain; charset=utf-8", headers=headers)


@router.post("/api/get-chapter-sentences")
async def get_chapter_sentences(request: Request):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    form = await _read_form(request, MAX_CHAPTER_ID_FORM_BYTES, overhead=16 * 1024)
    if isinstance(form, JSONResponse):
        return form
    userId, filename = _form_text(form, "userId"), _form_text(form, "filename")
    if not userId or not filename:
        return JSONResponse({"error": "userId and filename are required"}, status_code=400)
    try:
        chapterIndex = _form_int(form, "chapterIndex")
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error

    request_id = _request_id(request)
    try:
        bucket = storage.bucket()
        blob_path = f"users/{userId}/files/{filename}"
        blob = bucket.blob(blob_path)
        cached_path = None
        is_cached = False
        try:
            cached_path, is_cached = await _run_storage(
                "storage.cache_legacy_chapter_source",
                _get_or_download_legacy_source,
                blob.download_to_filename,
                userId,
                filename,
                request_id=request_id,
            )
            chapters = await _run_blocking(
                "parse_legacy_chapter_source", parse_chapter_at_index, cached_path, chapterIndex,
                request_id=request_id,
            )
            if chapters:
                sentences = await _run_blocking(
                    "split_legacy_chapter", split_text_into_chunks,
                    chapters['content'], request_id=request_id
                )
                return JSONResponse({"sentences": sentences})
            else:
                return JSONResponse({"error": "Chapter index out of range"}, status_code=400)
        finally:
            if cached_path and not is_cached and os.path.exists(cached_path):
                os.remove(cached_path)
    except Exception as exc:
        if is_storage_not_found(exc):
            return JSONResponse({"error": "File not found"}, status_code=404)
        logger.exception("legacy_chapter_download_failed filename=%s chapter=%s", filename, chapterIndex)
        return JSONResponse({"error": "Chapter source unavailable", "retryable": True}, status_code=503)


async def _book_edit_response(operation) -> JSONResponse:
    try:
        return JSONResponse(await operation)
    except BookEditError as exc:
        return JSONResponse({"error": str(exc)}, status_code=exc.status_code)
    except Exception as exc:
        logger.exception("book_edit_failed")
        return JSONResponse({"error": str(exc)}, status_code=500)


@router.post("/api/delete-chapters")
async def delete_chapters(request: Request):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    form = await _read_form(request, MAX_DELETE_FORM_BYTES, overhead=16 * 1024)
    if isinstance(form, JSONResponse):
        return form
    userId, bookId, filename, indices = (_form_text(form, k) for k in ("userId", "bookId", "filename", "indices"))
    if not userId or not bookId or not filename or indices is None:
        return JSONResponse({"error": "userId, bookId, filename and indices are required"}, status_code=400)
    try:
        expectedTotal = _form_int(form, "expectedTotal", required=False)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)

    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error

    try:
        target_indices = json.loads(indices)
    except ValueError as e:
        return JSONResponse({"error": f"Invalid indices format: {e}"}, status_code=400)
    if not isinstance(target_indices, list):
        return JSONResponse({"error": "Indices must be a JSON array"}, status_code=400)
    if len(target_indices) > 200:
        return JSONResponse({"error": "Too many chapters selected"}, status_code=413)
    if any(not isinstance(index, int) or isinstance(index, bool) for index in target_indices):
        return JSONResponse({"error": "Indices must contain integers"}, status_code=400)

    return await _book_edit_response(
        delete_book_chapters(
            userId, bookId, filename, target_indices, request_id=_request_id(request), expected_total=expectedTotal
        )
    )


@router.post("/api/get-chapter-content")
async def get_chapter_content(request: Request):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    form = await _read_form(request, MAX_CHAPTER_ID_FORM_BYTES, overhead=16 * 1024)
    if isinstance(form, JSONResponse):
        return form
    userId, bookId, filename = _form_text(form, "userId"), _form_text(form, "bookId"), _form_text(form, "filename")
    if not userId or not filename:
        return JSONResponse({"error": "userId and filename are required"}, status_code=400)
    try:
        chapterIndex = _form_int(form, "chapterIndex")
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    return await _book_edit_response(
        read_book_chapter(userId, bookId or None, filename, chapterIndex, request_id=_request_id(request))
    )


@router.post("/api/update-chapter")
async def update_chapter(request: Request):
    caller_error = await _refuse_unauthenticated(request)
    if caller_error:
        return caller_error
    # A Vietnamese letter is 3 bytes in multipart and up to 9 in url-encoded bodies, so the cap follows the latter.
    form = await _read_form(request, 9 * MAX_NEW_CONTENT_CHARS + 4096, overhead=SMALL_FORM_OVERHEAD_BYTES)
    if isinstance(form, JSONResponse):
        return form
    userId, bookId, filename = _form_text(form, "userId"), _form_text(form, "bookId"), _form_text(form, "filename")
    newContent = _form_text(form, "newContent")
    if not userId or not bookId or not filename or newContent is None:
        return JSONResponse({"error": "userId, bookId, filename and newContent are required"}, status_code=400)
    try:
        chapterIndex = _form_int(form, "chapterIndex")
        expectedTotal = _form_int(form, "expectedTotal", required=False)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error
    if len(newContent) > MAX_NEW_CONTENT_CHARS:
        return JSONResponse({
            "error": f"newContent exceeds the {MAX_NEW_CONTENT_CHARS}-character limit"
        }, status_code=413)
    return await _book_edit_response(
        update_book_chapter(
            userId, bookId, filename, chapterIndex, newContent,
            request_id=_request_id(request), expected_total=expectedTotal,
        )
    )
