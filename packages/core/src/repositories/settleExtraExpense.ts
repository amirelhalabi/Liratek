/**
 * LIRA-412 (FR-011, owner decision 2026-12-06) — the settle "Extra" when the
 * SHOP is the payer: the shop pays its supplier / partner more than it owes.
 * The balance closes at what was owed; the extra is a cost of its own.
 *
 * The ONE writer both settle paths call (rule 14):
 * `SupplierRepository._settleAccountAmountFirst` and
 * `PartnerSettlementRepository.settleDays`.
 *
 *   - Books-only: no payments row, no drawer movement — the settlement's
 *     legs already took the full amount (owed + extra) out of the drawer.
 *   - Auto sibling (rule 26): linked to the settlement transaction's OWN
 *     `source_table` / `source_id` (the anchor `supplier_ledger` /
 *     `partner_ledger` row), so `ExpenseRepository.createExpense` derives
 *     `is_auto` from the link.
 *   - Reversal owner (rule 20): `TransactionRepository.
 *     _cascadeExpenseSiblingVoid`, which the generic void AND refund run for
 *     every parent, matching exactly that link.
 *
 * When the counterparty pays the shop, the extra is income instead —
 * `extra_*` on the settlement transaction (counted by `extraChargeProfit`);
 * no row is written here.
 */
import { clientDay } from "../utils/requestDay.js";
import { getExpenseRepository } from "./ExpenseRepository.js";

/** The expense category of a settle extra paid by the shop. */
export const SETTLE_EXTRA_PAID_EXPENSE_CATEGORY = "Extra paid";

export interface SettleExtraPaidExpenseInput {
  /** The settlement transaction's own `source_table` / `source_id`. */
  parentSourceTable: "supplier_ledger" | "partner_ledger";
  parentSourceId: number;
  /** Who was paid, e.g. "Acme Phones". */
  counterpartyName: string;
  /** Per currency, never converted. */
  amount: { usd: number; lbp: number };
  userId: number;
  /** SQLite UTC text of a back-timed settlement; absent = now. */
  transactionTime?: string | undefined;
  extraMetadata?: Record<string, unknown>;
}

/** Books the extra (no-op for zero). Call inside the settlement's db
 *  transaction, after its transaction row exists. Returns the expense id or
 *  null. */
export function bookSettleExtraPaidExpense(
  input: SettleExtraPaidExpenseInput,
): number | null {
  const usd = input.amount.usd || 0;
  const lbp = input.amount.lbp || 0;
  if (usd <= 0 && lbp <= 0) return null;
  return getExpenseRepository().createExpense(
    {
      description: `Extra paid to ${input.counterpartyName} on settlement`,
      category: SETTLE_EXTRA_PAID_EXPENSE_CATEGORY,
      paid_by_method: "CASH",
      amount_usd: usd,
      amount_lbp: lbp,
      // Rule 27: the request's day; a back-timed settlement keeps its time.
      expense_date: input.transactionTime ?? clientDay(),
      transaction_time: input.transactionTime,
      books_only: true,
      source_ref_table: input.parentSourceTable,
      source_ref_id: input.parentSourceId,
      extra_metadata: {
        settle_extra_usd: usd,
        settle_extra_lbp: lbp,
        ...(input.extraMetadata ?? {}),
      },
    },
    input.userId,
  );
}
