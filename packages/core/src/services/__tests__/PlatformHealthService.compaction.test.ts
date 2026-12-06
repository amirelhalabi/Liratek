/**
 * LIRA-412 follow-up — storing health results efficiently (owner decision
 * 2026-12-06, option B): results older than an hour are merged into one row
 * per 15 minutes, and after a day into one row per 4 hours, but only runs of
 * the SAME status (and, for grey, the same failure kind), never a manual
 * "Check now" row and never the three daily checks. A change of status keeps
 * its own row, so a problem keeps its exact time.
 *
 * What must not change: the Analytics charts (7-day strip, healthy share,
 * 24-hour line), the newest card and the app's "3 timeouts in a row" rule
 * (both read the last hour), and the total number of checks counted.
 *
 * Real repository over an in-memory database built from create_db.sql.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setDatabaseResolver, closeDatabase } from "../../db/connection.js";
import { resetTenantContext } from "../../db/tenantContext.js";
import {
  getHealthCheckResultRepository,
  resetHealthCheckResultRepository,
  type HealthCheckResultRepository,
} from "../../repositories/HealthCheckResultRepository.js";
import { PlatformHealthService } from "../PlatformHealthService.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);

const NOW = "2026-12-06T12:02:00.000Z";
const NOW_MS = Date.parse(NOW);
const MIN = 60_000;

let db: Database.Database;
let repo: HealthCheckResultRepository;

beforeEach(() => {
  resetHealthCheckResultRepository();
  db = new Database(":memory:");
  db.exec(CREATE_DB_SQL);
  setDatabaseResolver(() => db);
  repo = getHealthCheckResultRepository();
});

afterEach(() => {
  setDatabaseResolver(null);
  closeDatabase();
  resetTenantContext();
  db.close();
});

const iso = (ms: number) => new Date(ms).toISOString();

/** Eight days of results, every 5 minutes, with problems in them. */
function seed(): void {
  const start = NOW_MS - 8 * 24 * 60 * MIN;
  let i = 0;
  for (let ms = start; ms <= NOW_MS - MIN; ms += 5 * MIN, i++) {
    const ageH = (NOW_MS - ms) / (60 * MIN);
    // app: green, except a red run, a timeout run and a not-connected run
    // next to each other (same grey, different reasons).
    let status: "green" | "red" | "grey" = "green";
    let summary = `Up — ${300 + (i % 50)} ms, database v238`;
    let details: string | null = JSON.stringify({ ms: 300 + (i % 50) });
    let value: number | null = 300 + (i % 50);
    if (ageH > 50 && ageH <= 50.25) {
      status = "red";
      summary = "Down — HTTP 502";
      value = null;
    } else if (ageH > 30 && ageH <= 30.5) {
      status = "grey";
      summary = "Timed out after 10 s";
      details = JSON.stringify({ failure: "timeout" });
      value = null;
    } else if (ageH > 29.5 && ageH <= 30) {
      status = "grey";
      summary = "Not connected — set X";
      details = JSON.stringify({ failure: "not_connected" });
      value = null;
    }
    repo.insert({
      checkId: "app",
      status,
      value,
      summary,
      detailsJson: details,
      trigger: "schedule",
      durationMs: 300,
      checkedAt: iso(ms),
    });
    // fly_machine: graded on the machine count, charted on memory %.
    repo.insert({
      checkId: "fly_machine",
      status: "green",
      value: 1,
      summary: "1 machine running",
      detailsJson: JSON.stringify({ memoryUsedPct: 40 + (i % 17) }),
      trigger: "schedule",
      durationMs: 100,
      checkedAt: iso(ms),
    });
  }
  // A manual "Check now" two days ago, and a daily check.
  repo.insert({
    checkId: "app",
    status: "green",
    value: 333,
    summary: "Up — 333 ms (manual)",
    detailsJson: null,
    trigger: "manual",
    durationMs: 333,
    checkedAt: iso(NOW_MS - 48 * 60 * MIN + 2 * MIN),
  });
  for (let d = 1; d <= 8; d++) {
    repo.insert({
      checkId: "domain",
      status: "green",
      value: 300 - d,
      summary: `${300 - d} days left`,
      detailsJson: null,
      trigger: "schedule",
      durationMs: 50,
      checkedAt: iso(NOW_MS - d * 24 * 60 * MIN),
    });
  }
}

const count = (checkId: string) =>
  (db.prepare("SELECT COUNT(*) AS n FROM health_check_results WHERE check_id = ?").get(checkId) as { n: number }).n;

const samples = (checkId: string) =>
  (
    db
      .prepare("SELECT SUM(sample_count) AS n FROM health_check_results WHERE check_id = ?")
      .get(checkId) as { n: number }
  ).n;

describe("health result compaction", () => {
  it("cuts the rows ~15× and leaves the charts exactly as they were", () => {
    seed();
    const svc = new PlatformHealthService(repo);
    const before = svc.trends(NOW);
    const appRows = count("app");
    const appSamples = samples("app");
    const lastHour = repo.recent("app", 12).map((r) => [r.id, r.checked_at, r.status]);

    svc.compact(NOW);

    // About 12 raw + 92 quarter-hours + 6 × 7 four-hour rows, plus the
    // rows the status changes keep apart.
    expect(appRows).toBeGreaterThan(2000);
    expect(count("app")).toBeLessThan(appRows / 10);
    expect(count("fly_machine")).toBeLessThan(appRows / 10);
    // Every check is still counted once.
    expect(samples("app")).toBe(appSamples);
    // The last hour is untouched (newest card, 3-timeouts rule).
    expect(repo.recent("app", 12).map((r) => [r.id, r.checked_at, r.status])).toEqual(lastHour);
    // Daily checks are never merged.
    expect(count("domain")).toBe(8);

    expect(svc.trends(NOW)).toEqual(before);
  });

  it("keeps problems, failure reasons and manual runs apart, with their times", () => {
    seed();
    const svc = new PlatformHealthService(repo);
    svc.compact(NOW);
    const history = svc.history("app", 7, NOW);

    const red = history.filter((h) => h.status === "red");
    expect(red.reduce((s, h) => s + h.sampleCount, 0)).toBe(3);
    expect(red.every((h) => h.summary === "Down — HTTP 502")).toBe(true);

    const greys = history.filter((h) => h.status === "grey").map((h) => h.summary);
    expect(greys).toContain("Timed out after 10 s");
    expect(greys).toContain("Not connected — set X");

    const manual = history.filter((h) => h.trigger === "manual");
    expect(manual).toHaveLength(1);
    expect(manual[0]).toMatchObject({ sampleCount: 1, summary: "Up — 333 ms (manual)" });

    // A merged row says when its run started and its lowest figure.
    const merged = history.find((h) => h.sampleCount > 1 && h.status === "green")!;
    expect(Date.parse(merged.firstCheckedAt!)).toBeLessThan(Date.parse(merged.checkedAt));
    expect(merged.valueMin!).toBeLessThanOrEqual(merged.value!);
  });

  it("running it again changes nothing", () => {
    seed();
    const svc = new PlatformHealthService(repo);
    svc.compact(NOW);
    const rows = db.prepare("SELECT * FROM health_check_results ORDER BY id").all();
    expect(svc.compact(NOW)).toBe(0);
    expect(db.prepare("SELECT * FROM health_check_results ORDER BY id").all()).toEqual(rows);
  });

  it("two problems inside one block stay two rows, with no overlapping times", () => {
    // green, red, green, red every 5 min inside one 4-hour block (2 days
    // ago) and inside one 15-minute block (3 hours ago).
    const pattern = ["green", "red", "green", "red", "green"] as const;
    for (const base of [NOW_MS - 48 * 60 * MIN, NOW_MS - 3 * 60 * MIN]) {
      const blockStart = Math.floor(base / (15 * MIN)) * 15 * MIN;
      pattern.forEach((status, k) => {
        for (let j = 0; j < 2; j++) {
          // two results per step: 10 rows over ~50 s steps inside 15 min
          repo.insert({
            checkId: "app",
            status,
            value: status === "green" ? 300 : null,
            summary: status === "green" ? "Up" : "Down — HTTP 502",
            detailsJson: null,
            trigger: "schedule",
            durationMs: 300,
            checkedAt: iso(blockStart + (k * 2 + j) * 80_000),
          });
        }
      });
    }
    const svc = new PlatformHealthService(repo);
    svc.compact(NOW);

    expect(count("app")).toBe(2 * pattern.length);
    const overlaps = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM health_check_results a JOIN health_check_results b
             ON a.check_id = b.check_id AND a.id <> b.id
            AND COALESCE(a.first_checked_at, a.checked_at) < b.checked_at
            AND COALESCE(b.first_checked_at, b.checked_at) < a.checked_at`,
        )
        .get() as { n: number }
    ).n;
    expect(overlaps).toBe(0);
    const red = svc.history("app", 7, NOW).filter((h) => h.status === "red");
    expect(red).toHaveLength(4);
    expect(red.every((h) => h.sampleCount === 2)).toBe(true);
  });
});
