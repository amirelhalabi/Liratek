# LIRA-412 progress: lane A (core, backend, docs)

**State (2026-12-06):** T001–T029, T034 and T035 are done and uncommitted in the `worktree-lira-411-support-key` worktree, on top of the uncommitted LIRA-411 work. Lane B (frontend) is now done too — see "Lane B" below. Nothing has been deployed. No probe has been run against the live services: every probe is proven against fixtures only.

## What exists

| Layer | File | Role |
|---|---|---|
| Migration v238 | `packages/core/src/db/migrations/index.ts`, `electron-app/create_db.sql` (table + `schema_migrations` seed) | `health_check_results` + index `(check_id, checked_at DESC)` |
| Platform-only | `db/tenantSplit.ts` `PLATFORM_ONLY_TABLES`, `constants/resetTables.ts` `RESET_EXCLUDED_TABLES`, `offline/idRange.ts` `OFFLINE_ID_TABLES` (appended), `offline/tables.ts` `MAP_EXCLUDED_TABLES` | the guards required all 3 lists, which is the LIRA-411 precedent |
| Grading (pure) | `packages/core/src/constants/platformHealth.ts` | check ids/labels/links/intervals, `HEALTH_THRESHOLDS`, `gradeHealthCheck`, `isHealthResultStale`, `overallHealthStatus`, response types; exported from `index.ts` **and** `browser.ts` |
| Validators | `packages/core/src/validators/platformHealth.ts` | `healthCheckParamsSchema`, `healthHistoryQuerySchema`, `healthRunBodySchema` |
| Repository | `repositories/HealthCheckResultRepository.ts` | platform scope forced with `runWithoutTenant` |
| Service | `services/PlatformHealthService.ts` | `record` / `summary` / `history` / `prune` / `claimManualRun`, plus scrubbing; no SQL |
| Probes | `backend/src/health/probes/*.ts` (10), `health/r2.ts`, `health/types.ts` | raw values only; every dependency is injected |
| Runner | `backend/src/health/runProbes.ts` (pure, injected), `health/platformHealthRunner.ts` (real wiring) | 10 s per probe with a real abort; `allSettled` |
| Sweep | `backend/src/services/platformHealthSweep.ts`, started in `server.ts` | boot +45 s, then fast every 5 min and slow + prune every 24 h; timers unref'd; in-flight guard. **Starts only when checks are on** (below) |
| On/off switch | `backend/src/health/mode.ts` (`platformHealthChecksEnabled`), read via `platformHealthRunner.healthChecksEnabledOnThisServer()` | `PLATFORM_HEALTH_CHECKS=off` never, `=on` always, unset = per-tenant mode only (production). Local `yarn dev` and the web e2e backend run in shared mode, so they make **no outside call**. "Check now" answers `CHECKS_OFF` when off |
| Routes | `backend/src/api/adminHealth.ts`, mounted in `admin.ts` at `/health` | after the router's `authenticateJWT + requireSuperAdmin`, and repeats `requireSuperAdmin` |
| Paths | `backend/src/database/connection.ts` `getDatabaseLocations()` | the single definition of the db/tenants paths |
| Dependency | `aws4fetch@^1.0.20` in `backend/package.json` + `yarn.lock` | ESM import verified with node; backend `tsc -p tsconfig.build.json` passes |
| Docs | `docs/OPERATIONS.md` "Health checks", `tools/ops-dashboard/README.md` pointer, research.md R2a/R4 | |

## Failing-first record (rule 17)

Each guard test was first run against a stub that returned wrong values, so the failures are assertion failures, not a missing module. The fix was then written and the same test passed.

| Test | Stub run (real failure) | After |
|---|---|---|
| core `constants/__tests__/platformHealth.test.ts` | 57 failed / 59. Example `> 59 \| expect(status(gradeHealthCheck("fly_volume", { usedPct }))).toBe(expected)`. The 2 that passed expected grey, which the stub returned | 59/59 |
| core `repositories/__tests__/HealthCheckResultRepository.test.ts` | 5/5 failed. Example `> 86 \| expect(id).toBeGreaterThan(0)` | 5/5 |
| core `services/__tests__/PlatformHealthService.test.ts` | 16 failed / 17. Examples `> 95 \| expect(view).toMatchObject(...)` and `> 271 \| claimManualRun … retryAfterSeconds: 30`. The scrub test failed at `> 167` (no row stored). "all green → overall green" passed against the stub, so it is **not proven** | 17/17 |
| backend `health/__tests__/backups.probe.test.ts` (r2 lister, backups, shop_backups) | 9/9 failed. Example `> 76 \| expect(r).toEqual({ newestMs: …, objects: 3, capped: false })` | 9/9 |
| backend `health/__tests__/probes.test.ts`: domain, vercel, github_ci, google_signin, shops | 12 failed. Example `> 152 \| expect(r.value).toEqual({ daysLeft: 60, missingRecords: [] })`. **Not proven:** "prefers `state` over `readyState`" and "configured and reachable" passed against the stub by coincidence | 21/21 |
| same file: **app, fly_machine, fly_volume** | **Not proven failing-first.** The probes were written before their tests, and the code was not re-broken to prove them | pass |
| backend `health/__tests__/runProbes.test.ts` | 5/5 failed. Example `> 89 \| … summary: "Timed out after 10 s"`. The no-sentinel assertions in the secret test passed vacuously, since nothing was stored. That test failed only at `> 140 \| toContain("prj_public")`. The real scrub guard is the core service test above | 5/5 |
| backend `services/__tests__/platformHealthSweep.test.ts` | 4 failed / 5. Example `> 62 \| expect(HEALTH_SWEEP_FAST_MS).toBe(5 * 60_000)`. **Not proven:** "stop clears the timers" passed vacuously | 5/5 |
| backend `api/__tests__/adminHealth.api.test.ts` | 8 failed / 11, all 404 before the routes existed. Example `> 149 \| expect(res.status).toBe(200)`. The 2 "403/401" tests passed already, because the admin router guard covers `/api/admin/*`. The no-secret test passed vacuously | 11/11 |

| backend sweep "does nothing when off" + route `CHECKS_OFF` (T027 gate) | 2 failed: `> 125 \| expect(calls).toEqual([])` (sweep ran anyway) and `> 205 \| … code: "CHECKS_OFF"` | pass |
| backend `health/__tests__/mode.test.ts` | **Not proven failing-first** (`mode.ts` was written first) | pass |

Existing tests changed: `DatabaseResetRepository.test.ts` adds `health_check_results` to its EXCLUDED allow-list. The guard failed first with `Expected value: "health_check_results"` at line 608.

## Deviations from spec, plan and tasks (for the morning)

1. **Backups are graded on lag, not wall-clock age.** Lag means the newest local write (mtime of the `.db` or its `-wal`) minus the newest object in R2. Litestream uploads only when the database changes, plus one snapshot a day, so "newest object > 60 min = red" would turn idle shops red every night. The wall-clock age is still stored in `details`. Platform bands are unchanged: lag < 15 green, 15–60 amber, > 60 red. **Question for the owner:** is that the meaning of "backups still arriving" that you want?
2. **Shop restore copies:** a shop is "late" when its lag is over 60 min (amber). "Missing" means no object at all (red). The spec gave no number for "late". In shared database mode the card is grey ("per-shop files are off").
3. **The Shops check runs daily, not every 5 min.** Its bands are measured in days, and each run scans every shop's activity tables. "Check now" still works on it. It reuses the Dashboard's `last_activity` (transactions, sessions or audit, whichever is newest) through `TenantStatsService.listAllWithStats()` rather than adding new SQL or a `getLastActivityAt()`. So there is one definition of "activity" (rules 13/14), but it is broader than T023's "transactions only". Silence counts from the later of last activity and the shop's creation. "Suspended by error" is not graded, because no field records it.
4. **Fly machine:** a second machine that exists but is stopped is also red ("2 machines exist — SQLite needs exactly one"), because auto-start could start it. Memory is read as `MemTotal − MemAvailable` from `/proc/meminfo`, with `os` as fallback. Unknown memory does not block green.
5. **Vercel:** "error rate high" is dropped, because the deployments API has no data for it. An unknown deploy state is grey. A build running 15 min or less is green ("Deploy in progress").
6. **App:** "expected version" means the database migrations are at the code's last one. `/health` returns a hard-coded `1.0.0`. Three consecutive timeouts turn red **for the app check only** (research R3). The spec's general edge case would apply this to every check; that was not done.
7. **GitHub:** `success`, `skipped` and `neutral` count as passed. A run conclusion it does not know is grey. With no runs on main the card is grey.
8. **Overall line:** red > amber > grey > green. It is green only when every card is green, so a grey card blocks "All systems healthy" (SC-004). `attention` counts only cards shown red or amber, as in the contract.
9. **Secrets are scrubbed by value, not only by key name** (research R4 addendum). Keys matching `token|secret|key|authorization|password|cookie` are dropped. Details are capped at 8 KB as `{"truncated":true,"preview":…}`.
10. **`POST /run`:** the one-minute cooldown is claimed **before** the probe runs, so a failed run still uses up the minute.
11. **Dynamic import:** `adminHealth.ts` loads `platformHealthRunner.ts` lazily inside the POST handler. The runner imports `database/connection.ts`, which uses `import.meta` and breaks every jest suite that imports the admin router.
12. **Summary read path:** `summary()` does one indexed `recent(id, 1)` lookup per check. A single "latest per check" query was measured on 60k rows (30 days × 7 fast checks, Python sqlite3): about 25 ms per call, against about 0.09 ms for the 10 lookups. `latestPerCheck()` was removed.
13. **Domain CNAME sample:** uses the **newest** active shop. Automatic subdomains are fail-soft, so an early shop may lack its CNAME and would keep the card red.
14. `getHealthCheckDefinition`, `HEALTH_THRESHOLDS` and `HealthHistoryEntry` are exported beyond the contract. `GET /history` also accepts `days` up to 365 but serves at most 7.

## Secret-name findings (T002, names only, verified with `yarn api secrets list --json`)

- **On Fly:** `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID`, `LITESTREAM_ACCESS_KEY_ID`, `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT`, `LITESTREAM_SECRET_ACCESS_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_BASE_DOMAIN`, `TENANT_DB_MODE`. So app, volume, backups, shop copies, domain, Vercel, Google and shops can go live without any new token.
- **Missing:** `FLY_API_TOKEN_READONLY` and `GITHUB_ACTIONS_READ_TOKEN`. Those two cards stay grey until the owner sets them (steps in `docs/OPERATIONS.md`).
- **FR-012 caveat:** `VERCEL_TOKEN` and the `LITESTREAM_*` keys can write. They are reused read-only, but they are not read-only credentials.
- **Docs trap found:** `yarn api tokens create readonly` fails, because `scripts/fly.mjs` appends `--app` and that command refuses it. The docs therefore tell the owner to run `flyctl` directly.

## Unverified (needs the live service: T039)

- The Machines API answer shape with a read-only org token.
- The real LTX key layout and object counts under `platform/` and `tenants/<id>.db/`. The lister reads up to 20 pages of 1000 keys; above that `capped: true` and the newest object could be missed.
- Whether rdap.org answers from Fly. `APP_BASE_DOMAIN` is a bare domain according to the code (`<slug>.<APP_BASE_DOMAIN>` in `tenantDomains.ts`); its live value was not read.
- Whether the newest active shop really has its CNAME (provisioning is fail-soft).
- The `/proc/meminfo` figures on the Fly VM.
- Whether the platform `.db` mtime moves when Litestream checkpoints, which could create a small false lag. Expected to be under the 15 min band.

## What lane B needs

**Types (from `@liratek/core`, which resolves `browser.ts`; all are exported there):**
- `PlatformHealthSummary` `{ overall: { status, attention }, checks: HealthCheckView[] }`
- `HealthCheckView` `{ id, label, service, status, shownStatus, stale, value, summary, checkedAt: string|null, intervalMinutes, link }`
- `HealthHistoryEntry` `{ checkedAt, status, value, summary, trigger }`
- `HealthStatus` (`"green"|"amber"|"red"|"grey"`), `HealthCheckId`, `HEALTH_CHECK_IDS`, `HEALTH_CHECKS` (labels and links), `HEALTH_INTERVAL_MINUTES`, `HEALTH_MANUAL_RUN_COOLDOWN_SECONDS`
- Validator types: `HealthCheckParams`, `HealthHistoryQuery`

**Routes** (HTTP 200 envelope; refusals carry a top-level `code`):

| Adapter fn | Route | Success `data` | Refusals |
|---|---|---|---|
| `getPlatformHealth()` | `GET /api/admin/health` | `PlatformHealthSummary` | `INTERNAL_ERROR` |
| `getHealthHistory(checkId, days = 7)` | `GET /api/admin/health/:checkId/history?days=` | `HealthHistoryEntry[]`, newest first, at most 7 days | `UNKNOWN_CHECK`, `VALIDATION_ERROR`, `INTERNAL_ERROR` |
| `runHealthCheck(checkId)` | `POST /api/admin/health/:checkId/run` (empty body) | `HealthCheckView` | `UNKNOWN_CHECK`; `TOO_SOON` with top-level `retryAfterSeconds` and `error: "Try again in N s"`; `INTERNAL_ERROR` |

**Display notes:**
- Render a card from `shownStatus`. When `stale` is true, show "stale since `checkedAt`".
- `checkedAt: null` means "No result yet" (grey).
- A grey card's `summary` already holds the reason, e.g. "Not connected — set GITHUB_ACTIONS_READ_TOKEN", "Timed out after 10 s" or "Unexpected answer — …".
- Show the banner (T033) when any `shownStatus === "red"`.
- Web-only: there is no IPC surface (plan Constitution exception I).
- **T036 / web e2e:** the e2e backend runs in shared mode, so the checks are off by default. The timer never runs, "Check now" answers `CHECKS_OFF`, and every card reads "No result yet". To show real cards in e2e without outside calls, add a stub (e.g. seed `health_check_results` rows through the API test harness, or an env-selected fixture registry). Nothing in lane A provides that stub. `PLATFORM_HEALTH_CHECKS=off` should also be pinned in `playwright.web.config.ts` to rule out dotenv leakage, the same way `APP_BASE_DOMAIN` is pinned there.
- Handle the `CHECKS_OFF` refusal on "Check now" ("Health checks are off on this server").

## Gates (lane A)

| Gate | Result | Elapsed (rule 28a) |
|---|---|---|
| Full core jest `--maxWorkers=2` | 1061 suites, 10219 passed, 1 skipped. Run **before** the `latestPerCheck` → `recent(id,1)` refactor. After it, the 3 health suites + the browser-entry guard were re-run: 84/84 | 116 s |
| Core `tsc -p tsconfig.json --noEmit` | 0 errors. `--listFiles` includes the 7 new core files | 7 s |
| Core build `npm run build` | ok. `dist/constants/platformHealth.js` present | 5 s |
| Backend typecheck (`yarn workspace @liratek/backend typecheck`) | 0 errors. `--listFiles` includes `src/health/**`. Re-run with tsc after the gate: 0 errors, 3 s | 7 s |
| Core lint | core's `lint` script is `tsc -p tsconfig.json` (core has no eslint config), so this is the core tsc row above. Re-run after the refactor: 0 errors, 6 s | — |
| Backend build `tsc -p tsconfig.build.json` | ok (aws4fetch ESM) | 2.5 s |
| Backend eslint on touched files | 0 problems. A lint probe file with `any` + `console.log` was flagged, so the rules do run | 1 s |
| check-tenant-scoping | 0 violations | 1 s |
| check-bind-arity | OK | <1 s |
| check-schema-equivalence | 110 tables, 0 diffs, migration 238 applied | 1 s |
| check-transport-parity | 0 violations | <1 s |
| Affected backend jest (`src/health`, `src/services/__tests__`, `src/api/__tests__`, `src/email`, admin/per-tenant/socket suites) | 2154 passed across 179 suites. On each of 3 runs one different unrelated suite failed under parallel load: `emailMisconfigured`, `offlineReview` "LIRA-377 Apply…", `signupRequest` "invite limiter". Run alone, each passed (185/185). Likely shared-state or time flakiness, not these changes | 26 s |

# Lane B (frontend) — 2026-12-06, uncommitted

**State:** T030–T033, T036, T037 done; T038 frontend gates done (full core suite before push not run). T039 (live check) open.

## Files

| File | Role |
|---|---|
| `frontend/src/api/backendApi.ts` | `getPlatformHealth`, `getHealthHistory(checkId, days = 7)`, `runHealthCheck(checkId)`; `HealthActionError { code, retryAfterSeconds }` for 200-envelope refusals and thrown 4xx alike (the support-key pattern) |
| `packages/core/src/validators/platformHealth.ts` | **one line added in core:** `export type HealthRunBody = z.input<typeof healthRunBodySchema>` so the POST body is typed from the schema (rule 21). Core rebuilt (`dist` carries it); core tsc 0, browser-entry guard 3/3 |
| `frontend/src/features/admin/hooks/usePlatformHealth.ts` | summary query (60 s refetch, `refetchOnMount: "always"`), history query (enabled only while a card is open), run mutation (`onSettled` refreshes summary + that history) |
| `pages/Analytics/index.tsx` | overall line + grid; loading / failed-with-Try-again |
| `pages/Analytics/HealthCard.tsx`, `HealthHistory.tsx`, `HealthStatusBadge.tsx`, `healthStatus.ts` | card, 7-day list, icon + text pill (classes copied from `SupportStatusBadge`), shared status look + "N min ago" (the Exchange rates panel helper) |
| `components/HealthAttentionBanner.tsx` | on the Tenants page under the header; counts `shownStatus === "red"` only (not `overall.attention`, which includes amber) |
| `pages/Tenants/index.tsx` | mounts the banner |
| `pages/Tenants/__tests__/TenantsPage.{invitations,supportAccess,trial}.test.tsx` | mock the banner (these render without a QueryClient; without the mock 12 tests failed at `useQuery`) |
| `packages/ui/src/i18n/locales/{en,ar}/admin.json` | `analytics.*` rewritten (old `comingSoon*` keys removed — no other user); Arabic plural forms for `attention`/`banner` |
| `frontend/playwright.web.config.ts` | `PLATFORM_HEALTH_CHECKS: "off"` pinned |
| `frontend/tests/e2e-web/lira-web-112-superadmin-analytics.spec.ts` | seeds one fresh row per check into the e2e DB with better-sqlite3 (like lira-web-111 seeds its super admin) |

## Failing-first record (rule 17)

Stubs first (`AnalyticsPage` rendering only its heading, `HealthAttentionBanner` returning `null`, real hooks/adapter), then the tests, then the code.

| Test | Stub run | After |
|---|---|---|
| `pages/Analytics/__tests__/Analytics.test.tsx` | 9/9 failed, e.g. `> 119 \| expect(await screen.findByTestId("health-overall"))…` and `> 271 \| expect(await screen.findByText("Could not load the health checks"))` | 9/9 |
| `components/__tests__/HealthAttentionBanner.test.tsx` | 4/4 failed: `> 62 \| await screen.findByRole("alert")`, `> 74`. The two "renders nothing" cases failed only at `> 82/91 \| expect(mockGetHealth).toHaveBeenCalled()` — their empty-render assertion is **not proven failing-first** (a `null` stub satisfies it) | 4/4 |

## Results (rule 28a)

| Gate | Result | Elapsed |
|---|---|---|
| `npx jest src/features/admin` (15 suites) | 89/89 | 5 s |
| `yarn workspace @liratek/frontend typecheck` | 0 errors | 45–50 s |
| eslint on touched files | 0 errors; the 232 `no-explicit-any` warnings in `backendApi.ts` are pre-existing (0 in the added lines, checked by line range) | 2 s |
| new e2e spec typecheck (ad hoc tsconfig extending `tsconfig.playwright.json`, which does not include `tests/e2e-web`; `--listFiles` shows the spec) | 0 errors | — |
| check-i18n | 0 findings | <1 s |
| check-transport-parity | 0 violations | <1 s |
| `node scripts/run-e2e.mjs web --min=1 view=off lira-web-112 -g "LIRA-412"` | 1 passed (test 1.3 s, run 5.9 s). Confirmed it ran: the run's super admin and its seeded rows are in the e2e DB and the user has a session | 6.5 s |
| same with 038, 039, 073, 111, 112 | 7 passed | 1.5 min |

Trap noted: `run-e2e.mjs web --min=1 -- -g "…"` (with `--`) ran 26 unrelated tests and none of this spec, and still met the floor. Pass the file filter and `-g` without `--`.

## Lane B notes

- With checks off (local `yarn dev`, e2e) every card reads "No result yet" and the overall line says "No problems found, but some checks have no answer" (grey). Check now answers "Checks are off on this server".
- The seeded red row in the shared e2e DB goes stale (grey) after 10 min, so it cannot leave a banner on the Dashboard for later runs.
- No release note (superadmin only).

## Not done (both lanes)

- The full core suite (`--maxWorkers=2`) before any push — T038 stays unticked until it runs (lane B's core change is one type line).
- T039: the live check on production superadmin once the owner sets `FLY_API_TOKEN_READONLY` and `GITHUB_ACTIONS_READ_TOKEN`.
