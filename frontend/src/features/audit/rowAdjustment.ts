/**
 * LIRA-412 (FR-015) — the Discount or Extra a Transactions row carried, for
 * the tag in its Summary cell (`rowBadges` key "adjust").
 *
 * The same fact is stored in several places per module, so each kind reads
 * ONE source, first match wins, never summed:
 *   Extra    — the `extra_usd/extra_lbp` columns (sales, vouchers, debt
 *              repayment, settlements, …), else the payout keys
 *              (`PAYOUT_ADJUSTMENT_META`).
 *   Discount — `details.discount` (the discount as typed, shared by every
 *              kind), else a settlement's `counterparty.discount` (both
 *              currencies), else flat `discount_usd/lbp` (custom services) or
 *              `discount_lbp` (Loto), else the payout keys.
 *
 * Never on a reversal: a REFUND copies its original's metadata (and may
 * carry `extra_*`), so the tag belongs to the ORIGINAL row only. Never on a
 * row that IS the discount (its type already says so). Absent, zero,
 * negative or unparsable values → no tag; a bare number with no currency is
 * not guessed. Pure, no JSX.
 */
import { PAYOUT_ADJUSTMENT_META, TRANSACTION_TYPES } from "@liratek/core";
import { formatNumber } from "@liratek/ui/i18n/format";
import { parseMetaSafe } from "./auditConstants";
import { reversedTransactionId } from "./rowBadges";
import type { TransactionRow } from "./hooks/useTransactionRows";

export interface RowAdjustment {
  kind: "discount" | "extra";
  amounts: { amount: number; currency: string }[];
}

export type RowAdjustmentInput = Pick<TransactionRow, "reverses_id"> &
  Partial<
    Pick<
      TransactionRow,
      | "type"
      | "metadata_json"
      | "extra_usd"
      | "extra_lbp"
      | "item_refund_of_id"
    >
  >;

/** Rows whose whole meaning is the discount — no second tag. */
const DISCOUNT_ROW_TYPES: ReadonlySet<string> = new Set([
  TRANSACTION_TYPES.COUNTERPARTY_DISCOUNT,
  TRANSACTION_TYPES.BASKET_DISCOUNT,
]);

const pos = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/** USD/LBP pair → amounts, positive sides only (null when both are 0). */
function usdLbp(usd: unknown, lbp: unknown): RowAdjustment["amounts"] | null {
  const out: RowAdjustment["amounts"] = [];
  if (pos(usd) > 0) out.push({ amount: pos(usd), currency: "USD" });
  if (pos(lbp) > 0) out.push({ amount: pos(lbp), currency: "LBP" });
  return out.length > 0 ? out : null;
}

function discountOf(
  meta: Record<string, unknown>,
): RowAdjustment["amounts"] | null {
  const typed = obj(obj(meta.details)?.discount);
  if (typed && pos(typed.amount) > 0 && typeof typed.currency === "string") {
    return [{ amount: pos(typed.amount), currency: typed.currency }];
  }
  const cp = obj(obj(meta.counterparty)?.discount);
  const fromCp = cp ? usdLbp(cp.amount_usd, cp.amount_lbp) : null;
  if (fromCp) return fromCp;
  const flat = usdLbp(meta.discount_usd, meta.discount_lbp);
  if (flat) return flat;
  return usdLbp(
    meta[PAYOUT_ADJUSTMENT_META.discountUsd],
    meta[PAYOUT_ADJUSTMENT_META.discountLbp],
  );
}

export function rowAdjustment(row: RowAdjustmentInput): RowAdjustment | null {
  if (row.type === TRANSACTION_TYPES.REFUND) return null;
  if (reversedTransactionId(row) !== null) return null;
  if (row.type && DISCOUNT_ROW_TYPES.has(row.type)) return null;

  const fromColumns = usdLbp(row.extra_usd, row.extra_lbp);
  if (fromColumns) return { kind: "extra", amounts: fromColumns };

  const meta = parseMetaSafe(row.metadata_json);
  const discount = discountOf(meta);
  if (discount) return { kind: "discount", amounts: discount };

  const payoutExtra = usdLbp(
    meta[PAYOUT_ADJUSTMENT_META.extraUsd],
    meta[PAYOUT_ADJUSTMENT_META.extraLbp],
  );
  if (payoutExtra) return { kind: "extra", amounts: payoutExtra };
  return null;
}

/** "$2", "50,000 LBP", "$1 + 50,000 LBP", "2 EUR". */
export function rowAdjustmentText(adj: RowAdjustment): string {
  return adj.amounts
    .map((m) =>
      m.currency === "USD"
        ? `$${formatNumber(m.amount)}`
        : `${formatNumber(m.amount)} ${m.currency}`,
    )
    .join(" + ");
}
