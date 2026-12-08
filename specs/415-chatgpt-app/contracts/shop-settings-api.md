# Contract: shop Settings routes (web only)

These routes use `authenticateJWT` then `requireRole(["admin"])`. They return the LiraTek envelope `{ success, data?, error? }` with HTTP 200, even on failure (rule 6). They are added to the LIRA-411 support-key deny list. There is no IPC handler, because desktop shops have no ChatGPT connection (web-only exception, as for LIRA-411). The Settings tab is listed in `WEB_ONLY_TABS`.

| Method and path | Result |
|---|---|
| `GET /api/chatgpt-connections` | `data: { connections: [{ id, connected_by, consented_at, last_used_at, status }] }`. Lists active connections first, then those that ended in the last 30 days |
| `POST /api/chatgpt-connections/:id/disconnect` | Sets the connection to `disconnected` (`shop_disconnected`, `ended_by_user_id` from the JWT) and deletes its tokens. Disconnecting an already-ended connection still returns `success: true`. Takes an `Idempotency-Key` like other web writes (LIRA-401) |
| `GET /api/chatgpt-connections/calls?limit=100` | `data: { calls: [{ id, at, tool, subject_day, subject_client_id, outcome, reason }] }`, newest first, for this shop only, refused rows included, at most 100 (`limit` 1–100, default 100; outside that → `{ success:false }`). `tool` is the raw tool name (`-` when refused before a tool was known) and the screen translates it; the stored subject is split once on the server into a day or a client id (US7 implementation, 2026-12-08) |

Schemas live in `packages/core/src/validators/chatgptConnections.ts`. Adapter types derive from them (rule 21): `useApi().getChatGptConnections`, `disconnectChatGptConnection` and `getChatGptCalls` in `backendApi.ts`, which call the web route only. The Electron adapter returns an empty or `NOT_AVAILABLE` result.
