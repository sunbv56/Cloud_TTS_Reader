import asyncio
import datetime
import gc
import io
import json
import os
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient
from app.server import create_app
from app.core import security, database
from app.parsers import build_chapters_summary, parse_chapters_from_text
from app.routers import books as books_router
from app.services import book_service, cache_service

TEST_UID = "test_user_e2e_123"


class _MockBlob:
    def __init__(self, path, store):
        self.path = path
        self._store = store

    def upload_from_filename(self, filename, content_type=None):
        with open(filename, "rb") as f:
            self._store[self.path] = f.read()

    def upload_from_string(self, data, content_type=None):
        if isinstance(data, str):
            self._store[self.path] = data.encode("utf-8")
        else:
            self._store[self.path] = bytes(data)

    def download_as_text(self):
        if self.path not in self._store:
            raise FileNotFoundError(f"Blob not found: {self.path}")
        val = self._store[self.path]
        return val.decode("utf-8") if isinstance(val, bytes) else str(val)

    def download_as_bytes(self):
        if self.path not in self._store:
            raise FileNotFoundError(f"Blob not found: {self.path}")
        val = self._store[self.path]
        return val if isinstance(val, bytes) else str(val).encode("utf-8")

    def download_to_filename(self, filename):
        os.makedirs(os.path.dirname(os.path.abspath(filename)), exist_ok=True)
        with open(filename, "wb") as f:
            f.write(self.download_as_bytes())

    def exists(self):
        return self.path in self._store

    def delete(self):
        self._store.pop(self.path, None)


class _MockStorageBackend:
    provider_name = "mock_storage"

    def __init__(self):
        self._files = {}

    def bucket(self):
        return self

    def blob(self, path):
        return _MockBlob(path, self._files)

    def list_keys(self, prefix):
        return [k for k in self._files if k.startswith(prefix)]

    def delete_prefix(self, prefix):
        for k in self.list_keys(prefix):
            self._files.pop(k, None)

    def is_not_found(self, exc):
        return isinstance(exc, FileNotFoundError) or "not found" in str(exc).lower()

    def get_diagnostic_info(self):
        return {"provider": "mock_storage", "bucket": "test-mock-bucket", "connected": True, "error": None}


class _MockDocSnapshot:
    def __init__(self, exists, data, doc_id):
        self.exists = exists
        self._data = data
        self.id = doc_id

    def to_dict(self):
        return dict(self._data) if self._data is not None else None


def _sanitize_mock_data(data):
    import datetime
    if isinstance(data, dict):
        new_d = {}
        for k, v in data.items():
            if hasattr(v, "__class__") and "Sentinel" in v.__class__.__name__:
                new_d[k] = datetime.datetime.now(datetime.timezone.utc)
            elif isinstance(v, dict):
                new_d[k] = _sanitize_mock_data(v)
            elif isinstance(v, list):
                new_d[k] = [_sanitize_mock_data(x) for x in v]
            else:
                new_d[k] = v
        return new_d
    elif isinstance(data, list):
        return [_sanitize_mock_data(x) for x in data]
    return data


class _MockDocRef:
    def __init__(self, path, store):
        self.path = path
        self._store = store
        self.id = path.rstrip("/").split("/")[-1]

    def set(self, data, merge=False):
        clean = _sanitize_mock_data(data)
        if merge and self.path in self._store:
            self._store[self.path].update(clean)
        else:
            self._store[self.path] = dict(clean)

    def update(self, data):
        clean = _sanitize_mock_data(data)
        if self.path in self._store:
            self._store[self.path].update(clean)
        else:
            self._store[self.path] = dict(clean)

    def get(self):
        exists = self.path in self._store
        data = self._store.get(self.path)
        return _MockDocSnapshot(exists, data, self.id)

    def delete(self):
        self._store.pop(self.path, None)

    def collection(self, name):
        return _MockCollection(f"{self.path}/{name}", self._store)


class _MockCollection:
    def __init__(self, path, store):
        self.path = path
        self._store = store

    def document(self, doc_id=None):
        if not doc_id:
            import uuid
            doc_id = str(uuid.uuid4())
        return _MockDocRef(f"{self.path}/{doc_id}", self._store)

    def stream(self):
        prefix = f"{self.path}/"
        docs = []
        for k in list(self._store.keys()):
            if k.startswith(prefix):
                suffix = k[len(prefix):]
                if "/" not in suffix:
                    docs.append(_MockDocRef(k, self._store).get())
        return docs


class _MockFirestore:
    def __init__(self):
        self._store = {}

    def collection(self, name):
        return _MockCollection(name, self._store)


@pytest.fixture(autouse=True)
def mock_auth(monkeypatch):
    """Bypass Firebase token validation and mock cloud storage/firestore for hermetic integration tests."""
    monkeypatch.setattr(security, "firebase_admin_initialized", True)
    monkeypatch.setattr(database, "firebase_admin_initialized", True)

    def fake_verify_id_token(token, clock_skew_seconds=10):
        if not token or token == "invalid_token":
            raise ValueError("Invalid token")
        return {"uid": TEST_UID, "email": "test@example.com"}

    monkeypatch.setattr(security.auth, "verify_id_token", fake_verify_id_token)

    mock_storage = _MockStorageBackend()
    mock_firestore = _MockFirestore()

    monkeypatch.setattr(database, "storage", mock_storage)
    monkeypatch.setattr(database, "db_admin", mock_firestore)

    import app.routers.books as books_mod
    monkeypatch.setattr(books_mod, "storage", mock_storage)
    monkeypatch.setattr(books_mod, "db_admin", mock_firestore)

    import app.services.book_service as bs_mod
    monkeypatch.setattr(bs_mod, "storage", mock_storage)
    monkeypatch.setattr(bs_mod, "db_admin", mock_firestore)

    import app.services.cache_service as cs_mod
    if hasattr(cs_mod, "storage"):
        monkeypatch.setattr(cs_mod, "storage", mock_storage)
    if hasattr(cs_mod, "db_admin"):
        monkeypatch.setattr(cs_mod, "db_admin", mock_firestore)

    import app.routers.system as sys_mod
    if hasattr(sys_mod, "storage"):
        monkeypatch.setattr(sys_mod, "storage", mock_storage)

@pytest.fixture
def client():
    app = create_app()
    with TestClient(app) as c:
        yield c

class TestSystemAndConfigFlow:
    def test_index_html_served(self, client):
        res = client.get("/")
        assert res.status_code == 200
        assert "<!DOCTYPE html>" in res.text
        assert "html" in res.text

    def test_ping_endpoint(self, client):
        res = client.get("/api/ping")
        assert res.status_code == 200
        assert res.json() == {"status": "ok", "message": "Keep-alive ping received"}

    def test_firebase_config_endpoint(self, client):
        res = client.get("/api/firebase-config")
        assert res.status_code == 200
        data = res.json()
        for key in ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId"]:
            assert key in data

    def test_storage_status(self, client):
        res = client.get("/api/system/storage-status")
        assert res.status_code in [200, 503]
        data = res.json()
        assert "status" in data
        assert "storage" in data

    def test_memory_stats_and_trim(self, client):
        stats_res = client.get("/api/system/memory-stats")
        assert stats_res.status_code == 200
        stats = stats_res.json()
        assert "python" in stats

        trim_res = client.post("/api/system/memory-trim")
        assert trim_res.status_code == 200
        assert trim_res.json()["status"] == "ok"


class TestBookAndChapterLifecycle:
    def test_parse_import_txt(self, client):
        content = "Chương 1: Mở đầu\nĐây là câu thứ nhất. Đây là câu thứ hai.\n===\nChương 2: Diễn biến\nNội dung chương 2."
        files = {"file": ("test_story.txt", io.BytesIO(content.encode("utf-8")), "text/plain")}
        res = client.post("/api/parse-import", data={"userId": TEST_UID}, files=files,
                          headers={"Authorization": "Bearer mock_valid_token"})
        assert res.status_code == 200
        data = res.json()
        assert data["title"] == "test_story"
        assert len(data["chapters"]) == 2
        assert data["chapters"][0]["title"] == "Chương 1: Mở đầu"

    def test_parse_import_rejects_unsupported_extension(self, client):
        files = {"file": ("test.exe", b"binarycontent", "application/octet-stream")}
        res = client.post("/api/parse-import", data={"userId": TEST_UID}, files=files,
                          headers={"Authorization": "Bearer mock_valid_token"})
        assert res.status_code == 415

    def test_upload_story_via_api_key_registers_library_entry(self, client, monkeypatch):
        import app.routers.books as books_mod
        monkeypatch.setattr(security, "_AUTOMATION_KEYS", {"ctr_test": TEST_UID})
        content = "Chương 1: Khởi đầu\nCâu 1.\n===\nChương 2: Tiếp theo\nCâu 2."
        files = {"file": ("n8n_story.txt", io.BytesIO(content.encode("utf-8")), "text/plain")}
        res = client.post("/api/upload-story", data={"userId": TEST_UID}, files=files,
                          headers={"X-API-Key": "ctr_test"})
        assert res.status_code == 200
        body = res.json()
        progress = books_mod.db_admin._store[f"users/{TEST_UID}/progress/{body['storyId']}"]
        assert progress["title"] == "n8n_story"
        assert progress["filename"] == body["filename"]
        assert "last_read_chunk" not in progress

    def test_upload_story_lifecycle_unsegmented(self, client):
        content = "Chương 1: Khởi đầu\nCâu 1. Câu 2.\n===\nChương 2: Tiếp theo\nCâu 3. Câu 4."
        files = {"file": ("demo_novel.txt", io.BytesIO(content.encode("utf-8")), "text/plain")}
        data = {"userId": TEST_UID}
        headers = {"Authorization": "Bearer mock_valid_token"}
        res = client.post("/api/upload-story", data=data, files=files, headers=headers)
        assert res.status_code == 200
        res_data = res.json()
        assert "storyId" in res_data
        story_id = res_data["storyId"]
        canonical_filename = res_data["filename"]
        assert res_data["isSegmented"] is False

        # 1. Fetch metadata
        meta_res = client.get(f"/api/stories/{TEST_UID}/{story_id}/metadata", headers=headers)
        assert meta_res.status_code == 200
        meta = meta_res.json()
        assert meta["title"] == "demo_novel"
        assert meta["totalChapters"] == 2
        assert len(meta["chaptersSummary"]) == 2

        # 2. Get chapter sentences (via FormData payload as sent by frontend)
        sent_data = {
            "userId": TEST_UID,
            "filename": canonical_filename,
            "chapterIndex": 0
        }
        sent_res = client.post("/api/get-chapter-sentences", data=sent_data, headers=headers)
        assert sent_res.status_code == 200
        sent_json = sent_res.json()
        assert len(sent_json["sentences"]) > 0

        # 3. Get chapter content for editing (via FormData)
        edit_data = {
            "userId": TEST_UID,
            "bookId": story_id,
            "filename": canonical_filename,
            "chapterIndex": 0
        }
        content_res = client.post("/api/get-chapter-content", data=edit_data, headers=headers)
        assert content_res.status_code == 200
        content_data = content_res.json()
        assert "Chương 1: Khởi đầu" in content_data["content"]

        # 4. Update chapter (via FormData)
        update_data = {
            "userId": TEST_UID,
            "bookId": story_id,
            "filename": canonical_filename,
            "chapterIndex": 0,
            "newContent": "Chương 1: Đã sửa đổi\nCâu 1 đã sửa. Câu 2 đã sửa."
        }
        update_res = client.post("/api/update-chapter", data=update_data, headers=headers)
        assert update_res.status_code == 200
        updated_data = update_res.json()
        assert "title" in updated_data
        assert "sentences" in updated_data

        # 5. Append chapters (via JSON payload)
        append_payload = {
            "userId": TEST_UID,
            "bookId": story_id,
            "filename": canonical_filename,
            "chapters": [
                {"title": "Chương 3: Ngoại truyện", "content": "Chương 3: Ngoại truyện\nCâu mới ngoại truyện.", "included": True}
            ]
        }
        append_res = client.post("/api/append-chapters", json=append_payload, headers=headers)
        assert append_res.status_code == 200

        # Verify new chapter count
        meta_res2 = client.get(f"/api/stories/{TEST_UID}/{story_id}/metadata", headers=headers)
        assert meta_res2.status_code == 200
        assert meta_res2.json()["totalChapters"] == 3

        # 6. Export text
        export_res = client.get(f"/api/stories/{TEST_UID}/{story_id}/export-text", headers=headers)
        assert export_res.status_code == 200
        assert "Chương" in export_res.text

        # 7. Delete chapters (via FormData)
        del_data = {
            "userId": TEST_UID,
            "bookId": story_id,
            "filename": canonical_filename,
            "indices": json.dumps([2])
        }
        del_res = client.post("/api/delete-chapters", data=del_data, headers=headers)
        assert del_res.status_code == 200
        assert "chapters" in del_res.json()

        # 8. Clean up / delete story storage
        del_storage_res = client.delete(f"/api/stories/{TEST_UID}/{story_id}/storage", headers=headers)
        assert del_storage_res.status_code == 200

    def test_upload_story_lifecycle_segmented(self, client):
        # Generate > 200 chapters to trigger segmentation
        chaps = [f"Chương {i}: Tiêu đề {i}\nNội dung câu thứ nhất của chương {i}." for i in range(1, 210)]
        content = "\n===\n".join(chaps)
        files = {"file": ("large_novel.txt", io.BytesIO(content.encode("utf-8")), "text/plain")}
        data = {"userId": TEST_UID}
        headers = {"Authorization": "Bearer mock_valid_token"}
        res = client.post("/api/upload-story", data=data, files=files, headers=headers)
        assert res.status_code == 200
        res_data = res.json()
        assert res_data["isSegmented"] is True
        story_id = res_data["storyId"]

        # Fetch Segment 0 with version=2 (as requested by frontend)
        seg_res = client.get(f"/api/stories/{TEST_UID}/{story_id}/segments/0?version=2", headers=headers)
        assert seg_res.status_code == 200
        seg = seg_res.json()
        assert "chapters" in seg
        assert len(seg["chapters"]) == 50

        # Fetch Segment 4 (chapters 200-208)
        seg4_res = client.get(f"/api/stories/{TEST_UID}/{story_id}/segments/4?version=2", headers=headers)
        assert seg4_res.status_code == 200
        seg4 = seg4_res.json()
        assert "chapters" in seg4
        assert len(seg4["chapters"]) == 9

        # Clean up
        client.delete(f"/api/stories/{TEST_UID}/{story_id}/storage", headers=headers)


AUTH = {"Authorization": "Bearer mock_valid_token"}
BOOK_ID = "book1"
FILENAME = "book1.txt"
STORY_DOC = f"users/{TEST_UID}/stories/{BOOK_ID}"
MASTER = f"users/{TEST_UID}/files/{FILENAME}"
STORY_PREFIX = f"users/{TEST_UID}/stories/{BOOK_ID}"


class _RecordingBlob(_MockBlob):
    def __init__(self, path, backend):
        super().__init__(path, backend._files)
        self._backend = backend

    def _record(self):
        self._backend.threads.add(threading.get_ident())
        time.sleep(self._backend.delay)

    def exists(self):
        self._record()
        return super().exists()

    def download_as_bytes(self):
        self._record()
        return super().download_as_bytes()

    def upload_from_filename(self, filename, content_type=None):
        self._record()
        self._backend.uploads.append(self.path)
        super().upload_from_filename(filename, content_type)

    def upload_from_string(self, data, content_type=None):
        self._record()
        self._backend.uploads.append(self.path)
        super().upload_from_string(data, content_type)

    def delete(self):
        self._record()
        super().delete()


class _RecordingStorage(_MockStorageBackend):
    def __init__(self):
        super().__init__()
        self.uploads = []
        self.threads = set()
        self.delay = 0

    def blob(self, path):
        return _RecordingBlob(path, self)

    def delete_prefix(self, prefix):
        self.threads.add(threading.get_ident())
        super().delete_prefix(prefix)


@pytest.fixture
def backend(monkeypatch):
    storage = _RecordingStorage()
    for module in (database, books_router, book_service):
        monkeypatch.setattr(module, "storage", storage)
    # A contended asyncio primitive stays bound to the loop that contended it.
    monkeypatch.setattr(cache_service, "_storage_io_semaphore", asyncio.Semaphore(4))
    monkeypatch.setattr(cache_service, "_firestore_io_semaphore", asyncio.Semaphore(4))
    monkeypatch.setattr(book_service, "_book_rewrite_semaphore", asyncio.Semaphore(1))
    monkeypatch.setattr(security, "_import_semaphore", asyncio.Semaphore(1))
    return storage


def _story():
    return books_router.db_admin._store[STORY_DOC]


def _book_text(total):
    return "\n\n===\n\n".join(f"Chương {i}\nNội dung {i}." for i in range(total))


def _seed_book(client, storage, total):
    """Seed a book through the rewrite path, so every stored object is consistent."""
    storage._files[MASTER] = _book_text(total).encode()
    books_router.db_admin._store[STORY_DOC] = {"title": "Tên thật", "filename": FILENAME}
    assert _delete(client, []).status_code == 200
    storage.uploads.clear()


def _edit_form(index, content):
    return {"userId": TEST_UID, "bookId": BOOK_ID, "filename": FILENAME, "chapterIndex": index, "newContent": content}


def _update(client, index, content):
    return client.post("/api/update-chapter", data=_edit_form(index, content), headers=AUTH)


def _delete(client, indices):
    return client.post("/api/delete-chapters", headers=AUTH, data={
        "userId": TEST_UID, "bookId": BOOK_ID, "filename": FILENAME, "indices": json.dumps(indices)})


def _assert_consistent(storage):
    """Master, segments, metadata and TOC must describe the same chapters; returns them."""
    chapters = parse_chapters_from_text(storage._files[MASTER].decode())
    summary = build_chapters_summary(chapters)
    titles = [item["title"] for item in summary]
    counts = [item["count"] for item in summary]
    assert json.loads(storage._files[f"{STORY_PREFIX}/toc.json"]) == {"titles": titles, "counts": counts}
    story = _story()
    assert story["totalChapters"] == len(chapters)
    if not story["isSegmented"]:
        assert story["chaptersSummary"] == summary
        return chapters
    assert story["chapterCounts"] == counts
    stored = []
    for index in range(story["segmentsCount"]):
        stored += json.loads(storage._files[f"{STORY_PREFIX}/segments/v2/seg_{index}.json"])
    assert [(c["title"], len(c["sentences"])) for c in stored] == list(zip(titles, counts))
    return chapters


class TestChapterMutations:
    @pytest.mark.parametrize("total", [3, 205])
    def test_edited_heading_reaches_every_copy_of_the_title(self, client, backend, total):
        _seed_book(client, backend, total)
        res = _update(client, 1, "\r\n  Tên mới \r\nCâu một.\r\nCâu hai.")
        assert res.json() == {"title": "Tên mới", "count": 3, "sentences": ["Tên mới", "Câu một.", "Câu hai."]}
        assert _assert_consistent(backend)[1]["title"] == "Tên mới"

    def test_edit_uploads_only_the_affected_segment(self, client, backend):
        _seed_book(client, backend, 205)
        assert _update(client, 60, "Tên mới\nCâu.").status_code == 200
        assert sorted(backend.uploads) == sorted([
            MASTER, f"{STORY_PREFIX}/segments/v2/seg_1.json", f"{STORY_PREFIX}/toc.json"])
        _assert_consistent(backend)

    @pytest.mark.parametrize("content,delta", [("Một\nA.\n===\nHai\nB.", 1), ("\n===\n", -1)])
    def test_edit_changing_chapter_count_rewrites_the_book(self, client, backend, content, delta):
        _seed_book(client, backend, 210)
        assert _update(client, 60, content).status_code == 200
        assert len(_assert_consistent(backend)) == 210 + delta

    def test_edit_heals_segments_that_drifted_from_the_master(self, client, backend):
        _seed_book(client, backend, 205)
        toc = json.loads(backend._files[f"{STORY_PREFIX}/toc.json"])
        toc["titles"][150] = "Tên cũ"
        backend._files[f"{STORY_PREFIX}/toc.json"] = json.dumps(toc).encode()
        segment = json.loads(backend._files[f"{STORY_PREFIX}/segments/v2/seg_3.json"])
        segment[0]["title"] = "Tên cũ"
        backend._files[f"{STORY_PREFIX}/segments/v2/seg_3.json"] = json.dumps(segment).encode()
        assert _update(client, 0, "Tên mới\nCâu.").status_code == 200
        _assert_consistent(backend)

    def test_delete_chapters_returns_remaining_and_keeps_title(self, client, backend):
        _seed_book(client, backend, 205)
        res = _delete(client, [0, 0, 204, 999])
        assert res.json()["title"] == "book1"
        assert [c["title"] for c in res.json()["chapters"]] == [f"Chương {i}" for i in range(1, 204)]
        assert res.json()["chapters"][0]["count"] == 2
        _assert_consistent(backend)
        assert _story()["title"] == "Tên thật"

    def test_errors_keep_their_status(self, client, backend):
        assert _update(client, 0, "x").status_code == 404
        _seed_book(client, backend, 2)
        assert _update(client, 9, "x").status_code == 400
        content = {"userId": TEST_UID, "bookId": BOOK_ID, "filename": FILENAME, "chapterIndex": 9}
        assert client.post("/api/get-chapter-content", data=content, headers=AUTH).status_code == 400

    def test_master_is_recovered_from_segments(self, client, backend):
        _seed_book(client, backend, 205)
        del backend._files[MASTER]
        assert _update(client, 0, "Tên mới\nCâu.").status_code == 200
        assert len(_assert_consistent(backend)) == 205


def _run_concurrently(*requests):
    async def main():
        transport = httpx.ASGITransport(app=create_app())
        async with httpx.AsyncClient(transport=transport, base_url="http://test", headers=AUTH, timeout=60) as http:
            responses = await asyncio.gather(*(http.request(*args, **kwargs) for args, kwargs in requests))
            jobs = [job["task"] for job in books_router._import_jobs.values() if "task" in job]
            await asyncio.gather(*jobs)
            return threading.get_ident(), responses
    return asyncio.run(main())


def _request(*args, **kwargs):
    return args, kwargs


def _append_request(title, background):
    return _request("POST", "/api/append-chapters", json={
        "userId": TEST_UID, "bookId": BOOK_ID, "filename": FILENAME, "background": background,
        "chapters": [{"title": title, "content": f"{title}\nCâu."}]})


class TestConcurrentMutations:
    @pytest.mark.parametrize("background", [False, True])
    @pytest.mark.parametrize("total", [4, 205])
    def test_no_edit_is_lost(self, client, backend, total, background):
        _seed_book(client, backend, total)
        backend.delay = 0.01
        _, responses = _run_concurrently(
            _request("POST", "/api/update-chapter", data=_edit_form(0, "Sửa 0\nCâu.")),
            _append_request("Chương nối", background),
            _request("POST", "/api/update-chapter", data=_edit_form(total - 1, "Sửa cuối\nCâu.")),
            _request("POST", "/api/delete-chapters", data={
                "userId": TEST_UID, "bookId": BOOK_ID, "filename": FILENAME, "indices": "[1]"}),
            _request("POST", "/api/update-chapter", data=_edit_form(0, "Sửa 0 lần hai\nCâu.")),
        )
        assert [r.status_code for r in responses] == [200, 202 if background else 200, 200, 200, 200]
        titles = [chapter["title"] for chapter in _assert_consistent(backend)]
        assert len(titles) == total
        assert titles[0] == "Sửa 0 lần hai"
        assert "Chương 1" not in titles
        assert {"Sửa cuối", "Chương nối"} <= set(titles)

    def test_deleted_story_is_not_resurrected_by_a_queued_append(self, client, backend):
        _seed_book(client, backend, 205)
        backend.delay = 0.01
        _run_concurrently(
            _request("POST", "/api/update-chapter", data=_edit_form(0, "Sửa\nCâu.")),
            _request("DELETE", f"/api/stories/{TEST_UID}/{BOOK_ID}/storage", params={"filename": FILENAME}),
            _append_request("Chương nối", True),
        )
        assert backend._files == {}
        assert STORY_DOC not in books_router.db_admin._store

    def test_locks_are_released_and_forgotten(self, client, backend):
        _seed_book(client, backend, 3)
        _run_concurrently(*(
            _request("POST", "/api/update-chapter", data=_edit_form(i, f"Sửa {i}\nCâu.")) for i in range(3)))
        gc.collect()
        assert len(cache_service._book_locks) == 0

    def test_storage_calls_stay_off_the_event_loop(self, client, backend):
        _seed_book(client, backend, 205)
        backend.threads.clear()
        story = f"/api/stories/{TEST_UID}/{BOOK_ID}"
        webp = {"file": ("a.webp", b"RIFF", "image/webp")}
        requests = [
            _request("POST", "/api/update-chapter", data=_edit_form(0, "Sửa\nCâu.")),
            _request("POST", "/api/get-chapter-content", data=_edit_form(0, "")),
            _request("GET", f"{story}/export-text"),
            _request("PUT", f"{story}/images/manifest", json={"images": []}),
            _request("POST", f"{story}/images", data={"imageId": "img_12345678"}, files=webp),
            _request("DELETE", f"{story}/images/img_12345678"),
            _request("DELETE", f"{story}/images"),
            _request("DELETE", f"{story}/storage", params={"filename": FILENAME}),
        ]
        for request in requests:
            loop_thread, (response,) = _run_concurrently(request)
            assert response.status_code == 200, response.text
            assert backend.threads and loop_thread not in backend.threads
            backend.threads.clear()


class TestLegacyMigration:
    @pytest.fixture(autouse=True)
    def legacy_story(self, backend):
        backend._files[MASTER] = _book_text(210).encode()
        books_router.db_admin._store[STORY_DOC] = {
            "title": "Tên thật", "isSegmented": True, "segmentFormatVersion": 1, "segmentSize": 100}
        yield
        assert book_service._active_migrations == set()

    def _migrate(self, client):
        return client.post(f"/api/stories/{TEST_UID}/{BOOK_ID}/migrate", params={"filename": FILENAME}, headers=AUTH)

    def test_success_becomes_ready_and_keeps_title(self, client, backend):
        assert self._migrate(client).status_code == 202
        assert _story()["segmentationState"] == "ready"
        assert _story()["title"] == "Tên thật"
        assert _story()["segmentsCount"] == 5
        res = self._migrate(client)
        assert (res.status_code, res.json()) == (200, {"status": "ready", "isSegmented": True})

    def test_failure_is_recorded_and_can_be_retried(self, client, backend):
        master = backend._files.pop(MASTER)
        assert self._migrate(client).status_code == 202
        assert _story()["segmentationState"] == "failed"
        backend._files[MASTER] = master
        assert self._migrate(client).status_code == 202
        assert _story()["segmentationState"] == "ready"

    @pytest.mark.parametrize("age_seconds,state", [(None, "ready"), (600, "ready"), (10, "processing")])
    def test_interrupted_migration_restarts_once_stale(self, client, age_seconds, state):
        started = age_seconds and datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=age_seconds)
        _story().update(segmentationState="processing", segmentationStartedAt=started)
        assert self._migrate(client).status_code == 202
        assert _story()["segmentationState"] == state

    def test_story_deleted_while_queued_stays_deleted(self):
        del books_router.db_admin._store[STORY_DOC]
        book_service._active_migrations.add((TEST_UID, BOOK_ID))
        asyncio.run(book_service.migrate_legacy_book_to_segments(TEST_UID, BOOK_ID, FILENAME))
        assert STORY_DOC not in books_router.db_admin._store


class TestImageManifestAndMedia:
    def test_image_manifest_crud(self, client):
        story_id = "test_img_story_1"
        headers = {"Authorization": "Bearer mock_valid_token"}

        # 1. Get initial manifest (or 404/empty)
        get_res = client.get(f"/api/stories/{TEST_UID}/{story_id}/images/manifest", headers=headers)
        assert get_res.status_code in [200, 404]

        # 2. Put new manifest
        manifest_payload = {
            "images": [
                {"id": "img1", "chapterIndex": 0, "paragraphIndex": 1, "url": "https://example.com/1.png"}
            ]
        }
        put_res = client.put(f"/api/stories/{TEST_UID}/{story_id}/images/manifest", json=manifest_payload, headers=headers)
        assert put_res.status_code in [200, 503]


class TestWebSocketTTSProtocol:
    def test_websocket_auth_and_ping(self, client):
        with client.websocket_connect("/ws") as ws:
            ws.send_json({"type": "AUTH", "token": "mock_valid_token"})
            res = ws.receive_json()
            assert res == {"type": "AUTH_OK"}

            ws.send_json({"type": "PING"})
            pong = ws.receive_json()
            assert pong == {"type": "PONG"}
