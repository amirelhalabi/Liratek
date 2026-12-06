/**
 * LIRA-411 T020 — superadmin support-key routes
 * (contracts/admin-support-keys.md):
 *   GET  /api/admin/tenants/:id/support-key
 *   POST /api/admin/tenants/:id/support-key          (full key ONCE)
 *   POST /api/admin/tenants/:id/support-key/renew
 *   POST /api/admin/tenants/:id/support-key/revoke
 * plus `supportAccess` on every row of GET /api/admin/tenants.
 *
 * Real routers, real core, a real in-memory DB from create_db.sql (the
 * admin.trial.api.test.ts harness). Envelope: HTTP 200 + `{ success, data?,
 * error?, code? }`, refusals at the top level.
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

const JWT_TEST_SECRET = "lira411-admin-secret-0123456789-0123456789-01234";
const PASSWORD = "Password123!";

let app: Express;
let db: InstanceType<typeof DatabaseCtor>;
let core: typeof import("@liratek/core");
let rootToken: string;

async function token(username: string): Promise<string> {
  const res = await request(app).post("/api/auth/login").send({ username, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.token as string;
}

const post = (p: string, bearer = rootToken, body: object = {}) =>
  request(app).post(p).set("Authorization", `Bearer ${bearer}`).send(body);
const get = (p: string, bearer = rootToken) => request(app).get(p).set("Authorization", `Bearer ${bearer}`);

beforeAll(async () => {
  process.env.JWT_SECRET = JWT_TEST_SECRET;
  db = new RealDatabase(":memory:");
  db.pragma("foreign_keys = ON");
  (globalThis as unknown as Record<string, unknown>).__LIRATEK_TEST_DB__ = db;
  core = await import("@liratek/core");
  db.exec(fs.readFileSync(path.join(__dirname, "../../../../electron-app/create_db.sql"), "utf8"));
  const hash = core.hashPassword(PASSWORD);
  const tenant = db.prepare(`INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)`);
  const user = db.prepare(
    `INSERT INTO users (tenant_id, username, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)`,
  );
  user.run(null, "root", hash, "super_admin");
  tenant.run(2, "Shop A", "shopa", "active");
  user.run(2, "a_admin", hash, "admin");
  tenant.run(3, "Shop B", "shopb", "active");
  tenant.run(4, "Shop C", "shopc", "suspended");
  tenant.run(5, "Shop D", "shopd", "archived");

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
  app = express();
  app.use(express.json());
  app.use("/api/auth", authRoutes);
  app.use("/api/admin", adminRoutes);
  rootToken = await token("root");
});

afterAll(() => {
  delete (globalThis as unknown as Record<string, unknown>).__LIRATEK_TEST_DB__;
  db.close();
});

beforeEach(() => {
  core.resetTenantContext();
});

describe("super admin only", () => {
  it("a shop admin is refused on every support-key route", async () => {
    const t = await token("a_admin");
    expect((await get("/api/admin/tenants/2/support-key", t)).status).toBe(403);
    expect((await post("/api/admin/tenants/2/support-key", t)).status).toBe(403);
    expect((await post("/api/admin/tenants/2/support-key/renew", t)).status).toBe(403);
    expect((await post("/api/admin/tenants/2/support-key/revoke", t)).status).toBe(403);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM support_keys`).get()).toEqual({ n: 0 });
  });
});

describe("lifecycle", () => {
  it("GET for a shop with no key is 'none'", async () => {
    const res = await get("/api/admin/tenants/3/support-key");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { status: "none", expiresAt: null, createdAt: null, lastUsedAt: null, endedByKind: null, recentCalls: [] },
    });
  });

  it("POST turns access on and shows the full key once; GET never shows it", async () => {
    const res = await post("/api/admin/tenants/2/support-key");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const { key, expiresAt } = res.body.data as { key: string; expiresAt: string };
    expect(key).toMatch(/^lts_2_[0-9a-f]{12}_[0-9a-f]{64}$/);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(29.9 * 86_400_000);
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(30 * 86_400_000);

    const st = await get("/api/admin/tenants/2/support-key");
    expect(st.body.data).toMatchObject({ status: "active", expiresAt, endedByKind: null });
    expect(JSON.stringify(st.body)).not.toContain(key.split("_")[3]);
    // The secret is not stored anywhere in clear.
    const stored = db.prepare(`SELECT * FROM support_keys WHERE target_tenant_id = 2`).all();
    expect(JSON.stringify(stored)).not.toContain(key.split("_")[3]);
  });

  it("writes the lifecycle to the platform and the shop audit log", async () => {
    const rows = db
      .prepare(`SELECT tenant_id, action, user_id FROM audit_log WHERE action = 'SUPPORT_KEY_CREATED' ORDER BY id`)
      .all() as Array<{ tenant_id: number | null; action: string; user_id: number }>;
    expect(rows.map((r) => r.tenant_id).sort()).toEqual([2, null].sort());
    const audit = JSON.stringify(db.prepare(`SELECT * FROM audit_log`).all());
    expect(audit).not.toMatch(/lts_\d+_/);
  });

  it("renew keeps the key and moves its expiry", async () => {
    const before = (await get("/api/admin/tenants/2/support-key")).body.data.expiresAt as string;
    const res = await post("/api/admin/tenants/2/support-key/renew");
    expect(res.body.success).toBe(true);
    expect(typeof res.body.data.expiresAt).toBe("string");
    expect(Date.parse(res.body.data.expiresAt)).toBeGreaterThanOrEqual(Date.parse(before));
    expect(db.prepare(`SELECT COUNT(*) AS n FROM support_keys WHERE target_tenant_id = 2`).get()).toEqual({ n: 1 });
  });

  it("POST again replaces the active key (one active key per shop)", async () => {
    const res = await post("/api/admin/tenants/2/support-key");
    expect(res.body.success).toBe(true);
    const rows = db
      .prepare(`SELECT status, ended_by_kind FROM support_keys WHERE target_tenant_id = 2 ORDER BY id`)
      .all();
    expect(rows).toEqual([
      { status: "revoked", ended_by_kind: "replaced" },
      { status: "active", ended_by_kind: null },
    ]);
  });

  it("revoke turns it off", async () => {
    const res = await post("/api/admin/tenants/2/support-key/revoke");
    expect(res.body).toEqual({ success: true, data: {} });
    const st = await get("/api/admin/tenants/2/support-key");
    expect(st.body.data).toMatchObject({ status: "revoked", endedByKind: "superadmin" });
  });
});

describe("refusals (HTTP 200, top-level code)", () => {
  it.each([
    [4, "SHOP_INACTIVE"],
    [5, "SHOP_INACTIVE"],
    [99, "NO_WEB_SHOP"],
  ])("turning on for shop %p → %p", async (id, code) => {
    const res = await post(`/api/admin/tenants/${id}/support-key`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: false, code });
    expect(typeof res.body.error).toBe("string");
  });

  it.each(["renew", "revoke"])("%s with no active key → NO_ACTIVE_KEY", async (action) => {
    const res = await post(`/api/admin/tenants/3/support-key/${action}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: false, code: "NO_ACTIVE_KEY" });
  });

  it("a non-numeric id is refused with the envelope", async () => {
    const res = await post(`/api/admin/tenants/abc/support-key`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
  });

  it("a body field is refused (the routes take no body)", async () => {
    const res = await post(`/api/admin/tenants/3/support-key`, rootToken, { tenantId: 2 });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM support_keys WHERE target_tenant_id = 3`).get()).toEqual({ n: 0 });
  });
});

describe("tenants list", () => {
  it("every row carries supportAccess", async () => {
    await post("/api/admin/tenants/3/support-key");
    const res = await get("/api/admin/tenants");
    expect(res.body.success).toBe(true);
    const rows = res.body.data.tenants as Array<{ id: number; supportAccess: { status: string; expiresAt: string | null } }>;
    const byId = new Map(rows.map((r) => [r.id, r.supportAccess]));
    expect(byId.get(2)).toMatchObject({ status: "revoked" });
    expect(byId.get(3)).toMatchObject({ status: "active" });
    expect(typeof byId.get(3)!.expiresAt).toBe("string");
    expect(byId.get(4)).toEqual({ status: "none", expiresAt: null });
  });
});
