# feat(onboarding): sync onboarding & tour completion per account in Firestore

## Summary
- Move onboarding/UI tour completion state out of client `localStorage` into Firestore (`users/{userId}/settings/reader.onboarding_completed`) via the existing `/api/users/{userId}/settings` endpoint, so it syncs across all devices.
- Show the welcome guide & interactive tour **only for genuinely brand-new accounts**:
  - `GET /api/users/{userId}/settings` returns `onboarding_completed`:
    - If `onboarding_completed` is already stored as a boolean, return it directly.
    - Otherwise, treat the account as existing/legacy if it already has a saved `speed` OR at least 1 document in `users/{userId}/stories` or `users/{userId}/progress`. Backfill `onboarding_completed: true` with `merge=True` so future logins resolve in a single read.
    - Only accounts with no saved speed, no stories, and no progress get `onboarding_completed: false`.
- `PUT /api/users/{userId}/settings` accepts optional `speed` and/or `onboarding_completed` (`merge=True`) and rejects empty payloads with `400`.
- Remove `GUIDE_SEEN_PREFIX`, `hasSeenGuide`, and `markGuideSeen` from `static/js/modules/onboarding.js` (0 `localStorage` references).
- Reuse the single `GET /api/users/{uid}/settings` call inside `loadAccountSpeed(uid)` to notify `onboarding.onAccountOnboardingStatus(...)` with zero extra latency.
- Persist `onboarding_completed: true` when a new user closes/skips/finishes the welcome guide, starts the spotlight tour from it, or closes/finishes the spotlight tour while signed in.
- Bump service worker cache to `cloud-tts-v44-account-onboarding-sync`.

## Files Changed
- `app/routers/user_settings.py` — optional `speed`/`onboarding_completed`, legacy account detection + backfill, empty-payload guard
- `static/js/modules/onboarding.js` — remove `localStorage`, add `onAccountOnboardingStatus` & `onCompleteOnboarding` callback, safe account-switch cleanup
- `static/app.js` — add `saveAccountOnboardingCompleted(uid)`, pass `onCompleteOnboarding`, forward server status from `loadAccountSpeed(uid)`
- `static/sw.js` — bump `CACHE_NAME` to `cloud-tts-v44-account-onboarding-sync`

## Verification
- `node tests/check_js_syntax.js`: 17/17 passed
- `node --check static/sw.js`: passed
- `grep localStorage static/js/modules/onboarding.js`: 0 matches
- `python3 -m py_compile app/routers/user_settings.py app/server.py`: passed
- FastAPI `TestClient` (mocked Firestore + auth): all 6 scenarios passed (new user, complete onboarding, legacy story backfill, legacy speed backfill, speed update preserves `onboarding_completed`, empty `PUT` returns `400`)
