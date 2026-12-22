# feat: gắn `/cosmos` vào FastAPI (chỉ bật khi `ENABLE_COSMOS=true`)

Cho phép mở thẳng **`https://read.thuanbt.id.vn/cosmos/galaxy`** và **`/cosmos/ink`** trên Altare (`4 GB` RAM) mà không cần Node.js hay server mới.

## Thay đổi
- **`app/routers/cosmos.py`**: router FastAPI thuần Python (stdlib + FastAPI, không thêm package mới):
  - Phục vụ `/cosmos/galaxy`, `/cosmos/ink`, `/cosmos/styles.css`, `/cosmos/*.js`, `/cosmos/vendor/...` với strict CSP (`script-src 'self'`) và allowlist path.
  - API: `/cosmos/healthz`, `/cosmos/api/novels`, `POST /cosmos/api/webhook/novel-update` (`X-Webhook-Secret` + `hmac.compare_digest` + cap 16 KB + LRU dedup), `POST /cosmos/api/dev/mock-update` (khi `COSMOS_DEV_MODE=true`).
  - WebSocket `/cosmos/ws?room=...`: whitelist room, max 20 room, max 5 conn/IP, cap 2048 bytes, batching 25 Hz, replay 15s, cooldown `ink:clear` 5s, `ink:cursor:leave` khi rời phòng.
- **`app/server.py`**: chỉ import & mount `cosmos.router` khi `ENABLE_COSMOS=true` (Fly.io `256 MB` RAM và Botkeep **không** load module này, tốn `0 MB` RAM).
- **`cosmos/vendor/`**: vendoring 6 file JS tối thiểu (~1.9 MB) cho `three` (`three.module.js`, `three.core.js`, `OrbitControls.js` đã rewrite import) và `gsap` (`index.js`, `gsap-core.js`, `CSSPlugin.js`).
- **`cosmos/public/{index.html,router.js,galaxy.js}`**: hỗ trợ chạy cả ở `/` (Node standalone) lẫn `/cosmos` (FastAPI).

## Kích hoạt trên Altare (sau khi merge)
```bash
~/.local/bin/altr env set "Cloud TTS Reader" ENABLE_COSMOS=true
```
(Hoặc thêm `ENABLE_COSMOS=true` trong Environment Variables của app trên Altare, sau đó redeploy.)
