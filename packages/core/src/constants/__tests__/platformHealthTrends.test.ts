/**
 * Analytics charts — buildHealthTrends() turns stored results into the
 * 7-day status strip, the share of healthy results and the 24-hour line
 * shown on each card. Pure: no database, no clock.
 */
import {
  buildHealthTrends,
  HEALTH_CHECK_GROUPS,
  HEALTH_CHECKS,
  HEALTH_TREND_CHARTS,
  type HealthTrendRow,
} from "../platformHealth.js";

const NOW = "2026-12-06T12:00:00.000Z";
const at = (minutesAgo: number) => new Date(Date.parse(NOW) - minutesAgo * 60_000).toISOString();
const row = (checkId: string, minutesAgo: number, status: HealthTrendRow["status"], metric: number | null = null): HealthTrendRow => ({
  checkId,
  status,
  metric,
  checkedAt: at(minutesAgo),
});

describe("buildHealthTrends", () => {
  it("answers one trend per check, in card order", () => {
    const trends = buildHealthTrends([], NOW);
    expect(trends.map((t) => t.id)).toEqual(HEALTH_CHECKS.map((c) => c.id));
  });

  it("fast check: 42 four-hour buckets, worst status per bucket, share of healthy results", () => {
    const rows = [
      row("app", 10, "green", 300),
      row("app", 20, "amber", 2500),
      row("app", 46 * 60, "red", null), // 46 h ago: bucket [48 h, 44 h) ago
      row("app", 46 * 60 + 5, "green", 400),
    ];
    const app = buildHealthTrends(rows, NOW).find((t) => t.id === "app")!;
    expect(app.buckets).toHaveLength(42);
    expect(app.buckets[41]!.status).toBe("amber"); // amber beats green
    expect(app.buckets[41]!.start).toBe(at(4 * 60));
    expect(app.buckets[41 - 11]!.status).toBe("red"); // red beats green in the same bucket
    expect(app.buckets[0]!.status).toBeNull();
    expect(app.healthyPct).toBe(50);
  });

  it("slow check: 7 daily buckets", () => {
    const domain = buildHealthTrends([row("domain", 60, "grey")], NOW).find((t) => t.id === "domain")!;
    expect(domain.buckets).toHaveLength(7);
    expect(domain.buckets[6]!.status).toBe("grey");
  });

  it("24-hour line: 15-minute steps, highest value per step, oldest first, only charted checks", () => {
    const rows = [
      row("fly_volume", 5, "green", 3.1),
      row("fly_volume", 7, "green", 3.4), // same 15-min step as 5 min ago
      row("fly_volume", 120, "green", 2.9),
      row("fly_volume", 25 * 60, "green", 9), // older than 24 h: strip only
      row("fly_volume", 40, "grey", null), // no value: skipped
      row("github_ci", 5, "green", 0),
    ];
    const trends = buildHealthTrends(rows, NOW);
    const vol = trends.find((t) => t.id === "fly_volume")!;
    expect(vol.series!.map((p) => p.v)).toEqual([2.9, 3.4]);
    expect(vol.series![0]!.t < vol.series![1]!.t).toBe(true);
    expect(trends.find((t) => t.id === "github_ci")!.series).toBeNull();
    expect(HEALTH_TREND_CHARTS.github_ci).toBeUndefined();
  });

  it("ignores rows older than 7 days; no rows = no share", () => {
    const shops = buildHealthTrends([row("shops", 8 * 24 * 60, "red")], NOW).find((t) => t.id === "shops")!;
    expect(shops.buckets.every((b) => b.status === null)).toBe(true);
    expect(shops.healthyPct).toBeNull();
  });
});

describe("HEALTH_CHECK_GROUPS", () => {
  it("puts every check in exactly one group, keeping card order inside a group", () => {
    const grouped = HEALTH_CHECK_GROUPS.flatMap((g) => g.checks);
    expect([...grouped].sort()).toEqual(HEALTH_CHECKS.map((c) => c.id).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
    for (const g of HEALTH_CHECK_GROUPS) {
      const order = HEALTH_CHECKS.map((c) => c.id).filter((id) => g.checks.includes(id));
      expect(g.checks).toEqual(order);
    }
  });
});
