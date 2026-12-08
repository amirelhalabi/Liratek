/**
 * LIRA-415 T034 — `get_sales_summary` (contracts/mcp-tools.md): one day of
 * the shop's sales exactly as the Transactions page's Summary shows it, per
 * currency and per kind, with the refunds that were left out. No profit.
 *
 * The day comes from the wrapper (`runChatGptTool` → `resolveToolDay`): the
 * tool's `day` input, else today in the user's / shop's zone — never the
 * server's (rule 27). Assembly is core's `ChatGptToolService.salesSummary()`
 * (no SQL here or there, rule 13).
 */
import {
  getChatGptToolService,
  salesSummaryInput,
  salesSummaryOutput,
  type SalesSummaryInput,
  type SalesSummaryOutput,
} from "@liratek/core";
import { defineChatGptTool } from "../toolDef.js";
import { chatgptMoneyText } from "./moneyText.js";

export const salesTool = defineChatGptTool<SalesSummaryInput, SalesSummaryOutput>({
  name: "get_sales_summary",
  description:
    "Sales for one day in the user's LiraTek shop: total per currency, number of sales, and the split by kind (POS, recharge, services…). Use `day` when the user names a day; leave it empty for today.",
  input: salesSummaryInput,
  output: salesSummaryOutput,
  subject: (_input, ctx) => ctx.day,
  handler: (_input, ctx) =>
    getChatGptToolService().salesSummary({ day: ctx.day, today: ctx.today, locale: ctx.locale }),
  text: (out) => {
    if (out.note === "no_data_yet") return `${out.day} has not happened yet in the shop, so there are no sales.`;
    if (out.count === 0) return `No sales recorded on ${out.day}.`;
    const totals = out.currencies.map((c) => chatgptMoneyText(c.currency, c.total)).join(" and ");
    const refunds = out.refunds.length
      ? ` Refunded and left out: ${out.refunds.map((r) => chatgptMoneyText(r.currency, r.total)).join(" and ")}.`
      : "";
    return `${out.day}: ${out.count} transactions, ${totals || "no amount"}.${refunds}`;
  },
});
