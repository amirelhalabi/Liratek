/**
 * LIRA-415 T046 — the ONE mapping from a signed supplier balance to "who
 * owes whom" outside the Suppliers page (rule 14). A leaf: no imports.
 *
 * Mirrors the Suppliers page exactly:
 * - `frontend/src/features/suppliers/pages/Suppliers/index.tsx`
 *   `describeBalance` → `signBucket` → `balanceBucket(amount, BALANCE_EPS)`:
 *   `> eps` reads "You owe …", `< -eps` reads "They owe you …", anything
 *   else reads "Settled".
 * - `packages/ui/src/utils/balanceColor.ts` `balanceBucket` and
 *   `BALANCE_EPS = 0.005`. Suppliers is the one balance page whose raw sign
 *   already means "the shop owes" when POSITIVE (the supplier_ledger sum,
 *   `SupplierRepository._ledgerBalanceQuery`), so no negation happens here.
 *
 * Core cannot import `packages/ui`, so the epsilon is a guarded copy:
 * `constants/__tests__/supplierBalanceDirection.test.ts` reads
 * `balanceColor.ts` and fails if its threshold or comparisons change.
 */

/** Same tolerance as `@liratek/ui`'s `BALANCE_EPS`, for USD and LBP alike. */
export const SUPPLIER_BALANCE_EPS = 0.005;

export type SupplierBalanceDirection = "shop_owes" | "owes_shop";

/**
 * A signed supplier / provider balance (`total_usd` or `total_lbp`) →
 * `"shop_owes"` (positive: "You owe …"), `"owes_shop"` (negative: "They owe
 * you …"), or `null` when it is settled (|amount| ≤ 0.005).
 */
export function supplierBalanceDirection(
  amount: number,
): SupplierBalanceDirection | null {
  if (amount > SUPPLIER_BALANCE_EPS) return "shop_owes";
  if (amount < -SUPPLIER_BALANCE_EPS) return "owes_shop";
  return null;
}
