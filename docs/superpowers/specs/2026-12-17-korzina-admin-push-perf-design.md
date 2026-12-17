# Korzina: admin panel, push check, smoothness — design (short)

Approved by the user on 2026-12-17 ("делай").

## Why
The owner wants to see how the app is used, find out whether push notifications actually reach
people, and make the app feel smoother. Today `/admin` only moderates the recipe feed, and nothing
shows whether the server has the Firebase key or how many phones are registered.

## Goals
1. `/admin` gains three sections:
   - **Обзор**: users (all, confirmed, new in 7 days), active in 7/30 days, lists, family groups,
     feed posts, phones registered for push.
   - **Уведомления**: is sending on (Firebase key set on the server), the registered phones
     (account, language, last seen), and "send a test notification to my phones" with the result
     per phone (sent / Firebase's error).
   - **Пользователи**: search by email; registration date, last seen, confirmed, Google sign-in,
     list and phone counts; ban / unban.
2. Smoothness: measure the web build in Chrome with CPU throttling (startup, long list, ticking
   items, feed), fix the worst spots, report numbers before/after. Check the 5-second sync poll.

## Non-goals
No new push kinds, no changes to the app's look, no native rewrite (postponed).

## Approaches
- Admin data: **extend `api/admin.js` with new actions** (chosen; same auth, same page) vs a separate
  stats function or an external dashboard (more moving parts, nothing gained).
- "Last seen": **a `seenAt` on the user, written by `authenticate` at most once an hour**
  (chosen; one cheap write per hour per user) vs deriving from list changes (misses people who
  only read).
- Test push: **reuse the FCM sender, returning per-device results** (chosen) vs a separate sender.

## Builder's calls
`sendPush` keeps its signature; a new `pushToDevices` returns per-device results for the test.
Activity counts start from deployment (no history before `seenAt` existed); the page says so.
Changes go through a pull request so the MongoDB tests run in CI before production.
