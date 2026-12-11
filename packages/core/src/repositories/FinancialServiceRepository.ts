/**
 * Financial Service Repository
 *
 * Handles all financial_services table operations (OMT, WHISH, BOB, etc.).
 * Uses BaseRepository for common functionality.
 */
import { transferSendLine } from "../utils/clientDebtDetails.js";
import {
  isLineChargeProvider,
  LINE_CHARGE_PROVIDER_ERROR,
} from "../constants/lineChargeProviders.js";
import { BaseRepository } from "./BaseRepository.js";
import {
  OMT_RECEIVE_NO_FEE_MESSAGE,
  NO_EXTRA_ON_PAYOUT_MESSAGE,
  CUSTOMER_PAYMENTS_ONLY_ON_APP_RECEIVE_MESSAGE,
  CUSTOMER_PAYMENTS_WITH_FEE_PAYMENTS_MESSAGE,
  CUSTOMER_PAYMENTS_PARTNER_MESSAGE,
  CUSTOMER_PAYMENTS_SESSION_MESSAGE,
  CUSTOMER_PAYMENTS_REQUIRED_MESSAGE,
  CUSTOMER_PAYMENTS_FEE_MODE_MESSAGE,
  CUSTOMER_PAYMENTS_PROVIDERS,
  CUSTOMER_PAYMENTS_ADDED_CHANGE_PROVIDERS,
  hasCustomerPayments,
  customerPaymentsPartnerAllowed,
} from "../validators/financial.js";
import {
  EXTRA_ABOVE_TOTAL_MESSAGE,
  EXTRA_ON_SESSION_ITEM_MESSAGE,
  NO_EXTRA_FOR_PARTNER_MESSAGE,
  ROUNDING_GIVEN_NOT_ALLOWED_MESSAGE,
  hasRoundingGiven,
  PAYOUT_ADJUSTMENT_NOT_ALLOWED_MESSAGE,
  payoutAdjustmentClaim,
  payoutAdjustmentMeta,
  ADDED_CHANGE_ACCOUNT_MESSAGE,
  ADDED_CHANGE_NOT_ALLOWED_MESSAGE,
  hasAddedChange,
} from "../validators/common.js";
import {
  atSettlementCommission,
  embeddedCommission,
  hasCommissionModelColumn,
  hasSettlementAllocationsTable,
} from "./ProfitRepository.js";
import {
  derivePaidByLabel,
  paymentMethodToDrawerName,
  isDrawerAffectingMethod,
  isNonCashDrawerMethod,
  lumpFlagWhenNoLegs,
  MIXED_PAYOUT_METHOD,
  partitionLegs,
  payoutMethodOf,
  resolveServiceCashDrawer,
  type ServiceCashDrawerContext,
  type BaseSystem,
} from "../utils/payments.js";
import { getServiceProviderRepository } from "./ServiceProviderRepository.js";
import { getSupplierRepository } from "./SupplierRepository.js";
import {
  getPartnerRepository,
  type CreateLedgerEntryData,
} from "./PartnerRepository.js";
import {
  CREDIT_RETURN_LEG_METHOD,
  getTransactionRepository,
} from "./TransactionRepository.js";
import type { SplitCheckoutItem } from "../utils/splitCheckoutItems.js";
import { resolveBackTimedDrawerMovement } from "./checkpointResolution.js";
import { getVoucherRepository } from "./VoucherRepository.js";
import { getMobileServiceItemRepository } from "./MobileServiceItemRepository.js";
import {
  getCarrierLineRepository,
  carrierDrawerName,
  type CarrierKey,
} from "./CarrierLineRepository.js";
import { getCarrierLineService } from "../services/CarrierLineService.js";
import {
  // LIRA-153 — Only-Days credit returns are resolved ONCE, up front, because
  // both the profit stamp and the drawer leg need the same number.
  // `maxReturnableCredits`/`isTelecomSplitComplete` are no longer called here:
  // `resolveTelecomCreditReturns` owns that decision now.
  resolveTelecomCreditReturns,
  telecomCreditReturnValueLbp,
  TELECOM_CREDIT_COST_RATE_LBP,
} from "../utils/telecomCredit.js";
import {
  reconcileLegs,
  expectedTotalIn,
  applyDrawerDelta,
  insertPaymentRow,
  bookClientDebtCharge,
  syncTypedNote,
  bookCustomerLegs,
  writeCustomerLegs,
  assertPartnerIdRequired,
  assertNoCounterPayment,
  assertNoCustomerAccountLeg,
  postPayoutLegs,
  resolveStampedExchangeRate,
  type KeptChange,
  type ReconciliationLeg,
} from "./moneyPosting.js";
import { resolveKeptChange } from "./keptChange.js";
import { resolveRoundingGiven, type RoundingGiven } from "./roundingGiven.js";
import { resolveAddedChange, type AddedChange } from "./addedChange.js";
import { bookPayoutRoundingExpense } from "./changeRoundingExpense.js";
import { bookDiscountGivenExpense } from "./discountGivenExpense.js";
import {
  DISCOUNT_ABOVE_TOTAL_MESSAGE,
  financialDiscountRefusal,
} from "../validators/discount.js";
import { bookForgivenShortfallSibling } from "./forgivenShortfall.js";
import {
  buildFinancialServiceSummary,
  financialServicePrimaryParty,
  providerDisplayLabel,
} from "../utils/financialServiceSummary.js";
import { catalogItemLabelFromKey } from "../utils/catalogSale.js";
import {
  walletReceiveAmounts,
  walletSendAmounts,
} from "../utils/walletReceivePayout.js";
import { getDebtService } from "../services/DebtService.js";
import { getUsdLbpSellRate } from "../utils/exchangeRate.js";
import { TRANSACTION_TYPES } from "../constants/transactionTypes.js";
import {
  isWalletProvider,
  WALLET_PROVIDERS_SQL_LIST,
} from "../constants/walletProviders.js";
import { getCurrentTenantId } from "../db/tenantContext.js";
import { localDayExpr, localDayRangeFilter } from "./reportingTimeFragments.js";
import type { SupplierDayRangeInput } from "../validators/supplier.js";
import { requestNow } from "../utils/requestNow.js";
import { withTypedNote } from "../utils/typedNote.js";
import { requestNowIso } from "../utils/requestNowIso.js";
import { BusinessRuleError } from "../utils/errors.js";
// LIRA-237 wave 2 — see reportingTimeFragments.ts's own doc comment: a leaf
// module (no other repository import), so importing it directly here never
// risks a require cycle.
import { isToday, isThisMonth } from "./reportingTimeFragments.js";
import {
  calculateCommission,
  lookupOmtFee,
  type OmtServiceType,
} from "../utils/omtFees.js";
import { lookupWhishFee } from "../utils/whishFees.js";
import { financialLogger } from "../utils/logger.js";
import { buildPaymentSnapshot } from "../utils/paymentSnapshot.js";
import {
  TRANSACTION_DETAILS_VERSION,
  type OmtWhishTransferDetails,
  type TransactionDetails,
} from "../validators/transactionDetails.js";

/**
 * The FOR-partner ledger transaction types, narrowed from
 * `CreateLedgerEntryData["transaction_type"]` (which also carries legacy/
 * settlement members and `undefined`). Used to type the FOR-partner
 * dispatch's ledger-type locals so they type-check against
 * `PartnerRepository.addLedgerEntry` without widening to plain `string`.
 */
type ForPartnerLedgerType = NonNullable<
  CreateLedgerEntryData["transaction_type"]
>;

/**
 * LIRA-126 — exhaustive `provider` → THROUGH_% ledger-key mapping (rule 14:
 * ONE definition, reused everywhere `THROUGH_${key}_${serviceType}` is
 * composed). Every provider this repository actually books a THROUGH-mode
 * ledger row for MUST have an entry here — anything else throws rather than
 * silently defaulting. The old two-armed ternary
 * (`provider === "OMT" || "OMT_APP" ? "OMT" : "WHISH"`) defaulted EVERY
 * other provider (BINANCE, iPick, Katsh, BOB, OTHER) to "WHISH", so a
 * THROUGH-partner BINANCE/iPick/Katsh row was mislabeled
 * `THROUGH_WHISH_SEND`/`THROUGH_WHISH_RECEIVE` in `partner_ledger.
 * transaction_type` — no cash was misrouted (drawers are correct), only the
 * reporting label `PartnerRepository.getBalanceBreakdown` buckets by.
 * `BOB`/`OTHER` are deliberately NOT in this map: no shipped caller ever
 * attaches a partner to those providers (grep-verified), and there is no
 * `THROUGH_BOB_%`/`THROUGH_OTHER_%` member in
 * `CreateLedgerEntryData["transaction_type"]` for a mapped value to satisfy
 * — better to throw loudly than invent an unproven mapping.
 */
/**
 * D1 cutover (OWNER_NOTES_2026-09-21.md §2b, migration v180
 * `financial_services_receive_fee_model`) — a per-row marker distinct from
 * `commission_model` (which governs WHEN the shop's own commission is
 * realized). This one governs WHOSE fee a RECEIVE's `omt_fee`/`whish_fee`
 * is modeled as, and therefore whether it nets against the drawer/payable at
 * all:
 *
 *   LEGACY  (0, the default on every pre-existing row) — the RECEIVING
 *     customer is assumed to have paid the fee at the shop's counter, so it
 *     nets out of both the customer's payout AND what the shop owes the
 *     provider (`−(x − f)`). This was a genuine model bug for OMT: the fee
 *     is not always the receiving customer's to pay, and the two errors
 *     (drawer overstated by f, provider debt understated by f) cancel on
 *     paper, which is why nothing caught it (see FinancialServiceRepository
 *     .grossOwedDeltaSqlJsParity.test.ts's D3-cutover describe block for the
 *     sibling precedent this mirrors).
 *
 *   CUTOVER (1, born on every NEW OMT/WHISH system RECEIVE row) — the
 *     provider is owed the FULL principal, undiminished by any fee:
 *       - OMT:   never takes a fee from the customer at all. `omt_fee` is
 *         still stored and still drives the commission calculation
 *         (`calculatedCommission`) — shown, never collected, never netted.
 *       - WHISH: a fee, if the operator charges one, is the SHOP's own
 *         profit (stamped on `profit_usd`/`profit_lbp` immediately — see the
 *         `whishReceiveFeeProfit` term below), never a deduction from what
 *         Whish owes.
 *
 * Cutover only, no restatement (LIRA-095 D3 precedent, `OWNER_NOTES_2026-09-
 * 21.md` §2b): a row must be READ with the formula that WROTE it — see
 * `SUPPLIER_OWED_EXPR`'s own doc comment for the three-tier CASE this
 * produces (cutover / phase-2-only-net-formula / pre-phase-2 legacy).
 */
const RECEIVE_FEE_MODEL_LEGACY = 0;
const RECEIVE_FEE_MODEL_CUTOVER = 1;

const THROUGH_PROVIDER_LEDGER_KEY: Readonly<Record<string, string>> = {
  OMT: "OMT",
  // LIRA-258: app wallets keep their own THROUGH_*_APP_* keys (mirrors FOR's
  // FOR_OMT_APP_SEND…) instead of collapsing into the system OMT/WHISH keys.
  OMT_APP: "OMT_APP",
  WHISH: "WHISH",
  WHISH_APP: "WHISH_APP",
  BINANCE: "BINANCE",
  iPick: "IPICK",
  Katsh: "KATSH",
};

export interface FinancialServiceEntity {
  id: number;
  provider:
    | "OMT"
    | "WHISH"
    | "BOB"
    | "OTHER"
    | "iPick"
    | "Katsh"
    | "WHISH_APP"
    | "OMT_APP"
    | "BINANCE";
  service_type: "SEND" | "RECEIVE";
  amount: number;
  currency: string;
  commission: number;
  cost: number;
  price: number;
  paid_by: string | null;
  /** Amount the customer actually paid (in `paid_currency`). Null when payment legs span multiple currencies. */
  paid_amount: number | null;
  /** Currency of `paid_amount`. May differ from `currency` (the service-denominated currency). */
  paid_currency: string | null;
  client_id: number | null;
  client_name: string | null;
  reference_number: string | null;
  phone_number: string | null;
  sender_name: string | null;
  sender_phone: string | null;
  receiver_name: string | null;
  receiver_phone: string | null;
  sender_client_id: number | null;
  receiver_client_id: number | null;
  omt_service_type: string | null;
  omt_fee: number | null;
  whish_fee: number | null;
  profit_rate: number | null;
  pay_fee: number | null;
  item_key: string | null;
  note: string | null;
  /** 1 = commission already realized (SEND or zero-commission RECEIVE); 0 = pending settlement */
  is_settled: number;
  settled_at: string | null;
  settlement_id: number | null;
  /** Surcharge collected from customer for paying via non-cash method (immediately realized profit) */
  payment_method_fee: number;
  /** Rate used to calculate payment_method_fee (e.g. 0.01 = 1%) */
  payment_method_fee_rate: number | null;
  created_at: string;
  created_by: number | null;
  edited_by: string | null;
  edited_at: string | null;
  partner_id: number | null;
  partner_mode: "THROUGH" | "FOR" | null;
  /**
   * Computed (SUPPLIER_OWED_EXPR / grossOwedDelta, Primary Cash Drawer plan
   * §8.3): what this row adds to the supplier payable — 0 for wallet-provider
   * transfers, sale cost for a LEGACY cost-flow row (`supplier_debt_booked =
   * 1`) and 0 for a post-C5 one (LIRA-122 — `supplier_debt_booked = 0`, the
   * default since migration v115: the debt already lives in the TOP_UP entry
   * booked at top-up time, so a per-sale row owes nothing on its own),
   * `+(amount + fee)` for OMT/WHISH SEND, `−(amount − fee)` for OMT/WHISH
   * RECEIVE (a signed negative — reduces what the shop owes; the shop's
   * commission is no longer netted in here as of Phase 2, D1 — it settles
   * separately), bare amount otherwise.
   */
  supplier_owed: number;
  /**
   * COMMISSION_AT_SETTLEMENT_PLAN.md D3 — the per-row cutover flag (0 =
   * EMBEDDED legacy, 1 = AT_SETTLEMENT). Exposed on read so the Settlement
   * UI (Suppliers page) can group a selected batch by model client-side and
   * warn/disable BEFORE hitting `_resolveSettlementBatchModel`'s hard-reject
   * (D4) — the same real column `settleTransactions` itself branches on,
   * never re-derived from provider/commission (that was the marker collapse
   * D2 was written to retire).
   */
  commission_model: number;
  /** D1 cutover (`RECEIVE_FEE_MODEL_LEGACY`/`RECEIVE_FEE_MODEL_CUTOVER`, see
   *  that constant's doc comment) — per-row marker for whose fee a RECEIVE's
   *  `omt_fee`/`whish_fee` is modeled as, distinct from `commission_model`.
   *  Only meaningful for OMT/WHISH RECEIVE rows; 0 (LEGACY) on every other
   *  row, including all pre-cutover history. */
  receive_fee_model: number;
  /** LIRA-131: set by `TransactionRepository._markSourceRefunded` when the
   *  unified transaction sourced from this row is voided/refunded —
   *  `financial_services` is in its supported-tables whitelist. Already
   *  consumed internally by `NOT_REFUNDED_SQL` (the pending-settlement
   *  gates below), but never projected on the plain read paths
   *  (getHistory/getAllByProvider), so the OMT/Whish Services page's
   *  inline history table and the shared recharge/HistoryModal.tsx
   *  (iPick/Katsh/Whish App/Crypto) never received it. */
  is_refunded: number;
  refunded_at: string | null;
  /** Display-only LEFT JOIN enrichment (getAllByProvider, and getHistory
   *  since LIRA-384 — `_settledCommissionJoin`) — this row's per-currency
   *  share of the commission entered at settlement time
   *  (`settlement_commission_allocations`): the figure Profits counts for a
   *  settled row, which replaces the booking-time estimate on OMT/Whish
   *  History. NULL when there is no allocation for the row's current
   *  settlement (row not settled, or settled before the allocations table
   *  existed) or on a pre-v150 schema. */
  settled_commission_usd?: number | null;
  /** @see settled_commission_usd */
  settled_commission_lbp?: number | null;
}

export interface UnsettledSummary {
  provider: string;
  count: number;
  pending_commission_usd: number;
  pending_commission_lbp: number;
  awaiting_settlement_count: number;
  total_owed_usd: number;
  total_owed_lbp: number;
  bill_count: number;
}

/**
 * LIRA-090 §6 bug 2 (walk-in aggregated payload) groundwork — one entry per
 * Only-Days catalog line. See `CreateFinancialServiceData.telecomCreditReturns`
 * for the full contract this array participates in.
 */
export interface TelecomCreditReturnLine {
  /** 'alfa' | 'mtc' (case-insensitive) — which drawer/carrier this line's
   *  return belongs to. Falls back to the resolved item's own `category`
   *  when omitted and `mobileServiceItemId` is present. */
  itemCategory?: string;
  /** The catalog item (`mobile_service_items.id`) this line is selling. */
  mobileServiceItemId?: number;
  /** Operator override for this line; omit to use the computed default
   *  (`maxReturnableCredits(item.credits)`) whenever the item's split is
   *  complete. */
  returnedCreditsUsd?: number;
}

export interface CreateFinancialServiceData {
  provider:
    | "OMT"
    | "WHISH"
    | "BOB"
    | "OTHER"
    | "iPick"
    | "Katsh"
    | "WHISH_APP"
    | "OMT_APP"
    | "BINANCE";
  serviceType: "SEND" | "RECEIVE" | "BILL";
  amount: number;
  currency?: string;
  commission: number;
  cost?: number;
  price?: number;
  paidByMethod?: string;
  /** Multi-payment support: when provided, overrides paidByMethod */
  payments?: Array<{
    method: string;
    currencyCode: string;
    amount: number;
    /** Set when method === 'GIFT_CARD' — the voucher code being redeemed. */
    voucherCode?: string;
    /** IN (customer pays, default) or OUT (shop returns change to customer). */
    direction?: "IN" | "OUT";
  }>;
  /**
   * BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §1.2/§1.4, Phase A — fee-on-top
   * RECEIVE ONLY (owner decision #1, 2026-08-06): the customer's provider fee
   * `f` (`resolvedProviderFee`) collected via operator-chosen legs — split
   * allowed, any real tender method including CUSTOMER_ACCOUNT (charges
   * `debt_ledger` 'Service Debt', requires a resolved client). No
   * `direction` (always customer-paid IN, never change) and no
   * `voucherCode` (GIFT_CARD redemption isn't wired for fee collection).
   * Σ(feePayments) MUST equal `f` — enforced by a SECOND `reconcileLegs`
   * hard-reject (same ±$0.05 epsilon as the payout reconcile); a mismatch
   * throws before any row is written.
   *
   * BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §6bis (adversarial review, findings
   * 1/2/4/5): the REPOSITORY — not the validator schema — is the
   * authoritative enforcement layer for this field. `createTransaction`
   * hard-rejects a non-empty `feePayments` unless ALL of: `serviceType ===
   * "RECEIVE"`, `includingFees !== true`, the resolved provider fee is
   * `> 0`, no `partnerId` (covers both FOR and THROUGH partner modes), and
   * not `deferPayment` — checked once, right after the fee resolves and
   * before the FOR-partner early-return dispatch, so every branch hits it.
   * The core validator (`validators/financial.ts`) and the electron-app
   * schema duplicate both ALSO refine against partner/zero-fee combinations
   * as a second layer, but neither is a substitute for this guard: internal
   * callers (and, before this fix, the FOR-partner/THROUGH-partner/
   * deferPayment/zero-fee combinations) can reach `createTransaction`
   * without ever going through Zod, and silently dropping the legs there —
   * success returned, no booking, no reconcile — is exactly the bug class
   * this guard closes. Omitted with `f > 0` falls back to the legacy single
   * implicit leg on the collapsed cashout method (`feeMethod`) — the real
   * tender method is stored (owner decision #9: the `"FEE"` method literal
   * is retired for new rows), the note `"<provider> RECEIVE fee
   * (customer-paid)"` is the discriminator.
   *
   * BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase D (owner decision Q7,
   * 2026-08-06: "yes, it happens — the customer can pay the fee separately
   * in different payment methods"): extended to the app-wallet OMT_APP/
   * WHISH_APP RECEIVE branch (mode C — "customer pays separately"), same
   * contract, one difference — the fee source for the presence guard is
   * `data.omtFee`/`data.whishFee` (not `resolvedProviderFee`, which only
   * resolves for the SYSTEM providers "OMT"/"WHISH"). When present on an app
   * wallet, `payoutAmount = cryptoAmount` (no fee netted out of the payout —
   * modes A/B still net it via the wallet spread; mode C never does) and the
   * legs are booked by the SAME shared `bookFeeCollectionLegs` helper the
   * system branch uses (rule 14). §10.2: BINANCE reaches the same mode C —
   * its fee source for the presence guard is `Math.abs(calculatedCommission)`
   * (it has no `omtFee`/`whishFee` field of its own); the cash side is
   * always denominated in USD (`cashCurrency`), never the crypto
   * `currency`/USDT.
   */
  feePayments?: Array<{
    method: string;
    currencyCode: string;
    amount: number;
  }>;
  /**
   * LIRA-321 — every line of the "Customer pays" section on a walk-in
   * WHISH_APP / OMT_APP / BINANCE RECEIVE (transfer and fee lines alike).
   * When present, it replaces the single provider inflow row and
   * `bookFeeCollectionLegs`: the lines are booked by `bookCustomerLegs`
   * against the transfer (+ the fee when `feeCollectedSeparately`). A line
   * paid into the provider's own wallet is stored with method = the
   * provider code (WHISH_APP / OMT_APP / BINANCE). On BINANCE the Binance
   * line is in USDT and the other lines in USD/LBP. Never with
   * `feePayments`, a partner, a session item, or a cost/price checkout.
   */
  customerPayments?: Array<{
    method: string;
    currencyCode: string;
    amount: number;
  }>;
  /** LIRA-321 — forgiven part of the customer's lines, in the cash
   *  currency (Binance: USD); capped by `isWithinShortfallMax`, booked as a
   *  WAIVED_SHORTFALL sibling (`bookForgivenShortfallSibling`, FR-012) —
   *  never taken off this row's profit stamp. */
  customer_waived_amount?: number;
  /** LIRA-365 — the discount given on a walk-in OMT/Whish system SEND, in
   *  the send's currency. Lowers what the legs must cover; never the fee,
   *  the commission or what is owed to the provider. Booked as a books-only
   *  "Discount given" expense (`bookDiscountGivenExpense`). */
  discount_amount?: number;
  /** LIRA-321 — with `customerPayments`: the fee is paid over the counter
   *  (one of the lines) and the payout is the full amount (mode C). */
  feeCollectedSeparately?: boolean;
  clientId?: number;
  clientName?: string;
  referenceNumber?: string;
  phoneNumber?: string;
  /** The Services page's "Save as client" choice: `false` = never create a
   *  client from the name + phone (an existing one is still linked by
   *  phone). Absent = auto-create, as before. */
  saveAsClient?: boolean;
  senderName?: string;
  senderPhone?: string;
  receiverName?: string;
  receiverPhone?: string;
  senderClientId?: number;
  receiverClientId?: number;
  omtServiceType?: string;
  omtFee?: number;
  /** WHISH fee (user-entered or auto-looked-up from WHISH_FEE_TIERS) */
  whishFee?: number;
  profitRate?: number;
  payFee?: boolean;
  itemKey?: string;
  itemCategory?: string;
  note?: string;
  /** LIRA-366: the note the cashier typed (`note` keeps generated labels). */
  typedNote?: string;
  /** For SEND transactions: whether the entered amount already includes the fee.
   *  - true  → sentAmount = amount (already deducted by frontend), System drawer gets amount + fee
   *  - false → fee is on top, System drawer gets amount + fee
   */
  includingFees?: boolean;
  /**
   * Surcharge collected from the customer for paying via a non-cash payment method
   * (e.g. WHISH Wallet, OMT Wallet, Binance). This is the shop's immediately realized profit.
   * Only applies to SEND transactions where paidByMethod is non-cash.
   * Default: 0 (no surcharge for cash payments).
   */
  paymentMethodFee?: number;
  /**
   * Rate used to calculate paymentMethodFee (e.g. 0.01 = 1%).
   * Stored for audit/reporting purposes.
   */
  paymentMethodFeeRate?: number;
  /**
   * Returned credits in USD when an iPick/Katsh telecom voucher is sold as
   * "only days" (LIRA-090 spec §5.1, §6.1 — the identical checkbox used to
   * book NOTHING on the iPick tab; both reseller apps sell the same
   * alfa/mtc catalog now). The credits are topped-up to the Alfa or MTC
   * drawer (based on `itemCategory`) minus SMS sending costs (0.16 USD per
   * SMS, max 3 USD per SMS in 0.5 USD increments — `maxReturnableCredits`).
   *
   * When explicitly supplied (including `0`), this is an OPERATOR OVERRIDE
   * and always wins — the real SMS transfer sometimes differs from the
   * computed max (spec §2.2). When OMITTED and `mobileServiceItemId`
   * resolves to a catalog item whose Only-Days split is complete
   * (`isTelecomSplitComplete`), the repository computes the default itself
   * via `maxReturnableCredits(item.credits)` — the caller no longer has to.
   * Omitted with no resolvable split-complete item (every caller before
   * this ticket, and every split-incomplete item after it) books nothing —
   * byte-identical to pre-ticket behavior (spec §9, no regression).
   */
  returnedCreditsUsd?: number;
  /**
   * LIRA-090 §2/§5.1: the catalog item (`mobile_service_items.id`) this
   * cost/price line is selling. Drives the computed `returnedCreditsUsd`
   * default above (see that field's doc) AND the primary-carrier-line
   * movement (spec §5.1/§8) — both read the SAME resolved item, once
   * (rule 14). Presence of this field is itself the "this line is an
   * Only-Days telecom sale" signal; a normal (non-only-days) catalog sale
   * never needs to send it.
   */
  mobileServiceItemId?: number;
  /**
   * LIRA-090 §6 bug 2 groundwork: a walk-in checkout that bundles several
   * Only-Days catalog lines into ONE `financial_services` row (the
   * aggregated cart total: `amount: discountedTotal`, `cost:
   * aggregatedCost`) cannot represent a PER-LINE returned-credit amount via
   * the single `returnedCreditsUsd`/`itemCategory`/`mobileServiceItemId`
   * fields above — there is only one of each per transaction. When THIS
   * array is present (one entry per Only-Days line in the cart), every
   * entry is booked and the single-scalar fields above are ignored for the
   * credit-return leg (they may still carry whatever the aggregate flow
   * happens to set). Absent (every caller today — the session-cart path
   * submits one `createFinancialService` call PER line already, so it never
   * needs this), the single-scalar fields apply unchanged. See
   * `FinancialServiceRepository.processTelecomCreditReturn`'s doc for the
   * exact fallback contract.
   */
  telecomCreditReturns?: TelecomCreditReturnLine[];
  /** T3 keep-change (KC-4): kept change per currency → profit stamp. */
  kept_change_usd?: number;
  kept_change_lbp?: number;
  /** LIRA-334 — payout round-up claim (a RECEIVE handed out MORE than
   *  owed), in the payout currency. Verified by `resolveRoundingGiven` in
   *  the CASH / wallet cashout branch and booked as a "Change rounding"
   *  expense; refused everywhere else. */
  rounding_given_usd?: number;
  rounding_given_lbp?: number;
  /** LIRA-413 US3 — `rounding_given_*` / `kept_change_*` are the fee-view
   *  line's Discount / Extra: the round-up is booked as "Discount given"
   *  and both obey the shop switches (FinancialService). OMT/Whish system
   *  RECEIVE only; refused with no claim, on a wallet receive or a SEND. */
  payout_adjustment?: true;
  /** LIRA-336 — change the customer adds on a RECEIVE payout (their lines
   *  in `customerPayments`, or in `feePayments` on a Whish receive with the
   *  fee paid on top), in the payout currency. Verified by
   *  `resolveAddedChange` in the CASH / wallet cashout branch; raises the
   *  payout target, no expense, no profit; refused everywhere else. */
  added_change_usd?: number;
  added_change_lbp?: number;
  /**
   * LIRA-319 — the extra the cashier added on top of what the customer owes
   * (a SEND / BILL / catalog checkout, never a RECEIVE payout). In the
   * checkout currency only. Raises what the legs must cover and the row's
   * `amount_*`; never the fee, commission, profit stamp or supplier/partner
   * ledgers. `checkoutTotal` stays pre-extra. Refused on a for-partner
   * transaction and on a deferred (session-basket / cart-sibling) unit.
   */
  extra_usd?: number;
  extra_lbp?: number;
  transaction_time?: string;
  /**
   * Cashout method for RECEIVE transactions: how the shop pays the customer.
   * - 'CASH' (default): debit General drawer (current behavior)
   * - 'CUSTOMER_ACCOUNT': don't debit drawer, create credit in debt_ledger
   */
  cashoutMethod?: "CASH" | "CUSTOMER_ACCOUNT" | "OMT" | "WHISH" | "BINANCE";
  /**
   * USD→LBP rate-of-record for this transaction. When omitted, the repository
   * stamps the current configured sell rate (Money IN). Provide it to capture an
   * operator-edited rate from the payment UI.
   */
  exchangeRate?: number;
  /**
   * Payment-Legs Integrity plan: the USD→LBP rate MultiPaymentInput actually
   * converted the customer's TENDER at (e.g. the buy rate for a form that
   * passes `exchangeRate={buyRate}` to its PaymentSheet, per the owner's
   * 2026-07-06 MPI-buy-rate decision) — this can differ from `exchangeRate`
   * above, which is the transaction's stamped rate-of-record (sell-side for
   * money-in flows). When present, leg reconciliation (`reconcileLegs`)
   * converts at THIS rate instead of `exchangeRate` — the till's own change
   * math must be compared at the SAME rate it used, or a legitimate
   * buy/sell-spread checkout false-rejects (lira-095). Falls back to
   * `exchangeRate` (then a live sell-rate lookup) when omitted — every
   * existing caller that doesn't send it is unaffected.
   *
   * Owner decision (2026-08-08, repro: buy 89,000 vs. sell 90,000): ALSO used
   * to stamp `transactions.exchange_rate` — via `resolveStampedExchangeRate`
   * (moneyPosting.ts), which stamps this value EXACTLY as typed (falling
   * back to the server rate only when absent — LIRA-240, 2026-09-28, retired
   * the old ±15%-band fallback). This does NOT change what `reconcileLegs`/
   * `postPayoutLegs` reconcile against — they keep anchoring at the server
   * rate (`exchangeRate`), unchanged.
   */
  tender_exchange_rate?: number;
  /** Partner ID: when set, this transaction involves a partner */
  partnerId?: number;
  /** Partner Mode: specifies if we use their system ('THROUGH') or they use our system ('FOR') */
  partnerMode?: "THROUGH" | "FOR";
  /**
   * Session-basket deferred payment mode (LIRA basket payment).
   * When true, the customer-cash side of this transaction is owned by the
   * customer-session basket recorder, NOT this transaction:
   *  - Cost/price flow: KEEP the cost outflow (provider drawer −cost) + crypto
   *    USDT leg; SKIP the price/cash inflow legs and any CUSTOMER_ACCOUNT debt.
   *  - OMT/WHISH SEND: KEEP the reserve transfer (General −totalCollected /
   *    *_System +totalCollected); SKIP the customer cash-in leg, pmFee handling,
   *    change, and debt. (The basket supplies the customer cash separately.)
   *  - OMT/WHISH/BINANCE RECEIVE (cashout): SKIP the customer cash-OUT payout
   *    leg (the basket handles the net OUT); KEEP the provider/system/crypto side.
   * Internal legs, the unified transaction, profit and exchange_rate are always
   * created. Non-session callers leave this falsy → behavior is unchanged.
   */
  deferPayment?: boolean;
  /**
   * Payment-Legs Integrity plan (Wave 8, owner decision 2026-07-18): the
   * bills/catalog cart flow (KatshForm / FinancialForm) submits ONE
   * legs-carrying CARRIER transaction per checkout — every sibling unit in
   * the same cart submits `deferPayment: true` and carries no legs (see
   * docs/plans/done_plans/CARRIER_LEGS_VOID_ASYMMETRY.md). The carrier's own
   * `price` is only ONE unit's share of the cart, so reconciling legs
   * against `price` alone would hard-reject every legitimate multi-unit
   * checkout. `checkoutTotal` is the FULL amount the customer owes for the
   * entire checkout, split by the currencies the cart was denominated in.
   * When present alongside `payments`, the cost/price flow reconciles legs
   * against THIS instead of `price` (S2's hard-reject invariant, applied to
   * the right total). Omitted → unchecked legacy behavior (single-unit
   * checkouts, scripted callers) — same no-op-on-absence contract as every
   * other `reconcileLegs` call site.
   */
  checkoutTotal?: { usd: number; lbp: number };
  /**
   * Authenticated user id stamped on the unified transaction, payment, and
   * debt_ledger rows this transaction writes (all three carry a
   * `FOREIGN KEY … REFERENCES users(id)` enforced at runtime). Callers MUST
   * pass the acting user; when absent the repository resolves a real user id
   * so the FK never fails on a DB whose admin isn't id 1.
   */
  userId?: number;
  /**
   * CARRIER_LEGS_VOID_ASYMMETRY.md (design B+): identifies which multi-unit
   * split checkout this unit belongs to. The frontend (KatshForm bills /
   * FinancialForm catalog units) generates ONE uuid per checkout and sends
   * it with EVERY unit — carrier and siblings alike — so the void path can
   * find and guard the whole group (TransactionRepository._getSplitGroup /
   * voidCheckoutGroup). Omitted on single-unit checkouts (no metadata
   * noise). Snake_case to match the metadata_json key it's stored under
   * (same convention as kept_change_usd/lbp above).
   */
  split_group?: string;
  /**
   * Whether THIS unit carries the checkout's payment legs ('carrier') or
   * deferred them to the carrier ('sibling', i.e. `deferPayment: true`).
   * Only meaningful alongside split_group.
   */
  split_role?: "carrier" | "sibling";
  /** Total unit count in the checkout this split_group belongs to (≥ 2). */
  split_units?: number;
  // ── LIRA-329: informational only — kept on the transaction's details;
  // no money step reads them (validators/financial.ts documents each). ──
  catalogItems?: Array<{
    key?: string;
    category?: string;
    label?: string;
    quantity: number;
    unitPrice?: number;
    onlyDays?: boolean;
    returnedCreditsUsd?: number;
  }>;
  typedDiscount?: { amount: number; currency: string };
  feePaidBy?: "SENDER" | "DEDUCTED" | "SEPARATELY";
  /** Session id when booked by a customer-session checkout. Server-injected
   *  by `SessionCheckoutService` (like `deferPayment`), never on the wire. */
  paid_in_session?: number;
}

// =============================================================================
// LIRA-329 — OMT / Whish system transfer details (Services page)
// =============================================================================

/**
 * True for the Services-page OMT/Whish SYSTEM transfer — the only
 * financial-service shape delivered in LIRA-329 phase 3. Wallet apps
 * (OMT_APP/WHISH_APP), Binance, Katsh/iPick and every cost/price (catalog /
 * bill) row are other kinds, delivered in phase 4.
 */
export function isOmtWhishSystemTransfer(
  data: Pick<CreateFinancialServiceData, "provider" | "serviceType">,
  useCostPriceFlow: boolean,
): boolean {
  return (
    (data.provider === "OMT" || data.provider === "WHISH") &&
    (data.serviceType === "SEND" || data.serviceType === "RECEIVE") &&
    !useCostPriceFlow
  );
}

function nonBlank(v: string | null | undefined): string | undefined {
  return v != null && v.trim() !== "" ? v : undefined;
}

function personOf(
  name: string | undefined,
  phone: string | undefined,
): { name?: string; phone?: string } | undefined {
  const n = nonBlank(name);
  const p = nonBlank(phone);
  if (!n && !p) return undefined;
  return { ...(n ? { name: n } : {}), ...(p ? { phone: p } : {}) };
}

/**
 * Build the `omt_whish_transfer` details from the validated input the
 * repository already holds (pure; the partner's name is read by the caller).
 * Empty fields are omitted. The Services page sends `"<provider> -
 * <serviceType>"` as the note when the cashier typed none; that placeholder
 * is not a note and is left out.
 */
export function buildOmtWhishTransferDetails(
  data: CreateFinancialServiceData,
  partnerName: string | undefined,
): OmtWhishTransferDetails {
  const provider = data.provider as "OMT" | "WHISH";
  const direction = data.serviceType as "SEND" | "RECEIVE";
  const serviceType =
    provider === "OMT" && nonBlank(data.omtServiceType)
      ? (data.omtServiceType as OmtWhishTransferDetails["serviceType"])
      : undefined;
  const note = nonBlank(data.note);
  const placeholderNote = `${data.provider} - ${data.serviceType}`;
  const sender = personOf(data.senderName, data.senderPhone);
  const receiver = personOf(data.receiverName, data.receiverPhone);
  const reference = nonBlank(data.referenceNumber);
  const supplierItemKey = nonBlank(data.itemKey);
  return {
    v: TRANSACTION_DETAILS_VERSION,
    kind: "omt_whish_transfer",
    provider,
    direction,
    ...(serviceType ? { serviceType } : {}),
    ...(reference ? { reference } : {}),
    ...(sender ? { sender } : {}),
    ...(receiver ? { receiver } : {}),
    ...(provider === "OMT" && data.omtFee != null
      ? { omtFee: data.omtFee }
      : {}),
    ...(provider === "WHISH" && data.whishFee != null
      ? { whishFee: data.whishFee }
      : {}),
    ...(typeof data.includingFees === "boolean"
      ? { includingFees: data.includingFees }
      : {}),
    ...((data.paymentMethodFee ?? 0) > 0
      ? {
          paymentMethodFee: {
            amount: data.paymentMethodFee as number,
            ...(data.paymentMethodFeeRate != null
              ? { rate: data.paymentMethodFeeRate }
              : {}),
          },
        }
      : {}),
    ...(serviceType === "ONLINE_BROKERAGE"
      ? {
          brokerage: {
            payFee: data.payFee === true,
            ...(supplierItemKey ? { supplierItemKey } : {}),
            ...(data.payFee === true && data.omtFee != null
              ? { fee: data.omtFee }
              : {}),
          },
        }
      : {}),
    ...(data.partnerId
      ? {
          partner: {
            id: data.partnerId,
            ...(nonBlank(partnerName) ? { name: partnerName } : {}),
            mode: data.partnerMode ?? "THROUGH",
          },
        }
      : {}),
    ...(note && note !== placeholderNote ? { note } : {}),
    // LIRA-365 (FR-010) — the discount given on a system SEND.
    ...((data.discount_amount ?? 0) > 0
      ? {
          discount: {
            amount: data.discount_amount as number,
            currency: data.currency ?? "USD",
          },
        }
      : {}),
  };
}

// =============================================================================
// LIRA-329 phase 4 — Mobile Recharge financial-service details: catalog
// sales, provider bills, wallet transfers, crypto. Pure builders from the
// input the repository already holds; the session checkout and the partner
// order reach the same `createTransaction`, so their rows get the same
// details (FR-002).
// =============================================================================

type FinancialDetailsOf<K extends TransactionDetails["kind"]> = Extract<
  TransactionDetails,
  { kind: K }
>;
export type CatalogSaleDetails = FinancialDetailsOf<"catalog_sale">;
export type ProviderBillDetails = FinancialDetailsOf<"provider_bill">;
export type WalletTransferDetails = FinancialDetailsOf<"wallet_transfer">;
export type CryptoTransferDetails = FinancialDetailsOf<"crypto_transfer">;

/** The details' partner reference (FR-004): id, name, and the mode. */
function financialPartnerRef(
  data: Pick<CreateFinancialServiceData, "partnerId" | "partnerMode">,
  partnerName: string | undefined,
): { partner?: { id: number; name?: string; mode: "FOR" | "THROUGH" } } {
  if (!data.partnerId) return {};
  const name = nonBlank(partnerName);
  return {
    partner: {
      id: data.partnerId,
      ...(name ? { name } : {}),
      mode: data.partnerMode ?? "THROUGH",
    },
  };
}

/** Fields every Mobile Recharge kind shares: the typed discount and the
 *  session that paid for it. */
function mobileCommonDetails(data: CreateFinancialServiceData): {
  discount?: { amount: number; currency: string };
  paid_in_session?: number;
} {
  return {
    ...(data.typedDiscount && data.typedDiscount.amount > 0
      ? {
          discount: {
            amount: data.typedDiscount.amount,
            currency: data.typedDiscount.currency,
          },
        }
      : (data.customer_waived_amount ?? 0) > 0
        ? {
            // LIRA-365 US2 — the Discount typed in a cash-out's "Customer
            // pays" box (in the cash currency, as booked on the
            // WAIVED_SHORTFALL sibling). The fee Discount is hidden while
            // that box shows, so the two are never sent together.
            discount: {
              amount: data.customer_waived_amount as number,
              currency:
                data.provider === "BINANCE" ? "USD" : (data.currency ?? "USD"),
            },
          }
        : {}),
    ...(data.paid_in_session ? { paid_in_session: data.paid_in_session } : {}),
  };
}

function catalogItemsOf(
  data: CreateFinancialServiceData,
  unitPrice: number,
): CatalogSaleDetails["items"] {
  if (data.catalogItems && data.catalogItems.length > 0) {
    return data.catalogItems.map((it) => {
      const key = nonBlank(it.key);
      const category = nonBlank(it.category);
      const label = nonBlank(it.label);
      return {
        ...(key ? { key } : {}),
        ...(category ? { category } : {}),
        ...(label ? { label } : {}),
        quantity: it.quantity,
        ...(it.unitPrice != null ? { unitPrice: it.unitPrice } : {}),
        ...(it.onlyDays ? { onlyDays: true } : {}),
        ...(it.returnedCreditsUsd != null
          ? { returnedCreditsUsd: it.returnedCreditsUsd }
          : {}),
      };
    });
  }
  // A single unit (Whish App / OMT App grid, a cart sibling unit, a partner
  // order line): its own item key and category, one of it at its price.
  const key = nonBlank(data.itemKey);
  const category = nonBlank(data.itemCategory);
  if (!key && !category) return undefined;
  // Shop-day fix: the item's label, read back from its catalog key (the
  // unit sends no label of its own).
  const label = catalogItemLabelFromKey(key);
  return [
    {
      ...(key ? { key } : {}),
      ...(category ? { category } : {}),
      ...(label ? { label } : {}),
      quantity: 1,
      unitPrice,
      ...(data.mobileServiceItemId && data.returnedCreditsUsd != null
        ? { onlyDays: true, returnedCreditsUsd: data.returnedCreditsUsd }
        : {}),
    },
  ];
}

/** `catalog_sale` — a catalog item / cart sold at a price over its cost. */
export function buildCatalogSaleDetails(
  data: CreateFinancialServiceData,
  ctx: { price: number; currency: string; partnerName?: string },
): CatalogSaleDetails {
  const items = catalogItemsOf(data, ctx.price);
  return {
    v: TRANSACTION_DETAILS_VERSION,
    kind: "catalog_sale",
    provider: data.provider,
    ...(items ? { items } : {}),
    ...(ctx.currency === "LBP" || ctx.currency === "USD"
      ? { currencyMode: ctx.currency }
      : {}),
    ...mobileCommonDetails(data),
    ...financialPartnerRef(data, ctx.partnerName),
  };
}

/** `provider_bill` — a Katsh / iPick bill paid for the customer. */
export function buildProviderBillDetails(
  data: CreateFinancialServiceData,
  ctx: { currency: string; partnerName?: string },
): ProviderBillDetails {
  return {
    v: TRANSACTION_DETAILS_VERSION,
    kind: "provider_bill",
    provider: data.provider,
    amount: data.amount,
    currency: ctx.currency,
    ...mobileCommonDetails(data),
    ...financialPartnerRef(data, ctx.partnerName),
  };
}

/** `wallet_transfer` — an OMT App / Whish App send or cash-out. */
export function buildWalletTransferDetails(
  data: CreateFinancialServiceData,
  ctx: { partnerName?: string },
): WalletTransferDetails {
  const counterparty = personOf(data.clientName, data.phoneNumber);
  const providerFee = data.provider === "OMT_APP" ? data.omtFee : data.whishFee;
  const note = nonBlank(data.note);
  const placeholderNote = `${data.serviceType} transfer via ${
    data.provider === "OMT_APP" ? "OMT App" : "Whish App"
  }`;
  return {
    v: TRANSACTION_DETAILS_VERSION,
    kind: "wallet_transfer",
    provider: data.provider,
    direction: data.serviceType as "SEND" | "RECEIVE",
    ...(counterparty ? { counterparty } : {}),
    ...(providerFee != null ? { providerFee } : {}),
    ...(data.feePaidBy ? { feePaidBy: data.feePaidBy } : {}),
    ...(data.serviceType === "RECEIVE" && data.cashoutMethod
      ? { cashoutMethod: data.cashoutMethod }
      : {}),
    ...(note && note !== placeholderNote ? { note } : {}),
    ...mobileCommonDetails(data),
    ...financialPartnerRef(data, ctx.partnerName),
  };
}

/** `crypto_transfer` — a Binance send or cash-out. `fee` is the fee as
 *  booked (after any discount, which is kept on its own). */
export function buildCryptoTransferDetails(
  data: CreateFinancialServiceData,
  ctx: { partnerName?: string },
): CryptoTransferDetails {
  const reference = nonBlank(data.referenceNumber);
  return {
    v: TRANSACTION_DETAILS_VERSION,
    kind: "crypto_transfer",
    direction: data.serviceType as "SEND" | "RECEIVE",
    amountUsdt: data.amount,
    ...(Number.isFinite(data.commission) ? { fee: data.commission } : {}),
    ...(data.feePaidBy ? { feePaidBy: data.feePaidBy } : {}),
    ...(reference ? { walletOrReference: reference } : {}),
    ...(data.serviceType === "RECEIVE" && data.cashoutMethod
      ? { cashoutMethod: data.cashoutMethod }
      : {}),
    ...mobileCommonDetails(data),
    ...financialPartnerRef(data, ctx.partnerName),
  };
}

/**
 * The ONE dispatcher from a financial-service input to its details kind
 * (rule 14). OMT/Whish system transfers keep their phase-3 builder; the
 * session marker is added to whichever kind is built. Returns `undefined`
 * for a shape with no kind (e.g. a BOB / OTHER transfer).
 */
export function buildFinancialServiceDetails(
  data: CreateFinancialServiceData,
  ctx: {
    useCostPriceFlow: boolean;
    price: number;
    currency: string;
    partnerName?: string;
  },
): TransactionDetails | undefined {
  const details = buildFinancialServiceKindDetails(data, ctx);
  // LIRA-366: the typed note wins over any note the kind derived.
  const typed = data.typedNote?.trim();
  return details && typed ? { ...details, note: typed } : details;
}

function buildFinancialServiceKindDetails(
  data: CreateFinancialServiceData,
  ctx: {
    useCostPriceFlow: boolean;
    price: number;
    currency: string;
    partnerName?: string;
  },
): TransactionDetails | undefined {
  if (isOmtWhishSystemTransfer(data, ctx.useCostPriceFlow)) {
    const transfer = buildOmtWhishTransferDetails(data, ctx.partnerName);
    return data.paid_in_session
      ? { ...transfer, paid_in_session: data.paid_in_session }
      : transfer;
  }
  if (data.serviceType === "BILL") {
    return buildProviderBillDetails(data, ctx);
  }
  if (ctx.useCostPriceFlow) {
    return buildCatalogSaleDetails(data, ctx);
  }
  if (data.provider === "OMT_APP" || data.provider === "WHISH_APP") {
    return buildWalletTransferDetails(data, ctx);
  }
  if (data.provider === "BINANCE") {
    return buildCryptoTransferDetails(data, ctx);
  }
  return undefined;
}

// =============================================================================
// Self-charge (LIRA-090 spec §5.2) — charge a telecom catalog item to the
// SHOP'S OWN carrier line instead of a customer.
// =============================================================================

export interface SelfChargeTelecomItemData {
  /** The catalog item (`mobile_service_items.id`) being self-charged — its
   *  `cost_lbp`/`credits`/`validity_days` drive every leg (see
   *  `FinancialServiceRepository.selfChargeTelecomItem`'s doc). */
  mobileServiceItemId: number;
  /** Target carrier line. Defaults to the item's carrier's primary line
   *  (spec §3 decision 8) when omitted — overridable per call. */
  carrierLineId?: number;
  userId?: number;
  transaction_time?: string;
  /**
   * The CLIENT's own local calendar day (`YYYY-MM-DD`, e.g. the frontend's
   * `localDay()`). Fed to `CarrierLineService.applyMovement`'s `today` for
   * the validity-extension projection this method performs (positive
   * `validityDaysDelta` — the ONLY self-charge caller that ever passes a
   * non-zero one, which is exactly where `today` decides VALID/GRACE/BURNED
   * classification and the 365-day ceiling). `transaction_time` is NOT
   * reusable for this: it is populated only when the operator explicitly
   * backdates a transaction (undefined on every real-time self-charge), so
   * relying on it would leave the common case with no client day at all —
   * this is a distinct, always-available signal for "what day is it right
   * now". Optional; falls back to the server's own `localDay()`.
   */
  client_day?: string;
}

export interface SelfChargeTelecomItemResult {
  transactionId: number;
  carrierLineId: number;
  costLbp: number;
  creditsAdded: number;
  validityDaysAdded: number;
}

export interface ProviderStats {
  provider: string;
  commission: number;
  currency: string;
  count: number;
  /** LIRA-163: count of this provider+currency's STILL-UNSETTLED
   *  commission_model = 1 rows (`is_settled = 0` — the SAME scope
   *  {@link ProfitRepository.getPendingCommissionTotals}'s own D15 count
   *  uses, not `count`'s unconditional one — see
   *  {@link FinancialServiceAnalytics}'s own doc comment). Replaces the
   *  `commission === 0 && count > 0` heuristic render sites used to guess
   *  "is this genuinely zero or just unknown yet" — the SQL now states it
   *  outright. */
  awaiting_settlement_count: number;
}

export interface CurrencyStats {
  currency: string;
  /** Realized commission, in THIS row's currency. */
  commission: number;
  /** Not-yet-settled commission (commission_model 0), in THIS row's
   *  currency — the per-currency side of the USD-only top-level
   *  `pending_commission` (shop-day bug 2026-10-16). */
  pending_commission: number;
  count: number;
  /** @see ProviderStats.awaiting_settlement_count — same count, scoped to
   *  this currency instead of this provider. */
  awaiting_settlement_count: number;
}

/**
 * LIRA-163: every bucket below (`today`/`month` top-level, their
 * `byCurrency` rows, and `byProvider` rows) now carries
 * `awaiting_settlement_count` alongside `commission`/`pending_commission` —
 * D15's "N transactions awaiting settlement" count
 * ({@link ProfitRepository.getPendingCommissionTotals} already established
 * this shape for the Profits pages; this is the same count — SAME scope,
 * `is_settled = 0 AND commission_model = 1` — computed in
 * {@link FinancialServiceRepository.getAnalytics}'s own SQL pass instead of
 * a second query). `commission`/`pending_commission` stay
 * commission_model=0-only (LIRA-158 Phase 2a, `modelZeroOnly`); `count`
 * stays model-agnostic (every row created in the window, matching the
 * pre-existing contract callers already depend on) — `awaiting_settlement_
 * count` is narrower than `count`: only the STILL-PENDING model-1 subset, not
 * every model-1 row regardless of settlement (a settled model-1 row's real
 * commission was already recognised elsewhere —
 * {@link ProfitRepository.getSupplierCommissionTotals} — so counting it here
 * as "awaiting" would mislabel a done deal). A model-1 row (whose
 * `commission` column is a stale creation-time estimate, never the settled
 * truth — see {@link embeddedCommission}'s doc comment) still pending can
 * therefore read "10 transactions, $0.00 commission, 10 awaiting
 * settlement" — genuinely unknown until settlement, not zero.
 */
export interface FinancialServiceAnalytics {
  today: {
    /** USD ONLY. Each row's commission is in its own currency, so the
     *  scalar never adds currencies together (shop-day bug 2026-10-16: it
     *  read 317851.43 = LBP + USDT). Every currency, USD included, is in
     *  `byCurrency`. Same for `pending_commission` and the `month` bucket. */
    commission: number;
    pending_commission: number;
    count: number;
    /** @see FinancialServiceAnalytics's own doc comment. Aggregate across
     *  every currency/provider today — the header chips (Services page,
     *  Recharge CompactStats) show one number, not a per-currency split. */
    awaiting_settlement_count: number;
    byCurrency: CurrencyStats[];
  };
  month: {
    commission: number;
    pending_commission: number;
    count: number;
    /** @see today.awaiting_settlement_count, scoped to the current month. */
    awaiting_settlement_count: number;
    byCurrency: CurrencyStats[];
  };
  byProvider: ProviderStats[];
}

/**
 * Debt-ledger note for a Service Debt (cost/price flow) entry. Prefers the
 * operator-facing `note` (e.g. selected iPick/Katsh items) over the raw
 * `item_key`, which is only ever set on the session per-item booking path.
 */
function serviceDebtNote(data: CreateFinancialServiceData): string {
  const label = providerDisplayLabel(data.provider);
  if (data.note) return `${label} service: ${data.note}`;
  return `${label} service${data.itemKey ? ` [${data.itemKey}]` : ""}`;
}

/**
 * Debt-ledger note for a wallet-transfer SEND charged to the customer's
 * account. The wallet-transfer branch serves Binance AND the app wallets
 * (OMT_APP / WHISH_APP) — the note must name the actual provider and its
 * denomination (Binance is USDT; app wallets use the service currency), and
 * when a fee was charged the headline number is the TOTAL the customer owes
 * (transfer + fee), with the breakdown in parentheses — a bare "$20" note on
 * a $22 debt read as if the fee had been dropped.
 * Was hardcoded "Binance SEND — $X USDT", so an OMT App debt read as Binance.
 */
function walletSendDebtNote(
  provider: CreateFinancialServiceData["provider"],
  amount: number,
  currency: string,
  fee: number,
): string {
  if (provider === "BINANCE") {
    // Binance is denominated in USDT while the fee is charged in the cash
    // currency — the two can't be summed into one headline number.
    return fee > 0
      ? `Binance SEND — $${amount} USDT (+$${fee} fee)`
      : `Binance SEND — $${amount} USDT`;
  }
  const fmt = (n: number) =>
    currency === "LBP" ? `${n.toLocaleString()} LBP` : `$${n}`;
  return fee > 0
    ? `${provider} SEND — ${fmt(amount + fee)} (${fmt(amount)} + ${fmt(fee)} fee)`
    : `${provider} SEND — ${fmt(amount)}`;
}

/**
 * LIRA-349 — debt-ledger note for an OMT/WHISH system SEND charged (wholly or
 * partly) to the customer's account. The client reads this line on the
 * Accounts page, so it states what is OWED and that it includes the fee:
 * "OMT send $20 + $1 fee = $21, ref OMT-REF-2610". The old note
 * "OMT SEND (INTRA) — $20" showed the transfer only while $21 was owed, and
 * hardcoded "$" even on an LBP send. A LIRA-319 extra the customer also owes
 * is named too, so the "=" total always matches the charge. When the account
 * leg covers only part of the charge (a split), the line ends with what went
 * on account. The ONE builder for both on-account SEND sites (multi-leg and
 * single-method) — rule 14.
 */
export function transferSendDebtNote(i: {
  provider: string;
  amount: number;
  fee: number;
  extra: number;
  currency: string;
  reference?: string | null;
  /** The account leg, when it may be only part of the charge. */
  onAccount?: { amount: number; currency: string };
}): string {
  // LIRA-350 — the same wording the Accounts page line reads at display
  // time (rule 14: one definition, in the browser-safe leaf).
  return transferSendLine(i);
}

// =============================================================================
// Financial Service Repository Class
// =============================================================================

/**
 * Primary Cash Drawer plan §8.3 (docs/plans/todo_plans/PRIMARY_CASH_DRAWER_PLAN.md),
 * replacing PR #66's `feeOwedDelta` (CLAUDE.md rule 14 — the ONE definition,
 * replacing the two independent copies that used to compute "what this
 * financial_services row adds to the supplier's payable": SUPPLIER_OWED_EXPR
 * (the SQL projection just below, generated FROM this same shape — consumed
 * by the row projections in getColumns/Settle tab, Suppliers Outstanding/FIFO
 * status, and getUnsettledSummaryByProvider) and the JS `ledgerAmount` used to
 * book the auto supplier_ledger TOP_UP entry (createTransaction, "Auto-record
 * supplier debt" below).
 *
 * COMMISSION_AT_SETTLEMENT_PLAN.md §4 Phase 2 (D1, shipped): the whole fee
 * is owed to the provider — the shop's commission `c` is no longer netted
 * out of the payable here. It is settled separately, entered by the
 * operator at settlement time and booked by
 * `SupplierRepository._bookCommissionAtSettlement` (the same AT_SETTLEMENT
 * machinery Phase 0/1 already built for BILLs — see the `commission_model`
 * stamp in `createTransaction` below, which now born-flags these rows `1`
 * for exactly this reason). Owner: "the amount is owed fully to the
 * supplier, the commission is paid separately based on the fee."
 *
 * Owner verdict 2026-07-30 (Primary Cash Drawer plan): OMT_System/
 * Whish_System is NOT a spendable float inside the provider's own books —
 * it is the shop's physical cash drawer. No leg tracks a principal balance
 * there anymore, so the supplier ledger carries the GROSS amount owed the
 * provider on each transfer: principal `x`, customer fee `f` (`f` is
 * always 0 for WHISH):
 *
 *   SEND    → +(x + f)   (the shop drew x+f in cash, owes the provider all
 *                          of it — its own commission cut settles later)
 *   RECEIVE → −(x − f)   (the shop paid out x−f in cash, is owed back all
 *                          of it — a negative entry, reducing what the shop
 *                          owes)
 *
 * `amount` is the repo's existing bare principal (`data.amount` — the
 * frontend pre-nets fee-included SEND/RECEIVE before this repo ever sees it,
 * so no fee-mode branch is needed here; see the doc comments on `sentAmount`/
 * `receiveAmount` below). Worked example (USD, x=100, f=5): SEND +105,
 * RECEIVE −95 (§8.3).
 *
 *  - Wallet-provider transfers (OMT_APP / WHISH_APP / BINANCE, prepaid
 *    balance the shop owns) owe NOTHING — Fix B, unchanged.
 *  - Cost-flow SEND rows (legacy per-sale supplier debt) owe the sale cost —
 *    unchanged.
 *  - Anything else owes the bare amount — unchanged.
 */
function grossOwedDelta(params: {
  serviceType: CreateFinancialServiceData["serviceType"];
  provider: CreateFinancialServiceData["provider"];
  fee: number;
  cost: number;
  amount: number;
  /**
   * D3 per-row cutover. 1 = AT_SETTLEMENT (Phase 2): the payable is GROSS and
   * the shop's cut is settled separately. 0 = legacy EMBEDDED: the payable was
   * booked NET of commission at creation.
   *
   * Every row this function writes today is model 1 — the caller stamps it —
   * so the parameter exists for ONE reason: to keep this definition and its SQL
   * twin `SUPPLIER_OWED_EXPR` structurally identical (rule 14). The SQL side
   * genuinely needs it, because it is a READ projection over history and must
   * describe rows written before the flip. A JS function that could not express
   * a legacy row would make the two definitions silently incomparable, which is
   * exactly what the parity guard exists to prevent.
   */
  commissionModel: number;
  /** The shop's cut. Only consulted for legacy (model 0) rows. */
  commission: number;
  /**
   * D1 cutover (`RECEIVE_FEE_MODEL_LEGACY`/`RECEIVE_FEE_MODEL_CUTOVER`,
   * see that constant's doc comment) — RECEIVE only. CUTOVER means the
   * provider is owed the full principal, undiminished by any fee (OMT never
   * takes one; a Whish fee is the shop's own profit, not a deduction from
   * what Whish owes). Ignored for SEND — same reason `commissionModel` is
   * still accepted here even though every row this function writes today is
   * model 1: the SQL twin (`SUPPLIER_OWED_EXPR`) genuinely needs it to
   * describe rows written before the flip, and the two definitions must stay
   * structurally comparable (rule 14).
   */
  receiveFeeModel: number;
}): number {
  if (isWalletProvider(params.provider) && params.cost <= 0) return 0;
  if (params.serviceType === "SEND" && params.cost > 0) return params.cost;
  if (params.provider === "OMT" || params.provider === "WHISH") {
    const principal = Math.abs(params.amount);
    const fee = Math.abs(params.fee);
    // Legacy rows were booked NET at creation and must be READ net, or
    // settlement pays the provider the commission the shop already kept.
    const embedded = params.commissionModel === 0;
    const c = embedded ? Math.abs(params.commission) : 0;
    if (params.serviceType === "SEND") return principal + fee - c;
    if (params.serviceType === "RECEIVE") {
      // D1 cutover: the provider is owed the full principal — the fee never
      // reduces what it owes, whether or not the shop actually collected
      // one (OMT never does; a Whish fee, if any, is the shop's profit).
      if (params.receiveFeeModel === RECEIVE_FEE_MODEL_CUTOVER) {
        return -principal;
      }
      return -(principal - fee + c);
    }
    // BILL/other on an OMT/WHISH supplier never reaches this booking site
    // today (the BILL branch below books a hardcoded LBP entry instead) —
    // kept structurally close to the old fee-only fallback in case a future
    // caller adds one.
    return fee;
  }
  return Math.abs(params.amount);
}

/** One partner_ledger line: unsigned amount in its own currency. */
interface PartnerOwedLine {
  amount: number;
  currency: string;
}

/**
 * What a financial-service row puts on a partner's tab — the ONE definition
 * of the partner obligation (POSTING_INTEGRITY_PLAN.md item 4.1, G24/G25,
 * rule 14), the partner-side sibling of `grossOwedDelta` above. Every
 * partner_ledger write in `createTransaction` takes its amount, currency and
 * direction from here; the call sites only choose the transaction_type and
 * move drawers.
 *
 * Pure: no I/O. Lines are unsigned (partner_ledger carries the sign in
 * `direction`); DEBIT = the partner owes the shop, CREDIT = the shop owes the
 * partner. A rule that skips a zero/negative line says so below — the others
 * always write their line, exactly as before the extraction.
 *
 * FOR mode (the partner uses the shop's rails — PFT-3b catalog,
 * PARTNER_FOR_TRANSACTIONS_PLAN.md):
 *   - Catalog item / bill (cost/price flow, any provider): DEBIT the selling
 *     `price` — the margin is the shop's, the partner pays list price.
 *   - OMT/WHISH SEND (the shop's own system): DEBIT the supplier gross
 *     `x + f` — owner decision D1 (2026-10-06): the partner owes the shop
 *     exactly what the shop owes the provider. Passed in as `supplierOwed`
 *     (the value `grossOwedDelta` returned for the supplier posting), never
 *     recomputed, so the two sides cannot drift (G24). Skipped when ≤ 0.
 *   - BINANCE SEND: DEBIT `amount + fee`, always in USD (owner decision — a
 *     partner never carries a USDT balance).
 *   - OMT_APP/WHISH_APP SEND (transfer): DEBIT `amount + fee` in the
 *     transfer's currency. The money itself always leaves the app's own
 *     drawer (assertPartnerAppSendLegs) — owner rule 2026-12-12.
 *   - RECEIVE: CREDIT `x` on OMT/WHISH (no fee: OMT takes none from the
 *     customer, a Whish fee is the shop's profit), `x − fee` on the app
 *     wallets and BINANCE (BINANCE in USD). Skipped when ≤ 0.
 *
 * THROUGH mode (the shop uses the partner's rails): `|amount|` for every
 * provider — owner decision D7 (2026-10-06): the amount is what the partner
 * tells the shop to collect and is owed to the partner; the fee is the
 * shop's own fee (100% profit), so it never enters the partner amount (G25
 * closed as by design). SEND → CREDIT, anything else → DEBIT.
 */
function partnerOwedDelta(params: {
  mode: "FOR" | "THROUGH";
  provider: CreateFinancialServiceData["provider"];
  serviceType: CreateFinancialServiceData["serviceType"];
  /** Cost/price catalog flow (`useCostPriceFlow`). */
  isCatalog: boolean;
  /** Service currency (`data.currency ?? "USD"`). */
  currency: string;
  /** `data.amount` (sign ignored). */
  amount: number;
  /** The shop's fee on the row (`calculatedCommission`, sign ignored). */
  fee: number;
  /** Catalog selling price. */
  price: number;
  /** FOR OMT/WHISH SEND only: the signed supplier gross from grossOwedDelta. */
  supplierOwed?: number;
}): { direction: "DEBIT" | "CREDIT"; lines: PartnerOwedLine[] } {
  const amountAbs = Math.abs(params.amount);
  const fee = Math.abs(params.fee);

  if (params.mode === "THROUGH") {
    return {
      direction: params.serviceType === "SEND" ? "CREDIT" : "DEBIT",
      lines: [{ amount: amountAbs, currency: params.currency }],
    };
  }

  if (params.isCatalog) {
    return {
      direction: "DEBIT",
      lines: [{ amount: Math.abs(params.price), currency: params.currency }],
    };
  }

  if (params.serviceType === "SEND") {
    if (params.provider === "BINANCE") {
      return {
        direction: "DEBIT",
        lines: [{ amount: amountAbs + fee, currency: "USD" }],
      };
    }
    if (params.provider === "OMT" || params.provider === "WHISH") {
      if (params.supplierOwed === undefined) {
        throw new Error(
          "partnerOwedDelta: a FOR-partner OMT/Whish SEND needs the supplier gross it mirrors",
        );
      }
      const owed = params.supplierOwed;
      return {
        direction: "DEBIT",
        lines: owed > 0 ? [{ amount: owed, currency: params.currency }] : [],
      };
    }
    // OMT_APP / WHISH_APP transfer: the partner owes the amount sent plus
    // the shop's fee, in the transfer's own currency — the row's own facts,
    // never the payment legs (owner rule 2026-12-12: the wallet leaves by
    // the amount; the fee is the shop's and is owed on top).
    const owed = amountAbs + fee;
    return {
      direction: "DEBIT",
      lines: owed > 0 ? [{ amount: owed, currency: params.currency }] : [],
    };
  }

  // RECEIVE
  const isSystem = params.provider === "OMT" || params.provider === "WHISH";
  const credit = isSystem ? amountAbs : amountAbs - fee;
  const creditCurrency =
    params.provider === "BINANCE" ? "USD" : params.currency;
  return {
    direction: "CREDIT",
    lines: credit > 0 ? [{ amount: credit, currency: creditCurrency }] : [],
  };
}

// SQL mirror of grossOwedDelta (see its doc comment for the shared shape
// this must stay structurally identical to — rule 14: same branch order,
// same terms, generated from the same WALLET_PROVIDERS_SQL_LIST constant).
//
// COMMISSION_AT_SETTLEMENT_PLAN.md §4 Phase 1 — the `service_type = 'BILL'`
// branch below is NEW and deliberately has NO twin in grossOwedDelta: BILL
// rows never call grossOwedDelta (the write path's BILL branch, above, books
// its own commission entry directly and never reaches the generic
// `else`/ledgerAmount site grossOwedDelta feeds) — this WHEN only affects the
// READ-side `supplier_owed` projection getColumns()/getUnsettledSummaryByProvider
// expose. Before Phase 1, this branch could never be reached either: a bill
// was always born `is_settled = 1` (never queried by anything
// SUPPLIER_OWED_EXPR feeds). Now that new-model bills join the unsettled
// queue (D2), the pre-existing `ELSE ABS(amount)` would surface the bill's
// FACE AMOUNT as "owed" — wrong, because a bill's principal already left the
// shop via the provider-drawer cost leg at creation (a prepaid balance, not
// a ledger receivable); the plan's "Bills settlement note" is explicit that
// settling a bill books ONLY the commission credit. Not a ±commission term
// of any existing branch — a new, additive case for a service_type that
// never hit this expression's business logic before.
//
// LIRA-122 — the cost-flow SEND branch used to return bare `cost`
// unconditionally, which is only actually owed for LEGACY rows (migration
// v115, `supplier_debt_booked = 1` — the pre-C5 model where every cost/price
// sale through Katsh/iPick/Whish App/OMT App booked its own SALE_COST ledger
// entry). Every sale since v115 is born `supplier_debt_booked = 0` (C5
// prepaid-units: the debt is booked once at top-up time via
// `topUpFromSupplier`'s TOP_UP entry; the sale itself only draws down the
// provider drawer) — `getUnsettledBySupplier`'s own cost-flow UNION branch
// already requires `supplier_debt_booked = 1` before offering a row for
// settlement. Reporting `supplier_owed = cost` regardless told the Suppliers
// page's Transactions tab a post-C5 sale was still "Unpaid" even though
// nothing is owed for it — the supplier's aggregate balance
// (`SupplierRepository.getSupplierBalances`, a plain `supplier_ledger` SUM,
// never touches this expression) correctly showed "Settled" the whole time.
// Gating on the SAME flag `getUnsettledBySupplier` already uses keeps this
// ONE "is this owed" definition (rule 14) instead of two disagreeing ones.
const SUPPLIER_OWED_EXPR = `CASE
  WHEN provider IN (${WALLET_PROVIDERS_SQL_LIST}) AND cost <= 0 THEN 0
  WHEN service_type = 'SEND' AND cost > 0 AND supplier_debt_booked = 1 THEN cost
  WHEN service_type = 'SEND' AND cost > 0 THEN 0
  WHEN service_type = 'BILL' THEN 0
  -- LIRA-095 D3 per-row cutover. A row must be READ with the formula that
  -- WROTE it. Phase 2 rows (commission_model = 1) are GROSS; rows created
  -- before the flip (0) were booked NET of commission and stay net here, or
  -- settlement hands the provider the cut the shop already stamped as profit
  -- (measured: OMT SEND x=100 f=5 c=0.5 booked 104.50, would settle 105.00,
  -- leaving the ledger at -0.50 and the cash really gone).
  WHEN provider = 'OMT' AND service_type = 'SEND' AND commission_model = 1 THEN ABS(amount) + ABS(COALESCE(omt_fee, 0))
  WHEN provider = 'OMT' AND service_type = 'SEND' THEN ABS(amount) + ABS(COALESCE(omt_fee, 0)) - ABS(COALESCE(commission, 0))
  -- D1 cutover (OWNER_NOTES_2026-09-21.md §2b, migration v180). A THIRD tier,
  -- same "read with the formula that wrote it" discipline as the
  -- commission_model split above: cutover rows (receive_fee_model = 1) owe
  -- the FULL principal — no fee ever reduces it (OMT never takes one; a
  -- Whish fee, if charged, is the shop's own profit, stamped separately on
  -- profit_usd/profit_lbp at write time, not netted from the provider's
  -- payable). Phase-2-only rows (commission_model = 1, receive_fee_model = 0
  -- — created between the Phase 2 gross-payable flip and this cutover) and
  -- pre-Phase-2 legacy rows both keep reading net, exactly as they always
  -- have — this migration does not touch either of those two branches.
  WHEN provider = 'OMT' AND service_type = 'RECEIVE' AND commission_model = 1 AND receive_fee_model = 1 THEN -ABS(amount)
  WHEN provider = 'OMT' AND service_type = 'RECEIVE' AND commission_model = 1 THEN -(ABS(amount) - ABS(COALESCE(omt_fee, 0)))
  WHEN provider = 'OMT' AND service_type = 'RECEIVE' THEN -(ABS(amount) - ABS(COALESCE(omt_fee, 0)) + ABS(COALESCE(commission, 0)))
  WHEN provider = 'WHISH' AND service_type = 'SEND' AND commission_model = 1 THEN ABS(amount) + ABS(COALESCE(whish_fee, 0))
  WHEN provider = 'WHISH' AND service_type = 'SEND' THEN ABS(amount) + ABS(COALESCE(whish_fee, 0)) - ABS(COALESCE(commission, 0))
  WHEN provider = 'WHISH' AND service_type = 'RECEIVE' AND commission_model = 1 AND receive_fee_model = 1 THEN -ABS(amount)
  WHEN provider = 'WHISH' AND service_type = 'RECEIVE' AND commission_model = 1 THEN -(ABS(amount) - ABS(COALESCE(whish_fee, 0)))
  WHEN provider = 'WHISH' AND service_type = 'RECEIVE' THEN -(ABS(amount) - ABS(COALESCE(whish_fee, 0)) + ABS(COALESCE(commission, 0)))
  ELSE ABS(amount)
END`;

// ═══════════════════════════════════════════════════════════════════════════
// COMMISSION_AT_SETTLEMENT_PLAN.md §3/Phase 0, decision D2 — the ONE
// pending-supplier-settlement predicate (rule 14). It replaces FOUR
// independent `commission > 0` copies that doubled as an implicit
// "pending settlement" marker: creation `is_settled` (this file, below),
// the settle-tab query (`getUnsettledBySupplier`), the pending summary
// (`getUnsettledSummaryByProvider`), and the reversal `wasPendingSettlement`
// branch (`TransactionRepository._reverseSupplierSettlement`). That marker
// breaks the moment a new-model row is born with `commission = 0` —
// commission is now ENTERED at settlement, not guessed at creation — so a
// new-model OMT/WHISH row would silently be born `is_settled = 1`,
// invisible to the settle tab, and unreversible.
//
// A row is pending supplier settlement when:
//   - `commission_model = 1` (AT_SETTLEMENT, D3) AND it's one of the
//     in-scope kinds named by the plan's §0 scope fence: OMT/WHISH system
//     transfers (SEND/RECEIVE), or iPick/Katsh BILLs (Phase 1); OR
//   - `commission_model = 0` (legacy EMBEDDED) AND it's an OMT/WHISH row
//     with `commission > 0` — the pre-existing legacy marker, preserved
//     verbatim so old rows keep their exact historical behavior (cutover,
//     not restatement — plan header).
//
// `isPendingSupplierSettlement` (JS) and `pendingSettlementSql()` (SQL
// twin) MUST stay structurally identical — same branch order, same terms —
// same lockstep discipline as `grossOwedDelta`/`SUPPLIER_OWED_EXPR` above.
//
// LIRA-112 (COMMISSION_AT_SETTLEMENT_PLAN.md D12) — the BILL branch used to
// hardcode `provider IN ('iPick', 'Katsh')`, treating both identically. That
// is the exact bug: owner: "i said ipick bills gives us no comission, but
// katsh does." Replaced by `supplierCommissionEligible` — the caller's own
// lookup of `suppliers.commission_eligible` (v151) for THIS row's provider —
// so eligibility is a per-supplier config bit (rule 14's "ONE definition"),
// never a provider name inside this function. iPick's supplier row is
// commission_eligible = 0, Katsh's is 1; a hypothetical future bill
// provider inherits whatever ITS OWN supplier row says, correct by default,
// no repository edit required.
//
// COMMISSION_AT_SETTLEMENT_PLAN.md §4 Phase 2 (D1) — the ONE definition
// (rule 14) of "this row is a primary OMT/WHISH cash transfer" (as opposed
// to a wallet-provider transfer, a BILL, or anything else). Shared by the
// `commission_model` stamp in `createTransaction` and by
// `isPendingSupplierSettlement`'s own `commission_model = 1` branch just
// below — before Phase 2 those were two independent copies of the same
// `provider IN (OMT, WHISH) AND service_type IN (SEND, RECEIVE)` check;
// widening the stamp without extracting this would have made it three.
/**
 * LIRA-387 — does this transaction put anything on (or credit anything to)
 * the customer's account? Any CUSTOMER_ACCOUNT line counts: a payment or
 * change leg, a RECEIVE payout line (or the single `cashoutMethod`), a
 * customer-paid fee line, or a "Customer pays" line. Such a transaction
 * needs a client, so the primary-client resolver creates one from the name +
 * phone even when the page's "Save as client" box was left unticked —
 * charging or crediting an account IS saving the customer. ONE predicate
 * (rule 14) for every branch that books to an account.
 */
export function chargesCustomerAccount(
  data: Pick<
    CreateFinancialServiceData,
    "payments" | "feePayments" | "customerPayments" | "cashoutMethod"
  >,
): boolean {
  const isAccount = (l: { method: string }) => l.method === "CUSTOMER_ACCOUNT";
  // LIRA-391: the single `cashoutMethod` counts only when no payout leg was
  // sent — with legs, the legs say whether the account is touched.
  return (
    lumpFlagWhenNoLegs(
      data.cashoutMethod,
      partitionLegs(data.payments).inLegs,
    ) === "CUSTOMER_ACCOUNT" ||
    (data.payments ?? []).some(isAccount) ||
    (data.feePayments ?? []).some(isAccount) ||
    (data.customerPayments ?? []).some(isAccount)
  );
}

function isOmtWhishTransfer(provider: string, serviceType: string): boolean {
  return (
    (provider === "OMT" || provider === "WHISH") &&
    (serviceType === "SEND" || serviceType === "RECEIVE")
  );
}

export function isPendingSupplierSettlement(row: {
  commission_model: number;
  provider: string;
  service_type: string;
  commission: number;
  supplierCommissionEligible: boolean;
}): boolean {
  if (row.commission_model === 1) {
    if (isOmtWhishTransfer(row.provider, row.service_type)) {
      return true;
    }
    return row.service_type === "BILL" && row.supplierCommissionEligible;
  }
  return (
    (row.provider === "OMT" || row.provider === "WHISH") && row.commission > 0
  );
}

/**
 * SQL twin of `isPendingSupplierSettlement` — see that function's doc
 * comment for the LIRA-112 rationale. `supportsCommissionEligibility` gates
 * the BILL branch's `suppliers.commission_eligible` (v151) lookup: `true`
 * on any real/fully-migrated schema; `false` only for the handful of
 * hand-rolled jest fixtures (pre-dating v151) that construct a minimal
 * `suppliers` table without that column — a bare `1 = 1` there reproduces
 * the exact PRE-fix behavior (any BILL provider pending) for those fixtures'
 * unrelated assertions, mirroring `SupplierRepository`'s own
 * `_suppliersHasCommissionPrefColumns()` schema-drift guard. Callers get
 * the boolean cheaply via `FinancialServiceRepository`'s own PRAGMA check —
 * never assume `true` from application code.
 */
export function pendingSettlementSql(
  supportsCommissionEligibility: boolean,
): string {
  const billEligibilityClause = supportsCommissionEligibility
    ? `NOT EXISTS (
         SELECT 1 FROM suppliers s
         WHERE s.provider = financial_services.provider
           AND s.tenant_id = financial_services.tenant_id
           AND s.commission_eligible = 0
       )`
    : "1 = 1";
  return `(
  (commission_model = 1 AND (
    (provider IN ('OMT', 'WHISH') AND service_type IN ('SEND', 'RECEIVE'))
    OR (service_type = 'BILL' AND ${billEligibilityClause})
  ))
  OR (commission_model = 0 AND provider IN ('OMT', 'WHISH') AND commission > 0)
)`;
}

// COMMISSION_AT_SETTLEMENT_PLAN.md §4 Phase 1, rule 14 — the ONE
// notRefunded fragment for financial_services rows. A pre-existing leak
// (not specific to bills — any pending-settlement row): `_markSourceRefunded`
// (TransactionRepository.ts) stamps `is_refunded = 1` on a voided/refunded
// row's own `financial_services` record but never touches `is_settled` —
// that reset is `_reverseSupplierSettlement`'s job, gated on the row still
// carrying a live `settlement_id`, which a row voided BEFORE ever being
// settled never had. Neither unsettled query filtered on `is_refunded`
// before this fix, so a voided/refunded row that was `is_settled = 0` at
// creation stayed visible (and settleable) in the settle tab forever.
// `COALESCE(...)` guards rows from before v120 added the column, mirroring
// `SupplierRepository.ts`'s own `notRefunded` helper style for supplier_ledger.
// LIRA-343 (T001) — exported so SupplierRepository's account-queue reads of
// `financial_services` reuse it instead of re-typing it (rule 14).
export const NOT_REFUNDED_SQL = `COALESCE(is_refunded, 0) = 0`;

// LIRA-343 (research R3), rule 14 — the ONE "legacy cost-flow sale whose
// supplier debt is its own" branch of the settle queue: a SEND written
// through a cost/price provider before C5 (`supplier_debt_booked = 1`) that
// owes `cost`. Shared by `getUnsettledBySupplier` (open: plus
// `settlement_id IS NULL`) and `getAccountRowsByProvider` (both modes).
const SALE_COST_SETTLE_BRANCH_SQL = `service_type = 'SEND'
             AND cost > 0
             AND supplier_debt_booked = 1`;

/**
 * LIRA-343 — one `financial_services` row of an OMT-account member, as the
 * account row source (`SupplierRepository._accountRows`) reads it in either
 * mode. `supplier_owed` is `SUPPLIER_OWED_EXPR` (0 for the born-settled
 * activity branch); `is_closed` is 1 when the row's own "still open"
 * condition no longer holds (pending branch: `is_settled`; cost-flow
 * branch: `settlement_id`); `shop_day` is `localDayExpr(created_at)`.
 */
export interface FinancialServiceAccountRow {
  id: number;
  provider: string;
  service_type: string;
  currency: string;
  omt_service_type: string | null;
  commission_model: number | null;
  /** LIRA-370 — the creation-time commission estimate (`commission`). */
  commission: number | null;
  created_at: string;
  supplier_owed: number;
  is_closed: number;
  shop_day: string;
  /** Settle table ("See transactions"): the first non-empty of the
   *  customer / sender / receiver name, else null. */
  party_name: string | null;
  /** `reference_number`, `phone_number`, `note`; null when empty. */
  reference: string | null;
  phone: string | null;
  note: string | null;
}

/** LIRA-343 — `null` = the open settle queue; a window = every row with
 *  `created_at` in `[fromUtc, toUtc)`, settled or not. */
export type FinancialServiceAccountWindow = {
  fromUtc: string;
  toUtc: string;
} | null;

/**
 * LIRA-343 T033a — one row of {@link FinancialServiceRepository.getFifoPrefixByProvider}:
 * only what the manual-payment FIFO walk in `FinancialService.getAllByProvider`
 * reads.
 */
export interface FifoPrefixRow {
  id: number;
  service_type: string;
  supplier_owed: number;
  settlement_id: number | null;
  is_refunded: number;
  created_at: string;
}

export class FinancialServiceRepository extends BaseRepository<FinancialServiceEntity> {
  /** Memoized result of {@link _hasSettlementAllocationsTable} — the schema
   *  doesn't change mid-process, so (unlike `_suppliersHasCommissionEligibleColumn`'s
   *  per-call PRAGMA check elsewhere in this file) this one is checked once
   *  per repository instance: getAllByProvider backs the Suppliers page's
   *  Transactions tab, a hot path. */
  private _hasSettlementAllocationsTableCache: boolean | null = null;

  constructor() {
    super("financial_services", { softDelete: false });
  }

  // Override getColumns() to use explicit columns instead of SELECT *
  // LIRA-131: is_refunded/refunded_at are written by
  // TransactionRepository._markSourceRefunded on void/refund but were never
  // projected here, so a refunded financial_services row silently read back
  // as an ordinary live row on the plain read paths (the pending-settlement
  // queries already filtered on it via NOT_REFUNDED_SQL — only the display
  // projection was missing it). getHistory()/getAllByProvider()/findById()/
  // findAll() all share this one method (used by both the IPC
  // `omt:get-history` handler and the REST `GET /api/services/history`
  // route via FinancialService.getHistory -> repo.getHistory), so this one
  // change fixes the read path identically for desktop and web (rule 19).
  protected getColumns(): string {
    return `id, provider, service_type, amount, currency, commission, cost, price, paid_by, paid_amount, paid_currency, client_id, client_name, reference_number, phone_number, sender_name, sender_phone, receiver_name, receiver_phone, sender_client_id, receiver_client_id, omt_service_type, omt_fee, whish_fee, profit_rate, pay_fee, item_key, note, is_settled, settled_at, settlement_id, payment_method_fee, payment_method_fee_rate, created_at, created_by, edited_by, edited_at, partner_id, partner_mode, commission_model, receive_fee_model, is_refunded, refunded_at, ${SUPPLIER_OWED_EXPR} AS supplier_owed`;
  }

  /**
   * LIRA-349 A3 — one record for the debt-detail popup (IPC `omt:get-by-id`
   * and REST `GET /api/services/:id` both read this): the row itself, plus
   * `checkout_items` — every unit of its split checkout — when it is one
   * unit of a multi-unit checkout whose ONE account charge covers them all.
   */
  findWithCheckoutItems(
    id: number,
  ):
    | (FinancialServiceEntity & { checkout_items?: SplitCheckoutItem[] })
    | null {
    const record = this.findById(id);
    if (!record) return null;
    const txnRepo = getTransactionRepository();
    const txn = txnRepo.getBySourceId("financial_services", id);
    const items = txn ? txnRepo.getSplitCheckoutItems(txn.id) : null;
    return items ? { ...record, checkout_items: items } : record;
  }

  // ---------------------------------------------------------------------------
  // Transaction Operations
  // ---------------------------------------------------------------------------

  // resolveFallbackUserId() now lives on BaseRepository (rule 14 — shared by
  // ExchangeRepository, CustomServiceRepository, MaintenanceRepository too).

  /**
   * FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 2 — reads
   * `service_providers` (via `ServiceProviderRepository.getByCode()`) first;
   * the switch below is kept as the offline/missing-row fallback, same shape
   * as `paymentMethodToDrawerName()` (`utils/payments.ts`): try the repo, and
   * on either a thrown error (DB/table unavailable) or a falsy result (no
   * row for this code — deleted, unseeded, or a code the table has never
   * heard of) fall through to the literal map. Characterized byte-for-byte
   * against the pre-phase-2 hardcoded switch by
   * `FinancialServiceRepository.mapDrawerName.characterization.test.ts` —
   * do NOT edit this fallback's return values without re-running that file
   * and confirming it still needs no changes.
   */
  private mapDrawerName(
    provider: CreateFinancialServiceData["provider"],
  ): string {
    try {
      const sp = getServiceProviderRepository().getByCode(provider);
      if (sp) return sp.drawer_name;
    } catch {
      // service_providers not migrated yet / DB unavailable — hardcoded map.
    }
    switch (provider) {
      case "OMT":
        return "OMT_System";
      case "WHISH":
        return "Whish_System";
      case "iPick":
        return "iPick";
      case "Katsh":
        return "Katsh";
      case "WHISH_APP":
        return "Whish_App";
      case "OMT_APP":
        return "OMT_App";
      case "BINANCE":
        return "Binance";
      case "BOB":
      case "OTHER":
      default:
        return "General";
    }
  }

  /**
   * LIRA-387 — the ONE find-or-create of a client from a name + phone for
   * this repository (rule 14): an existing client with that phone is linked;
   * otherwise one is created when `create` is true. Returns undefined when
   * nothing was found and nothing was created.
   */
  private findOrCreateClientByPhone(p: {
    name: string;
    phone: string;
    create: boolean;
    notes: string;
    tenantId: number;
  }): number | undefined {
    const existing = this.db
      .prepare(
        `SELECT id FROM clients WHERE phone_number = ? AND tenant_id = ? LIMIT 1`,
      )
      .get(p.phone, p.tenantId) as { id: number } | undefined;
    if (existing) return existing.id;
    if (!p.create) return undefined;
    const insertResult = this.db
      .prepare(
        `INSERT INTO clients (full_name, phone_number, notes, tenant_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        p.name,
        p.phone,
        p.notes,
        p.tenantId,
        // LIRA-306 FR-021: the event time on an offline replay.
        requestNow(),
      );
    return Number(insertResult.lastInsertRowid);
  }

  /**
   * Resolve (or create) the client to debt-charge for a Binance CUSTOMER_ACCOUNT
   * payment leg, and link the unified transaction row to that client.
   *
   * Throws if name/phone are missing and no clientId is available.
   */
  private resolveBinanceDebtClient(
    data: CreateFinancialServiceData,
    txnId: number,
  ): number {
    let resolvedClientId = data.clientId;
    const tenantId = getCurrentTenantId();
    if (!resolvedClientId) {
      if (!data.clientName?.trim()) {
        throw new Error("Client name is required when paying by debt");
      }
      if (!data.phoneNumber?.trim()) {
        throw new Error("Phone number is required when paying by debt");
      }
      resolvedClientId = this.findOrCreateClientByPhone({
        name: data.clientName,
        phone: data.phoneNumber,
        create: true,
        notes: "Auto-created from Binance debt",
        tenantId,
      });
    }
    if (!resolvedClientId) {
      throw new Error("Could not resolve client for debt");
    }
    this.db
      .prepare(
        `UPDATE transactions SET client_id = ? WHERE id = ? AND tenant_id = ?`,
      )
      .run(resolvedClientId, txnId, tenantId);
    return resolvedClientId;
  }

  /**
   * FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 3 (migration v154):
   * `provider` is no longer a closed Zod enum (packages/core/src/validators/
   * financial.ts's `providerCodeSchema` now only checks shape — non-empty,
   * bounded length, safe charset) — a pure schema has no DB handle, so it
   * cannot confirm the code actually names a configured `service_providers`
   * row for the caller's tenant. This is that membership check, run as the
   * very first thing `createTransaction` does, so a typo surfaces as a
   * clear error instead of either silently resolving to the "General"
   * drawer (`mapDrawerName`'s own fallback, a DIFFERENT and deliberately
   * permissive concern — see that method's doc comment) or a raw
   * SQLITE_CONSTRAINT bubbling out of the INSERT once the new
   * `(tenant_id, provider)` FK (also v154) rejects it.
   *
   * Checks "does this tenant have ANY configured service_providers rows at
   * all" (`getAll()`) rather than "does getByCode(provider) throw" — an
   * earlier version tried the latter and broke every backend test that
   * mocks the whole better-sqlite3 driver generically (e.g.
   * backend/src/services/__tests__/FinancialService.test.ts's
   * `createTrackingMock()`, `.get()`/`.all()` stubbed to always return
   * undefined/[] regardless of the query): that mock is structurally
   * indistinguishable, from a single `getByCode()` call, from "table exists
   * but this tenant genuinely has zero rows" — both return undefined
   * without throwing. `getAll()` resolves the ambiguity: an EMPTY result
   * (no rows for this tenant at all, table missing entirely, or a generic
   * mock stub) means "nothing to validate against yet" — unchecked, same
   * spirit as `mapDrawerName`'s missing/empty fallback — while a
   * NON-EMPTY result that doesn't contain this specific code is a genuine
   * gap worth rejecting. In real production this distinction is moot
   * either way once a tenant is provisioned (migration v153 seeds all 9
   * codes for every existing tenant; `TenantRepository.seedServiceProviders`
   * does the same for every new one), so the residual risk — a
   * hypothetically mis-provisioned tenant with zero rows getting a raw
   * SQLITE_CONSTRAINT from the new FK instead of this clean message — is
   * acceptable; the FK is still the real backstop regardless (rule per the
   * ticket: "the real guard must live in the service layer" applies when FK
   * enforcement is OFF, which it is NOT here — verified `PRAGMA
   * foreign_keys = ON` at both electron-app/main.ts:327 and
   * backend/src/database/connection.ts:68).
   */
  private assertValidProvider(provider: string): void {
    let rows: { code: string }[];
    try {
      rows = getServiceProviderRepository().getAll();
    } catch {
      return; // table missing entirely — not migrated yet, unchecked
    }
    if (rows.length === 0) return; // nothing configured for this tenant — unchecked
    if (!rows.some((r) => r.code === provider)) {
      throw new Error(
        `Invalid provider '${provider}' — no matching Service Provider is configured for this shop. Add it under Settings → Service Providers first.`,
      );
    }
  }

  /**
   * Create a new financial service transaction.
   *
   * Two modes:
   * - **Cost/Price mode** (cost > 0): iPick/Katsh/WishApp/OMT_App with cost outflow,
   *   price inflow, optional DEBT, and real profit tracking.
   * - **Legacy mode** (no cost): OMT/WHISH/BOB/OTHER with signed amount + commission.
   */
  createTransaction(data: CreateFinancialServiceData): {
    id: number;
    drawer: string;
  } {
    this.assertValidProvider(data.provider);
    // LIRA-365 — the same refusal the schema applies (offline replay skips
    // Zod), checked before any other path can answer for it.
    const discountRefusal = financialDiscountRefusal({
      ...data,
      hasPayments: (data.payments?.length ?? 0) > 0,
      total: Math.abs(data.amount) + (data.omtFee ?? data.whishFee ?? 0),
    });
    if (discountRefusal) throw new BusinessRuleError(discountRefusal);
    const legacyDrawerLabel = this.mapDrawerName(data.provider);
    const useCostPriceFlow = data.cost !== undefined && data.cost > 0;
    const tenantId = getCurrentTenantId();
    // LIRA-366: every customer-account charge this entry books carries the
    // cashier's typed note at the end of its debt note (one place, so no
    // branch can forget it; `syncTypedNote` swaps it on a History edit).
    const bookTypedDebt = (
      input: Parameters<typeof bookClientDebtCharge>[1],
    ): void =>
      bookClientDebtCharge(this.db, {
        ...input,
        note: withTypedNote(input.note ?? "", data.typedNote) || input.note,
      });

    return this.db.transaction(() => {
      const currency = data.currency ?? "USD";

      // Payment-Legs Integrity plan (false-reject fix, 2026-07-2x):
      // `stampedExchangeRate` is the server rate-of-record — the reconciliation
      // ANCHOR every reconcileLegs call site in this method passes as
      // `exchangeRate`, alongside `data.tender_exchange_rate` (as
      // `tenderExchangeRate`) — the gate itself (moneyPosting.ts's
      // reconcileLegs/resolveReconciliationRate) prefers the tender rate
      // whenever one was supplied. LIRA-240 (owner decision 2026-09-28)
      // retired the old ±15% band that used to refuse an implausible tender
      // value outright — a payment form must never block on the typed rate.
      // This anchor is UNCHANGED by the owner's 2026-08-08 stamping decision
      // below — only the value written to `transactions.exchange_rate`
      // differs from it now, never the reconciliation math.
      const stampedExchangeRate =
        data.exchangeRate ?? getUsdLbpSellRate(this.db);
      // Owner decision (2026-08-08, repro: buy 89,000 vs. sell 90,000): the
      // `transactions.exchange_rate` stamp reflects what the operator
      // actually tendered, EXACTLY as typed (LIRA-240, 2026-09-28: the old
      // ±15%-band silent fallback to `stampedExchangeRate` was retired).
      // Falls back to `stampedExchangeRate` only when absent — never throws
      // (see `resolveStampedExchangeRate`'s doc).
      const recordExchangeRate = resolveStampedExchangeRate(
        stampedExchangeRate,
        data.tender_exchange_rate,
      );

      const cost = data.cost ?? 0;
      const price = data.price ?? (useCostPriceFlow ? data.amount : 0);
      const paidBy =
        data.serviceType === "RECEIVE" && data.cashoutMethod
          ? data.cashoutMethod
          : data.paidByMethod || "CASH";
      // LIRA-349: the STORED `paid_by` (financial_services.paid_by and
      // metadata_json.paid_by) follows the legs the customer actually used —
      // one leg's method, "MULTI" for two or more — and falls back to the
      // single-method `paidBy` only when no leg was sent. The walk-in
      // Services screen sends `payments[]` and no `paidByMethod`, so an OMT
      // SEND fully on account was stored as "CASH" (tx 13105). Display only:
      // `paidBy` above keeps driving the single-method money fallbacks
      // unchanged. IN legs only — `data.payments` is not partitioned yet at
      // this point, and an OUT change leg is not a way the customer paid
      // (rule 16).
      const paidByLabel = derivePaidByLabel(
        partitionLegs(data.payments).inLegs,
        paidBy,
      );

      // Trusting the client-sent `data.partnerMode` here — instead of
      // re-deriving THROUGH-vs-FOR from
      // `data.provider === partner.system_association` — is acceptable
      // ONLY because the sole UI surface that ever sends "THROUGH"
      // (Services/index.tsx's `selectedPartnerId` branch) can only obtain
      // `partnerId` from a `<PartnerSelector systemFilter={partnerSystem} />`
      // that hard-filters its options to
      // `partner.system_association === systemFilter`
      // (PartnerSelector.tsx:47) and only mounts on the matching tab
      // (`provider === partnerSystem`, Services/index.tsx ~1426). The UI
      // structurally cannot produce a (provider, partnerId) pair whose
      // partner.system_association disagrees with provider, so there is no
      // mismatched case here to catch by re-deriving the mode server-side.
      // This is a client-input-trust decision that holds only as long as
      // that selector stays filtered — see
      // docs/plans/ongoing_plans/PARTNER_DISBURSEMENT_MATRIX.md and the
      // frontend guard test Services.throughPartnerInvariant.test.tsx. No
      // logic change belongs here if that invariant ever breaks — the fix
      // is to derive `partnerMode` before it reaches this repository.
      const isThroughPartner = !!(
        data.partnerId &&
        (!data.partnerMode || data.partnerMode === "THROUGH")
      );
      const isForPartner = !!(data.partnerId && data.partnerMode === "FOR");

      // LIRA-124 (2026-08-10): `skipGeneralDrawer`/`skipSystemDrawer` — the
      // old isForPartner/isThroughPartner drawer-suppression flags — are
      // RETIRED. They used to gate the RECEIVE payout + fee-collection
      // postings further down this method (the fee leg, the wallet-cashout
      // debit, the CASH-cashout `postPayoutLegs` call) under a mental model
      // that stopped being true on 2026-07-30: back when OMT_System/
      // Whish_System was a spendable float held INSIDE the provider's own
      // books (PR #66), "skip the system drawer for THROUGH" meant "don't
      // credit/debit that float — the partner's float moved instead," which
      // was correct. That float was deleted by the Primary Cash Drawer plan;
      // OMT_System/Whish_System is now just the PHYSICAL cash drawer, and the
      // postings these flags gated are the shop's REAL payout to the
      // customer (cash handed over the counter, or a wallet debit) — money
      // that leaves a real drawer regardless of partner mode. The owner's
      // 2026-08-10 rule is explicit: "in all cases yes we hand the customer
      // the cash/or money via other payment methods — we are paying." A
      // THROUGH-partner RECEIVE is, in fact, the ONLY way to RECEIVE on the
      // shop's secondary system at all (walk-in is rejected without a
      // partner, see the guard a few lines below) — so this was not a rare
      // edge case, it was the mandatory path silently understating cash
      // outflow every time it ran.
      //
      // `isForPartner` never reaches those gates in the first place — its own
      // early-return dispatch a few dozen lines down handles disbursement via
      // `processReturnLegs("Partner disbursement")` and returns before this
      // code is reached — so removing these flags changes THROUGH-partner
      // RECEIVE behavior only; FOR-partner and walk-in are byte-for-byte
      // unchanged (proven by the regression guard in
      // FinancialServiceRepository.partner.test.ts).
      //
      // What is NOT retired, and does NOT need a new flag: the actual "our
      // balance with the provider" entity — the auto supplier-ledger TOP_UP
      // booking further down ("Auto-record supplier debt") — was never gated
      // by `skipSystemDrawer` to begin with. It is (and remains) gated by
      // `skipSecondarySupplierLedger` (below, provider !== baseSystem), which
      // already keeps the provider relationship untouched for every
      // secondary-system THROUGH transaction — the two concerns (real payout
      // drawer vs. provider-obligation ledger) were always separate
      // mechanisms; only the payout side was wrongly gated.

      // FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §3 "Also" — close the
      // asymmetry moneyPosting.ts's `assertPartnerIdRequired` doc documents:
      // `isForPartner` above is deliberately gated on `partnerId` (it drives
      // the early FOR-partner dispatch return below, so widening ITS
      // definition would ripple through the whole method) — meaning a bare
      // `partnerMode: "FOR"` with no `partnerId` used to silently fall
      // through to the walk-in dispatch below and run as an ordinary,
      // non-partner transaction. Checked here, gated on `partnerMode` alone
      // (not `isForPartner`), before any row is written — mirrors how
      // Sales/Recharge/Loto already call this same guard.
      if (data.partnerMode === "FOR") {
        assertPartnerIdRequired(data.partnerId);
      }

      // Only the shop's PRIMARY (base) system owes its provider directly. The
      // secondary OMT/WHISH system runs via a partner, whose obligation is
      // captured in partner_ledger — recording it as a supplier debt too
      // double-counts it and pollutes the suppliers/settlement page.
      // Resolved here (rule 14 — the one definition, reused unchanged by the
      // supplier-ledger booking below) so the walk-in-secondary-provider
      // rejection below can run BEFORE any row is written.
      let baseSystem: BaseSystem = "OMT";
      try {
        const baseSystemRow = this.db
          .prepare(
            "SELECT value FROM system_settings WHERE key_name = 'shop_base_system' AND tenant_id = ?",
          )
          .get(tenantId) as { value: string } | undefined;
        if (baseSystemRow?.value === "WHISH") baseSystem = "WHISH";
      } catch {
        // system_settings may be absent in minimal/test schemas — default to OMT.
      }

      // Primary Cash Drawer plan §8.2: the ONE context every
      // resolveServiceCashDrawer call site in this method shares — reuses
      // this same `baseSystem` local (D7 — no second settings read).
      const cashDrawerCtx: ServiceCashDrawerContext = {
        provider: data.provider,
        baseSystem,
      };

      const skipSecondarySupplierLedger =
        (data.provider === "OMT" || data.provider === "WHISH") &&
        data.provider !== baseSystem;

      // Orchestrator default (2026-07-29): a walk-in transaction on the
      // SECONDARY provider (provider !== shop_base_system) with no
      // partnerId used to silently skip the supplier-ledger entry above
      // (skipSecondarySupplierLedger) and book NOTHING anywhere — the
      // obligation vanished into no ledger at all. Reject it outright
      // instead: a secondary-system transfer only makes sense THROUGH a
      // partner (whose partner_ledger entry captures the obligation).
      // Thrown before any INSERT in this method runs, so nothing is written
      // — and even if it weren't first, `this.db.transaction(...)` rolls
      // back every statement executed so far on any throw.
      if (
        (data.provider === "OMT" || data.provider === "WHISH") &&
        data.provider !== baseSystem &&
        !data.partnerId
      ) {
        throw new Error(
          `${data.provider} is the secondary system (shop base system is ${baseSystem}) — a walk-in transaction cannot be booked directly against it; route it through a partner (set partnerId)`,
        );
      }

      // The secondary SYSTEM provider can be reached THROUGH a partner only.
      // FOR-partner means "the partner's customer, OUR system" (that is the
      // Services page's own wording next to the toggle) — and the entire
      // reason a provider is *secondary* is that the shop has no account on
      // its rails, so it cannot run anything FOR anyone there.
      //
      // The UI already enforces this: the "For Partner" toggle renders only
      // when `provider !== partnerSystem`. This guard closes the same hole on
      // the API surface, which matters because REST is directly reachable
      // (rule 19) — and because a FOR-partner RECEIVE on the secondary system
      // booked a supplier obligation against a supplier row that
      // `listSuppliers` deliberately HIDES ("no direct supplier relationship
      // — its obligations live in partner_ledger"), i.e. money real in the
      // database and invisible in the app.
      //
      // SYSTEM providers only. OMT_App / Whish_App / Binance FOR-partner are
      // untouched: those wallets hold money the shop genuinely owns, whichever
      // system is primary.
      if (
        (data.provider === "OMT" || data.provider === "WHISH") &&
        data.provider !== baseSystem &&
        data.partnerMode === "FOR"
      ) {
        throw new BusinessRuleError(
          `${data.provider} is the secondary system (shop base system is ${baseSystem}) — it can be used THROUGH a partner, not FOR one: a FOR-partner transaction runs on the shop's own rails, which it does not have on ${data.provider}`,
        );
      }

      // Session-basket deferred payment: the customer-cash side is owned by the
      // basket recorder (recordBasketPayment), so this transaction must skip its
      // own customer cash-in/out legs, pmFee handling, change, and debt. Internal
      // legs (cost outflow, crypto USDT, OMT/WHISH reserve transfer + system
      // drawer) are still written so the ledger and settlement stay correct.
      const deferPayment = data.deferPayment === true;

      // ═══════════════════════════════════════════════════════════════════════
      // AUTO-CALCULATE COMMISSION FOR OMT SERVICES
      // ═══════════════════════════════════════════════════════════════════════
      let calculatedCommission = data.commission || 0;

      if (data.provider === "OMT" && data.omtServiceType) {
        const serviceType = data.omtServiceType as OmtServiceType;
        if (serviceType === "OMT_WALLET") {
          // OMT Wallet: no fee to customer, shop earns 0.1% of transfer amount
          calculatedCommission = calculateCommission(
            serviceType,
            0,
            data.amount,
          );
        } else if (serviceType === "ONLINE_BROKERAGE") {
          // Flat $3 per transaction
          calculatedCommission = calculateCommission(serviceType, 0);
        } else {
          // Standard OMT services: resolve fee from table or user-entered value,
          // then commission = resolvedFee × commissionRate.
          // If omtFee is explicitly 0, no commission (no fee → no commission).
          const resolvedFee =
            data.omtFee != null
              ? data.omtFee
              : (lookupOmtFee(serviceType, data.amount, currency) ?? 0);
          if (resolvedFee > 0) {
            calculatedCommission = calculateCommission(
              serviceType,
              resolvedFee,
            );
          }
        }
      }

      // ═══════════════════════════════════════════════════════════════════════
      // WHISH SYSTEM: No commission (profit = $0)
      // ═══════════════════════════════════════════════════════════════════════
      if (data.provider === "WHISH") {
        calculatedCommission = 0;
      }

      // For BINANCE with payFee=true, calculate commission if omtFee and omtServiceType provided
      if (
        data.provider === "BINANCE" &&
        data.payFee &&
        data.omtFee &&
        data.omtServiceType
      ) {
        const serviceType = data.omtServiceType as OmtServiceType;
        if (
          serviceType !== "OMT_WALLET" &&
          serviceType !== "ONLINE_BROKERAGE"
        ) {
          calculatedCommission = calculateCommission(serviceType, data.omtFee);
        }
      }

      // ═══════════════════════════════════════════════════════════════════════
      // LIRA-153 — Only-Days credit returns, resolved BEFORE the margin
      // ═══════════════════════════════════════════════════════════════════════
      // An Only-Days sale charges the customer for the card's VALIDITY DAYS
      // only and SMSes the card's credit back to the shop's own line. The shop
      // pays the card's full price to iPick/Katsh, so `cost` below is (and must
      // stay) the GROSS card cost — it is what debits the provider drawer a few
      // hundred lines down, and the shop really did hand over that much.
      //
      // But the credit that comes back is an ASSET the shop keeps. Before this
      // change the margin was a bare `price - cost`, which counted the whole
      // card as spent and none of the credit as recovered: a Katsh mtc 7.58
      // sold for its days booked roughly −570,000 LBP. Owner report
      // 2026-08-29: the Profits page's Mobile Services line went from
      // "96,000 LBP" to "—" after one such sale (the by-module row sums the
      // stamped `transactions.profit_lbp`, and the cell renders any
      // non-positive total as an em dash).
      //
      // So the margin nets the returned credit off the gross cost, valued at R
      // — the shop's cost of $1 of card-embedded credit. Owner decision D2.1
      // (2026-08-29): value the credit ACTUALLY recovered, not the card's face
      // value. The two differ by the SMS transfer haircut, which is a genuine
      // cost of extracting the credit and belongs on this sale.
      //
      // Resolved HERE rather than inside `processTelecomCreditReturn` (which
      // books the drawer leg much later) so both use ONE number — see
      // `resolveTelecomCreditReturns`' doc for why two resolutions would be two
      // chances to disagree. `cost`, the drawer leg and the supplier payable
      // are all untouched by this: only the margin moves.
      const telecomCreditReturnLines: TelecomCreditReturnLine[] =
        data.telecomCreditReturns && data.telecomCreditReturns.length > 0
          ? data.telecomCreditReturns
          : [
              {
                ...(data.itemCategory !== undefined
                  ? { itemCategory: data.itemCategory }
                  : {}),
                ...(data.mobileServiceItemId !== undefined
                  ? { mobileServiceItemId: data.mobileServiceItemId }
                  : {}),
                ...(data.returnedCreditsUsd !== undefined
                  ? { returnedCreditsUsd: data.returnedCreditsUsd }
                  : {}),
              },
            ];

      // LIRA-406: Whish App sells the same alfa/mtc cards and joins the gate,
      // LBP only — prepaid cards are LBP-only there (`isUsdSellable`), so a
      // USD Whish App sale never books a credit return even if a stale field
      // carries one. Katsh / iPick keep their behaviour unchanged.
      const isTelecomResellerApp =
        data.provider === "Katsh" ||
        data.provider === "iPick" ||
        (data.provider === "WHISH_APP" && currency === "LBP");

      const telecomCreditReturns = isTelecomResellerApp
        ? resolveTelecomCreditReturns(telecomCreditReturnLines, (id) =>
            getMobileServiceItemRepository().getById(id),
          )
        : { resolved: [], skipped: [] };

      for (const line of telecomCreditReturns.skipped) {
        financialLogger.warn(
          { line },
          "Only-Days credit return: could not resolve alfa/mtc category — skipping this line",
        );
      }

      const telecomCreditReturnUsd = telecomCreditReturns.resolved.reduce(
        (sum, r) => sum + r.credits,
        0,
      );

      // R is a per-tenant setting (v144, re-anchored to 85,000 by v148's
      // `reanchor_telecom_credit_cost_rate`). Read the tenant's OWN value —
      // never the constant — so a shop that customised it gets its own number;
      // the constant is only the fallback for a minimal/test schema with no
      // `system_settings` table.
      let telecomCreditCostRateLbp = TELECOM_CREDIT_COST_RATE_LBP;
      if (telecomCreditReturnUsd > 0) {
        try {
          const rateRow = this.db
            .prepare(
              "SELECT value FROM system_settings WHERE key_name = 'telecom_credit_cost_rate_lbp' AND tenant_id = ?",
            )
            .get(tenantId) as { value: string } | undefined;
          const parsed = rateRow ? Number(rateRow.value) : NaN;
          if (Number.isFinite(parsed) && parsed > 0) {
            telecomCreditCostRateLbp = parsed;
          }
        } catch {
          // system_settings may be absent in minimal/test schemas — the
          // constant default already covers that.
        }
      }

      // Valued in the transaction's OWN currency. Every live caller sends LBP
      // (KatshForm hard-codes it), but a USD catalog sale would credit USD to
      // the drawer, so converting it to LBP there would be wrong.
      const telecomCreditReturnCredit =
        telecomCreditReturnUsd > 0
          ? currency === "LBP"
            ? telecomCreditReturnValueLbp(
                telecomCreditReturnUsd,
                telecomCreditCostRateLbp,
              )
            : telecomCreditReturnUsd
          : 0;

      const commission = useCostPriceFlow
        ? price - cost + telecomCreditReturnCredit
        : calculatedCommission;

      // COMMISSION_AT_SETTLEMENT_PLAN.md D3 — commission_model is stamped per
      // row at creation, gated on `service_type`/`provider` (rule 14 —
      // `isOmtWhishTransfer` above is the ONE definition of "OMT/WHISH
      // SEND/RECEIVE"; `service_type = 'BILL'` is ALSO what identifies a
      // bill everywhere else in this file: the isPendingSupplierSettlement
      // BILL branch, SUPPLIER_OWED_EXPR's `service_type = 'BILL'` WHEN, and
      // the -20,000 legacy gate below all key off it).
      //
      // Phase 2 (OMT/WHISH gross-payable flip, D1) SHIPPED in this change,
      // in lockstep with the `grossOwedDelta`/`SUPPLIER_OWED_EXPR` flip
      // above: both no longer NET the commission auto-calculated a few
      // lines up (`calculatedCommission`/`commission`) out of the
      // supplier_owed figure for OMT/WHISH SEND/RECEIVE — those rows now
      // owe the provider the GROSS amount (principal + fee), same as a
      // BILL owes nothing until its commission is entered at settlement.
      // So OMT/WHISH SEND/RECEIVE are born commission_model = 1
      // (AT_SETTLEMENT) here too, routing them into the same
      // `_bookCommissionAtSettlement` machinery Phase 0/1 already built for
      // BILLs (`isPendingSupplierSettlement`'s `commission_model = 1`
      // branch already covered this kind generically — see its own doc
      // comment — so no change was needed there, only here and in the two
      // gross-payable definitions).
      //
      // Stamping commission_model = 1 WITHOUT the gross flip (or the flip
      // without widening this stamp) double-subtracts the commission — once
      // inside the payable, once again at settlement. Both halves landed in
      // this one change; see
      // `FinancialServiceRepository.omtCommissionModelGate.test.ts` for the
      // guard (already re-derived to the post-Phase-2 invariant — do not
      // rewrite it; LIRA-164).
      //
      // Every OTHER service_type/provider (BINANCE, BOB, app wallets, OTHER)
      // is still born commission_model = 0 (legacy EMBEDDED) — their
      // commission, if any, is realized immediately at transaction time
      // (spread fees, etc.) and is explicitly OUT of this plan's scope
      // (plan §0).
      const commissionModel: number =
        data.serviceType === "BILL" ||
        isOmtWhishTransfer(data.provider, data.serviceType)
          ? 1
          : 0;

      // D1 cutover (RECEIVE_FEE_MODEL_LEGACY/CUTOVER — see that constant's
      // doc comment). Every NEW OMT/WHISH RECEIVE row is born CUTOVER,
      // unconditionally — same "no partial cutover" discipline commission_
      // model uses above: partner mode, session-basket deferral, none of it
      // changes which formula a row is READ with, only commission_model's
      // own AT_SETTLEMENT/EMBEDDED split does that, and this marker is
      // orthogonal to it. SEND rows (and every other provider) are born
      // LEGACY — the marker is meaningless there and grossOwedDelta/
      // SUPPLIER_OWED_EXPR never consult it outside the RECEIVE branch.
      const receiveFeeModel: number =
        data.serviceType === "RECEIVE" &&
        (data.provider === "OMT" || data.provider === "WHISH")
          ? RECEIVE_FEE_MODEL_CUTOVER
          : RECEIVE_FEE_MODEL_LEGACY;

      // LIRA-112 (D12) — the row's OWN supplier's commission_eligible bit
      // (v151), looked up ONLY for BILL rows (the one kind the predicate's
      // eligibility branch actually consults — OMT/WHISH SEND/RECEIVE and
      // the legacy commission_model=0 branch never read this field, so
      // skipping the lookup for them is correct, not just an optimization).
      // Gated on the same schema-drift guard as the read queries below —
      // defaults to eligible (today's pre-fix behavior) on a hand-rolled
      // test fixture that pre-dates v151.
      const supplierCommissionEligible =
        data.serviceType === "BILL" &&
        this._suppliersHasCommissionEligibleColumn()
          ? ((
              this.db
                .prepare(
                  `SELECT commission_eligible FROM suppliers WHERE provider = ? AND tenant_id = ? LIMIT 1`,
                )
                .get(data.provider, tenantId) as
                | { commission_eligible: number }
                | undefined
            )?.commission_eligible ?? 1) === 1
          : true;

      // Determine settlement status at creation time via the ONE shared
      // predicate (D2) — see its doc comment above for why the old
      // `isOmtOrWhish && commission > 0` marker breaks for new-model rows
      // (commission is entered AT settlement now, so a new-model row is born
      // with commission = 0 and must still be flagged pending by kind, not by
      // a nonzero commission).
      const isPendingSettlement = isPendingSupplierSettlement({
        commission_model: commissionModel,
        provider: data.provider,
        service_type: data.serviceType,
        commission,
        supplierCommissionEligible,
      });
      // LIRA-258 (owner D3, 2026-10-06): a THROUGH-partner transfer on the
      // SECONDARY system never meets a supplier settlement — no supplier
      // posting is written for it (skipSecondarySupplierLedger) and the
      // partner carries the obligation on their tab. Stamping it pending
      // left it in the "awaiting settlement" counts forever (G3).
      const isThroughSecondary =
        isThroughPartner && skipSecondarySupplierLedger;
      const isSettled = isPendingSettlement && !isThroughSecondary ? 0 : 1;
      const settledAt = isSettled ? requestNowIso() : null; // LIRA-306 FR-021

      // 1. Insert the financial_services row
      // Resolve the stored whish_fee: user-entered or auto-looked-up (classic
      // WHISH uses the tier table; WHISH_APP's flat 1% auto-fee is computed by
      // the frontend, so it's stored as-is with no tier fallback here).
      //
      // D1 fix (OWNER_NOTES_2026-09-21.md §2b row 8, proven bug report
      // 2026-09-23): the tier-table fallback used to apply on BOTH SEND and
      // RECEIVE. On SEND that's correct — a classic WHISH SEND fee is
      // genuinely the provider's tier-table charge whether or not the
      // operator retyped it, and nothing downstream of a SEND's whish_fee
      // moves money on its own (the SEND cash leg reads `data.amount`, which
      // the frontend already nets/grosses; the tier value only feeds the
      // gross supplier-ledger booking, which is meant to include it).
      // On RECEIVE the owner's rule (D1) is different: the fee is OPTIONAL
      // and, when charged, is the SHOP's profit collected from the customer
      // at the counter — never a number the backend may invent on the
      // operator's behalf. A blank `whishFee` on RECEIVE must store 0/null,
      // not an auto-filled tier lookup: `resolvedProviderFee` below feeds
      // BOTH the RECEIVE fee-leg (drawer money) and `whishReceiveFeeProfit`
      // (booked profit) directly from this value, so an invented fee here
      // becomes invented cash and invented profit nobody collected. The
      // supplier-ledger booking (`grossOwedDelta`/`SUPPLIER_OWED_EXPR`) does
      // NOT need this guard — a cutover RECEIVE row (`receive_fee_model = 1`,
      // stamped unconditionally for every new OMT/WHISH RECEIVE) already
      // ignores the fee entirely and books the full principal regardless.
      const storedWhishFee =
        data.provider === "WHISH"
          ? data.whishFee != null
            ? data.whishFee
            : data.serviceType === "SEND"
              ? (lookupWhishFee(data.amount) ?? null)
              : null
          : data.provider === "WHISH_APP"
            ? (data.whishFee ?? null)
            : null;

      // f — the provider's per-transfer customer fee, resolved ONCE and
      // shared (rule 14) by: the SEND/RECEIVE cash legs, the RECEIVE
      // customer-fee leg, and the gross supplier-ledger booking
      // (grossOwedDelta) below. Direction-agnostic — OMT/WHISH read the same
      // fee field regardless of serviceType (no SEND-only gate exists on
      // omtFee/whishFee in the validator either). Defaults to 0, which is
      // what makes "f defaults to 0 on RECEIVE" true with no schema change:
      // RECEIVE never had a fee field before this fix, so a RECEIVE payload
      // that omits omtFee/whishFee resolves this to 0 and every downstream
      // formula collapses to its pre-fix shape.
      const resolvedProviderFee =
        data.provider === "OMT"
          ? (data.omtFee ?? 0)
          : data.provider === "WHISH"
            ? (storedWhishFee ?? 0)
            : 0;

      // ═══════════════════════════════════════════════════════════════════
      // D1 cutover (OWNER_NOTES_2026-09-21.md §2b) — hard-reject guards,
      // checked here (right after resolvedProviderFee/calculatedCommission
      // resolve, before every dispatch branch: FOR-partner, THROUGH-partner,
      // deferPayment, walk-in) so no branch can reach a write with a payload
      // shape this rule no longer supports. Never silently reinterpreted —
      // a stale client that still shows "payout x − f" on screen must not
      // have the full x booked behind the operator's back (rule 22's
      // reasoning, applied to a schema field instead of a naming drift).
      //
      // OMT system RECEIVE never takes a fee from the customer. omtFee stays
      // informational (it drives calculatedCommission above) but must not
      // reach either fee-collection shape: `includingFees: true` (nets the
      // fee out of the payout — there is no payout reduction to apply) or a
      // non-empty `feePayments` (there is nothing to collect a leg for).
      if (
        data.provider === "OMT" &&
        data.serviceType === "RECEIVE" &&
        (data.includingFees === true ||
          (data.feePayments && data.feePayments.length > 0))
      ) {
        throw new Error(OMT_RECEIVE_NO_FEE_MESSAGE);
      }

      // OMT_APP RECEIVE has no fee "for now" (owner decision, D1 case #5,
      // reaffirmed 2026-09-25: "OMT App RECEIVE: refuse a fee with the SAME
      // D1 message as OMT system — one constant") — reject a nonzero fee,
      // `includingFees: true`, or a non-empty `feePayments` instead of
      // silently booking one, with the SAME message the OMT-system guard
      // above throws (rule 14 — one constant, not a retyped string). The
      // wallet branch's own fee is `calculatedCommission` (resolved above
      // from `data.commission`), not `resolvedProviderFee` (which only
      // resolves for the SYSTEM providers "OMT"/"WHISH").
      if (
        data.provider === "OMT_APP" &&
        data.serviceType === "RECEIVE" &&
        (Math.abs(calculatedCommission) > 0 ||
          data.includingFees === true ||
          data.feeCollectedSeparately === true ||
          (data.feePayments && data.feePayments.length > 0))
      ) {
        throw new Error(OMT_RECEIVE_NO_FEE_MESSAGE);
      }

      // LIRA-321 — "Customer pays" lines. Same rule as `feePayments` just
      // below: refused here, before every dispatch branch, wherever no branch
      // books them — never silently dropped. Only a walk-in WHISH_APP /
      // OMT_APP / BINANCE RECEIVE (the wallet-transfer branch) books them.
      if (hasCustomerPayments(data)) {
        if (data.feePayments && data.feePayments.length > 0) {
          throw new Error(CUSTOMER_PAYMENTS_WITH_FEE_PAYMENTS_MESSAGE);
        }
        // LIRA-336 phase 2: a THROUGH system RECEIVE with the claim is the
        // one partner shape that takes them (shared predicate, rule 14).
        if (!customerPaymentsPartnerAllowed(data)) {
          throw new Error(CUSTOMER_PAYMENTS_PARTNER_MESSAGE);
        }
        if (data.deferPayment === true) {
          throw new Error(CUSTOMER_PAYMENTS_SESSION_MESSAGE);
        }
        // LIRA-336: an OMT / WHISH system RECEIVE takes them only as change
        // the customer adds — i.e. with the claim (verified further down).
        const addedChangeOnSystemReceive =
          CUSTOMER_PAYMENTS_ADDED_CHANGE_PROVIDERS.includes(data.provider) &&
          hasAddedChange(data);
        if (
          data.serviceType !== "RECEIVE" ||
          !(
            CUSTOMER_PAYMENTS_PROVIDERS.includes(data.provider) ||
            addedChangeOnSystemReceive
          ) ||
          useCostPriceFlow
        ) {
          throw new Error(CUSTOMER_PAYMENTS_ONLY_ON_APP_RECEIVE_MESSAGE);
        }
        if (
          data.feeCollectedSeparately === true &&
          data.includingFees === true
        ) {
          throw new Error(CUSTOMER_PAYMENTS_FEE_MODE_MESSAGE);
        }
      } else if (
        (data.customer_waived_amount ?? 0) > 0 ||
        data.feeCollectedSeparately === true
      ) {
        throw new Error(CUSTOMER_PAYMENTS_REQUIRED_MESSAGE);
      }

      // ═══════════════════════════════════════════════════════════════════
      // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §6bis findings 1/2/4/5 — the
      // REPOSITORY is the single authoritative enforcement layer for
      // `feePayments[]`. Checked HERE — right after `resolvedProviderFee`
      // resolves, before the PFT-3b FOR-partner early return (~:1464 below)
      // — so EVERY dispatch branch (FOR-partner, THROUGH-partner,
      // deferPayment, legacy walk-in) hits the same guard before a single
      // row is written. Previously the only gate lived inside the RECEIVE
      // fee-leg block itself (`!deferPayment && !receiveFeeIncluded &&
      // receiveFeeAmt > 0 && !skipSystemDrawer`); every path where that
      // compound condition was false silently discarded `feePayments` —
      // success returned, no booking, no reconcile — which is exactly the
      // adversarial-review defect class. That inner gate stays (belt and
      // braces — LIRA-124 dropped its `!skipSystemDrawer` clause, see that
      // site, but `!deferPayment && !receiveFeeIncluded && receiveFeeAmt > 0`
      // remains); this is the one that actually rejects instead of dropping.
      if (data.feePayments && data.feePayments.length > 0) {
        // LIRA-336 phase 2 (T023 d): FOR only. A THROUGH RECEIVE's fee lines
        // (the Services screen sends them with the THROUGH partnerId) are
        // booked by `bookFeeCollectionLegs` like a walk-in's — the
        // single-leg note below described the refusal this lifts.
        if (isForPartner) {
          // Covers BOTH partner modes: FOR (PFT-3b dispatch never reads
          // feePayments at all) and THROUGH. LIRA-124 removed the
          // `skipSystemDrawer` gate from the fee leg further down — THROUGH
          // now DOES collect a single synthesized fee leg on the cashout
          // method — but the SPLIT shape (`feePayments[]`, multiple legs
          // across different methods) stays rejected for every partner
          // transaction: a THROUGH RECEIVE's fee still only ever posts via
          // the single-leg legacy fallback below, never `bookFeeCollectionLegs`.
          // Widening that is a separate, un-asked-for feature, not this fix.
          throw new Error(
            "feePayments cannot be used on a partner transaction — the partner handles the fee",
          );
        }
        if (data.deferPayment === true) {
          throw new Error(
            "feePayments is not supported in a session basket — the pooled basket payment collects the fee",
          );
        }
        // Phase D (BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 / owner decision Q7,
        // 2026-08-06): app wallets (OMT_APP/WHISH_APP) reach this guard too
        // now. `resolvedProviderFee` above is ALWAYS 0 for them — it only
        // resolves omtFee/whishFee for the SYSTEM providers "OMT"/"WHISH"
        // (see its own comment a few lines up) — so the fee-presence check
        // must read the app wallet's OWN fee field instead. The app form
        // already sends `omtFee`/`whishFee` for display/persistence even
        // though the wallet's profit is carried by `commission` (unchanged
        // contract). §10.2: BINANCE is now wired the same way — its payload
        // builder in the Recharge crypto form (`Recharge/index.tsx`) was the
        // only blocker and has since landed (carrier-lines workstream), so
        // BINANCE mode C ("customer pays the RECEIVE fee separately, over
        // the counter, via any payment method") is live. Any OTHER provider
        // not yet wired for counter-collected fees still falls into the
        // named rejection below.
        if (
          data.provider !== "OMT" &&
          data.provider !== "WHISH" &&
          data.provider !== "OMT_APP" &&
          data.provider !== "WHISH_APP" &&
          data.provider !== "BINANCE"
        ) {
          throw new Error(
            `feePayments is not yet supported for ${data.provider}`,
          );
        }
        // BINANCE has no `omtFee`/`whishFee` field of its own — its
        // customer-facing fee is `calculatedCommission` (resolved above,
        // mutated by the BINANCE `payFee` branch when applicable). This MUST
        // match exactly what the wallet-transfer branch below computes as
        // `fee` (`Math.abs(calculatedCommission)`) — one resolution, two
        // consumers, rule 14.
        const feePresenceSource =
          data.provider === "OMT_APP"
            ? (data.omtFee ?? 0)
            : data.provider === "WHISH_APP"
              ? (data.whishFee ?? 0)
              : data.provider === "BINANCE"
                ? Math.abs(calculatedCommission)
                : resolvedProviderFee;
        if (
          data.serviceType !== "RECEIVE" ||
          data.includingFees === true ||
          !(feePresenceSource > 0)
        ) {
          throw new Error(
            "feePayments requires a fee-on-top RECEIVE with a non-zero omtFee/whishFee",
          );
        }
      }

      // Row amount before any LIRA-319 extra (hoisted above the extra
      // checks, which cap the extra against it — rule 14, one formula).
      //
      // App-wallet SEND (OMT_APP / WHISH_APP): the row carries the TOTAL the
      // customer is charged (transfer + fee), not the bare transfer. This
      // matches recharge (row amount = customer-paid price) and app-wallet
      // RECEIVE (data.amount is already the gross wallet inflow incl. fee) —
      // a $20+$2-fee SEND used to read "↓ $20" in the table while the
      // customer owed $22. Profit reports are unaffected (fsRevenue reads the
      // financial_services row, not this amount). Binance is excluded: its
      // `currency` is USDT so its amount fields are 0 and the summary carries
      // the figure.
      const isAppWalletSend =
        (data.provider === "OMT_APP" || data.provider === "WHISH_APP") &&
        data.serviceType === "SEND";

      // D1.1 (owner decision 2026-08-29, "show the cash that crossed the
      // counter"): a plain OMT/WHISH SEND's row must carry the GROSS the
      // customer handed over — principal + the provider's customer fee `f`
      // (`resolvedProviderFee`, resolved once above and reused here, rule 14
      // — the SAME term the SEND cash leg's `totalCollected` and
      // `grossOwedDelta`'s supplier-ledger booking below both use) — never
      // the bare transfer principal alone. `useCostPriceFlow` is excluded:
      // those rows stamp `price`, not `unifiedAmount`, a few lines down.
      //
      // Both fee modes reduce to the IDENTICAL expression, so no
      // `includingFees` branch is needed here (mirrors the SEND branch's own
      // `totalCollected` comment a few hundred lines down, which this must
      // stay in lockstep with):
      //   fee ON TOP  (customer hands x+f): `data.amount` IS the transfer
      //     principal x (nothing pre-netted) → x + f = the gross handed over.
      //   fee INCLUDED (customer hands x; transfer nets to x−f): the
      //     frontend pre-nets `data.amount` to the transfer principal (x−f)
      //     before this repository ever sees it → (x−f) + f = x = the gross
      //     handed over.
      // Worked example (x=100, f=5): fee-included → data.amount=95, row=100;
      // fee-on-top → data.amount=100, row=105 — matching the ticket exactly.
      //
      // RECEIVE is DELIBERATELY left untouched here: the owner's "cash the
      // customer handed over" language describes a SEND. A RECEIVE customer
      // receives a payout and (fee-on-top only) hands over just the fee, not
      // the transfer — grossing it up the same way would SHRINK a
      // fee-included RECEIVE's row (net of the fee) instead of growing it, a
      // materially different, un-requested change. Flagged as an open
      // question in this ticket's report, not decided here.
      const isPlainSystemSend =
        (data.provider === "OMT" || data.provider === "WHISH") &&
        data.serviceType === "SEND" &&
        !useCostPriceFlow;
      const unifiedAmount = isAppWalletSend
        ? data.amount + Math.abs(commission)
        : isPlainSystemSend
          ? data.amount + resolvedProviderFee
          : data.amount;

      // ═══════════════════════════════════════════════════════════════════
      // LIRA-319 — the extra charge. Its own field: it raises what the
      // customer's legs must cover (every reconcile below adds it to the
      // PRE-extra total the caller sent, `checkoutTotal` included), the
      // single-payment drawer / debt fallbacks and the row's `amount_*`, and
      // is stamped on `extra_usd/lbp`. It never touches `data.amount`,
      // `price`, the provider fee or `commission`, so the profit stamp, the
      // supplier ledger (`grossOwedDelta`) and the partner ledger
      // (`partnerOwedDelta`) stay exactly what they are without it — the
      // extra is shop money in the drawer of the method the customer used
      // (FR-004). Checked here, before the first INSERT, so a refusal writes
      // nothing.
      // ═══════════════════════════════════════════════════════════════════
      const extraUsd = data.extra_usd ?? 0;
      const extraLbp = data.extra_lbp ?? 0;
      if (extraUsd < 0 || extraLbp < 0) {
        throw new BusinessRuleError("The extra can't be negative.");
      }
      const hasExtra = extraUsd > 0 || extraLbp > 0;
      // The currency the customer settles this checkout in: the non-zero
      // `checkoutTotal` bucket when the caller sent one, else the cash side
      // (Binance's crypto is USDT; its cash side is USD).
      const extraCashCurrency = data.provider === "BINANCE" ? "USD" : currency;
      const extraCurrency: "USD" | "LBP" | null = data.checkoutTotal
        ? data.checkoutTotal.usd > 0 && !(data.checkoutTotal.lbp > 0)
          ? "USD"
          : data.checkoutTotal.lbp > 0 && !(data.checkoutTotal.usd > 0)
            ? "LBP"
            : null
        : extraCashCurrency === "USD" || extraCashCurrency === "LBP"
          ? extraCashCurrency
          : null;
      if (hasExtra) {
        if (data.serviceType === "RECEIVE") {
          throw new BusinessRuleError(NO_EXTRA_ON_PAYOUT_MESSAGE);
        }
        if (data.partnerMode === "FOR") {
          throw new BusinessRuleError(NO_EXTRA_FOR_PARTNER_MESSAGE);
        }
        if (deferPayment) {
          throw new BusinessRuleError(EXTRA_ON_SESSION_ITEM_MESSAGE);
        }
        if (!useCostPriceFlow && data.serviceType !== "SEND") {
          throw new BusinessRuleError(
            "An extra can only be added to a sale or a send.",
          );
        }
        const hasInLegs = !!data.payments && data.payments.length > 0;
        // Single-payment fallbacks post in the cash currency only, so with
        // no legs the extra must be in it too.
        const allowed = hasInLegs ? extraCurrency : extraCashCurrency;
        const wrongCurrency =
          (extraUsd > 0 && extraLbp > 0) ||
          (allowed === "USD" && extraLbp > 0) ||
          (allowed === "LBP" && extraUsd > 0) ||
          (allowed !== "USD" && allowed !== "LBP" && allowed !== null);
        if (wrongCurrency) {
          throw new BusinessRuleError(
            `The extra must be in ${allowed === "LBP" ? "LBP" : "USD"}, the currency of this payment.`,
          );
        }
        // FR-006 cap: the extra may not exceed what the customer owes
        // before it (same total the reconcile checks, pre-extra).
        const rate = stampedExchangeRate > 0 ? stampedExchangeRate : 1;
        const inExtraCurrency = (usd: number, lbp: number): number =>
          extraUsd > 0 ? usd + lbp / rate : usd * rate + lbp;
        const preExtraNative = useCostPriceFlow
          ? price
          : data.provider === "BINANCE"
            ? Math.abs(data.amount) + Math.abs(commission)
            : unifiedAmount;
        const preExtraTotal = data.checkoutTotal
          ? inExtraCurrency(data.checkoutTotal.usd, data.checkoutTotal.lbp)
          : extraCashCurrency === "LBP"
            ? inExtraCurrency(0, preExtraNative)
            : inExtraCurrency(preExtraNative, 0);
        const extraNative = extraUsd > 0 ? extraUsd : extraLbp;
        const tolerance = extraUsd > 0 ? 1e-9 : 0.5;
        if (extraNative > preExtraTotal + tolerance) {
          throw new BusinessRuleError(EXTRA_ABOVE_TOTAL_MESSAGE);
        }
      }
      /** The extra in one posting currency (0 for any other). */
      const extraIn = (cur: string): number =>
        cur === "USD" ? extraUsd : cur === "LBP" ? extraLbp : 0;
      /** A PRE-extra expected total plus the extra, per currency. */
      const withExtra = (t: { usd: number; lbp: number }) => ({
        usd: t.usd + extraUsd,
        lbp: t.lbp + extraLbp,
      });

      const pmFee = data.paymentMethodFee ?? 0;
      const pmFeeRate = data.paymentMethodFeeRate ?? null;

      // Derive what the customer actually paid (amount + currency).
      // - Multi-payment lines, single currency  → sum + that currency
      // - Multi-payment lines, mixed currencies → null/null (caller must read payment legs)
      // - No payments array (legacy)            → service price in service currency
      let paidAmount: number | null;
      let paidCurrency: string | null;
      if (data.payments && data.payments.length > 0) {
        const currencies = new Set(data.payments.map((p) => p.currencyCode));
        if (currencies.size === 1) {
          paidAmount = data.payments.reduce((s, p) => s + p.amount, 0);
          paidCurrency = data.payments[0].currencyCode;
        } else {
          paidAmount = null;
          paidCurrency = null;
        }
      } else {
        paidAmount = price > 0 ? price : data.amount;
        paidCurrency = currency;
      }

      // Determine primary client info for backward compatibility
      // For SEND: primary client is sender; for RECEIVE: primary client is receiver
      const primaryClientId =
        data.serviceType === "SEND"
          ? data.senderClientId || data.clientId
          : data.receiverClientId || data.clientId;
      const primaryClientName =
        data.serviceType === "SEND"
          ? data.senderName || data.clientName
          : data.receiverName || data.clientName;
      const primaryClientPhone =
        data.serviceType === "SEND"
          ? data.senderPhone || data.phoneNumber
          : data.receiverPhone || data.phoneNumber;

      const stmt = this.db.prepare(`
        INSERT INTO financial_services (
          provider, service_type, amount, currency,
          commission, cost, price, paid_by, paid_amount, paid_currency, client_id,
          client_name, reference_number, phone_number,
          sender_name, sender_phone, receiver_name, receiver_phone,
          sender_client_id, receiver_client_id,
          omt_service_type, omt_fee, whish_fee, profit_rate, pay_fee,
          item_key, note, is_settled, settled_at,
          payment_method_fee, payment_method_fee_rate, commission_model,
          receive_fee_model, tenant_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const result = stmt.run(
        data.provider,
        data.serviceType,
        data.amount,
        currency,
        commission,
        cost,
        price,
        paidByLabel,
        paidAmount,
        paidCurrency,
        primaryClientId || null,
        primaryClientName || null,
        data.referenceNumber || null,
        primaryClientPhone || null,
        data.senderName || null,
        data.senderPhone || null,
        data.receiverName || null,
        data.receiverPhone || null,
        data.senderClientId || null,
        data.receiverClientId || null,
        data.omtServiceType || null,
        // `?? null` not `|| null`: an explicit `omtFee: 0` (the cashier
        // typed "0" to waive the fee — owner decision, 2026-10-02) must
        // persist as 0, not collapse to NULL the same way an omitted fee
        // does. Every reader of this column already does `COALESCE(omt_fee,
        // 0)` so this was functionally masked, but it is still the same
        // 0-as-missing defect class the SEND validator fix (above) closes —
        // the stored row should reflect what was actually entered.
        data.omtFee ?? null,
        storedWhishFee,
        data.profitRate || null,
        data.payFee ? 1 : 0,
        data.itemKey || null,
        // LIRA-366: the typed note, else today's note.
        data.typedNote?.trim() || data.note || null,
        isSettled,
        settledAt,
        pmFee,
        pmFeeRate,
        commissionModel,
        receiveFeeModel,
        tenantId,
        // LIRA-306 FR-021: the event time on an offline replay.
        data.transaction_time ?? requestNow(),
      );
      const id = Number(result.lastInsertRowid);

      // Store partner_id and partner_mode on the record if provided
      if (data.partnerId) {
        this.db
          .prepare(
            `UPDATE financial_services SET partner_id = ?, partner_mode = ? WHERE id = ? AND tenant_id = ?`,
          )
          .run(data.partnerId, data.partnerMode || "THROUGH", id, tenantId);
      }

      // The unified transaction, every payment leg, and any debt_ledger row
      // below are all stamped with `createdBy` and all carry a FK to
      // users(id) that the app enforces (main.ts: PRAGMA foreign_keys=ON).
      // Hardcoding 1 threw "FOREIGN KEY constraint failed" (surfaced as
      // "Statement execution failed") on any DB whose admin isn't user 1.
      // Prefer the acting user; fall back to a real user id, never a literal.
      const createdBy = data.userId ?? this.resolveFallbackUserId();
      const note = data.note || null;

      // Resolve primary client ID: look up by phone number if not provided
      let resolvedPrimaryClientId = primaryClientId;
      // The row's customer — ONE rule shared with the History edit.
      const { phone: primaryPhone, name: primaryName } =
        financialServicePrimaryParty(data);

      if (!resolvedPrimaryClientId && primaryName) {
        if (primaryPhone) {
          // Link an existing client by phone, else auto-create one — unless
          // the page said not to ("Save as client" unchecked, shop-day
          // 2026-10-16). Callers that never offer the choice send nothing
          // and keep auto-creating. LIRA-387: an account line overrides the
          // opt-out — it cannot be booked without a client (a RECEIVE to a
          // new receiver's account used to fail here).
          resolvedPrimaryClientId = this.findOrCreateClientByPhone({
            name: primaryName,
            phone: primaryPhone,
            create: data.saveAsClient !== false || chargesCustomerAccount(data),
            notes: "Auto-created from OMT/WHISH service",
            tenantId,
          });
        } else {
          // No phone — try to find existing client by name
          const existing = this.db
            .prepare(
              `SELECT id FROM clients WHERE full_name = ? AND tenant_id = ? LIMIT 1`,
            )
            .get(primaryName, tenantId) as { id: number } | undefined;
          if (existing) {
            resolvedPrimaryClientId = existing.id;
          }
        }
      }

      // Create unified transaction row — amount = `unifiedAmount` (defined
      // above, before the LIRA-319 extra checks) + the extra.

      // D1 cutover (OWNER_NOTES_2026-09-21.md §2b) — a Whish system RECEIVE
      // fee, when the operator charges one, is the SHOP's own profit (unlike
      // OMT, which never takes one at all — see the hard-reject guards
      // above). Realized IMMEDIATELY, unlike `commission` above (which stays
      // deferred to settlement for a commissionModel === 1 row — the two are
      // separate concepts kept deliberately apart: `commission` is OMT/
      // Whish's own settlement-time cut, `resolvedProviderFee` here is what
      // the shop charged ITS customer at the counter, on top or deducted,
      // either way). Zero for OMT (fee never collected) and zero whenever
      // the operator didn't charge one (`resolvedProviderFee` defaults to
      // 0). FOR-partner never reaches this: no cash crosses the shop's own
      // counter for a FOR-partner RECEIVE (obligations only — see the
      // isForPartner dispatch below), so there is no fee for the shop to
      // keep. useCostPriceFlow is excluded defensively — a system RECEIVE
      // transfer never takes that branch.
      const whishReceiveFeeProfit =
        data.provider === "WHISH" &&
        data.serviceType === "RECEIVE" &&
        !useCostPriceFlow &&
        !isForPartner
          ? resolvedProviderFee
          : 0;

      // LIRA-258 (owner D7, 2026-10-06): on a THROUGH-partner transfer on
      // the secondary system the amount is what the partner told the shop
      // to collect (owed to the partner) and the fee is the shop's OWN fee,
      // 100% profit. The model-1 rule "stamp 0, recognise at supplier
      // settlement" never fires for these rows (no settlement), so the fee
      // was never counted (G32). A WHISH RECEIVE fee is already stamped by
      // whishReceiveFeeProfit; OMT RECEIVE takes no fee.
      const throughSecondaryFeeProfit =
        isThroughSecondary && data.serviceType === "SEND"
          ? resolvedProviderFee
          : 0;

      // LIRA-321: the part of the customer's lines the shop forgave, in the
      // cash currency. FR-012 / rule 14: booked as its own WAIVED_SHORTFALL
      // sibling by the shared writer (`bookForgivenShortfallSibling`, the
      // same row Exchange books) right after `bookCustomerLegs` verifies it
      // (cap, never more than what is missing) — NOT taken off this row's
      // profit stamp, so the fee profit stays the full fee and the forgive
      // shows on the Profits "Waived" line. Reversal owner (rule 20): the
      // parent's void/refund cascade (`_cascadeWaivedShortfallSiblingVoid`).
      const customerWaived = hasCustomerPayments(data)
        ? Math.max(0, data.customer_waived_amount ?? 0)
        : 0;

      // LIRA-329 — the partner's name, read once: the For-Partner client
      // label below and the transfer's details both use it (rule 14).
      const partnerName = data.partnerId
        ? (
            this.db
              .prepare(
                `SELECT name FROM partners WHERE id = ? AND tenant_id = ?`,
              )
              .get(data.partnerId, tenantId) as { name: string } | undefined
          )?.name
        : undefined;
      // LIRA-329 phase 3 — an OMT/Whish SYSTEM transfer keeps every field
      // the cashier entered (`omt_whish_transfer`), how it was paid, and
      // the customer's name and phone on the row itself. Other
      // financial-service kinds follow in phase 4. A session-basket item
      // (`deferPayment`) gets the same details but no payment snapshot —
      // the basket owns its money; a For-Partner row has no counter payment.
      //
      // LIRA-329 phase 4 — the same for every Mobile Recharge kind (catalog
      // sale, provider bill, wallet transfer, crypto) through ONE dispatcher
      // (`buildFinancialServiceDetails`). A session-basket item records the
      // session that paid for it instead of payment lines of its own.
      const serviceDetails = buildFinancialServiceDetails(data, {
        useCostPriceFlow,
        price,
        currency,
        partnerName,
      });
      // A RECEIVE hands the customer money (a payout) — except a cost/price
      // catalog checkout, which is a customer payment whatever its service
      // type. Read by the payment snapshot here and the payout rules below.
      const isReceivePayout =
        data.serviceType === "RECEIVE" && !useCostPriceFlow;
      const transferSnapshot =
        !serviceDetails || isForPartner
          ? undefined
          : deferPayment
            ? buildPaymentSnapshot({ sessionId: data.paid_in_session })
            : buildPaymentSnapshot({
                flow: isReceivePayout ? "PAYOUT" : "IN",
                payments: data.payments,
                feePayments: data.feePayments,
                customerPayments: data.customerPayments,
                keptChange: {
                  usd: data.kept_change_usd,
                  lbp: data.kept_change_lbp,
                },
              });

      const txnId = getTransactionRepository().createTransaction({
        type: TRANSACTION_TYPES.FINANCIAL_SERVICE,
        source_table: "financial_services",
        source_id: id,
        user_id: createdBy,
        // LIRA-319: plus the extra (what the customer owes and pays); the
        // profit stamp below never includes it — it is reported from
        // extra_usd/lbp (research R2).
        amount_usd:
          (useCostPriceFlow
            ? currency === "USD"
              ? price
              : 0
            : currency === "USD"
              ? unifiedAmount
              : 0) + extraUsd,
        amount_lbp:
          (useCostPriceFlow
            ? currency === "LBP"
              ? price
              : 0
            : currency === "LBP"
              ? unifiedAmount
              : 0) + extraLbp,
        extra_usd: extraUsd,
        extra_lbp: extraLbp,
        // Commission (service currency) + kept change (T3, tender-native).
        //
        // LIRA-158_COMMISSION_REPORTING_PLAN.md §1.1b / §2 (D14, option C) —
        // the commission TERM only is zeroed for an AT_SETTLEMENT row
        // (`commissionModel === 1`) so it isn't double-counted once more at
        // settlement time, when `SupplierRepository.ts`'s settlement stamp
        // now recognises the operator-ENTERED figure on the
        // SUPPLIER_SETTLEMENT transaction instead (period re-assigned to the
        // settlement day, D7). The two writes are one interlock, not two
        // independent fixes: this half alone would silently delete a
        // model-1 row's commission with nothing to replace it; widening the
        // settlement stamp alone (without this half) would double it, since
        // `fs.is_settled` flipping to 1 and this stamp both keep contributing
        // once settlement books its own row.
        //
        // `!useCostPriceFlow` is the other half of the gate and is NOT
        // optional. `commission` here is the ternary at :1448-1450 —
        // `useCostPriceFlow ? price - cost + telecomCreditReturnCredit :
        // calculatedCommission`. On the cost/price branch it is a MARGIN
        // earned at transaction time, not a supplier-commission estimate
        // deferred to settlement, and every BILL row is commissionModel = 1
        // (:1489-1493) AND takes that branch (all three submission sites send
        // cost = price, KatshForm.tsx:1272-1273/:1404-1405/:1778-1779) — so
        // the overlap between "AT_SETTLEMENT" and "cost/price margin" is the
        // NORMAL case, not an edge case. A bill's margin only evaluates to 0
        // today because cost happens to equal price; without this half, the
        // first bill ever priced above cost has its margin silently deleted
        // from profit. The rule that generates the whole gate: zero only the
        // value that came from `calculatedCommission`.
        //
        // Migration v161 already applied this SAME predicate
        // (`commission_model = 1 AND COALESCE(fs.cost, 0) = 0`) to rows
        // posted before this change shipped — this is that predicate's
        // write-time twin, kept in lockstep going forward.
        //
        // `kept_change` stays UNCONDITIONAL in both legs — it is a separate
        // money concept (guarded by lira-108-keep-change-modules.spec.ts) and
        // must survive regardless of how the commission term is gated.
        profit_usd:
          (commissionModel === 1 && !useCostPriceFlow
            ? 0
            : currency === "USD"
              ? commission
              : 0) +
          (data.kept_change_usd ?? 0) +
          (currency === "USD"
            ? whishReceiveFeeProfit + throughSecondaryFeeProfit
            : 0),
        profit_lbp:
          (commissionModel === 1 && !useCostPriceFlow
            ? 0
            : currency === "LBP"
              ? commission
              : 0) +
          (data.kept_change_lbp ?? 0) +
          (currency === "LBP"
            ? whishReceiveFeeProfit + throughSecondaryFeeProfit
            : 0),
        client_id: resolvedPrimaryClientId ?? null,
        // For-partner services label the row with the partner (owner ask: the
        // transactions table shows "<partner> [partner]" in the client column).
        // LIRA-329: a walk-in row carries the customer's own name and phone
        // (sender on a SEND, receiver on a RECEIVE) — every kind with
        // details; a shape with no kind keeps today's empty columns.
        client_name: isForPartner
          ? `${partnerName ?? `#${data.partnerId}`} [partner]`
          : serviceDetails
            ? primaryName || null
            : null,
        client_phone:
          !isForPartner && serviceDetails && primaryName
            ? primaryPhone || null
            : null,
        ...(serviceDetails ? { details: serviceDetails } : {}),
        ...(transferSnapshot ? { payment_snapshot: transferSnapshot } : {}),
        // ONE summary builder shared with the History edit (rules 14/31 —
        // `updateMetadata` rewrites this line when a name is corrected).
        summary: buildFinancialServiceSummary({
          provider: data.provider,
          serviceType: data.serviceType,
          amount: data.amount,
          currency,
          primaryName,
          providerFee: resolvedProviderFee,
          useCostPriceFlow,
          note,
          commission,
          paidAmount,
          paidCurrency,
        }),
        metadata_json: {
          provider: data.provider,
          service_type: data.serviceType,
          amount: data.amount,
          currency,
          commission,
          cost,
          price,
          paid_by: paidByLabel,
          paid_amount: paidAmount,
          paid_currency: paidCurrency,
          item_key: data.itemKey,
          ...(hasExtra ? { extra_usd: extraUsd, extra_lbp: extraLbp } : {}),
          // LIRA-413 US3 (FR-015): the fee-view line's Discount / Extra
          // (only with `payout_adjustment`). The claim is verified by the
          // cashout branch below or the whole write rolls back.
          ...payoutAdjustmentMeta(data),
          // CARRIER_LEGS_VOID_ASYMMETRY.md (design B+): multi-unit split
          // checkouts (KatshForm bills / FinancialForm catalog units) stamp
          // these so the generic void/refund guard can detect and block a
          // single-unit void, and voidCheckoutGroup can find every sibling.
          // Absent on single-unit checkouts (no metadata noise).
          ...(data.split_group
            ? {
                split_group: data.split_group,
                split_role: data.split_role,
                split_units: data.split_units,
              }
            : {}),
        },
        // Stamped rate-of-record — `recordExchangeRate`, which reflects the
        // operator's tendered rate EXACTLY as typed (owner decision
        // 2026-08-08, unbanded since LIRA-240 2026-09-28), else falls back to
        // `stampedExchangeRate` (see the field's doc and the comment at this
        // method's top). The RECONCILIATION anchor below is unaffected —
        // every `reconcileLegs`/`postPayoutLegs` call in this method still
        // passes `exchangeRate: stampedExchangeRate`, never this value.
        exchange_rate: recordExchangeRate,
        transaction_time: data.transaction_time,
      });

      // insertPayment / upsertBalanceDelta are shared wrapper objects used by
      // ~50 call sites throughout this transaction. Rather than touch every
      // call site to thread `tenant_id` through, each is wrapped so the
      // existing `.run(...)` call sites (all money-flow control logic —
      // untouched) transparently carry the current tenant. CQ-3: the SQL
      // itself now lives in the shared moneyPosting helpers, called from
      // inside these same wrappers — every call site below is unchanged.
      const insertPayment = {
        run: (
          transactionId: number,
          method: string,
          drawerName: string,
          currencyCode: string,
          amount: number,
          note: string | null,
          createdBy: number,
        ) =>
          insertPaymentRow(this.db, {
            transactionId,
            method,
            drawerName,
            currencyCode,
            amount,
            note,
            createdBy,
            tenantId,
          }),
      };

      const upsertBalanceDelta = {
        run: (drawerName: string, currencyCode: string, balance: number) =>
          applyDrawerDelta(this.db, {
            drawerName,
            currencyCode,
            delta: balance,
            tenantId,
          }),
      };

      // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4, rule 14 — the ONE per-leg
      // fee-collection booking loop, shared by the system OMT/WHISH RECEIVE
      // branch (Phase A, ~:2712 below) and the app-wallet OMT_APP/WHISH_APP
      // RECEIVE mode-C branch (Phase D, owner decision Q7 2026-08-06: "the
      // customer can pay the fee separately in different payment methods").
      // Reconciles `feePayments` (S2 hard-reject) against the transaction's
      // OWN fee, then books each leg:
      //  - CUSTOMER_ACCOUNT  → `bookClientDebtCharge('Service Debt')`
      //    (requires a resolved client — rule 20: already in
      //    MODULE_DEBT_TRANSACTION_TYPES, so the generic `_cancelDebt`
      //    reversal covers it, no new charge type needed).
      //  - Drawer-affecting  → payment row + drawer delta via
      //    `resolveServiceCashDrawer`, which correctly falls through to
      //    `paymentMethodToDrawerName` for app-wallet transactions
      //    ("OMT_APP" !== ctx.baseSystem ever, so the fee never misroutes
      //    into the PCD — verified against the resolver's own doc, not
      //    assumed).
      //  - Anything else (e.g. GIFT_CARD) → hard-reject. `reconcileLegs`
      //    already counted the leg toward the fee total, so silently
      //    dropping the booking would pass reconciliation while nothing
      //    collects the fee — the phantom-fee bug class (plan §2 bug 1)
      //    reintroduced inside a new path.
      const bookFeeCollectionLegs = (params: {
        feePayments: NonNullable<CreateFinancialServiceData["feePayments"]>;
        feeAmount: number;
        currency: string;
        provider: string;
        noteSuffix: string;
        contextLabel: string;
        /** LIRA-336 (research R5) — change the customer added inside the fee
         *  lines (Whish system receive with the fee paid on top), already
         *  verified by `resolveAddedChange`, in `currency`. The lines then
         *  cover fee + added. Default 0 (every other caller unchanged). */
        addedChange?: number;
      }) => {
        const added = params.addedChange ?? 0;
        if (
          added > 0 &&
          params.feePayments.some((l) => l.method === "CUSTOMER_ACCOUNT")
        ) {
          throw new Error(
            `${ADDED_CHANGE_ACCOUNT_MESSAGE} (${params.contextLabel}: an account fee line)`,
          );
        }
        reconcileLegs({
          inLegs: params.feePayments,
          expectedTotals: expectedTotalIn(
            params.feeAmount + added,
            params.currency,
          ),
          exchangeRate: stampedExchangeRate,
          tenderExchangeRate: data.tender_exchange_rate,
          context: params.contextLabel,
        });
        for (const leg of params.feePayments) {
          const legAmount = Math.abs(leg.amount);
          if (legAmount <= 0) continue;
          const note = `${params.provider} ${params.noteSuffix}`;
          if (leg.method === "CUSTOMER_ACCOUNT") {
            if (!resolvedPrimaryClientId) {
              throw new Error(
                "Client is required to charge the RECEIVE fee to a customer account",
              );
            }
            bookTypedDebt({
              clientId: resolvedPrimaryClientId,
              transactionType: "Service Debt",
              amountUsd: leg.currencyCode === "USD" ? legAmount : 0,
              amountLbp: leg.currencyCode === "LBP" ? legAmount : 0,
              transactionId: txnId,
              note,
              createdBy,
              tenantId,
            });
          } else if (isDrawerAffectingMethod(leg.method)) {
            const legDrawer = resolveServiceCashDrawer(
              leg.method,
              cashDrawerCtx,
            );
            insertPayment.run(
              txnId,
              leg.method,
              legDrawer,
              leg.currencyCode,
              legAmount,
              note,
              createdBy,
            );
            upsertBalanceDelta.run(legDrawer, leg.currencyCode, legAmount);
          } else {
            throw new Error(
              `${leg.method} is not a valid fee-collection method — use a drawer-affecting method or CUSTOMER_ACCOUNT`,
            );
          }
        }
      };

      // Separate shop→customer change (OUT) legs up front so every inflow branch
      // below operates on customer-paid (IN) legs only. OUT legs are processed
      // once at the end of the transaction.
      const { inLegs: inPayments, outLegs: returnLegs } = partitionLegs(
        data.payments,
      );
      if (returnLegs.length > 0) {
        data.payments = inPayments;
      }

      // LIRA-391 — a page may send a STALE single `cashoutMethod` next to
      // split payout legs (it remembered the method from a one-line sheet).
      // Two readings, one definition each (utils/paymentLegs.ts, rule 14):
      //   - ROUTING (`routedCashout`): the flag routes money only when no
      //     payout leg was sent; with legs, every branch below takes its
      //     per-leg path (reconciled, each leg booked by its own method).
      //   - ELIGIBILITY (`payoutKind`): what kind of payout this is, for the
      //     kept-change / round-up / added-change refusals and the legacy fee
      //     method — read from the legs when there are any (the method they
      //     all share; a mixed split reads as a cash payout, whose leg-level
      //     checks then decide), else from the flag.
      const routedCashout =
        lumpFlagWhenNoLegs(data.cashoutMethod, inPayments) ?? "CASH";
      const sharedPayoutMethod = payoutMethodOf(data.cashoutMethod, inPayments);
      const payoutKind =
        !sharedPayoutMethod || sharedPayoutMethod === MIXED_PAYOUT_METHOD
          ? "CASH"
          : sharedPayoutMethod;

      // ── RECEIVE is a payout (owner decisions 2026-10-07, FEATURE_GUIDE
      // §4.1 "Kept change") ─────────────────────────────────────────────────
      // The shop hands the customer money, so there is no change to hand
      // back: an OUT leg on a RECEIVE used to be debited by
      // processReturnLegs as "Change returned" — money leaving the drawer a
      // second time with nothing owed for it. Refused outright (POSTING_MAP
      // G43). A FOR-partner RECEIVE keeps its own, earlier refusal below; a
      // session basket item carries no legs at all. A cost/price catalog
      // checkout (`useCostPriceFlow`) is a customer PAYMENT whatever its
      // service type — its change legs and customer kept change are handled
      // by that flow's own reconcile, so it is out of scope here.
      // (`isReceivePayout` is defined above, next to the payment snapshot.)
      if (
        isReceivePayout &&
        !isForPartner &&
        !deferPayment &&
        returnLegs.length > 0
      ) {
        throw new Error(
          `${data.provider} RECEIVE: a payout cannot carry change (OUT) legs — enter only what is handed to the customer`,
        );
      }
      // Payout kept change: the shop hands out a round figure a little SHORT
      // of what it owes and keeps the leftover as profit. The client's claim
      // is stamped into profit_usd/profit_lbp above (one stamp, so the
      // generic void/refund negates it, rule 20); this block guarantees it is
      // never booked unchecked:
      //   - refused up front where no payout branch can honour it (the full
      //     amount would still be paid or credited, so the "kept" profit
      //     would be invented);
      //   - verified by `resolveKeptChange` (cap, payout currency, tamper,
      //     partner) inside the two branches that pay out per leg — the
      //     system CASH cashout and the wallet (Binance / OMT App / Whish
      //     App) cashout — which then post legs worth owed − kept;
      //   - and, fail-closed, refused at the end of the transaction if no
      //     branch verified it (a branch added later inherits the refusal).
      const receiveKeptClaim: { usd: number; lbp: number } = {
        usd: isReceivePayout ? (data.kept_change_usd ?? 0) : 0,
        lbp: isReceivePayout ? (data.kept_change_lbp ?? 0) : 0,
      };
      const receiveKeptClaimed =
        receiveKeptClaim.usd > 0 || receiveKeptClaim.lbp > 0;
      let receiveKeptVerified = false;
      if (receiveKeptClaimed) {
        const receiveCashout = payoutKind;
        const isSystemReceive =
          data.provider === "OMT" || data.provider === "WHISH";
        const isWalletReceive =
          data.provider === "BINANCE" ||
          data.provider === "OMT_APP" ||
          data.provider === "WHISH_APP";
        if (isForPartner) {
          throw new Error(
            `${data.provider} RECEIVE: a partner transaction cannot keep change — the exact amount is required`,
          );
        }
        const refusal = deferPayment
          ? "a customer-session item is paid out at the session checkout"
          : !isSystemReceive && !isWalletReceive
            ? "this provider has no cash payout to keep it from"
            : receiveCashout === "CUSTOMER_ACCOUNT"
              ? "the payout is credited to the customer's account in full"
              : isSystemReceive && receiveCashout !== "CASH"
                ? "a wallet payout is sent in full"
                : null;
        if (refusal) {
          throw new Error(
            `${data.provider} RECEIVE: keeping change is not available here — ${refusal}. Hand out the exact amount.`,
          );
        }
      }
      const resolveReceiveKept = (
        owed: number,
        owedCurrency: string,
        legs: ReconciliationLeg[] | undefined,
        context: string,
      ): KeptChange => {
        const r = resolveKeptChange({
          payer: "payout",
          owed,
          owedCurrency,
          payoutLegs: legs,
          claimedKept: receiveKeptClaim,
          isForPartner,
          exchangeRate: stampedExchangeRate,
          ...(data.tender_exchange_rate !== undefined
            ? { tenderExchangeRate: data.tender_exchange_rate }
            : {}),
          context,
        });
        receiveKeptVerified = true;
        return { usd: r.keptUsd, lbp: r.keptLbp };
      };

      // ── LIRA-413 US3 fee-view Discount / Extra marker ───────────────────
      // Only the system RECEIVE offers the line (wallet receives keep the
      // LIRA-269 lower-commission booking); the marker must carry a claim.
      // Everything else about the claim (partner, session, account cashout,
      // cap, currency) is refused by the round-up / kept-change rules below.
      if (data.payout_adjustment === true) {
        const claim = payoutAdjustmentClaim(data);
        const isSystemReceive =
          data.provider === "OMT" || data.provider === "WHISH";
        const refusal = !isReceivePayout
          ? "only a payout (RECEIVE) carries it"
          : !isSystemReceive
            ? "a wallet receive lowers the commission instead"
            : !claim.hasDiscount && !claim.hasExtra
              ? "no discount or extra was given"
              : null;
        if (refusal) {
          throw new Error(
            `${PAYOUT_ADJUSTMENT_NOT_ALLOWED_MESSAGE} (${data.provider} ${data.serviceType}: ${refusal})`,
          );
        }
      }

      // ── LIRA-334 payout round-up (owner decision 2026-10-18) ─────────────
      // The cashier hands out a little MORE than owed (no coins / small
      // notes). Same three-step guard as kept change above:
      //   - refused up front where no payout branch can honour it (not a
      //     RECEIVE payout, partner, session basket, other providers, a
      //     payout credited to the account or sent from a wallet);
      //   - verified by `resolveRoundingGiven` inside the system CASH and
      //     wallet cashout branches, which then post legs worth
      //     owed − kept + rounding; booked as a books-only "Change rounding"
      //     expense linked to this row (voided with it, rule 20);
      //   - fail-closed at the end: a claim no branch verified is refused.
      // Keyed on the RAW claim (not gated on `isReceivePayout`), so a claim
      // on a SEND is refused too (rule 23: every accepted key used or refused).
      const roundingClaim = {
        usd: data.rounding_given_usd ?? 0,
        lbp: data.rounding_given_lbp ?? 0,
      };
      const roundingClaimed = hasRoundingGiven(data);
      // An object, not a `let`: the closure below sets it, and TypeScript
      // does not track assignments made inside closures.
      const receiveRounding: { verified: RoundingGiven | null } = {
        verified: null,
      };
      if (roundingClaimed) {
        const cashout = payoutKind;
        const isSystemReceive =
          data.provider === "OMT" || data.provider === "WHISH";
        const isWalletReceive =
          data.provider === "BINANCE" ||
          data.provider === "OMT_APP" ||
          data.provider === "WHISH_APP";
        const refusal = !isReceivePayout
          ? "only a payout (RECEIVE) can be rounded up"
          : isForPartner
            ? "a partner transaction is paid out exactly"
            : deferPayment
              ? "a customer-session item is paid out at the session checkout"
              : !isSystemReceive && !isWalletReceive
                ? "this provider has no cash payout"
                : cashout === "CUSTOMER_ACCOUNT"
                  ? "the payout is credited to the customer's account"
                  : isSystemReceive && cashout !== "CASH"
                    ? "a wallet payout is sent exactly"
                    : null;
        if (refusal) {
          throw new Error(
            `${ROUNDING_GIVEN_NOT_ALLOWED_MESSAGE} (${data.provider} ${data.serviceType}: ${refusal})`,
          );
        }
      }
      const resolveReceiveRounding = (
        owed: number,
        owedCurrency: string,
        legs: ReconciliationLeg[] | undefined,
        context: string,
      ): RoundingGiven => {
        // Runs BEFORE kept change resolves, so a claim of both is refused
        // with the round-up's own message.
        const r = resolveRoundingGiven({
          owed,
          owedCurrency,
          payoutLegs: legs,
          claimed: roundingClaim,
          claimedKept: receiveKeptClaim,
          exchangeRate: stampedExchangeRate,
          ...(data.tender_exchange_rate !== undefined
            ? { tenderExchangeRate: data.tender_exchange_rate }
            : {}),
          context,
        });
        receiveRounding.verified = r;
        return r;
      };

      // ── LIRA-336 change the customer adds (owner request 2026-10-18) ─────
      // Owed $197, the customer hands over $3, the shop hands out $200. Same
      // three-step guard as the round-up above:
      //   - refused up front where no payout branch can honour it (same
      //     shapes as the round-up);
      //   - verified by `resolveAddedChange` inside the system CASH cashout
      //     (the customer's lines in `customerPayments`, or in `feePayments`
      //     on a Whish receive with the fee paid on top) and the wallet
      //     cashout (`customerPayments`, above what the customer owes); the
      //     payout legs then cover owed − kept + rounding + added, and the
      //     customer's lines are written as positive payment rows of this
      //     transaction (reversed by `_reversePayments`, rule 20). No expense,
      //     no profit (FR-005);
      //   - fail-closed at the end: a claim no branch verified is refused.
      // Keyed on the RAW claim (rule 23).
      const addedClaim = {
        usd: data.added_change_usd ?? 0,
        lbp: data.added_change_lbp ?? 0,
      };
      const addedClaimed = hasAddedChange(data);
      const receiveAdded: { verified: AddedChange | null } = {
        verified: null,
      };
      if (addedClaimed) {
        const cashout = payoutKind;
        const isSystemReceive =
          data.provider === "OMT" || data.provider === "WHISH";
        const isWalletReceive =
          data.provider === "BINANCE" ||
          data.provider === "OMT_APP" ||
          data.provider === "WHISH_APP";
        const refusal = !isReceivePayout
          ? "only a payout (RECEIVE) can take change from the customer"
          : isForPartner
            ? "a partner transaction is paid out exactly"
            : deferPayment
              ? "a customer-session item is paid out at the session checkout"
              : !isSystemReceive && !isWalletReceive
                ? "this provider has no cash payout"
                : cashout === "CUSTOMER_ACCOUNT"
                  ? "the payout is credited to the customer's account"
                  : // LIRA-336 phase 2 (FR-014): a system wallet cashout
                    // takes the claim too — posted line by line below.
                    null;
        if (refusal) {
          throw new Error(
            `${ADDED_CHANGE_NOT_ALLOWED_MESSAGE} (${data.provider} ${data.serviceType}: ${refusal})`,
          );
        }
      }
      const resolveReceiveAdded = (
        legs: ReconciliationLeg[] | undefined,
        expected: { amount: number; currency: string },
        payoutCurrency: string,
        context: string,
        measureRate?: number,
      ): AddedChange => {
        const r = resolveAddedChange({
          legs,
          expected,
          payoutCurrency,
          exchangeRate: stampedExchangeRate,
          tenderExchangeRate: data.tender_exchange_rate,
          ...(measureRate !== undefined ? { measureRate } : {}),
          clientId: resolvedPrimaryClientId ?? null,
          waived: customerWaived,
          claimed: addedClaim,
          context,
        });
        receiveAdded.verified = r;
        return r;
      };
      /** The verified added change as a single amount in `currency`. */
      const addedIn = (a: AddedChange | null, currency: string): number =>
        a ? (currency === "LBP" ? a.lbp : a.usd) : 0;

      // Shared OUT-leg processor — the ONE loop that debits drawer-affecting
      // OUT legs (rule 16: no flow-specific branch may iterate them again).
      // Legacy path: change handed back to the customer. FOR-partner path:
      // only an OMT_APP/WHISH_APP transfer SEND carries OUT legs (the shop's
      // own disbursement, note relabeled accordingly) — a FOR OMT/WHISH SEND
      // books obligations only and rejects any leg (LIRA-258).
      const processReturnLegs = (noteLabel = "Change returned") => {
        for (const r of deferPayment ? [] : returnLegs) {
          const amt = Math.abs(r.amount);
          if (amt <= 0) continue;
          if (r.method === "CUSTOMER_ACCOUNT") {
            if (!resolvedPrimaryClientId) {
              throw new Error(
                "Client is required to return change as store credit",
              );
            }
            getDebtService().addCreditOrThrow({
              clientId: resolvedPrimaryClientId,
              amountUsd: r.currencyCode === "USD" ? amt : 0,
              amountLbp: r.currencyCode === "LBP" ? amt : 0,
              note: noteLabel,
              userId: createdBy,
              transactionId: txnId,
            });
          } else if (isDrawerAffectingMethod(r.method)) {
            // Primary Cash Drawer plan §8.2/§2#2: a primary-system change/
            // return leg (classic walk-in change) comes back out of the PCD,
            // not General. A FOR-partner app-wallet SEND's disbursement OUT
            // legs resolve here too, but OMT_APP/WHISH_APP is never the base
            // system, so their cash legs land in General.
            const drawerName = resolveServiceCashDrawer(
              r.method,
              cashDrawerCtx,
            );
            insertPayment.run(
              txnId,
              r.method,
              drawerName,
              r.currencyCode,
              -amt,
              noteLabel,
              createdBy,
            );
            upsertBalanceDelta.run(drawerName, r.currencyCode, -amt);
          }
        }
      };

      // Telecom "Only Days" returned credits (LIRA-090 spec §5.1/§6.1) — an
      // internal shop credit return (Alfa/MTC drawer top-up + the shop's
      // primary carrier line for that carrier, spec §5.1/§8) tied to the
      // ITEM, independent of who pays, so it runs for the normal cost/price
      // flow AND the FOR-partner catalog arm below.
      //
      // Renamed from processKatshReturnedCredits (LIRA-090 bug 1, spec
      // §6.1): the identical Only-Days checkbox on the iPick tab used to
      // book NOTHING because this was hard-gated on `provider === "Katsh"`
      // — both reseller apps sell the same alfa/mtc catalog, so both must
      // book the SAME leg (rule 16: re-gate the existing leg, never add a
      // second one beside it — there is still exactly one `insertPayment`
      // call for the credit-return leg below).
      const processTelecomCreditReturn = () => {
        // LIRA-153 — resolution moved OUT of this closure and up to the margin
        // computation (`telecomCreditReturns`, above): the profit stamp and
        // these legs must credit the SAME number, and the stamp is computed
        // long before this runs. This function now only BOOKS what was already
        // decided, which is also why it no longer needs the provider gate or
        // the payload-shape normalisation — both happened at resolution time.
        for (const { carrier, credits } of telecomCreditReturns.resolved) {
          // rule 14 — the carrier -> provider-drawer map has one definition in
          // CarrierLineRepository; this call site used to spell it inline.
          const creditDrawer = carrierDrawerName(carrier);

          insertPayment.run(
            txnId,
            CREDIT_RETURN_LEG_METHOD, // rule 14 — LIRA-396 reads this marker
            creditDrawer,
            "USD",
            credits,
            `Returned credits: ${credits} USD`,
            createdBy,
          );
          upsertBalanceDelta.run(creditDrawer, "USD", credits);

          // spec §5.1/§8: the return also lands on the shop's primary line
          // for this carrier, tied to THIS transaction (rule 20 reversal
          // owner — carrier_line_movements). CarrierLineService is
          // deliberately "informational only" (no drawer legs) by its own
          // doc — a shop that hasn't configured a primary line yet still
          // gets the (mandatory) drawer credit above; only this
          // informational side effect is skipped + logged, never blocks
          // the sale (Phase 3b explicitly left this empty-state UX
          // decision to Phase 4 — see CarrierLineRepository.getPrimary's
          // doc).
          //
          // `validityDaysDelta` is 0 here, so LIRA-157's burned-line refusal
          // never fires on this path: returning credit to a lapsed line is
          // always allowed, only CHARGING one is refused.
          const primaryLine = getCarrierLineRepository().getPrimary(carrier);
          if (primaryLine) {
            const movement = getCarrierLineService().applyMovement({
              carrierLineId: primaryLine.id,
              creditsDelta: credits,
              reason: "ONLY_DAYS_RETURN",
              transactionId: txnId,
            });
            if (!movement.success) {
              throw new Error(
                `Failed to apply carrier line movement: ${movement.error}`,
              );
            }
          } else {
            financialLogger.warn(
              { carrier },
              "processTelecomCreditReturn: no primary carrier line configured — drawer credited, carrier-line movement skipped",
            );
          }
        }
      };

      // ═══════════════════════════════════════════════════════════════════════
      // PFT-3b — FOR-PARTNER DISPATCH (early return)
      // ═══════════════════════════════════════════════════════════════════════
      // Owner-validated catalog (docs/plans/done_plans/PARTNER_FOR_TRANSACTIONS_PLAN.md,
      // "⭐ VALIDATED FLOW CATALOG"): a for-partner financial service has NO
      // walk-in customer — no customer cash-in, no payout, no client debt, no
      // pm-fee row, no commission cash inflow. The one supplier auto-record
      // is the OMT/WHISH system obligation (bookForPartnerSystemSupplier,
      // SEND and RECEIVE — LIRA-258). The
      // partner owes (SEND → DEBIT) or is owed (RECEIVE → CREDIT) on
      // partner_ledger, settled later on the Partners page. Returning here
      // means the entire legacy walk-in dispatch below never runs in FOR mode
      // — normal + THROUGH-partner behavior is byte-for-byte untouched.
      //
      // Profit note: commission/margin stays stamped on the FS + txn rows
      // exactly as the normal path stamps it (iPick/Katsh keep is_settled = 1
      // for the supplier-settlement machinery). Recognition, however, is
      // deferred until the PARTNER settles — ProfitRepository's partner gate
      // (notPartnerPending / txnNotPartnerPending, no provider carve-out as of
      // 2026-07-14) zeroes every FOR_% source until settlement FIFO covers it.
      // Deferral is read-side (PFT-6), not faked by withholding the stamp here.
      if (isForPartner) {
        const partnerId = data.partnerId as number;
        const serviceDrawer = this.mapDrawerName(data.provider);
        const amountAbs = Math.abs(data.amount);

        // No walk-in customer: any customer-paid IN leg is a modeling error —
        // reject rather than book a phantom cash-in (mirrors SalesRepository /
        // RechargeRepository / LotoTicketRepository, PFT-R).
        // FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §3 slice 2: `paidBy`
        // (line ~897) already unifies `data.cashoutMethod` (RECEIVE) and
        // `data.paidByMethod` (SEND/BILL) — passing it here closes the exact
        // gap the plan named for this repo ("misses paidByMethod /
        // cashoutMethod"). Safe against every branch below: the cost/price
        // catalog branch, the BINANCE SEND branch, and the RECEIVE branch
        // all hard-require `returnLegs.length === 0` (no legs of any kind) —
        // none of them has a legitimate use for `paidBy`, so a non-CASH
        // value reaching this point is always dead/stale data (the owner's
        // RECEIVE-shaped repro: a "Cashout" method left on
        // CUSTOMER_ACCOUNT from before the operator ticked "For Partner").
        // The ONE branch with a genuine disbursement-source concept —
        // OMT/WHISH-family SEND transfers — carries that selection through
        // `returnLegs` (its own `returnLegs.length === 0` check, below),
        // never through this field: every live caller (FinancialForm.tsx,
        // OmtWhishAppTransferForm.tsx, Services/index.tsx) sends the chosen
        // disbursement method as the OUT leg's own `method`, not as a
        // top-level `paidByMethod`/`cashoutMethod` — verified against
        // Services/index.tsx's state management, which guarantees
        // `paidByMethod` only leaves "CASH" when a payment line exists,
        // which is exactly when `payments[]` supersedes the top-level field
        // and it is never sent at all.
        assertNoCounterPayment(
          inPayments.length > 0,
          paidBy,
          "financial service",
        );
        // CUSTOMER_ACCOUNT has no meaning without a customer.
        assertNoCustomerAccountLeg(
          returnLegs.some((r) => r.method === "CUSTOMER_ACCOUNT"),
          "A partner financial service cannot carry a CUSTOMER_ACCOUNT leg",
        );

        // Ledger notes carry the human detail the Partners page shows: the
        // catalog item label for cost/price rows (e.g. "alfa: 7.58 (Prepaid)")
        // or the provider + direction for transfers (owner ask 2026-07-14).
        const ledgerNotes = note ?? `${data.provider} ${data.serviceType}`;

        const insertPartnerLedger = (
          transactionType: ForPartnerLedgerType,
          ledgerAmount: number,
          ledgerCurrency: string,
          direction: "DEBIT" | "CREDIT",
        ) => {
          // CQ-7: routed through PartnerRepository.addLedgerEntry instead of
          // a raw INSERT — same row values (reference_table is always
          // 'financial_services' here, matching the prior literal), plus
          // tenant stamping via getCurrentTenantId() inside addLedgerEntry
          // (same tenant as this transaction's `tenantId`, read from the
          // same fixed/request-scoped context). addLedgerEntry's coverage
          // hook only fires for transaction_type === 'SETTLEMENT' or
          // applyCoverage === true — neither applies to FOR_% rows, so no
          // FIFO coverage runs here (verified in PartnerRepository.ts).
          getPartnerRepository().addLedgerEntry({
            partner_id: partnerId,
            transaction_type: transactionType,
            reference_table: "financial_services",
            reference_id: id,
            amount: ledgerAmount,
            currency: ledgerCurrency,
            direction,
            notes: ledgerNotes,
            user_id: createdBy,
            created_at: data.transaction_time ?? undefined,
          });
        };

        // Item 4.1: every FOR-partner obligation goes through
        // partnerOwedDelta (one definition, rule 14) — this closure only
        // supplies the row's facts and writes whatever lines it returns.
        const bookPartnerOwed = (
          transactionType: ForPartnerLedgerType,
          extra: Pick<
            Parameters<typeof partnerOwedDelta>[0],
            "supplierOwed"
          > = {},
        ) => {
          const { direction, lines } = partnerOwedDelta({
            mode: "FOR",
            provider: data.provider,
            serviceType: data.serviceType,
            isCatalog: useCostPriceFlow,
            currency,
            amount: data.amount,
            fee: calculatedCommission,
            price,
            ...extra,
          });
          for (const line of lines) {
            insertPartnerLedger(
              transactionType,
              line.amount,
              line.currency,
              direction,
            );
          }
        };

        // FOR-partner OMT/WHISH (the shop's OWN system rails), SEND and
        // RECEIVE alike: the provider obligation is the same gross figure a
        // walk-in books — grossOwedDelta, one definition (rule 14) — written
        // as a TOP_UP back-linked to this row, so the generic void/refund
        // sibling cascade reverses it (rule 20). Returns the signed amount
        // (SEND +(x+f), RECEIVE −x) so the caller can reuse the SAME number
        // for the partner side (LIRA-258).
        //
        // No try/catch: a failed supplier posting must roll the whole
        // transaction back, never commit without it (G4,
        // POSTING_INTEGRITY_PLAN.md item 1.3). A missing supplier row is
        // created / re-activated by ensureSystemSupplier (item 1.3).
        const bookForPartnerSystemSupplier = (
          serviceType: "SEND" | "RECEIVE",
        ): number => {
          const ledgerAmount = grossOwedDelta({
            serviceType,
            provider: data.provider,
            fee: resolvedProviderFee,
            cost: 0,
            amount: data.amount,
            // Creation path: this row's own stamp, never a hardcoded 1 —
            // the two must not be able to disagree.
            commissionModel,
            commission,
            // D1 trace (OWNER_NOTES_2026-09-21.md §2b, matrix row 3): a
            // cutover RECEIVE owes the full principal; OMT takes no fee here.
            receiveFeeModel,
          });
          const supplierRepo = getSupplierRepository();
          const supplier = supplierRepo.ensureSystemSupplier(data.provider);
          if (!supplier) {
            financialLogger.warn(
              { provider: data.provider, financialServiceId: id },
              "FOR-partner transfer: no active supplier row for provider — supplier posting skipped",
            );
            return ledgerAmount;
          }
          supplierRepo.addLedgerEntry({
            supplier_id: supplier.id,
            entry_type: "TOP_UP",
            amount_usd: currency === "USD" ? ledgerAmount : 0,
            amount_lbp: currency === "LBP" ? ledgerAmount : 0,
            note: `Auto: ${serviceType} via ${data.provider} (for partner)${data.itemKey ? ` [${data.itemKey}]` : ""}`,
            created_by: createdBy,
            is_auto: true,
            source_ref_table: "financial_services",
            source_ref_id: id,
          });
          return ledgerAmount;
        };

        if (useCostPriceFlow) {
          // ── Catalog items + bills (iPick / Katsh / app-wallet grids): the
          // shop consumes provider stock at cost as normal; the partner owes
          // the SELLING price (margin immediate — is_settled = 1 already).
          const forType =
            data.provider === "iPick"
              ? "FOR_IPICK"
              : data.provider === "Katsh"
                ? "FOR_KATSH"
                : data.provider === "OMT_APP"
                  ? "FOR_OMT_APP_SEND"
                  : data.provider === "WHISH_APP"
                    ? "FOR_WHISH_APP_SEND"
                    : null;
          if (!forType) {
            throw new Error(
              `FOR-partner is not supported for provider ${data.provider} on the cost/price flow`,
            );
          }
          if (returnLegs.length > 0) {
            throw new Error(
              "A partner catalog sale has no payment legs — the full selling price goes on the partner's tab",
            );
          }
          if (cost > 0) {
            insertPayment.run(
              txnId,
              data.provider,
              serviceDrawer,
              currency,
              -Math.abs(cost),
              `Cost: ${data.provider}`,
              createdBy,
            );
            upsertBalanceDelta.run(serviceDrawer, currency, -Math.abs(cost));
          }
          bookPartnerOwed(forType);
          processTelecomCreditReturn();
        } else if (data.serviceType === "SEND") {
          if (data.provider === "BINANCE") {
            // The USDT leaves the shop's Binance drawer (real payment row so
            // void reverses it); the partner owes the USD SELL PRICE
            // (amount + fee — normal pricing, no surcharge). Partner debt is
            // USD, never USDT (owner decision — a partner never carries a
            // USDT balance).
            if (returnLegs.length > 0) {
              throw new Error(
                "A partner Binance SEND has no payment legs — the USDT leaves the Binance drawer and the USD price goes on the partner's tab",
              );
            }
            insertPayment.run(
              txnId,
              data.provider,
              serviceDrawer,
              "USDT",
              -amountAbs,
              "Crypto sent (for partner)",
              createdBy,
            );
            upsertBalanceDelta.run(serviceDrawer, "USDT", -amountAbs);
            bookPartnerOwed("FOR_BINANCE_SEND");
          } else if (data.provider === "OMT" || data.provider === "WHISH") {
            // LIRA-258 (owner decision D1, 2026-10-06): a FOR-partner SEND on
            // the shop's OWN OMT/WHISH system books OBLIGATIONS ONLY — the
            // mirror of FOR-partner RECEIVE (FEATURE_GUIDE §8.1.0). The
            // transfer runs on the shop's rails, so the shop owes the
            // provider the gross x + f (the whole fee goes to the provider;
            // the shop's commission comes back at settlement), and the
            // partner owes the shop that SAME x + f. No drawer moves: the
            // partner's customer paid the partner, not our till. Before this,
            // the branch debited a drawer by the OUT legs and wrote no
            // supplier posting at all, so "I owe OMT" was never recorded
            // while the row still sat in the Settle queue (G1/G2 in
            // docs/POSTING_MAP.md).
            if (returnLegs.length > 0) {
              throw new Error(
                "A partner OMT/Whish SEND has no payment legs — the shop owes the provider and the partner owes the shop; no drawer moves",
              );
            }
            const owed = bookForPartnerSystemSupplier("SEND");
            bookPartnerOwed(
              data.provider === "OMT" ? "FOR_OMT_SEND" : "FOR_WHISH_SEND",
              { supplierOwed: owed },
            );
          } else if (
            data.provider === "OMT_APP" ||
            data.provider === "WHISH_APP"
          ) {
            // Owner rule 2026-12-12: a Whish App / OMT App send moves the
            // app's OWN drawer, for a partner or not — exactly the wallet
            // leg a walk-in send books (−amount). The screen used to offer
            // "Paid from" starting on Cash, so the cash drawer went down and
            // the wallet did not (Corner Tech #24261/#24267). The OUT legs
            // are still the money movement, but every one must resolve to
            // the app's drawer, in the transfer's currency, and together be
            // the amount sent. The partner owes amount + fee (the fee is the
            // shop's, owed on top — it never leaves the wallet).
            const walletOut = returnLegs.reduce((sum, r) => {
              const amt = Math.abs(r.amount);
              if (amt <= 0) return sum;
              if (
                resolveServiceCashDrawer(r.method, cashDrawerCtx) !==
                  serviceDrawer ||
                r.currencyCode !== currency
              ) {
                throw new Error(
                  `A partner ${data.provider === "OMT_APP" ? "OMT App" : "Whish App"} send is paid from the app wallet — no other drawer or currency`,
                );
              }
              return sum + amt;
            }, 0);
            if (walletOut <= 0) {
              throw new Error(
                "A partner SEND must include the shop's disbursement as OUT payment legs",
              );
            }
            if (Math.abs(walletOut - amountAbs) > 0.005) {
              throw new Error(
                "A partner app send takes the amount sent out of the app wallet — the fee is owed by the partner on top",
              );
            }
            const forType =
              data.provider === "OMT_APP"
                ? "FOR_OMT_APP_SEND"
                : "FOR_WHISH_APP_SEND";
            bookPartnerOwed(forType);
            // The legs themselves are debited ONCE by processReturnLegs below.
          } else {
            throw new Error(
              `FOR-partner is not supported for provider ${data.provider}`,
            );
          }
        } else if (data.serviceType === "RECEIVE") {
          // Money arrives INTO the shop's service drawer; the shop OWES the
          // partner (CREDIT). No payout leg at receive time — the partner is
          // paid at settlement on the Partners page.
          if (returnLegs.length > 0) {
            throw new Error(
              "A partner RECEIVE has no payout legs — the shop owes the partner on their tab and pays at settlement",
            );
          }
          // Amount + currency of the partner CREDIT: partnerOwedDelta (item
          // 4.1). Only the type and the drawer currency are chosen here.
          let forType: ForPartnerLedgerType;
          let drawerCurrency: string;
          if (data.provider === "OMT") {
            // Full amount, no fee (owner: OMT system receive has no fee; the
            // shop's system commission is stamped as profit, not deducted).
            forType = "FOR_OMT_RECEIVE";
            drawerCurrency = currency;
          } else if (data.provider === "WHISH") {
            forType = "FOR_WHISH_RECEIVE";
            drawerCurrency = currency;
          } else if (data.provider === "OMT_APP") {
            forType = "FOR_OMT_APP_RECEIVE";
            drawerCurrency = currency;
          } else if (data.provider === "WHISH_APP") {
            forType = "FOR_WHISH_APP_RECEIVE";
            drawerCurrency = currency;
          } else if (data.provider === "BINANCE") {
            // Drawer moves in USDT; the partner is owed USD (owner decision).
            forType = "FOR_BINANCE_RECEIVE";
            drawerCurrency = "USDT";
          } else {
            throw new Error(
              `FOR-partner is not supported for provider ${data.provider}`,
            );
          }

          // Primary Cash Drawer plan §2#6 / decision #6 (2026-07-30 follow-up):
          // a FOR-partner RECEIVE runs on the shop's OWN primary system but
          // moves NO drawer at transaction time — no real cash arrived in
          // the PCD (the partner's customer dealt with the partner's own
          // counter, not the shop's till). Obligations only: the provider
          // still owes/is owed on the real OMT/WHISH rails (gross supplier
          // ledger, same formula a walk-in RECEIVE books) and the shop owes
          // the partner on their tab (partner ledger CREDIT, below). The
          // partner's later collection pays out of the PCD via the normal
          // partner-settlement payment legs (resolveServiceCashDrawer at
          // settlement time — SupplierRepository/PartnerRepository, not
          // owned by this slice).
          //
          // App-wallet/Binance FOR-partner RECEIVE is UNCHANGED (decision
          // #5): those wallet balances are real money the shop owns, not a
          // float, so the wallet drawer still moves here exactly as before.
          const isPrimarySystemProvider =
            data.provider === "OMT" || data.provider === "WHISH";
          if (isPrimarySystemProvider) {
            bookForPartnerSystemSupplier("RECEIVE");
          } else {
            insertPayment.run(
              txnId,
              data.provider,
              serviceDrawer,
              drawerCurrency,
              amountAbs,
              `${data.provider} received (for partner)`,
              createdBy,
            );
            upsertBalanceDelta.run(serviceDrawer, drawerCurrency, amountAbs);
          }

          bookPartnerOwed(forType);
        } else {
          // Bills (serviceType "BILL") without a cost/price pair have no
          // FOR_* mapping yet — follow-up, not silently mis-booked.
          throw new Error(
            `FOR-partner is not supported for service type ${data.serviceType}`,
          );
        }

        // The shop's disbursement OUT legs (OMT_APP/WHISH_APP transfer SEND
        // only — every other FOR branch rejects legs) — debited exactly once
        // by the ONE shared OUT-leg processor.
        processReturnLegs("Partner disbursement");
        // LIRA-335 (FR-004..006) — a for-partner row saved with a custom time:
        // only its own drawer legs (e.g. the shop disbursement) can resolve; the
        // partner debt moves no drawer.
        resolveBackTimedDrawerMovement(this.db, {
          transactionId: txnId,
          userId: createdBy,
        });
        return { id, drawer: legacyDrawerLabel };
      }

      if (useCostPriceFlow) {
        // ─── COST/PRICE FLOW (iPick, Katsh, WHISH_APP, OMT_APP, BINANCE) ───
        const providerDrawer = this.mapDrawerName(data.provider);

        // Cost outflow: shop pays the provider
        if (cost > 0) {
          insertPayment.run(
            txnId,
            data.provider,
            providerDrawer,
            currency,
            -Math.abs(cost),
            `Cost: ${data.provider}`,
            createdBy,
          );
          upsertBalanceDelta.run(providerDrawer, currency, -Math.abs(cost));
        }

        // S2 hard-reject reconciliation (Payment-Legs Integrity plan, Wave 8,
        // owner decision 2026-07-18): a multi-unit cart checkout (KatshForm
        // bills / FinancialForm catalog items) books ALL of its legs against
        // exactly ONE carrier transaction — this unit's own `price` is only
        // that unit's share of the cart, not what the legs need to cover.
        // Reconcile against `checkoutTotal` (the full cart total) INSTEAD of
        // `price` when the caller supplied it. No-ops (same as every other
        // `reconcileLegs` site) when `data.payments` is empty/undefined
        // (deferPayment siblings never carry legs) or when `checkoutTotal`
        // is absent — legacy single-unit checkouts and scripted callers are
        // unaffected.
        if (!deferPayment && data.checkoutTotal) {
          reconcileLegs({
            inLegs: data.payments,
            outLegs: returnLegs,
            keptChange: {
              usd: data.kept_change_usd,
              lbp: data.kept_change_lbp,
            },
            // LIRA-319: checkoutTotal is pre-extra; the legs cover both.
            expectedTotals: withExtra({
              usd: data.checkoutTotal.usd,
              lbp: data.checkoutTotal.lbp,
            }),
            exchangeRate: stampedExchangeRate,
            tenderExchangeRate: data.tender_exchange_rate,
            context: `${data.provider} ${data.serviceType} checkout`,
          });
        }

        // Price inflow: customer pays the shop.
        // Deferred (session basket): the basket recorder owns the customer-cash
        // inflow + any on-account debt, so skip the whole inflow block here.
        if (deferPayment) {
          // no-op: customer cash + debt handled by recordBasketPayment
        } else if (data.payments && data.payments.length > 0) {
          // Multi-payment: iterate each payment leg
          let hasDebt = false;
          for (const p of data.payments) {
            if (p.method === "GIFT_CARD") {
              if (!p.voucherCode) {
                throw new Error("Gift card payment requires a voucher code");
              }
              // Deposit the voucher's full value to the owner's account; the leg
              // below is non-drawer, so the charge is consumed from that account
              // as CREDIT_USED.
              getVoucherRepository().redeemByCode({
                code: p.voucherCode.trim().toUpperCase(),
                context: "financial_service",
                transactionId: txnId,
                userId: createdBy,
              });
            }
            if (!isDrawerAffectingMethod(p.method)) {
              hasDebt = true;
              continue;
            }
            const paidByDrawer = paymentMethodToDrawerName(p.method);
            insertPayment.run(
              txnId,
              p.method,
              paidByDrawer,
              p.currencyCode,
              Math.abs(p.amount),
              note,
              createdBy,
            );
            upsertBalanceDelta.run(
              paidByDrawer,
              p.currencyCode,
              Math.abs(p.amount),
            );
          }

          // Create debt for any CUSTOMER_ACCOUNT payment legs.
          // Split by the payment leg's own currency — NOT the service currency —
          // so a USD payment debits USD credit and an LBP payment debits LBP credit.
          if (hasDebt) {
            if (!data.clientId) {
              throw new Error("Cannot create debt without a client");
            }
            let debtUsd = 0;
            let debtLbp = 0;
            for (const p of data.payments) {
              if (isDrawerAffectingMethod(p.method)) continue;
              if (p.currencyCode === "USD") debtUsd += Math.abs(p.amount);
              else if (p.currencyCode === "LBP") debtLbp += Math.abs(p.amount);
            }
            bookTypedDebt({
              clientId: data.clientId,
              transactionType: "Service Debt",
              amountUsd: debtUsd,
              amountLbp: debtLbp,
              transactionId: txnId,
              note: serviceDebtNote(data),
              createdBy,
              tenantId: getCurrentTenantId(),
            });
          }
        } else {
          // Single payment (backwards-compatible)
          if (price > 0 && isDrawerAffectingMethod(paidBy)) {
            // G28 (POSTING_INTEGRITY_PLAN.md item 4.5): the customer hands
            // over price + pm fee and the fee stays in the paying drawer —
            // the same single-payment rule as the system SEND's
            // totalCustomerPays. Profit already counts it
            // (financial_services.payment_method_fee); before this the
            // drawer never got it. No PM_FEE audit row here: the generic
            // void mirrors that zero-balance row as a real drawer movement
            // (TransactionRepository._reversePayments), so adding one would
            // leave the drawer −pmFee after a void (rule 20).
            const paidByDrawer = paymentMethodToDrawerName(paidBy);
            // LIRA-319: plus the extra (posted in this currency — checked).
            const customerPays = Math.abs(price) + pmFee + extraIn(currency);
            insertPayment.run(
              txnId,
              paidBy,
              paidByDrawer,
              currency,
              customerPays,
              note,
              createdBy,
            );
            upsertBalanceDelta.run(paidByDrawer, currency, customerPays);
          }

          // DEBT: create debt_ledger entry
          if (paidBy === "CUSTOMER_ACCOUNT") {
            if (!data.clientId) {
              throw new Error("Cannot create debt without a client");
            }
            // LIRA-319: the client owes the extra too (FR-015).
            bookTypedDebt({
              clientId: data.clientId,
              transactionType: "Service Debt",
              amountUsd: currency === "USD" ? price + extraUsd : 0,
              amountLbp: currency === "LBP" ? price + extraLbp : 0,
              transactionId: txnId,
              note: serviceDebtNote(data),
              createdBy,
              tenantId: getCurrentTenantId(),
            });
          }
        }

        // ─── RETURNED CREDITS (iPick/Katsh "Only Days" telecom vouchers) ───
        // When a telecom voucher (alfa/mtc) is sold as "only days", the credit
        // portion is returned to the shop — see processTelecomCreditReturn
        // (shared with the FOR-partner catalog arm above).
        processTelecomCreditReturn();
      } else {
        // OMT uses 3-drawer cash-reserve: payment +amount, General -amount, OMT_System +amount
        // WHISH uses 2-drawer: payment +amount, Whish_System +amount (no General)
        // Other providers: single drawer movement (backwards-compatible)
        const systemDrawer = this.mapDrawerName(data.provider);
        const isOMT = data.provider === "OMT";
        const isWHISH = data.provider === "WHISH";
        const useSystemDrawerFlow = isOMT || isWHISH;
        const isBINANCE = data.provider === "BINANCE";
        // App-wallet transfers (OMT_APP / WHISH_APP without a cost/price pair)
        // move money the same way Binance does: the shop's wallet balance on one
        // side, customer cash on the other. Before C4 they fell through to the
        // generic single-drawer path, so the app drawer never moved on SEND and
        // RECEIVE credited the wrong side.
        const isAppWallet =
          data.provider === "OMT_APP" || data.provider === "WHISH_APP";

        if (isBINANCE || isAppWallet) {
          // ─── WALLET TRANSFER (BINANCE / OMT_APP / WHISH_APP) ───
          //
          // The wallet leg moves against the provider's wallet drawer; the cash
          // leg moves in the customer's payment currency against the cash /
          // wallet drawer. For Binance these are two DIFFERENT currencies —
          // never conflate `currency` (USDT, the crypto denomination) with the
          // cash drawer. App wallets are denominated in the service currency.
          //
          // SEND: shop sends from its wallet/account to a customer.
          //   - Wallet drawer: -walletAmount   (funds leave the account)
          //   - Cash drawer:   +(walletAmount + fee)  (customer pays cash in)
          //   - Fee is shop profit, captured implicitly (cash in − wallet out).
          //
          // RECEIVE: someone sends funds to the shop's wallet/account.
          //   - Wallet drawer: +walletAmount   (funds arrive)
          //   - Cash drawer:   -(walletAmount - fee)  (shop pays customer out)
          //   - Fee is shop profit, captured implicitly (wallet in − cash out).
          //   - Contract (Whish App RECEIVE): `data.amount` is the GROSS wallet
          //     inflow and `commission` is the FULL customer fee — the caller
          //     (frontend) is responsible for folding a "fee included/excluded"
          //     toggle into `amount` before it reaches here. The shop keeps the
          //     entire fee as profit; a fee of 0 means no profit and the full
          //     amount is paid out.
          const cryptoAmount = Math.abs(data.amount);
          const fee = Math.abs(calculatedCommission);
          // The Binance drawer always tracks the crypto denomination (USDT),
          // regardless of what `currency` was passed; app wallets track the
          // service currency. The cash side is denominated in the SERVICE
          // currency (Binance: USD — USDT cashes in/out in dollars). When
          // structured legs are present each leg carries its OWN currency
          // and is posted per-leg; `cashCurrency` is only the no-legs
          // fallback (and store-credit) denomination. NEVER guess it from
          // `payments[0].currencyCode`: `payoutAmount`/`cashTotal` are
          // service-currency magnitudes, and pairing them with the first
          // leg's currency booked a 20,000,000 LBP Whish App payout as
          // General USD −20,000,000 when the operator entered the $100
          // split line first (owner-reported 2026-07-30).
          const cryptoCurrency = isBINANCE ? "USDT" : currency;
          const cashCurrency = isBINANCE ? "USD" : currency;

          // S2 hard-reject reconciliation (Payment-Legs Integrity plan): the
          // customer's cash legs must cover the FULL amount the caller's own
          // UI charged the customer. This branch used to GUESS that total as
          // `cryptoAmount + fee` (fee always added on top) — wrong for a SEND
          // whose fee is instead carved OUT of the entered amount (a $137.31
          // net transfer with a $2 fee already deducted owes $137.31, not
          // $139.31 — see lira-108's raw payload, and
          // omtWhishAppFees.ts's fee-mode divergence the guess never
          // modeled). Rather than track every fee-mode combination a caller
          // might use, the caller (whose own UI already computed the real
          // customer-owed total — e.g. OmtWhishAppTransferForm's own
          // `totalAmount`) supplies it explicitly as `checkoutTotal`, the
          // SAME contract the cost/price checkout branch above uses. Absent
          // that, the check is skipped entirely (no guess) — matching every
          // other `reconcileLegs` site's no-op-on-absence contract; every
          // legacy/scripted caller (incl. this repo's own jest fixtures) is
          // unaffected. Passes both `stampedExchangeRate` and
          // `data.tender_exchange_rate` — the gate bands the tender rate
          // against the stamped one, same as the checkout branch above.
          if (
            data.serviceType === "SEND" &&
            !deferPayment &&
            data.checkoutTotal
          ) {
            // LIRA-269 follow-up: the caller's total must be the SAME
            // `amount + commission` this branch books — from the one helper
            // the sending sheets size `checkoutTotal` with (rule 14/22). A
            // discount comes off the shop's fee, so a discounted total with
            // the full fee booked (Binance, pre-fix) or an undiscounted
            // total with the discounted fee (OMT/Whish App, pre-fix) leaves
            // the drawers and the profit stamp disagreeing by the discount.
            const { customerPays } = walletSendAmounts({
              walletOutflow: cryptoAmount,
              fee,
            });
            const sent =
              cashCurrency === "LBP"
                ? data.checkoutTotal.lbp
                : data.checkoutTotal.usd;
            const other =
              cashCurrency === "LBP"
                ? data.checkoutTotal.usd
                : data.checkoutTotal.lbp;
            const tolerance = cashCurrency === "LBP" ? 1 : 0.01;
            if (
              Math.abs(sent - customerPays) > tolerance ||
              Math.abs(other) > 0
            ) {
              throw new Error(
                `${data.provider} SEND: the amount to pay does not match the transfer plus the shop fee — please re-open the payment and try again ` +
                  `(checkoutTotal ${data.checkoutTotal.usd} USD / ${data.checkoutTotal.lbp} LBP; expected ${customerPays} ${cashCurrency} = amount ${cryptoAmount} + fee ${fee})`,
              );
            }
            reconcileLegs({
              inLegs: data.payments,
              outLegs: returnLegs,
              keptChange: {
                usd: data.kept_change_usd,
                lbp: data.kept_change_lbp,
              },
              // LIRA-319: checkoutTotal is pre-extra (checked against
              // amount + fee just above); the legs cover the extra too.
              expectedTotals: withExtra(data.checkoutTotal),
              exchangeRate: stampedExchangeRate,
              tenderExchangeRate: data.tender_exchange_rate,
              context: `${data.provider} SEND`,
            });
          }

          if (data.serviceType === "SEND") {
            // 1. Debit Binance drawer (USDT): crypto leaves the shop's account
            insertPayment.run(
              txnId,
              data.provider,
              systemDrawer, // "Binance" / "OMT_App" / "Whish_App"
              cryptoCurrency,
              -cryptoAmount,
              isBINANCE
                ? `Crypto sent to customer`
                : `Sent from ${systemDrawer} wallet`,
              createdBy,
            );
            upsertBalanceDelta.run(systemDrawer, cryptoCurrency, -cryptoAmount);

            // 2. Credit the cash the customer hands over (cryptoAmount + fee).
            //    Multi-payment: credit each drawer-affecting leg in full; route
            //    CUSTOMER_ACCOUNT legs to debt. Single-payment: credit the whole
            //    total to the chosen drawer, or to debt for CUSTOMER_ACCOUNT.
            //    Deferred (session basket): the basket recorder owns the cash-in
            //    side, so skip it here (crypto USDT leg above is still written).
            if (deferPayment) {
              // no-op: customer cash + debt handled by recordBasketPayment
            } else if (data.payments && data.payments.length > 0) {
              for (const p of data.payments) {
                if (p.method === "CUSTOMER_ACCOUNT") continue;
                if (!isDrawerAffectingMethod(p.method)) continue;
                const drawerName = paymentMethodToDrawerName(p.method);
                insertPayment.run(
                  txnId,
                  p.method,
                  drawerName,
                  p.currencyCode,
                  Math.abs(p.amount),
                  `${data.provider} SEND payment`,
                  createdBy,
                );
                upsertBalanceDelta.run(
                  drawerName,
                  p.currencyCode,
                  Math.abs(p.amount),
                );
              }
              // CUSTOMER_ACCOUNT legs → debt for the full on-account amount
              const debtLegs = data.payments.filter(
                (p) => p.method === "CUSTOMER_ACCOUNT",
              );
              if (debtLegs.length > 0) {
                const debtClientId = this.resolveBinanceDebtClient(data, txnId);
                for (const debtLeg of debtLegs) {
                  bookTypedDebt({
                    clientId: debtClientId,
                    transactionType: "Service Debt",
                    amountUsd:
                      debtLeg.currencyCode === "USD"
                        ? Math.abs(debtLeg.amount)
                        : 0,
                    amountLbp:
                      debtLeg.currencyCode === "LBP"
                        ? Math.abs(debtLeg.amount)
                        : 0,
                    transactionId: txnId,
                    note: walletSendDebtNote(
                      data.provider,
                      data.amount,
                      currency,
                      fee,
                    ),
                    createdBy,
                    tenantId,
                  });
                }
              }
            } else {
              // Single-payment fallback: customer pays cryptoAmount + fee
              // (`fee` is already net of any discount — the same helper).
              // LIRA-319: plus the extra (in the cash currency — checked).
              const cashTotal =
                walletSendAmounts({
                  walletOutflow: cryptoAmount,
                  fee,
                }).customerPays + extraIn(cashCurrency);
              if (paidBy === "CUSTOMER_ACCOUNT") {
                const debtClientId = this.resolveBinanceDebtClient(data, txnId);
                bookTypedDebt({
                  clientId: debtClientId,
                  transactionType: "Service Debt",
                  amountUsd: cashCurrency === "USD" ? cashTotal : 0,
                  amountLbp: cashCurrency === "LBP" ? cashTotal : 0,
                  transactionId: txnId,
                  note: walletSendDebtNote(
                    data.provider,
                    data.amount,
                    currency,
                    fee,
                  ),
                  createdBy,
                  tenantId,
                });
              } else if (isDrawerAffectingMethod(paidBy)) {
                // G28 (item 4.5): the customer also hands over the pm fee,
                // which stays in the paying drawer — same rule and same
                // no-audit-row reason as the catalog single payment above.
                // The on-account branch keeps cashTotal, exactly as the
                // system SEND's debt keeps totalCollected.
                const cashDrawer = paymentMethodToDrawerName(paidBy);
                const customerPays = cashTotal + pmFee;
                insertPayment.run(
                  txnId,
                  paidBy,
                  cashDrawer,
                  cashCurrency,
                  customerPays,
                  `${data.provider} SEND payment`,
                  createdBy,
                );
                upsertBalanceDelta.run(cashDrawer, cashCurrency, customerPays);
              }
            }
          } else {
            // ─── RECEIVE ─────────────────────────────────────────────────────
            // LIRA-321: "Customer pays" lines (walk-in WHISH_APP / OMT_APP /
            // BINANCE only — the guard near the top refuses every other shape). They
            // replace step 1's single inflow row below AND the mode-C fee
            // legs: the fee, when paid over the counter, is one of the lines.
            const customerLines = hasCustomerPayments(data)
              ? data.customerPayments!
              : null;
            // LIRA-336 — the verified change the customer added (set below).
            let walletAdded: AddedChange | null = null;
            if (customerLines) {
              // The provider's own wallet method (Whish wallet on Whish App,
              // OMT wallet on OMT App, Binance on Binance). A line paid there
              // is the transfer landing in the shop's wallet: same drawer and
              // same stored method (the provider code) as the single row it
              // replaces (research R7). Every other line keeps its own
              // method and drawer.
              const ownWalletMethod =
                data.provider === "WHISH_APP"
                  ? "WHISH"
                  : data.provider === "OMT_APP"
                    ? "OMT"
                    : "BINANCE";
              const isOwnWallet = (leg: ReconciliationLeg) =>
                leg.method === ownWalletMethod;
              // Binance (T043): the Binance drawer holds USDT and the cash
              // drawers USD/LBP, and each line posts in its OWN currency —
              // so a Binance line in USD would open Binance|USD and a cash
              // line in USDT General|USDT. Refused before any write.
              if (isBINANCE) {
                for (const leg of customerLines) {
                  const isUsdt = leg.currencyCode === cryptoCurrency;
                  if (isOwnWallet(leg) && !isUsdt) {
                    throw new Error(
                      `The Binance line must be in USDT. (BINANCE RECEIVE: Binance line in ${leg.currencyCode})`,
                    );
                  }
                  if (
                    !isOwnWallet(leg) &&
                    leg.method !== "CUSTOMER_ACCOUNT" &&
                    isUsdt
                  ) {
                    throw new Error(
                      `Only the Binance line can be in USDT — enter ${leg.method} in USD or LBP. (BINANCE RECEIVE: ${leg.method} line in USDT)`,
                    );
                  }
                  // US4.4: a Binance shortfall is owed in USD (1 USDT = $1),
                  // never as an LBP debt.
                  if (
                    leg.method === "CUSTOMER_ACCOUNT" &&
                    leg.currencyCode !== "USD" &&
                    !isUsdt
                  ) {
                    throw new Error(
                      `On a Binance cash-out the amount left on the client's account is in USD. (BINANCE RECEIVE: account line in ${leg.currencyCode})`,
                    );
                  }
                }
              }
              // D1: OMT App never has a fee (refused above), so this is the
              // transfer alone there. Binance: USD, the USDT line counted 1:1
              // (`comparisonCurrency`), a USDT shortfall owed in USD.
              const customerExpected = {
                amount:
                  cryptoAmount +
                  (data.feeCollectedSeparately === true ? fee : 0),
                currency: cashCurrency,
              };
              const ownWalletDrawerFor = (leg: ReconciliationLeg) =>
                isOwnWallet(leg)
                  ? systemDrawer
                  : paymentMethodToDrawerName(leg.method);
              const ownWalletStoredMethod = (leg: ReconciliationLeg) =>
                isOwnWallet(leg) ? data.provider : leg.method;
              // LIRA-336: with a claim, the lines above what the customer owes
              // are change the customer adds — measured and verified here,
              // written below exactly like `bookCustomerLegs` writes them, and
              // the payout target rises by the same value. No claim → the
              // unchanged `bookCustomerLegs` (its overpay refusal stands).
              walletAdded =
                addedClaimed && !deferPayment
                  ? resolveReceiveAdded(
                      customerLines,
                      customerExpected,
                      cashCurrency,
                      `${data.provider} RECEIVE`,
                      recordExchangeRate,
                    )
                  : null;
              if (walletAdded?.measured) {
                writeCustomerLegs(this.db, {
                  measured: walletAdded.measured,
                  debtType: "Service Debt",
                  clientId: resolvedPrimaryClientId ?? null,
                  transactionId: txnId,
                  drawerFor: ownWalletDrawerFor,
                  storedMethodFor: ownWalletStoredMethod,
                  tenantId,
                  createdBy,
                  note: `Received from customer (${data.provider} RECEIVE)`,
                });
              }
              const { forgiven } = walletAdded?.measured
                ? { forgiven: 0 }
                : bookCustomerLegs(this.db, {
                    legs: customerLines,
                    expected: customerExpected,
                    // The rate the sheet converted the lines at (tender, when
                    // sent — the RECEIVE sheet uses the buy rate), else the
                    // server rate: the same rate the payout reconcile uses.
                    rate: recordExchangeRate,
                    debtType: "Service Debt",
                    clientId: resolvedPrimaryClientId ?? null,
                    transactionId: txnId,
                    drawerFor: ownWalletDrawerFor,
                    storedMethodFor: ownWalletStoredMethod,
                    waived: customerWaived,
                    tenantId,
                    createdBy,
                    note: `Received from customer (${data.provider} RECEIVE)`,
                    context: `${data.provider} RECEIVE`,
                  });
              if (forgiven > 0) {
                // FR-012 — the shared writer (forgivenShortfall.ts), same
                // row the Exchange screen books.
                bookForgivenShortfallSibling({
                  parentTxnId: txnId,
                  forgiven,
                  currency: cashCurrency,
                  usdPerUnit: 1,
                  exchangeRate: recordExchangeRate,
                  clientId: resolvedPrimaryClientId ?? null,
                  clientName: data.clientName ?? null,
                  userId: createdBy,
                  label:
                    data.provider === "BINANCE"
                      ? "Binance"
                      : data.provider === "WHISH_APP"
                        ? "Whish App"
                        : "OMT App",
                  metadata: { financial_service_id: id },
                  transactionTime: data.transaction_time,
                });
              }
            } else {
              // 1. Credit Binance drawer (USDT): crypto arrives in the shop's account
              insertPayment.run(
                txnId,
                data.provider,
                systemDrawer, // "Binance" / "OMT_App" / "Whish_App"
                cryptoCurrency,
                cryptoAmount,
                isBINANCE
                  ? `Crypto received from customer`
                  : `Received into ${systemDrawer} wallet`,
                createdBy,
              );
              upsertBalanceDelta.run(
                systemDrawer,
                cryptoCurrency,
                cryptoAmount,
              );
            }

            // 2. Cash payout: shop pays customer (cryptoAmount - fee) in cash
            //    — or, for app wallets AND BINANCE, the FULL cryptoAmount
            //    when the fee is instead collected separately over the
            //    counter (mode C, BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4
            //    Phase D / §10.2, owner decision Q7 2026-08-06: "the customer
            //    can pay the fee separately in different payment methods").
            //    BINANCE's only difference from the app wallets is that its
            //    cash side is ALWAYS denominated in USD via `cashCurrency`
            //    (never the crypto `currency`/USDT — see `cashCurrency`
            //    above) — `bookFeeCollectionLegs` below is otherwise
            //    identical for all three providers.
            //    Deferred (session basket): the item's negative CASH amount is
            //    NOT netted into a single basket number (Phase F,
            //    BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4) — the checkout modal
            //    computes the GROSS payout bucket separately from the GROSS
            //    charge bucket and emits an explicit per-currency
            //    `kind: "PAYOUT"` OUT leg (operator-chosen method), which
            //    `SessionPaymentService.recordBasketPayment` posts — the
            //    loto-prize pattern. Self-posting here too would double-debit
            //    the till (and for app wallets it DID, since their cart items
            //    always netted into the pooled totals pre-Phase-F).
            // LIRA-321: with "Customer pays" lines the mode is stated
            // (`feeCollectedSeparately`), since the fee line travels inside
            // `customerPayments`, not `feePayments`.
            const isFeeCollectedSeparately =
              (isAppWallet || isBINANCE) &&
              ((!!data.feePayments && data.feePayments.length > 0) ||
                (customerLines !== null &&
                  data.feeCollectedSeparately === true));
            // LIRA-269: ONE definition shared with the payout sheets. `fee`
            // here is the page's `commission`, already net of any sheet
            // discount (the discount comes off the shop's fee, so the
            // customer receives more) — the sheet computes its target with
            // the same helper from the list fee + discount.
            const { payout: payoutAmount } = walletReceiveAmounts({
              walletInflow: cryptoAmount,
              fee,
              feeCollectedSeparately: isFeeCollectedSeparately,
            });
            // LIRA-391: legs present ⇒ "CASH" here means "the per-leg path".
            const cashoutMethod = routedCashout;

            // Mode C fee-collection legs: the customer hands the fee over
            // the counter via operator-chosen legs, booked with the SAME
            // per-leg semantics Phase A built for the system OMT/WHISH
            // RECEIVE branch (rule 14 — shared `bookFeeCollectionLegs`
            // helper, defined once near `insertPayment`/`upsertBalanceDelta`
            // above). `resolveServiceCashDrawer` inside that helper falls
            // through to `paymentMethodToDrawerName` here — an app-wallet or
            // BINANCE fee never lands in the PCD, exactly like every other
            // app-wallet/Binance leg (`ctx.provider` is
            // "OMT_APP"/"WHISH_APP"/"BINANCE", which never equals
            // `ctx.baseSystem` "OMT"/"WHISH" — verified against the
            // resolver's own contract, not assumed). `deferPayment` +
            // `partnerId` combinations are already excluded by the
            // createTransaction guard before `feePayments` can be non-empty
            // here, so no extra gate is needed for those.
            // LIRA-321: skipped when `customerPayments` carries the fee line
            // (already booked by `bookCustomerLegs` above).
            if (isFeeCollectedSeparately && !deferPayment && !customerLines) {
              bookFeeCollectionLegs({
                feePayments: data.feePayments!,
                feeAmount: fee,
                currency: cashCurrency,
                provider: data.provider,
                noteSuffix: "RECEIVE fee (customer-paid)",
                contextLabel: `${data.provider} RECEIVE fee collection`,
              });
            }

            // LIRA-336: the customer's lines (with the added change) are
            // already written — a payout of 0 would raise nothing, leaving
            // their extra in the drawer unexplained. Refused.
            if (walletAdded && (walletAdded.usd > 0 || walletAdded.lbp > 0)) {
              if (!(payoutAmount > 0)) {
                throw new Error(
                  `${ADDED_CHANGE_NOT_ALLOWED_MESSAGE} (${data.provider} RECEIVE: there is no payout to raise)`,
                );
              }
            }

            if (payoutAmount > 0 && !deferPayment) {
              if (cashoutMethod === "CUSTOMER_ACCOUNT") {
                // Credit customer's account instead of paying cash
                if (!resolvedPrimaryClientId) {
                  throw new Error(
                    "Client is required for CUSTOMER_ACCOUNT cashout",
                  );
                }
                const debtService = getDebtService();
                debtService.addCreditOrThrow({
                  clientId: resolvedPrimaryClientId,
                  amountUsd: cashCurrency === "USD" ? payoutAmount : 0,
                  amountLbp: cashCurrency === "LBP" ? payoutAmount : 0,
                  note: `${data.provider === "BINANCE" ? "Binance" : data.provider} RECEIVE cashout — credited to account`,
                  userId: createdBy,
                  transactionId: txnId,
                });
              } else {
                // Split payout (owner-reported 2026-07-30): post EACH IN leg
                // in its OWN currency against its own drawer — §4/lira-074,
                // the same rule the OMT/WHISH RECEIVE cash branch below
                // follows. The old code posted ONE lump of `payoutAmount` (a
                // service-currency magnitude) tagged with the FIRST leg's
                // currency. Reconcile first (S2 hard-reject) so a mis-keyed
                // split throws inside this db.transaction instead of
                // mis-booking; the tender rate (when sent) absorbs the
                // sheet's buy/sell spread (lira-095). `data.payments` is
                // already the IN set (rule 16 — OUT legs were partitioned
                // off at the top of createTransaction). CUSTOMER_ACCOUNT
                // legs count toward the payout total but route to store
                // credit, not a drawer — mirroring the SEND leg loop above.
                const payoutLegs = data.payments ?? [];
                // LIRA-336: the change the customer added raises the target
                // the payout lines cover (round-up / kept change measured
                // against it too). It needs payout lines: the no-legs
                // fallback below pays out only what is owed.
                const walletAddedAmount = addedIn(walletAdded, cashCurrency);
                if (
                  walletAddedAmount > 0 &&
                  !payoutLegs.some((l) => Math.abs(l.amount) > 0)
                ) {
                  throw new Error(
                    `${ADDED_CHANGE_NOT_ALLOWED_MESSAGE} (${data.provider} RECEIVE cashout: change the customer adds needs the payout lines)`,
                  );
                }
                const walletTarget = payoutAmount + walletAddedAmount;
                if (roundingClaimed) {
                  // LIRA-334: the legs must cover owed + rounding (the
                  // resolver runs the same S2 reconcile against the raised
                  // target, plus the cap / currency / drawer-leg checks).
                  resolveReceiveRounding(
                    walletTarget,
                    cashCurrency,
                    payoutLegs,
                    `${data.provider} RECEIVE cashout`,
                  );
                } else if (receiveKeptClaimed) {
                  // Payout kept change: the legs must cover owed − kept
                  // (resolveKeptChange runs the same S2 reconcile against
                  // the reduced target, plus the cap/currency/tamper checks).
                  resolveReceiveKept(
                    walletTarget,
                    cashCurrency,
                    payoutLegs,
                    `${data.provider} RECEIVE cashout`,
                  );
                } else {
                  reconcileLegs({
                    inLegs: payoutLegs,
                    expectedTotals: expectedTotalIn(walletTarget, cashCurrency),
                    exchangeRate: stampedExchangeRate,
                    tenderExchangeRate: data.tender_exchange_rate,
                    context: `${data.provider} RECEIVE cashout`,
                  });
                }
                if (payoutLegs.length > 0) {
                  const providerLabel =
                    data.provider === "BINANCE" ? "Binance" : data.provider;
                  for (const leg of payoutLegs) {
                    const legAmount = Math.abs(leg.amount);
                    if (legAmount <= 0) continue;
                    if (leg.method === "CUSTOMER_ACCOUNT") {
                      if (!resolvedPrimaryClientId) {
                        throw new Error(
                          "Client is required for CUSTOMER_ACCOUNT cashout",
                        );
                      }
                      getDebtService().addCreditOrThrow({
                        clientId: resolvedPrimaryClientId,
                        amountUsd: leg.currencyCode === "USD" ? legAmount : 0,
                        amountLbp: leg.currencyCode === "LBP" ? legAmount : 0,
                        note: `${providerLabel} RECEIVE cashout — credited to account`,
                        userId: createdBy,
                        transactionId: txnId,
                      });
                    } else if (isDrawerAffectingMethod(leg.method)) {
                      const legDrawer = paymentMethodToDrawerName(leg.method);
                      insertPayment.run(
                        txnId,
                        leg.method,
                        legDrawer,
                        leg.currencyCode,
                        -legAmount,
                        `${leg.method} paid to customer (${providerLabel} RECEIVE)`,
                        createdBy,
                      );
                      upsertBalanceDelta.run(
                        legDrawer,
                        leg.currencyCode,
                        -legAmount,
                      );
                    }
                  }
                } else {
                  // No structured legs (legacy/scripted callers): single
                  // lump in the service cash currency via the cashout
                  // method's drawer.
                  const cashoutDrawer =
                    paymentMethodToDrawerName(cashoutMethod);
                  insertPayment.run(
                    txnId,
                    cashoutMethod,
                    cashoutDrawer,
                    cashCurrency,
                    -payoutAmount,
                    `${cashoutMethod} paid to customer (Binance RECEIVE)`,
                    createdBy,
                  );
                  upsertBalanceDelta.run(
                    cashoutDrawer,
                    cashCurrency,
                    -payoutAmount,
                  );
                }
              }
            }
          }

          // Commission row for profit reporting (fee = commission for
          // Binance/app wallets). Reporting-only — always carries a 0 drawer
          // delta because the fee is already realized elsewhere: modes A/B
          // implicitly, via the cash-vs-crypto spread above (`payoutAmount =
          // cryptoAmount - fee`); mode C (app wallets, `isFeeCollectedSeparately`)
          // explicitly, via `bookFeeCollectionLegs` above. Either way this row
          // never double-books the fee — it exists purely so profit
          // reporting can see it.
          if (fee > 0) {
            insertPayment.run(
              txnId,
              "COMMISSION",
              systemDrawer,
              cashCurrency,
              0, // No drawer delta — fee already realized (spread or fee legs) above
              `Commission (${data.provider} fee: $${fee})`,
              createdBy,
            );
          }
        } else if (data.serviceType === "SEND") {
          // ─── SEND: customer gives money to shop, shop sends via provider ───
          //
          // Primary Cash Drawer plan (owner verdict 2026-07-30):
          // OMT_System/Whish_System is the shop's PHYSICAL CASH DRAWER, not a
          // balance held inside the provider's own books (PR #66's float
          // model, rejected). There is no separate "draw the float down"
          // posting anymore — the customer's cash leg itself (below, routed
          // through `resolveServiceCashDrawer`) lands directly in the PCD
          // when the transaction runs on the primary system. The provider
          // relationship is captured purely in the supplier ledger
          // (`grossOwedDelta`, §8.3), never in a drawer leg.
          //
          // Fee handling (`data.amount` is always the pre-netted principal —
          // see the note on `totalCollected` below): the customer hands over
          // principal + fee (+ any payment-method surcharge); every cent of
          // that lands in a real drawer (PCD for cash, the wallet's own
          // drawer for non-cash) — see OmtSystemFeeCharacterization.test.ts
          // for the per-case invariant this must satisfy.
          const sentAmount = Math.abs(data.amount);
          // f — resolved once, above (resolvedProviderFee), shared with the
          // RECEIVE branch and the supplier-ledger booking (rule 14).
          const providerFeeAmt = resolvedProviderFee;

          // Amount the customer owes BEFORE any payment-method surcharge
          // (pmFee) = principal + f, in BOTH fee modes.
          //
          // Do NOT branch on `data.includingFees` here. `data.amount` that
          // reaches this repository is ALWAYS the net principal: the frontend
          // back-calculates `sentAmount = budget − fee` before the IPC call
          // when the fee-included toggle is on (Services/index.tsx). So a
          // $100 budget with a $1 fee arrives as amount=99, omtFee=1, and the
          // customer's leg is $100 — subtracting f again here made the
          // reconciler expect $99 against a $100 leg and hard-reject every
          // fee-included SEND (owner-reported 2026-07-30):
          //   "expected $99.00 … got $100.00 … diff $1.00"
          // Guarded by the fee-included cases in
          // OmtSystemFeeCharacterization.test.ts, which send the REAL
          // frontend payload shape (pre-netted amount + separate fee).
          const totalCollected = sentAmount + providerFeeAmt;

          // LIRA-365 — the discount the cashier gave (refused above unless
          // this is a walk-in system SEND paid with legs). It lowers only
          // what the customer hands over; `totalCollected` (what is owed to
          // the provider) stays whole, and the shop books the gap below as
          // a "Discount given" expense.
          const discountGiven = Math.max(0, data.discount_amount ?? 0);
          if (discountGiven >= totalCollected) {
            throw new BusinessRuleError(DISCOUNT_ABOVE_TOTAL_MESSAGE);
          }

          // Amount the customer physically hands over = totalCollected + pmFee.
          // The pmFee stays in the payment method's wallet drawer as immediate shop profit.
          const totalCustomerPays = totalCollected + pmFee - discountGiven;

          // Per-leg PM fee helper — defined here so it's available in both
          // the payment crediting block and the TRANSFER block below.
          // Distributes the total pmFee proportionally across non-cash legs.
          const totalNonCashPaid = data.payments
            ? data.payments
                .filter((p) => isNonCashDrawerMethod(p.method))
                .reduce((s, p) => s + Math.abs(p.amount), 0)
            : 0;
          const perLegPmFee = (leg: {
            method: string;
            currencyCode: string;
            amount: number;
          }): number => {
            if (
              !data.payments ||
              !isNonCashDrawerMethod(leg.method) ||
              totalNonCashPaid === 0
            )
              return 0;
            return (Math.abs(leg.amount) / totalNonCashPaid) * pmFee;
          };

          // S2 hard-reject reconciliation (Payment-Legs Integrity plan): the
          // customer's legs must cover totalCustomerPays (sent amount +
          // provider fee + payment-method fee) — the same total this branch
          // credits to drawers/debt below. No-ops on an empty `data.payments`
          // (legacy single-payment fallback) or under deferPayment (session
          // basket owns the customer-cash side).
          if (!deferPayment) {
            reconcileLegs({
              inLegs: data.payments,
              outLegs: returnLegs,
              keptChange: {
                usd: data.kept_change_usd,
                lbp: data.kept_change_lbp,
              },
              // LIRA-319: the legs cover the extra too.
              expectedTotals: withExtra(
                expectedTotalIn(totalCustomerPays, currency),
              ),
              exchangeRate: stampedExchangeRate,
              tenderExchangeRate: data.tender_exchange_rate,
              context: `${data.provider} SEND`,
            });
          }

          // LIRA-365 — the discount is the shop's cost: one books-only,
          // auto "Discount given" expense linked to this row. The generic
          // void/refund cascade (`_cascadeExpenseSiblingVoid`) voids it.
          if (discountGiven > 0) {
            bookDiscountGivenExpense({
              parentSourceTable: "financial_services",
              parentSourceId: id,
              parentLabel: `${providerDisplayLabel(data.provider)} send #${id}`,
              amount: discountGiven,
              currency,
              exchangeRate: stampedExchangeRate,
              userId: createdBy,
              transactionTime: data.transaction_time,
            });
          }

          if (deferPayment) {
            // Deferred (session basket): skip ALL customer cash-in legs,
            // pmFee rows, and debt creation — the basket recorder
            // (SessionPaymentService.recordBasketPayment) owns the entire
            // customer-cash side for a deferred item. Primary Cash Drawer
            // plan §3 Phase D (a separate agent's slice, not this file):
            // under the old float model this branch's SEND still posted an
            // unconditional internal float leg even when deferred (the
            // "reserve stays on the transaction" the old comment here
            // described); that leg no longer exists — there is nothing
            // internal left to post, because the PCD only moves via real
            // cash legs now. The basket recorder must itself split each cash
            // leg's PCD-eligible pro-rata share (item-provider === baseSystem)
            // from the General remainder and post both sides directly.
          } else if (data.payments && data.payments.length > 0) {
            // Validate: DEBT leg requires client name + phone (for debt_ledger client_id)
            const hasDebtLeg = data.payments.some(
              (p) => p.method === "CUSTOMER_ACCOUNT",
            );
            if (hasDebtLeg && !data.clientId) {
              if (!data.clientName?.trim()) {
                throw new Error("Client name is required when paying by debt");
              }
              if (!data.phoneNumber?.trim()) {
                throw new Error("Phone number is required when paying by debt");
              }
            }

            // Multi-payment mode:
            // The frontend bakes PM fee INTO the non-cash leg amounts before sending.
            // e.g. WHISH wallet $49.50 + $0.50 PM fee → sent as $50.00
            // We need to:
            //   1. Credit the FULL leg amount to the wallet drawer (customer payment in)
            //   2. Insert a PM_FEE row for the pm fee portion (for profit reporting)
            //   3. Transfer only (leg.amount - pmFee) to the system drawer

            for (const p of data.payments) {
              if (p.method === "CUSTOMER_ACCOUNT") continue; // Debt handled separately below
              if (!isDrawerAffectingMethod(p.method)) continue;
              // Primary Cash Drawer plan §2#2: a cash-family leg on a
              // primary-system SEND lands in the PCD, not General.
              const drawerName = resolveServiceCashDrawer(
                p.method,
                cashDrawerCtx,
              );
              const legPmFee = perLegPmFee(p);
              // Credit FULL amount (incl. PM fee) to wallet drawer
              insertPayment.run(
                txnId,
                p.method,
                drawerName,
                p.currencyCode,
                Math.abs(p.amount),
                note,
                createdBy,
              );
              upsertBalanceDelta.run(
                drawerName,
                p.currencyCode,
                Math.abs(p.amount),
              );
              // Insert PM_FEE audit row for non-cash legs (for profit page reporting)
              if (legPmFee > 0) {
                insertPayment.run(
                  txnId,
                  "PM_FEE",
                  drawerName,
                  p.currencyCode,
                  legPmFee,
                  `Payment method fee (${pmFeeRate ? `${(pmFeeRate * 100).toFixed(2)}%` : "flat"})`,
                  createdBy,
                );
                // Note: no extra balance delta — PM_FEE is already in the credited amount above
              }
            }

            // Handle DEBT legs: insert into debt_ledger linked to this transaction
            const debtLegs = data.payments.filter(
              (p) => p.method === "CUSTOMER_ACCOUNT",
            );
            if (debtLegs.length > 0) {
              // Resolve clientId — the primary client resolved above (the
              // picked id, else found/created from the name + phone; an
              // account line always creates it, LIRA-387). The legacy
              // clientName/phoneNumber pair is the fallback for a caller
              // that sends only those.
              let resolvedClientId =
                data.clientId ?? resolvedPrimaryClientId ?? undefined;
              if (!resolvedClientId && data.clientName && data.phoneNumber) {
                resolvedClientId = this.findOrCreateClientByPhone({
                  name: data.clientName,
                  phone: data.phoneNumber,
                  create: true,
                  notes: "Auto-created from service debt payment",
                  tenantId,
                });
              }

              if (!resolvedClientId) {
                throw new Error(
                  "Could not resolve client for debt — name and phone are required",
                );
              }

              // Update the unified transaction's client_id so it appears correctly
              // in profits by-client, activity logs, and debt detail eye button
              this.db
                .prepare(
                  `UPDATE transactions SET client_id = ? WHERE id = ? AND tenant_id = ?`,
                )
                .run(resolvedClientId, txnId, tenantId);

              for (const debtLeg of debtLegs) {
                const debtAmtUsd =
                  debtLeg.currencyCode === "USD" ? Math.abs(debtLeg.amount) : 0;
                const debtAmtLbp =
                  debtLeg.currencyCode === "LBP" ? Math.abs(debtLeg.amount) : 0;
                const debtNote = transferSendDebtNote({
                  provider: data.provider,
                  amount: sentAmount,
                  fee: providerFeeAmt,
                  extra: extraIn(currency),
                  currency,
                  reference: data.referenceNumber,
                  onAccount: {
                    amount: Math.abs(debtLeg.amount),
                    currency: debtLeg.currencyCode,
                  },
                });
                bookTypedDebt({
                  clientId: resolvedClientId,
                  transactionType: "Service Debt",
                  amountUsd: debtAmtUsd,
                  amountLbp: debtAmtLbp,
                  transactionId: txnId,
                  note: debtNote,
                  createdBy,
                  tenantId,
                });
              }
            }
          } else {
            // Single payment: customer hands over totalCustomerPays (includes PM fee)
            if (paidBy === "CUSTOMER_ACCOUNT") {
              // DEBT single payment: validate + find/create client + insert debt_ledger
              if (!data.clientName?.trim()) {
                throw new Error("Client name is required when paying by debt");
              }
              if (!data.phoneNumber?.trim()) {
                throw new Error("Phone number is required when paying by debt");
              }

              // Find or auto-create client
              const existingClient = this.db
                .prepare(
                  `SELECT id FROM clients WHERE phone_number = ? AND tenant_id = ? LIMIT 1`,
                )
                .get(data.phoneNumber, tenantId) as { id: number } | undefined;
              const debtClientId = existingClient
                ? existingClient.id
                : Number(
                    this.db
                      .prepare(
                        `INSERT INTO clients (full_name, phone_number, notes, tenant_id, created_at)
                         VALUES (?, ?, ?, ?, ?)`,
                      )
                      .run(
                        data.clientName,
                        data.phoneNumber,
                        "Auto-created from service debt payment",
                        tenantId,
                        // LIRA-306 FR-021: the event time on an offline replay.
                        requestNow(),
                      ).lastInsertRowid,
                  );

              // Update the unified transaction's client_id so it appears
              // correctly in profits by-client, activity logs, and debt detail
              this.db
                .prepare(
                  `UPDATE transactions SET client_id = ? WHERE id = ? AND tenant_id = ?`,
                )
                .run(debtClientId, txnId, tenantId);

              bookTypedDebt({
                clientId: debtClientId,
                transactionType: "Service Debt",
                // LIRA-319: the client owes the extra too (FR-015).
                amountUsd: currency === "USD" ? totalCollected + extraUsd : 0,
                amountLbp: currency === "LBP" ? totalCollected + extraLbp : 0,
                transactionId: txnId,
                note: transferSendDebtNote({
                  provider: data.provider,
                  amount: sentAmount,
                  fee: providerFeeAmt,
                  extra: extraIn(currency),
                  currency,
                  reference: data.referenceNumber,
                }),
                createdBy,
                tenantId,
              });
            } else {
              // Non-debt single payment: credit to drawer.
              // Primary Cash Drawer plan §2#2: primary-system cash → PCD.
              //
              // LIRA-125 (2026-08-10, fixed): this used to ALSO require
              // `!data.partnerId`, skipping the credit entirely for a
              // THROUGH-partner SEND sent via this legacy single-
              // `paidByMethod` shape — while the multi-leg `payments[]` loop
              // above (same SEND branch, no such gate) credited correctly
              // for the identical business event. PARTNER_DISBURSEMENT_
              // MATRIX.md rows 2 vs 3: same money movement, two different
              // answers depending only on which payload shape the caller
              // happened to send. `isForPartner` already took its own
              // early-return dispatch before this code is ever reached (see
              // the top of `createTransaction`), so `data.partnerId` being
              // set here can only mean THROUGH mode — and the owner's rule
              // (2026-08-10) is explicit: "in all cases ... we are paying,"
              // a THROUGH-partner SEND hands the customer real cash/money,
              // so a real drawer must move regardless of partner
              // attachment. Rule 14: ONE predicate for "does this leg
              // credit the drawer" — `isDrawerAffectingMethod` alone, now
              // shared unchanged by both this fallback and the multi-leg
              // loop; no more per-path special case for a partner being
              // attached. Guarded by the "LIRA-125" describe block in
              // FinancialServiceRepository.partner.test.ts.
              const paidByDrawer = resolveServiceCashDrawer(
                paidBy,
                cashDrawerCtx,
              );
              if (isDrawerAffectingMethod(paidBy)) {
                // LIRA-319: plus the extra (in this currency — checked).
                const paidWithExtra = totalCustomerPays + extraIn(currency);
                insertPayment.run(
                  txnId,
                  paidBy,
                  paidByDrawer,
                  currency,
                  paidWithExtra,
                  note,
                  createdBy,
                );
                upsertBalanceDelta.run(paidByDrawer, currency, paidWithExtra);
              }
            }
          }

          // Record PM_FEE payment row for immediate profit tracking (single non-cash only;
          // for multi-payment the frontend already baked it into each leg's amount).
          // Deferred (session basket): pmFee is owned by the basket — skip it here.
          if (
            !deferPayment &&
            pmFee > 0 &&
            !(data.payments && data.payments.length > 0)
          ) {
            // Primary Cash Drawer plan §2#2: route the PM_FEE audit row's
            // drawer through the same resolver (a no-op fallthrough here in
            // practice — pmFee is only > 0 for non-cash/wallet methods, and
            // the resolver only reroutes cash-family methods — kept for
            // consistency with every other paymentMethodToDrawerName site on
            // this path).
            const walletDrawer = resolveServiceCashDrawer(
              paidBy,
              cashDrawerCtx,
            );
            insertPayment.run(
              txnId,
              "PM_FEE",
              walletDrawer,
              currency,
              pmFee,
              `Payment method fee (${pmFeeRate ? `${(pmFeeRate * 100).toFixed(2)}%` : "flat"})`,
              createdBy,
            );
            // Note: no extra upsertBalanceDelta here — the PM fee is already included
            // in the totalCustomerPays credited to the wallet drawer above.
            // This row is purely for reporting/profit visibility.
          }

          // Primary Cash Drawer plan §2#1: the SEND float leg (SEND drew the
          // system drawer down by the principal, modeling OMT_System/
          // Whish_System as a spendable balance inside the provider's own
          // books, PR #66) is DELETED. There is no balance to track inside
          // the provider's system anymore — the drawer now moves ONLY
          // because real cash physically moved, and every cash leg above
          // (the split-leg loop and the single-payment branch) already
          // routes through `resolveServiceCashDrawer`, which lands a
          // primary-system CASH leg in the PCD directly. No separate
          // "reserve" posting is needed or correct under this model.
        } else {
          // ─── RECEIVE: provider sends money to customer, shop pays cash out ───
          //
          // Primary Cash Drawer plan §2#1: the RECEIVE float leg (RECEIVE
          // filled the system drawer back up by the bare principal, modeling
          // OMT_System/Whish_System as a spendable balance inside the
          // provider's own books, PR #66) is DELETED — there is no balance
          // to track inside the provider's system anymore. The drawer moves
          // only via the real cash legs below (fee leg, cashout payout),
          // each routed through `resolveServiceCashDrawer`.
          //
          // Customer fee f (resolvedProviderFee, shared with SEND and the
          // supplier-ledger booking below, rule 14). Defaults to 0, which
          // collapses every formula below to bare principal / no fee leg.
          //   includingFees=false (fee ON TOP)  → the shop pays out the FULL
          //     receiveAmount; the customer additionally PAYS the fee f via
          //     a separate leg below.
          //   includingFees=true (fee INCLUDED) → the fee is netted OUT of
          //     the payout instead: the shop pays out only
          //     (receiveAmount − f).
          const receiveAmount = Math.abs(data.amount);
          const receiveFeeAmt = resolvedProviderFee;
          const receiveFeeIncluded = data.includingFees === true;
          const payoutAmount = receiveFeeIncluded
            ? Math.max(0, receiveAmount - receiveFeeAmt)
            : receiveAmount;
          // LIRA-391: legs present ⇒ "CASH" here means "the per-leg path"
          // (`postPayoutLegs` books each leg from its own drawer). Only OMT /
          // WHISH have that path: other providers (BOB, OTHER — no screen
          // sends them, REST can) keep the flag, unchanged, or an account
          // payout would lose its credit.
          const cashoutMethod = useSystemDrawerFlow
            ? routedCashout
            : data.cashoutMethod || "CASH";
          const receivePayoutKind = useSystemDrawerFlow
            ? payoutKind
            : cashoutMethod;

          // LIRA-336 — change the customer adds, verified BEFORE any leg of
          // this branch is written (the up-front block refused every shape
          // but a walk-in OMT/WHISH CASH cashout). On a Whish receive with
          // the fee paid on top through fee lines, the extra rides in those
          // lines (one IN section on screen, research R5): measured against
          // the fee. Otherwise it is `customerPayments`, measured against 0
          // (the customer owes nothing on a receive).
          const feeLinesApply =
            !deferPayment &&
            !receiveFeeIncluded &&
            receiveFeeAmt > 0 &&
            data.provider !== "OMT" &&
            !!data.feePayments &&
            data.feePayments.length > 0;
          // LIRA-336 phase 2 (FR-014): CASH and wallet cashouts alike (the
          // up-front block refused CUSTOMER_ACCOUNT).
          const systemAdded: AddedChange | null =
            addedClaimed &&
            useSystemDrawerFlow &&
            cashoutMethod !== "CUSTOMER_ACCOUNT" &&
            !deferPayment
              ? feeLinesApply
                ? resolveReceiveAdded(
                    data.feePayments,
                    { amount: receiveFeeAmt, currency },
                    currency,
                    `${data.provider} RECEIVE fee collection`,
                  )
                : resolveReceiveAdded(
                    data.customerPayments,
                    { amount: 0, currency },
                    currency,
                    `${data.provider} RECEIVE cashout`,
                  )
              : null;
          const systemAddedAmount = addedIn(systemAdded, currency);

          // Customer-paid fee leg (fee-on-top only): collected in the same
          // drawer the payout itself would use — CASH/CUSTOMER_ACCOUNT both
          // resolve as a cash-family charge (a debt credit has no drawer of
          // its own, but the fee itself is still real cash the customer
          // hands over), routed through the resolver so a primary-system
          // RECEIVE's fee lands in the PCD (plan §2#2 — this site was
          // previously HARDCODED to "General"). Skipped under deferPayment —
          // no session-basket caller sends a RECEIVE fee today (new
          // capability, not yet wired into the basket path).
          //
          // LIRA-124 (2026-08-10): USED to also skip this leg for a
          // THROUGH-partner transaction (`!skipSystemDrawer`,
          // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §2 bug 5) on the theory that
          // "the partner handles the payout, not our cash." That theory is
          // wrong under the owner's rule: the customer is standing at THIS
          // shop's counter, paying THIS shop's fee, regardless of which
          // system rail the transfer rides on — skipping the fee leg while
          // still handing the customer their (full, un-netted) payout below
          // was foregone revenue, not a phantom-credit guard. The
          // fee-on-top leg now posts unconditionally (same as walk-in);
          // `!skipSystemDrawer` removed.
          //
          // D1 cutover (OWNER_NOTES_2026-09-21.md §2b): `data.provider !==
          // "OMT"` added — OMT system RECEIVE never takes a fee from the
          // customer at all, whether walk-in or THROUGH-partner (both reach
          // this same branch). The hard-reject guards near
          // `resolvedProviderFee` already stop `includingFees`/`feePayments`
          // from reaching here for OMT; this stops the LEGACY single-leg
          // fallback (the `else` a few lines down) from posting one too, so
          // `omtFee` stays purely informational (drives the commission
          // calculation only) exactly as the owner's rule requires. WHISH is
          // unaffected — its fee, when charged, still moves the drawer here;
          // only its supplier-ledger/profit treatment changed (see
          // `grossOwedDelta`/`whishReceiveFeeProfit`).
          if (
            !deferPayment &&
            !receiveFeeIncluded &&
            receiveFeeAmt > 0 &&
            data.provider !== "OMT"
          ) {
            if (data.feePayments && data.feePayments.length > 0) {
              // Phase A (owner decision #1, 2026-08-06): operator-chosen fee
              // legs — split allowed, any real tender method including
              // CUSTOMER_ACCOUNT. Reconciled hard-reject (S2) against the
              // transaction's OWN fee, mirroring the payout reconcile below.
              // Rule 14 (Phase D extraction): booked by the SAME shared
              // `bookFeeCollectionLegs` helper the app-wallet mode-C branch
              // (isAppWallet, above) uses — this used to be its own inline
              // reconcile+loop; the two are now one definition.
              bookFeeCollectionLegs({
                feePayments: data.feePayments,
                feeAmount: receiveFeeAmt,
                currency,
                provider: data.provider,
                noteSuffix: "RECEIVE fee (customer-paid)",
                contextLabel: `${data.provider} RECEIVE fee collection`,
                // LIRA-336: the change the customer added in the fee lines.
                ...(feeLinesApply && systemAddedAmount > 0
                  ? { addedChange: systemAddedAmount }
                  : {}),
              });
            } else {
              // Legacy fallback (no operator-chosen fee legs): synthesize ONE
              // leg on the collapsed cashout method — same drawer routing as
              // before, except the leg's `method` column now stores the REAL
              // tender ("CASH" or the wallet cashoutMethod) instead of the
              // retired "FEE" literal (owner decision #9) — the note is the
              // discriminator, not the method string.
              // LIRA-391: the payout's kind, read from the legs when sent.
              const feeMethod =
                receivePayoutKind === "CASH" ||
                receivePayoutKind === "CUSTOMER_ACCOUNT"
                  ? "CASH"
                  : receivePayoutKind;
              const feeDrawer = resolveServiceCashDrawer(
                feeMethod,
                cashDrawerCtx,
              );
              insertPayment.run(
                txnId,
                feeMethod,
                feeDrawer,
                currency,
                receiveFeeAmt,
                `${data.provider} RECEIVE fee (customer-paid)`,
                createdBy,
              );
              upsertBalanceDelta.run(feeDrawer, currency, receiveFeeAmt);
            }
          }

          if (cashoutMethod === "CUSTOMER_ACCOUNT") {
            // CUSTOMER_ACCOUNT: don't debit any drawer, create credit in
            // debt_ledger — net of the fee when fee-included (payoutAmount
            // already reflects that).
            if (!deferPayment) {
              if (!resolvedPrimaryClientId) {
                throw new Error(
                  "Client is required for CUSTOMER_ACCOUNT cashout",
                );
              }
              // `payoutAmount > 0`: the throwing credit (G13) rejects a 0/0
              // credit, which the old swallowing addCredit silently dropped —
              // nothing to credit is still nothing to post.
              if (payoutAmount > 0) {
                getDebtService().addCreditOrThrow({
                  clientId: resolvedPrimaryClientId,
                  amountUsd: currency === "USD" ? payoutAmount : 0,
                  amountLbp: currency === "LBP" ? payoutAmount : 0,
                  note: `${data.provider} RECEIVE cashout — credited to account`,
                  userId: createdBy,
                  transactionId: txnId,
                });
              }
            }
          } else {
            // Non-CUSTOMER_ACCOUNT: debit the appropriate drawer based on cashout method
            // For CASH → PCD (primary system) / General (otherwise),
            // OMT → OMT_App, WHISH → Whish_App, BINANCE → Binance — plan §2#2.
            const cashoutDrawer = resolveServiceCashDrawer(
              cashoutMethod,
              cashDrawerCtx,
            );

            if (!useSystemDrawerFlow) {
              // Other providers (BOB/OTHER/etc.): single drawer, positive
              // (money coming in) — the PCD only ever applies to OMT/WHISH
              // (useSystemDrawerFlow), so these providers never route here.
              const drawerName = data.paidByMethod
                ? paymentMethodToDrawerName(data.paidByMethod)
                : systemDrawer;
              const paymentMethod = data.paidByMethod || data.provider;
              insertPayment.run(
                txnId,
                paymentMethod,
                drawerName,
                currency,
                receiveAmount,
                note,
                createdBy,
              );
              upsertBalanceDelta.run(drawerName, currency, receiveAmount);
            }

            // Debit the cashout drawer for the payout to customer — net of
            // the fee when fee-included (payoutAmount already reflects
            // that). Deferred (session basket): an OMT/WHISH RECEIVE is a
            // NEGATIVE cart item, but Phase F (BIDIRECTIONAL_PAYMENT_LEGS_
            // PLAN.md §4) no longer nets it into a single basket number —
            // the checkout modal computes the GROSS payout bucket
            // separately from the GROSS charge bucket and emits an explicit
            // per-currency `kind: "PAYOUT"` OUT leg (operator-chosen
            // method), which `SessionPaymentService.recordBasketPayment`
            // posts (PCD/General split by the basket's payout-side share —
            // bug 7). Skip the payout here regardless — to avoid
            // double-counting it, the basket recorder's own leg is the ONLY
            // posting for this item (no separate internal float side exists
            // anymore to fall back on; see the Phase D note on the SEND
            // branch's deferPayment comment above). Non-session callers
            // post it normally.
            if (
              !deferPayment &&
              cashoutMethod !== "CASH" &&
              useSystemDrawerFlow
            ) {
              // Wallet cashouts (OMT/WHISH/BINANCE): debit the wallet drawer.
              // LIRA-124: used to also require `!skipSystemDrawer`, skipping
              // this for THROUGH-partner mode. Removed — `isForPartner` never
              // reaches this branch (its own early return handles the payout
              // via `processReturnLegs` and exits before this code runs), so
              // the only mode that used to hit this gate was THROUGH, and the
              // owner's rule is that a THROUGH-partner RECEIVE's payout is
              // real money the shop hands the customer, from the operator's
              // chosen drawer, exactly like a walk-in. This is the wallet the
              // shop OWNS (OMT_App/Whish_App/Binance) — distinct from
              // OMT_System/Whish_System (the PCD) and from the supplier
              // ledger (the provider-obligation tracking, gated separately by
              // `skipSecondarySupplierLedger` and untouched by this change).
              //
              // LIRA-336 phase 2 (FR-014): with an added-change claim the
              // payout is posted LINE BY LINE (each line out of its own
              // drawer: a WHISH line → Whish_App) and the customer's lines go
              // into their own drawers, exactly as the CASH branch below.
              // `postPayoutLegs` refuses a claim with no payout lines, so a
              // verified claim can never fall through to the lump. Without
              // a claim: the legacy lump, unchanged (FR-008).
              if (systemAdded) {
                if (systemAdded.measured && !feeLinesApply) {
                  writeCustomerLegs(this.db, {
                    measured: systemAdded.measured,
                    debtType: "Service Debt",
                    clientId: resolvedPrimaryClientId ?? null,
                    transactionId: txnId,
                    drawerFor: (leg) =>
                      resolveServiceCashDrawer(leg.method, cashDrawerCtx),
                    tenantId,
                    createdBy,
                    note: `Change added by the customer (${data.provider} RECEIVE)`,
                  });
                }
                postPayoutLegs({
                  db: this.db,
                  legs: data.payments,
                  payoutAmount,
                  currency,
                  exchangeRate: stampedExchangeRate,
                  tenderExchangeRate: data.tender_exchange_rate,
                  addedChange: { usd: systemAdded.usd, lbp: systemAdded.lbp },
                  context: `${data.provider} RECEIVE cashout`,
                  txnId,
                  tenantId,
                  createdBy,
                  resolveDrawer: (method) =>
                    resolveServiceCashDrawer(method, cashDrawerCtx),
                  fallbackMethod: cashoutMethod,
                  note: `${cashoutMethod} paid to customer (${data.provider} RECEIVE)`,
                });
              } else {
                insertPayment.run(
                  txnId,
                  cashoutMethod,
                  cashoutDrawer,
                  currency,
                  -payoutAmount,
                  `${cashoutMethod} paid to customer (${data.provider} RECEIVE)`,
                  createdBy,
                );
                upsertBalanceDelta.run(cashoutDrawer, currency, -payoutAmount);
              }
            } else if (
              !deferPayment &&
              cashoutMethod === "CASH" &&
              useSystemDrawerFlow
            ) {
              // CASH cashout: shop physically pays the customer from the PCD
              // (or General, off the primary system).
              //
              // LIRA-124 (2026-08-10): used to ALSO require `!skipSystemDrawer
              // && !skipGeneralDrawer`, with this comment claiming the branch
              // was "skipped for FOR-partner mode (partner handles the
              // payout, not our cash)." That was stale/mislabeled on two
              // counts: (1) `skipGeneralDrawer` (`= isForPartner`) can never
              // be false here — `isForPartner` takes its own early-return
              // dispatch above and never reaches this code, so
              // `!skipGeneralDrawer` was always true, a no-op; (2) the live
              // half of the old condition, `!skipSystemDrawer`
              // (`= isThroughPartner`), was blocking THROUGH-partner RECEIVEs
              // instead — and a THROUGH-partner RECEIVE on the shop's
              // secondary system is the ONLY way to RECEIVE there at all (see
              // the walk-in-secondary-system rejection above), so this
              // "skip" fired on the mandatory path, not an edge case. The
              // owner's rule: the operator-chosen payout method decides which
              // of OUR drawers is debited, and it must be debited, in every
              // partner mode a walk-in customer is being paid in cash. Both
              // conditions removed; this branch now runs exactly like a
              // walk-in RECEIVE's CASH cashout, whether or not a partner is
              // attached.
              //
              // A split payout (e.g. 190 USD + 540,000 LBP for one transfer) arrives
              // as multi-currency IN legs (the "Cashout" payment lines). Deduct EACH
              // in its own currency so both drawers move — otherwise the non-primary
              // currency leg is silently dropped and the drawer over-counts the primary
              // currency. Only the IN legs are the payout: OUT/return (change) legs are
              // debited exactly once by the return-leg loop later in this transaction,
              // so they must NOT be included here (doing so double-debits them).
              //
              // Primary Cash Drawer plan §8.5 — OWNER REVERSAL 2026-08-01:
              // decision #11 originally BLOCKED a payout the primary cash
              // drawer could not cover. The owner reversed it: every drawer in
              // this system may already go negative, blocking a live payout
              // strands the operator with a customer at the counter, and a
              // negative simply means cash was physically taken from another
              // drawer without the transfer being recorded yet. Deliberately
              // no balance check here.
              //
              // CARRIER_LINES_VALIDITY_PLAN.md Phase 6: this loop is now the
              // SHARED `postPayoutLegs` (moneyPosting.ts), reused by the
              // telecom credit buy-back (RechargeRepository) — rule 14. Its
              // per-leg CUSTOMER_ACCOUNT branch (modeled on the app-wallet
              // payout loop above, `onCustomerAccountLeg`) also fixes a
              // latent bug this exact shape had: the old inline loop filtered
              // CUSTOMER_ACCOUNT legs OUT of the posting set while
              // `reconcileLegs` still counted them in its sum, so a mixed
              // CASH+CUSTOMER_ACCOUNT payout reconciled successfully yet the
              // account was never credited AND the "no legs" fallback then
              // paid the full amount a second time in cash.
              // Payout kept change (owner decision 2026-10-07): verified
              // here, then the legs reconcile against owed − kept.
              // LIRA-334: a round-up claim is verified first (it refuses a
              // claim together with kept change).
              // LIRA-336: the round-up and kept change are measured against
              // owed + added, so money the customer added is never booked as
              // either (FR-003). The customer's own lines (customerPayments)
              // land in the same cash drawer as the payout; fee lines were
              // already written by `bookFeeCollectionLegs` above.
              const owedPlusAdded = payoutAmount + systemAddedAmount;
              const cashRounding = roundingClaimed
                ? resolveReceiveRounding(
                    owedPlusAdded,
                    currency,
                    data.payments,
                    `${data.provider} RECEIVE cashout`,
                  )
                : undefined;
              const receiveKept = receiveKeptClaimed
                ? resolveReceiveKept(
                    owedPlusAdded,
                    currency,
                    data.payments,
                    `${data.provider} RECEIVE cashout`,
                  )
                : undefined;
              if (systemAdded?.measured && !feeLinesApply) {
                writeCustomerLegs(this.db, {
                  measured: systemAdded.measured,
                  debtType: "Service Debt",
                  clientId: resolvedPrimaryClientId ?? null,
                  transactionId: txnId,
                  drawerFor: (leg) =>
                    resolveServiceCashDrawer(leg.method, cashDrawerCtx),
                  tenantId,
                  createdBy,
                  note: `Change added by the customer (${data.provider} RECEIVE)`,
                });
              }
              postPayoutLegs({
                db: this.db,
                legs: data.payments,
                payoutAmount,
                currency,
                exchangeRate: stampedExchangeRate,
                tenderExchangeRate: data.tender_exchange_rate,
                ...(receiveKept ? { keptChange: receiveKept } : {}),
                ...(cashRounding ? { roundingGiven: cashRounding } : {}),
                ...(systemAdded
                  ? {
                      addedChange: {
                        usd: systemAdded.usd,
                        lbp: systemAdded.lbp,
                      },
                    }
                  : {}),
                context: `${data.provider} RECEIVE cashout`,
                txnId,
                tenantId,
                createdBy,
                resolveDrawer: (method) =>
                  resolveServiceCashDrawer(method, cashDrawerCtx),
                note: `Cash paid to customer (${data.provider} RECEIVE)`,
                onCustomerAccountLeg: (usd, lbp) => {
                  if (!resolvedPrimaryClientId) {
                    throw new Error(
                      "Client is required for CUSTOMER_ACCOUNT cashout",
                    );
                  }
                  getDebtService().addCreditOrThrow({
                    clientId: resolvedPrimaryClientId,
                    amountUsd: usd,
                    amountLbp: lbp,
                    note: `${data.provider} RECEIVE cashout — credited to account`,
                    userId: createdBy,
                    transactionId: txnId,
                  });
                },
              });
            }
          }
        }

        // Commission inflow:
        // - OMT/WHISH (SEND or RECEIVE): commission is pending settlement → NO drawer movement
        //   The commission will be credited to General when the shop settles with OMT/WHISH.
        // - BINANCE: handled in the BINANCE-specific block above
        // - Other providers (BOB, etc.) SEND: commission earned immediately → General
        if (
          calculatedCommission &&
          calculatedCommission !== 0 &&
          !isBINANCE &&
          !isAppWallet
        ) {
          const isOmtWhishProvider =
            data.provider === "OMT" || data.provider === "WHISH";
          if (!isOmtWhishProvider) {
            // Non-OMT/WHISH: immediate commission inflow to drawer
            const commDrawer = useSystemDrawerFlow
              ? "General"
              : data.paidByMethod
                ? paymentMethodToDrawerName(data.paidByMethod)
                : systemDrawer;
            const delta = Math.abs(calculatedCommission);
            insertPayment.run(
              txnId,
              "COMMISSION",
              commDrawer,
              currency,
              delta,
              "Commission",
              createdBy,
            );
            upsertBalanceDelta.run(commDrawer, currency, delta);
          }
          // OMT/WHISH: commission stored on financial_services row for reporting only.
          // No drawer movement until settlement (SupplierRepository.settleTransactions).
        }
      }

      // Auto-record supplier debt (both flows). baseSystem /
      // skipSecondarySupplierLedger are resolved earlier (right after
      // isThroughPartner/isForPartner, alongside the walk-in-secondary
      // rejection) — rule 14, one definition, reused here unchanged.
      // LIRA-258 (owner D2, G4): no try/catch — a failed supplier posting
      // rolls the whole transaction back instead of committing without it,
      // and a missing or switched-off supplier is created / re-activated
      // (ensureSystemSupplier) instead of silently skipped. The secondary-
      // system skip is decided inside, BEFORE any lookup, so a THROUGH
      // transfer on the second system never re-activates that supplier.
      {
        const supplierRepo = getSupplierRepository();
        const supplier =
          skipSecondarySupplierLedger ||
          (data.serviceType === "SEND" && useCostPriceFlow) ||
          isWalletProvider(data.provider)
            ? undefined
            : supplierRepo.ensureSystemSupplier(data.provider);
        if (!supplier) {
          financialLogger.debug(
            { provider: data.provider },
            `No supplier posting for provider: ${data.provider}`,
          );
        } else {
          // Ledger amount — grossOwedDelta (rule 14, see its doc comment):
          // gross principal+fee for OMT/WHISH (plan §8.3, Phase 2 D1 — the
          // whole fee is owed to the provider; the shop's commission is no
          // longer netted out here, it settles separately).
          // resolvedProviderFee is the same `f` the SEND cash leg, the
          // RECEIVE fee leg, and this booking share (hoisted earlier
          // alongside storedWhishFee) — one resolution, several consumers.
          const ledgerAmount = grossOwedDelta({
            serviceType: data.serviceType,
            provider: data.provider,
            fee: resolvedProviderFee,
            cost,
            amount: data.amount,
            // Creation path: this row's own stamp (see the RECEIVE site above).
            commissionModel,
            commission,
            // D1 trace (OWNER_NOTES_2026-09-21.md §2b, matrix rows 1/2/4):
            // this is the ONE shared booking site for walk-in, THROUGH-
            // partner (LIRA-124 removed the `!skipSystemDrawer` gate that
            // used to route THROUGH differently) AND session-basket RECEIVE
            // (deferPayment does not skip this block — only the customer-
            // cash legs above are skipped for a basket item) — so stamping
            // `receiveFeeModel` here fixes all three cases at once: a
            // cutover row owes the full principal regardless of whether a
            // fee was ever collected in cash.
            receiveFeeModel,
          });

          // Ledger entry_type (C5 prepaid-units model):
          //   RECEIVE                  → PAYMENT (supplier settles with shop, reduces debt)
          //   SEND, legacy system flow → TOP_UP  (per-transfer supplier debt)
          //   SEND, cost/price flow    → NO ENTRY. The supplier debt was booked
          //     once at top-up time (TOP_UP via topUpFromSupplier); the sale only
          //     draws down the provider drawer (`cost` leg above). Booking a
          //     per-sale SALE_COST double-counted the same debt. Loto is the
          //     exception and books its own ledger in LotoTicketRepository.
          if (data.serviceType === "BILL") {
            // COMMISSION_AT_SETTLEMENT_PLAN.md §4 Phase 1 — the legacy
            // hardcoded 20,000 LBP bill commission is booked HERE only for
            // `commission_model = 0` rows (legacy replay paths — this
            // branches on the FLAG, not the date, per the plan's explicit
            // instruction). Every BILL this repository creates today is born
            // `commission_model = 1` (the stamp above gates on
            // `service_type === "BILL"` specifically — no OTHER service_type
            // is born commission_model = 1 yet, since Phase 2's OMT/WHISH
            // gross flip hasn't shipped; see that stamp's own comment), so in
            // practice this `=== 0` branch is dead for NEW bills and only
            // fires when replaying/backfilling legacy rows. New-model bills
            // book NOTHING at creation: they join the unsettled queue instead
            // (`isPendingSupplierSettlement` / `pendingSettlementSql()`) and
            // the shop enters the real commission at settlement, which books
            // its own SUPPLIER_PAYS_US credit
            // (`SupplierRepository.settleTransactions`). Booking the legacy
            // 20,000 here AND the settlement's entered commission would
            // double the supplier's credit for the exact same bill.
            if (commissionModel === 0 && !skipSecondarySupplierLedger) {
              // Bill commission: 20,000 LBP fixed, supplier owes shop (negative = credit to us).
              // No SALE_COST — the provider drawer debit already accounts for the bill amount.
              supplierRepo.addLedgerEntry({
                supplier_id: supplier.id,
                entry_type: "SUPPLIER_PAYS_US",
                amount_usd: 0,
                amount_lbp: -20000,
                note: `Auto: BILL commission from ${data.provider}`,
                created_by: createdBy,
                is_auto: true,
                // LIRA-091: back-link to THIS financial_services row so
                // TransactionRepository can cascade-void this auto sibling
                // (its own separate hidden SUPPLIER_PAYMENT transaction) when
                // the parent BILL is voided/refunded.
                source_ref_table: "financial_services",
                source_ref_id: id,
              });
            }
          } else if (data.serviceType === "SEND" && useCostPriceFlow) {
            // Prepaid-units sale: drawer draw-down only — no supplier ledger entry.
          } else if (isWalletProvider(data.provider)) {
            // Fix B: wallet providers (OMT_APP / WHISH_APP / BINANCE) are
            // prepaid balances the shop owns — a transfer consumes/grows the
            // wallet drawer and creates NO debt in either direction. Booking
            // TOP_UP ("we owe them") on SEND / PAYMENT ("they owe us") on
            // RECEIVE here wrote phantom rows into the app suppliers'
            // balances (owner-confirmed model, 2026-07-19; see
            // FinancialServiceRepository.appWalletTransfer.test.ts "Fix B").
          } else {
            // Gross supplier ledger (plan §8.3, rule 14, grossOwedDelta doc):
            // SEND books +(x+f−c), RECEIVE books a SIGNED −(x−f+c) — both use
            // entry_type TOP_UP (never PAYMENT here) because
            // `SupplierRepository.addLedgerEntry` FORCE-NEGATES every PAYMENT
            // amount (its own sign-convention enforcement, "PAYMENT amounts
            // stored as negative"). `grossOwedDelta` already returns the
            // correctly-signed RECEIVE number (negative), so a PAYMENT entry
            // would force-negate it AGAIN and flip the sign back positive —
            // silently INCREASING what the shop owes on a RECEIVE instead of
            // reducing it. Signed TOP_UP is the verified-correct convention
            // (plan §6 open item 7 / §8.3 — `addLedgerEntry` passes TOP_UP
            // through as-is) — this is the same mechanism #66 used for its
            // fee-only entries, re-verified against the new gross numbers by
            // OmtSystemFeeCharacterization.test.ts.
            const entryType = "TOP_UP";
            if (!skipSecondarySupplierLedger) {
              supplierRepo.addLedgerEntry({
                supplier_id: supplier.id,
                entry_type: entryType,
                amount_usd: currency === "USD" ? ledgerAmount : 0,
                amount_lbp: currency === "LBP" ? ledgerAmount : 0,
                note: `Auto: ${data.serviceType} via ${data.provider}${data.itemKey ? ` [${data.itemKey}]` : ""}`,
                created_by: createdBy,
                is_auto: true,
                // LIRA-091: back-link to THIS financial_services row so
                // TransactionRepository can cascade-void this auto sibling
                // (its own separate hidden SUPPLIER_PAYMENT transaction) when
                // the parent SEND/RECEIVE is voided/refunded.
                source_ref_table: "financial_services",
                source_ref_id: id,
              });
            }
          }
        }
      }

      // Auto-create partner ledger entry for THROUGH-partner transactions.
      // FOR-partner rows are booked in the early FOR dispatch above (PFT-3b)
      // — its per-provider transaction_type map replaced the old collapsed
      // OMT/WHISH mapping that mis-typed OMT_APP/WHISH_APP/BINANCE rows.
      if (isThroughPartner) {
        // LIRA-126: exhaustive lookup (THROUGH_PROVIDER_LEDGER_KEY, rule 14)
        // instead of the old two-armed ternary that defaulted every
        // non-OMT/OMT_APP provider to "WHISH". Fail loudly on an unmapped
        // provider — before any partner_ledger row is written, and inside
        // `this.db.transaction(...)`, so the whole call (drawer credits
        // included) rolls back rather than leaving a mislabeled row behind.
        const providerKey = THROUGH_PROVIDER_LEDGER_KEY[data.provider];
        if (!providerKey) {
          throw new Error(
            `THROUGH-partner ledger: no partner_ledger transaction_type mapping for provider "${data.provider}" — add one to THROUGH_PROVIDER_LEDGER_KEY (FinancialServiceRepository.ts) instead of defaulting`,
          );
        }
        // Template-composed, not a literal (see partnerLedgerTypes.guard.test.ts) —
        // every mapped key is one of OMT/OMT_APP/WHISH/WHISH_APP/BINANCE/
        // IPICK/KATSH (LIRA-258 G26 added the app wallets), so in
        // practice the result is always one of the corresponding THROUGH_*
        // union members; typed as plain `string` here (not inferred as a
        // template-literal type) because a hypothetical BILL serviceType
        // would widen beyond the union, and this must stay a narrowing (not
        // same-widening) cast.
        const ledgerType: string = `THROUGH_${providerKey}_${data.serviceType}`;
        // Item 4.1: amount/direction from partnerOwedDelta (D7: |amount|,
        // the fee is the shop's own — see its doc comment).
        const { direction, lines } = partnerOwedDelta({
          mode: "THROUGH",
          provider: data.provider,
          serviceType: data.serviceType,
          isCatalog: useCostPriceFlow,
          currency,
          amount: data.amount,
          fee: calculatedCommission,
          price,
        });
        for (const line of lines) {
          // CQ-7: routed through PartnerRepository.addLedgerEntry instead of a
          // raw INSERT — same row values (reference_table fixed to
          // 'financial_services', matching the prior literal; `notes` stays
          // unset/NULL, matching the prior column list which omitted it).
          getPartnerRepository().addLedgerEntry({
            partner_id: data.partnerId as number,
            transaction_type: ledgerType as ForPartnerLedgerType,
            reference_table: "financial_services",
            reference_id: id,
            amount: line.amount,
            currency: line.currency,
            direction,
            user_id: createdBy,
            created_at: data.transaction_time ?? undefined,
          });
        }
      }

      // Return (OUT) legs: change handed back to the customer via a chosen
      // method, or kept as store credit — see processReturnLegs (the ONE
      // shared OUT-leg processor, also used by the FOR-partner dispatch).
      processReturnLegs();

      // Fail-closed (see the RECEIVE payout block near partitionLegs): a
      // claimed payout kept change that no payout branch verified was never
      // actually withheld from the customer — refuse rather than book it.
      if (receiveKeptClaimed && !receiveKeptVerified) {
        throw new Error(
          `${data.provider} RECEIVE: keeping change is not available for this payout — hand out the exact amount.`,
        );
      }

      // LIRA-334 fail-closed: a round-up claim no cashout branch verified
      // was never handed out — refuse rather than book an expense for it.
      if (roundingClaimed && !receiveRounding.verified) {
        throw new Error(
          `${ROUNDING_GIVEN_NOT_ALLOWED_MESSAGE} (${data.provider} ${data.serviceType}: no cash payout verified the round-up)`,
        );
      }
      // LIRA-336 fail-closed: a claim no cashout branch verified raised no
      // payout — refuse rather than let the customer's money go unrecorded.
      if (addedClaimed && !receiveAdded.verified) {
        throw new Error(
          `${ADDED_CHANGE_NOT_ALLOWED_MESSAGE} (${data.provider} ${data.serviceType}: no cash payout verified the added change)`,
        );
      }
      // The verified round-up: one books-only "Change rounding" expense
      // linked to this row (the payout legs already took the full handed
      // amount from the drawer). The generic void/refund cascade voids it.
      if (receiveRounding.verified) {
        bookPayoutRoundingExpense({
          parentSourceTable: "financial_services",
          parentSourceId: id,
          parentLabel: `${providerDisplayLabel(data.provider)} receive #${id}`,
          amount: receiveRounding.verified,
          exchangeRate: stampedExchangeRate,
          userId: createdBy,
          transactionTime: data.transaction_time,
          // LIRA-413 US3: the fee-view Discount → "Discount given".
          asDiscount: data.payout_adjustment === true,
        });
      }

      // LIRA-335 (FR-004..006) — last, after every leg, the auto supplier
      // siblings and the rounding expense: a SEND/RECEIVE/bill saved with a
      // custom time before a checkpoint resolves the open difference of the
      // drawer it moved (the primary cash drawer for OMT/Whish cash) instead of
      // moving it twice.
      resolveBackTimedDrawerMovement(this.db, {
        transactionId: txnId,
        userId: createdBy,
      });

      return { id, drawer: legacyDrawerLabel };
    })();
  }

  // ---------------------------------------------------------------------------
  // Self-charge (LIRA-090 spec §5.2)
  // ---------------------------------------------------------------------------

  /**
   * Charge a telecom catalog item (an MTC/Alfa "cart") to the SHOP'S OWN
   * carrier line — the mirror image of the Only-Days customer sale (§5.1).
   * No customer, no `financial_services` row ("no sale row"), no profit
   * stamp ("no profit row"): the two legs are the shop moving its own money
   * between its own drawers, in DIFFERENT currencies (iPick/Katsh's LBP cost
   * vs MTC/Alfa's USD-only credit):
   *
   *   - iPick/Katsh drawer: −cost_lbp (LBP)
   *   - MTC/Alfa drawer:    +credits  (USD, the FULL face value — no SMS
   *     transfer happens when the shop charges its own line, so nothing is
   *     burned; contrast the Only-Days return, which nets
   *     `maxReturnableCredits(credits)`)
   *   - The target `carrier_lines` row: +credits, validity extended by
   *     +validity_days (via `CarrierLineService.applyMovement` — rule 20
   *     reversal owner, `carrier_line_movements`, tied to this transaction).
   *
   * A unified `transactions` row IS still created (type
   * `TRANSACTION_TYPES.TELECOM_SELF_CHARGE`, source_table
   * 'mobile_service_items') even though there is no sale row — `payments`
   * rows need a transaction to hang off, and the carrier-line movement
   * needs a `transaction_id` to be reversible (rule 20; the reversal is
   * otherwise type-agnostic, see
   * `TransactionRepository._reverseCarrierLineMovements`). Its
   * `profit_usd`/`profit_lbp` are always 0.
   *
   * Review finding M3: this row used to reuse `TRANSACTION_TYPES
   * .FINANCIAL_SERVICE`, which masquerades as a real customer-facing
   * financial service everywhere that type is assumed to be backed by a
   * `financial_services` row (ProfitRepository's revenue-by-user/-client
   * queries, the frontend's receipt gating) — see the dedicated
   * `TELECOM_SELF_CHARGE` type's doc comment in
   * `constants/transactionTypes.ts` for the full before/after. The
   * dedicated type is deliberately excluded from
   * `ProfitRepository`'s `PROFIT_TXN_TYPES` (no revenue/profit
   * contribution, matching "no profit row") and from
   * `NON_REVERSIBLE_TRANSACTION_TYPES` (stays reversible via the generic
   * void/refund path — payment legs and `carrier_line_movements` are both
   * type-agnostic).
   *
   * Spec §5.2 is silent on supplier-ledger booking for the cost leg (unlike
   * the normal cost/price sale flow, which auto-records a prepaid-units
   * supplier debit) — none is booked here, matching the literal §5.2 leg
   * table verbatim. Owner confirmed 2026-10-07: correct — the shop already
   * owes the supplier from when the wallet was loaded, so booking it again
   * would double the debt.
   */
  selfChargeTelecomItem(
    data: SelfChargeTelecomItemData,
  ): SelfChargeTelecomItemResult {
    const tenantId = getCurrentTenantId();

    return this.db.transaction(() => {
      const item = getMobileServiceItemRepository().getById(
        data.mobileServiceItemId,
      );
      if (!item) {
        throw new Error(
          `Mobile service item #${data.mobileServiceItemId} not found`,
        );
      }

      const categoryLower = item.category.toLowerCase();
      if (categoryLower !== "alfa" && categoryLower !== "mtc") {
        throw new Error(
          `Self-charge only applies to alfa/mtc telecom items (item #${item.id} has category "${item.category}")`,
        );
      }
      const carrier = categoryLower as CarrierKey;

      // LIRA-338 — iPick, Katsh and Whish App cards (one list, rule 14).
      if (!isLineChargeProvider(item.provider)) {
        throw new Error(LINE_CHARGE_PROVIDER_ERROR);
      }
      if (!(item.cost_lbp > 0)) {
        throw new Error(`Item #${item.id} has no cost_lbp configured`);
      }
      if (!(typeof item.credits === "number" && item.credits > 0)) {
        throw new Error(`Item #${item.id} has no credits configured`);
      }
      if (!(typeof item.validity_days === "number" && item.validity_days > 0)) {
        throw new Error(`Item #${item.id} has no validity_days configured`);
      }

      const targetLine = data.carrierLineId
        ? getCarrierLineRepository().getById(data.carrierLineId)
        : getCarrierLineRepository().getPrimary(carrier);
      if (!targetLine) {
        throw new Error(
          data.carrierLineId
            ? `Carrier line #${data.carrierLineId} not found`
            : `No primary ${carrier} line configured — set one in Carrier Lines settings or pass carrierLineId explicitly`,
        );
      }
      if (targetLine.carrier !== carrier) {
        throw new Error(
          `Carrier line #${targetLine.id} is ${targetLine.carrier}, not ${carrier}`,
        );
      }
      // LIRA-338 — a turned-off line is not one the shop uses; the picker
      // never offers it, and the server refuses it too.
      if (!targetLine.is_active) {
        throw new Error(`Shop line ${targetLine.phone_number} is turned off.`);
      }

      const createdBy = data.userId ?? this.resolveFallbackUserId();
      const providerDrawer = this.mapDrawerName(
        item.provider as CreateFinancialServiceData["provider"],
      );
      const creditDrawer = carrier === "alfa" ? "Alfa" : "MTC";
      const stampedExchangeRate = getUsdLbpSellRate(this.db);
      const costLbp = item.cost_lbp;
      // Casts are safe: the guards above threw unless both are positive
      // numbers — re-reading `item.credits`/`item.validity_days` this far
      // from those checks isn't guaranteed to stay narrowed by every
      // TypeScript version's control-flow analysis across the intervening
      // repository calls.
      const credits = item.credits as number;
      const validityDays = item.validity_days as number;

      const txnId = getTransactionRepository().createTransaction({
        type: TRANSACTION_TYPES.TELECOM_SELF_CHARGE,
        source_table: "mobile_service_items",
        source_id: item.id,
        user_id: createdBy,
        amount_usd: credits,
        amount_lbp: -costLbp,
        profit_usd: 0,
        profit_lbp: 0,
        summary: `Self-charge: ${item.label} → ${targetLine.phone_number} (+$${credits}, +${validityDays}d)`,
        metadata_json: {
          provider: item.provider,
          category: carrier,
          mobile_service_item_id: item.id,
          carrier_line_id: targetLine.id,
          cost_lbp: costLbp,
          credits,
          validity_days: validityDays,
        },
        exchange_rate: stampedExchangeRate,
        transaction_time: data.transaction_time,
      });

      insertPaymentRow(this.db, {
        transactionId: txnId,
        method: "SELF_CHARGE",
        drawerName: providerDrawer,
        currencyCode: "LBP",
        amount: -costLbp,
        note: `Self-charge cost: ${item.label}`,
        createdBy,
        tenantId,
      });
      applyDrawerDelta(this.db, {
        drawerName: providerDrawer,
        currencyCode: "LBP",
        delta: -costLbp,
        tenantId,
      });

      insertPaymentRow(this.db, {
        transactionId: txnId,
        method: "SELF_CHARGE",
        drawerName: creditDrawer,
        currencyCode: "USD",
        amount: credits,
        note: `Self-charge credit: ${item.label}`,
        createdBy,
        tenantId,
      });
      applyDrawerDelta(this.db, {
        drawerName: creditDrawer,
        currencyCode: "USD",
        delta: credits,
        tenantId,
      });

      const movement = getCarrierLineService().applyMovement({
        carrierLineId: targetLine.id,
        creditsDelta: credits,
        validityDaysDelta: validityDays,
        reason: "SELF_CHARGE",
        transactionId: txnId,
        today: data.client_day,
      });
      if (!movement.success) {
        // LIRA-157 — pass the movement's own message through UNDECORATED. It
        // is the operator-facing refusal for a burned line
        // (`burnedLineMessage`, which names the lapse and the grace window)
        // and travels straight to the form via the IPC/REST envelope. The old
        // `Failed to apply carrier line movement: …` prefix added nothing the
        // operator could act on and buried the sentence that mattered.
        throw new Error(
          movement.error ?? "Failed to apply carrier line movement",
        );
      }

      // LIRA-335 (FR-004..006) — a back-timed self-charge: its MTC/Alfa legs
      // follow the lines and never resolve (see checkpointResolution.ts); any
      // other drawer it paid from does.
      resolveBackTimedDrawerMovement(this.db, {
        transactionId: txnId,
        userId: createdBy,
      });

      return {
        transactionId: txnId,
        carrierLineId: targetLine.id,
        costLbp,
        creditsAdded: credits,
        validityDaysAdded: validityDays,
      };
    })();
  }

  // ---------------------------------------------------------------------------
  // Query Operations
  // ---------------------------------------------------------------------------

  /**
   * Get transaction history, optionally filtered by provider (`limit` null =
   * every row, for the History window)
   */
  getHistory(
    provider?: string,
    limit: number | null = 50,
  ): FinancialServiceEntity[] {
    const tenantId = getCurrentTenantId();
    let inner = `SELECT ${this.getColumns()} FROM financial_services WHERE tenant_id = ?`;
    const params: (string | number)[] = [tenantId];

    if (provider) {
      inner += " AND provider = ?";
      params.push(provider);
    }

    inner += " ORDER BY created_at DESC";
    if (limit !== null) {
      inner += " LIMIT ?";
      params.push(limit);
    }

    // LIRA-384 — each settled row's share of its settlement commission (the
    // figure Profits counts), so History can show it instead of the
    // booking-time estimate once the row is settled. Same join as the
    // Suppliers Transactions tab (`getAllByProvider`, rule 14).
    const settled = this._settledCommissionJoin("t");
    return this.db
      .prepare(
        `SELECT t.*, ${settled.select}
         FROM (${inner}) t${settled.join}
         ORDER BY t.created_at DESC`,
      )
      .all(...params, ...settled.params) as FinancialServiceEntity[];
  }

  /**
   * LIRA-384 — the ONE read of a row's settled commission share
   * (`settlement_commission_allocations`), shared by `getHistory` (OMT/Whish
   * History) and `getAllByProvider` (Suppliers Transactions tab). `alias`
   * is a derived table exposing `id` and `settlement_id`. The join matches
   * BOTH the row's id AND its CURRENT `settlement_id`, so a
   * voided-then-resettled row can't surface a stale allocation from the
   * settlement it was detached from. Read-only: changes no stored value.
   * A schema without the table (pre-v150 fixtures) projects NULLs, so the
   * result shape is stable. `params` bind AFTER the derived table's own.
   */
  private _settledCommissionJoin(alias: string): {
    select: string;
    join: string;
    params: number[];
  } {
    if (!this._hasSettlementAllocationsTable()) {
      return {
        select:
          "NULL AS settled_commission_usd, NULL AS settled_commission_lbp",
        join: "",
        params: [],
      };
    }
    // Summed per (row, settlement): nothing makes that pair unique (the
    // amount-first writer can book a row's commission share AND an owed
    // share it collects, LIRA-370), and a plain join would then list the
    // transfer twice — doubling History's rows and Amount totals.
    return {
      select:
        "sca.commission_usd AS settled_commission_usd, sca.commission_lbp AS settled_commission_lbp",
      join: `
           LEFT JOIN (
             SELECT financial_service_id, settlement_ledger_id,
                    SUM(commission_usd) AS commission_usd,
                    SUM(commission_lbp) AS commission_lbp
               FROM settlement_commission_allocations
              WHERE tenant_id = ?
              GROUP BY financial_service_id, settlement_ledger_id
           ) sca
             ON sca.financial_service_id = ${alias}.id
            AND sca.settlement_ledger_id = ${alias}.settlement_id`,
      params: [getCurrentTenantId()],
    };
  }

  // ---------------------------------------------------------------------------
  // Settlement Queries
  // ---------------------------------------------------------------------------

  /**
   * Get all unsettled financial_services rows for a given supplier (by provider name).
   *
   * Two kinds of rows are returned, both shaped as FinancialServiceEntity so the
   * Settle tab's "total owed − commission = net pay" math nets correctly
   * (owed per row = supplier_owed, the SUPPLIER_OWED_EXPR projection):
   *
   *  1. Pending-settlement rows — `pendingSettlementSql()` (D2, LIRA-112 D12)
   *     AND is_settled = 0: legacy-model (commission_model = 0) OMT/WHISH rows
   *     with commission > 0, or new-model (commission_model = 1) OMT/WHISH
   *     SEND/RECEIVE and commission-eligible BILL rows (per the row's OWN
   *     supplier's `commission_eligible`, e.g. Katsh — never iPick) regardless
   *     of commission (COMMISSION_AT_SETTLEMENT_PLAN.md §3/Phase 0 — commission is entered
   *     AT settlement for these, so it's 0 at creation and can't be the
   *     marker anymore). Owed = the GROSS amount (SUPPLIER_OWED_EXPR /
   *     grossOwedDelta, plan §8.3/§4 Phase 2 D1): SEND owes +(x+f), RECEIVE
   *     owes −(x−f) — the WHOLE fee, no commission netted out; the shop's
   *     commission settles separately. OMT_System/Whish_System is the
   *     shop's physical cash drawer (owner verdict 2026-07-30), not a
   *     balance tracked inside the provider's own books — so the provider
   *     relationship covers the full transfer, and the shop's commission
   *     cut is a separate fact settled at settlement time, not netted here.
   *
   *  2. LEGACY cost/price-flow sale costs — SEND rows written through a cost/price
   *     provider (iPick / Katsh / Whish App / OMT App) BEFORE the C5 prepaid-units
   *     redesign (supplier_debt_booked = 1), where cost > 0 and the supplier debt is
   *     not yet settled (settlement_id IS NULL). Those rows booked a per-sale
   *     SALE_COST ledger entry; settling one writes a negative SETTLEMENT entry that
   *     nets it to zero. Post-C5 sales (supplier_debt_booked = 0) book NO per-sale
   *     debt — the debt lives in the top-up TOP_UP entry — so they are excluded:
   *     settling one would write a SETTLEMENT with no offsetting SALE_COST and
   *     corrupt getSupplierBalances().
   *
   * NOTE on is_settled vs settlement_id: cost-flow SEND rows are created with
   * is_settled = 1 (their price−cost profit is realized immediately, so analytics keep
   * counting it as realized). Supplier reconciliation is therefore keyed off
   * settlement_id (NULL = supplier debt still outstanding), independent of is_settled.
   * Cost-flow sale costs can also be reconciled in bulk via a cumulative-balance
   * pay-down (Manual Entry → PAYMENT), which nets the SALE_COST entries directly.
   */
  /**
   * LIRA-112 (v151) — cheap PRAGMA check (not a hot path) for whether the
   * connected `suppliers` table carries `commission_eligible` yet. Feeds
   * `pendingSettlementSql()`'s guard — see that function's doc comment.
   * Mirrors `SupplierRepository._suppliersHasCommissionEligibilityColumns()`
   * (duplicated rather than shared: the two repositories don't otherwise
   * depend on each other's private schema-introspection helpers).
   */
  private _suppliersHasCommissionEligibleColumn(): boolean {
    const cols = this.db.prepare(`PRAGMA table_info(suppliers)`).all() as {
      name: string;
    }[];
    return cols.some((c) => c.name === "commission_eligible");
  }

  /**
   * LIRA-158_COMMISSION_REPORTING_PLAN.md §4 Phase 2a — cheap PRAGMA check
   * (not a hot path; `getAnalytics` calls this once and reuses the result
   * across its 5 sub-queries, not once per query) for whether the connected
   * `financial_services` table itself carries `commission_model` yet. Some
   * hand-rolled jest fixtures pre-date migration v148 and lack the column —
   * naming it unguarded would make those fixtures throw "no such column" and
   * die in SETUP (see `ProfitRepository._hasCommissionModelColumn`'s doc
   * comment for the full rationale). `"1 = 1"` on an unsupported schema
   * reproduces today's pre-LIRA-158 behavior for those fixtures unchanged.
   * Rule 14 — the PRAGMA itself now lives in the single exported
   * `hasCommissionModelColumn` free function in `ProfitRepository.ts`
   * (imported above and shared with `ProfitRepository`'s own wrapper of the
   * same name); this wrapper exists only so call sites in this class keep
   * reading `this._hasCommissionModelColumn()` unchanged. No memoization
   * here (unlike `ProfitRepository`'s wrapper) — this is already only called
   * once per `getAnalytics` invocation.
   */
  private _hasCommissionModelColumn(): boolean {
    return hasCommissionModelColumn(this.db);
  }

  /**
   * Schema-drift guard mirroring `_suppliersHasCommissionEligibleColumn`
   * above: `settlement_commission_allocations` only exists from migration
   * v150 onward, and `packages/core` jest specs hand-roll fresh in-memory
   * schemas per file — many predate this migration. Feeds `getAllByProvider`'s
   * LEFT JOIN so a pre-v150 fixture still gets a stable result shape instead
   * of a "no such table" throw. Memoized (unlike the sibling PRAGMA check) —
   * see the cache field's own doc comment. Rule 14 — the `sqlite_master`
   * probe itself now lives in the single exported
   * {@link hasSettlementAllocationsTable} free function in
   * `ProfitRepository.ts` (imported above and shared with `ProfitRepository`'s
   * own wrapper of the same name, replacing what used to be two independent
   * copies of the identical query); this wrapper only adds this class's own
   * memoization on top of it.
   */
  private _hasSettlementAllocationsTable(): boolean {
    if (this._hasSettlementAllocationsTableCache === null) {
      this._hasSettlementAllocationsTableCache = hasSettlementAllocationsTable(
        this.db,
      );
    }
    return this._hasSettlementAllocationsTableCache;
  }

  getUnsettledBySupplier(provider: string): FinancialServiceEntity[] {
    const tenantId = getCurrentTenantId();
    const pendingSql = pendingSettlementSql(
      this._suppliersHasCommissionEligibleColumn(),
    );
    return this.db
      .prepare(
        `SELECT ${this.getColumns()} FROM financial_services
           WHERE provider = ?
             AND is_settled = 0
             AND ${pendingSql}
             AND ${NOT_REFUNDED_SQL}
             AND tenant_id = ?
         UNION ALL
         SELECT ${this.getSaleCostSettleColumns()} FROM financial_services
           WHERE provider = ?
             AND ${SALE_COST_SETTLE_BRANCH_SQL}
             AND settlement_id IS NULL
             AND ${NOT_REFUNDED_SQL}
             AND tenant_id = ?
         ORDER BY created_at ASC`,
      )
      .all(provider, tenantId, provider, tenantId) as FinancialServiceEntity[];
  }

  /**
   * LIRA-343 (research R3) — the OMT-account row source for one member
   * provider, in two modes built from the SAME branch predicates as
   * {@link getUnsettledBySupplier} (rule 14):
   *
   *  - open (`window = null`): exactly `getUnsettledBySupplier`'s rows —
   *    pending rows with `is_settled = 0`, legacy cost-flow sales with
   *    `settlement_id IS NULL`.
   *  - range: both branches WITHOUT the "still open" condition, plus a third
   *    branch for every other row of the provider (born settled, nothing
   *    owed: `supplier_owed` forced to 0) so its day counts as activity.
   *    `created_at` in `[fromUtc, toUtc)`.
   *
   * Refunded rows are excluded in both modes. Ordered oldest first.
   */
  getAccountRowsByProvider(
    provider: string,
    window: FinancialServiceAccountWindow,
  ): FinancialServiceAccountRow[] {
    const tenantId = getCurrentTenantId();
    const pendingSql = pendingSettlementSql(
      this._suppliersHasCommissionEligibleColumn(),
    );
    const cols = (owed: string, closed: string): string =>
      `id, provider, service_type, currency, omt_service_type, commission_model,
       commission, created_at, ${owed} AS supplier_owed, ${closed} AS is_closed,
       ${localDayExpr("created_at")} AS shop_day,
       COALESCE(NULLIF(TRIM(client_name), ''), NULLIF(TRIM(sender_name), ''),
                NULLIF(TRIM(receiver_name), '')) AS party_name,
       NULLIF(TRIM(reference_number), '') AS reference,
       NULLIF(TRIM(phone_number), '') AS phone,
       NULLIF(TRIM(note), '') AS note`;
    if (window === null) {
      return this.db
        .prepare(
          `SELECT ${cols(SUPPLIER_OWED_EXPR, "0")} FROM financial_services
             WHERE provider = ? AND tenant_id = ? AND ${NOT_REFUNDED_SQL} AND is_settled = 0 AND ${pendingSql}
           UNION ALL
           SELECT ${cols(SUPPLIER_OWED_EXPR, "0")} FROM financial_services
             WHERE provider = ? AND tenant_id = ? AND ${NOT_REFUNDED_SQL} AND settlement_id IS NULL AND ${SALE_COST_SETTLE_BRANCH_SQL}
           ORDER BY created_at ASC`,
        )
        .all(
          provider,
          tenantId,
          provider,
          tenantId,
        ) as FinancialServiceAccountRow[];
    }
    const inWindow = `created_at >= ? AND created_at < ?`;
    return this.db
      .prepare(
        `SELECT ${cols(SUPPLIER_OWED_EXPR, "CASE WHEN is_settled = 0 THEN 0 ELSE 1 END")}
           FROM financial_services
           WHERE provider = ? AND tenant_id = ? AND ${NOT_REFUNDED_SQL} AND ${inWindow} AND ${pendingSql}
         UNION ALL
         SELECT ${cols(SUPPLIER_OWED_EXPR, "CASE WHEN settlement_id IS NULL THEN 0 ELSE 1 END")}
           FROM financial_services
           WHERE provider = ? AND tenant_id = ? AND ${NOT_REFUNDED_SQL} AND ${inWindow} AND ${SALE_COST_SETTLE_BRANCH_SQL}
         UNION ALL
         SELECT ${cols("0", "1")}
           FROM financial_services
           WHERE provider = ? AND tenant_id = ? AND ${NOT_REFUNDED_SQL} AND ${inWindow}
             AND COALESCE((${pendingSql}), 0) = 0
             AND COALESCE((${SALE_COST_SETTLE_BRANCH_SQL}), 0) = 0
         ORDER BY created_at ASC`,
      )
      .all(
        provider,
        tenantId,
        window.fromUtc,
        window.toUtc,
        provider,
        tenantId,
        window.fromUtc,
        window.toUtc,
        provider,
        tenantId,
        window.fromUtc,
        window.toUtc,
      ) as FinancialServiceAccountRow[];
  }

  /**
   * Column projection for cost/price-flow SEND rows in the Settle tab AND
   * the read-only Transactions history (getAllByProvider). Identical to
   * getColumns() except `amount` is replaced by the sale `cost` (the amount
   * actually owed to the supplier, when it's owed at all — see below) and
   * `commission` is forced to 0 (cost-flow sales carry no supplier
   * commission — the price−cost margin is the shop's own profit, not
   * deducted from the supplier payment). This makes the frontend's
   * `owed = amount + commission`, `net = owed − commission` resolve to
   * net = cost.
   *
   * `supplier_owed` reuses `SUPPLIER_OWED_EXPR` (rule 14 — the SAME "is this
   * owed" definition getColumns() uses, not a second copy that hardcoded
   * `cost` unconditionally): 0 for a post-C5 sale (`supplier_debt_booked = 0`,
   * the default since migration v115 — the debt already lives in the TOP_UP
   * entry booked at top-up time), `cost` only for a LEGACY row
   * (`supplier_debt_booked = 1`) that still carries its own per-sale
   * SALE_COST ledger entry. LIRA-122: the old unconditional `cost` made the
   * Transactions tab show "Unpaid" on a prepaid, nothing-owed sale.
   */
  // LIRA-131: mirrors the same is_refunded/refunded_at addition as
  // getColumns() above — this projection feeds getAllByProvider()'s
  // cost-flow SEND branch (iPick/Katsh/Whish App sale rows shown in the
  // shared recharge/HistoryModal.tsx AND the Suppliers "all transactions"
  // tab), which would otherwise still drop the flag even after the main
  // getColumns() fix, since it's a separate hand-written column list (rule
  // 14 — same underlying "is this row refunded" fact, kept in sync here).
  private getSaleCostSettleColumns(): string {
    return `id, provider, service_type, cost AS amount, currency, 0 AS commission, cost, price, paid_by, paid_amount, paid_currency, client_id, client_name, reference_number, phone_number, sender_name, sender_phone, receiver_name, receiver_phone, sender_client_id, receiver_client_id, omt_service_type, omt_fee, whish_fee, profit_rate, pay_fee, item_key, note, is_settled, settled_at, settlement_id, payment_method_fee, payment_method_fee_rate, created_at, created_by, edited_by, edited_at, partner_id, partner_mode, commission_model, receive_fee_model, is_refunded, refunded_at, ${SUPPLIER_OWED_EXPR} AS supplier_owed`;
  }

  /**
   * The provider's history row set, shared by {@link getAllByProvider} and
   * {@link getFifoPrefixByProvider} (rule 14 — one definition of "this
   * provider's rows" and of their projection). Two `?` pairs: (provider,
   * tenant) for each branch.
   *
   * Row projection rules (mirrors getUnsettledBySupplier):
   *  - SEND rows with cost > 0 (cost-flow sales) → amount = cost, commission = 0
   *    via getSaleCostSettleColumns(), so the frontend's math stays consistent.
   *  - All other rows → full columns via getColumns().
   */
  private _providerHistoryUnion(): string {
    return `SELECT ${this.getColumns()} FROM financial_services
           WHERE provider = ?
             AND NOT (service_type = 'SEND' AND cost > 0)
             AND tenant_id = ?
         UNION ALL
         SELECT ${this.getSaleCostSettleColumns()} FROM financial_services
           WHERE provider = ?
             AND service_type = 'SEND'
             AND cost > 0
             AND tenant_id = ?`;
  }

  /**
   * Get ALL financial_services rows for a given supplier provider, ordered by
   * created_at DESC. Returns up to `limit` rows (default 200).
   *
   * LIRA-343 T033a (FR-016c) — optional shop-day `range` (`{ from?, to? }`,
   * `YYYY-MM-DD`): rows are filtered by `localDayExpr(created_at)` (rule 27)
   * BEFORE the LIMIT, so a day older than the latest `limit` rows can still
   * be shown. No range (or only empty bounds) → no filter and no extra bind:
   * the latest `limit` rows, exactly as before.
   */
  getAllByProvider(
    provider: string,
    limit = 200,
    range?: SupplierDayRangeInput,
  ): FinancialServiceEntity[] {
    const tenantId = getCurrentTenantId();
    const union = this._providerHistoryUnion();
    const day = localDayRangeFilter("t.created_at", range);
    const rangeWhere = day.sql ? `\n           WHERE ${day.sql}` : "";
    // Display-only enrichment for the Suppliers page Transactions tab
    // (BILL_COMMISSION_SETTLEMENT_PLAN.md follow-up): a settled BILL row's
    // OWN `commission` column is 0 by design — the commission for a bill is
    // entered at settlement time, not guessed at creation (see
    // SettleTransactionsData's doc comment) — so without this join the
    // Commission cell reads "—" even though the row's share of the batch
    // commission was recorded. `settlement_commission_allocations` is that
    // per-row, per-currency share, written once by `settleTransactions` and
    // never mutated afterwards. The join matches BOTH the row's id AND its
    // CURRENT `settlement_id` (not just the fs id) so a voided-then-resettled
    // row can't surface a stale allocation from the settlement it was
    // detached from. Deliberately read-only: joining this in changes no
    // stored value, no balance, no `commission`/`is_settled` column.
    // (The join itself is `_settledCommissionJoin`, shared with getHistory.)
    const settled = this._settledCommissionJoin("t");
    return this.db
      .prepare(
        `SELECT t.*, ${settled.select}
         FROM (${union}) t${settled.join}${rangeWhere}
         ORDER BY t.created_at DESC
         LIMIT ?`,
      )
      .all(
        provider,
        tenantId,
        provider,
        tenantId,
        ...settled.params,
        ...day.params,
        limit,
      ) as FinancialServiceEntity[];
  }

  /**
   * LIRA-343 T033a — the FIFO "prefix" for a ranged Transactions read: every
   * row of the provider whose shop day is BEFORE `fromDay`, oldest first,
   * with only the fields the manual-payment FIFO walk reads. A range hides
   * these rows from the window, but they still consume the payment pool
   * before the rows in the window do, so `FinancialService.getAllByProvider`
   * replays them first — otherwise "Today" would hand an older unpaid row's
   * share of the pool to today's row and relabel it "paid". Same row set and
   * projection as {@link getAllByProvider} ({@link _providerHistoryUnion}).
   */
  getFifoPrefixByProvider(provider: string, fromDay: string): FifoPrefixRow[] {
    const tenantId = getCurrentTenantId();
    return this.db
      .prepare(
        `SELECT t.id, t.service_type, t.supplier_owed, t.settlement_id, t.is_refunded, t.created_at
         FROM (${this._providerHistoryUnion()}) t
         WHERE ${localDayExpr("t.created_at")} < ?
         ORDER BY t.created_at ASC, t.id ASC`,
      )
      .all(provider, tenantId, provider, tenantId, fromDay) as FifoPrefixRow[];
  }

  /**
   * Get a per-provider summary of unsettled commissions and total amounts owed.
   * Used by the Dashboard "Pending Settlement" banner and the Profits
   * Commissions tab (column + pending pie slice) over BOTH transports — IPC
   * `suppliers:unsettled-summary` and REST `GET /api/suppliers/unsettled-summary`
   * both resolve to this same method, so there is no separate REST-side fix.
   *
   * LIRA-159/D15 (closes a deferral LIRA-158 left open — that plan rated this
   * query "ACCEPTABLE — self-documented as an estimate" and moved on;
   * LIRA-159 closes it for real): `pending_commission_usd`/`_lbp` are now
   * restricted to LEGACY rows (`embeddedCommission`, `commission_model = 0`),
   * mirroring `ProfitRepository.getPendingCommissionTotals`'s shape exactly
   * (rule 14 — reuse the fragment, don't re-spell `commission_model = 0/1`).
   * That makes the two dollar columns a REAL figure, not an estimate — a
   * legacy row's own `commission` column IS the settled truth.
   *
   * An AT_SETTLEMENT row (`commission_model = 1`) has no such truth to sum:
   * its `commission` column is a creation-time ESTIMATE (OMT/WHISH
   * SEND/RECEIVE) or force-zeroed (WHISH/BILL) and is never written back —
   * the operator's entered figure at settlement is the only real number, and
   * it doesn't exist yet. `awaiting_settlement_count` (via
   * `atSettlementCommission`) is that row's counterpart: a COUNT, never a
   * dollar amount, per D15. The model split sits INSIDE each `CASE`, not the
   * outer `WHERE`, so one pass over the `is_settled = 0` rows produces both
   * the legacy dollar figure and the new-model count without either
   * excluding rows the other needs — a WHISH/BILL row's `commission` column
   * is 0 even while genuinely pending, so it would silently vanish from both
   * figures if either were gated by `commission > 0` instead.
   *
   * Verified 2026-09-04: nothing in the Suppliers settle flow pre-fills,
   * defaults, suggests, or validates the operator-entered settlement
   * commission from this figure — the settle modal resets its commission
   * inputs to empty and prefills only from the supplier's own stored tariff
   * config. Narrowing the dollar figure to legacy-only therefore cannot
   * affect settlement input; this is a display-only correction.
   *
   * Pre-existing, deliberately untouched (rule 14 debt, out of scope here):
   * this file's own `NOT_REFUNDED_SQL` (below) and `ProfitRepository`'s
   * exported `notRefunded` encode the identical
   * `COALESCE(is_refunded, 0) = 0` predicate twice, under two different
   * names. Left as-is — fixing it would touch every query in this file.
   */
  getUnsettledSummaryByProvider(): UnsettledSummary[] {
    const pendingSql = pendingSettlementSql(
      this._suppliersHasCommissionEligibleColumn(),
    );
    const supported = this._hasCommissionModelColumn();
    return this.db
      .prepare(
        `SELECT
           provider,
           COUNT(*) as count,
           -- COMMISSION_AT_SETTLEMENT_PLAN.md §4 Phase 1 — count of unsettled
           -- BILL rows only, so RATE-mode settlement (rate × unit_count) has
           -- a count to read without pulling the full unsettled row array.
           COALESCE(SUM(CASE WHEN service_type = 'BILL' THEN 1 ELSE 0 END), 0) as bill_count,
           -- LIRA-159/D15: legacy-only now (see doc comment above) — a real
           -- figure, not an estimate.
           COALESCE(SUM(CASE WHEN currency != 'LBP' AND ${embeddedCommission("financial_services", supported)} THEN commission ELSE 0 END), 0) as pending_commission_usd,
           COALESCE(SUM(CASE WHEN currency  = 'LBP' AND ${embeddedCommission("financial_services", supported)} THEN commission ELSE 0 END), 0) as pending_commission_lbp,
           -- LIRA-159/D15: the AT_SETTLEMENT counterpart — a count, never a
           -- dollar amount; see doc comment above.
           COALESCE(SUM(CASE WHEN ${atSettlementCommission("financial_services", supported)} THEN 1 ELSE 0 END), 0) as awaiting_settlement_count,
           -- total_owed per row = SUPPLIER_OWED_EXPR = the GROSS amount owed
           -- the provider (plan §8.3/§4 Phase 2 D1): SEND +(x+f), RECEIVE
           -- −(x−f) — the whole fee, no commission netted out.
           -- Same single definition grossOwedDelta() uses at write time.
           -- BILL rows contribute 0 (SUPPLIER_OWED_EXPR's BILL branch) — a
           -- bill's principal never reaches the ledger (plan's "Bills
           -- settlement note"); only its settlement commission does.
           COALESCE(SUM(CASE WHEN currency != 'LBP' THEN ${SUPPLIER_OWED_EXPR} ELSE 0 END), 0) as total_owed_usd,
           COALESCE(SUM(CASE WHEN currency  = 'LBP' THEN ${SUPPLIER_OWED_EXPR} ELSE 0 END), 0) as total_owed_lbp
         FROM financial_services
         WHERE is_settled = 0
           AND ${pendingSql}
           AND ${NOT_REFUNDED_SQL}
           AND tenant_id = ?
         GROUP BY provider`,
      )
      .all(getCurrentTenantId()) as UnsettledSummary[];
  }

  // ---------------------------------------------------------------------------
  // Analytics
  // ---------------------------------------------------------------------------

  /**
   * Get comprehensive analytics for financial services (all currencies)
   *
   * LIRA-158_COMMISSION_REPORTING_PLAN.md §4 Phase 2a: every `commission` sum
   * below is now gated by `modelZeroOnly` in ADDITION to `is_settled` — an
   * AT_SETTLEMENT row's (`commission_model = 1`) `commission` column is a
   * stale creation-time estimate (auto-calculated for OMT/WHISH SEND/RECEIVE,
   * force-zeroed for WHISH/BILL) that is never corrected, never the real
   * figure whether the row is settled or still pending. `modelZeroOnly` is
   * computed ONCE here and reused across all 5 sub-queries, rather than
   * re-running `_hasCommissionModelColumn`'s PRAGMA per query. Rule 14 — it
   * is built from `embeddedCommission` (exported from `ProfitRepository.ts`),
   * the SAME predicate that repository's own six commission queries embed,
   * rather than a second hand-rolled ternary. It sits INSIDE each CASE,
   * never in the query's outer WHERE, because `COUNT(*)` here counts every
   * financial-service row created today/this month regardless of model —
   * only the commission figure itself narrows. This is a DELIBERATELY
   * different placement from `ProfitRepository`'s own six commission
   * queries, where the same fragment sits in the outer WHERE (their
   * `COUNT(*)` means "count of commission-bearing rows" — see
   * `embeddedCommission`'s own doc comment).
   */
  getAnalytics(providers?: string[]): FinancialServiceAnalytics {
    const tenantId = getCurrentTenantId();

    // Build optional provider filter clause
    const providerFilter =
      providers && providers.length > 0
        ? ` AND provider IN (${providers.map(() => "?").join(",")})`
        : "";
    const providerParams = providers && providers.length > 0 ? providers : [];

    const supported = this._hasCommissionModelColumn();
    const modelZeroOnly = embeddedCommission("financial_services", supported);
    // LIRA-163: the D15 complement of modelZeroOnly — a genuine
    // AT_SETTLEMENT row (commission_model = 1), computed ONCE here (mirrors
    // modelZeroOnly's own doc-commented "computed once, reused across the 5
    // sub-queries" discipline) and interpolated as a CASE sibling next to
    // each query's existing (already-gated) `commission` sum. Every use below
    // ALSO carries `is_settled = 0` (matching `..._pending`'s own condition,
    // not `count`'s unconditional one) — mirrors
    // ProfitRepository.getPendingCommissionTotals's exact scope: a SETTLED
    // model-1 row is no longer "awaiting" anything (its real commission was
    // already recognised, on the SUPPLIER_SETTLEMENT transaction — a
    // different report entirely, ProfitRepository.getSupplierCommissionTotals
    // — not reflected in this method's `commission` field either way), so
    // counting it here would mislabel a done deal as still pending. See
    // FinancialServiceAnalytics's own doc comment for the full contract.
    const awaitingSettlement = atSettlementCommission(
      "financial_services",
      supported,
    );
    // Shop-day bug 2026-10-16: the top-level commission scalars are USD
    // only — a row's commission is in its own `currency`, so summing across
    // currencies added LBP and USDT into one meaningless figure. ONE
    // fragment for all four scalar sums (rule 14); per-currency figures live
    // in `byCurrency`.
    const usdOnly = "currency = 'USD'";

    // Today's totals — split realized (settled) vs pending
    const todayStats = this.db
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN is_settled = 1 AND ${modelZeroOnly} AND ${usdOnly} THEN commission ELSE 0 END), 0) as today_commission,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${modelZeroOnly} AND ${usdOnly} THEN commission ELSE 0 END), 0) as today_pending,
          COUNT(*) as today_count,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${awaitingSettlement} THEN 1 ELSE 0 END), 0) as today_awaiting_settlement_count
        FROM financial_services
        WHERE tenant_id = ? AND ${isToday("created_at")}${providerFilter}`,
      )
      .get(tenantId, ...providerParams) as {
      today_commission: number;
      today_pending: number;
      today_count: number;
      today_awaiting_settlement_count: number;
    };

    // Today's breakdown by currency (realized only)
    const todayByCurrency = this.db
      .prepare(
        `SELECT
          currency,
          COALESCE(SUM(CASE WHEN is_settled = 1 AND ${modelZeroOnly} THEN commission ELSE 0 END), 0) as commission,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${modelZeroOnly} THEN commission ELSE 0 END), 0) as pending_commission,
          COUNT(*) as count,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${awaitingSettlement} THEN 1 ELSE 0 END), 0) as awaiting_settlement_count
        FROM financial_services
        WHERE tenant_id = ? AND ${isToday("created_at")}${providerFilter}
        GROUP BY currency`,
      )
      .all(tenantId, ...providerParams) as CurrencyStats[];

    // This month's totals — split realized vs pending
    const monthStats = this.db
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN is_settled = 1 AND ${modelZeroOnly} AND ${usdOnly} THEN commission ELSE 0 END), 0) as month_commission,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${modelZeroOnly} AND ${usdOnly} THEN commission ELSE 0 END), 0) as month_pending,
          COUNT(*) as month_count,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${awaitingSettlement} THEN 1 ELSE 0 END), 0) as month_awaiting_settlement_count
        FROM financial_services
        WHERE tenant_id = ? AND ${isThisMonth("created_at")}${providerFilter}`,
      )
      .get(tenantId, ...providerParams) as {
      month_commission: number;
      month_pending: number;
      month_count: number;
      month_awaiting_settlement_count: number;
    };

    // This month's breakdown by currency (realized only)
    const monthByCurrency = this.db
      .prepare(
        `SELECT
          currency,
          COALESCE(SUM(CASE WHEN is_settled = 1 AND ${modelZeroOnly} THEN commission ELSE 0 END), 0) as commission,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${modelZeroOnly} THEN commission ELSE 0 END), 0) as pending_commission,
          COUNT(*) as count,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${awaitingSettlement} THEN 1 ELSE 0 END), 0) as awaiting_settlement_count
        FROM financial_services
        WHERE tenant_id = ? AND ${isThisMonth("created_at")}${providerFilter}
        GROUP BY currency`,
      )
      .all(tenantId, ...providerParams) as CurrencyStats[];

    // By Provider Today (all currencies, realized only)
    const byProvider = this.db
      .prepare(
        `SELECT
          provider,
          COALESCE(SUM(CASE WHEN is_settled = 1 AND ${modelZeroOnly} THEN commission ELSE 0 END), 0) as commission,
          currency,
          COUNT(*) as count,
          COALESCE(SUM(CASE WHEN is_settled = 0 AND ${awaitingSettlement} THEN 1 ELSE 0 END), 0) as awaiting_settlement_count
        FROM financial_services
        WHERE tenant_id = ? AND ${isToday("created_at")}${providerFilter}
        GROUP BY provider, currency`,
      )
      .all(tenantId, ...providerParams) as ProviderStats[];

    return {
      today: {
        commission: todayStats.today_commission,
        pending_commission: todayStats.today_pending,
        count: todayStats.today_count,
        awaiting_settlement_count: todayStats.today_awaiting_settlement_count,
        byCurrency: todayByCurrency,
      },
      month: {
        commission: monthStats.month_commission,
        pending_commission: monthStats.month_pending,
        count: monthStats.month_count,
        awaiting_settlement_count: monthStats.month_awaiting_settlement_count,
        byCurrency: monthByCurrency,
      },
      byProvider,
    };
  }

  /**
   * Update non-financial metadata on a financial service record.
   * Only metadata fields are allowed — financial data is immutable.
   */
  updateMetadata(
    id: number,
    data: {
      client_name?: string;
      phone_number?: string;
      sender_name?: string;
      sender_phone?: string;
      receiver_name?: string;
      receiver_phone?: string;
      note?: string;
    },
    editedBy: string,
  ): FinancialServiceEntity | null {
    const existing = this.findById(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: unknown[] = [];

    if (data.client_name !== undefined) {
      fields.push("client_name = ?");
      values.push(data.client_name);
    }
    if (data.phone_number !== undefined) {
      fields.push("phone_number = ?");
      values.push(data.phone_number);
    }
    if (data.sender_name !== undefined) {
      fields.push("sender_name = ?");
      values.push(data.sender_name);
    }
    if (data.sender_phone !== undefined) {
      fields.push("sender_phone = ?");
      values.push(data.sender_phone);
    }
    if (data.receiver_name !== undefined) {
      fields.push("receiver_name = ?");
      values.push(data.receiver_name);
    }
    if (data.receiver_phone !== undefined) {
      fields.push("receiver_phone = ?");
      values.push(data.receiver_phone);
    }
    if (data.note !== undefined) {
      fields.push("note = ?");
      values.push(data.note);
    }

    if (fields.length === 0) return existing;

    fields.push("edited_by = ?", "edited_at = CURRENT_TIMESTAMP");
    values.push(editedBy);
    values.push(id, getCurrentTenantId());

    // Bug #6 / rule 31: the edit is the update owner of every copy the
    // create path made — the row and its transaction change together.
    return this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE financial_services SET ${fields.join(", ")} WHERE id = ? AND tenant_id = ?`,
        )
        .run(...values);

      const updated = this.findById(id);
      if (updated) this.syncEditedCopiesToTransaction(existing, updated);
      return updated;
    })();
  }

  /**
   * Bug #6 (rule 31) — after a History edit, bring the transaction's copies
   * of the edited fields in step with the `financial_services` row:
   *  - its client name and phone (the row's customer: the sender on a SEND,
   *    the receiver otherwise — `financialServicePrimaryParty`), unless it is
   *    a For-Partner row (labelled with the partner) or a row whose client
   *    columns are not a copy of that customer;
   *  - the sender / receiver / customer and note in its details, built by
   *    the kind's own builder from the edited values (only those keys are
   *    replaced — everything else in the details is kept as saved);
   *  - its summary, rebuilt by the create path's own builder
   *    (`buildFinancialServiceSummary`).
   * Only the ORIGINAL row is touched (voided or not): a void's or refund's
   * reversal row (`reverses_id` set) records the transaction as it stood at
   * that moment and is left alone.
   */
  private syncEditedCopiesToTransaction(
    before: FinancialServiceEntity,
    after: FinancialServiceEntity,
  ): void {
    const tenantId = getCurrentTenantId();
    const row = this.db
      .prepare(
        `SELECT id, client_name, client_phone, summary, metadata_json
           FROM transactions
          WHERE source_table = 'financial_services' AND source_id = ?
            AND type = ? AND reverses_id IS NULL AND tenant_id = ?
          ORDER BY id LIMIT 1`,
      )
      .get(after.id, TRANSACTION_TYPES.FINANCIAL_SERVICE, tenantId) as
      | {
          id: number;
          client_name: string | null;
          client_phone: string | null;
          summary: string | null;
          metadata_json: string | null;
        }
      | undefined;
    if (!row) return;

    const partyOf = (e: FinancialServiceEntity) =>
      financialServicePrimaryParty({
        serviceType: e.service_type,
        senderName: e.sender_name,
        senderPhone: e.sender_phone,
        receiverName: e.receiver_name,
        receiverPhone: e.receiver_phone,
        clientName: e.client_name,
        phoneNumber: e.phone_number,
      });
    const oldParty = partyOf(before);
    const newParty = partyOf(after);

    let metadata: Record<string, unknown> = {};
    try {
      metadata = row.metadata_json
        ? (JSON.parse(row.metadata_json) as Record<string, unknown>)
        : {};
    } catch {
      metadata = {};
    }

    // Details: replace only the edited people / note, built by the kind's
    // own builder (one definition of each field's shape and of the
    // placeholder note that is not saved).
    const details = metadata.details as
      | (Record<string, unknown> & { kind?: string })
      | undefined;
    let nextDetails: Record<string, unknown> | undefined;
    const edited: CreateFinancialServiceData = {
      provider: after.provider,
      serviceType: after.service_type,
      amount: after.amount,
      currency: after.currency,
      commission: after.commission,
      senderName: after.sender_name ?? undefined,
      senderPhone: after.sender_phone ?? undefined,
      receiverName: after.receiver_name ?? undefined,
      receiverPhone: after.receiver_phone ?? undefined,
      clientName: after.client_name ?? undefined,
      phoneNumber: after.phone_number ?? undefined,
      note: after.note ?? undefined,
    } as CreateFinancialServiceData;
    const replaceKeys = (
      base: Record<string, unknown>,
      rebuilt: Record<string, unknown>,
      keys: readonly string[],
    ): Record<string, unknown> => {
      const out: Record<string, unknown> = { ...base };
      for (const k of keys) {
        if (rebuilt[k] === undefined) delete out[k];
        else out[k] = rebuilt[k];
      }
      return out;
    };
    if (details?.kind === "omt_whish_transfer") {
      nextDetails = replaceKeys(
        details,
        buildOmtWhishTransferDetails(edited, undefined) as unknown as Record<
          string,
          unknown
        >,
        ["sender", "receiver", "note"],
      );
    } else if (details?.kind === "wallet_transfer") {
      nextDetails = replaceKeys(
        details,
        buildWalletTransferDetails(edited, {}) as unknown as Record<
          string,
          unknown
        >,
        ["counterparty", "note"],
      );
    }

    // Client columns: a copy of the row's customer (never a partner label).
    const isForPartner = after.partner_mode === "FOR" && !!after.partner_id;
    const columnsAreCopy =
      !isForPartner &&
      (details !== undefined ||
        (row.client_name ?? null) === (oldParty.name ?? null));
    const clientName = columnsAreCopy
      ? (newParty.name ?? null)
      : row.client_name;
    const clientPhone = columnsAreCopy
      ? newParty.name
        ? (newParty.phone ?? null)
        : null
      : row.client_phone;

    // Summary: rebuilt by the create path's builder — but only when that
    // builder reproduces the saved line from the row as it was (a row
    // written by an older format is left as it reads).
    const summaryOf = (
      e: FinancialServiceEntity,
      party: { name: string | undefined },
    ) =>
      buildFinancialServiceSummary({
        provider: e.provider,
        serviceType: e.service_type,
        amount: e.amount,
        currency: e.currency,
        primaryName: party.name,
        providerFee:
          e.provider === "OMT"
            ? (e.omt_fee ?? 0)
            : e.provider === "WHISH"
              ? (e.whish_fee ?? 0)
              : 0,
        useCostPriceFlow: (e.cost ?? 0) > 0,
        note: e.note,
        commission: e.commission,
        paidAmount: e.paid_amount,
        paidCurrency: e.paid_currency,
      });
    let summary = row.summary;
    if (row.summary !== null && summaryOf(before, oldParty) === row.summary) {
      summary = summaryOf(after, newParty);
    } else if (row.summary !== null) {
      financialLogger.warn(
        { financialServiceId: after.id, transactionId: row.id },
        "History edit: summary not in the current format — left unchanged",
      );
    }

    const nextMetadata =
      nextDetails !== undefined ? { ...metadata, details: nextDetails } : null;
    this.db
      .prepare(
        `UPDATE transactions
            SET client_name = ?, client_phone = ?, summary = ?,
                metadata_json = COALESCE(?, metadata_json)
          WHERE id = ? AND tenant_id = ?`,
      )
      .run(
        clientName,
        clientPhone,
        summary,
        nextMetadata ? JSON.stringify(nextMetadata) : null,
        row.id,
        tenantId,
      );

    // LIRA-366 (rule 31): the note is the typed note — swap it on the
    // transaction and on its customer-account charge rows together.
    if ((before.note ?? "") !== (after.note ?? "")) {
      syncTypedNote(this.db, {
        transactionId: row.id,
        oldTyped: typeof details?.note === "string" ? details.note : null,
        newTyped: after.note,
        tenantId,
      });
    }
  }
}

// =============================================================================
// Singleton Instance
// =============================================================================

let financialServiceRepositoryInstance: FinancialServiceRepository | null =
  null;

export function getFinancialServiceRepository(): FinancialServiceRepository {
  if (!financialServiceRepositoryInstance) {
    financialServiceRepositoryInstance = new FinancialServiceRepository();
  }
  return financialServiceRepositoryInstance;
}

/** Reset the singleton (for testing) */
export function resetFinancialServiceRepository(): void {
  financialServiceRepositoryInstance = null;
}
