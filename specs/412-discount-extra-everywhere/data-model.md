# Data model — LIRA-412

No new table. No migration (research R1).

## Shop settings (`system_settings`, per tenant)

| key_name                 | values                     | missing means | who changes         |
| ------------------------ | -------------------------- | ------------- | ------------------- |
| `allow_payment_discount` | `"enabled"` / `"disabled"` | enabled       | admin (Shop Config) |
| `allow_payment_extra`    | `"enabled"` / `"disabled"` | enabled       | admin (Shop Config) |

Both readable by every role (NOT in `ADMIN_ONLY_SETTING_KEYS`): cashiers' forms need them.

## Payment adjustment (per transaction, carried in the existing payload)

A transaction carries a Discount OR an Extra, never both (`discountAndExtraNotBoth`, validators/common.ts:315). Per currency (USD, LBP); never converted between currencies.

### New payload fields

| Operation (schema)                                            | New field                                                              | Notes                                                       |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| Voucher sale (`voucherCreateSchema`)                          | `extra_usd`, `extra_lbp` via `extraChargeFields`                       | refused with `discount_amount`                              |
| Debt repayment (`addRepaymentSchema`)                         | `extra_usd`, `extra_lbp`                                               | not with `discount`; cap `SHORTFALL_MAX`                    |
| Supplier settle (`settleAccountCurrencySectionSchema`)        | `extra` (per currency section)                                         | not with `waive` in the same section; distinct from overpay |
| Partner settle (per-currency section, validators/partner.ts)  | `extra`                                                                | not with `forgive`                                          |
| Financial RECEIVE / Exchange payout                           | none — reuse `rounding_given_*` (Discount) and `kept_change_*` (Extra) | the page sends the existing fields from the new line        |
| Refund (`refundTransaction` body / `sessionItemRefundSchema`) | `refundDiscount: {usd, lbp}`, `refundExtra: {usd, lbp}`                | not together; not with kept/added change on the same refund |

### New rows / stamps and their reversal owners

| Created row                                                                                                                | Writer                                              | Reversal owner                                                                          |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `extra_*` on VOUCHER_SALE, DEBT_REPAYMENT, supplier/partner settlement (customer-pays side)                                | the module repository                               | the parent leaving ACTIVE (void / refund / cancel); counted only by `extraChargeProfit` |
| "Extra paid" expense linked to the supplier/partner settlement source (shop-pays side)                                     | `ExpenseRepository.createExpense` (books-only)      | `_cascadeExpenseSiblingVoid` on the settlement void/refund                              |
| "Discount given" expense on Exchange payout / system RECEIVE (replaces "Change rounding" category for the line's Discount) | `bookPayoutRoundingExpense` with category parameter | `_cascadeExpenseSiblingVoid` (existing)                                                 |
| Refund discount: REFUND row profit + `refund_discount_usd/lbp` metadata                                                    | `_createRefundRow`                                  | the REFUND row (undo-refund paths)                                                      |
| "Refund extra" expense linked to `('transactions', refundId)`                                                              | `ExpenseRepository.createExpense` (books-only)      | refund-undo paths → `voidLinkedExpenses("transactions", refundId)`                      |

All auto expenses derive `metadata_json.is_auto = true` from their `source_ref_table` link at the shared writer (rule 26).

## Validation rules

- Switch off → server refuses a payload carrying that side (`paymentAdjustmentRefusal`), except under offline replay.
- Discount and Extra never together on one transaction.
- Caps: research R6.
- Settle Discount booking is unchanged (counterparty discount = write-off).
