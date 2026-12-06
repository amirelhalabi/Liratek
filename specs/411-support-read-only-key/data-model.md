# Data Model: LIRA-411 (migration v237, platform.db only)

## support_keys
| Column | Type | Rule |
|---|---|---|
| id | INTEGER PK | |
| target_tenant_id | INTEGER NOT NULL | shop the key reads; NOT `tenant_id` (platform-only table) |
| key_id | TEXT NOT NULL UNIQUE | 12 hex, public part |
| key_hash | TEXT NOT NULL | sha256 hex of the secret; secret never stored |
| status | TEXT NOT NULL | `active` \| `revoked` \| `switched_off` (expired is derived: `expires_at <= now`) |
| expires_at | TEXT NOT NULL | UTC ISO; created/renewed + 30 days |
| created_by | INTEGER NOT NULL | platform super admin user id |
| renewed_at | TEXT NULL | |
| ended_at | TEXT NULL | when revoked / switched off |
| ended_by_kind | TEXT NULL | `superadmin` \| `shop_admin` \| `replaced` |
| ended_by_user_id | INTEGER NULL | shop user id when `shop_admin` (no FK: other DB file) |
| last_used_at | TEXT NULL | updated at most once per minute |
| created_at, updated_at | TEXT NOT NULL | |

Indexes: partial unique `(target_tenant_id) WHERE status = 'active'` (FR-004); `key_id` unique.

Transitions: `active → revoked` (superadmin revoke, or `replaced` on re-create) · `active → switched_off` (shop admin) · `active → active` (renew: new `expires_at`). Ended rows never return to active; turning access on again mints a new row (owner decision: superadmin may re-enable after switch-off).

## support_key_calls
| Column | Type | Rule |
|---|---|---|
| id | INTEGER PK | |
| support_key_id | INTEGER NOT NULL FK support_keys(id) | |
| target_tenant_id | INTEGER NOT NULL | |
| method | TEXT NOT NULL | |
| path | TEXT NOT NULL | path only, query string dropped (no PII in logs) |
| allowed | INTEGER NOT NULL | 0/1 |
| refusal_code | TEXT NULL | `SUPPORT_READ_ONLY`, `SUPPORT_DENIED_PATH`, `SUPPORT_EXPIRED`, … |
| created_at, updated_at | TEXT NOT NULL | |

Index `(target_tenant_id, created_at DESC)`. Pruned after 90 days by the existing daily maintenance job.

## Shop audit_log (existing table, per shop)
Actions: `SUPPORT_KEY_CREATED`, `SUPPORT_KEY_RENEWED`, `SUPPORT_KEY_REVOKED`, `SUPPORT_KEY_SWITCHED_OFF`, `SUPPORT_ACCESS_READ` (max one per shop per UTC day). Platform user ids go in `metadata`, never in the user FK column.

Both tables join `PLATFORM_ONLY_TABLES` in `tenantSplit.ts`; `create_db.sql` gets them too.
