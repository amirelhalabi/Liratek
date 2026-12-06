import { z } from "zod";
import { legFeeAmountSchema, refineLegFees } from "./legFee.js";
import {
  positiveDecimalSchema,
  idSchema,
  transactionTimeSchema,
  typedNoteField,
  cashDrawerChoiceSchema,
  extraChargeFields,
  discountAndExtraNotBoth,
  DISCOUNT_AND_EXTRA_MESSAGE,
} from "./common.js";
import { settleDiscountInputSchema } from "./counterparty.js";
import { extraChargeCapRefusal } from "./discount.js";

/** LIRA-413 — a repayment's bundled discount carries an amount (the ONE
 *  "discount present" test for the discount-or-extra refusal). */
export function anyPositiveDiscount(
  d:
    | { amount_usd?: number | null; amount_lbp?: number | null }
    | null
    | undefined,
): boolean {
  return (d?.amount_usd ?? 0) > 0 || (d?.amount_lbp ?? 0) > 0;
}

/**
 * Debt management validation schemas
 */

const repaymentPaymentLineSchema = z.object({
  method: z.string().min(1),
  currencyCode: z.string().min(1),
  amount: z.number().min(0),
  // CQ-8 schema-drift fix: the electron-app-local DebtRepaymentSchema this
  // core schema replaces already carried `direction` (IN/OUT — a return leg
  // hands change back to the customer, see utils/payments.ts partitionLegs).
  // This field was missing here, so the REST repayment route
  // (validateRequest(addRepaymentSchema) in backend/src/api/debts.ts) has
  // been silently stripping `direction` off every payment leg since that
  // route was wired — a live, pre-existing gap on the web transport for
  // repayments with change-return legs, fixed by adding it here (both
  // transports now share one schema, so this fixes REST for free).
  direction: z.enum(["IN", "OUT"]).optional(),
  // LIRA-400: payment-method fee typed on a wallet line, on top of `amount`
  // (the debt reduction never includes it).
  feeAmount: legFeeAmountSchema,
});

// Add debt repayment
export const addRepaymentSchema = z
  .object({
    clientId: idSchema,
    amountUSD: positiveDecimalSchema.default(0),
    amountLBP: positiveDecimalSchema.default(0),
    note: z.string().max(500).optional(),
    /** LIRA-366: the cashier's own note; `note` keeps generated labels. */
    typedNote: typedNoteField,
    userId: idSchema.optional(),
    paidByMethod: z.string().min(1).optional(),
    payments: z
      .array(repaymentPaymentLineSchema)
      .superRefine(refineLegFees("feeAmount"))
      .optional(),
    // T3 keep-change (docs/plans/done_plans/T3_KEEP_CHANGE_PLAN.md KC-2): per-currency
    // change the shop keeps instead of returning. Excluded from the debt
    // reduction by the caller; checked server-side against the payment
    // lines (resolveKeptChange, payer "customer") and stamped as profit on
    // the DEBT_REPAYMENT transaction ("Other / kept change" profits line).
    keptChangeUSD: z.number().nonnegative().optional(),
    keptChangeLBP: z.number().nonnegative().optional(),
    // CQ-10: a repayment may bundle a forgiven remainder alongside the cash
    // paid ("owed X, paid Y, discount Z") — posts its OWN 'Debt Discount'
    // ledger row + COUNTERPARTY_DISCOUNT transaction (DebtRepository.addRepayment).
    // LIRA-372 — capped at $5 / 450,000 LBP (one settle-discount cap).
    discount: settleDiscountInputSchema.optional(),
    // Owner decision (2026-08-08, repro: buy 89,000 vs. sell 90,000) — same
    // gap already fixed for FinancialServiceRepository/RechargeRepository:
    // the USD→LBP rate MultiPaymentInput actually converted the operator's
    // tender at, so `transactions.exchange_rate` reflects what was really
    // tendered instead of always falling back to a live market-rate snapshot.
    // See `resolveStampedExchangeRate` (moneyPosting.ts): stamps this value
    // EXACTLY as typed, falling back to the server rate only when absent
    // (LIRA-240, 2026-09-28, retired the old ±15%-band fallback) — never
    // throws, this is a stamp-only field.
    tender_exchange_rate: z.number().positive().optional(),
    transaction_time: transactionTimeSchema,
    // LIRA-304 — the open debt items the cashier ticked: paid first, the
    // rest in today's order. Re-checked server-side (DebtRepository).
    // LIRA-308 decision 5 — `auto: true` marks an item the amount ticked by
    // itself: paid only after the cashier's ticks.
    targets: z
      .array(
        z.object({
          kind: z.enum(["sale", "charge", "member", "balance"]),
          id: z.number().int().positive(),
          auto: z.boolean().optional(),
        }),
      )
      .max(200)
      .refine(
        (list) =>
          new Set(list.map((t) => `${t.kind}:${t.id}`)).size === list.length,
        { message: "An item was ticked twice" },
      )
      .optional(),
    // LIRA-347 D1 (settle by day) — what the cashier's own ticks owed when
    // the days were picked. Consumed by DebtRepository.addRepayment's stale
    // check (refused, nothing written, when they no longer owe it).
    expectedOwed: z
      .object({
        usd: z.number().nonnegative(),
        lbp: z.number().nonnegative(),
      })
      .optional(),
    // LIRA-347 D2 — "Use credit": the client's unapplied credit used to pay
    // the ticked items, per currency. Consumed by
    // DebtRepository.addRepayment (coverage only; refused above the
    // available credit).
    creditUseUSD: z.number().nonnegative().optional(),
    creditUseLBP: z.number().nonnegative().optional(),
    // LIRA-371 — "OMT Cash Drawer | General": GENERAL keeps the cash that
    // would be routed to the system cash drawer in General. Refused by
    // DebtRepository.addRepayment when nothing would be routed.
    cashDrawer: cashDrawerChoiceSchema.optional(),
    // LIRA-413 — an Extra the customer pays on top of what is owed, per
    // currency: cash in (the legs cover owed + extra), the debt coverage
    // stays the amount owed, and the extra is stamped on the DEBT_REPAYMENT
    // row (`extra_*`, Profits → Extra charges). Never with `discount`;
    // capped at $5 / 450,000 LBP. Consumed by DebtService.addRepayment →
    // DebtRepository.addRepayment (which repeats both refusals).
    ...extraChargeFields,
  })
  .superRefine((data, ctx) => {
    if (
      !discountAndExtraNotBoth(data, anyPositiveDiscount(data.discount) ? 1 : 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: DISCOUNT_AND_EXTRA_MESSAGE,
        path: ["extra_usd"],
      });
    }
    const extraRefusal = extraChargeCapRefusal(data);
    if (extraRefusal) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: extraRefusal,
        path: ["extra_usd"],
      });
    }
  })
  .refine(
    (data) =>
      data.amountUSD > 0 ||
      data.amountLBP > 0 ||
      (data.payments &&
        data.payments.length > 0 &&
        data.payments.some((p) => p.amount > 0)) ||
      // LIRA-347 D2 — paid wholly from the client's credit.
      (data.creditUseUSD ?? 0) > 0 ||
      (data.creditUseLBP ?? 0) > 0,
    {
      message: "At least one amount (USD or LBP) must be greater than 0",
    },
  );

// LIRA-347 — one month of a client's debt items for the settle calendar.
// Shared by the IPC handler (debt:get-month-rows) and the REST route
// (GET /api/debts/clients/:clientId/month-rows) — rule 14.
export const debtMonthRowsSchema = z.object({
  clientId: idSchema,
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must be YYYY-MM"),
});
export type DebtMonthRowsInput = z.input<typeof debtMonthRowsSchema>;

// Add credit (shop owes customer)
export const addCreditSchema = z
  .object({
    clientId: idSchema,
    amountUsd: z.number().min(0).default(0),
    amountLbp: z.number().min(0).default(0),
    note: z.string().max(500).optional(),
    transactionTime: transactionTimeSchema,
  })
  .refine((data) => data.amountUsd > 0 || data.amountLbp > 0, {
    message: "At least one amount (USD or LBP) must be greater than 0",
  });

// Get debtor summary
export const getDebtorSummarySchema = z.object({
  clientId: idSchema.optional(),
  hasDebtOnly: z.coerce.boolean().default(false),
});

// Payment leg for cash-out / account-entry (carries IN/OUT direction).
const debtPaymentLegSchema = z.object({
  method: z.string().min(1),
  currencyCode: z.string().min(1),
  amount: z.number(),
  direction: z.enum(["IN", "OUT"]).optional(),
});

// Cash out a client's prepaid credit (CREDIT_CASH_OUT — drawer OUT). Shared by
// the IPC handler (debt:cash-out) and the REST route (rule 14).
export const debtCashOutSchema = z.object({
  clientId: z.number().int().positive(),
  amountUSD: z.number().nonnegative(),
  amountLBP: z.number().nonnegative(),
  payments: z.array(debtPaymentLegSchema).optional(),
  note: z.string().optional(),
  transaction_time: z.string().optional(),
  // Owner decision (2026-08-08) — same tendered-rate stamp fix as
  // addRepaymentSchema above; the Debts page's cash-out modal shares the
  // SAME MultiPaymentInput/rate state as the repayment modal. Also the rate
  // the payout lines are reconciled at — send it on every cash-out.
  tender_exchange_rate: z.number().positive().optional(),
  // Kept change (payer "payout", owner decision 2026-10-07): the shop hands
  // out slightly LESS than the credit and keeps the shortfall as profit; the
  // credit still clears by amountUSD/amountLBP. Same names as the
  // repayment's. A claim only — DebtRepository.cashOutCredit verifies it
  // with resolveKeptChange (cap PAYOUT_KEEP_CHANGE_MAX, credit's currency).
  keptChangeUSD: z.number().nonnegative().optional(),
  keptChangeLBP: z.number().nonnegative().optional(),
});

// Manual, till-moving account entry from the Accounts (Debts) page.
// direction "credit" → drawer IN (shop owes customer); "debt" → drawer OUT.
export const debtAccountEntrySchema = z
  .object({
    direction: z.enum(["credit", "debt"]),
    clientId: z.number().int().positive(),
    amountUSD: z.number().nonnegative(),
    amountLBP: z.number().nonnegative(),
    payments: z.array(debtPaymentLegSchema).optional(),
    note: z.string().max(500).optional(),
    transaction_time: z.string().optional(),
    /** LIRA-080: "Cash moved" toggle — default ON (true), preserving today's
     *  always-moves-the-drawer behavior when the caller omits it entirely.
     *  false = a paper (no-cash) entry: the debt_ledger row is written
     *  exactly as today, but the wrapping transaction is ACCOUNT_ADJUSTMENT
     *  with no payments row / drawer delta, instead of CREDIT_CASH_IN/
     *  DEBT_CASH_OUT. */
    moveCash: z.boolean().optional(),
  })
  .refine((data) => data.amountUSD > 0 || data.amountLBP > 0, {
    message: "At least one amount (USD or LBP) must be greater than 0",
  });

// Use credit from a client's account (reduce a prepaid credit balance —
// opposite of addCredit). Shared by the IPC handler (debt:use-credit, CQ-9:
// electron-app/schemas/index.ts's DebtUseCreditSchema now re-exports this)
// and the REST route (rule 14). Field names/laxity (`transactionTime`, plain
// optional string — no `.datetime()`) are a byte-for-byte lift of the local
// schema this replaces, so swapping the IPC re-export is behavior-identical.
export const debtUseCreditSchema = z
  .object({
    clientId: idSchema,
    amountUsd: z.number().nonnegative().default(0),
    amountLbp: z.number().nonnegative().default(0),
    note: z.string().max(500).optional(),
    transactionTime: z.string().optional(),
  })
  .refine((data) => data.amountUsd > 0 || data.amountLbp > 0, {
    message: "At least one amount (USD or LBP) must be greater than 0",
  });

// Edit non-financial metadata (currently just `note`) on a debt_ledger row.
// CQ-9: backing schema for the new `POST /api/debts/update-metadata` REST
// route (backend/src/api/debts.ts) — mirrors the `debts:update-metadata` IPC
// handler's payload shape (electron-app/handlers/debtHandlers.ts). The IPC
// handler itself does not validate its payload today (a pre-existing gap;
// electron-app/handlers/ is out of scope for this change), so this schema is
// REST-only for now — the IPC side gets the same shape for free whenever
// that handler is wired up.
export const debtUpdateMetadataSchema = z.object({
  id: idSchema,
  note: z.string().max(500).optional(),
});

// CQ-10 (D4: admin-only on both transports) — standalone write-off: forgive
// part of a client's debt with NO settlement attached. Field-name style
// mirrors addRepaymentSchema/debtCashOutSchema (`clientId`, `amountUSD`,
// `amountLBP`). Per-currency "does not exceed the outstanding balance" is a
// SERVICE-layer check (DebtService.writeOffDebt, mirroring cashOut's
// per-currency guard) — it needs the live balance, which a schema can't see.
export const debtWriteOffSchema = z
  .object({
    clientId: idSchema,
    amountUSD: z.number().nonnegative().default(0),
    amountLBP: z.number().nonnegative().default(0),
    reason: z.string().max(500).optional(),
    transaction_time: z.string().optional(),
  })
  .refine((data) => data.amountUSD > 0 || data.amountLBP > 0, {
    message: "At least one amount (USD or LBP) must be greater than 0",
  });

export type AddRepaymentInput = z.infer<typeof addRepaymentSchema>;
export type AddCreditInput = z.infer<typeof addCreditSchema>;
export type GetDebtorSummaryInput = z.infer<typeof getDebtorSummarySchema>;
export type DebtCashOutInput = z.infer<typeof debtCashOutSchema>;
/** What a caller SENDS (rule 21) — the adapters type their payloads with
 *  these, never with a hand-copied object literal. */
export type AddRepaymentPayload = z.input<typeof addRepaymentSchema>;
export type DebtCashOutPayload = z.input<typeof debtCashOutSchema>;
export type DebtAccountEntryInput = z.infer<typeof debtAccountEntrySchema>;
export type DebtUseCreditInput = z.infer<typeof debtUseCreditSchema>;
export type DebtUpdateMetadataInput = z.infer<typeof debtUpdateMetadataSchema>;
export type DebtWriteOffInput = z.infer<typeof debtWriteOffSchema>;

// LIRA-297 (rule 21) — what a caller SENDS: `z.input`, so `.default()`
// fields stay optional. The adapters (backendApi.ts, ElectronApiAdapter.ts,
// packages/ui ApiAdapter) type their payloads with these, never with a
// hand-copied object literal.
export type DebtAccountEntryPayload = z.input<typeof debtAccountEntrySchema>;
export type DebtUseCreditPayload = z.input<typeof debtUseCreditSchema>;
export type DebtUpdateMetadataPayload = z.input<
  typeof debtUpdateMetadataSchema
>;
export type DebtWriteOffPayload = z.input<typeof debtWriteOffSchema>;
