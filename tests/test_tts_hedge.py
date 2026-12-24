import asyncio
import os
import threading
import time

import pytest

from app.services import audio_cache, bambu_provider, tts_service


class _FakeCommunicate:
    """Scripted Edge stream: behaviours are consumed in launch order."""
    behaviours = []
    proxies = []

    def __init__(self, text, voice, proxy=None, **kwargs):
        self.behaviour = _FakeCommunicate.behaviours.pop(0)
        _FakeCommunicate.proxies.append(proxy)

    async def stream(self):
        kind, delay = self.behaviour
        await asyncio.sleep(delay)
        if kind == "fail":
            raise tts_service.edge_tts.exceptions.NoAudioReceived("no audio")
        yield {"type": "WordBoundary", "offset": 0, "duration": 1, "text": kind}
        yield {"type": "audio", "data": kind.encode()}


@pytest.fixture
def fake_edge(monkeypatch):
    monkeypatch.setattr(tts_service.edge_tts, "Communicate", _FakeCommunicate)
    monkeypatch.setattr(tts_service, "EDGE_TTS_HEDGE_SECONDS", 0.05)
    monkeypatch.setattr(tts_service, "EDGE_TTS_PROXY", "http://proxy:1")
    _FakeCommunicate.proxies = []
    return _FakeCommunicate


async def _collect():
    return [c async for c in tts_service.synthesize_chunks("xin chào", "vi-VN-HoaiMyNeural")]


def test_stalled_direct_attempt_is_overtaken_by_proxy(fake_edge):
    fake_edge.behaviours = [("slow", 5), ("fast", 0)]
    chunks = asyncio.run(asyncio.wait_for(_collect(), 2))
    assert [c["data"] for c in chunks if c["type"] == "audio"] == [b"fast"]
    assert fake_edge.proxies == [None, "http://proxy:1"]


def test_failed_attempt_is_replaced_immediately(fake_edge):
    fake_edge.behaviours = [("fail", 0), ("ok", 0)]
    chunks = asyncio.run(_collect())
    assert [c["type"] for c in chunks] == ["WordBoundary", "audio"]


def test_all_attempts_failing_raises(fake_edge, monkeypatch):
    monkeypatch.setattr(tts_service, "GTTS_FALLBACK", False)
    fake_edge.behaviours = [("fail", 0)] * tts_service.EDGE_TTS_ATTEMPTS
    with pytest.raises(tts_service.edge_tts.exceptions.NoAudioReceived):
        asyncio.run(_collect())


def test_split_for_tts_keeps_short_text_whole():
    assert tts_service.split_for_tts("Xin chào.", limit=50) == ["Xin chào."]


def test_split_for_tts_breaks_at_sentences_then_clauses():
    text = "Câu một ngắn. Câu hai cũng ngắn! " + "vế dài, " * 12 + "kết thúc."
    pieces = tts_service.split_for_tts(text, limit=40)
    assert all(len(p) <= 40 for p in pieces)
    assert " ".join(pieces).split() == text.split()


def test_split_for_tts_never_leaves_a_punctuation_only_piece():
    pieces = tts_service.split_for_tts("Một câu khá dài ở đây. ... !!!", limit=22)
    assert all(tts_service._HAS_SPEECH.search(p) for p in pieces)


def test_pieces_are_stitched_in_order_with_rebased_offsets(monkeypatch):
    calls = []

    async def fake_piece(text, *args):
        calls.append(text)
        await asyncio.sleep(0.05 if text.startswith("A") else 0)  # later piece finishes first
        yield {"type": "WordBoundary", "offset": 100, "duration": 1, "text": text[0]}
        yield {"type": "audio", "data": b"x" * 6000}  # 1s at 48 kbit/s

    monkeypatch.setattr(tts_service, "_synthesize_piece", fake_piece)
    monkeypatch.setattr(tts_service, "split_for_tts", lambda text: ["A1", "B2", "C3"])
    chunks = asyncio.run(_collect())
    words = [(c["text"], c["offset"]) for c in chunks if c["type"] == "WordBoundary"]
    assert words == [("A", 100), ("B", 10_000_100), ("C", 20_000_100)]
    assert sum(len(c["data"]) for c in chunks if c["type"] == "audio") == 18000


def test_split_for_tts_keeps_first_piece_short():
    text = "Mở đầu ngắn gọn. " * 6 + "Câu tiếp theo dài hơn một chút để kiểm tra. " * 6
    pieces = tts_service.split_for_tts(text, limit=120, first_limit=40)
    assert len(pieces[0]) <= 40
    assert all(len(p) <= 120 for p in pieces[1:])
    assert " ".join(pieces).split() == text.split()


def test_synthesize_pieces_yields_in_order_as_soon_as_ready(monkeypatch):
    async def fake_piece(text, *args):
        await asyncio.sleep({"A": 0.01, "B": 0.2, "C": 0}[text])
        yield {"type": "audio", "data": text.encode()}

    monkeypatch.setattr(tts_service, "_synthesize_piece", fake_piece)
    monkeypatch.setattr(tts_service, "split_for_tts", lambda text: ["A", "B", "C"])

    async def run():
        loop = asyncio.get_running_loop()
        start, seen = loop.time(), []
        async for piece in tts_service.synthesize_pieces("x", "v"):
            seen.append((piece[0]["data"], round(loop.time() - start, 1)))
        return seen

    seen = asyncio.run(run())
    assert [d for d, _ in seen] == [b"A", b"B", b"C"]
    assert seen[0][1] < 0.1  # first piece is not held back by the slow second one


def test_edge_connections_are_capped_and_released(fake_edge, monkeypatch):
    monkeypatch.setattr(tts_service, "EDGE_TTS_MAX_CONNECTIONS", 2)
    monkeypatch.setattr(tts_service, "EDGE_TTS_HEDGE_SECONDS", 10)
    live = {"now": 0, "peak": 0}

    class Counting(_FakeCommunicate):
        async def stream(self):
            live["now"] += 1
            live["peak"] = max(live["peak"], live["now"])
            try:
                await asyncio.sleep(0.02)
                yield {"type": "audio", "data": b"a"}
            finally:
                live["now"] -= 1

    monkeypatch.setattr(tts_service.edge_tts, "Communicate", Counting)
    fake_edge.behaviours = [("ok", 0)] * 6

    async def run():
        await asyncio.gather(*[_collect() for _ in range(6)])
        slots = tts_service._get_edge_slots()
        return slots._value

    assert asyncio.run(run()) == 2  # every slot was given back
    assert live["peak"] == 2


class _Forbidden(Exception):
    status = 403


def test_route_refused_with_403_is_benched(fake_edge, monkeypatch):
    monkeypatch.setattr(tts_service, "_route_blocked_until", {})
    monkeypatch.setattr(tts_service, "EDGE_TTS_HEDGE_SECONDS", 10)

    class DirectBlocked(_FakeCommunicate):
        async def stream(self):
            if _FakeCommunicate.proxies[-1] is None:
                raise _Forbidden("403, message='Invalid response status'")
            yield {"type": "audio", "data": b"via-proxy"}

    monkeypatch.setattr(tts_service.edge_tts, "Communicate", DirectBlocked)
    fake_edge.behaviours = [("ok", 0)] * 10

    asyncio.run(_collect())  # direct 403 -> proxy
    fake_edge.proxies = []
    asyncio.run(_collect())  # direct is benched now: straight to proxy
    assert fake_edge.proxies == ["http://proxy:1"]


def test_no_audio_failures_do_not_bench_a_route(fake_edge, monkeypatch):
    monkeypatch.setattr(tts_service, "_route_blocked_until", {})
    fake_edge.behaviours = [("fail", 0), ("ok", 0)]
    asyncio.run(_collect())
    assert tts_service._usable_routes() == [None, "http://proxy:1"]


def test_proxy_toggle_off_keeps_every_attempt_direct(fake_edge):
    fake_edge.behaviours = [("slow", 5), ("fast", 0)]

    async def run():
        tts_service.set_tts_options(use_proxy=False)
        return await _collect()

    asyncio.run(asyncio.wait_for(run(), 2))
    assert fake_edge.proxies == [None, None]


def test_gtts_toggle_overrides_server_default(fake_edge, monkeypatch):
    monkeypatch.setattr(tts_service, "GTTS_FALLBACK", False)
    monkeypatch.setattr(tts_service, "_gtts_bytes", lambda text, lang: b"gtts")
    fake_edge.behaviours = [("fail", 0)] * tts_service.EDGE_TTS_ATTEMPTS

    async def run():
        tts_service.set_tts_options(gtts_fallback=True)
        return await _collect()

    chunks = asyncio.run(run())
    assert [c["data"] for c in chunks if c["type"] == "audio"] == [b"gtts"]


def _word(text, offset):
    return {"type": "WordBoundary", "offset": offset, "duration": 1, "text": text}


def _audio(data):
    return {"type": "audio", "data": data}


class _CacheEnv:
    def __init__(self, root):
        self.root = root
        self.calls = []
        self.script = None

    def use(self, max_bytes=10_000_000):
        self.cache = audio_cache.ChunkCache(str(self.root), max_bytes)
        return self.cache

    def flush(self):
        self.cache._writer.submit(lambda: None).result(5)

    def files(self):
        self.flush()
        return [p for p in self.root.rglob("*") if p.is_file()]


@pytest.fixture
def edge_cache(tmp_path, monkeypatch):
    env = _CacheEnv(tmp_path / "edge")
    monkeypatch.setattr(tts_service, "_edge_cache", env.use())
    monkeypatch.setattr(tts_service, "EDGE_TTS_HEDGE_SECONDS", 10)
    monkeypatch.setattr(tts_service, "EDGE_TTS_PROXY", None)
    monkeypatch.setattr(tts_service, "GTTS_FALLBACK", False)

    class Communicate:
        def __init__(self, text, voice, **kwargs):
            env.calls.append(text)
            self.text = text

        async def stream(self):
            if env.script:
                async for chunk in env.script(self.text):
                    yield chunk
                return
            yield _word(self.text[:4], 100)
            yield _audio(self.text[:1].encode() * 3000)
            yield _word("cuối", 200)
            yield _audio(b"z" * 3000)

    monkeypatch.setattr(tts_service.edge_tts, "Communicate", Communicate)
    return env


_LONG_TEXT = "Alpha mở đầu câu chuyện. " * 4 + "Beta tiếp nối thật dài. " * 7 + "Gamma kết thúc ở đây. " * 7


async def _chunks(text, *args):
    return [c async for c in tts_service.synthesize_chunks(text, *(args or ("v",)))]


async def _pieces(text):
    return [p async for p in tts_service.synthesize_pieces(text, "v")]


@pytest.mark.parametrize("collect", [_chunks, _pieces])
@pytest.mark.parametrize("text", ["  xin chào ", _LONG_TEXT])
def test_edge_cache_hit_equals_live_result(edge_cache, monkeypatch, collect, text):
    monkeypatch.setattr(tts_service, "_edge_cache", None)
    uncached = asyncio.run(collect(text))
    monkeypatch.setattr(tts_service, "_edge_cache", edge_cache.cache)
    miss = asyncio.run(collect(text))
    edge_cache.flush()
    edge_cache.calls.clear()
    hit = asyncio.run(collect(text))
    assert edge_cache.calls == []
    assert uncached == miss == hit
    if collect is _chunks:
        offsets = [c["offset"] for c in hit if c["type"] == "WordBoundary"]
        pieces = len(tts_service.split_for_tts(text))
        assert offsets == [n * 10_000_000 + o for n in range(pieces) for o in (100, 200)]


def test_edge_cache_hit_needs_no_connection_slot(edge_cache):
    asyncio.run(_pieces(_LONG_TEXT))
    edge_cache.flush()

    async def run():
        slots = tts_service._get_edge_slots()
        for _ in range(tts_service.EDGE_TTS_MAX_CONNECTIONS):
            await slots.acquire()
        return await asyncio.wait_for(_pieces(_LONG_TEXT), 2)

    assert len(asyncio.run(run())) > 1


def test_edge_cache_key_covers_every_parameter(edge_cache, monkeypatch):
    base = ("xin chào", "v", "+0%", "+0Hz", "+0%")
    variants = [base] + [base[:i] + (value,) + base[i + 1:] for i, value in
                         enumerate(["khác", "v2", "+10%", "+1Hz", "+5%"])]
    for args in variants:
        asyncio.run(_chunks(*args))
    monkeypatch.setattr(tts_service, "EDGE_CACHE_FORMAT", 99)
    asyncio.run(_chunks(*base))
    assert len(edge_cache.calls) == len(edge_cache.files()) == 7


def test_edge_cache_skips_gtts_audio(edge_cache, monkeypatch):
    async def fail(text):
        raise tts_service.edge_tts.exceptions.NoAudioReceived("no audio")
        yield

    edge_cache.script = fail
    monkeypatch.setattr(tts_service, "GTTS_FALLBACK", True)
    monkeypatch.setattr(tts_service, "_gtts_bytes", lambda text, lang: b"g" * 6000)
    assert asyncio.run(_chunks("xin chào"))[0]["engine"] == "gtts"
    assert edge_cache.files() == []


@pytest.mark.parametrize("chunks", [
    [_audio(b"a" * 6000)],
    [_word("a", 0), _word("b", 20_000_000), _audio(b"a" * 6000)],
])
def test_edge_cache_skips_incomplete_results(edge_cache, chunks):
    async def partial(text):
        for chunk in chunks:
            yield chunk

    edge_cache.script = partial
    assert asyncio.run(_chunks("xin chào")) == chunks
    assert edge_cache.files() == []


def test_edge_cache_skips_streams_cut_by_error_or_cancellation(edge_cache):
    async def broken(text):
        yield _word("a", 0)
        yield _audio(b"a" * 6000)
        raise RuntimeError("cut")

    async def stalled(text):
        yield _word("a", 0)
        yield _audio(b"a" * 6000)
        await asyncio.sleep(30)

    edge_cache.script = broken
    with pytest.raises(RuntimeError):
        asyncio.run(_chunks("xin chào"))

    async def cancel_midway():
        task = asyncio.create_task(_chunks("xin chào"))
        await asyncio.sleep(0.1)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    async def stop_reading():
        stream = tts_service.synthesize_chunks("xin chào", "v")
        async for chunk in stream:
            if chunk["type"] == "audio":
                break
        await stream.aclose()

    edge_cache.script = stalled
    asyncio.run(cancel_midway())
    asyncio.run(stop_reading())
    assert len(edge_cache.calls) == 3
    assert edge_cache.files() == []


@pytest.mark.parametrize("damage", [
    lambda blob: b"",
    lambda blob: blob[:-1],
    lambda blob: bytes(len(blob)),
    lambda blob: blob[:-1] + bytes([blob[-1] ^ 1]),
])
def test_edge_cache_drops_corrupt_entry_and_recovers(edge_cache, damage):
    live = asyncio.run(_chunks("xin chào"))
    [entry] = edge_cache.files()
    good = entry.read_bytes()
    entry.write_bytes(damage(good))
    key = (tts_service.EDGE_CACHE_FORMAT, "v", "+0%", "+0Hz", "+0%", "xin chào")
    assert edge_cache.cache.load(key) is None
    assert not entry.exists()
    entry.write_bytes(damage(good))
    assert asyncio.run(_chunks("xin chào")) == live
    edge_cache.flush()
    assert entry.read_bytes() == good


def test_edge_cache_write_failure_keeps_playback(edge_cache, monkeypatch):
    def disk_full(src, dst):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(audio_cache.os, "replace", disk_full)
    for _ in range(edge_cache.cache.MAX_PENDING_WRITES + 2):
        assert len(asyncio.run(_chunks("xin chào"))) == 4
        edge_cache.flush()
    assert edge_cache.files() == []
    monkeypatch.undo()
    edge_cache.cache.store_later(("k",), [_audio(b"a")])
    assert len(edge_cache.files()) == 1  # failed writes gave their queue place back


def test_edge_cache_slow_disk_never_delays_audio(edge_cache, monkeypatch):
    release = threading.Event()
    written = []

    def slow_write(path, data):
        release.wait(5)
        written.append(path)

    monkeypatch.setattr(audio_cache, "write_atomic", slow_write)
    try:
        asyncio.run(asyncio.wait_for(_pieces(_LONG_TEXT), 2))
        for i in range(20):
            edge_cache.cache.store_later(("k", i), [_audio(b"a")])
    finally:
        release.set()
    edge_cache.flush()
    assert len(written) == edge_cache.cache.MAX_PENDING_WRITES


def test_edge_cache_miss_streams_before_synthesis_ends(edge_cache):
    async def slow_tail(text):
        yield _word("a", 0)
        yield _audio(b"a" * 6000)
        await asyncio.sleep(30)

    edge_cache.script = slow_tail

    async def run():
        stream = tts_service.synthesize_chunks("xin chào", "v")
        first = [await anext(stream), await anext(stream)]
        await stream.aclose()
        return first

    assert asyncio.run(asyncio.wait_for(run(), 2))[1]["type"] == "audio"


def test_edge_cache_prunes_oldest_without_scanning_every_write(edge_cache, monkeypatch):
    scans = []
    real_prune = audio_cache.prune
    monkeypatch.setattr(audio_cache, "prune", lambda *a: scans.append(a) or real_prune(*a))
    cache = edge_cache.use(max_bytes=100_000)
    for i in range(300):
        cache.store_later(("k", i), [_audio(b"a" * 1000)])
        edge_cache.flush()
        if i == 50:
            for n in range(51):
                os.utime(cache._path(("k", n)), (n + 1, n + 1))
            assert cache.load(("k", 0)) is not None  # a hit makes the entry recent
        if i == 100:
            assert cache.load(("k", 0)) is not None
            assert cache.load(("k", 1)) is None
    assert sum(p.stat().st_size for p in edge_cache.files()) <= 100_000
    assert cache.load(("k", 299)) is not None
    assert len(scans) < 100


def test_edge_cache_survives_concurrent_writers(edge_cache):
    caches = [edge_cache.use(max_bytes=50_000) for _ in range(3)]
    for i in range(200):
        for cache in caches:
            cache.store_later(("k", i % 40), [_audio(bytes([i % 40]) * 3000)])
        loaded = caches[0].load(("k", i % 40))
        assert loaded in (None, [_audio(bytes([i % 40]) * 3000)])
    for cache in caches:
        cache._writer.shutdown(wait=True)
    left = [p for p in edge_cache.root.rglob("*") if p.is_file()]
    assert left and all(p.suffix == ".chunks" for p in left)
    assert sum(p.stat().st_size for p in left) <= 50_000 + 3 * 5_000


def test_edge_cache_is_off_without_a_directory_or_truncation_detection(tmp_path, monkeypatch):
    assert tts_service._open_edge_cache("", 1) is None
    assert tts_service._open_edge_cache(str(tmp_path), 1) is not None
    monkeypatch.delattr(tts_service.edge_tts.exceptions, "IncompleteAudio")
    assert tts_service._open_edge_cache(str(tmp_path), 1) is None


def test_bambu_cache_write_prunes_only_its_own_files(tmp_path):
    def write(name, max_bytes):
        path = str(tmp_path / "aa" / name)
        bambu_provider._write_cache_and_prune(path, b"x" * 100, str(tmp_path), max_bytes)
        return path

    old = [write(f"{n}.mp3", 0) for n in range(5)]
    for n, path in enumerate(old):
        os.utime(path, (n + 1, n + 1))
    other = write("other.chunks", 0)
    stale, fresh = tmp_path / "aa" / ".tmp_old", tmp_path / "aa" / ".tmp_new"
    stale.write_bytes(b"x")
    os.utime(stale, (1, 1))
    fresh.write_bytes(b"x")
    os.utime(fresh, (time.time(), time.time()))
    new = write("new.mp3", 500)
    assert [os.path.exists(p) for p in old] == [False, False, True, True, True]
    assert bambu_provider._read_cache_hit(new) == b"x" * 100
    assert os.path.exists(other) and fresh.exists() and not stale.exists()
