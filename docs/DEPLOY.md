# Hướng dẫn deploy

> Repo này công khai. Không ghi vào đây secret, ID server hay nội dung `.env`. Mọi giá trị nhạy cảm đặt qua secrets/env của từng nền tảng.

| Nền tảng | Công cụ | Tự deploy từ `main` | Ghi chú |
|---|---|---|---|
| Fly.io | GitHub Actions, `flyctl` | Có, sau khi test pass | 256 MB RAM, dùng `Dockerfile`, `fly.toml` |
| Altare | `altr` | Có, **không chờ GitHub Actions** | 4 GB RAM, chạy Python 3.12 trực tiếp, không dùng Docker |
| Botkeep | Upload file trên panel | Không | Python 3.12, cài từ `requirements.txt` |

## Fly.io

- PR vào `main`: `ci.yml` chạy test (check `Run Pytest Suite`). Workflow này không dùng `FLY_API_TOKEN`.
- Push/merge vào `main`: `fly-deploy.yml` gọi lại `ci.yml`, test pass mới deploy đúng commit đó. Test fail thì không deploy.
- Các lần chạy xếp hàng, không hủy lượt đang chạy. Nếu nhiều commit cùng chờ, GitHub chỉ giữ commit mới nhất.

```bash
gh run list --workflow=fly-deploy.yml --limit 5
flyctl status -a cloud-tts-reader
flyctl logs -a cloud-tts-reader
flyctl secrets set KEY=VALUE -a cloud-tts-reader
```

`flyctl deploy` chạy tay sẽ bỏ qua bước test.

## Altare

Lệnh khởi động:

```text
/usr/local/bin/python3.12 -m uvicorn main:app --host 0.0.0.0 --port $PORT --no-access-log
```

```bash
altr apps
altr deploy "Cloud TTS Reader"
altr logs "Cloud TTS Reader" --tail 50
altr env set "Cloud TTS Reader" KEY=value
```

- `altr deploy` lấy commit trên GitHub, không lấy file local.
- `altr env set` tự deploy lại app để biến có hiệu lực, không cần restart riêng.
- Altare không chờ test. Để code lỗi không lên Altare, đặt `Run Pytest Suite` làm check bắt buộc cho `main`.

## Botkeep

1. Chỉ đóng gói `app/`, `static/`, `main.py`, `storage_adapter.py`, `requirements.txt` (thêm `cosmos/` nếu bật Cosmos). Không kèm `.env`, `.git`.
2. Upload lên panel với tùy chọn **Replace**. Tránh GitHub import và Unarchive file lớn vì dễ timeout.
3. Kiểm tra env rồi **Restart**.

## Tính năng tùy chọn theo server

Tất cả mặc định tắt. Đổi biến xong phải khởi động lại. Danh sách biến đầy đủ: `.env.example`.

| Tính năng | Biến bật | Fly (256 MB) | Altare | Ghi chú |
|---|---|---|---|---|
| Tìm trong nội dung sách | `ENABLE_CONTENT_SEARCH=1` | Tắt | Bật đầu tiên | Fly thiếu RAM |
| Cache audio Edge | `EDGE_CACHE_DIR=<thư mục>` | Không nên bật | Có thể bật | Fly không có volume nên cache mất khi máy khởi tạo lại |
| Giọng Bambu | `BAMBU_ENABLED=1`, `BAMBU_MODEL_DIR` | Tắt | Có thể bật | Cần cài thêm `requirements-bambu.txt` |
| Cosmos | `ENABLE_COSMOS=1` | Tắt | Có thể bật | Docker image không chứa `cosmos/data/*.json` nên danh sách truyện mẫu sẽ trống |

Bật tìm kiếm trên Altare:

```bash
altr env set "Cloud TTS Reader" ENABLE_CONTENT_SEARCH=1
```

Tắt: đặt lại `ENABLE_CONTENT_SEARCH=0`.

Biến đi kèm:

- `CONTENT_SEARCH_CACHE_DIR`: thư mục cache của tìm kiếm, mặc định nằm trong thư mục tạm của hệ thống. Nên trỏ tới ổ đĩa còn dữ liệu sau khi khởi động lại; cache nặng khoảng 3 lần file truyện.
- `CONTENT_SEARCH_CACHE_MAX_BYTES`: mặc định 1 GiB.
- `EDGE_CACHE_DIR`: để trống là tắt. File cache chứa nội dung sách dạng chữ thường, không mã hóa, và chỉ bị xóa khi cache dọn bớt dung lượng. Chọn thư mục mà người khác không đọc được.
- `EDGE_CACHE_MAX_BYTES`: mặc định 1 GiB. Bằng 0 hoặc nhỏ hơn là không giới hạn.

## Bật/tắt theo RAM của server

Mọi tính năng nặng mặc định tắt. Số RAM dưới đây đo trên máy phát triển với Firestore/B2 giả lập, chưa đo trên server thật.

| Biến | 256 MB | 512 MB | 4 GB |
|---|---|---|---|
| `ENABLE_CONTENT_SEARCH` | `0` | `1` | `1` |
| `EDGE_CACHE_DIR` | để trống | đặt nếu có ổ đĩa lâu dài | đặt |
| `BAMBU_ENABLED` | `0` | `0` | `1` |
| `ENABLE_COSMOS` | `0` | `0` (chưa đo) | `1` |
| `MAX_UPLOAD_BYTES` | nên giảm còn `12582912` (12 MB) | giữ 25 MB | giữ 25 MB, có thể tăng sau khi đo |

Truyện lớn (một người dùng, một thao tác):

| Truyện | RAM đỉnh của app | 256 MB | 512 MB |
|---|---|---|---|
| 2.000 chương, 10 MB | ~126 MB | chạy được | chạy được |
| 5.000 chương, 26 MB | ~256 MB | **bị kill khi xóa chương** | chạy được |

Sửa, xóa và nối chương nạp cả truyện vào RAM, nên RAM tăng theo dung lượng file.

## Nâng cấp thư viện

`requirements.txt` ghim đúng phiên bản đã chạy qua test. Riêng `edge-tts` để khoảng `>=7.4.2,<8`:

- Microsoft hay đổi dịch vụ làm bản cũ hỏng, nên mỗi lần cài mới sẽ lấy bản 7.x mới nhất.
- Từ 7.4.1, thư viện báo lỗi khi audio bị ngắt giữa chừng. Bản cũ hơn coi như đã xong, làm cache lưu audio thiếu. 7.4.2 là bản đã chạy qua test.
- Fly có thể dùng lại layer Docker cũ. Muốn chắc chắn nâng cấp, tăng số tối thiểu trong `requirements.txt` rồi merge.

## Firebase rules

`firebase.json`, `firestore.rules`, `firestore.indexes.json`, `storage.rules` được chép từ máy phát triển. **Chưa đối chiếu với rules đang chạy trên Firebase**, và không workflow nào tự deploy chúng. So sánh với Firebase Console trước khi chạy:

```bash
firebase deploy --only firestore:rules,storage --project <project-id>
```
