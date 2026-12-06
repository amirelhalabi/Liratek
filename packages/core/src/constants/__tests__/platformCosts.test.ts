/**
 * Analytics costs — the pure money math behind "this month so far" per
 * service. Prices are Fly's and Cloudflare R2's published ones (sourced in
 * platformCosts.ts); every figure here is recomputed by hand in the comments.
 */
import {
  flyMachineMonthlyUsd,
  estimateFlyMonth,
  estimateR2Month,
  sumVercelCharges,
  monthWindow,
  COST_SERVICES,
} from "../platformCosts.js";

// Dec 2026 has 31 days; 6 Dec 12:00 UTC = 5.5 days elapsed.
const NOW = "2026-12-06T12:00:00.000Z";

describe("monthWindow", () => {
  it("UTC month start, days in month and days elapsed", () => {
    expect(monthWindow(NOW)).toEqual({
      start: "2026-12-01T00:00:00.000Z",
      end: "2027-01-01T00:00:00.000Z",
      daysInMonth: 31,
      daysElapsed: 5.5,
    });
  });
});

describe("flyMachineMonthlyUsd (30-day price, Fly's presets)", () => {
  it.each([
    // shared: 0.69 per CPU + $6 per GB → 256 MB 0.69+1.5 = 2.19; 1 GB 6.69
    [{ cpuKind: "shared", cpus: 1, memoryMb: 256, region: "iad" }, 2.19],
    [{ cpuKind: "shared", cpus: 1, memoryMb: 1024, region: "iad" }, 6.69],
    // performance: 21 per CPU + $6 per GB → 1x 2 GB = 33
    [{ cpuKind: "performance", cpus: 1, memoryMb: 2048, region: "iad" }, 33],
    // Frankfurt costs 7.73/6.70 of Ashburn → 6.69 × 1.15373 = 7.72
    [{ cpuKind: "shared", cpus: 1, memoryMb: 1024, region: "fra" }, 7.72],
  ] as const)("%o → $%s", (guest, usd) => {
    expect(flyMachineMonthlyUsd(guest)).toBeCloseTo(usd, 2);
  });
});

describe("estimateFlyMonth", () => {
  it("running machine since before the month + a 3 GB volume", () => {
    const e = estimateFlyMonth(
      {
        machines: [
          {
            id: "m1",
            state: "started",
            createdAt: "2026-10-01T00:00:00Z",
            guest: {
              cpuKind: "shared",
              cpus: 1,
              memoryMb: 1024,
              region: "iad",
            },
          },
        ],
        volumes: [{ id: "v1", sizeGb: 3 }],
      },
      NOW,
    );
    // machine 6.69/30 per day × 5.5 days = 1.2265; volume 0.45/30 × 5.5 = 0.0825
    expect(e.monthToDateUsd).toBeCloseTo(1.31, 2);
    // full month: (6.69 + 0.45) × 31/30 = 7.378
    expect(e.projectedUsd).toBeCloseTo(7.38, 2);
    expect(e.breakdown.map((b) => b.label)).toEqual([
      "Machine m1 (shared-cpu-1x, 1 GB)",
      "Volume v1 (3 GB)",
    ]);
  });

  it("a stopped machine costs nothing in the estimate; one created this month counts from creation", () => {
    const e = estimateFlyMonth(
      {
        machines: [
          {
            id: "old",
            state: "stopped",
            createdAt: "2026-01-01T00:00:00Z",
            guest: {
              cpuKind: "shared",
              cpus: 1,
              memoryMb: 1024,
              region: "iad",
            },
          },
          {
            id: "new",
            state: "started",
            createdAt: "2026-12-05T12:00:00Z",
            guest: {
              cpuKind: "shared",
              cpus: 1,
              memoryMb: 1024,
              region: "iad",
            },
          },
        ],
        volumes: [],
      },
      NOW,
    );
    // only "new", 1 day: 6.69/30 = 0.223
    expect(e.monthToDateUsd).toBeCloseTo(0.22, 2);
  });
});

describe("estimateR2Month (R2 Standard, free tier applied)", () => {
  it("under the free tier costs $0", () => {
    const e = estimateR2Month(
      { dailyPeakGb: [1, 1, 1], classA: 1000, classB: 5000, currentGb: 1 },
      NOW,
    );
    expect(e.monthToDateUsd).toBe(0);
    expect(e.projectedUsd).toBe(0);
  });

  it("Class A over 1 M is billed per started million at $4.50", () => {
    // 1.5 M Class A in 5.5 days → MTD over by 0.5 M → rounded up to 1 M → $4.50
    const e = estimateR2Month(
      { dailyPeakGb: [], classA: 1_500_000, classB: 0, currentGb: 0 },
      NOW,
    );
    expect(e.monthToDateUsd).toBe(4.5);
    // projected: 1.5 M × 31/5.5 = 8.4545 M → over 7.4545 M → 8 M × 4.50 = 36
    expect(e.projectedUsd).toBe(36);
  });

  it("storage: average daily peak over 30 days, 10 GB-month free", () => {
    // 20 GB on each of 6 days = 120 GB-days = 4 GB-month MTD → under 10 free
    const e = estimateR2Month(
      {
        dailyPeakGb: [20, 20, 20, 20, 20, 20],
        classA: 0,
        classB: 0,
        currentGb: 20,
      },
      NOW,
    );
    expect(e.monthToDateUsd).toBe(0);
    // projected: 20 GB all month = 20 × 31/30 = 20.67 GB-month → 10.67 over × 0.015 = 0.16
    expect(e.projectedUsd).toBeCloseTo(0.16, 2);
  });
});

describe("sumVercelCharges", () => {
  it("sums BilledCost (number or string) per product, skipping blank lines", () => {
    const jsonl = [
      JSON.stringify({
        BilledCost: "2.5",
        ChargeDescription: "Edge Requests",
        BillingCurrency: "USD",
      }),
      "",
      JSON.stringify({
        BilledCost: 1,
        ChargeDescription: "Edge Requests",
        BillingCurrency: "USD",
      }),
      JSON.stringify({
        BilledCost: "20",
        ChargeDescription: "Pro Plan",
        BillingCurrency: "USD",
      }),
    ].join("\n");
    const s = sumVercelCharges(jsonl);
    expect(s.totalUsd).toBe(23.5);
    expect(s.breakdown).toEqual([
      { label: "Pro Plan", usd: 20 },
      { label: "Edge Requests", usd: 3.5 },
    ]);
  });

  it("refuses a non-USD line rather than adding mixed currencies", () => {
    expect(() =>
      sumVercelCharges(
        JSON.stringify({ BilledCost: 1, BillingCurrency: "EUR" }),
      ),
    ).toThrow(/USD/);
  });
});

describe("COST_SERVICES", () => {
  it("lists Fly, Vercel and Cloudflare with their billing pages", () => {
    expect(COST_SERVICES.map((s) => s.id)).toEqual([
      "fly",
      "vercel",
      "cloudflare",
    ]);
    for (const s of COST_SERVICES) expect(s.link).toMatch(/^https:\/\//);
  });
});
