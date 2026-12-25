import io
from itertools import islice
from typing import Iterable, Iterator, List, Optional
from app.parsers.base import chapter_title, clean_content, detect_text_encoding, is_separator


def _iter_chapters(lines: Iterable[str]) -> Iterator[dict]:
    def build(raw_lines):
        content = clean_content("".join(raw_lines))
        return {"title": chapter_title(content), "content": content} if content else None

    current = []
    for line in lines:
        if is_separator(line):
            chapter = build(current)
            if chapter:
                yield chapter
            current = []
        else:
            current.append(line)
    chapter = build(current)
    if chapter:
        yield chapter


def _open_text(file_path: str):
    encoding = detect_text_encoding(file_path)
    try:
        return open(file_path, 'r', encoding=encoding)
    except (LookupError, UnicodeError):
        return open(file_path, 'r', encoding='utf-8', errors='replace')


def parse_chapters_from_text(text: str) -> List[dict]:
    """Split in-memory text exactly as parse_chapters_from_file would after a save."""
    return list(_iter_chapters(io.StringIO(text, newline=None)))


def iter_chapters_from_file(file_path: str) -> Iterator[dict]:
    with _open_text(file_path) as source:
        yield from _iter_chapters(source)


def parse_chapters_from_file(file_path: str) -> List[dict]:
    """Memory-efficient chapter parsing by reading TXT file line by line."""
    return list(iter_chapters_from_file(file_path))


def parse_chapter_at_index(file_path: str, chapter_index: int) -> Optional[dict]:
    """Read only the requested chapter from a locally cached TXT source."""
    if chapter_index < 0:
        return None
    with _open_text(file_path) as source:
        return next(islice(_iter_chapters(source), chapter_index, None), None)
