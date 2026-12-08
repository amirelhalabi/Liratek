# Implementation Plan: LiraTek app in ChatGPT

**Branch**: `415-chatgpt-app` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/415-chatgpt-app/spec.md`

## Summary

`https://api.liratek.shop` gets two new pieces:

- **An MCP endpoint (`/mcp`)** with five read-only tools:
  - sales for a day;
  - debtors;
  - amounts owed to OMT, Whish and suppliers;
  - low stock;
  - the shop profile.
- **A small OAuth 2.1 authorization server (`/oauth/*`, `/.well-known/*`)** that ChatGPT uses to connect one shop:
  - The sign-in page asks for the shop address, username and password, refuses anyone who is not an admin, and shows a read-only consent screen.
  - Tokens are opaque (`ltc_` access tokens for 1 hour, rotating `ltr_` refresh tokens). Only their hashes are stored, in platform.db, and they can never pass as a LiraTek session JWT.

Each tool calls an existing core read service inside `runWithTenant`. The day comes from the tool's `day` input, or from an explicit Beirut zone (rule 27).

Shop admins get a web-only Settings tab with:
- the shop's connections;
- Disconnect;
- the last 100 calls.

The owner submits the listing once the Test shop and the review material are ready. Research: [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5 (strict), Node 22 (backend), React 19 (Settings tab)

**Primary Dependencies**:
- Express 4.22 (backend).
- `@liratek/core`.
- **New:** `@modelcontextprotocol/sdk` 1.32.x in `backend/`, used for the protocol only (`McpServer` + `StreamableHTTPServerTransport`, stateless). Not used for its Express 5 auth router. The fallback is a hand-written JSON-RPC handler (research R7).
- OAuth endpoints are hand-written with Node `crypto`. No other new library.

**Storage**: SQLite platform.db. Five new platform-only tables (migration v241 plus `create_db.sql` with its `schema_migrations` row). Data model: [data-model.md](data-model.md).

**Testing**:
- core jest: token format, connection service, tool service with no-change snapshots, day guard;
- backend jest: OAuth routes, `/mcp` auth, token separation both ways, rate limit, annotations walk, Settings routes;
- frontend jest: Settings tab;
- web e2e `lira-web-1xx-chatgpt`: full OAuth flow, tool call, Disconnect.

**Target Platform**: Fly backend (one machine), Vercel frontend (Settings tab only), ChatGPT as the client.

**Project Type**: web service plus web app (monorepo).

**Performance Goals**:
- A tool answers within 3 s (SC-006).
- The token check is one indexed lookup plus a user and shop check.
- Disconnect takes effect on the next request (SC-005).

**Constraints**:
- No path can write shop data.
- No ChatGPT token works on `/api/*`.
- Single Fly machine (SQLite single writer).
- Nothing new in the desktop build.

**Scale/Scope**: fewer than 20 shops, a few connections each, at most 60 calls per minute per shop.

## Constitution Check

*Gate before Phase 0, re-checked after Phase 1.*

| Principle | Status | Note |
|---|---|---|
| I. One core, two transports | **Exception (justified, same as LIRA-411)** | Web-only by nature: ChatGPT reaches the server, and desktop-only shops have no server data. The Settings tab uses `useApi()`, is hidden on desktop via `WEB_ONLY_TABS`, and has no IPC handler. Tool logic is a core service, not route code. |
| I. Runtime-dependent values (rule 27) | Pass | The day comes from the tool's `day` input, or is resolved in an explicit zone (`openai/userLocation` time zone, else `DEFAULT_SHOP_TIME_ZONE = "Asia/Beirut"`). Never the host clock's zone. Guard test at 22:30 UTC. |
| I. browser.ts leaf (rule 29) | Pass | Token generation and hashing in server-only `chatgptTokenFormat.ts`; `DEFAULT_SHOP_TIME_ZONE` in server-only `requestDay.ts`. Only types reach `browser.ts`. The existing guard test covers it. |
| II. Layer boundaries (rule 13) | Pass | `ChatGptConnectionRepository` holds all SQL. `ChatGptConnectionService` and `ChatGptToolService` make decisions and assemble answers. Routes and the MCP handler only authorize, validate and call services. `ProfitService`, a rule 13 violator, is not used. |
| III. Contracts once (rules 14, 21) | Pass | Tool inputs in `validators/chatgptTools.ts`; Settings schemas in `validators/chatgptConnections.ts`; adapter types derived. The supplier "who owes whom" mapping is one named function. |
| III. Envelope (rule 6) | **Exception (justified)** | `/oauth/*` and `/mcp` speak standard OAuth and MCP to ChatGPT, not the LiraTek envelope. The shop Settings routes keep the envelope. |
| IV. Money integrity | N/A | No money writes. The read-only guarantee is tested per tool. |
| V. Data and security | Pass | `?` placeholders. Platform tables carry `target_tenant_id` and are listed in `PLATFORM_ONLY_TABLES`. Codes and tokens stored only as sha256. PKCE S256 only. Redirect URIs pinned to chatgpt.com. Registration rate-limited. CSRF token plus signed cookie on the sign-in page. Admin-only, re-checked on every call. Token separation from REST proven both ways. Phone numbers masked. No prompt text logged. Settings routes use `authenticateJWT` → `requireRole(["admin"])`, with the actor taken from the JWT. |
| VI. Testing | Pass (planned) | Guards written first and seen failing. Payload names come from schemas. The web e2e proves the flow. Suite counts are checked. |
| VII. Code quality | Pass | Strict TypeScript, module loggers, refs for `api` in the Settings tab. |
| Release notes (rule 30) | Pass (planned) | UNRELEASED line plus a What's new card with a real screenshot of the Settings tab, and a help line on how to connect. |

Gate result: **pass with two justified exceptions**: web-only, and the non-envelope protocol routes.

Post-design re-check: no new violations. The data model and contracts keep SQL in the repository, schemas in core, and tokens server-only.

## Project Structure

### Documentation (this feature)

```text
specs/415-chatgpt-app/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md
├── contracts/
│   ├── oauth.md              # authorization server + discovery + domain challenge
│   ├── mcp-tools.md          # /mcp auth, the 5 tools, refusal codes
│   ├── shop-settings-api.md  # Settings routes (web only)
│   └── review-cases.md       # OpenAI 5 positive + 3 negative cases (figures pending)
└── checklists/requirements.md
```

### Source Code

```text
packages/core/src/
├── db/migrations/index.ts              # v241: oauth_clients, oauth_auth_codes, chatgpt_connections,
│                                       #       chatgpt_access_tokens, chatgpt_calls
├── db/tenantSplit.ts                   # + the five tables in PLATFORM_ONLY_TABLES
├── repositories/ChatGptConnectionRepository.ts
├── services/ChatGptConnectionService.ts
├── services/ChatGptToolService.ts      # answers from TransactionSummaryService, DebtService,
│                                       # SupplierService, InventoryService, TenantRepository
├── services/chatgptTokenFormat.ts      # server-only: generate + sha256
├── services/AuthService.ts             # + verifyCredentials(realm, username, password), no session row
├── utils/requestDay.ts                 # + DEFAULT_SHOP_TIME_ZONE, dayInZone()
└── validators/chatgptTools.ts, validators/chatgptConnections.ts
electron-app/create_db.sql              # v241 tables + schema_migrations row

backend/src/
├── api/oauth.ts                        # discovery, register, authorize (+ sign-in, consent), token, revoke
├── api/oauthPages.ts                   # server-rendered sign-in/consent HTML, en/ar
├── mcp/server.ts                       # McpServer, tool registration (annotations, schemas)
├── mcp/auth.ts                         # Bearer ltc_ check → tenant/user, WWW-Authenticate
├── api/chatgptConnections.ts           # shop Settings routes
├── middleware/supportReadOnly.ts       # + /api/chatgpt-connections in the deny list
├── middleware/rateLimit.ts             # + chatgptLimiter (60/min per shop), registerLimiter (10/h per IP)
└── server.ts                           # mount /.well-known, /oauth, /mcp BEFORE tenant-host middleware

frontend/src/
├── features/settings/pages/Settings/ChatGptConnectionsTab.tsx  # list, Disconnect, recent calls
├── features/settings/pages/Settings/index.tsx                  # + "chatgpt" tab, WEB_ONLY_TABS
└── api/backendApi.ts, ElectronApiAdapter.ts; packages/ui/src/api/types.ts

packages/ui/src/i18n/locales/{en,ar}/   # settings.chatgpt.*, oauth.* strings
landing/privacy.html (+ Arabic)         # ChatGPT section
docs/release-notes/UNRELEASED.md        # line + What's new card
frontend/tests/e2e-web/lira-web-1xx-chatgpt.spec.ts
```

**Structure Decision**: everything lives in the existing monorepo layers. The only new backend folder is `backend/src/mcp/`, for the protocol. There is no separate service and no new Fly machine.

## Phases after this plan

1. **Spike (first task):** install the SDK in `backend/` and check that build and jest still pass (research R7). Decide between the SDK and the hand-written handler.
2. **Core:** migration, repository, connection service, token format, day helper, `verifyCredentials`, tool service. Each with failing-first tests.
3. **Backend:** discovery and OAuth routes, `/mcp` auth and tools, separation guards, rate limits, Settings routes.
4. **Frontend:** Settings tab, adapter, en/ar strings.
5. **Proof:** web e2e, MCP Inspector, release note with screenshot.
6. **Owner steps (cannot be done by Claude):**
   - deploy approval (push);
   - the Test shop reviewer account password;
   - the OpenAI organization verification;
   - the challenge token as a Fly secret;
   - the ChatGPT Developer Mode test;
   - the demo video;
   - Submit.

## Risks

| Risk | Mitigation |
|---|---|
| The SDK's Express 5 / zod peer clashes with the backend | Spike first, with a hand-written fallback (R7) |
| A ChatGPT token accepted by `/api/*` would give full admin rights | Opaque `ltc_` tokens and two failing-first separation guards (R3) |
| "Today" taken from UTC | Explicit zone plus a day echo in every result, plus a guard test (R5) |
| Open DCR misused for phishing | chatgpt.com-only redirect URIs and a rate limit (R2) |
| OpenAI rejects DCR or the review wording | Predefined-client fallback. The 5+3 cases and the video are prepared from the guidelines |
| Supplier balance direction shown the wrong way round | One named mapping, checked against the Suppliers page in a test (R6 open item) |
| Reviewer account left open after review | FR-020: it can be switched off, and the owner switches it off after approval |
