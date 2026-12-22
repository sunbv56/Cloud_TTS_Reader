# feat: thêm `cosmos/` (`altare-cosmos` — Galaxy 3D & Ink Fluid Multiplayer)

Thêm ứng dụng phụ độc lập `cosmos/` (Node.js + `ws` + Three.js + WebGL2) vào repo để dễ deploy chung nguồn trên `altare.gg` mà không sửa đổi backend Python/TTS hiện tại.

## Nội dung chính
- **`cosmos/server/`**: HTTP + WebSocket single-port (`PORT`, ~69 MB RAM), allowlist `/vendor/` (`three@0.174`, `gsap@3.12`), strict CSP (`script-src 'self'`), `/healthz`, `/api/novels`, `POST /api/webhook/novel-update` (`X-Webhook-Secret` + `timingSafeEqual`, 16 KB cap), `stvPoller.js` tùy chọn qua `STV_ACCESS`, `wsHub.js` (room whitelist, `TRUST_PROXY` rightmost hop, 25 Hz batching, 5s `ink:clear` cooldown, cursor leave cleanup).
- **`cosmos/public/galaxy.js` (`/galaxy`)**: Bản đồ Vũ trụ 3D kho truyện thật tài khoản `sunbv56` (26 truyện, lọc `+MỚI` theo **24h gần nhất** — `+9` tại `2026-12-22`), GLSL bề mặt hành tinh + Fresnel + vành đai Cassini, lõi ngân hà & astrolabe, ngăn kéo danh sách truyện, detail card (`← Trước` / `Sau →`), tia năng lượng khi có chương mới.
- **`cosmos/public/ink.js` (`/ink`)**: Sân chơi Thủy mặc / Sóng nước Multiplayer WebGL2 ping-pong FBO (9-tap normal gradient, caustics, bokeh nhũ tròn mượt, Canvas 2D fallback), 6 bảng màu, 5 chế độ vẽ, `Cỡ bút`/`Độ lan`, `Tự chảy`, `Lưu ảnh` PNG, `Mời bạn`, tự ngủ khi idle.
- **`cosmos/public/index.html`, `styles.css`, `router.js`**: Shell SPA Liquid Glass, locked CSS tokens, Eco / 30–60 FPS toggle, responsive 320–1280px, self-echo/self-cursor filtering.
- **`cosmos/data/novels.seed.json`**: 26 truyện thật từ Firestore `sunbv56@gmail.com` + số chương mới thật hôm nay (`2026-12-22`, tổng `+9`).

## Cách chạy trên `altare.gg`
```bash
cd cosmos
npm install --omit=dev
PORT=3000 npm start
```
Biến môi trường tùy chọn (xem `cosmos/.env.example`): `PORT`, `STV_ACCESS`, `WEBHOOK_SECRET`, `TRUST_PROXY=true`.

## Kiểm thử
- `node --check` pass trên toàn bộ `server/*.js` và `public/*.js`.
- Đã chạy 3 lượt QA (`qa`, `qa-code`, `qa-ui`) + V2 visual QA (desktop `1280×800`, tablet `768px`, mobile `414/375/320px`): 0 console error, 0 CSP violation, 0 404, 2-tab WS sync pass.
- Không đụng tới bất kỳ file Python/TTS nào của `Cloud_TTS_Reader`.
