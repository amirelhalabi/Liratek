/**
 * LIRA-412 T024 — the probe runner. A hanging probe is cut at the limit and
 * stored grey "Timed out" (its signal is aborted, so its fetch really
 * stops); one probe throwing never stops the others; every outcome goes
 * through `PlatformHealthService.record`; and no stored row carries a
 * secret, even when a probe tries to leak one (sentinel env values).
 */
import {
  PlatformHealthService,
  type HealthCheckResultRow,
  type HealthResultStore,
  type InsertHealthCheckResultInput,
} from "@liratek/core";
import { runHealthChecks, secretValuesFrom } from "../runProbes";
import type { ProbeContext, ProbeRegistry } from "../types";

class MemStore implements HealthResultStore {
  rows: HealthCheckResultRow[] = [];
  insert(d: InsertHealthCheckResultInput): number {
    const id = this.rows.length + 1;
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
    });
    return id;
  }
  history(): HealthCheckResultRow[] {
    return this.rows;
  }
  recent(checkId: string, limit: number): HealthCheckResultRow[] {
    return this.rows.filter((r) => r.check_id === checkId).reverse().slice(0, limit);
  }
  pruneBefore(): number {
    return 0;
  }
}

const SENTINELS = {
  VERCEL_TOKEN: "sentinel-vercel-AAAA1111",
  GITHUB_ACTIONS_READ_TOKEN: "sentinel-github-BBBB2222",
  LITESTREAM_SECRET_ACCESS_KEY: "sentinel-r2-CCCC3333",
  JWT_SECRET: "sentinel-jwt-DDDD4444",
  SMTP_PASS: "sentinel-smtp-EEEE5555",
};
const ENV = { ...SENTINELS, VERCEL_PROJECT_ID: "prj_public", NODE_ENV: "test" };

let store: MemStore;
let service: PlatformHealthService;

beforeEach(() => {
  store = new MemStore();
  service = new PlatformHealthService(store);
});

const deps = (registry: Partial<ProbeRegistry>) => ({
  registry,
  record: service.record.bind(service),
  env: ENV,
  fetch: async () => new Response("{}"),
  now: () => new Date("2026-12-06T10:00:00.000Z"),
  timeoutMs: 40,
});

describe("runHealthChecks", () => {
  it("cuts a hanging probe at the limit, aborts its signal, and stores grey 'Timed out'", async () => {
    let seen: AbortSignal | null = null;
    const views = await runHealthChecks(
      ["vercel"],
      "schedule",
      deps({
        vercel: (ctx: ProbeContext) => {
          seen = ctx.signal;
          return new Promise(() => undefined);
        },
      }),
    );
    expect(views[0]).toMatchObject({ id: "vercel", status: "grey", summary: "Timed out after 10 s" });
    expect(store.rows[0]).toMatchObject({ check_id: "vercel", status: "grey", trigger: "schedule" });
    expect(seen).not.toBeNull();
    expect((seen as unknown as AbortSignal).aborted).toBe(true);
  });

  it("one probe throwing never stops the others", async () => {
    const views = await runHealthChecks(
      ["vercel", "fly_volume"],
      "manual",
      deps({
        vercel: async () => {
          throw new Error("kaboom");
        },
        fly_volume: async () => ({ value: { usedPct: 50 }, details: {} }),
      }),
    );
    expect(views.map((v) => [v.id, v.status, v.summary])).toEqual([
      ["vercel", "grey", "Check failed — kaboom"],
      ["fly_volume", "green", "Disk 50% used"],
    ]);
    expect(store.rows.map((r) => r.trigger)).toEqual(["manual", "manual"]);
  });

  it("a check with no probe is stored grey, not skipped", async () => {
    const views = await runHealthChecks(["domain"], "schedule", deps({}));
    expect(views[0]).toMatchObject({ id: "domain", status: "grey" });
    expect(store.rows).toHaveLength(1);
  });

  it("stores no secret value, whatever a probe puts in its details or error", async () => {
    await runHealthChecks(
      ["vercel", "github_ci", "backups"],
      "schedule",
      deps({
        vercel: async (ctx) => ({
          value: { state: "READY", ageMinutes: 1 },
          details: { echoed: `Bearer ${ctx.env.VERCEL_TOKEN}`, auth: { bearer: ctx.env.VERCEL_TOKEN }, all: { ...ctx.env } },
        }),
        github_ci: async (ctx) => {
          throw new Error(`401 Bad credentials for ${ctx.env.GITHUB_ACTIONS_READ_TOKEN}`);
        },
        backups: async (ctx) => ({
          value: { lagMinutes: 0, ageMinutes: 0 },
          details: { note: `${ctx.env.LITESTREAM_SECRET_ACCESS_KEY}/${ctx.env.JWT_SECRET}/${ctx.env.SMTP_PASS}` },
        }),
      }),
    );
    const everything = JSON.stringify(store.rows);
    for (const v of Object.values(SENTINELS)) expect(everything).not.toContain(v);
    // Public values are not redacted.
    expect(everything).toContain("prj_public");
  });
});

describe("secretValuesFrom", () => {
  it("collects every env value whose NAME looks secret", () => {
    expect(secretValuesFrom(ENV).sort()).toEqual(Object.values(SENTINELS).sort());
  });
});
