from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse, JSONResponse

from app.core import config
from app.core.security import _verify_bearer_token, _validate_text_size
from app.services.bambu_provider import (
    get_bambu_voices,
    is_bambu_enabled,
    is_bambu_ready,
)
from app.services.tts_service import synthesize_chunks

router = APIRouter(tags=["TTS"])

_EDGE_VOICES = [
    {"id": "vi-VN-HoaiMyNeural", "label": "Hoài My (Nữ - Việt Nam)"},
    {"id": "vi-VN-NamMinhNeural", "label": "Nam Minh (Nam - Việt Nam)"},
    {"id": "en-US-AriaNeural", "label": "Aria (Female - US)"},
    {"id": "en-US-GuyNeural", "label": "Guy (Male - US)"},
]


@router.get("/api/voices")
async def get_voices():
    bambu_enabled = is_bambu_enabled()
    bambu_voices = get_bambu_voices() if bambu_enabled else []
    default_voice = config.DEFAULT_TTS_VOICE
    if default_voice.startswith("bambu:") and not bambu_enabled:
        default_voice = "vi-VN-HoaiMyNeural"
    return {
        "default_voice": default_voice,
        "providers": {
            "edge": {
                "enabled": True,
                "voices": _EDGE_VOICES,
            },
            "bambu": {
                "enabled": bambu_enabled,
                "ready": is_bambu_ready(),
                "voices": bambu_voices,
            },
        }
    }


@router.get("/stream/audio")
async def stream_audio(request: Request, text: str, voice: str, rate: str = "+0%", pitch: str = "+0Hz", volume: str = "+0%"):
    if _verify_bearer_token(request.headers.get("authorization", "")) is None:
        return JSONResponse({"error": "Authentication required"}, status_code=401)
    text_error = _validate_text_size(text)
    if text_error:
        return text_error

    async def audio_generator():
        async for chunk in synthesize_chunks(text, voice, rate, pitch, volume):
            if chunk["type"] == "audio":
                yield chunk["data"]
    
    return StreamingResponse(audio_generator(), media_type="audio/mpeg")


@router.get("/stream/metadata")
async def stream_metadata(request: Request, text: str, voice: str, rate: str = "+0%", pitch: str = "+0Hz", volume: str = "+0%"):
    if _verify_bearer_token(request.headers.get("authorization", "")) is None:
        return JSONResponse({"error": "Authentication required"}, status_code=401)
    text_error = _validate_text_size(text)
    if text_error:
        return text_error

    metadata = []
    async for chunk in synthesize_chunks(text, voice, rate, pitch, volume):
        if chunk["type"] == "WordBoundary":
            metadata.append({
                "start": chunk["offset"] / 10_000_000,
                "duration": chunk["duration"] / 10_000_000,
                "text": chunk["text"]
            })
    return JSONResponse(metadata)
