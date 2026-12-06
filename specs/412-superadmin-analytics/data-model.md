# Data Model: LIRA-412 (migration v238, platform.db only)

## health_check_results
| Column | Type | Rule |
|---|---|---|
| id | INTEGER PK | |
| check_id | TEXT NOT NULL | one of `app`, `fly_machine`, `fly_volume`, `backups`, `shop_backups`, `domain`, `vercel`, `github_ci`, `google_signin`, `shops` |
| status | TEXT NOT NULL | `green` \| `amber` \| `red` \| `grey` |
| value | REAL NULL | the key figure (%, minutes, days, count) |
| summary | TEXT NOT NULL | plain line shown on the card ("Disk 88% used — over 85%") |
| details_json | TEXT NULL | scrubbed probe details (no secrets), max 8 KB |
| trigger | TEXT NOT NULL | `schedule` \| `manual` |
| duration_ms | INTEGER NOT NULL | |
| checked_at | TEXT NOT NULL | UTC ISO |
| created_at, updated_at | TEXT NOT NULL | |

Index `(check_id, checked_at DESC)`. Pruned when older than 30 days.

**Derived (not stored)**: the card's shown status is the latest row's status, unless `now − checked_at > 2 × interval`, in which case it shows grey "stale since <time>". The overall line counts the cards shown red or amber.

## Check definitions (code, `constants/platformHealth.ts`, not a table)
`{ id, label, service, interval: "fast" | "slow", link, grade(value, details) }`. The thresholds are the spec's User Story 3 table, with the Google amber dropped (research R2).

Add to `PLATFORM_ONLY_TABLES`; mirror in `create_db.sql`.
