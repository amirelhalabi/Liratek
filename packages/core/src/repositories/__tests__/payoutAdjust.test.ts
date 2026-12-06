/**
 * LIRA-413 US3 (T035, FR-012, research R5) — the "fee view" Discount / Extra
 * on the two fee payouts that hand cash out: the OMT/Whish system RECEIVE
 * (CASH cashout) and the Exchange payout. Customer owed $100:
 *
 *   - Discount $2 → the shop hands out $102. It reuses the LIRA-334 round-up
 *     claim (`rounding_given_*`) with the marker `payout_adjustment: true`,
 *     so the books-only expense is booked as "Discount given" (not "Change
 *     rounding"). Net profit −$2 (Profits subtracts expenses; the parent's
 *     own stamp stays the exact payout's).
 *   - Extra $2 → the shop hands out $98. It reuses payout kept change
 *     (`kept_change_*`) with the same marker: +$2 on the parent's profit
 *     stamp.
 *   - Reversal owners (rule 20): the expense → `_cascadeExpenseSiblingVoid`
 *     (void/refund of the parent); the stamp → VOIDED status / negated
 *     REFUND stamp. Create + reverse nets drawers, active expenses and
 *     profit to 0 per currency.
 *   - Cap: `SHORTFALL_MAX` ($5 / 450,000 LBP), already enforced by
 *     `resolveRoundingGiven` / `resolveKeptChange`.
 *   - The marker must be used or refused (rule 23): refused on a wallet
 *     receive (Crypto / App keep the LIRA-269 lower-commission booking), on
 *     a SEND, and with no claim at all.
 *   - The shop switches (FR-004): with the marker, `rounding_given_*` is a
 *     discount and `kept_change_*` an extra, so `paymentAdjustmentRefusal`
 *     applies; WITHOUT the marker (the LIRA-382 rounding line on no-fee
 *     payouts) the switches never refuse.
 *
 * Payloads are parsed through the real core schemas (rule 24) and handed to
 * the real repository / service entry points.
 *
 * Rule 17 — run on 2026-12-06 BEFORE the marker existed: 12 of 20 failed.
 *   - every Discount case (OMT USD, OMT LBP, Exchange refund, Exchange void):
 *     the expense was booked as "Change rounding" (the schema stripped the
 *     unknown `payout_adjustment`, rule 23);
 *   - marker with no claim (OMT, Exchange), on Binance, on a SEND: saved
 *     without a word;
 *   - the four switch-off cases: saved (`success: true`).
 * The 8 that passed were expected to: both Extra cases (the kept-change
 * booking already existed; the marker only adds the switch), the two cap
 * tests (four refusals) (`resolveRoundingGiven` / `resolveKeptChange` already cap), the
 * two "no marker → Change rounding" regressions and the two "switches off,
 * no marker → accepted" cases.
 * Added AFTER the fix (currency / provider variants — NOT proven
 * failing-first, nothing re-broken, rule 17): OMT LBP Extra, Whish system
 * receive Discount, Exchange LBP-out Discount and Extra.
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
  FinancialServiceRepository,
  resetFinancialServiceRepository,
} from "../FinancialServiceRepository";
import { ExchangeRepository, resetExchangeRepository } from "../ExchangeRepository";
import {
  getTransactionRepository,
  resetTransactionRepository,
} from "../TransactionRepository";
import { resetExpenseRepository } from "../ExpenseRepository";
import { resetSupplierRepository } from "../SupplierRepository";
import { resetPartnerRepository } from "../PartnerRepository";
import { resetDebtRepository } from "../DebtRepository";
import { resetDebtService } from "../../services/DebtService";
import { resetClientRepository } from "../ClientRepository";
import { resetPaymentMethodRepository } from "../PaymentMethodRepository";
import { resetSettingsRepository } from "../SettingsRepository";
import { resetSettingsService } from "../../services/SettingsService";
import { FinancialService } from "../../services/FinancialService";
import { ExchangeService } from "../../services/ExchangeService";
import {
  DISCOUNTS_OFF_MESSAGE,
  EXTRAS_OFF_MESSAGE,
} from "../../services/paymentAdjustmentPolicy";
import { createFinancialServiceSchema } from "../../validators/financial";
import { exchangeSubmitSchema } from "../../validators/exchange";
import { CHANGE_ROUNDING_EXPENSE_CATEGORY } from "../changeRoundingExpense";
import { DISCOUNT_GIVEN_EXPENSE_CATEGORY } from "../../validators/discount";
import {
  snapshotLedgers,
  ledgerDeltas,
  expectPostings,
} from "../testHelpers/postingAssert";

const REPO_ROOT = path.join(__dirname, "../../../../..");
const CREATE_DB_SQL = fs.readFileSync(
  path.join(REPO_ROOT, "electron-app/create_db.sql"),
  "utf-8",
);

const RATE = 89_500;
const CLIENT_ID = 1;

let db: Database.Database;

function resetAll(): void {
  resetFinancialServiceRepository();
  resetExchangeRepository();
  resetTransactionRepository();
  resetSupplierRepository();
  resetPartnerRepository();
  resetDebtRepository();
  resetDebtService();
  resetClientRepository();
  resetPaymentMethodRepository();
  resetExpenseRepository();
  resetSettingsRepository();
  resetSettingsService();
}

beforeEach(() => {
  resetAll();
  db = new Database(":memory:");
  db.exec(CREATE_DB_SQL);
  initDatabase(db);
  runMigrations(db);
  (globalThis as Record<string, unknown>).__LIRATEK_TEST_DB__ = db;
  initFixedTenantContext(1);
  db.prepare(
    `INSERT INTO clients (id, tenant_id, full_name, phone_number) VALUES (?, 1, 'Payout Client', '70111222')`,
  ).run(CLIENT_ID);
  const seed = db.prepare(
    `INSERT OR REPLACE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, ?, ?, ?)`,
  );
  for (const [d, c, b] of [
    ["General", "USD", 10_000],
    ["General", "LBP", 900_000_000],
    ["OMT_System", "USD", 10_000],
    ["OMT_System", "LBP", 900_000_000],
    ["Whish_System", "USD", 10_000],
    ["Whish_System", "LBP", 900_000_000],
    ["Binance", "USDT", 10_000],
  ] as const)
    seed.run(d, c, b);
  db.prepare(
    `INSERT OR REPLACE INTO exchange_rates (tenant_id, to_code, market_rate, buy_rate, sell_rate, is_stronger) VALUES (1, 'LBP', 89500, 89000, 90000, 1)`,
  ).run();
});

afterEach(() => {
  resetTenantContext();
  resetAll();
  delete (globalThis as Record<string, unknown>).__LIRATEK_TEST_DB__;
  db.close();
});

// ─── helpers ────────────────────────────────────────────────────────────────

const r2 = (n: number) => Math.round(n * 100) / 100;

interface ParentTxn {
  id: number;
  profit_usd: number;
  profit_lbp: number;
  source_table: string;
  source_id: number;
}

function parentOf(sourceTable: string, sourceId: number): ParentTxn {
  return db
    .prepare(
      `SELECT id, profit_usd, profit_lbp, source_table, source_id FROM transactions
        WHERE source_table = ? AND source_id = ? AND reverses_id IS NULL
        ORDER BY id ASC LIMIT 1`,
    )
    .get(sourceTable, sourceId) as ParentTxn;
}

function profitSum(): { usd: number; lbp: number } {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(profit_usd),0) AS usd, COALESCE(SUM(profit_lbp),0) AS lbp
         FROM transactions WHERE status = 'ACTIVE'`,
    )
    .get() as { usd: number; lbp: number };
  return { usd: Math.round(r.usd * 1e6) / 1e6, lbp: Math.round(r.lbp) };
}

function activeExpenseTotals(): { usd: number; lbp: number } {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(amount_usd),0) AS usd, COALESCE(SUM(amount_lbp),0) AS lbp
         FROM expenses WHERE COALESCE(is_refunded, 0) = 0`,
    )
    .get() as { usd: number; lbp: number };
  return { usd: r2(r.usd), lbp: Math.round(r.lbp) };
}

interface LinkedExpense {
  id: number;
  category: string;
  amount_usd: number;
  amount_lbp: number;
  is_refunded: number | null;
}

function expensesFor(table: string, id: number): LinkedExpense[] {
  return db
    .prepare(
      `SELECT id, category, amount_usd, amount_lbp, is_refunded FROM expenses
        WHERE source_ref_table = ? AND source_ref_id = ?`,
    )
    .all(table, id) as LinkedExpense[];
}

function countRows(table: "transactions" | "expenses"): number {
  return (
    db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }
  ).n;
}

function switchOff(key: "allow_payment_discount" | "allow_payment_extra") {
  db.prepare(
    `INSERT OR REPLACE INTO system_settings (tenant_id, key_name, value) VALUES (1, ?, 'disabled')`,
  ).run(key);
  resetSettingsRepository();
  resetSettingsService();
}

const voidTxn = (t: ParentTxn) =>
  getTransactionRepository().voidTransaction(t.id, 1);
const refundTxn = (t: ParentTxn) => {
  getTransactionRepository().refundTransaction(t.id, 1);
};

interface AdjustCase {
  control: () => ParentTxn;
  adjusted: () => ParentTxn;
  reverse: (t: ParentTxn) => void;
  paidDrawer: string;
  paidDelta: number;
  /** The "Discount given" expense expected (0/0 for an Extra). */
  discount: { usd: number; lbp: number };
  /** The parent's stamp above the exact payout's (the Extra), USD. */
  extraProfitUsd: number;
  extraProfitLbp?: number;
}

function expectAdjust(a: AdjustCase): void {
  // Control: the same payout handed out exactly, reversed in its own window.
  const c0 = snapshotLedgers(db);
  const control = a.control();
  a.reverse(control);
  expectPostings(c0, snapshotLedgers(db), {});

  const before = snapshotLedgers(db);
  const p0 = profitSum();
  const e0 = activeExpenseTotals();
  const t = a.adjusted();
  expect(t).toBeDefined();

  const d = ledgerDeltas(before, snapshotLedgers(db)).drawers;
  const delta = d[a.paidDrawer] ?? 0;
  expect(a.paidDrawer.endsWith("|LBP") ? Math.round(delta) : r2(delta)).toBe(
    a.paidDelta,
  );

  const linked = expensesFor(t.source_table, t.source_id);
  // Never booked as change rounding.
  expect(
    linked.filter((e) => e.category === CHANGE_ROUNDING_EXPENSE_CATEGORY),
  ).toHaveLength(0);
  const discountRows = linked.filter(
    (e) => e.category === DISCOUNT_GIVEN_EXPENSE_CATEGORY,
  );
  const hasDiscount = a.discount.usd > 0 || a.discount.lbp > 0;
  expect(discountRows).toHaveLength(hasDiscount ? 1 : 0);
  if (hasDiscount) {
    expect(r2(discountRows[0]!.amount_usd)).toBe(a.discount.usd);
    expect(Math.round(discountRows[0]!.amount_lbp)).toBe(a.discount.lbp);
    const expTxn = db
      .prepare(
        `SELECT id, metadata_json FROM transactions WHERE source_table = 'expenses' AND source_id = ?`,
      )
      .get(discountRows[0]!.id) as { id: number; metadata_json: string | null };
    expect(JSON.parse(expTxn.metadata_json ?? "{}").is_auto).toBe(true);
    expect(
      (
        db
          .prepare(`SELECT COUNT(*) AS n FROM payments WHERE transaction_id = ?`)
          .get(expTxn.id) as { n: number }
      ).n,
    ).toBe(0);
  }
  const e1 = activeExpenseTotals();
  expect(r2(e1.usd - e0.usd)).toBe(a.discount.usd);
  expect(e1.lbp - e0.lbp).toBe(a.discount.lbp);

  // The stamp: exact payout's + the Extra.
  expect(r2(t.profit_usd)).toBe(r2(control.profit_usd + a.extraProfitUsd));
  expect(Math.round(t.profit_lbp)).toBe(
    Math.round(control.profit_lbp + (a.extraProfitLbp ?? 0)),
  );

  // Rule 20: reversal nets drawers, expenses and profit to 0 per currency.
  a.reverse(t);
  expectPostings(before, snapshotLedgers(db), {});
  expect(activeExpenseTotals()).toEqual(e0);
  expect(profitSum()).toEqual(p0);
  for (const e of expensesFor(t.source_table, t.source_id)) {
    expect(e.is_refunded).toBe(1);
  }
}

function expectRefused(run: () => void, message: RegExp): void {
  const before = snapshotLedgers(db);
  const n = countRows("transactions");
  const ne = countRows("expenses");
  expect(run).toThrow(message);
  expect(countRows("transactions")).toBe(n);
  expect(countRows("expenses")).toBe(ne);
  expectPostings(before, snapshotLedgers(db), {});
}

const OVER_ROUND_CAP = /round a payout up by \$5/i;
const OVER_KEEP_CAP = /\$5|450,000|cap|small leftover/i;
const MARKER_REFUSED = /discount or extra isn't available on this payout/i;

// ─── (a) OMT system RECEIVE, CASH cashout ───────────────────────────────────

type Body = Record<string, unknown>;

function fsCreate(p: Body): ParentTxn {
  const parsed = createFinancialServiceSchema.parse(p);
  const { id } = new FinancialServiceRepository().createTransaction({
    exchangeRate: RATE,
    ...parsed,
  } as Parameters<FinancialServiceRepository["createTransaction"]>[0]);
  return parentOf("financial_services", id);
}

const omtReceive = (
  amount: number,
  currency: "USD" | "LBP",
  handed: number,
  extra: Body = {},
): Body => ({
  provider: "OMT",
  serviceType: "RECEIVE",
  amount,
  currency,
  omtServiceType: "INTRA",
  cashoutMethod: "CASH",
  payments: [{ method: "CASH", currencyCode: currency, amount: handed }],
  ...extra,
});

describe("LIRA-413 US3 — OMT system RECEIVE (CASH), fee view", () => {
  it("Discount $2 on $100 → hands $102, one $2 'Discount given' expense, void nets 0", () => {
    expectAdjust({
      control: () => fsCreate(omtReceive(100, "USD", 100)),
      adjusted: () =>
        fsCreate(
          omtReceive(100, "USD", 102, {
            rounding_given_usd: 2,
            payout_adjustment: true,
          }),
        ),
      reverse: voidTxn,
      paidDrawer: "OMT_System|USD",
      paidDelta: -102,
      discount: { usd: 2, lbp: 0 },
      extraProfitUsd: 0,
    });
  });

  it("Discount 179,000 LBP on 8,950,000 LBP → hands 9,129,000, LBP 'Discount given' expense, void nets 0", () => {
    expectAdjust({
      control: () => fsCreate(omtReceive(8_950_000, "LBP", 8_950_000)),
      adjusted: () =>
        fsCreate(
          omtReceive(8_950_000, "LBP", 9_129_000, {
            rounding_given_lbp: 179_000,
            payout_adjustment: true,
          }),
        ),
      reverse: voidTxn,
      paidDrawer: "OMT_System|LBP",
      paidDelta: -9_129_000,
      discount: { usd: 0, lbp: 179_000 },
      extraProfitUsd: 0,
    });
  });

  it("Extra $2 on $100 → hands $98, +$2 on the profit stamp, no expense, void nets 0", () => {
    expectAdjust({
      control: () => fsCreate(omtReceive(100, "USD", 100)),
      adjusted: () =>
        fsCreate(
          omtReceive(100, "USD", 98, {
            kept_change_usd: 2,
            payout_adjustment: true,
          }),
        ),
      reverse: voidTxn,
      paidDrawer: "OMT_System|USD",
      paidDelta: -98,
      discount: { usd: 0, lbp: 0 },
      extraProfitUsd: 2,
    });
  });

  it("Extra 179,000 LBP on 8,950,000 LBP → hands 8,771,000, +179,000 LBP on the stamp, void nets 0", () => {
    expectAdjust({
      control: () => fsCreate(omtReceive(8_950_000, "LBP", 8_950_000)),
      adjusted: () =>
        fsCreate(
          omtReceive(8_950_000, "LBP", 8_771_000, {
            kept_change_lbp: 179_000,
            payout_adjustment: true,
          }),
        ),
      reverse: voidTxn,
      paidDrawer: "OMT_System|LBP",
      paidDelta: -8_771_000,
      discount: { usd: 0, lbp: 0 },
      extraProfitUsd: 0,
      extraProfitLbp: 179_000,
    });
  });

  it("Whish system receive: Discount $2 → hands $102, 'Discount given', void nets 0", () => {
    // Whish is a system receive only when it is the shop's base system.
    db.prepare(
      `INSERT OR REPLACE INTO system_settings (tenant_id, key_name, value) VALUES (1, 'shop_base_system', 'WHISH')`,
    ).run();
    resetSettingsRepository();
    resetSettingsService();
    const whish = (handed: number, extra: Body = {}): Body => ({
      provider: "WHISH",
      serviceType: "RECEIVE",
      amount: 100,
      currency: "USD",
      cashoutMethod: "CASH",
      payments: [{ method: "CASH", currencyCode: "USD", amount: handed }],
      ...extra,
    });
    expectAdjust({
      control: () => fsCreate(whish(100)),
      adjusted: () =>
        fsCreate(whish(102, { rounding_given_usd: 2, payout_adjustment: true })),
      reverse: voidTxn,
      paidDrawer: "Whish_System|USD",
      paidDelta: -102,
      discount: { usd: 2, lbp: 0 },
      extraProfitUsd: 0,
    });
  });

  it("caps: a $6 Discount or a $6 Extra is refused (SHORTFALL_MAX)", () => {
    expectRefused(
      () =>
        fsCreate(
          omtReceive(100, "USD", 106, {
            rounding_given_usd: 6,
            payout_adjustment: true,
          }),
        ),
      OVER_ROUND_CAP,
    );
    expectRefused(
      () =>
        fsCreate(
          omtReceive(100, "USD", 94, {
            kept_change_usd: 6,
            payout_adjustment: true,
          }),
        ),
      OVER_KEEP_CAP,
    );
  });

  it("the marker with no Discount and no Extra is refused (rule 23)", () => {
    expectRefused(
      () => fsCreate(omtReceive(100, "USD", 100, { payout_adjustment: true })),
      MARKER_REFUSED,
    );
  });

  it("the marker on a wallet receive (Binance keeps LIRA-269) is refused", () => {
    expectRefused(
      () =>
        fsCreate({
          provider: "BINANCE",
          serviceType: "RECEIVE",
          amount: 100,
          currency: "USDT",
          commission: 2.1,
          clientId: CLIENT_ID,
          payments: [{ method: "CASH", currencyCode: "USD", amount: 98 }],
          rounding_given_usd: 0.1,
          payout_adjustment: true,
        }),
      MARKER_REFUSED,
    );
  });

  it("the marker on a SEND is refused", () => {
    expectRefused(
      () =>
        fsCreate({
          provider: "OMT",
          serviceType: "SEND",
          amount: 100,
          currency: "USD",
          omtServiceType: "INTRA",
          payments: [{ method: "CASH", currencyCode: "USD", amount: 100 }],
          payout_adjustment: true,
        }),
      MARKER_REFUSED,
    );
  });

  it("without the marker the LIRA-382 round-up still books 'Change rounding'", () => {
    const t = fsCreate(
      omtReceive(102.9, "USD", 103, { rounding_given_usd: 0.1 }),
    );
    const linked = expensesFor(t.source_table, t.source_id);
    expect(linked).toHaveLength(1);
    expect(linked[0]!.category).toBe(CHANGE_ROUNDING_EXPENSE_CATEGORY);
  });
});

// ─── (b) Exchange payout ────────────────────────────────────────────────────

function exchangeCreate(body: Body): ParentTxn {
  const parsed = exchangeSubmitSchema.parse(body);
  const { id } = new ExchangeRepository().createTransaction(parsed);
  return parentOf("exchange_transactions", id);
}

/** 8,950,000 LBP → $100. */
const LBP_TO_USD = {
  fromCurrency: "LBP",
  toCurrency: "USD",
  amountIn: 8_950_000,
  amountOut: 100,
  leg1Rate: 89_500,
  leg1MarketRate: 89_000,
  leg1ProfitUsd: 8_950_000 / 89_000 - 100,
  totalProfitUsd: 8_950_000 / 89_000 - 100,
  tender_exchange_rate: 89_500,
};

const usdPayout = (amount: number) => [
  { method: "CASH", currencyCode: "USD", amount },
];

describe("LIRA-413 US3 — Exchange payout, fee view", () => {
  it("Discount $2 on $100 → hands $102, one $2 'Discount given' expense, refund nets 0", () => {
    expectAdjust({
      control: () =>
        exchangeCreate({ ...LBP_TO_USD, payments: usdPayout(100) }),
      adjusted: () =>
        exchangeCreate({
          ...LBP_TO_USD,
          payments: usdPayout(102),
          rounding_given_usd: 2,
          payout_adjustment: true,
        }),
      reverse: refundTxn,
      paidDrawer: "General|USD",
      paidDelta: -102,
      discount: { usd: 2, lbp: 0 },
      extraProfitUsd: 0,
    });
  });

  it("Discount $2 → void nets 0 too", () => {
    expectAdjust({
      control: () =>
        exchangeCreate({ ...LBP_TO_USD, payments: usdPayout(100) }),
      adjusted: () =>
        exchangeCreate({
          ...LBP_TO_USD,
          payments: usdPayout(102),
          rounding_given_usd: 2,
          payout_adjustment: true,
        }),
      reverse: voidTxn,
      paidDrawer: "General|USD",
      paidDelta: -102,
      discount: { usd: 2, lbp: 0 },
      extraProfitUsd: 0,
    });
  });

  it("Extra $2 on $100 → hands $98, +$2 on the profit stamp, refund nets 0", () => {
    expectAdjust({
      control: () =>
        exchangeCreate({ ...LBP_TO_USD, payments: usdPayout(100) }),
      adjusted: () =>
        exchangeCreate({
          ...LBP_TO_USD,
          payments: usdPayout(98),
          kept_change_usd: 2,
          payout_adjustment: true,
        }),
      reverse: refundTxn,
      paidDrawer: "General|USD",
      paidDelta: -98,
      discount: { usd: 0, lbp: 0 },
      extraProfitUsd: 2,
    });
  });

  /** $100 → 8,900,000 LBP. */
  const USD_TO_LBP = {
    fromCurrency: "USD",
    toCurrency: "LBP",
    amountIn: 100,
    amountOut: 8_900_000,
    leg1Rate: 89_000,
    leg1MarketRate: 89_500,
    leg1ProfitUsd: 100 - 8_900_000 / 89_500,
    totalProfitUsd: 100 - 8_900_000 / 89_500,
    tender_exchange_rate: 89_000,
  };
  const lbpPayout = (amount: number) => [
    { method: "CASH", currencyCode: "LBP", amount },
  ];

  it("LBP out: Discount 178,000 LBP → hands 9,078,000, LBP 'Discount given', refund nets 0", () => {
    expectAdjust({
      control: () =>
        exchangeCreate({ ...USD_TO_LBP, payments: lbpPayout(8_900_000) }),
      adjusted: () =>
        exchangeCreate({
          ...USD_TO_LBP,
          payments: lbpPayout(9_078_000),
          rounding_given_lbp: 178_000,
          payout_adjustment: true,
        }),
      reverse: refundTxn,
      paidDrawer: "General|LBP",
      paidDelta: -9_078_000,
      discount: { usd: 0, lbp: 178_000 },
      extraProfitUsd: 0,
    });
  });

  it("LBP out: Extra 178,000 LBP → hands 8,722,000, +$2 (178,000 / 89,000) on the USD stamp, refund nets 0", () => {
    expectAdjust({
      control: () =>
        exchangeCreate({ ...USD_TO_LBP, payments: lbpPayout(8_900_000) }),
      adjusted: () =>
        exchangeCreate({
          ...USD_TO_LBP,
          payments: lbpPayout(8_722_000),
          kept_change_lbp: 178_000,
          payout_adjustment: true,
        }),
      reverse: refundTxn,
      paidDrawer: "General|LBP",
      paidDelta: -8_722_000,
      discount: { usd: 0, lbp: 0 },
      // Exchange profit is USD-only: the LBP kept is valued at the tender rate.
      extraProfitUsd: 2,
    });
  });

  it("caps: a $6 Discount or a $6 Extra is refused", () => {
    expectRefused(
      () =>
        exchangeCreate({
          ...LBP_TO_USD,
          payments: usdPayout(106),
          rounding_given_usd: 6,
          payout_adjustment: true,
        }),
      OVER_ROUND_CAP,
    );
    expectRefused(
      () =>
        exchangeCreate({
          ...LBP_TO_USD,
          payments: usdPayout(94),
          kept_change_usd: 6,
          payout_adjustment: true,
        }),
      OVER_KEEP_CAP,
    );
  });

  it("the marker with no Discount and no Extra is refused (rule 23)", () => {
    expectRefused(
      () =>
        exchangeCreate({
          ...LBP_TO_USD,
          payments: usdPayout(100),
          payout_adjustment: true,
        }),
      MARKER_REFUSED,
    );
  });

  it("without the marker the LIRA-382 round-up still books 'Change rounding'", () => {
    const t = exchangeCreate({
      ...LBP_TO_USD,
      payments: usdPayout(100.5),
      rounding_given_usd: 0.5,
    });
    const linked = expensesFor(t.source_table, t.source_id);
    expect(linked).toHaveLength(1);
    expect(linked[0]!.category).toBe(CHANGE_ROUNDING_EXPENSE_CATEGORY);
  });
});

// ─── (c) the shop switches (FR-004) ─────────────────────────────────────────

describe("LIRA-413 US3 — the shop switches on fee payouts", () => {
  const fsService = (p: Body) =>
    new FinancialService(new FinancialServiceRepository()).addTransaction({
      exchangeRate: RATE,
      ...createFinancialServiceSchema.parse(p),
      userId: 1,
    } as Parameters<FinancialService["addTransaction"]>[0]);
  const exService = (p: Body) =>
    new ExchangeService(new ExchangeRepository()).addDirectTransaction(
      exchangeSubmitSchema.parse(p) as Parameters<
        ExchangeService["addDirectTransaction"]
      >[0],
    );

  function expectServiceRefused(
    run: () => { success: boolean; error?: string },
    message: string,
  ): void {
    const n = countRows("transactions");
    const res = run();
    expect(res.success).toBe(false);
    expect(res.error).toBe(message);
    expect(countRows("transactions")).toBe(n);
  }

  it("OMT receive: discounts off → the line's Discount is refused", () => {
    switchOff("allow_payment_discount");
    expectServiceRefused(
      () =>
        fsService(
          omtReceive(100, "USD", 102, {
            rounding_given_usd: 2,
            payout_adjustment: true,
          }),
        ),
      DISCOUNTS_OFF_MESSAGE,
    );
  });

  it("OMT receive: extras off → the line's Extra is refused", () => {
    switchOff("allow_payment_extra");
    expectServiceRefused(
      () =>
        fsService(
          omtReceive(100, "USD", 98, {
            kept_change_usd: 2,
            payout_adjustment: true,
          }),
        ),
      EXTRAS_OFF_MESSAGE,
    );
  });

  it("OMT receive: both off, no marker → plain rounding and kept change are NOT refused", () => {
    switchOff("allow_payment_discount");
    switchOff("allow_payment_extra");
    expect(
      fsService(omtReceive(102.9, "USD", 103, { rounding_given_usd: 0.1 }))
        .success,
    ).toBe(true);
    expect(
      fsService(omtReceive(100.1, "USD", 100, { kept_change_usd: 0.1 }))
        .success,
    ).toBe(true);
  });

  it("Exchange payout: discounts off → the line's Discount is refused", () => {
    switchOff("allow_payment_discount");
    expectServiceRefused(
      () =>
        exService({
          ...LBP_TO_USD,
          payments: usdPayout(102),
          rounding_given_usd: 2,
          payout_adjustment: true,
        }),
      DISCOUNTS_OFF_MESSAGE,
    );
  });

  it("Exchange payout: extras off → the line's Extra is refused", () => {
    switchOff("allow_payment_extra");
    expectServiceRefused(
      () =>
        exService({
          ...LBP_TO_USD,
          payments: usdPayout(98),
          kept_change_usd: 2,
          payout_adjustment: true,
        }),
      EXTRAS_OFF_MESSAGE,
    );
  });

  it("Exchange payout: both off, no marker → plain rounding and kept change are NOT refused", () => {
    switchOff("allow_payment_discount");
    switchOff("allow_payment_extra");
    expect(
      exService({
        ...LBP_TO_USD,
        payments: usdPayout(100.5),
        rounding_given_usd: 0.5,
      }).success,
    ).toBe(true);
    expect(
      exService({
        ...LBP_TO_USD,
        payments: usdPayout(99.5),
        kept_change_usd: 0.5,
      }).success,
    ).toBe(true);
  });
});

// ─── (d) FR-015 — the parent row records the line's Discount / Extra ────────
// Rule 17: run 2026-12-06 before the stamp existed — the 3 marker cases
// failed (no payout_* key on the parent row); the no-marker guard passed,
// as it must.

describe("LIRA-413 US3 — the parent's metadata_json records the line's Discount / Extra (FR-015)", () => {
  function meta(t: ParentTxn): Record<string, unknown> {
    const row = db
      .prepare(`SELECT metadata_json FROM transactions WHERE id = ?`)
      .get(t.id) as { metadata_json: string | null };
    return JSON.parse(row.metadata_json ?? "{}") as Record<string, unknown>;
  }
  const KEYS = [
    "payout_discount_usd",
    "payout_discount_lbp",
    "payout_extra_usd",
    "payout_extra_lbp",
  ];
  const pick = (m: Record<string, unknown>) =>
    Object.fromEntries(KEYS.filter((k) => k in m).map((k) => [k, m[k]]));

  it("OMT receive Discount $2 → payout_discount_usd 2, lbp 0", () => {
    const t = fsCreate(
      omtReceive(100, "USD", 102, {
        rounding_given_usd: 2,
        payout_adjustment: true,
      }),
    );
    expect(pick(meta(t))).toEqual({
      payout_discount_usd: 2,
      payout_discount_lbp: 0,
    });
  });

  it("OMT receive Extra 179,000 LBP → payout_extra_lbp 179,000", () => {
    const t = fsCreate(
      omtReceive(8_950_000, "LBP", 8_771_000, {
        kept_change_lbp: 179_000,
        payout_adjustment: true,
      }),
    );
    expect(pick(meta(t))).toEqual({
      payout_extra_usd: 0,
      payout_extra_lbp: 179_000,
    });
  });

  it("Exchange payout Discount $2 / Extra $2 → stamped on the EXCHANGE row", () => {
    const d = exchangeCreate({
      ...LBP_TO_USD,
      payments: usdPayout(102),
      rounding_given_usd: 2,
      payout_adjustment: true,
    });
    expect(pick(meta(d))).toEqual({
      payout_discount_usd: 2,
      payout_discount_lbp: 0,
    });
    const e = exchangeCreate({
      ...LBP_TO_USD,
      payments: usdPayout(98),
      kept_change_usd: 2,
      payout_adjustment: true,
    });
    expect(pick(meta(e))).toEqual({ payout_extra_usd: 2, payout_extra_lbp: 0 });
  });

  it("without the marker (plain rounding / kept change) no payout_* key is written", () => {
    const a = fsCreate(
      omtReceive(102.9, "USD", 103, { rounding_given_usd: 0.1 }),
    );
    const b = fsCreate(omtReceive(100.1, "USD", 100, { kept_change_usd: 0.1 }));
    const c = exchangeCreate({
      ...LBP_TO_USD,
      payments: usdPayout(100.5),
      rounding_given_usd: 0.5,
    });
    const d = exchangeCreate({
      ...LBP_TO_USD,
      payments: usdPayout(99.5),
      kept_change_usd: 0.5,
    });
    for (const t of [a, b, c, d]) expect(pick(meta(t))).toEqual({});
  });
});
