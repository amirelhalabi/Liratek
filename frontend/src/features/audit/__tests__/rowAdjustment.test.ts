/**
 * LIRA-412 (FR-015) — the Transactions list shows the Discount or Extra a
 * row carried, as a tag in its Summary cell (`rowBadges` key "adjust").
 *
 * Sources, one per kind, never summed:
 *   Extra    — `extra_usd/extra_lbp` columns, else the payout metadata keys;
 *   Discount — `details.discount`, else the settlement's
 *              `counterparty.discount`, else flat `discount_usd/lbp`
 *              (custom services) / `discount_lbp` (Loto), else the payout
 *              metadata keys.
 * A REFUND copies its original's metadata, so a reversal row never shows it;
 * a row that IS the discount (COUNTERPARTY_DISCOUNT / BASKET_DISCOUNT)
 * doesn't repeat it either. Payout key names come from core (rule 24).
 */
import { PAYOUT_ADJUSTMENT_META, isExpenseVisible } from "@liratek/core";
import { rowAdjustment } from "../rowAdjustment";
import { rowBadges } from "../rowBadges";
import { shopDayRow } from "../__fixtures__/shopDayRows";
import type { TransactionRow } from "../hooks/useTransactionRows";

function row(over: Partial<TransactionRow>): TransactionRow {
  return {
    ...shopDayRow(10895),
    metadata_json: null,
    extra_usd: 0,
    extra_lbp: 0,
    reverses_id: null,
    ...over,
  };
}

const adjustLabel = (r: TransactionRow) =>
  rowBadges(r).find((b) => b.key === "adjust")?.label ?? null;

describe("rowAdjustment — which rows carry a Discount or Extra", () => {
  it.each<[string, TransactionRow, string | null]>([
    ["Alfa gift with a typed discount (shop-day #10911)", shopDayRow(10911), "Discount 50,000 LBP"],
    ["Maintenance job with a discount (shop-day #10928)", shopDayRow(10928), "Discount 345,000 LBP"],
    ["Debt repayment with a bundled discount (shop-day #10937)", shopDayRow(10937), "Discount $5"],
    ["the discount's own row is not tagged again (#10938)", shopDayRow(10938), null],
    ["a plain sale shows nothing (#10895)", shopDayRow(10895), null],
    ["a refund row never shows it (#10939)", shopDayRow(10939), null],
    ["Extra in USD from the column", row({ type: "VOUCHER_SALE", extra_usd: 2 }), "Extra $2"],
    ["Extra in LBP from the column", row({ type: "DEBT_REPAYMENT", extra_lbp: 100000 }), "Extra 100,000 LBP"],
    [
      "Extra in both currencies",
      row({ type: "SUPPLIER_PAYMENT", extra_usd: 1, extra_lbp: 50000 }),
      "Extra $1 + 50,000 LBP",
    ],
    [
      "custom service flat discount_usd/lbp",
      row({
        type: "CUSTOM_SERVICE",
        metadata_json: JSON.stringify({ discount_usd: 3, discount_lbp: 0 }),
      }),
      "Discount $3",
    ],
    [
      "Loto discount_lbp",
      row({ type: "LOTO", metadata_json: JSON.stringify({ discount_lbp: 20000 }) }),
      "Discount 20,000 LBP",
    ],
    [
      "Exchange discount in a non-USD/LBP currency",
      row({
        type: "EXCHANGE",
        metadata_json: JSON.stringify({
          details: { v: 1, discount: { amount: 2, currency: "EUR" } },
        }),
      }),
      "Discount 2 EUR",
    ],
    [
      "payout Discount from the payout keys",
      row({
        type: "FINANCIAL_SERVICE",
        metadata_json: JSON.stringify({
          [PAYOUT_ADJUSTMENT_META.discountUsd]: 1,
          [PAYOUT_ADJUSTMENT_META.discountLbp]: 0,
        }),
      }),
      "Discount $1",
    ],
    [
      "payout Extra from the payout keys",
      row({
        type: "EXCHANGE",
        metadata_json: JSON.stringify({
          [PAYOUT_ADJUSTMENT_META.extraUsd]: 0,
          [PAYOUT_ADJUSTMENT_META.extraLbp]: 90000,
        }),
      }),
      "Extra 90,000 LBP",
    ],
    [
      "a REFUND copying the original's extra and payout keys shows nothing",
      row({
        type: "REFUND",
        reverses_id: 10,
        extra_usd: 2,
        metadata_json: JSON.stringify({
          [PAYOUT_ADJUSTMENT_META.discountUsd]: 1,
        }),
      }),
      null,
    ],
    [
      "an item refund (no reverses_id, item_refund_of_id set) shows nothing",
      row({ type: "SALE", item_refund_of_id: 5, extra_usd: 2 }),
      null,
    ],
    ["zero / negative values show nothing", row({ type: "SALE", extra_usd: 0, extra_lbp: -5 }), null],
    ["malformed metadata shows nothing", row({ type: "SALE", metadata_json: "{not json" }), null],
    [
      "a sale's numeric top-level discount (no currency) is not guessed",
      row({ type: "SALE", metadata_json: JSON.stringify({ discount: 4 }) }),
      null,
    ],
  ])("%s", (_name, r, expected) => {
    expect(adjustLabel(r)).toBe(expected);
  });

  it("the column Extra wins over the payout keys (one source, never summed)", () => {
    const r = row({
      type: "EXCHANGE",
      extra_usd: 2,
      metadata_json: JSON.stringify({ [PAYOUT_ADJUSTMENT_META.extraUsd]: 2 }),
    });
    expect(rowAdjustment(r)).toEqual({
      kind: "extra",
      amounts: [{ amount: 2, currency: "USD" }],
    });
  });

  it("details.discount wins over the settlement copy (not summed)", () => {
    const r = shopDayRow(10937);
    expect(rowAdjustment(r)).toEqual({
      kind: "discount",
      amounts: [{ amount: 5, currency: "USD" }],
    });
  });

  it("the auto 'Discount given' expense stays hidden by default", () => {
    const meta = JSON.stringify({
      is_auto: true,
      discount_given: { amount: 2, currency: "USD" },
    });
    expect(isExpenseVisible(meta, undefined)).toBe(false);
    expect(isExpenseVisible(meta, { type: "EXPENSE" })).toBe(true);
  });
});
