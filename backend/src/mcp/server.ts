/**
 * LIRA-415 T018 — the MCP protocol layer for ChatGPT (contracts/mcp-tools.md,
 * research R5/R7).
 *
 * Built on the SDK's LOW-LEVEL `Server` plus a stateless
 * `StreamableHTTPServerTransport` created per request (T001 spike). Tool
 * descriptors are built here by hand from core's zod schemas
 * (`chatgptToolJsonSchema`), so the SDK never handles a zod-4 schema and
 * every descriptor carries exactly the fields OpenAI reviews.
 *
 * Every tool comes from ONE array, `CHATGPT_TOOLS`, and is published with
 * FORCED read-only hints and the `shop.read` OAuth scheme — a tool cannot
 * override them. Every call goes through `runChatGptTool`, which:
 *  1. validates the input with the core schema (`bad_input` on failure);
 *  2. resolves the day — the tool's `day` input, else
 *     `_meta["openai/userLocation"].timezone` when it is a valid IANA name,
 *     else `DEFAULT_SHOP_TIME_ZONE` — never the host's zone (rule 27);
 *  3. runs the handler inside `runWithTenant(tenantId, …, { clientDay,
 *     clientTzOffsetMinutes })`, the tenant taken from the verified
 *     connection only;
 *  4. records exactly one `chatgpt_calls` row with its duration;
 *  5. maps any thrown error to the plain "LiraTek is not available right
 *     now" (`failed_internal`) — never a stack trace or LiraTek detail.
 */
import type { Request, Response } from "express";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type ListToolsResult,
} from "@modelcontextprotocol/sdk/types.js";
import {
  DEFAULT_SHOP_TIME_ZONE,
  chatgptLogger,
  chatgptToolJsonSchema,
  dayInZone,
  isValidTimeZone,
  runWithTenant,
  type ChatGptCallReason,
  type ChatGptJsonSchema,
  type RecordChatGptCallInput,
} from "@liratek/core";
import { chatgptConnectionService, sendMcpUnauthorized, type ChatGptRequestContext } from "./auth.js";
import type { AnyChatGptTool, ChatGptToolContext } from "./toolDef.js";
import { profileTool } from "./tools/profile.js";
import { salesTool } from "./tools/sales.js";
import { debtorsTool } from "./tools/debtors.js";
import { owedTool } from "./tools/owed.js";
import { lowStockTool } from "./tools/lowStock.js";

// =============================================================================
// Tool definitions
// =============================================================================

export {
  defineChatGptTool,
  type AnyChatGptTool,
  type ChatGptToolContext,
  type ChatGptToolDef,
} from "./toolDef.js";

/**
 * THE registry; the annotations guard (`__tests__/toolAnnotations.test.ts`)
 * walks it. Each tool lives in `./tools/`.
 */
export const CHATGPT_TOOLS: readonly AnyChatGptTool[] = [
  profileTool as AnyChatGptTool,
  salesTool as AnyChatGptTool,
  debtorsTool as AnyChatGptTool,
  owedTool as AnyChatGptTool,
  lowStockTool as AnyChatGptTool,
];

// =============================================================================
// Descriptors
// =============================================================================

export const CHATGPT_TOOL_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const);

export const CHATGPT_SECURITY_SCHEMES: ReadonlyArray<{
  type: "oauth2";
  scopes: readonly string[];
}> = Object.freeze([Object.freeze({ type: "oauth2" as const, scopes: Object.freeze(["shop.read"]) })]);

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: ChatGptJsonSchema;
  outputSchema: ChatGptJsonSchema;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  securitySchemes: Array<{ type: "oauth2"; scopes: string[] }>;
  _meta?: Record<string, unknown>;
}

/**
 * The published descriptor. Built field by field, so nothing a tool object
 * carries besides its own name, description, schemas and `meta` can reach
 * ChatGPT — the hints and security scheme are always the forced ones.
 */
export function toolDescriptor(tool: AnyChatGptTool): McpToolDescriptor {
  const d: McpToolDescriptor = {
    name: tool.name,
    description: tool.description,
    inputSchema: chatgptToolJsonSchema(tool.input, "input"),
    outputSchema: chatgptToolJsonSchema(tool.output, "output"),
    annotations: { ...CHATGPT_TOOL_ANNOTATIONS },
    securitySchemes: CHATGPT_SECURITY_SCHEMES.map((s) => ({ type: s.type, scopes: [...s.scopes] })),
  };
  if (tool.meta) d._meta = { ...tool.meta };
  return d;
}

// =============================================================================
// The call wrapper
// =============================================================================

export const CHATGPT_UNAVAILABLE_TEXT = "LiraTek is not available right now";
export const CHATGPT_BAD_INPUT_TEXT = "LiraTek could not read that question. Please ask again.";

export interface ResolvedToolDay {
  day: string;
  /** Today in `zone` (differs from `day` when the tool asked for another day). */
  today: string;
  tzOffsetMinutes: number;
  zone: string;
}

/** The zone named by `_meta["openai/userLocation"].timezone`, if valid. */
function userLocationZone(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null) return null;
  const loc = (meta as Record<string, unknown>)["openai/userLocation"];
  if (typeof loc !== "object" || loc === null) return null;
  const tz = (loc as Record<string, unknown>).timezone;
  return isValidTimeZone(tz) ? tz : null;
}

/**
 * The day a call reports on: the tool's own `day` input when given, else
 * "today" in the user's zone (from `_meta`) or the shop default. The offset
 * is that zone's offset now, so repositories bound the day the same way the
 * web app does.
 */
export function resolveToolDay(
  input: unknown,
  meta: unknown,
  now: Date = new Date(),
): ResolvedToolDay {
  const zone = userLocationZone(meta) ?? DEFAULT_SHOP_TIME_ZONE;
  const today = dayInZone(zone, now);
  const asked =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>).day
      : undefined;
  return {
    day: typeof asked === "string" ? asked : today.day,
    today: today.day,
    tzOffsetMinutes: today.tzOffsetMinutes,
    zone,
  };
}

export interface RunToolDeps {
  record: (input: RecordChatGptCallInput) => void;
  now?: () => Date;
}

function errorResult(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Run one tool for a verified connection. Never throws; always records one
 * call row.
 */
export async function runChatGptTool(
  tool: AnyChatGptTool,
  rawArgs: unknown,
  meta: unknown,
  conn: ChatGptRequestContext,
  deps: RunToolDeps,
): Promise<CallToolResult> {
  const started = Date.now();
  const record = (
    outcome: RecordChatGptCallInput["outcome"],
    reason: ChatGptCallReason | null,
    subject: string | null,
  ): void =>
    deps.record({
      connectionId: conn.connectionId,
      tenantId: conn.tenantId,
      tool: tool.name,
      subject,
      outcome,
      reason,
      durationMs: Date.now() - started,
    });

  const parsed = tool.input.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    record("refused", "bad_input", null);
    return errorResult(CHATGPT_BAD_INPUT_TEXT);
  }
  const input = parsed.data;
  let subject: string | null = null;
  try {
    const resolved = resolveToolDay(input, meta, deps.now ? deps.now() : new Date());
    const ctx: ChatGptToolContext = {
      ...conn,
      day: resolved.day,
      today: resolved.today,
      tzOffsetMinutes: resolved.tzOffsetMinutes,
    };
    subject = tool.subject ? tool.subject(input, ctx) : null;
    const output = await runWithTenant(conn.tenantId, () => tool.handler(input, ctx), {
      clientDay: resolved.day,
      clientTzOffsetMinutes: resolved.tzOffsetMinutes,
    });
    const checked = tool.output.safeParse(output);
    if (!checked.success || !isPlainRecord(checked.data)) {
      chatgptLogger.error({ tool: tool.name }, "chatgpt tool output did not match its schema");
      record("failed", "failed_internal", subject);
      return errorResult(CHATGPT_UNAVAILABLE_TEXT);
    }
    const text = tool.text(checked.data, ctx);
    record("answered", null, subject);
    return {
      content: [{ type: "text", text }],
      structuredContent: checked.data,
    };
  } catch (error) {
    chatgptLogger.error(
      { tool: tool.name, tenantId: conn.tenantId, error: error instanceof Error ? error.message : "unknown" },
      "chatgpt tool failed",
    );
    record("failed", "failed_internal", subject);
    return errorResult(CHATGPT_UNAVAILABLE_TEXT);
  }
}

// =============================================================================
// Server + Express handler
// =============================================================================

export const MCP_SERVER_INFO = { name: "liratek", version: "1.0.0" } as const;

/** One MCP server for one request, for one verified connection. */
export function buildMcpServer(
  conn: ChatGptRequestContext,
  tools: readonly AnyChatGptTool[] = CHATGPT_TOOLS,
  deps: RunToolDeps = { record: (c) => chatgptConnectionService().recordCall(c) },
): Server {
  const server = new Server(MCP_SERVER_INFO, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(toolDescriptor) as ListToolsResult["tools"],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((t) => t.name === request.params.name);
    if (!tool) {
      deps.record({
        connectionId: conn.connectionId,
        tenantId: conn.tenantId,
        tool: "-",
        subject: null,
        outcome: "refused",
        reason: "bad_input",
        durationMs: 0,
      });
      return errorResult(CHATGPT_BAD_INPUT_TEXT);
    }
    return runChatGptTool(tool, request.params.arguments, request.params._meta, conn, deps);
  });
  return server;
}

/**
 * `POST /mcp` — mounted after `mcpAuth` and `chatgptLimiter`, so
 * `req.chatgpt` is the verified connection. Stateless: a fresh server and
 * transport per request, JSON responses (no SSE stream).
 */
export function createMcpHandler(
  tools: readonly AnyChatGptTool[] = CHATGPT_TOOLS,
): (req: Request, res: Response) => Promise<void> {
  return async (req, res) => {
    const conn = req.chatgpt;
    if (!conn) {
      sendMcpUnauthorized(res);
      return;
    }
    const server = buildMcpServer(conn, tools);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      chatgptLogger.error(
        { error: error instanceof Error ? error.message : "unknown" },
        "mcp request failed",
      );
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: CHATGPT_UNAVAILABLE_TEXT },
          id: null,
        });
      }
    }
  };
}

export const mcpHandler = createMcpHandler();
