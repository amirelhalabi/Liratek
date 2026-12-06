---
description: "Task list for LIRA-411 read-only support key and local support MCP"
---

# Tasks: Read-only support key and local support MCP

**Input**: `specs/411-support-read-only-key/` (plan.md, spec.md, research.md, data-model.md, contracts/)

**Tests**: Required. CLAUDE.md rule 17: write each guard test first, run it against the unfixed code, record the real failure, then implement. Never re-break finished code to prove a test.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1–US6 from spec.md

---

## Phase 1: Setup

- [x] T001 Confirm the last migration in `packages/core/src/db/migrations/index.ts` is still v236. If not, renumber v237 in data-model.md.
- [x] T002 [P] Inventory GET routes that write: grep `backend/src/api/*.ts` GET handlers and the core services they call for INSERT/UPDATE/DELETE. Record each path in `research.md` R3 (known: the loto read that creates rows).
- [x] T003 [P] Inventory sensitive GET paths: users sessions/devices, backups/restore/export downloads, licence, secret settings keys. Record them in research.md R3.

---

## Phase 2: Foundational (blocks every story)

- [x] T004 Migration v237 in `packages/core/src/db/migrations/index.ts` (up + down): create `support_keys` and `support_key_calls` per data-model.md. Add the partial unique index `(target_tenant_id) WHERE status='active'`. Mirror both tables in `electron-app/create_db.sql`.
- [x] T005 Add both tables to `PLATFORM_ONLY_TABLES` in `packages/core/src/db/tenantSplit.ts`. Run the schema-equivalence and platform-split guard tests.
- [x] T006 [P] Guard test first: `packages/core/src/services/__tests__/supportKeyFormat.test.ts`.
  - Parse `lts_` keys; reject `ltd_`, malformed and wrong-length keys.
  - Verify sha256 with a constant-time compare.
- [x] T007 [P] Implement `packages/core/src/services/supportKeyFormat.ts`. Server-only (Node `crypto`). Export from `index.ts` only, never from `browser.ts`. Confirm `browserEntryIsNodeFree.guard.test.ts` stays green.
- [x] T008 Guard test first: `packages/core/src/repositories/__tests__/SupportKeyRepository.test.ts`.
  - insert, find by key_id, the active key per shop, end, renew, touch last_used (at most once per minute), insert call, recent calls, prune at 90 days.
  - Platform scope is forced even when called inside `runWithTenant`.
- [x] T009 Implement `packages/core/src/repositories/SupportKeyRepository.ts`. Pattern: `ShopRestoresRepository` (`runWithoutTenant`); `?` placeholders only.
- [x] T010 [P] `packages/core/src/validators/supportKeys.ts`: Zod schemas for the admin and shop routes. Export the input types.
- [x] T011 Guard test first: `packages/core/src/services/__tests__/SupportKeyService.test.ts`, with a mocked repo.
  - mint: 30 days, replaces the active key with `replaced`, key returned once.
  - renew; revoke; switchOff (shop_admin).
  - verify returns each refusal code from contracts/support-key-header.md: wrong shop, expired, off, shop inactive, no admin.
  - recordCall.
  - Re-enable after switch-off mints a new row.
- [x] T012 Implement `packages/core/src/services/SupportKeyService.ts`.
  - No SQL (rule 13).
  - The acting admin is the lowest-id active admin of the shop, read through an injected shop-user lookup.
  - Lifecycle events go to the shop audit_log; the platform user id goes in metadata.
  - `SUPPORT_ACCESS_READ` is written at most once per shop per UTC day.
- [x] T013 Rebuild core and sync it: `cd packages/core && npm run build`, then `cp -r packages/core/dist/. node_modules/@liratek/core/dist/`.

**Checkpoint**: core passes its own tests; the key can be minted and verified in jest.

---

## Phase 3: US2 — The key can only read (P1) 🎯 safety core, built before any UI

- [x] T014 [US2] Guard test first: `backend/src/middleware/__tests__/supportReadOnly.test.ts`.
  - Walk the real Express app's router stack.
  - With the support header, every POST/PUT/PATCH/DELETE route returns `SUPPORT_READ_ONLY`, and no handler is reached (spy on the service layer).
  - Every deny-list path returns `SUPPORT_DENIED_PATH`.
  - Without the header, behaviour is unchanged.
- [x] T015 [US2] Implement `backend/src/middleware/supportReadOnly.ts`, with the deny list as one exported constant.
  - Mount it in `backend/src/server.ts` right after body parsing.
  - It must run before `invalidateOnMutation`, `requireOpenTrial`, `requireWritableSubscription` and all routers.
- [x] T016 [US2] Guard test first: `backend/src/middleware/__tests__/supportKeyAuth.test.ts`.
  - A valid key reads as the shop admin on a GET route.
  - Each verify refusal is returned as HTTP 200 with the right `code`.
  - Another shop's host is refused.
  - A Bearer token in the same request wins and the key is ignored.
  - A `support_key_calls` row is written for allowed and refused calls; the query string is never stored.
- [x] T017 [US2] Implement `backend/src/middleware/supportKey.ts`.
  - Extend `authenticateJWT` in `backend/src/middleware/auth.ts`: no Bearer + support header → verify, set `req.user` with `support: { keyId }`, then `runWithTenant`.
  - Check the host tenant against the key tenant.
- [x] T018 [P] [US2] In `backend/src/middleware/rateLimit.ts`: add `registerSupportRateLimitIdentity`, bucket `support:<tenant>:<keyId>`, 120/min. Test that a support key never shares a bucket with the shop's users.
- [x] T019 [US2] Refuse support callers in session-touching code: logout, session refresh, and `/api/support-access/*`. Add a test that `req.user.support` never creates or extends a `sessions` row.

**Checkpoint**: with a key minted in a test, reads work and every write is refused (SC-002).

---

## Phase 4: US1 + US4 — Superadmin turns on, renews, revokes (P1/P2)

- [x] T020 [US1] Guard test first: `backend/src/api/__tests__/adminSupportKeys.test.ts`.
  - Covers the 4 routes in contracts/admin-support-keys.md.
  - Requires super admin.
  - The key appears only in the POST response.
  - Refusals: SHOP_INACTIVE, NO_WEB_SHOP, NO_ACTIVE_KEY.
  - The tenants list carries `supportAccess`.
- [x] T021 [US1] Add the routes to `backend/src/api/admin.ts`, behind `validateRequest` with the core schemas, auditing to the platform and shop logs.
- [x] T022 [US1] Adapter: admin functions in `frontend/src/api/backendApi.ts`, typed from the core schemas (rule 21). Expose them where the admin pages already get their API.
- [x] T023 [US1] `frontend/src/features/admin/pages/Tenants/SupportAccessPanel.tsx`:
  - status badge, expiry, created, last used;
  - Turn on (shows the key once, with Copy), Renew, Revoke (each with confirm);
  - "switched off by shop" state; recent calls table.
  - Wire it into the Tenants page row/detail.
- [x] T024 [P] [US1] Component test `SupportAccessPanel.test.tsx` with a stable `useApi` mock (rule 25): the key is shown once, then hidden after a refetch.
- [x] T025 [US4] Expiry: verify refuses expired keys (covered by T011/T016). Add a panel test showing "expired". _(Frontend half done: panel test "expired". The server-side refusal stays with T011/T016.)_

---

## Phase 5: US3 — The shop sees it and switches it off (P1)

- [x] T026 [US3] Guard test first: `backend/src/api/__tests__/supportAccess.test.ts`.
  - GET status for an admin; 403 for staff.
  - switch-off ends the key, and the next key call returns `SUPPORT_OFF`.
  - A support-key caller is refused on these routes.
  - Audit rows are written.
- [x] T027 [US3] `backend/src/api/supportAccess.ts` (authenticateJWT → requireRole("admin")), mounted in `server.ts`.
- [x] T028 [US3] Adapter `getSupportAccess` / `switchOffSupportAccess` in `backendApi.ts`, `ElectronApiAdapter.ts` and `packages/ui/src/api/types.ts` (the type comes from the schema).
- [x] T029 [US3] `frontend/src/features/settings/pages/Settings/SupportAccessRow.tsx` in the People group, after Signed-in devices:
  - on: "Support access on until <date> · last used <relative> [Switch off]"
  - off: "Support access off"
  - Hidden on desktop (`isElectron()`) and for staff.
- [x] T030 [P] [US3] Component test: on/off states, Switch off calls the adapter, staff and desktop hide the row.

---

## Phase 6: US5 — Records visible (P2)

- [x] T031 [US5] Shop activity log: confirm the `SUPPORT_*` actions render with readable labels in ActivityLogViewer (add labels if missing). Test one row per day of use.
- [x] T032 [P] [US5] Prune calls older than 90 days in the existing daily maintenance job. Repository test covered in T008; wire the job and test the call.

---

## Phase 7: US6 — Local support MCP (P2)

- [x] T033 [US6] Scaffold `tools/support-mcp/`:
  - its own `package.json`, outside the yarn workspaces;
  - dependency `@modelcontextprotocol/sdk`, Node 22 `fetch`;
  - excluded from Vercel, Fly and electron-builder inputs (verify the build file globs).
- [x] T034 [US6] Key store reader for `~/.liratek-support/keys.json`. Refuse to start if the file mode is wider than 600.
- [x] T035 [US6] HTTP client: GET only (the type allows only GET), with the support header. Map refusal codes to plain text per contracts/mcp-tools.md.
- [x] T036 [P] [US6] Tools: `list_shops`, `omt_open_items`, `omt_settlements` (per_currency paid / sms_amount / expected_owed / difference / account_credit_applied / extra), `transactions_by_day`, `client_transactions`, `transaction`.
- [x] T037 [P] [US6] Unit tests with mocked fetch:
  - each tool's request path;
  - no non-GET method is possible;
  - an expired key gives the plain message.
- [x] T038 [US6] `tools/support-mcp/README.md`: install, keys file, register in user-scope Claude config (not the repo `.mcp.json`).

---

## Phase 8: Polish and gates

- [x] T039 Web e2e `frontend/tests/e2e-web/lira-web-0xx-support-access.spec.ts`:
  - superadmin turns on → API read with the key works → a write is refused → shop admin switches off → read refused → superadmin re-enables.
  - Save the screenshots used by T040.
- [x] T040 Release notes (rule 30):
  - `docs/release-notes/UNRELEASED.md` Settings + Web app lines;
  - a `### Support access` Highlights card with a real landscape PNG at `frontend/public/whats-new/<next version>/support-access.png`;
  - then run `node scripts/build-release-notes.cjs --check`.
- [x] T041 Update `current_sprint.md` LIRA-411 status with Built / Tests (failing-first record per test) / Not done.
- [ ] T042 Gates:
  - `yarn typecheck`, `yarn lint`, `yarn check:bind-arity`, tenant-scoping check;
  - affected tests (`yarn test:changed`);
  - full core suite `--maxWorkers=2` before any push.
- [ ] T043 Run quickstart.md steps 1–9 on the Test shop (tenant 5) after deploy. Never on a live shop.

---

## Dependencies

- Phase 1 → Phase 2 → **Phase 3 (US2)** → Phases 4–7.
- Phases 4, 5, 6 and 7 can run in parallel after Phase 3: different files, except `server.ts` mounts (T015, T027) and `backendApi.ts` (T022, T028). Serialize those edits.
- Phase 8 last.

## Parallel plan (one agent per lane after Phase 3)

- Lane A: T020–T025 (superadmin panel)
- Lane B: T026–T030 (shop Settings row)
- Lane C: T031–T032 (records)
- Lane D: T033–T038 (MCP; needs only the contracts, can start right after Phase 2)

## MVP

Phases 1–3 + T020–T021 (backend admin routes, no UI) + Lane D. That gives the owner a working read-only key via curl or the MCP. Ship the UI lanes before giving any shop a key, because the shop must be able to see and stop it (US3 is P1).
