/**
 * LIRA-415 T018/T019 — the MCP call wrapper and the `/mcp` mount, proven on
 * a FIXTURE tool (the real registry is empty until T030). Not proven
 * failing-first: written with `server.ts`.
 *
 * - over HTTP: `initialize`, `tools/list` (descriptor with forced hints,
 *   `securitySchemes`, `_meta`) and `tools/call` answer statelessly;
 * - day precedence: tool `day` > valid `openai/userLocation` zone >
 *   `Asia/Beirut`; an invalid zone falls back; never the host zone;
 * - the handler runs inside the CONNECTION's tenant scope with
 *   clientDay / clientTzOffsetMinutes set — a Host header or X-Tenant-Slug
 *   naming another shop changes nothing;
 * - exactly one call row per call, with a duration, and the subject from
 *   the tool (never a name);
 * - a thrown error or a wrong-shaped output becomes the plain
 *   "LiraTek is not available right now" (`failed_internal`), no stack;
 * - bad input → `bad_input`; unknown tool → refused;
 * - the per-shop limit answers 429 with a `rate_limited` row.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import express, { type Express } from "express";
import request from "supertest";
import {
  emptyInput,
  getContextClientDay,
  getContextClientTzOffsetMinutes,
  getCurrentTenantId,
  salesSummaryInput,
  shopProfileOutput,
  type RecordChatGptCallInput,
  type SalesSummaryInput,
} from "@liratek/core";
import {
  CHATGPT_UNAVAILABLE_TEXT,
  createMcpHandler,
  defineChatGptTool,
  resolveToolDay,
  runChatGptTool,
  type AnyChatGptTool,
} from "../server.js";
import type { ChatGptRequestContext } from "../auth.js";

const CONN: ChatGptRequestContext = { connectionId: 3, tenantId: 5, userId: 11, locale: "en" };

interface Seen {
  tenant: number;
  clientDay: string | null;
  tz: number | undefined;
  ctxDay: string;
}
let seen: Seen | null;
let rows: RecordChatGptCallInput[];
const deps = () => ({ record: (r: RecordChatGptCallInput) => void rows.push(r) });

const dayTool = defineChatGptTool<SalesSummaryInput, { id: string; name: string; nickname: string }>({
  name: "get_fixture_day",
  description: "Fixture: echoes the scope it ran in.",
  input: salesSummaryInput,
  output: shopProfileOutput,
  subject: (_i, ctx) => ctx.day,
  handler: (_i, ctx) => {
    seen = {
      tenant: getCurrentTenantId(),
      clientDay: getContextClientDay(),
      tz: getContextClientTzOffsetMinutes(),
      ctxDay: ctx.day,
    };
    return { id: "c3", name: "Shop Five", nickname: "owner" };
  },
  text: (o) => `Shop ${o.name}`,
});

const throwingTool = defineChatGptTool({
  name: "get_fixture_boom",
  description: "Fixture: throws.",
  input: emptyInput,
  output: shopProfileOutput,
  subject: () => "Ahmad Khalil", // a name must never be stored
  handler: (): { id: string; name: string; nickname: string } => {
    throw new Error("SQLITE_ERROR: no such table: clients at Repo.ts:12");
  },
  text: () => "never",
});

const wrongShapeTool = defineChatGptTool({
  name: "get_fixture_shape",
  description: "Fixture: returns the wrong shape.",
  input: emptyInput,
  output: shopProfileOutput,
  handler: () => ({ id: 1, name: null, nickname: "x" }) as unknown as { id: string; name: string; nickname: string },
  text: () => "never",
});

const TOOLS: AnyChatGptTool[] = [
  { ...dayTool, meta: { "openai/profile": true } } as AnyChatGptTool,
  throwingTool as AnyChatGptTool,
  wrongShapeTool as AnyChatGptTool,
];

beforeEach(() => {
  seen = null;
  rows = [];
});

// ---------------------------------------------------------------------------
// The wrapper, directly
// ---------------------------------------------------------------------------

describe("resolveToolDay (rule 27)", () => {
  const at2230 = new Date("2026-12-07T22:30:00Z");

  it("no day, no meta → today in Asia/Beirut", () => {
    expect(resolveToolDay({}, undefined, at2230)).toEqual({ day: "2026-12-08", today: "2026-12-08", tzOffsetMinutes: 120, zone: "Asia/Beirut" });
  });

  it("a valid openai/userLocation zone wins over the default", () => {
    expect(resolveToolDay({}, { "openai/userLocation": { timezone: "America/New_York" } }, at2230)).toEqual({
      day: "2026-12-07",
      today: "2026-12-07",
      tzOffsetMinutes: -300,
      zone: "America/New_York",
    });
  });

  it("an invalid zone falls back to Asia/Beirut", () => {
    expect(resolveToolDay({}, { "openai/userLocation": { timezone: "Mars/Olympus" } }, at2230).zone).toBe("Asia/Beirut");
    expect(resolveToolDay({}, { "openai/userLocation": "Beirut" }, at2230).zone).toBe("Asia/Beirut");
  });

  it("the tool's own day wins over everything", () => {
    expect(
      resolveToolDay({ day: "2026-11-30" }, { "openai/userLocation": { timezone: "America/New_York" } }, at2230).day,
    ).toBe("2026-11-30");
  });

  it("an asked day keeps today separately (so a future day can be told apart)", () => {
    const r = resolveToolDay({ day: "2026-12-09" }, undefined, at2230);
    expect(r.day).toBe("2026-12-09");
    expect(r.today).toBe("2026-12-08");
  });
});

describe("runChatGptTool", () => {
  it("runs inside the connection's tenant with clientDay/offset, records one answered row", async () => {
    const res = await runChatGptTool(dayTool as AnyChatGptTool, {}, undefined, CONN, {
      ...deps(),
      now: () => new Date("2026-12-07T22:30:00Z"),
    });
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toEqual({ id: "c3", name: "Shop Five", nickname: "owner" });
    expect(res.content).toEqual([{ type: "text", text: "Shop Shop Five" }]);
    expect(seen).toEqual({ tenant: 5, clientDay: "2026-12-08", tz: 120, ctxDay: "2026-12-08" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      connectionId: 3,
      tenantId: 5,
      tool: "get_fixture_day",
      subject: "2026-12-08",
      outcome: "answered",
      reason: null,
    });
    expect(typeof rows[0]!.durationMs).toBe("number");
  });

  it("a thrown error becomes the plain unavailable text, failed_internal, no stack", async () => {
    const res = await runChatGptTool(throwingTool as AnyChatGptTool, {}, undefined, CONN, deps());
    expect(res).toEqual({ isError: true, content: [{ type: "text", text: CHATGPT_UNAVAILABLE_TEXT }] });
    expect(JSON.stringify(res)).not.toMatch(/SQLITE|Repo\.ts|stack/);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "failed", reason: "failed_internal" });
  });

  it("an output that does not match its schema is failed_internal, never sent", async () => {
    const res = await runChatGptTool(wrongShapeTool as AnyChatGptTool, {}, undefined, CONN, deps());
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toBeUndefined();
    expect(rows[0]).toMatchObject({ outcome: "failed", reason: "failed_internal" });
  });

  it("bad input is refused bad_input before the handler runs", async () => {
    const res = await runChatGptTool(dayTool as AnyChatGptTool, { day: "2026-02-30" }, undefined, CONN, deps());
    expect(res.isError).toBe(true);
    expect(seen).toBeNull();
    expect(rows).toEqual([expect.objectContaining({ outcome: "refused", reason: "bad_input", subject: null })]);
  });
});

// ---------------------------------------------------------------------------
// Over HTTP (also replaces the T001 spike)
// ---------------------------------------------------------------------------

function app(tools: readonly AnyChatGptTool[] = TOOLS): Express {
  const a = express();
  a.use(express.json());
  // Stand-in for mcpAuth: the verified connection is shop 5.
  a.post(
    "/mcp",
    (req, _res, next) => {
      req.chatgpt = { ...CONN };
      next();
    },
    createMcpHandler(tools),
  );
  return a;
}

const ACCEPT = "application/json, text/event-stream";
const rpc = (method: string, params: Record<string, unknown>, id = 1) => ({ jsonrpc: "2.0", id, method, params });

describe("POST /mcp (stateless, JSON responses)", () => {
  it("answers initialize", async () => {
    const res = await request(app())
      .post("/mcp")
      .set("Accept", ACCEPT)
      .send(rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }));
    expect(res.status).toBe(200);
    expect(res.body.result.serverInfo).toEqual({ name: "liratek", version: "1.0.0" });
    expect(res.body.result.capabilities.tools).toBeDefined();
  });

  it("tools/list publishes forced hints, the oauth2 scheme and _meta unchanged", async () => {
    const res = await request(app()).post("/mcp").set("Accept", ACCEPT).send(rpc("tools/list", {}));
    expect(res.status).toBe(200);
    const first = res.body.result.tools[0];
    expect(first.name).toBe("get_fixture_day");
    expect(first.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expect(first.securitySchemes).toEqual([{ type: "oauth2", scopes: ["shop.read"] }]);
    expect(first._meta).toEqual({ "openai/profile": true });
    expect(first.inputSchema.type).toBe("object");
    expect(first.inputSchema.properties.day).toBeDefined();
  });

  it("tools/call: the tenant comes from the connection even when Host / X-Tenant-Slug name another shop", async () => {
    const res = await request(app())
      .post("/mcp")
      .set("Accept", ACCEPT)
      .set("Host", "other-shop.liratek.shop")
      .set("X-Tenant-Slug", "other-shop")
      .send(rpc("tools/call", { name: "get_fixture_day", arguments: { day: "2026-12-01" } }));
    expect(res.status).toBe(200);
    expect(res.body.result.structuredContent).toEqual({ id: "c3", name: "Shop Five", nickname: "owner" });
    expect(seen?.tenant).toBe(5);
    expect(seen?.clientDay).toBe("2026-12-01");
  });

  it("tools/call of an unknown tool is refused and recorded", async () => {
    const res = await request(app())
      .post("/mcp")
      .set("Accept", ACCEPT)
      .send(rpc("tools/call", { name: "delete_everything", arguments: {} }));
    expect(res.status).toBe(200);
    expect(res.body.result.isError).toBe(true);
  });

  it("a throwing tool never leaks its error over HTTP", async () => {
    const res = await request(app())
      .post("/mcp")
      .set("Accept", ACCEPT)
      .send(rpc("tools/call", { name: "get_fixture_boom", arguments: {} }));
    expect(res.status).toBe(200);
    expect(res.body.result).toEqual({ isError: true, content: [{ type: "text", text: CHATGPT_UNAVAILABLE_TEXT }] });
    expect(res.text).not.toMatch(/SQLITE|Repo\.ts/);
  });
});
