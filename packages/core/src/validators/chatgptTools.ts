import { z } from "zod";

/**
 * LIRA-415 — LiraTek in ChatGPT: the input and output contracts of the MCP
 * tools (contracts/mcp-tools.md). Written ONCE here and shared by the tool
 * registry (`backend/src/mcp/server.ts`), its tests and any future screen
 * (rules 14, 21).
 *
 * A leaf: imports only zod, so `browser.ts` can re-export it (rule 29). The
 * backend never builds a tool schema with its own zod copy — it holds these
 * schema objects and publishes them through `chatgptToolJsonSchema`.
 */

// =============================================================================
// Inputs
// =============================================================================

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day `YYYY-MM-DD` (2026-02-30 is refused). */
function isRealDay(value: string): boolean {
  if (!ISO_DAY_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return (
    t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
  );
}

/**
 * The optional day a date-taking tool reads. The model fills it whenever
 * the user names a day; empty means "today" in the shop's zone (research R5).
 */
export const daySchema = z
  .string()
  .refine(isRealDay, { message: "day must be a real date, YYYY-MM-DD" })
  .optional()
  .describe("The day to report, YYYY-MM-DD. Leave empty for today.");

/** A tool that takes no input. */
export const emptyInput = z.object({});

/** get_sales_summary: `{ day? }`. */
export const salesSummaryInput = z.object({ day: daySchema });

/** list_debtors: `{ name? (1–60), limit? (1–20, default 20) }`. */
export const listDebtorsInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe("Part of one client's name, to look up that client only."),
  limit: z.number().int().min(1).max(20).default(20),
});

/** list_low_stock: `{ limit? (1–30, default 30) }`. */
export const listLowStockInput = z.object({
  limit: z.number().int().min(1).max(30).default(30),
});

// =============================================================================
// Outputs
// =============================================================================

export const chatgptCurrencySchema = z.enum(["USD", "LBP"]);

const totalCountSchema = z.object({
  currency: chatgptCurrencySchema,
  total: z.number(),
  count: z.number().int().min(0),
});

export const salesSummaryOutput = z.object({
  day: z.string(),
  /**
   * Transactions counted on the day, once. Summary rows carry one count per
   * kind (not per currency), so every currency line of a kind repeats that
   * kind's count: never add counts across currencies.
   */
  count: z.number().int().min(0),
  currencies: z.array(totalCountSchema),
  by_kind: z.array(
    z.object({
      kind_label: z.string(),
      currency: chatgptCurrencySchema,
      total: z.number(),
      count: z.number().int().min(0),
    }),
  ),
  refunds: z.array(totalCountSchema),
  note: z.literal("no_data_yet").optional(),
});

const amountSchema = z.object({
  currency: chatgptCurrencySchema,
  amount: z.number(),
});

export const listDebtorsOutput = z.object({
  total: z.array(amountSchema),
  clients: z.array(
    z.object({
      client_id: z.number().int(),
      name: z.string(),
      phone_last3: z.string().nullable(),
      owes: z.array(amountSchema),
    }),
  ),
  more_count: z.number().int().min(0),
});

export const amountsOwedOutput = z.object({
  parties: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["provider", "supplier"]),
      balances: z.array(
        z.object({
          currency: chatgptCurrencySchema,
          amount: z.number(),
          direction: z.enum(["shop_owes", "owes_shop"]),
        }),
      ),
    }),
  ),
});

export const listLowStockOutput = z.object({
  items: z.array(
    z.object({
      name: z.string(),
      quantity_left: z.number(),
      low_stock_level: z.number(),
    }),
  ),
  more_count: z.number().int().min(0),
});

export const shopProfileOutput = z.object({
  id: z.string(),
  name: z.string(),
  nickname: z.string(),
});

// =============================================================================
// Types + JSON Schema publishing
// =============================================================================

/** A tool schema — always one of the zod objects above (core's zod). */
export type ChatGptSchema<Out = unknown, In = unknown> = z.ZodType<Out, In>;

export type SalesSummaryInput = z.infer<typeof salesSummaryInput>;
export type ListDebtorsInput = z.infer<typeof listDebtorsInput>;
export type ListLowStockInput = z.infer<typeof listLowStockInput>;
export type EmptyInput = z.infer<typeof emptyInput>;
export type SalesSummaryOutput = z.infer<typeof salesSummaryOutput>;
export type ListDebtorsOutput = z.infer<typeof listDebtorsOutput>;
export type AmountsOwedOutput = z.infer<typeof amountsOwedOutput>;
export type ListLowStockOutput = z.infer<typeof listLowStockOutput>;
export type ShopProfileOutput = z.infer<typeof shopProfileOutput>;

/** A JSON Schema object as published in an MCP tool descriptor. */
export interface ChatGptJsonSchema {
  type: "object";
  [key: string]: unknown;
}

/**
 * The JSON Schema an MCP tool publishes for one of the schemas above:
 * `io: "input"` for an inputSchema (fields with a default are optional to
 * the caller), `"output"` for an outputSchema. The `$schema` marker is
 * dropped; the result is always an object schema.
 */
export function chatgptToolJsonSchema(
  schema: ChatGptSchema,
  io: "input" | "output",
): ChatGptJsonSchema {
  const json = z.toJSONSchema(schema, { io }) as Record<string, unknown>;
  const { $schema: _ignored, ...rest } = json;
  if (rest.type !== "object") {
    throw new Error("A ChatGPT tool schema must be an object schema");
  }
  return rest as ChatGptJsonSchema;
}
