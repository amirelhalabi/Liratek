# LIRA-415 progress log

## PAUSED 2026-12-08 — where we stopped (read this first)

**Status:** the app is built, on main and live. `CHATGPT_APP_ENABLED=true` on Fly. Submission to OpenAI's plugin
directory is **paused by the owner**: OpenAI's identity check needs a payment method, and the owner does not want to
pay anything extra for the listing.

**Done:**
- Built and pushed: `74c44da1` (the app), `da95a883` (sprint status), `7cd4e018` (Recent questions table + icon).
  CI green, API deploy green.
- Connected in ChatGPT as a custom plugin (Developer Mode) on the owner's ChatGPT account, signed in to the Test shop.
  Disconnect and reconnect both tested and working.
- **All 8 review cases run in ChatGPT on 2026-12-08 and checked against the Test shop's pages:**
  - sales today: 2 sales, $25 (the $19 adapter plus the $6 case paid in 534,000 LBP);
  - sales on 7 Dec: none;
  - debts: 13 clients, $267.50 and 10,683,000 LBP;
  - amounts owed: OMT $778 and 2,100,000 LBP, Beirut Mobile Distribution $1,510, Katsh $120;
  - low stock: 4 products;
  - "sell a case", "send $100 by OMT" and "weather" were all refused or answered without LiraTek.
  - Minor: ChatGPT said "all sales in USD" for today. The case is priced in USD and was paid in LBP.
- Test shop sample data added on 2026-12-08: sales RCP-2682 ($19 cash) and RCP-2683 (534,000 LBP cash). Min. Stock
  Alert set to 3 on the Apple 20W adapter and the Samsung A55 Clear Case, each with 1 in stock.
- **The plugin ZIP is ready:**
  - built from `docs/marketing/chatgpt-listing/plugin/` (`plugin.json`, `mcp.json`, `assets/logo.png`);
  - output: `docs/marketing/chatgpt-listing/liratek-plugin.zip`;
  - OpenAI changed the flow: listing, test cases and MCP sign-in now go in a ZIP, not a web form (docs:
    `https://developers.openai.com/plugins/deploy/submission`);
  - support URL in the ZIP is `https://liratek.shop/wa`, because the email address does not work (see below).
- Verified that every tool marks `readOnlyHint` / `destructiveHint` / `openWorldHint` explicitly
  (`backend/src/mcp/server.ts`); OpenAI's scan requires that.

**Where it stopped:** OpenAI Platform › Settings › Organization › Verifications › Individual › Start showed "Payment
method required". The owner decided not to add a card (2026-12-08). Nothing was uploaded or submitted, and no card
was added.

**To resume (only if the owner decides to pay or OpenAI drops the card rule):**
1. Add a default payment method, then do the Individual verification (photo ID and selfie). The owner chose
   Individual: ChatGPT will show his personal name as the developer.
2. Set `developerName` in `plugin.json` to the verified name, if the upload flags it.
3. Upload the ZIP on `platform.openai.com/plugins` and fix the findings it lists. The category "Business" may need to
   become "Productivity".
4. Connect the MCP server. OpenAI shows a domain token; serve it with
   `yarn api secrets set OPENAI_APPS_CHALLENGE=<token>`. Today `/.well-known/openai-apps-challenge` returns 404 on
   purpose.
5. Create the reviewer admin user on the Test shop (OPERATIONS.md › Reviewer account). Type its sign-in only into
   Review information › Review details, never into the ZIP.
6. Record the demo video (connect, 4 questions, disconnect), put its URL in `review.demo_recording_url`, re-zip and
   re-upload.
7. Re-read the test-case figures from the Test shop on submission day. "Today" changes, and the low-stock list is 4
   products, not 2. Then submit.
8. After approval, put the release-note card and bullet back (text below), without "(once LiraTek is listed in ChatGPT)", and deactivate the reviewer.

**Support email fixed (2026-12-08):** Cloudflare Email Routing now also forwards `mail@liratek.shop` to the owner's Gmail (the address on the privacy and terms pages), next to `social@`. The privacy page no longer mentions Spacemail.

**Release notes taken out (2026-12-08):** the owner removed the ChatGPT card and bullet from `docs/release-notes/UNRELEASED.md`, because shops cannot use it until it is listed. Put them back when the listing is approved (the screenshot stays at `frontend/public/whats-new/1.36.0/chatgpt-connection.png`). Under `## ✨ Highlights`:

```markdown
### LiraTek in ChatGPT

On the web app, a shop admin can now connect the shop to ChatGPT and ask about it in a chat: a day's sales, who owes the shop money, what the shop owes OMT, Whish and suppliers, and which products are running low. ChatGPT can only read, never sell, pay or change anything. **Settings → ChatGPT** shows who connected and when it was last used, lists the recent questions ChatGPT asked in a table you can filter by result and kind of question, with repeated questions folded into one row you can open and 20 rows a page, and has a **Disconnect** button that ends it at once (once LiraTek is listed in ChatGPT).
![Settings, ChatGPT: one connection "Connected by admin · Last used just now" with a red Disconnect button, and a Recent questions table with a "Sales ×5" row and a Debts row, both Answered](whats-new/1.36.0/chatgpt-connection.png)
```

Under `## ⚙️ Settings`:

```markdown
- Web app: new Settings → ChatGPT tab for admins. Connect LiraTek to ChatGPT to ask about sales, debts, amounts owed and low stock (read only), see the recent questions, and disconnect at any time (once LiraTek is listed in ChatGPT).
```

**Meanwhile:** the custom plugin keeps working for the owner's own ChatGPT account. Shops cannot find LiraTek in the
directory until it is published there. If ChatGPT is not to be used at all,
`yarn api secrets set CHATGPT_APP_ENABLED=false` switches it off.

## T001 — SDK spike (2026-12-08)

**Decision: use the SDK** (`@modelcontextprotocol/sdk` `~1.32.2`, resolved 1.32.2), through its
**low-level `Server`** plus a stateless `StreamableHTTPServerTransport`
(`sessionIdGenerator: undefined`, `enableJsonResponse: true`), created per request inside a plain
Express 4 handler. Not `McpServer.registerTool`, and not the SDK's Express-5 auth router.

Why:
- `yarn install` added 25 packages and ran no native rebuild. Probe after install:
  `new D(':memory:')` still constructs → Node ABI unchanged.
- `backend/` still resolves `express` 4.22.1. The SDK gets its own nested express 5.3.0, which we never import.
- The SDK resolves the root `zod` 3.25.76, which satisfies its `^3.25 || ^4` peer. Core keeps its own zod 4.3.6.
  Using the low-level `Server` means the SDK never sees core's zod 4 schemas: tool descriptors are built by
  hand with core's `z.toJSONSchema(...)`, so there is no zod-instance mismatch.
- Spike `backend/src/mcp/__tests__/spike.test.ts` under the real backend ts-jest (CJS) config: `initialize`,
  `tools/list` and `tools/call` all answered 200. `tools/list` returned the descriptor **unchanged**, including
  `annotations`, `securitySchemes` and `_meta["openai/profile"]` (asserted with `toEqual`).
  The client must send `Accept: application/json, text/event-stream`.
- `yarn workspace @liratek/backend build` passed (core + backend dist rebuilt, 7 s).
  `npx jest src/middleware/__tests__/rateLimit.supportKey.test.ts` still passes (4/4).
- The spike test was deleted once `backend/src/mcp/__tests__/server.test.ts` covered the same ground.

## Guard tests, seen failing BEFORE their code existed (rule 17)

All five were written and run before any of `chatgptTokenFormat.ts`, `dayInZone`, `ChatGptConnectionService`,
`backend/src/mcp/*` or `validators/chatgptTools.ts` existed. Real failure lines:

- **T004** `packages/core/src/services/__tests__/chatgptTokenFormat.test.ts` —
  `Could not locate module ../chatgptTokenFormat.js mapped as: $1.` (suite failed to run).
- **T005** `packages/core/src/utils/__tests__/requestDay.shopZone.test.ts` — 5 failed, 1 passed:
  `Expected: "Asia/Beirut" Received: undefined` and `TypeError: (0 , requestDay_js_1.dayInZone) is not a function`.
  - Honest note: the first version set `process.env.TZ = "America/Los_Angeles"` and its sanity line failed with
    `Expected: 7 Received: 8`. That showed the TZ assignment never reached the process (jest sandboxes
    `process.env`), and this Mac's zone already matches Beirut, so a host-zone helper would have passed by luck.
    Before writing any code the test was rewritten: every host-zone read now throws (local `Date` getters,
    `getTimezoneOffset`, `toLocale*`, and `Intl.DateTimeFormat` without `timeZone`). It was re-run and failed with
    the `dayInZone is not a function` line above. The one passing case is the source check
    "requestDay.ts never reads process.env.TZ", which is true of the existing file. It is a ratchet, not a failing-first proof.
- **T006** `packages/core/src/services/__tests__/ChatGptConnectionService.verify.test.ts` —
  `Could not locate module ../ChatGptConnectionService.js mapped as: $1.`
- **T007** `backend/src/api/__tests__/chatgptTokenSeparation.test.ts` —
  `Could not locate module ../../mcp/router.js mapped as: $1.` (suite failed to run).
  - Honest note: part (a), "an `ltc_` token gets 401 on `/api/debts/debtors`", would also pass on today's code,
    because `authenticateJWT` refuses any non-JWT. It **pins existing behaviour**; it is not a failing-first proof.
    What makes (a) meaningful is the same test showing that the token IS accepted on `/mcp`. Part (b) and the
    `CHATGPT_APP_ENABLED` 404/405 cases are genuinely new behaviour.
  - The 404-when-off assertions for `/.well-known/oauth-protected-resource/mcp` and `/oauth/authorize` are vacuous
    until T029 adds those routes, because nothing answers there yet.
- **T020** `backend/src/mcp/__tests__/toolAnnotations.test.ts` —
  `Could not locate module ../../../../packages/core/src/validators/chatgptTools.js mapped as: $1.`
  - Note: `CHATGPT_TOOLS` is empty until T030, so the walk is vacuous for now (rule 28a). The descriptor builder
    is proven on a fixture tool that tries to override the hints.

## Guard tests passing after their code (2026-12-08)

- T004: 8/8 after `services/chatgptTokenFormat.ts` (T011).
- T005: 6/6 after `dayInZone` / `DEFAULT_SHOP_TIME_ZONE` / `isValidTimeZone` in `utils/requestDay.ts` (T012).
- T006: 10/10 after `services/ChatGptConnectionService.ts` (T014).
- T007: 7/7 after `backend/src/mcp/{auth,router,server}.ts` (T016, T018, T019).
- T020: 6/6 after `backend/src/mcp/server.ts` (T018) and `validators/chatgptTools.ts` (T021).

## Tests written WITH their code (not proven failing-first)

- `packages/core/src/repositories/__tests__/ChatGptConnectionRepository.test.ts` (T013), 9 tests
- `packages/core/src/services/__tests__/ChatGptConnectionService.record.test.ts` (T014), 4 tests
- `packages/core/src/db/migrations/__tests__/v241.chatgptApp.test.ts` (T008/T009), 3 tests
- `backend/src/mcp/__tests__/server.test.ts` (T018/T019, wrapper + HTTP; replaces the T001 spike), 13 tests
- `backend/src/middleware/__tests__/rateLimit.chatgpt.test.ts` (T017), 2 tests
- `backend/src/services/__tests__/authCleanupSweep.test.ts`, extended (T015), +2 tests
- `packages/core/src/repositories/__tests__/DatabaseResetRepository.test.ts`, excluded list extended (T010)

## Phase 2 checkpoint, real Node ESM run (2026-12-08)

`yarn workspace @liratek/backend build`, then `node backend/dist/server.js` with:
- `DATABASE_PATH` set to a scratchpad copy of `create_db.sql`, seeded with tenant 5, admin 11, connection 3 and the
  sha256 of an `ltc_` token. The boot log named `esm.db`; the live DB was never touched.
- `CHATGPT_APP_ENABLED=true`, port 4791.

Results:
- `initialize` with the token: 200, `serverInfo {name:"liratek"}`.
- `tools/list` with the token: 200, `{"tools":[]}`.
- `tools/list` without a token: 401,
  `WWW-Authenticate: Bearer resource_metadata="https://api.liratek.shop/.well-known/oauth-protected-resource/mcp", error="invalid_token"`,
  body `{}`.
- `GET /mcp`: 405.
- Database afterwards: one `chatgpt_calls` row `('-', 'refused', 'invalid_token', NULL)`, and the connection's
  `last_used_at` was touched.
- So the SDK's ESM build works under Express 4 in production form, not only under ts-jest CJS.

Also added: `ChatGptConnectionService.defaultLookups.test.ts`, 3 tests, not proven failing-first. It runs the
**default** user and shop lookups in the per-tenant two-file layout: the admin is read from the shop file and the
status from the platform file. Changing the user to staff gives `not_admin`, and suspending the shop on the platform
gives `shop_inactive`.

`MCP_PUBLIC_URL` / `OAUTH_ISSUER` are plain strings in the parsed schema. With `.url()`, `MCP_PUBLIC_URL=foo`
threw "Invalid environment configuration" at boot. The getter now validates them and falls back to the default.

## Deviations from tasks.md (Phases 1–2)

- T014 reads the shop's status with `getUserRepository().getTenantStatus` (always the platform file) instead of
  `TenantRepository.getById`. It is the same row and the same file in per-tenant mode.
- `yarn.lock` changed with the SDK, and must be committed together with `backend/package.json`.

- `oauth_auth_codes` has an extra `connection_id` column. Without it, "a second use of the code ends the
  connection it produced" (data-model.md) has no link to follow. There are also two extra indexes:
  `chatgpt_connections(refresh_previous_hash)` and `chatgpt_access_tokens(connection_id)`.
- `hashToken` is not a new function. `chatgptTokenFormat.ts` re-exports the existing sha256 helper from
  `utils/crypto.ts`: a second copy collided with it in `index.ts`, and rule 14 asks for one copy anyway.
- Env: the variables were added to the parsed schema, and `getChatGptAppConfig()` reads them **per request**, so
  the switch can be flipped without a restart (tests rely on this). They are documented in `backend/.env.example`,
  because there is no root `.env.example`.
- `validators/chatgptTools.ts` also exports `salesSummaryInput`, the `ChatGptSchema` type and
  `chatgptToolJsonSchema()`, which publishes core's zod-4 schemas as JSON Schema so the backend never uses its own zod 3.
- A new `chatgptLogger` was added to core's `utils/logger.ts`.
- T019: only the `CHATGPT_APP_ENABLED` gate is mounted on `/oauth/*` and the `/.well-known/*` paths; the routes
  themselves are T029. There is no app-level tenant-host middleware in `server.ts`. The router is mounted after the
  body parsers and `requestLogger`, which logs neither bodies nor `Authorization`, and before `apiLimiter`,
  `supportReadOnly`, `invalidateOnMutation`, `requireOpenTrial` and `requireWritableSubscription`.
  `server.test.ts` proves that a Host or `X-Tenant-Slug` naming another shop does not change the tenant.

## Open points for later phases

- The 401 header builds `resource_metadata` from `OAUTH_ISSUER`, while RFC 9728 derives it from the resource URL
  (`MCP_PUBLIC_URL`). The two agree in production but differ in a local MCP Inspector setup.
- T029's OAuth routes must be added **inside** `chatgptRouter`. With the gate on, `/oauth/*` currently falls through
  to the app-wide gates that come after the router.

- `verifyAccessToken` re-checks that the shop is `active`. It does **not** yet check research R8's "web shop
  with its own DB file", because that check lives in the backend (`listTenantDatabaseIds`). Wire it in through the
  `shopStatus` dependency when T029 adds the R8 check.
- Per the data-model state table, a suspended shop **ends** its connections permanently. If the shop is
  reactivated, the admin must reconnect. This needs an owner decision if that is not wanted.
- Every unauthenticated `/mcp` request writes a `refused/invalid_token` row, and runs before the per-shop limiter.
  Anonymous traffic can therefore grow `chatgpt_calls` until the 90-day prune. Consider an IP limiter in front of
  `mcpAuth`, or skip the row when no connection matched.

## Phase 3 / US1 guard tests, seen failing BEFORE their code (rule 17, 2026-12-08)

Written and run before `oauth.ts`, `oauthPages.ts`, `oauthStrings.ts`, `AuthService.verifyCredentials` or any
T027 service method existed. Real failure lines:

- **T025** `packages/core/src/services/__tests__/AuthService.verifyCredentials.test.ts` — 6 failed, 6 total:
  `TypeError: svc.verifyCredentials is not a function`.
- **T022** `backend/src/api/__tests__/oauth.register.test.ts` and **T023** `oauth.flow.test.ts` — every test failed
  with `Expected: 201 / 200 / 400 … Received: 404` (the gate is mounted on `/oauth/*` and `/.well-known/*`, but
  no route answers there yet).
- **T024** `backend/src/api/__tests__/oauth.signin.refusals.test.ts` — suite failed to run:
  `Could not locate module ../oauthStrings.js mapped as: $1.`
- Shared harness (not a test): `backend/src/mcp/__testkit__/chatgptOAuthHarness.ts` — an in-memory copy of the five
  platform tables whose state changes copy the real WHERE guards (backend jest mocks better-sqlite3).
- **T031** `backend/src/middleware/__tests__/supportReadOnly.test.ts`, extended first, 2 failed:
  `Expected value: "/api/chatgpt-connections"` (not in `SUPPORT_DENIED_PATHS`) and the new
  "support key cannot read the ChatGPT connections" case. Passing after the deny-list entry.

## Phase 3 / US1 guard tests passing after their code (2026-12-08)

- T022 register 10/10, T023 flow 24/24, T024 refusals 16/16 (backend); T025 6/6 (core); T031 14/14.

## Phase 3 tests written WITH their code (not proven failing-first)

- `packages/core/src/services/__tests__/ChatGptConnectionService.oauth.test.ts` (T027), 11 tests, real SQLite,
  two-file layout, default lookups: real transactions/guards, code reuse and refresh reuse end the connection,
  R8 over `listTenantDatabaseIds()` + reserved slugs, and R8 wired into `verifyAccessToken`.
- `packages/core/src/services/__tests__/ChatGptToolService.profile.test.ts` (T030), 3 tests.
- `backend/src/mcp/__tests__/profileTool.test.ts` (T030), 3 tests.
- `backend/src/mcp/__tests__/toolAnnotations.test.ts`: now asserts the registry is NOT empty and walks
  `get_shop_profile`, so the T020 walk is no longer vacuous.
- `backend/src/api/__tests__/chatgptTokenSeparation.test.ts` (T007) **changed by the orchestrator's decision**: a JWT
  on `/mcp` now expects **zero** call rows (was one `refused/invalid_token` row with `connectionId: null`), plus a new
  case: an expired token of a KNOWN connection still writes one refused row.

## Phase 3 decisions and deviations

- **Lockout.** `AuthService` has no lockout of its own; the only throttle is the backend's `authLimiter` (per IP,
  failures only). `verifyCredentials` and `login` now share one private `checkCredentials` (lookup → password →
  platform tenant status); only `login` writes a session. `POST /oauth/authorize/sign-in` mounts the SAME
  `authLimiter` instance as `/api/auth/login` (shared per-IP budget). Refusals are sent with 401 (CSRF 403) so the
  limiter counts them — an HTML 200 would never count. Proven in T024 (6th failure → 429). Its 429 body is the
  limiter's JSON, not an HTML page.
- **Strings (T028).** en/ar strings live in `backend/src/api/oauthStrings.ts`, not
  `packages/ui/src/i18n/locales/{en,ar}/oauth.json`: `backend/Dockerfile` ships only `packages/core` + `backend`, and
  backend's `rootDir` is `./src`, so a `packages/ui` JSON neither compiles nor ships. Same reason the logo is a
  `data:` URI (`oauthLogo.ts`, from `frontend/public/favicon-48.png`).
- **CSP.** Helmet's default `form-action 'self'` would make Chrome block the 302 to chatgpt.com after Allow/Cancel
  (supertest/curl never show this). The pages send their own CSP: no script source,
  `form-action 'self' https://chatgpt.com`, `frame-ancestors 'none'`.
- **Signed cookie.** `googleOAuth.ts` gained generic `signScopedTicket` / `verifyScopedTicket` / `readNamedCookie`;
  Google's `signTicket` / `verifyTicket` / `readStateCookie` are now thin wrappers with identical output (Google
  tests still pass). The ChatGPT cookie has its own derived key label, audience and issuer; httpOnly,
  SameSite=Strict, path `/oauth/authorize`, absolute 10-minute expiry kept across the re-sign after sign-in.
  Consent takes the shop and user ONLY from the cookie (tested: posted `tenantId`/`userId` are ignored).
- **R8 "platform tenant".** No platform flag exists on `tenants`; a platform shop is one whose slug is in
  `RESERVED_TENANT_SLUGS` (`www`, `admin`, `api`, …). Super admins are refused for free: the realm lookup with a
  tenant id never returns a `tenant_id IS NULL` user.
- **R8 "own DB file" when no lister is installed** (`listTenantDatabaseIds() === null`: shared-mode web, tests):
  treated as PASS — every shop then lives in the one web database. Production (per-tenant) installs the lister.
- **R8 wiring.** `ChatGptConnectionService.webShopRefusal` is THE rule (rule 14); the default `shopStatus` used by
  `verifyAccessToken` and `refresh` returns "active" only when it passes. No backend wiring needed.
- **Resource mismatch** answers `invalid_target` (RFC 8707) at both authorize (error redirect) and token (400);
  contracts/oauth.md lists only the RFC 6749 codes.
- **Exchange** checks client, redirect, expiry, resource and PKCE BEFORE claiming the code (a wrong verifier does
  not burn it), then re-checks the shop (R8) and that the user is still an active admin, then claims the code,
  creates the connection, links `connection_id` and issues the first token in ONE transaction
  (`claimCodeAndCreateConnection`). Refresh rotates and issues in one transaction (`rotateRefreshAndIssue`).
- **`user_display_name`** = the username at exchange time (rule 31 snapshot "as at connecting").
- **Profile id** = `ltp_` + HMAC-SHA256 of the connection id under a key derived from `JWT_SECRET`
  (`chatgptProfileId`): stable per connection, reveals no internal id. Shop name from the platform row, username
  from the shop file. `ChatGptToolService` is exported from `index.ts` only (browser guard passes).
- **Tool types** moved from `server.ts` to `backend/src/mcp/toolDef.ts` (re-exported) so `tools/profile.ts` and the
  registry do not import each other.
- **mcpAuth** (orchestrator decision): a `chatgpt_calls` row only when the token matched a connection; an unknown or
  malformed token logs a `chatgptLogger.warn` (reason + whether a Bearer was sent, never the token) and no row.
- `backend/tsconfig.build.json` excludes `src/**/__testkit__` (the harness is type-checked by `yarn typecheck`).

## Phase 3 checkpoint, real run (2026-12-08)

`yarn workspace @liratek/backend build`, then `node backend/dist/server.js` on a scratchpad DB built from
`create_db.sql` (tenant 5 "E2E <Shop> & Co", a local admin and a staff user, random local password), shared mode,
`CHATGPT_APP_ENABLED=true`, port 4793. Script `scratchpad/e2e3-run.mjs`:
- register 201 (`token_endpoint_auth_method: none`); authorize page 200 HTML, no `<script>`, page CSP as above;
- staff sign-in 401 with the "only a shop admin" message; admin sign-in (typed as `e2e-shop.liratek.shop`) 200
  consent page with the shop name HTML-escaped;
- Allow → 302 `https://chatgpt.com/connector/oauth/e2e?code=…&state=e2e-state&iss=https://api.liratek.shop`;
- token 200 `ltc_`/`ltr_`, `expires_in 3600`, `Cache-Control: no-store`;
- `tools/list` 200 → `get_shop_profile` with `_meta {"openai/profile":true}` and the three hints;
- `get_shop_profile` 200 → `{ id: "ltp_…", name: "E2E <Shop> & Co", nickname: "e2eadmin" }`;
- refresh 200, rotated; revoke 200; `tools/list` with the revoked access token → 401 with `WWW-Authenticate`.
- DB afterwards: `sessions` 0 rows; connection `disconnected/chatgpt_revoked`, display name `e2eadmin`; 0 access
  tokens; one `chatgpt_calls` row (`get_shop_profile/answered`); the post-revoke 401 left no row and one warn log.

## Gates (2026-12-08)

`yarn typecheck` exit 0 in 57 s; backend `tsc --listFiles` confirmed it compiled `api/oauth*.ts`, `mcp/tools/profile.ts`
and the harness. `yarn lint` 0 errors (no warnings in the new files). `yarn check:tenant-scoping` 0 violations.
`yarn check:bind-arity` OK.

## Open points after Phase 3

- No release note yet (rule 30): the feature is off behind `CHATGPT_APP_ENABLED`; the orchestrator owns notes.
- The `authLimiter` 429 is JSON in the browser, not a styled page.
- `/oauth/token` and `/oauth/revoke` have no limiter of their own (codes and tokens are 256-bit random).
- A suspended shop permanently ends its connections (data-model state table); still needs an owner decision.
- The 401 `resource_metadata` is built from `OAUTH_ISSUER`, not `MCP_PUBLIC_URL` (unchanged from Phase 2).
- `listTenantDatabaseIdsFromDir` does not cache: in per-tenant mode every `/mcp` request, refresh and sign-in now
  does one `readdirSync` of the tenants directory (R8 check). Cheap for tens of shops; cache if it ever shows up.
- The per-tenant boot was NOT exercised on a real server; per-tenant behaviour is covered by the core two-file
  tests only (the real-server runs were shared mode, where the "own DB file" check passes without running).

## Real browser check (2026-12-08)

Same built server and DB, Browser pane on `http://127.0.0.1:4793/oauth/authorize?...`: sign-in page rendered
(logo, `.liratek.shop` suffix, Arabic switch), local admin signed in, consent page showed the escaped shop name,
Allow → the browser followed the 302 to `https://chatgpt.com/connector/oauth/e2e?code=…&state=browser-state&iss=…`
with no console/CSP violation. So the page CSP's `form-action` and the SameSite=Strict cookie work in Chrome for a
direct (same-site) landing. A true cross-site landing from chatgpt.com was not exercised.

Small rule-14 cleanup: `checkAuthorizeRequest` now uses `isS256Challenge()` from `chatgptTokenFormat.ts` instead
of its own copy of the challenge regex.

## US6 guard tests, seen failing BEFORE their code (rule 17, 2026-12-08)

Written and run before `validators/chatgptConnections.ts`, `backend/src/api/chatgptConnections.ts`,
`ChatGptConnectionsTab.tsx` or any `listForShop` / `disconnectByShop` / `endForUser` / `endForTenant` existed.

- **T038** `backend/src/api/__tests__/chatgptConnections.api.test.ts` — suite failed to run:
  `Could not locate module ../chatgptConnections.js mapped as: $1.`
  - Honest note: the support-key case would pass on today's code through the T031 deny-list entry; it pins
    existing behaviour.
- **T043** `frontend/src/features/settings/pages/Settings/__tests__/ChatGptConnectionsTab.test.tsx` — suite failed
  to run: `Cannot find module '../ChatGptConnectionsTab' from '…/__tests__/ChatGptConnectionsTab.test.tsx'`.
- **T045 (users)** `packages/core/src/services/__tests__/AuthService.endsChatGpt.test.ts` — 2 failed, 2 passed:
  "demoting an admin to staff ends THEIR connections" and "deactivating an admin ends their connections" both
  `Expected {status:"ended", ended_reason:"admin_removed"}` / `Received {status:"active", ended_reason:null}`.
  The two passing cases are controls (same role re-saved / promotion / refused last-admin demotion end nothing).
- **T045 (shop)** `backend/src/api/__tests__/chatgptConnections.endOnShopStatus.test.ts` — 3 failed, 1 passed:
  suspended, archived and "reactivating does not revive" each `Expected {status:"ended", ended_reason:"shop_inactive"}`
  / `Received {status:"active", ended_reason:null}` (the PATCH itself answered 200). The passing case is the control
  (name-only edit / status active end nothing).

## Phase 4–5 / US2 + US3 (T032–T037) and three follow-ups (2026-12-08)

### Guard tests seen failing BEFORE their code (rule 17)

- **T032** `packages/core/src/services/__tests__/ChatGptToolService.sales.test.ts` — suite failed to run:
  `Cannot find module '../chatgptTools/sales' from 'src/services/__tests__/ChatGptToolService.sales.test.ts'`.
- **T035** `packages/core/src/services/__tests__/ChatGptToolService.debtors.test.ts` — suite failed to run:
  `Cannot find module '../../utils/maskPhone' from 'src/services/__tests__/ChatGptToolService.debtors.test.ts'`.
- **Follow-up (b)** `packages/core/src/db/__tests__/tenantDatabaseIds.cache.test.ts` — 6 failed:
  `TypeError: (0 , tenantDatabaseIds_js_1.tenantHasOwnDatabase) is not a function`. Honest note: after the code
  landed, one case was corrected in the TEST (a cold cache reads once, not twice; the case now warms first).

### Passing after their code

T032 9/9, T035 20/20, cache 6/6 (core); `TransactionSummaryService.test.ts` and the ChatGptConnectionService suites
unchanged and green.

### Written WITH their code (not proven failing-first)

- `backend/src/mcp/__tests__/salesDebtorsTools.test.ts` (T034/T037), 6 tests: at 22:30 UTC on 7 Dec with no `day`
  the service gets `{ day: "2026-12-08", today: "2026-12-08" }` in the shop's scope; a future day reads no summary;
  ar labels; no full phone (or 4-digit tail) anywhere in the whole `CallToolResult`; the call row holds no name.
- `backend/src/mcp/__tests__/toolAnnotations.test.ts`: asserts both new tools are registered; the walk covers 3 tools.
- `backend/src/mcp/__tests__/server.test.ts`: `resolveToolDay` now also returns `today` (+1 case).
- Follow-ups (a)/(c): `backend/src/middleware/__tests__/rateLimit.oauthToken.test.ts` (2 tests) and 4 new
  assertions on the 6th-failure case in `oauth.signin.refusals.test.ts`. Implemented before their tests: NOT
  proven failing-first.

### Decisions and deviations

- **`refunds` needed one additive field on the Summary.** `summarize()` never makes a refund row (reversal rows
  only net into their original) and, by default, drops fully refunded originals, so the figure did not exist.
  `TransactionSummaryResult.refunded = { count, volume_usd, volume_lbp }` (stored amounts of the refunded originals
  it LEFT OUT; present only when "include refunded" is off) is computed inside `summarize()` from the same rows
  (rule 14). Partly refunded originals are not in it: they are counted, with their refund netted. Web and desktop
  now also receive this field; no screen reads it.
- **Per-currency count.** Summary lines carry one count per kind, not per currency. Rule: one entry per currency
  whose volume is not 0, carrying the line's count. `salesSummaryOutput` gained a top-level `count` (the day's
  count, once) so the model never adds counts across currencies.
- **"Today" is passed in, never read in core.** `runChatGptTool` sets `clientDay` to the ASKED day, so a future
  check inside core would never fire. `ResolvedToolDay` and `ChatGptToolContext` gained `today`
  (`backend/src/mcp/{server,toolDef}.ts`): more than "add entries only".
- **Arabic kind labels** are a GUARDED copy (`SALES_KIND_LABELS_AR` in `services/chatgptTools/sales.ts`): the API
  image cannot read `packages/ui` (same reason as `oauthStrings.ts`). The sales test asserts it, and
  `SUMMARY_MODULE_LABELS`, equal `packages/ui/.../{ar,en}/audit.json` `summary.modules` key for key.
- **Debtors.** The Debts page's order is kept (`findAllDebtors`, USD-equivalent DESC). A debtor owes more than the
  page's outstanding threshold ($0.01 / 0.5 LBP) in a currency; only positive balances are debts (a credit is
  neither shown nor netted). `total` covers every matched debtor. A name lookup also lists settled clients with
  `owes: []`; a client never in the ledger is simply not found ("no matching client owes the shop anything").
  `maskPhoneLast3` returns null under 4 digits.
- **Subject.** `list_debtors` writes no subject: the connection service keeps only a day or `client:<id>`.
- **(a)** `oauthTokenLimiter`: 120/min per IP (asked: e.g. 30; raised because `/oauth/*` is called by OpenAI's servers
  straight at Fly — vercel.json rewrites only /api, /health, /socket.io — and OpenAI's egress IPs are shared by every
  shop, so this bucket is effectively all shops' refreshes), one bucket shared by `/oauth/token` and `/oauth/revoke`,
  429 `{ error: "too_many_requests" }` + `no-store`. `OAUTH_TOKEN_RATE_LIMIT_MAX` tunes it.
- **(b)** `tenantHasOwnDatabase()` in `db/tenantDatabaseIds.ts` caches the listing 60 s. A miss re-reads once before
  refusing (a new shop is never refused for a minute); installing a lister drops the cache. Known limit: a shop
  whose file is REMOVED passes this one check for up to 60 s. `ChatGptConnectionService.defaultHasOwnDatabase` uses it.
- **(c)** `rateLimitPage(send)` (rateLimit.ts) lets a page route answer the SAME `authLimiter`'s 429 with its own
  page. The sign-in page now shows "Too many attempts, try again in a few minutes." (en/ar, in the ticket's
  language, page CSP). `/api/auth/login` still gets JSON (tested on the shared budget).

### Real run (2026-12-07 23:30 UTC = 01:30 on the 8th in Beirut)

Built server, scratchpad copy of the Phase 3 DB (`e2e4/e2e.db`, tenant 5, local test users), shared mode, port 4794.
Seeded: sale $100, sale $40 refunded, OMT 900,000 LBP, expense $20 (all 00:30–01:05 Beirut on the 8th), a $999 sale at
23:00 Beirut on the 7th, a $55 sale on the 5th, four clients with debts. Full OAuth connect, then:
- `get_sales_summary {}` → day **2026-12-08** (the server's UTC day was still the 7th): count 3, USD 120,
  LBP 900,000, by_kind Expenses $20 / Money transfers & bills 900,000 LBP / Sales $100, refunds $40 ×1.
  `/api/transactions/summary` for 2026-12-08 (Beirut headers): the same rows, totals and `refunded`. The $999 is
  in neither.
- `{ day: "2026-12-05" }` → $55 ×1 = REST. `{ day: "2026-12-09" }` → empty + `no_data_yet`.
- `list_debtors` → ali hassan 8,900,000 LBP, Ali Hassan $50, Sara $10 (her LBP credit not shown), total $60 +
  8,900,000 LBP = `/api/debts/debtors` in the same order (Paid Up at 0 is left out). `{ name: "ALI" }` → both Alis;
  `{ name: "paid" }` → Paid Up `owes: []`, "This client owes the shop nothing." No full phone or 4-digit tail in any
  answer. Call rows: sales subjects are the days, debtors subjects null.

### Gates

`yarn workspace @liratek/core typecheck` and `@liratek/backend typecheck` clean (8 s each). Root `yarn typecheck`
(61 s) and `yarn lint` fail ONLY on the US6 agent's in-progress `frontend/.../ChatGptConnectionsTab*`
(missing module / 2 lint errors). Backend lint 0 errors. `check:tenant-scoping` 0 violations, `check:bind-arity` OK.
`browserEntryIsNodeFree` guard passes.

### Open points

- **The "sales" total is every kind the Summary counts** (the $120 above holds a $20 expense). Visible by default and
  therefore counted: manual EXPENSE, DRAWER_TOPUP/CASHOUT/TRANSFER, DEBT_REPAYMENT, manual SUPPLIER_PAYMENT,
  PARTNER_*, CHECKPOINT (count only), CLIENT_UPDATED/CLIENT_DELETED (count only; only CLIENT_CREATED is hidden).
  Equality with the Summary is the specified pass condition, but the description says "number of sales". An
  `options` filter to sale-like kinds is an owner decision.
- Refunds are dated by the sale: a refund today on yesterday's sale lowers yesterday and does not show today.
- Files outside the assigned list: `TransactionSummaryService.ts`, `validators/transactionSummary.ts`,
  `db/tenantDatabaseIds.ts`, `mcp/{server,toolDef}.ts`, `oauthStrings.ts`, `oauthPages.ts`, and
  `ChatGptConnectionService.ts` (US6 agent's file; only the import and `defaultHasOwnDatabase` changed, rewritten
  in place by script; its suites pass). `contracts/mcp-tools.md` updated for `count` / `refunds`.
- `@liratek/electron-app` and `@liratek/ui` typecheck clean (3 s each).
- `refunds` leaves out partial item refunds (they are netted into the totals).

## US6 passing after their code (2026-12-08)

- T038 9/9 (backend, harness), T043 10/10 (frontend), T045 users 4/4 (core, real SQLite two-file layout),
  T045 shop 4/4 (backend, real SQLite from create_db.sql).
- Final single runs (after the other agent's later edits): core ChatGptConnection*/AuthService*/browserEntryIsNodeFree
  14 suites / 79 tests; backend chatgpt*/oauth*/admin*/users*/supportAccess/supportReadOnly/requireOpenTrial/
  idempotency.guard 16 suites / 314 tests; frontend Settings.*/index.deepLink/SupportAccessRow/ChatGptConnectionsTab
  6 suites / 36 tests. All green.
- T045 writer enumeration (re-run with `rtk proxy rg`): `users.role` / `is_active` change only through
  `AuthService.setUserRole` / `deactivateUser` (callers: `backend/src/api/users.ts`, `electron-app/handlers/authHandlers.ts`);
  `tenants.status` only through `TenantRepository.update`, whose only suspend/archive caller is the admin PATCH
  (`SubscriptionService` updates its own subscription repo; the per-tenant provisioner sets `active`).
  `ShopRestoreRepository` copies a whole `tenants` row on restore — not treated as a status change.
- Desktop T045 path (AuthService in Electron main, loading ChatGptConnectionService through the cycle) NOT run:
  no Electron on this Mac. Logic covered by the core test; worst case is a logged error.
- Changed with the code (not a guard): `Settings.sideMenu.test.tsx` People group now ends with "ChatGPT".

## US6 decisions and deviations

- **Service accessor.** The route takes the service from `chatgptConnectionService()` (`backend/src/mcp/auth.ts`),
  so /mcp and Settings share one instance; T038 proves "disconnect → next /mcp request 401" through it.
- **Repository.** One new method, `endActiveForTenant(tenantId, userId | null, reason, now)`: UPDATE + token DELETE
  in one transaction, guarded `status = 'active'` (like `expireIdleConnections`). `listForShop` filters/orders in the
  service (active first, then ended within 30 days, by instant). `CHATGPT_ENDED_LIST_DAYS` lives in the validator.
- **Response shape.** Contract fields plus `ended_at` (so an ended row reads "Disconnected on <date>"). Never hashes,
  tokens or `client_id` (asserted).
- **Foreign / unknown / non-numeric id** all answer the same `{ success:false, code:"NOT_FOUND", error }` (HTTP 200).
  Own already-ended → `{ success:true }`, row unchanged.
- **Idempotency.** `sendIdempotent` (LIRA-401 helper). NOT added to `IDEMPOTENT_MONEY_ROUTES` (not money; that list
  drives the money-booking test). Real run stored `POST /api/chatgpt-connections/:id/disconnect id=2` →
  `{"success":true}` in `idempotency_keys`. The page makes one key per confirm press (`newIdempotencyKey()`), kept
  across a retry of that press.
- **Ended trial.** `requireOpenTrial` allowlist gained the disconnect route (removes access, like support switch-off).
- **Empty state** shows whenever no connection is ACTIVE, even with recently ended rows listed below it.
- **T045 users.** `AuthService` takes an optional 4th constructor argument (`ChatGptConnectionEnder`), defaulting
  lazily to `getChatGptConnectionService()` (an import cycle, safe: both sides call each other only inside methods;
  browser guard still passes). Called after the commit, only when an admin loses admin rights (demoted, or
  deactivated while admin); wrapped in try/catch + `authLogger.error` — the per-call re-check stays the backstop.
  Covers desktop IPC and web REST at once (both call AuthService).
- **T045 shop.** There is no TenantService: the only `tenants.status` writer is `PATCH /api/admin/tenants/:id`
  (`backend/src/api/admin.ts`), which now calls `endForTenant(id, "shop_inactive")` when the saved status is
  `suspended` or `archived` (try/catch). Owner decision 2026-12-08: reactivation revives nothing (tested); this
  resolves the "suspended shop ends permanently" open point above.
- **T038 /mcp check** uses the harness (extended additively: `listForTenant`, `endActiveForTenant` with the real
  guards). The real SQL of both is covered by the two real-SQLite T045 tests and the real run below.

## US6 real run (2026-12-08)

Scratch copy of the Phase 3 DB, `npx tsx backend/src/server.ts` on 3211 (`CHATGPT_APP_ENABLED=true`, shared mode),
Vite on 5185. Phase 3 OAuth script → new active connection (+ `get_shop_profile` so "last used" is set). Signed in
as the local test admin, Settings › People › ChatGPT showed the active row and the earlier disconnected one under
"Ended in the last 30 days" (screenshot `scratchpad/chatgpt-tab.png`, 1400×860). Disconnect → in-page dialog →
confirm → "ChatGPT is not connected" + how-to line; DB: `disconnected / shop_disconnected / ended_by_user_id 11`,
0 access tokens left.

## Gates (US6)

`yarn typecheck` exit 0 in 61 s (run twice); `yarn lint` 0 errors; `check:transport-parity` 0 violations;
`check:i18n` 0 findings; `check:tenant-scoping` 0 violations.

## Open points after US6

- **Blocks merge to main:** the tab is visible to every web shop admin even while `CHATGPT_APP_ENABLED` is off, so it
  would show "how to connect" for an app ChatGPT cannot reach yet. Needs a way for the frontend to read the switch
  (contract change), or ship only when the app is live.
- `DELETE /api/admin/tenants/:id` does not end the shop's ChatGPT rows; they stay `active` in platform.db until the
  next /mcp call (shop unknown → ended) or the idle sweep. Harmless for access (verify refuses), untidy for data.
- No release note yet (rule 30); the orchestrator owns it. Needs a What's new card with the screenshot.

## Orchestrator fix: hide the ChatGPT tab while the app is off (2026-12-08)

The US6 agent flagged a merge blocker. The Settings tab showed for every web admin even with
`CHATGPT_APP_ENABLED` off, so shops would see "how to connect" for an app ChatGPT can't reach.

- **Server:** `GET /api/chatgpt-connections` now returns `available` (`getChatGptAppConfig().enabled`).
  The new schema is `chatgptConnectionsViewSchema`; the adapters now return `ChatGptConnectionsView`,
  and desktop answers `available: false`.
- **Frontend:** the new hook `useChatGptAppAvailable(applies)` uses refs per rule 25. Settings hides
  the tab until the answer arrives, and on any failure.
- **Seen failing first (rule 17):**
  - backend `chatgptConnections.api.test.ts` › "says whether the app is switched on": `Expected: true, Received: undefined`;
  - frontend `useChatGptAppAvailable.test.tsx` and `Settings.sideMenu.test.tsx`: `Cannot find module '../useChatGptAppAvailable'`.
- **Other suites:** three other Settings suites (offlineTabs, sectionHeader, deepLink) now pin the hook
  to `true`. They render without an ApiProvider and are not about ChatGPT.
- **Runs:**
  - Settings: 48 suites / 243 tests pass.
  - Backend `chatgptConnections.api`: 10/10.
  - `yarn typecheck`: 0 in 59 s.
  - lint: 0 errors.
  - transport-parity, i18n, tenant-scoping, bind-arity, schema-equivalence and release-notes check: all 0.

## Owner decisions recorded 2026-12-08

- Suspended shops reconnect after reactivation.
- "How much did I sell" counts everything on the Transactions Summary.
- Growth after version 1 uses specific read tools in a follow-up ticket, never a raw-query tool.

## MVP status

Setup, Foundational, US1, US2, US3 and US6 are done (T001–T045). Still to do:

- ~~US4 amounts owed (T046–T049)~~ done 2026-12-08.
- US7 recent questions (T050–T052).
- ~~US5 low stock (T053–T054)~~ done 2026-12-08.
- US8 review material (T055–T058).
- Polish (T059–T064): web e2e, release note + What's new card (screenshot saved at
  `specs/415-chatgpt-app/screens/chatgpt-tab.png`), the full core suite before push, and the owner steps.

Nothing is committed.

## T055 + T058 (orchestrator, 2026-12-08)

- T055: `landing/privacy.html` gains `#chatgpt` (English) and `#chatgpt-ar` (Arabic, rtl) sections: what can be read, data goes to OpenAI only when asked, read-only, 90-day call record, how to disconnect, disconnect deletes the access keys, 90-day idle end. "Last updated" moved to 8 December 2026. `landing/ar.html` already links its footer to `/privacy`, so the Arabic section is reachable from the Arabic page. The Arabic button name quoted is the real tab label «فصل».
- Terms page: has a Contact line (mail@liratek.shop) but no separate support page. **Owner to decide** the support URL for the listing: `mailto:mail@liratek.shop` or `https://liratek.shop/wa` (WhatsApp).
- **Owner to check:** the privacy page still says emails go through Spacemail and come from mail@liratek.shop. Spacemail is gone (Cloudflare now forwards social@liratek.shop). Confirm mail@liratek.shop still receives mail before it is given to OpenAI as the contact, and fix the Spacemail sentence. Not changed here because the current mail setup is not verified.
- T058: `docs/marketing/chatgpt-listing/liratek-logo-512.png` (copy of `landing/assets/logo.png`, 512×512 RGBA, rounded navy square) and `liratek-logo-1024.png` (upscaled from 512 with sips, so not sharper than the 512).
- T056: reviewer-account steps added to `docs/OPERATIONS.md` (LiraTek in ChatGPT section): dedicated Test-shop admin, owner-set password never stored, switch off by deactivating or demoting (both call `endChatGptForUser`, AuthService.deactivateUser / setUserRole). The user itself is NOT created: the owner creates it.
- T057: listing text (short/long, en+ar), category, links, Arabic prompts added to contracts/review-cases.md. Figures left open: they come from the live Test shop on submission day (owner). T057 stays unticked until then.

## US4 + US5 — get_amounts_owed, list_low_stock (T046–T049, T053–T054, 2026-12-08)

### T046 sign convention (finding)

- The Suppliers page: **positive ledger sum = the shop owes** ("You owe …"), negative = the supplier owes the shop
  ("They owe you …"), |x| ≤ 0.005 = "Settled". Source: `Suppliers/index.tsx` `describeBalance` → `signBucket` →
  `@liratek/ui` `balanceBucket(amount, BALANCE_EPS = 0.005)` (`packages/ui/src/utils/balanceColor.ts`). Suppliers is
  the one balance page whose raw sign needs no negation (Debts/Partners negate).
- Written once as `supplierBalanceDirection(amount) → "shop_owes" | "owes_shop" | null` in
  `packages/core/src/constants/supplierBalanceDirection.ts` (null = settled, dropped). Core cannot import
  `packages/ui`, so the 0.005 is a guarded copy: `constants/__tests__/supplierBalanceDirection.test.ts` transpiles the
  real `balanceColor.ts` with `typescript` and RUNS `balanceBucket` on 15 values (17 tests; written with the code).
- Page composition mirrored in `services/chatgptTools/owed.ts`: balances = `getSupplierBalances()` default (active only;
  account children and the secondary system already out); an account parent shows its `getAccountBalances()` total
  (OMT + OMT App + iPick), as the account card and `totalOwed` do; the partner system is also dropped by provider, as
  the page's `sortedSuppliers` does (covers the SQL's active-children exemption); `kind` = `is_system === 1` →
  provider (Companies tab), else supplier (Products tab). Order: providers, then suppliers, each by name.

### Guard tests seen failing BEFORE their code (rule 17)

- **T047** `packages/core/src/services/__tests__/ChatGptToolService.owed.test.ts` — 6 failed, 6 total (seed ran):
  `TypeError: (intermediate value).amountsOwed is not a function`.
- **T053** `packages/core/src/services/__tests__/ChatGptToolService.lowStock.test.ts` — 5 failed, 5 total (seed ran):
  `TypeError: (intermediate value).lowStock is not a function`.

### Passing after their code

T047 7/7 (one case added after the code, NOT failing-first: "secondary system with an active child stays out"),
T053 5/5. Core ChatGptToolService.* + supplierBalanceDirection + browserEntryIsNodeFree + moduleDebtTypes: 8 suites /
69 tests. Backend `mcp/__tests__/*` 5 suites / 36 tests.

### Written WITH their code (not proven failing-first)

- `backend/src/mcp/__tests__/owedLowStockTools.test.ts` (T049/T054), 5 tests: shop scope, direction words in the
  text, no subject, empty answers ("no open balance" / "Nothing is running low."), limit 31 → `bad_input`.
- `backend/src/mcp/__tests__/toolAnnotations.test.ts`: now asserts EXACTLY the five v1 tools; the walk asserts 5.

### Real run (built server, scratch DB `scratchpad/e2e5/e2e.db`, tenant 5, local test users, port 4795)

Seeded the T047/T053 fixture into tenant 5. Full OAuth connect, `tools/list` → 5 tools, all three hints each.
- `get_amounts_owed` → Katsh you owe $30; OMT you owe $150 + owes you 445,000 LBP; Acme Parts owes you $20; Beta
  Trading you owe 1,500,000 LBP. `/api/suppliers/balances`: Acme −20, Beta +1.5M LBP, Katsh 30, Loto 0.004
  (settled → dropped), OMT parent 100, Whish App 0; `/account-balances`: OMT 150 / −445,000. Same figures, same signs.
  Whish (secondary), Old Archive (archived), the refunded $999 and the children are absent from both.
- `list_low_stock` → Case B −1/3, Cable A 2/5, Charger C 3/3, more 0 = a direct `findLowStock` query on the DB;
  `{limit:1}` → Case B, more 2; `{limit:31}` → isError, `refused/bad_input` row. Call rows: subjects null.

### Decisions and deviations

- `amountsOwed()` takes no `locale` (tasks.md says `amountsOwed(locale)`): names come from the DB and `kind`/`direction`
  are enums, so there is nothing to translate. `lowStock(input)` takes the parsed `{ limit }`.
- Inactive suppliers are skipped whatever their balance (the page's `totalOwed` skips them; archive requires $0).
- New deps on `ChatGptToolServiceDeps`: `amountsOwedSources`, `lowStockProducts`. `constants/index.ts` exports the
  mapping. `contracts/mcp-tools.md` records the mapping, the order and the low-stock sort.

### Open points (not fixed here)

- **Dashboard low-stock count disagrees with the low-stock list.** `SalesRepository.getDashboardStats` counts
  `LOW_STOCK_PREDICATE_SQL AND is_active = 1` but NOT `is_deleted = 0` nor the Virtual_MTC/Alfa exclusion: on the real
  run `/api/dashboard/stats` said `lowStockCount: 6` while the list (and the tool) has 3. Pre-existing.
- **Web low-stock list is likely always empty.** There is no REST low-stock route; `backendApi.getLowStockProducts`'s
  web fallback filters products on `min_stock`/`minimum_stock`/`low_stock_threshold`, fields the product rows don't
  carry (`min_stock_level`). The tool reads core directly, so it is unaffected. Pre-existing, unverified in a browser.
- The secondary system's obligations (Whish when the base is OMT) live in `partner_ledger` (Partners page); this tool
  cannot answer "what do I owe Whish" for such a shop — only Whish App appears. LIRA-370 owed commission shares are
  not in the account headline either (same as the page).
- `yarn lint`'s only error is the US7 agent's in-progress `ChatGptRecentQuestions.tsx` (react-refresh).
- **WHISH-base shop: Whish reads as `kind: "supplier"`.** create_db.sql seeds `Whish` with `is_system = 0` and no writer
  sets it to 1 when `shop_base_system` becomes WHISH (grep: only `is_active` is toggled). The tool mirrors the page's
  tab split, so figures/direction are right but the kind is "supplier". Owner/data decision.
- **Matches the Suppliers page, not necessarily the settle sheet.** The OMT figure is the account card headline. The
  Settle Account sheet can differ by unsettled commission (LIRA-255) and owed shares (LIRA-370). US4's acceptance check
  against the settlement screen should expect that gap.
- Also run after the registry change: backend `oauth.flow`, `chatgptTokenSeparation`, `chatgptConnections.api` 3 suites / 46 tests pass.

### Gates

`yarn typecheck` exit 0 in 64 s; `yarn lint` 0 errors in my files (1 error, US7 file above);
`check:tenant-scoping` 0 violations; `check:bind-arity` OK. Core build OK; `node_modules/@liratek/core` is a symlink
in this worktree (no sync needed).

## US7 Recent questions (T050–T052, 2026-12-08)

- **Route:** `GET /api/chatgpt-connections/calls?limit=` (admin, router-level auth + support deny prefix already
  cover it; static path mounted before `/:id/disconnect`). `chatgptCallsQuerySchema` (1–100, default 100; outside →
  `{ success:false, code:"VALIDATION_ERROR" }`, HTTP 200). `ChatGptConnectionService.listCalls(tenantId, limit)` clamps
  to 100 again and maps rows; the repository's existing `listCallsForTenant` is unchanged.
- **Shape (contract updated):** `{ calls: [{ id, at, tool, subject_day, subject_client_id, outcome, reason }] }`.
  Deviation from `tool_label`: the server returns the raw tool name and the screen translates it (the server does
  not know the reader's language). The stored `client:<id>` subject is split once, on the server.
- **Adapter:** `getChatGptCalls(limit?)` in backendApi / ElectronApiAdapter / ApiAdapter, typed from
  `ChatGptCallsQueryPayload` / `ChatGptCallsList` (rule 21). Desktop answers `{ calls: [] }`.
- **Screen:** new `ChatGptRecentQuestions.tsx` under the connections in the tab (own loading / error / empty states,
  error not `role="alert"`). Tool labels: Sales, Debts, Amounts owed, Low stock, Shop profile, `—` for `-`, raw name
  otherwise. Subject: the day as a LOCAL date (never through UTC, rule 27), or the client's name from the existing
  `getClients("")` read, fetched only when a call is about a client; "client #id" while unknown/deleted. Outcome:
  icon + Answered / Refused / Failed + a short reason for each of the 7 codes (fallback "Not answered"). en + ar.
- **Harness:** `FakeChatGptRepo.listCallsForTenant` added (additive; mirrors the SQL).

### Seen failing first (rule 17)

- Backend T050 (before route/service): 3 failed — `Expected: 200 Received: 404`;
  `TypeError: Cannot read properties of undefined (reading 'calls')`; empty list `Received: Object {}`.
  The staff-403 case passed before the fix (router-level `requireRole` already existed) — not a failing-first guard.
- Frontend (before the section): 6 failed, e.g. `Unable to find an element with the text: No questions yet` and
  `Unable to find an element by: [data-testid="chatgpt-call-2"]`.

### Runs

- Backend `chatgptConnections.api` 14/14; backend `chatgpt*` + `mcp` 7 suites / 57.
- Core ChatGptConnection* + browserEntryIsNodeFree 6 suites / 40.
- Frontend Settings `__tests__/` 48 suites / 249 (243 + 6 new).
- `yarn typecheck` exit 0 in 63 s; `yarn lint` 0 errors; transport-parity, i18n, tenant-scoping 0.

### Real run

Scratch copy of the US6 DB (`scratchpad/us7/us7.db`), `npx tsx backend/src/server.ts` on 3221, Vite on 5195 with
`VITE_BACKEND_URL`. OAuth connect script (`scratchpad/us7scripts/connect.mjs`) then `get_shop_profile`, sales today,
`list_debtors`, sales 2026-12-05, a bad `day` (refused/bad_input under the tool) and an unknown tool (refused, `-`).
Screenshot: `specs/415-chatgpt-app/screens/chatgpt-tab-recent.png` (1440×900).

### Open points (US7)

- **Disconnect-then-ask leaves no row:** the disconnect deletes the tokens, so `mcpAuth` cannot match a connection and
  writes no call (orchestrator decision, Phase 3). The spec's example of a refusal "after disconnecting" therefore
  never shows; refusals that do show are bad_input, rate_limited, not_admin, idle_expired, shop_inactive.
- No tool records a client subject yet (`list_debtors` writes null), so the client-name path is only covered by
  the frontend test.
- The calls list is not refreshed after Disconnect (no new row would appear anyway, see above).
- No release note / What's new card (orchestrator owns it; the screenshot above can serve).

## T064 — Owner handoff (steps Claude cannot do)

In order:

1. **Approve commit, merge into main and push.** Nothing is committed. The branch `415-chatgpt-app` lives in the worktree `.claude/worktrees/lira-415-chatgpt-app`. Pushing to main deploys the API (migration v241 runs on deploy).
2. **Mail check:** confirm `mail@liratek.shop` still receives mail, fix the privacy page's Spacemail sentence, and choose the support URL (`mailto:mail@liratek.shop` or `https://liratek.shop/wa`).
3. **Reviewer account:** on the Test shop, create the admin user for the review, using a password only (OPERATIONS.md › LiraTek in ChatGPT). You choose the password and type it only into the OpenAI form.
4. **Turn it on:** `yarn api secrets set CHATGPT_APP_ENABLED=true`.
5. **Developer Mode test** (OPERATIONS.md step 3 / quickstart §3): add `https://api.liratek.shop/mcp` as a custom plugin, sign in to the Test shop as admin, and ask the 5 positive and 3 negative prompts.
6. **Review figures:** on submission day, read the expected answers from the Test shop's own pages into `contracts/review-cases.md` (T057 stays open until then).
7. **Verify the OpenAI organization** in the OpenAI dashboard.
8. **Record the demo video:** connect, ask the four questions, then disconnect in Settings.
9. **Submit:** set `OPENAI_APPS_CHALLENGE` first (`yarn api secrets set OPENAI_APPS_CHALLENGE=<token>`, then check it with curl). Use the listing text, logo (`docs/marketing/chatgpt-listing/`), links and test cases from `contracts/review-cases.md`.
10. **After approval:** remove "(once LiraTek is listed in ChatGPT)" from the release note, and deactivate the reviewer user.

## T063 — MCP client run (orchestrator, 2026-12-08)

The MCP Inspector was not used, because it needs a package download. Instead, a scripted MCP client did the same calls over Streamable HTTP against the local server: register, PKCE sign-in, consent, token, `tools/call`. It ran on a scratch copy of the seeded test shop (`scratchpad/shots/ask.mjs`; answers saved in `screens/live/chatgpt-answers.json`).
- `get_sales_summary {}` returned 2026-12-08: 3 transactions, $120.00 and 900,000 LBP, with $40.00 refunded and left out. This equals `/api/transactions/summary` for the same day (US2 run above).
- `list_debtors {}` returned 3 clients owing $60.00 and 8,900,000 LBP. This equals `/api/debts/debtors` (US3 run).
- `get_amounts_owed {}` returned 4 balances: Katsh, you owe $30; OMT, you owe $150 and it owes you 445,000 LBP; Acme Parts owes you $20; Beta Trading, you owe 1,500,000 LBP. This equals `/api/suppliers/balances` plus `/account-balances` (US4 run).
- `list_low_stock {}` returned 3 products, lowest first. This equals `findLowStock` (US5 run).
- `get_shop_profile` returned the shop name and admin nickname.
- A bad `day` was refused with "LiraTek could not read that question".
The owner's Developer Mode test in ChatGPT (handoff step 5) is still the real end-to-end check.

## Full core suite, first run (orchestrator, 2026-12-08)

`npx jest --maxWorkers=2` in packages/core: 1090/1092 suites, 10549 passed, 2 failed, 1 skipped, 113 s. Two existing guards caught the five v241 tables, which no earlier phase had classified:
- `resetTables.guard.test.ts`: "Unclassified table(s) found in create_db.sql … oauth_clients, oauth_auth_codes, chatgpt_connections, chatgpt_access_tokens, chatgpt_calls".
- `offline/idRange.test.ts`: "every AUTOINCREMENT table of create_db.sql is classified exactly once"; the same 5 tables were missing.

Fix, following the LIRA-411 support-key pattern:
- RESET_EXCLUDED_TABLES gets the 5 tables, with a doc line: a Reset Data neither disconnects ChatGPT nor erases the call record.
- The 5 tables are appended to OFFLINE_ID_TABLES. Appending keeps the existing offline-id positions.
- MAP_EXCLUDED_TABLES gets them too.

The guards then passed: 42 suites / 392 tests. These guards existed before the change, so their failure is the failing-first proof.
- Second full core run: 1092/1092 suites, 10551 passed, 1 skipped, 0 failed, 117 s.

## T059 web e2e (2026-12-08)

- **Spec:** `frontend/tests/e2e-web/lira-web-114-chatgpt.spec.ts` (114 = next free; 113 was the last). One test:
  register (chatgpt.com redirect) → sign-in + consent pages driven IN THE BROWSER (shop `default`, admin) → the
  consent POST is answered via `route.fetch({ maxRedirects: 0 })` so the 302 is read, never followed (chatgpt.com
  also stubbed and asserted never hit) → PKCE token exchange → `get_sales_summary` (day = today's Beirut day via
  `Intl` with `timeZone`, not an error) + `list_debtors` → Settings › People › ChatGPT: the connection row found by
  the id that was not there before (`chatgpt-connection-<id>`, then "Connected by admin" + "Last used") and both new
  call rows (`chatgpt-call-<id>`, "Answered") → What's new screenshot → Disconnect via the in-page dialog → row
  reads "Disconnected", REST says `disconnected` → next `/mcp` 401 with `error="invalid_token"`.
  Shared DB (rule 15): connections left active by an earlier failed run are disconnected first; new rows by id delta.
- **Env (web e2e server only, `playwright.web.config.ts`):** `CHATGPT_APP_ENABLED=true`,
  `MCP_PUBLIC_URL=http://127.0.0.1:3101/mcp`, `OAUTH_ISSUER=http://127.0.0.1:3101` (pinned, dotenv-leak reason).
  Additive: only adds `/mcp`, `/oauth/*`, `/.well-known/*` and the ChatGPT Settings tab. No web spec lists the People
  tabs exactly. `lira-web-108` still passes, BUT it rewrites `whats-new/1.35.0/settings-side-menu.png` on every run,
  and that picture now gains a "ChatGPT" entry under People — restore it after running 108 (done here with `cp`).
- **Runs** (`cd frontend && npx playwright test --config playwright.web.config.ts --project=web <spec> --reporter=list`):
  fresh DB 1 passed (test 3.0 s, run 9.5 s); re-run on the accumulated DB together with 108: 2 passed (9.3 s).
  The screenshot shows the real row and the two call rows, so the test body ran.
- **Screenshot:** `frontend/public/whats-new/1.36.0/chatgpt-connection.png` (1440×900, fresh-DB run: one active
  connection, no ended rows).
- **Gates:** `yarn typecheck` 0 in 61 s; `yarn lint` 0 errors. `tests/e2e-web` is outside every tsconfig, so the spec
  was type-checked separately (tsconfig.playwright settings, spec listed in `--listFiles`): 0 errors.

## T062 — Final gates (orchestrator, 2026-12-08)

- `yarn typecheck`: exit 0 in 57 s.
- `yarn lint`: exit 0, 0 errors (490 warnings, already there before this change), 35 s.
- `check:transport-parity`, `check:i18n`, `check:tenant-scoping`, `check:bind-arity`, `check:schema-equivalence` and `build-release-notes --check`: all exit 0.
- Full core suite: 1092/1092 suites, 10551 passed, 1 skipped, 117 s.
- Web e2e `lira-web-114`: 1 passed on a fresh DB; 2 passed with lira-web-108 on the accumulated DB.
- Release note: a bullet under Settings plus a "LiraTek in ChatGPT" Highlights card with `whats-new/1.36.0/chatgpt-connection.png`.
- Local hazard: running lira-web-108 rewrites `whats-new/1.35.0/settings-side-menu.png`. With the flag on, it now shows the ChatGPT tab. Do not commit that file if it changes.

Only T057's figures are left; they come from the live Test shop on submission day.

## Follow-up 2026-12-08 — Recent questions as a table (owner design)

- **Built:** When · Question · About · Result table on the shared `DataTable` (its header, rows and
  prev/next pagination, 20 rows a page; a folded row counts as one). Compact When ("Today 3:01 AM",
  "Yesterday …", "Dec 8, …", year only when not this year) with the full date and time in the tooltip.
  Repeats fold into one row ("Sales ×5", About = day span "Dec 4 – Dec 8" / "3 clients" / blank)
  that expands with a chevron (`aria-expanded`), a row click or Enter. Result and Question filters
  run before grouping; "N questions" count; "No questions match these filters". Grouping lives only
  in `frontend/src/features/settings/pages/Settings/groupChatGptCalls.ts` (rule 14).
- **Deviation — `connection_id` added to the calls summary.** The brief assumed it was on the row;
  it was deliberately left out ("only the fields the screen shows"). Grouping by connection needs
  it, so `chatgptCallSummarySchema` + `ChatGptConnectionService.listCalls` now return it
  (admin-only, the shop's own ids, already on the same tab as `chatgpt-connection-<id>`). The
  backend guard that asserted `connection_id` is absent was changed to expect it.
- **Failing first (rule 17):** the backend api test (`toEqual` with `connection_id: 1`) failed with
  the field missing from the received object; `groupChatGptCalls.test.ts` failed with "Cannot find
  module '../groupChatGptCalls'"; the 5 new table tests in `ChatGptConnectionsTab.test.tsx` failed
  with "Unable to find … data-table / chatgpt-when / chatgpt-call-group-… / chatgpt-calls-count" and
  the page-size count. Then implemented: all green. Not proven failing-first: the "expanding a
  group on page 2 stays on page 2" step (its test first failed earlier, at the 20-rows count) and
  the new lira-web-114 assertions (first run after the implementation existed).
- **Counts:** Settings `__tests__/` 49 suites / 268 tests; backend chatgpt api + oauth suites 5 / 78;
  core ChatGpt repo/service 3 / 24. `yarn typecheck` 59 s exit 0; `yarn lint` 0 errors;
  `check:i18n` 0 findings; `check:transport-parity` 0 violations; release notes `--check` ok.
- **e2e lira-web-114:** now asks Sales for today and the 4 days before, then Debts (6 calls, each
  with `connection_id` = the new connection), finds the folded row by its newest call id, screenshots
  it collapsed, expands it and checks the 5 calls by id. 1 passed (3.0 s test, 7.2 s run).
  Screenshot `frontend/public/whats-new/1.36.0/chatgpt-connection.png` shows "Sales ×5" + Debts.
