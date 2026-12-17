# Korzina admin panel, push check, smoothness — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** `/admin` gets Overview, Notifications (with a test push) and Users sections; the app is measured and its slowest spots fixed.
**Architecture:** New actions in `smart-shopping/api/admin.js`; `seenAt` written by `authenticate` (api/_lib.js) at most hourly; `pushToDevices` in api/_push.js returns per-device results. Page `public/admin.html` gets three views using its `el()` helper.
**Tech Stack:** Node (Vercel functions), MongoDB, vanilla JS page, React app (perf part).
**Spec:** docs/superpowers/specs/2026-12-17-korzina-admin-push-perf-design.md

## Global Constraints
- Only ADMIN_EMAILS accounts with a confirmed email reach any admin action (existing `admin()`).
- Everything user-written is rendered as text (`textContent`), never HTML; CSP of admin.html unchanged.
- Regex search input is escaped; results limited to 50.
- Push tokens are never shown whole (last 6 characters only).

## Review Focus
- Admin with no phones registered presses "Test": expect a clear "no phones" result, not an error.
- FIREBASE_SERVICE_ACCOUNT missing: Notifications shows "off" with the reason; test returns `enabled:false`.
- Search with regex characters (`a+b@x.com`, `(`): no 500.
- `seenAt` write must not fail authentication when the write fails.
- Firebase error text per device is shown (e.g. SENDER_ID_MISMATCH).

---

### Task 1: Server — seenAt, pushToDevices, admin actions `stats`, `push`, `push-test`, `users`
**Files:** Modify `api/_lib.js`, `api/_push.js`, `api/admin.js`; Test `tests/feed.test.mjs`, `tests/push.test.mjs`
**Produces:**
- `pushToDevices(db, devices, {title, body, params?, data?}) -> Promise<Array<{token: string, ok: boolean, status: number|null, error: string|null}>>`; `sendPush` uses it, signature unchanged.
- admin `stats` -> `{ users, verified, new7, active7, active30, lists, families, posts, devices, push: boolean }`
- admin `push` -> `{ enabled, project: string|null, devices: [{ email, lang, updatedAt, token: "…abc123" }] }` (latest 100)
- admin `push-test` -> `{ enabled, results: [{ token, lang, ok, status, error }] }` (admin's own devices)
- admin `users {query?}` -> `{ users: [{ id, email, createdAt, seenAt, verified, google, banned, lists, devices }] }`
- [ ] Tests: `admin stats and users` (counts ≥ created accounts, search escapes `(`, outsider 403); `push-test with no key reports disabled`; `pushToDevices returns per-device errors` (fake fetch, 404 → ok:false and token deleted).
- [ ] Implement; `seenAt` update in `authenticate` wrapped in try/catch, only when missing or older than 1 h.
- [ ] `node --test tests/push.test.mjs` passes locally; Mongo tests run in CI.
- [ ] Commit.

### Task 2: Page — Overview, Notifications, Users views in public/admin.html
- [ ] Nav order: Обзор, Жалобы (badge), Публикации, Пользователи, Уведомления, Журнал; default Обзор.
- [ ] Verify locally against a stub server (static page + mocked `/api/admin`) in the browser; commit.

### Task 3: Smoothness
- [ ] Profile the web build (vite preview) in Chrome with 4× CPU throttle: startup, 150-item list, ticking, feed.
- [ ] Fix the top offenders found; re-measure; commit with numbers.

### Task 4: Ship
- [ ] Push a branch, open PR, wait for Checks (Mongo tests) and the Vercel preview; merge to main.
