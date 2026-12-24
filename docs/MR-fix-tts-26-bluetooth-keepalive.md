## Tóm tắt

Trên loa Bluetooth pair 2 loa (TWS stereo), khoảng lặng số tuyệt đối giữa các câu trong luồng `MediaSource` (kể cả khi `chunkGap = 0.2s` đúng theo thiết kế) làm DSP noise-gate của loa tự hạ âm lượng rồi ramp từ nhỏ → lớn ở chữ đầu mỗi chunk.

## Thay đổi chính

- **`static/app.js`:** Thêm `BT_KEEPALIVE` dùng `AudioContext` phát lặp buffer white noise 1s ở mức `gain = 0.001` (~`-60 dBFS` peak / `-65 dBFS` RMS, có fade nhẹ 256 sample ở biên vòng lặp) **chỉ khi audio đang phát (`play` / `playing`)**:
  - Giữ nguyên timeline MSE `chunkGap = 0.2s` hiện tại.
  - Cache `this.buffer` một lần (không cấp phát/sinh `Math.random()` lại mỗi lần pause/play).
  - Tự `resume()` cả khi `state` là `'suspended'` lẫn `'interrupted'` (iOS Safari).
  - Tự dừng, ngắt node và gọi `ctx.suspend()` khi `pause` / `ended` / `emptied` / `pagehide` để không giữ phiên âm thanh hay tốn pin khi nghỉ.
- **`static/sw.js`:** bump `CACHE_NAME` lên `cloud-tts-v34-bt-keepalive`.

## Kiểm tra & QA (2 subagent song song)

- **Audio Lifecycle QA Reviewer:** phát hiện 2 điểm major (`ctx.suspend()` khi `stop()`, xử lý `'interrupted'` trên iOS Safari) và 2 điểm minor (cache `this.buffer`, nâng mức noise từ `-70` lên `-60 dBFS` peak để không bị SBC/AAC lượng tử hoá về 0) — đã sửa đầy đủ.
- **Diff and Standards QA Reviewer:** 0 blocker/major; xác nhận không trùng listener, bump `CACHE_NAME` nhất quán, diff gọn sạch.
- `node tests/check_js_syntax.js`: 11/11 PASS.
- `python3 tests/audit_dom_api.py`: PASS.
