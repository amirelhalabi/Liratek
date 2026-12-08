---
description: "Task list for LIRA-415 LiraTek app in ChatGPT"
---

# Tasks: LiraTek app in ChatGPT

**Input**: Design documents from `specs/415-chatgpt-app/`: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md).

**Tests**: Required by the project constitution, not optional.
- **Guard tests** (security, read-only, day, separation) are written FIRST and must be seen failing before the code exists (rule 17). Record each failure in `specs/415-chatgpt-app/PROGRESS.md`.
- **Tests written after their code** are marked "not proven failing-first".
- Never revert finished code to prove a test.

**Run tests** by explicit path only, never the full frontend or backend suite (owner rule). Run the full core suite with `--maxWorkers=2` once, before push.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task).
- **[Story]**: US1–US8 from spec.md.

---

## Phase 1: Setup

- [x] T001 Spike: add `@modelcontextprotocol/sdk@1.32.x` to `backend/package.json`.
  - Then run `yarn install`, `yarn workspace @liratek/backend build` and one existing backend jest file.
  - Confirm a stateless `StreamableHTTPServerTransport` answers `initialize` + `tools/list` from a plain Express 4 handler, in a throwaway test `backend/src/mcp/__tests__/spike.test.ts`.
  - Record SDK vs fallback in `specs/415-chatgpt-app/PROGRESS.md` (research R7). If it fails, plan for the hand-written JSON-RPC handler in `backend/src/mcp/protocol.ts` (`initialize`, `tools/list`, `tools/call`) and delete the spike test.
- [x] T002 [P] Add env config in `packages/core/src/config/env.ts` and `.env.example`, all optional:
  - `MCP_PUBLIC_URL` (default `https://api.liratek.shop/mcp`);
  - `OAUTH_ISSUER` (default `https://api.liratek.shop`);
  - `OPENAI_APPS_CHALLENGE` (no default);
  - `CHATGPT_APP_ENABLED` (default `false`). When false, `/mcp`, `/oauth/*` and the ChatGPT `/.well-known` routes return 404.
- [x] T003 [P] Document the new env vars and the "LiraTek in ChatGPT" owner steps in `docs/OPERATIONS.md`: the challenge token Fly secret, turning on `CHATGPT_APP_ENABLED`, and the Developer Mode test.

---

## Phase 2: Foundational (blocks every story)

### Guard tests first (rule 17)

- [x] T004 [P] Core test `packages/core/src/services/__tests__/chatgptTokenFormat.test.ts`:
  - generated access tokens match `^ltc_[0-9a-f]{64}$`, refresh tokens `^ltr_[0-9a-f]{64}$`, codes 43+ url-safe chars;
  - `hashToken` is sha256 hex and deterministic;
  - `verifyPkceS256(verifier, challenge)` passes the RFC 7636 appendix B vector and refuses `plain`.
  - Must fail: module missing.
- [x] T005 [P] Core test `packages/core/src/utils/__tests__/requestDay.shopZone.test.ts`:
  - at system time `2026-12-07T22:30:00Z`, `dayInZone("Asia/Beirut")` returns `2026-12-08` with offset minutes `120`;
  - an invalid IANA name falls back to `DEFAULT_SHOP_TIME_ZONE`;
  - must not read `process.env.TZ`.
  - Must fail: function missing.
- [x] T006 [P] Core test `packages/core/src/services/__tests__/ChatGptConnectionService.verify.test.ts`, with a mocked repository and a mocked user/tenant lookup. `verifyAccessToken`:
  - (a) refuses an unknown hash: `invalid_token`;
  - (b) refuses an expired token;
  - (c) refuses a connection whose `status` is not `active`;
  - (d) ends the connection with `admin_removed` when the user is no longer an active `admin`;
  - (e) ends it with `shop_inactive` when the tenant status is not `active`;
  - (f) expires it with `idle_90_days` when `last_used_at` is more than 90 days ago;
  - (g) returns `{ connectionId, tenantId, userId, locale }` when valid.
  - Must fail: service missing.
- [x] T007 [P] Backend guard `backend/src/api/__tests__/chatgptTokenSeparation.test.ts`:
  - (a) a valid `ltc_` access token sent as `Authorization: Bearer` to `GET /api/debts/debtors` gets 401;
  - (b) a valid web session JWT sent to `POST /mcp` gets 401 with a `WWW-Authenticate` header containing `resource_metadata="…/.well-known/oauth-protected-resource/mcp"`.
  - Must fail before T016.

### Data layer

- [x] T008 Migration v241 in `packages/core/src/db/migrations/index.ts`, with `down()` dropping all five tables. Create, per data-model.md:
  - `oauth_clients` (`client_id TEXT UNIQUE`, "random, prefix `ltcc_`"; `client_name` "max 100 chars"; `redirect_uris_json`; `last_used_at`);
  - `oauth_auth_codes` (`code_hash UNIQUE`, `client_id`, `target_tenant_id`, `user_id`, `redirect_uri`, `code_challenge`, `resource`, `consent_locale` "`en` or `ar`", `expires_at` "created + 60 s", `used_at`);
  - `chatgpt_connections` (`status` "`active`, `disconnected`, `ended`, `expired`"; `ended_reason` "`shop_disconnected`, `chatgpt_revoked`, `admin_removed`, `shop_inactive`, `idle_90_days`, `code_reused`"; `refresh_token_hash UNIQUE NULL`, `refresh_previous_hash`, `user_display_name`, `consent_locale`, `consented_at`, `last_used_at`, `ended_at`, `ended_by_user_id`), with index `(target_tenant_id, status)`;
  - `chatgpt_access_tokens` (`connection_id`, `token_hash UNIQUE`, `expires_at` "issued + 1 hour");
  - `chatgpt_calls` (`connection_id NULL`, `target_tenant_id NULL`, `tool`, `subject` "never names, never prompt text", `outcome` "`answered`, `refused`, `failed`", `reason`, `duration_ms`), with index `(target_tenant_id, created_at DESC)`.
  - Every table gets `id`, `created_at`, `updated_at`. Status and outcome columns get a CHECK constraint with those values.
- [x] T009 Mirror v241 in `electron-app/create_db.sql`: the five tables plus the `schema_migrations` seed row for 241 (the step commit 309afae1 fixed for v240). Then run `yarn check:schema-equivalence`.
- [x] T010 Add the five tables to `PLATFORM_ONLY_TABLES` in `packages/core/src/db/tenantSplit.ts`. Extend that file's guard test if it lists the members.
- [x] T011 [P] Server-only `packages/core/src/services/chatgptTokenFormat.ts`, using Node `crypto`:
  - `newAccessToken`, `newRefreshToken`, `newAuthCode`, `newClientId`, `hashToken`, `verifyPkceS256`.
  - Must not be imported from anything `browser.ts` reaches. Run `src/__tests__/browserEntryIsNodeFree.guard.test.ts`.
  - Makes T004 pass.
- [x] T012 [P] Add `DEFAULT_SHOP_TIME_ZONE = "Asia/Beirut"` and `dayInZone(zone, now = new Date()) → { day, tzOffsetMinutes }` to `packages/core/src/utils/requestDay.ts`, which is server-only, using `Intl.DateTimeFormat`. Makes T005 pass.
- [x] T013 `packages/core/src/repositories/ChatGptConnectionRepository.ts`. Platform scope forced via `runWithoutTenant`, as in `ShopRestoresRepository`. `?` placeholders only. Methods:
  - `insertClient`, `findClient`;
  - `insertCode`, `findCodeByHash`, `markCodeUsed`;
  - `insertConnection`, `findConnection`, `findConnectionByRefreshHash`, `findConnectionByPreviousRefreshHash`, `rotateRefresh`, `endConnection(id, status, reason, byUserId)`, which deletes the connection's access tokens in the same transaction;
  - `touchLastUsed` (at most once a minute);
  - `insertAccessToken`, `findAccessTokenByHash`;
  - `listForTenant`, `insertCall`, `listCallsForTenant(limit)`;
  - `pruneExpiredTokens`, `pruneCallsOlderThan(days)`, `expireIdleConnections(days)`.
  - Add a repository test in `packages/core/src/repositories/__tests__/ChatGptConnectionRepository.test.ts` against an in-memory platform DB (not proven failing-first).
- [x] T014 `packages/core/src/services/ChatGptConnectionService.ts`, with the repository injected (no SQL):
  - `verifyAccessToken` (per T006: re-checks the user via `UserRepository` in the tenant scope and the tenant via `TenantRepository.getById`), `recordCall`, `prune`.
  - Export it from `packages/core/src/index.ts` (not `browser.ts`), with types only in `browser.ts`.
  - Makes T006 pass.
- [x] T015 Add the hourly sweep hook in `backend/src/services/authCleanupSweep.ts`, or the existing sweep runner: `ChatGptConnectionService.prune()`, which removes expired access tokens and calls older than 90 days, and expires idle connections.

### MCP endpoint skeleton

- [x] T016 `backend/src/mcp/auth.ts`, a middleware for `/mcp`:
  - Reads `Authorization: Bearer ltc_…` and calls `ChatGptConnectionService.verifyAccessToken`.
  - On failure: 401 with `WWW-Authenticate: Bearer resource_metadata="<issuer>/.well-known/oauth-protected-resource/mcp", error="invalid_token"`, an empty JSON body, and a `refused/invalid_token` call row.
  - On success: sets `req.chatgpt = { connectionId, tenantId, userId, locale }`.
  - Refuses any token without the `ltc_` prefix, so JWTs are refused. Makes T007(b) pass.
- [x] T017 Add `chatgptLimiter` (60/min, key `chatgpt:<tenantId>`, 429 plus a `refused/rate_limited` call row) and `oauthRegisterLimiter` (10/hour per IP) in `backend/src/middleware/rateLimit.ts`.
- [x] T018 `backend/src/mcp/server.ts`:
  - `buildMcpServer(ctx)` registers tools from a single array `CHATGPT_TOOLS`, each `{ name, description, inputSchema, outputSchema, handler }`, with forced `annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }` and `securitySchemes: [{ type: "oauth2", scopes: ["shop.read"] }]`.
  - The handler wrapper resolves the day (tool `day`, else `_meta["openai/userLocation"].timezone` if it is a valid IANA name, else `DEFAULT_SHOP_TIME_ZONE`), runs inside `runWithTenant(tenantId, …, { clientDay, clientTzOffsetMinutes })`, records one call row with timing, maps thrown errors to the plain "LiraTek is not available right now" (`failed_internal`), and never returns stack traces.
  - Mount `POST /mcp` (stateless transport, from T001); `GET` and `DELETE` return 405.
- [x] T019 Mount in `backend/src/server.ts`, **before** the tenant-host middleware and the subscription gates:
  - `/.well-known/*` ChatGPT routes, `/oauth/*` and `/mcp` (`chatgptAppGate` (T002), then `auth`, then `chatgptLimiter`, then the MCP handler).
  - Check that `resolveTenantHost` on `api.liratek.shop` cannot override `req.chatgpt.tenantId`.
- [x] T020 [P] Backend test `backend/src/mcp/__tests__/toolAnnotations.test.ts`:
  - walks `CHATGPT_TOOLS` and asserts the three hints are explicit booleans with the values above;
  - names match `^[a-z]+(_[a-z]+)+$` and start with a verb (`get_`/`list_`);
  - descriptions are non-empty;
  - schemas come from `packages/core/src/validators/chatgptTools.ts`.
  - Write it before T018 so it is seen failing.
- [x] T021 [P] Validators `packages/core/src/validators/chatgptTools.ts`, a zod-only file:
  - `daySchema` (`YYYY-MM-DD`, optional);
  - `listDebtorsInput` (`name` 1–60, `limit` 1–20, default 20);
  - `listLowStockInput` (`limit` 1–30, default 30);
  - `emptyInput`;
  - the output schemas from contracts/mcp-tools.md.
  - Export types from both `index.ts` and `browser.ts`.

**Checkpoint:** a request with a hand-inserted test token reaches `/mcp`, `tools/list` returns an empty or profile-only list, and T004–T007 and T020 pass.

---

## Phase 3: US1, a shop admin connects LiraTek to ChatGPT (P1) 🎯 MVP part 1

**Goal:** the full OAuth flow, from register to authorize to sign-in to consent to token to refresh to revoke, plus the profile tool.

**Independent test:** MCP Inspector with OAuth against a local backend: sign in to the Cedar copy as admin, approve, and `tools/list` succeeds (quickstart §2).

### Tests first

- [x] T022 [P] [US1] Backend test `backend/src/api/__tests__/oauth.register.test.ts`:
  - a redirect URI outside `https://chatgpt.com/connector/oauth/` or not equal to `https://chatgpt.com/connector_platform_oauth_redirect` gets 400 `invalid_redirect_uri`;
  - a valid one gets 201 with `token_endpoint_auth_method: "none"`;
  - the 11th call in an hour from one IP gets 429.
- [x] T023 [P] [US1] Backend test `backend/src/api/__tests__/oauth.flow.test.ts`, covering the happy path end to end with supertest and a seeded web shop plus admin:
  - authorize page, sign-in, consent Allow, 302 with `code`, `state`, `iss`;
  - token exchange with the correct `code_verifier` returns `ltc_`/`ltr_`;
  - refresh rotates, and the old refresh token is now refused;
  - **reuse of the old refresh token ends the connection** (`code_reused`);
  - a second use of the code is refused and ends the connection;
  - a wrong `code_verifier` gets `invalid_grant`;
  - a `resource` other than `MCP_PUBLIC_URL` is refused;
  - Cancel redirects with `error=access_denied`;
  - an expired code (61 s) is refused.
- [x] T024 [P] [US1] Backend test `backend/src/api/__tests__/oauth.signin.refusals.test.ts`:
  - a staff user is refused with the "only a shop admin" message;
  - a suspended shop, an archived shop, a shop with no own DB file (research R8), an unknown slug, a platform/super-admin account and a wrong password are each refused;
  - an unknown slug and a wrong password show the **same** message;
  - a missing or wrong CSRF token is refused;
  - no `sessions` row is created by sign-in.
- [x] T025 [P] [US1] Core test `packages/core/src/services/__tests__/AuthService.verifyCredentials.test.ts`:
  - valid credentials return the user with no `sessions` insert;
  - an inactive user and a wrong password are refused;
  - the existing lockout and rate counters apply.

### Implementation

- [x] T026 [US1] `AuthService.verifyCredentials(realm, username, password)` in `packages/core/src/services/AuthService.ts`. It reuses the `verifyPassword` path and the same lockout logic as `login`, and never writes a session.
- [x] T027 [US1] Extend `ChatGptConnectionService`:
  - `registerClient`;
  - `createCode({ clientId, tenantId, userId, redirectUri, codeChallenge, resource, locale })`;
  - `exchangeCode(...)`, which creates the connection with a `user_display_name` snapshot (rule 31, labelled "as at connecting") and issues tokens;
  - `refresh(...)`, which rotates and detects reuse;
  - `revokeByToken(token)`, which disconnects with `chatgpt_revoked`.
  - Add tests in `ChatGptConnectionService.oauth.test.ts`, written with the code (not proven failing-first).
- [x] T028 [US1] `backend/src/api/oauthPages.ts`: server-rendered HTML with no script.
  - The sign-in page has the shop address with a `.liratek.shop` suffix, username, password, an en/ar switch and the LiraTek logo.
  - The consent page reads "ChatGPT wants to use your LiraTek shop <Shop name>", has the read-only sentence from contracts/oauth.md, and Allow and Cancel buttons.
  - Every user-controlled value is HTML-escaped. Strings come from `packages/ui/src/i18n/locales/{en,ar}/oauth.json`, which is new.
- [x] T029 [US1] `backend/src/api/oauth.ts`, per contracts/oauth.md:
  - `GET /.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp`, and `GET /.well-known/oauth-authorization-server` (with `authorization_response_iss_parameter_supported: true`);
  - `GET /.well-known/openai-apps-challenge` (returns 404 when unset);
  - `POST /oauth/register` (with `oauthRegisterLimiter`);
  - `GET /oauth/authorize`: an invalid client or redirect URI gives an error page, never a redirect; the request is stored in a signed httpOnly 10-minute cookie;
  - `POST /oauth/authorize/sign-in`: shop by `TenantRepository.getBySlug` under `runWithoutTenant`, the R8 web-shop check, `verifyCredentials` under the login limiter, the admin check;
  - `POST /oauth/authorize/consent`;
  - `POST /oauth/token` (form-encoded);
  - `POST /oauth/revoke`, which always returns 200.
  - Makes T022–T024 pass.
- [x] T030 [US1] `get_shop_profile` tool in `backend/src/mcp/tools/profile.ts`, backed by `ChatGptToolService.profile()` in `packages/core/src/services/ChatGptToolService.ts`:
  - `_meta: { "openai/profile": true }`;
  - returns `{ id: <opaque per-connection id>, name: <shop name>, nickname: <username> }` and never an email.
  - Add a test.
- [x] T031 [US1] Add `/api/chatgpt-connections` to `SUPPORT_DENIED_PATHS` in `backend/src/middleware/supportReadOnly.ts`, and extend its existing test.

**Checkpoint:** quickstart §2 steps 1–3 pass, and `get_shop_profile` answers.

---

## Phase 4: US2, sales for a day (P1) 🎯 MVP part 2

**Goal:** `get_sales_summary` matches the Transactions page's Summary view for the shop's own day.

**Independent test:** seed known sales on the Cedar copy. The tool's totals per currency, count and kinds equal `TransactionSummaryService.summarize` for the same day.

- [x] T032 [P] [US2] Core test `packages/core/src/services/__tests__/ChatGptToolService.sales.test.ts`, against a seeded in-memory tenant DB:
  - totals per currency, count, `by_kind` and refunds equal `TransactionSummaryService.summarize({ group_by: "type", day_from: day, day_to: day })`;
  - no profit field exists;
  - a future day returns empty arrays with `note: "no_data_yet"`;
  - **read-only snapshot**: `SELECT total_changes()` and the `transactions` row count are unchanged after the call.
  - Must fail: method missing.
- [x] T033 [US2] `ChatGptToolService.salesSummary(day, locale)` in `packages/core/src/services/ChatGptToolService.ts`. It assembles from the injected `TransactionSummaryService`. Kind labels come from the existing transaction-type label map in the connection's locale, not a new copy (rule 14).
- [x] T034 [US2] Tool `get_sales_summary` in `backend/src/mcp/tools/sales.ts`, with the description from contracts/mcp-tools.md. Its result includes `day`. Add a backend test that, at 22:30 UTC with no `day`, the service receives the Beirut next day.

---

## Phase 5: US3, who owes me money (P1) 🎯 MVP part 3

**Goal:** `list_debtors` matches the Debts page.

**Independent test:** on the Cedar copy, the tool's clients, balances and order equal `DebtService.getDebtors()` sorted by amount, capped at 20.

- [x] T035 [P] [US3] Core test `ChatGptToolService.debtors.test.ts`:
  - USD and LBP separate, biggest first;
  - `more_count` is correct past 20;
  - a `name` filter is a case-insensitive contains, returns all matches up to 20, and handles duplicate names;
  - a client with no debt says they owe nothing;
  - `phone_last3` holds exactly the last 3 digits, and a full number never appears anywhere in the output (assert on the serialized JSON);
  - read-only snapshot.
  - Must fail first.
- [x] T036 [US3] `ChatGptToolService.debtors({ name, limit })`, using the injected `DebtService.getDebtors`. Masking is one function, `maskPhoneLast3`, in `packages/core/src/utils/maskPhone.ts`. It is pure, so browser-safe.
- [x] T037 [US3] Tool `list_debtors` in `backend/src/mcp/tools/debtors.ts`.

---

## Phase 6: US6, the shop sees and stops ChatGPT access (P1)

**Goal:** a web-only Settings tab that lists connections and disconnects at once.

**Independent test:** connect via Inspector, press Disconnect in Settings, and the next `/mcp` call gets 401 (SC-005).

- [x] T038 [P] [US6] Backend test `backend/src/api/__tests__/chatgptConnections.api.test.ts`:
  - the routes need `authenticateJWT` and admin; staff get 403 `{ success: false }`;
  - `GET` lists only this shop's connections;
  - `POST /:id/disconnect` on another shop's connection is refused;
  - disconnect returns `success: true` even when the connection already ended;
  - after disconnect, the connection's access token gets 401 on `/mcp` in the very next request;
  - a support-key GET is refused (deny list).
  - Must fail first.
- [x] T039 [P] [US6] Validators `packages/core/src/validators/chatgptConnections.ts` (list response, disconnect params). Export from `index.ts` and `browser.ts`.
- [x] T040 [US6] Add `ChatGptConnectionService.listForShop(tenantId)` (active first, plus ended in the last 30 days) and `disconnectByShop(tenantId, connectionId, userId)`.
- [x] T041 [US6] `backend/src/api/chatgptConnections.ts`:
  - `GET /api/chatgpt-connections` and `POST /api/chatgpt-connections/:id/disconnect` (with `Idempotency-Key` via the LIRA-401 helper `backend/src/api/idempotentMoneyRoutes.ts` pattern);
  - `authenticateJWT` then `requireRole(["admin"])`, actor taken from the JWT, envelope with HTTP 200;
  - mount it in `backend/src/server.ts`.
- [x] T042 [US6] Adapter:
  - `getChatGptConnections` and `disconnectChatGptConnection` in `frontend/src/api/backendApi.ts`, web route only, with types derived from the T039 schemas (rule 21);
  - expose them in `frontend/src/api/ElectronApiAdapter.ts`, which returns `{ connections: [] }` or `NOT_AVAILABLE` on desktop;
  - type them in `packages/ui/src/api/types.ts`.
- [x] T043 [P] [US6] Frontend test `frontend/src/features/settings/pages/Settings/__tests__/ChatGptConnectionsTab.test.tsx`, with a stable module-level `useApi` mock (rule 25):
  - lists connections with date, connecting admin and last used;
  - Disconnect asks for confirmation, then calls the adapter and refreshes;
  - the empty state reads "ChatGPT is not connected" with a short "how to connect" line;
  - staff do not see the tab.
  - Must fail first.
- [x] T044 [US6] `frontend/src/features/settings/pages/Settings/ChatGptConnectionsTab.tsx` with TanStack Query hooks, and register the `"chatgpt"` tab in `frontend/src/features/settings/pages/Settings/index.tsx`:
  - in the "people" group next to `"support-access"`, admin only;
  - in `WEB_ONLY_TABS`;
  - label and intro from new `settings.chatgpt.*` keys in `packages/ui/src/i18n/locales/{en,ar}/settings.json`.
- [x] T045 [US6] Ending on account change: when an admin is demoted or removed (`UserService` role-change and deactivate paths), call `ChatGptConnectionService.endForUser(tenantId, userId, "admin_removed")`. When a tenant is suspended or archived (`TenantService` status change), call `endForTenant(tenantId, "shop_inactive")`. This complements the per-call re-check in T014. Add a test for each path.

**Checkpoint (MVP):** US1 + US2 + US3 + US6 work end to end in MCP Inspector. A shop can connect, ask about sales and debts, and disconnect.

---

## Phase 7: US4, what I owe OMT, Whish and suppliers (P2)

**Goal:** `get_amounts_owed` matches the Suppliers page, including the direction.

**Independent test:** on the Cedar copy, each party's balance and direction equal the Suppliers page's figures.

- [x] T046 [US4] Investigate the sign convention: read `SupplierService.getSupplierBalances` and `getAccountBalances`, and how `frontend/src/features/suppliers/` labels positive and negative balances. Write one named mapping `supplierBalanceDirection(amount) → "shop_owes" | "owes_shop"` in `packages/core/src/constants/supplierBalanceDirection.ts`, with a comment citing the page code it mirrors (rule 14).
- [x] T047 [P] [US4] Core test `ChatGptToolService.owed.test.ts`:
  - OMT and Whish rolled up to their parent account;
  - suppliers listed with per-currency balances and direction equal to the page's rendering for the same fixture;
  - zero balances and archived $0 suppliers dropped;
  - read-only snapshot.
  - Must fail first.
- [x] T048 [US4] `ChatGptToolService.amountsOwed(locale)`, using the injected `SupplierService`.
- [x] T049 [US4] Tool `get_amounts_owed` in `backend/src/mcp/tools/owed.ts`.

---

## Phase 8: US7, the shop sees what ChatGPT asked (P2)

**Goal:** the last 100 calls appear in the Settings tab.

**Independent test:** make three tool calls, then the tab lists all three, newest first, with kind, subject and outcome.

- [x] T050 [P] [US7] Backend test, appended to `chatgptConnections.api.test.ts`:
  - `GET /api/chatgpt-connections/calls` returns at most 100, newest first, this shop only, including refused rows;
  - staff are refused.
  - Must fail first.
- [x] T051 [US7] Add `ChatGptConnectionService.listCalls(tenantId, limit ≤ 100)` and the route in `backend/src/api/chatgptConnections.ts`. Add `getChatGptCalls` to the adapter (backendApi, ElectronApiAdapter, ApiAdapter types), with its type derived from the schema.
- [x] T052 [US7] Add a "Recent questions" section to `ChatGptConnectionsTab.tsx`, with tool labels in the user's language, the subject (day or client name looked up for display), and the outcome as text plus an icon. Extend T043's test with these cases (done 2026-12-08: written first and seen failing, see PROGRESS).

---

## Phase 9: US5, what is running low (P3)

**Goal:** `list_low_stock` uses the same predicate as the desktop.

**Independent test:** set two Cedar products below `min_stock_level`, and only those appear.

- [x] T053 [P] [US5] Core test `ChatGptToolService.lowStock.test.ts`:
  - the items equal `InventoryService.getLowStockProducts()`, lowest quantity first, capped at 30 with `more_count`;
  - virtual and inactive products are excluded;
  - an empty result says nothing is low;
  - read-only snapshot.
  - Must fail first.
- [x] T054 [US5] `ChatGptToolService.lowStock(limit)`, and tool `list_low_stock` in `backend/src/mcp/tools/lowStock.ts`.

---

## Phase 10: US8, LiraTek passes OpenAI's review (P1, needs all tools)

**Goal:** everything OpenAI's submission asks for exists and works on the Test shop.

**Independent test:** someone new follows only the review material and gets every expected answer (quickstart §3).

- [x] T055 [US8] Privacy policy ChatGPT section in `landing/privacy.html`, plus the Arabic page or section linked from `landing/ar.html`. It covers:
  - what can be read;
  - that client names and amounts go to OpenAI only when the shop asks;
  - nothing can be changed;
  - the 90-day call record;
  - how to disconnect;
  - that disconnecting deletes the tokens.
  - Check the terms page `landing/terms.html` and add a support URL if none exists.
- [x] T056 [US8] Reviewer account on the Test shop: one dedicated admin user, password only, no codes. Document how to switch it off in `docs/OPERATIONS.md`. **The owner sets the password and types it into the OpenAI dashboard. Claude never stores it in the repo.**
- [ ] T057 [US8] Fill `specs/415-chatgpt-app/contracts/review-cases.md`:
  - the expected figures read from the Test shop's own pages after the sample data is fixed, never typed by hand;
  - the long description (states read-only POS reporting, no money transfers);
  - the short description (30 chars max, unverified limit);
  - the category;
  - the Arabic translations.
- [x] T058 [US8] Logo assets for the listing: square PNG from `frontend/public/icon-192.png` at 512×512 or larger, placed in `docs/marketing/chatgpt-listing/`.

---

## Phase 11: Polish and cross-cutting

- [x] T059 Web e2e `frontend/tests/e2e-web/lira-web-114-chatgpt.spec.ts` (next free number). The spec drives the OAuth pages in the browser against the web test server with `CHATGPT_APP_ENABLED=true`:
  - register a client with a chatgpt.com redirect URI;
  - sign in as admin and approve;
  - capture the `code` from the redirect without following it;
  - exchange it for a token;
  - call `tools/call get_sales_summary` and match by identity, never by position (rule 15);
  - open Settings, then the ChatGPT tab, then Disconnect;
  - the next `/mcp` call gets 401.
  - Save `frontend/public/whats-new/<next version>/chatgpt-connection.png` from the real Settings tab (1440×900).
- [x] T060 [P] Release note in `docs/release-notes/UNRELEASED.md`:
  - a bullet under "🌐 Web app", in shop-owner words, ending "(once LiraTek is listed in ChatGPT)" until approval;
  - a `### LiraTek in ChatGPT` Highlights card with the T059 screenshot.
  - Then run `node scripts/build-release-notes.cjs --check`.
- [x] T061 [P] Update `current_sprint.md` LIRA-415 with the build status, every test seen failing first or not, and deviations.
- [x] T062 Gates: `yarn lint`, `yarn typecheck`, `yarn check:tenant-scoping`, `yarn check:bind-arity`, `yarn check:schema-equivalence`, `yarn check:transport-parity`, `yarn check:i18n`, and the full core suite with `--maxWorkers=2`. Confirm the suite counts and elapsed time (rule 28).
- [x] T063 MCP Inspector run (quickstart §2) against the local Cedar copy. Record the 5 tool results next to the matching page figures in `specs/415-chatgpt-app/PROGRESS.md`.
- [x] T064 Owner handoff list in `PROGRESS.md`, all steps Claude cannot do:
  - approve the push and deploy;
  - set the `OPENAI_APPS_CHALLENGE` and `CHATGPT_APP_ENABLED` Fly secrets;
  - verify the OpenAI organization;
  - the Developer Mode test (quickstart §3);
  - record the demo video;
  - submit;
  - switch off the reviewer account after approval.

---

## Dependencies

- **Setup (T001–T003)** comes first. T001 decides SDK or fallback for T018.
- **Foundational (T004–T021)** blocks every story. Within it:
  - T008–T010 come before T013;
  - T011 and T013 come before T014;
  - T014 comes before T016;
  - T021 comes before T018.
- **US1 (T022–T031)** comes first among the stories. It is the only way to get a real token.
- **US2 (T032–T034)**, **US3 (T035–T037)**, **US4 (T046–T049)** and **US5 (T053–T054)** depend only on Foundational plus US1, and are independent of each other.
- **US6 (T038–T045)** depends on Foundational plus US1. **US7 (T050–T052)** depends on US6's tab.
- **US8 (T055–T058)** needs all four question tools (US2–US5) and US6.
- **Polish** comes last. T059 needs US1, US2 and US6.

```
Setup → Foundational → US1 ─┬─ US2 ─┐
                            ├─ US3 ─┤
                            ├─ US4 ─┼─ US8 → Polish
                            ├─ US5 ─┤
                            └─ US6 ─┴─ US7
```

## Parallel opportunities

- **Foundational guard tests:** T004, T005, T006, T007 and T020 at once. Then T011, T012 and T021 at once.
- **After US1, by file:**
  - US2 (`tools/sales.ts`, sales test), US3 (`tools/debtors.ts`, `maskPhone.ts`), US4 (`tools/owed.ts`, direction constant) and US5 (`tools/lowStock.ts`) touch separate files.
  - They share `ChatGptToolService.ts`. Either give each tool's assembly its own file (`services/chatgptTools/<tool>.ts`, re-exported from `ChatGptToolService.ts`) to run them in parallel, or run them one after another.
- **US6:** T038, T039 and T043 at once.
- **US8:** T055, T057 and T058 at once.

## Implementation strategy

1. **MVP:** Setup, Foundational, US1, US2, US3 and US6. A shop connects, asks about sales and debts, and disconnects. Prove it in MCP Inspector, then deploy behind `CHATGPT_APP_ENABLED=false` until the owner tests Developer Mode.
2. **Increment:** US4 and US5, then US7.
3. **Submission:** US8 plus the Polish phase, then the owner's steps (T064).

## Task count

Total 64:

| Phase | Tasks |
|---|---|
| Setup | 3 |
| Foundational | 18 |
| US1 | 10 |
| US2 | 3 |
| US3 | 3 |
| US6 | 8 |
| US4 | 4 |
| US7 | 3 |
| US5 | 2 |
| US8 | 4 |
| Polish | 6 |
