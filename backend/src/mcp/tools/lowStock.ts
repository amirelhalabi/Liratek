/**
 * LIRA-415 T054 — `list_low_stock` (contracts/mcp-tools.md): products at or
 * below their low-stock level, lowest first, exactly the app's own low-stock
 * list (`InventoryService.getLowStockProducts`, `LOW_STOCK_PREDICATE_SQL`).
 * Assembly is core's `ChatGptToolService.lowStock()` (no SQL, rule 13).
 *
 * No call-row subject.
 */
import {
  getChatGptToolService,
  listLowStockInput,
  listLowStockOutput,
  type ListLowStockInput,
  type ListLowStockOutput,
} from "@liratek/core";
import { defineChatGptTool } from "../toolDef.js";

export const lowStockTool = defineChatGptTool<ListLowStockInput, ListLowStockOutput>({
  name: "list_low_stock",
  description: "Products at or below their low-stock level, lowest first.",
  input: listLowStockInput,
  output: listLowStockOutput,
  handler: (input) => getChatGptToolService().lowStock(input),
  text: (out) => {
    if (out.items.length === 0) return "Nothing is running low.";
    const more = out.more_count > 0 ? ` (${out.more_count} more not shown)` : "";
    return `${out.items.length} product(s) at or below their low-stock level${more}, lowest first.`;
  },
});
