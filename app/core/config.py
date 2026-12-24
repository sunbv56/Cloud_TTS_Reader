import os
import logging
from dotenv import load_dotenv

load_dotenv()  # Load variables from .env if it exists

logger = logging.getLogger("cloud_tts_reader")

# Directory paths
BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
STATIC_DIR = os.path.join(BASE_DIR, "static")

# Ensure static directory exists
if not os.path.exists(STATIC_DIR):
    os.makedirs(STATIC_DIR, exist_ok=True)

# Edge-TTS Worker counts
NUM_WORKERS = 2

# Resource limits intentionally conservative for 256 MB Fly.io VM
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_BYTES", str(25 * 1024 * 1024)))
MAX_APPEND_BYTES = int(os.getenv("MAX_APPEND_BYTES", str(10 * 1024 * 1024)))
MAX_APPEND_CHAPTERS = int(os.getenv("MAX_APPEND_CHAPTERS", "1000"))
MAX_TTS_TEXT_CHARS = int(os.getenv("MAX_TTS_TEXT_CHARS", "5000"))
MAX_DOWNLOAD_CHAPTERS = int(os.getenv("MAX_DOWNLOAD_CHAPTERS", "5"))
MAX_DOWNLOAD_SENTENCES = int(os.getenv("MAX_DOWNLOAD_SENTENCES", "50000"))

try:
    MAX_WS_WORKERS = max(1, min(50, int(os.getenv("MAX_WS_WORKERS", "50"))))
    MAX_WS_QUEUE = max(8, min(200, int(os.getenv("MAX_WS_QUEUE", "100"))))
except (TypeError, ValueError):
    MAX_WS_WORKERS = 50
    MAX_WS_QUEUE = 100

MAX_WS_PER_USER = 1
MAX_NEW_CONTENT_CHARS = int(os.getenv("MAX_NEW_CONTENT_CHARS", "1000000"))
TTS_CHUNK_TIMEOUT_SECONDS = float(os.getenv("TTS_CHUNK_TIMEOUT_SECONDS", "30"))


def _normalize_proxy(raw: str) -> str | None:
    """Accept a full proxy URL or the vendor format ip:port[:user:pass]."""
    raw = (raw or "").strip()
    if not raw:
        return None
    if "://" in raw:
        return raw
    parts = raw.split(":")
    if len(parts) == 4:
        ip, port, user, password = parts
        return f"http://{user}:{password}@{ip}:{port}"
    if len(parts) == 2:
        return f"http://{raw}"
    logger.warning("[Config] EDGE_TTS_PROXY has an unrecognized format; ignoring it")
    return None


EDGE_TTS_PROXY_ENABLED = os.getenv("EDGE_TTS_PROXY_ENABLED", "0").strip().lower() in ("1", "true", "yes")
EDGE_TTS_PROXY = _normalize_proxy(os.getenv("EDGE_TTS_PROXY", "")) if EDGE_TTS_PROXY_ENABLED else None
EDGE_TTS_ATTEMPTS = max(1, int(os.getenv("EDGE_TTS_ATTEMPTS", "2")))
# Start a parallel Edge attempt (alternating direct/proxy) when the current one
# has produced no audio after this many seconds.
EDGE_TTS_HEDGE_SECONDS = float(os.getenv("EDGE_TTS_HEDGE_SECONDS", "1.5"))
# Paragraphs longer than this are synthesized as parallel sentence pieces.
EDGE_TTS_PIECE_CHARS = int(os.getenv("EDGE_TTS_PIECE_CHARS", "180"))
# The first piece is kept shorter so streamed playback starts sooner.
EDGE_TTS_FIRST_PIECE_CHARS = int(os.getenv("EDGE_TTS_FIRST_PIECE_CHARS", "100"))
GTTS_FALLBACK = os.getenv("GTTS_FALLBACK", "0").strip().lower() in ("1", "true", "yes")
BAMBU_ENABLED = os.getenv("BAMBU_ENABLED", "0").strip().lower() in ("1", "true", "yes")
BAMBU_MODEL_DIR = os.getenv("BAMBU_MODEL_DIR", "").strip()
BAMBU_CACHE_DIR = os.getenv("BAMBU_CACHE_DIR", "").strip()
BAMBU_CACHE_MAX_BYTES = int(os.getenv("BAMBU_CACHE_MAX_BYTES", str(3 * 1024 * 1024 * 1024)))
BAMBU_NUM_THREADS = max(1, int(os.getenv("BAMBU_NUM_THREADS", "1")))
BAMBU_MAX_CONCURRENCY = max(1, int(os.getenv("BAMBU_MAX_CONCURRENCY", "1")))
BAMBU_AUTO_DOWNLOAD = os.getenv("BAMBU_AUTO_DOWNLOAD", "1").strip().lower() in ("1", "true", "yes")
DEFAULT_TTS_VOICE = os.getenv("DEFAULT_TTS_VOICE", "vi-VN-HoaiMyNeural").strip() or "vi-VN-HoaiMyNeural"
MAX_IMAGE_BYTES = int(os.getenv("MAX_IMAGE_BYTES", str(150 * 1024)))


def content_search_enabled() -> bool:
    return os.getenv("ENABLE_CONTENT_SEARCH", "").strip().lower() in ("1", "true", "yes")


CONTENT_SEARCH_CACHE_DIR = os.getenv("CONTENT_SEARCH_CACHE_DIR", "").strip()
CONTENT_SEARCH_CACHE_MAX_BYTES = int(os.getenv("CONTENT_SEARCH_CACHE_MAX_BYTES", str(1024 * 1024 * 1024)))

# Segmentation settings
SEGMENT_CHAPTER_SIZE = 50
SEGMENT_FORMAT_VERSION = 2
MAX_IMPORT_CONCURRENCY = 1
IMPORT_RETRY_AFTER_SECONDS = int(os.getenv("IMPORT_RETRY_AFTER_SECONDS", "15"))

try:
    STORAGE_IO_CONCURRENCY = max(1, min(8, int(os.getenv("STORAGE_IO_CONCURRENCY", "4"))))
    FIRESTORE_IO_CONCURRENCY = max(1, min(8, int(os.getenv("FIRESTORE_IO_CONCURRENCY", "4"))))
except ValueError:
    STORAGE_IO_CONCURRENCY = 4
    FIRESTORE_IO_CONCURRENCY = 4

# Firebase ID tokens clock skew tolerance (Firebase Admin strictly enforces max 60s)
FIREBASE_CLOCK_SKEW_SECONDS = max(
    0, min(60, int(os.getenv("FIREBASE_CLOCK_SKEW_SECONDS", "60")))
)

ALLOWED_BOOK_EXTENSIONS = {".txt", ".epub", ".pdf"}
ALLOWED_BOOK_CONTENT_TYPES = {
    "text/plain", "application/octet-stream", "",
    "application/epub+zip", "application/zip", "application/x-zip-compressed",
    "application/pdf",
}

# Legacy cache settings
LEGACY_SOURCE_CACHE_MAX_FILES = 2
LEGACY_SOURCE_CACHE_MAX_BYTES = 128 * 1024 * 1024
