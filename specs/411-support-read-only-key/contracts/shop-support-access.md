# Contract: shop admin (backend/src/api/supportAccess.ts, authenticateJWT + requireRole("admin"); support-key callers refused)

| Method | Path | Data |
|---|---|---|
| GET | /api/support-access | `{ status: "on"\|"off", expiresAt?, lastUsedAt? }` |
| POST | /api/support-access/switch-off | `{}`; `NO_ACTIVE_KEY` if already off |

Adapter: `getSupportAccess()` (read, raw shape), `switchOffSupportAccess()` (write, envelope) in `backendApi.ts` via HTTP only (web-only; desktop hides the row). UI: Settings › People › "Support access": "Support access on until 5 Jan 2027 · last used 2 h ago [Switch off]" or "Support access off". Staff never see it.

Built (2026-12-06): both routes answer the envelope `{ success, data?, error?, code? }` with HTTP 200. `GET` gives `data: { status: "off" }` when off (no `expiresAt`/`lastUsedAt` keys) and `data: { status: "on", expiresAt, lastUsedAt }` when on (`lastUsedAt` may be null). An expired key reads as `off`. Staff get requireRole's HTTP 403. A support-key caller is refused (`SUPPORT_DENIED_PATH` on GET, `SUPPORT_READ_ONLY` on POST). `POST /switch-off` takes `{}` (strict; an absent body reads as `{}`) and is allowed for an ended free trial, because it only removes access.
