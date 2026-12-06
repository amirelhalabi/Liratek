import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  clientTransactions,
  DEFAULT_OMT_SUPPLIER_ID,
  listShops,
  omtOpenItems,
  omtSettlements,
  transaction,
  transactionsByDay,
  type ToolContext,
  type ToolOutput,
} from "./tools.js";
import { logger } from "./logger.js";

type CallResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

async function run(
  name: string,
  fn: () => ToolOutput | Promise<ToolOutput>,
): Promise<CallResult> {
  try {
    const result = await fn();
    return {
      content: [{ type: "text", text: result.text }],
      ...(result.isError ? { isError: true } : {}),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    logger.error(`${name}: ${message}`);
    return { content: [{ type: "text", text: message }], isError: true };
  }
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;
const shop = z
  .string()
  .optional()
  .describe("Shop name from the key file (optional when only one shop)");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const limit = z.number().int().positive().max(1000).optional();

export function buildServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "liratek-support", version: "0.1.0" });

  server.registerTool(
    "list_shops",
    {
      description:
        "Shops in ~/.liratek-support/keys.json: name, URL, tenant id, key id and expiry if written there. No network call.",
      annotations: READ_ONLY,
    },
    () => run("list_shops", () => listShops(ctx)),
  );

  server.registerTool(
    "omt_open_items",
    {
      description:
        "Open (unsettled) rows on a shop's OMT account: per-day and total gross/covered/remaining per currency (USD, LBP), plus each row.",
      inputSchema: {
        shop,
        supplierId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            `OMT account supplier id (default ${DEFAULT_OMT_SUPPLIER_ID}; differs per shop)`,
          ),
      },
      annotations: READ_ONLY,
    },
    (args) => run("omt_open_items", () => omtOpenItems(ctx, args)),
  );

  server.registerTool(
    "omt_settlements",
    {
      description:
        "OMT account settlements in a shop-day range, per currency: direction, paid, sms_amount, commission, extra, account_credit_applied, difference, plus expected_owed and undo status.",
      inputSchema: {
        shop,
        from: day.optional().describe("First shop day, YYYY-MM-DD"),
        to: day.optional().describe("Last shop day, YYYY-MM-DD"),
        supplierId: z.number().int().positive().optional(),
        limit,
      },
      annotations: READ_ONLY,
    },
    (args) => run("omt_settlements", () => omtSettlements(ctx, args)),
  );

  server.registerTool(
    "transactions_by_day",
    {
      description:
        "Transactions of a shop day (or day range), optionally one provider (e.g. OMT, WHISH) or type. Compact rows with USD/LBP amounts, profit, status and reversal links.",
      inputSchema: {
        shop,
        day_from: day.describe("Shop day YYYY-MM-DD"),
        day_to: day.optional().describe("Last shop day (default day_from)"),
        provider: z.string().optional(),
        type: z.string().optional().describe("Transaction type, e.g. SALE"),
        limit,
      },
      annotations: READ_ONLY,
    },
    (args) => run("transactions_by_day", () => transactionsByDay(ctx, args)),
  );

  server.registerTool(
    "client_transactions",
    {
      description:
        "A client's transactions, by clientId or by name (several matches are listed for you to pick).",
      inputSchema: {
        shop,
        clientId: z.number().int().positive().optional(),
        name: z.string().optional(),
        limit,
      },
      annotations: READ_ONLY,
    },
    (args) => run("client_transactions", () => clientTransactions(ctx, args)),
  );

  server.registerTool(
    "transaction",
    {
      description: "One transaction: the full row plus its parsed metadata.",
      inputSchema: { shop, id: z.number().int().positive() },
      annotations: READ_ONLY,
    },
    (args) => run("transaction", () => transaction(ctx, args)),
  );

  return server;
}
