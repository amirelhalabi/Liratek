/**
 * LIRA-411 T016 + T019 — the support key on shop REST routes
 * (contracts/support-key-header.md).
 *
 * The REAL `authenticateJWT` + `supportReadOnly` + a REAL SupportKeyService
 * over an in-memory repository (no database: backend jest stubs
 * better-sqlite3). Shop lookups and the audit sink are injected.
 *
 * Guards:
 * - a valid key reads as the shop's first active admin, inside the shop's
 *   tenant scope, with a `support` marker on req.user;
 * - each verify refusal is HTTP 200 with its `code`;
 * - another shop's host is refused;
 * - a Bearer token in the same request wins and the key is ignored;
 * - one request writes exactly ONE call row (even through two
 *   authenticateJWT layers), for allowed and refused calls alike, and the
 *   query string is never stored;
 * - T019: a support caller never validates, creates or extends a session
 *   row, and cannot pass requireSuperAdmin.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("@liratek/core", () => {
  const actual = jest.requireActual<typeof import("@liratek/core")>("@liratek/core");
  return { ...actual, JWT_SECRET: "test-secret-at-least-32-characters-long!", JWT_EXPIRES_IN: "7d" };
});

type HostRes = ReturnType<typeof import("../tenantHost.js").resolveTenantHost>;
const mockResolveTenantHost = jest.fn<() => HostRes>(() => ({ kind: "disabled" }));
jest.mock("../tenantHost.js", () => {
  const actual = jest.requireActual<typeof import("../tenantHost.js")>("../tenantHost.js");
  return { ...actual, resolveTenantHost: () => mockResolveTenantHost() };
});

import express, { type Express } from "express";
import request from "supertest";
import {
  SupportKeyService,
  getAuthService,
  getCurrentTenantId,
  type SupportKeyRepository,
  type SupportKeyRow,
  type SupportKeyCallRow,
  type InsertSupportKeyInput,
  type EndSupportKeyInput,
  type InsertSupportKeyCallInput,
  type TenantEntity,
} from "@liratek/core";
import { authenticateJWT, requireRole, requireSuperAdmin } from "../auth.js";
import { supportReadOnly } from "../supportReadOnly.js";
import { setSupportKeyServiceForTests } from "../supportKey.js";

class MemRepo {
  keys: SupportKeyRow[] = [];
  calls: SupportKeyCallRow[] = [];
  insertReplacingActive(d: InsertSupportKeyInput): SupportKeyRow {
    for (const k of this.keys) if (k.target_tenant_id === d.targetTenantId && k.status === "active") k.status = "revoked";
    const row: SupportKeyRow = {
      id: this.keys.length + 1, target_tenant_id: d.targetTenantId, key_id: d.keyId, key_hash: d.keyHash,
      status: "active", expires_at: d.expiresAt, created_by: d.createdBy, renewed_at: null, ended_at: null,
      ended_by_kind: null, ended_by_user_id: null, last_used_at: null, created_at: d.now, updated_at: d.now,
    };
    this.keys.push(row);
    return row;
  }
  findByKeyId(id: string) { return this.keys.find((k) => k.key_id === id) ?? null; }
  findActiveForTenant(t: number) { return this.keys.find((k) => k.target_tenant_id === t && k.status === "active") ?? null; }
  latestForTenant(t: number) { return this.keys.filter((k) => k.target_tenant_id === t).pop() ?? null; }
  endActive(id: number, d: EndSupportKeyInput) {
    const k = this.keys.find((r) => r.id === id && r.status === "active");
    if (!k) return false;
    k.status = d.status;
    return true;
  }
  touchLastUsed() { return true; }
  insertCall(d: InsertSupportKeyCallInput) {
    this.calls.push({
      id: this.calls.length + 1, support_key_id: d.supportKeyId, target_tenant_id: d.targetTenantId, method: d.method,
      path: d.path, allowed: d.allowed ? 1 : 0, refusal_code: d.refusalCode, created_at: d.now, updated_at: d.now,
    });
    return this.calls.length;
  }
  countAllowedCallsSince() { return 2; }
  recentCalls() { return []; }
}

let repo: MemRepo;
let clock: Date;
let shopStatus: "active" | "suspended" | null;
let admin: { id: number; username: string } | null;
let key: string;

function service(): SupportKeyService {
  return new SupportKeyService({
    repo: repo as unknown as SupportKeyRepository,
    shopStatus: () => shopStatus,
    firstActiveAdmin: () => admin,
    audit: { platform: () => undefined, shop: () => undefined },
    now: () => clock,
  });
}

function app(): Express {
  const a = express();
  a.use(supportReadOnly);
  // Two authenticateJWT layers, the way some routers stack them.
  a.get("/api/probe", authenticateJWT, authenticateJWT, requireRole(["admin"]), (req, res) => {
    res.json({ success: true, user: req.user, tenant: getCurrentTenantId() });
  });
  a.get("/api/platform-only", authenticateJWT, requireSuperAdmin, (_req, res) => res.json({ success: true }));
  return a;
}

beforeEach(() => {
  repo = new MemRepo();
  clock = new Date("2026-12-06T10:00:00.000Z");
  shopStatus = "active";
  admin = { id: 3, username: "boss" };
  mockResolveTenantHost.mockImplementation(() => ({ kind: "disabled" }));
  const svc = service();
  setSupportKeyServiceForTests(svc);
  const r = svc.mint(5, { userId: 1, username: "owner", role: "super_admin" });
  if (!r.success) throw new Error("mint failed");
  key = r.data.key;
});

afterEach(() => {
  setSupportKeyServiceForTests(null);
  jest.restoreAllMocks();
});

const get = (path: string, k: string | null = key) => {
  const r = request(app()).get(path);
  return k === null ? r : r.set("X-LiraTek-Support-Key", k);
};

describe("valid key", () => {
  it("reads as the shop's first active admin, in the shop's tenant scope", async () => {
    const res = await get("/api/probe");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.user).toMatchObject({
      userId: 3,
      username: "boss",
      role: "admin",
      tenantId: 5,
      support: { keyId: repo.keys[0].key_id },
    });
    expect(res.body.tenant).toBe(5);
  });

  it("writes exactly one allowed call row, path only", async () => {
    await get("/api/probe?search=Sami%20Haddad&phone=70123456");
    expect(repo.calls).toHaveLength(1);
    expect(repo.calls[0]).toMatchObject({
      support_key_id: 1,
      target_tenant_id: 5,
      method: "GET",
      path: "/api/probe",
      allowed: 1,
      refusal_code: null,
    });
  });
});

describe("refusals (HTTP 200 envelope)", () => {
  const expectRefused = async (code: string) => {
    const res = await get("/api/probe");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: false, code });
    expect(typeof res.body.error).toBe("string");
  };

  it("malformed → INVALID_SUPPORT_KEY, nothing recorded", async () => {
    key = "garbage";
    await expectRefused("INVALID_SUPPORT_KEY");
    expect(repo.calls).toHaveLength(0);
  });

  it("wrong secret → INVALID_SUPPORT_KEY, recorded as refused", async () => {
    key = key.replace(/_[0-9a-f]{64}$/, `_${"0".repeat(64)}`);
    await expectRefused("INVALID_SUPPORT_KEY");
    expect(repo.calls).toEqual([expect.objectContaining({ allowed: 0, refusal_code: "INVALID_SUPPORT_KEY" })]);
  });

  it("expired → SUPPORT_EXPIRED", async () => {
    clock = new Date("2027-01-06T00:00:00.000Z");
    setSupportKeyServiceForTests(service());
    await expectRefused("SUPPORT_EXPIRED");
  });

  it("revoked → SUPPORT_OFF", async () => {
    repo.keys[0].status = "revoked";
    await expectRefused("SUPPORT_OFF");
  });

  it("switched off by the shop → SUPPORT_OFF", async () => {
    repo.keys[0].status = "switched_off";
    await expectRefused("SUPPORT_OFF");
  });

  it("shop suspended → SUPPORT_SHOP_INACTIVE", async () => {
    shopStatus = "suspended";
    await expectRefused("SUPPORT_SHOP_INACTIVE");
  });

  it("no active admin → SUPPORT_NO_ADMIN", async () => {
    admin = null;
    await expectRefused("SUPPORT_NO_ADMIN");
  });

  it("another shop's host → INVALID_SUPPORT_KEY", async () => {
    mockResolveTenantHost.mockImplementation(() => ({
      kind: "tenant",
      slug: "six",
      tenant: { id: 6, slug: "six" } as TenantEntity,
    }));
    await expectRefused("INVALID_SUPPORT_KEY");
    expect(repo.calls[0]).toMatchObject({ allowed: 0, refusal_code: "INVALID_SUPPORT_KEY" });
  });

  it("the platform host → INVALID_SUPPORT_KEY", async () => {
    mockResolveTenantHost.mockImplementation(() => ({ kind: "platform", host: "www.liratek.shop" }));
    await expectRefused("INVALID_SUPPORT_KEY");
  });

  it("its own shop's host → allowed", async () => {
    mockResolveTenantHost.mockImplementation(() => ({
      kind: "tenant",
      slug: "five",
      tenant: { id: 5, slug: "five" } as TenantEntity,
    }));
    const res = await get("/api/probe");
    expect(res.body.success).toBe(true);
  });
});

describe("Bearer wins", () => {
  it("with a Bearer token the key is ignored and nothing is recorded", async () => {
    const res = await request(app())
      .get("/api/probe")
      .set("X-LiraTek-Support-Key", key)
      .set("Authorization", "Bearer not-a-real-token");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Invalid token" });
    expect(repo.calls).toHaveLength(0);
  });

  it("an expired key with a Bearer is still decided by the Bearer", async () => {
    repo.keys[0].status = "revoked";
    const res = await request(app())
      .get("/api/probe")
      .set("X-LiraTek-Support-Key", key)
      .set("Authorization", "Bearer not-a-real-token");
    expect(res.body).toEqual({ error: "Invalid token" });
  });
});

describe("authenticateJWT on its own (no gate mounted)", () => {
  it("still refuses a write and a deny-listed path for a support caller", async () => {
    const bare = express();
    bare.post("/api/x", authenticateJWT, (_req, res) => res.json({ success: true, reached: true }));
    bare.get("/api/settings", authenticateJWT, (_req, res) => res.json({ success: true, reached: true }));
    const w = await request(bare).post("/api/x").set("X-LiraTek-Support-Key", key);
    expect(w.body).toMatchObject({ success: false, code: "SUPPORT_READ_ONLY" });
    const d = await request(bare).get("/api/settings").set("X-LiraTek-Support-Key", key);
    expect(d.body).toMatchObject({ success: false, code: "SUPPORT_DENIED_PATH" });
  });
});

describe("T019 — sessions are never touched by a support caller", () => {
  it("never validates (and so never creates or extends) a session row", async () => {
    const spy = jest.spyOn(getAuthService(), "validateSession");
    const res = await get("/api/probe");
    expect(res.body.success).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    expect(res.body.user.sessionToken).not.toBe("");
    expect(res.body.user.sessionToken.startsWith("support:")).toBe(true);
  });

  it("never rides the shop admin's live profits unlock (the password gate stays shut)", async () => {
    const { grantProfitsUnlock, requireProfitsUnlock, revokeProfitsUnlock } = await import("../profitsUnlock.js");
    grantProfitsUnlock(5, 3); // the shop's admin (id 3) unlocked Profits on their own screen
    try {
      const a = express();
      a.use(supportReadOnly);
      a.get("/api/profits/summary", authenticateJWT, requireProfitsUnlock, (_req, res) => res.json({ success: true }));
      const res = await request(a).get("/api/profits/summary").set("X-LiraTek-Support-Key", key);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ success: false, error: "Profits locked" });
    } finally {
      revokeProfitsUnlock(5, 3);
    }
  });

  it("cannot pass requireSuperAdmin", async () => {
    const res = await get("/api/platform-only");
    expect(res.status).toBe(403);
  });
});
