"""Optional FastAPI router serving /cosmos (Galaxy 3D & Ink Fluid Multiplayer).

Only imported and mounted when ENABLE_COSMOS=true (e.g. on Altare 4GB RAM).
Fly.io (256MB) and Botkeep never import this module or allocate memory for it.
"""
from __future__ import annotations

import asyncio
import hmac
import ipaddress
import json
import math
import os
import re
import time
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response

router = APIRouter(prefix="/cosmos", tags=["cosmos"])

_ROOT = Path(__file__).resolve().parent.parent.parent / "cosmos"
_PUBLIC_DIR = (_ROOT / "public").resolve()
_VENDOR_DIR = (_ROOT / "vendor").resolve()
_SEED_PATH = (_ROOT / "data" / "novels.seed.json").resolve()

_ROOM_RE = re.compile(r"^[a-z0-9_-]{1,24}$")
_MAX_ROOMS = 20
_MAX_CONNS_PER_IP = 5
_MAX_WS_PAYLOAD = 2048
_MAX_RING_BUFFER = 200
_REPLAY_MAX_AGE_MS = 15_000
_CLEAR_COOLDOWN_MS = 5_000
_BATCH_INTERVAL_SEC = 0.04
_MAX_WEBHOOK_BYTES = 16 * 1024
_MAX_SEEN_KEYS = 2000
_ALLOWED_MODES = {"ink", "firefly", "wave"}

_CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "connect-src 'self' ws: wss:; "
    "img-src 'self' data:; "
    "font-src 'self' data:; "
    "base-uri 'self'; "
    "object-src 'none'; "
    "frame-ancestors 'none'"
)

_SECURITY_HEADERS = {
    "Content-Security-Policy": _CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Cache-Control": "no-cache, must-revalidate",
}

_MIME_TYPES = {
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
}

_ALLOW_PUBLIC_FILES = {"index.html", "styles.css", "router.js", "galaxy.js", "ink.js"}
_ALLOW_VENDOR_FILES = {
    "three/build/three.module.js",
    "three/build/three.core.js",
    "three/examples/jsm/controls/OrbitControls.js",
    "gsap/index.js",
    "gsap/gsap-core.js",
    "gsap/CSSPlugin.js",
}


class _CosmosState:
    def __init__(self) -> None:
        self.started_at = time.time()
        self.novels: list[dict[str, Any]] = []
        self.novels_updated_at: str | None = None
        self.seen: OrderedDict[str, bool] = OrderedDict()
        self.rooms: dict[str, dict[str, Any]] = {}
        self.ip_counts: dict[str, int] = {}
        self.batch_task: asyncio.Task | None = None
        self._load_seed()

    def _load_seed(self) -> None:
        try:
            raw = json.loads(_SEED_PATH.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                self.novels = raw
                self.novels_updated_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        except Exception:
            self.novels = []

    def mark_seen(self, key: str) -> bool:
        if key in self.seen:
            self.seen.move_to_end(key)
            return False
        self.seen[key] = True
        while len(self.seen) > _MAX_SEEN_KEYS:
            self.seen.popitem(last=False)
        return True

    def upsert_novel(self, payload: dict[str, Any]) -> dict[str, Any]:
        host = str(payload.get("host", "other")).strip().lower()[:32]
        book_id = str(payload.get("bookId", payload.get("id", ""))).strip()[:120]
        nid = str(payload.get("id") or f"{host}:{book_id}")[:160]
        title = str(payload.get("title", "")).strip()[:240]
        url = str(payload.get("url", "")).strip()[:500]
        new_chapters = max(0, int(payload.get("newChapters", 0)))
        ts = str(payload.get("timestamp") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))[:40]
        chapters_in = payload.get("chapters")

        existing = next((n for n in self.novels if n.get("id") == nid or (book_id and n.get("bookId") == book_id)), None)
        if existing is not None:
            existing["title"] = title or existing.get("title", "")
            existing["host"] = host or existing.get("host", "other")
            if url:
                existing["url"] = url
            if isinstance(chapters_in, int) and chapters_in >= 0:
                existing["chapters"] = chapters_in
            elif new_chapters > 0:
                existing["chapters"] = int(existing.get("chapters", 0)) + new_chapters
            existing["newChapters"] = new_chapters
            existing["lastUpdatedAt"] = ts
            out = dict(existing)
        else:
            out = {
                "id": nid,
                "bookId": book_id or nid,
                "title": title,
                "host": host,
                "chapters": int(chapters_in) if isinstance(chapters_in, int) and chapters_in >= 0 else new_chapters,
                "newChapters": new_chapters,
                "tags": ["Mới cập nhật"],
                "url": url,
                "lastUpdatedAt": ts,
            }
            self.novels.insert(0, out)
        self.novels_updated_at = ts
        return out

    def get_room(self, room_id: str) -> dict[str, Any] | None:
        if room_id in self.rooms:
            return self.rooms[room_id]
        if len(self.rooms) >= _MAX_ROOMS:
            return None
        room = {
            "clients": {},
            "ring": [],
            "pending_strokes": [],
            "pending_cursors": {},
            "last_clear_ms": 0,
        }
        self.rooms[room_id] = room
        return room

    def ensure_batch_loop(self) -> None:
        if self.batch_task is None or self.batch_task.done():
            self.batch_task = asyncio.create_task(self._batch_loop())

    async def _batch_loop(self) -> None:
        while self.rooms:
            await asyncio.sleep(_BATCH_INTERVAL_SEC)
            for room_id in list(self.rooms.keys()):
                room = self.rooms.get(room_id)
                if not room:
                    continue
                if not room["clients"]:
                    self.rooms.pop(room_id, None)
                    continue
                if room["pending_strokes"]:
                    batch = room["pending_strokes"]
                    room["pending_strokes"] = []
                    await _broadcast(room, {"type": "ink:batch", "strokes": batch})
                if room["pending_cursors"]:
                    cursors = list(room["pending_cursors"].values())
                    room["pending_cursors"].clear()
                    await _broadcast(room, {"type": "ink:cursors", "cursors": cursors})
        self.batch_task = None


_STATE = _CosmosState()


def _safe_url(raw: str) -> bool:
    try:
        parsed = urlparse(raw)
        return parsed.scheme in ("http", "https") and bool(parsed.netloc)
    except Exception:
        return False


def _clamp_num(val: Any, lo: float, hi: float, default: float) -> float | None:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return default
    if not math.isfinite(val):
        return None
    return max(lo, min(hi, float(val)))


def _client_ip_ws(websocket: WebSocket) -> str:
    if os.getenv("TRUST_PROXY", "").strip().lower() in ("1", "true", "yes"):
        xff = websocket.headers.get("x-forwarded-for", "")
        if xff:
            candidate = xff.split(",")[-1].strip()
            try:
                ipaddress.ip_address(candidate)
                return candidate
            except ValueError:
                pass
    return websocket.client.host if websocket.client else "unknown"


async def _safe_send(ws: WebSocket, payload: dict[str, Any]) -> bool:
    try:
        await ws.send_text(json.dumps(payload, separators=(",", ":")))
        return True
    except Exception:
        return False


async def _broadcast(room: dict[str, Any], payload: dict[str, Any]) -> None:
    dead = []
    msg = json.dumps(payload, separators=(",", ":"))
    for cid, ws in list(room["clients"].items()):
        try:
            await ws.send_text(msg)
        except Exception:
            dead.append(cid)
    for cid in dead:
        room["clients"].pop(cid, None)


async def _broadcast_all(payload: dict[str, Any]) -> None:
    for room in list(_STATE.rooms.values()):
        await _broadcast(room, payload)


def _file_resp(path: Path) -> Response:
    media = _MIME_TYPES.get(path.suffix.lower(), "application/octet-stream")
    return FileResponse(path, media_type=media, headers=_SECURITY_HEADERS)


@router.get("")
async def cosmos_root_redirect() -> RedirectResponse:
    return RedirectResponse(url="/cosmos/galaxy", status_code=307)


@router.get("/")
@router.get("/galaxy")
@router.get("/ink")
async def cosmos_spa() -> Response:
    index_path = _PUBLIC_DIR / "index.html"
    if not index_path.is_file():
        return JSONResponse({"error": "cosmos index missing"}, status_code=404)
    return _file_resp(index_path)


@router.get("/healthz")
async def cosmos_healthz() -> JSONResponse:
    total_clients = sum(len(r["clients"]) for r in _STATE.rooms.values())
    return JSONResponse({
        "ok": True,
        "uptimeSec": int(time.time() - _STATE.started_at),
        "rooms": len(_STATE.rooms),
        "clients": total_clients,
        "novels": len(_STATE.novels),
        "mode": "fastapi-embedded",
    })


@router.get("/api/novels")
async def cosmos_novels() -> JSONResponse:
    return JSONResponse({"novels": _STATE.novels, "updatedAt": _STATE.novels_updated_at})


@router.post("/api/webhook/novel-update")
async def cosmos_webhook(request: Request) -> JSONResponse:
    secret = os.getenv("WEBHOOK_SECRET", "").strip()
    if not secret:
        return JSONResponse({"error": "webhook disabled"}, status_code=503)
    provided = request.headers.get("x-webhook-secret", "")
    if not hmac.compare_digest(provided.encode("utf-8"), secret.encode("utf-8")):
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    body = await request.body()
    if len(body) > _MAX_WEBHOOK_BYTES:
        return JSONResponse({"error": "payload too large"}, status_code=413)
    try:
        payload = json.loads(body.decode("utf-8"))
    except Exception:
        return JSONResponse({"error": "invalid json"}, status_code=400)
    if not isinstance(payload, dict):
        return JSONResponse({"error": "invalid payload"}, status_code=400)
    url = str(payload.get("url", "")).strip()
    if url and not _safe_url(url):
        return JSONResponse({"error": "invalid url scheme"}, status_code=400)
    title = str(payload.get("title", "")).strip()
    if not title:
        return JSONResponse({"error": "title required"}, status_code=400)

    host = str(payload.get("host", "other")).strip().lower()
    book_id = str(payload.get("bookId", payload.get("id", ""))).strip()
    ts = str(payload.get("timestamp", ""))
    dedup_key = f"{host}|{book_id}|{ts}"
    if not _STATE.mark_seen(dedup_key):
        return JSONResponse({"ok": True, "duplicate": True})

    novel = _STATE.upsert_novel(payload)
    await _broadcast_all({"type": "novel:updated", "novel": novel})
    return JSONResponse({"ok": True, "novel": novel})


@router.post("/api/dev/mock-update")
async def cosmos_mock_update() -> JSONResponse:
    if os.getenv("COSMOS_DEV_MODE", "").strip().lower() not in ("1", "true", "yes"):
        return JSONResponse({"error": "disabled"}, status_code=404)
    if not _STATE.novels:
        return JSONResponse({"error": "no novels"}, status_code=404)
    sample = dict(_STATE.novels[int(time.time()) % len(_STATE.novels)])
    sample["newChapters"] = 2
    sample["lastUpdatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    await _broadcast_all({"type": "novel:updated", "novel": sample})
    return JSONResponse({"ok": True, "novel": sample})


@router.get("/vendor/{file_path:path}")
async def cosmos_vendor(file_path: str) -> Response:
    norm = file_path.strip("/")
    if norm not in _ALLOW_VENDOR_FILES:
        return JSONResponse({"error": "not found"}, status_code=404)
    target = (_VENDOR_DIR / norm).resolve()
    if not str(target).startswith(str(_VENDOR_DIR)) or not target.is_file():
        return JSONResponse({"error": "not found"}, status_code=404)
    return _file_resp(target)


@router.get("/{file_name}")
async def cosmos_public_file(file_name: str) -> Response:
    if file_name not in _ALLOW_PUBLIC_FILES:
        return JSONResponse({"error": "not found"}, status_code=404)
    target = (_PUBLIC_DIR / file_name).resolve()
    if not str(target).startswith(str(_PUBLIC_DIR)) or not target.is_file():
        return JSONResponse({"error": "not found"}, status_code=404)
    return _file_resp(target)


@router.websocket("/ws")
async def cosmos_ws(websocket: WebSocket) -> None:
    room_id = websocket.query_params.get("room", "default")
    if not _ROOM_RE.match(room_id):
        await websocket.close(code=1008)
        return

    ip = _client_ip_ws(websocket)
    cur_ip = _STATE.ip_counts.get(ip, 0)
    if cur_ip >= _MAX_CONNS_PER_IP:
        await websocket.close(code=1013)
        return

    room = _STATE.get_room(room_id)
    if room is None:
        await websocket.close(code=1013)
        return

    await websocket.accept()
    _STATE.ip_counts[ip] = cur_ip + 1
    cid = uuid.uuid4().hex[:10]
    room["clients"][cid] = websocket
    _STATE.ensure_batch_loop()

    now_ms = int(time.time() * 1000)
    replay = [s for s in room["ring"] if now_ms - s.get("ts", 0) <= _REPLAY_MAX_AGE_MS]
    await _safe_send(websocket, {
        "type": "welcome",
        "clientId": cid,
        "room": room_id,
        "online": len(room["clients"]),
        "inkReplay": replay,
        "novelsUpdatedAt": _STATE.novels_updated_at,
    })
    await _broadcast(room, {"type": "presence", "online": len(room["clients"])})

    tokens = 30.0
    last_refill = time.monotonic()

    try:
        while True:
            raw = await websocket.receive_text()
            if len(raw) > _MAX_WS_PAYLOAD:
                await websocket.close(code=1009)
                break

            tnow = time.monotonic()
            tokens = min(30.0, tokens + max(0.0, tnow - last_refill) * 30.0)
            last_refill = tnow
            if tokens < 1.0:
                continue
            tokens -= 1.0

            try:
                msg = json.loads(raw)
            except Exception:
                continue
            if not isinstance(msg, dict):
                continue

            mtype = msg.get("type")
            ts_ms = int(time.time() * 1000)
            if mtype == "ink:stroke":
                x = _clamp_num(msg.get("x"), 0.0, 1.0, 0.5)
                y = _clamp_num(msg.get("y"), 0.0, 1.0, 0.5)
                vx = _clamp_num(msg.get("vx"), -1.0, 1.0, 0.0)
                vy = _clamp_num(msg.get("vy"), -1.0, 1.0, 0.0)
                hue = _clamp_num(msg.get("hue"), 0.0, 360.0, 190.0)
                radius = _clamp_num(msg.get("radius"), 0.005, 0.2, 0.04)
                mode = msg.get("mode") if msg.get("mode") in _ALLOWED_MODES else "ink"
                if None in (x, y, vx, vy, hue, radius):
                    continue
                stroke = {"cid": cid, "x": x, "y": y, "vx": vx, "vy": vy, "hue": hue, "radius": radius, "mode": mode, "ts": ts_ms}
                room["pending_strokes"].append(stroke)
                room["ring"].append(stroke)
                if len(room["ring"]) > _MAX_RING_BUFFER:
                    room["ring"] = room["ring"][-_MAX_RING_BUFFER:]
            elif mtype == "ink:cursor":
                x = _clamp_num(msg.get("x"), 0.0, 1.0, 0.5)
                y = _clamp_num(msg.get("y"), 0.0, 1.0, 0.5)
                hue = _clamp_num(msg.get("hue"), 0.0, 360.0, 190.0)
                if None in (x, y, hue):
                    continue
                room["pending_cursors"][cid] = {"cid": cid, "x": x, "y": y, "hue": hue}
            elif mtype == "ink:clear":
                elapsed = ts_ms - room["last_clear_ms"]
                if elapsed < _CLEAR_COOLDOWN_MS:
                    await _safe_send(websocket, {"type": "ink:clear:denied", "retryAfterMs": _CLEAR_COOLDOWN_MS - elapsed})
                else:
                    room["last_clear_ms"] = ts_ms
                    room["ring"].clear()
                    room["pending_strokes"].clear()
                    await _broadcast(room, {"type": "ink:clear", "cid": cid, "ts": ts_ms})
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        room["clients"].pop(cid, None)
        room["pending_cursors"].pop(cid, None)
        remaining = _STATE.ip_counts.get(ip, 1) - 1
        if remaining <= 0:
            _STATE.ip_counts.pop(ip, None)
        else:
            _STATE.ip_counts[ip] = remaining
        if room["clients"]:
            await _broadcast(room, {"type": "ink:cursor:leave", "cid": cid})
            await _broadcast(room, {"type": "presence", "online": len(room["clients"])})
