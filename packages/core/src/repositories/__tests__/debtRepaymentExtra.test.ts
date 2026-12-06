/**
 * LIRA-412 US2 (T020) — an Extra on a debt repayment.
 *
 * Owes $100, Extra $5 (owner decisions 2026-12-06, research R5/R6):
 *   - $105 comes in (the legs cover owed + extra); the debt closes at $100 —
 *     coverage of the debt stays the amount owed, never the extra;
 *   - `DEBT_REPAYMENT.extra_usd` = 5, read by the ONE `extraChargeProfit`
 *     fragment (+$5 on Profits → Extra charges); never in `profit_*` (that is
 *     the kept-change line);
 *   - void / refund of the repayment (generic path, rule 20) drops it: the
 *     drawer, the debt ledger and the extra profit all go back to 0;
 *   - refused with a `discount`, above the shared cap ($5 / 450,000 LBP), and
 *     when the legs do not cover owed + extra — by the schema (both
 *     transports) AND by the repository (offline replay skips Zod).
 *
 * Payloads are parsed through `addRepaymentSchema` (rule 24): before the
 * schema knew `extra_usd`, Zod stripped it and the cases here failed on
 * behaviour (rule 17, rule 28a).
 */
import type Database from "better-sqlite3";
import {
  installDebtItemTestDb,
  uninstallDebtItemTestDb,
  addClient,
  seedChargeDebt,
  drawers,
  drawerDelta,
  RATE,
} from "../testHelpers/debtItemDb";
import { DebtRepository, type CreateRepaymentData } from "../DebtRepository";
import { resetDebtRepository } from "../DebtRepository";
import {
  getTransactionRepository,
  resetTransactionRepository,
} from "../TransactionRepository";
import {
  getProfitRepository,
  resetProfitRepository,
} from "../ProfitRepository";
import { resetClientRepository } from "../ClientRepository";
import { resetSettingsRepository } from "../SettingsRepository";
import { resetPaymentMethodRepository } from "../PaymentMethodRepository";
import { resetSalesRepository } from "../SalesRepository";
import {
  getDebtService,
  resetDebtService,
  type RepaymentData,
} from "../../services/DebtService";
import { resetSettingsService } from "../../services/SettingsService";
import { addRepaymentSchema } from "../../validators/debt";
import { DISCOUNT_AND_EXTRA_MESSAGE } from "../../validators/common";
import {
  initFixedTenantContext,
  resetTenantContext,
} from "../../db/tenantContext";

const CLIENT = 7;
const FROM = "2000-01-01 00:00:00";
const TO = "2100-12-31 23:59:59";

let db: Database.Database;

function resetAll(): void {
  resetDebtService();
  resetDebtRepository();
  resetSalesRepository();
  resetClientRepository();
  resetSettingsRepository();
  resetSettingsService();
  resetPaymentMethodRepository();
  resetTransactionRepository();
  resetProfitRepository();
}

beforeEach(() => {
  db = installDebtItemTestDb();
  initFixedTenantContext(1);
  resetAll();
  addClient(db, CLIENT, "Claude Demo", "03101010");
});
afterEach(() => {
  resetAll();
  resetTenantContext();
  uninstallDebtItemTestDb(db);
});

type Leg = Record<string, unknown>;
const cashUsd = (amount: number, direction?: "OUT"): Leg => ({
  method: "CASH",
  currencyCode: "USD",
  amount,
  ...(direction ? { direction } : {}),
});
const cashLbp = (amount: number): Leg => ({
  method: "CASH",
  currencyCode: "LBP",
  amount,
});

/** Parsed through the schema exactly as both transports do. */
function repay(payload: Record<string, unknown>) {
  const parsed = addRepaymentSchema.parse({
    clientId: CLIENT,
    userId: 1,
    tender_exchange_rate: RATE,
    ...payload,
  });
  return getDebtService().addRepayment(parsed as unknown as RepaymentData);
}

function balance(): { usd: number; lbp: number } {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(amount_usd), 0) AS usd, COALESCE(SUM(amount_lbp), 0) AS lbp
         FROM debt_ledger WHERE client_id = ?`,
    )
    .get(CLIENT) as { usd: number; lbp: number };
  return {
    usd: Math.round(r.usd * 100) / 100,
    lbp: Math.round(r.lbp),
  };
}

function extraProfit(): { usd: number; lbp: number } {
  resetProfitRepository();
  const t = getProfitRepository().getExtraChargeTotals(FROM, TO);
  return { usd: t.profit_usd, lbp: t.profit_lbp };
}

interface RepaymentRow {
  id: number;
  status: string;
  amount_usd: number;
  amount_lbp: number;
  profit_usd: number;
  profit_lbp: number;
  extra_usd: number;
  extra_lbp: number;
}

function repaymentTxn(ledgerId: number): RepaymentRow {
  return db
    .prepare(
      `SELECT id, status, amount_usd, amount_lbp, profit_usd, profit_lbp, extra_usd, extra_lbp
         FROM transactions
        WHERE source_table = 'debt_ledger' AND source_id = ? AND type = 'DEBT_REPAYMENT'`,
    )
    .get(ledgerId) as RepaymentRow;
}

function covered(debtRowId: number): { usd: number; lbp: number } {
  const r = db
    .prepare(`SELECT covered_usd, covered_lbp FROM debt_ledger WHERE id = ?`)
    .get(debtRowId) as { covered_usd: number; covered_lbp: number };
  return { usd: r.covered_usd, lbp: r.covered_lbp };
}

function owes100(): number {
  return seedChargeDebt(db, {
    clientId: CLIENT,
    debtType: "Recharge Debt",
    txnType: "RECHARGE",
    usd: 100,
  }).debtRowId;
}

describe("LIRA-412 T020 — a debt repayment with an Extra", () => {
  it("owes $100, Extra $5: $105 in, debt closed at $100, +$5 extra profit, nothing in profit_*", () => {
    const debtRow = owes100();
    const drawersBefore = drawers(db);
    const profitBefore = extraProfit();

    const res = repay({
      amountUSD: 100,
      extra_usd: 5,
      payments: [cashUsd(105)],
    });
    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);

    expect(drawerDelta(drawersBefore, drawers(db))).toEqual({
      "General|USD": 105,
    });
    expect(balance()).toEqual({ usd: 0, lbp: 0 });
    expect(covered(debtRow)).toEqual({ usd: 100, lbp: 0 });
    expect(repaymentTxn(res.id!)).toMatchObject({
      amount_usd: 105,
      profit_usd: 0,
      extra_usd: 5,
      extra_lbp: 0,
    });
    expect(extraProfit()).toEqual({
      usd: profitBefore.usd + 5,
      lbp: profitBefore.lbp,
    });
  });

  it("legs-only caller (no amountUSD): the $5 extra is not counted as debt reduction", () => {
    owes100();
    const res = repay({ extra_usd: 5, payments: [cashUsd(105)] });
    expect(res.error).toBeUndefined();
    expect(balance()).toEqual({ usd: 0, lbp: 0 });
    expect(repaymentTxn(res.id!)).toMatchObject({ extra_usd: 5 });
  });

  it("kept change and an extra together: $107 in, $2 kept (profit), $5 extra, debt closed at $100", () => {
    owes100();
    const profitBefore = extraProfit();
    const res = repay({
      amountUSD: 100,
      extra_usd: 5,
      keptChangeUSD: 2,
      payments: [cashUsd(107)],
    });
    expect(res.error).toBeUndefined();
    expect(balance()).toEqual({ usd: 0, lbp: 0 });
    expect(repaymentTxn(res.id!)).toMatchObject({
      profit_usd: 2,
      extra_usd: 5,
    });
    expect(extraProfit().usd).toBe(profitBefore.usd + 5);
  });

  it.each(["void", "refund"] as const)(
    "%s of the repayment: drawer, debt and extra profit back to 0",
    (how) => {
      owes100();
      const drawersBefore = drawers(db);
      const balanceBefore = balance();
      const profitBefore = extraProfit();
      const res = repay({
        amountUSD: 100,
        extra_usd: 5,
        payments: [cashUsd(105)],
      });
      expect(res.error).toBeUndefined();
      expect(extraProfit().usd).toBe(profitBefore.usd + 5);
      const txnId = repaymentTxn(res.id!).id;

      if (how === "void") {
        getTransactionRepository().voidTransaction(txnId, 1);
      } else {
        getTransactionRepository().refundTransaction(txnId, 1);
      }

      expect(drawerDelta(drawersBefore, drawers(db))).toEqual({});
      expect(balance()).toEqual(balanceBefore);
      expect(extraProfit()).toEqual(profitBefore);
    },
  );

  it("LBP: a 450,000 LBP extra (the cap) on an LBP payment is accepted", () => {
    seedChargeDebt(db, {
      clientId: CLIENT,
      debtType: "Recharge Debt",
      txnType: "RECHARGE",
      lbp: 9_000_000,
    });
    const profitBefore = extraProfit();
    const res = repay({
      amountLBP: 9_000_000,
      extra_lbp: 450_000,
      payments: [cashLbp(9_450_000)],
    });
    expect(res.error).toBeUndefined();
    expect(balance()).toEqual({ usd: 0, lbp: 0 });
    expect(extraProfit()).toEqual({
      usd: profitBefore.usd,
      lbp: profitBefore.lbp + 450_000,
    });
  });
});

describe("LIRA-412 T020 — refusals", () => {
  const direct = (data: Partial<CreateRepaymentData>) =>
    new DebtRepository().addRepayment({
      client_id: CLIENT,
      amount_usd: 100,
      amount_lbp: 0,
      created_by: 1,
      payments: [{ method: "CASH", currencyCode: "USD", amount: 105 }],
      tender_exchange_rate: RATE,
      ...data,
    } as CreateRepaymentData);

  it("an extra together with a discount is refused (schema and repository)", () => {
    owes100();
    const parsed = addRepaymentSchema.safeParse({
      clientId: CLIENT,
      amountUSD: 98,
      extra_usd: 5,
      discount: { amount_usd: 2, amount_lbp: 0 },
      payments: [cashUsd(103)],
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((i) => i.message)).toContain(
        DISCOUNT_AND_EXTRA_MESSAGE,
      );
    }
    const before = drawers(db);
    expect(() =>
      direct({
        amount_usd: 98,
        extra_usd: 5,
        discount: { amount_usd: 2, amount_lbp: 0 },
      } as Partial<CreateRepaymentData>),
    ).toThrow(DISCOUNT_AND_EXTRA_MESSAGE);
    expect(drawers(db)).toEqual(before);
    expect(balance()).toEqual({ usd: 100, lbp: 0 });
  });

  it.each([
    ["$6", { extra_usd: 6 }],
    ["450,001 LBP", { extra_lbp: 450_001 }],
  ])(
    "an extra above the cap (%s) is refused (schema and repository)",
    (_l, extra) => {
      owes100();
      const parsed = addRepaymentSchema.safeParse({
        clientId: CLIENT,
        amountUSD: 100,
        payments: [cashUsd(106)],
        ...extra,
      });
      expect(parsed.success).toBe(false);
      const before = drawers(db);
      expect(() => direct(extra as Partial<CreateRepaymentData>)).toThrow(
        /at most/i,
      );
      expect(drawers(db)).toEqual(before);
      expect(balance()).toEqual({ usd: 100, lbp: 0 });
    },
  );

  it("legs that do not cover owed + extra are refused ($100 paid, $5 extra claimed)", () => {
    owes100();
    const before = drawers(db);
    const res = repay({
      amountUSD: 100,
      extra_usd: 5,
      payments: [cashUsd(100)],
    });
    expect(res.success).toBe(false);
    expect(drawers(db)).toEqual(before);
    expect(balance()).toEqual({ usd: 100, lbp: 0 });
  });

  it("an extra with no payment lines is refused", () => {
    owes100();
    const res = repay({ amountUSD: 100, extra_usd: 5 });
    expect(res.success).toBe(false);
    expect(balance()).toEqual({ usd: 100, lbp: 0 });
  });
});
