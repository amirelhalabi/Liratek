/**
 * OMT App / Whish App transfers — the fee maths and the request body, shared
 * by the web form and the phone app (LIRA-289). Moved from
 * frontend/src/features/recharge/utils/omtWhishAppFees.ts unchanged; that
 * file now re-exports from here. Browser-safe: no Node built-ins (rule 29).
 */
import type { CreateFinancialServicePayload } from "../validators/financial.js";
import { walletReceiveAmounts, walletSendAmounts } from "./walletReceivePayout.js";

export interface OmtWhishAppFeeInputs {
  activeProvider: "OMT_APP" | "WHISH_APP";
  serviceType: "SEND" | "RECEIVE";
  currency: "USD" | "LBP";
  parsedAmount: number;
  /** Raw fee input state. "" means the field hasn't been touched — fall back
   *  to the auto-fee. Any other string (including "0") is an explicit user
   *  value and overrides the auto-fee, including to zero. */
  manualFee: string;
  /** Whether the entered amount already nets out the fee. Ignored for SEND
   *  (the form only offers it on a RECEIVE, but its state survives a switch
   *  to SEND — honouring it there sent `amount − fee` while charging
   *  `amount + fee`).
   *  The "Fee included in amount" checkbox only renders for Whish App, so
   *  OMT App RECEIVE always resolves this to its default `false` — the fee
   *  is always charged on top of the entered amount for OMT App today. */
  includingFees: boolean;
  /**
   * BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase D (owner decision Q7,
   * 2026-08-06): mode C — "customer pays separately". RECEIVE only, both
   * OMT App and Whish App. When true, the fee touches NEITHER the wallet
   * inflow nor the cash payout: the wallet receives the BARE entered
   * amount and the customer receives the FULL entered amount, and the fee
   * is instead collected via a separate `feePayments[]` leg set (a
   * counter-flow section in the PaymentSheet). Mutually exclusive with
   * `includingFees` (mode B, "deducted from payout") — callers must never
   * set both; when both are true this takes precedence for RECEIVE (mode C
   * wins) since the caller-side UI already prevents selecting more than one
   * mode at a time. Ignored for SEND. Default false/omitted — every
   * existing caller (modes A/B) computes byte-identical wallet/total
   * amounts to before this field existed.
   */
  feeCollectedSeparately?: boolean;
  /**
   * LIRA-269: the payment sheet's discount (already capped at the fee by the
   * sheet; capped again here). It comes off the shop's fee: SEND charges the
   * customer that much less (the sheet subtracts it from `totalAmount`
   * itself; `customerPays` is the result, from `walletSendAmounts`); RECEIVE
   * pays the customer that much MORE — `totalAmount` below already includes
   * it, because a payout sheet never subtracts a discount (MultiPaymentInput,
   * `payer="payout"`). Default 0.
   */
  discount?: number;
}

export interface OmtWhishAppFeeResult {
  autoFee: number;
  providerFee: number;
  /** True for RECEIVE on either app-wallet provider (OMT App or Whish App) —
   *  structurally both still split wallet-inflow vs. cash-payout the same way
   *  (LEFT_TO_DO.md "C4/C5 app-transfer fee split", decided 2026-07-04). D1
   *  (2026-09-23) narrows the FEE side only: OMT App RECEIVE's providerFee/
   *  shopProfit are now forced to 0 above, so wallet-inflow and cash-payout
   *  collapse to the same bare entered amount for it — this flag itself is
   *  unaffected and stays true for both providers on RECEIVE. */
  isAppWalletReceive: boolean;
  /** The amount sent to the API as `data.amount` — for an app-wallet RECEIVE
   *  this is the GROSS wallet inflow, not the cash the customer receives. */
  walletAmount: number;
  /** SEND: the sheet's target — amount + fee BEFORE the discount (the
   *  sheet takes the discount off itself; see `customerPays`).
   *  App-wallet RECEIVE (OMT App or Whish App): the cash payout the customer
   *  actually receives. */
  totalAmount: number;
  /** The shop keeps the ENTIRE fee as profit on BOTH directions (0 if no fee
   *  is set). Sent to the API as `commission`; for SEND the repository also
   *  derives the customer's cash-in / on-account total from it
   *  (amount + commission) — a 0 here silently dropped the fee from the
   *  drawer, debt, and profit records. */
  shopProfit: number;
  /** LIRA-269: what is booked as `commission` — the fee after the discount.
   *  RECEIVE: from `walletReceiveAmounts`, the helper the server pays out by. */
  commission: number;
  /** Mode C RECEIVE only: what the separately-paid fee legs must add up to
   *  (fee − discount). 0 otherwise. */
  feeToCollect: number;
  /** SEND only: what the customer pays after the discount — `amount +
   *  commission`, from `walletSendAmounts`, the helper the server checks
   *  `checkoutTotal` against. 0 for a RECEIVE. */
  customerPays: number;
}

/**
 * Fee/amount math shared by the OMT App / Whish App transfer form and its
 * session-cart path. Kept as a pure function so the app-wallet RECEIVE
 * contract (wallet inflow vs. cash payout, full-fee profit) can be unit
 * tested without rendering the form.
 */
export function calculateOmtWhishAppFees({
  activeProvider,
  serviceType,
  currency,
  parsedAmount,
  manualFee,
  includingFees,
  feeCollectedSeparately = false,
  discount = 0,
}: OmtWhishAppFeeInputs): OmtWhishAppFeeResult {
  // D1 (owner decision, 2026-09-23, supersedes the lira-101 "mirrors Whish
  // App" contract for this one combination): OMT App RECEIVE has no fee at
  // all, for now. SEND is unaffected on both providers, and Whish App
  // RECEIVE keeps its existing full-fee-as-profit model unchanged. Forced
  // here — the single place this math lives (rule 14) — rather than relying
  // on the form to simply not render the fee input, so a stale `manualFee`
  // left over from switching away from OMT App SEND (or from Whish App
  // RECEIVE) can never leak into the wallet/payout/profit figures.
  const omtAppReceiveHasNoFee =
    activeProvider === "OMT_APP" && serviceType === "RECEIVE";
  // Production testing 2026-10-07: Whish App SEND has no fee either — the
  // form never offers a fee input for it (the Fee Breakdown is hidden), but a
  // fee typed on Whish App RECEIVE survived the switch to SEND and was
  // charged to the customer and booked as commission. Forced here for the
  // same reason as OMT App RECEIVE above.
  const whishAppSendHasNoFee =
    activeProvider === "WHISH_APP" && serviceType === "SEND";
  // Whish App LBP RECEIVE has no fee either — the form hides the fee field
  // there, but a fee typed while the toggle was on USD survived the switch
  // to LBP and was charged and booked without the cashier seeing it.
  const whishAppLbpReceiveHasNoFee =
    activeProvider === "WHISH_APP" &&
    serviceType === "RECEIVE" &&
    currency === "LBP";
  const hasNoFee =
    omtAppReceiveHasNoFee || whishAppSendHasNoFee || whishAppLbpReceiveHasNoFee;

  const autoFee =
    !hasNoFee &&
    activeProvider === "WHISH_APP" &&
    serviceType === "RECEIVE" &&
    currency === "USD" &&
    parsedAmount > 0
      ? parsedAmount * 0.01
      : 0;
  const providerFee = hasNoFee
    ? 0
    : manualFee !== ""
      ? parseFloat(manualFee) || 0
      : autoFee;

  const isAppWalletReceive = serviceType === "RECEIVE"; // both OMT_APP and WHISH_APP reach this form

  // Mode C (RECEIVE only): the fee never touches the wallet inflow or the
  // cash payout — both collapse to the bare entered amount, exactly like the
  // "no fee" case, because the fee is realized entirely through the separate
  // feePayments counter-flow instead of the wallet-vs-payout spread modes
  // A/B use.
  const walletAmount =
    serviceType === "SEND"
      ? parsedAmount
      : feeCollectedSeparately
        ? parsedAmount
        : includingFees
          ? parsedAmount
          : parsedAmount + providerFee;

  // SEND and RECEIVE alike: the fee is charged to the customer on top of the
  // transfer and kept whole by the shop (LEFT_TO_DO.md 2026-07-04 decision).
  const shopProfit = providerFee;

  // RECEIVE (LIRA-269): payout, booked fee and fee-to-collect come from the
  // ONE helper the repository's wallet-RECEIVE branch pays out by, fed the
  // wallet inflow above (mode A: amount + fee; B: amount; C: amount). With
  // no discount this is exactly amount / amount − fee / amount as before.
  const receive =
    serviceType === "RECEIVE"
      ? walletReceiveAmounts({
          walletInflow: walletAmount,
          fee: providerFee,
          discount,
          feeCollectedSeparately,
        })
      : null;

  // SEND (LIRA-269 follow-up): the ONE helper the repository's wallet-SEND
  // branch checks `checkoutTotal` against. The sheet's target stays the
  // undiscounted amount + fee — it subtracts the discount itself.
  const send =
    serviceType === "SEND"
      ? walletSendAmounts({
          walletOutflow: walletAmount,
          fee: providerFee,
          discount,
        })
      : null;

  const totalAmount = receive
    ? receive.payout
    : walletAmount + providerFee;
  const commission = receive
    ? receive.commission
    : (send?.commission ?? 0);

  return {
    autoFee,
    providerFee,
    isAppWalletReceive,
    walletAmount,
    totalAmount,
    shopProfit,
    commission,
    feeToCollect: receive?.feeToCollect ?? 0,
    customerPays: send?.customerPays ?? 0,
  };
}


// ─── Shared payload builder (LIRA-289 R10, rule 22) ──────────────────────────

/** One payment leg as the schema takes it (camelCase, `direction` only on OUT). */
export interface WalletTransferLeg {
  method: string;
  currencyCode: string;
  amount: number;
  voucherCode?: string;
  direction?: "IN" | "OUT";
}

export interface WalletTransferPayloadInput {
  provider: "OMT_APP" | "WHISH_APP";
  serviceType: "SEND" | "RECEIVE";
  currency: "USD" | "LBP";
  /** The result of `calculateOmtWhishAppFees` for the same inputs. */
  fees: OmtWhishAppFeeResult;
  includingFees: boolean;
  client: { id?: number | null; name: string; phone: string };
  /** A single method code, or "MULTI" when several legs were taken. */
  paidByMethod: string;
  /** Payment legs (IN, plus any OUT change legs). Omit when none were entered. */
  payments?: WalletTransferLeg[];
  /** The rate the payment legs were converted at; sent whenever legs are sent. */
  tenderExchangeRate?: number;
  /** RECEIVE mode C: the customer's separate fee legs. Superseded by
   *  `customerPayments` (LIRA-321) — dropped when that is sent. Kept for
   *  callers that still send the old shape. */
  feePayments?: WalletTransferLeg[];
  /** LIRA-321 — RECEIVE only: what the customer hands over (the transfer
   *  line, plus the fee line when the fee is paid over the counter).
   *  Sent only when non-empty; never together with `feePayments`. */
  customerPayments?: CreateFinancialServicePayload["customerPayments"];
  /** LIRA-321 — the forgiven part of the customer's side ("Forgive"). */
  customerWaivedAmount?: CreateFinancialServicePayload["customer_waived_amount"];
  /** LIRA-321 — with `customerPayments`: the fee is one of the lines, so the
   *  server expects transfer + fee. Whish App only (the server refuses it on
   *  OMT App, D1). */
  feeCollectedSeparately?: boolean;
  /** RECEIVE only: how the shop pays the customer out. */
  cashoutMethod?: "CASH" | "CUSTOMER_ACCOUNT" | "OMT" | "WHISH" | "BINANCE";
  /** LIRA-329: the sheet's discount as typed (in `currency`), kept on the
   *  transaction's details. `fees` already has it folded in. */
  discount?: number;
  /** Kept change that joins the profit stamp, when it applies to this direction. */
  keptChange?: { usd: number; lbp: number };
  /** LIRA-334 — RECEIVE payout round-up (handed MORE than owed), in the
   *  payout currency. Sent only when non-zero; the server verifies it. */
  roundingGiven?: { usd: number; lbp: number } | null;
  /** LIRA-336 — RECEIVE: change the customer adds (their lines above what
   *  they owe, in `customerPayments`), in the payout currency. Sent only
   *  when non-zero and with the customer's lines; the server verifies it. */
  addedChange?: { usd: number; lbp: number } | null;
  transactionTime?: string;
  /** LIRA-366 — the cashier's optional note. Sent only when not blank. */
  typedNote?: string;
}

/**
 * LIRA-329 — who pays the provider fee on a wallet / crypto transfer, from
 * the fee mode the form already has (ONE derivation for the OMT App / Whish
 * App form and the Binance form, rule 14). `undefined` when there is no fee.
 *  - paid separately over the counter → SEPARATELY;
 *  - included in the amount → DEDUCTED;
 *  - otherwise on top, by the sender → SENDER.
 */
export function transferFeePaidBy(input: {
  fee: number;
  includingFees: boolean;
  feeCollectedSeparately?: boolean;
}): "SENDER" | "DEDUCTED" | "SEPARATELY" | undefined {
  if (!(input.fee > 0)) return undefined;
  if (input.feeCollectedSeparately) return "SEPARATELY";
  return input.includingFees ? "DEDUCTED" : "SENDER";
}

/**
 * The ONE body for an OMT App / Whish App transfer, used by the web form and
 * the phone app alike (rule 22: one payload shape per operation). Keys are
 * included exactly when the web form always included them, so the request
 * the server sees is unchanged.
 */
export function buildWalletTransferPayload(
  input: WalletTransferPayloadInput,
): CreateFinancialServicePayload {
  const { provider, serviceType, currency, fees } = input;
  const hasLegs = input.payments !== undefined;
  const customerPayments =
    serviceType === "RECEIVE" &&
    input.customerPayments &&
    input.customerPayments.length > 0
      ? input.customerPayments
      : undefined;
  const feePaidBy = transferFeePaidBy({
    fee: fees.providerFee,
    includingFees: serviceType === "RECEIVE" && input.includingFees,
    feeCollectedSeparately:
      serviceType === "RECEIVE" &&
      (input.feeCollectedSeparately === true ||
        (!customerPayments &&
          !!input.feePayments &&
          input.feePayments.length > 0)),
  });
  return {
    provider,
    serviceType,
    amount: fees.walletAmount,
    currency,
    // Fee after the discount — the figure the server pays out by (LIRA-269).
    commission: fees.commission,
    ...(provider === "OMT_APP" ? { omtFee: fees.providerFee } : {}),
    ...(provider === "WHISH_APP" ? { whishFee: fees.providerFee } : {}),
    clientId: input.client.id || undefined,
    clientName: input.client.name,
    referenceNumber: "",
    phoneNumber: input.client.phone,
    note: `${serviceType} transfer via ${provider === "OMT_APP" ? "OMT App" : "Whish App"}`,
    paidByMethod: input.paidByMethod,
    payments: input.payments,
    ...(serviceType === "RECEIVE" && input.cashoutMethod
      ? { cashoutMethod: input.cashoutMethod }
      : {}),
    includingFees: input.includingFees,
    ...(customerPayments
      ? {
          customerPayments,
          ...(input.feeCollectedSeparately
            ? { feeCollectedSeparately: true }
            : {}),
          ...(input.customerWaivedAmount && input.customerWaivedAmount > 0
            ? { customer_waived_amount: input.customerWaivedAmount }
            : {}),
        }
      : input.feePayments
        ? { feePayments: input.feePayments }
        : {}),
    // SEND only: the customer-owed total AFTER the discount, which the
    // repository reconciles the legs against.
    ...(serviceType === "SEND" && hasLegs
      ? {
          checkoutTotal:
            currency === "USD"
              ? { usd: fees.customerPays, lbp: 0 }
              : { usd: 0, lbp: fees.customerPays },
        }
      : {}),
    ...(hasLegs && input.tenderExchangeRate !== undefined
      ? { tender_exchange_rate: input.tenderExchangeRate }
      : {}),
    ...(input.keptChange && (input.keptChange.usd > 0 || input.keptChange.lbp > 0)
      ? {
          kept_change_usd: input.keptChange.usd,
          kept_change_lbp: input.keptChange.lbp,
        }
      : {}),
    ...(input.roundingGiven &&
    (input.roundingGiven.usd > 0 || input.roundingGiven.lbp > 0)
      ? {
          rounding_given_usd: input.roundingGiven.usd,
          rounding_given_lbp: input.roundingGiven.lbp,
        }
      : {}),
    ...(customerPayments &&
    input.addedChange &&
    (input.addedChange.usd > 0 || input.addedChange.lbp > 0)
      ? {
          added_change_usd: input.addedChange.usd,
          added_change_lbp: input.addedChange.lbp,
        }
      : {}),
    transaction_time: input.transactionTime,
    // LIRA-329: informational — who pays the fee and the discount as typed.
    ...(feePaidBy ? { feePaidBy } : {}),
    ...(input.discount && input.discount > 0
      ? { typedDiscount: { amount: input.discount, currency } }
      : {}),
    ...(input.typedNote?.trim() ? { typedNote: input.typedNote } : {}),
  };
}

/**
 * The payment method that IS an app wallet's own drawer: OMT on OMT App
 * (drawer OMT_App), WHISH on Whish App (drawer Whish_App). ONE definition
 * (rule 14) for every screen that pays out of the app wallet — a partner
 * send is always paid from it (owner rule 2026-12-12).
 */
export function appWalletOwnMethod(
  provider: "OMT_APP" | "WHISH_APP",
): "OMT" | "WHISH" {
  return provider === "WHISH_APP" ? "WHISH" : "OMT";
}
