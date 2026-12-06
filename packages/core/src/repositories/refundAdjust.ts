/**
 * LIRA-413 US4 (FR-013) — the cashier adjusts a refund (owner decision
 * 2026-12-06). The ONE check every refund writer calls (rule 14): the
 * generic refund (`TransactionRepository._refundTransactionInternal`), the
 * session basket item refund (`refundSessionBasketItem`) and the POS item
 * refund (`SalesRepository.refundSaleItem`).
 *
 *   refund due $100   money handed back   booked as
 *   ───────────────   ─────────────────   ─────────────────────────────────
 *   Discount $5       $95                 +$5 on the REFUND row's profit
 *                                         (like refund kept change) and
 *                                         `refund_discount_usd/lbp` metadata
 *   Extra $5          $105                a $5 books-only "Refund extra"
 *                                         expense linked to
 *                                         ('transactions', refundId) — auto
 *                                         by its link (rule 26)
 *
 * Refused (before any write): both sides at once; with kept or added change
 * on the same refund; above `SHORTFALL_MAX` ($5 / 450,000 LBP) in a
 * currency; without return lines (`refundLegs`, the money handed back);
 * on a refund that takes money back from the customer; a discount of the
 * whole amount or more; a discount on a type whose refund the Profits page
 * cannot show (`REFUND_KEPT_CHANGE_TYPES`).
 *
 * Reversal owners (rule 20): the discount lives in the REFUND row's own
 * stamp, so "Undo refund" (REFUND_UNDO, which negates the stamp) takes it
 * back; the expense is voided by every undo path through
 * `voidLinkedExpenses("transactions", refundId)` (SalesRepository.
 * undoSaleItemRefund, TransactionRepository.undoSessionBasketItemRefund). A
 * whole-transaction REFUND row has no undo; its expense stays, like the
 * money it explains.
 *
 * Server-only (rule 29): imports ExpenseRepository; never reachable from
 * `browser.ts`.
 */
import { DatabaseError } from "../utils/errors.js";
import { isWithinShortfallMax } from "../validators/exchange.js";
import {
  REFUND_EXTRA_EXPENSE_CATEGORY,
  REFUND_KEPT_CHANGE_TYPES,
  type RefundAdjustInput,
} from "../validators/transaction.js";
import { clientDay } from "../utils/requestDay.js";
import { getExpenseRepository } from "./ExpenseRepository.js";

/** The refusal sentences (rule 14: defined once). */
export const REFUND_ADJUST_BOTH_MESSAGE =
  "A refund can have a discount or an extra, not both — clear one of them.";
export const REFUND_ADJUST_WITH_CHANGE_MESSAGE =
  "A refund discount or extra can't be used together with kept or added change on the same refund.";
export const REFUND_ADJUST_ABOVE_CAP_MESSAGE =
  "The refund discount or extra is more than $5 or 450,000 LBP — lower it.";
export const REFUND_ADJUST_NEEDS_LEGS_MESSAGE =
  "A refund discount or extra needs you to choose how the money is handed back.";
export const REFUND_ADJUST_TAKES_BACK_MESSAGE =
  "A refund discount or extra applies only when money goes back to the customer.";
export const REFUND_DISCOUNT_ABOVE_TOTAL_MESSAGE =
  "The refund discount must be less than the amount handed back.";
export const REFUND_DISCOUNT_TYPE_MESSAGE =
  "A refund discount is not available when refunding this kind of transaction yet.";

export interface ResolvedRefundAdjust {
  discountUsd: number;
  discountLbp: number;
  extraUsd: number;
  extraLbp: number;
}

const amount = (v: number | null | undefined): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;

/** True when the payload carries any refund Discount / Extra. */
export function claimsRefundAdjust(input: RefundAdjustInput): {
  hasDiscount: boolean;
  hasExtra: boolean;
} {
  return {
    hasDiscount:
      amount(input.refundDiscount?.usd) > 0 ||
      amount(input.refundDiscount?.lbp) > 0,
    hasExtra:
      amount(input.refundExtra?.usd) > 0 || amount(input.refundExtra?.lbp) > 0,
  };
}

/**
 * Check a refund's Discount / Extra and return the amounts plus the net the
 * return lines must now reproduce (net − discount, or net + extra, per
 * currency). Nothing claimed → `{ adjust: null, owedNetAfter: owedNet }`,
 * so every existing refund stays byte-identical. Throws before any write.
 */
export function resolveRefundAdjust(args: {
  adjust: RefundAdjustInput;
  /** Signed customer-facing net the refund gives back, per currency. */
  owedNet: Record<string, number>;
  hasRefundLegs: boolean;
  claimsKeptOrAddedChange: boolean;
  /** A usable LBP-per-USD rate (the refund's typed / booked / day rate). */
  exchangeRate: number;
  originalType: string;
  entityId: number;
}): {
  adjust: ResolvedRefundAdjust | null;
  owedNetAfter: Record<string, number>;
} {
  const { entityId } = args;
  const d = {
    usd: amount(args.adjust.refundDiscount?.usd),
    lbp: amount(args.adjust.refundDiscount?.lbp),
  };
  const e = {
    usd: amount(args.adjust.refundExtra?.usd),
    lbp: amount(args.adjust.refundExtra?.lbp),
  };
  const hasDiscount = d.usd > 0 || d.lbp > 0;
  const hasExtra = e.usd > 0 || e.lbp > 0;
  if (!hasDiscount && !hasExtra) {
    return { adjust: null, owedNetAfter: args.owedNet };
  }
  if (hasDiscount && hasExtra) {
    throw new DatabaseError(REFUND_ADJUST_BOTH_MESSAGE, { entityId });
  }
  if (args.claimsKeptOrAddedChange) {
    throw new DatabaseError(REFUND_ADJUST_WITH_CHANGE_MESSAGE, { entityId });
  }
  const side = hasDiscount ? d : e;
  if (
    !isWithinShortfallMax(side.usd, "USD") ||
    !isWithinShortfallMax(side.lbp, "LBP")
  ) {
    throw new DatabaseError(REFUND_ADJUST_ABOVE_CAP_MESSAGE, { entityId });
  }
  if (!args.hasRefundLegs) {
    throw new DatabaseError(REFUND_ADJUST_NEEDS_LEGS_MESSAGE, { entityId });
  }
  const rate = args.exchangeRate;
  let netValueUsd = 0;
  for (const [cur, net] of Object.entries(args.owedNet)) {
    netValueUsd += cur === "LBP" ? net / rate : net;
  }
  if (!(netValueUsd > 0)) {
    throw new DatabaseError(REFUND_ADJUST_TAKES_BACK_MESSAGE, { entityId });
  }
  if (hasDiscount) {
    if (!REFUND_KEPT_CHANGE_TYPES.includes(args.originalType)) {
      throw new DatabaseError(REFUND_DISCOUNT_TYPE_MESSAGE, { entityId });
    }
    if (d.usd + d.lbp / rate >= netValueUsd) {
      throw new DatabaseError(REFUND_DISCOUNT_ABOVE_TOTAL_MESSAGE, {
        entityId,
      });
    }
  }
  const adjust: ResolvedRefundAdjust = {
    discountUsd: d.usd,
    discountLbp: d.lbp,
    extraUsd: e.usd,
    extraLbp: e.lbp,
  };
  return { adjust, owedNetAfter: applyRefundAdjust(args.owedNet, adjust) };
}

/** The net the return lines must reproduce once the checked adjust is
 *  applied: − discount, + extra, per currency. */
export function applyRefundAdjust(
  owedNet: Record<string, number>,
  adjust: ResolvedRefundAdjust | null | undefined,
): Record<string, number> {
  if (!adjust) return owedNet;
  const out = { ...owedNet };
  const shift = (cur: "USD" | "LBP", by: number) => {
    if (by !== 0) out[cur] = (out[cur] ?? 0) + by;
  };
  shift("USD", adjust.extraUsd - adjust.discountUsd);
  shift("LBP", adjust.extraLbp - adjust.discountLbp);
  return out;
}

/** The discount part of a checked adjust, or undefined when none. */
export function refundDiscountOf(
  adjust: ResolvedRefundAdjust | null | undefined,
): { usd: number; lbp: number } | undefined {
  return adjust && (adjust.discountUsd > 0 || adjust.discountLbp > 0)
    ? { usd: adjust.discountUsd, lbp: adjust.discountLbp }
    : undefined;
}

/**
 * Book a refund's Extra as a books-only "Refund extra" expense (no-op for
 * zero). Books-only: the return lines already took the extra out of the
 * drawer; a drawer debit here would count it twice. Linked to
 * ('transactions', refundId), so `ExpenseRepository` derives `is_auto`
 * (rule 26) and the undo paths find it (`voidLinkedExpenses`). Call inside
 * the refund's db transaction, after the REFUND row exists.
 */
export function bookRefundExtraExpense(input: {
  refundTxnId: number;
  extraUsd: number;
  extraLbp: number;
  exchangeRate: number;
  userId: number;
}): void {
  const usd = amount(input.extraUsd);
  const lbp = amount(input.extraLbp);
  if (usd === 0 && lbp === 0) return;
  getExpenseRepository().createExpense(
    {
      description: `Refund extra (refund #${input.refundTxnId})`,
      category: REFUND_EXTRA_EXPENSE_CATEGORY,
      paid_by_method: "CASH",
      amount_usd: usd,
      amount_lbp: lbp,
      expense_date: clientDay(),
      books_only: true,
      source_ref_table: "transactions",
      source_ref_id: input.refundTxnId,
      tender_exchange_rate: input.exchangeRate,
      extra_metadata: { refund_extra: { usd, lbp } },
    },
    input.userId,
  );
}
