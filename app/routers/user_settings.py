import math
from typing import Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.database import db_admin, firestore
from app.core.security import _authorization_error_async
from app.services.cache_service import _run_firestore

router = APIRouter(tags=["UserSettings"])

MIN_READING_SPEED = 0.5
MAX_READING_SPEED = 5.0


class UserSettingsPayload(BaseModel):
    speed: float = Field(..., ge=MIN_READING_SPEED, le=MAX_READING_SPEED)


def _normalize_speed(value) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num):
        return None
    clamped = max(MIN_READING_SPEED, min(MAX_READING_SPEED, num))
    return round(clamped, 2)


def _settings_doc_ref(user_id: str):
    return (
        db_admin.collection("users")
        .document(user_id)
        .collection("settings")
        .document("reader")
    )


def _request_id(request: Request) -> str:
    return request.headers.get("x-request-id", "")


@router.get("/api/users/{userId}/settings")
async def get_user_settings(request: Request, userId: str):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error

    if db_admin is None:
        return JSONResponse(
            {"speed": None, "exists": False},
            headers={"Cache-Control": "no-store"},
        )

    doc_ref = _settings_doc_ref(userId)
    doc = await _run_firestore(
        "firestore.read_user_settings", doc_ref.get, request_id=_request_id(request)
    )
    if not doc.exists:
        return JSONResponse(
            {"speed": None, "exists": False},
            headers={"Cache-Control": "no-store"},
        )

    data = doc.to_dict() or {}
    speed = _normalize_speed(data.get("speed"))
    return JSONResponse(
        {"speed": speed, "exists": speed is not None},
        headers={"Cache-Control": "no-store"},
    )


@router.put("/api/users/{userId}/settings")
async def update_user_settings(
    request: Request, userId: str, payload: UserSettingsPayload
):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error

    speed = _normalize_speed(payload.speed)
    if speed is None:
        return JSONResponse(
            {"error": "Invalid reading speed"},
            status_code=400,
        )

    if db_admin is None:
        return JSONResponse(
            {"error": "Database unavailable"},
            status_code=503,
        )

    doc_ref = _settings_doc_ref(userId)
    await _run_firestore(
        "firestore.write_user_settings",
        lambda: doc_ref.set(
            {
                "speed": speed,
                "updated_at": firestore.SERVER_TIMESTAMP,
            },
            merge=True,
        ),
        request_id=_request_id(request),
    )
    return JSONResponse(
        {"speed": speed, "saved": True},
        headers={"Cache-Control": "no-store"},
    )
