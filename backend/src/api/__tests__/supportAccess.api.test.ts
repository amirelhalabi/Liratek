/**
 * LIRA-411 T026 — the shop admin's support-access switch
 * (contracts/shop-support-access.md):
 *   GET  /api/support-access             { status: "on"|"off", expiresAt?, lastUsedAt? }
 *   POST /api/support-access/switch-off  {}; NO_ACTIVE_KEY when already off
 *
 * Real routers (auth, admin, support-access), the real app-wide
 * supportReadOnly gate, real core, one in-memory DB from create_db.sql.
 * A probe GET behind authenticateJWT stands for any shop read.
 *
 * Guards: admin sees status; staff is refused (403); switch-off ends the key
 * and the NEXT key call answers SUPPORT_OFF; a support-key caller can never
 * reach these routes; audit rows land in the shop and platform logs.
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

// eslint-disable-next-line @typescript-eslint/no-var-requires
const RealDatabase = require("better-sqlite3/lib/index.js") as typeof DatabaseCtor;

import express from "express";
import request from "supertest";

const JWT_TEST_SECRET = "lira411-access-secret-0123456789-0123456789-0123";
const PASSWORD = "Password123!";

let app: Express;
let db: InstanceType<typeof DatabaseCtor>;
let core: typeof import("@liratek/core");
let rootToken: string;
let adminToken: string;
let staffToken: string;

async function token(username: string): Promise<string> {
  const res = await request(app).post("/api/auth/login").send({ username, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.token as string;
}

async function mintKey(): Promise<string> {
  const res = await request(app)
    .post("/api/admin/tenants/2/support-key")
    .set("Authorization", `Bearer ${rootToken}`)
    .send({});
  expect(res.body.success).toBe(true);
  return res.body.data.key as string;
}

beforeAll(async () => {
  process.env.JWT_SECRET = JWT_TEST_SECRET;
  db = new RealDatabase(":memory:");
  db.pragma("foreign_keys = ON");
  (globalThis as unknown as Record<string, unknown>).__LIRATEK_TEST_DB__ = db;
  core = await import("@liratek/core");
  db.exec(fs.readFileSync(path.join(__dirname, "../../../../electron-app/create_db.sql"), "utf8"));
  const hash = core.hashPassword(PASSWORD);
  db.prepare(`INSERT INTO tenants (id, name, slug, status) VALUES (2, 'Shop A', 'shopa', 'active')`).run();
  const user = db.prepare(
    `INSERT INTO users (tenant_id, username, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)`,
  );
  user.run(null, "root", hash, "super_admin");
  user.run(2, "a_admin", hash, "admin");
  user.run(2, "a_staff", hash, "staff");

  for (const reset of [
    core.resetUserRepository,
    core.resetSessionRepository,
    core.resetAuthService,
    core.resetTenantRepository,
    core.resetAuditRepository,
    core.resetAuditService,
    core.resetSupportKeyRepository,
    core.resetSupportKeyService,
  ]) {
    reset();
  }

  const authRoutes = (await import("../auth")).default;
  const adminRoutes = (await import("../admin")).default;
  const supportAccessRoutes = (await import("../supportAccess")).default;
  const { supportReadOnly } = await import("../../middleware/supportReadOnly");
  const { authenticateJWT } = await import("../../middleware/auth");
  app = express();
  app.use(express.json());
  app.use(supportReadOnly);
  app.use("/api/auth", authRoutes);
  app.use("/api/admin", adminRoutes);
  app.use("/api/support-access", supportAccessRoutes);
  app.get("/api/probe", authenticateJWT, (req, res) => res.json({ success: true, userId: req.user?.userId }));
  rootToken = await token("root");
  adminToken = await token("a_admin");
  staffToken = await token("a_staff");
});

afterAll(() => {
  delete (globalThis as unknown as Record<string, unknown>).__LIRATEK_TEST_DB__;
  db.close();
});

beforeEach(() => core.resetTenantContext());

const asUser = (t: string) => ({
  get: (p: string) => request(app).get(p).set("Authorization", `Bearer ${t}`),
  post: (p: string) => request(app).post(p).set("Authorization", `Bearer ${t}`).send({}),
});

describe("GET /api/support-access", () => {
  it("is off when there is no key", async () => {
    const res = await asUser(adminToken).get("/api/support-access");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { status: "off" } });
  });

  it("is on with its expiry once the owner turns it on, and shows last use", async () => {
    const key = await mintKey();
    const probe = await request(app).get("/api/probe").set("X-LiraTek-Support-Key", key);
    expect(probe.body).toEqual({ success: true, userId: expect.any(Number) });
    const res = await asUser(adminToken).get("/api/support-access");
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("on");
    expect(typeof res.body.data.expiresAt).toBe("string");
    expect(typeof res.body.data.lastUsedAt).toBe("string");
  });

  it("staff cannot see or change it", async () => {
    expect((await asUser(staffToken).get("/api/support-access")).status).toBe(403);
    expect((await asUser(staffToken).post("/api/support-access/switch-off")).status).toBe(403);
  });
});

describe("POST /api/support-access/switch-off", () => {
  it("a support-key caller can never reach the switch", async () => {
    const key = await mintKey();
    const read = await request(app).get("/api/support-access").set("X-LiraTek-Support-Key", key);
    expect(read.body).toMatchObject({ success: false, code: "SUPPORT_DENIED_PATH" });
    const write = await request(app).post("/api/support-access/switch-off").set("X-LiraTek-Support-Key", key);
    expect(write.body).toMatchObject({ success: false, code: "SUPPORT_READ_ONLY" });
    expect((await asUser(adminToken).get("/api/support-access")).body.data.status).toBe("on");
  });

  it("switches the key off: the next key call answers SUPPORT_OFF", async () => {
    const key = await mintKey();
    expect((await request(app).get("/api/probe").set("X-LiraTek-Support-Key", key)).body.success).toBe(true);

    const res = await asUser(adminToken).post("/api/support-access/switch-off");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: {} });

    const after = await request(app).get("/api/probe").set("X-LiraTek-Support-Key", key);
    expect(after.body).toMatchObject({ success: false, code: "SUPPORT_OFF" });
    expect((await asUser(adminToken).get("/api/support-access")).body.data).toEqual({ status: "off" });

    const panel = await asUser(rootToken).get("/api/admin/tenants/2/support-key");
    expect(panel.body.data).toMatchObject({ status: "switched_off", endedByKind: "shop_admin" });
  });

  it("is logged in the shop and the platform audit log, under the shop admin", async () => {
    const rows = db
      .prepare(
        `SELECT a.tenant_id, a.username FROM audit_log a WHERE a.action = 'SUPPORT_KEY_SWITCHED_OFF' ORDER BY a.id`,
      )
      .all() as Array<{ tenant_id: number | null; username: string }>;
    expect(rows.map((r) => r.tenant_id).sort()).toEqual([2, null].sort());
    expect(rows.every((r) => r.username === "a_admin")).toBe(true);
  });

  it("answers NO_ACTIVE_KEY when it is already off", async () => {
    const res = await asUser(adminToken).post("/api/support-access/switch-off");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: false, code: "NO_ACTIVE_KEY" });
  });

  it("the owner may turn it on again after the shop switched it off", async () => {
    const key = await mintKey();
    expect((await request(app).get("/api/probe").set("X-LiraTek-Support-Key", key)).body.success).toBe(true);
    expect((await asUser(adminToken).get("/api/support-access")).body.data.status).toBe("on");
  });

  it("records one SUPPORT_ACCESS_READ entry per day in the shop log, not one per call", () => {
    const n = db
      .prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'SUPPORT_ACCESS_READ' AND tenant_id = 2`)
      .get() as { n: number };
    expect(n.n).toBe(1);
    const calls = db.prepare(`SELECT COUNT(*) AS n FROM support_key_calls WHERE allowed = 1`).get() as { n: number };
    expect(calls.n).toBeGreaterThan(1);
  });
});
