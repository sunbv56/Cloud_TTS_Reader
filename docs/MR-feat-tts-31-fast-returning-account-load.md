## Summary

Speed up returning-user (already-logged-in) load time from ~3–5s perceived delay to instant shell/avatar/shelf rendering while keeping authentication, account isolation, and XSS protections intact.

## Changes

- **Inline public Firebase Web config (`app/routers/system.py`, `static/index.html`, `static/app.js`)**
  - Extract `_build_firebase_config()` and `_safe_inline_json()` (escaping `<`, `>`, `&`, `\u2028`, `\u2029` to prevent `</script>` breakout) and inject `window.__FIREBASE_CONFIG__` dynamically per request in `get_index()`.
  - Keep `GET /api/firebase-config` unchanged as fallback for stale clients.
- **Preconnect & Modulepreload (`static/index.html`)**
  - Add `preconnect` for `www.gstatic.com`, `identitytoolkit.googleapis.com`, and `firestore.googleapis.com`.
  - Add `modulepreload` for `/static/app.js`, `account-sessions.js`, `account-menu.js`, `onboarding.js`, and Firebase SDK `10.8.1` (`firebase-app.js`, `firebase-auth.js`, `firebase-firestore.js`).
- **Early optimistic avatar paint (`static/index.html`, `static/js/modules/account-menu.js`)**
  - Render the active account avatar from `localStorage['tts.accounts.v1']` before first paint using DOM APIs only (`createElement` / `textContent`, zero `innerHTML`).
  - Strictly allow only `https:` photo URLs with `referrerPolicy = 'no-referrer'`; mark `#auth-btn` with `data-optimistic-auth="true"` and `aria-busy="true"` until `renderTrigger()` paints the authoritative Firebase state.
- **Per-UID library cache & purge on sign-out (`static/app.js`, `static/js/modules/account-sessions.js`)**
  - Add `onForgetAccount` hook to `AccountSessions._forget(uid)` wired to `purgeAccountLocalCaches(uid)`.
  - Cache minimal shelf metadata per account under `tts.library.v1.<uid>` (TTL 7 days, max 200 entries; whitelisted fields only: `id`, `title`, `filename`, `has_images`, `images_rev`, `last_listened_at`, `last_read_chunk`, `total_chunks` — no tokens, emails, book text, or signed URLs).
  - Keep `STATE.user === null` until Firebase settles; guard `requestCover()` and `loadBookFromStorage()` when `!STATE.user`.
  - On `handleAccountSession(null)` or account switch, clear shelf/optimistic state immediately and purge cached library + speed keys for forgotten/rejected UIDs.
  - Preserve warm shelf during background `refreshLibrary()` and show a non-blocking warning toast on transient refresh errors.
- **Service Worker `stale-while-revalidate` (`static/sw.js`)**
  - Bump `CACHE_NAME` to `cloud-tts-v45-fast-returning-boot`.
  - Serve cached public app-shell assets (`/` and `/static/*`) immediately and refresh in the background via `event.waitUntil(...)`, caching only same-origin `status === 200 && type === 'basic'` responses. `/api/*`, WebSockets, and user data continue to bypass SW.
  - Observe `networkUpdate.catch(() => {})` to prevent `unhandledrejection` warnings when offline.
- **Tests (`tests/test_routers.py`)**
  - Add `test_index_inlines_escaped_firebase_config` and inline-config / optimistic-auth checks to `test_index_page_serves_html`.

## Verification

- `node tests/check_js_syntax.js`: 17/17 passed.
- `node --check static/sw.js`: passed.
- `python tests/audit_dom_api.py`: passed (only pre-existing dynamic IDs).
- `pytest tests/test_routers.py -k "index or firebase"`: 8/8 passed.
- Live Brave UI & Security QA on local `uvicorn` (`127.0.0.1:8099`, mock B2 env):
  - XSS payloads in `name` / book `title` and `javascript:` / `http://` photo URLs blocked cleanly (`window.__xss` stayed unset).
  - Rejected session reverted `#auth-btn`, cleared shelf, purged `tts.library.v1.<uid>` and `reader-speed-v1:<uid>`, and opened the mandatory login gate.
  - Zero calls to `/api/firebase-config`, `/api/stories/*`, or `/api/users/*` while unauthenticated; zero console/network errors.
  - SW `cloud-tts-v45-fast-returning-boot` active on scope `/` with `hasApi: false`; warm reload measured TTFB **1 ms**, docEnd **4 ms**, DCL **136 ms**, load **161 ms**.
  - Zero horizontal overflow at `320 / 375 / 414 / 768 / 1280px`.
- Full local `pytest tests/`: 259 passed; 10 pre-existing failures unrelated to this PR (Python 3.15 local env: `TestConcurrentMutations`, `python_multipart` boundary warning, local `edge-tts` version).
