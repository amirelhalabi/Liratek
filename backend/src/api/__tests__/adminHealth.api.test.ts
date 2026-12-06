/**
 * LIRA-412 T028 — superadmin health routes (contracts/admin-health.md):
 *   GET  /api/admin/health
 *   GET  /api/admin/health/:checkId/history?days=
 *   POST /api/admin/health/:checkId/run
 *
 * Real auth + admin routers, real core service + repository over an
 * in-memory DB from create_db.sql (the adminSupportKeys harness). Only the
 * probe wiring is replaced: the real runner (`runHealthChecks`) over fixture
 * probes that try to leak sentinel secrets from `process.env`. Envelope:
 * HTTP 200 + `{ success, data?, error?, code? }`.
 */
import { jest } from "@jest/globals";
import type { Express } from "express";
import type DatabaseCtor from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../../offline/processorTimer.js", () => ({ scheduleOfflineRound: () => undefined }));

const SENTINELS = {
  VERCEL_TOKEN: "sentinel-route-vercel-11112222",
  GITHUB_ACTIONS_READ_TOKEN: "sentinel-route-github-33334444",
  FLY_API_TOKEN_READONLY: "sentinel-route-fly-55556666",
};

const checksEnabled = { value: true };

jest.mock("../../health/platformHealthRunner.js", () => ({
  healthChecksEnabledOnThisServer: () => checksEnabled.value,
  runPlatformHealthChecks: jest.fn(async (ids: readonly string[], trigger: "schedule" | "manual") => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const core = require("@liratek/core") as typeof import("@liratek/core");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { runHealthChecks } = require("../../health/runProbes") as typeof import("../../health/runProbes");
    const svc = core.getPlatformHealthService();
    return runHealthChecks(ids as never, trigger, {
      registry: {
        fly_volume: async (ctx) => ({
          value: { usedPct: 88 },
          details: { leak: `${ctx.env.VERCEL_TOKEN} ${ctx.env.FLY_API_TOKEN_READONLY}`, token: ctx.env.VERCEL_TOKEN },
        }),
        github_ci: async (ctx) => {
          throw new Error(`Bad credentials ${ctx.env.GITHUB_ACTIONS_READ_TOKEN}`);
        },
      },
      record: svc.record.bind(svc),
      env: process.env,
      fetch: async () => new Response("{}"),
      now: () => new Date(),
      timeoutMs: 100,
    });
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const RealDatabase = require("better-sqlite3/lib/index.js") as typeof DatabaseCtor;

import express from "express";
import request from "supertest";

const JWT_TEST_SECRET = "lira412-admin-secret-0123456789-0123456789-01234";
const PASSWORD = "Password123!";

let app: Express;
let db: InstanceType<typeof DatabaseCtor>;
let core: typeof import("@liratek/core");
let rootToken: string;
const bodies: string[] = [];

async function token(username: string): Promise<string> {
  const res = await request(app).post("/api/auth/login").send({ username, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.token as string;
}

const remember = (res: request.Response) => {
  bodies.push(JSON.stringify(res.body));
  return res;
};
const get = async (p: string, bearer = rootToken) =>
  remember(await request(app).get(p).set("Authorization", `Bearer ${bearer}`));
const post = async (p: string, bearer = rootToken, body: object = {}) =>
  remember(await request(app).post(p).set("Authorization", `Bearer ${bearer}`).send(body));

beforeAll(async () => {
  Object.assign(process.env, SENTINELS);
  process.env.JWT_SECRET = JWT_TEST_SECRET;
  db = new RealDatabase(":memory:");
  db.pragma("foreign_keys = ON");
  (globalThis as unknown as Record<string, unknown>).__LIRATEK_TEST_DB__ = db;
  core = await import("@liratek/core");
  db.exec(fs.readFileSync(path.join(__dirname, "../../../../electron-app/create_db.sql"), "utf8"));
  const hash = core.hashPassword(PASSWORD);
  const user = db.prepare(
    `INSERT INTO users (tenant_id, username, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)`,
  );
  user.run(null, "root", hash, "super_admin");
  db.prepare(`INSERT INTO tenants (id, name, slug, status) VALUES (2, 'Shop A', 'shopa', 'active')`).run();
  user.run(2, "a_admin", hash, "admin");

  for (const reset of [
    core.resetUserRepository,
    core.resetSessionRepository,
    core.resetAuthService,
    core.resetTenantRepository,
    core.resetHealthCheckResultRepository,
    core.resetPlatformHealthService,
  ]) {
    reset();
  }

  const authRoutes = (await import("../auth")).default;
  const adminRoutes = (await import("../admin")).default;
  app = express();
  app.use(express.json());
  app.use("/api/auth", authRoutes);
  app.use("/api/admin", adminRoutes);
  rootToken = await token("root");
});

afterAll(() => {
  for (const k of Object.keys(SENTINELS)) delete process.env[k];
  delete (globalThis as unknown as Record<string, unknown>).__LIRATEK_TEST_DB__;
  db.close();
});

beforeEach(() => {
  core.resetTenantContext();
});

describe("super admin only", () => {
  it("a shop admin is refused on every health route", async () => {
    const t = await token("a_admin");
    expect((await get("/api/admin/health", t)).status).toBe(403);
    expect((await get("/api/admin/health/fly_volume/history", t)).status).toBe(403);
    expect((await get("/api/admin/health/trends", t)).status).toBe(403);
    expect((await post("/api/admin/health/fly_volume/run", t)).status).toBe(403);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM health_check_results`).get()).toEqual({ n: 0 });
  });

  it("no token at all is refused", async () => {
    expect((await request(app).get("/api/admin/health")).status).toBe(401);
  });
});

describe("GET /api/admin/health", () => {
  it("lists all 10 checks, grey 'No result yet' before any run", async () => {
    const res = await get("/api/admin/health");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.overall).toEqual({ status: "grey", attention: 0 });
    expect(res.body.data.checks).toHaveLength(10);
    expect(res.body.data.checks[0]).toMatchObject({
      id: "app",
      label: "LiraTek app",
      service: "LiraTek",
      status: "grey",
      shownStatus: "grey",
      stale: false,
      value: null,
      summary: "No result yet",
      checkedAt: null,
      intervalMinutes: 5,
      link: "https://www.liratek.shop/health",
    });
  });
});

describe("POST /api/admin/health/:checkId/run", () => {
  it("runs one check now and returns its new card", async () => {
    const res = await post("/api/admin/health/fly_volume/run");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: { id: "fly_volume", status: "red", shownStatus: "red", value: 88, summary: "Disk 88% used — over 85%" },
    });
    const row = db.prepare(`SELECT trigger FROM health_check_results WHERE check_id = 'fly_volume'`).get();
    expect(row).toEqual({ trigger: "manual" });
  });

  it("a second press within 60 s is TOO_SOON with retryAfterSeconds (HTTP 200)", async () => {
    const res = await post("/api/admin/health/fly_volume/run");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe("TOO_SOON");
    expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.body.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(res.body.error).toMatch(/^Try again in \d+ s$/);
  });

  it("a failing probe is stored grey with the reason, secret redacted", async () => {
    const res = await post("/api/admin/health/github_ci/run");
    expect(res.body.data).toMatchObject({ id: "github_ci", status: "grey", summary: "Check failed — Bad credentials [redacted]" });
  });

  it("is refused CHECKS_OFF when health checks are off on this server; no row, no cooldown used", async () => {
    checksEnabled.value = false;
    try {
      const before = (db.prepare(`SELECT COUNT(*) AS n FROM health_check_results`).get() as { n: number }).n;
      const res = await post("/api/admin/health/backups/run");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: false, code: "CHECKS_OFF" });
      expect((db.prepare(`SELECT COUNT(*) AS n FROM health_check_results`).get() as { n: number }).n).toBe(before);
    } finally {
      checksEnabled.value = true;
    }
  });

  it("an unknown check is UNKNOWN_CHECK (HTTP 200)", async () => {
    const res = await post("/api/admin/health/nope/run");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: false, code: "UNKNOWN_CHECK" });
  });

  it("the overall line now counts the red card", async () => {
    const res = await get("/api/admin/health");
    expect(res.body.data.overall).toEqual({ status: "red", attention: 1 });
  });
});

describe("GET /api/admin/health/:checkId/history", () => {
  it("returns the check's results, newest first", async () => {
    const res = await get("/api/admin/health/fly_volume/history?days=7");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ status: "red", value: 88, summary: "Disk 88% used — over 85%", trigger: "manual" });
    expect(Object.keys(res.body.data[0]).sort()).toEqual([
      "checkedAt",
      "firstCheckedAt",
      "sampleCount",
      "status",
      "summary",
      "trigger",
      "value",
      "valueMin",
    ]);
  });

  it("an unknown check is UNKNOWN_CHECK; a bad days value is refused (HTTP 200)", async () => {
    expect((await get("/api/admin/health/nope/history")).body).toMatchObject({ success: false, code: "UNKNOWN_CHECK" });
    const bad = await get("/api/admin/health/fly_volume/history?days=abc");
    expect(bad.status).toBe(200);
    expect(bad.body.success).toBe(false);
  });
});

describe("GET /api/admin/health/trends", () => {
  it("returns one trend per check: strip, healthy share and the 24-hour line", async () => {
    const res = await get("/api/admin/health/trends");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(core.HEALTH_CHECKS.length);
    const vol = res.body.data.find((t: { id: string }) => t.id === "fly_volume");
    expect(vol.buckets).toHaveLength(42);
    expect(vol.healthyPct).toBe(0);
    expect(vol.series.map((p: { v: number }) => p.v)).toEqual([88]);
  });
});

describe("no secret anywhere", () => {
  it("no route response and no stored row carries a sentinel token value", () => {
    const rows = JSON.stringify(db.prepare(`SELECT * FROM health_check_results`).all());
    for (const v of Object.values(SENTINELS)) {
      for (const b of bodies) expect(b).not.toContain(v);
      expect(rows).not.toContain(v);
    }
    expect(bodies.length).toBeGreaterThan(5);
  });
});

describe("phone alerts (WhatsApp)", () => {
  const ALERT_ENV = {
    HEALTH_ALERT_WHATSAPP_TOKEN: "sentinel-alert-token-77778888",
    HEALTH_ALERT_WHATSAPP_PHONE_NUMBER_ID: "555000",
    HEALTH_ALERT_WHATSAPP_TO: "81077357",
    HEALTH_ALERT_WHATSAPP_TEMPLATE: "health_alert",
  };
  afterEach(() => {
    for (const k of Object.keys(ALERT_ENV)) delete process.env[k];
    jest.restoreAllMocks();
  });

  it("a shop admin is refused", async () => {
    const t = await token("a_admin");
    expect((await get("/api/admin/health/alerts", t)).status).toBe(403);
    expect((await post("/api/admin/health/alerts/test", t)).status).toBe(403);
  });

  it("off when not set up; the test send says what is missing", async () => {
    const res = await get("/api/admin/health/alerts");
    expect(res.body).toEqual({
      success: true,
      data: { state: "off", missing: [], toLast4: null, template: null, lastSend: null },
    });
    const test = await post("/api/admin/health/alerts/test");
    expect(test.status).toBe(200);
    expect(test.body.success).toBe(false);
    expect(test.body.error).toMatch(/^Phone alerts are not set up: missing HEALTH_ALERT_WHATSAPP_TOKEN/);
  });

  it("Send test alert reaches WhatsApp; the status shows the result, never the token", async () => {
    Object.assign(process.env, ALERT_ENV);
    const fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ messages: [{ id: "wamid.T" }] }), { status: 200 }),
    );
    const test = await post("/api/admin/health/alerts/test");
    expect(test.body).toEqual({ success: true, data: { messageId: "wamid.T" } });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://graph.facebook.com/v21.0/555000/messages");
    expect(JSON.parse(init.body as string)).toMatchObject({ to: "96181077357", type: "template" });

    const status = await get("/api/admin/health/alerts");
    expect(status.body.data).toMatchObject({
      state: "on",
      toLast4: "7357",
      template: "health_alert",
      lastSend: { kind: "test", ok: true, error: null },
    });
    expect(JSON.stringify(status.body)).not.toContain("sentinel-alert-token");
    expect(JSON.stringify(test.body)).not.toContain("sentinel-alert-token");
  });
});
