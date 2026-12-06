/**
 * LIRA-412 phase 2 — the costs summary: every service in COST_SERVICES order,
 * a failing or slow fetcher only greys its own card, secrets never reach a
 * message, and the answer is cached for an hour.
 */
import { HealthProbeError } from "@liratek/core";
import { createCostsReader } from "../index";
import type { CostFetcher } from "../types";

const NOW = new Date("2026-12-06T12:00:00.000Z");

function reader(
  fetchers: Record<"fly" | "vercel" | "cloudflare", CostFetcher>,
  now = () => NOW,
) {
  return createCostsReader({
    fetchers,
    fetch: jest.fn(),
    env: { VERCEL_TOKEN: "sekret-token" },
    now,
    timeoutMs: 50,
  });
}

const ok =
  (usd: number): CostFetcher =>
  async () => ({
    monthToDateUsd: usd,
    projectedUsd: usd * 2,
    breakdown: [{ label: "x", usd }],
    note: "n",
  });

describe("costs reader", () => {
  it("lists every service, totals those with a figure, maps errors per card", async () => {
    const s = await reader({
      fly: ok(1.5),
      vercel: async () => {
        throw new HealthProbeError("unexpected", "HTTP 403 for sekret-token");
      },
      cloudflare: async () => {
        throw new HealthProbeError(
          "not_connected",
          "Not connected — set CLOUDFLARE_ANALYTICS_TOKEN",
        );
      },
    }).read();

    expect(s.month).toBe("2026-12");
    expect(s.services.map((v) => [v.id, v.status])).toEqual([
      ["fly", "ok"],
      ["vercel", "error"],
      ["cloudflare", "not_connected"],
    ]);
    expect(s.totalMonthToDateUsd).toBe(1.5);
    expect(s.services[0]).toMatchObject({
      source: "estimate",
      monthToDateUsd: 1.5,
      projectedUsd: 3,
      checkedAt: NOW.toISOString(),
    });
    expect(s.services[1]!.error).not.toContain("sekret-token");
    expect(s.services[1]!.monthToDateUsd).toBeNull();
    expect(s.services[2]!.error).toMatch(/CLOUDFLARE_ANALYTICS_TOKEN/);
  });

  it("a slow fetcher times out without holding the others", async () => {
    const s = await reader({
      fly: () => new Promise(() => {}),
      vercel: ok(20),
      cloudflare: ok(0),
    }).read();
    expect(s.services[0]).toMatchObject({
      status: "error",
      error: "Timed out",
    });
    expect(s.totalMonthToDateUsd).toBe(20);
  });

  it("a plain Error gives a generic message, never its text", async () => {
    const s = await reader({
      fly: async () => {
        throw new Error("socket hang up at 10.0.0.1");
      },
      vercel: ok(0),
      cloudflare: ok(0),
    }).read();
    expect(s.services[0]!.error).toBe("Could not be read");
  });

  it("caches for an hour; refresh forces a new read", async () => {
    let t = NOW.getTime();
    const fly = jest.fn(ok(1));
    const r = reader(
      { fly, vercel: ok(0), cloudflare: ok(0) },
      () => new Date(t),
    );
    await r.read();
    t += 59 * 60_000;
    await r.read();
    expect(fly).toHaveBeenCalledTimes(1);
    t += 2 * 60_000;
    await r.read();
    expect(fly).toHaveBeenCalledTimes(2);
    await r.read({ refresh: true });
    expect(fly).toHaveBeenCalledTimes(3);
  });
});
