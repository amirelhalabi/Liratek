# Research: LIRA-412

Prior art: `tools/ops-dashboard` (local, `yarn ops`), whose endpoints and field names were verified against live services on 2026-09-10. Its README documents the R2 token gap and the `www` vs `api` realm trap.

## R1. Where checks run
- **Decision**: in the backend process on Fly, as a timer (`platformHealthSweep.ts`, the `kpiSnapshotSweep.ts`/`restorePointSweep.ts` pattern: run at boot, `setInterval(...).unref()`, idempotent, one failure never stops the others).
- **Rationale**: there is a single Fly machine, so the timer runs once. No new infrastructure.
- **Alternatives**: GitHub Actions cron (results would have to be pushed back; another credential); the local ops-dashboard only (needs the Mac on).
- **Limit**: if Fly is down, the page is down too (spec edge case; an outside uptime monitor is a later idea).

## R2. Probe per card (credential · source · notes)

| Card | Credential | Source |
|---|---|---|
| LiraTek app | none | in-process DB ping + `schema_migrations` max vs code's last migration; plus `GET https://www.liratek.shop/health` timed (the real Vercel → Fly path, as ops-dashboard does) |
| Fly machine | **new** `FLY_API_TOKEN_READONLY` (`fly tokens create readonly`) | Machines API `GET https://api.machines.dev/v1/apps/<app>/machines` → count + states; memory from `os.totalmem/freemem` in-process (cgroup values when present) |
| Fly volume | none | `fs.statfsSync(<db dir>)` in-process: used % |
| Backups (Litestream → R2) | existing `LITESTREAM_*` (already on the server) | SigV4 `ListObjectsV2` on `platform/` via `aws4fetch`: newest object `LastModified` = backup age |
| Shop backup copies | existing `LITESTREAM_*` | same, per `tenants/<id>` prefix for every live tenant (statuses not `provisioning`/`archived`) |
| Domain | none | RDAP `https://rdap.org/domain/liratek.shop` → `events[eventAction=expiration]`; public DNS `resolve` of the expected records (www, api, a sample tenant CNAME) |
| Vercel | existing `VERCEL_TOKEN` (or a new read-scoped one if the existing one is broader; see R4) | `GET https://api.vercel.com/v6/deployments?projectId=…&target=production&limit=1` → state, age |
| GitHub | **new** fine-grained token, one repo, Actions: read | `GET /repos/<owner>/<repo>/actions/workflows/{ci.yml,deploy-api.yml}/runs?branch=main&per_page=1` |
| Google sign-in | existing `GOOGLE_CLIENT_ID`/`SECRET` presence | `GET https://accounts.google.com/.well-known/openid-configuration` reachable + the client id is set. **Deviation**: Google exposes no API for an OAuth client secret's expiry, so the spec's amber "expires < 30 days" is dropped (green/red/grey only). |
| Shops | none | platform `tenants` + per-shop newest `transactions.created_at` (read inside `runWithTenant`, the KPI sweep pattern) |

### R2a. Verified endpoints and JSON paths (T003, from `tools/ops-dashboard/server.mjs`)

| Source | Exact request | Fields read |
|---|---|---|
| Backend health | `GET https://www.liratek.shop/health` (www realm; `api.` reads the label as a tenant slug) | HTTP status; body `status` is always `"ok"`, `version` is a hard-coded `"1.0.0"` (so "expected version" = migrations, read in-process) |
| Backend detailed | `GET https://www.liratek.shop/health/detailed` | not used: its memory check trips on every poll (ops README "known false alarm") |
| Vercel | `GET https://api.vercel.com/v6/deployments?projectId=<VERCEL_PROJECT_ID>&teamId=<VERCEL_TEAM_ID>&limit=N`, `Authorization: Bearer <VERCEL_TOKEN>` | `deployments[].state ?? readyState`, `created` (ms), `target`, `uid`; the probe adds `target=production&limit=1` |
| Fly | ops-dashboard uses local `flyctl status --json` (`Machines[]`); the server cannot run flyctl, so the probe uses the Machines REST API `GET https://api.machines.dev/v1/apps/<app>/machines` → `[].state` (`started`…), `id`, `region` | **unverified live** (no read-only token yet) |
| R2 | ops-dashboard has no R2 listing (its "R2 gap"); the probe signs S3 `ListObjectsV2` (`?list-type=2&prefix=…&continuation-token=…`) with the `LITESTREAM_*` keys | `<Contents><LastModified>`, `<IsTruncated>`, `<NextContinuationToken>`; prefixes `platform/` and `tenants/<id>.db/` (from `litestream.yml`, `litestreamSource.ts`). **Unverified live**: the exact LTX key layout under each prefix |

## R3. Grading
- **Decision**: probes return raw numbers (`{ value, details }`) or throw. `grade(checkId, value)` in `packages/core/src/constants/platformHealth.ts` maps a value to a colour and reason using the spec's thresholds. A thrown error, a timeout or a missing env var becomes grey with a reason. Three consecutive timeouts on the app check become red.
- **Rationale**: thresholds live in one place (rule 14), are unit-testable, and are browser-safe for labels.

## R4. Credentials
- **Decision**: two new Fly secrets: `FLY_API_TOKEN_READONLY` and `GITHUB_ACTIONS_READ_TOKEN`. Reuse `LITESTREAM_*`, `VERCEL_TOKEN` and `GOOGLE_*` because they are already on the server, so no new exposure. If `VERCEL_TOKEN` is not on Fly (it may live only in `backend/.env` locally for provisioning), add a read-only Vercel token instead. Verify with `yarn api secrets list` (names only) during implementation.
- **Setup steps** go in `docs/OPERATIONS.md`. A missing secret means a grey "Not connected — set X" card, never a crash.
- **Never** stored in the DB or sent to the browser. Raw `details` are passed through a scrubber that drops any key named like `token|secret|key|authorization`.
- **Verified 2026-12-06 (T002, `yarn api secrets list --json`, names only):** present on Fly: `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID`, `LITESTREAM_ACCESS_KEY_ID`, `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT`, `LITESTREAM_SECRET_ACCESS_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_BASE_DOMAIN`, `TENANT_DB_MODE`. **Absent**: `FLY_API_TOKEN_READONLY`, `GITHUB_ACTIONS_READ_TOKEN`. So the Vercel card can go live with no new token; Fly machine and GitHub stay grey until the owner sets the two. **FR-012 caveat:** `VERCEL_TOKEN` (tenant-domain provisioning) and the `LITESTREAM_*` keys (backups) can write; the checks only read with them, but the "read-only credential" ideal is not met for those two.
- **Value scrub too (implementation):** besides key names, every env value whose NAME looks secret (`TOKEN|SECRET|KEY|PASS|PASSWORD|CREDENTIAL`) is replaced with `[redacted]` in details, summaries and error text before storing.

## R5. "Check now"
- **Decision**: `POST /api/admin/health/:check/run`. This is a write in HTTP terms but changes nothing outside: it runs the probe and stores a row. Rate limit: 1 per minute per check (in-memory map; there is one machine).

## R6. ops-dashboard
- **Decision**: keep it (logs panel, drift block). Add a README line pointing to Analytics. Revisit retirement after phase 2.
