/**
 * LIRA-412 US4 (T039) — the cashier adjusts a refund (owner decision
 * 2026-12-06). A refund due $100:
 *   - Discount $5 → $95 handed back, the shop keeps $5 as profit, booked on
 *     the REFUND row's own profit stamp and stamped `refund_discount_usd/lbp`;
 *   - Extra $5  → $105 handed back, a $5 books-only "Refund extra" expense
 *     linked to ('transactions', refundId) — auto (rule 26), drawer −105
 *     exactly (never −110).
 * Not both; not with kept / added change on the same refund; each currency
 * at most SHORTFALL_MAX ($5 / 450,000 LBP); the money handed back must be
 * chosen (`refundLegs`). Every undo-refund path voids the expense and nets
 * the discount profit: create + undo = 0 on drawers, profit and expenses.
 *
 * Rule 17: written before the repository change; failure recorded in the
 * report. Field names come from the shared schemas (rule 24).
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { initDatabase } from "../../db/connection";
import { runMigrations } from "../../db/migrations/index";
import {
  initFixedTenantContext,
  resetTenantContext,
} from "../../db/tenantContext";
import {
  SalesRepository,
  resetSalesRepository,
  type SaleRequest,
} from "../SalesRepository";
import {
  getTransactionRepository,
  resetTransactionRepository,
} from "../TransactionRepository";
import { resetFinancialServiceRepository } from "../FinancialServiceRepository";
import { resetPartnerRepository } from "../PartnerRepository";
import { resetStockBatchRepository } from "../StockBatchRepository";
import { resetProductUnitRepository } from "../ProductUnitRepository";
import { resetDebtRepository } from "../DebtRepository";
import { resetVoucherRepository } from "../VoucherRepository";
import {
  getCustomerSessionRepository,
  resetCustomerSessionRepository,
} from "../CustomerSessionRepository";
import { resetSessionPaymentRepository } from "../SessionPaymentRepository";
import { resetPaymentMethodRepository } from "../PaymentMethodRepository";
import { resetClientRepository } from "../ClientRepository";
import { resetSettingsRepository } from "../SettingsRepository";
import { resetRateRepository } from "../RateRepository";
import { resetSupplierRepository } from "../SupplierRepository";
import { resetProfitRepository } from "../ProfitRepository";
import { resetExpenseRepository } from "../ExpenseRepository";
import {
  CustomServiceRepository,
  resetCustomServiceRepository,
} from "../CustomServiceRepository";
import { resetDebtService } from "../../services/DebtService";
import {
  SessionPaymentService,
  resetSessionPaymentService,
} from "../../services/SessionPaymentService";
import { ProfitService } from "../../services/ProfitService";
import {
  TransactionService,
  resetTransactionService,
} from "../../services/TransactionService";
import { resetSettingsService } from "../../services/SettingsService";
import { SalesService } from "../../services/SalesService";
import {
  DISCOUNTS_OFF_MESSAGE,
  EXTRAS_OFF_MESSAGE,
} from "../../services/paymentAdjustmentPolicy";
import {
  REFUND_DISCOUNT_META,
  REFUND_EXTRA_EXPENSE_CATEGORY,
  sessionItemRefundSchema,
  transactionRefundSchema,
} from "../../validators/transaction";
import { saleRefundItemSchema } from "../../validators/sale";
import {
  createCustomServiceSchema,
  type CreateCustomServiceInput,
} from "../../validators/customService";
import {
  expectPostings,
  ledgerDeltas,
  snapshotLedgers,
} from "../testHelpers/postingAssert";

const REPO_ROOT = path.join(__dirname, "../../../../..");
const CREATE_DB_SQL_PATH = path.join(REPO_ROOT, "electron-app/create_db.sql");
const USER_ID = 1;
const RATE = 90000;
const FROM = "2000-01-01";
const TO = "2100-01-01";

function resetAll(): void {
  resetSalesRepository();
  resetTransactionRepository();
  resetFinancialServiceRepository();
  resetPartnerRepository();
  resetStockBatchRepository();
  resetProductUnitRepository();
  resetDebtRepository();
  resetVoucherRepository();
  resetCustomerSessionRepository();
  resetSessionPaymentRepository();
  resetPaymentMethodRepository();
  resetClientRepository();
  resetSettingsRepository();
  resetRateRepository();
  resetSupplierRepository();
  resetProfitRepository();
  resetExpenseRepository();
  resetCustomServiceRepository();
  resetDebtService();
  resetSessionPaymentService();
  resetTransactionService();
  resetSettingsService();
}

let db: Database.Database;
let seq = 0;

beforeEach(() => {
  resetAll();
  db = new Database(":memory:");
  db.exec(fs.readFileSync(CREATE_DB_SQL_PATH, "utf-8"));
  initDatabase(db);
  runMigrations(db);
  (globalThis as Record<string, unknown>).__LIRATEK_TEST_DB__ = db;
  initFixedTenantContext(1);
  const seed = db.prepare(
    `INSERT OR REPLACE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, ?, ?, ?)`,
  );
  seed.run("General", "USD", 1000);
  seed.run("General", "LBP", 100_000_000);
});

afterEach(() => {
  resetTenantContext();
  resetAll();
  delete (globalThis as Record<string, unknown>).__LIRATEK_TEST_DB__;
  db.close();
});

const r2 = (n: number) => Math.round(n * 100) / 100;

function addProduct(price: number, cost: number): number {
  seq += 1;
  return Number(
    db
      .prepare(
        `INSERT INTO products (tenant_id, name, item_type, cost_price_usd, selling_price_usd, stock_quantity)
         VALUES (1, ?, 'Product', ?, ?, 10)`,
      )
      .run(`Product ${seq}`, cost, price).lastInsertRowid,
  );
}

function saleReq(
  productId: number,
  price: number,
  quantity: number,
  extra: Partial<SaleRequest>,
): SaleRequest {
  return {
    client_id: null,
    items: [{ product_id: productId, quantity, price }],
    total_amount: price * quantity,
    discount: 0,
    final_amount: price * quantity,
    payment_usd: 0,
    payment_lbp: 0,
    exchange_rate: RATE,
    status: "completed",
    ...extra,
  };
}

function saleTxn(saleId: number): { id: number; profit_usd: number } {
  return db
    .prepare(
      `SELECT id, profit_usd FROM transactions WHERE source_table = 'sales' AND source_id = ? AND type = 'SALE'`,
    )
    .get(saleId) as { id: number; profit_usd: number };
}

/** A $100 sale (cost $60), paid Cash $100. */
function sale100(quantity = 1) {
  const price = 100 / quantity;
  const productId = addProduct(price, 60 / quantity);
  const r = new SalesRepository().processSale(
    saleReq(productId, price, quantity, {
      payments: [{ method: "CASH", currency_code: "USD", amount: 100 }],
    }),
    USER_ID,
  );
  expect(r.success).toBe(true);
  const saleItemId = (
    db.prepare(`SELECT id FROM sale_items WHERE sale_id = ?`).get(r.id!) as {
      id: number;
    }
  ).id;
  return { saleId: r.id!, saleItemId, ...saleTxn(r.id!) };
}

function txnRow(id: number) {
  return db
    .prepare(
      `SELECT type, amount_usd, profit_usd, profit_lbp, metadata_json FROM transactions WHERE id = ?`,
    )
    .get(id) as {
    type: string;
    amount_usd: number;
    profit_usd: number;
    profit_lbp: number;
    metadata_json: string | null;
  };
}

function refundCount(): number {
  return (
    db
      .prepare(`SELECT COUNT(*) AS n FROM transactions WHERE type = 'REFUND'`)
      .get() as { n: number }
  ).n;
}

interface ExpenseRow {
  id: number;
  category: string;
  amount_usd: number;
  amount_lbp: number;
  source_ref_table: string | null;
  source_ref_id: number | null;
  txn_id: number;
  txn_status: string;
  txn_meta: string | null;
  legs: number;
}

function refundExtraExpenses(): ExpenseRow[] {
  return db
    .prepare(
      `SELECT e.id, e.category, e.amount_usd, e.amount_lbp, e.source_ref_table, e.source_ref_id,
              t.id AS txn_id, t.status AS txn_status, t.metadata_json AS txn_meta,
              (SELECT COUNT(*) FROM payments p WHERE p.transaction_id = t.id) AS legs
         FROM expenses e
         JOIN transactions t ON t.source_table = 'expenses' AND t.source_id = e.id AND t.type = 'EXPENSE'
        WHERE e.category = ?`,
    )
    .all(REFUND_EXTRA_EXPENSE_CATEGORY) as ExpenseRow[];
}

/** Σ ACTIVE expense transactions — what the Expenses side of profit sees
 *  (an EXPENSE row's amount is stored negative: money out). */
function activeExpenseUsd(): number {
  return (
    db
      .prepare(
        `SELECT -COALESCE(SUM(amount_usd), 0) AS s FROM transactions
          WHERE type = 'EXPENSE' AND status = 'ACTIVE' AND reverses_id IS NULL`,
      )
      .get() as { s: number }
  ).s;
}

function grossProfit(): { usd: number; lbp: number } {
  const s = new ProfitService().getSummary(FROM, TO);
  return { usd: s.totals.gross_profit_usd, lbp: s.totals.gross_profit_lbp };
}

function drawerDelta(before: ReturnType<typeof snapshotLedgers>, cur: string) {
  const d = ledgerDeltas(before, snapshotLedgers(db));
  return Object.entries(d.drawers)
    .filter(([k]) => k.endsWith(`|${cur}`))
    .reduce((s, [, v]) => s + (v as number), 0);
}

type RefundBody = Omit<
  Parameters<typeof transactionRefundSchema.parse>[0],
  "transactionId"
>;
type RepoRefundOpts = Parameters<
  ReturnType<typeof getTransactionRepository>["refundTransaction"]
>[2];

/** The generic refund, payload parsed by the shared schema (rule 24). */
function refund(id: number, body: RefundBody): number {
  const p = transactionRefundSchema.parse({ transactionId: id, ...body });
  const opts: RepoRefundOpts = {
    refundLegs: p.refundLegs ?? undefined,
    exchangeRate: p.exchangeRate ?? undefined,
    keptChange: p.keptChange
      ? { usd: p.keptChange.kept_change_usd, lbp: p.keptChange.kept_change_lbp }
      : undefined,
    addedChange: p.addedChange ?? undefined,
    refundDiscount: p.refundDiscount,
    refundExtra: p.refundExtra,
  };
  return getTransactionRepository().refundTransaction(id, USER_ID, opts);
}

describe("LIRA-412 US4 — generic refund Discount / Extra", () => {
  it("Discount $5 on a $100 refund: drawer −95, REFUND profit −40 + 5, stamped, Profits +5 vs a plain refund", () => {
    const { id, profit_usd } = sale100();
    expect(r2(profit_usd)).toBe(40);
    const profitBefore = grossProfit();
    const before = snapshotLedgers(db);
    const refundId = refund(id, {
      refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 95 }],
      refundDiscount: { usd: 5 },
    });
    expect(r2(drawerDelta(before, "USD"))).toBe(-95);
    expect(drawerDelta(before, "LBP")).toBe(0);
    const row = txnRow(refundId);
    expect(r2(row.amount_usd)).toBe(-100);
    expect(r2(row.profit_usd)).toBe(-35);
    const meta = JSON.parse(row.metadata_json ?? "{}") as Record<
      string,
      unknown
    >;
    expect(meta[REFUND_DISCOUNT_META.usd]).toBe(5);
    expect(r2(grossProfit().usd - profitBefore.usd)).toBe(-35);
    expect(refundExtraExpenses()).toHaveLength(0);
  });

  it("Extra $5 on a $100 refund: drawer −105 (not −110), books-only auto 'Refund extra' expense linked to the REFUND row", () => {
    const { id } = sale100();
    const profitBefore = grossProfit();
    const before = snapshotLedgers(db);
    const refundId = refund(id, {
      refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 105 }],
      refundExtra: { usd: 5 },
    });
    expect(r2(drawerDelta(before, "USD"))).toBe(-105);
    expect(r2(txnRow(refundId).profit_usd)).toBe(-40);
    expect(r2(grossProfit().usd - profitBefore.usd)).toBe(-40);
    const exp = refundExtraExpenses();
    expect(exp).toHaveLength(1);
    expect(exp[0]!.amount_usd).toBe(5);
    expect(exp[0]!.amount_lbp).toBe(0);
    expect(exp[0]!.source_ref_table).toBe("transactions");
    expect(exp[0]!.source_ref_id).toBe(refundId);
    expect(exp[0]!.legs).toBe(0);
    expect(exp[0]!.txn_status).toBe("ACTIVE");
    expect(
      (JSON.parse(exp[0]!.txn_meta ?? "{}") as Record<string, unknown>).is_auto,
    ).toBe(true);
  });

  it("LBP mirror: an LBP sale refunded with a 450,000 LBP discount hands back 8,550,000 LBP", () => {
    const productId = addProduct(100, 60);
    const r = new SalesRepository().processSale(
      saleReq(productId, 100, 1, {
        payments: [{ method: "CASH", currency_code: "LBP", amount: 9_000_000 }],
      }),
      USER_ID,
    );
    expect(r.success).toBe(true);
    const { id } = saleTxn(r.id!);
    const before = snapshotLedgers(db);
    const refundId = refund(id, {
      refundLegs: [{ method: "CASH", currencyCode: "LBP", amount: 8_550_000 }],
      refundDiscount: { lbp: 450_000 },
    });
    expect(drawerDelta(before, "LBP")).toBe(-8_550_000);
    const row = txnRow(refundId);
    expect(row.profit_lbp).toBe(450_000);
    const meta = JSON.parse(row.metadata_json ?? "{}") as Record<
      string,
      unknown
    >;
    expect(meta[REFUND_DISCOUNT_META.lbp]).toBe(450_000);
  });

  it("cross-currency: $100 USD sale, Discount $5, handed back in LBP with no typed rate → LBP drawer −8,550,000", () => {
    const { id } = sale100();
    const before = snapshotLedgers(db);
    refund(id, {
      refundLegs: [{ method: "CASH", currencyCode: "LBP", amount: 8_550_000 }],
      refundDiscount: { usd: 5 },
    });
    expect(drawerDelta(before, "LBP")).toBe(-8_550_000);
    expect(drawerDelta(before, "USD")).toBe(0);
  });

  it("refusals — nothing written: both sides, above the cap, with kept / added change, no return lines, lines that don't match", () => {
    const { id } = sale100();
    const cases: Array<[RefundBody, RegExp]> = [
      [
        {
          refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 100 }],
          refundDiscount: { usd: 2 },
          refundExtra: { usd: 2 },
        },
        /discount or an extra, not both/i,
      ],
      [
        {
          refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 90 }],
          refundDiscount: { usd: 10 },
        },
        /\$5 or 450,000 LBP/,
      ],
      [
        {
          refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 106 }],
          refundExtra: { usd: 6 },
        },
        /\$5 or 450,000 LBP/,
      ],
      [
        {
          refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 94.5 }],
          refundDiscount: { usd: 5 },
          keptChange: { kept_change_usd: 0.5 },
        },
        /kept or added change/i,
      ],
      [
        {
          refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 101 }],
          refundExtra: { usd: 1 },
          addedChange: {
            added_change_usd: 1,
            customerPayments: [
              { method: "CASH", currencyCode: "USD", amount: 1 },
            ],
          },
        },
        /kept or added change/i,
      ],
      [{ refundDiscount: { usd: 5 } }, /how the money is handed back/i],
      [
        {
          refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 100 }],
          refundDiscount: { usd: 5 },
        },
        /do not match/,
      ],
    ];
    for (const [body, msg] of cases) {
      expect(() => refund(id, body)).toThrow(msg);
    }
    expect(refundCount()).toBe(0);
    expect(refundExtraExpenses()).toHaveLength(0);
  });

  it("a module refund (custom service): the discount profit reaches the Profits page on the refund's day", () => {
    const parsed = createCustomServiceSchema.parse({
      description: "Screen protector install",
      cost_usd: 3,
      price_usd: 20,
      paid_by: "CASH",
      payments: [{ method: "CASH", currency_code: "USD", amount: 20 }],
    }) as CreateCustomServiceInput;
    const res = new CustomServiceRepository().createService(parsed, USER_ID);
    expect(res.success).toBe(true);
    const id = (
      db
        .prepare(
          `SELECT id FROM transactions WHERE type = 'CUSTOM_SERVICE' ORDER BY id DESC LIMIT 1`,
        )
        .get() as { id: number }
    ).id;
    refund(id, {
      refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 18 }],
      refundDiscount: { usd: 2 },
    });
    // The refunded original is dropped; only the kept $2 remains.
    expect(r2(grossProfit().usd)).toBe(2);
  });
});

describe("LIRA-412 US4 — POS item refund Discount / Extra + undo", () => {
  function refundItem(
    saleId: number,
    saleItemId: number,
    body: Omit<
      Parameters<typeof saleRefundItemSchema.parse>[0],
      "saleId" | "saleItemId" | "refundQuantity"
    >,
  ): number {
    const p = saleRefundItemSchema.parse({
      saleId,
      saleItemId,
      refundQuantity: 1,
      ...body,
    });
    return new SalesRepository().refundSaleItem({
      saleId: p.saleId,
      saleItemId: p.saleItemId,
      refundQuantity: p.refundQuantity,
      refundLegs: p.refundLegs,
      exchangeRate: p.exchangeRate,
      refundDiscount: p.refundDiscount,
      refundExtra: p.refundExtra,
      userId: USER_ID,
    });
  }

  it("Extra $5 on a $50 item: drawer −55, expense $5; undo voids the expense and every ledger nets to 0", () => {
    const { saleId, saleItemId } = sale100(2);
    const profitBefore = grossProfit();
    const expBefore = activeExpenseUsd();
    const before = snapshotLedgers(db);
    const refundId = refundItem(saleId, saleItemId, {
      refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 55 }],
      refundExtra: { usd: 5 },
    });
    expect(r2(drawerDelta(before, "USD"))).toBe(-55);
    expect(refundExtraExpenses()).toHaveLength(1);
    expect(refundExtraExpenses()[0]!.source_ref_id).toBe(refundId);
    expect(r2(activeExpenseUsd() - expBefore)).toBe(5);
    new SalesRepository().undoSaleItemRefund({
      refundTransactionId: refundId,
      userId: USER_ID,
    });
    expectPostings(before, snapshotLedgers(db), {});
    expect(refundExtraExpenses()[0]!.txn_status).toBe("VOIDED");
    expect(r2(activeExpenseUsd() - expBefore)).toBe(0);
    expect(r2(grossProfit().usd - profitBefore.usd)).toBe(0);
  });

  it("cross-currency: Extra $5 on a $50 item handed back in LBP with no typed rate → LBP drawer −4,950,000", () => {
    const { saleId, saleItemId } = sale100(2);
    const before = snapshotLedgers(db);
    refundItem(saleId, saleItemId, {
      refundLegs: [{ method: "CASH", currencyCode: "LBP", amount: 4_950_000 }],
      refundExtra: { usd: 5 },
    });
    expect(drawerDelta(before, "LBP")).toBe(-4_950_000);
    expect(drawerDelta(before, "USD")).toBe(0);
  });

  it("Discount $5 on a $50 item: drawer −45, profit −20 + 5; undo nets drawer and profit to 0", () => {
    const { saleId, saleItemId } = sale100(2);
    const profitBefore = grossProfit();
    const before = snapshotLedgers(db);
    const refundId = refundItem(saleId, saleItemId, {
      refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 45 }],
      refundDiscount: { usd: 5 },
    });
    expect(r2(drawerDelta(before, "USD"))).toBe(-45);
    expect(r2(txnRow(refundId).profit_usd)).toBe(-15);
    expect(r2(grossProfit().usd - profitBefore.usd)).toBe(-15);
    new SalesRepository().undoSaleItemRefund({
      refundTransactionId: refundId,
      userId: USER_ID,
    });
    expectPostings(before, snapshotLedgers(db), {});
    expect(r2(grossProfit().usd - profitBefore.usd)).toBe(0);
  });
});

describe("LIRA-412 US4 — session basket item refund Discount / Extra + undo", () => {
  function sessionSale(price: number) {
    const productId = addProduct(price, 10);
    const sessionId = getCustomerSessionRepository().createSession({
      customer_name: "Walk-in",
      started_by: "admin",
    });
    const r = new SalesRepository().processSale(
      saleReq(productId, price, 1, { deferPayment: true }),
      USER_ID,
    );
    const saleId = r.id!;
    const { id: txnId } = saleTxn(saleId);
    getCustomerSessionRepository().linkTransaction(
      sessionId,
      "sale",
      saleId,
      price,
      0,
      0,
      0,
      txnId,
    );
    new SessionPaymentService().recordBasketPayment(sessionId, {
      legs: [{ method: "CASH", currencyCode: "USD", amount: price }],
      exchangeRate: RATE,
      userId: USER_ID,
    });
    const saleItemId = (
      db.prepare(`SELECT id FROM sale_items WHERE sale_id = ?`).get(saleId) as {
        id: number;
      }
    ).id;
    return { sessionId, txnId, saleItemId };
  }

  function refundSessionItem(
    s: ReturnType<typeof sessionSale>,
    extra: Record<string, unknown>,
  ) {
    const payload = sessionItemRefundSchema.parse({
      sessionId: s.sessionId,
      transactionId: s.txnId,
      saleItemId: s.saleItemId,
      quantity: 1,
      exchangeRate: RATE,
      ...extra,
    });
    return getTransactionRepository().refundSessionBasketItem({
      ...payload,
      userId: USER_ID,
    });
  }

  it("Extra $1 on a $20 item: drawer −21, expense $1; undo voids it, drawers / profit / expenses net to 0", () => {
    const s = sessionSale(20);
    const profitBefore = grossProfit();
    const expBefore = activeExpenseUsd();
    const before = snapshotLedgers(db);
    const res = refundSessionItem(s, {
      refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 21 }],
      refundExtra: { usd: 1 },
    });
    expect(r2(drawerDelta(before, "USD"))).toBe(-21);
    const exp = refundExtraExpenses();
    expect(exp).toHaveLength(1);
    expect(exp[0]!.source_ref_id).toBe(res.refundTransactionId);
    getTransactionRepository().undoSessionBasketItemRefund({
      refundTransactionId: res.refundTransactionId,
      userId: USER_ID,
    });
    expectPostings(before, snapshotLedgers(db), {});
    expect(refundExtraExpenses()[0]!.txn_status).toBe("VOIDED");
    expect(r2(activeExpenseUsd() - expBefore)).toBe(0);
    expect(r2(grossProfit().usd - profitBefore.usd)).toBe(0);
  });

  it("Discount $1 on a $20 item: drawer −19, profit −10 + 1; undo nets to 0", () => {
    const s = sessionSale(20);
    const profitBefore = grossProfit();
    const before = snapshotLedgers(db);
    const res = refundSessionItem(s, {
      refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 19 }],
      refundDiscount: { usd: 1 },
    });
    expect(r2(drawerDelta(before, "USD"))).toBe(-19);
    expect(r2(txnRow(res.refundTransactionId).profit_usd)).toBe(-9);
    expect(r2(grossProfit().usd - profitBefore.usd)).toBe(-9);
    getTransactionRepository().undoSessionBasketItemRefund({
      refundTransactionId: res.refundTransactionId,
      userId: USER_ID,
    });
    expectPostings(before, snapshotLedgers(db), {});
    expect(r2(grossProfit().usd - profitBefore.usd)).toBe(0);
  });
});

describe("LIRA-412 US4 — Settings switches (service guard)", () => {
  function setFlag(key: string, value: string) {
    db.prepare(
      `INSERT INTO system_settings (tenant_id, key_name, value) VALUES (1, ?, ?)`,
    ).run(key, value);
  }

  it("discount switched off: the refund service refuses a refund Discount; extra switched off: refuses an Extra", () => {
    const { id } = sale100();
    setFlag("allow_payment_discount", "disabled");
    setFlag("allow_payment_extra", "disabled");
    const svc = new TransactionService(getTransactionRepository());
    expect(() =>
      svc.refundTransaction(id, USER_ID, {
        refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 95 }],
        refundDiscount: { usd: 5 },
      }),
    ).toThrow(DISCOUNTS_OFF_MESSAGE);
    expect(() =>
      svc.refundTransaction(id, USER_ID, {
        refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 105 }],
        refundExtra: { usd: 5 },
      }),
    ).toThrow(EXTRAS_OFF_MESSAGE);
    expect(refundCount()).toBe(0);
  });

  it("the other refund entry points refuse too: refundBySaleId, POS item refund, session item refund", () => {
    const { saleId, saleItemId } = sale100(2);
    setFlag("allow_payment_discount", "disabled");
    const svc = new TransactionService(getTransactionRepository());
    expect(() =>
      svc.refundBySaleId(saleId, USER_ID, {
        refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 95 }],
        refundDiscount: { usd: 5 },
      }),
    ).toThrow(DISCOUNTS_OFF_MESSAGE);
    const itemRes = new SalesService().refundSaleItem({
      saleId,
      saleItemId,
      refundQuantity: 1,
      refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 45 }],
      refundDiscount: { usd: 5 },
      userId: USER_ID,
    });
    expect(itemRes).toEqual({ success: false, error: DISCOUNTS_OFF_MESSAGE });
    expect(() =>
      svc.refundSessionBasketItem({
        sessionId: 1,
        transactionId: 1,
        refundLegs: [{ method: "CASH", currencyCode: "USD", amount: 45 }],
        refundDiscount: { usd: 5 },
        userId: USER_ID,
      }),
    ).toThrow(DISCOUNTS_OFF_MESSAGE);
    expect(refundCount()).toBe(0);
  });
});
