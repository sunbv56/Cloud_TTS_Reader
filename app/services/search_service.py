"""Full-text search inside book contents, backed by one small SQLite file per book."""
import asyncio
import hashlib
import json
import logging
import os
import sqlite3
import tempfile
import threading
import time
import unicodedata
import uuid
from dataclasses import dataclass
from typing import List, Optional
from urllib.parse import quote

from app.core.config import CONTENT_SEARCH_CACHE_DIR, CONTENT_SEARCH_CACHE_MAX_BYTES
from app.core.database import db_admin, is_storage_not_found, storage
from app.parsers import parse_chapters_from_file, segment_blob_path, split_text_into_chunks
from app.services.cache_service import _run_firestore, _run_storage

logger = logging.getLogger("cloud_tts_reader.search")

INDEX_FORMAT = 1
BLOCK_SENTENCES = 200
SNIPPET_CHARS = 160
SNIPPET_LEAD = 40
METADATA_BATCH = 8
SEARCH_BUDGET_SECONDS = 60
STALE_TEMP_SECONDS = 3600

CHECKSUM_BYTES = 32

_build_lock = asyncio.Lock()
_publish_lock = threading.Lock()
_removals: dict = {}
_verified: dict = {}


class SearchCancelled(Exception):
    pass


class IndexDamaged(Exception):
    pass


class BookRemoved(Exception):
    pass


def _build_bare_table() -> dict:
    table: dict = {mark: None for mark in range(0x300, 0x370)}
    table[ord("đ")] = "d"
    for start, stop in ((0xC0, 0x250), (0x1E00, 0x1F00)):
        for code in range(start, stop):
            base = unicodedata.normalize("NFD", chr(code))[0]
            if base.isascii() and base.isalpha():
                table[code] = base
    return table


_BARE_TABLE = _build_bare_table()


def _clean(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).split())


def _fold_case(text: str) -> str:
    # "İ" is the only character whose lowercase form is longer than itself.
    return text.replace("İ", "I").lower()


def _fold_bare(lowered: str) -> str:
    return lowered.translate(_BARE_TABLE)


@dataclass(frozen=True)
class Query:
    needle: str
    form: str


def prepare_query(raw: str) -> Query:
    lowered = _fold_case(_clean(raw))
    bare = _fold_bare(lowered)
    return Query(lowered, "bare") if bare == lowered else Query(lowered, "lowered")


def _utf16_length(text: str) -> int:
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def _make_snippet(text: str, folded: str, query: Query) -> dict:
    if query.form == "bare":
        origin = [i for i, char in enumerate(text) if not 0x300 <= ord(char) < 0x370]
    else:
        origin = list(range(len(text)))
    origin.append(len(text))

    matches = []
    at = folded.find(query.needle)
    while at >= 0:
        end = at + len(query.needle)
        matches.append((origin[at], origin[end]))
        at = folded.find(query.needle, end)

    start, stop = 0, len(text)
    if len(text) > SNIPPET_CHARS:
        room = SNIPPET_CHARS - 2
        first_start, first_end = matches[0]
        start = min(max(0, first_start - SNIPPET_LEAD), len(text) - room)
        stop = max(start + room, first_end)
        if start:
            space = text.find(" ", start, first_start)
            start = space + 1 if space >= 0 else start
        if stop < len(text):
            space = text.rfind(" ", first_end, stop)
            stop = space if space >= 0 else stop
    prefix = "…" if start else ""
    snippet = prefix + text[start:stop] + ("…" if stop < len(text) else "")
    ranges = []
    for match_start, match_end in matches:
        if match_start >= start and match_end <= stop:
            left = _utf16_length(prefix + text[start:match_start])
            ranges.append([left, left + _utf16_length(text[match_start:match_end])])
    return {"snippet": snippet, "ranges": ranges}


@dataclass(frozen=True)
class BookSource:
    user_id: str
    book_id: str
    path: str
    title: str
    stamp: str
    segments_count: int
    segment_version: int
    chapter_counts: Optional[list]
    removals: int
    marker: Optional[tuple] = None


def _cache_dir() -> str:
    path = CONTENT_SEARCH_CACHE_DIR or os.path.join(tempfile.gettempdir(), "cloud-tts-reader-search-cache")
    os.makedirs(path, mode=0o700, exist_ok=True)
    return path


def _digest(*parts) -> str:
    return hashlib.sha256(json.dumps(parts, default=str).encode("utf-8")).hexdigest()[:32]


def _book_key(user_id: str, book_id: str) -> str:
    return _digest(user_id, book_id)


def _index_path(source: BookSource, stamp: str) -> str:
    book = _book_key(source.user_id, source.book_id)
    version = _digest(
        INDEX_FORMAT, source.path, stamp, source.segments_count, source.segment_version, source.chapter_counts,
        source.marker,
    )
    return os.path.join(_cache_dir(), f"{book}-{version}.db")


def _touch(path: str) -> bool:
    try:
        # Recency lives in atime; mtime has to keep identifying the verified content.
        os.utime(path, ns=(time.time_ns(), os.stat(path).st_mtime_ns))
        return True
    except FileNotFoundError:
        return False


def _remove(path: str) -> None:
    _verified.pop(path, None)
    try:
        os.remove(path)
    except FileNotFoundError:
        pass
    except OSError:
        logger.warning("search_cache_remove_failed path=%s", path)


def _prune_cache(current: str) -> None:
    folder, name = os.path.split(current)
    book_prefix = name.split("-", 1)[0] + "-"
    entries, total = [], 0
    with os.scandir(folder) as listing:
        for entry in listing:
            try:
                info = entry.stat()
            except FileNotFoundError:
                continue
            if entry.name.endswith(".tmp"):
                if time.time() - info.st_mtime > STALE_TEMP_SECONDS:
                    _remove(entry.path)
            elif entry.name.endswith(".db"):
                if entry.name.startswith(book_prefix) and entry.name != name:
                    _remove(entry.path)
                    continue
                total += info.st_size
                if entry.name != name:
                    entries.append((info.st_atime, info.st_size, entry.path))
    for _, size, path in sorted(entries):
        if total <= CONTENT_SEARCH_CACHE_MAX_BYTES:
            break
        _remove(path)
        total -= size


def forget_book(user_id: str, book_id: str) -> None:
    """Drop a deleted book's index and stop any build already under way from publishing one."""
    key = _book_key(user_id, book_id)
    with _publish_lock:
        _removals[key] = _removals.get(key, 0) + 1
        with os.scandir(_cache_dir()) as listing:
            stale = [entry.path for entry in listing if entry.name.startswith(f"{key}-") and entry.name.endswith(".db")]
        for path in stale:
            _remove(path)


def _checksum(path: str, length: int) -> bytes:
    digest = hashlib.blake2b(digest_size=CHECKSUM_BYTES)
    with open(path, "rb") as source:
        while length > 0 and (chunk := source.read(min(length, 1024 * 1024))):
            digest.update(chunk)
            length -= len(chunk)
    return digest.digest()


def _seal(path: str) -> None:
    # SQLite ignores a trailing partial page, so the checksum can travel in the same file.
    checksum = _checksum(path, os.path.getsize(path))
    with open(path, "ab") as target:
        target.write(checksum)
        target.flush()
        os.fsync(target.fileno())


def _verify(path: str) -> None:
    info = os.stat(path)
    identity = (info.st_ino, info.st_size, info.st_mtime_ns)
    if _verified.get(path) == identity:
        return
    body = info.st_size - CHECKSUM_BYTES
    if body <= 0:
        raise IndexDamaged()
    with open(path, "rb") as source:
        source.seek(body)
        expected = source.read()
    if _checksum(path, body) != expected:
        raise IndexDamaged()
    _verified[path] = identity


def _chapters_from_master(path: str):
    chapters = parse_chapters_from_file(path)
    chapters.reverse()
    while chapters:
        chapter = chapters.pop()
        yield chapter["title"], split_text_into_chunks(chapter["content"])


def _chapters_from_segments(source: BookSource):
    bucket = storage.bucket()
    for index in range(source.segments_count):
        blob = bucket.blob(segment_blob_path(source.user_id, source.book_id, index, source.segment_version))
        for chapter in json.loads(blob.download_as_text()):
            yield str(chapter.get("title") or ""), [str(item) for item in chapter.get("sentences") or []]


def _write_index(target: str, chapters, cancel: threading.Event) -> List[int]:
    counts = []
    conn = sqlite3.connect(target)
    try:
        conn.executescript("""
            PRAGMA journal_mode=OFF;
            PRAGMA synchronous=OFF;
            CREATE TABLE chapters (id INTEGER PRIMARY KEY, title TEXT);
            CREATE TABLE blocks (id INTEGER PRIMARY KEY, chapter INTEGER, first INTEGER);
            CREATE TABLE original (id INTEGER PRIMARY KEY, body BLOB);
            CREATE TABLE lowered (id INTEGER PRIMARY KEY, body BLOB);
            CREATE TABLE bare (id INTEGER PRIMARY KEY, body BLOB);
        """)
        block_id = 0
        for chapter_index, (title, sentences) in enumerate(chapters):
            if cancel.is_set():
                raise SearchCancelled()
            counts.append(len(sentences))
            conn.execute("INSERT INTO chapters VALUES (?, ?)", (chapter_index, title))
            for first in range(0, len(sentences), BLOCK_SENTENCES):
                original = "\n".join(_clean(item) for item in sentences[first:first + BLOCK_SENTENCES])
                lowered = _fold_case(original)
                conn.execute("INSERT INTO blocks VALUES (?, ?, ?)", (block_id, chapter_index, first))
                for table, body in (("original", original), ("lowered", lowered), ("bare", _fold_bare(lowered))):
                    conn.execute(f"INSERT INTO {table} VALUES (?, ?)", (block_id, body.encode("utf-8", "replace")))
                block_id += 1
        conn.commit()
    finally:
        conn.close()
    return counts


def _build_index(source: BookSource, master: Optional[str], target: str, cancel: threading.Event) -> None:
    temporary = f"{target}.{uuid.uuid4().hex}.tmp"
    try:
        counts = _write_index(temporary, _chapters_from_master(master), cancel) if master else None
        # The reader takes a segmented book from its segments, so they win when the master file disagrees.
        if source.segments_count and (counts is None or counts != source.chapter_counts):
            _remove(temporary)
            _write_index(temporary, _chapters_from_segments(source), cancel)
        _seal(temporary)
        with _publish_lock:
            if _removals.get(_book_key(source.user_id, source.book_id), 0) != source.removals:
                raise BookRemoved()
            os.replace(temporary, target)
    finally:
        _remove(temporary)
    _prune_cache(target)


def _file_digest(path: str) -> str:
    with open(path, "rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


async def _ensure_index(source: BookSource, cancel: threading.Event) -> str:
    if source.stamp and not source.marker:
        target = _index_path(source, source.stamp)
        if await asyncio.to_thread(_touch, target):
            return target
    async with _build_lock:
        if cancel.is_set():
            raise SearchCancelled()
        master = os.path.join(_cache_dir(), f"source-{uuid.uuid4().hex}.tmp")
        try:
            if source.marker:
                # A pending write means this index must not outlive the search that built it.
                target = os.path.join(_cache_dir(), f"{_book_key(source.user_id, source.book_id)}-{uuid.uuid4().hex}.db")
            if source.marker and source.segments_count:
                master = None
            else:
                try:
                    await _run_storage(
                        "search.download_source", storage.bucket().blob(source.path).download_to_filename, master
                    )
                except Exception as exc:
                    if not (source.stamp and source.segments_count and is_storage_not_found(exc)):
                        raise
                    master = None
            if not source.stamp and not source.marker:
                # Nothing in Firestore says when this book changed, so only its bytes can.
                target = _index_path(source, await asyncio.to_thread(_file_digest, master))
                if await asyncio.to_thread(_touch, target):
                    return target
            await asyncio.to_thread(_build_index, source, master, target, cancel)
            return target
        finally:
            if master:
                _remove(master)


def _scan_index(path: str, query: Query, limit: int, cancel: threading.Event) -> List[dict]:
    _verify(path)
    hits: List[dict] = []
    conn = sqlite3.connect(f"file:{quote(path)}?mode=ro&immutable=1", uri=True, check_same_thread=False)
    try:
        rows = conn.execute(
            f"""SELECT blocks.chapter, blocks.first, chapters.title, form.body, original.body
                FROM {query.form} AS form
                CROSS JOIN blocks ON blocks.id = form.id
                CROSS JOIN chapters ON chapters.id = blocks.chapter
                CROSS JOIN original ON original.id = form.id
                WHERE instr(form.body, ?) ORDER BY form.id""",
            (query.needle.encode("utf-8", "surrogatepass"),),
        )
        for chapter, first, title, folded, original in rows:
            if cancel.is_set():
                raise SearchCancelled()
            lines = original.decode("utf-8").split("\n")
            for offset, line in enumerate(folded.decode("utf-8").split("\n")):
                if query.needle in line:
                    hits.append({
                        "chapterIndex": chapter,
                        "chapterTitle": title,
                        "sentenceIndex": first + offset,
                        **_make_snippet(lines[offset], line, query),
                    })
                    if len(hits) >= limit:
                        return hits
    finally:
        conn.close()
    return hits


def _user_doc(user_id: str, collection: str, book_id: str):
    return db_admin.collection("users").document(user_id).collection(collection).document(book_id)


def _read_doc(user_id: str, collection: str, book_id: str) -> dict:
    snapshot = _user_doc(user_id, collection, book_id).get()
    return (snapshot.to_dict() or {}) if snapshot.exists else {}


def _positive_int(value) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _source_path(user_id: str, story: dict, filename) -> str:
    root = f"users/{user_id}/"
    path = story.get("masterPath")
    if not path:
        if not isinstance(filename, str) or not filename.strip() or "/" in filename:
            raise ValueError("book has no usable source file")
        path = f"{root}files/{filename}"
    if not isinstance(path, str) or not path.startswith(root) or {"", ".", ".."} & set(path.split("/")):
        raise ValueError("book source is outside the user's storage")
    return path


async def _load_source(user_id: str, book_id: str) -> BookSource:
    removals = _removals.get(_book_key(user_id, book_id), 0)
    story = await _run_firestore("search.read_story", _read_doc, user_id, "stories", book_id)
    filename = story.get("filename")
    segments_count = _positive_int(story.get("segmentsCount"))
    if not (story.get("isSegmented") is True and filename and _positive_int(story.get("totalChapters"))):
        segments_count = 0
    if not filename and not story.get("masterPath"):
        progress = await _run_firestore("search.read_progress", _read_doc, user_id, "progress", book_id)
        filename = progress.get("filename")
    return BookSource(
        user_id=user_id,
        book_id=book_id,
        path=_source_path(user_id, story, filename),
        title=str(story.get("title") or os.path.splitext(str(filename or book_id))[0]),
        stamp=str(story.get("updatedAt") or story.get("createdAt") or ""),
        segments_count=segments_count,
        segment_version=_positive_int(story.get("segmentFormatVersion")),
        chapter_counts=story.get("chapterCounts") if segments_count else None,
        removals=removals,
        marker=(story.get("dirtyOp"), story.get("dirtyTotal"), story.get("dirtyDigest")) if story.get("dirtyOp") else None,
    )


async def _search_book(source: BookSource, query: Query, limit: int, cancel: threading.Event) -> List[dict]:
    path = await _ensure_index(source, cancel)
    try:
        try:
            return await asyncio.to_thread(_scan_index, path, query, limit, cancel)
        except SearchCancelled:
            raise
        except Exception as exc:
            logger.warning("search_index_rebuild story_id=%s error=%s", source.book_id, type(exc).__name__)
            await asyncio.to_thread(_remove, path)
            path = await _ensure_index(source, cancel)
            return await asyncio.to_thread(_scan_index, path, query, limit, cancel)
    finally:
        if source.marker:
            await asyncio.to_thread(_remove, path)


async def _display_title(source: BookSource) -> str:
    # Renaming a book only updates its progress document.
    try:
        progress = await _run_firestore("search.read_title", _read_doc, source.user_id, "progress", source.book_id)
    except Exception:
        return source.title
    return str(progress.get("title") or source.title)


async def search_books(
    user_id: str, book_ids: List[str], raw_query: str, limit: int, cancel: threading.Event
) -> dict:
    query = prepare_query(raw_query)
    share = -(-limit // len(book_ids))
    per_book = limit if len(book_ids) == 1 else max(share, min(10, -(-limit // 2)))
    deadline = time.monotonic() + SEARCH_BUDGET_SECONDS
    found, failed, searched, truncated = [], [], 0, False

    async def load(book_id):
        try:
            return await _load_source(user_id, book_id)
        except Exception as exc:
            return exc

    total = 0
    for position, book_id in enumerate(book_ids):
        if cancel.is_set():
            raise SearchCancelled()
        if total >= limit or time.monotonic() > deadline:
            truncated = True
            break
        if position % METADATA_BATCH == 0:
            batch = book_ids[position:position + METADATA_BATCH]
            sources = dict(zip(batch, await asyncio.gather(*(load(item) for item in batch))))
        source = sources[book_id]
        allowed = min(per_book, limit - total)
        try:
            if isinstance(source, Exception):
                raise source
            hits = await _search_book(source, query, allowed + 1, cancel)
        except SearchCancelled:
            raise
        except Exception as exc:
            logger.warning("search_book_failed story_id=%s error=%s", book_id, type(exc).__name__)
            failed.append(book_id)
            continue
        searched += 1
        if len(hits) > allowed:
            truncated = True
            hits = hits[:allowed]
        if hits:
            found.append((source, hits))
            total += len(hits)

    titles = await asyncio.gather(*(_display_title(source) for source, _ in found))
    return {
        "results": [
            {"bookId": source.book_id, "bookTitle": title, **hit}
            for (source, hits), title in zip(found, titles)
            for hit in hits
        ],
        "truncated": truncated,
        "searchedBooks": searched,
        "failedBooks": failed,
    }
