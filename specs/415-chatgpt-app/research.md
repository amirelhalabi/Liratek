# Research: LiraTek app in ChatGPT (LIRA-415)

Date: 2026-12-07.

Sources:
- OpenAI developer pages, read on 2026-12-07:
  - `apps-sdk/app-submission-guidelines` (now titled "Plugin guidelines");
  - `apps-sdk/deploy/submission`;
  - `apps-sdk/build/auth`;
  - `apps-sdk/build/mcp-server`;
  - `apps-sdk/reference`;
  - `apps-sdk/guides/security-privacy`;
  - `plugins/deploy/connect-chatgpt`.
- The LiraTek code, mapped on the same day. File and line references are in the decisions below.

**Verification level.** Parts of the submission, auth and reference pages were read as a model summary, not word for word. Treat these as **unverified** until someone rechecks them on the page:
- the listing field limits (30/30/4000/80);
- the `openai/*` `_meta` keys;
- anything else marked (unverified) below.

## R1. Who reviews what: OpenAI's submission rules

**Decision.** Build the listing to the plugin guidelines as they stand. The rules that shape the build:

- **Tools.**
  - Names are unique and start with a verb, for example `get_sales_summary`.
  - Each tool has a description that matches what it does, and does one operation.
  - Each tool sets `readOnlyHint`, `destructiveHint` and `openWorldHint` as explicit booleans: `true`, `false`, `false` for every tool here.
- **Data.**
  - Return only what the question needs (guideline 4.2a).
  - Never return payment-card data, government IDs, credentials or secrets.
  - Do not log raw prompts.
  - Redact personal data in logs.
  - Publish a retention policy.
- **Commerce.**
  - No subscriptions, plans or upgrade prompts may appear in a tool result. LiraTek's trial and subscription gates must never leak into an answer.
- **Prohibited categories.**
  - "Execution of money transfers" is banned outright. A future version that writes data can never send OMT or Whish transfers through ChatGPT.
  - Read-only point-of-sale reporting is outside the "fake POS devices" fraud category. Say so plainly in the long description.
- **Review material.**
  - Exactly 5 positive test cases, each with `tools_triggered` and `expected_behavior`.
  - Exactly 3 negative test cases.
  - A demo video URL.
  - A test account that signs in with a password only: no email or SMS codes, no magic link, no MFA.
  - Credentials are typed into the dashboard's "Review details" section, never put in the uploaded package.
- **Listing.** These are required:
  - name and logo (square, at least 48×48);
  - short and long description;
  - website, support, privacy policy and terms-of-service URLs, all HTTPS;
  - category;
  - translations under `publication.translations`.
- **Domain.** Serve the challenge token as plain text at `https://<host>/.well-known/openai-apps-challenge`.
- **Submitter.** An OpenAI organization owner, or a member with "Apps Management Write", whose identity is verified in the organization settings. The owner does this.
- **Age.** Suitable for ages 13–17. Shop data has no mature content.

**Spec changes this forces** (applied to spec.md in this pass):
- FR-020: password-only reviewer account.
- FR-021: 5+3 test cases, video, terms-of-service and support URLs, domain file.
- FR-011: no upgrade or subscription wording.
- FR-019: the privacy policy discloses that client names, which are third-party personal data, go to OpenAI.

## R2. Sign-in protocol

**Decision.**
- **Flow.** OAuth 2.1 authorization-code flow with PKCE (`S256` only), as the MCP authorization spec (2025-11-25) and OpenAI's auth page require.
- **Discovery.**
  - The MCP server publishes `/.well-known/oauth-protected-resource`.
  - The authorization server publishes `/.well-known/oauth-authorization-server` (RFC 8414) with `code_challenge_methods_supported: ["S256"]`.
  - Every 401 from `/mcp` carries `WWW-Authenticate: Bearer resource_metadata="…"`.
- **Client registration.**
  - Dynamic client registration (RFC 7591, `client.mode: "dcr"`), locked down: a redirect URI is accepted only if it starts with `https://chatgpt.com/connector/oauth/` or equals `https://chatgpt.com/connector_platform_oauth_redirect`.
  - The registration endpoint is rate-limited per IP.
  - The `iss` parameter (RFC 9207) is added to every authorization response, so the stable redirect URI can be used.
- **Resource and audience.** ChatGPT sends `resource=<MCP URL>` on authorize and token requests. We store that resource on the grant and refuse a token whose resource is not our `/mcp` URL.
- **Tokens.** We issue opaque random tokens and store only their sha256:
  - access tokens last 1 hour;
  - refresh tokens rotate on every use;
  - a connection idle for 90 days expires (spec US6-5).

**Rationale.**
- OpenAI accepts client ID metadata documents (CIMD, preferred), DCR, or a predefined client. The MCP SDK's auth helpers implement DCR, not CIMD or RFC 9207.
- DCR is what ChatGPT's "Add custom MCP server" flow handles without any setup, which lets us test it ourselves in Developer Mode.
- Opaque, hashed tokens can be revoked within one request (SC-005) and can never be mistaken for a LiraTek session JWT (see R3).

**Alternatives considered.**
- CIMD: preferred by OpenAI, but no library support here. Revisit after approval.
- Predefined client (`"provided"`): no open registration endpoint, but the connect page does not confirm that Developer Mode accepts it. Kept as the fallback if review objects to DCR.
- JWT access tokens: cheap to check, but revocation needs a lookup anyway, and they risk being confused with the session JWT.

## R3. Keep ChatGPT tokens out of the REST API (the highest-cost risk)

**Finding.**
- `authenticateJWT` (`backend/src/middleware/auth.ts:316`) accepts any HS256 JWT signed with `JWT_SECRET` that carries `sessionToken` and `tenantId`.
- Such a token reaches every REST route with full admin read and write.

**Decision.**
- ChatGPT tokens are opaque strings with the prefix `ltc_` and are never JWTs. `authenticateJWT` refuses them: it fails JWT verification, so it never reaches a session.
- `/mcp` accepts only `ltc_` tokens it finds in its own table, and refuses a web session JWT.
- Both directions get failing-first guard tests (constitution VI):
  - a valid `ltc_` token gets 401 on `/api/debts/debtors`;
  - a valid web JWT gets 401 with `WWW-Authenticate` on `/mcp`.

## R4. Picking the shop with one URL

**Finding.**
- Login resolves the shop from the `<slug>.liratek.shop` host (`backend/src/middleware/tenantHost.ts:128`).
- In per-tenant database mode, login is refused when there is no realm.
- ChatGPT has one URL for every shop.

**Decision.**
- The MCP endpoint and the authorization server live on `https://api.liratek.shop`: `/mcp`, `/oauth/*` and `/.well-known/*`.
- They are mounted before the tenant-host middleware, so the shop always comes from the token, never from the host.
- The authorization page asks for three things on one screen, the same as the desktop app's web login:
  - the **shop address** (slug, with `.liratek.shop` shown as the suffix);
  - the username;
  - the password.
- The shop is looked up with `TenantRepository.getBySlug` under `runWithoutTenant`.
- Credentials are checked by a new `AuthService.verifyCredentials(realm, username, password)`. It reuses `verifyPassword` (`AuthService.ts:171`) and the existing login rate limits, and creates **no** session row.
- Google sign-in on that page is P2 (spec FR-002). It reuses the `/api/auth/google` flow's shop choice and 60-second hand-off token. If it slips, the password path alone satisfies review.

**Alternatives considered.**
- Redirecting to `<slug>.liratek.shop/oauth/authorize` first: two hops, and the shop still has to be asked for.
- Using the sign-in-code shop list: needs email codes, which OpenAI's reviewer account may not use.

## R5. "Today" without a client clock (rule 27)

**Finding.**
- No time zone is stored per shop.
- ChatGPT sends no `X-Client-Day` header.
- `clientDay()` would therefore fall back to UTC on Fly. That is exactly the rule 27 defect.
- The reference page's model summary lists `_meta["openai/userLocation"].timezone`, but it is **unverified**.

**Decision.**
- Every date-taking tool has an optional `day` input (`YYYY-MM-DD`). The tool description tells the model to fill it whenever the user names a day.
- With no `day`, the server resolves "today" in an explicit zone:
  - first `_meta["openai/userLocation"].timezone`, if it is present and a valid IANA name;
  - otherwise the constant `DEFAULT_SHOP_TIME_ZONE = "Asia/Beirut"`, a new export of the server-only module `packages/core/src/utils/requestDay.ts`.
- That day and its UTC offset are passed into `runWithTenant(..., { clientDay, clientTzOffsetMinutes })`, so the repositories bound the day the same way the web app does.
- Every result returns the `day` it used.
- Guard test: at 22:30 UTC on 7 December, "today" is 8 December.
- `TZ` is never set.

**Alternative.** A `tenants.time_zone` column. Not needed while every shop is in Lebanon, so the constant is the single place to change. Add the column when a shop elsewhere signs up.

## R6. Which core methods answer the four questions

All of these are pure reads, called in-process under `runWithTenant`. No REST round trip and no REST middleware are involved.

| Tool | Core method | Notes |
|---|---|---|
| `get_sales_summary` | `TransactionSummaryService.summarize` (`group_by: "type"`, `day_from = day_to = day`) | Same source as the Transactions page's Summary view (LIRA-389). Totals per currency. Refunds follow its default. No profit figures: Profits sits behind a per-user unlock the shop chose, and `ProfitService` breaks rule 13. |
| `list_debtors` | `DebtService.getDebtors` → `DebtRepository.findAllDebtors` | Same source as the Debts page. Sorted and capped at 20 in the tool. Name filter is a case-insensitive contains. Phone masked to the last 3 digits. |
| `get_amounts_owed` | `SupplierService.getSupplierBalances` + `SupplierService.getAccountBalances` | Same source as the Suppliers page, with OMT and Whish rolled up to their parent account. **Open item for implementation:** confirm the sign convention (who owes whom) against the Suppliers page and write it as one named mapping. Archived suppliers at $0 are excluded. |
| `list_low_stock` | `InventoryService.getLowStockProducts` → `ProductRepository.findLowStock` (`LOW_STOCK_PREDICATE_SQL`) | Same predicate as the desktop. Capped at 30. |
| `get_shop_profile` | `TenantRepository.getById` + user name | OpenAI's multi-account profile tool (`_meta["openai/profile"]: true`). Returns the connection's opaque id, the shop name and the username. Never an email. |

**Avoided:**
- `/api/debts/clients/:id/balance`, which has a `writeGate`;
- the loto GET routes that create rows;
- `ProfitService`;
- anything under the LIRA-411 deny list.

**Proof:**
- Each tool test snapshots `SELECT total_changes()` and the row counts of the tables it reads, before and after the call, and expects no change.
- One test walks the registered tools and asserts all three hints on each.

## R7. MCP server library

**Finding.**
- `@modelcontextprotocol/sdk` 1.32.2 (used by `tools/support-mcp`) depends on `express ^5` and wants `zod ^3.25 || ^4`.
- The backend runs Express 4.22 and lists `zod ^3.22.4`. Core uses zod 4.3.

**Decision.**
- Use the SDK only for the protocol: `McpServer` plus `StreamableHTTPServerTransport` in stateless mode, called from a plain Express 4 handler with Node's `req` and `res`.
- Do **not** use the SDK's `mcpAuthRouter`, because it is an Express 5 router. The four OAuth endpoints are hand-written in `backend/src/api/oauth.ts`. That is small: metadata, register, authorize (GET page + POST), token, revoke.
- Tool input schemas use core's zod 4.
- **First implementation task:** install the SDK in `backend/`, then run the build and backend jest. If the nested Express 5 or zod peer causes trouble, fall back to a small hand-written JSON-RPC handler for `initialize`, `tools/list` and `tools/call`, kept in `backend/src/mcp/protocol.ts`.

## R8. Desktop-only shops

**Finding.** No hosting flag exists. In per-tenant mode a web shop has its own database file (`listTenantDatabaseIds()`).

**Decision.**
- The authorization page refuses a shop when any of these is true:
  - its status is not `active`;
  - it is a platform tenant;
  - it has no own database file.
- The refusal message is "This shop does not use the LiraTek web app yet."
- There is no "deleted" status: a deleted shop no longer exists (cascade), so its slug is unknown.
- `archived` and `suspended` both count as not active.

## R9. Developer Mode testing

From `plugins/deploy/connect-chatgpt`:
1. Open ChatGPT, then Plugins, then +, then "Add custom MCP server".
2. Enter a name and description, and the URL ending in `/mcp`.
3. Set up auth (OAuth).
4. Accept the risk warning and choose "Create as a plugin".
5. Review the tools, install, start a new chat and pick the plugin with @.
6. After any change to tools or auth, press "Refresh" and start a new chat.

MCP Inspector (`npx @modelcontextprotocol/inspector@latest`) is used first, against a local backend.

The page does not say which ChatGPT plans allow custom servers. The owner checks this on their own account.

## R10. Privacy and retention

- Call records keep the tool name, the day or client id asked about, the outcome and the duration. They never keep prompt text, answer text or client names. They are kept 90 days (spec FR-016).
- The privacy policy section (English and Arabic) states:
  - what can be read;
  - that client names and amounts go to OpenAI only when the shop asks;
  - the 90-day call record;
  - how to disconnect;
  - that disconnecting deletes the tokens.
