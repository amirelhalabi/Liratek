# Contract: superadmin routes (backend/src/api/admin.ts, authenticateJWT + requireSuperAdmin)

| Method | Path | Body | Data |
|---|---|---|---|
| GET | /api/admin/tenants/:id/support-key | – | `{ status: "active"\|"expired"\|"revoked"\|"switched_off"\|"none", expiresAt, createdAt, lastUsedAt, endedByKind, recentCalls: [{ at, method, path, allowed, refusalCode }] (50 newest) }` |
| POST | /api/admin/tenants/:id/support-key | – | `{ key, expiresAt }` — full key ONCE; replaces any active key |
| POST | /api/admin/tenants/:id/support-key/renew | – | `{ expiresAt }` |
| POST | /api/admin/tenants/:id/support-key/revoke | – | `{}` |

Refusals: `SHOP_INACTIVE`, `NO_WEB_SHOP`, `NO_ACTIVE_KEY` (renew/revoke). Envelope `{ success, data?, error?, code? }`, HTTP 200. Each write audited in platform + shop audit_log. The tenants list also carries `supportAccess: { status, expiresAt }` per row.

## Decisions (2026-12-06, coordinator; built this way)

1. An **expired** key (stored `active`, `expires_at` passed) CAN be renewed (expiry = now + 30 days, the same key works again) and revoked. `NO_ACTIVE_KEY` only when the shop's latest key is revoked or switched off, or it has none.
2. Every support-key route answers refusals as HTTP 200 `{ success:false, code, error }` with `error` a plain string at the top level, even though older admin.ts routes use 4xx + `createErrorResponse`. A bad `:id` answers `code: "VALIDATION_ERROR"`; an unexpected failure `code: "INTERNAL_ERROR"`. A non-super-admin still gets requireSuperAdmin's HTTP 403 (router-level, unchanged).
3. Every row of `GET /api/admin/tenants` carries `supportAccess: { status, expiresAt }` (typed optional on the client); a shop that never had a key gets `{ status: "none", expiresAt: null }`. All timestamps are ISO UTC (`…Z`).
4. POST bodies are `{}`: `supportKeyEmptyBodySchema` is strict (any field is refused with the envelope); an absent body reads as `{}`.
5. Revoke answers `data: {}`.
6. "No web shop" = the tenant id is not in the platform registry (a desktop-only shop has no tenant row). Suspended and archived (deleted) shops → `SHOP_INACTIVE`.
