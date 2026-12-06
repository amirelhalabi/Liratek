/**
 * Support Key Repository — PLATFORM-only (LIRA-411, migration v237).
 *
 * `support_keys`: the read-only support key of each shop (at most one
 * `active` row per shop — partial unique index). Only sha256(secret) is
 * stored. `support_key_calls`: one row per request made with a key.
 *
 * Platform scope is FORCED internally (`runWithoutTenant`), like
 * `ShopRestoresRepository`: the support-key middleware and the shop admin's
 * switch-off route run inside the shop's own `runWithTenant` scope, which in
 * `TENANT_DB_MODE=per-tenant` resolves to the shop's file — these rows must
 * outlive a shop restore and be visible to the superadmin panel, so they
 * never live there. The shop is named by `target_tenant_id` (NOT
 * `tenant_id`), always an explicit parameter.
 *
 * Every instant is a UTC ISO string supplied by the caller (rule 27) — no
 * clock here and no SQLite `datetime('now')`. State transitions are enforced
 * in the UPDATE's WHERE clause; each returns whether a row changed.
 *
 * SQL only — every policy question belongs to `SupportKeyService` (rule 13).
 */

import type Database from "better-sqlite3";
import { getDatabase } from "../db/connection.js";
import { runWithoutTenant } from "../db/tenantContext.js";

// =============================================================================
// Types
// =============================================================================

export type SupportKeyRowStatus = "active" | "revoked" | "switched_off";
export type SupportKeyRowEndedBy = "superadmin" | "shop_admin" | "replaced";

export interface SupportKeyRow {
  id: number;
  target_tenant_id: number;
  key_id: string;
  key_hash: string;
  status: SupportKeyRowStatus;
  expires_at: string;
  created_by: number;
  renewed_at: string | null;
  ended_at: string | null;
  ended_by_kind: SupportKeyRowEndedBy | null;
  ended_by_user_id: number | null;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupportKeyCallRow {
  id: number;
  support_key_id: number;
  target_tenant_id: number;
  method: string;
  path: string;
  allowed: 0 | 1;
  refusal_code: string | null;
  created_at: string;
  updated_at: string;
}

export interface InsertSupportKeyInput {
  targetTenantId: number;
  keyId: string;
  keyHash: string;
  expiresAt: string;
  createdBy: number;
  /** UTC ISO; also created_at / updated_at, and ended_at of a replaced key. */
  now: string;
}

export interface EndSupportKeyInput {
  status: Exclude<SupportKeyRowStatus, "active">;
  endedByKind: SupportKeyRowEndedBy;
  endedByUserId: number | null;
  now: string;
}

export interface InsertSupportKeyCallInput {
  supportKeyId: number;
  targetTenantId: number;
  method: string;
  path: string;
  allowed: boolean;
  refusalCode: string | null;
  now: string;
}

/** last_used_at is written at most this often per key. */
export const SUPPORT_KEY_TOUCH_INTERVAL_MS = 60_000;

const KEY_COLUMNS = `
  id, target_tenant_id, key_id, key_hash, status, expires_at, created_by,
  renewed_at, ended_at, ended_by_kind, ended_by_user_id, last_used_at,
  created_at, updated_at
`;

const CALL_COLUMNS = `
  id, support_key_id, target_tenant_id, method, path, allowed, refusal_code,
  created_at, updated_at
`;

// =============================================================================
// Repository
// =============================================================================

export class SupportKeyRepository {
  private get db(): Database.Database {
    return getDatabase();
  }

  /**
   * Inserts a new `active` key for the shop. Any active key of the same shop
   * is ended first as `revoked` / `replaced`, in ONE transaction, so a shop
   * never has two active keys (FR-004).
   */
  insertReplacingActive(data: InsertSupportKeyInput): SupportKeyRow {
    return runWithoutTenant(() => {
      const db = this.db;
      const tx = db.transaction((): number => {
        db.prepare(
          `UPDATE support_keys
              SET status = 'revoked', ended_at = ?, ended_by_kind = 'replaced',
                  ended_by_user_id = NULL, updated_at = ?
            WHERE target_tenant_id = ? AND status = 'active'`,
        ).run(data.now, data.now, data.targetTenantId);
        const result = db
          .prepare(
            `INSERT INTO support_keys
               (target_tenant_id, key_id, key_hash, status, expires_at,
                created_by, created_at, updated_at)
             VALUES (?, ?, ?, 'active', ?, ?, ?, ?)`,
          )
          .run(
            data.targetTenantId,
            data.keyId,
            data.keyHash,
            data.expiresAt,
            data.createdBy,
            data.now,
            data.now,
          );
        return Number(result.lastInsertRowid);
      });
      const id = tx();
      return this.getById(id)!;
    });
  }

  getById(id: number): SupportKeyRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(`SELECT ${KEY_COLUMNS} FROM support_keys WHERE id = ?`)
          .get(id) as SupportKeyRow | undefined) ?? null,
    );
  }

  /** The key by its public id (any status). */
  findByKeyId(keyId: string): SupportKeyRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(`SELECT ${KEY_COLUMNS} FROM support_keys WHERE key_id = ?`)
          .get(keyId) as SupportKeyRow | undefined) ?? null,
    );
  }

  /** The shop's `active` row, if any (it may be past its expiry). */
  findActiveForTenant(tenantId: number): SupportKeyRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(
            `SELECT ${KEY_COLUMNS} FROM support_keys
              WHERE target_tenant_id = ? AND status = 'active'
              ORDER BY id DESC LIMIT 1`,
          )
          .get(tenantId) as SupportKeyRow | undefined) ?? null,
    );
  }

  /** The shop's newest key row of any status — what the panel shows. */
  latestForTenant(tenantId: number): SupportKeyRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(
            `SELECT ${KEY_COLUMNS} FROM support_keys
              WHERE target_tenant_id = ?
              ORDER BY id DESC LIMIT 1`,
          )
          .get(tenantId) as SupportKeyRow | undefined) ?? null,
    );
  }

  /** The newest key row of every shop that ever had one (tenants list). */
  latestPerTenant(): SupportKeyRow[] {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            /* tenant-exempt: platform-only table; one row per shop for the superadmin tenants list */
            `SELECT ${KEY_COLUMNS} FROM support_keys
              WHERE id IN (SELECT MAX(id) FROM support_keys GROUP BY target_tenant_id)
              ORDER BY target_tenant_id`,
          )
          .all() as SupportKeyRow[],
    );
  }

  /** active → revoked | switched_off. */
  endActive(id: number, data: EndSupportKeyInput): boolean {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `UPDATE support_keys
                SET status = ?, ended_at = ?, ended_by_kind = ?,
                    ended_by_user_id = ?, updated_at = ?
              WHERE id = ? AND status = 'active'`,
          )
          .run(
            data.status,
            data.now,
            data.endedByKind,
            data.endedByUserId,
            data.now,
            id,
          ).changes === 1,
    );
  }

  /** active → active with a new expiry. */
  renew(id: number, data: { expiresAt: string; now: string }): boolean {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `UPDATE support_keys
                SET expires_at = ?, renewed_at = ?, updated_at = ?
              WHERE id = ? AND status = 'active'`,
          )
          .run(data.expiresAt, data.now, data.now, id).changes === 1,
    );
  }

  /**
   * Sets last_used_at = now unless it was already set less than
   * SUPPORT_KEY_TOUCH_INTERVAL_MS before `now` (one write per minute at
   * most, however busy the key is).
   */
  touchLastUsed(id: number, now: string): boolean {
    const threshold = new Date(
      Date.parse(now) - SUPPORT_KEY_TOUCH_INTERVAL_MS,
    ).toISOString();
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `UPDATE support_keys SET last_used_at = ?
              WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)`,
          )
          .run(now, id, threshold).changes === 1,
    );
  }

  insertCall(data: InsertSupportKeyCallInput): number {
    return runWithoutTenant(() =>
      Number(
        this.db
          .prepare(
            `INSERT INTO support_key_calls
               (support_key_id, target_tenant_id, method, path, allowed,
                refusal_code, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            data.supportKeyId,
            data.targetTenantId,
            data.method,
            data.path,
            data.allowed ? 1 : 0,
            data.refusalCode,
            data.now,
            data.now,
          ).lastInsertRowid,
      ),
    );
  }

  /** The shop's newest calls, newest first. */
  recentCalls(tenantId: number, limit: number): SupportKeyCallRow[] {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `SELECT ${CALL_COLUMNS} FROM support_key_calls
              WHERE target_tenant_id = ?
              ORDER BY created_at DESC, id DESC
              LIMIT ?`,
          )
          .all(tenantId, limit) as SupportKeyCallRow[],
    );
  }

  /** Allowed calls of the shop at or after `sinceIso`. */
  countAllowedCallsSince(tenantId: number, sinceIso: string): number {
    return runWithoutTenant(
      () =>
        (
          this.db
            .prepare(
              `SELECT COUNT(*) AS n FROM support_key_calls
                WHERE target_tenant_id = ? AND allowed = 1 AND created_at >= ?`,
            )
            .get(tenantId, sinceIso) as { n: number }
        ).n,
    );
  }

  /** Deletes every shop's calls older than `iso`; returns how many. */
  pruneCallsBefore(iso: string): number {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            /* tenant-exempt: platform-only table; cross-shop retention sweep */
            `DELETE FROM support_key_calls WHERE created_at < ?`,
          )
          .run(iso).changes,
    );
  }
}

let instance: SupportKeyRepository | null = null;

export function getSupportKeyRepository(): SupportKeyRepository {
  if (!instance) instance = new SupportKeyRepository();
  return instance;
}

export function resetSupportKeyRepository(): void {
  instance = null;
}
