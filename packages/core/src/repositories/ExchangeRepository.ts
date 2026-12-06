/**
 * Exchange Repository
 *
 * Handles all exchange_transactions table operations.
 * Supports per-leg rate and profit tracking (v30+).
 */

import { BaseRepository } from "./BaseRepository.js";
import { getTransactionRepository } from "./TransactionRepository.js";
import { resolveBackTimedDrawerMovement } from "./checkpointResolution.js";
import { TRANSACTION_TYPES } from "../constants/transactionTypes.js";
import { getCurrentTenantId } from "../db/tenantContext.js";
import {
  applyDrawerDelta,
  insertPaymentRow,
  assertPartnerIdRequired,
  reconcileLegs,
  reconcileNativeLegs,
  expectedTotalIn,
  resolveStampedExchangeRate,
  bookCustomerLegs,
  writeCustomerLegs,
  syncTypedNote,
} from "./moneyPosting.js";
import { resolveKeptChange } from "./keptChange.js";
import { resolveRoundingGiven } from "./roundingGiven.js";
import { bookPayoutRoundingExpense } from "./changeRoundingExpense.js";
import {
  ADDED_CHANGE_NOT_ALLOWED_MESSAGE,
  hasAddedChange,
  hasRoundingGiven,
  PAYOUT_ADJUSTMENT_NOT_ALLOWED_MESSAGE,
  payoutAdjustmentClaim,
  payoutAdjustmentMeta,
} from "../validators/common.js";
import { resolveAddedChange, type AddedChange } from "./addedChange.js";
import { bookForgivenShortfallSibling } from "./forgivenShortfall.js";
import { formatMoneyAmount } from "../utils/formatMoney.js";
import { getPartnerRepository } from "./PartnerRepository.js";
import {
  partitionLegs,
  isDrawerAffectingMethod,
  paymentMethodToDrawerName,
} from "../utils/payments.js";
import { getUsdLbpSellRate } from "../utils/exchangeRate.js";
import { requestNow } from "../utils/requestNow.js";
import { getRateRepository } from "./RateRepository.js";
import { getExchangeLotRepository } from "./ExchangeLotRepository.js";
import {
  isLotTrackedCurrency,
  LOT_QTY_EPSILON,
} from "../constants/exchangeLotPolicy.js";
import { exchangeLogger } from "../utils/logger.js";
import { marketRateToUsdPerUnit } from "../utils/lotMarketRate.js";
// LIRA-237 wave 2 — see reportingTimeFragments.ts's own doc comment: a leaf
// module (no other repository import), so importing it directly here never
// risks a require cycle.
import { isToday } from "./reportingTimeFragments.js";
import {
  exchangeAccountIssues,
  exchangeCustomerCanForgive,
  exchangeForgiveBlockedMessage,
  isAccountCurrency,
} from "../validators/exchange.js";
import { getDebtService } from "../services/DebtService.js";
import { buildPaymentSnapshot } from "../utils/paymentSnapshot.js";
import {
  TRANSACTION_DETAILS_VERSION,
  type ExchangeDetails,
} from "../validators/transactionDetails.js";

// =============================================================================
// Entity Types
// =============================================================================

export interface ExchangeTransactionEntity {
  id: number;
  type: string;
  from_currency: string;
  to_currency: string;
  amount_in: number;
  amount_out: number;
  rate: number;
  base_rate: number | null;
  profit_usd: number | null;
  // Leg tracking (v30+)
  leg1_rate: number | null;
  leg1_market_rate: number | null;
  leg1_profit_usd: number | null;
  leg2_rate: number | null;
  leg2_market_rate: number | null;
  leg2_profit_usd: number | null;
  via_currency: string | null;
  client_name: string | null;
  /** LIRA-321 (v215): the client picked on the Exchange screen, if any. */
  client_id: number | null;
  note: string | null;
  created_at: string;
  created_by: number | null;
  edited_by: string | null;
  edited_at: string | null;
  /** LIRA-131: set by `TransactionRepository._markSourceRefunded` when the
   *  unified transaction sourced from this row is voided/refunded —
   *  `exchange_transactions` is in its supported-tables whitelist. Was
   *  written by the reversal path but never projected here, so the
   *  Exchange history modal's existing "Refunded" badge (`exchange/pages
   *  /Exchange/components/HistoryModal.tsx`, gated on `tx.is_refunded`)
   *  stayed dormant. */
  is_refunded: number;
  refunded_at: string | null;
}

/**
 * LIRA-321 (T025, FR-014) — a history row: the stored columns plus the
 * linked client's current name from `clients` (`client_name` stays the
 * free text typed on the screen). NULL when no client was picked.
 */
export type ExchangeHistoryEntity = ExchangeTransactionEntity & {
  client_full_name: string | null;
};

export interface CreateExchangeData {
  fromCurrency: string;
  toCurrency: string;
  amountIn: number;
  amountOut: number;
  // Leg 1 (always present)
  leg1Rate: number;
  leg1MarketRate: number;
  leg1ProfitUsd: number;
  // Leg 2 (cross-currency only)
  leg2Rate?: number;
  leg2MarketRate?: number;
  leg2ProfitUsd?: number;
  viaCurrency?: string; // 'USD' for cross-currency, undefined for direct
  // Totals
  totalProfitUsd: number;
  clientName?: string;
  note?: string;
  /** LIRA-366: the note the cashier typed (details, exchange note, debt note). */
  typedNote?: string;
  fromCurrencyName?: string;
  toCurrencyName?: string;
  transaction_time?: string;
  /**
   * LIRA-081 (PFT-R, "partner stands in for the customer" — the model every
   * other FOR_% flow uses): a "for partner" exchange takes NO counter cash
   * from a walk-in customer. The partner owes exactly what a customer would
   * have paid — `amountIn` of `fromCurrency` — settled later on the Partners
   * page. The shop still disburses `amountOut` of `toCurrency` for real (the
   * value genuinely leaves the till); only the customer-paid IN leg is
   * replaced by the partner debt. This is what makes the stamped
   * `totalProfitUsd` real once the partner settles: the shop's net cash
   * position after create+settle is byte-identical to a normal walk-in
   * exchange of the same amounts (proven by
   * ExchangeRepository.forPartner.test.ts).
   */
  partnerId?: number;
  /** Only "FOR" is valid for exchanges — the partner analog of a walk-in customer. */
  partnerMode?: "FOR";
  /**
   * Split payout (owner-requested 2026-07-30): how the shop pays the
   * customer's `amountOut`, across several legs (e.g. $100 + 11,050,000 LBP
   * for one 20,000,000 LBP payout). Reconciled hard-reject against
   * `amountOut` in `toCurrency` (S2); each leg debits its OWN drawer in its
   * OWN currency (§4 / lira-074). Omitted → the single-lump fallback.
   * USD/LBP target only; IN legs only; drawer methods only; never combined
   * with `partnerMode: "FOR"`.
   */
  payments?: Array<{
    method: string;
    currencyCode: string;
    amount: number;
    direction?: "IN" | "OUT";
  }>;
  /**
   * The USD→LBP rate the payment sheet ACTUALLY converted the payout legs at
   * (the exchange's own effective rate, or the operator's edit of the sheet's
   * header field) — reconciliation compares at THIS rate so a legitimate
   * spread doesn't false-reject (lira-095).
   */
  tender_exchange_rate?: number;
  /**
   * Payout "keep the change" (owner decision 2026-10-06, D9 refined): the
   * small leftover the shop does NOT hand out (owed − paid), per currency.
   * Owner example: $101.12 owed, cashier hands over $101, keeps $0.12.
   * Opposite direction to T3 (which keeps an overpay) because the exchange
   * sheet is a PAYOUT. Requires payout legs; see createTransaction.
   */
  kept_change_usd?: number;
  kept_change_lbp?: number;
  /**
   * LIRA-334 — payout round-up: the cashier handed out MORE than amountOut
   * (no coins / small notes), in `toCurrency`. Verified by
   * `resolveRoundingGiven`, booked as a books-only "Change rounding"
   * expense linked to this exchange. Refused for a partner exchange or
   * without payout legs.
   */
  rounding_given_usd?: number;
  rounding_given_lbp?: number;
  /**
   * LIRA-413 US3 — `rounding_given_*` / `kept_change_*` are the payout's
   * fee-view Discount / Extra: the round-up is booked as "Discount given"
   * (not "Change rounding") and both obey the shop switches
   * (ExchangeService). Refused without a claim and on a basket line.
   */
  payout_adjustment?: true;
  /**
   * LIRA-336 — change the customer adds on top of `amountIn` (in
   * `fromCurrency`, inside `customerPayments`) so the shop can hand out a
   * round amount: the claim, in `toCurrency`. Verified by
   * `resolveAddedChange`; raises the payout target. USD/LBP exchanges only,
   * never for a partner, and only with payout legs.
   */
  added_change_usd?: number;
  added_change_lbp?: number;
  /**
   * LIRA-321 — the client picked on the Exchange screen. Saved on
   * `exchange_transactions.client_id` and the unified row (rule 11);
   * required when a `customerPayments` line is CUSTOMER_ACCOUNT.
   */
  clientId?: number;
  /**
   * LIRA-321 "Customer pays" — the lines the customer hands over for
   * `amountIn` (money IN), every one in `fromCurrency`. Absent → the single
   * CASH lump of `amountIn` exactly as before (FR-018). A CUSTOMER_ACCOUNT
   * line becomes an 'Exchange Debt'; a leftover may instead be forgiven
   * (`customer_waived_amount`, capped). Never with `partnerMode: "FOR"`.
   * Booked by `bookCustomerLegs` (moneyPosting.ts).
   */
  customerPayments?: Array<{
    method: string;
    currencyCode: string;
    amount: number;
    /** LIRA-400 — payment-method fee on a wallet line, ON TOP of `amount`
     *  (which still pays `amountIn`); posted into the line's own drawer. */
    feeAmount?: number;
  }>;
  /** LIRA-321 — the forgiven leftover, in `fromCurrency` (on screen:
   *  "Forgive"). Recorded as a WAIVED_SHORTFALL sibling row. */
  customer_waived_amount?: number;
  /** LIRA-329 — informational only (kept on the transaction's details;
   *  never read by any money step): whether the cashier typed their own
   *  rate for leg 1 / leg 2 instead of the shop's rate. Absent = not sent. */
  leg1RateOverridden?: boolean;
  leg2RateOverridden?: boolean;
  /** LIRA-329 — informational only: the customer's phone, kept on the
   *  transaction's `client_phone` next to `clientName`. */
  clientPhone?: string;
  /** LIRA-369 — "1 fromCurrency = X USD", typed on the form: converts a
   *  customer-side account line in a currency other than USD/LBP into the
   *  fixed USD the client owes. */
  customer_account_usd_rate?: number;
  /** LIRA-369 — "1 toCurrency = X USD", typed on the form: converts a payout
   *  put on the account in a currency other than USD/LBP into the fixed USD
   *  credited to the client. */
  payout_account_usd_rate?: number;
  /**
   * LIRA-380 — a customer-session basket line replayed at checkout: the
   * basket's one pooled payment owns the customer's USD/LBP money, so this
   * exchange books no payment line of its own for those sides (a side in
   * another currency keeps its own CASH line in General). Injected
   * server-side by `SessionCheckoutService`, never accepted on the wire
   * (neither exchange schema has it), like every other module's
   * `deferPayment`.
   */
  deferPayment?: boolean;
  /** LIRA-380 — the session whose basket paid for this exchange (details +
   *  payment snapshot). Server-injected with `deferPayment`. */
  paid_in_session?: number;
}

/** LIRA-369 — one converted account amount, as at saving time. */
export interface ExchangeAccountConversion {
  side: "customer" | "payout";
  currency: string;
  amount: number;
  rate: number;
  usd: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const accountTotal = (
  legs: ReadonlyArray<{ method: string; amount: number }> | undefined,
): number =>
  (legs ?? [])
    .filter((l) => l.method === "CUSTOMER_ACCOUNT")
    .reduce((sum, l) => sum + Math.abs(l.amount), 0);

/**
 * LIRA-369 — the amounts an exchange puts on the client's account in a
 * currency other than USD/LBP, each converted to a FIXED USD amount at the
 * rate typed on the form (owner 2026-11-01: no later rate touches it). The
 * ONE derivation (rule 14) the booking, the note and the details all read.
 * A snapshot: editing the exchange later never re-converts (rule 31).
 */
export function exchangeAccountConversions(
  data: CreateExchangeData,
): ExchangeAccountConversion[] {
  const out: ExchangeAccountConversion[] = [];
  const add = (
    side: ExchangeAccountConversion["side"],
    currency: string,
    amount: number,
    rate: number | undefined,
  ) => {
    if (isAccountCurrency(currency) || amount <= 0 || !rate) return;
    out.push({ side, currency, amount, rate, usd: round2(amount * rate) });
  };
  add(
    "customer",
    data.fromCurrency,
    accountTotal(data.customerPayments),
    data.customer_account_usd_rate,
  );
  add(
    "payout",
    data.toCurrency,
    accountTotal(data.payments),
    data.payout_account_usd_rate,
  );
  return out;
}

/**
 * LIRA-369 — the margin from a typed account rate that differs from the
 * trade's own USD value per unit (`unitUsd`), on `qty` units put on the
 * account. Payout side: the customer paid `qty × unitUsd`, the account got
 * `qty × rate`. Customer side: the customer owes `qty × rate` for what was
 * worth `qty × unitUsd`. 0 with the seeded rate (the trade's own).
 */
function accountRateGap(
  qty: number,
  unitUsd: number,
  rate: number | undefined,
  side: ExchangeAccountConversion["side"],
): number {
  if (qty <= 0 || !rate) return 0;
  const gap = qty * (unitUsd - rate);
  return side === "payout" ? gap : -gap;
}

/** "100 EUR @ 1.1 = $110" — the text kept on the account entry. */
export function accountConversionNote(c: ExchangeAccountConversion): string {
  return `${formatMoneyAmount(c.amount, c.currency)} @ ${c.rate} = ${formatMoneyAmount(c.usd, "USD")}`;
}

function nonBlank(v: string | null | undefined): string | undefined {
  return v != null && v.trim() !== "" ? v : undefined;
}

/**
 * LIRA-329 — the `exchange` details: everything the cashier entered, built
 * from the validated input this repository already holds (pure). Each leg
 * carries the profit actually BOOKED on `exchange_transactions` (the
 * lot-adjusted one when a leg is lot-tracked), not the screen's estimate.
 * The payout rate is the rate the payment sheet converted the payout lines
 * at (`tender_exchange_rate`). Empty fields are omitted.
 *
 * No `note`: the Exchange screen has no note field — it always sends its
 * own generated label ("Exchange USD → LBP"), which the repository cannot
 * tell from a typed note, so copying it would save a note nobody typed.
 * That text stays on `exchange_transactions.note` and `payments.note`.
 */
export function buildExchangeDetails(
  data: CreateExchangeData,
  ctx: {
    leg1ProfitUsd: number;
    leg2ProfitUsd: number | null;
    partnerName: string | undefined;
  },
): ExchangeDetails {
  const leg = (
    rate: number | undefined,
    marketRate: number | undefined,
    overridden: boolean | undefined,
    profitUsd: number | null | undefined,
  ): NonNullable<ExchangeDetails["legs"]>[number] => ({
    ...(rate != null ? { rate } : {}),
    ...(marketRate != null ? { marketRate } : {}),
    ...(overridden !== undefined ? { overridden } : {}),
    ...(profitUsd != null ? { profitUsd } : {}),
  });
  const hasLeg2 = data.leg2Rate != null;
  const via = nonBlank(data.viaCurrency);
  return {
    v: TRANSACTION_DETAILS_VERSION,
    kind: "exchange",
    from: data.fromCurrency,
    to: data.toCurrency,
    ...(via ? { via } : {}),
    amountIn: data.amountIn,
    amountOut: data.amountOut,
    legs: [
      leg(
        data.leg1Rate,
        data.leg1MarketRate,
        data.leg1RateOverridden,
        ctx.leg1ProfitUsd,
      ),
      ...(hasLeg2
        ? [
            leg(
              data.leg2Rate,
              data.leg2MarketRate,
              data.leg2RateOverridden,
              ctx.leg2ProfitUsd,
            ),
          ]
        : []),
    ],
    ...(data.tender_exchange_rate != null
      ? { payoutRate: data.tender_exchange_rate }
      : {}),
    // LIRA-365 US2 — the Discount typed in the "Customer pays" box, booked
    // as the WAIVED_SHORTFALL sibling; recorded here so the details show it.
    ...((data.customer_waived_amount ?? 0) > 0
      ? {
          discount: {
            amount: data.customer_waived_amount as number,
            currency: data.fromCurrency,
          },
        }
      : {}),
    // LIRA-369 — every amount converted for the account, as at saving.
    ...(exchangeAccountConversions(data).length > 0
      ? { accountConversion: exchangeAccountConversions(data) }
      : {}),
    // LIRA-366: the note the cashier typed.
    ...(data.typedNote?.trim() ? { note: data.typedNote.trim() } : {}),
    // LIRA-380: the session basket that paid for it.
    ...(data.paid_in_session ? { paid_in_session: data.paid_in_session } : {}),
    ...(data.partnerMode === "FOR" && data.partnerId
      ? {
          partner: {
            id: data.partnerId,
            ...(nonBlank(ctx.partnerName) ? { name: ctx.partnerName } : {}),
            mode: "FOR" as const,
          },
        }
      : {}),
  };
}

/**
 * EXCHANGE_LOT_SETTLEMENT.md Phase 3 — return shape of `createTransaction`.
 * `realizedProfitUsd`/`lotCoveredQty`/`lotMarketQty` are present ONLY when a
 * to-side FIFO consume happened (an exotic `toCurrency`) — a pure acquire
 * (BUY, no exotic disbursement) or a currency pair that never touches a lot
 * (USD<->LBP) leaves them undefined. The frontend's `session.linkTransaction`
 * must use `realizedProfitUsd` (the SERVER-authoritative number), never its
 * own pre-submit preview (FEATURE_GUIDE §13 walkthrough item 9).
 */
export interface CreateExchangeResult {
  id: number;
  /**
   * The FINAL `profit_usd` persisted on this exchange's
   * `exchange_transactions` row — re-read from the row itself right before
   * returning (never recomputed in memory), so it reflects the
   * lot-adjusted UPDATE (`_applyExchangeLotEffects`) when one ran, or the
   * client-submitted `totalProfitUsd` verbatim when it didn't. ALWAYS
   * present, unlike `realizedProfitUsd` below (only set on a to-side FIFO
   * consume) — this is the one number every caller should stamp as "what
   * this exchange actually booked".
   *
   * Payout keep-change (owner decision 2026-10-06): PLUS the kept leftover's
   * USD value, which is booked on the unified EXCHANGE row's profit_usd but
   * not on `exchange_transactions` (that row carries the exchange margin
   * only) — so this still equals the unified row's profit_usd.
   */
  bookedProfitUsd: number;
  realizedProfitUsd?: number;
  lotCoveredQty?: number;
  lotMarketQty?: number;
}

// =============================================================================
// Exchange Repository Class
// =============================================================================

export class ExchangeRepository extends BaseRepository<ExchangeTransactionEntity> {
  constructor() {
    super("exchange_transactions", { softDelete: false });
  }

  // LIRA-131: is_refunded/refunded_at are written by
  // TransactionRepository._markSourceRefunded on void/refund but were never
  // projected here, so a refunded exchange silently read back as an
  // ordinary live row. getHistory()/findById()/findAll() all share this one
  // method (used by both the IPC `exchange:get-history` handler and the
  // REST `GET /api/exchange/history` route via ExchangeService.getHistory
  // -> repo.getHistory), so this one change fixes the read path identically
  // for desktop and web (rule 19).
  protected getColumns(): string {
    return [
      "id",
      "type",
      "from_currency",
      "to_currency",
      "amount_in",
      "amount_out",
      "rate",
      "base_rate",
      "profit_usd",
      "leg1_rate",
      "leg1_market_rate",
      "leg1_profit_usd",
      "leg2_rate",
      "leg2_market_rate",
      "leg2_profit_usd",
      "via_currency",
      "client_name",
      "client_id",
      "note",
      "created_at",
      "created_by",
      "edited_by",
      "edited_at",
      "is_refunded",
      "refunded_at",
    ].join(", ");
  }

  // ---------------------------------------------------------------------------
  // Transaction Operations
  // ---------------------------------------------------------------------------

  /**
   * Create a new exchange transaction with full leg tracking.
   */
  createTransaction(data: CreateExchangeData): CreateExchangeResult {
    const drawerName = "General";
    const createdBy = this.resolveFallbackUserId();
    const note = data.note ?? null;

    // Derive type for display: SELL if customer receives USD, BUY otherwise
    const BASE_CURRENCY = "USD";
    const type = data.toCurrency === BASE_CURRENCY ? "SELL" : "BUY";

    // For backward compat: store leg1 rate as the top-level rate field
    const rate = data.leg1Rate;
    const baseRate = data.leg1MarketRate;
    // EXCHANGE_LOT_SETTLEMENT.md Phase 3: reassigned below to the lot-adjusted
    // total ONLY when a leg is lot-tracked (`_applyExchangeLotEffects` runs
    // after the INSERT below, once `id` exists) — a pure USD<->LBP exchange
    // never reassigns this, so its unified `transactions.profit_usd` stays
    // byte-identical to today.
    let profitUsd = data.totalProfitUsd;

    return this.db.transaction(() => {
      const tenantId = getCurrentTenantId();

      // LIRA-081 (PFT-R): a "for partner" exchange takes no counter cash —
      // the partner stands in for the walk-in customer. Guarded before any
      // row is written (throwing here rolls back the whole db.transaction).
      const isForPartner = data.partnerMode === "FOR";
      if (isForPartner) {
        assertPartnerIdRequired(data.partnerId);
        // Partner debt lives in partner_ledger (USD/LBP/USDT buckets only —
        // getBalance/getBalanceBreakdown sum exactly those three). fromCurrency
        // becomes the ledger currency below, so it must be one of the two the
        // shop actually carries partner debt in (mirrors FinancialServiceRepository's
        // "Partner debt must be USD or LBP" rule for FOR_OMT_SEND/FOR_BINANCE_SEND).
        if (data.fromCurrency !== "USD" && data.fromCurrency !== "LBP") {
          throw new Error(
            "Partner debt must be USD or LBP — pick a USD/LBP source currency",
          );
        }
      }

      // LIRA-380 — a session-basket line: refuse, before any write, every
      // field that would make the exchange take or pay money of its own.
      const deferred = data.deferPayment === true;
      if (deferred) this._assertDeferredShape(data);

      // LIRA-336 — change the customer adds (money above amountIn in the
      // customer's lines), verified first: the round-up and kept change
      // below are measured against amountOut + added. Guarded before any
      // row is written.
      const added = this._resolveAddedChange(data, isForPartner);
      const addedOut = data.toCurrency === "LBP" ? added.lbp : added.usd;

      // LIRA-413 US3 — the fee-view marker must carry a Discount or an
      // Extra (rule 23); the claim itself is checked by the rules below.
      if (data.payout_adjustment === true) {
        const claim = payoutAdjustmentClaim(data);
        if (!claim.hasDiscount && !claim.hasExtra) {
          throw new Error(
            `${PAYOUT_ADJUSTMENT_NOT_ALLOWED_MESSAGE} (Exchange payout: no discount or extra was given)`,
          );
        }
      }

      // LIRA-334 payout round-up — verified before kept change so a claim
      // of both is refused with the round-up's own message. Guarded before
      // any row is written.
      const rounding = this._resolvePayoutRoundingGiven(
        data,
        isForPartner,
        addedOut,
      );

      // Payout "keep the change" (owner decision 2026-10-06, D9 refined).
      // Guarded before any row is written (throwing rolls back everything).
      const kept = this._resolvePayoutKeptChange(data, isForPartner, addedOut);

      // LIRA-321 "Customer pays": guarded before any row is written. The
      // schema refuses the same shapes, but an offline replay and scripted
      // callers reach here without it, so the writer enforces them too.
      const customerLegs = data.customerPayments ?? [];
      const usesCustomerPays =
        customerLegs.length > 0 || (data.customer_waived_amount ?? 0) > 0;
      if (usesCustomerPays) {
        this._assertCustomerPaysShape(data, isForPartner);
      }

      // LIRA-369 — the payout in a currency other than USD/LBP, the account
      // on either side and the typed account rates: the same rules both
      // schemas check (rule 14), enforced here for offline replay and
      // scripted callers. Guarded before any row is written.
      const accountIssue = exchangeAccountIssues(data)[0];
      if (accountIssue) {
        throw new Error(
          `${accountIssue.message} (Exchange: ${accountIssue.path.join(".")})`,
        );
      }
      // The converted account amounts, derived once (rule 14) for the lot
      // quantities, the bookings, the notes and the details.
      const conversions = exchangeAccountConversions(data);
      const conversionNote = (side: ExchangeAccountConversion["side"]) => {
        const c = conversions.find((x) => x.side === side);
        return c ? ` · ${accountConversionNote(c)}` : "";
      };

      // Auto-register currencies that don't exist (e.g. API currencies like GBP, AED)
      const ensureCurrency = this.db.prepare(
        `INSERT OR IGNORE INTO currencies (code, name, symbol, decimal_places, is_active, tenant_id)
         VALUES (?, ?, ?, 2, 1, ?)`,
      );

      // GENERAL_DRAWER_UNRESTRICTED.md item 9: General's countable currency set
      // is DERIVED (constants/drawerCurrencyPolicy.ts is the ONE owner — see
      // `isUnrestrictedDrawer`/`UNRESTRICTED_DRAWER_BASE_CURRENCIES` there and
      // `CurrencyRepository.getCountableCurrenciesForDrawer`), not read from
      // `currency_drawers`. An `INSERT OR IGNORE INTO currency_drawers` used to
      // live here as a second, redundant owner of that policy (rule 14) — the
      // `drawer_balances` row `applyDrawerDelta` writes below is what makes a
      // brand-new currency (e.g. GBP) countable/visible for General; no
      // `currency_drawers` row is needed or written for it any more.
      ensureCurrency.run(
        data.fromCurrency,
        data.fromCurrencyName ?? data.fromCurrency,
        data.fromCurrency,
        tenantId,
      );
      ensureCurrency.run(
        data.toCurrency,
        data.toCurrencyName ?? data.toCurrency,
        data.toCurrency,
        tenantId,
      );

      // LIRA-306 (FR-021): created_at = a typed time when given, else the
      // request/event time (requestNow) — comment kept out of the .run()
      // argument list so check-bind-arity counts the arguments correctly.
      const result = this.db
        .prepare(
          `INSERT INTO exchange_transactions (
            type, from_currency, to_currency,
            amount_in, amount_out, rate, base_rate, profit_usd,
            leg1_rate, leg1_market_rate, leg1_profit_usd,
            leg2_rate, leg2_market_rate, leg2_profit_usd,
            via_currency, client_name, client_id, note, tenant_id, created_at
          ) VALUES (
            ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?, ?, ?
          )`,
        )
        .run(
          type,
          data.fromCurrency,
          data.toCurrency,
          data.amountIn,
          data.amountOut,
          rate,
          baseRate,
          profitUsd,
          data.leg1Rate,
          data.leg1MarketRate,
          data.leg1ProfitUsd,
          data.leg2Rate ?? null,
          data.leg2MarketRate ?? null,
          data.leg2ProfitUsd ?? null,
          data.viaCurrency ?? null,
          data.clientName ?? null,
          data.clientId ?? null,
          // LIRA-366: the typed note replaces the generated label.
          data.typedNote?.trim() || note,
          tenantId,
          data.transaction_time ?? requestNow(),
        );

      const id = Number(result.lastInsertRowid);

      // EXCHANGE_LOT_SETTLEMENT.md Phase 3 — cost-basis lot engine hook. Must
      // run AFTER the INSERT above (needs `id` to key
      // exchange_lots.source_id / exchange_lot_settlements.settled_by_id) and
      // BEFORE the unified `transactions` row below (so the SAME lot-adjusted
      // numbers this returns can be stamped on both rows — rule 14, never
      // compute the realized profit twice). `acquiredAt` is read back from
      // the row just inserted rather than re-deriving it, so a lot's
      // acquisition timestamp is byte-identical to the exchange's own
      // `created_at` (SQLite format) regardless of whether `transaction_time`
      // was supplied.
      const acquiredAt = this.findById(id)!.created_at;
      // LIRA-369 (Q1 = A): what goes to or comes from the client's account
      // never crosses the counter, so it is left out of the lot quantities.
      const lotEffects = this._applyExchangeLotEffects(id, data, acquiredAt, {
        accountIn: isForPartner ? 0 : accountTotal(customerLegs),
        accountOut: accountTotal(data.payments),
      });
      if (lotEffects.touched) {
        // Overwrite the leg profit columns this exact INSERT just wrote —
        // the acquire leg's spread profit is REPLACED by 0 (Q8) and/or the
        // consume leg's spread profit is REPLACED by its realized FIFO
        // profit; every OTHER column (amounts, rates, via_currency, ...)
        // stays exactly what the INSERT above wrote. A currency pair that
        // never touches a lot (USD<->LBP) never reaches this branch at all —
        // `lotEffects.touched` is false — so that row is never UPDATEd,
        // proving the byte-identical-today guarantee at the SQL level, not
        // just "the values happen to match".
        profitUsd = lotEffects.leg1ProfitUsd + (lotEffects.leg2ProfitUsd ?? 0);
        this.db
          .prepare(
            `UPDATE exchange_transactions
             SET leg1_profit_usd = ?, leg2_profit_usd = ?, profit_usd = ?
             WHERE id = ? AND tenant_id = ?`,
          )
          .run(
            lotEffects.leg1ProfitUsd,
            lotEffects.leg2ProfitUsd,
            profitUsd,
            id,
            tenantId,
          );
      }

      // Payout keep-change: the kept leftover is shop profit, but it is NOT
      // exchange margin (owner decision 2026-10-06): the Profits page shows
      // it on the "Kept change" line, and the Exchange row shows only the
      // pure margin. So it is deliberately NEVER written into
      // exchange_transactions (leg1/leg2_profit_usd, profit_usd stay the
      // margin — which also removes any ordering hazard with the lot-effects
      // UPDATE above, which overwrites those columns). It lives on the
      // unified EXCHANGE row only:
      //   - `profit_usd` = margin + kept, so the generic REFUND's negated
      //     stamp nets the whole booking (rule 20);
      //   - `metadata_json.kept_profit_usd` = the kept amount's booked USD
      //     value (LBP kept converted at the till rate), which
      //     ProfitRepository's `exchangeKeptProfitUsd` fragment reads for the
      //     Kept change line, gated by the exchange row's own `is_refunded`
      //     exactly like the Exchange row.
      const unifiedProfitUsd = profitUsd + kept.profitUsd;

      // Compute amount_usd and amount_lbp for the unified transactions ledger.
      //
      // *** amount_usd changes MEANING between the two branch groups below —
      // this is the fact that let the two cross-currency branches drift out
      // of sync (owner-reported 2026-09-12: a 100 EUR -> 10,146,000 LBP
      // exchange rendered "$-4 + -10,146,000 LBP", reading as "lost $4 AND
      // lost 10.1M LBP" when the shop actually paid out 10.1M LBP and EARNED
      // $4). State it once, plainly, so it can't happen again: ***
      //
      //  - USD branches (fromCurrency/toCurrency === BASE_CURRENCY): amount_usd
      //    is a REAL USD cash flow. Its sign IS the direction — positive
      //    inflow, negative outflow — exactly like every other money
      //    repository's amount_usd.
      //  - Cross-currency branches (both legs non-USD, one of them LBP):
      //    there is no real USD leg at all — the actual cash flow is
      //    amount_lbp (signed) plus, for an exotic third currency, the
      //    exotic leg tracked only in exchange_transactions/exchange_lots.
      //    amount_usd here is instead leg1ProfitUsd: the informational
      //    leg-1 spread profit, in USD, for the audit row. A PROFIT figure
      //    is never direction-signed by cash flow — it is simply positive
      //    (a gain) or negative (a loss) — so both cross-currency branches
      //    must write `leg1ProfitUsd` UNMODIFIED, regardless of which side
      //    (from/to) the LBP leg is on. That is the invariant this comment
      //    exists to protect; see the "unified row amount_usd —
      //    cross-currency branches stay sign-symmetric" describe block in
      //    ExchangeRepository.lotSettlement.test.ts for the guard.
      //
      // Real profit RECOGNITION is unaffected either way: it lives in
      // exchange_transactions.leg1_profit_usd/leg2_profit_usd and the unified
      // row's own profit_usd, both stamped above — ProfitRepository reads
      // those directly and never touches amount_usd. This field is display/
      // sort-order only.
      let amount_usd = 0;
      let amount_lbp = 0;

      if (data.fromCurrency === BASE_CURRENCY) {
        // USD → X: customer gives USD, shop receives USD (inflow)
        amount_usd = data.amountIn;
      } else if (data.toCurrency === BASE_CURRENCY) {
        // X → USD: customer receives USD, shop gives USD (outflow)
        amount_usd = -data.amountOut;
      } else if (data.fromCurrency === "LBP") {
        // LBP → X (cross-currency): customer gives LBP, shop receives LBP (inflow)
        amount_lbp = data.amountIn;
        // Deliberately the CLIENT's original leg1ProfitUsd, not the
        // lot-adjusted value: this field is an informational PROFIT proxy on
        // the unified row (see the module-level note above), not the
        // profit-recognition surface (ProfitRepository's EXCHANGE_LEG_PROFIT
        // reads exchange_transactions.leg1_profit_usd/leg2_profit_usd
        // directly, which DID just get the lot-adjusted stamp above).
        // fromCurrency is LBP here, which is never lot-tracked, so
        // leg1ProfitUsd was never touched by `_applyExchangeLotEffects`
        // regardless — this branch stays byte-identical to pre-Phase-3
        // behavior by construction.
        amount_usd = data.leg1ProfitUsd; // leg-1 spread profit (informational, NOT a cash flow — not sign-flipped)
      } else if (data.toCurrency === "LBP") {
        // X → LBP (cross-currency): customer receives LBP, shop gives LBP (outflow)
        amount_lbp = -data.amountOut;
        // Same "informational PROFIT, not profit-recognition, not a cash
        // flow" note as the LBP→X branch above — symmetric with it on
        // purpose (this was the branch that used to negate the profit,
        // which is the bug this comment guards against regressing).
        // fromCurrency (X) MAY be exotic here, in which case
        // `_applyExchangeLotEffects` already replaced the REAL
        // leg1_profit_usd with 0 (Q8) on the exchange_transactions row
        // itself. This proxy intentionally still reads the client's
        // original (pre-lot) leg1ProfitUsd — out of EXCHANGE_LOT_SETTLEMENT
        // .md's scope, which only names exchange_transactions.profit_usd,
        // the unified row's profit_usd, and metadata_json as needing the
        // adjusted values.
        amount_usd = data.leg1ProfitUsd ?? 0; // leg-1 spread profit (informational, NOT a cash flow — not sign-flipped)
      }
      // EUR → USD or USD → EUR already handled by the USD cases above.
      // EUR → LBP or LBP → EUR handled by LBP cases above.

      const exchangeSummary = `Exchange: ${formatMoneyAmount(data.amountIn, data.fromCurrency)} → ${formatMoneyAmount(data.amountOut, data.toCurrency)}${data.viaCurrency ? ` (via ${data.viaCurrency})` : ""}`;

      // The payout lines the cashier entered (zero lines dropped) — defined
      // ONCE here and read by both the payment snapshot below and the
      // payout booking further down (rule 14).
      const payoutLegs = (data.payments ?? []).filter(
        (p) => Math.abs(p.amount) > 0,
      );
      // LIRA-329 — the partner's name, read once: the For-Partner client
      // label and the exchange's details both use it (rule 14).
      const partnerName =
        isForPartner && data.partnerId
          ? getPartnerRepository().getById(data.partnerId)?.name
          : undefined;
      // LIRA-329 — how the money moved, as at saving: the customer's lines
      // (or the single CASH lump of amountIn the fallback books), the payout
      // lines (or the single CASH lump of amountOut), and the verified kept
      // change. Same predicates as the bookings below. A partner exchange
      // takes nothing from a customer, but its payout is real.
      // LIRA-380: a basket line's money is the session's — the snapshot
      // names the session, as every other basket item's does.
      const exchangeSnapshot = deferred
        ? buildPaymentSnapshot({ sessionId: data.paid_in_session })
        : buildPaymentSnapshot({
            // `payments` are the payout lines (OUT); the customer's lines go
            // in `customerPayments` (IN).
            flow: "PAYOUT",
            payments:
              payoutLegs.length > 0
                ? payoutLegs
                : [
                    {
                      method: "CASH",
                      currencyCode: data.toCurrency,
                      amount: data.amountOut,
                    },
                  ],
            customerPayments: isForPartner
              ? []
              : usesCustomerPays
                ? customerLegs
                : [
                    {
                      method: "CASH",
                      currencyCode: data.fromCurrency,
                      amount: data.amountIn,
                    },
                  ],
            keptChange: { usd: kept.usd, lbp: kept.lbp },
          });
      const clientPhone =
        !isForPartner && (nonBlank(data.clientName) || data.clientId)
          ? nonBlank(data.clientPhone)
          : undefined;

      const txnId = getTransactionRepository().createTransaction({
        type: TRANSACTION_TYPES.EXCHANGE,
        source_table: "exchange_transactions",
        source_id: id,
        user_id: createdBy,
        amount_usd,
        amount_lbp,
        profit_usd: unifiedProfitUsd,
        exchange_rate: rate,
        // Rule 11: the (optional) client name must reach the unified row —
        // without it every exchange showed "—" in the transactions table
        // even when a name was entered (lira-094 sweep).
        // For-partner exchanges label the row with the partner (owner ask,
        // matches Recharge/Loto: the transactions table shows "<partner> [partner]").
        client_name:
          isForPartner && data.partnerId
            ? `${partnerName ?? `#${data.partnerId}`} [partner]`
            : (data.clientName ?? null),
        // LIRA-329: the customer's phone next to the name (never under a
        // partner label).
        ...(clientPhone ? { client_phone: clientPhone } : {}),
        details: buildExchangeDetails(data, {
          leg1ProfitUsd: lotEffects.leg1ProfitUsd,
          leg2ProfitUsd: lotEffects.leg2ProfitUsd,
          partnerName,
        }),
        ...(exchangeSnapshot ? { payment_snapshot: exchangeSnapshot } : {}),
        // Thousands separators come from the ONE shared summary formatter
        // (`formatMoneyAmount`) so the stored text and the row's cash-flow
        // badge never disagree on the same number — a live row showed
        // "→ 10146000 LBP" beside a badge of "10,146,000 LBP" (owner
        // report 2026-09-12).
        // LIRA-321 (rule 11): the picked client reaches the unified row too.
        client_id: data.clientId ?? null,
        summary: exchangeSummary,
        metadata_json: {
          type,
          from_currency: data.fromCurrency,
          to_currency: data.toCurrency,
          amount_in: data.amountIn,
          amount_out: data.amountOut,
          leg1_rate: data.leg1Rate,
          leg2_rate: data.leg2Rate ?? null,
          via_currency: data.viaCurrency ?? null,
          // Deliberately the CLIENT's original submitted total, kept
          // unchanged — the 3 keys below are ADDED alongside it (never
          // replacing it) so a lot-touched row's metadata still shows what
          // was proposed vs. what was actually realized.
          total_profit_usd: data.totalProfitUsd,
          // EXCHANGE_LOT_SETTLEMENT.md Phase 3: only present when a lot leg
          // exists (`lotEffects.touched`) — a pure USD<->LBP row's
          // metadata_json stays byte-identical to pre-Phase-3 (no new keys
          // at all) since this spreads an empty object in that case.
          ...(lotEffects.touched
            ? {
                realized_profit_usd: lotEffects.realizedProfitUsd ?? 0,
                lot_covered_qty: lotEffects.lotCoveredQty ?? 0,
                lot_market_qty: lotEffects.lotMarketQty ?? 0,
              }
            : {}),
          ...(kept.profitUsd > 0
            ? {
                kept_change_usd: kept.usd,
                kept_change_lbp: kept.lbp,
                // Booked USD value of the kept leftover — the Profits page's
                // Kept change line reads THIS key (see the comment above
                // `unifiedProfitUsd`). Rows written before 2026-10-06's
                // owner decision lack it and keep their kept cents inside
                // the leg profit, so they are never counted twice.
                kept_profit_usd: kept.profitUsd,
              }
            : {}),
          // LIRA-413 US3 (FR-015): the payout's fee-view Discount / Extra
          // (only with `payout_adjustment`), from the VERIFIED amounts.
          ...payoutAdjustmentMeta({
            payout_adjustment: data.payout_adjustment,
            rounding_given_usd: rounding.usd,
            rounding_given_lbp: rounding.lbp,
            kept_change_usd: kept.usd,
            kept_change_lbp: kept.lbp,
          }),
        },
        transaction_time: data.transaction_time,
      });

      // Inflow: customer gives fromCurrency → shop drawer increases.
      // LIRA-081: skipped entirely in for-partner mode — there is no walk-in
      // customer handing over cash; the partner owes it instead (booked below).
      if (!isForPartner && usesCustomerPays) {
        // LIRA-321 "Customer pays": the customer's own lines replace the
        // lump — each drawer line posts to its own drawer, a
        // CUSTOMER_ACCOUNT line becomes an 'Exchange Debt' on the client, a
        // forgiven leftover (capped) is recorded below. Refusals (overpay,
        // uncovered shortfall, account line with no client, forgive over
        // the cap) throw before the first write and roll everything back.
        // LIRA-369: an account line in a currency other than USD/LBP is
        // owed in USD at the rate typed on the form.
        const customerRate =
          data.customer_account_usd_rate ?? this._customerPaysUsdRate(data);
        // LIRA-336: with a verified added change, the lines (measured above)
        // are written as they are — nothing owed, nothing forgiven.
        if (added.measured) {
          writeCustomerLegs(this.db, {
            measured: added.measured,
            debtType: "Exchange Debt",
            clientId: data.clientId ?? null,
            transactionId: txnId,
            drawerFor: (leg) => paymentMethodToDrawerName(leg.method),
            tenantId,
            createdBy,
            note: note ?? exchangeSummary,
            typedNote: data.typedNote,
          });
        }
        const { forgiven } = added.measured
          ? { forgiven: 0 }
          : bookCustomerLegs(this.db, {
              legs: customerLegs,
              expected: { amount: data.amountIn, currency: data.fromCurrency },
              rate: customerRate,
              debtType: "Exchange Debt",
              clientId: data.clientId ?? null,
              transactionId: txnId,
              drawerFor: (leg) => paymentMethodToDrawerName(leg.method),
              waived: data.customer_waived_amount ?? 0,
              tenantId,
              createdBy,
              note: `${note ?? exchangeSummary}${conversionNote("customer")}`,
              typedNote: data.typedNote,
              context: "Exchange",
              // LIRA-400 — Exchange offers "+ fee" on its customer lines.
              allowLegFees: true,
            });
        if (forgiven > 0) {
          // FR-012 — the shared writer (forgivenShortfall.ts), same row
          // the Whish App / OMT App / Binance cash-outs book.
          bookForgivenShortfallSibling({
            parentTxnId: txnId,
            forgiven,
            currency: data.fromCurrency,
            usdPerUnit: customerRate,
            exchangeRate: rate,
            clientId: data.clientId ?? null,
            clientName: data.clientName ?? null,
            userId: createdBy,
            label: "exchange",
            metadata: { exchange_id: id },
            transactionTime: data.transaction_time,
          });
        }
      } else if (
        !isForPartner &&
        !(deferred && isAccountCurrency(data.fromCurrency))
      ) {
        // LIRA-380: a basket line's USD/LBP side is collected by the
        // basket's pooled payment — only another currency posts here.
        const fromDelta = Math.abs(data.amountIn);
        insertPaymentRow(this.db, {
          transactionId: txnId,
          method: "CASH",
          drawerName,
          currencyCode: data.fromCurrency,
          amount: fromDelta,
          note,
          createdBy,
          tenantId,
        });
        applyDrawerDelta(this.db, {
          drawerName,
          currencyCode: data.fromCurrency,
          delta: fromDelta,
          tenantId,
        });
      }

      // Outflow: shop gives toCurrency to customer → shop drawer decreases.
      // Real regardless of partner mode — this value genuinely leaves the till.
      // (`payoutLegs` is defined above, before the unified row.)
      if (payoutLegs.length > 0) {
        // Split payout (owner-requested 2026-07-30): the shop pays the
        // customer's amountOut across several lines (e.g. $100 +
        // 11,050,000 LBP for one 20,000,000 LBP payout). Same shape as the
        // app-wallet RECEIVE payout fixed the same day: reconcile hard-reject
        // FIRST (S2 — a mis-keyed split throws inside this db.transaction and
        // rolls everything back), then post EACH leg in its OWN currency
        // (§4 / lira-074). Guards up front:
        if (isForPartner) {
          throw new Error(
            "A partner exchange takes no payout legs — the shop's disbursement books as the single outflow",
          );
        }
        // LIRA-369: a payout in a currency other than USD/LBP reconciles
        // in that currency (`reconcileNativeLegs`); `reconcileLegs` below
        // stays USD/LBP-only.
        const nativePayout = !isAccountCurrency(data.toCurrency);
        const { outLegs } = partitionLegs(payoutLegs);
        if (outLegs.length > 0) {
          throw new Error(
            "An exchange payout has no return legs — send IN legs only",
          );
        }
        for (const leg of payoutLegs) {
          // LIRA-369: CUSTOMER_ACCOUNT credits the picked client (checked
          // above). GIFT_CARD and other non-drawer methods would silently
          // unbalance the till.
          if (
            leg.method !== "CUSTOMER_ACCOUNT" &&
            !isDrawerAffectingMethod(leg.method)
          ) {
            throw new Error(
              `Payout method "${leg.method}" is not supported for exchanges — use a cash/wallet method`,
            );
          }
        }

        // Keep-change: the lines must cover amountOut MINUS the kept
        // leftover (per currency). `keptChange` is deliberately NOT passed —
        // reconcileLegs subtracts it from the tender (overpay semantics), the
        // opposite of a payout. LIRA-334: PLUS the verified round-up.
        // LIRA-336: PLUS the change the customer added.
        if (nativePayout) {
          reconcileNativeLegs({
            legs: payoutLegs,
            currency: data.toCurrency,
            expected: Math.abs(data.amountOut),
            context: "Exchange payout",
          });
        }
        const owed = expectedTotalIn(Math.abs(data.amountOut), data.toCurrency);
        if (!nativePayout)
          reconcileLegs({
            inLegs: payoutLegs,
            expectedTotals: {
              usd: owed.usd - kept.usd + rounding.usd + added.usd,
              lbp: owed.lbp - kept.lbp + rounding.lbp + added.lbp,
            },
            // Fallback rate only, used when `tenderExchangeRate` is absent —
            // the stamped `rate` is the from→to exchange rate (possibly
            // EUR-per-USD etc.), NOT a USD↔LBP rate, so the server sell rate
            // anchors reconciliation here. LIRA-240 (2026-09-28) retired the
            // ±15% band that used to compare a supplied tender rate against
            // this anchor and refuse outside it — a tender rate, when
            // supplied, is now used as-is regardless of the gap.
            exchangeRate: getUsdLbpSellRate(this.db),
            tenderExchangeRate: data.tender_exchange_rate,
            context: "Exchange payout",
          });

        // LIRA-369: the part paid to the client's account — one credit,
        // linked to this exchange so its void/refund reverses it
        // (`_cancelDebt` covers CREDIT_DEPOSIT, rule 20). Each account line
        // is credited in its OWN currency (a USD line on an LBP payout is
        // dollars); a currency other than USD/LBP is credited as fixed USD at
        // the typed rate.
        const accountLegs = payoutLegs.filter(
          (l) => l.method === "CUSTOMER_ACCOUNT",
        );
        if (accountLegs.length > 0) {
          const conversion = conversions.find((c) => c.side === "payout");
          const inCurrency = (code: string) =>
            accountTotal(accountLegs.filter((l) => l.currencyCode === code));
          const credit = conversion
            ? { usd: conversion.usd, lbp: 0 }
            : { usd: inCurrency("USD"), lbp: inCurrency("LBP") };
          getDebtService().addCreditOrThrow({
            clientId: data.clientId as number,
            amountUsd: credit.usd,
            amountLbp: credit.lbp,
            note: `${note ?? exchangeSummary}${conversionNote("payout")}`,
            userId: createdBy,
            transactionId: txnId,
          });
        }

        for (const leg of payoutLegs) {
          if (leg.method === "CUSTOMER_ACCOUNT") continue;
          const legAmount = Math.abs(leg.amount);
          const legDrawer = paymentMethodToDrawerName(leg.method);
          insertPaymentRow(this.db, {
            transactionId: txnId,
            method: leg.method,
            drawerName: legDrawer,
            currencyCode: leg.currencyCode,
            amount: -legAmount,
            note: note ?? `Paid to customer (exchange payout)`,
            createdBy,
            tenantId,
          });
          applyDrawerDelta(this.db, {
            drawerName: legDrawer,
            currencyCode: leg.currencyCode,
            delta: -legAmount,
            tenantId,
          });
        }
      } else if (deferred && isAccountCurrency(data.toCurrency)) {
        // LIRA-380: a basket line's USD/LBP payout is the basket's own
        // PAYOUT leg (SessionPaymentService) — nothing posts here.
      } else {
        // No structured legs (legacy/scripted callers, partner mode, exotic
        // target currencies): the single-lump fallback, unchanged.
        const toDelta = -Math.abs(data.amountOut);
        insertPaymentRow(this.db, {
          transactionId: txnId,
          method: "CASH",
          drawerName,
          currencyCode: data.toCurrency,
          amount: toDelta,
          note,
          createdBy,
          tenantId,
        });
        applyDrawerDelta(this.db, {
          drawerName,
          currencyCode: data.toCurrency,
          delta: toDelta,
          tenantId,
        });
      }

      // LIRA-334: the verified round-up — one books-only "Change rounding"
      // expense linked to this exchange (the payout legs above already took
      // the full handed amount). The generic refund/void cascade voids it.
      if (rounding.usd > 0 || rounding.lbp > 0) {
        bookPayoutRoundingExpense({
          parentSourceTable: "exchange_transactions",
          parentSourceId: id,
          parentLabel: `Exchange #${id}`,
          amount: { usd: rounding.usd, lbp: rounding.lbp },
          exchangeRate: rounding.rate,
          userId: createdBy,
          transactionTime: data.transaction_time,
          // LIRA-413 US3: the fee-view Discount → "Discount given".
          asDiscount: data.payout_adjustment === true,
        });
      }

      // LIRA-081 (PFT-R): the partner owes exactly what a walk-in customer
      // would have paid — amountIn, in fromCurrency (already guarded above to
      // be USD or LBP). Once the partner settles this FOR_EXCHANGE row, the
      // shop's net cash position (General −toCurrency at creation, +fromCurrency
      // at settlement) is byte-identical to a normal walk-in exchange, which is
      // what makes the stamped profitUsd real only after settlement (PFT-6
      // deferral — see notPartnerPending("exchange_transactions", ...) in
      // ProfitRepository).
      if (isForPartner) {
        getPartnerRepository().addLedgerEntry({
          partner_id: data.partnerId as number,
          transaction_type: "FOR_EXCHANGE",
          reference_table: "exchange_transactions",
          reference_id: id,
          amount: Math.abs(data.amountIn),
          currency: data.fromCurrency,
          direction: "DEBIT",
          user_id: createdBy,
          notes:
            note ??
            `Exchange ${data.amountIn} ${data.fromCurrency} → ${data.amountOut} ${data.toCurrency}`,
          created_at: data.transaction_time ?? undefined,
        });
      }

      // Re-read the row's profit_usd inside this SAME db.transaction, right
      // before returning, rather than trusting the in-memory `profitUsd`
      // variable — the robust choice: whatever is actually PERSISTED (the
      // lot-adjusted UPDATE above when `lotEffects.touched`, or the
      // client-inserted value verbatim when it didn't) is what every caller
      // should treat as "what this exchange booked". `profit_usd` is always
      // written by the INSERT above (never NULL), so the `?? profitUsd`
      // fallback only guards the type, it never masks a real gap.
      // Payout keep-change: kept cents are not in exchange_transactions
      // (margin only) but ARE in the unified row's profit_usd, and callers
      // (the session stamp, FEATURE_GUIDE §10/§11) must match the unified
      // row — so they are added back here.
      // LIRA-335 (FR-004..006) — last, after every leg, the rounding expense
      // sibling and the partner row: an exchange saved with a custom time before
      // a checkpoint resolves the open difference per drawer and currency (e.g.
      // the USD taken in against an Over) instead of moving the drawer twice.
      resolveBackTimedDrawerMovement(this.db, {
        transactionId: txnId,
        userId: createdBy,
      });

      const bookedProfitUsd =
        (this.findById(id)!.profit_usd ?? profitUsd) + kept.profitUsd;

      // EXCHANGE_LOT_SETTLEMENT.md Phase 3: the SERVER-computed realized
      // profit surfaces ONLY when a to-side consume actually happened —
      // `lotEffects.realizedProfitUsd` is `undefined` for a pure acquire
      // (BUY, nothing sold) or a non-lot-touched pair (USD<->LBP), and this
      // spreads to nothing in both cases (CreateExchangeResult's doc).
      return {
        id,
        bookedProfitUsd,
        ...(lotEffects.realizedProfitUsd !== undefined
          ? {
              realizedProfitUsd: lotEffects.realizedProfitUsd,
              lotCoveredQty: lotEffects.lotCoveredQty ?? 0,
              lotMarketQty: lotEffects.lotMarketQty ?? 0,
            }
          : {}),
      };
    })();
  }

  /**
   * LIRA-380 — a session-basket exchange takes and pays no money of its own
   * (the basket's pooled payment does), so every walk-in-only money field is
   * refused before any write. A hand-built cart line could otherwise post
   * its own legs on top of the basket's and move the drawer twice.
   */
  private _assertDeferredShape(data: CreateExchangeData): void {
    const offending: string[] = [];
    if ((data.payments ?? []).length > 0) offending.push("payments");
    if ((data.customerPayments ?? []).length > 0)
      offending.push("customerPayments");
    const numeric: Array<keyof CreateExchangeData> = [
      "customer_waived_amount",
      "kept_change_usd",
      "kept_change_lbp",
      "rounding_given_usd",
      "rounding_given_lbp",
      "added_change_usd",
      "added_change_lbp",
      "tender_exchange_rate",
      "customer_account_usd_rate",
      "payout_account_usd_rate",
    ];
    for (const key of numeric) {
      if (data[key] !== undefined && data[key] !== null) offending.push(key);
    }
    if (data.payout_adjustment !== undefined)
      offending.push("payout_adjustment");
    if (data.partnerMode || data.partnerId) offending.push("partnerMode");
    if (offending.length > 0) {
      throw new Error(
        `An exchange in a customer basket is paid with the basket's payment. (Exchange basket line: ${offending.join(", ")} not allowed)`,
      );
    }
  }

  /**
   * LIRA-321 — the "Customer pays" shapes the writer refuses before any row
   * is written (the schema refuses the same; this covers offline replay and
   * scripted callers): never on a partner exchange, every line in
   * `fromCurrency` (the section is locked to the currency handed over), and
   * no owing/forgiving unless that currency is USD or LBP.
   */
  private _assertCustomerPaysShape(
    data: CreateExchangeData,
    isForPartner: boolean,
  ): void {
    if (isForPartner) {
      throw new Error(
        "A partner exchange takes no money from a customer — remove the customer's payment lines. (Exchange: customerPayments with partnerMode FOR)",
      );
    }
    for (const line of data.customerPayments ?? []) {
      if (line.currencyCode !== data.fromCurrency) {
        throw new Error(
          `The customer pays in ${data.fromCurrency} only on this exchange. (Exchange: customer line currency ${line.currencyCode} ≠ ${data.fromCurrency})`,
        );
      }
    }
    // A discount (forgive) only when the customer pays in USD or LBP — the
    // cap is in those currencies. LIRA-369: account lines take any currency
    // (converted to USD at the typed rate, kept out of the lot).
    if (
      !exchangeCustomerCanForgive(data.fromCurrency) &&
      (data.customer_waived_amount ?? 0) > 0
    ) {
      throw new Error(
        `${exchangeForgiveBlockedMessage(data.fromCurrency)} (Exchange: discount with fromCurrency ${data.fromCurrency})`,
      );
    }
  }

  /**
   * LIRA-321 — this exchange's own fromCurrency→USD rate, in the direction
   * `bookCustomerLegs` expects: LBP per 1 USD for LBP, USD per 1 unit for
   * any other non-USD currency (EUR…). Derived from the exchange's own
   * amounts, so it cannot be read in the wrong orientation and needs no
   * `exchange_rates` row (a feed-only currency has none):
   *  - target USD (direct): amountOut / amountIn — exactly the trade's rate;
   *  - target LBP (via USD): the USD value of the payout at the LBP leg's
   *    own rate, amountOut / leg2Rate, per unit of amountIn;
   *  - any other pair (the sheet never offers it): leg-1 decoded through the
   *    currency's rate row, else NaN — refused below only if a debt or
   *    forgive actually needs it.
   * For LBP the value is informational: every line is LBP and the debt and
   * forgive cap are kept in LBP, so `bookCustomerLegs` never converts.
   */
  private _customerPaysUsdRate(data: CreateExchangeData): number {
    const from = data.fromCurrency;
    if (from === "USD" || from === "USDT") return 1;
    let rate = Number.NaN;
    if (from === "LBP") {
      rate =
        data.toCurrency === "USD" || data.toCurrency === "USDT"
          ? data.amountIn / data.amountOut
          : data.leg1Rate;
    } else if (data.toCurrency === "USD" || data.toCurrency === "USDT") {
      rate = data.amountOut / data.amountIn;
    } else if (data.toCurrency === "LBP" && (data.leg2Rate ?? 0) > 0) {
      rate = data.amountOut / (data.leg2Rate as number) / data.amountIn;
    } else {
      rate =
        this._usdPerUnitFromExecutedRate(data.leg1Rate, from) ?? Number.NaN;
    }
    const needsRate =
      from !== "LBP" &&
      ((data.customerPayments ?? []).some(
        (l) => l.method === "CUSTOMER_ACCOUNT",
      ) ||
        (data.customer_waived_amount ?? 0) > 0);
    if (needsRate && !(Number.isFinite(rate) && rate > 0)) {
      throw new Error(
        `The ${from} → USD rate of this exchange is missing, so the customer's balance can't be worked out. (Exchange: no usable ${from}/USD rate)`,
      );
    }
    return rate;
  }

  /**
   * Payout "keep the change" (owner decision 2026-10-06, D9 refined) —
   * returns the verified kept leftover plus its USD profit value.
   *
   * The exchange sheet is a PAYOUT (each line is cash the shop hands out), so
   * the lines are SHORT of amountOut by a small leftover kept as profit. The
   * CHECK is the shared `resolveKeptChange` (payer "payout", rule 14) — the
   * same one every other payout uses: partner refused, payout lines
   * required, drawer methods only, USD/LBP payout currency, kept in that
   * currency only, within `PAYOUT_KEEP_CHANGE_MAX` ($5 / 450,000 LBP, inclusive), the lines must be
   * short of what is owed, paid = owed − kept, and kept never more than the
   * real shortfall. It runs only when a kept amount is claimed — with none,
   * the split-payout reconcile in createTransaction is the whole check (as
   * before), so exotic-target and lump payouts are untouched.
   *
   * Exchange keeps its OWN booking model: exchange profit is USD-only (no
   * LBP profit column on exchange_transactions), so an LBP leftover is
   * valued here at the SAME rate the payout reconciles at (tender rate, else
   * the server sell rate) and stored as `kept_profit_usd`.
   */
  private _resolvePayoutKeptChange(
    data: CreateExchangeData,
    isForPartner: boolean,
    /** LIRA-336 — the verified added change, in toCurrency (default 0). */
    addedOut = 0,
  ): { usd: number; lbp: number; profitUsd: number } {
    const claimed = {
      usd: data.kept_change_usd ?? 0,
      lbp: data.kept_change_lbp ?? 0,
    };
    // `!== 0` (not `> 0`): a negative or NaN claim still reaches the shared
    // helper, which refuses it.
    if (claimed.usd === 0 && claimed.lbp === 0) {
      return { usd: 0, lbp: 0, profitUsd: 0 };
    }
    const sellRate = getUsdLbpSellRate(this.db);
    const kept = resolveKeptChange({
      payer: "payout",
      owed: Math.abs(data.amountOut) + addedOut,
      owedCurrency: data.toCurrency,
      payoutLegs: data.payments ?? [],
      claimedKept: claimed,
      isForPartner,
      exchangeRate: sellRate,
      ...(data.tender_exchange_rate !== undefined
        ? { tenderExchangeRate: data.tender_exchange_rate }
        : {}),
      context: "Exchange payout",
    });
    const rate = resolveStampedExchangeRate(
      sellRate,
      data.tender_exchange_rate,
    );
    const profitUsd = kept.keptUsd + kept.keptLbp / rate;
    return { usd: kept.keptUsd, lbp: kept.keptLbp, profitUsd };
  }

  /**
   * LIRA-334 — payout round-up: the verified amount the cashier handed out
   * ABOVE amountOut, plus the rate it is valued at. The shared
   * `resolveRoundingGiven` (rule 14) refuses it for a partner exchange,
   * together with kept change, without drawer payout legs, outside USD/LBP,
   * in the other currency or over the cap. Called only when a round-up is
   * claimed — with none, the split-payout reconcile is the whole check, so
   * lump and exotic-target payouts are untouched.
   */
  private _resolvePayoutRoundingGiven(
    data: CreateExchangeData,
    isForPartner: boolean,
    /** LIRA-336 — the verified added change, in toCurrency (default 0). */
    addedOut = 0,
  ): { usd: number; lbp: number; rate: number } {
    // No claim → nothing read, nothing checked (the path is as before).
    if (!hasRoundingGiven(data)) return { usd: 0, lbp: 0, rate: 0 };
    const sellRate = getUsdLbpSellRate(this.db);
    const rate = resolveStampedExchangeRate(
      sellRate,
      data.tender_exchange_rate,
    );
    const r = resolveRoundingGiven({
      owed: Math.abs(data.amountOut) + addedOut,
      owedCurrency: data.toCurrency,
      payoutLegs: data.payments ?? [],
      claimed: { usd: data.rounding_given_usd, lbp: data.rounding_given_lbp },
      claimedKept: { usd: data.kept_change_usd, lbp: data.kept_change_lbp },
      notAllowed: isForPartner,
      exchangeRate: sellRate,
      ...(data.tender_exchange_rate !== undefined
        ? { tenderExchangeRate: data.tender_exchange_rate }
        : {}),
      context: "Exchange payout",
    });
    return { usd: r.usd, lbp: r.lbp, rate };
  }

  /**
   * LIRA-336 — change the customer adds: the money in the customer's lines
   * above `amountIn` (in fromCurrency), converted to toCurrency at the
   * payout reconcile rate (tender, else the server sell rate) and checked
   * against the claim by the shared `resolveAddedChange` (rule 14). Refused
   * for a partner exchange, outside USD/LBP, and without payout legs (the
   * lump fallback pays out only amountOut). No claim → zero and nothing
   * measured, so the legacy `bookCustomerLegs` path (and its overpay
   * refusal) is untouched.
   */
  private _resolveAddedChange(
    data: CreateExchangeData,
    isForPartner: boolean,
  ): AddedChange {
    if (!hasAddedChange(data)) return { usd: 0, lbp: 0, measured: null };
    const usdOrLbp = (c: string) => c === "USD" || c === "LBP";
    const r = resolveAddedChange({
      legs: data.customerPayments ?? [],
      expected: { amount: data.amountIn, currency: data.fromCurrency },
      payoutCurrency: data.toCurrency,
      exchangeRate: getUsdLbpSellRate(this.db),
      tenderExchangeRate: data.tender_exchange_rate,
      clientId: data.clientId ?? null,
      waived: data.customer_waived_amount ?? 0,
      claimed: { usd: data.added_change_usd, lbp: data.added_change_lbp },
      allowLegFees: true,
      notAllowed:
        isForPartner ||
        !usdOrLbp(data.fromCurrency) ||
        !usdOrLbp(data.toCurrency),
      context: "Exchange",
    });
    if (!(data.payments ?? []).some((p) => Math.abs(p.amount) > 0)) {
      throw new Error(
        `${ADDED_CHANGE_NOT_ALLOWED_MESSAGE} (Exchange: change the customer adds needs the payout lines)`,
      );
    }
    return r;
  }

  // ---------------------------------------------------------------------------
  // EXCHANGE_LOT_SETTLEMENT.md Phase 3 — cost-basis lot engine hooks
  // ---------------------------------------------------------------------------

  /**
   * Per-leg cost-basis lot hook, called once per exchange right after its
   * `exchange_transactions` row exists (`id` keys `exchange_lots.source_id` /
   * `exchange_lot_settlements.settled_by_id`) and before the unified
   * `transactions` row is written, so the caller can stamp the SAME numbers
   * this returns onto BOTH rows (rule 14 — never compute the lot-adjusted
   * profit twice).
   *
   * Direction (EXCHANGE_LOT_SETTLEMENT.md "Direction semantics" — get this
   * right, it was inverted once already): `from_currency` exotic -> the shop
   * ACQUIRES it (opens a lot, qty = amountIn); `to_currency` exotic -> the
   * shop DISBURSES it (FIFO-consumes open lots, qty = amountOut). USD and
   * LBP (`isLotTrackedCurrency` false) are exempt and keep booking through
   * the untouched spread model on whichever leg they sit on — evaluated
   * INDEPENDENTLY per side, so a cross exchange can acquire on leg1 while
   * leg2 keeps its spread profit, consume on leg2 while leg1 keeps its
   * spread profit, or do both (exotic-to-exotic).
   *
   * Acquire always lands on `leg1` (leg1's `from` side IS `data.fromCurrency`
   * in both the direct and the cross shape — `calculateExchange` never
   * builds a leg1 any other way). Consume lands on `leg1` for a DIRECT
   * USD->exotic trade (the only leg there is) and on `leg2` for a CROSS
   * X->exotic trade (leg2 is always USD->toCurrency in the cross shape).
   *
   * Returns `touched: false` (every profit field left at its ORIGINAL
   * client-sent value, `realizedProfitUsd` left `undefined`) when NEITHER
   * side is exotic — the USD<->LBP path that must stay byte-identical.
   */
  private _applyExchangeLotEffects(
    id: number,
    data: CreateExchangeData,
    acquiredAt: string,
    /** LIRA-369 — what goes on / comes off the client's account, per side,
     *  in that side's currency. It never crosses the counter (Q1 = A), so
     *  it is left out of the lot quantities; a typed account rate other
     *  than the trade's own adds its gap to that leg's margin. */
    account: { accountIn: number; accountOut: number } = {
      accountIn: 0,
      accountOut: 0,
    },
  ): {
    touched: boolean;
    leg1ProfitUsd: number;
    leg2ProfitUsd: number | null;
    realizedProfitUsd?: number;
    lotCoveredQty?: number;
    lotMarketQty?: number;
  } {
    const lotRepo = getExchangeLotRepository();
    let leg1ProfitUsd = data.leg1ProfitUsd;
    let leg2ProfitUsd = data.leg2ProfitUsd ?? null;
    let realizedProfitUsd: number | undefined;
    let lotCoveredQty: number | undefined;
    let lotMarketQty: number | undefined;
    let touched = false;

    const isCross = data.viaCurrency != null;
    const acquireNeeded = isLotTrackedCurrency(data.fromCurrency);
    const consumeNeeded = isLotTrackedCurrency(data.toCurrency);

    if (!acquireNeeded && !consumeNeeded) {
      // USD<->LBP — neither side is exotic. Never even attempt a rate
      // lookup here; this is the byte-identical-to-today path.
      return { touched: false, leg1ProfitUsd, leg2ProfitUsd };
    }

    // Cross exchanges need ONE USD notional (the internal "leg1 -> USD ->
    // leg2" passthrough) shared by BOTH sides — computed once via
    // `_crossUsdNotional`'s anchor-priority rule, so acquire and consume
    // never independently re-derive two DIFFERENT numbers for what is
    // physically the SAME internal USD amount. `null` means neither side
    // has a configured `exchange_rates` row at all (a feed-only exotic
    // traded against another feed-only exotic, or a data-integrity gap) —
    // Q6's "never block" spirit applies here too: skip lot tracking for
    // THIS exchange entirely rather than crash or corrupt a guess, leaving
    // every profit field at its original client-sent value.
    let crossUsdNotional: number | null = null;
    if (isCross) {
      crossUsdNotional = this._crossUsdNotional(data);
      if (crossUsdNotional === null) {
        exchangeLogger.warn(
          {
            exchangeId: id,
            fromCurrency: data.fromCurrency,
            toCurrency: data.toCurrency,
          },
          `lot tracking skipped: no configured exchange_rates row for either ${data.fromCurrency} or ${data.toCurrency} — configure a rate to enable cost-basis tracking`,
        );
        return { touched: false, leg1ProfitUsd, leg2ProfitUsd };
      }
    }

    // --- Acquire: from_currency exotic -> shop buys it, opens a lot. ---
    if (acquireNeeded) {
      touched = true;
      // Direct exotic->USD: the whole trade IS this conversion, so
      // amount_out is already USD — dividing the two trusted amounts the
      // drawers already move by needs no exchange_rates lookup at all, and
      // no rounding drift is possible between the lot's cost and the actual
      // USD movement (they're the exact same division).
      // Cross (exotic->Y via USD): amount_out is in Y, not USD, so the lot's
      // cost is this leg's SHARE of the shared crossUsdNotional (U) per unit
      // acquired.
      const unitCostUsd = isCross
        ? (crossUsdNotional as number) / data.amountIn
        : data.amountOut / data.amountIn;

      const physicalIn = data.amountIn - account.accountIn;
      if (physicalIn > LOT_QTY_EPSILON) {
        lotRepo.createLot({
          currencyCode: data.fromCurrency,
          sourceType: "EXCHANGE_BUY",
          sourceTable: "exchange_transactions",
          sourceId: id,
          qty: physicalIn,
          unitCostUsd,
          acquiredAt,
        });
      }
      // Q8 — a buy earns nothing until it is sold; the spread profit the OLD
      // model would have stamped on this leg is replaced entirely. LIRA-369:
      // the account part is owed at the typed rate instead of bought, so its
      // gap to the trade's own value is margin.
      leg1ProfitUsd = accountRateGap(
        account.accountIn,
        unitCostUsd,
        data.customer_account_usd_rate,
        "customer",
      );
    }

    // --- Consume: to_currency exotic -> shop disburses it, settles FIFO. ---
    if (consumeNeeded) {
      touched = true;
      // Direct USD->exotic: amountIn (USD) / amountOut (exotic) IS the
      // executed USD-per-unit price — two already-trusted amounts, no rate
      // lookup needed.
      // Cross (X->exotic via USD): the proceeds are this leg's SHARE of the
      // same shared crossUsdNotional (U) per unit disbursed.
      const unitProceedsUsd = isCross
        ? (crossUsdNotional as number) / data.amountOut
        : data.amountIn / data.amountOut;

      const marketUnitCostUsd = this._marketUnitCostUsd(
        data.toCurrency,
        unitProceedsUsd,
      );

      const physicalOut = data.amountOut - account.accountOut;
      const consumeResult =
        physicalOut > LOT_QTY_EPSILON
          ? lotRepo.consumeFifo({
              currencyCode: data.toCurrency,
              qty: physicalOut,
              unitProceedsUsd,
              settledByTable: "exchange_transactions",
              settledById: id,
              marketUnitCostUsd,
            })
          : { realizedProfitUsd: 0, coveredQty: 0, marketQty: 0 };

      // LIRA-369: the part credited to the account is never sold — only its
      // gap between the trade's value and the typed rate is margin.
      realizedProfitUsd =
        consumeResult.realizedProfitUsd +
        accountRateGap(
          account.accountOut,
          unitProceedsUsd,
          data.payout_account_usd_rate,
          "payout",
        );
      lotCoveredQty = consumeResult.coveredQty;
      lotMarketQty = consumeResult.marketQty;

      // Q9 — realized profit lands on the SELL leg, dated by the sell (this
      // exact row), which is exactly this leg's own profit column: leg1 for
      // a direct USD->exotic trade, leg2 for a cross X->exotic trade.
      if (isCross) {
        leg2ProfitUsd = realizedProfitUsd;
      } else {
        leg1ProfitUsd = realizedProfitUsd;
      }
    }

    return {
      touched,
      leg1ProfitUsd,
      leg2ProfitUsd,
      realizedProfitUsd,
      lotCoveredQty,
      lotMarketQty,
    };
  }

  /**
   * The shared internal USD notional (U) for a CROSS exchange's "from ->
   * USD -> to" passthrough — computed ONCE and reused by both the acquire
   * and the consume side (`_applyExchangeLotEffects`), so they never
   * independently re-derive two different numbers for what is physically
   * the SAME internal USD amount.
   *
   * Anchor priority — LBP FIRST, never the exotic side first:
   * 1. `from_currency === 'LBP'`: U = amountIn's USD value at the executed
   *    `leg1Rate`, via LBP's own `exchange_rates` row (LBP has carried a
   *    seeded rate row since v59 — the one currency this can always trust).
   * 2. `to_currency === 'LBP'`: U = amountOut's USD value at the executed
   *    `leg2Rate`, same LBP-row trust.
   * 3. Exotic <-> exotic (neither side LBP): try the FROM side's own
   *    `exchange_rates` row first (matches the acquire leg's natural
   *    direction), then the TO side's; `null` only when NEITHER has one.
   *
   * LBP is preferred over the exotic side even when the exotic side's own
   * row happens to exist, because LBP's row is unconditionally reliable —
   * this is what lets a real everyday trade like LBP->GBP (customer pays
   * LBP for GBP) keep working when GBP is a feed-only currency
   * `ExchangeRepository.createTransaction`'s own `ensureCurrency` registers
   * into `currencies` (General's drawer visibility comes from the
   * `drawer_balances` row `applyDrawerDelta` writes, not from a
   * `currency_drawers` row — see item 9's comment above) but NEVER
   * `exchange_rates` (that table only holds currencies an operator manually
   * configured a buy/sell spread for) — the desktop form's main path,
   * `addDirectTransaction`, computes such a currency's leg rates from a live
   * feed, not this table.
   *
   * This method's null-vs-non-null ANSWER (not its math — this stays the
   * one place that resolves the actual USD amount) is mirrored by the pure
   * predicate `crossPairHasUsdAnchor` (`utils/lotMarketRate.ts`): "LBP on
   * either side anchors; else either side's rate row anchors". Adversarial
   * review (Exchange Lot Settlement, 2026-08): the preview
   * (`ExchangeLotService.previewSettlement`) has no exchange row to run this
   * exact method against, so it calls the shared predicate instead of
   * re-deriving its own copy of this availability rule — keeping submit's
   * "skip lot tracking" decision and the preview's "don't show a realized
   * figure the server will discard" decision permanently in sync (rule 14).
   */
  private _crossUsdNotional(data: CreateExchangeData): number | null {
    if (data.fromCurrency === "LBP") {
      const perUnit = this._usdPerUnitFromExecutedRate(data.leg1Rate, "LBP");
      return perUnit === null ? null : perUnit * data.amountIn;
    }
    if (data.toCurrency === "LBP") {
      const perUnit = this._usdPerUnitFromExecutedRate(
        data.leg2Rate as number,
        "LBP",
      );
      return perUnit === null ? null : perUnit * data.amountOut;
    }
    const fromPerUnit = this._usdPerUnitFromExecutedRate(
      data.leg1Rate,
      data.fromCurrency,
    );
    if (fromPerUnit !== null) return fromPerUnit * data.amountIn;
    const toPerUnit = this._usdPerUnitFromExecutedRate(
      data.leg2Rate as number,
      data.toCurrency,
    );
    if (toPerUnit !== null) return toPerUnit * data.amountOut;
    return null;
  }

  /**
   * USD value of exactly ONE unit of `currencyCode`, decoded from an ALREADY
   * EXECUTED leg rate — never re-derived from the live `exchange_rates` row
   * (EXCHANGE_LOT_SETTLEMENT.md's "Rate-editing note": a later rate edit or
   * operator override must not retroactively change a past exchange's cost
   * basis; `exchange_rates` keeps no history, an upsert overwrites).
   *
   * Mirrors `currencyConverter`'s own `convertToUSD`/`convertFromUSD`
   * is_stronger branch at amount = 1 (rule 14: one named fragment, not a
   * second orientation convention) — delegates the actual formula to the
   * shared `marketRateToUsdPerUnit` (`utils/lotMarketRate.ts`), the SAME
   * helper `_marketUnitCostUsd` below and `ExchangeLotService` (Phase 4a)
   * use — `is_stronger === 1` (LBP-like, rate = units-per-USD) divides;
   * `is_stronger === -1` (EUR-like, rate = USD-per-unit) is the rate itself.
   *
   * Returns `null` — never throws — when `currencyCode` has no configured
   * `exchange_rates` row (or the table itself doesn't exist on this
   * connection, same defensive `sqlite_master` check `_marketUnitCostUsd`
   * uses). A feed-only exotic (e.g. an open.er-api.com currency) is NEVER
   * given a row by `createTransaction`'s own `ensureCurrency` (which only
   * ever inserts into `currencies`), so "no row" is a
   * NORMAL, expected outcome for this method, not a data error — the
   * earlier claim that a cross leg's currency "MUST already exist" only
   * held for the server-recomputed path (`ExchangeService.addTransaction`);
   * the desktop form's main path (`addDirectTransaction`) computes a
   * feed-only currency's leg rates from the live feed, never this table.
   * The caller (`_crossUsdNotional`) treats `null` as "try the next
   * anchor" and, if nothing has a row, skips lot tracking for the whole
   * exchange rather than blocking the trade (Q6's spirit).
   */
  private _usdPerUnitFromExecutedRate(
    rate: number,
    currencyCode: string,
  ): number | null {
    if (!this._exchangeRatesTableExists()) return null;
    const rateRow = getRateRepository().findByCode(currencyCode);
    if (!rateRow) return null;
    return marketRateToUsdPerUnit(rate, rateRow.is_stronger);
  }

  /**
   * Q6 (oversell) basis for the uncovered slice of a FIFO consume: the
   * currency's CURRENT `market_rate`, USD-normalized the same way as
   * `_usdPerUnitFromExecutedRate`. Unlike that method this reads the LIVE
   * `exchange_rates` row on purpose — an uncovered slice has no lot to
   * freeze a historical cost from, so "today's market rate" (Q6's own
   * wording) IS the basis by design.
   *
   * Falls back to `unitProceedsUsd` (making the uncovered slice's profit
   * exactly 0) when the currency has no configured `exchange_rates` row at
   * all — a feed-only exotic with no manually-configured buy/sell spread.
   * Never throws: an oversell must never be blocked (Q6 — "never block").
   * Delegates the orientation formula to the shared `marketRateToUsdPerUnit`
   * (rule 14 — see `_usdPerUnitFromExecutedRate`'s doc for why this isn't a
   * second inline copy).
   *
   * Also falls back the same way when the `exchange_rates` TABLE itself is
   * absent (checked defensively, same `sqlite_master` pattern
   * `TransactionRepository._supplierLedgerHasSourceRefColumns` uses) — every
   * real DB has had this table since v59, long before this feature, but an
   * oversell's market-basis slice is called for EVERY under-covered consume,
   * including ones a caller reaches purely to test an unrelated guard on a
   * minimal hand-rolled schema. "Never block" applies here too: this repo
   * has no business hard-crashing a connection over a table it only reads
   * defensively.
   */
  private _marketUnitCostUsd(
    currencyCode: string,
    unitProceedsUsd: number,
  ): number {
    if (!this._exchangeRatesTableExists()) return unitProceedsUsd;
    const rateRow = getRateRepository().findByCode(currencyCode);
    if (!rateRow) return unitProceedsUsd;
    return marketRateToUsdPerUnit(rateRow.market_rate, rateRow.is_stronger);
  }

  /** See `_marketUnitCostUsd`'s doc for why this check exists. */
  private _exchangeRatesTableExists(): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'exchange_rates'`,
        )
        .get() !== undefined
    );
  }

  // ---------------------------------------------------------------------------
  // Query Operations
  // ---------------------------------------------------------------------------

  /**
   * Get recent exchange history (last N transactions; `null` = every row,
   * for the History window)
   */
  getHistory(limit: number | null = 50): ExchangeHistoryEntity[] {
    // LIRA-321 (T025): + the picked client's name (LEFT JOIN — most
    // exchanges have no client). Columns are qualified for the join.
    const cols = this.getColumns()
      .split(", ")
      .map((c) => `et.${c}`)
      .join(", ");
    const sql = `SELECT ${cols}, c.full_name AS client_full_name
         FROM exchange_transactions et
         LEFT JOIN clients c ON c.id = et.client_id AND c.tenant_id = et.tenant_id
         WHERE et.tenant_id = ?
         ORDER BY et.created_at DESC`;
    return (
      limit === null
        ? this.db.prepare(sql).all(getCurrentTenantId())
        : this.db.prepare(`${sql} LIMIT ?`).all(getCurrentTenantId(), limit)
    ) as ExchangeHistoryEntity[];
  }

  /**
   * Get today's exchange transactions
   */
  getTodayTransactions(): ExchangeTransactionEntity[] {
    return this.db
      .prepare(
        `SELECT ${this.getColumns()} FROM exchange_transactions
         WHERE ${isToday("created_at")}
           AND tenant_id = ?
         ORDER BY created_at DESC`,
      )
      .all(getCurrentTenantId()) as ExchangeTransactionEntity[];
  }

  /**
   * Get exchange statistics for today
   */
  getTodayStats(): { totalIn: number; totalOut: number; count: number } {
    const result = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(amount_in), 0)  AS total_in,
           COALESCE(SUM(amount_out), 0) AS total_out,
           COUNT(*)                      AS count
         FROM exchange_transactions
         WHERE ${isToday("created_at")}
           AND tenant_id = ?`,
      )
      .get(getCurrentTenantId()) as {
      total_in: number;
      total_out: number;
      count: number;
    };
    return {
      totalIn: result.total_in,
      totalOut: result.total_out,
      count: result.count,
    };
  }

  /**
   * Update non-financial metadata on an exchange transaction.
   * Only metadata fields are allowed — financial data is immutable.
   */
  updateMetadata(
    id: number,
    data: { client_name?: string; note?: string },
    editedBy: string,
  ): ExchangeTransactionEntity | null {
    const existing = this.findById(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: unknown[] = [];

    if (data.client_name !== undefined) {
      fields.push("client_name = ?");
      values.push(data.client_name);
    }
    if (data.note !== undefined) {
      fields.push("note = ?");
      values.push(data.note);
    }

    if (fields.length === 0) return existing;

    fields.push("edited_by = ?", "edited_at = CURRENT_TIMESTAMP");
    values.push(editedBy);
    values.push(id);
    const tenantId = getCurrentTenantId();

    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE exchange_transactions SET ${fields.join(", ")} WHERE id = ? AND tenant_id = ?`,
        )
        .run(...values, tenantId);

      // LIRA-366 (rule 31): an edited note is the typed note; keep its
      // copies (details.note, the Exchange Debt note) in step. The old typed
      // note is read from details.note — the column may hold the label.
      if (data.note !== undefined) {
        const txn = this.db
          .prepare(
            `SELECT id, json_extract(metadata_json, '$.details.note') AS typed
               FROM transactions
              WHERE source_table = 'exchange_transactions' AND source_id = ?
                AND type = 'EXCHANGE' AND reverses_id IS NULL AND tenant_id = ?`,
          )
          .get(id, tenantId) as
          | { id: number; typed: string | null }
          | undefined;
        if (txn) {
          syncTypedNote(this.db, {
            transactionId: txn.id,
            oldTyped: txn.typed,
            newTyped: data.note,
            tenantId,
          });
        }
      }
    })();

    return this.findById(id);
  }
}

// =============================================================================
// Singleton Instance
// =============================================================================

let exchangeRepositoryInstance: ExchangeRepository | null = null;

export function getExchangeRepository(): ExchangeRepository {
  if (!exchangeRepositoryInstance) {
    exchangeRepositoryInstance = new ExchangeRepository();
  }
  return exchangeRepositoryInstance;
}

/** Reset the singleton (for testing) */
export function resetExchangeRepository(): void {
  exchangeRepositoryInstance = null;
}
