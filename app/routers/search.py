import asyncio
import json
import logging
import threading

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from app.core.database import db_admin, storage
from app.core.security import _authorization_error_async
from app.routers.books import _valid_story_id
from app.services import search_service

logger = logging.getLogger("cloud_tts_reader.search")

router = APIRouter(tags=["Search"])

MAX_CONCURRENT_SEARCHES = 2
MAX_BOOKS = 100
MAX_BODY_BYTES = 64 * 1024
DEFAULT_LIMIT = 50
MAX_LIMIT = 100
RETRY_AFTER_SECONDS = 2
DISCONNECT_POLL_SECONDS = 0.5

_active_users: set = set()


def _bad_request(message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=400)


def _is_encodable(text: str) -> bool:
    try:
        text.encode("utf-8")
        return True
    except UnicodeEncodeError:
        return False


@router.post("/api/search/content")
async def search_content(request: Request):
    # No account has an empty id, so a genuine caller gets 403 here and anyone else is refused before the body is read.
    caller_error = await _authorization_error_async(request, "")
    if caller_error and caller_error.status_code != 403:
        return caller_error
    raw = bytearray()
    try:
        async for chunk in request.stream():
            raw += chunk
            if len(raw) > MAX_BODY_BYTES:
                return JSONResponse({"error": "Request body is too large"}, status_code=413)
        body = json.loads(raw)
    except Exception:
        return _bad_request("Invalid JSON payload")
    if not isinstance(body, dict) or not isinstance(body.get("userId"), str) or not body["userId"]:
        return _bad_request("userId is required")
    user_id = body["userId"]
    auth_error = await _authorization_error_async(request, user_id)
    if auth_error:
        return auth_error

    query, book_ids, limit = body.get("query"), body.get("bookIds"), body.get("limit")
    if not isinstance(query, str) or not _is_encodable(query) or not 2 <= len(search_service._clean(query)) <= 100:
        return _bad_request("query must be 2 to 100 characters")
    if not isinstance(book_ids, list) or not 1 <= len(book_ids) <= MAX_BOOKS:
        return _bad_request(f"bookIds must list 1 to {MAX_BOOKS} books")
    if not all(_valid_story_id(book_id) and _is_encodable(book_id) for book_id in book_ids):
        return _bad_request("Invalid book id")
    if limit is None:
        limit = DEFAULT_LIMIT
    if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
        return _bad_request("limit must be a positive integer")
    if storage is None or db_admin is None:
        return JSONResponse({"error": "Storage backend is not configured"}, status_code=503)

    if user_id in _active_users or len(_active_users) >= MAX_CONCURRENT_SEARCHES:
        return JSONResponse(
            {"error": "Another search is already running", "retryable": True},
            status_code=429,
            headers={"Retry-After": str(RETRY_AFTER_SECONDS)},
        )
    _active_users.add(user_id)
    cancel = threading.Event()
    task = asyncio.create_task(search_service.search_books(
        user_id, list(dict.fromkeys(book_ids)), query, min(limit, MAX_LIMIT), cancel
    ))
    task.add_done_callback(lambda _: _active_users.discard(user_id))
    try:
        while not (await asyncio.wait({task}, timeout=DISCONNECT_POLL_SECONDS))[0]:
            if await request.is_disconnected():
                cancel.set()
        return JSONResponse(task.result(), headers={"Cache-Control": "private, no-store"})
    except search_service.SearchCancelled:
        return Response(status_code=499)
    finally:
        cancel.set()
