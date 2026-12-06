import { useState, useEffect, memo } from "react";
import { Trans, useTranslation } from "react-i18next";
import { formatNumber } from "@liratek/ui/i18n/format";
import { User, Phone } from "lucide-react";
import {
  appEvents,
  useApi,
  ServiceTypeTabs,
  DecimalInput,
  hasNewClientInfo,
  Select,
  type PaymentLine,
  type LinesSectionState,
  type Money,
  PaymentNoteField,
} from "@liratek/ui";
import { adjustAmount } from "@liratek/ui/payment/adjust";
import { usePaymentPolicy } from "@liratek/ui/payment/PaymentPolicyProvider";
import { PaymentSheet } from "./PaymentSheet";
import { PROVIDER_BRANDS } from "@/shared/brand/providerBrands";
import { useSession } from "@/features/sessions/context/SessionContext";
import type { FinancialTransaction } from "../types";
import { HistoryModal } from "./HistoryModal";
import { useSellRate } from "@/hooks/useSellRate";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import logger from "@/utils/logger";
import { getApiErrorMessage } from "@/shared/utils/apiErrorMessage";
import { useIdempotencyKeyWithReset } from "@/shared/hooks/useIdempotencyKey";
import { useSaveAsClient } from "@/shared/hooks/useSaveAsClient";
import { SaveAsClientCheckbox } from "@/shared/components/SaveAsClientCheckbox";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import { ClientAutocompleteInput } from "@/shared/components/ClientAutocompleteInput";
import {
  ForPartnerToggle,
  ForPartnerNotice,
} from "@/features/partners/components/ForPartnerToggle";
import { useForPartnerOffInSession } from "@/features/partners/hooks/useForPartnerOffInSession";
import { ensureRechargeClient } from "../utils/ensureClient";
import { paymentSheetClientProps } from "../utils/paymentSheetClient";
import { calculateOmtWhishAppFees } from "../utils/omtWhishAppFees";
import {
  buildWalletTransferPayload,
  SHORTFALL_MAX,
  transferFeePaidBy,
} from "@liratek/core";
import { toCamelLegs, lumpMethodOf } from "@/utils/paymentUtils";
import { WalletExchangePanel } from "./WalletExchangePanel";

type ServiceType = "SEND" | "RECEIVE";
type TabId = "SEND" | "RECEIVE" | "EXCHANGE";
type ProviderKey = "OMT_APP" | "WHISH_APP";

interface OmtWhishAppTransferFormProps {
  activeProvider: ProviderKey;
  transactions: FinancialTransaction[];
  loadFinancialData: () => void;
  formatAmount: (val: number, currency: string) => string;
  customerName?: string | undefined;
  customerPhone?: string | undefined;
  showHistory?: boolean;
  onCloseHistory?: () => void;
  /** This provider's own wallet balance (OMT_App/Whish_App drawer), if
   *  already loaded by the parent — powers the Exchange tab's "available"
   *  display. Omitted while still loading. */
  walletBalance?: { usd: number; lbp: number } | undefined;
  /** Refresh drawer balances — called after a successful wallet exchange so
   *  the "available" display updates immediately (mirrors TelecomForm's
   *  onRefreshBalances). */
  onRefreshBalances?: () => void;
}

function OmtWhishAppTransferFormInner({
  activeProvider,
  transactions,
  loadFinancialData,
  formatAmount,
  customerName,
  customerPhone,
  showHistory: showHistoryProp,
  onCloseHistory,
  walletBalance,
  onRefreshBalances,
}: OmtWhishAppTransferFormProps) {
  const { t } = useTranslation("rechargeFinancial");
  const api = useApi();
  // LIRA-401 — one key per transfer on this always-visible form, renewed
  // after a success (the For Partner submit uses it with a `-p` suffix).
  const { key: idempotencyKey, reset: resetIdempotencyKey } =
    useIdempotencyKeyWithReset(true);
  // Input focus and radios take the active wallet's brand colour.
  const brand = PROVIDER_BRANDS[activeProvider === "OMT_APP" ? "OMT" : "WHISH"];
  const {
    activeSession,
    linkTransaction,
    addToCart: addToSessionCart,
  } = useSession();
  const { methods: allPaymentMethods, drawerAffectingMethods } =
    usePaymentMethods();
  const [serviceType, setServiceType] = useState<ServiceType>("SEND");
  // Exchange is a separate MODE, not a third ServiceType — the entire
  // SEND/RECEIVE render tree below assumes a customer-facing transfer and
  // stays completely untouched; Exchange gets its own small early-return.
  const [activeTab, setActiveTab] = useState<TabId>("SEND");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"USD" | "LBP">("USD");
  const [senderName, setSenderName] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [receiverName, setReceiverName] = useState("");
  const [receiverPhone, setReceiverPhone] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showPaymentSheet, setShowPaymentSheet] = useState(false);
  const showHistory = showHistoryProp ?? false;
  const { sellRate, buyRate } = useSellRate();
  // SEND is Money IN (customer pays us) → sell rate. RECEIVE is Money OUT
  // (we pay the customer's cashout) → buy rate; paying out at the sell rate
  // would hand the customer our exchange margin on cross-currency legs.
  const exchangeRate = serviceType === "RECEIVE" ? buyRate : sellRate;
  const [paymentLines, setPaymentLines] = useState<any[]>([]);
  const [returnLegs, setReturnLegs] = useState<any[]>([]);
  // T3 keep-change: kept change → financial-service profit stamp.
  // `payout` records which mode reported it (RECEIVE = payout): the payment
  // form does not re-report when SEND ↔ RECEIVE flips, so a SEND's kept
  // change must never ride a later RECEIVE (or vice versa).
  const [keptChange, setKeptChange] = useState<{
    usd: number;
    lbp: number;
    payout: boolean;
  } | null>(null);
  // Payment-Legs Integrity plan (false-reject fix): the rate the
  // PaymentSheet is ACTUALLY using — the `exchangeRate` default above, or
  // the operator's own edit of the sheet's header rate field. Sent as
  // tender_exchange_rate instead of re-sending the static value, which is
  // wrong the moment the operator edits the field.
  const [effectiveRate, setEffectiveRate] = useState<number | undefined>();
  const isSplitPayment = paymentLines.length > 1;
  // Forward structured legs whenever ANY payment line exists (S1 — never gate
  // on split): a single-line payment still carries the tender's amount +
  // currency, which the backend needs — gating on isSplitPayment alone
  // silently dropped that leg for the common single-payment case, and the
  // backend's fallback then assumed tender currency == service currency (the
  // owner-reported Whish App LBP-as-USD bug). Also forwards whenever the
  // customer got change back (a return/OUT leg).
  //
  // A RECEIVE is a payout (owner decisions 2026-10-07): it never carries a
  // change (OUT) leg — not even one left in state by an earlier SEND on this
  // form. A small shortfall is kept change instead (`keptChange`).
  const changeLegs = serviceType === "RECEIVE" ? [] : returnLegs;
  const useStructuredPayments =
    paymentLines.length > 0 || changeLegs.length > 0;
  // LIRA-391: the payout's / payment's single method, derived from ALL the
  // current lines — undefined for a split of different methods. It used to
  // be state set only while the sheet had ONE line, so a seeded Customer
  // Account line followed by a Cash line still sent
  // `cashoutMethod: "CUSTOMER_ACCOUNT"` and the whole payout went to the
  // account.
  const lumpMethod = lumpMethodOf(paymentLines);
  const paidByMethod = lumpMethod ?? "CASH";
  // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase D: the RECEIVE fee-on-top
  // "who pays the fee" choice — replaces the old bare `includingFees`
  // checkbox with a three-way pick (owner decision Q7, 2026-08-06):
  //  - SENDER (default, unchecked today): the fee is added ON TOP of the
  //    wallet inflow — mode A, unchanged.
  //  - DEDUCTED: the fee nets OUT of the payout — mode B, unchanged, and
  //    still WHISH_APP-only (the checkbox never rendered for OMT App).
  //  - SEPARATE (NEW): the customer pays the fee back over the counter via
  //    a dedicated feePayments leg set — mode C, both app wallets.
  // `includingFees`/`feeCollectedSeparately` below are DERIVED, not stored,
  // so every existing read site (calculateOmtWhishAppFees, the submit
  // payload, the repository's `includingFees !== true` feePayments gate)
  // keeps working unchanged.
  const [feeMode, setFeeMode] = useState<"SENDER" | "DEDUCTED" | "SEPARATE">(
    "SENDER",
  );
  const includingFees = feeMode === "DEDUCTED";
  const feeCollectedSeparately = feeMode === "SEPARATE";
  // LIRA-321: the "Customer pays" lines on a RECEIVE — what the customer
  // hands over (the transfer, plus the fee when paid separately). Entirely
  // independent of `paymentLines` (the shop's payout) — never merged into it.
  const [customerLines, setCustomerLines] = useState<PaymentLine[]>([]);
  // Bug 6 (BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §2): how the shop pays the
  // customer out on a RECEIVE. LIRA-391: derived from the lines — the kind
  // of payout for the gates below (a mixed split reads as cash, as the
  // server reads it), sent as `cashoutMethod` only when every line shares
  // one method.
  const cashoutMethod = lumpMethod ?? "CASH";
  const [manualFee, setManualFee] = useState("");
  const [discount, setDiscount] = useState(0);
  // LIRA-319 — the sheet's "+ Extra" (in the transfer currency) on a walk-in
  // SEND. Sent as its own field; the fee, the commission and
  // `checkoutTotal` stay as without it.
  const [extraCharge, setExtraCharge] = useState(0);
  const [transactionTime, setTransactionTime] = useState<string | undefined>();
  // LIRA-366: the cashier's optional note, sent as `typedNote` in every mode.
  const [typedNote, setTypedNote] = useState("");
  const [clientId, setClientId] = useState<number | null>(null);
  const [paymentInputKey, setPaymentInputKey] = useState(0);
  const [initialPaymentMethod, setInitialPaymentMethod] = useState("CASH");

  // PFT-3b: "for partner" transfer — no walk-in customer, no counter cash.
  // SEND fronts the disbursement via an OUT payment leg (the partner owes
  // exactly what the shop paid out); RECEIVE takes no payment leg at all
  // (the backend credits the app drawer and books the partner CREDIT). This
  // bypasses handleSubmit/PaymentSheet entirely — mirrors TelecomForm's
  // handleForPartnerSubmit (PFT-3a).
  const [forPartner, setForPartner] = useState(false);
  const [selectedPartnerId, setSelectedPartnerId] = useState<number | null>(
    null,
  );
  // Owner rule 2026-10-16: a customer session never has partner sales —
  // For Partner is hidden in a session and turned off if it was on.
  useForPartnerOffInSession(!!activeSession, forPartner, () => {
    setForPartner(false);
    setSelectedPartnerId(null);
  });
  const [isSubmittingPartner, setIsSubmittingPartner] = useState(false);
  const [partnerPayFromMethod, setPartnerPayFromMethod] = useState("CASH");

  // Phase D gating: mode C ("Customer pays separately") has no walk-in fee
  // to collect for a partner transfer (no counter cash at all — PFT-3b) and
  // is never wired for the session basket (the pooled basket doesn't collect
  // fee legs, §2 bug 1's territory). Defensively fall back to mode A the
  // instant either condition becomes true while mode C was selected, so a
  // stale selection can never reach the submit payload. Mode B is
  // WHISH_APP-only — same defensive reset if the provider ever changes
  // under an already-mounted instance.
  useEffect(() => {
    if ((forPartner || !!activeSession) && feeMode === "SEPARATE") {
      setFeeMode("SENDER");
    }
  }, [forPartner, activeSession, feeMode]);

  useEffect(() => {
    if (activeProvider !== "WHISH_APP" && feeMode === "DEDUCTED") {
      setFeeMode("SENDER");
    }
  }, [activeProvider, feeMode]);

  // Auto-promote CUSTOMER_ACCOUNT when name+phone are present for a new client
  const activeClientName = serviceType === "SEND" ? senderName : receiverName;
  const activeClientPhone =
    serviceType === "SEND" ? senderPhone : receiverPhone;
  useEffect(() => {
    const newClientReady = hasNewClientInfo({
      clientId,
      name: activeClientName,
      phone: activeClientPhone,
    });
    if (newClientReady && initialPaymentMethod !== "CUSTOMER_ACCOUNT") {
      setInitialPaymentMethod("CUSTOMER_ACCOUNT");
      setPaymentInputKey((k) => k + 1);
    }
  }, [clientId, activeClientName, activeClientPhone, initialPaymentMethod]);

  // Save-as-client: use sender for SEND, receiver for RECEIVE
  const saveClientName = serviceType === "SEND" ? senderName : receiverName;
  const saveClientPhone = serviceType === "SEND" ? senderPhone : receiverPhone;
  const {
    saveAsClient,
    setSaveAsClient,
    showCheckbox: showSaveAsClient,
    trySaveAsClient,
    resetSaveAsClient,
  } = useSaveAsClient(saveClientName, saveClientPhone);

  // Autofill sender/receiver from customer session based on service type
  useEffect(() => {
    if (serviceType === "SEND") {
      setSenderName(customerName || "");
      setSenderPhone(customerPhone || "");
      // A2: the receiver fields are hidden in SEND — clear stale values
      setReceiverName("");
      setReceiverPhone("");
    } else {
      setReceiverName(customerName || "");
      setReceiverPhone(customerPhone || "");
      setSenderName("");
      setSenderPhone("");
    }
  }, [serviceType, customerName, customerPhone]);

  // Fee/amount math — see calculateOmtWhishAppFees for the full contract.
  // App-wallet RECEIVE (OMT App or Whish App): customer sends money INTO the
  // shop's wallet, shop pays CASH OUT — walletAmount (the wallet inflow, sent
  // to the API as `data.amount`) and totalAmount (the cash payout) diverge;
  // the shop keeps the entire fee as profit (LEFT_TO_DO.md 2026-07-04).
  const parsedAmount = parseFloat(amount || "0");
  // LIRA-365 US2 (owner 2026-11-01): one Discount per screen, in the box
  // where the customer pays. On a walk-in cash-out (RECEIVE, no session, not
  // For Partner) that is the "Customer pays" box, so the fee Discount is not
  // offered and counts as 0. Inside a session it counts as 0 too (LIRA-269).
  const { allowDiscount } = usePaymentPolicy();
  const walkInCashOut =
    serviceType === "RECEIVE" && !activeSession && !forPartner;
  const feeDiscountOffered =
    !walkInCashOut && !(serviceType === "RECEIVE" && !!activeSession);
  const feeDiscount = activeSession || walkInCashOut ? 0 : discount;
  const {
    autoFee,
    providerFee,
    isAppWalletReceive,
    walletAmount,
    totalAmount,
    shopProfit,
    commission,
    feeToCollect,
    customerPays,
  } = calculateOmtWhishAppFees({
    activeProvider,
    serviceType,
    currency,
    parsedAmount,
    manualFee,
    includingFees,
    feeCollectedSeparately,
    // LIRA-269: no discount inside a session — the basket books none (the
    // cart item carries no payment fields), so the sheet offers none either.
    // LIRA-365: none on a walk-in cash-out either — its Discount lives in
    // the "Customer pays" box there.
    discount: feeDiscount,
  });

  // LIRA-321 (US3): on every RECEIVE the customer's side is its own
  // "Customer pays" section — the transfer line (this app's own wallet) plus,
  // on Whish App with the fee paid over the counter, a Cash fee line. Not for
  // a partner transfer (no walk-in customer) or inside a session (the basket
  // checkout collects the payment); the server refuses both.
  const showCustomerSection = walkInCashOut && walletAmount > 0;
  // The fee is one of the customer's lines only on Whish App (OMT App RECEIVE
  // takes no fee, D1 — the server refuses the flag there).
  const feeLineSeparate =
    showCustomerSection &&
    activeProvider === "WHISH_APP" &&
    feeCollectedSeparately &&
    providerFee > 0;
  // The provider's own wallet: method WHISH on Whish App, OMT on OMT App.
  const ownWalletMethod = activeProvider === "WHISH_APP" ? "WHISH" : "OMT";
  const customerSeedLines = [
    { method: ownWalletMethod, currencyCode: currency, amount: walletAmount },
    ...(feeLineSeparate && feeToCollect > 0
      ? [{ method: "CASH", currencyCode: currency, amount: feeToCollect }]
      : []),
  ];
  // What the server checks the lines against: transfer + fee (after the
  // discount) when the fee is paid separately, else the transfer.
  const customerTotal = walletAmount + (feeLineSeparate ? feeToCollect : 0);
  // The section's balance; Confirm waits while it is over, short, or owes to
  // an account with no client.
  const [customerSectionState, setCustomerSectionState] =
    useState<LinesSectionState | null>(null);
  const customerSectionBlocksSubmit =
    showCustomerSection &&
    customerSectionState !== null &&
    (customerSectionState.overpaid ||
      customerSectionState.needsClient ||
      !customerSectionState.balanced);
  const sentCustomerLines = showCustomerSection
    ? customerLines.filter((l) => l.amount > 0)
    : [];

  // LIRA-319 — never on a RECEIVE (a payout), inside a session (the
  // session checkout takes it) or for a partner (no customer pays).
  const extraOffered = serviceType === "SEND" && !activeSession && !forPartner;
  // LIRA-334 — payout round-up (a little MORE handed out than owed, booked as
  // change rounding): a walk-in CASH RECEIVE payout only — never in a
  // session (the basket pays out), never For Partner, never paid into the
  // customer's account or a wallet (the server refuses those). Gates both
  // the sheet's `onRoundUpChange` and the payload (rule 14).
  const roundUpApplies =
    serviceType === "RECEIVE" &&
    !activeSession &&
    !forPartner &&
    cashoutMethod === "CASH";
  // `payout` is the same stale guard as `keptChange`.
  const [roundUp, setRoundUp] = useState<{
    usd: number;
    lbp: number;
    payout: boolean;
  } | null>(null);
  // LIRA-336 — change the customer adds on the payout (a second customer
  // line above what they owe), on the "Customer pays" section: a walk-in
  // RECEIVE outside a session, not For Partner, paid out in cash or by
  // wallet (FR-014) — never into the customer's account (FR-009). Its own
  // gate: the round-up above stays cash-only. Reported in the payout
  // currency; `payout` is the stale guard.
  const addedChangeApplies =
    serviceType === "RECEIVE" &&
    !activeSession &&
    !forPartner &&
    cashoutMethod !== "CUSTOMER_ACCOUNT" &&
    showCustomerSection;
  const [addedChange, setAddedChange] = useState<{
    usd: number;
    lbp: number;
    payout: boolean;
  } | null>(null);
  const sendExtra = extraOffered ? extraCharge : 0;

  const handleSubmit = async () => {
    const finalSenderName = senderName.trim();
    const finalSenderPhone = senderPhone.trim();
    const finalReceiverName = receiverName.trim();
    const finalReceiverPhone = receiverPhone.trim();

    const clientResult = await ensureRechargeClient({
      clientId,
      inSession: !!activeSession,
      name: activeClientName,
      phone: activeClientPhone,
      // An OUT CUSTOMER_ACCOUNT (change to account) leg needs a client too,
      // and so does a "Customer pays" account line (LIRA-321).
      paymentLines: [...paymentLines, ...changeLegs, ...sentCustomerLines],
    });
    if (!clientResult.ok) {
      alert(clientResult.error);
      return;
    }
    const resolvedClientId = clientResult.id;
    if (resolvedClientId && resolvedClientId !== clientId) {
      setClientId(resolvedClientId);
    }

    // Save as client if checkbox is checked (only relevant when no auto-creation happened)
    if (!resolvedClientId) {
      await trySaveAsClient();
    }

    // If session is active, add to cart instead of submitting
    if (activeSession) {
      const providerLabel =
        activeProvider === "OMT_APP" ? "OMT App" : "Whish App";
      const clientLabel =
        serviceType === "SEND" ? finalSenderName : finalReceiverName;
      const amtLabel =
        currency === "LBP"
          ? `${formatNumber(parseFloat(amount))} LBP`
          : `$${parseFloat(amount).toFixed(2)}`;
      const label = `${providerLabel} ${serviceType} - ${clientLabel} - ${amtLabel}`; // i18n-exempt: stored session-cart label (data)

      // Session mode: the basket owns the payment, so the cart item carries NO
      // payment fields (paidByMethod / payments / discount). The Session Checkout
      // modal collects payment once for the whole basket.
      addToSessionCart({
        module: activeProvider === "OMT_APP" ? "omt_app" : "whish_app",
        label,
        amount: serviceType === "SEND" ? totalAmount : -totalAmount,
        currency,
        ipcChannel: "financial:create",
        formData: {
          provider: activeProvider,
          serviceType,
          amount: walletAmount,
          currency,
          commission: shopProfit,
          ...(activeProvider === "OMT_APP" ? { omtFee: providerFee } : {}),
          ...(activeProvider === "WHISH_APP" ? { whishFee: providerFee } : {}),
          clientId: resolvedClientId || undefined,
          clientName: clientLabel,
          referenceNumber: "",
          phoneNumber:
            serviceType === "SEND" ? finalSenderPhone : finalReceiverPhone,
          note: `${serviceType} transfer via ${providerLabel}`,
          ...(typedNote.trim() ? { typedNote } : {}),
          includingFees,
          // LIRA-329: who pays the fee — the SAME derivation the walk-in
          // payload uses (core `transferFeePaidBy`, rule 14).
          ...(() => {
            const feePaidBy = transferFeePaidBy({
              fee: providerFee,
              includingFees: serviceType === "RECEIVE" && includingFees,
              feeCollectedSeparately:
                serviceType === "RECEIVE" && feeCollectedSeparately,
            });
            return feePaidBy ? { feePaidBy } : {};
          })(),
          // Bug #4: the "Set custom time" picked on the form — the same key
          // the walk-in builder sends (buildWalletTransferPayload).
          ...(transactionTime !== undefined
            ? { transaction_time: transactionTime }
            : {}),
        },
      });

      setAmount("");
      setTypedNote("");
      setSenderName("");
      setSenderPhone("");
      setReceiverName("");
      setReceiverPhone("");
      setClientId(null);
      setPaymentLines([]);
      setReturnLegs([]);
      setKeptChange(null);
      setRoundUp(null);
      setAddedChange(null);
      setManualFee("");
      setFeeMode("SENDER");
      setCustomerLines([]);
      setCustomerSectionState(null);
      // LIRA-248: same reset as the non-session completion path below — a
      // session basket add is also "a completed transaction" for this form.
      setEffectiveRate(undefined);
      resetSaveAsClient();
      return;
    }

    setIsSubmitting(true);

    try {
      const paymentMethod = isSplitPayment ? "MULTI" : paidByMethod;

      // LIRA-289 (rule 22): the body is built by the ONE shared builder the
      // phone app uses too. Each condition below is what this form used to
      // inline; the builder keeps the keys and values the server saw before.
      const result = await api.addOMTTransaction(
        {
          ...buildWalletTransferPayload({
            provider: activeProvider,
            serviceType,
            currency,
            fees: {
              autoFee,
              providerFee,
              isAppWalletReceive,
              walletAmount,
              totalAmount,
              shopProfit,
              // Fee after the discount — the figure the server pays out by.
              commission,
              feeToCollect,
              customerPays,
            },
            includingFees,
            // LIRA-329: the sheet's discount as typed (none in a session or
            // on a walk-in cash-out — LIRA-365).
            discount: feeDiscount,
            typedNote,
            client: {
              id: resolvedClientId,
              name:
                serviceType === "SEND" ? finalSenderName : finalReceiverName,
              phone:
                serviceType === "SEND" ? finalSenderPhone : finalReceiverPhone,
            },
            paidByMethod: paymentMethod,
            ...(useStructuredPayments
              ? {
                  payments: toCamelLegs(paymentLines, changeLegs),
                  // The rate the PaymentSheet ACTUALLY converted tender at
                  // (lira-095), so the repository reconciles at the till's rate.
                  ...((effectiveRate ?? exchangeRate) !== undefined
                    ? { tenderExchangeRate: effectiveRate ?? exchangeRate }
                    : {}),
                }
              : {}),
            // RECEIVE only: how the shop pays the customer out (Bug 6) —
            // only when every payout line shares one method (LIRA-391).
            ...(serviceType === "RECEIVE" && lumpMethod
              ? {
                  cashoutMethod: lumpMethod as
                    | "CASH"
                    | "CUSTOMER_ACCOUNT"
                    | "OMT"
                    | "WHISH"
                    | "BINANCE",
                }
              : {}),
            // LIRA-321: the customer's side as `customerPayments` (never
            // `feePayments`), with the fee mode stated and any forgiven part.
            ...(sentCustomerLines.length > 0
              ? {
                  customerPayments: sentCustomerLines.map((l) => ({
                    method: l.method,
                    currencyCode: l.currencyCode,
                    amount: l.amount,
                  })),
                  feeCollectedSeparately: feeLineSeparate,
                  customerWaivedAmount: customerSectionState?.forgiven ?? 0,
                }
              : {}),
            // T3 keep-change: only when it belongs to this direction.
            ...(keptChange && keptChange.payout === (serviceType === "RECEIVE")
              ? { keptChange: { usd: keptChange.usd, lbp: keptChange.lbp } }
              : {}),
            // LIRA-334: the payout round-up (see `roundUpApplies`).
            ...(roundUpApplies && roundUp && roundUp.payout
              ? { roundingGiven: { usd: roundUp.usd, lbp: roundUp.lbp } }
              : {}),
            // LIRA-336: the change the customer added (the builder sends it
            // only with the customer's lines).
            ...(addedChangeApplies && addedChange && addedChange.payout
              ? { addedChange: { usd: addedChange.usd, lbp: addedChange.lbp } }
              : {}),
            ...(transactionTime !== undefined ? { transactionTime } : {}),
          }),
          // LIRA-319: the extra rides its own field (walk-in SEND only).
          ...(sendExtra > 0
            ? currency === "LBP"
              ? { extra_lbp: sendExtra }
              : { extra_usd: sendExtra }
            : {}),
        },
        { idempotencyKey },
      );

      if (result.success) {
        resetIdempotencyKey();
        // Link to active customer session
        if (activeSession && result.id) {
          try {
            await linkTransaction({
              transactionType: "financial_service",
              transactionId: result.id,
              amountUsd: currency === "USD" ? totalAmount : 0,
              amountLbp: currency === "LBP" ? totalAmount : 0,
              profitUsd: currency === "USD" ? commission : 0,
              profitLbp: currency === "LBP" ? commission : 0,
            });
          } catch (err) {
            logger.error("Failed to link app transfer to session:", err);
          }
        }

        appEvents.emit(
          "notification:show",
          t("transfer.completed", {
            provider: activeProvider === "OMT_APP" ? "OMT App" : "Whish App",
          }),
          "success",
        );
        setAmount("");
        setTypedNote("");
        setSenderName("");
        setSenderPhone("");
        setReceiverName("");
        setReceiverPhone("");
        setClientId(null);
        setPaymentLines([]);
        setReturnLegs([]);
        setKeptChange(null);
        setRoundUp(null);
        setAddedChange(null);
        setExtraCharge(0);
        setManualFee("");
        setFeeMode("SENDER");
        setCustomerLines([]);
        setCustomerSectionState(null);
        setTransactionTime(undefined);
        // LIRA-248: an operator-edited sheet rate must not carry over to the
        // next, unrelated transaction — reset to undefined so the next
        // submit falls back to the live shop rate (`exchangeRate`) via
        // `effectiveRate ?? exchangeRate` above, instead of resending this
        // transaction's stale edit.
        setEffectiveRate(undefined);
        resetSaveAsClient();
        loadFinancialData();
      } else {
        alert(result.error || t("transfer.failed"));
      }
    } catch (error) {
      // LIRA-247: a thrown ApiError (e.g. a web role-refusal) used to be
      // discarded here in favor of this hardcoded string.
      logger.error("Transfer failed:", error);
      alert(getApiErrorMessage(error, t("transfer.failed")));
    } finally {
      setIsSubmitting(false);
    }
  };

  // PFT-3b: direct submission for a "for partner" transfer — bypasses
  // handleSubmit (client resolution / save-as-client / session cart) and the
  // PaymentSheet entirely. SEND fronts the disbursement as a single OUT leg
  // (totalAmount = walletAmount + full fee, since includingFees never
  // applies to SEND); RECEIVE sends no payment legs at all — the backend
  // credits the app drawer and books the partner CREDIT (amount − fee).
  const handleForPartnerSubmit = async () => {
    if (!amount || parsedAmount <= 0) return;
    if (!selectedPartnerId) {
      alert(t("transfer.selectPartner"));
      return;
    }

    const providerLabel =
      activeProvider === "OMT_APP" ? "OMT App" : "Whish App";

    setIsSubmittingPartner(true);
    try {
      const result = await api.addOMTTransaction(
        {
          provider: activeProvider,
          serviceType,
          amount: walletAmount,
          currency,
          commission: shopProfit,
          ...(activeProvider === "OMT_APP" ? { omtFee: providerFee } : {}),
          ...(activeProvider === "WHISH_APP" ? { whishFee: providerFee } : {}),
          partnerId: selectedPartnerId,
          partnerMode: "FOR" as const,
          payments:
            serviceType === "SEND"
              ? [
                  {
                    method: partnerPayFromMethod,
                    currencyCode: currency,
                    amount: totalAmount,
                    direction: "OUT" as const,
                  },
                ]
              : [],
          note: `${serviceType} transfer via ${providerLabel}`,
          ...(typedNote.trim() ? { typedNote } : {}),
          transaction_time: transactionTime,
        },
        {
          idempotencyKey: idempotencyKey ? `${idempotencyKey}-p` : undefined,
        },
      );

      if (!result.success) {
        alert(result.error || t("transfer.partnerFailed"));
        return;
      }
      resetIdempotencyKey();

      appEvents.emit(
        "notification:show",
        t("transfer.partnerCompleted"),
        "success",
      );
      setAmount("");
      setTypedNote("");
      setManualFee("");
      loadFinancialData();
    } catch (error) {
      // LIRA-247: same reasoning as handleSubmit's catch above.
      logger.error("Partner transfer failed:", error);
      alert(getApiErrorMessage(error, t("transfer.partnerFailed")));
    } finally {
      setIsSubmittingPartner(false);
    }
  };

  const tabBar = (
    <ServiceTypeTabs
      options={[
        { id: "SEND", label: t("transfer.send"), iconKey: "Send" },
        { id: "RECEIVE", label: t("transfer.receive"), iconKey: "Package" },
        {
          id: "EXCHANGE",
          label: t("transfer.exchange"),
          iconKey: "ArrowLeftRight",
        },
      ]}
      value={activeTab}
      onChange={(val) => {
        const tab = val as TabId;
        setActiveTab(tab);
        if (tab !== "EXCHANGE") {
          // Production testing 2026-10-07: a fee typed in one direction must
          // not survive a switch to the other (a Whish App RECEIVE fee was
          // charged on SEND, which shows no fee input). Reset the fee field
          // and the "fee paid by" choice whenever the direction changes.
          if (tab !== serviceType) {
            setManualFee("");
            setFeeMode("SENDER");
          }
          setServiceType(tab as ServiceType);
        }
      }}
      accentColor={activeProvider === "OMT_APP" ? "amber" : "red"}
      customColor={
        activeProvider === "OMT_APP"
          ? PROVIDER_BRANDS.OMT.hex
          : PROVIDER_BRANDS.WHISH.hex
      }
      customTextColor={activeProvider === "OMT_APP" ? "black" : "white"}
      size="sm"
    />
  );

  // Exchange is a self-contained mode — none of the SEND/RECEIVE state below
  // (payment sheet, legs, partner flow, client fields) applies to it.
  if (activeTab === "EXCHANGE") {
    return (
      <div className="flex flex-col gap-5 flex-1 min-h-0">
        {tabBar}
        <WalletExchangePanel
          drawerName={activeProvider === "OMT_APP" ? "OMT_App" : "Whish_App"}
          balance={walletBalance}
          onDone={() => {
            loadFinancialData();
            onRefreshBalances?.();
          }}
        />
      </div>
    );
  }

  // The payment window's client rules — the ONE builder every recharge
  // window shares (rules 14/22). The client is the sender on a SEND and the
  // receiver on a RECEIVE. RECEIVE is a payout (shop pays the customer): no
  // automatic debt (it would invert the unpaid remainder's sign) and no
  // change legs; a client is needed only for an account line.
  const sheetClient = paymentSheetClientProps({
    clientId,
    name: activeClientName,
    phone: activeClientPhone,
    payout: serviceType === "RECEIVE",
    paymentLines,
    inSession: !!activeSession,
    booksChange: serviceType !== "RECEIVE",
    paymentInputKey,
    initialPaymentMethod,
  });

  return (
    <div className="flex flex-col gap-5 flex-1 min-h-0">
      {/* Header with SEND/RECEIVE/Exchange Tabs */}
      {tabBar}
      <div className="flex items-center justify-between -mt-3 mb-1">
        <p className="text-xs text-slate-400">
          {serviceType === "SEND"
            ? t("transfer.sendingHint")
            : t("transfer.receivingHint")}
        </p>
      </div>

      {/* PFT-3b: "For Partner" opt-in — routes the transfer to a selected
          partner's ledger instead of collecting counter cash. Gated behind
          the checkbox (never auto-selected on the page) to avoid the
          previous unconditional-header bug where a single-partner shop
          silently painted "Partner: <name>" on every transaction. */}
      {!activeSession && (
        <div className="flex flex-wrap items-center gap-3">
          <ForPartnerToggle
            testId="omt-whish-transfer-for-partner-toggle"
            checked={forPartner}
            onChange={setForPartner}
            selectedPartnerId={selectedPartnerId}
            onPartnerChange={setSelectedPartnerId}
            autoSelectSingle
            activeClassName={brand.solid}
            selectorClassName=""
          />
        </div>
      )}

      {/* Amount Input */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <label
            htmlFor="transfer-amount"
            className="block text-xs font-medium text-slate-400 uppercase tracking-wider"
          >
            {t("transfer.amountIn", { currency })}
          </label>
          {/* Currency selector */}
          <div className="flex items-center gap-1 bg-slate-900 rounded-lg border border-slate-600 p-0.5">
            {(["USD", "LBP"] as const).map((cur) => (
              <button
                key={cur}
                type="button"
                onClick={() => {
                  setCurrency(cur);
                  setAmount("");
                  // The fee is denominated in the entry currency, and the
                  // field is hidden on Whish App LBP RECEIVE — a fee typed
                  // before the switch must not be charged after it.
                  if (cur !== currency) {
                    setManualFee("");
                    setFeeMode("SENDER");
                  }
                  // Remount the payment input so its seeded line re-opens in
                  // the newly selected currency (line currency is mount-only).
                  setPaymentInputKey((k) => k + 1);
                }}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-all ${
                  currency === cur
                    ? "bg-violet-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {cur}
              </button>
            ))}
          </div>
        </div>
        <div className="relative">
          {currency === "USD" && (
            <span className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold">
              $
            </span>
          )}
          <DecimalInput
            id="transfer-amount"
            value={parseFloat(amount) || 0}
            onChange={(n) => setAmount(n ? String(n) : "")}
            className={`w-full bg-slate-900 border border-slate-700 rounded-lg ${currency === "USD" ? "ps-8" : "ps-4"} pe-14 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
            placeholder={currency === "LBP" ? "0" : "0.00"}
          />
          <span className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs font-medium">
            {currency}
          </span>
        </div>
      </div>

      {/* Fee Breakdown — hidden for Whish App SEND (no fees, no profit),
          Whish App LBP RECEIVE (no fees), and OMT App RECEIVE (D1, owner
          decision 2026-09-23: no fee at all, for now — see omtWhishAppFees.ts
          for where providerFee/shopProfit are forced to 0). */}
      {!(activeProvider === "WHISH_APP" && serviceType === "SEND") &&
        !(
          activeProvider === "WHISH_APP" &&
          serviceType === "RECEIVE" &&
          currency === "LBP"
        ) &&
        !(activeProvider === "OMT_APP" && serviceType === "RECEIVE") && (
          <div className="rounded-xl bg-slate-900/50 border border-slate-700/50 p-4 space-y-2">
            <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider mb-2">
              {t("transfer.feeBreakdown")}
            </h3>

            {/* Manual Fee Input */}
            <div>
              <label
                htmlFor="transfer-fee"
                className="block text-xs text-slate-400 mb-1"
              >
                {t("transfer.feeAmountIn", { currency })}
              </label>
              <div className="relative">
                {/* The fee is denominated in the entry currency — the
                    repository books commission in the transaction's currency,
                    so a "$" label on an LBP transfer was lying. */}
                {currency === "USD" && (
                  <span className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold">
                    $
                  </span>
                )}
                <DecimalInput
                  id="transfer-fee"
                  value={parseFloat(manualFee) || 0}
                  onChange={(n) => setManualFee(String(n))}
                  className={`w-full bg-slate-800 border border-slate-600 rounded-lg ${currency === "USD" ? "ps-8" : "ps-4"} pe-4 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
                  placeholder={
                    autoFee > 0
                      ? t("transfer.autoPlaceholder", {
                          amount: autoFee.toFixed(2),
                        })
                      : currency === "LBP"
                        ? "0"
                        : "0.00"
                  }
                />
              </div>
              {/* Auto-fee hint */}
              {autoFee > 0 && !manualFee && (
                <p className="text-xs text-slate-400 mt-1">
                  <Trans
                    t={t}
                    i18nKey="transfer.autoFeeHint"
                    values={{ amount: `$${autoFee.toFixed(2)}` }}
                    components={{
                      amt: <span className="text-white font-medium" />,
                    }}
                  />
                </p>
              )}
            </div>

            {/* Provider Fee */}
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">
                {t("transfer.providerFeeColon")}
              </span>
              <span className="text-white font-mono">
                {formatAmount(providerFee, currency)}
              </span>
            </div>

            {/* App-wallet RECEIVE (OMT App or Whish App): wallet-vs-payout
                breakdown + the "Fee paid by" three-way choice
                (BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase D, owner
                decision Q7 2026-08-06). "Deducted from payout" stays
                Whish-App-only (mirrors the old checkbox's reachability — OMT
                App has no UI to net the fee out of the entered amount).
                "Customer pays separately" is unavailable for a partner
                transfer (no walk-in fee to collect) or inside a session
                (the pooled basket doesn't collect fee legs yet). */}
            {isAppWalletReceive && (
              <div className="rounded-lg bg-slate-900/60 border border-slate-700 p-3 space-y-2">
                <div
                  role="radiogroup"
                  aria-label={t("transfer.feePaidBy")}
                  className="space-y-1.5"
                >
                  <span className="block text-xs font-medium text-slate-400 uppercase tracking-wider mb-1">
                    {t("transfer.feePaidBy")}
                  </span>
                  <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="radio"
                      name="app-transfer-fee-mode"
                      data-testid="fee-mode-sender"
                      checked={feeMode === "SENDER"}
                      onChange={() => setFeeMode("SENDER")}
                      className={`w-4 h-4 border-slate-600 bg-slate-900 ${brand.text} ${brand.focusRing}`}
                    />
                    <span className="text-sm font-medium">
                      {t("transfer.feeSender")}
                    </span>
                  </label>
                  {activeProvider === "WHISH_APP" && (
                    <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                      <input
                        type="radio"
                        name="app-transfer-fee-mode"
                        data-testid="fee-mode-deducted"
                        checked={feeMode === "DEDUCTED"}
                        onChange={() => setFeeMode("DEDUCTED")}
                        className={`w-4 h-4 border-slate-600 bg-slate-900 ${brand.text} ${brand.focusRing}`}
                      />
                      <span className="text-sm font-medium">
                        {t("transfer.feeDeducted")}
                      </span>
                    </label>
                  )}
                  {!forPartner && !activeSession && (
                    <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                      <input
                        type="radio"
                        name="app-transfer-fee-mode"
                        data-testid="fee-mode-separate"
                        checked={feeMode === "SEPARATE"}
                        onChange={() => setFeeMode("SEPARATE")}
                        className={`w-4 h-4 border-slate-600 bg-slate-900 ${brand.text} ${brand.focusRing}`}
                      />
                      <span className="text-sm font-medium">
                        {t("transfer.feeSeparate")}
                      </span>
                    </label>
                  )}
                </div>
                {parsedAmount > 0 && (
                  <div className="text-xs space-y-0.5 ps-6 border-s border-slate-600 ms-2">
                    <p className="text-slate-400">
                      {t("transfer.receivedIntoWalletColon")}{" "}
                      <span className="text-white font-mono font-medium">
                        {formatAmount(walletAmount, currency)}
                      </span>
                    </p>
                    <p className="text-slate-400">
                      {t("transfer.feeColon")}{" "}
                      <span className="text-amber-400 font-mono font-medium">
                        {feeCollectedSeparately
                          ? t("transfer.collectedSeparately")
                          : includingFees
                            ? "-"
                            : "+"}
                        {formatAmount(providerFee, currency)}
                      </span>
                    </p>
                    <p className="text-slate-400">
                      {t("transfer.customerReceivesColon")}{" "}
                      <span className="text-emerald-400 font-mono font-medium">
                        {formatAmount(totalAmount, currency)}
                      </span>
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Shop Profit */}
            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-slate-400">
                {t("transfer.shopProfitColon")}
              </span>
              <span
                className={`font-mono font-bold ${shopProfit > 0 ? "text-emerald-400" : "text-slate-500"}`}
              >
                {formatAmount(shopProfit, currency)}
              </span>
            </div>
          </div>
        )}

      {/* PFT-3b: a partner transfer has no walk-in customer — the sender/
          receiver capture + save-as-client UI is replaced by a short notice
          (+ a "Paid from" method picker for SEND, which needs an OUT leg). */}
      {forPartner ? (
        <div className="space-y-3">
          {serviceType === "SEND" && (
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider">
                {t("transfer.paidFrom")}
              </label>
              <Select
                value={partnerPayFromMethod}
                onChange={setPartnerPayFromMethod}
                options={drawerAffectingMethods.map((m) => ({
                  value: m.code,
                  label: m.label,
                }))}
                buttonClassName="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder}"
              />
            </div>
          )}
          <ForPartnerNotice testId="omt-whish-transfer-partner-no-payment-notice">
            {serviceType === "SEND" ? (
              <Trans
                t={t}
                i18nKey="transfer.partnerNoticeSend"
                values={{ amount: formatAmount(totalAmount, currency) }}
                components={{ bold: <span className="font-bold" /> }}
              />
            ) : (
              <Trans
                t={t}
                i18nKey="transfer.partnerNoticeReceive"
                values={{ amount: formatAmount(walletAmount, currency) }}
                components={{ bold: <span className="font-bold" /> }}
              />
            )}
          </ForPartnerNotice>
        </div>
      ) : (
        <>
          {/* Sender / Receiver Info — only the mode's own party (A2):
            SEND collects the sender, RECEIVE collects the receiver. */}
          <div className="grid grid-cols-2 gap-3">
            {serviceType === "SEND" && (
              <>
                <div>
                  <label
                    htmlFor="sender-name"
                    className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                  >
                    <User size={12} /> {t("transfer.senderName")}{" "}
                    {activeSession &&
                      serviceType === "SEND" &&
                      t("crypto.sessionBadge")}
                  </label>
                  <ClientAutocompleteInput
                    id="sender-name"
                    type="text"
                    value={senderName}
                    onChange={(v) => {
                      setSenderName(v);
                      if (serviceType === "SEND") setClientId(null);
                    }}
                    onClientSelect={(c) => {
                      setSenderPhone(c.phone_number || "");
                      if (serviceType === "SEND") {
                        setClientId(c.id);
                        setInitialPaymentMethod("CUSTOMER_ACCOUNT");
                        setPaymentInputKey((k) => k + 1);
                      }
                    }}
                    className={`w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
                    placeholder={t("transfer.senderNamePlaceholder")}
                  />
                </div>
                <div>
                  <label
                    htmlFor="sender-phone"
                    className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                  >
                    <Phone size={12} /> {t("transfer.senderPhone")}{" "}
                    {activeSession &&
                      serviceType === "SEND" &&
                      t("crypto.sessionBadge")}
                  </label>
                  <ClientAutocompleteInput
                    id="sender-phone"
                    type="tel"
                    value={senderPhone}
                    onChange={(v) => {
                      setSenderPhone(v);
                      if (serviceType === "SEND") setClientId(null);
                    }}
                    onClientSelect={(c) => {
                      setSenderName(c.full_name);
                      if (serviceType === "SEND") {
                        setClientId(c.id);
                        setInitialPaymentMethod("CUSTOMER_ACCOUNT");
                        setPaymentInputKey((k) => k + 1);
                      }
                    }}
                    searchByPhone
                    className={`w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
                    placeholder={t("transfer.senderPhonePlaceholder")}
                  />
                </div>
              </>
            )}
            {serviceType === "RECEIVE" && (
              <>
                <div>
                  <label
                    htmlFor="receiver-name"
                    className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                  >
                    <User size={12} /> {t("transfer.receiverName")}{" "}
                    {activeSession &&
                      serviceType === "RECEIVE" &&
                      t("crypto.sessionBadge")}
                  </label>
                  <ClientAutocompleteInput
                    id="receiver-name"
                    type="text"
                    value={receiverName}
                    onChange={(v) => {
                      setReceiverName(v);
                      if (serviceType === "RECEIVE") setClientId(null);
                    }}
                    onClientSelect={(c) => {
                      setReceiverPhone(c.phone_number || "");
                      if (serviceType === "RECEIVE") {
                        setClientId(c.id);
                        setInitialPaymentMethod("CUSTOMER_ACCOUNT");
                        setPaymentInputKey((k) => k + 1);
                      }
                    }}
                    className={`w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
                    placeholder={t("transfer.receiverNamePlaceholder")}
                  />
                </div>
                <div>
                  <label
                    htmlFor="receiver-phone"
                    className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                  >
                    <Phone size={12} /> {t("transfer.receiverPhone")}{" "}
                    {activeSession &&
                      serviceType === "RECEIVE" &&
                      t("crypto.sessionBadge")}
                  </label>
                  <ClientAutocompleteInput
                    id="receiver-phone"
                    type="tel"
                    value={receiverPhone}
                    onChange={(v) => {
                      setReceiverPhone(v);
                      if (serviceType === "RECEIVE") setClientId(null);
                    }}
                    onClientSelect={(c) => {
                      setReceiverName(c.full_name);
                      if (serviceType === "RECEIVE") {
                        setClientId(c.id);
                        setInitialPaymentMethod("CUSTOMER_ACCOUNT");
                        setPaymentInputKey((k) => k + 1);
                      }
                    }}
                    searchByPhone
                    className={`w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
                    placeholder={t("transfer.receiverPhonePlaceholder")}
                  />
                </div>
              </>
            )}
          </div>
          <SaveAsClientCheckbox
            checked={saveAsClient}
            onChange={setSaveAsClient}
            hidden={!showSaveAsClient}
          />
        </>
      )}

      <PaymentNoteField value={typedNote} onChange={setTypedNote} />

      <TransactionTimeOverride
        value={transactionTime}
        onChange={setTransactionTime}
      />

      {/* Spacer to ensure content scrolls above sticky bar */}
      <div className="flex-1" />

      {/* Sticky Bottom Trigger Bar */}
      <div className="sticky bottom-0 bg-slate-800/95 backdrop-blur-sm rounded-xl border border-slate-700/50 p-3 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="text-xs text-slate-400">
              {isSplitPayment ? t("transfer.split") : paidByMethod}
              <span className="text-slate-600 mx-1">·</span>
              <span className="text-white font-mono font-semibold">
                {formatAmount(totalAmount, currency)}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              // Validate amount — name/phone are optional for both OMT App and
              // Whish App (persisted when provided).
              if (!amount || parseFloat(amount) <= 0) {
                alert(t("transfer.invalidAmount"));
                return;
              }
              // PFT-3b: a partner transfer bypasses handleSubmit/PaymentSheet
              // and the active session's cart entirely — no walk-in
              // customer, no counter cash.
              if (forPartner) {
                handleForPartnerSubmit();
                return;
              }
              // Session mode: add to cart directly (basket owns the payment),
              // skipping the PaymentSheet. Non-session: open the PaymentSheet.
              if (activeSession) {
                handleSubmit();
              } else {
                // LIRA-248: belt-and-suspenders reset alongside the
                // post-completion reset above — covers a rate edited on a
                // transaction that was then cancelled/failed rather than
                // completed, so THIS fresh transaction still starts at the
                // shop rate instead of inheriting that stale edit.
                setEffectiveRate(undefined);
                setShowPaymentSheet(true);
              }
            }}
            data-testid="transfer-proceed"
            disabled={
              !amount ||
              parseFloat(amount) <= 0 ||
              isSubmittingPartner ||
              (forPartner && !selectedPartnerId)
            }
            className={`px-5 py-2.5 rounded-lg font-bold text-sm transition-all ${
              !amount ||
              parseFloat(amount) <= 0 ||
              isSubmittingPartner ||
              (forPartner && !selectedPartnerId)
                ? "bg-slate-700 text-slate-300 cursor-not-allowed"
                : activeProvider === "OMT_APP"
                  ? PROVIDER_BRANDS.OMT.button
                  : PROVIDER_BRANDS.WHISH.button
            }`}
          >
            {forPartner
              ? t("financial.submitToPartner")
              : activeSession
                ? t("financial.addToCart")
                : t("financial.proceedToPay")}
          </button>
        </div>
      </div>

      {/* Payment Sheet (Right Drawer) — skipped entirely for a partner
          transfer (PFT-3b): it collects no cash, so the notice above stands
          in for it. */}
      {!forPartner && (
        <PaymentSheet
          open={showPaymentSheet}
          onClose={() => setShowPaymentSheet(false)}
          onConfirm={handleSubmit}
          isSubmitting={isSubmitting}
          confirmDisabled={customerSectionBlocksSubmit}
          title={
            activeSession ? t("financial.addToCart") : t("sheet.confirmPayment")
          }
          subtitle={t("transfer.sheetSubtitle", {
            provider: activeProvider === "OMT_APP" ? "OMT App" : "Whish App",
            direction:
              serviceType === "SEND"
                ? t("transfer.send")
                : t("transfer.receive"),
            amount: formatAmount(parsedAmount, currency),
          })}
          accentColor={
            activeProvider === "OMT_APP"
              ? PROVIDER_BRANDS.OMT.button
              : PROVIDER_BRANDS.WHISH.button
          }
          confirmLabel={
            activeSession
              ? t("financial.addToCart")
              : // SEND: what the customer pays after the sheet's discount.
                t("sheet.pay", {
                  amount: formatAmount(
                    isAppWalletReceive ? totalAmount : customerPays + sendExtra,
                    currency,
                  ),
                })
          }
          summary={[
            // Client details in the confirm step (A3)
            ...(activeClientName.trim()
              ? [
                  {
                    label:
                      serviceType === "SEND"
                        ? t("transfer.sender")
                        : t("transfer.receiver"),
                    value: activeClientName.trim(),
                  },
                ]
              : []),
            ...(activeClientPhone.trim()
              ? [
                  {
                    label: t("crypto.phone"),
                    value: activeClientPhone.trim(),
                  },
                ]
              : []),
            isAppWalletReceive
              ? {
                  label: t("transfer.receivedIntoWallet"),
                  value: formatAmount(walletAmount, currency),
                }
              : {
                  label: t("transfer.transferAmount"),
                  value: formatAmount(parsedAmount, currency),
                },
            ...(providerFee > 0
              ? [
                  {
                    label: isAppWalletReceive
                      ? t("crypto.fee")
                      : t("transfer.providerFee"),
                    value: formatAmount(providerFee, currency),
                    color: "text-amber-400",
                  },
                ]
              : []),
            ...(shopProfit > 0
              ? [
                  {
                    label: t("transfer.shopProfit"),
                    // Net of the discount — the same figure handleSubmit
                    // books as `commission` (LIRA-185 lead 9).
                    value: formatAmount(commission, currency),
                    color: "text-emerald-400",
                  },
                ]
              : []),
            ...(sendExtra > 0
              ? [
                  {
                    label: t("crypto.extra"),
                    value: `+${formatAmount(sendExtra, currency)}`,
                    color: "text-emerald-400",
                  },
                ]
              : []),
            {
              label: isAppWalletReceive
                ? t("transfer.customerReceives")
                : t("transfer.total"),
              value: formatAmount(
                isAppWalletReceive ? totalAmount : customerPays + sendExtra,
                currency,
              ),
              ...(isAppWalletReceive ? { color: "text-emerald-400" } : {}),
            },
          ]}
          totalAmount={totalAmount}
          // The entered amount (and its fee) are denominated by the USD/LBP
          // toggle — hardcoding USD here made a 420,000 LBP transfer read
          // "$420,000" in the payment sheet and mislabeled split legs.
          totalAmountCurrency={currency}
          currency={currency}
          paymentMethods={allPaymentMethods}
          exchangeRate={exchangeRate}
          onExchangeRateChange={setEffectiveRate}
          // LIRA-269: the discount comes off the shop's fee. On a RECEIVE
          // the payout target above already includes it (the sheet never
          // subtracts a discount from a payout); none inside a session.
          // LIRA-365: not on a walk-in cash-out (the Discount is in the
          // "Customer pays" box there).
          adjust={{
            ...(feeDiscountOffered
              ? {
                  discount: {
                    onChange: (d: Money[]) => setDiscount(adjustAmount(d)),
                    max: [{ amount: shopProfit, currency }],
                  },
                }
              : {}),
            ...(extraOffered
              ? {
                  extra: {
                    onChange: (e: Money[]) => setExtraCharge(adjustAmount(e)),
                  },
                }
              : {}),
          }}
          // Client rules (account, SEND shortfall → debt, SEND change →
          // account) from the shared builder.
          {...sheetClient}
          onPaymentChange={setPaymentLines}
          // RECEIVE is a payout: no change legs, a small shortfall is kept
          // as profit (FinancialServiceRepository verifies it).
          {...(serviceType === "RECEIVE"
            ? { payer: "payout" as const }
            : { onReturnChange: setReturnLegs })}
          // A RECEIVE keeps change only where the server can book it: not
          // inside a session (the basket pays out) and not when credited to
          // the customer's account (credited in full).
          {...(serviceType === "RECEIVE" &&
          (!!activeSession || cashoutMethod === "CUSTOMER_ACCOUNT")
            ? {}
            : {
                onKeptChange: (k: { usd: number; lbp: number } | null) =>
                  setKeptChange(
                    k
                      ? {
                          usd: k.usd,
                          lbp: k.lbp,
                          payout: serviceType === "RECEIVE",
                        }
                      : null,
                  ),
              })}
          // LIRA-334: a small overpay on a CASH payout is a round-up.
          {...(roundUpApplies
            ? {
                onRoundUpChange: (r: { usd: number; lbp: number } | null) =>
                  setRoundUp(
                    r
                      ? {
                          usd: r.usd,
                          lbp: r.lbp,
                          payout: serviceType === "RECEIVE",
                        }
                      : null,
                  ),
              }
            : {})}
          // LIRA-336: change the customer adds on a CASH payout.
          {...(addedChangeApplies
            ? {
                onAddedChange: (a: { usd: number; lbp: number } | null) =>
                  setAddedChange(
                    a
                      ? {
                          usd: a.usd,
                          lbp: a.lbp,
                          payout: serviceType === "RECEIVE",
                        }
                      : null,
                  ),
              }
            : {})}
          // LIRA-321 (US3): the "Customer pays" section — the transfer
          // line (+ the fee line when paid separately on Whish App),
          // independent of the payout lines above. Two seed lines open it
          // in split mode; one keeps it single. The sheet unmounts when
          // closed, so a fee-mode change re-seeds it on the next open.
          {...(showCustomerSection
            ? {
                counterFlow: {
                  label: t("crypto.customerPaysSection"),
                  totalAmount: customerTotal,
                  currency,
                  seedLines: customerSeedLines,
                  // LIRA-412 T037 — no cap = no Discount field: the
                  // "Customer pays" Discount follows the shop's "Allow
                  // discount" switch (as on Exchange).
                  ...(allowDiscount
                    ? { maxForgive: SHORTFALL_MAX[currency] }
                    : {}),
                  onChange: setCustomerLines,
                  onStateChange: setCustomerSectionState,
                  // LIRA-336: money above what the customer owes is change
                  // they add (raises "Shop pays").
                  ...(addedChangeApplies ? { allowAddedChange: true } : {}),
                  paymentMethods: allPaymentMethods.filter(
                    (pm) => pm.code !== "GIFT_CARD",
                  ),
                  requiresClient: true,
                  hasClient: !!sheetClient.hasClient,
                },
              }
            : {})}
        >
          {(activeClientName.trim() || activeClientPhone.trim()) && (
            <div className="rounded-lg bg-slate-800/60 border border-slate-700/40 p-3 space-y-1">
              <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                {serviceType === "SEND"
                  ? t("transfer.senderLinked")
                  : t("transfer.receiverLinked")}
              </div>
              {activeClientName.trim() && (
                <div className="text-sm text-white truncate">
                  {activeClientName}
                </div>
              )}
              {activeClientPhone.trim() && (
                <div className="text-xs font-mono text-slate-300 truncate">
                  {activeClientPhone}
                </div>
              )}
              {activeClientName.trim() &&
                activeClientPhone.trim() &&
                !clientId && (
                  <p className="text-xs text-orange-300/80">
                    {t("financial.newClientOnConfirm")}
                  </p>
                )}
            </div>
          )}
        </PaymentSheet>
      )}

      {/* History Modal */}
      {showHistory && (
        <HistoryModal
          transactions={transactions}
          loadAll={async () =>
            (
              (await api.getOMTHistory(activeProvider, {
                all: true,
              })) as FinancialTransaction[]
            ).filter((tx) => tx.provider === activeProvider)
          }
          provider={activeProvider === "OMT_APP" ? "OMT App" : "Whish App"}
          onClose={() => onCloseHistory?.()}
          onRefresh={loadFinancialData}
          formatAmount={formatAmount}
          showFeeAndProfit
          sourceTable="financial_services"
          transactionType="FINANCIAL_SERVICE"
          onUpdateMetadata={async (id, data) => {
            // Migrated off raw window.api (rule 19) onto the shared
            // updateFinancialMetadata adapter fn, which also has a REST
            // twin. NOTE: the field is `client_name` (matching the adapter
            // contract and the underlying service), not `customer_name` —
            // the old raw call sent `customer_name`, a key the IPC handler
            // never reads, so this edit's name field was a silent no-op.
            const result = await api.updateFinancialMetadata({
              id,
              ...(data.client_name !== undefined && {
                client_name: data.client_name,
              }),
              ...(data.phone_number !== undefined && {
                phone_number: data.phone_number,
              }),
              ...(data.note !== undefined && { note: data.note }),
            });
            return result;
          }}
        />
      )}
    </div>
  );
}

export const OmtWhishAppTransferForm = memo(OmtWhishAppTransferFormInner);
