/**
 * LIRA-415 T038 (guard, written first) — the shop's ChatGPT connections
 * routes (contracts/shop-settings-api.md):
 *
 *   GET  /api/chatgpt-connections                  { connections: [...] }
 *   POST /api/chatgpt-connections/:id/disconnect   envelope, idempotent
 *
 * - authenticateJWT then admin: staff get 403 `{ success: false }`;
 * - GET lists only this shop's connections, never token hashes;
 * - disconnecting another shop's connection is refused (same answer as an
 *   unknown id) and leaves it active;
 * - disconnecting an already-ended connection still answers success;
 * - after disconnect, the connection's `ltc_` access token gets 401 on /mcp
 *   on the very next request (SC-005);
 * - a support-key caller is refused (LIRA-411 deny list).
 *
 * The route and /mcp share ONE ChatGptConnectionService (the harness's,
 * over the in-memory platform tables), so the 401 proves the shared state.
 * The session lookup is stubbed with jest.spyOn, as in T007.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const SECRET = "test-secret-at-least-32-characters-long!";
jest.mock("@liratek/core", () => {
  const actual = jest.requireActual<typeof import("@liratek/core")>("@liratek/core");
  return { ...actual, JWT_SECRET: "test-secret-at-least-32-characters-long!", JWT_EXPIRES_IN: "7d" };
});

import express, { type Express } from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { getAuthService, hashToken, type SafeUser } from "@liratek/core";
import { chatgptRouter } from "../../mcp/router.js";
import { setChatGptConnectionServiceForTests } from "../../mcp/auth.js";
import { createHarness, type Harness } from "../../mcp/__testkit__/chatgptOAuthHarness.js";
import chatgptConnectionsRoutes from "../chatgptConnections.js";

const ACCEPT = "application/json, text/event-stream";
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

let h: Harness;

const SESSIONS: Record<string, { id: number; username: string; role: string; tenant_id: number }> = {
  "admin-5": { id: 11, username: "owner", role: "admin", tenant_id: 5 },
  "staff-5": { id: 12, username: "cashier", role: "staff", tenant_id: 5 },
};

function webJwt(session: keyof typeof SESSIONS): string {
  const s = SESSIONS[session]!;
  return jwt.sign({ userId: s.id, role: s.role, tenantId: s.tenant_id, sessionToken: session }, SECRET, {
    expiresIn: "1h",
  });
}

function app(): Express {
  const a = express();
  a.use(express.json());
  a.use(chatgptRouter);
  a.use("/api/chatgpt-connections", chatgptConnectionsRoutes);
  return a;
}

/** A connection of `tenantId` with one live access token; returns both. */
function seedConnection(tenantId: number, userId: number, name: string): { id: number; token: string } {
  const now = h.now().toISOString();
  const conn = h.repo.insertConnection({
    targetTenantId: tenantId,
    userId,
    userDisplayName: name,
    clientId: "ltcc_" + "a".repeat(32),
    consentLocale: "en",
    refreshTokenHash: hashToken(`ltr_${tenantId}_${userId}_${h.repo.connections.length}`),
    now,
  });
  const token = "ltc_" + String(conn.id).padStart(64, "0");
  h.repo.insertAccessToken({
    connectionId: conn.id,
    tokenHash: hashToken(token),
    expiresAt: new Date(h.now().getTime() + 3600_000).toISOString(),
    now,
  });
  return { id: conn.id, token };
}

beforeEach(() => {
  process.env.CHATGPT_APP_ENABLED = "true";
  h = createHarness();
  setChatGptConnectionServiceForTests(h.svc);
  jest.restoreAllMocks();
  jest.spyOn(getAuthService(), "validateSession").mockImplementation(async (t: string) => {
    const s = SESSIONS[t];
    return s ? ({ ...s, is_active: 1 } as unknown as SafeUser) : null;
  });
});

afterAll(() => {
  delete process.env.CHATGPT_APP_ENABLED;
  setChatGptConnectionServiceForTests(null);
});

describe("auth", () => {
  it("refuses a request without a token (401)", async () => {
    const res = await request(app()).get("/api/chatgpt-connections");
    expect(res.status).toBe(401);
  });

  it("refuses staff with 403 { success: false } on both routes", async () => {
    const { id } = seedConnection(5, 11, "owner");
    const list = await request(app())
      .get("/api/chatgpt-connections")
      .set("Authorization", `Bearer ${webJwt("staff-5")}`);
    expect(list.status).toBe(403);
    expect(list.body.success).toBe(false);
    const post = await request(app())
      .post(`/api/chatgpt-connections/${id}/disconnect`)
      .set("Authorization", `Bearer ${webJwt("staff-5")}`)
      .send({});
    expect(post.status).toBe(403);
    expect(post.body.success).toBe(false);
    expect(h.repo.findConnection(id)!.status).toBe("active");
  });

  it("refuses a support-key caller (deny list), even on GET", async () => {
    seedConnection(5, 11, "owner");
    const res = await request(app())
      .get("/api/chatgpt-connections")
      .set("x-liratek-support-key", "lsk_" + "b".repeat(48));
    expect(res.body.success).not.toBe(true);
    expect(res.body.data).toBeUndefined();
  });
});

describe("GET /api/chatgpt-connections", () => {
  it("says whether the app is switched on, so the Settings tab can hide itself", async () => {
    const on = await request(app())
      .get("/api/chatgpt-connections")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(on.body.success).toBe(true);
    expect(on.body.data.available).toBe(true);
    process.env.CHATGPT_APP_ENABLED = "false";
    const off = await request(app())
      .get("/api/chatgpt-connections")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(off.body.success).toBe(true);
    expect(off.body.data.available).toBe(false);
  });

  it("lists only this shop's connections, in the contract shape, without token hashes", async () => {
    const mine = seedConnection(5, 11, "owner");
    seedConnection(6, 21, "other-owner");
    const res = await request(app())
      .get("/api/chatgpt-connections")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.connections).toEqual([
      {
        id: mine.id,
        connected_by: "owner",
        consented_at: h.now().toISOString(),
        last_used_at: null,
        status: "active",
        ended_at: null,
      },
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/hash|client_id|ltc_|ltr_/);
  });

  it("lists active first, then ones ended in the last 30 days; older ended ones drop off", async () => {
    const old = seedConnection(5, 11, "owner");
    h.repo.endConnection(old.id, "disconnected", "shop_disconnected", 11, h.now().toISOString());
    h.advance(31 * 24 * 3600_000);
    const recent = seedConnection(5, 11, "owner");
    h.repo.endConnection(recent.id, "ended", "admin_removed", null, h.now().toISOString());
    const live = seedConnection(5, 11, "owner");
    const res = await request(app())
      .get("/api/chatgpt-connections")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(res.body.data.connections.map((c: { id: number }) => c.id)).toEqual([live.id, recent.id]);
  });
});

describe("POST /api/chatgpt-connections/:id/disconnect", () => {
  it("disconnects, records who, and the token gets 401 on /mcp on the very next request", async () => {
    const { id, token } = seedConnection(5, 11, "owner");
    const before = await request(app())
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", ACCEPT)
      .send(listTools);
    expect(before.status).toBe(200);

    const res = await request(app())
      .post(`/api/chatgpt-connections/${id}/disconnect`)
      .set("Authorization", `Bearer ${webJwt("admin-5")}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    const conn = h.repo.findConnection(id)!;
    expect(conn.status).toBe("disconnected");
    expect(conn.ended_reason).toBe("shop_disconnected");
    expect(conn.ended_by_user_id).toBe(11);
    expect(h.repo.tokens.filter((t) => t.connection_id === id)).toHaveLength(0);

    const after = await request(app())
      .post("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", ACCEPT)
      .send(listTools);
    expect(after.status).toBe(401);
    expect(after.headers["www-authenticate"]).toContain('error="invalid_token"');
  });

  it("answers success when the connection already ended (idempotent), and changes nothing", async () => {
    const { id } = seedConnection(5, 11, "owner");
    h.repo.endConnection(id, "ended", "admin_removed", null, h.now().toISOString());
    const res = await request(app())
      .post(`/api/chatgpt-connections/${id}/disconnect`)
      .set("Authorization", `Bearer ${webJwt("admin-5")}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    const conn = h.repo.findConnection(id)!;
    expect(conn.status).toBe("ended");
    expect(conn.ended_reason).toBe("admin_removed");
  });

  it("refuses another shop's connection exactly like an unknown id, and leaves it active", async () => {
    const theirs = seedConnection(6, 21, "other-owner");
    const res = await request(app())
      .post(`/api/chatgpt-connections/${theirs.id}/disconnect`)
      .set("Authorization", `Bearer ${webJwt("admin-5")}`)
      .send({});
    const unknown = await request(app())
      .post(`/api/chatgpt-connections/99999/disconnect`)
      .set("Authorization", `Bearer ${webJwt("admin-5")}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body).toEqual(unknown.body);
    expect(h.repo.findConnection(theirs.id)!.status).toBe("active");
    expect(h.repo.tokens.filter((t) => t.connection_id === theirs.id)).toHaveLength(1);
  });

  it("refuses a non-numeric id with the envelope (HTTP 200)", async () => {
    const res = await request(app())
      .post(`/api/chatgpt-connections/abc/disconnect`)
      .set("Authorization", `Bearer ${webJwt("admin-5")}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
  });
});

/**
 * LIRA-415 T050 (US7, written first) — Recent questions:
 * GET /api/chatgpt-connections/calls returns at most 100 calls, newest
 * first, this shop only, refused rows included; staff are refused.
 * Seeded through the real `recordCall` path (subject filter applied).
 */
describe("GET /api/chatgpt-connections/calls", () => {
  const record = (tenantId: number, over: Partial<Parameters<Harness["svc"]["recordCall"]>[0]> = {}) => {
    h.svc.recordCall({
      connectionId: 1,
      tenantId,
      tool: "get_sales_summary",
      subject: "2026-12-08",
      outcome: "answered",
      reason: null,
      durationMs: 12,
      ...over,
    });
    h.advance(1000);
  };

  it("returns at most 100, newest first, this shop only, including refused rows", async () => {
    for (let i = 0; i < 100; i += 1) record(5);
    record(6, { tool: "list_debtors", subject: null });
    record(5, { tool: "list_debtors", subject: "client:42" });
    record(5, { tool: "-", subject: null, outcome: "refused", reason: "invalid_token" });
    const res = await request(app())
      .get("/api/chatgpt-connections/calls?limit=100")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const calls = res.body.data.calls as Array<Record<string, unknown>>;
    expect(calls).toHaveLength(100);
    expect(calls[0]).toEqual({
      id: expect.any(Number),
      at: expect.any(String),
      // Recent questions groups repeats by connection (owner design 2026-12-08)
      connection_id: 1,
      tool: "-",
      subject_day: null,
      subject_client_id: null,
      outcome: "refused",
      reason: "invalid_token",
    });
    expect(calls[1]).toMatchObject({
      tool: "list_debtors",
      subject_day: null,
      subject_client_id: 42,
      outcome: "answered",
      reason: null,
    });
    expect(calls[2]).toMatchObject({ tool: "get_sales_summary", subject_day: "2026-12-08", subject_client_id: null });
    const times = calls.map((c) => Date.parse(String(c.at)));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    // shop 6's call is newer than 98 of shop 5's, and never appears
    expect(calls.some((c) => c.tool === "list_debtors" && c.subject_client_id === null)).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/target_tenant_id|duration_ms/);
  });

  it("defaults to 100 and never returns more, whatever limit is asked", async () => {
    for (let i = 0; i < 105; i += 1) record(5);
    const plain = await request(app())
      .get("/api/chatgpt-connections/calls")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(plain.body.data.calls).toHaveLength(100);
    const three = await request(app())
      .get("/api/chatgpt-connections/calls?limit=3")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(three.body.data.calls).toHaveLength(3);
    const tooMany = await request(app())
      .get("/api/chatgpt-connections/calls?limit=500")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(tooMany.status).toBe(200);
    expect(tooMany.body.success).toBe(false);
    expect(tooMany.body.data).toBeUndefined();
  });

  it("answers an empty list when ChatGPT never asked anything", async () => {
    const res = await request(app())
      .get("/api/chatgpt-connections/calls")
      .set("Authorization", `Bearer ${webJwt("admin-5")}`);
    expect(res.body).toEqual({ success: true, data: { calls: [] } });
  });

  it("refuses staff with 403 { success: false }", async () => {
    record(5);
    const res = await request(app())
      .get("/api/chatgpt-connections/calls")
      .set("Authorization", `Bearer ${webJwt("staff-5")}`);
    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.data).toBeUndefined();
  });
});
