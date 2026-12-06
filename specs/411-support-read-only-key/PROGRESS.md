# LIRA-411 core + backend lane — progress (finished 2026-12-06)

No git writes were made. Everything is uncommitted in this worktree.

## Done (ticked in tasks.md)

T001–T021, T026, T027, T032. The frontend lane ticked T022–T025, T028–T030 and T033–T038.

- **Core:** migration v237 (`support_keys`, `support_key_calls`) in `migrations/index.ts` and `electron-app/create_db.sql`.
  - `validators/supportKeys.ts` is a zod-only leaf, exported from both entry points.
  - `services/supportKeyFormat.ts`, `repositories/SupportKeyRepository.ts` and `services/SupportKeyService.ts` are exported from `index.ts` only, never from `browser.ts`.
  - The tables are added to `PLATFORM_ONLY_TABLES`, `RESET_EXCLUDED_TABLES`, `OFFLINE_ID_TABLES` (appended) and `MAP_EXCLUDED_TABLES`, because the guards demanded it.
- **Backend:**
  - `middleware/supportKey.ts`: verify, record and rate-limit identity.
  - `middleware/supportReadOnly.ts`: app-wide gate and `SUPPORT_DENIED_PATHS`.
  - authenticateJWT support branch and `refuseSupportCaller` in `auth.ts`.
  - Support bucket in `rateLimit.ts`.
  - The profits gate is shut for support callers (`profitsUnlock.ts`).
  - Trial allowlist for switch-off (`requireOpenTrial.ts`).
  - Admin routes in `api/admin.ts`, plus `supportAccess` on tenant list rows.
  - `api/supportAccess.ts`, mounted in `server.ts`.
  - Call pruning in the hourly `authCleanupSweep`.

## Guard tests: failing-first record (rule 17)

| Test | Failure seen before implementation | Now |
|---|---|---|
| core `supportKeyFormat.test.ts` | `Could not locate module ../supportKeyFormat.js` (module missing) | 22 pass |
| core `SupportKeyRepository.test.ts` | `Could not locate module ../SupportKeyRepository.js` (module missing) | 8 pass |
| core `SupportKeyService.test.ts` | Throwing stub: `Tests: 31 failed, 31 total` (`Error: not implemented`) | 32 pass |
| `rateLimit.supportKey.test.ts` | `Expected 429, Received 200`; a shop user hit 429 | 3 pass |
| `supportReadOnly.test.ts` | Pass-through stub: 251 write routes reached handlers, e.g. `POST /api/auth/google/start → 302`; 8 of 13 failed | 13 pass |
| `supportKeyAuth.test.ts` | Untouched authenticateJWT: `Expected: 200 Received: 401` (5 failed); profits test `Expected 403, Received 200` | 18 pass |
| `adminSupportKeys.api.test.ts` | Routes absent: `Expected 200, Received 404` (14 failed) | 15 pass |
| `supportAccess.api.test.ts` | Empty stub router: `Expected 200, Received 404` (8 failed) | 9 pass |
| `authCleanupSweep.test.ts` (+2) | `Expected number of calls: 1 Received: 0` | 8 pass |

The core test "expired key can be renewed and revoked" was written after the behaviour existed. It is not proven failing-first.

## Gate results (2026-12-06)

- Full core jest `--maxWorkers=2`: 1058 suites, 10138 passed, 1 skipped; 115 s.
- Affected backend suites (admin, trial, idempotency ×3, offlineDevice, restore, settings token, auth ×8, requireOpenTrial, requireRole, the new support suites, authCleanupSweep): 20 suites, 520 tests pass; 6 s.
- Backend middleware directory (`--maxWorkers=2`): 253 tests. 4 of 5 batch runs fully green; 4–5 s each.
- Intermittent failures were seen once each and never reproduced on rerun:
  - `rateLimit.perUser` "still answers GET /api/auth/me" got 401.
  - `rateLimit.test` readLimiter request #301 got 200 instead of 429.
  - `requireOpenTrial.test` "post /api/whatsapp/send-message" got 404.
  - `rateLimit.supportKey` Bearer test failed 1 of 13 solo runs.
- None of the four failing assertions run through the support-key code. The Bearer branch of `verifiedIdentityKey` is unchanged, and the new trial allowlist regex matches only `/api/support-access/switch-off`. Likely a shared timing issue that already existed; not checked on main.
- Added later: a forged-key rate-limit test. It passes and is not proven failing-first. Each invalid key falls into the per-IP bucket, so a stream of random keys gets 429.
- Core build exit 0 (3.6 s). Core typecheck exit 0 (6.4 s). Backend typecheck exit 0 (2.1 s).
- Backend eslint on all 17 touched files: 0 errors. A JSON-format run confirmed the files were linted.
- `check-tenant-scoping`, `check-bind-arity`, `check-transport-parity`, `check-schema-equivalence` (109 tables, v237) and `check-core-esm`: all OK.

## Open

- **T031** (frontend lane): `AuditLogViewer.tsx` has no label map. It shows `row.action.replace(/_/g, " ")`, so support rows read "SUPPORT ACCESS READ" and similar. A friendlier label would be a frontend change.
- **T039–T043:** web e2e, release notes, sprint status, the final gates and the Test-shop run. These are outside this lane.
- The full backend suite was not run (rule: affected tests only).
