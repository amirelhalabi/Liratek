/**
 * LIRA-412 T037 (FR-012) — the ONE mapping from a fee payout's
 * "− Discount | + Extra" line, plus the box's own note rounding, to the
 * payout payload fields (rules 14 and 22). Used by every fee payout page
 * (Exchange payout; OMT/Whish system RECEIVE) inside its one payload builder.
 *
 * - No line value: the box's round-up / kept change ride exactly as before
 *   (LIRA-334 / D9), with NO `payout_adjustment` marker.
 * - A line value: the box fills the lines to the adjusted target (owed +
 *   Discount, or owed − Extra) and measures its round-up / kept change
 *   against THAT target. Core checks the legs against
 *   owed − kept_change + rounding_given and refuses both fields at once, so
 *   the line and any note rounding go out as ONE net figure against what is
 *   owed, in the payout currency: more handed out → `rounding_given_*`
 *   (booked "Discount given"), less → `kept_change_*` (profit), with
 *   `payout_adjustment: true` when the net is on the side the cashier
 *   chose (a flipped net goes unmarked, as note rounding). A net of 0 sends
 *   nothing (core refuses a bare marker).
 *
 * A leaf module (no React) so pages can import it by subpath
 * (`@liratek/ui/payment/payoutAdjust`).
 */
import type { ExchangeSubmitPayload } from "@liratek/core";

/** The payout fields this mapping writes — taken from the core schema's
 *  input type (rule 21), never hand-copied. The OMT/Whish RECEIVE schema
 *  carries the same keys from the same shared fragments. */
export type PayoutRoundingFields = Pick<
  ExchangeSubmitPayload,
  | "payout_adjustment"
  | "rounding_given_usd"
  | "rounding_given_lbp"
  | "kept_change_usd"
  | "kept_change_lbp"
>;

export interface PayoutRoundingInput {
  /** The payout currency (the box's `totalAmountCurrency`): USD or LBP. */
  currency: string;
  /** The line's Discount (hand out more), in `currency`. 0 = none. */
  discount: number;
  /** The line's Extra (hand out less), in `currency`. 0 = none. */
  extra: number;
  /** The box's round-up (`payout.onRoundUp`), measured against the
   *  adjusted target. */
  roundUp: { usd: number; lbp: number } | null;
  /** The box's kept change (`change.onKept`), measured against the
   *  adjusted target. */
  kept: { usd: number; lbp: number } | null;
}

const roundIn = (amount: number, currency: string): number =>
  currency === "LBP" ? Math.round(amount) : Math.round(amount * 100) / 100;

const split = (
  amount: number,
  currency: string,
): { usd: number; lbp: number } =>
  currency === "LBP" ? { usd: 0, lbp: amount } : { usd: amount, lbp: 0 };

export function payoutRoundingFields(
  input: PayoutRoundingInput,
): PayoutRoundingFields {
  const { currency, roundUp, kept } = input;
  const discount = Math.max(0, input.discount);
  const extra = Math.max(0, input.extra);

  if (discount <= 0 && extra <= 0) {
    // No line: today's note rounding, unchanged and unmarked.
    return {
      ...(kept && (kept.usd > 0 || kept.lbp > 0)
        ? { kept_change_usd: kept.usd, kept_change_lbp: kept.lbp }
        : {}),
      ...(roundUp && (roundUp.usd > 0 || roundUp.lbp > 0)
        ? { rounding_given_usd: roundUp.usd, rounding_given_lbp: roundUp.lbp }
        : {}),
    };
  }

  const inCurrency = (m: { usd: number; lbp: number } | null): number =>
    m ? (currency === "LBP" ? m.lbp : m.usd) : 0;
  // Positive = more handed out than owed; negative = less.
  const net = roundIn(
    discount - extra + inCurrency(roundUp) - inCurrency(kept),
    currency,
  );
  // The marker only when the net lands on the side the cashier chose: a
  // net that flipped (Extra typed, but the lines hand out more than owed)
  // is ordinary note rounding, sent unmarked — so it is never booked as the
  // other side, nor refused by that side's shop switch.
  if (net > 0) {
    const r = split(net, currency);
    return {
      ...(discount > 0 ? { payout_adjustment: true as const } : {}),
      rounding_given_usd: r.usd,
      rounding_given_lbp: r.lbp,
    };
  }
  if (net < 0) {
    const k = split(-net, currency);
    return {
      ...(extra > 0 ? { payout_adjustment: true as const } : {}),
      kept_change_usd: k.usd,
      kept_change_lbp: k.lbp,
    };
  }
  return {};
}
