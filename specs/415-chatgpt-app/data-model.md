# Data model: LiraTek app in ChatGPT (LIRA-415)

All five tables live in **platform.db**:
- They are listed in `PLATFORM_ONLY_TABLES` (`packages/core/src/db/tenantSplit.ts`).
- They are read and written under `runWithoutTenant`.
- Each references its shop by `target_tenant_id`, like `support_keys`.

Migration **v241** goes in `packages/core/src/db/migrations/index.ts` with a `down()`. The change in `electron-app/create_db.sql` includes the `schema_migrations` seed row, the step commit 309afae1 had to fix for v240. Every table has `id`, `created_at`, `updated_at` (rule 5).

## oauth_clients

One row per ChatGPT client that registered through dynamic client registration.

| Column | Type | Rule |
|---|---|---|
| client_id | TEXT UNIQUE | random, prefix `ltcc_` |
| client_name | TEXT | as sent, max 100 chars |
| redirect_uris_json | TEXT | JSON array. Each item starts with `https://chatgpt.com/connector/oauth/` or equals `https://chatgpt.com/connector_platform_oauth_redirect`, else the registration is refused |
| last_used_at | TEXT NULL | |

Public client: no secret, so `token_endpoint_auth_method` is `none`, and PKCE protects the exchange.

## oauth_auth_codes

One row per authorization code. Codes are single-use and live for 60 seconds.

| Column | Type | Rule |
|---|---|---|
| code_hash | TEXT UNIQUE | sha256 of the code. The code itself is never stored |
| client_id | TEXT | references `oauth_clients.client_id` |
| target_tenant_id | INTEGER | the shop chosen on the sign-in page |
| user_id | INTEGER | the admin who consented, in that shop's database |
| redirect_uri | TEXT | must match exactly at exchange |
| code_challenge | TEXT | S256 only |
| resource | TEXT | must equal the configured MCP URL |
| consent_locale | TEXT | `en` or `ar` |
| expires_at | TEXT | created + 60 s |
| used_at | TEXT NULL | set on exchange. A second use is refused and ends the connection it produced, as RFC 6749 §4.1.2 recommends |

## chatgpt_connections

One row per approved connection, the "ChatGPT connection" entity in the spec. A shop can have several.

| Column | Type | Rule |
|---|---|---|
| target_tenant_id | INTEGER | the one shop this connection reads |
| user_id | INTEGER | the admin who approved |
| user_display_name | TEXT | snapshot "as at connecting" for the Settings list (rule 31: a snapshot, labelled as such) |
| client_id | TEXT | |
| status | TEXT | `active`, `disconnected`, `ended`, `expired` |
| ended_reason | TEXT NULL | `shop_disconnected`, `chatgpt_revoked`, `admin_removed`, `shop_inactive`, `idle_90_days`, `code_reused` |
| ended_at, ended_by_user_id | NULL | |
| consent_locale | TEXT | |
| consented_at | TEXT | |
| last_used_at | TEXT NULL | updated at most once a minute |
| refresh_token_hash | TEXT UNIQUE NULL | the current refresh token's sha256. Rotated on every refresh |
| refresh_previous_hash | TEXT NULL | the previous refresh token. If it is used again, the connection ends (theft signal) |

Index: `(target_tenant_id, status)`.

### State changes

```
(code exchanged) -> active
active -> disconnected   shop admin presses Disconnect, or ChatGPT calls revoke
active -> ended          connecting user no longer an active admin; shop not active; code or refresh token reused
active -> expired        last_used_at older than 90 days, checked on use and by the hourly sweep
```

Every change away from `active` deletes all of that connection's access tokens in the same transaction, so access stops within one request (SC-005).

## chatgpt_access_tokens

| Column | Type | Rule |
|---|---|---|
| connection_id | INTEGER | references `chatgpt_connections.id` |
| token_hash | TEXT UNIQUE | sha256 of `ltc_<random 32 bytes hex>` |
| expires_at | TEXT | issued + 1 hour |

Expired rows are pruned by the hourly sweep.

## chatgpt_calls

One row per tool call, answered or refused. Kept 90 days.

| Column | Type | Rule |
|---|---|---|
| connection_id | INTEGER NULL | null when the token was unknown |
| target_tenant_id | INTEGER NULL | |
| tool | TEXT | tool name, or `-` for a refused token |
| subject | TEXT NULL | the day (`YYYY-MM-DD`) or client id asked about. Never names, never prompt text |
| outcome | TEXT | `answered`, `refused`, `failed` |
| reason | TEXT NULL | refusal or failure code (see contracts/mcp-tools.md) |
| duration_ms | INTEGER | |

Index: `(target_tenant_id, created_at DESC)`.

## Code layout

- `ChatGptConnectionRepository` holds all SQL for the five tables. It forces platform scope like `ShopRestoresRepository`.
- `ChatGptConnectionService` owns the decisions:
  - register client;
  - issue and exchange codes;
  - refresh and rotate;
  - verify an access token, which also re-checks the user, the shop and the 90-day idle rule;
  - disconnect;
  - record calls;
  - prune.
- `ChatGptToolService` assembles the tool answers from the existing services listed in research R6.
- Token hashing and generation (`crypto`) live in a server-only module, `packages/core/src/services/chatgptTokenFormat.ts`, which is unreachable from `browser.ts` (rule 29). Only types are exported to the browser side.
