/**
 * LIRA-412 US2 (T023/T028) — the Discount on the Exchange main lines (what
 * the customer hands over for `amountIn`) is booked exactly like the
 * existing Exchange "Customer pays" Discount: the customer's lines bring in
 * `amountIn − d`, `customer_waived_amount: d` records the gap, and the
 * shared `bookForgivenShortfallSibling` writes ONE profit-only
 * WAIVED_SHORTFALL row (−d, in fromCurrency) next to the exchange.
 * Reversal owner (rule 20): `_cascadeWaivedShortfallSiblingVoid` on the
 * parent's void / refund.
 *
 * Finding (2026-12-06): the existing fields already cover the main lines —
 * `usesCustomerPays` is true for any `customerPayments` /
 * `customer_waived_amount`, with or without payout legs, so no schema field
 * was added. These cases therefore guard existing behaviour and are NOT
 * failing-first (rule 17: there was no fix to prove).
 *
 * Cases: USD → LBP, $100 in, Discount $2 (customer hands $98), lump payout
 * and split payout; LBP → USD, Discount 179,000 LBP. Each: create moves the
 * drawer by the discounted amount, books one −d WAIVED_SHORTFALL, and void
 * AND refund net General USD/LBP, the client's debt and profit to 0 per
 * currency.
 */
import type Database from "better-sqlite3";
import { ExchangeRepository } from "../ExchangeRepository";
import { getTransactionRepository } from "../TransactionRepository";
import { exchangeSubmitSchema } from "../../validators/exchange";
import {
  USER_ID,
  delta,
  setupExchangeDb,
  snapshot,
  teardownExchangeDb,
  unifiedExchangeTxnId,
  type LedgerSnapshot,
} from "../testHelpers/exchangeCustomerPaysDb";

let db: Database.Database;

beforeEach(() => {
  db = setupExchangeDb();
});
afterEach(() => teardownExchangeDb(db));

const ZERO: LedgerSnapshot = {
  generalUsd: 0,
  generalLbp: 0,
  generalEur: 0,
  debtUsd: 0,
  debtLbp: 0,
  balanceUsd: 0,
  balanceLbp: 0,
  profitUsd: 0,
  profitLbp: 0,
};

/** $100 → LBP at 89,000 (market 89,500). */
const USD_TO_LBP = {
  fromCurrency: "USD",
  toCurrency: "LBP",
  amountIn: 100,
  amountOut: 8_900_000,
  leg1Rate: 89_000,
  leg1MarketRate: 89_500,
  leg1ProfitUsd: 100 - 8_900_000 / 89_500,
  totalProfitUsd: 100 - 8_900_000 / 89_500,
};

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
};

function waivedRows(parentTxnId: number): Array<{
  profit_usd: number;
  profit_lbp: number;
  status: string;
}> {
  return db
    .prepare(
      `SELECT profit_usd, profit_lbp, status FROM transactions
        WHERE type = 'WAIVED_SHORTFALL' AND source_id = ? AND reverses_id IS NULL`,
    )
    .all(parentTxnId) as Array<{
    profit_usd: number;
    profit_lbp: number;
    status: string;
  }>;
}

interface Case {
  name: string;
  body: Record<string, unknown>;
  /** Expected create deltas on the touched ledgers. */
  drawerIn: { key: "generalUsd" | "generalLbp"; amount: number };
  waived: { usd: number; lbp: number };
}

/** Recorded on the first run (2026-12-06). */
const PINNED_REFUSAL = /The customer has no payment lines/;

const CASES: Case[] = [
  {
    name: "USD → LBP, $2 discount, lump payout",
    body: {
      ...USD_TO_LBP,
      customerPayments: [{ method: "CASH", currencyCode: "USD", amount: 98 }],
      customer_waived_amount: 2,
    },
    drawerIn: { key: "generalUsd", amount: 98 },
    waived: { usd: -2, lbp: 0 },
  },
  {
    name: "USD → LBP, $2 discount, split payout lines",
    body: {
      ...USD_TO_LBP,
      customerPayments: [{ method: "CASH", currencyCode: "USD", amount: 98 }],
      customer_waived_amount: 2,
      payments: [{ method: "CASH", currencyCode: "LBP", amount: 8_900_000 }],
      tender_exchange_rate: 89_000,
    },
    drawerIn: { key: "generalUsd", amount: 98 },
    waived: { usd: -2, lbp: 0 },
  },
  {
    name: "LBP → USD, 179,000 LBP discount",
    body: {
      ...LBP_TO_USD,
      customerPayments: [
        { method: "CASH", currencyCode: "LBP", amount: 8_771_000 },
      ],
      customer_waived_amount: 179_000,
    },
    drawerIn: { key: "generalLbp", amount: 8_771_000 },
    waived: { usd: 0, lbp: -179_000 },
  },
];

describe.each(["void", "refund"] as const)(
  "Exchange main-line Discount — %s nets every ledger to 0",
  (kind) => {
    it.each(CASES)("$name", (c) => {
      const parsed = exchangeSubmitSchema.parse(c.body);
      const before = snapshot(db);
      const { id } = new ExchangeRepository().createTransaction(parsed);
      const txnId = unifiedExchangeTxnId(db, id);

      const d = delta(before, snapshot(db));
      expect(d[c.drawerIn.key]).toBe(c.drawerIn.amount);
      const rows = waivedRows(txnId);
      expect(rows).toHaveLength(1);
      expect(Math.round(rows[0]!.profit_usd * 100) / 100).toBe(c.waived.usd);
      expect(Math.round(rows[0]!.profit_lbp)).toBe(c.waived.lbp);
      // Nothing owed: the discount closes the gap, no Exchange Debt.
      expect(d.debtUsd).toBe(0);
      expect(d.debtLbp).toBe(0);

      const repo = getTransactionRepository();
      if (kind === "void") repo.voidTransaction(txnId, USER_ID);
      else repo.refundTransaction(txnId, USER_ID);
      expect(delta(before, snapshot(db))).toEqual(ZERO);
      expect(waivedRows(txnId).filter((r) => r.status === "ACTIVE")).toHaveLength(0);
    });
  },
);

describe("Exchange main-line Discount — payload contract", () => {
  it("customer_waived_amount WITHOUT customerPayments is refused — the main-line Discount must send the customer's line", () => {
    const before = snapshot(db);
    let message = "";
    try {
      new ExchangeRepository().createTransaction(
        exchangeSubmitSchema.parse({ ...USD_TO_LBP, customer_waived_amount: 2 }),
      );
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toMatch(PINNED_REFUSAL);
    expect(delta(before, snapshot(db))).toEqual(ZERO);
  });
});

describe("Exchange main-line Discount — cap", () => {
  it("a $6 discount (over SHORTFALL_MAX) is refused and writes nothing", () => {
    const before = snapshot(db);
    expect(() =>
      new ExchangeRepository().createTransaction(
        exchangeSubmitSchema.parse({
          ...USD_TO_LBP,
          customerPayments: [{ method: "CASH", currencyCode: "USD", amount: 94 }],
          customer_waived_amount: 6,
        }),
      ),
    ).toThrow();
    expect(delta(before, snapshot(db))).toEqual(ZERO);
  });
});
