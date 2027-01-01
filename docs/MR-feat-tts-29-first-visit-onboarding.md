# feat(ui): first-visit welcome modal, mandatory login gate & 4-step guide

## Summary
- Add a mandatory first-visit welcome & Google sign-in gate (`#onboarding-auth-modal`) shown whenever a visitor is signed out. Blocks bypass via scrim click, `Escape`, or browser Back, sets `inert` on the app shell while active, supports live VI/EN switching, and places the Google Sign-In CTA above the fold on mobile (`320×568` and up).
- Add an interactive 4-step quick feature guide (`#onboarding-guide-modal`) covering: (1) Bookshelf & Import, (2) Player & Voices, (3) Reader & Pocket Mode, (4) Cloud Sync & Shortcuts. Auto-opens once with a personalized greeting after a user's first sign-in (`nova.onboarding.v1.seen.<uid>`), previewable before sign-in from the login gate, and re-openable anytime from Settings (`#settings-open-guide-btn`).
- Add an interactive **Spotlight / Coachmark UI Tour** (`#onboarding-tour`) that highlights and explains real visible buttons on the app (`add`, `search`, `nav`, `player`, `settings`, `account`), adapts dynamically across desktop and mobile viewports, supports keyboard nav (`←`/`→`/`Escape`) and `Tab` focus trapping, and can be launched from the final step of the guide (`#onboarding-guide-tour-btn`) or from Settings (`#settings-open-tour-btn`).
- Add `static/css/onboarding.css` strictly locked to existing NOVA CSS tokens (zero raw hex/rgb/hsl/oklch literals), wrapped in `@layer components`, verified across all 6 themes and viewports `320`–`1440px`.
- Add 86 matching VI/EN keys in `static/js/modules/i18n.js` (70 onboarding + 16 spotlight tour).
- Bump service worker cache to `cloud-tts-v43-onboarding-tour` and precache `onboarding.css` and `onboarding.js` (alongside VietTiny WASM assets from merged #61).
- Integrate PR #49 (`feat/tts-20-speed-per-account`): save reading speed per Google account (`/api/users/{userId}/settings`, `nova:speed-sync` event) and split long Bambu lines into progressive streaming pieces.

## Files Changed
- `static/index.html` — `#onboarding-auth-modal`, `#onboarding-guide-modal`, `#onboarding-tour`, `#settings-guide` (`#settings-open-guide-btn`, `#settings-open-tour-btn`), stylesheet link
- `static/css/onboarding.css` — token-locked responsive modal & spotlight tour styles
- `static/js/modules/onboarding.js` — auth gate, focus trap, history-layer guard, guide stepper, spotlight tour, language sync
- `static/js/modules/i18n.js` — 86 VI/EN onboarding + tour keys
- `static/app.js` — Firebase auth settlement wiring, Settings reopen triggers, language sync, per-account reading speed sync
- `static/js/modules/console-player.js` — sync speed chip with `nova:speed-sync`
- `static/sw.js` — cache bump `cloud-tts-v43-onboarding-tour` + merged precache entries
- `app/routers/user_settings.py`, `app/server.py`, `app/services/bambu_provider.py` — per-account speed API & Bambu progressive line splitting (from PR #49)

## Verification
- `node tests/check_js_syntax.js`: 13/13 passed
- `node --check static/sw.js`: passed
- `python3 tests/audit_dom_api.py`: 0 missing IDs from new code
- EN/VI key parity: 70/70 keys match, 65/65 `data-i18n*` keys present in both locales
- CSS token audit: 0 raw color literals, wrapped in `@layer components`
- Headless Chrome CDP verification (`http://127.0.0.1:8018/` with isolated dummy B2/Firebase env):
  - Mandatory gate blocks scrim click, `Escape`, Back; app shell `inert`
  - VI/EN toggle updates copy live; preview guide & welcome greeting verified
  - 0 console errors, 0 failed HTTP >= 400 requests
  - 0 horizontal overflow across `320×568`, `375×812`, `414×896`, `768×1024`, `1440×900`
  - Google CTA + preview CTA visible above the fold at `320×568`, `375×812`, `414×896`; 2-column layout intact at `768×1024` and `1440×900`
  - Visual checks passed on `slate`, `mist`, `sepia`, and `ember` themes
