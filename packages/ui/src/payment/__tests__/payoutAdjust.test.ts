/**
 * LIRA-413 T037 — the ONE mapping from a fee payout's "− Discount | + Extra"
 * line (and the box's note rounding) to the payout payload fields. Field
 * names come from the core schema's input type (rule 24): every expected
 * object below is typed as `PayoutRoundingFields`, a `Pick` of
 * `ExchangeSubmitPayload` (a renamed key fails `tsc -p tsconfig.test.json`
 * if it covers this file; ts-jest itself does not type-check), and the last
 * case parses the output through the real `exchangeSubmitSchema`.
 * Rule 17: the first run failed on the missing module (2026-12-06), before
 * the helper existed; the flipped-net cases were added after it (not proven
 * failing-first).
 */
import {
  payoutRoundingFields,
  type PayoutRoundingFields,
} from "../payoutAdjust";
import { exchangeSubmitSchema } from "../../../../core/src/validators/exchange";

const none = null;

describe("payoutRoundingFields", () => {
  it("no line, nothing rounded: no fields at all", () => {
    expect(
      payoutRoundingFields({
        currency: "USD",
        discount: 0,
        extra: 0,
        roundUp: none,
        kept: none,
      }),
    ).toEqual({});
  });

  it("no line: plain kept change rides as today, with NO marker", () => {
    const expected: PayoutRoundingFields = {
      kept_change_usd: 0.5,
      kept_change_lbp: 0,
    };
    expect(
      payoutRoundingFields({
        currency: "USD",
        discount: 0,
        extra: 0,
        roundUp: none,
        kept: { usd: 0.5, lbp: 0 },
      }),
    ).toEqual(expected);
  });

  it("no line: plain round-up rides as today, with NO marker", () => {
    const expected: PayoutRoundingFields = {
      rounding_given_usd: 0,
      rounding_given_lbp: 50_000,
    };
    expect(
      payoutRoundingFields({
        currency: "LBP",
        discount: 0,
        extra: 0,
        roundUp: { usd: 0, lbp: 50_000 },
        kept: none,
      }),
    ).toEqual(expected);
  });

  it("Discount $2 → marker + rounding_given_usd 2", () => {
    const expected: PayoutRoundingFields = {
      payout_adjustment: true,
      rounding_given_usd: 2,
      rounding_given_lbp: 0,
    };
    expect(
      payoutRoundingFields({
        currency: "USD",
        discount: 2,
        extra: 0,
        roundUp: none,
        kept: none,
      }),
    ).toEqual(expected);
  });

  it("Extra 5,000 LBP → marker + kept_change_lbp 5000", () => {
    const expected: PayoutRoundingFields = {
      payout_adjustment: true,
      kept_change_usd: 0,
      kept_change_lbp: 5_000,
    };
    expect(
      payoutRoundingFields({
        currency: "LBP",
        discount: 0,
        extra: 5_000,
        roundUp: none,
        kept: none,
      }),
    ).toEqual(expected);
  });

  // Decision (logged in the report): a line value plus hand-typed lines that
  // miss the adjusted target are sent as ONE net figure against what is owed
  // — core refuses round-up and kept change together, and checks the legs
  // against owed − kept + rounding.
  it.each([
    ["Discount 2 + round-up 0.5 → rounding 2.5", 2, 0, 0.5, 0, "r", 2.5],
    ["Discount 2 + kept 0.5 → rounding 1.5", 2, 0, 0, 0.5, "r", 1.5],
    ["Extra 2 + kept 0.25 → kept 2.25", 0, 2, 0, 0.25, "k", 2.25],
  ] as const)("%s", (_n, discount, extra, up, kept, side, net) => {
    const out = payoutRoundingFields({
      currency: "USD",
      discount,
      extra,
      roundUp: up > 0 ? { usd: up, lbp: 0 } : none,
      kept: kept > 0 ? { usd: kept, lbp: 0 } : none,
    });
    expect(out.payout_adjustment).toBe(true);
    if (side === "r") {
      expect(out.rounding_given_usd).toBe(net);
      expect(out.kept_change_usd).toBeUndefined();
    } else {
      expect(out.kept_change_usd).toBe(net);
      expect(out.rounding_given_usd).toBeUndefined();
    }
  });

  // A net that flipped to the other side is note rounding: unmarked, so it
  // is never booked as the side the cashier did not pick.
  it.each([
    ["Extra 2 + round-up 3 → rounding 1, unmarked", 0, 2, 3, 0, "r", 1],
    ["Discount 2 + kept 3 → kept 1, unmarked", 2, 0, 0, 3, "k", 1],
  ] as const)("%s", (_n, discount, extra, up, kept, side, net) => {
    const out = payoutRoundingFields({
      currency: "USD",
      discount,
      extra,
      roundUp: up > 0 ? { usd: up, lbp: 0 } : none,
      kept: kept > 0 ? { usd: kept, lbp: 0 } : none,
    });
    expect(out.payout_adjustment).toBeUndefined();
    if (side === "r") expect(out.rounding_given_usd).toBe(net);
    else expect(out.kept_change_usd).toBe(net);
  });

  it("a line that nets to 0 against the lines sends nothing (core refuses a bare marker)", () => {
    expect(
      payoutRoundingFields({
        currency: "USD",
        discount: 2,
        extra: 0,
        roundUp: none,
        kept: { usd: 2, lbp: 0 },
      }),
    ).toEqual({});
  });

  it("the output parses through the real Exchange schema (marker kept)", () => {
    const fields = payoutRoundingFields({
      currency: "LBP",
      discount: 5_000,
      extra: 0,
      roundUp: none,
      kept: none,
    });
    const parsed = exchangeSubmitSchema.parse({
      fromCurrency: "USD",
      toCurrency: "LBP",
      amountIn: 100,
      amountOut: 8_900_000,
      leg1Rate: 89_000,
      leg1MarketRate: 89_500,
      leg1ProfitUsd: 0.5,
      totalProfitUsd: 0.5,
      payments: [{ method: "CASH", currencyCode: "LBP", amount: 8_905_000 }],
      ...fields,
    });
    expect(parsed.payout_adjustment).toBe(true);
    expect(parsed.rounding_given_lbp).toBe(5_000);
  });
});
