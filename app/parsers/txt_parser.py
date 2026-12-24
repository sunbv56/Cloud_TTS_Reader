import io
import re
from itertools import islice
from typing import Iterable, Iterator, List, Optional
from app.parsers.base import detect_text_encoding

UNTITLED_CHAPTER = "Chương không tên"


def _iter_chapters(lines: Iterable[str]) -> Iterator[dict]:
    def build(raw_lines):
        content = "".join(raw_lines).strip()
        if not content:
            return None
        title = next((line.strip() for line in content.split('\n') if line.strip()), UNTITLED_CHAPTER)
        return {"title": title, "content": content}

    current = []
    for line in lines:
        if re.match(r'={3,}', line.strip()):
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


def parse_chapters_from_file(file_path: str) -> List[dict]:
    """Memory-efficient chapter parsing by reading TXT file line by line."""
    with _open_text(file_path) as source:
        chapters = list(_iter_chapters(source))

    if not chapters:
        with open(file_path, 'r', encoding=detect_text_encoding(file_path), errors='replace') as source:
            content = source.read().strip()
        if content:
            chapters.append({'title': "Mở đầu", 'content': content})
    return chapters


def parse_chapter_at_index(file_path: str, chapter_index: int) -> Optional[dict]:
    """Read only the requested chapter from a locally cached TXT source."""
    if chapter_index < 0:
        return None
    with _open_text(file_path) as source:
        return next(islice(_iter_chapters(source), chapter_index, None), None)
