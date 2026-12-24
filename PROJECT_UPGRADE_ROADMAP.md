# Lộ trình nâng cấp

Chỉ ghi trạng thái hiện tại. Lịch sử xem trong git, cách deploy xem [docs/DEPLOY.md](docs/DEPLOY.md).

## Đã xong

**Bảo mật và giới hạn**
- API dữ liệu người dùng và WebSocket kiểm tra Firebase ID token và đúng chủ tài khoản. Script dùng API key gắn với UID.
- Giới hạn upload, nối chương, độ dài text, số worker, hàng đợi và một WebSocket mỗi tài khoản (tính theo từng process).

**Backend**
- `main.py` đã tách thành `app/` (core, parsers, routers, services).
- Import, nối nhiều chương và các thao tác đọc chạy Storage/Firestore ngoài event loop. Import và nối nhiều chương chạy nền, có báo tiến độ.
- Nhập TXT (UTF-8, UTF-16 có BOM), EPUB, PDF có text.
- Edge TTS có timeout, thử lại, kết nối dự phòng; tùy chọn proxy và gTTS.
- Giọng Bambu có cache audio trên đĩa.
- Client Firestore/B2 gọn nhẹ thay cho SDK nặng.

**Frontend**
- Tìm theo tên sách và tên chương.
- Xem trước và chọn chương khi nối thêm vào sách.
- Phím tắt phát/dừng, chuyển câu, chuyển chương. Hỗ trợ `prefers-reduced-motion`.
- Thông báo lỗi thống nhất kèm nút thử lại, tự lưu lại tiến độ khi mất mạng.
- Ảnh minh họa và ảnh bìa WebP.

**Đợt TTS-29**
- Sửa, xóa, nối chương không còn chặn event loop.
- Tìm trong nội dung sách (tắt mặc định, bật trước trên Altare).
- Cache audio Edge trên đĩa (tắt mặc định).
- Bỏ các endpoint ẩn danh không cần thiết.
- Fly chỉ deploy khi test pass; ghim phiên bản thư viện; đưa Firebase rules vào repo.

## Còn lại

**Ưu tiên cao**
- Đặt `Run Pytest Suite` làm check bắt buộc cho `main`. Altare tự deploy từ `main` mà không chờ test.
- Đối chiếu Firebase rules trong repo với bản đang chạy.
- Rà soát và xoay vòng service account key; thêm quét secret vào CI.
- Rate limit HTTP theo UID/IP.
- Cập nhật file gốc, segment và metadata chưa có transaction: lỗi giữa chừng có thể làm chúng lệch nhau.

**Test**
- Token hết hạn, truy cập chéo tài khoản với Firebase thật.
- Parser: BOM, UTF-16, file không có dấu phân chương, EPUB, PDF.
- E2E: đăng nhập → nhập sách → phát → lưu tiến độ → mở lại.

**Tính năng**
- Nhận diện tiêu đề chương ("Chương 1", "Chapter 1"); TXT hiện chỉ tách theo dòng `===`.
- Xem trước chương khi nhập sách mới.
- Nghe thử giọng, lưu giọng và tốc độ riêng cho từng sách.
- Quản lý audio offline theo sách/chương; hiện chỉ xem tổng dung lượng và xóa toàn bộ.

**Bảo trì**
- Tách `static/app.js` (hơn 10.000 dòng) thành module.
- Health check phản ánh cả Firestore và Edge TTS; metrics cho độ trễ và lỗi TTS.
- Không trả nguyên văn lỗi nội bộ trong response 500.
- Ghim phiên bản trong `requirements-bambu.txt`.
