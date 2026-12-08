/**
 * LIRA-415 T045 (guard, written first) — suspending or archiving a shop ends
 * its ChatGPT connections at once (`shop_inactive`), with their access
 * tokens deleted. Owner decision 2026-12-08: after reactivation the admin
 * connects again; nothing is revived.
 *
 * Real admin router (PATCH /api/admin/tenants/:id), real core, one in-memory
 * DB from create_db.sql (shared mode: platform tables live in the same file).
 * Another shop's connection and a name-only edit are the controls.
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

const JWT_TEST_SECRET = "lira415-status-secret-0123456789-0123456789-0123";
const PASSWORD = "Password123!";

let app: Express;
let db: InstanceType<typeof DatabaseCtor>;
let core: typeof import("@liratek/core");
let rootToken: string;

beforeAll(async () => {
  process.env.JWT_SECRET = JWT_TEST_SECRET;
  db = new RealDatabase(":memory:");
  db.pragma("foreign_keys = ON");
  (globalThis as unknown as Record<string, unknown>).__LIRATEK_TEST_DB__ = db;
  core = await import("@liratek/core");
  db.exec(fs.readFileSync(path.join(__dirname, "../../../../electron-app/create_db.sql"), "utf8"));
  db.prepare(`INSERT INTO tenants (id, name, slug, status) VALUES (2, 'Shop A', 'shopa', 'active')`).run();
  db.prepare(`INSERT INTO tenants (id, name, slug, status) VALUES (3, 'Shop B', 'shopb', 'active')`).run();
  db.prepare(
    `INSERT INTO users (tenant_id, username, password_hash, role, is_active) VALUES (NULL, 'root', ?, 'super_admin', 1)`,
  ).run(core.hashPassword(PASSWORD));
  for (const reset of [
    core.resetUserRepository,
    core.resetSessionRepository,
    core.resetAuthService,
    core.resetTenantRepository,
    core.resetAuditRepository,
    core.resetAuditService,
    core.resetChatGptConnectionRepository,
    core.resetChatGptConnectionService,
  ]) {
    reset();
  }
  const authRoutes = (await import("../auth")).default;
  const adminRoutes = (await import("../admin")).default;
  app = express();
  app.use(express.json());
  app.use("/api/auth", authRoutes);
  app.use("/api/admin", adminRoutes);
  const res = await request(app).post("/api/auth/login").send({ username: "root", password: PASSWORD });
  expect(res.status).toBe(200);
  rootToken = res.body.data.token as string;
});

afterAll(() => {
  delete (globalThis as unknown as Record<string, unknown>).__LIRATEK_TEST_DB__;
  db.close();
});

beforeEach(() => {
  core.resetTenantContext();
  db.exec(`DELETE FROM chatgpt_access_tokens; DELETE FROM chatgpt_connections;`);
  db.exec(`UPDATE tenants SET status = 'active'`);
  db.exec(`
    INSERT INTO chatgpt_connections
      (id, target_tenant_id, user_id, user_display_name, client_id, status, consent_locale, consented_at)
    VALUES
      (30, 2, 11, 'owner', 'ltcc_x', 'active', 'en', '2026-12-08T09:00:00.000Z'),
      (31, 3, 21, 'other', 'ltcc_x', 'active', 'en', '2026-12-08T09:00:00.000Z');
    INSERT INTO chatgpt_access_tokens (connection_id, token_hash, expires_at) VALUES
      (30, 'h30', '2099-01-01T00:00:00.000Z'),
      (31, 'h31', '2099-01-01T00:00:00.000Z');
  `);
});

const conn = (id: number) =>
  db.prepare(`SELECT status, ended_reason FROM chatgpt_connections WHERE id = ?`).get(id) as {
    status: string;
    ended_reason: string | null;
  };
const tokens = (id: number) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM chatgpt_access_tokens WHERE connection_id = ?`).get(id) as { n: number }).n;

const patchShop = (id: number, body: Record<string, unknown>) =>
  request(app).patch(`/api/admin/tenants/${id}`).set("Authorization", `Bearer ${rootToken}`).send(body);

describe("PATCH /api/admin/tenants/:id ends the shop's ChatGPT connections", () => {
  it.each(["suspended", "archived"])("%s → shop_inactive, tokens deleted, other shop untouched", async (status) => {
    const res = await patchShop(2, { status });
    expect(res.status).toBe(200);
    expect(conn(30)).toEqual({ status: "ended", ended_reason: "shop_inactive" });
    expect(tokens(30)).toBe(0);
    expect(conn(31)).toEqual({ status: "active", ended_reason: null });
    expect(tokens(31)).toBe(1);
  });

  it("a name-only edit, or setting active, ends nothing", async () => {
    await patchShop(2, { name: "Shop A renamed" });
    await patchShop(2, { status: "active" });
    expect(conn(30).status).toBe("active");
    expect(tokens(30)).toBe(1);
  });

  it("reactivating a suspended shop does not revive the ended connection", async () => {
    await patchShop(2, { status: "suspended" });
    await patchShop(2, { status: "active" });
    expect(conn(30)).toEqual({ status: "ended", ended_reason: "shop_inactive" });
  });
});
