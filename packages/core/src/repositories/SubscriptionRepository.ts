/**
 * Subscription Repository — control plane.
 *
 * Like `TenantRepository`, this deliberately does NOT extend
 * `BaseRepository`. `tenant_subscriptions` is control-plane data keyed BY
 * tenant, and every method here is reached before or outside a tenant
 * context: the write-block middleware runs on requests whose tenant is only
 * known from the JWT, the desktop check is keyed by a license key with no
 * tenant at all, and the lapse job sweeps every tenant at once. So the
 * `tenant_id` predicate is always an explicit PARAMETER, never ambient.
 *
 * `scripts/check-tenant-scoping.mjs`: every statement below either carries a
 * literal `tenant_id = ?` or is a deliberate cross-tenant sweep marked with a
 * `tenant-exempt` comment, matching how `TenantRepository` is treated.
 *
 * PRODUCTION_DATABASE_AND_HOSTING_PLAN.md § 12/B-D — every public method here
 * forces PLATFORM scope internally (`runWithoutTenant`), never trusting the
 * caller's ambient scope. `tenant_subscriptions` lives ONLY in the platform
 * database once `TENANT_DB_MODE=per-tenant` is set; a caller reached from
 * inside a shop's `runWithTenant(shopId)` scope (e.g. `GET
 * /api/subscription/status`, `ModuleService.filterByEntitlement`) must still
 * land on the platform file, not the shop's own. In `shared` mode
 * `runWithoutTenant()` still resolves to the one shared file, so this is a
 * no-op there — behaviour is unchanged (proven in
 * `SubscriptionRepository.platformScope.test.ts`).
 *
 * SQL only. Every policy question — what a lapse means, when grace ends, what
 * a NULL allowlist implies — belongs to `SubscriptionService` (rule 13).
 */

import type Database from "better-sqlite3";
import { getDatabase } from "../db/connection.js";
import { runWithoutTenant } from "../db/tenantContext.js";
import { DatabaseError } from "../utils/errors.js";
import { MODULE_SEED_ROWS } from "./TenantRepository.js";

// =============================================================================
// Types
// =============================================================================

/**
 * Where a subscription sits in its lifecycle.
 *
 * There is no `suspended`: never hard-locking is an owner decision, and
 * suspension for abuse is `tenants.status`, which gates login itself. These
 * three only ever decide what a shop may DO once it is already in.
 */
export type SubscriptionStatus = "active" | "grace" | "read_only";

export interface SubscriptionEntity {
  id: number;
  tenant_id: number;
  plan: string;
  status: SubscriptionStatus;
  current_period_end: string | null;
  grace_ends_at: string | null;
  license_key: string | null;
  /** RAW JSON text, or null for "every module". Parsed by the service. */
  entitled_modules: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  /**
   * v220 (LIRA-332): free trial. UTC `YYYY-MM-DD HH:MM:SS`; NULL = not on a
   * trial. What a trial MEANS (trial vs trial-ended, days left) is derived by
   * `SubscriptionService` from `trial_ends_at` and the clock, never stored.
   */
  trial_started_at: string | null;
  trial_ends_at: string | null;
}

export interface UpdateSubscriptionData {
  plan?: string;
  status?: SubscriptionStatus;
  current_period_end?: string | null;
  grace_ends_at?: string | null;
  license_key?: string | null;
  entitled_modules?: string | null;
  notes?: string | null;
  trial_started_at?: string | null;
  trial_ends_at?: string | null;
}

// =============================================================================
// Repository
// =============================================================================

export class SubscriptionRepository {
  /** Explicit override for tests only; default resolves live (§ 11.2). */
  private readonly _db?: Database.Database;

  constructor(db?: Database.Database) {
    this._db = db;
  }

  private get db(): Database.Database {
    return this._db ?? getDatabase();
  }

  private static readonly COLUMNS = `
    id, tenant_id, plan, status, current_period_end, grace_ends_at,
    license_key, entitled_modules, notes, created_at, updated_at,
    trial_started_at, trial_ends_at
  `;

  getByTenantId(tenantId: number): SubscriptionEntity | null {
    return runWithoutTenant(() => {
      try {
        const row = this.db
          .prepare(
            `SELECT ${SubscriptionRepository.COLUMNS}
               FROM tenant_subscriptions WHERE tenant_id = ?`,
          )
          .get(tenantId) as SubscriptionEntity | undefined;
        return row ?? null;
      } catch (error) {
        throw new DatabaseError("Failed to load subscription", {
          cause: error,
          entityId: tenantId,
        });
      }
    });
  }

  /**
   * Resolve a subscription from a desktop license key.
   *
   * Deliberately global by construction: the key IS the identity, so there is
   * no tenant to scope to until this returns. `idx_tenant_subscriptions_key`
   * is UNIQUE, so at most one row can match.
   */
  getByLicenseKey(key: string): SubscriptionEntity | null {
    return runWithoutTenant(() => {
      try {
        const row = this.db
          .prepare(
            `SELECT ${SubscriptionRepository.COLUMNS}
               FROM tenant_subscriptions
               /* tenant-exempt: the license key is the identity — no tenant
                  context exists until this lookup resolves one */
              WHERE license_key = ?`,
          )
          .get(key) as SubscriptionEntity | undefined;
        return row ?? null;
      } catch (error) {
        throw new DatabaseError("Failed to load subscription by license key", {
          cause: error,
        });
      }
    });
  }

  /**
   * v240: stamp "this shop's desktop app checked its licence just now"
   * (server clock, UTC, the same `YYYY-MM-DD HH:MM:SS` text as every other
   * activity time). A heartbeat, not an edit: `updated_at` is left alone.
   */
  markDesktopSeen(tenantId: number): void {
    runWithoutTenant(() => {
      try {
        this.db
          .prepare(
            `UPDATE tenant_subscriptions
                SET desktop_last_seen_at = datetime('now')
              WHERE tenant_id = ?`,
          )
          .run(tenantId);
      } catch (error) {
        throw new DatabaseError("Failed to record desktop check-in", {
          cause: error,
          entityId: tenantId,
        });
      }
    });
  }

  /** v240: every shop's last desktop check-in, by tenant id (only those seen). */
  listDesktopLastSeen(): Map<number, string> {
    return runWithoutTenant(() => {
      try {
        const rows = this.db
          .prepare(
            `SELECT tenant_id, desktop_last_seen_at
               FROM tenant_subscriptions
               /* tenant-exempt: platform-wide list for the super admin */
              WHERE desktop_last_seen_at IS NOT NULL`,
          )
          .all() as Array<{ tenant_id: number; desktop_last_seen_at: string }>;
        return new Map(rows.map((r) => [r.tenant_id, r.desktop_last_seen_at]));
      } catch (error) {
        throw new DatabaseError("Failed to list desktop check-ins", {
          cause: error,
        });
      }
    });
  }

  /**
   * Create the row for a tenant, or do nothing if one already exists.
   *
   * Idempotent on purpose: this is called from inside `provisionTenant()`'s
   * transaction, and a retried provisioning must not fail on the unique index
   * after the tenant row itself succeeded.
   */
  createForTenant(
    tenantId: number,
    data: UpdateSubscriptionData = {},
  ): SubscriptionEntity {
    return runWithoutTenant(() => {
      try {
        this.db
          .prepare(
            `INSERT INTO tenant_subscriptions
               (tenant_id, plan, status, current_period_end, grace_ends_at,
                license_key, entitled_modules, notes, trial_started_at,
                trial_ends_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(tenant_id) DO NOTHING`,
          )
          .run(
            tenantId,
            data.plan ?? "standard",
            data.status ?? "active",
            data.current_period_end ?? null,
            data.grace_ends_at ?? null,
            data.license_key ?? null,
            data.entitled_modules ?? null,
            data.notes ?? null,
            data.trial_started_at ?? null,
            data.trial_ends_at ?? null,
          );

        // getByTenantId() also calls runWithoutTenant() — nesting is safe
        // (the inner scope's bypass extent ends when its callback returns).
        const row = this.getByTenantId(tenantId);
        if (!row) {
          // Neither inserted nor found: the caller would otherwise carry on
          // with a tenant that has no commercial state and no error to
          // explain it.
          throw new DatabaseError(
            "Subscription row missing immediately after insert",
            { entityId: tenantId },
          );
        }
        return row;
      } catch (error) {
        if (error instanceof DatabaseError) throw error;
        throw new DatabaseError("Failed to create subscription", {
          cause: error,
          entityId: tenantId,
        });
      }
    });
  }

  /**
   * Removes the subscription row for `tenantId`. Used by the per-tenant-mode
   * tenant-storage provisioner (`backend/src/database/
   * perTenantStorageProvisioner.ts`) to roll back a failed provisioning
   * attempt (§ 12.2's two-step create) and, on delete, to remove the
   * platform row after the tenant's own database file has already been
   * archived (B-D4). `runWithoutTenant`-wrapped for the same reason
   * `createForTenant` is: this table is control-plane, global by nature, and
   * a caller should not need to already be in a bypass scope for this one
   * write to land in the right (platform) place.
   */
  deleteForTenant(tenantId: number): void {
    runWithoutTenant(() => {
      try {
        this.db
          .prepare(`DELETE FROM tenant_subscriptions WHERE tenant_id = ?`)
          .run(tenantId);
      } catch (error) {
        throw new DatabaseError("Failed to delete tenant subscription row", {
          cause: error,
          entityId: tenantId,
        });
      }
    });
  }

  /**
   * Patch a subscription. Only the keys PRESENT in `data` are written, so a
   * caller changing `status` cannot accidentally blank `entitled_modules` --
   * which, given NULL means "every module", would silently hand a shop the
   * whole app.
   */
  update(
    tenantId: number,
    data: UpdateSubscriptionData,
  ): SubscriptionEntity | null {
    const sets: string[] = [];
    const params: unknown[] = [];

    const assign = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      params.push(value);
    };

    if (data.plan !== undefined) assign("plan", data.plan);
    if (data.status !== undefined) assign("status", data.status);
    if (data.current_period_end !== undefined)
      assign("current_period_end", data.current_period_end);
    if (data.grace_ends_at !== undefined)
      assign("grace_ends_at", data.grace_ends_at);
    if (data.license_key !== undefined) assign("license_key", data.license_key);
    if (data.entitled_modules !== undefined)
      assign("entitled_modules", data.entitled_modules);
    if (data.notes !== undefined) assign("notes", data.notes);
    if (data.trial_started_at !== undefined)
      assign("trial_started_at", data.trial_started_at);
    if (data.trial_ends_at !== undefined)
      assign("trial_ends_at", data.trial_ends_at);

    if (sets.length === 0) return this.getByTenantId(tenantId);

    return runWithoutTenant(() => {
      try {
        this.db
          .prepare(
            `UPDATE tenant_subscriptions
                SET ${sets.join(", ")}, updated_at = CURRENT_TIMESTAMP
              WHERE tenant_id = ?`,
          )
          .run(...params, tenantId);
        return this.getByTenantId(tenantId);
      } catch (error) {
        throw new DatabaseError("Failed to update subscription", {
          cause: error,
          entityId: tenantId,
        });
      }
    });
  }

  /**
   * LIRA-364 — the shop's opt-in features, RAW JSON text (NULL = none).
   * Read and written on their own, behind a column check, so a connection
   * older than v228 (or a hand-built test table) reads "none" instead of
   * failing every subscription query.
   */
  getEnabledFeatures(tenantId: number): string | null {
    return runWithoutTenant(() => {
      if (!this._hasEnabledFeaturesColumn()) return null;
      const row = this.db
        .prepare(
          `SELECT enabled_features FROM tenant_subscriptions WHERE tenant_id = ?`,
        )
        .get(tenantId) as { enabled_features: string | null } | undefined;
      return row?.enabled_features ?? null;
    });
  }

  /** LIRA-364 — replace the opt-in feature list. Returns false without a row. */
  setEnabledFeatures(tenantId: number, json: string | null): boolean {
    return runWithoutTenant(() => {
      if (!this._hasEnabledFeaturesColumn()) {
        throw new DatabaseError("Opt-in features need migration v228");
      }
      const res = this.db
        .prepare(
          `UPDATE tenant_subscriptions SET enabled_features = ?, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ?`,
        )
        .run(json, tenantId);
      return res.changes > 0;
    });
  }

  private _hasEnabledFeaturesColumn(): boolean {
    const cols = this.db
      .prepare(`PRAGMA table_info(tenant_subscriptions)`)
      .all() as { name: string }[];
    return cols.some((c) => c.name === "enabled_features");
  }

  /**
   * Every subscription, for the control-plane list and the lapse sweep.
   *
   * Joined to `tenants` for the name/slug so the admin screen does not fan out
   * one query per row.
   */
  listAll(): (SubscriptionEntity & {
    tenant_name: string;
    tenant_slug: string;
    tenant_created_at: string;
  })[] {
    return runWithoutTenant(() => {
      try {
        return this.db
          .prepare(
            `SELECT s.id, s.tenant_id, s.plan, s.status, s.current_period_end,
                    s.grace_ends_at, s.license_key, s.entitled_modules, s.notes,
                    s.created_at, s.updated_at, s.trial_started_at,
                    s.trial_ends_at,
                    t.name AS tenant_name, t.slug AS tenant_slug,
                    t.created_at AS tenant_created_at
               FROM tenant_subscriptions s
               /* tenant-exempt: control-plane sweep across every tenant */
               JOIN tenants t ON t.id = s.tenant_id
              ORDER BY t.name COLLATE NOCASE`,
          )
          .all() as (SubscriptionEntity & {
          tenant_name: string;
          tenant_slug: string;
          tenant_created_at: string;
        })[];
      } catch (error) {
        throw new DatabaseError("Failed to list subscriptions", {
          cause: error,
        });
      }
    });
  }

  /**
   * Every module key that can be sold, for the owner's plan editor.
   *
   * Derived from `MODULE_SEED_ROWS` (`TenantRepository.ts`) — the single TS
   * constant that is already the real catalogue for freshly-provisioned
   * tenants (rule 14) — rather than querying each shop's own `modules`
   * table. Two reasons this moved off SQL, both from
   * PRODUCTION_DATABASE_AND_HOSTING_PLAN.md § 12/12.2: (a) per-tenant DB mode
   * gives this repository no single `modules` table to query at all — each
   * shop has its own file; (b) even in shared mode, a module added AFTER a
   * tenant was provisioned only reaches that tenant's `modules` row via a
   * migration's `INSERT OR IGNORE` — an old per-shop query could still omit
   * a module every EXISTING tenant's row predates. The constant is always
   * current.
   *
   * No DISTINCT/dedup needed: unlike the per-tenant `modules` table (one row
   * per key PER TENANT), `MODULE_SEED_ROWS` already holds exactly one row
   * per key.
   */
  listSellableModuleKeys(): string[] {
    return runWithoutTenant(() => {
      try {
        return MODULE_SEED_ROWS.filter((row) => row.isSystem === 0)
          .map((row) => row.key)
          .sort();
      } catch (error) {
        throw new DatabaseError("Failed to list sellable modules", {
          cause: error,
        });
      }
    });
  }
  /**
   * Subscriptions whose period has run out but that are still `active`, and
   * ones whose grace has run out but that are still `grace`.
   *
   * The date comparison is SQL-side so the sweep does not load every row, but
   * the BOUNDARY is passed in rather than using `datetime('now')`: the service
   * owns the clock, which is what makes the lapse job testable without
   * waiting seven days.
   */
  findLapsed(nowIso: string): {
    toGrace: SubscriptionEntity[];
    toReadOnly: SubscriptionEntity[];
  } {
    return runWithoutTenant(() => {
      try {
        const select = (where: string) =>
          this.db
            .prepare(
              `SELECT ${SubscriptionRepository.COLUMNS}
                 FROM tenant_subscriptions
                 /* tenant-exempt: control-plane sweep across every tenant */
                WHERE ${where}`,
            )
            .all(nowIso) as SubscriptionEntity[];

        return {
          toGrace: select(
            `status = 'active'
               AND current_period_end IS NOT NULL
               AND current_period_end <= ?`,
          ),
          toReadOnly: select(
            `status = 'grace'
               AND grace_ends_at IS NOT NULL
               AND grace_ends_at <= ?`,
          ),
        };
      } catch (error) {
        throw new DatabaseError("Failed to find lapsed subscriptions", {
          cause: error,
        });
      }
    });
  }
}

// =============================================================================
// Singleton
// =============================================================================

let instance: SubscriptionRepository | null = null;

export function getSubscriptionRepository(): SubscriptionRepository {
  if (!instance) {
    instance = new SubscriptionRepository();
  }
  return instance;
}

export function resetSubscriptionRepository(): void {
  instance = null;
}
