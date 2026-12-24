"""Isolated Bambu Breeze ONNX TTS provider.

All heavy dependencies (onnxruntime, numpy, soundfile, huggingface_hub,
filelock) are imported lazily inside functions so the default Edge TTS
deployment keeps its low startup footprint when BAMBU_ENABLED is off.
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import io
import logging
import os
import re
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import AsyncGenerator
from weakref import WeakKeyDictionary

from app.core import config

logger = logging.getLogger("cloud_tts_reader")

BAMBU_VOICE_PREFIX = "bambu:"
BAMBU_REPO_ID = "Achilles822/bambu-breeze"
BAMBU_SAMPLE_RATE = 24000
BAMBU_PLBERT_TOKEN_LIMIT = 510
BAMBU_FIRST_PIECE_CHARS = 80
BAMBU_PIECE_CHARS = 140
BAMBU_MAX_SPLIT_TOKENS = 160
BAMBU_MIN_PIECE_WORDS = 5

_SENTENCE_END = re.compile(r"(?<=[.!?…;:])\s+")
_CLAUSE_END = re.compile(r"(?<=[,，—–])\s+")
_HAS_SPEECH = re.compile(r"\w")

BAMBU_VOICES: list[dict[str, str]] = [
    {
        "id": "bambu:vi_nu2_bac",
        "voice_key": "vi_nu2_bac",
        "label": "An Nhiên (Nữ - Bắc)",
        "gender": "female",
        "accent": "north",
    },
    {
        "id": "bambu:vi_nu1_bac",
        "voice_key": "vi_nu1_bac",
        "label": "Bảo Ngọc (Nữ - Bắc)",
        "gender": "female",
        "accent": "north",
    },
    {
        "id": "bambu:vi_nu4_bac",
        "voice_key": "vi_nu4_bac",
        "label": "Khánh Linh (Nữ - Bắc)",
        "gender": "female",
        "accent": "north",
    },
    {
        "id": "bambu:vi_nam1_bac",
        "voice_key": "vi_nam1_bac",
        "label": "Nhật Minh (Nam - Bắc)",
        "gender": "male",
        "accent": "north",
    },
    {
        "id": "bambu:vi_nam2_bac",
        "voice_key": "vi_nam2_bac",
        "label": "Gia Huy (Nam - Bắc)",
        "gender": "male",
        "accent": "north",
    },
    {
        "id": "bambu:vi_nam4_bac",
        "voice_key": "vi_nam4_bac",
        "label": "Thanh Phong (Nam - Bắc)",
        "gender": "male",
        "accent": "north",
    },
    {
        "id": "bambu:vi_nam10_bac",
        "voice_key": "vi_nam10_bac",
        "label": "Hoàng Long (Nam - Bắc)",
        "gender": "male",
        "accent": "north",
    },
    {
        "id": "bambu:vi_nu6_nam",
        "voice_key": "vi_nu6_nam",
        "label": "Tường Vy (Nữ - Nam)",
        "gender": "female",
        "accent": "south",
    },
    {
        "id": "bambu:vi_nam7_nam",
        "voice_key": "vi_nam7_nam",
        "label": "Anh Khoa (Nam - Nam)",
        "gender": "male",
        "accent": "south",
    },
    {
        "id": "bambu:vi_nam8_nam",
        "voice_key": "vi_nam8_nam",
        "label": "Tuấn Kiệt (Nam - Nam)",
        "gender": "male",
        "accent": "south",
    },
    {
        "id": "bambu:vi_thanhoa_v2",
        "voice_key": "vi_thanhoa_v2",
        "label": "Thần Hỏa v2 (Nam - Bắc)",
        "gender": "male",
        "accent": "north",
        "synth_model": "bambu_synth_thanhoa_v2.onnx",
        "hf_repo": "sunbv56/bambu-thanhoa-v2",
    },
    {
        "id": "bambu:vi_thanhoa_v3",
        "voice_key": "vi_thanhoa_v3",
        "label": "Thần Hỏa v3 (Nam - Bắc)",
        "gender": "male",
        "accent": "north",
        "synth_model": "bambu_synth_thanhoa_v3.onnx",
        "hf_repo": "sunbv56/bambu-thanhoa-v3",
    },
]

_VOICE_BY_ID: dict[str, dict[str, str]] = {v["id"]: v for v in BAMBU_VOICES}
_RATE_RE = re.compile(r"^\s*([+-]?\d+(?:\.\d+)?)\s*%?\s*$")

_init_lock = threading.Lock()
_bambu_base = None
_split_sentences_fn = None
_encode_ids_fn = None
_loaded_model_dir: str | None = None
_loaded_bert_fp: str | None = None

_synth_lock = threading.Lock()
_synth_cache: dict[tuple[str, str], tuple[str, object]] = {}

_voice_lock = threading.Lock()
_voice_cache: dict[tuple[str, str], tuple[str, object]] = {}

_custom_dl_lock = threading.Lock()
_custom_dl_inflight: set[tuple[str, str]] = set()
_custom_dl_retry_after: dict[tuple[str, str], float] = {}
_CUSTOM_DL_RETRY_COOLDOWN_SEC = 120.0
_INTERNAL_VOICE_KEYS = frozenset({"synth_model", "hf_repo"})

_cache_prune_lock = threading.Lock()

_executor_lock = threading.Lock()
_executor: ThreadPoolExecutor | None = None
_executor_workers: int | None = None

_sem_lock = threading.Lock()
_loop_semaphores: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = WeakKeyDictionary()


def is_bambu_voice(voice: str) -> bool:
    return isinstance(voice, str) and voice.startswith(BAMBU_VOICE_PREFIX)


def is_bambu_enabled() -> bool:
    return bool(config.BAMBU_ENABLED)


def _has_required_model_files(model_dir: str) -> bool:
    onnx_dir = os.path.join(model_dir, "onnx")
    code_dir = os.path.join(model_dir, "code")
    code_src_dir = os.path.join(code_dir, "src")
    return (
        os.path.isfile(os.path.join(onnx_dir, "bambu_bert.onnx"))
        and os.path.isfile(os.path.join(onnx_dir, "bambu_synth.onnx"))
        and os.path.isdir(os.path.join(model_dir, "voices"))
        and (
            os.path.isfile(os.path.join(code_dir, "bambu_onnx.py"))
            or os.path.isfile(os.path.join(code_src_dir, "bambu_onnx.py"))
        )
    )


def _file_fingerprint(path: str) -> str:
    try:
        st = os.stat(path)
        return f"{st.st_size}:{st.st_mtime_ns}"
    except OSError:
        return ""


def is_bambu_ready() -> bool:
    if not is_bambu_enabled() or not config.BAMBU_MODEL_DIR:
        return False
    if _bambu_base is not None and _loaded_model_dir == config.BAMBU_MODEL_DIR:
        return True
    return _has_required_model_files(config.BAMBU_MODEL_DIR)


def _is_nonempty_file(path: str) -> bool:
    try:
        return os.path.isfile(path) and os.path.getsize(path) > 0
    except OSError:
        return False


def _has_voice_assets(model_dir: str, voice_entry: dict[str, str]) -> bool:
    synth_model = voice_entry.get("synth_model")
    if not synth_model:
        return True
    if not model_dir:
        return False
    voice_path = os.path.join(model_dir, "voices", f"{voice_entry['voice_key']}.npy")
    synth_path = os.path.join(model_dir, "onnx", synth_model)
    return _is_nonempty_file(voice_path) and _is_nonempty_file(synth_path)


def _ensure_custom_voice_downloaded(model_dir: str, voice_entry: dict[str, str]) -> None:
    hf_repo = voice_entry.get("hf_repo")
    synth_model = voice_entry.get("synth_model")
    if not hf_repo or not synth_model or not model_dir or not config.BAMBU_AUTO_DOWNLOAD:
        return
    if _has_voice_assets(model_dir, voice_entry):
        return
    os.makedirs(model_dir, exist_ok=True)
    from filelock import FileLock
    from huggingface_hub import snapshot_download

    voice_key = voice_entry["voice_key"]
    lock_path = os.path.join(model_dir, f".bambu_{voice_key}_download.lock")
    with FileLock(lock_path):
        if _has_voice_assets(model_dir, voice_entry):
            return
        logger.info("[Bambu] Downloading custom voice %s from %s into %s", voice_key, hf_repo, model_dir)
        snapshot_download(
            repo_id=hf_repo,
            local_dir=model_dir,
            allow_patterns=[f"onnx/{synth_model}", f"voices/{voice_key}.npy"],
        )
        if not _has_voice_assets(model_dir, voice_entry):
            raise RuntimeError(
                f"Downloaded {hf_repo} but required files missing for voice {voice_key}"
            )
        logger.info("[Bambu] Finished downloading custom voice %s", voice_key)


def _start_custom_voice_download(model_dir: str, voice_entry: dict[str, str]) -> None:
    if not model_dir or not config.BAMBU_AUTO_DOWNLOAD or not voice_entry.get("hf_repo"):
        return
    key = (model_dir, voice_entry["id"])
    now = time.monotonic()
    with _custom_dl_lock:
        if key in _custom_dl_inflight:
            return
        if now < _custom_dl_retry_after.get(key, 0.0):
            return
        _custom_dl_inflight.add(key)

    def _run():
        failed = False
        try:
            _ensure_custom_voice_downloaded(model_dir, voice_entry)
        except Exception as exc:
            failed = True
            logger.warning("[Bambu] Background download failed for %s: %s", voice_entry["id"], exc)
        finally:
            with _custom_dl_lock:
                _custom_dl_inflight.discard(key)
                if failed:
                    _custom_dl_retry_after[key] = time.monotonic() + _CUSTOM_DL_RETRY_COOLDOWN_SEC
                else:
                    _custom_dl_retry_after.pop(key, None)

    threading.Thread(target=_run, name=f"bambu-dl-{voice_entry['voice_key']}", daemon=True).start()


def get_bambu_voices() -> list[dict]:
    model_dir = config.BAMBU_MODEL_DIR
    result = []
    for v in BAMBU_VOICES:
        if _has_voice_assets(model_dir, v):
            result.append({k: val for k, val in v.items() if k not in _INTERNAL_VOICE_KEYS})
        elif is_bambu_enabled() and model_dir and v.get("hf_repo") and config.BAMBU_AUTO_DOWNLOAD:
            _start_custom_voice_download(model_dir, v)
    return result


def parse_rate_to_speed(rate: str) -> float:
    if not rate or not isinstance(rate, str):
        return 1.0
    match = _RATE_RE.match(rate)
    if not match:
        return 1.0
    pct = float(match.group(1))
    return max(0.5, min(2.0, 1.0 + pct / 100.0))


def _get_executor() -> ThreadPoolExecutor:
    global _executor, _executor_workers
    workers = max(1, int(config.BAMBU_MAX_CONCURRENCY))
    with _executor_lock:
        if _executor is None or _executor_workers != workers:
            if _executor is not None:
                _executor.shutdown(wait=False)
            _executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="bambu-tts")
            _executor_workers = workers
        return _executor


def _get_cpu_semaphore() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    with _sem_lock:
        sem = _loop_semaphores.get(loop)
        if sem is None:
            sem = asyncio.Semaphore(max(1, int(config.BAMBU_MAX_CONCURRENCY)))
            _loop_semaphores[loop] = sem
        return sem


def _require_bambu_config() -> str:
    if not is_bambu_enabled():
        raise RuntimeError("Bambu TTS provider is disabled (BAMBU_ENABLED is off)")
    model_dir = config.BAMBU_MODEL_DIR
    if not model_dir:
        raise RuntimeError("BAMBU_MODEL_DIR is not configured")
    return model_dir


def _ensure_bambu_loaded():
    global _bambu_base, _split_sentences_fn, _encode_ids_fn, _loaded_model_dir, _loaded_bert_fp

    model_dir = _require_bambu_config()
    onnx_dir = os.path.join(model_dir, "onnx")
    bert_path = os.path.join(onnx_dir, "bambu_bert.onnx")
    bert_fp = _file_fingerprint(bert_path)

    with _init_lock:
        if (
            _bambu_base is not None
            and _split_sentences_fn is not None
            and _encode_ids_fn is not None
            and _loaded_model_dir == model_dir
            and _loaded_bert_fp == bert_fp
        ):
            return _bambu_base, _split_sentences_fn, _encode_ids_fn

        code_dir = os.path.join(model_dir, "code")
        code_src_dir = os.path.join(code_dir, "src")

        if not _has_required_model_files(model_dir):
            if not config.BAMBU_AUTO_DOWNLOAD:
                raise RuntimeError(
                    f"Bambu model files missing in {model_dir} and BAMBU_AUTO_DOWNLOAD is disabled"
                )
            os.makedirs(model_dir, exist_ok=True)
            from filelock import FileLock
            from huggingface_hub import snapshot_download

            lock_path = os.path.join(model_dir, ".bambu_download.lock")
            with FileLock(lock_path):
                if not _has_required_model_files(model_dir):
                    logger.info("[Bambu] Downloading %s into %s", BAMBU_REPO_ID, model_dir)
                    snapshot_download(
                        repo_id=BAMBU_REPO_ID,
                        local_dir=model_dir,
                        allow_patterns=[
                            "onnx/bambu_bert.onnx",
                            "onnx/bambu_synth.onnx",
                            "voices/*",
                            "code/**",
                        ],
                        ignore_patterns=["*.t7"],
                    )

        for path in (code_src_dir, code_dir):
            if path not in sys.path:
                sys.path.insert(0, path)

        import numpy as np
        import onnxruntime as ort
        from bambu_onnx import Bambu
        from may_kokoro.tokens import encode_ids
        from text_tools import split_sentences

        # Load only PL-BERT here so custom voices do not pay RAM for unused bambu_synth.onnx.
        so = ort.SessionOptions()
        threads = max(1, int(config.BAMBU_NUM_THREADS))
        so.intra_op_num_threads = threads
        base = object.__new__(Bambu)
        base.bert = ort.InferenceSession(bert_path, so, providers=["CPUExecutionProvider"])
        base.den = None
        base._den = lambda: None
        base.syn = None
        base.dt = np.float32

        if _loaded_model_dir != model_dir:
            with _synth_lock:
                _synth_cache.clear()
            with _voice_lock:
                _voice_cache.clear()

        _bambu_base = base
        _split_sentences_fn = split_sentences
        _encode_ids_fn = encode_ids
        _loaded_model_dir = model_dir
        _loaded_bert_fp = _file_fingerprint(bert_path)
        return _bambu_base, _split_sentences_fn, _encode_ids_fn


def _get_tts_for_voice(base_tts, model_dir: str, voice_entry: dict[str, str]):
    synth_model = voice_entry.get("synth_model") or "bambu_synth.onnx"
    if voice_entry.get("hf_repo") and not _has_voice_assets(model_dir, voice_entry):
        _ensure_custom_voice_downloaded(model_dir, voice_entry)
    synth_path = os.path.join(model_dir, "onnx", synth_model)
    synth_fp = _file_fingerprint(synth_path)
    cache_key = (model_dir, synth_model)
    with _synth_lock:
        cached = _synth_cache.get(cache_key)
        if cached is not None and cached[0] == synth_fp and cached[1].bert is base_tts.bert:
            return cached[1]
        if not os.path.isfile(synth_path):
            raise RuntimeError(f"Bambu synth model not found: {synth_path}")
        import onnxruntime as ort

        so = ort.SessionOptions()
        threads = max(1, int(config.BAMBU_NUM_THREADS))
        so.intra_op_num_threads = threads
        voice_tts = copy.copy(base_tts)
        voice_tts.syn = ort.InferenceSession(synth_path, so, providers=["CPUExecutionProvider"])
        _synth_cache[cache_key] = (synth_fp, voice_tts)
        return voice_tts


def _get_voice_embedding(model_dir: str, voice_key: str):
    voice_path = os.path.join(model_dir, "voices", f"{voice_key}.npy")
    voice_fp = _file_fingerprint(voice_path)
    cache_key = (model_dir, voice_key)
    with _voice_lock:
        cached = _voice_cache.get(cache_key)
        if cached is not None and cached[0] == voice_fp:
            return cached[1]
        import numpy as np

        if not os.path.isfile(voice_path):
            raise RuntimeError(f"Bambu voice file not found: {voice_path}")
        vec = np.load(voice_path)
        _voice_cache[cache_key] = (voice_fp, vec)
        return vec


def _split_piece_in_half(piece: str) -> tuple[str, str] | None:
    piece = piece.strip()
    if len(piece) < 2:
        return None
    mid = len(piece) // 2
    best_split = None
    best_dist = len(piece)
    for idx, ch in enumerate(piece):
        if ch.isspace() or ch in ",;:.!?…，、；。！？":
            split_idx = idx if ch.isspace() else idx + 1
            if 0 < split_idx < len(piece):
                dist = abs(split_idx - mid)
                if dist < best_dist:
                    best_dist = dist
                    best_split = split_idx
    if best_split is None:
        return None
    left = piece[:best_split].strip()
    right = piece[best_split:].strip()
    if not left or not right:
        return None
    return left, right


def _encode_piece_chunks(piece: str, encode_ids) -> list[list[int]]:
    try:
        ids = encode_ids(piece, "vi")
    except ValueError as exc:
        if "too_few_phones" in str(exc):
            logger.debug("[Bambu] Skipping too_few_phones piece: %r", piece)
            return []
        raise
    if not ids:
        return []
    if len(ids) <= BAMBU_PLBERT_TOKEN_LIMIT:
        return [ids]
    halves = _split_piece_in_half(piece)
    if halves is None:
        return [ids[:BAMBU_PLBERT_TOKEN_LIMIT]]
    left, right = halves
    return _encode_piece_chunks(left, encode_ids) + _encode_piece_chunks(right, encode_ids)


def _synthesize_piece_sync(
    tts,
    encode_ids,
    model_dir: str,
    voice_key: str,
    piece_text: str,
    speed: float,
) -> bytes:
    id_chunks = _encode_piece_chunks(piece_text, encode_ids)
    if not id_chunks:
        return b""

    import numpy as np
    import soundfile as sf

    ref_s = _get_voice_embedding(model_dir, voice_key)
    wav_parts = []
    for ids in id_chunks:
        wav = tts(ids, ref_s, diffusion=False, speed=speed)
        arr = np.asarray(wav, dtype=np.float32).reshape(-1)
        if arr.size > 0:
            wav_parts.append(arr)

    if not wav_parts:
        return b""
    combined = wav_parts[0] if len(wav_parts) == 1 else np.concatenate(wav_parts)
    buf = io.BytesIO()
    sf.write(buf, combined, BAMBU_SAMPLE_RATE, format="MP3", subtype="MPEG_LAYER_III")
    return buf.getvalue()


def _voice_asset_tag(model_dir: str, voice_entry: dict[str, str]) -> str:
    synth_model = voice_entry.get("synth_model")
    if not synth_model:
        return ""
    synth_fp = _file_fingerprint(os.path.join(model_dir, "onnx", synth_model))
    voice_fp = _file_fingerprint(os.path.join(model_dir, "voices", f"{voice_entry['voice_key']}.npy"))
    return f"{synth_fp}|{voice_fp}"


def _cache_path_for(cache_dir: str, voice_id: str, speed: float, piece_text: str, asset_tag: str = "") -> str:
    key = f"{voice_id}|{speed:.2f}|mp3|{piece_text}"
    if asset_tag:
        key = f"{key}|{asset_tag}"
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
    return os.path.join(cache_dir, digest[:2], f"{digest}.mp3")


def _read_cache_hit(cache_path: str) -> bytes | None:
    if not os.path.isfile(cache_path):
        return None
    try:
        os.utime(cache_path, None)
        with open(cache_path, "rb") as f:
            return f.read()
    except OSError:
        return None


def _prune_cache_if_needed(cache_dir: str, max_bytes: int) -> None:
    if max_bytes <= 0:
        return
    with _cache_prune_lock:
        entries: list[tuple[float, int, str]] = []
        total = 0
        for root, _dirs, files in os.walk(cache_dir):
            for name in files:
                if name.startswith(".") or not name.endswith(".mp3"):
                    continue
                full = os.path.join(root, name)
                try:
                    st = os.stat(full)
                except OSError:
                    continue
                total += st.st_size
                entries.append((st.st_mtime, st.st_size, full))
        if total <= max_bytes:
            return
        target = int(max_bytes * 0.8)
        entries.sort(key=lambda item: item[0])
        for _mtime, size, path in entries:
            if total <= target:
                break
            try:
                os.unlink(path)
                total -= size
            except OSError:
                continue


def _write_cache_and_prune(cache_path: str, mp3_bytes: bytes, cache_dir: str, max_bytes: int) -> None:
    subdir = os.path.dirname(cache_path)
    os.makedirs(subdir, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".tmp_", suffix=".mp3", dir=subdir)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(mp3_bytes)
        os.replace(tmp_path, cache_path)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise
    _prune_cache_if_needed(cache_dir, max_bytes)


def _resolve_voice(voice: str) -> dict[str, str]:
    entry = _VOICE_BY_ID.get(voice)
    if entry is None:
        raise RuntimeError(f"Unknown Bambu voice: {voice}")
    return entry


async def _synthesize_piece_bytes(
    tts,
    encode_ids,
    model_dir: str,
    voice_entry: dict[str, str],
    piece_text: str,
    speed: float,
) -> bytes:
    cache_dir = config.BAMBU_CACHE_DIR
    asset_tag = _voice_asset_tag(model_dir, voice_entry) if cache_dir else ""
    cache_path = _cache_path_for(cache_dir, voice_entry["id"], speed, piece_text, asset_tag) if cache_dir else None

    if cache_path:
        cached = await asyncio.to_thread(_read_cache_hit, cache_path)
        if cached is not None:
            return cached

    sem = _get_cpu_semaphore()
    loop = asyncio.get_running_loop()
    async with sem:
        mp3_bytes = await loop.run_in_executor(
            _get_executor(),
            _synthesize_piece_sync,
            tts,
            encode_ids,
            model_dir,
            voice_entry["voice_key"],
            piece_text,
            speed,
        )

    if mp3_bytes and cache_path:
        try:
            await asyncio.to_thread(
                _write_cache_and_prune,
                cache_path,
                mp3_bytes,
                cache_dir,
                config.BAMBU_CACHE_MAX_BYTES,
            )
        except OSError as exc:
            logger.warning("[Bambu] Failed to write cache entry %s: %s", cache_path, exc)

    return mp3_bytes


def _pack_bambu_pieces(parts: list[str], limit: int, first_limit: int) -> list[str]:
    pieces: list[str] = []
    for part in parts:
        cap = first_limit if len(pieces) == 1 else limit
        if pieces and len(pieces[-1]) + 1 + len(part) <= cap:
            pieces[-1] = f"{pieces[-1]} {part}"
        else:
            pieces.append(part)
    return pieces


def _split_bambu_pieces(
    text: str,
    split_sentences,
    limit: int = BAMBU_PIECE_CHARS,
    first_limit: int = BAMBU_FIRST_PIECE_CHARS,
) -> list[str]:
    """Split long Vietnamese lines into short progressive chunks so the first
    piece plays quickly on CPU while the rest synthesizes behind it."""
    text = (text or "").strip()
    if not text:
        return []
    first_limit = min(first_limit, limit)
    if len(text) <= first_limit:
        base_pieces = [text] if _HAS_SPEECH.search(text) else []
    else:
        parts: list[str] = []
        for sentence in _SENTENCE_END.split(text):
            sentence = sentence.strip()
            if not sentence:
                continue
            cap = first_limit if not parts else limit
            if len(sentence) > cap:
                parts.extend(p.strip() for p in _CLAUSE_END.split(sentence) if p.strip())
            else:
                parts.append(sentence)
        base_pieces = _pack_bambu_pieces(parts, limit, first_limit)

    # A fragment of a few words sounds distorted or is rejected as
    # too_few_phones (and skipped), so it is read with a neighbouring piece.
    final_pieces: list[str] = []
    carry = ""
    for piece in base_pieces:
        sub = split_sentences(piece, lang="vi", max_tokens=BAMBU_MAX_SPLIT_TOKENS)
        for item in sub:
            item = (item or "").strip()
            if not _HAS_SPEECH.search(item):
                continue
            item = f"{carry} {item}".strip()
            if len(item.split()) < BAMBU_MIN_PIECE_WORDS:
                carry = item
                continue
            carry = ""
            final_pieces.append(item)
    if carry:
        if final_pieces:
            final_pieces[-1] = f"{final_pieces[-1]} {carry}"
        else:
            final_pieces.append(carry)
    return final_pieces


async def synthesize_bambu_pieces(
    text: str,
    voice: str,
    rate: str = "+0%",
    pitch: str = "+0Hz",
    volume: str = "+0%",
) -> AsyncGenerator[list[dict], None]:
    del pitch, volume
    model_dir = _require_bambu_config()
    voice_entry = _resolve_voice(voice)
    speed = parse_rate_to_speed(rate)

    tts, split_sentences, encode_ids = await asyncio.to_thread(_ensure_bambu_loaded)
    voice_tts = await asyncio.to_thread(_get_tts_for_voice, tts, model_dir, voice_entry)
    pieces = _split_bambu_pieces(text, split_sentences)
    for piece_text in pieces:
        mp3_bytes = await _synthesize_piece_bytes(
            voice_tts, encode_ids, model_dir, voice_entry, piece_text, speed
        )
        if mp3_bytes:
            yield [{"type": "audio", "data": mp3_bytes, "engine": "bambu"}]


async def synthesize_bambu_chunks(
    text: str,
    voice: str,
    rate: str = "+0%",
    pitch: str = "+0Hz",
    volume: str = "+0%",
) -> AsyncGenerator[dict, None]:
    async for piece_chunks in synthesize_bambu_pieces(text, voice, rate, pitch, volume):
        for chunk in piece_chunks:
            yield chunk
