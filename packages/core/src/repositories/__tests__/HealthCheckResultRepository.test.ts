/**
 * HealthCheckResultRepository (LIRA-412, T009) — rows of the PLATFORM-only
 * `health_check_results` table (v238).
 *
 * Two real in-memory files wired through the `setDatabaseResolver()` +
 * `runWithTenant` seam the web backend installs in per-tenant mode: a call
 * made from INSIDE shop 5's scope must still land in — and be read from —
 * the platform file.
 *
 * Guards: insert; latest row per check; history since an instant, newest
 * first; the newest N rows of one check; prune before an instant.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setDatabaseResolver, closeDatabase } from "../../db/connection.js";
import {
  runWithTenant,
  getCurrentTenantId,
  resetTenantContext,
} from "../../db/tenantContext.js";
import {
  getHealthCheckResultRepository,
  resetHealthCheckResultRepository,
  type InsertHealthCheckResultInput,
} from "../HealthCheckResultRepository.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(CREATE_DB_SQL);
  return db;
}

let platformDb: Database.Database;
let shopDb: Database.Database;

beforeEach(() => {
  resetHealthCheckResultRepository();
  platformDb = freshDb();
  shopDb = freshDb();
  setDatabaseResolver(() => {
    try {
      return getCurrentTenantId() === 5 ? shopDb : platformDb;
    } catch {
      return platformDb;
    }
  });
});

afterEach(() => {
  setDatabaseResolver(null);
  closeDatabase();
  resetTenantContext();
  platformDb.close();
  shopDb.close();
});

const repo = () => getHealthCheckResultRepository();

const row = (
  over: Partial<InsertHealthCheckResultInput> = {},
): InsertHealthCheckResultInput => ({
  checkId: "fly_volume",
  status: "green",
  value: 40,
  summary: "Disk 40% used",
  detailsJson: JSON.stringify({ path: "/data" }),
  trigger: "schedule",
  durationMs: 12,
  checkedAt: "2026-12-06T10:00:00.000Z",
  ...over,
});

const count = (db: Database.Database) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM health_check_results`).get() as { n: number }).n;

describe("HealthCheckResultRepository", () => {
  it("writes to the platform file even when called inside a shop scope", () => {
    const id = runWithTenant(5, () => repo().insert(row()));
    expect(id).toBeGreaterThan(0);
    expect(count(platformDb)).toBe(1);
    expect(count(shopDb)).toBe(0);
    const latest = runWithTenant(5, () => repo().recent("fly_volume", 5));
    expect(latest).toHaveLength(1);
    expect(latest[0]).toMatchObject({
      check_id: "fly_volume",
      status: "green",
      value: 40,
      summary: "Disk 40% used",
      details_json: '{"path":"/data"}',
      trigger: "schedule",
      duration_ms: 12,
      checked_at: "2026-12-06T10:00:00.000Z",
    });
    expect(latest[0]!.created_at).toBe("2026-12-06T10:00:00.000Z");
  });

  it("recent(id, 1) is the newest row of that check only", () => {
    repo().insert(row({ checkedAt: "2026-12-06T10:00:00.000Z", value: 40 }));
    repo().insert(row({ checkedAt: "2026-12-06T10:05:00.000Z", value: 41 }));
    repo().insert(row({ checkId: "backups", checkedAt: "2026-12-06T10:09:00.000Z", value: 3 }));
    expect(repo().recent("fly_volume", 1).map((r) => r.value)).toEqual([41]);
    expect(repo().recent("backups", 1).map((r) => r.value)).toEqual([3]);
  });

  it("history returns one check's rows at or after an instant, newest first", () => {
    repo().insert(row({ checkedAt: "2026-11-28T10:00:00.000Z", value: 1 }));
    repo().insert(row({ checkedAt: "2026-11-30T10:00:00.000Z", value: 2 }));
    repo().insert(row({ checkedAt: "2026-12-06T10:00:00.000Z", value: 3 }));
    repo().insert(row({ checkId: "backups", checkedAt: "2026-12-06T10:00:00.000Z", value: 9 }));
    const h = repo().history("fly_volume", "2026-11-29T10:00:00.000Z");
    expect(h.map((r) => r.value)).toEqual([3, 2]);
  });

  it("recent returns the newest N rows of one check", () => {
    for (let i = 0; i < 5; i++) {
      repo().insert(row({ checkedAt: `2026-12-06T10:0${i}:00.000Z`, value: i }));
    }
    expect(repo().recent("fly_volume", 3).map((r) => r.value)).toEqual([4, 3, 2]);
  });

  it("pruneBefore deletes every check's rows older than the instant", () => {
    repo().insert(row({ checkedAt: "2026-11-01T10:00:00.000Z" }));
    repo().insert(row({ checkId: "backups", checkedAt: "2026-11-02T10:00:00.000Z" }));
    repo().insert(row({ checkedAt: "2026-12-06T10:00:00.000Z" }));
    expect(runWithTenant(5, () => repo().pruneBefore("2026-11-06T10:00:00.000Z"))).toBe(2);
    expect(count(platformDb)).toBe(1);
  });
  it("trendRowsSince returns every check's rows at or after an instant, oldest first, inside a shop scope too", () => {
    repo().insert(row({ checkedAt: "2026-11-28T10:00:00.000Z", value: 1 }));
    repo().insert(row({ checkId: "backups", checkedAt: "2026-12-06T10:05:00.000Z", value: 9 }));
    repo().insert(row({ checkedAt: "2026-12-06T10:00:00.000Z", value: 3 }));
    const rows = runWithTenant(5, () => repo().trendRowsSince("2026-11-29T10:00:00.000Z"));
    expect(rows.map((r) => [r.check_id, r.value])).toEqual([
      ["fly_volume", 3],
      ["backups", 9],
    ]);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      "check_id",
      "checked_at",
      "details_json",
      "first_checked_at",
      "sample_count",
      "status",
      "value",
    ]);
  });
});
