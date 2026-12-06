---
description: "Task list for LIRA-412 superadmin sidebar and platform health analytics"
---

# Tasks: Superadmin sidebar and platform health analytics

**Input**: `specs/412-superadmin-analytics/` (spec, plan, research, data-model, contracts/admin-health.md, quickstart)

**Tests**: Required. Rule 17: write each guard test first, run it against the unfixed code, record the real failure, then implement. Never re-break finished code.

**Already done (LIRA-411 frontend pass)**: US1 sidebar. This covers `SuperAdminLayout.tsx` (Dashboard | Analytics, collapses on narrow screens), the `/admin/analytics` route under `SuperAdminRoute`, and the placeholder `features/admin/pages/Analytics/index.tsx`, with the test `SuperAdminLayout.sidebar.test.tsx` (proven failing-first).

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [ ] T001 Confirm the last migration is v237 (LIRA-411). If it is not, renumber v238 in data-model.md.
- [ ] T002 [P] List the Fly secret **names** (`yarn api secrets list`, names only, never values). Confirm whether `VERCEL_TOKEN`, `LITESTREAM_*` and `GOOGLE_CLIENT_ID` are present on Fly. Record the result in research.md R4. If `VERCEL_TOKEN` is missing, plan a read-only Vercel token.
- [ ] T003 [P] Read `tools/ops-dashboard/server.mjs` and copy the verified endpoint paths and field names for Fly, Vercel and `/health` into research.md R2 (exact URLs and JSON paths).
- [ ] T004 [P] Add the `aws4fetch` dependency to `backend/package.json`, with the lockfile update. Check it is ESM-compatible with the backend build (`check-core-esm` does not apply; run the backend build).

---

## Phase 2: Foundational (blocks US2–US5)

- [ ] T005 Migration v238 in `packages/core/src/db/migrations/index.ts`, up and down. It creates `health_check_results` with an index on `(check_id, checked_at DESC)`. Mirror it in `electron-app/create_db.sql`.
- [ ] T006 Add `health_check_results` to `PLATFORM_ONLY_TABLES` (`db/tenantSplit.ts`). Add it to `RESET_EXCLUDED`, `OFFLINE_ID_TABLES` and offline `MAP_EXCLUDED` only if their guards demand it (the LIRA-411 precedent). Run check-schema-equivalence and the platform-split guard.
- [ ] T007 Guard test first: `packages/core/src/constants/__tests__/platformHealth.test.ts`.
  - A table-driven test grades every check at each band edge per spec US3. Examples: volume 69.9/70/85/85.1; backup age 14/15/60/61 min; domain 61/60/30/29 days; 1 vs 2 Fly machines.
  - Google has green/red/grey only.
  - The reason text names the figure and the threshold.
  - `stale(checkedAt, interval, now)` is true at more than 2× the interval.
- [ ] T008 Implement `packages/core/src/constants/platformHealth.ts`: check ids, labels, service names, intervals (fast 5 min, slow 24 h), links, and `grade()`. Pure; export it from `index.ts` and `browser.ts`. The browser-entry guard must stay green.
- [ ] T009 Guard test first: `packages/core/src/repositories/__tests__/HealthCheckResultRepository.test.ts`. Cover insert, latest per check, history by days, prune older than 30 days, and platform scope forced inside `runWithTenant`.
- [ ] T010 Implement `packages/core/src/repositories/HealthCheckResultRepository.ts` (the `ShopRestoresRepository` / `SupportKeyRepository` pattern).
- [ ] T011 Guard test first: `packages/core/src/services/__tests__/PlatformHealthService.test.ts`, with a mocked repo and a throwing stub.
  - `record(checkId, probeOutput | error, trigger, durationMs)`: grades and stores; an error, a timeout or a missing env var becomes grey with a reason.
  - Details are scrubbed: keys matching `token|secret|key|authorization` are dropped, and the details are capped at 8 KB.
  - `summary(now)`: shownStatus with the stale rule, and the overall attention count.
  - `history(checkId, days)` with days capped at 7.
  - `prune(now)`.
  - Three consecutive app timeouts become red.
- [ ] T012 Implement `packages/core/src/services/PlatformHealthService.ts`. No SQL (rule 13). Export the types `PlatformHealthSummary` and `HealthCheckView` from `browser.ts`.
- [ ] T013 Build core (`cd packages/core && npm run build`). In this worktree `node_modules/@liratek/core` is a symlink; on main, sync with `cp -r packages/core/dist/. node_modules/@liratek/core/dist/`.

**Checkpoint**: grading and storage are proven in jest.

---

## Phase 3: US3 — The probes (P1)

Each probe lives in `backend/src/health/probes/<name>.ts` and returns `{ value, details }` or throws. It does no grading. It accepts injected `fetch`, `env` and `now` for tests. Each test feeds fixture responses and covers a missing env var (throws "Not connected — set X") and a non-200 or unexpected JSON (throws "Unexpected answer").

- [ ] T014 [P] [US3] `app.ts` + test: an in-process DB ping, migration max vs the code's last migration, and a timed `GET https://www.liratek.shop/health` (the www realm, not api; see the ops-dashboard README).
- [ ] T015 [P] [US3] `flyMachine.ts` + test: Machines API list with `FLY_API_TOKEN_READONLY`, giving count and states. Memory comes from cgroup when present, else from `os`.
- [ ] T016 [P] [US3] `flyVolume.ts` + test: `fs.statfsSync` on the DB directory gives used %. Inject `statfs` for the test.
- [ ] T017 [P] [US3] `backups.ts` + test: SigV4 `ListObjectsV2` on the `platform/` prefix via `aws4fetch` with the `LITESTREAM_*` env. Newest `LastModified` gives the age in minutes. The XML fixture is parsed without a new XML dependency (a regex on `<LastModified>`).
- [ ] T018 [P] [US3] `shopBackups.ts` + test: per live tenant (skip `provisioning`/`archived`), the newest object under `tenants/<id>`. Value is the worst age, and details list each shop's age.
- [ ] T019 [P] [US3] `domain.ts` + test: RDAP expiration gives days left. Use `dns.promises` to resolve the expected records (www, api, one tenant CNAME). A missing record makes the probe report a "record missing" value that `grade` turns red.
- [ ] T020 [P] [US3] `vercel.ts` + test: the latest production deployment (state, age, building for longer than 15 min).
- [ ] T021 [P] [US3] `githubCi.ts` + test: the latest `main` run of `ci.yml` and `deploy-api.yml` with `GITHUB_ACTIONS_READ_TOKEN` (conclusion, running for longer than 30 min).
- [ ] T022 [P] [US3] `googleSignin.ts` + test: `GOOGLE_CLIENT_ID` is set and the Google OIDC discovery document is reachable.
- [ ] T023 [P] [US3] `shops.ts` + test: for each live tenant, the newest `transactions.created_at` read inside `runWithTenant` through a core repository method. Add `getLastActivityAt()` to an existing repository, not SQL in the probe. Value is the worst silence in days.
- [ ] T024 [US3] Guard test first: `backend/src/health/__tests__/runProbes.test.ts`. A probe that hangs is cut at 10 s and comes back grey "Timed out". One probe throwing never stops the others. Results go to `PlatformHealthService.record`. No probe output contains a secret: assert with an env holding sentinel token values.
- [ ] T025 [US3] Implement `backend/src/health/runProbes.ts` (registry of check id → probe, `Promise.allSettled`, `AbortSignal.timeout(10_000)`).

---

## Phase 4: US4 — Checks run by themselves (P2)

- [ ] T026 [US4] Guard test first: `backend/src/services/__tests__/platformHealthSweep.test.ts`.
  - Fast checks run at boot and every 5 min; slow checks at boot and every 24 h.
  - The prune runs daily.
  - The timer is `unref`'d.
  - Stop clears the timers.
- [ ] T027 [US4] Implement `backend/src/services/platformHealthSweep.ts` (the `kpiSnapshotSweep.ts` pattern). Start it where the other sweeps start, in per-tenant/web mode only.

---

## Phase 5: US2 — One-glance health page (P1)

- [ ] T028 [US2] Guard test first: `backend/src/api/__tests__/adminHealth.api.test.ts`.
  - Covers the 3 routes in contracts/admin-health.md and that superadmin is required.
  - `TOO_SOON` comes with `retryAfterSeconds` when a manual run is repeated within 60 s.
  - `UNKNOWN_CHECK`.
  - Envelopes are HTTP 200.
  - No token values appear in any response body.
- [ ] T029 [US2] Add the routes (`backend/src/api/adminHealth.ts` mounted under the admin router, or in `admin.ts`), behind `authenticateJWT` + `requireSuperAdmin`. Add `/api/admin/health` to nothing else: it is already covered by the support-key deny prefix `/api/admin`.
- [ ] T030 [US2] Adapter: `getPlatformHealth`, `getHealthHistory`, `runHealthCheck` in `frontend/src/api/backendApi.ts`, typed from core. Add TanStack hooks in `features/admin/hooks/usePlatformHealth.ts`, refetching every 60 s.
- [ ] T031 [US2] Component tests first: `features/admin/pages/Analytics/__tests__/Analytics.test.tsx`.
  - The overall line for "all healthy" and for "2 need attention".
  - A card per check with colour, summary and last checked.
  - A grey stale card.
  - Expanding a card shows its history.
  - "Check now" calls the adapter; `TOO_SOON` shows "try again in Ns".
  - The link opens the service page in a new tab.
  - Use stable module-level mocks (rule 25).
- [ ] T032 [US2] Replace the placeholder with `pages/Analytics/index.tsx`, `HealthCard.tsx` and `HealthHistory.tsx`. Reuse the existing admin card and badge styles (copy existing controls exactly). Status must not rely on colour alone: each card carries an icon and a text label.

---

## Phase 6: US5 — Red banner on Dashboard (P3)

- [ ] T033 [US5] Component test first, then `features/admin/components/HealthAttentionBanner.tsx` on the Tenants (Dashboard) page. It shows when any card is red, with a count and a link to Analytics. It shows nothing when the page is all green or amber, or when the health call fails (the banner must never block the Dashboard).

---

## Phase 7: Polish and gates

- [ ] T034 Write `docs/OPERATIONS.md`, a one-screen section "Health checks". It covers creating `FLY_API_TOKEN_READONLY` (`fly tokens create readonly`) and `GITHUB_ACTIONS_READ_TOKEN` (fine-grained, this repo only, Actions: read), and setting both with `yarn api secrets set …`, which the owner runs. It also says which cards stay grey until they are set.
- [ ] T035 Add a one-line pointer in `tools/ops-dashboard/README.md`: health now lives in superadmin › Analytics; the dashboard stays for logs and drift.
- [ ] T036 Web e2e `frontend/tests/e2e-web/lira-web-0NN-superadmin-analytics.spec.ts`. With probes stubbed through env (no outside calls in CI), it walks Dashboard ↔ Analytics, checks the cards render, uses "Check now", and expands the history. Confirm the count and elapsed time (rule 28a).
- [ ] T037 Update `current_sprint.md` LIRA-412 with Built / Tests (failing-first record) / Not done. No shop release note: superadmin only (plan, rule 30 note).
- [ ] T038 Gates:
  - core typecheck and build; backend typecheck and eslint on touched files; frontend typecheck and eslint;
  - check-tenant-scoping, check-bind-arity, check-schema-equivalence, check-transport-parity;
  - affected tests by path;
  - the full core suite `--maxWorkers=2` before any push.
- [ ] T039 After deploy, with the owner's secrets set: run quickstart.md steps 1–8 on production superadmin. These are reads only, so they are safe.

---

## Dependencies

- Phase 1 → Phase 2 → Phase 3 (probes are independent of each other: T014–T023 [P]) → T024/T025 → Phase 4 and Phase 5 backend (T028/T029) → frontend (T030–T033) → Phase 7.
- Frontend T030–T032 can start once Phase 2 types exist, building against contracts/admin-health.md, in parallel with Phase 3.

## Parallel plan

- **Lane A (core + backend)**: T001–T029.
- **Lane B (frontend)**: T030–T033, starting after T012.
- **Lane C (docs)**: T034–T035, any time.

## MVP

Phases 1–2, the probes with no new secret (T014 app, T016 volume, T017/T018 backups, T019 domain, T022 Google, T023 shops), T024–T029, and T030–T032. That gives 7 live cards on day one. Fly machine and GitHub stay grey "Not connected" until the owner sets the two new secrets, and Vercel stays grey if `VERCEL_TOKEN` is not on Fly.
