/**
 * LIRA-415 T047 — `ChatGptToolService.amountsOwed()` (get_amounts_owed) on
 * the real schema (create_db.sql + migrations), against the Suppliers page's
 * own sources: `SupplierService.getSupplierBalances()` +
 * `getAccountBalances()` (the OMT account rolled up), and the page's
 * direction rule (`supplierBalanceDirection`, proven equal to the page's
 * `balanceBucket` in `constants/__tests__/supplierBalanceDirection.test.ts`).
 *
 * Written FIRST (rule 17): it must fail while `amountsOwed` is missing.
 *
 * Fixture (seeded suppliers from create_db.sql; base system OMT):
 *   OMT (parent)   +$100                      ┐ one "OMT" party (account card):
 *   OMT App (child) +$50                      │   USD 150 shop_owes,
 *   iPick (child)   −445,000 LBP              ┘   LBP 445,000 owes_shop
 *   Katsh           +$30, then a +$999 row that was refunded → $30 shop_owes
 *   Whish App       +$10 then −$10 → settled → not listed
 *   Loto Liban      +$0.004 → settled within the page's 0.005 → not listed
 *   Whish           (secondary system, base is OMT) +$70 → not listed
 *   "Acme Parts"    product supplier −$20 → owes_shop 20
 *   "Beta Trading"  product supplier +1,500,000 LBP → shop_owes
 *   "Old Archive"   archived product supplier, $0 → not listed
 *   "Gone Owing"    archived (inactive) supplier with +$5 → not listed
 */
import type Database from "better-sqlite3";
import { buildDb, resetAll } from "../../repositories/testHelpers/omtAccountDb";
import {
  initFixedTenantContext,
  resetTenantContext,
} from "../../db/tenantContext";
import { ChatGptToolService } from "../ChatGptToolService";
import { getSupplierService } from "../SupplierService";
import { supplierBalanceDirection } from "../../constants/supplierBalanceDirection";
import { amountsOwedOutput } from "../../validators/chatgptTools";

let db: Database.Database;

function idOf(name: string): number {
  return (
    db
      .prepare(`SELECT id FROM suppliers WHERE tenant_id = 1 AND name = ?`)
      .get(name) as { id: number }
  ).id;
}

function addSupplier(name: string, isActive = 1): number {
  return Number(
    db
      .prepare(
        `INSERT INTO suppliers (tenant_id, name, is_system, is_active) VALUES (1, ?, 0, ?)`,
      )
      .run(name, isActive).lastInsertRowid,
  );
}

function ledger(
  supplierId: number,
  usd: number,
  lbp = 0,
  refunded = 0,
): void {
  db.prepare(
    `INSERT INTO supplier_ledger (tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, created_by, is_refunded)
     VALUES (1, ?, 'TOP_UP', ?, ?, 1, ?)`,
  ).run(supplierId, usd, lbp, refunded);
}

function seed(): void {
  ledger(idOf("OMT"), 100);
  ledger(idOf("OMT App"), 50);
  ledger(idOf("iPick"), 0, -445_000);
  ledger(idOf("Katsh"), 30);
  ledger(idOf("Katsh"), 999, 0, 1);
  ledger(idOf("Whish App"), 10);
  ledger(idOf("Whish App"), -10);
  ledger(idOf("Loto Liban"), 0.004);
  db.prepare(`UPDATE suppliers SET is_active = 1 WHERE tenant_id = 1 AND name = 'Whish'`).run();
  ledger(idOf("Whish"), 70);
  ledger(addSupplier("Acme Parts"), -20);
  ledger(addSupplier("Beta Trading"), 0, 1_500_000);
  addSupplier("Old Archive", 0);
  ledger(addSupplier("Gone Owing", 0), 5);
}

const READ_TABLES = ["suppliers", "supplier_ledger", "system_settings"] as const;

function snapshot(): Record<string, number> {
  const out: Record<string, number> = {
    total_changes: (
      db.prepare(`SELECT total_changes() AS n`).get() as { n: number }
    ).n,
  };
  for (const t of READ_TABLES) {
    out[t] = (
      db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }
    ).n;
  }
  return out;
}

beforeEach(() => {
  db = buildDb();
  initFixedTenantContext(1);
  resetAll();
  seed();
});

afterEach(() => {
  resetAll();
  resetTenantContext();
  db.close();
});

const call = () => new ChatGptToolService().amountsOwed();

describe("LIRA-415 T047 — get_amounts_owed matches the Suppliers page", () => {
  it("lists every open balance, providers and suppliers, per currency, with the page's direction", () => {
    const out = call();
    expect(amountsOwedOutput.safeParse(out).success).toBe(true);
    expect(out.parties).toEqual([
      {
        name: "Katsh",
        kind: "provider",
        balances: [{ currency: "USD", amount: 30, direction: "shop_owes" }],
      },
      {
        name: "OMT",
        kind: "provider",
        balances: [
          { currency: "USD", amount: 150, direction: "shop_owes" },
          { currency: "LBP", amount: 445_000, direction: "owes_shop" },
        ],
      },
      {
        name: "Acme Parts",
        kind: "supplier",
        balances: [{ currency: "USD", amount: 20, direction: "owes_shop" }],
      },
      {
        name: "Beta Trading",
        kind: "supplier",
        balances: [
          { currency: "LBP", amount: 1_500_000, direction: "shop_owes" },
        ],
      },
    ]);
  });

  it("OMT App and iPick are rolled up into the OMT account, never listed on their own", () => {
    const names = call().parties.map((p) => p.name);
    expect(names).not.toContain("OMT App");
    expect(names).not.toContain("iPick");
    const account = getSupplierService()
      .getAccountBalances()
      .find((a) => a.account_name === "OMT")!;
    const omt = call().parties.find((p) => p.name === "OMT")!;
    expect(omt.balances).toEqual([
      {
        currency: "USD",
        amount: Math.abs(account.total_usd),
        direction: supplierBalanceDirection(account.total_usd),
      },
      {
        currency: "LBP",
        amount: Math.abs(account.total_lbp),
        direction: supplierBalanceDirection(account.total_lbp),
      },
    ]);
  });

  it("each supplier's figure and direction equal the page's balance row through the page's rule", () => {
    const rows = getSupplierService().getSupplierBalances();
    for (const name of ["Katsh", "Acme Parts", "Beta Trading"]) {
      const row = rows.find((r) => r.supplier_id === idOf(name))!;
      const party = call().parties.find((p) => p.name === name)!;
      const expected = (
        [
          ["USD", row.total_usd],
          ["LBP", row.total_lbp],
        ] as const
      )
        .filter(([, v]) => supplierBalanceDirection(v) !== null)
        .map(([currency, v]) => ({
          currency,
          amount: Math.abs(v),
          direction: supplierBalanceDirection(v),
        }));
      expect(party.balances).toEqual(expected);
    }
  });

  it("settled balances, archived suppliers and the secondary system are dropped", () => {
    const names = call().parties.map((p) => p.name);
    for (const gone of [
      "Whish App",
      "Loto Liban",
      "Whish",
      "Old Archive",
      "Gone Owing",
    ]) {
      expect(names).not.toContain(gone);
    }
  });

  it("the secondary system stays out even when an active child keeps it in the SQL (the page drops it by provider)", () => {
    // Added after the code (not failing-first): `_secondarySystemHideClause`
    // keeps a secondary system that has an active account child.
    db.prepare(
      `UPDATE suppliers SET account_supplier_id = ? WHERE tenant_id = 1 AND name = 'Whish App'`,
    ).run(idOf("Whish"));
    resetAll();
    const sqlIds = getSupplierService()
      .getSupplierBalances()
      .map((r) => r.supplier_id);
    expect(sqlIds).toContain(idOf("Whish"));
    const names = call().parties.map((p) => p.name);
    expect(names).not.toContain("Whish");
    expect(names).not.toContain("Whish App");
  });

  it("nothing open → no parties", () => {
    db.prepare(`DELETE FROM supplier_ledger`).run();
    expect(call()).toEqual({ parties: [] });
  });

  it("read-only: total_changes() and the read tables' row counts are unchanged", () => {
    const before = snapshot();
    call();
    call();
    expect(snapshot()).toEqual(before);
  });
});
