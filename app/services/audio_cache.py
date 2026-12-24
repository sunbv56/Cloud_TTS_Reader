"""On-disk audio cache helpers shared by the TTS providers."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import struct
import tempfile
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor

logger = logging.getLogger("cloud_tts_reader")

_TMP_PREFIX = ".tmp_"
_STALE_TMP_SECONDS = 3600
_PREFIX = struct.Struct(">II")


def write_atomic(path: str, data: bytes) -> None:
    subdir = os.path.dirname(path)
    os.makedirs(subdir, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=_TMP_PREFIX, dir=subdir)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp_path, path)
    except BaseException:
        _unlink_quietly(tmp_path)
        raise


def _unlink_quietly(path: str) -> bool:
    try:
        os.unlink(path)
        return True
    except OSError:
        return False


def prune(cache_dir: str, max_bytes: int, suffix: str) -> int:
    """Delete the least recently used entries down to 80% of max_bytes once
    the total exceeds it. Returns the bytes left in the cache."""
    entries: list[tuple[float, int, str]] = []
    total = 0
    stale_before = time.time() - _STALE_TMP_SECONDS
    for root, _dirs, files in os.walk(cache_dir):
        for name in files:
            is_tmp = name.startswith(_TMP_PREFIX)
            if not is_tmp and (name.startswith(".") or not name.endswith(suffix)):
                continue
            full = os.path.join(root, name)
            try:
                st = os.stat(full)
            except OSError:
                continue
            if is_tmp:
                if st.st_mtime < stale_before:
                    _unlink_quietly(full)
                continue
            total += st.st_size
            entries.append((st.st_mtime, st.st_size, full))
    if total <= max_bytes:
        return total
    target = int(max_bytes * 0.8)
    entries.sort(key=lambda item: item[0])
    for _mtime, size, path in entries:
        if total <= target:
            break
        if _unlink_quietly(path):
            total -= size
    return total


def _encode(chunks: list[dict]) -> bytes:
    layout = [len(c["data"]) if c["type"] == "audio" else c for c in chunks]
    header = json.dumps(layout, ensure_ascii=False).encode("utf-8")
    body = header + b"".join(c["data"] for c in chunks if c["type"] == "audio")
    return _PREFIX.pack(zlib.crc32(body), len(header)) + body


def _decode(blob: bytes) -> list[dict]:
    if len(blob) < _PREFIX.size:
        raise ValueError("truncated entry")
    checksum, header_len = _PREFIX.unpack_from(blob)
    if zlib.crc32(memoryview(blob)[_PREFIX.size:]) != checksum:
        raise ValueError("checksum mismatch")
    pos = _PREFIX.size + header_len
    chunks = []
    for item in json.loads(blob[_PREFIX.size:pos]):
        if isinstance(item, int):
            chunks.append({"type": "audio", "data": blob[pos:pos + item]})
            pos += item
        else:
            chunks.append(item)
    return chunks


class ChunkCache:
    """Caches the chunk list (audio and word boundaries) of a synthesized piece."""

    SUFFIX = ".chunks"
    MAX_PENDING_WRITES = 8  # each one keeps a piece's audio in RAM

    def __init__(self, cache_dir: str, max_bytes: int):
        self._dir = cache_dir
        self._max_bytes = max_bytes
        self._bytes_until_scan = 0
        self._pending = threading.BoundedSemaphore(self.MAX_PENDING_WRITES)
        self._writer = ThreadPoolExecutor(max_workers=1, thread_name_prefix="tts-cache")

    def _path(self, key: tuple) -> str:
        digest = hashlib.sha256(json.dumps(key).encode("utf-8")).hexdigest()
        return os.path.join(self._dir, digest[:2], f"{digest}{self.SUFFIX}")

    def load(self, key: tuple) -> list[dict] | None:
        path = self._path(key)
        try:
            with open(path, "rb") as f:
                chunks = _decode(f.read())
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as exc:
            logger.warning("[TTS] Dropping unreadable cache entry %s: %s", path, exc)
            _unlink_quietly(path)
            return None
        try:
            os.utime(path, None)
        except OSError:
            pass
        return chunks

    def store_later(self, key: tuple, chunks: list[dict]) -> None:
        """Write in the background so playback never waits for the disk; the
        entry is skipped when the disk cannot keep up."""
        if not self._pending.acquire(blocking=False):
            return
        try:
            self._writer.submit(self._store, key, chunks)
        except RuntimeError:  # interpreter is shutting down
            self._pending.release()

    def _store(self, key: tuple, chunks: list[dict]) -> None:
        try:
            blob = _encode(chunks)
            write_atomic(self._path(key), blob)
            self._prune_if_due(len(blob))
        except Exception as exc:
            logger.warning("[TTS] Failed to write cache entry: %s", exc)
        finally:
            self._pending.release()

    def _prune_if_due(self, written: int) -> None:
        if self._max_bytes <= 0:
            return
        self._bytes_until_scan -= written
        if self._bytes_until_scan > 0:
            return
        total = prune(self._dir, self._max_bytes, self.SUFFIX)
        # Rescan at least every 10% of the cap: other processes may write here too.
        self._bytes_until_scan = min(self._max_bytes - total, self._max_bytes // 10)
