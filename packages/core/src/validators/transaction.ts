import { z } from "zod";
import {
  TRANSACTION_TYPES,
  type TransactionType,
} from "../constants/transactionTypes.js";
import { PAID_VIA_DRAWERS } from "../constants/paidViaDrawer.js";
import {
  clientDayInputSchema,
  refundExchangeRateSchema,
  refundExchangeRateQuerySchema,
  addedChangeFields,
} from "./common.js";
import { customerLegSchema } from "./customerLegs.js";

/**
 * Transaction-level (unified journal) validation schemas.
 *
 * CARRIER_LEGS_VOID_ASYMMETRY.md (design B+): a multi-unit split checkout
 * (KatshForm bills / FinancialForm catalog units) books ALL of its payment
 * legs against exactly one "carrier" transaction; every other unit ("sibling")
 * defers its own cost/commission only. Voiding a single member alone would
 * leave the checkout's money non-zero across drawers/debt_ledger/profit, so
 * the generic void/refund path blocks it — `voidCheckoutGroup` is the only
 * legitimate way to reverse one, voiding every non-voided member in ONE
 * transaction. Shared by BOTH transports (IPC body / REST params) — rule 14.
 */
export const voidCheckoutGroupSchema = z.object({
  groupId: z.string().uuid("groupId must be a valid uuid"),
});

export type VoidCheckoutGroupInput = z.infer<typeof voidCheckoutGroupSchema>;

/**
 * LIRA-201c (OWNER_NOTES_REMAINING_BUILD.md #11-C) — the session-basket
 * analog of `voidCheckoutGroupSchema` above: reverses every item in a
 * customer-session basket (plus its pooled cash leg(s) and pooled debt) in
 * ONE db transaction, replacing the "Basket item — see admin to reverse"
 * dead end. `TransactionRepository.voidSessionBasket`/`refundSessionBasket`
 * are the only legitimate way to reverse a session-linked row — a bare
 * void/refund on one is refused by `_assertReversible`. Shared by BOTH
 * transports (IPC body / REST body) — rule 14.
 */
export const sessionBasketReversalSchema = z.object({
  sessionId: z.number().int().positive(),
});

export type SessionBasketReversalInput = z.infer<
  typeof sessionBasketReversalSchema
>;

/**
 * REST path-param variant of `sessionBasketReversalSchema` above — same
 * `z.coerce` pattern as `saleIdParamSchema`/`productUnitIdSchema`
 * (validators/sale.ts, validators/productUnit.ts): a URL param is ALWAYS a
 * string ("7", never 7), so the plain `z.number()` schema above rejects
 * every request through `validateParams`. Used by
 * `POST /session-basket/:sessionId/void` and `.../refund` (rule 19c —
 * routed through `validateParams` so a bad id answers the SAME HTTP 200
 * `{ success: false, error }` envelope every other validation failure on
 * these routes does, instead of the old manual 400).
 */
export const sessionBasketSessionIdParamSchema = z.object({
  sessionId: z.coerce.number().int().positive(),
});
export type SessionBasketSessionIdParamInput = z.infer<
  typeof sessionBasketSessionIdParamSchema
>;

/**
 * LIRA-078 — refund tender-selection modal, method-override-only contract.
 * A single operator-chosen return leg: the drawer method that gives the
 * customer's money back, per currency. `currencyCode` is restricted to
 * USD/LBP — cross-currency refunds are explicitly out of scope (see
 * TransactionRepository.refundTransaction's money-contract doc); `amount` is
 * validated against the original transaction's own net customer-facing total
 * for that currency by the repository (not here — Zod only shapes the
 * payload, the repository owns the money-correctness check, rule 14: one
 * validation predicate).
 *
 * Shared by BOTH transports (IPC positional arg / REST body field).
 */
export const refundLegSchema = z.object({
  method: z.string().min(1, "method is required"),
  currencyCode: z.enum(["USD", "LBP"]),
  amount: z.number().positive("amount must be greater than 0"),
});

/** At least one leg — an empty override array is meaningless (the caller
 *  should omit `refundLegs` entirely for the default-reversal path). */
export const refundLegsSchema = z.array(refundLegSchema).min(1);

export type RefundLegInput = z.infer<typeof refundLegSchema>;
export type RefundLegsInput = z.infer<typeof refundLegsSchema>;

/** YYYY-MM-DD only — same shape `addMonthsIso`/`sale_items.warranty_until`
 *  use, deliberately narrower than `transactionTimeSchema`'s full ISO
 *  datetime (a warranty override is a calendar day, not a moment). */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isoDateSchema = z
  .string()
  .regex(ISO_DATE_RE, "must be a date in YYYY-MM-DD format")
  .refine((v) => !Number.isNaN(Date.parse(v)), "must be a valid calendar date");

/**
 * LIRA-143 phase 4/5 — the phone-refund UI's per-unit flag override, riding
 * alongside `refundLegs` on the SAME `refundTransaction` call (rule 16: one
 * IPC payload, no follow-up call). `unit_id` must belong to the sale being
 * refunded — the repository (`TransactionRepository._validateRefundUnitExtras`)
 * is what checks that, not Zod (rule 14: one money-correctness predicate,
 * kept in the repository layer; Zod only shapes the payload). `is_defective`
 * omitted/`undefined` leaves the unit's existing flag untouched (matches
 * `ProductUnitRepository.markInStock`'s option semantics); same for
 * `warranty_override_until`, where an explicit `null` clears any existing
 * override.
 */
export const refundUnitExtraSchema = z.object({
  unit_id: z.number().int().positive(),
  is_defective: z.boolean().optional(),
  warranty_override_until: isoDateSchema.nullable().optional(),
});

/** At least one extra — an empty array is meaningless (omit `refundUnitExtras`
 *  entirely for a plain flip-back-to-stock refund with no flags). */
export const refundUnitExtrasSchema = z.array(refundUnitExtraSchema).min(1);

/**
 * Owner decision 2026-10-07 — refund kept change. The ONE shape both refund
 * payloads use (rule 14): spread flat into `sessionItemRefundSchema`, and
 * as its own object (`refundKeptChangeSchema`) for `transactions:refund`,
 * whose IPC channel takes positional arguments (same pattern as
 * `refundUnitExtrasSchema`). Non-negative amounts only; whether the claim
 * is real is the repository's call (`resolveKeptChange`), never Zod's.
 */
const refundKeptChangeFields = {
  kept_change_usd: z.number().nonnegative().finite().optional(),
  kept_change_lbp: z.number().nonnegative().finite().optional(),
};
export const refundKeptChangeSchema = z.object(refundKeptChangeFields);

/**
 * LIRA-342 — the customer gives money back during a refund (e.g. returns the
 * 250,000 LBP change of a $55 sale, so the shop hands back the full $55).
 * The mirror of LIRA-336 "customer adds change" on payouts, reusing its
 * fields (rule 14): `added_change_usd` / `added_change_lbp` is the claim IN
 * THE HAND-BACK CURRENCY (the currency of every `refundLegs` line — exactly
 * one of USD/LBP, ≤ $5 / 450,000 LBP), and `customerPayments` are the
 * customer's own IN lines (cash or wallet, never CUSTOMER_ACCOUNT). Flat in
 * `sessionItemRefundSchema`, an object (`refundAddedChangeSchema`) for the
 * positional `transactions:refund` channel — same pattern as kept change.
 * Optional, no `.default()` (offline replay). The repository checks the
 * claim (`resolveAddedChange`); Zod only shapes it.
 */
export const refundAddedChangeFields = {
  ...addedChangeFields,
  customerPayments: z.array(customerLegSchema).min(1).optional(),
};
export const refundAddedChangeSchema = z.object(refundAddedChangeFields);
export type RefundAddedChangeInput = z.input<typeof refundAddedChangeSchema>;
export type RefundAddedChange = z.output<typeof refundAddedChangeSchema>;

/**
 * The transaction types whose refund may keep change — the ONE list the
 * repository gate (`TransactionRepository._resolveRefundKeptChange`) and
 * the refund popup both read (rule 14). Kept profit lives in the REFUND
 * row's own profit stamp (−original profit + kept), so the generic refund
 * negates it with everything else.
 *
 * How the Profits page reaches the kept part (owner decision 2026-10-07:
 * on the REFUND's own day, every module): `ProfitRepository` reads it off
 * the refund's own markers (`refundKeptChangeAmount`) for every refund but
 * a debt repayment's, dates it by the refund row, and takes it off any sum
 * that dates the rest of the REFUND stamp by the original (a sale's
 * SALE + REFUND). The two groups below are historical labels (LIRA-272)
 * kept for the exported names:
 *   - {@link REFUND_KEPT_CHANGE_STAMP_NETTED_TYPES}: originals whose REFUND
 *     row the page sums next to the original. DEBT_REPAYMENT
 *     (`keptChangeSource`) already sums its whole stamp on the refund's
 *     own day, so its kept part is NOT read separately; SALE's is (taken
 *     off the sale's day, counted on the refund's day).
 *   - {@link REFUND_KEPT_CHANGE_MODULE_TYPES}: originals the page drops
 *     entirely once refunded; only the refund's kept part shows.
 * A new type here is picked up by the Profits page automatically, as long
 * as its refund writer stamps {@link REFUND_KEPT_CHANGE_META} (the generic
 * refund does).
 */
export const REFUND_KEPT_CHANGE_STAMP_NETTED_TYPES: readonly string[] = [
  "SALE",
  "DEBT_REPAYMENT",
];
/** @see REFUND_KEPT_CHANGE_TYPES — the modules whose refunded original the
 *  Profits page drops, and whose refund kept change it reads off
 *  {@link REFUND_KEPT_CHANGE_META}. */
export const REFUND_KEPT_CHANGE_MODULE_TYPES: readonly string[] = [
  "FINANCIAL_SERVICE",
  "RECHARGE",
  "CUSTOM_SERVICE",
  "MAINTENANCE",
  "LOTO",
];
export const REFUND_KEPT_CHANGE_TYPES: readonly string[] = [
  ...REFUND_KEPT_CHANGE_STAMP_NETTED_TYPES,
  ...REFUND_KEPT_CHANGE_MODULE_TYPES,
];
/**
 * LIRA-272 — the REFUND row's `metadata_json` keys holding the change that
 * refund kept, written ONLY by the refund itself
 * (`TransactionRepository._createRefundRow`). A dedicated name, never
 * `kept_change_usd/lbp`: a REFUND row starts from a copy of the original's
 * metadata, and several originals record their OWN sale-time kept change
 * under those names — reading them would surface the original's old kept
 * change as refund profit.
 */
export const REFUND_KEPT_CHANGE_META = {
  usd: "refund_kept_change_usd",
  lbp: "refund_kept_change_lbp",
} as const;
export type RefundKeptChangeInput = z.input<typeof refundKeptChangeSchema>;

/**
 * LIRA-413 (US4, FR-013) — the cashier adjusts a refund. ONE shape (rule 14)
 * every refund payload carries flat, under the same two names:
 *   - `refundDiscount {usd, lbp}`: hand back LESS — the shop keeps it as
 *     profit, booked on the REFUND row's own stamp (like refund kept change)
 *     and recorded under {@link REFUND_DISCOUNT_META};
 *   - `refundExtra {usd, lbp}`: hand back MORE — booked as a books-only
 *     "Refund extra" expense linked to `('transactions', refundId)`.
 * The money handed back (`refundLegs`, required with either side) is
 * due − discount or due + extra. Not both; not with kept/added change on the
 * same refund; each currency capped at `SHORTFALL_MAX` ($5 / 450,000 LBP).
 * Zod only shapes it (optional, no `.default()` — offline replay); the
 * repository checks it (`refundAdjust.ts`), the service checks the Settings
 * switches (`paymentAdjustmentRefusal`).
 */
export const refundAdjustAmountSchema = z.object({
  usd: z.number().nonnegative().finite().optional(),
  lbp: z.number().nonnegative().finite().optional(),
});
export const refundAdjustFields = {
  refundDiscount: refundAdjustAmountSchema.nullish(),
  refundExtra: refundAdjustAmountSchema.nullish(),
};
export const refundAdjustSchema = z.object(refundAdjustFields);
export type RefundAdjustInput = z.input<typeof refundAdjustSchema>;
/** LIRA-413 — the REFUND row's `metadata_json` keys holding the discount
 *  that refund kept as profit. Read with the kept-change keys by the
 *  Profits page (`refundKeptChangeAmount`), so it lands on the refund's day
 *  on every module. */
export const REFUND_DISCOUNT_META = {
  usd: "refund_discount_usd",
  lbp: "refund_discount_lbp",
} as const;
/** LIRA-413 — the expense category of a refund's Extra. */
export const REFUND_EXTRA_EXPENSE_CATEGORY = "Refund extra";

export type RefundUnitExtraInput = z.infer<typeof refundUnitExtraSchema>;
export type RefundUnitExtrasInput = z.infer<typeof refundUnitExtrasSchema>;

/**
 * LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §7) —
 * `TransactionRepository.refundSessionBasketItem`'s payload, shared by BOTH
 * transports (IPC body / REST body) — rule 14. `sessionId` is
 * `z.coerce.number()` because the REST route reads it off the URL
 * (`/session-basket/:sessionId/items/refund`, always a string there); the
 * IPC caller always sends a real number, and coercing a number is a no-op.
 * `refundLegs` reuses `refundLegSchema`/`refundLegsSchema` (LIRA-078) rather
 * than a second copy (rule 14) — same per-leg shape, same validation, same
 * repository-side amount check. `clientDay` reuses the one shared
 * client-day fragment (`clientDayInputSchema`, rule 27) — nothing in this
 * flow currently reads the clock, but a future caller can supply it without
 * a schema change. `saleItemId`/`quantity` are optional together: a SALE
 * member with `saleItemId` omitted refunds every remaining line in one
 * operation (owner answer Q2); `quantity` must be a positive integer when
 * present — the repository owns the "not more than what's left" check
 * (rule 14: one money-correctness predicate).
 */
export const sessionItemRefundSchema = z
  .object({
    sessionId: z.coerce.number().int().positive(),
    transactionId: z.number().int().positive(),
    saleItemId: z.number().int().positive().optional(),
    quantity: z.number().int().positive().optional(),
    refundLegs: refundLegsSchema.optional(),
    // 2026-09-26 owner decision (adversarial-review NEW API CONTRACT) — the
    // SAME "Returned phones" defective/warranty override `refundSaleItem`
    // accepts (`refundUnitExtrasSchema`, rule 14 — one schema, not a second
    // copy). A no-op for a non-SALE member; validated against THIS line's own
    // linked unit(s) by the repository (`validateRefundUnitExtras`), never here.
    unitExtras: refundUnitExtrasSchema.optional(),
    clientDay: clientDayInputSchema,
    // LIRA-236 (REFUND_EXCHANGE_RATE_PLAN.md §3/§4) — the cashier-typed
    // exchange rate: drives BOTH the account-first cross-currency step and
    // `refundLegs`' value-based validation. Omitted: the refunded member's
    // own booked rate, else the day's fallback.
    exchangeRate: refundExchangeRateSchema,
    // Owner decision 2026-10-07 — refund kept change: the cash handed back
    // (`refundLegs`) is short of the remainder by a small leftover the shop
    // keeps as profit. Zod only shapes it; the repository checks it
    // (`resolveKeptChange`, payer "payout": cap, currency, real shortfall).
    ...refundKeptChangeFields,
    // LIRA-342 — the customer gives money back during the refund.
    ...refundAddedChangeFields,
    // LIRA-413 — refund Discount / Extra.
    ...refundAdjustFields,
  })
  // Round-2 finding #10a (LOW) — `saleItemId` and `quantity` must be given
  // TOGETHER or BOTH omitted. Omitting BOTH is Q2 ("every remaining line, in
  // ONE operation" — owner answer). `quantity` given ALONE used to be
  // silently ignored by that same Q2 branch (it never reads `quantity` at
  // all when `saleItemId` is absent) — the caller asked to refund N units of
  // ONE line and the whole sale's remaining lines were refunded instead.
  // `saleItemId` given alone was already refused deep inside the repository
  // ("quantity is required..."); refusing it here too, at the schema, is the
  // SAME rule moved to the one shared boundary (rule 14).
  .refine((data) => (data.saleItemId == null) === (data.quantity == null), {
    message: "saleItemId and quantity must be given together, or both omitted",
    path: ["quantity"],
  });

export type SessionItemRefundInput = z.infer<typeof sessionItemRefundSchema>;

/**
 * LIRA-232 phase 2 — read-only preview query for
 * `TransactionService.getSessionItemRefundPreview`/`TransactionRepository
 * .getSessionItemRefundPreview`. Mirrors `saleRefundPreviewSchema`'s shape
 * (LIRA-231, `validators/sale.ts`) — a query, not a write, so every field
 * (including `sessionId`/`transactionId`, which the write schema above
 * treats differently) is `z.coerce.number()`: the REST route reads ALL of
 * them off query-string params (`?transactionId=&saleItemId=&quantity=`),
 * which arrive as strings; the IPC caller sends real numbers, and coercing
 * a number is a no-op. No `refundLegs`/`clientDay` — a preview computes the
 * default proportional legs itself and reads nothing time-dependent.
 */
export const sessionItemRefundPreviewSchema = z
  .object({
    sessionId: z.coerce.number().int().positive(),
    transactionId: z.coerce.number().int().positive(),
    saleItemId: z.coerce.number().int().positive().optional(),
    quantity: z.coerce.number().int().positive().optional(),
    // LIRA-236, contract item 3 — the preview also accepts a typed rate, so
    // the account reduction/remainder shown reflect it. Coordinator
    // follow-up (2026-09-28, rule 14 dedup) — `refundExchangeRateQuerySchema`
    // (validators/common.ts) is the ONE query-string variant of the shared
    // exchange-rate rule, instead of a second hand-written
    // `z.coerce.number().positive().finite()` copy that had silently
    // dropped the base schema's `.nullish()` null-handling.
    exchangeRate: refundExchangeRateQuerySchema,
  })
  // Round-2 finding #10a — same pairing rule as `sessionItemRefundSchema`
  // above (rule 14's spirit — one rule, both callers), so the preview never
  // silently answers a different question than the write it's previewing.
  .refine((data) => (data.saleItemId == null) === (data.quantity == null), {
    message: "saleItemId and quantity must be given together, or both omitted",
    path: ["quantity"],
  });

export type SessionItemRefundPreviewInput = z.infer<
  typeof sessionItemRefundPreviewSchema
>;

/**
 * Transactions page multi-select Type filter (TransactionRepository.getRecent
 * `typeFilters`). One (type, provider, service_type, has_item_key) tuple per
 * selected FILTER_GROUPS option; the repository OR's the tuples together as
 * one group, ANDed with every other filter (date range, search,
 * excludeTypes, …) — see the long comment on `TransactionFilters.typeFilters`.
 *
 * Shared by BOTH transports: IPC passes the array straight through
 * (structured-clone survives plain objects, so `electron.d.ts`/preload widen
 * to `Record<string, unknown>` and no validation is needed there beyond the
 * existing handler). REST can't — query strings are text — so the web
 * adapter (`backendApi.ts`) JSON-encodes the array into one `typeFilters`
 * query param, and this is what the route (`backend/src/api/transactions.ts`)
 * parses it back into. `type` is restricted to the real transaction-type
 * enum (values end up in `json_extract(...) = ?` placeholders either way, so
 * this isn't for SQL-injection safety — it's to fail loudly on a garbled
 * client payload rather than silently returning zero rows).
 */
const transactionTypeValues = Object.values(TRANSACTION_TYPES) as [
  TransactionType,
  ...TransactionType[],
];

export const transactionTypeFilterSchema = z.object({
  type: z.enum(transactionTypeValues).optional(),
  provider: z.string().min(1).optional(),
  service_type: z.string().min(1).optional(),
  has_item_key: z.boolean().optional(),
  /** LIRA-323 — a wallet option's drawer: the tuple ALSO matches rows of
   *  other types paid through this drawer (see constants/paidViaDrawer.ts and
   *  TransactionRepository.getRecent). Must stay in this schema — Zod strips
   *  unknown keys, so dropping it silently loses those rows on REST (rule 23). */
  paid_via_drawer: z.enum(PAID_VIA_DRAWERS).optional(),
  /** A Debts option: the tuple ALSO matches rows linked to a customer
   *  account (see constants/paidViaAccount.ts). Same rule-23 note as above. */
  paid_via_account: z.boolean().optional(),
  /** A Vouchers option (LIRA-339): the tuple ALSO matches rows paid with a
   *  gift card (see constants/paidViaVoucher.ts). Same rule-23 note. */
  paid_via_voucher: z.boolean().optional(),
});

/** Capped well above FILTER_GROUPS' real option count — a defensive bound,
 *  not a real-world limit. */
export const transactionTypeFiltersSchema = z
  .array(transactionTypeFilterSchema)
  .max(50);

export type TransactionTypeFilterInput = z.infer<
  typeof transactionTypeFilterSchema
>;
export type TransactionTypeFiltersInput = z.infer<
  typeof transactionTypeFiltersSchema
>;

// LIRA-297 (rule 21) — what a caller SENDS (`z.input`): the adapter payload types.
export type SessionItemRefundPayload = z.input<typeof sessionItemRefundSchema>;
export type SessionItemRefundPreviewPayload = z.input<
  typeof sessionItemRefundPreviewSchema
>;

/**
 * LIRA-306 T041 — `transactions:void` / `transactions:refund` take positional
 * IPC arguments; the recorded (named) payload is parsed with these, built
 * from the SAME component schemas both transports already validate each
 * argument with (rule 14). `null` is "not given", as in the IPC handler.
 */
export const transactionVoidSchema = z.object({
  transactionId: z.number().int().positive(),
});
export type TransactionVoidInput = z.input<typeof transactionVoidSchema>;

export const transactionRefundSchema = z.object({
  transactionId: z.number().int().positive(),
  refundLegs: refundLegsSchema.nullish(),
  refundUnitExtras: refundUnitExtrasSchema.nullish(),
  exchangeRate: refundExchangeRateSchema,
  keptChange: refundKeptChangeSchema.nullish(),
  // LIRA-342 — the customer gives money back during the refund.
  addedChange: refundAddedChangeSchema.nullish(),
  // LIRA-413 — refund Discount / Extra (7th / 8th positional on IPC).
  ...refundAdjustFields,
});
export type TransactionRefundInput = z.input<typeof transactionRefundSchema>;
