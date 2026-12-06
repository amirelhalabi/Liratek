/**
 * LIRA-412 T007 — the platform health grading table (spec US3), defined
 * once in `constants/platformHealth.ts` (rule 14). Every check is graded at
 * each band edge; the reason names the figure and the threshold; Google has
 * no amber (research R2); the stale rule is "older than 2× the interval".
 */
import {
  HEALTH_CHECKS,
  HEALTH_CHECK_IDS,
  HEALTH_INTERVAL_MINUTES,
  gradeHealthCheck,
  isHealthCheckId,
  isHealthResultStale,
  overallHealthStatus,
  type HealthStatus,
} from "../platformHealth.js";

const status = (s: { status: HealthStatus }) => s.status;

describe("check definitions", () => {
  it("defines the 10 cards of spec US3, each once, with a link and an interval", () => {
    expect(HEALTH_CHECK_IDS).toEqual([
      "app",
      "fly_machine",
      "fly_volume",
      "backups",
      "shop_backups",
      "domain",
      "vercel",
      "github_ci",
      "google_signin",
      "shops",
    ]);
    expect(HEALTH_CHECKS.map((c) => c.id)).toEqual([...HEALTH_CHECK_IDS]);
    for (const c of HEALTH_CHECKS) {
      expect(c.link).toMatch(/^https:\/\//);
      expect(c.label.length).toBeGreaterThan(0);
      expect(c.service.length).toBeGreaterThan(0);
    }
    expect(HEALTH_INTERVAL_MINUTES).toEqual({ fast: 5, slow: 1440 });
    const slow = HEALTH_CHECKS.filter((c) => c.interval === "slow").map((c) => c.id);
    expect(slow).toEqual(["domain", "google_signin", "shops"]);
  });

  it("isHealthCheckId accepts only the known ids", () => {
    expect(isHealthCheckId("fly_volume")).toBe(true);
    expect(isHealthCheckId("nope")).toBe(false);
    expect(isHealthCheckId("__proto__")).toBe(false);
  });
});

describe("fly_volume — < 70 green, 70–85 amber, > 85 red", () => {
  it.each([
    [69.9, "green"],
    [70, "amber"],
    [85, "amber"],
    [85.1, "red"],
  ] as const)("%s%% → %s", (usedPct, expected) => {
    expect(status(gradeHealthCheck("fly_volume", { usedPct }))).toBe(expected);
  });

  it("names the figure and the threshold", () => {
    expect(gradeHealthCheck("fly_volume", { usedPct: 88 })).toEqual({
      status: "red",
      value: 88,
      summary: "Disk 88% used — over 85%",
    });
    expect(gradeHealthCheck("fly_volume", { usedPct: 78.4 }).summary).toBe(
      "Disk 78.4% used — over 70%",
    );
  });
});

describe("backups — lag < 15 green, 15–60 amber, > 60 red, none red", () => {
  it.each([
    [14, "green"],
    [15, "amber"],
    [60, "amber"],
    [61, "red"],
  ] as const)("%s min behind → %s", (lagMinutes, expected) => {
    expect(
      status(gradeHealthCheck("backups", { lagMinutes, ageMinutes: lagMinutes })),
    ).toBe(expected);
  });

  it("no backup at all is red", () => {
    const g = gradeHealthCheck("backups", { lagMinutes: null, ageMinutes: null });
    expect(g.status).toBe("red");
    expect(g.summary).toBe("No backup found");
  });

  it("names the lag and the threshold", () => {
    expect(
      gradeHealthCheck("backups", { lagMinutes: 75, ageMinutes: 80 }).summary,
    ).toBe("Backups 75 min behind — over 60 min");
  });
});

describe("shop_backups — all recent green, one late amber, one missing red", () => {
  it("all within 60 min is green", () => {
    const g = gradeHealthCheck("shop_backups", {
      shops: [
        { tenantId: 2, lagMinutes: 0 },
        { tenantId: 3, lagMinutes: 60 },
      ],
    });
    expect(g.status).toBe("green");
    expect(g.value).toBe(60);
  });

  it("one shop over 60 min behind is amber, naming it", () => {
    const g = gradeHealthCheck("shop_backups", {
      shops: [
        { tenantId: 2, lagMinutes: 0 },
        { tenantId: 3, lagMinutes: 61 },
      ],
    });
    expect(g.status).toBe("amber");
    expect(g.summary).toBe("Shop 3 backup 61 min behind — over 60 min");
  });

  it("one shop with no backup is red, even if another is late", () => {
    const g = gradeHealthCheck("shop_backups", {
      shops: [
        { tenantId: 2, lagMinutes: 500 },
        { tenantId: 7, lagMinutes: null },
      ],
    });
    expect(g.status).toBe("red");
    expect(g.summary).toBe("Shop 7 has no backup");
    expect(g.value).toBeNull();
  });
});

describe("domain — > 60 days green, 30–60 amber, < 30 red, missing record red", () => {
  it.each([
    [61, "green"],
    [60, "amber"],
    [30, "amber"],
    [29, "red"],
  ] as const)("%s days → %s", (daysLeft, expected) => {
    expect(status(gradeHealthCheck("domain", { daysLeft, missingRecords: [] }))).toBe(
      expected,
    );
  });

  it("a missing DNS record is red even with a far expiry", () => {
    const g = gradeHealthCheck("domain", {
      daysLeft: 300,
      missingRecords: ["api.liratek.shop"],
    });
    expect(g.status).toBe("red");
    expect(g.summary).toBe("DNS record missing: api.liratek.shop");
  });

  it("names the days and the threshold", () => {
    expect(gradeHealthCheck("domain", { daysLeft: 29, missingRecords: [] }).summary).toBe(
      "Domain expires in 29 days — under 30",
    );
  });

  // The expiry lookup can be refused (the .shop registry answers Fly 429)
  // while DNS is still checked: the card says so instead of going blank.
  it("unknown expiry with DNS fine is grey and names why", () => {
    const g = gradeHealthCheck("domain", {
      daysLeft: null,
      missingRecords: [],
      expiryError: "Unexpected answer — HTTP 429",
    });
    expect(g).toEqual({
      status: "grey",
      value: null,
      summary: "DNS records present; expiry date unknown — Unexpected answer — HTTP 429",
    });
  });

  it("a missing DNS record is red even when the expiry is unknown", () => {
    const g = gradeHealthCheck("domain", { daysLeft: null, missingRecords: ["www.liratek.shop"] });
    expect(g.status).toBe("red");
  });
});

describe("fly_machine — exactly one running, memory < 80 / 80–90 / > 90", () => {
  const one = { totalMachines: 1, runningMachines: 1 };
  it.each([
    [79.9, "green"],
    [80, "amber"],
    [90, "amber"],
    [90.1, "red"],
  ] as const)("memory %s%% → %s", (memoryUsedPct, expected) => {
    expect(status(gradeHealthCheck("fly_machine", { ...one, memoryUsedPct }))).toBe(
      expected,
    );
  });

  it("2 machines running is red with the single-writer reason", () => {
    const g = gradeHealthCheck("fly_machine", {
      totalMachines: 2,
      runningMachines: 2,
      memoryUsedPct: 40,
    });
    expect(g.status).toBe("red");
    expect(g.summary).toBe("2 machines running — SQLite needs exactly one");
  });

  it("a second (stopped) machine is still red: it could auto-start", () => {
    const g = gradeHealthCheck("fly_machine", {
      totalMachines: 2,
      runningMachines: 1,
      memoryUsedPct: 40,
    });
    expect(g.status).toBe("red");
    expect(g.summary).toBe("2 machines exist — SQLite needs exactly one");
  });

  it("no machine running is red", () => {
    expect(
      gradeHealthCheck("fly_machine", { totalMachines: 1, runningMachines: 0, memoryUsedPct: null }),
    ).toMatchObject({ status: "red", summary: "No machine running" });
  });

  it("unknown memory does not block green", () => {
    expect(status(gradeHealthCheck("fly_machine", { ...one, memoryUsedPct: null }))).toBe(
      "green",
    );
  });
});

describe("app — up + migrations at latest / slow > 2 s / down or behind", () => {
  const ok = { dbOk: true, currentVersion: 238, latestVersion: 238, httpStatus: 200 };
  it.each([
    [2000, "green"],
    [2001, "amber"],
  ] as const)("%s ms → %s", (latencyMs, expected) => {
    expect(status(gradeHealthCheck("app", { ...ok, latencyMs }))).toBe(expected);
  });

  it("migrations behind is red", () => {
    expect(
      gradeHealthCheck("app", { ...ok, currentVersion: 237, latencyMs: 100 }),
    ).toMatchObject({ status: "red", summary: "Database behind: v237 of v238" });
  });

  it("an HTTP error or no answer is red", () => {
    expect(status(gradeHealthCheck("app", { ...ok, httpStatus: 502, latencyMs: 100 }))).toBe(
      "red",
    );
    expect(status(gradeHealthCheck("app", { ...ok, httpStatus: null, latencyMs: null }))).toBe(
      "red",
    );
  });

  it("the database not answering is red", () => {
    expect(status(gradeHealthCheck("app", { ...ok, dbOk: false, latencyMs: 100 }))).toBe("red");
  });

  it("names the latency and the threshold when slow", () => {
    expect(gradeHealthCheck("app", { ...ok, latencyMs: 2400 }).summary).toBe(
      "Slow: 2.4 s — over 2 s",
    );
  });
});

describe("vercel — ready green / building > 15 min amber / failed red", () => {
  it.each([
    ["READY", 600, "green"],
    ["BUILDING", 15, "green"],
    ["BUILDING", 16, "amber"],
    ["QUEUED", 16, "amber"],
    ["ERROR", 1, "red"],
    ["CANCELED", 1, "red"],
  ] as const)("%s after %s min → %s", (state, ageMinutes, expected) => {
    expect(status(gradeHealthCheck("vercel", { state, ageMinutes }))).toBe(expected);
  });

  it("an unknown state is grey, never green", () => {
    expect(status(gradeHealthCheck("vercel", { state: "WEIRD", ageMinutes: 1 }))).toBe("grey");
  });
});

describe("github_ci — passed green / running > 30 min amber / failed red", () => {
  const run = (
    workflow: string,
    status: string,
    conclusion: string | null,
    runningMinutes = 5,
  ) => ({ workflow, status, conclusion, runningMinutes });

  it("both passed is green", () => {
    expect(
      status(
        gradeHealthCheck("github_ci", {
          runs: [run("ci.yml", "completed", "success"), run("deploy-api.yml", "completed", "success")],
        }),
      ),
    ).toBe("green");
  });

  it("running 30 min is green, 31 min amber", () => {
    expect(
      status(gradeHealthCheck("github_ci", { runs: [run("ci.yml", "in_progress", null, 30)] })),
    ).toBe("green");
    const g = gradeHealthCheck("github_ci", {
      runs: [run("ci.yml", "in_progress", null, 31)],
    });
    expect(g.status).toBe("amber");
    expect(g.summary).toBe("ci.yml running for 31 min — over 30 min");
  });

  it("a failure is red, naming the workflow", () => {
    const g = gradeHealthCheck("github_ci", {
      runs: [run("ci.yml", "completed", "success"), run("deploy-api.yml", "completed", "failure")],
    });
    expect(g.status).toBe("red");
    expect(g.summary).toBe("deploy-api.yml failed on main");
  });

  it("no runs at all is grey", () => {
    expect(status(gradeHealthCheck("github_ci", { runs: [] }))).toBe("grey");
  });
});

describe("google_signin — green / red only (no amber, research R2)", () => {
  it.each([
    [true, true, "green"],
    [false, true, "red"],
    [true, false, "red"],
  ] as const)("configured=%s reachable=%s → %s", (configured, reachable, expected) => {
    expect(status(gradeHealthCheck("google_signin", { configured, reachable }))).toBe(expected);
  });
});

describe("shops — < 2 days green, 2–7 amber, > 7 red", () => {
  const shop = (silentDays: number) => ({ tenantId: 4, name: "Cedar", silentDays });
  it.each([
    [1.9, "green"],
    [2, "amber"],
    [7, "amber"],
    [7.1, "red"],
  ] as const)("silent %s days → %s", (d, expected) => {
    expect(status(gradeHealthCheck("shops", { shops: [shop(d)] }))).toBe(expected);
  });

  it("names the shop, the days and the threshold", () => {
    expect(gradeHealthCheck("shops", { shops: [shop(9)] }).summary).toBe(
      "Cedar silent 9 days — over 7",
    );
  });

  it("no active shop is green", () => {
    expect(status(gradeHealthCheck("shops", { shops: [] }))).toBe("green");
  });
});

describe("stale and overall", () => {
  const T = "2026-12-06T10:00:00.000Z";
  const plus = (min: number) => new Date(Date.parse(T) + min * 60_000).toISOString();

  it("a fast result is stale after more than 10 minutes", () => {
    expect(isHealthResultStale(T, "fast", plus(10))).toBe(false);
    expect(isHealthResultStale(T, "fast", plus(10.01))).toBe(true);
  });

  it("a slow result is stale after more than 48 hours", () => {
    expect(isHealthResultStale(T, "slow", plus(2880))).toBe(false);
    expect(isHealthResultStale(T, "slow", plus(2881))).toBe(true);
  });

  it("overall: red > amber > grey > green; green only when every card is green", () => {
    expect(overallHealthStatus(["green", "green"])).toBe("green");
    expect(overallHealthStatus(["green", "grey"])).toBe("grey");
    expect(overallHealthStatus(["grey", "amber"])).toBe("amber");
    expect(overallHealthStatus(["amber", "red", "grey"])).toBe("red");
    expect(overallHealthStatus([])).toBe("grey");
  });
});
