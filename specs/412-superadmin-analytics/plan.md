# Implementation Plan: Superadmin sidebar and platform health analytics

**Branch**: `worktree-lira-411-support-key` (shared with LIRA-411; builds after it) | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

The superadmin panel gets a sidebar (Dashboard | Analytics). The sidebar and an Analytics placeholder are built in the LIRA-411 frontend pass. Analytics becomes a health page: 10 cards fed by **probes** that run on the Fly backend on a timer (5 min fast, 24 h slow). Each result is graded green/amber/red/grey by **pure threshold functions in core** (defined once), stored in a platform-only table, and served to the page by three superadmin routes. The page only reads stored results. The probes reuse what `tools/ops-dashboard` already proved against the live services (2026-09-10). Credentials are server env only, read-only where the provider allows it, and never sent to the browser.

## Technical Context

**Language/Version**: TypeScript 5 strict, Node 22 (backend), React 19 (frontend)
**Primary Dependencies**: Express, `@liratek/core`. New: `aws4fetch` (tiny SigV4 signer for listing R2 objects with the existing Litestream credentials). No other new dependency; every probe uses Node `fetch`, `dns`, `fs.statfs` and `os`.
**Storage**: platform-only table `health_check_results` (migration **v238**; v237 is LIRA-411). Results are kept 30 days.
**Testing**: core jest (thresholds, repository, service), backend jest (each probe with fixture HTTP responses, sweep, routes), frontend component tests, web e2e for the sidebar and page.
**Target Platform**: Fly (single machine) + Vercel. Superadmin is web-only.
**Performance Goals**: page < 1 s (one indexed read); a full probe round < 15 s, with each probe capped at 10 s.
**Constraints**: probes are GET-only. Exactly one Fly machine (the timer runs once). No Fly VM resize. Tokens live only in Fly secrets.
**Scale/Scope**: 10 checks; at 288 fast runs a day for 30 days, about 80k rows. Small.

## Constitution Check

| Principle | Status | Note |
|---|---|---|
| I. Two transports | **Exception (justified)** | Superadmin is web-only (no IPC surface exists for the platform panel). Same exception as the existing admin routes. |
| I. Runtime-dependent values | Pass | Probes run on the platform side by design (they measure the server). Times are stored in UTC and formatted in the browser. |
| I. browser.ts leaf | Pass | Thresholds and types are pure (browser-safe). Probes and the repository are server-only. |
| II. Layers | Pass | Repository: SQL. `PlatformHealthService`: grade, store, summarise. Probes (backend adapters): fetch raw values only, no grading. Routes: thin. Sweep: schedule only, the pattern used by `kpiSnapshotSweep.ts`. |
| III. Contracts once | Pass | Check ids, colours and threshold tables live in one core module, shared by the service and the frontend labels. Response types are exported from core. |
| IV. Money | N/A | |
| V. Security | Pass | `?` placeholders. Platform table in `PLATFORM_ONLY_TABLES`, no `tenant_id`. Raw details are scrubbed of tokens before storing. Routes use `authenticateJWT` + `requireSuperAdmin`. "Check now" is limited to 1 per minute per check. |
| Rule 30 | Note | Superadmin-only (the owner), so it needs no shop release note or What's new card. The `current_sprint.md` "What users will notice" line still applies. |

Gate: pass with one justified exception.

## Project Structure

```text
specs/412-superadmin-analytics/  plan.md research.md data-model.md quickstart.md contracts/ tasks.md (next)
packages/core/src/
├── db/migrations/index.ts                       # v238 health_check_results
├── db/tenantSplit.ts                            # + PLATFORM_ONLY_TABLES
├── constants/platformHealth.ts                  # check ids, intervals, thresholds, grade() — pure
├── repositories/HealthCheckResultRepository.ts  # runWithoutTenant (ShopRestoresRepository pattern)
└── services/PlatformHealthService.ts            # record(probeOutput) → grade + store; summary(); history(); prune()
electron-app/create_db.sql
backend/src/
├── health/probes/{app,flyMachine,flyVolume,backups,shopBackups,domain,vercel,githubCi,googleSignin,shops}.ts
├── health/runProbes.ts                          # per-probe 10 s timeout, error → grey
├── services/platformHealthSweep.ts              # 5 min fast + 24 h slow, prune daily
└── api/admin.ts (or api/adminHealth.ts)         # GET /health, GET /health/:check/history, POST /health/:check/run
frontend/src/features/admin/
├── pages/Analytics/index.tsx                    # replaces the 411-pass placeholder
├── pages/Analytics/HealthCard.tsx, HealthHistory.tsx
└── components/HealthAttentionBanner.tsx         # on Dashboard
docs/OPERATIONS.md                               # token setup steps (one screen)
```

**Structure Decision**: backend probes + core grading. `tools/ops-dashboard` stays for now: it has the Fly logs panel and DNS/Vercel drift, which are out of this scope. Its README gets a line pointing to Analytics for health.

## Complexity Tracking

| Item | Why | Simpler alternative rejected |
|---|---|---|
| New dependency `aws4fetch` | R2 listing needs SigV4; the existing `LITESTREAM_*` keys already allow it | `@aws-sdk/client-s3` is heavy. The `litestream` CLI gives per-db generations but not the "latest object time" across 20 shop prefixes in one call |
| Web-only | Platform panel has no desktop form | — |
