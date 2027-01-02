import pytest
from fastapi.testclient import TestClient
from app.server import app

client = TestClient(app)


def test_ping_endpoint():
    response = client.get("/api/ping")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"


def test_firebase_config_endpoint():
    response = client.get("/api/firebase-config")
    assert response.status_code == 200
    data = response.json()
    assert "apiKey" in data
    assert "projectId" in data


def test_devtools_suppression():
    response = client.get("/.well-known/appspecific/com.chrome.devtools.json")
    assert response.status_code == 200
    assert response.json() == {}


def test_stream_audio_unauthenticated():
    response = client.get("/stream/audio?text=Xin%20chao&voice=vi-VN-HoaiMyNeural")
    assert response.status_code == 401


@pytest.mark.parametrize("path", ["/api/parse-book", "/api/append-chapter", "/api/download-chapters"])
def test_unused_endpoints_are_gone(path):
    assert client.post(path).status_code == 404


def test_index_link_preview_uses_request_origin():
    response = client.get("/", headers={"host": "nova.example.vn", "x-forwarded-proto": "https"})
    assert '<meta property="og:image" content="https://nova.example.vn/static/og-image.png">' in response.text
    assert "__ORIGIN__" not in response.text


def test_index_link_preview_ignores_forged_host():
    response = client.get("/", headers={"host": 'evil.vn"><script>alert(1)</script>'})
    assert "<script>alert(1)" not in response.text
    assert '<meta property="og:image" content="/static/og-image.png">' in response.text


def test_index_page_serves_html():
    response = client.get("/")
    assert response.status_code == 200
    assert "<title>NOVA</title>" in response.text
    assert "/static/css/console.css" in response.text
    assert "/static/js/main.js" in response.text
    assert "__FIREBASE_CONFIG_JSON__" not in response.text
    assert "window.__FIREBASE_CONFIG__=" in response.text
    assert 'dataset.optimisticAuth' in response.text


def test_index_inlines_escaped_firebase_config(monkeypatch):
    import json
    import re

    monkeypatch.setenv("FIREBASE_API_KEY", 'abc</script><script>alert(1)&x="y"_end')
    monkeypatch.setenv("FIREBASE_PROJECT_ID", "proj-safe")

    response = client.get("/")
    assert response.status_code == 200
    assert "</script><script>alert(1)" not in response.text
    match = re.search(r"window\.__FIREBASE_CONFIG__=(\{.*?\});</script>", response.text)
    assert match is not None
    raw_json = match.group(1)
    assert "<" not in raw_json and ">" not in raw_json and "&" not in raw_json
    parsed = json.loads(raw_json)
    assert parsed["apiKey"] == 'abc</script><script>alert(1)&x="y"_end'
    assert parsed["projectId"] == "proj-safe"

    api_res = client.get("/api/firebase-config")
    assert api_res.status_code == 200
    assert api_res.json()["apiKey"] == 'abc</script><script>alert(1)&x="y"_end'


def test_static_modular_assets_served():
    css_res = client.get("/static/css/console.css")
    assert css_res.status_code == 200
    assert "--color-accent" in css_res.text
    assert "--theme-primary" in css_res.text

    js_res = client.get("/static/js/main.js")
    assert js_res.status_code == 200
    assert "initUIInteractions" in js_res.text


def test_append_chapters_json_validation():
    # Calling without required auth/fields returns proper 400
    response = client.post("/api/append-chapters", json={
        "userId": "test-user",
        "bookId": "test-book",
        "filename": "test.txt",
        "chapters": []
    })
    assert response.status_code in (400, 401)


def test_storage_status_endpoint():
    response = client.get("/api/system/storage-status")
    assert response.status_code in (200, 503)
    data = response.json()
    assert "status" in data
    assert "storage" in data
    assert "provider" in data["storage"]
    assert "timestamp" in data


def test_reclaim_memory_invocation():
    from app.core.memory import _reclaim_memory
    # Ensure _reclaim_memory runs cleanly without raising
    _reclaim_memory()


def test_lazy_proxies_representation():
    from app.core.database import _LazyFirestoreProxy, _LazyStorageProxy
    fs_proxy = _LazyFirestoreProxy()
    assert "LazyFirestoreProxy" in repr(fs_proxy)
    st_proxy = _LazyStorageProxy()
    assert "LazyStorageProxy" in repr(st_proxy)


class _SearchBackend:
    """In-memory Firestore documents and storage objects for one search test."""

    def __init__(self):
        self.docs, self.objects, self.downloads = {}, {}, []

    def collection(self, name):
        return _SearchRef(self, (name,))

    def bucket(self):
        return self

    def blob(self, path):
        return _SearchBlob(self, path)

    def add_book(self, book_id, text, updated="1", **meta):
        path = f"users/u1/files/{book_id}.txt"
        self.objects[path] = text.encode("utf-8")
        self.docs["users", "u1", "stories", book_id] = {
            "title": book_id, "filename": f"{book_id}.txt", "masterPath": path, "updatedAt": updated, **meta,
        }


class _SearchRef:
    def __init__(self, backend, path):
        self.backend, self.path = backend, path

    def document(self, name):
        return _SearchRef(self.backend, self.path + (name,))

    collection = document

    def get(self):
        from app.core.google_lite import DocumentSnapshot
        return DocumentSnapshot(self.backend.docs.get(self.path))


class NotFound(Exception):
    pass


class _SearchBlob:
    def __init__(self, backend, path):
        self.backend, self.path = backend, path

    def download_as_text(self):
        self.backend.downloads.append(self.path)
        if self.path not in self.backend.objects:
            raise NotFound(self.path)
        return self.backend.objects[self.path].decode("utf-8")

    def download_to_filename(self, filename):
        text = self.download_as_text()
        with open(filename, "wb") as target:
            target.write(text.encode("utf-8"))


@pytest.fixture
def search_env(monkeypatch, tmp_path):
    from app.routers import search
    from app.server import create_app
    from app.services import search_service

    backend = _SearchBackend()
    monkeypatch.setenv("ENABLE_CONTENT_SEARCH", "true")
    for module in (search, search_service):
        monkeypatch.setattr(module, "db_admin", backend)
        monkeypatch.setattr(module, "storage", backend)
    monkeypatch.setattr(search_service, "CONTENT_SEARCH_CACHE_DIR", str(tmp_path))

    async def allow(request, user_id):
        return None

    monkeypatch.setattr(search, "_authorization_error_async", allow)

    async def no_refusal(request):
        return None

    monkeypatch.setattr(search, "_refuse_unauthenticated", no_refusal)
    backend.client = TestClient(create_app())
    backend.cache_dir = tmp_path

    def run(query, *book_ids, status=200, **extra):
        response = backend.client.post(
            "/api/search/content", json={"userId": "u1", "query": query, "bookIds": list(book_ids), **extra}
        )
        assert response.status_code == status, response.text
        return response.json()

    backend.run = run
    return backend


def _marked(result):
    raw = result["snippet"].encode("utf-16-le")
    return [raw[start * 2:end * 2].decode("utf-16-le") for start, end in result["ranges"]]


def test_content_search_is_absent_when_disabled():
    import os
    import subprocess
    import sys
    code = (
        "import sys; from fastapi.testclient import TestClient; from app.server import app; c = TestClient(app);"
        "assert c.get('/api/features').json() == {'contentSearch': False};"
        "assert c.post('/api/search/content', json={}).status_code == 404;"
        "assert not [m for m in sys.modules if m.startswith('app.') and 'search' in m]"
    )
    env = {**os.environ, "ENABLE_CONTENT_SEARCH": ""}
    done = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr


def test_content_search_feature_flag_enabled(search_env):
    response = search_env.client.get("/api/features")
    assert response.json() == {"contentSearch": True}
    assert response.headers["cache-control"] == "no-store"


def test_content_search_requires_auth(monkeypatch):
    from app.server import create_app
    monkeypatch.setenv("ENABLE_CONTENT_SEARCH", "true")
    response = TestClient(create_app()).post(
        "/api/search/content", json={"userId": "u1", "query": "abc", "bookIds": ["b"]}
    )
    assert response.status_code == 401


def test_content_search_folding_and_ranges(search_env):
    import unicodedata
    search_env.add_book("b", unicodedata.normalize(
        "NFD", "Chương 1\n---\n😀 İ  Đường   về ĐƯỜNG\nduong thường\n===\n===\nChương 2\nCon đường"
    ))
    bare = search_env.run("  DUONG ", "b")
    assert [(r["chapterIndex"], r["sentenceIndex"]) for r in bare["results"]] == [(0, 1), (0, 2), (1, 1)]
    assert _marked(bare["results"][0]) == ["Đường", "ĐƯỜNG"]
    assert bare["results"][2]["chapterTitle"] == unicodedata.normalize("NFD", "Chương 2")

    for query in ("đường", unicodedata.normalize("NFD", "Đường")):
        accented = search_env.run(query, "b")
        assert [(r["chapterIndex"], r["sentenceIndex"]) for r in accented["results"]] == [(0, 1), (1, 1)]
    assert _marked(search_env.run("duong  ve", "b")["results"][0]) == ["Đường về"]
    assert search_env.run("dương", "b")["results"] == []
    assert search_env.run("100%_", "b")["results"] == []


def test_content_search_long_sentence_snippet(search_env):
    search_env.add_book("b", "Mở đầu\n" + "chữ 😀 " * 60 + "kho báu cổ " + "nữa " * 30)
    result = search_env.run("kho bau", "b")["results"][0]
    assert len(result["snippet"]) <= 160
    assert _marked(result) == ["kho báu"]


def test_content_search_matches_reader_sentences(search_env, tmp_path):
    from app.parsers import parse_chapters_from_file, split_text_into_chunks
    long_line = "Câu dài có từ khoá ở giữa. " * 60
    text = "\n====\n".join(f"Chương {n}\n\n***\n{long_line}\nkhoá {n}\n" for n in range(1, 6))
    source = tmp_path / "book.txt"
    source.write_text(text, encoding="utf-8")
    expected = [
        (c, s)
        for c, chapter in enumerate(parse_chapters_from_file(str(source)))
        for s, sentence in enumerate(split_text_into_chunks(chapter["content"]))
        if "khoá" in sentence
    ]
    search_env.add_book("b", text)
    results = search_env.run("khoá", "b", limit=100)["results"]
    assert [(r["chapterIndex"], r["sentenceIndex"]) for r in results] == expected


def test_content_search_cache_follows_edits(search_env):
    search_env.add_book("b", "Chương 1\ncon mèo")
    search_env.docs["users", "u1", "progress", "b"] = {"title": "Tên cũ"}
    assert search_env.run("con meo", "b")["results"][0]["bookTitle"] == "Tên cũ"
    search_env.docs["users", "u1", "progress", "b"] = {"title": "Tên mới"}
    assert search_env.run("con meo", "b")["results"][0]["bookTitle"] == "Tên mới"
    assert len(search_env.downloads) == 1

    search_env.add_book("b", "Chương 1\ncon chó", updated="2")
    assert search_env.run("con meo", "b")["results"] == []
    assert len(search_env.run("con cho", "b")["results"]) == 1
    assert len(list(search_env.cache_dir.iterdir())) == 1


def test_content_search_legacy_book_without_story_doc(search_env):
    path = "users/u1/files/old.txt"
    search_env.docs["users", "u1", "progress", "old"] = {"title": "Cũ", "filename": "old.txt"}
    search_env.objects[path] = "Chương 1\ncon mèo".encode()
    assert search_env.run("con meo", "old")["results"][0]["bookTitle"] == "Cũ"
    search_env.objects[path] = "Chương 1\ncon chó".encode()
    assert search_env.run("con meo", "old")["results"] == []


def test_content_search_uses_segments_when_master_disagrees(search_env):
    import json
    meta = {
        "isSegmented": True, "segmentsCount": 1, "segmentFormatVersion": 2, "totalChapters": 1, "chapterCounts": [3],
    }
    search_env.add_book("b", "Chương 1\nkho báu", **meta)
    search_env.objects["users/u1/stories/b/segments/v2/seg_0.json"] = json.dumps(
        [{"title": "Chương 1", "sentences": ["Chương 1", "thêm", "kho báu"]}]
    ).encode()
    assert search_env.run("kho bau", "b")["results"][0]["sentenceIndex"] == 2


def test_content_search_isolates_failures_and_other_users(search_env):
    search_env.add_book("good", "Chương 1\nkho báu")
    search_env.add_book("missing", "x")
    del search_env.objects["users/u1/files/missing.txt"]
    search_env.objects["users/u2/files/secret.txt"] = "kho báu".encode()
    for name, path in (("theft", "users/u2/files/secret.txt"), ("dots", "users/u1/../u2/files/secret.txt")):
        search_env.add_book(name, "x", masterPath=path)
    search_env.docs["users", "u1", "progress", "sneaky"] = {"filename": "../../u2/files/secret.txt"}
    data = search_env.run("kho bau", "missing", "theft", "dots", "sneaky", "good")
    assert data["failedBooks"] == ["missing", "theft", "dots", "sneaky"]
    assert data["searchedBooks"] == 1
    assert [r["bookId"] for r in data["results"]] == ["good"]
    assert not [path for path in search_env.downloads if "u2" in path]


def test_content_search_order_and_limits(search_env):
    text = "Chương 1\n" + "kho báu\n" * 80
    for name in ("a", "b", "c"):
        search_env.add_book(name, text)
    data = search_env.run("kho bau", "c", "a", "b")
    assert [r["bookId"] for r in data["results"]] == ["c"] * 17 + ["a"] * 17 + ["b"] * 16
    assert data["truncated"] is True
    alone = search_env.run("kho bau", "a", limit=100)
    assert len(alone["results"]) == 80 and alone["truncated"] is False
    assert len(search_env.run("kho bau", "a")["results"]) == 50


def test_content_search_rejects_bad_input(search_env):
    for query in (" a ", "x" * 101, None):
        assert "error" in search_env.run(query, "b", status=400)
    for ids in ([], ["../x"], ["a/b"], [5], ["b"] * 101):
        assert "error" in search_env.run("abc", *ids, status=400)


def test_content_search_busy(search_env, monkeypatch):
    from app.routers import search
    for active in ({"u1"}, {"u2", "u3"}):
        monkeypatch.setattr(search, "_active_users", active)
        response = search_env.client.post(
            "/api/search/content", json={"userId": "u1", "query": "abc", "bookIds": ["b"]}
        )
        assert response.status_code == 429
        assert response.json()["retryable"] is True
        assert int(response.headers["retry-after"]) > 0


def test_content_search_cache_evicts_and_recovers(search_env, monkeypatch):
    from app.services import search_service
    search_env.add_book("a", "Chương 1\nkho báu")
    search_env.add_book("b", "Chương 1\nkho báu")
    search_env.run("kho bau", "a")
    next(search_env.cache_dir.glob("*.db")).write_bytes(b"broken" * 1000)
    assert len(search_env.run("kho bau", "a")["results"]) == 1
    monkeypatch.setattr(search_service, "CONTENT_SEARCH_CACHE_MAX_BYTES", 1)
    search_env.run("kho bau", "b")
    assert len(list(search_env.cache_dir.glob("*.db"))) == 1


def test_content_search_stops_at_time_budget(search_env, monkeypatch):
    from app.services import search_service
    search_env.add_book("b", "Chương 1\nkho báu")
    monkeypatch.setattr(search_service, "SEARCH_BUDGET_SECONDS", -1)
    data = search_env.run("kho bau", "b")
    assert data == {"results": [], "truncated": True, "searchedBooks": 0, "failedBooks": []}


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer nope"}, {"X-API-Key": "nope"}])
def test_content_search_refuses_anonymous_callers_before_reading_the_body(monkeypatch, headers):
    import asyncio
    from app.server import create_app
    monkeypatch.setenv("ENABLE_CONTENT_SEARCH", "true")
    reads, sent = [], []

    async def receive():
        reads.append(1)
        return {"type": "http.request", "body": b"x" * 1024, "more_body": len(reads) < 1000}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "scheme": "http",
        "path": "/api/search/content", "raw_path": b"/api/search/content", "query_string": b"", "root_path": "",
        "headers": [(name.lower().encode(), value.encode()) for name, value in headers.items()],
        "client": ("test", 1), "server": ("test", 80),
    }
    asyncio.run(create_app()(scope, receive, send))
    assert sent[0]["status"] == 401
    assert reads == []


def test_content_search_caps_streamed_body(search_env):
    pulled = []

    def endless():
        for _ in range(1000):
            pulled.append(1)
            yield b" " * 1024

    response = search_env.client.post("/api/search/content", content=endless())
    assert response.status_code == 413 and "error" in response.json()

    search_env.run("abc", *[f"{number:03}" + "ộ" * 197 for number in range(100)])


def test_content_search_rejects_lone_surrogates(search_env):
    for body in (
        b'{"userId":"u1","query":"abc","bookIds":["\\ud800"]}',
        b'{"userId":"u1","query":"ab\\ud800","bookIds":["b"]}',
    ):
        response = search_env.client.post("/api/search/content", content=body)
        assert response.status_code == 400 and "error" in response.json()


def test_content_search_rebuilds_damaged_index(search_env):
    search_env.add_book("b", "Chương 1\n" + "kho báu\n" * 30)
    assert len(search_env.run("kho bau", "b")["results"]) == 30
    pristine = next(search_env.cache_dir.glob("*.db")).read_bytes()
    damaged = [b"", pristine[:-1], pristine[:5000], pristine.replace(b"kho bau", b"kho bao"),
               pristine.replace("kho báu".encode(), b"kho b\xff\xffu")]
    damaged += [pristine[:at] + bytes([pristine[at] ^ 0x55]) + pristine[at + 1:]
                for at in range(0, len(pristine), len(pristine) // 40)]
    for content in damaged:
        next(search_env.cache_dir.glob("*.db")).write_bytes(content)
        data = search_env.run("kho bau", "b")
        assert len(data["results"]) == 30 and data["failedBooks"] == []


def _delete_story(search_env, monkeypatch, book_id):
    from app.routers import books

    async def allow(request, user_id):
        return None

    def delete_objects(user_id, story_id, filename):
        search_env.objects.pop(f"users/{user_id}/files/{filename}", None)

    monkeypatch.setattr(books, "_authorization_error_async", allow)
    monkeypatch.setattr(books, "storage", search_env)
    monkeypatch.setattr(books, "db_admin", search_env)
    monkeypatch.setattr(books, "_delete_story_objects", delete_objects)
    monkeypatch.setattr(
        _SearchRef, "delete", lambda ref: search_env.docs.pop(ref.path, None), raising=False
    )
    return search_env.client.delete(f"/api/stories/u1/{book_id}/storage?filename={book_id}.txt")


def test_deleting_a_story_removes_its_search_index(search_env, monkeypatch):
    for name in ("a", "b"):
        search_env.add_book(name, "Chương 1\nkho báu")
    search_env.run("kho bau", "a", "b")
    assert _delete_story(search_env, monkeypatch, "a").status_code == 200
    assert len(list(search_env.cache_dir.iterdir())) == 1
    assert search_env.run("kho bau", "a", "b")["failedBooks"] == ["a"]

    search_env.add_book("a", "Chương 1\nkho báu")
    assert len(search_env.run("kho bau", "a")["results"]) == 1


def test_search_running_during_delete_leaves_no_index(search_env, monkeypatch):
    from app.services import search_service
    search_env.add_book("b", "Chương 1\nkho báu")
    seal = search_service._seal

    def delete_then_seal(path):
        assert _delete_story(search_env, monkeypatch, "b").status_code == 200
        seal(path)

    monkeypatch.setattr(search_service, "_seal", delete_then_seal)
    assert search_env.run("kho bau", "b")["failedBooks"] == ["b"]
    assert list(search_env.cache_dir.iterdir()) == []


class _BookBackend:
    """In-memory Firestore and Storage for book-write tests; `failing` maps a path fragment to uploads left to fail."""

    def __init__(self):
        self.docs, self.objects, self.failing, self.uploads = {}, {}, {}, []
        self.broken_reads = set()
        self.gates, self.stored = {}, []
        self.doc_faults = []

    def collection(self, name):
        return _BookRef(self, (name,))

    def bucket(self):
        return self

    def blob(self, path):
        return _BookBlob(self, path)

    def delete_prefix(self, prefix):
        for path in [path for path in self.objects if path.startswith(prefix)]:
            del self.objects[path]

    def put(self, path, text):
        self.objects[path] = text.encode("utf-8")

    def text(self, path):
        return self.objects[path].decode("utf-8")

    def fail(self, fragment, times=1):
        self.failing[fragment] = times

    def should_fail(self, path):
        for fragment, times in list(self.failing.items()):
            if fragment in path and times:
                self.failing[fragment] = times - 1
                return True
        return False


class _BookRef:
    def __init__(self, backend, path):
        self.backend, self.path = backend, path

    def document(self, name):
        return _BookRef(self.backend, self.path + (name,))

    collection = document

    def get(self):
        from app.core.google_lite import DocumentSnapshot
        data = self.backend.docs.get(self.path)
        return DocumentSnapshot(dict(data) if data is not None else None)

    def set(self, data, merge=False):
        faults = [fault for fault in self.backend.doc_faults if fault[0](data)]
        if faults and faults[0][1] == "before":
            self.backend.doc_faults.remove(faults[0])
            raise RuntimeError(f"doc write failed before: {self.path}")
        current = self.backend.docs.get(self.path, {}) if merge else {}
        self.backend.docs[self.path] = {**current, **data}
        if faults:
            self.backend.doc_faults.remove(faults[0])
            raise RuntimeError(f"doc write reported failure after landing: {self.path}")

    def delete(self):
        self.backend.docs.pop(self.path, None)


class _BookBlob:
    def __init__(self, backend, path):
        self.backend, self.path = backend, path

    def exists(self):
        return self.path in self.backend.objects

    def _payload(self):
        for fragment, gate in self.backend.gates.items():
            if fragment in self.path:
                gate.wait(5)
        if any(fragment in self.path for fragment in self.backend.broken_reads):
            raise RuntimeError(f"read failed: {self.path}")
        if self.path not in self.backend.objects:
            raise NotFound(self.path)
        return self.backend.objects[self.path]

    def download_as_text(self):
        return self._payload().decode("utf-8")

    def download_as_bytes(self):
        return self._payload()

    def download_to_filename(self, filename):
        with open(filename, "wb") as target:
            target.write(self._payload())

    def upload_from_filename(self, filename, content_type=None):
        with open(filename, "rb") as source:
            self._store(source.read())

    def upload_from_string(self, data, content_type=None):
        self._store(data.encode("utf-8") if isinstance(data, str) else data)

    def _store(self, payload):
        self.backend.uploads.append(self.path)
        for fragment, gate in self.backend.gates.items():
            if fragment in self.path:
                gate.wait(5)
        if self.backend.should_fail(self.path):
            raise RuntimeError(f"upload failed: {self.path}")
        self.backend.objects[self.path] = payload
        self.backend.stored.append(self.path)

    def delete(self):
        self.backend.objects.pop(self.path, None)


def _chapter_text(number, body=None):
    return f"Chương {number}\n\n{body or f'Nội dung chương {number}.'}"


def _book_master(count):
    return "\n\n===\n\n".join(_chapter_text(number) for number in range(1, count + 1))


@pytest.fixture
def book_env(monkeypatch):
    from app.core import database
    from app.services import book_service

    backend = _BookBackend()
    monkeypatch.setattr(book_service, "storage", backend)
    monkeypatch.setattr(book_service, "db_admin", backend)
    monkeypatch.setattr(database, "storage", backend)
    return backend


def _seed_book(backend, count, book="b1"):
    """Store a book with `count` chapters and let a no-op delete write its segments, metadata and TOC."""
    import asyncio
    from app.services import book_service

    backend.put(f"users/u1/files/{book}.txt", _book_master(count))
    backend.docs["users", "u1", "stories", book] = {"title": book, "filename": f"{book}.txt", "updatedAt": "1"}
    asyncio.run(book_service.delete_book_chapters("u1", book, f"{book}.txt", []))
    backend.uploads.clear()
    return book


def _segment_titles(backend, book, segment):
    import json
    return [item["title"] for item in json.loads(backend.text(f"users/u1/stories/{book}/segments/v2/seg_{segment}.json"))]


def test_failed_segment_write_is_repaired_by_the_next_edit(book_env):
    import asyncio
    from app.services import book_service

    book = _seed_book(book_env, 260)
    book_env.fail(f"stories/{book}/segments/v2/seg_0.json")
    with pytest.raises(RuntimeError):
        asyncio.run(book_service.update_book_chapter("u1", book, f"{book}.txt", 5, _chapter_text(6, "Sửa rồi.")))

    asyncio.run(book_service.update_book_chapter("u1", book, f"{book}.txt", 120, _chapter_text(121, "Sửa khác.")))

    segment_zero = book_env.text(f"users/u1/stories/{book}/segments/v2/seg_0.json")
    assert "Sửa rồi." in segment_zero
    assert "Sửa khác." in book_env.text(f"users/u1/stories/{book}/segments/v2/seg_2.json")
    assert "Sửa rồi." in book_env.text(f"users/u1/files/{book}.txt")
    assert book_env.docs["users", "u1", "stories", book].get("dirtyOp") is None


def test_failed_toc_write_is_not_reported_as_success(book_env):
    import asyncio
    from app.services import book_service

    book = _seed_book(book_env, 260)
    book_env.fail(f"stories/{book}/toc.json")
    with pytest.raises(RuntimeError):
        asyncio.run(book_service.update_book_chapter("u1", book, f"{book}.txt", 5, _chapter_text(6, "Đổi tiêu đề")))
    assert book_env.docs["users", "u1", "stories", book].get("dirtyOp")


def test_dirty_segmented_book_is_searched_from_segments_and_not_cached(search_env):
    import json
    search_env.add_book(
        "b", "Chương 1\nnội dung cũ", updated="1", isSegmented=True, segmentsCount=1,
        segmentFormatVersion=2, chapterCounts=[1], totalChapters=1, dirtyOp="edit",
    )
    search_env.objects["users/u1/stories/b/segments/v2/seg_0.json"] = json.dumps(
        [{"title": "Chương 1", "sentences": ["kho báu mới"]}]
    ).encode("utf-8")
    data = search_env.run("kho bau", "b")
    assert [hit["snippet"] for hit in data["results"]] == ["kho báu mới"]
    assert list(search_env.cache_dir.glob("*.db")) == []


@pytest.fixture
def toc_client(book_env, monkeypatch):
    from fastapi.testclient import TestClient
    from app.routers import books
    from app.server import create_app

    async def allow(request, user_id):
        return None

    async def not_refused(request):
        return None

    monkeypatch.setattr(books, "_authorization_error_async", allow)
    monkeypatch.setattr(books, "_refuse_unauthenticated", not_refused)
    monkeypatch.setattr(books, "storage", book_env)
    monkeypatch.setattr(books, "db_admin", book_env)
    return TestClient(create_app())


def test_toc_read_failure_is_retryable_and_not_cached(book_env, toc_client):
    book = _seed_book(book_env, 260)
    book_env.objects.pop(f"users/u1/stories/{book}/toc.json")
    book_env.broken_reads.add(f"stories/{book}/segments/v2/seg_2.json")
    response = toc_client.get(f"/api/stories/u1/{book}/toc")
    assert response.status_code == 503 and response.json().get("retryable") is True
    assert f"users/u1/stories/{book}/toc.json" not in book_env.objects


def test_stale_toc_is_neither_served_nor_cached_while_a_write_is_pending(book_env, toc_client):
    book = _seed_book(book_env, 260)
    book_env.fail(f"stories/{book}/toc.json")
    import asyncio
    from app.services import book_service
    with pytest.raises(RuntimeError):
        asyncio.run(book_service.update_book_chapter(
            "u1", book, f"{book}.txt", 5, "Tiêu đề mới\n\nNội dung."
        ))
    stale = book_env.text(f"users/u1/stories/{book}/toc.json")
    response = toc_client.get(f"/api/stories/u1/{book}/toc")
    assert response.status_code == 200 and response.json()["titles"][5] == "Tiêu đề mới"
    assert book_env.text(f"users/u1/stories/{book}/toc.json") == stale


def test_append_to_utf16_master_rewrites_it_as_utf8(book_env):
    import asyncio
    from app.parsers import parse_chapters_from_text
    from app.services import book_service

    book = _seed_book(book_env, 260)
    book_env.objects[f"users/u1/files/{book}.txt"] = _book_master(260).encode("utf-16")
    additions = [{"title": "Thêm mới", "content": "Thêm mới\n\nNội dung thêm."}]
    result, error = asyncio.run(book_service.append_prepared_chapters("u1", book, f"{book}.txt", additions))
    assert error is None and result["totalChapters"] == 261
    master = book_env.text(f"users/u1/files/{book}.txt")
    assert [chapter["title"] for chapter in parse_chapters_from_text(master)][-1] == "Thêm mới"
    assert len(parse_chapters_from_text(master)) == 261


def test_retrying_a_failed_append_does_not_duplicate_chapters(book_env):
    import asyncio
    from app.parsers import parse_chapters_from_text
    from app.services import book_service

    book = _seed_book(book_env, 260)
    additions = [{"title": "Thêm mới", "content": "Thêm mới\n\nNội dung thêm."}]
    book_env.fail(f"stories/{book}/segments/v2/seg_5.json")
    with pytest.raises(RuntimeError):
        asyncio.run(book_service.append_prepared_chapters("u1", book, f"{book}.txt", additions))

    result, error = asyncio.run(book_service.append_prepared_chapters("u1", book, f"{book}.txt", additions))
    assert error is None and result["totalChapters"] == 261
    assert len(parse_chapters_from_text(book_env.text(f"users/u1/files/{book}.txt"))) == 261
    assert book_env.docs["users", "u1", "stories", book]["totalChapters"] == 261
    assert book_env.docs["users", "u1", "stories", book].get("dirtyOp") is None


def test_a_different_append_after_a_failed_one_is_still_applied(book_env):
    import asyncio
    from app.services import book_service

    book = _seed_book(book_env, 260)
    first = [{"title": "Một", "content": "Một\n\nNội dung một."}]
    second = [{"title": "Hai", "content": "Hai\n\nNội dung hai."}]
    book_env.fail(f"stories/{book}/segments/v2/seg_5.json")
    with pytest.raises(RuntimeError):
        asyncio.run(book_service.append_prepared_chapters("u1", book, f"{book}.txt", first))

    result, error = asyncio.run(book_service.append_prepared_chapters("u1", book, f"{book}.txt", second))
    assert error is None and result["totalChapters"] == 262


def test_failed_append_waits_for_its_other_segment_uploads(book_env):
    import asyncio
    import threading
    from app.services import book_service
    from app.services.cache_service import book_lock

    book = _seed_book(book_env, 260)
    gate = threading.Event()
    threading.Timer(0.3, gate.set).start()
    book_env.gates[f"stories/{book}/segments/v2/seg_6.json"] = gate
    book_env.fail(f"stories/{book}/segments/v2/seg_5.json")
    additions = [{"title": f"Mới {n}", "content": f"Mới {n}\n\nNội dung {n}."} for n in range(60)]

    async def append_and_inspect():
        with pytest.raises(RuntimeError):
            await book_service.append_prepared_chapters("u1", book, f"{book}.txt", additions)
        return (
            f"users/u1/stories/{book}/segments/v2/seg_6.json" in book_env.stored,
            book_lock("u1", book).locked(),
        )

    assert asyncio.run(append_and_inspect()) == (True, False)


def test_retried_delete_with_a_stale_chapter_total_changes_nothing(book_env, toc_client):
    from app.parsers import parse_chapters_from_text
    book = _seed_book(book_env, 5)
    form = {"userId": "u1", "bookId": book, "filename": f"{book}.txt", "indices": "[0]", "expectedTotal": "5"}
    assert toc_client.post("/api/delete-chapters", data=form).status_code == 200
    before = book_env.text(f"users/u1/files/{book}.txt")
    uploads = list(book_env.uploads)

    response = toc_client.post("/api/delete-chapters", data=form)
    assert response.status_code == 409
    assert book_env.text(f"users/u1/files/{book}.txt") == before
    assert book_env.uploads == uploads
    assert len(parse_chapters_from_text(before)) == 4


def test_delete_without_a_chapter_total_still_works(book_env, toc_client):
    from app.parsers import parse_chapters_from_text
    book = _seed_book(book_env, 3)
    response = toc_client.post("/api/delete-chapters", data={
        "userId": "u1", "bookId": book, "filename": f"{book}.txt", "indices": "[1]",
    })
    assert response.status_code == 200
    assert len(parse_chapters_from_text(book_env.text(f"users/u1/files/{book}.txt"))) == 2


def _raw_request(monkeypatch, method, path, headers, chunks, allow=False):
    """Drive the ASGI app directly and count how many body chunks the server pulled."""
    import asyncio
    from app.server import create_app
    from app.routers import books
    from app.core import security

    if allow:
        async def permit(request, user_id):
            return None
        monkeypatch.setattr(books, "_authorization_error_async", permit)
        monkeypatch.setattr(security, "_authorization_error_async", permit)
    monkeypatch.setenv("ENABLE_CONTENT_SEARCH", "false")
    reads, sent = [], []

    async def receive():
        reads.append(1)
        if len(reads) > len(chunks):
            return {"type": "http.disconnect"}
        return {"type": "http.request", "body": chunks[len(reads) - 1], "more_body": len(reads) < len(chunks)}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http",
        "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "",
        "headers": [(name.lower().encode(), value.encode()) for name, value in headers],
        "client": ("test", 1), "server": ("test", 80),
    }
    asyncio.run(create_app()(scope, receive, send))
    status = next(message["status"] for message in sent if message["type"] == "http.response.start")
    return status, len(reads)


_BODY_ROUTES = [
    ("POST", "/api/append-chapters", [("content-type", "application/json")]),
    ("POST", "/api/stories/u1/covers", [("content-type", "application/json")]),
    ("PUT", "/api/stories/u1/b1/images/manifest", [("content-type", "application/json")]),
    ("POST", "/api/upload-story", [("content-type", "multipart/form-data; boundary=x")]),
    ("POST", "/api/parse-import", [("content-type", "multipart/form-data; boundary=x")]),
    ("POST", "/api/stories/u1/b1/images", [("content-type", "multipart/form-data; boundary=x")]),
    ("PUT", "/api/stories/u1/b1/images/img1", [("content-type", "multipart/form-data; boundary=x")]),
    ("POST", "/api/update-chapter", [("content-type", "multipart/form-data; boundary=x")]),
    ("POST", "/api/delete-chapters", [("content-type", "multipart/form-data; boundary=x")]),
    ("POST", "/api/get-chapter-content", [("content-type", "multipart/form-data; boundary=x")]),
    ("POST", "/api/get-chapter-sentences", [("content-type", "multipart/form-data; boundary=x")]),
]


@pytest.mark.parametrize("method,path,extra", _BODY_ROUTES)
@pytest.mark.parametrize("auth", [[], [("authorization", "Bearer nope")], [("x-api-key", "nope")]])
def test_anonymous_callers_are_refused_before_any_body_is_read(monkeypatch, method, path, extra, auth):
    from app.core import security
    chunks = [b"x" * 1024] * 2000
    status, reads = _raw_request(monkeypatch, method, path, extra + auth, chunks)
    assert status == 401 and reads == 0
    assert not security._import_semaphore.locked()


@pytest.mark.parametrize("method,path,extra", _BODY_ROUTES)
def test_declared_oversize_body_is_refused_before_reading(monkeypatch, method, path, extra):
    status, reads = _raw_request(
        monkeypatch, method, path,
        extra + [("content-length", str(10 ** 9)), ("authorization", "Bearer ok")],
        [b"x"], allow=True,
    )
    assert status == 413 and reads == 0


@pytest.mark.parametrize("method,path,extra", _BODY_ROUTES)
def test_streamed_oversize_body_is_cut_off_without_content_length(monkeypatch, method, path, extra):
    chunks = [b"x" * (1024 * 1024)] * 500
    status, reads = _raw_request(
        monkeypatch, method, path, extra + [("authorization", "Bearer ok")], chunks, allow=True,
    )
    assert status == 413 and reads < 500


def test_missing_segment_is_a_conflict_for_edits_and_reads_and_writes_nothing(book_env, toc_client):
    book = _seed_book(book_env, 260)
    del book_env.objects[f"users/u1/files/{book}.txt"]
    del book_env.objects[f"users/u1/stories/{book}/segments/v2/seg_3.json"]
    base = {"userId": "u1", "bookId": book, "filename": f"{book}.txt"}

    edit = toc_client.post("/api/update-chapter", data={**base, "chapterIndex": "0", "newContent": "Mới"})
    assert edit.status_code == 409 and "segments" in edit.json()["error"]
    read = toc_client.post("/api/get-chapter-content", data={**base, "chapterIndex": "0"})
    assert read.status_code == 409 and "segments" in read.json()["error"]
    delete = toc_client.post("/api/delete-chapters", data={**base, "indices": "[0]"})
    assert delete.status_code == 409
    assert book_env.uploads == []


def test_export_text_rebuilds_from_segments_and_reports_a_missing_one(book_env, toc_client, monkeypatch):
    from app.routers import books
    monkeypatch.setattr(books, "firebase_admin_initialized", True)
    book = _seed_book(book_env, 260)
    del book_env.objects[f"users/u1/files/{book}.txt"]
    exported = toc_client.get(f"/api/stories/u1/{book}/export-text")
    assert exported.status_code == 200 and exported.headers["X-Export-Source"] == "reconstructed"
    assert "Chương 260" in exported.text

    del book_env.objects[f"users/u1/stories/{book}/segments/v2/seg_3.json"]
    broken = toc_client.get(f"/api/stories/u1/{book}/export-text")
    assert broken.status_code == 409 and broken.json()["missingSegment"] == 3


def test_migration_holds_the_book_lock_until_it_finishes(book_env):
    import asyncio
    import threading
    from app.services import book_service
    from app.services.cache_service import book_lock

    book = "legacy"
    book_env.put(f"users/u1/files/{book}.txt", _book_master(260))
    book_env.docs["users", "u1", "stories", book] = {"title": book, "filename": f"{book}.txt"}
    gate = threading.Event()
    book_env.gates[f"users/u1/files/{book}.txt"] = gate

    async def scenario():
        task = asyncio.create_task(book_service.migrate_legacy_book_to_segments("u1", book, f"{book}.txt"))
        await asyncio.sleep(0.1)
        held_while_running = book_lock("u1", book).locked()
        gate.set()
        await task
        return held_while_running, book_lock("u1", book).locked()

    assert asyncio.run(scenario()) == (True, False)
    assert book_env.docs["users", "u1", "stories", book]["segmentationState"] == "ready"


def test_story_delete_holds_the_book_lock_while_removing_objects(book_env, toc_client, monkeypatch):
    from app.routers import books
    from app.services.cache_service import book_lock

    held = []

    def delete_objects(user_id, story_id, filename):
        held.append(book_lock(user_id, story_id).locked())

    monkeypatch.setattr(books, "_delete_story_objects", delete_objects)
    response = toc_client.delete("/api/stories/u1/b1/storage?filename=b1.txt")
    assert response.status_code == 200 and held == [True]


def test_full_rewrites_run_one_at_a_time_across_books(book_env, monkeypatch):
    import asyncio
    from app.services import book_service

    active, peak = [0], [0]
    original = book_service._rewrite_book

    async def tracked(*args, **kwargs):
        active[0] += 1
        peak[0] = max(peak[0], active[0])
        try:
            await asyncio.sleep(0.05)
            return await original(*args, **kwargs)
        finally:
            active[0] -= 1

    monkeypatch.setattr(book_service, "_rewrite_book", tracked)
    monkeypatch.setattr(book_service, "_book_rewrite_semaphore", asyncio.Semaphore(1))
    _seed_book(book_env, 3, "b1")
    _seed_book(book_env, 3, "b2")

    async def both():
        await asyncio.gather(
            book_service.delete_book_chapters("u1", "b1", "b1.txt", []),
            book_service.delete_book_chapters("u1", "b2", "b2.txt", []),
        )

    asyncio.run(both())
    assert peak[0] == 1


def test_rewriting_a_master_drops_its_cached_legacy_source(book_env, tmp_path):
    import os
    from app.services import book_service, cache_service

    def download(path):
        with open(path, "w", encoding="utf-8") as target:
            target.write("Chương 1\nbản cũ")

    cached_path, _ = cache_service._get_or_download_legacy_source(download, "u-cache-test", "x.txt")
    assert os.path.exists(cached_path)
    replacement = tmp_path / "new.txt"
    replacement.write_text("Chương 1\nbản mới", encoding="utf-8")
    book_service._upload_master(book_env.blob("users/u-cache-test/files/x.txt"), str(replacement), "u-cache-test", "x.txt")
    assert not os.path.exists(cached_path)


def test_append_refuses_the_fast_path_when_the_tail_segment_disagrees(book_env, tmp_path):
    import asyncio
    import json
    from app.services import book_service

    book = _seed_book(book_env, 260)
    tail = f"users/u1/stories/{book}/segments/v2/seg_5.json"
    book_env.put(tail, json.dumps(json.loads(book_env.text(tail))[:9]))
    blob = book_env.blob(f"users/u1/files/{book}.txt")
    additions = [{"title": "Thêm", "content": "Thêm\n\nNội dung."}]
    result = asyncio.run(book_service._try_append_segmented_chapters(
        "u1", book, f"{book}.txt", blob, additions, str(tmp_path / "master.txt")
    ))
    assert result is None and book_env.uploads == []


def test_reconstructing_text_refuses_a_missing_segment(book_env):
    from app.parsers import MissingSegmentError, reconstruct_text_from_segments
    book_env.put("users/u1/stories/b1/segments/v2/seg_0.json", '[{"title": "Chương 1", "sentences": ["abc"]}]')
    with pytest.raises(MissingSegmentError):
        reconstruct_text_from_segments("u1", "b1", 2, 2)


def test_cancelled_storage_call_finishes_before_its_caller_gives_up():
    import asyncio
    import threading
    from app.services import cache_service

    gate, finished = threading.Event(), []

    def slow():
        gate.wait(5)
        finished.append(1)

    async def scenario():
        task = asyncio.create_task(cache_service._run_storage("test.slow", slow))
        await asyncio.sleep(0.05)
        task.cancel()
        threading.Timer(0.2, gate.set).start()
        with pytest.raises(asyncio.CancelledError):
            await task
        return list(finished)

    assert asyncio.run(scenario()) == [1]


def test_story_image_upload_still_stores_webp_for_a_genuine_caller(book_env, toc_client, monkeypatch):
    from app.core import security

    async def permit(request, user_id):
        return None

    monkeypatch.setattr(security, "_authorization_error_async", permit)
    webp = b"RIFF0000WEBPVP8 "
    posted = toc_client.post("/api/stories/u1/b1/images", data={"imageId": "img_abcdefgh"}, files={"file": ("c.webp", webp, "image/webp")})
    assert posted.status_code == 200
    replaced = toc_client.put("/api/stories/u1/b1/images/img_abcdefgh", files={"file": ("c.webp", webp, "image/webp")})
    assert replaced.status_code == 200
    assert book_env.objects["users/u1/images/b1/img_abcdefgh"] == webp


def test_legacy_source_cache_is_dropped_even_when_the_master_upload_reports_failure(book_env, tmp_path):
    import os
    from app.services import book_service, cache_service

    def download(path):
        with open(path, "w", encoding="utf-8") as target:
            target.write("Chương 1\nbản cũ")

    cached_path, _ = cache_service._get_or_download_legacy_source(download, "u-ack-test", "y.txt")
    replacement = tmp_path / "new.txt"
    replacement.write_text("Chương 1\nbản mới", encoding="utf-8")
    book_env.fail("users/u-ack-test/files/y.txt")
    with pytest.raises(RuntimeError):
        book_service._upload_master(book_env.blob("users/u-ack-test/files/y.txt"), str(replacement), "u-ack-test", "y.txt")
    assert not os.path.exists(cached_path)


def test_two_same_title_uploads_in_one_second_get_different_story_ids(book_env, toc_client, monkeypatch):
    import asyncio
    from app.core import security

    async def permit(request, user_id):
        return None

    monkeypatch.setattr(security, "_authorization_error_async", permit)
    monkeypatch.setattr(asyncio.BaseEventLoop, "time", lambda self: 1234.0)
    ids = []
    for _ in range(2):
        response = toc_client.post(
            "/api/upload-story", data={"userId": "u1"},
            files={"file": ("Cùng Tên.txt", "Chương 1\nabc".encode("utf-8"), "text/plain")},
        )
        assert response.status_code == 200, response.text
        ids.append(response.json()["storyId"])
    assert ids[0] != ids[1]
    assert all(story_id.startswith("cung-ten_") for story_id in ids)


def test_legacy_book_without_a_story_doc_still_reports_404_after_a_failed_write(book_env, toc_client):
    import asyncio
    from app.services import book_service

    book_env.put("users/u1/files/legacy.txt", _book_master(3))
    book_env.fail("users/u1/files/legacy.txt")
    with pytest.raises(RuntimeError):
        asyncio.run(book_service.delete_book_chapters("u1", "legacy", "legacy.txt", [0]))
    response = toc_client.get("/api/stories/u1/legacy/toc")
    assert response.status_code == 404


def test_dirty_segmented_book_gets_its_toc_from_the_segments_the_reader_shows(book_env, toc_client):
    import asyncio
    from app.services import book_service

    book = _seed_book(book_env, 260)
    book_env.fail(f"stories/{book}/segments/v2/seg_5.json")
    with pytest.raises(RuntimeError):
        asyncio.run(book_service.append_prepared_chapters(
            "u1", book, f"{book}.txt", [{"title": "Thêm", "content": "Thêm\n\nNội dung."}]
        ))
    stored = book_env.text(f"users/u1/stories/{book}/toc.json")
    response = toc_client.get(f"/api/stories/u1/{book}/toc")
    assert response.status_code == 200 and len(response.json()["titles"]) == 260
    assert book_env.text(f"users/u1/stories/{book}/toc.json") == stored


def test_stale_chapter_total_on_a_dirty_book_repairs_then_conflicts_once(book_env):
    import asyncio
    from app.services import book_service
    from app.services.book_service import BookEditError

    book = _seed_book(book_env, 260)
    book_env.fail(f"stories/{book}/segments/v2/seg_5.json")
    with pytest.raises(RuntimeError):
        asyncio.run(book_service.append_prepared_chapters(
            "u1", book, f"{book}.txt", [{"title": "Thêm", "content": "Thêm\n\nNội dung."}]
        ))
    with pytest.raises(BookEditError) as conflict:
        asyncio.run(book_service.delete_book_chapters("u1", book, f"{book}.txt", [0], expected_total=260))
    assert conflict.value.status_code == 409
    assert book_env.docs["users", "u1", "stories", book].get("dirtyOp") is None
    asyncio.run(book_service.delete_book_chapters("u1", book, f"{book}.txt", [0], expected_total=261))
    assert book_env.docs["users", "u1", "stories", book]["totalChapters"] == 260


def test_migration_clears_a_stale_dirty_marker(book_env):
    import asyncio
    from app.services import book_service

    book_env.put("users/u1/files/old.txt", _book_master(260))
    book_env.docs["users", "u1", "stories", "old"] = {
        "title": "old", "filename": "old.txt", "dirtyOp": "rewrite", "dirtyTotal": None, "dirtyDigest": None,
    }
    asyncio.run(book_service.migrate_legacy_book_to_segments("u1", "old", "old.txt"))
    doc = book_env.docs["users", "u1", "stories", "old"]
    assert doc["isSegmented"] is True and doc["segmentationState"] == "ready"
    assert doc.get("dirtyOp") is None


def _clears_dirty_marker(data):
    return "dirtyOp" in data and data["dirtyOp"] is None


def _append_once(book, chapter_title, append_id):
    import asyncio
    from app.services import book_service
    additions = [{"title": chapter_title, "content": f"{chapter_title}\n\nNội dung {chapter_title}."}]
    return asyncio.run(book_service.append_prepared_chapters(
        "u1", book, f"{book}.txt", additions, append_id=append_id
    ))


def test_retry_of_a_successful_append_with_its_id_adds_nothing(book_env):
    book = _seed_book(book_env, 260)
    _append_once(book, "Mới A", "ap-success-1")
    result, error = _append_once(book, "Mới A", "ap-success-1")
    assert error is None and result["totalChapters"] == 261
    assert book_env.text(f"users/u1/files/{book}.txt").count("Mới A") == 2


def test_retry_after_a_final_clear_that_reported_failure_adds_nothing(book_env):
    book = _seed_book(book_env, 260)
    book_env.doc_faults.append((_clears_dirty_marker, "after"))
    with pytest.raises(RuntimeError):
        _append_once(book, "Mới B", "ap-clear-0001")
    result, error = _append_once(book, "Mới B", "ap-clear-0001")
    assert error is None and result["totalChapters"] == 261
    assert book_env.text(f"users/u1/files/{book}.txt").count("Mới B\n") == 1


def test_retry_after_an_unrelated_edit_repaired_the_failed_append_adds_nothing(book_env):
    import asyncio
    from app.services import book_service

    book = _seed_book(book_env, 260)
    book_env.fail(f"stories/{book}/segments/v2/seg_5.json")
    with pytest.raises(RuntimeError):
        _append_once(book, "Mới C", "ap-edit-00001")
    asyncio.run(book_service.update_book_chapter("u1", book, f"{book}.txt", 3, _chapter_text(4, "Sửa.")))
    result, error = _append_once(book, "Mới C", "ap-edit-00001")
    assert error is None and result["totalChapters"] == 261
    assert book_env.text(f"users/u1/files/{book}.txt").count("Mới C\n") == 1


def test_applied_append_ids_are_bounded(book_env):
    book = _seed_book(book_env, 3)
    for number in range(22):
        _append_once(book, f"Lô {number}", f"ap-bound-{number:04d}")
    applied = book_env.docs["users", "u1", "stories", book]["appliedAppends"]
    assert len(applied) == 20 and "ap-bound-0021" in applied and "ap-bound-0000" not in applied


def test_append_route_takes_an_append_id_and_rejects_a_malformed_one(book_env, toc_client, monkeypatch):
    from app.core import security

    async def permit(request, user_id):
        return None

    async def not_refused(request):
        return None

    monkeypatch.setattr(security, "_authorization_error_async", permit)
    monkeypatch.setattr(security, "_refuse_unauthenticated", not_refused)
    book = _seed_book(book_env, 260)
    payload = {
        "userId": "u1", "bookId": book, "filename": f"{book}.txt",
        "chapters": [{"title": "Mới D", "content": "Mới D\n\nNội dung."}], "appendId": "ap-route-0001",
    }
    assert toc_client.post("/api/append-chapters", json=payload).status_code == 200
    assert toc_client.post("/api/append-chapters", json=payload).json()["totalChapters"] == 261
    bad = toc_client.post("/api/append-chapters", json={**payload, "appendId": "bad id!"})
    assert bad.status_code == 400


def test_migration_records_a_pending_append_whose_chapters_are_in_the_master(book_env):
    import asyncio
    from app.services import book_service

    book_env.put("users/u1/files/mig.txt", _book_master(260))
    book_env.docs["users", "u1", "stories", "mig"] = {
        "title": "mig", "filename": "mig.txt", "dirtyOp": "append", "dirtyTotal": 260,
        "dirtyDigest": "x", "dirtyAppendId": "ap-migrate-01",
    }
    asyncio.run(book_service.migrate_legacy_book_to_segments("u1", "mig", "mig.txt"))
    doc = book_env.docs["users", "u1", "stories", "mig"]
    assert doc["appliedAppends"] == ["ap-migrate-01"] and doc.get("dirtyOp") is None


def test_update_with_a_stale_chapter_total_changes_nothing(book_env, toc_client):
    book = _seed_book(book_env, 5)
    before = book_env.text(f"users/u1/files/{book}.txt")
    response = toc_client.post("/api/update-chapter", data={
        "userId": "u1", "bookId": book, "filename": f"{book}.txt", "chapterIndex": "0",
        "newContent": "Mới", "expectedTotal": "4",
    })
    assert response.status_code == 409
    assert book_env.text(f"users/u1/files/{book}.txt") == before


def test_update_fits_the_limit_for_multibyte_vietnamese(book_env, toc_client, monkeypatch):
    from app.routers import books

    monkeypatch.setattr(books, "MAX_NEW_CONTENT_CHARS", 3000)
    book = _seed_book(book_env, 5)
    data = {"userId": "u1", "bookId": book, "filename": f"{book}.txt", "chapterIndex": "0"}
    accepted = toc_client.post("/api/update-chapter", data={**data, "newContent": "ộ" * 3000})
    assert accepted.status_code == 200, accepted.text
    too_long = toc_client.post("/api/update-chapter", data={**data, "newContent": "ộ" * 3001})
    assert too_long.status_code == 413


def _stored_chapters(backend, book):
    from app.parsers import parse_chapters_from_text
    return parse_chapters_from_text(backend.text(f"users/u1/files/{book}.txt"))


def _assert_layout_matches(backend, book):
    import json
    from app.parsers import _build_segment_data, partition_chapters
    chapters = _stored_chapters(backend, book)
    _, counts = _build_segment_data(chapters)
    toc = json.loads(backend.text(f"users/u1/stories/{book}/toc.json"))
    meta = backend.docs["users", "u1", "stories", book]
    assert toc == {"titles": [chapter["title"] for chapter in chapters], "counts": counts}
    assert meta["chapterCounts"] == counts and meta["totalChapters"] == len(chapters)
    assert meta.get("dirtyOp") is None
    for index, part in enumerate(partition_chapters(chapters)):
        data, _ = _build_segment_data(part)
        assert json.loads(backend.text(f"users/u1/stories/{book}/segments/v2/seg_{index}.json")) == data


def _uploads_of(book, segments):
    return sorted(
        [f"users/u1/files/{book}.txt", f"users/u1/stories/{book}/toc.json"]
        + [f"users/u1/stories/{book}/segments/v2/seg_{index}.json" for index in segments]
    )


def _run_edit(book, operation):
    import asyncio
    from app.services import book_service
    if operation[0] == "delete":
        return asyncio.run(book_service.delete_book_chapters("u1", book, f"{book}.txt", operation[1]))
    return asyncio.run(book_service.update_book_chapter("u1", book, f"{book}.txt", operation[1], operation[2]))


def test_streamed_edits_and_deletes_across_segment_boundaries_match_the_model(book_env):
    from app.parsers import parse_chapters_from_text

    book = _seed_book(book_env, 260)
    model = _stored_chapters(book_env, book)
    steps = [
        ("update", 49, _chapter_text(50, "Biên 49.")),
        ("update", 50, _chapter_text(51, "Biên 50.")),
        ("update", 10, "Tách một\n\n===\n\nTách hai."),
        ("delete", [49, 50]),
        ("delete", [120, 200]),
        ("update", 199, "   "),
        ("delete", [0, 254]),
    ]
    for operation in steps:
        _run_edit(book, operation)
        if operation[0] == "delete":
            model = [chapter for index, chapter in enumerate(model) if index not in operation[1]]
        else:
            model[operation[1]:operation[1] + 1] = parse_chapters_from_text(operation[2])
        assert _stored_chapters(book_env, book) == model
        _assert_layout_matches(book_env, book)


@pytest.mark.parametrize("operation, segments", [
    (("delete", [120]), [2, 3, 4, 5]),
    (("delete", [259]), [5]),
    (("delete", [0]), [0, 1, 2, 3, 4, 5]),
    (("update", 75, "Sửa."), [1]),
    (("update", 49, "Một\n\n===\n\nHai."), [0, 1, 2, 3, 4, 5]),
])
def test_only_the_segments_from_the_first_changed_one_are_uploaded(book_env, operation, segments):
    book = _seed_book(book_env, 260)
    _run_edit(book, operation)
    assert sorted(book_env.uploads) == _uploads_of(book, segments)
    _assert_layout_matches(book_env, book)


def test_metadata_that_disagrees_with_the_master_forces_a_full_rewrite(book_env):
    import json
    from app.parsers import parse_chapters_from_text

    toc_path = "users/u1/stories/{}/toc.json"
    book = _seed_book(book_env, 260, "m1")
    toc = json.loads(book_env.text(toc_path.format(book)))
    toc["titles"][3] = "Lệch tiêu đề"
    book_env.put(toc_path.format(book), json.dumps(toc))
    _run_edit(book, ("update", 200, "Sửa 200."))
    assert sorted(book_env.uploads) == _uploads_of(book, range(6))
    _assert_layout_matches(book_env, book)

    book = _seed_book(book_env, 260, "m2")
    book_env.docs["users", "u1", "stories", book]["chapterCounts"][7] += 1
    _run_edit(book, ("update", 200, "Sửa 200."))
    assert sorted(book_env.uploads) == _uploads_of(book, range(6))
    _assert_layout_matches(book_env, book)

    book = _seed_book(book_env, 260, "m3")
    toc = json.loads(book_env.text(toc_path.format(book)))
    toc["titles"][230] = "Lệch sau đoạn sửa"
    book_env.put(toc_path.format(book), json.dumps(toc))
    _run_edit(book, ("update", 200, "Sửa 200."))
    assert sorted(book_env.uploads) == _uploads_of(book, range(6))
    _assert_layout_matches(book_env, book)
    assert parse_chapters_from_text(book_env.text(f"users/u1/files/{book}.txt"))[200]["content"] == "Sửa 200."


def test_a_segment_failure_during_delete_is_repaired_by_the_next_delete(book_env):
    import asyncio
    from app.services import book_service

    book = _seed_book(book_env, 260)
    model = _stored_chapters(book_env, book)
    book_env.fail(f"stories/{book}/segments/v2/seg_3.json")
    with pytest.raises(RuntimeError):
        _run_edit(book, ("delete", [10]))
    assert book_env.docs["users", "u1", "stories", book].get("dirtyOp") == "rewrite"

    model = [chapter for index, chapter in enumerate(model) if index != 10]
    asyncio.run(book_service.delete_book_chapters("u1", book, f"{book}.txt", [0], expected_total=259))
    model = model[1:]
    assert _stored_chapters(book_env, book) == model
    _assert_layout_matches(book_env, book)


def test_streamed_segment_uploads_never_run_more_than_four_at_once(book_env, monkeypatch):
    import threading
    import time
    from app.services import book_service

    book = _seed_book(book_env, 600)
    lock, active, peak = threading.Lock(), [0], [0]
    original = book_service._upload_json_blob

    def tracked(blob, payload, *args, **kwargs):
        if "/segments/" not in blob.path:
            return original(blob, payload, *args, **kwargs)
        with lock:
            active[0] += 1
            peak[0] = max(peak[0], active[0])
        try:
            time.sleep(0.03)
            return original(blob, payload, *args, **kwargs)
        finally:
            with lock:
                active[0] -= 1

    monkeypatch.setattr(book_service, "_upload_json_blob", tracked)
    _run_edit(book, ("delete", [0]))
    assert len([path for path in book_env.uploads if "/segments/" in path]) == 12
    assert 2 <= peak[0] <= book_service.SEGMENT_UPLOAD_CONCURRENCY
    _assert_layout_matches(book_env, book)


def test_a_failed_segment_upload_waits_for_the_others_before_the_book_is_released(book_env, monkeypatch):
    import threading
    import time
    from app.services import book_service
    from app.services.cache_service import book_lock

    book = _seed_book(book_env, 600)
    lock, counts = threading.Lock(), {"started": 0, "finished": 0, "active": 0}
    original = book_service._upload_json_blob

    def tracked(blob, payload, *args, **kwargs):
        if "/segments/" not in blob.path:
            return original(blob, payload, *args, **kwargs)
        with lock:
            counts["started"] += 1
            counts["active"] += 1
        try:
            time.sleep(0.1)
            return original(blob, payload, *args, **kwargs)
        finally:
            with lock:
                counts["finished"] += 1
                counts["active"] -= 1

    monkeypatch.setattr(book_service, "_upload_json_blob", tracked)
    book_env.fail(f"stories/{book}/segments/v2/seg_1.json")
    with pytest.raises(RuntimeError):
        _run_edit(book, ("delete", [0]))
    assert counts["active"] == 0 and counts["started"] == counts["finished"] > 1
    assert not book_lock("u1", book).locked()


def test_cancelled_delete_waits_for_its_segment_uploads_before_releasing_the_book(book_env, monkeypatch):
    import asyncio
    import threading
    from app.services import book_service
    from app.services.cache_service import book_lock

    book = _seed_book(book_env, 260)
    started, release, finished = threading.Event(), threading.Event(), []
    original = book_service._upload_json_blob

    def gated(blob, payload, *args, **kwargs):
        if "/segments/" not in blob.path:
            return original(blob, payload, *args, **kwargs)
        started.set()
        release.wait(5)
        original(blob, payload, *args, **kwargs)
        finished.append(blob.path)

    monkeypatch.setattr(book_service, "_upload_json_blob", gated)

    async def scenario():
        task = asyncio.create_task(book_service.delete_book_chapters("u1", book, f"{book}.txt", [0]))
        while not started.is_set():
            await asyncio.sleep(0.01)
        task.cancel()
        threading.Timer(0.2, release.set).start()
        with pytest.raises(asyncio.CancelledError):
            await task
        return len(finished), book_lock("u1", book).locked()

    uploaded, locked = asyncio.run(scenario())
    assert uploaded >= 1 and not locked


def test_edits_and_deletes_never_load_the_whole_chapter_list(book_env, monkeypatch):
    from app.services import book_service

    book = _seed_book(book_env, 260)

    def refuse(*args, **kwargs):
        raise AssertionError("whole-book parse used during an edit")

    monkeypatch.setattr(book_service, "parse_chapters_from_file", refuse)
    _run_edit(book, ("update", 5, "Không tải hết."))
    _run_edit(book, ("delete", [120]))
    _run_edit(book, ("delete", [0]))
    _assert_layout_matches(book_env, book)


def test_the_dirty_marker_is_set_before_the_master_moves_and_cleared_last(book_env, monkeypatch):
    from app.services import book_service

    book = _seed_book(book_env, 260)
    key = ("users", "u1", "stories", book)
    markers = []
    original = book_service._upload_master

    def recording(blob, file_path, user_id, filename):
        markers.append(book_env.docs[key].get("dirtyOp"))
        return original(blob, file_path, user_id, filename)

    monkeypatch.setattr(book_service, "_upload_master", recording)
    _run_edit(book, ("update", 5, "Đánh dấu."))
    _run_edit(book, ("delete", [3]))
    assert markers == ["edit", "rewrite"]
    assert book_env.docs[key].get("dirtyOp") is None


def test_a_stale_total_on_a_large_book_uploads_nothing(book_env):
    import asyncio
    from app.services import book_service
    from app.services.book_service import BookEditError

    book = _seed_book(book_env, 260)
    before = book_env.text(f"users/u1/files/{book}.txt")
    with pytest.raises(BookEditError) as conflict:
        asyncio.run(book_service.delete_book_chapters("u1", book, f"{book}.txt", [3], expected_total=259))
    assert conflict.value.status_code == 409
    assert book_env.uploads == [] and book_env.text(f"users/u1/files/{book}.txt") == before
