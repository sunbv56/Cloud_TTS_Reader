## Tóm tắt

Thay tín hiệu white noise (nghe hơi rè nhẹ trên loa Bluetooth) trong `BT_KEEPALIVE` bằng **sóng sin thuần tần số siêu trầm `25 Hz`** (`OscillatorNode`, `gain = 0.0008`, ~`-62 dBFS`).

## Lý do
- `25 Hz` nằm dưới dải đáp ứng của loa Bluetooth nhỏ/tai người (không còn tiếng xì/rè) nhưng vẫn nằm trong dải truyền của codec SBC/AAC nên vẫn giữ mạch DSP/noise-gate của cặp loa TWS mở liên tục.
- Bỏ luôn phần tạo/cache `AudioBuffer` và vòng lặp `Math.random()`, code gọn hơn.

## Thay đổi chính
- `static/app.js`: đổi `AudioBufferSourceNode` (white noise) → `OscillatorNode` (`sine`, `25 Hz`, `gain = 0.0008`). Giữ nguyên toàn bộ lifecycle (`resume()` cả `'suspended'`/`'interrupted'`, `suspend()` khi `pause`/`ended`/`emptied`/`pagehide`).
- `static/sw.js`: bump `CACHE_NAME` lên `cloud-tts-v35-bt-keepalive-sine`.

## Kiểm tra
- `node tests/check_js_syntax.js`: 11/11 PASS.
