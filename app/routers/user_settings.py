import math
from typing import Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.database import db_admin, firestore
from app.core.security import _authorization_error_async, _request_id
from app.services.cache_service import _run_firestore

router = APIRouter(tags=["UserSettings"])

MIN_READING_SPEED = 0.5
MAX_READING_SPEED = 5.0


class UserSettingsPayload(BaseModel):
    speed: Optional[float] = Field(
        default=None, ge=MIN_READING_SPEED, le=MAX_READING_SPEED
    )
    onboarding_completed: Optional[bool] = None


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


async def _has_existing_account_activity(user_id: str, request_id: str) -> bool:
    user_ref = db_admin.collection("users").document(user_id)
    for collection_name in ("stories", "progress"):
        docs = await _run_firestore(
            f"firestore.check_user_{collection_name}",
            lambda col=collection_name: list(
                user_ref.collection(col).limit(1).get()
            ),
            request_id=request_id,
        )
        if docs:
            return True
    return False


@router.get("/api/users/{userId}/settings")
async def get_user_settings(request: Request, userId: str):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error

    if db_admin is None:
        return JSONResponse(
            {"speed": None, "exists": False, "onboarding_completed": None},
            headers={"Cache-Control": "no-store"},
        )

    req_id = _request_id(request)
    doc_ref = _settings_doc_ref(userId)
    doc = await _run_firestore(
        "firestore.read_user_settings", doc_ref.get, request_id=req_id
    )
    data = (doc.to_dict() or {}) if doc.exists else {}
    speed = _normalize_speed(data.get("speed"))
    raw_onboarding = data.get("onboarding_completed")

    if isinstance(raw_onboarding, bool):
        onboarding_completed = raw_onboarding
    else:
        is_existing = (speed is not None) or await _has_existing_account_activity(
            userId, req_id
        )
        onboarding_completed = is_existing
        if is_existing:
            try:
                await _run_firestore(
                    "firestore.backfill_user_onboarding",
                    lambda: doc_ref.set(
                        {
                            "onboarding_completed": True,
                            "updated_at": firestore.SERVER_TIMESTAMP,
                        },
                        merge=True,
                    ),
                    request_id=req_id,
                )
            except Exception:
                pass

    return JSONResponse(
        {
            "speed": speed,
            "exists": speed is not None,
            "onboarding_completed": onboarding_completed,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.put("/api/users/{userId}/settings")
async def update_user_settings(
    request: Request, userId: str, payload: UserSettingsPayload
):
    auth_error = await _authorization_error_async(request, userId)
    if auth_error:
        return auth_error

    if payload.speed is None and payload.onboarding_completed is None:
        return JSONResponse(
            {"error": "No settings provided"},
            status_code=400,
        )

    speed: Optional[float] = None
    updates = {"updated_at": firestore.SERVER_TIMESTAMP}
    if payload.speed is not None:
        speed = _normalize_speed(payload.speed)
        if speed is None:
            return JSONResponse(
                {"error": "Invalid reading speed"},
                status_code=400,
            )
        updates["speed"] = speed

    if payload.onboarding_completed is not None:
        updates["onboarding_completed"] = bool(payload.onboarding_completed)

    if db_admin is None:
        return JSONResponse(
            {"error": "Database unavailable"},
            status_code=503,
        )

    doc_ref = _settings_doc_ref(userId)
    await _run_firestore(
        "firestore.write_user_settings",
        lambda: doc_ref.set(updates, merge=True),
        request_id=_request_id(request),
    )
    return JSONResponse(
        {
            "speed": speed,
            "onboarding_completed": payload.onboarding_completed,
            "saved": True,
        },
        headers={"Cache-Control": "no-store"},
    )
