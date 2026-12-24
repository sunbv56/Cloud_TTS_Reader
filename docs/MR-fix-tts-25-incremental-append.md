## Tóm tắt

Nối chương vào truyện dài (ví dụ 1.669 + 268 chương) bị **502 (Fly OOM killed ở 256 MB RAM)** và chậm/timeout trên Altare/Cloudflare vì `/api/append-chapters` vẫn chạy đồng bộ, parse lại toàn bộ truyện cũ, upload tuần tự lại cả ~39 segment và trả về toàn bộ text của ~1.937 chương (~20+ MB JSON).

## Thay đổi chính

- **Incremental segmented append (`app/services/book_service.py`):**
  - Với truyện đã segment v2 (`isSegmented`, `segmentFormatVersion == 2`, `chapterCounts` & `toc.json` khớp), chỉ stream-append chương mới vào cuối `master.txt`, chỉ tải segment cuối cùng (nếu lẻ), chỉ upload các segment bị thay đổi/mới song song qua `asyncio.gather` (bị giới hạn bởi `STORAGE_IO_CONCURRENCY`), rồi cập nhật Firestore metadata và `toc.json`.
  - Fallback về luồng rebuild cũ khi truyện chưa segment hoặc thiếu metadata/toc/segment cuối.
  - Trả về JSON summary nhẹ (`ok`, `bookId`, `totalChapters`, `appendedChapters`, `isSegmented`, `segmentsCount`) thay vì toàn bộ mảng `chapters` full text.
- **Tận dụng background job & progress (`app/routers/books.py`, `static/app.js`):**
  - `POST /api/append-chapters` hỗ trợ `background: true` → trả `202 {status, jobId, storyId}` ngay, chạy trong `_import_jobs` có sẵn (`GET /api/import-jobs/{jobId}` trả thêm trường `progress`).
  - `confirmMergeChapters()` gửi `background: true` và poll qua `waitForImportJob(uid, jobId, onProgress)` để cập nhật thanh loading full màn hình có sẵn từ 20% → 55% → 100%.
  - Giữ nguyên hành vi đồng bộ khi client không gửi `background`.
- **Service Worker (`static/sw.js`):** bump `CACHE_NAME` lên `cloud-tts-v33-append-background-job`.

## Kiểm tra

- `python3 -m py_compile app/services/book_service.py app/routers/books.py`: PASS.
- `node tests/check_js_syntax.js`: 11/11 PASS.
- `python3 tests/audit_dom_api.py`: PASS.
- Test mô phỏng in-memory (không chạm B2 thật, không commit): nối 60 chương vào truyện 205 chương v2 chỉ ghi 2 segment (`seg_4`, `seg_5`), `master.txt` parse lại đủ 265 chương, `toc.json` + metadata khớp, progress events phát đầy đủ.
