# Implementation Plan: Read-only support key and local support MCP

**Branch**: `worktree-lira-411-support-key` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

A super admin mints a per-shop **support key** (`lts_<tenantId>_<keyId12hex>_<secret64hex>`, sha256-hashed, 30 days). The web backend accepts it in a new header `X-LiraTek-Support-Key` as an alternative to the Bearer JWT, maps it to the shop's first active admin with a `support` marker, and runs the request inside that shop's tenant context. An app-wide guard mounted before every router refuses any non-GET/HEAD request that carries the header, and a deny list refuses sensitive reads and reads that write. Keys and call records live in `platform.db`. The superadmin panel gets a Support access section per shop; shop Settings gets a "Support access" row (admins only) with Switch off. A local stdio MCP server (`tools/support-mcp/`) holds keys in `~/.liratek-support/keys.json` and exposes five read tools.

## Technical Context

**Language/Version**: TypeScript 5 (strict), Node 22 (backend, MCP), React 19 (frontend)
**Primary Dependencies**: Express (backend), `@liratek/core`, `@modelcontextprotocol/sdk` (new, MCP only, not in any shipped bundle)
**Storage**: SQLite; new platform-only tables `support_keys`, `support_key_calls` (migration v237 + `create_db.sql`)
**Testing**: core jest (repository/service), backend jest (middleware + route walk), web e2e `lira-web-*` for Settings row + panel
**Target Platform**: Fly backend + Vercel frontend; MCP on the owner's Mac
**Project Type**: web app (monorepo: core, backend, frontend) + local tool
**Performance Goals**: key check adds < 5 ms (one indexed lookup + constant-time compare); call record write is one insert
**Constraints**: read-only enforced server-side before any router; single Fly machine (SQLite single writer); never in desktop build
**Scale/Scope**: < 20 shops, one active key each; call records pruned after 90 days

## Constitution Check

| Principle | Status | Note |
|---|---|---|
| I. One core, two transports | **Exception (justified)** | Web-only by nature: the key authenticates REST; desktop shops have no server data (spec Assumptions). Same as device keys (exception E3). Shop Settings row uses `useApi()`; the row is hidden on desktop (`isElectron()`); no IPC handler. |
| I. Runtime-dependent values | Pass | Expiry computed server-side from UTC timestamps, not calendar days; display day formatted in the browser. |
| I. browser.ts leaf | Pass | Key parsing + hashing (`crypto`) go in a server-only module, not reachable from `browser.ts`; a type-only export is allowed. Guard test covers it. |
| II. Layer boundaries | Pass | `SupportKeyRepository` (platform scope forced via `runWithoutTenant`, like `ShopRestoresRepository`) + `SupportKeyService`. Middleware and routes only call the service. |
| III. Contracts once | Pass | Zod schemas in `packages/core/src/validators/supportKeys.ts`; adapter types derived. |
| IV. Money integrity | N/A | No money writes. Read-only guard is the point. |
| V. Data and security | Pass | `?` placeholders; platform tables use `target_tenant_id` and are listed in `PLATFORM_ONLY_TABLES`; key never stored or logged in clear; constant-time compare; per-key rate-limit identity. |
| Release notes (rule 30) | Pass | Settings row + panel section get an UNRELEASED line and a What's new card with a real screenshot. MCP gets no line (owner-only). |

Gate result: pass with one justified exception (web-only).

## Project Structure

### Documentation (this feature)

```text
specs/411-support-read-only-key/
├── plan.md, research.md, data-model.md, quickstart.md
├── contracts/
│   ├── support-key-header.md
│   ├── admin-support-keys.md
│   ├── shop-support-access.md
│   └── mcp-tools.md
└── checklists/requirements.md
```

### Source Code

```text
packages/core/src/
├── db/migrations/index.ts            # v237 support_keys, support_key_calls
├── db/tenantSplit.ts                 # + both tables in PLATFORM_ONLY_TABLES
├── repositories/SupportKeyRepository.ts
├── services/SupportKeyService.ts     # mint/renew/revoke/switchOff/verify/recordCall/prune
├── services/supportKeyFormat.ts      # server-only: parse + sha256 (Node crypto)
└── validators/supportKeys.ts
electron-app/create_db.sql            # both tables
backend/src/
├── middleware/supportKey.ts          # verify header, set req.user (+support), runWithTenant, record call
├── middleware/supportReadOnly.ts     # app-wide: non-GET or denied path -> refuse
├── middleware/auth.ts                # authenticateJWT: accept support key when no Bearer
├── middleware/rateLimit.ts           # support:<tenant>:<keyId> identity
├── api/admin.ts                      # /tenants/:id/support-key routes
└── api/supportAccess.ts              # shop admin GET status / POST switch-off (JWT only)
frontend/src/
├── features/admin/pages/Tenants/SupportAccessPanel.tsx
├── features/settings/pages/Settings/SupportAccessRow.tsx (People group)
└── api/backendApi.ts + ElectronApiAdapter.ts + packages/ui/src/api/types.ts
tools/support-mcp/                    # stdio MCP server, not a workspace in the shipped builds
```

**Structure Decision**: existing monorepo layout; MCP in `tools/` outside the yarn workspaces shipped by Vercel/Fly/electron-builder.

## Complexity Tracking

| Violation | Why needed | Simpler alternative rejected because |
|---|---|---|
| Web-only feature | Key authenticates REST; desktop has no server | An IPC twin would read the local DB the owner cannot reach anyway |
| Shop admin route writes a platform table from tenant context | Shop must be able to switch off its own key | Routing the switch-off through superadmin defeats the shop-control promise |
