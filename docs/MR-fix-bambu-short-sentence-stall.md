## Vấn đề

Gặp câu cực ngắn như `Ông ——`, `A!`, `Ừ` thì trình đọc dừng hẳn khi dùng giọng Bambu.

1. Bộ xử lý text của Bambu từ chối câu có dưới 3 ký hiệu (`too_few_phones`). Từ #54 provider bỏ qua câu đó, nên server trả `PREFETCH_DONE` với `parts: 0`.
2. Trình đọc ghép audio đúng thứ tự và chờ mãi câu không có audio, nên mọi câu sau kẹt trong hàng đợi.

Ngoài ra giọng đọc phát âm cả ký hiệu trang trí: `~~` thành "khoảng khoảng", `^v^` thành "mũ vê mũ", `=.=` thành "bằng bằng".

Câu chỉ có ký hiệu (`——`, `* * *`) hoặc bị từ điển bỏ qua xoá sạch cũng không có audio.

## Cách sửa

- **Bambu**: câu bị từ chối nhưng có chữ thì đệm khoảng ngắt (`… Ông —— …`) rồi đọc lại.
- **Mọi giọng** (`speech_text.py`): `~~` và biểu cảm gõ bằng ký tự (`^v^`, `T_T`, `>_<`, `=))`, `(≧▽≦)`...) thành nhịp ngắt; `~5 km`, `5~10`, `x^2`, `a = b`, email giữ nguyên.
- **TTS service**: câu không có chữ, hoặc Bambu không tạo được audio, trả ~0.4s im lặng. Áp dụng cho cả Edge.
- **WebSocket**: câu rỗng được đọc là im lặng thay vì báo lỗi để client thử lại.
- **Reader**: nhận `parts: 0` thì tự chèn ~0.4s im lặng và đọc tiếp.

## Kiểm tra

- Pytest: 268 passed.
- Model Bambu thật (Thần Hỏa v3, An Nhiên): `Ông ——`, `A!`, `“Ồ?”`, `Ừ`, `Ầm ——`, `Oa——` đều có tiếng.
- Hàng đợi MSE trong Chromium: bản cũ kẹt ở câu `parts: 0`, bản mới phát tiếp câu sau.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
