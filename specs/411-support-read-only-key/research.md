# Research: LIRA-411

## R1. Where the key is checked
- **Decision**: extend `authenticateJWT` (backend/src/middleware/auth.ts): no `Authorization: Bearer` but `X-LiraTek-Support-Key` present → `SupportKeyService.verify`; on success set `req.user = { userId: <first active admin>, role: "admin", tenantId, support: { keyId } }` and continue inside `runWithTenant`. A Bearer header always wins (spec edge case).
- **Rationale**: every shop router already calls `authenticateJWT` then `requireRole`; reusing it gives "reads like an admin" on every route with zero per-route edits.
- **Alternatives**: a separate router tree for support (duplicates every GET); minting a short JWT from the key (creates sessions rows = writes, and a JWT outlives a switch-off).

## R2. Read-only enforcement
- **Decision**: `supportReadOnly` middleware mounted in `server.ts` right after `apiLimiter` (built 2026-12-06; approved departure from "after body parsing") and BEFORE `invalidateOnMutation`, `requireOpenTrial`, `requireWritableSubscription` and all routers: if the support header is present and the method is not GET/HEAD → `{ success:false, code:"SUPPORT_READ_ONLY" }` (HTTP 200). Then a path deny list (R3).
- **Rationale**: one choke point that runs before any shop logic (FR-008); independent of R1, so even a route that forgot `authenticateJWT` is covered.
- **Alternatives**: checking in `requireRole` (only runs where routes use it; writes without roles would slip).

## R3. Deny list
- **Decision**: refuse support-key GETs on `/api/admin/**`, `/api/auth/**`, `/api/mobile/**`, `/api/offline/**`, `/api/users/**` sessions/devices, backup/restore/export download paths, secret settings keys, licence routes, and the known GET-that-writes routes (loto read that creates rows). List lives in one constant; a backend test walks the Express router stack and asserts every non-GET route is refused and every listed GET is refused.
- **Rationale**: FR-009; deny list is reviewable in one place.
- **Alternatives**: allow list of investigation endpoints (safer but brittle: every new read page needs an edit; owner wants "see what an admin sees").
- **Open for tasks**: grep all GET handlers for writes (`INSERT|UPDATE|DELETE` reached from a GET) and add each to the list.
- **Inventory done (T002/T003, 2026-12-06).** Every `router.get` in the 66 `backend/src/api/*.ts` files was traced into core. A name-based call-graph scan was used, so "no writes" means "none found".
  - **GETs that write:**
    - `GET /api/loto/checkpoints/scheduled` books a real loto checkpoint (`LotoService.createScheduledCheckpoint` → `createCheckpoint`: INSERT into `loto_checkpoints`, UPDATE of tickets and prizes). This is the only shop GET reachable as admin that writes. The "loto read that creates missing rows" in the spec does not exist as such; this is the real case.
    - `GET /api/backup/download` runs VACUUM INTO and writes an audit row.
    - `GET /api/offline/snapshot` (device key) INSERTs into `offline_snapshots`.
    - `GET /api/auth/google/callback` writes identities, sessions and audit rows.
  - **Sensitive:**
    - `GET /api/settings` and `/api/settings/:key` return `whatsapp_api_key` (ADMIN_ONLY_SETTING_KEYS) to admins, so a support key acting as admin would read the live WhatsApp token.
    - The rest: sessions and devices (`/api/auth/sessions`), users' emails and invites, paired PCs and offline payloads, backup / restore / reset tooling, the licence-key lookup (`/api/subscription/by-key`), and the whole superadmin panel.
  - `/api/users` returns no password hashes (`findAllSafe`) and stays readable. `/api/audit` stays readable: setting values are redacted, and investigations need it.
- **Final list** (`SUPPORT_DENIED_PATHS` in `backend/src/middleware/supportReadOnly.ts`; applies to GET and HEAD, because Express answers HEAD with the GET handler):
  - **Prefix rules:** `/api/admin`, `/api/auth`, `/api/mobile`, `/api/offline`, `/api/password-reset`, `/api/user-invitations`, `/api/user-email`, `/api/backup`, `/api/restore`, `/api/database`, `/api/subscription`, `/api/whatsapp`, `/api/settings` (the whole prefix), `/api/reports/backups`, `/api/reports/backup`, `/api/reports/restore`, `/api/support-access`.
  - **Exact rules:** `/api/loto/checkpoints/scheduled`.
  - **Matching:** the path is decoded, lower-cased, has repeated slashes collapsed and its trailing slash stripped. An undecodable path counts as denied.
  - **Any method other than GET/HEAD is refused** whenever the header is present, even with a Bearer token. This is stricter than "the login decides"; FR-008 is the basis.

## R4. Storage
- **Decision**: platform-only `support_keys` + `support_key_calls` with `target_tenant_id`, repository forces `runWithoutTenant` (pattern: `ShopRestoresRepository`). Shop audit gets lifecycle events + one "support access read data" row per day (first call of the day inserts it).
- **Rationale**: keys must outlive shop restore and be visible to the platform panel without opening each shop file.

## R5. Acting identity
- **Decision**: first active admin of the shop (lowest id, `is_active = 1`, role admin), like impersonation. If none → `SUPPORT_NO_ADMIN`. `req.user.support` marks audit rows and blocks session-touching code paths.

## R6. Rate limit
- **Decision**: `registerSupportRateLimitIdentity` → bucket `support:<tenant>:<keyId>`, 120/min.
- **Rationale**: FR-011, mirrors device keys.

## R7. Key format
- **Decision**: `lts_<tenantId>_<keyId 12 hex>_<secret 64 hex>`; distinct prefix from device `ltd_` so neither verifier accepts the other.

## R8. MCP
- **Decision**: stdio server in `tools/support-mcp/` using `@modelcontextprotocol/sdk`, Node 22 `fetch`, keys in `~/.liratek-support/keys.json` (mode 600) as `{ shops: [{ name, baseUrl, key }] }`. Registered in the owner's `~/.claude.json` (user scope), not in repo `.mcp.json`. Tools call existing REST GETs; the OMT settlement tool reads SUPPLIER_SETTLEMENT metadata `per_currency` (paid, sms_amount, expected_owed, difference, account_credit_applied, extra).
- **Alternatives**: remote MCP on Fly (exposes a new public surface; rejected).
