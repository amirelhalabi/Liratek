/**
 * LIRA-412 T011 — PlatformHealthService over a fake in-memory repository
 * (no SQL here, rule 13).
 *
 * Guards: record() grades and stores; a failed probe (timeout, missing
 * secret, unexpected answer, any error) is grey with a reason; details are
 * scrubbed by key AND by value and capped at 8 KB; summary() lists every
 * check (grey "No result yet" when never run), applies the stale rule and
 * counts attention; history() is capped at 7 days; prune() keeps 30 days;
 * three consecutive app timeouts are red; "Check now" is limited to once a
 * minute per check.
 */
import {
  PlatformHealthService,
  HealthProbeError,
  scrubHealthDetails,
  type HealthResultStore,
} from "../PlatformHealthService.js";
import type {
  HealthCheckResultRow,
  InsertHealthCheckResultInput,
} from "../../repositories/HealthCheckResultRepository.js";
import { HEALTH_CHECK_IDS } from "../../constants/platformHealth.js";

class FakeStore implements HealthResultStore {
  rows: HealthCheckResultRow[] = [];
  private nextId = 1;
  insert(d: InsertHealthCheckResultInput): number {
    const id = this.nextId++;
    this.rows.push({
      id,
      check_id: d.checkId,
      status: d.status,
      value: d.value,
      summary: d.summary,
      details_json: d.detailsJson,
      trigger: d.trigger,
      duration_ms: d.durationMs,
      checked_at: d.checkedAt,
      created_at: d.checkedAt,
      updated_at: d.checkedAt,
      sample_count: 1,
      first_checked_at: null,
      value_min: null,
    });
    return id;
  }
  // Compaction runs against the real repository (PlatformHealthService.compaction.test.ts).
  rowsBetween(): HealthCheckResultRow[] {
    return [];
  }
  applyMerges(): void {}
  private sorted(): HealthCheckResultRow[] {
    return [...this.rows].sort((a, b) =>
      a.checked_at === b.checked_at ? b.id - a.id : a.checked_at < b.checked_at ? 1 : -1,
    );
  }
  history(checkId: string, sinceIso: string): HealthCheckResultRow[] {
    return this.sorted().filter((r) => r.check_id === checkId && r.checked_at >= sinceIso);
  }
  recent(checkId: string, limit: number): HealthCheckResultRow[] {
    return this.sorted().filter((r) => r.check_id === checkId).slice(0, limit);
  }
  trendRowsSince(sinceIso: string) {
    return [...this.rows]
      .filter((r) => r.checked_at >= sinceIso)
      .sort((a, b) => (a.checked_at === b.checked_at ? a.id - b.id : a.checked_at < b.checked_at ? -1 : 1));
  }
  pruneBefore(iso: string): number {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.checked_at >= iso);
    return before - this.rows.length;
  }
}

const NOW = "2026-12-06T10:00:00.000Z";
const at = (min: number) => new Date(Date.parse(NOW) + min * 60_000).toISOString();
const SENTINEL = "sentinel-token-value-9f8e7d6c5b4a";

let store: FakeStore;
let svc: PlatformHealthService;

beforeEach(() => {
  store = new FakeStore();
  svc = new PlatformHealthService(store);
});

const opts = (over: Partial<{ now: string; secretValues: string[] }> = {}) => ({
  trigger: "schedule" as const,
  durationMs: 7,
  now: NOW,
  secretValues: [SENTINEL],
  ...over,
});

describe("record", () => {
  it("grades a probe value and stores it", () => {
    const view = svc.record(
      "fly_volume",
      { ok: true, value: { usedPct: 88 }, details: { path: "/data" } },
      opts(),
    );
    expect(view).toMatchObject({
      id: "fly_volume",
      status: "red",
      shownStatus: "red",
      stale: false,
      value: 88,
      summary: "Disk 88% used — over 85%",
      checkedAt: NOW,
      intervalMinutes: 5,
    });
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({
      check_id: "fly_volume",
      status: "red",
      value: 88,
      trigger: "schedule",
      duration_ms: 7,
      details_json: '{"path":"/data"}',
    });
  });

  it.each([
    [new HealthProbeError("not_connected", "Not connected — set GITHUB_ACTIONS_READ_TOKEN"), "Not connected — set GITHUB_ACTIONS_READ_TOKEN"],
    [new HealthProbeError("timeout", "Timed out"), "Timed out after 10 s"],
    [new HealthProbeError("unexpected", "HTTP 500"), "Unexpected answer — HTTP 500"],
    [new Error("boom"), "Check failed — boom"],
  ])("a failed probe is grey with a reason (%s)", (error, summary) => {
    const view = svc.record("github_ci", { ok: false, error }, opts());
    expect(view.status).toBe("grey");
    expect(view.summary).toBe(summary);
    expect(view.value).toBeNull();
    expect(store.rows[0]!.status).toBe("grey");
  });

  it("three consecutive app timeouts are red; two are grey", () => {
    const timeout = () => ({ ok: false as const, error: new HealthProbeError("timeout", "Timed out") });
    expect(svc.record("app", timeout(), opts({ now: at(0) })).status).toBe("grey");
    expect(svc.record("app", timeout(), opts({ now: at(5) })).status).toBe("grey");
    const third = svc.record("app", timeout(), opts({ now: at(10) }));
    expect(third.status).toBe("red");
    expect(third.summary).toBe("Timed out 3 times in a row");
  });

  it("a non-app check stays grey after three timeouts", () => {
    const timeout = () => ({ ok: false as const, error: new HealthProbeError("timeout", "Timed out") });
    svc.record("vercel", timeout(), opts({ now: at(0) }));
    svc.record("vercel", timeout(), opts({ now: at(5) }));
    expect(svc.record("vercel", timeout(), opts({ now: at(10) })).status).toBe("grey");
  });

  it("never stores a secret: keys dropped, values redacted everywhere", () => {
    svc.record(
      "vercel",
      {
        ok: true,
        value: { state: "READY", ageMinutes: 3 },
        details: {
          token: SENTINEL,
          Authorization: `Bearer ${SENTINEL}`,
          nested: { apiKey: SENTINEL, note: `leaked ${SENTINEL} here` },
          list: [{ secretAccessKey: SENTINEL }, `x${SENTINEL}`],
        },
      },
      opts(),
    );
    svc.record(
      "github_ci",
      { ok: false, error: new Error(`401 for token ${SENTINEL}`) },
      opts(),
    );
    const all = JSON.stringify(store.rows);
    expect(all).not.toContain(SENTINEL);
    const details = JSON.parse(store.rows[0]!.details_json!) as Record<string, unknown>;
    expect(details).toEqual({
      nested: { note: "leaked [redacted] here" },
      list: [{}, "x[redacted]"],
    });
    expect(store.rows[1]!.summary).toBe("Check failed — 401 for token [redacted]");
  });

  it("caps details at 8 KB", () => {
    svc.record(
      "fly_volume",
      { ok: true, value: { usedPct: 10 }, details: { big: "x".repeat(20_000) } },
      opts(),
    );
    const json = store.rows[0]!.details_json!;
    expect(Buffer.byteLength(json, "utf8")).toBeLessThanOrEqual(8192);
    expect(JSON.parse(json)).toMatchObject({ truncated: true });
  });
});

describe("scrubHealthDetails", () => {
  it("drops token|secret|key|authorization|password keys at any depth", () => {
    expect(
      scrubHealthDetails(
        { a: 1, myToken: "t", SECRET: "s", keyId: "k", authorization: "x", password: "p", b: { c: 2, d: { access_key: 1 } } },
        [],
      ),
    ).toEqual({ a: 1, b: { c: 2, d: {} } });
  });
});

describe("summary", () => {
  it("lists every check; a never-run check is grey 'No result yet'", () => {
    const s = svc.summary(NOW);
    expect(s.checks.map((c) => c.id)).toEqual([...HEALTH_CHECK_IDS]);
    expect(s.checks.every((c) => c.shownStatus === "grey")).toBe(true);
    expect(s.checks[0]).toMatchObject({ summary: "No result yet", checkedAt: null, stale: false });
    expect(s.overall).toEqual({ status: "grey", attention: 0 });
  });

  it("all green → overall green with attention 0", () => {
    const greenOf: Record<string, object> = {
      app: { dbOk: true, currentVersion: 1, latestVersion: 1, httpStatus: 200, latencyMs: 100 },
      fly_machine: { totalMachines: 1, runningMachines: 1, memoryUsedPct: 40 },
      fly_volume: { usedPct: 10 },
      backups: { lagMinutes: 0, ageMinutes: 1 },
      shop_backups: { shops: [] },
      domain: { daysLeft: 200, missingRecords: [] },
      vercel: { state: "READY", ageMinutes: 5 },
      github_ci: { runs: [{ workflow: "ci.yml", status: "completed", conclusion: "success", runningMinutes: 3 }] },
      google_signin: { configured: true, reachable: true },
      shops: { shops: [] },
    };
    for (const id of HEALTH_CHECK_IDS) {
      svc.record(id, { ok: true, value: greenOf[id] as never }, opts());
    }
    expect(svc.summary(at(1)).overall).toEqual({ status: "green", attention: 0 });
  });

  it("a stale result is shown grey but keeps its stored status and time", () => {
    svc.record("fly_volume", { ok: true, value: { usedPct: 10 } }, opts());
    const fresh = svc.summary(at(10)).checks.find((c) => c.id === "fly_volume")!;
    expect(fresh).toMatchObject({ status: "green", shownStatus: "green", stale: false });
    const stale = svc.summary(at(11)).checks.find((c) => c.id === "fly_volume")!;
    expect(stale).toMatchObject({ status: "green", shownStatus: "grey", stale: true, checkedAt: NOW });
  });

  it("counts red and amber cards as needing attention", () => {
    svc.record("fly_volume", { ok: true, value: { usedPct: 90 } }, opts());
    svc.record("backups", { ok: true, value: { lagMinutes: 20, ageMinutes: 20 } }, opts());
    svc.record("vercel", { ok: false, error: new Error("x") }, opts());
    expect(svc.summary(NOW).overall).toEqual({ status: "red", attention: 2 });
  });
});

describe("history and prune", () => {
  it("returns newest first, capped at 7 days whatever is asked", () => {
    svc.record("fly_volume", { ok: true, value: { usedPct: 1 } }, opts({ now: at(-8 * 1440) }));
    svc.record("fly_volume", { ok: true, value: { usedPct: 2 } }, opts({ now: at(-6 * 1440) }));
    svc.record("fly_volume", { ok: true, value: { usedPct: 3 } }, opts({ now: at(-1) }));
    svc.record("backups", { ok: true, value: { lagMinutes: 1, ageMinutes: 1 } }, opts());
    const h = svc.history("fly_volume", 30, NOW);
    expect(h.map((e) => e.value)).toEqual([3, 2]);
    expect(h[0]).toEqual({
      checkedAt: at(-1),
      firstCheckedAt: null,
      sampleCount: 1,
      valueMin: null,
      status: "green",
      value: 3,
      summary: "Disk 3% used",
      trigger: "schedule",
    });
    expect(svc.history("fly_volume", 1, NOW).map((e) => e.value)).toEqual([3]);
  });

  it("prune deletes rows older than 30 days", () => {
    svc.record("fly_volume", { ok: true, value: { usedPct: 1 } }, opts({ now: at(-31 * 1440) }));
    svc.record("fly_volume", { ok: true, value: { usedPct: 2 } }, opts({ now: at(-29 * 1440) }));
    expect(svc.prune(NOW)).toBe(1);
    expect(store.rows.map((r) => r.value)).toEqual([2]);
  });
});

describe("Check now limit", () => {
  it("allows one manual run per check per minute and says when to retry", () => {
    expect(svc.claimManualRun("fly_volume", NOW)).toEqual({ ok: true });
    expect(svc.claimManualRun("fly_volume", at(0.5))).toEqual({ ok: false, retryAfterSeconds: 30 });
    expect(svc.claimManualRun("backups", at(0.5))).toEqual({ ok: true });
    expect(svc.claimManualRun("fly_volume", at(1))).toEqual({ ok: true });
  });
});

describe("trends", () => {
  it("charts Fly memory % from the stored details, and other checks from their value", () => {
    svc.record(
      "fly_machine",
      { ok: true, value: { totalMachines: 1, runningMachines: 1, memoryUsedPct: 44.4 }, details: { memoryUsedPct: 44.4 } },
      opts({ now: at(-10) }),
    );
    svc.record("fly_volume", { ok: true, value: { usedPct: 2.9 } }, opts({ now: at(-10) }));
    const trends = svc.trends(NOW);
    expect(trends.find((t) => t.id === "fly_machine")!.series!.map((p) => p.v)).toEqual([44.4]);
    expect(trends.find((t) => t.id === "fly_volume")!.series!.map((p) => p.v)).toEqual([2.9]);
    expect(trends.find((t) => t.id === "fly_volume")!.healthyPct).toBe(100);
  });

  it("a Fly row without readable memory has no point", () => {
    svc.record(
      "fly_machine",
      { ok: true, value: { totalMachines: 1, runningMachines: 1, memoryUsedPct: null } },
      opts({ now: at(-10) }),
    );
    expect(svc.trends(NOW).find((t) => t.id === "fly_machine")!.series).toEqual([]);
  });
});
