/**
 * LIRA-415 T053 — `ChatGptToolService.lowStock()` (list_low_stock) on the
 * real schema, against the app's own low-stock list
 * `InventoryService.getLowStockProducts()` (`ProductRepository.findLowStock`,
 * `LOW_STOCK_PREDICATE_SQL`).
 *
 * Written FIRST (rule 17): it must fail while `lowStock` is missing.
 *
 * Fixture:
 *   "Cable A"   stock 2 / min 5  → low
 *   "Case B"    stock -1 / min 3 → low (oversold: lowest of all)
 *   "Charger C" stock 3 / min 3  → low (AT the level counts)
 *   "Plenty D"  stock 9 / min 5  → not low
 *   "NoMin E"   stock 0 / min 0  → not low (0 = no minimum set)
 *   "MTC credit" Virtual_MTC 0/5, "Alfa credit" Virtual_Alfa 0/5 → excluded
 *   "Off F"     inactive 0/5, "Deleted G" deleted 0/5 → excluded
 */
import type Database from "better-sqlite3";
import { buildDb } from "../../repositories/testHelpers/omtAccountDb";
import {
  initFixedTenantContext,
  resetTenantContext,
} from "../../db/tenantContext";
import { resetProductRepository } from "../../repositories/ProductRepository";
import { getInventoryService, resetInventoryService } from "../InventoryService";
import { ChatGptToolService } from "../ChatGptToolService";
import {
  listLowStockInput,
  listLowStockOutput,
} from "../../validators/chatgptTools";

let db: Database.Database;

function product(
  name: string,
  stock: number,
  min: number,
  opts: { itemType?: string; active?: number; deleted?: number } = {},
): void {
  db.prepare(
    `INSERT INTO products (tenant_id, name, item_type, stock_quantity, min_stock_level, is_active, is_deleted)
     VALUES (1, ?, ?, ?, ?, ?, ?)`,
  ).run(
    name,
    opts.itemType ?? "Accessory",
    stock,
    min,
    opts.active ?? 1,
    opts.deleted ?? 0,
  );
}

function seed(): void {
  product("Cable A", 2, 5);
  product("Case B", -1, 3);
  product("Charger C", 3, 3);
  product("Plenty D", 9, 5);
  product("NoMin E", 0, 0);
  product("MTC credit", 0, 5, { itemType: "Virtual_MTC" });
  product("Alfa credit", 0, 5, { itemType: "Virtual_Alfa" });
  product("Off F", 0, 5, { active: 0 });
  product("Deleted G", 0, 5, { deleted: 1 });
}

function snapshot(): Record<string, number> {
  return {
    total_changes: (
      db.prepare(`SELECT total_changes() AS n`).get() as { n: number }
    ).n,
    products: (
      db.prepare(`SELECT COUNT(*) AS n FROM products`).get() as { n: number }
    ).n,
  };
}

beforeEach(() => {
  db = buildDb();
  initFixedTenantContext(1);
  resetProductRepository();
  resetInventoryService();
  db.prepare(`DELETE FROM products`).run();
  seed();
});

afterEach(() => {
  resetInventoryService();
  resetProductRepository();
  resetTenantContext();
  db.close();
});

const call = (input: Record<string, unknown> = {}) =>
  new ChatGptToolService().lowStock(listLowStockInput.parse(input));

describe("LIRA-415 T053 — list_low_stock matches the app's low-stock list", () => {
  it("the same items as getLowStockProducts(), lowest quantity first", () => {
    const out = call();
    expect(listLowStockOutput.safeParse(out).success).toBe(true);
    expect(out).toEqual({
      items: [
        { name: "Case B", quantity_left: -1, low_stock_level: 3 },
        { name: "Cable A", quantity_left: 2, low_stock_level: 5 },
        { name: "Charger C", quantity_left: 3, low_stock_level: 3 },
      ],
      more_count: 0,
    });
    const appNames = getInventoryService()
      .getLowStockProducts()
      .map((p) => p.name)
      .sort();
    expect(out.items.map((i) => i.name).sort()).toEqual(appNames);
  });

  it("virtual, inactive, deleted, above-level and no-minimum products are not listed", () => {
    const names = call().items.map((i) => i.name);
    for (const gone of [
      "Plenty D",
      "NoMin E",
      "MTC credit",
      "Alfa credit",
      "Off F",
      "Deleted G",
    ]) {
      expect(names).not.toContain(gone);
    }
  });

  it("capped at 30 by default with more_count; limit narrows it", () => {
    for (let n = 1; n <= 32; n++) product(`Bulk ${String(n).padStart(2, "0")}`, 1, 4);
    const out = call();
    expect(out.items).toHaveLength(30);
    expect(out.more_count).toBe(35 - 30);
    expect(out.items[0]!.name).toBe("Case B");

    const three = call({ limit: 3 });
    expect(three.items.map((i) => i.name)).toEqual([
      "Case B",
      "Bulk 01",
      "Bulk 02",
    ]);
    expect(three.more_count).toBe(32);
  });

  it("nothing low → empty list (the tool says nothing is running low)", () => {
    db.prepare(`DELETE FROM products`).run();
    product("Plenty D", 9, 5);
    expect(call()).toEqual({ items: [], more_count: 0 });
  });

  it("read-only: total_changes() and the products row count are unchanged", () => {
    const before = snapshot();
    call();
    call({ limit: 1 });
    expect(snapshot()).toEqual(before);
  });
});
