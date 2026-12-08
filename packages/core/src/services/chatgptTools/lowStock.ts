/**
 * LIRA-415 T054 — `list_low_stock`' answer, assembled from the app's own
 * low-stock list (`InventoryService.getLowStockProducts` →
 * `ProductRepository.findLowStock`, `LOW_STOCK_PREDICATE_SQL`: active, not
 * deleted, not a virtual MTC/Alfa credit, a minimum above 0 and stock at or
 * below it). Pure: no SQL (rule 13); which products are low is never
 * re-decided here.
 *
 * Lowest quantity first (oversold, negative stock leads), name as the
 * tie-break; capped at `limit` with the rest counted in `more_count`.
 */
import type { LowStockProduct } from "../../repositories/ProductRepository.js";
import type {
  ListLowStockInput,
  ListLowStockOutput,
} from "../../validators/chatgptTools.js";

export function assembleLowStock(
  rows: readonly LowStockProduct[],
  input: ListLowStockInput,
): ListLowStockOutput {
  const sorted = [...rows].sort(
    (a, b) =>
      a.stock_quantity - b.stock_quantity || a.name.localeCompare(b.name, "en"),
  );
  const shown = sorted.slice(0, input.limit);
  return {
    items: shown.map((p) => ({
      name: p.name,
      quantity_left: p.stock_quantity,
      low_stock_level: p.min_stock_level,
    })),
    more_count: sorted.length - shown.length,
  };
}
