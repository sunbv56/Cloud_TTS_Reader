# feat: tìm trong nội dung truyện, sửa lỗi mất dữ liệu, truyện lớn

## Tính năng
- Tìm trong nội dung truyện (không dấu hoặc có dấu). Tắt mặc định, bật bằng `ENABLE_CONTENT_SEARCH=1`.
- Cache audio Edge trên đĩa. Tắt mặc định, bật bằng `EDGE_CACHE_DIR`.

## Sửa lỗi dữ liệu
- Sửa/xóa/nối chương trên cùng truyện chạy lần lượt; không còn đứng event loop.
- Ghi lỗi giữa chừng được lần sửa sau làm khớp lại.
- Nối chương thử lại không nhân đôi; xóa/sửa theo mục lục cũ trả 409.
- Sửa tiêu đề chương và dòng `===` không còn làm lệch mục lục.
- Nối vào truyện UTF-16 không hỏng file; hai truyện cùng tên không ghi đè nhau.
- Xóa chương xong lưu lại vị trí đọc.

## Truyện lớn
- Sửa/xóa đọc từng chương, chỉ ghi từ đoạn bị đổi, ghi song song 4 đoạn.
- 5.000 chương / 26 MB sửa và xóa được dưới trần 200 MB (đo với storage giả lập).

## Bảo mật và vận hành
- Kiểm đăng nhập trước khi đọc body; giới hạn kích thước body.
- Bỏ `/api/parse-book`, `/api/append-chapter`, `/api/download-chapters`, `/api/system/memory-trim`.
- Deploy Fly chờ test; Python 3.12; ghim thư viện; đưa Firebase rules vào repo.

## Đã kiểm
- 268 test pytest; kiểm cú pháp JS.
- UI giả lập (390px, 1440px): 39/40; mục còn lại là bộ test chờ thông báo cũ cho 409.
- So sánh code cũ/mới, 52 kịch bản và tiêm lỗi: không lỗi.

## Chưa kiểm
- B2, Firestore, Edge/Bambu, đăng nhập Google thật; PWA/offline; Altare và Botkeep.
- Firebase rules chưa đối chiếu với rules đang chạy.

## Hạn chế
- Sửa chương không còn tự ghi đè đoạn khác bị hỏng từ bên ngoài app.
- Chuyển đổi truyện định dạng cũ và export vẫn nạp cả truyện vào RAM.
- Client bản cũ (không gửi `appendId`) vẫn có thể nối trùng khi thử lại.

## Sau khi merge
- Altare: `altr env set "Cloud TTS Reader" ENABLE_CONTENT_SEARCH=1`, đặt thêm `CONTENT_SEARCH_CACHE_DIR` vào ổ đĩa lâu dài.
- GitHub: đặt `Run Pytest Suite` làm check bắt buộc (Altare không chờ Actions).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
