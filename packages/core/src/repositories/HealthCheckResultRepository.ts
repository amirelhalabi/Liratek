/**
 * Health Check Result Repository — PLATFORM-only (LIRA-412, migration v238).
 *
 * `health_check_results`: one row per run of a superadmin health check
 * (scheduled or "Check now"). About the platform itself, never one shop, so
 * there is no tenant column at all.
 *
 * Platform scope is FORCED internally (`runWithoutTenant`), like
 * `SupportKeyRepository`: in `TENANT_DB_MODE=per-tenant` a call made inside
 * some shop's scope would otherwise open that shop's file.
 *
 * Every instant is a UTC ISO string supplied by the caller (rule 27) — no
 * clock here and no SQLite `datetime('now')`. SQL only; grading, scrubbing
 * and the stale rule belong to `PlatformHealthService` (rule 13).
 */

import type Database from "better-sqlite3";
import { getDatabase } from "../db/connection.js";
import { runWithoutTenant } from "../db/tenantContext.js";
import type { HealthCheckTrigger, HealthStatus } from "../constants/platformHealth.js";

export interface HealthCheckResultRow {
  id: number;
  check_id: string;
  status: HealthStatus;
  value: number | null;
  summary: string;
  details_json: string | null;
  trigger: HealthCheckTrigger;
  duration_ms: number;
  checked_at: string;
  created_at: string;
  updated_at: string;
  /** v239: checks the row stands for (1 = a single check). */
  sample_count: number;
  /** v239: when a merged run started; null for a single check. */
  first_checked_at: string | null;
  /** v239: a merged row's lowest figure. */
  value_min: number | null;
}

export interface InsertHealthCheckResultInput {
  checkId: string;
  status: HealthStatus;
  value: number | null;
  summary: string;
  /** Already scrubbed of secrets by the service. */
  detailsJson: string | null;
  trigger: HealthCheckTrigger;
  durationMs: number;
  /** UTC ISO; also created_at / updated_at. */
  checkedAt: string;
}

export type HealthTrendSourceRow = Pick<
  HealthCheckResultRow,
  "check_id" | "status" | "value" | "details_json" | "checked_at" | "sample_count" | "first_checked_at"
>;

/** One merge: these rows become one row standing for all of them. */
export interface HealthResultMerge {
  ids: number[];
  status: HealthCheckResultRow["status"];
  value: number | null;
  valueMin: number | null;
  summary: string;
  detailsJson: string | null;
  durationMs: number;
  sampleCount: number;
  firstCheckedAt: string;
  checkedAt: string;
}

const COLUMNS = `
  id, check_id, status, value, summary, details_json, trigger, duration_ms,
  checked_at, created_at, updated_at, sample_count, first_checked_at, value_min
`;

export class HealthCheckResultRepository {
  private get db(): Database.Database {
    return getDatabase();
  }

  insert(data: InsertHealthCheckResultInput): number {
    return runWithoutTenant(() =>
      Number(
        this.db
          .prepare(
            `INSERT INTO health_check_results
               (check_id, status, value, summary, details_json, trigger,
                duration_ms, checked_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            data.checkId,
            data.status,
            data.value,
            data.summary,
            data.detailsJson,
            data.trigger,
            data.durationMs,
            data.checkedAt,
            data.checkedAt,
            data.checkedAt,
          ).lastInsertRowid,
      ),
    );
  }

  /** One check's rows at or after `sinceIso`, newest first. */
  history(checkId: string, sinceIso: string): HealthCheckResultRow[] {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `SELECT ${COLUMNS} FROM health_check_results
              WHERE check_id = ? AND checked_at >= ?
              ORDER BY checked_at DESC, id DESC`,
          )
          .all(checkId, sinceIso) as HealthCheckResultRow[],
    );
  }

  /** One check's newest `limit` rows, newest first. */
  recent(checkId: string, limit: number): HealthCheckResultRow[] {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `SELECT ${COLUMNS} FROM health_check_results
              WHERE check_id = ?
              ORDER BY checked_at DESC, id DESC
              LIMIT ?`,
          )
          .all(checkId, limit) as HealthCheckResultRow[],
    );
  }

  /**
   * Every check's rows at or after `sinceIso`, oldest first, with only the
   * columns the Analytics charts read (no summary text).
   */
  trendRowsSince(sinceIso: string): HealthTrendSourceRow[] {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            /* tenant-exempt: platform-only table; one read across all checks for the charts */
            `SELECT check_id, status, value, details_json, checked_at,
                    sample_count, first_checked_at
               FROM health_check_results
              WHERE checked_at >= ?
              ORDER BY checked_at ASC, id ASC`,
          )
          .all(sinceIso) as HealthTrendSourceRow[],
    );
  }

  /** One check's rows with `sinceIso <= checked_at < beforeIso`, oldest first. */
  rowsBetween(checkId: string, sinceIso: string, beforeIso: string): HealthCheckResultRow[] {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `SELECT ${COLUMNS} FROM health_check_results
              WHERE check_id = ? AND checked_at >= ? AND checked_at < ?
              ORDER BY checked_at ASC, id ASC`,
          )
          .all(checkId, sinceIso, beforeIso) as HealthCheckResultRow[],
    );
  }

  /**
   * Applies merges in one transaction: each merge's rows are deleted and one
   * row standing for them is written (always a scheduled result).
   */
  applyMerges(merges: readonly HealthResultMerge[]): void {
    if (merges.length === 0) return;
    runWithoutTenant(() => {
      const del = this.db.prepare(`DELETE FROM health_check_results WHERE id = ?`);
      const checkIdOf = this.db.prepare(`SELECT check_id FROM health_check_results WHERE id = ?`);
      const ins = this.db.prepare(
        `INSERT INTO health_check_results
           (check_id, status, value, summary, details_json, trigger, duration_ms,
            checked_at, created_at, updated_at, sample_count, first_checked_at, value_min)
         VALUES (?, ?, ?, ?, ?, 'schedule', ?, ?, ?, ?, ?, ?, ?)`,
      );
      this.db.transaction(() => {
        for (const m of merges) {
          const row = checkIdOf.get(m.ids[0]) as { check_id: string } | undefined;
          if (!row) continue;
          for (const id of m.ids) del.run(id);
          ins.run(
            row.check_id,
            m.status,
            m.value,
            m.summary,
            m.detailsJson,
            m.durationMs,
            m.checkedAt,
            m.checkedAt,
            m.checkedAt,
            m.sampleCount,
            m.firstCheckedAt,
            m.valueMin,
          );
        }
      })();
    });
  }

  /** Deletes every check's rows older than `iso`; returns how many. */
  pruneBefore(iso: string): number {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            /* tenant-exempt: platform-only table; retention sweep across all checks */
            `DELETE FROM health_check_results WHERE checked_at < ?`,
          )
          .run(iso).changes,
    );
  }
}

let instance: HealthCheckResultRepository | null = null;

export function getHealthCheckResultRepository(): HealthCheckResultRepository {
  if (!instance) instance = new HealthCheckResultRepository();
  return instance;
}

export function resetHealthCheckResultRepository(): void {
  instance = null;
}
