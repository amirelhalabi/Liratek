/**
 * LIRA-415 T007 (guard, written first, research R3) — ChatGPT tokens and
 * LiraTek session JWTs never pass for each other.
 *
 * (a) A VALID `ltc_` access token (one /mcp accepts — proven in the same
 *     test) gets 401 on `GET /api/debts/debtors` (real authenticateJWT).
 * (b) A VALID web session JWT (one authenticateJWT accepts — proven in the
 *     same test) gets 401 on `POST /mcp`, with a WWW-Authenticate header
 *     naming the protected-resource metadata. Since the Phase 3 orchestrator
 *     decision, a token that matches NO connection leaves no call row (only
 *     a warning), so anonymous traffic cannot grow `chatgpt_calls`; a known
 *     connection's refused token still writes one.
 * Plus the switch: with CHATGPT_APP_ENABLED off, every ChatGPT route 404s.
 *
 * Real ChatGptConnectionService over an in-memory repository (backend jest
 * stubs better-sqlite3); the session lookup is stubbed with jest.spyOn.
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
import {
  ChatGptConnectionService,
  getAuthService,
  hashToken,
  type ChatGptAccessTokenRow,
  type ChatGptConnectionRepository,
  type ChatGptConnectionRow,
  type InsertChatGptCallInput,
  type SafeUser,
} from "@liratek/core";
import { authenticateJWT } from "../../middleware/auth.js";
import debtsRouter from "../debts.js";
import { chatgptRouter } from "../../mcp/router.js";
import { setChatGptConnectionServiceForTests } from "../../mcp/auth.js";

const LTC = "ltc_" + "c".repeat(64);
const NOW = new Date("2026-12-08T10:00:00.000Z");

const tokenRow: ChatGptAccessTokenRow = {
  id: 1,
  connection_id: 3,
  token_hash: hashToken(LTC),
  expires_at: "2026-12-08T11:00:00.000Z",
  created_at: NOW.toISOString(),
  updated_at: NOW.toISOString(),
};
const connRow: ChatGptConnectionRow = {
  id: 3,
  target_tenant_id: 5,
  user_id: 11,
  user_display_name: "owner",
  client_id: "ltcc_" + "a".repeat(32),
  status: "active",
  ended_reason: null,
  ended_at: null,
  ended_by_user_id: null,
  consent_locale: "en",
  consented_at: NOW.toISOString(),
  last_used_at: null,
  refresh_token_hash: null,
  refresh_previous_hash: null,
  created_at: NOW.toISOString(),
  updated_at: NOW.toISOString(),
};

let calls: InsertChatGptCallInput[];

function service(now: Date = NOW): ChatGptConnectionService {
  const repo = {
    findAccessTokenByHash: (h: string) => (h === tokenRow.token_hash ? tokenRow : null),
    findConnection: (id: number) => (id === 3 ? connRow : null),
    endConnection: () => true,
    touchLastUsed: () => true,
    insertCall: (c: InsertChatGptCallInput) => {
      calls.push(c);
      return calls.length;
    },
  };
  return new ChatGptConnectionService({
    repo: repo as unknown as ChatGptConnectionRepository,
    userFacts: () => ({ role: "admin", isActive: true }),
    shopStatus: () => "active",
    now: () => now,
  });
}

function app(): Express {
  const a = express();
  a.use(express.json());
  a.use(chatgptRouter);
  a.get("/api/probe", authenticateJWT, (_req, res) => res.json({ success: true }));
  a.use("/api/debts", debtsRouter);
  return a;
}

const ACCEPT = "application/json, text/event-stream";
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

function webJwt(): string {
  return jwt.sign({ userId: 11, role: "admin", tenantId: 5, sessionToken: "web-session" }, SECRET, {
    expiresIn: "1h",
  });
}

beforeEach(() => {
  calls = [];
  process.env.CHATGPT_APP_ENABLED = "true";
  setChatGptConnectionServiceForTests(service());
  jest.restoreAllMocks();
  jest
    .spyOn(getAuthService(), "validateSession")
    .mockImplementation(async (t: string) =>
      t === "web-session" ? ({ id: 11, username: "owner", role: "admin", tenant_id: 5, is_active: 1 } as unknown as SafeUser) : null,
    );
});

afterAll(() => {
  delete process.env.CHATGPT_APP_ENABLED;
  setChatGptConnectionServiceForTests(null);
});

describe("(a) a ChatGPT access token never works on /api", () => {
  it("the ltc_ token IS valid on /mcp", async () => {
    const res = await request(app())
      .post("/mcp")
      .set("Authorization", `Bearer ${LTC}`)
      .set("Accept", ACCEPT)
      .send(listTools);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.result.tools)).toBe(true);
  });

  it("the same ltc_ token gets 401 on GET /api/debts/debtors", async () => {
    const res = await request(app()).get("/api/debts/debtors").set("Authorization", `Bearer ${LTC}`);
    expect(res.status).toBe(401);
  });
});

describe("(b) a web session JWT never works on /mcp", () => {
  it("the JWT IS valid on /api", async () => {
    const res = await request(app()).get("/api/probe").set("Authorization", `Bearer ${webJwt()}`);
    expect(res.status).toBe(200);
  });

  it("the same JWT gets 401 on POST /mcp with WWW-Authenticate, and no call row (no connection matched)", async () => {
    const res = await request(app())
      .post("/mcp")
      .set("Authorization", `Bearer ${webJwt()}`)
      .set("Accept", ACCEPT)
      .send(listTools);
    expect(res.status).toBe(401);
    const www = res.headers["www-authenticate"];
    expect(www).toContain('resource_metadata="');
    expect(www).toContain('/.well-known/oauth-protected-resource/mcp"');
    expect(www).toContain('error="invalid_token"');
    expect(res.body).toEqual({});
    expect(calls).toHaveLength(0);
  });

  it("an expired token of a KNOWN connection is refused and DOES leave a refused call row", async () => {
    setChatGptConnectionServiceForTests(service(new Date("2026-12-08T12:00:00.000Z")));
    const res = await request(app())
      .post("/mcp")
      .set("Authorization", `Bearer ${LTC}`)
      .set("Accept", ACCEPT)
      .send(listTools);
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ outcome: "refused", reason: "invalid_token", tool: "-", connectionId: 3 });
  });

  it("no Authorization header at all also gets 401 with WWW-Authenticate", async () => {
    const res = await request(app()).post("/mcp").set("Accept", ACCEPT).send(listTools);
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain("resource_metadata=");
  });
});

describe("CHATGPT_APP_ENABLED", () => {
  it("off: /mcp and the ChatGPT /.well-known routes 404, even with a valid token", async () => {
    process.env.CHATGPT_APP_ENABLED = "false";
    const mcp = await request(app())
      .post("/mcp")
      .set("Authorization", `Bearer ${LTC}`)
      .set("Accept", ACCEPT)
      .send(listTools);
    expect(mcp.status).toBe(404);
    const wk = await request(app()).get("/.well-known/oauth-protected-resource/mcp");
    expect(wk.status).toBe(404);
    const oauth = await request(app()).get("/oauth/authorize");
    expect(oauth.status).toBe(404);
  });

  it("on: GET and DELETE /mcp answer 405", async () => {
    const g = await request(app()).get("/mcp").set("Authorization", `Bearer ${LTC}`);
    expect(g.status).toBe(405);
    const d = await request(app()).delete("/mcp").set("Authorization", `Bearer ${LTC}`);
    expect(d.status).toBe(405);
  });
});
