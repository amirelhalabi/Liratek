/**
 * LIRA-413 US2 (T019) — an Extra on a voucher sale.
 *
 * A $50 voucher sold with a $3 Extra (owner decisions 2026-12-06, research
 * R5/R6):
 *   - the customer pays $53; the VOUCHER_SALE row records what was paid
 *     ($53) and `transactions.extra_usd` = 3; the voucher keeps its $50 face
 *     value (it is still worth $50 when used);
 *   - the $3 is shop profit, read by the ONE `extraChargeProfit` fragment
 *     (Profits → Extra charges);
 *   - `cancelWithRefund` (the reversal owner, rule 20) hands back the full
 *     $53 and the extra stops counting: the VOUCHER_CANCEL row carries the
 *     negated share (the REFUND-row pattern — past days never change), so
 *     drawer, debt and extra profit all net 0 per currency;
 *   - refused with `discount_amount` (a discount or an extra, never both)
 *     and above the shared cap ($5 / 450,000 LBP) — by the schema (both
 *     transports) AND by the repository (offline replay skips Zod).
 *
 * Payloads are parsed through `voucherCreateSchema` (rule 24): before the
 * schema knew `extra_usd`, Zod stripped it and the cases here failed on
 * behaviour (rule 17, rule 28a).
 */
import type Database from "better-sqlite3";
import {
  installVoucherSaleDb,
  uninstallVoucherSaleDb,
  OWNER,
  RATE,
} from "../testHelpers/voucherSaleDb";
import {
  snapshotLedgers,
  ledgerDeltas,
  expectPostings,
} from "../testHelpers/postingAssert";
import {
  getVoucherService,
  type CreateVoucherInput,
} from "../../services/VoucherService";
import { getVoucherRepository } from "../VoucherRepository";
import { resetExpenseRepository } from "../ExpenseRepository";
import {
  getProfitRepository,
  resetProfitRepository,
} from "../ProfitRepository";
import {
  voucherCreateSchema,
  type VoucherCancelInput,
} from "../../validators/voucher";
import { DISCOUNT_AND_EXTRA_MESSAGE } from "../../validators/common";

const FROM = "2000-01-01 00:00:00";
const TO = "2100-12-31 23:59:59";

let db: Database.Database;
beforeEach(() => {
  db = installVoucherSaleDb();
  resetExpenseRepository();
});
afterEach(() => {
  resetExpenseRepository();
  uninstallVoucherSaleDb(db);
});

type Leg = Record<string, unknown>;
const cash = (currency_code: "USD" | "LBP", amount: number): Leg => ({
  method: "CASH",
  currency_code,
  amount,
});
const onAccount = (currency_code: "USD" | "LBP", amount: number): Leg => ({
  method: "CUSTOMER_ACCOUNT",
  currency_code,
  amount,
});

/** Parsed through the schema exactly as both transports do. */
function sell(payload: Record<string, unknown>) {
  const parsed = voucherCreateSchema.parse({
    clientId: OWNER,
    exchange_rate: RATE,
    ...payload,
  });
  return getVoucherService().createVoucher(
    parsed as unknown as CreateVoucherInput,
    1,
  );
}

function cancel(id: number, input: VoucherCancelInput) {
  return getVoucherService().cancelVoucher(id, input, 1);
}

interface Row {
  id: number;
  type: string;
  status: string;
  amount_usd: number;
  amount_lbp: number;
  profit_usd: number;
  profit_lbp: number;
  extra_usd: number;
  extra_lbp: number;
}

function rowsOf(voucherId: number, type: string): Row[] {
  return db
    .prepare(
      `SELECT id, type, status, amount_usd, amount_lbp, profit_usd, profit_lbp,
              extra_usd, extra_lbp
         FROM transactions
        WHERE source_table = 'vouchers' AND source_id = ? AND type = ?
        ORDER BY id`,
    )
    .all(voucherId, type) as Row[];
}

/** The Profits → Extra charges line (the ONE extraChargeProfit fragment). */
function extraProfit(): { usd: number; lbp: number } {
  resetProfitRepository();
  const t = getProfitRepository().getExtraChargeTotals(FROM, TO);
  return { usd: t.profit_usd, lbp: t.profit_lbp };
}

describe("LIRA-413 T019 — a voucher sale with an Extra", () => {
  it("$50 voucher + $3 extra, $53 cash: sale = $53, extra_usd = 3, voucher = $50, +$3 extra profit", () => {
    const before = snapshotLedgers(db);
    const profitBefore = extraProfit();
    const res = sell({
      amount: 50,
      currency: "USD",
      extra_usd: 3,
      payments: [cash("USD", 53)],
    });
    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);
    const voucher = res.voucher!;
    expect(voucher.amount).toBe(50);

    const [sale] = rowsOf(voucher.id, "VOUCHER_SALE");
    expect(sale).toMatchObject({
      amount_usd: 53,
      amount_lbp: 0,
      profit_usd: 0,
      extra_usd: 3,
      extra_lbp: 0,
    });
    expect(ledgerDeltas(before, snapshotLedgers(db)).drawers).toEqual({
      "General|USD": 53,
    });
    expect(extraProfit()).toEqual({
      usd: profitBefore.usd + 3,
      lbp: profitBefore.lbp,
    });
    expect(getVoucherRepository().findByIdOrFail(voucher.id).amount).toBe(50);
  });

  it("no legs sent: the one default CASH leg is face value + extra ($53)", () => {
    const before = snapshotLedgers(db);
    const res = sell({ amount: 50, currency: "USD", extra_usd: 3 });
    expect(res.error).toBeUndefined();
    expect(ledgerDeltas(before, snapshotLedgers(db)).drawers).toEqual({
      "General|USD": 53,
    });
  });

  it("legs for only the $50 face value with a $3 extra are refused (they must cover $53)", () => {
    const before = snapshotLedgers(db);
    const res = sell({
      amount: 50,
      currency: "USD",
      extra_usd: 3,
      payments: [cash("USD", 50)],
    });
    expect(res.success).toBe(false);
    expectPostings(before, snapshotLedgers(db), {});
  });

  it("cancel hands back the full $53 and the extra stops counting: every ledger and the extra profit net 0", () => {
    const before = snapshotLedgers(db);
    const profitBefore = extraProfit();
    const res = sell({
      amount: 50,
      currency: "USD",
      extra_usd: 3,
      payments: [cash("USD", 53)],
    });
    const id = res.voucher!.id;
    expect(extraProfit().usd).toBe(profitBefore.usd + 3);

    const out = cancel(id, {
      payments: [{ method: "CASH", currency_code: "USD", amount: 53 }],
    });
    expect(out.error).toBeUndefined();
    expect(out.refunded).toEqual({
      cash: { usd: 53, lbp: 0 },
      toAccount: { usd: 0, lbp: 0 },
    });
    const [cancelRow] = rowsOf(id, "VOUCHER_CANCEL");
    expect(cancelRow).toMatchObject({ amount_usd: 53, extra_usd: -3 });
    expectPostings(before, snapshotLedgers(db), {});
    expect(extraProfit()).toEqual(profitBefore);
  });

  it("$3 extra on the account: held until paid, and the cancel still nets every ledger and profit to 0", () => {
    const before = snapshotLedgers(db);
    const profitBefore = extraProfit();
    const res = sell({
      amount: 50,
      currency: "USD",
      extra_usd: 3,
      payments: [onAccount("USD", 53)],
    });
    expect(res.error).toBeUndefined();
    const id = res.voucher!.id;
    expect(ledgerDeltas(before, snapshotLedgers(db)).debt).toEqual({
      [`${OWNER}|USD`]: 53,
    });
    // LIRA-390 — an extra on the account waits for the customer to pay.
    expect(extraProfit()).toEqual(profitBefore);

    const out = cancel(id, {});
    expect(out.error).toBeUndefined();
    expect(out.refunded).toEqual({
      cash: { usd: 0, lbp: 0 },
      toAccount: { usd: 53, lbp: 0 },
    });
    expectPostings(before, snapshotLedgers(db), {});
    expect(extraProfit()).toEqual(profitBefore);
  });

  it("LBP voucher: a 450,000 LBP extra (the cap) is accepted and its cancel nets 0 in LBP", () => {
    const before = snapshotLedgers(db);
    const profitBefore = extraProfit();
    const res = sell({
      amount: 4_500_000,
      currency: "LBP",
      extra_lbp: 450_000,
      payments: [cash("LBP", 4_950_000)],
    });
    expect(res.error).toBeUndefined();
    const id = res.voucher!.id;
    const [sale] = rowsOf(id, "VOUCHER_SALE");
    expect(sale).toMatchObject({
      amount_usd: 0,
      amount_lbp: 4_950_000,
      extra_usd: 0,
      extra_lbp: 450_000,
    });
    expect(extraProfit()).toEqual({
      usd: profitBefore.usd,
      lbp: profitBefore.lbp + 450_000,
    });

    const out = cancel(id, {});
    expect(out.error).toBeUndefined();
    expectPostings(before, snapshotLedgers(db), {});
    expect(extraProfit()).toEqual(profitBefore);
  });
});

describe("LIRA-413 T019 — refusals (schema AND repository)", () => {
  const sellDirect = (
    extra: { extra_usd?: number; extra_lbp?: number },
    discount?: number,
  ) =>
    getVoucherRepository().sellVoucher(
      {
        code: "GIFT-TEST-0412",
        client_id: OWNER,
        client_name: "Jane Owner",
        client_phone: "70111222",
        amount: 50,
        currency_code: "USD",
        expiry_date: null,
        note: null,
        created_by: 1,
        ...(discount !== undefined ? { discount_amount: discount } : {}),
        ...extra,
      } as Parameters<
        ReturnType<typeof getVoucherRepository>["sellVoucher"]
      >[0],
      [],
    );

  it("an extra together with a discount is refused", () => {
    const parsed = voucherCreateSchema.safeParse({
      clientId: OWNER,
      amount: 50,
      currency: "USD",
      discount_amount: 2,
      extra_usd: 3,
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((i) => i.message)).toContain(
        DISCOUNT_AND_EXTRA_MESSAGE,
      );
    }
    const before = snapshotLedgers(db);
    expect(() => sellDirect({ extra_usd: 3 }, 2)).toThrow(
      DISCOUNT_AND_EXTRA_MESSAGE,
    );
    expectPostings(before, snapshotLedgers(db), {});
  });

  it.each([
    ["$6", { extra_usd: 6 }],
    ["450,001 LBP", { extra_lbp: 450_001 }],
  ])("an extra above the cap (%s) is refused", (_l, extra) => {
    const parsed = voucherCreateSchema.safeParse({
      clientId: OWNER,
      amount: 50,
      currency: "USD",
      ...extra,
    });
    expect(parsed.success).toBe(false);
    const before = snapshotLedgers(db);
    expect(() => sellDirect(extra)).toThrow(/at most/i);
    expectPostings(before, snapshotLedgers(db), {});
    expect(
      (db.prepare(`SELECT COUNT(*) AS n FROM vouchers`).get() as { n: number })
        .n,
    ).toBe(0);
  });
});
