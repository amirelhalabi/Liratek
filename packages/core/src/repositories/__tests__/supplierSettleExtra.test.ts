/**
 * LIRA-412 (T021) — Settle Account "Extra": the payer pays MORE than owed
 * (owner decision 2026-12-06).
 *
 *   (a) The supplier pays the shop (COLLECT): the days close at what was
 *       owed and the extra is shop income — stamped `extra_*` on the
 *       SUPPLIER_SETTLEMENT transaction (counted by `extraChargeProfit`),
 *       NOT the LIRA-315 overpay credit on the account.
 *   (b) The shop pays the supplier (PAY): the days close at what was owed
 *       and the extra is a books-only "Extra paid" expense linked to the
 *       settlement's anchor ledger row (`is_auto`, rule 26); the drawer moved
 *       once, through the legs.
 *
 * Reversal owner (rule 20): the settlement's void and refund — the income
 * stamp leaves with the ACTIVE row (void) or is negated by the REFUND row;
 * the expense is voided by `_cascadeExpenseSiblingVoid`. Create + reverse
 * nets to 0 per currency across drawers, supplier ledger, profit, extras,
 * expenses and what is owed.
 *
 * Loto settles go through this same Settle Account path (LIRA-351), so the
 * COLLECT case uses the real Loto ticket / prize writers.
 *
 * Rule 17: written before the implementation; the first run's failures are
 * recorded in the LIRA-412 hand-off report.
 */
import Database from "better-sqlite3";
import {
  initFixedTenantContext,
  resetTenantContext,
  runWithTenant,
} from "../../db/tenantContext";
import {
  SupplierRepository,
  type SettleAccountRequest,
} from "../SupplierRepository";
import { getTransactionRepository } from "../TransactionRepository";
import { LotoTicketRepository } from "../LotoTicketRepository";
import { LotoCashPrizeRepository } from "../LotoCashPrizeRepository";
import { resetSettingsRepository } from "../SettingsRepository";
import {
  getSupplierService,
  resetSupplierService,
} from "../../services/SupplierService";
import { resetSettingsService } from "../../services/SettingsService";
import { buildDaySelections } from "../../utils/settleDaySelections";
import { supplierSettleAccountSchema } from "../../validators/supplier";
import {
  buildDb,
  drawerTotals,
  fundDrawer,
  memberBalance,
  profitTotals,
  resetAll,
  seedLedgerRow,
  settlementTxn,
} from "../testHelpers/omtAccountDb";

const UTC = { clientTzOffsetMinutes: 0 };
const r2 = (v: number) => Math.round(v * 100) / 100;

let db: Database.Database;
let repo: SupplierRepository;

const inUtc = <T>(fn: () => T): T => runWithTenant(1, fn, UTC);

beforeEach(() => {
  resetAll();
  resetSupplierService();
  resetSettingsRepository();
  resetSettingsService();
  db = buildDb();
  (globalThis as Record<string, unknown>).__LIRATEK_TEST_DB__ = db;
  initFixedTenantContext(1);
  repo = new SupplierRepository();
  fundDrawer(db, "General", "USD", 10_000);
  fundDrawer(db, "General", "LBP", 900_000_000);
});

afterEach(() => {
  resetTenantContext();
  resetSettingsRepository();
  resetSettingsService();
  db.close();
});

// ── helpers ────────────────────────────────────────────────────────────────

const queue = (supplierId: number) =>
  inUtc(() => repo.getAccountUnsettled(supplierId));

function extraTotals() {
  return db
    .prepare(
      `SELECT COALESCE(SUM(extra_usd), 0) AS usd, COALESCE(SUM(extra_lbp), 0) AS lbp
         FROM transactions WHERE tenant_id = 1 AND status = 'ACTIVE'`,
    )
    .get() as { usd: number; lbp: number };
}

function expenseTotals() {
  return db
    .prepare(
      `SELECT COALESCE(SUM(amount_usd), 0) AS usd, COALESCE(SUM(amount_lbp), 0) AS lbp
         FROM expenses
        WHERE tenant_id = 1 AND status != 'voided' AND COALESCE(is_refunded, 0) = 0`,
    )
    .get() as { usd: number; lbp: number };
}

function snapshot(supplierId: number) {
  const q = queue(supplierId);
  return {
    drawers: drawerTotals(db),
    ledger: memberBalance(db, supplierId),
    profit: profitTotals(db),
    extra: extraTotals(),
    expenses: expenseTotals(),
    owed: {
      usd: r2(q.reduce((s, r) => s + r.remaining_usd, 0)),
      lbp: q.reduce((s, r) => s + r.remaining_lbp, 0),
    },
  };
}

function expectNetZero(
  before: ReturnType<typeof snapshot>,
  after: ReturnType<typeof snapshot>,
): void {
  for (const k of [
    "drawers",
    "ledger",
    "profit",
    "extra",
    "expenses",
    "owed",
  ] as const) {
    expect([k, r2(after[k].usd)]).toEqual([k, r2(before[k].usd)]);
    expect([k, after[k].lbp]).toEqual([k, before[k].lbp]);
  }
}

function writeCounts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of ["supplier_ledger", "transactions", "payments", "expenses"]) {
    out[t] = (
      db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id = 1`).get() as {
        n: number;
      }
    ).n;
  }
  return out;
}

/** The request the sheet builds: open queue → the ONE day builder → the
 *  core schema's `parse` (rule 23/24 — Zod strips any key it does not know). */
function request(
  supplierId: number,
  day: string,
  currency: "USD" | "LBP",
  section: Record<string, unknown>,
): SettleAccountRequest {
  const built = buildDaySelections(queue(supplierId), {
    pickedDays: [day],
    creditUsed: { usd: 0, lbp: 0 },
  });
  const parsed = supplierSettleAccountSchema.parse({
    account_supplier_id: supplierId,
    per_currency: { [currency]: section },
    selections: built.selections,
    include_account_credits: true,
    credit_used: built.credit_used,
    expected_owed: built.expected_owed,
  });
  return { ...parsed, created_by: 1 } as SettleAccountRequest;
}

/** Through the SERVICE — the gate both transports go through. */
function settle(p: SettleAccountRequest): number {
  const res = inUtc(() => getSupplierService().settleAccount(p));
  if (!res.success) throw new Error(res.error);
  return res.id!;
}

const cash = (currency_code: "USD" | "LBP", amount: number) => ({
  method: "CASH",
  currency_code,
  amount,
});

function productSupplier(name: string): number {
  return Number(
    db
      .prepare(
        `INSERT INTO suppliers (tenant_id, name, is_system, is_active) VALUES (1, ?, 0, 1)`,
      )
      .run(name).lastInsertRowid,
  );
}

function linkedExpenses(anchor: number) {
  return db
    .prepare(
      `SELECT id, category, amount_usd, amount_lbp, status, is_refunded
         FROM expenses
        WHERE tenant_id = 1 AND source_ref_table = 'supplier_ledger' AND source_ref_id = ?`,
    )
    .all(anchor) as Array<{
    id: number;
    category: string;
    amount_usd: number;
    amount_lbp: number;
    status: string;
    is_refunded: number;
  }>;
}

function expenseTxnMeta(expenseId: number): Record<string, unknown> {
  const row = db
    .prepare(
      `SELECT metadata_json FROM transactions WHERE source_table = 'expenses' AND source_id = ? AND reverses_id IS NULL`,
    )
    .get(expenseId) as { metadata_json: string };
  return JSON.parse(row.metadata_json) as Record<string, unknown>;
}

function expensePaymentRows(expenseId: number): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM payments p
           JOIN transactions t ON t.id = p.transaction_id
          WHERE t.source_table = 'expenses' AND t.source_id = ?`,
      )
      .get(expenseId) as { n: number }
  ).n;
}

const overpayRows = (supplierId: number) =>
  db
    .prepare(
      `SELECT COUNT(*) AS n FROM supplier_ledger
        WHERE tenant_id = 1 AND supplier_id = ? AND note LIKE 'Overpayment%'`,
    )
    .get(supplierId) as { n: number };

// ── (b) the shop pays the supplier ─────────────────────────────────────────

describe("LIRA-412 — supplier settle Extra, the shop pays (PAY, USD)", () => {
  let acme: number;

  beforeEach(() => {
    acme = productSupplier("Acme Phones");
    seedLedgerRow(db, acme, {
      entry_type: "STOCK_INTAKE",
      amount_usd: 200,
      created_at: "2026-10-05 09:00:00",
    });
  });

  const pay = (money: number, extra: number) =>
    request(acme, "2026-10-05", "USD", {
      direction: "PAY",
      payments: [cash("USD", money)],
      extra,
    });

  it("owes $200, pays $203 with Extra $3 → day closed, balance 0, drawer −203, books-only 'Extra paid' $3 (is_auto), no overpay credit", () => {
    const before = snapshot(acme);
    const anchor = settle(pay(203, 3));
    const after = snapshot(acme);

    expect(r2(after.drawers.usd - before.drawers.usd)).toBe(-203);
    expect(r2(after.ledger.usd)).toBe(0);
    expect(after.owed.usd).toBe(0);
    expect(overpayRows(acme).n).toBe(0);
    // Shop pays: no income.
    expect(r2(after.extra.usd - before.extra.usd)).toBe(0);
    expect(r2(after.profit.usd - before.profit.usd)).toBe(0);
    // The extra is a cost of its own, books-only (the legs moved the drawer).
    expect(r2(after.expenses.usd - before.expenses.usd)).toBe(3);
    const exp = linkedExpenses(anchor);
    expect(exp).toHaveLength(1);
    expect(exp[0].category).toBe("Extra paid");
    expect(r2(exp[0].amount_usd)).toBe(3);
    expect(expensePaymentRows(exp[0].id)).toBe(0);
    expect(expenseTxnMeta(exp[0].id).is_auto).toBe(true);
    // The settlement transaction itself carries no extra stamp.
    const txn = db
      .prepare(`SELECT extra_usd, extra_lbp FROM transactions WHERE id = ?`)
      .get(settlementTxn(db, anchor).id) as { extra_usd: number; extra_lbp: number };
    expect(txn.extra_usd).toBe(0);
  });

  it("void nets every ledger to 0 per currency and voids the 'Extra paid' expense", () => {
    const before = snapshot(acme);
    const anchor = settle(pay(203, 3));
    inUtc(() =>
      getTransactionRepository().voidTransaction(settlementTxn(db, anchor).id, 1),
    );
    expectNetZero(before, snapshot(acme));
    expect(linkedExpenses(anchor)[0].is_refunded).toBe(1);
  });

  it("refund nets every ledger to 0 per currency", () => {
    const before = snapshot(acme);
    const anchor = settle(pay(203, 3));
    inUtc(() =>
      getTransactionRepository().refundTransaction(settlementTxn(db, anchor).id, 1),
    );
    expectNetZero(before, snapshot(acme));
  });

  it("refuses money below owed + extra ($202 with Extra $3): nothing written", () => {
    const counts = writeCounts();
    expect(() => settle(pay(202, 3))).toThrow(/extra/i);
    expect(writeCounts()).toEqual(counts);
  });

  it("refuses an extra on top of an overpay ($210 with Extra $3): nothing written", () => {
    const counts = writeCounts();
    expect(() => settle(pay(210, 3))).toThrow(/extra/i);
    expect(writeCounts()).toEqual(counts);
  });

  it("refuses when the owner turned extras off", () => {
    db.prepare(
      `INSERT OR REPLACE INTO system_settings (tenant_id, key_name, value) VALUES (1, 'allow_payment_extra', 'disabled')`,
    ).run();
    resetSettingsRepository();
    resetSettingsService();
    const counts = writeCounts();
    expect(() => settle(pay(203, 3))).toThrow("Extras are turned off in Settings.");
    expect(writeCounts()).toEqual(counts);
  });

  it("the server refuses Extra $6 past the schema (cap $5): nothing written", () => {
    const p = pay(203, 3);
    p.per_currency!.USD = {
      ...p.per_currency!.USD!,
      payments: [cash("USD", 206)],
      extra: 6,
    } as NonNullable<SettleAccountRequest["per_currency"]>["USD"];
    const counts = writeCounts();
    expect(() => settle(p)).toThrow(/\$5/);
    expect(writeCounts()).toEqual(counts);
  });
});

describe("LIRA-412 — settle Extra schema refusals", () => {
  const base = (section: Record<string, unknown>, currency = "USD") => ({
    account_supplier_id: 1,
    expected_owed: { usd: 100, lbp: 0 },
    per_currency: {
      [currency]: {
        direction: "PAY",
        payments: [cash(currency as "USD" | "LBP", 100)],
        ...section,
      },
    },
  });

  it("accepts Extra $5 and keeps the key", () => {
    const r = supplierSettleAccountSchema.safeParse(base({ extra: 5 }));
    expect(r.success).toBe(true);
    expect(
      (r as { data: { per_currency: { USD: { extra?: number } } } }).data
        .per_currency.USD.extra,
    ).toBe(5);
  });

  it("refuses Extra $5.01 and 450,001 LBP", () => {
    expect(supplierSettleAccountSchema.safeParse(base({ extra: 5.01 })).success).toBe(false);
    expect(
      supplierSettleAccountSchema.safeParse(base({ extra: 450_001 }, "LBP")).success,
    ).toBe(false);
    expect(
      supplierSettleAccountSchema.safeParse(base({ extra: 450_000 }, "LBP")).success,
    ).toBe(true);
  });

  it("refuses Extra with Waive in the same section", () => {
    const r = supplierSettleAccountSchema.safeParse(base({ extra: 2, waive: 1 }));
    expect(r.success).toBe(false);
  });
});

// ── (a) the supplier pays the shop — Loto (real writers) ───────────────────

describe("LIRA-412 — supplier settle Extra, Loto pays the shop (COLLECT, LBP)", () => {
  const SALE = 120_000;
  const COMMISSION = 5_340;
  let lotoId: number;

  function sell(day: string, n: number): void {
    for (let i = 0; i < n; i++) {
      runWithTenant(
        1,
        () =>
          new LotoTicketRepository(db).createTicket({
            sale_amount: SALE,
            commission_amount: COMMISSION,
            sale_date: day,
            payment_method: "CASH",
            currency: "LBP",
            userId: 1,
          }),
        { ...UTC, effectiveNow: `${day}T12:00:00.000Z` },
      );
    }
  }

  function prize(day: string, amount: number): void {
    runWithTenant(
      1,
      () =>
        new LotoCashPrizeRepository(db).createCashPrize({
          prize_amount: amount,
          prize_date: day,
          userId: 1,
        }),
      { ...UTC, effectiveNow: `${day}T13:00:00.000Z` },
    );
  }

  beforeEach(() => {
    sell("2026-10-26", 3); // 343,980 owed to Loto
    prize("2026-10-26", 500_000); // → Loto owes the shop 156,020
    lotoId = (
      db.prepare(`SELECT id FROM suppliers WHERE provider = 'LOTO'`).get() as {
        id: number;
      }
    ).id;
  });

  const collect = (money: number, extra: number) =>
    request(lotoId, "2026-10-26", "LBP", {
      direction: "COLLECT",
      payments: [cash("LBP", money)],
      extra,
    });

  it("Loto owes 156,020, pays 160,020 with Extra 4,000 → day closed, +4,000 extra income on the settlement, no overpay credit, no expense", () => {
    const before = snapshot(lotoId);
    expect(before.owed.lbp).toBe(-156_020);
    const anchor = settle(collect(160_020, 4_000));
    const after = snapshot(lotoId);

    expect(after.drawers.lbp - before.drawers.lbp).toBe(160_020);
    expect(after.owed.lbp).toBe(0);
    expect(after.ledger.lbp).toBe(0);
    expect(overpayRows(lotoId).n).toBe(0);
    expect(after.extra.lbp - before.extra.lbp).toBe(4_000);
    // Income goes through `extra_*` only — never also into profit_*.
    expect(after.profit.lbp - before.profit.lbp).toBe(0);
    expect(after.expenses).toEqual(before.expenses);
    const txn = db
      .prepare(`SELECT extra_usd, extra_lbp FROM transactions WHERE id = ?`)
      .get(settlementTxn(db, anchor).id) as { extra_usd: number; extra_lbp: number };
    expect(txn).toEqual({ extra_usd: 0, extra_lbp: 4_000 });
  });

  it("void nets every ledger to 0 per currency", () => {
    const before = snapshot(lotoId);
    const anchor = settle(collect(160_020, 4_000));
    inUtc(() =>
      getTransactionRepository().voidTransaction(settlementTxn(db, anchor).id, 1),
    );
    expectNetZero(before, snapshot(lotoId));
  });

  it("refund nets every ledger to 0 per currency (the REFUND row gives the extra back)", () => {
    const before = snapshot(lotoId);
    const anchor = settle(collect(160_020, 4_000));
    inUtc(() =>
      getTransactionRepository().refundTransaction(settlementTxn(db, anchor).id, 1),
    );
    expectNetZero(before, snapshot(lotoId));
  });

  it("the server refuses Extra with a Waive in the same section past the schema", () => {
    const p = collect(156_020, 1_000);
    (p.per_currency!.LBP as { waive?: number }).waive = 1_000;
    const counts = writeCounts();
    expect(() => settle(p)).toThrow(/extra/i);
    expect(writeCounts()).toEqual(counts);
  });
});
