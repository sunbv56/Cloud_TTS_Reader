# feat(tts): add Bambu Thần Hỏa v3 and configurable default voice for Altare

Thêm giọng **`bambu:vi_thanhoa_v3`** (fine-tune 3 giờ audio, 8 epochs GAN, `best` = `ep08`, `val_mel = 0.1347`, auto-download từ [`sunbv56/bambu-thanhoa-v3`](https://huggingface.co/sunbv56/bambu-thanhoa-v3)) và thêm biến môi trường **`DEFAULT_TTS_VOICE`** để **chỉ Altare** đặt `bambu:vi_thanhoa_v3` làm giọng mặc định (giữ nguyên `vi-VN-HoaiMyNeural` cho Fly.io / Botkeep).

## Thay đổi
- `app/core/config.py`: thêm `DEFAULT_TTS_VOICE` (mặc định `vi-VN-HoaiMyNeural`).
- `app/services/bambu_provider.py`: đăng ký giọng `bambu:vi_thanhoa_v3` (`onnx/bambu_synth_thanhoa_v3.onnx`, HF repo `sunbv56/bambu-thanhoa-v3`), giữ nguyên `v2` để không vỡ cài đặt đã lưu.
- `app/routers/tts.py`: trả thêm `default_voice` trong `GET /api/voices` (tự fallback `vi-VN-HoaiMyNeural` nếu `default_voice` là `bambu:*` nhưng `BAMBU_ENABLED=0`).
- `static/app.js`: dùng `data.default_voice` khi trình duyệt chưa lưu giọng riêng trong `localStorage`.
- `static/sw.js`: bump `CACHE_NAME` lên `cloud-tts-v32-thanhoa-v3-default`.

## Kích hoạt mặc định trên Altare (sau khi merge `main`)
```bash
altr env set DEFAULT_TTS_VOICE=bambu:vi_thanhoa_v3
```

## Kiểm tra
- `py_compile` trên `app/core/config.py`, `app/services/bambu_provider.py`, `app/routers/tts.py`: OK.
- `node --check` trên `static/app.js`, `static/sw.js`: OK.
- ONNX verify local (`CPUExecutionProvider`): `wav=85200 (3.55s), peak=0.504, rms=0.0931` khớp PyTorch.
