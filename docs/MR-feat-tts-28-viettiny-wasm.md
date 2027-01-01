# feat(tts): add VietTiny-TTS v0.6.1 client-side WASM voices

Tích hợp **VietTiny-TTS v0.6.1** (24 giọng Việt/Anh tích hợp sẵn, Apache-2.0) chạy **trực tiếp trên trình duyệt qua WebAssembly** (ES module Web Worker + `onnxruntime-web@1.31.1` + `@breezystack/lamejs@1.2.7`), giúp bản deploy **Fly.io 256 MB** có thêm 24 giọng đọc nhanh, hoạt động offline sau lần tải đầu, và tốn **0 MB RAM / 0% CPU server**.

## Thay đổi chính
- **Engine & Web Worker**
  - `static/vendor/viettiny/`: vendor G2P nhẹ (~1.6 MB) từ `quzanh1130/VietTiny-TTS` (`g2p.js`, `tts.js`, `lexicon.txt.gz`, `letters.onnx`, `NOTICE`, `LICENSE`). `tts.js` tải trọng số ONNX/vocab/voices trực tiếp từ Hugging Face và lưu cache-first vào Cache API `viettiny-models-v0.6.1`.
  - `static/js/modules/viettiny-worker.js`: ES module Web Worker chạy WASM 1 luồng (không cần header COOP/COEP, giữ nguyên popup Firebase Auth), encode 24 kHz mono → MP3 64 kbps (`lamejs` ESM), trả `{ empty: true }` cho câu chỉ có dấu câu/im lặng.
  - `static/js/modules/viettiny-engine.js`: `window.VietTinyEngine` cung cấp danh mục 24 giọng (`viettiny:<slug>`), hàng đợi FIFO tuần tự hóa request, `cancelSession()` hủy request cũ và giới hạn kích thước `cancelledSessions`.
- **Tích hợp App & PWA**
  - `static/index.html`: nạp `/static/js/modules/viettiny-engine.js` trước `static/app.js`.
  - `static/app.js`: refactor `loadAvailableVoices()` luôn hiển thị `Edge TTS` + `VietTiny-TTS (Trình duyệt)` (và `Bambu Breeze (Local)` khi `BAMBU_ENABLED=1`), giữ giọng `viettiny:*` trong `localStorage` qua reload. Bypass `STATE.ws` trên cả 3 luồng (`startPlaybackAt`, `prefetchNext`, `dispatchDownloadQueue`), dùng `SILENT_MP3` cho câu rỗng, truyền `ttsSpeed: 1.0`, gọi `cancelSession()` khi reset/stop/bắt đầu tải chương.
  - `static/sw.js`: bump `CACHE_NAME` lên `cloud-tts-v42-viettiny-wasm`, precache 2 module JS (không precache file ONNX), giữ lại cache `viettiny-models-*` khi upgrade shell.
- **Không chạm** `Dockerfile`, `requirements.txt`, `requirements-bambu.txt` hay `app/routers/tts.py` (overhead server bằng 0).

## Kiểm thử
- `node --check` pass trên cả 6 file JS; `node tests/check_js_syntax.js`: 16 passed, 0 failed; `py_compile app/routers/tts.py` OK.
- Test E2E trên Chrome thật (`browser-mcp`) với `BAMBU_ENABLED=0`:
  - `#voice-select`, `#cpanel-voice`, `#settings-voice` hiển thị `Edge TTS` (4) + `VietTiny-TTS (Trình duyệt)` (24), không có Bambu.
  - Cold run `viettiny:hai_dang` (tải 5.8 MB từ HF + compile WASM + tổng hợp câu Việt–Anh 4.075s + encode MP3): **4.13s**, MP3 `33,024 bytes` (`ff f3 84 c4`).
  - Chrome `MediaSource` `audio/mpeg` `SourceBuffer.appendBuffer()`: `ok: true`, `duration: 4.128s`.
  - Warm run `viettiny:hai_dang` (câu truyện 4.9s): **532 ms** (**RTF 0.109, ~9.2× realtime** trên 1 luồng WASM).
  - `viettiny:ngoc_huyen`: `14,592 bytes` (`1.775s`, `578 ms`); câu tiếng Anh (`voices/en/hai_dang.bin`): `21,312 bytes` (`2.613s`, `691 ms`); câu `"..."`: `{ empty: true }`.
  - Cache API `viettiny-models-v0.6.1`: đủ 6 file sau 2 giọng + EN; sau reload giữ nguyên `viettiny:hai_dang` ở cả 3 dropdown & `localStorage`, load + synth từ cache **1.73s**, 0 lỗi console.
