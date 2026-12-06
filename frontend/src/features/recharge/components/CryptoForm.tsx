import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { formatNumber } from "@liratek/ui/i18n/format";
import { User, Hash, Phone } from "lucide-react";
import {
  ServiceTypeTabs,
  DecimalInput,
  hasNewClientInfo,
  useApi,
  appEvents,
  type PaymentLine,
  type LinesSectionState,
  type Money,
} from "@liratek/ui";
import { adjustAmount } from "@liratek/ui/payment/adjust";
import { usePaymentPolicy } from "@liratek/ui/payment/PaymentPolicyProvider";
import { PaymentSheet } from "./PaymentSheet";
import { paymentSheetClientProps } from "../utils/paymentSheetClient";
import { PROVIDER_BRANDS } from "@/shared/brand/providerBrands";
import { useSession } from "@/features/sessions/context/SessionContext";
import type {
  ProviderConfig,
  BinanceTransaction,
  FinancialTransaction,
} from "../types";
import { HistoryModal } from "./HistoryModal";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import { ClientAutocompleteInput } from "@/shared/components/ClientAutocompleteInput";
import {
  ForPartnerToggle,
  ForPartnerNotice,
} from "@/features/partners/components/ForPartnerToggle";
import { useForPartnerOffInSession } from "@/features/partners/hooks/useForPartnerOffInSession";
import logger from "@/utils/logger";
import { getApiErrorMessage } from "@/shared/utils/apiErrorMessage";
import { useIdempotencyKeyWithReset } from "@/shared/hooks/useIdempotencyKey";
import { cryptoAmounts, cryptoFeeDiscount } from "../utils/cryptoAmounts";
import { SHORTFALL_MAX } from "@liratek/core";

interface CryptoFormProps {
  activeConfig: ProviderConfig | undefined;
  cryptoType: "SEND" | "RECEIVE";
  setCryptoType: (type: "SEND" | "RECEIVE") => void;
  cryptoAmount: string;
  setCryptoAmount: (val: string) => void;
  cryptoClientName: string;
  setCryptoClientName: (val: string) => void;
  cryptoClientPhone: string;
  setCryptoClientPhone: (val: string) => void;
  cryptoClientId: number | null;
  setCryptoClientId: (val: number | null) => void;
  cryptoDescription: string;
  setCryptoDescription: (val: string) => void;
  cryptoFee: string;
  setCryptoFee: (val: string) => void;
  feeIncluded: boolean;
  setFeeIncluded: (val: boolean) => void;
  /** BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §10.2 — mode C: the customer pays
   *  the RECEIVE fee separately (any method), independent of the payout. */
  feeCollectedSeparately: boolean;
  setFeeCollectedSeparately: (val: boolean) => void;
  /** LIRA-321 (US4): the cash-out's "Customer pays" lines — the USDT line
   *  (Binance) plus the fee line when the fee is paid separately. The page
   *  sends them as `customerPayments`. */
  onCustomerLinesChange: (lines: PaymentLine[]) => void;
  /** LIRA-321: the part of the customer's side the cashier forgave (USD);
   *  the page sends it as `customer_waived_amount`. */
  onCustomerForgivenChange: (forgiven: number) => void;
  /** UNFILTERED payment methods (minus GIFT_CARD) for the "Customer pays"
   *  section ONLY — the customer can pay via any method in the system
   *  (owner decision), unlike `paymentMethods` below, which is the payout
   *  method list restricted for a RECEIVE. */
  customerPaymentMethods: Array<{
    code: string;
    label: string;
    drawer_name?: string;
  }>;
  handleCryptoSubmit: () => void;
  isSubmitting: boolean;
  binanceTransactions: BinanceTransaction[];
  loadCryptoData: () => void;
  showHistory: boolean;
  setShowHistory: (show: boolean) => void;
  paymentMethods: Array<{ code: string; label: string; drawer_name?: string }>;
  onPaymentLinesChange: (lines: PaymentLine[]) => void;
  onReturnChange?: (returnLegs: PaymentLine[]) => void;
  /** T3 keep-change opt-in (plumbed to PaymentSheet → MultiPaymentInput). */
  onKeptChange?: (kept: { usd: number; lbp: number } | null) => void;
  /** LIRA-334 payout round-up opt-in (plumbed to PaymentSheet →
   *  MultiPaymentInput) — the page passes it on a cash-out only. */
  onRoundUpChange?: (roundUp: { usd: number; lbp: number } | null) => void;
  /** LIRA-336 — change the customer adds on a cash-out (payout currency,
   *  plumbed to PaymentSheet → MultiPaymentInput). The page passes it only
   *  where the server accepts it (walk-in cash payout); it also turns on
   *  `allowAddedChange` on the "Customer pays" section. */
  onAddedChange?: (added: { usd: number; lbp: number } | null) => void;
  onDiscountChange?: (discount: number) => void;
  /** LIRA-319 — the sheet's "+ Extra" on a walk-in SEND (USD). */
  onExtraChange?: (extra: number) => void;
  exchangeRate: number;
  /** Payment-Legs Integrity: fires with the rate the PaymentSheet is
   *  ACTUALLY converting tender at (the seeded rate, or the operator's own
   *  edit of the sheet's header field) — forwarded to the backend as
   *  `tender_exchange_rate` so RECEIVE payout reconciliation compares at
   *  the till's rate, not the stamped sell rate (lira-095). */
  onExchangeRateChange?: (rate: number) => void;
  onTransactionTimeChange?: (time: string | undefined) => void;
}

export function CryptoForm({
  activeConfig,
  cryptoType,
  setCryptoType,
  cryptoAmount,
  setCryptoAmount,
  cryptoClientName,
  setCryptoClientName,
  cryptoClientPhone,
  setCryptoClientPhone,
  cryptoClientId,
  setCryptoClientId,
  cryptoDescription,
  setCryptoDescription,
  cryptoFee,
  setCryptoFee,
  feeIncluded,
  setFeeIncluded,
  feeCollectedSeparately,
  setFeeCollectedSeparately,
  onCustomerLinesChange,
  onCustomerForgivenChange,
  customerPaymentMethods,
  handleCryptoSubmit,
  isSubmitting,
  binanceTransactions,
  loadCryptoData,
  showHistory,
  setShowHistory,
  paymentMethods,
  onPaymentLinesChange,
  onReturnChange,
  onKeptChange,
  onRoundUpChange,
  onAddedChange,
  onDiscountChange,
  onExtraChange,
  exchangeRate,
  onExchangeRateChange,
  onTransactionTimeChange,
}: CryptoFormProps) {
  const { t } = useTranslation("rechargeFinancial");
  const [showPaymentSheet, setShowPaymentSheet] = useState(false);
  // The rate the payment sheet is actually converting at (seeded rate, or
  // the cashier's edit of its "1 USD =" field). The "≈ X LBP" line below
  // uses it so it shows the same LBP figure the transaction is booked at —
  // the page sends this same rate as `tender_exchange_rate`.
  const [sheetRate, setSheetRate] = useState<number | undefined>();
  const lbpEquivalentRate = sheetRate ?? exchangeRate;
  const handleSheetRateChange = (rate: number) => {
    setSheetRate(rate);
    onExchangeRateChange?.(rate);
  };
  // LIRA-269: the sheet's discount (capped at the fee by the sheet). Kept
  // here to size the cash-out target and forwarded to the page, which books
  // `commission = fee − discount` from the same helper.
  const [discount, setDiscount] = useState(0);
  const { allowDiscount } = usePaymentPolicy();
  // LIRA-319 — the sheet's extra, mirrored here for the sheet's own labels
  // ("Pay $…" / "Customer Pays"); the page sends it.
  const [extra, setExtra] = useState(0);
  // LIRA-321: the "Customer pays" section's balance (onStateChange).
  const [customerSectionState, setCustomerSectionState] =
    useState<LinesSectionState | null>(null);
  const handleCustomerSectionState = (s: LinesSectionState) => {
    setCustomerSectionState(s);
    onCustomerForgivenChange(s.forgiven);
  };
  const [transactionTime, setTransactionTime] = useState<string | undefined>();
  const [paymentInputKey, setPaymentInputKey] = useState(0);
  const [initialPaymentMethod, setInitialPaymentMethod] = useState("CASH");
  // The window's own lines, mirrored for its client rules (a cash-out needs
  // a client only for an account line); the page still owns the payload.
  const [sheetPaymentLines, setSheetPaymentLines] = useState<PaymentLine[]>([]);
  const { activeSession } = useSession();
  const api = useApi();
  // LIRA-401 — one key per For Partner submit, renewed after a success.
  const { key: idempotencyKey, reset: resetIdempotencyKey } =
    useIdempotencyKeyWithReset(true);

  // PFT-3b: a "for partner" Binance transaction has NO walk-in customer —
  // it never opens the PaymentSheet and takes no counter payment. The
  // partner owes (SEND) or is owed (RECEIVE) on their ledger, settled later
  // on the Partners page.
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

  // Auto-promote CUSTOMER_ACCOUNT once name+phone are filled for a new client
  useEffect(() => {
    const newClientReady = hasNewClientInfo({
      clientId: cryptoClientId,
      name: cryptoClientName,
      phone: cryptoClientPhone,
    });
    if (newClientReady && initialPaymentMethod !== "CUSTOMER_ACCOUNT") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setInitialPaymentMethod("CUSTOMER_ACCOUNT");

      setPaymentInputKey((k) => k + 1);
    }
  }, [
    cryptoClientId,
    cryptoClientName,
    cryptoClientPhone,
    initialPaymentMethod,
  ]);

  // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §10.2 (mirrors OmtWhishAppTransferForm.
  // tsx:173-177): mode C ("Customer pays separately") has no walk-in fee to
  // collect for a partner transaction (PFT-3b — no counter cash at all) and
  // is never wired for the session basket (the pooled basket doesn't collect
  // fee legs). Defensively fall back to mode A (sender-pays) the instant
  // either condition becomes true while mode C was selected, so a stale
  // selection can never reach the submit payload.
  useEffect(() => {
    if ((forPartner || !!activeSession) && feeCollectedSeparately) {
      setFeeCollectedSeparately(false);
    }
  }, [
    forPartner,
    activeSession,
    feeCollectedSeparately,
    setFeeCollectedSeparately,
  ]);

  if (!activeConfig) return null;

  // The window's client rules — the same builder as the Credit/Days and
  // Alfa Gift windows. Change to the account: SEND only (a cash-out is a
  // payout, and its change legs are never wired below).
  const sheetClient = paymentSheetClientProps({
    clientId: cryptoClientId,
    name: cryptoClientName,
    phone: cryptoClientPhone,
    payout: cryptoType === "RECEIVE",
    paymentLines: sheetPaymentLines,
    inSession: !!activeSession,
    booksChange: !!onReturnChange,
    paymentInputKey,
    initialPaymentMethod,
  });

  // Binance yellow with near-black labels, from the shared brand module.
  const brand = PROVIDER_BRANDS[activeConfig.brand ?? "BINANCE"];

  const parsedAmount = parseFloat(cryptoAmount || "0");
  const fee = parseFloat(cryptoFee || "0");

  // Fee-mode math + the cash-out discount: one helper shared with the
  // page's submit payload (see cryptoAmounts.ts). No discount inside a
  // customer session — the basket books none, so the sheet offers none.
  // LIRA-365: none on a walk-in cash-out (its Discount is in the
  // "Customer pays" box) or in a session.
  const feeDiscount = cryptoFeeDiscount({
    cryptoType,
    inSession: !!activeSession,
    forPartner,
    discount,
  });
  const {
    sendUsdt,
    sendTotal,
    sendCustomerPays,
    receiveUsdt,
    payout,
    feeToCollect,
    commission,
  } = cryptoAmounts({
    cryptoType,
    parsedAmount,
    fee,
    feeIncluded,
    feeCollectedSeparately,
    discount: feeDiscount.discount,
  });

  // LIRA-321 (US4): on a walk-in cash-out the customer's side is its own
  // "Customer pays" section — the USDT line (Binance) plus, when the fee is
  // "Customer pays separately", a Cash fee line in USD. Not for a partner
  // transaction (no walk-in customer) or inside a session (the basket
  // checkout collects the payment); the server refuses both.
  const showCustomerSection =
    cryptoType === "RECEIVE" &&
    !activeSession &&
    !forPartner &&
    receiveUsdt > 0;
  const feeLineSeparate =
    showCustomerSection && feeCollectedSeparately && feeToCollect > 0;
  // LIRA-336 — the customer may add change only on the walk-in cash-out
  // section, and only where the page opted in (`onAddedChange`).
  const addedChangeOffered = showCustomerSection && !!onAddedChange;
  // The USDT line's method must be selectable even if the shop turned the
  // Binance payment method off in Settings.
  const customerSectionMethods = customerPaymentMethods.some(
    (pm) => pm.code === "BINANCE",
  )
    ? customerPaymentMethods
    : [{ code: "BINANCE", label: "Binance" }, ...customerPaymentMethods];
  const customerSeedLines = [
    { method: "BINANCE", currencyCode: "USDT", amount: receiveUsdt },
    ...(feeLineSeparate
      ? [{ method: "CASH", currencyCode: "USD", amount: feeToCollect }]
      : []),
  ];
  // What the server checks the lines against, in USD (1 USDT = $1): the
  // USDT amount, plus the fee (after the discount) when paid separately.
  const customerTotal = receiveUsdt + (feeLineSeparate ? feeToCollect : 0);
  const customerSectionBlocksSubmit =
    showCustomerSection &&
    customerSectionState !== null &&
    (customerSectionState.overpaid ||
      customerSectionState.needsClient ||
      !customerSectionState.balanced);
  // LIRA-319 — an extra only on a walk-in SEND (a cash-out is a payout; a
  // session's checkout takes the extra; a partner transfer has no sheet).
  const extraOffered = cryptoType === "SEND" && !activeSession && !forPartner;
  const sendExtra = extraOffered ? extra : 0;

  // PFT-3b direct submission for a "for partner" Binance transaction —
  // bypasses handleCryptoSubmit (the parent's normal path) and the
  // PaymentSheet entirely. payments is always [] here: the backend moves
  // the Binance/USDT drawer itself and books the partner's USD debt
  // (SEND: amount+fee) or credit (RECEIVE: amount-fee) — see
  // FinancialServiceRepository's isForPartner BINANCE branch.
  const handleForPartnerSubmit = async () => {
    if (!cryptoAmount || parsedAmount <= 0) return;
    if (!selectedPartnerId) {
      appEvents.emit("notification:show", t("crypto.selectPartner"), "warning");
      return;
    }

    setIsSubmittingPartner(true);
    try {
      const result = await api.addOMTTransaction(
        {
          provider: "BINANCE",
          serviceType: cryptoType,
          amount: cryptoType === "RECEIVE" ? receiveUsdt : sendUsdt,
          currency: "USDT",
          commission: fee,
          payments: [],
          partnerId: selectedPartnerId,
          partnerMode: "FOR" as const,
          note: cryptoDescription || undefined,
          // LIRA-366: the Notes box is the cashier's typed note.
          ...(cryptoDescription.trim() ? { typedNote: cryptoDescription } : {}),
          transaction_time: transactionTime,
        },
        { idempotencyKey },
      );

      if (!result?.success) {
        appEvents.emit(
          "notification:show",
          result?.error || t("crypto.partnerFailed"),
          "error",
        );
        return;
      }
      resetIdempotencyKey();

      appEvents.emit("notification:show", t("crypto.partnerDone"), "success");
      setCryptoAmount("");
      setCryptoFee("");
      setCryptoDescription("");
      loadCryptoData();
    } catch (err) {
      logger.error("Failed to submit partner crypto transaction:", err);
      // LIRA-247: `err instanceof Error` is false for a thrown ApiError (a
      // plain object, e.g. a web 403 role refusal), so it used to fall back
      // to this generic string and hide the real reason.
      appEvents.emit(
        "notification:show",
        getApiErrorMessage(err, t("crypto.partnerFailed")),
        "error",
      );
    } finally {
      setIsSubmittingPartner(false);
    }
  };

  const submitDisabled =
    !cryptoAmount ||
    parsedAmount <= 0 ||
    isSubmittingPartner ||
    (forPartner && !selectedPartnerId);

  return (
    <div className="flex flex-col gap-5 flex-1 min-h-0">
      {/* Send / Cash Out Tabs */}
      <ServiceTypeTabs
        options={[
          { id: "SEND", label: t("crypto.send"), iconKey: "Send" },
          { id: "RECEIVE", label: t("crypto.cashOut"), iconKey: "Package" },
        ]}
        value={cryptoType}
        onChange={(val) => setCryptoType(val as "SEND" | "RECEIVE")}
        accentColor="amber"
        customColor={brand.hex}
        customTextColor={brand.onHex}
        size="sm"
      />
      <p className="text-xs text-slate-400 text-center -mt-3 mb-1">
        {cryptoType === "SEND"
          ? t("crypto.sendingHint")
          : t("crypto.receivingHint")}
      </p>

      {/* Amount Input */}
      <div>
        <label
          htmlFor="crypto-amount"
          className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider"
        >
          {t("crypto.amountUsdt")}
        </label>
        <div className="relative">
          <DecimalInput
            id="crypto-amount"
            value={parseFloat(cryptoAmount) || 0}
            onChange={(n) => setCryptoAmount(n ? String(n) : "")}
            className={`w-full bg-slate-900 border border-slate-700 rounded-lg ps-4 pe-16 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
            placeholder="0.00"
          />
          <span
            className={`absolute end-3 top-1/2 -translate-y-1/2 ${brand.text} font-bold text-xs`}
          >
            USDT
          </span>
        </div>
      </div>

      {/* Fee + Summary */}
      <div className="rounded-xl bg-slate-900/50 border border-slate-700/50 p-4 space-y-2">
        <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider mb-2">
          {t("crypto.transactionFee")}
        </h3>

        <div>
          <label
            htmlFor="crypto-fee"
            className="block text-xs text-slate-400 mb-1"
          >
            {t("crypto.feeAmountOptional")}
          </label>
          <div className="relative">
            <span className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold">
              $
            </span>
            <DecimalInput
              id="crypto-fee"
              value={parseFloat(cryptoFee) || 0}
              onChange={(n) => setCryptoFee(n ? String(n) : "")}
              className={`w-full bg-slate-800 border border-slate-600 rounded-lg ps-8 pe-4 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
              placeholder="0.00"
            />
          </div>
        </div>

        {/* SEND keeps the plain "fee included" checkbox — completely
            untouched by mode C, which never applies to SEND. */}
        {cryptoType === "SEND" ? (
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={feeIncluded}
              onChange={(e) => setFeeIncluded(e.target.checked)}
              className={`w-4 h-4 rounded border-slate-600 bg-slate-900 ${brand.text} ${brand.focusRing}`}
            />
            <span className="text-sm font-medium">
              {t("crypto.feeIncluded")}
            </span>
          </label>
        ) : (
          /* RECEIVE (Cash Out): three-way "who pays the fee" choice
             (BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §10.2, mirrors
             OmtWhishAppTransferForm.tsx's Phase D radio group). */
          <div
            role="radiogroup"
            aria-label={t("crypto.feePaidBy")}
            className="pt-1 space-y-1.5"
          >
            <span className="block text-xs font-medium text-slate-400 uppercase tracking-wider mb-1">
              {t("crypto.feePaidBy")}
            </span>
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="radio"
                name="crypto-receive-fee-mode"
                data-testid="crypto-fee-mode-sender"
                checked={!feeIncluded && !feeCollectedSeparately}
                onChange={() => {
                  setFeeIncluded(false);
                  setFeeCollectedSeparately(false);
                }}
                className={`w-4 h-4 border-slate-600 bg-slate-900 ${brand.text} ${brand.focusRing}`}
              />
              <span className="text-sm font-medium">
                {t("crypto.feeSender")}
              </span>
            </label>
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="radio"
                name="crypto-receive-fee-mode"
                data-testid="crypto-fee-mode-deducted"
                checked={feeIncluded}
                onChange={() => {
                  setFeeIncluded(true);
                  setFeeCollectedSeparately(false);
                }}
                className={`w-4 h-4 border-slate-600 bg-slate-900 ${brand.text} ${brand.focusRing}`}
              />
              <span className="text-sm font-medium">
                {t("crypto.feeDeducted")}
              </span>
            </label>
            {/* Mode C has no walk-in fee to collect for a partner
                transaction (no counter cash at all) and is never wired for
                the session basket — hidden in both cases; the defensive
                effect above also force-resets a stale selection. */}
            {!forPartner && !activeSession && (
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="radio"
                  name="crypto-receive-fee-mode"
                  data-testid="crypto-fee-mode-separate"
                  checked={feeCollectedSeparately}
                  onChange={() => {
                    setFeeIncluded(false);
                    setFeeCollectedSeparately(true);
                  }}
                  className={`w-4 h-4 border-slate-600 bg-slate-900 ${brand.text} ${brand.focusRing}`}
                />
                <span className="text-sm font-medium">
                  {t("crypto.feeSeparate")}
                </span>
              </label>
            )}
          </div>
        )}

        {/* Totals */}
        {cryptoType === "RECEIVE" ? (
          <>
            <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-700/50">
              <span className="text-slate-300 font-medium">
                {t("crypto.usdtReceivedColon")}
              </span>
              <span className="text-white font-mono font-bold">
                {receiveUsdt.toFixed(2)} USDT
              </span>
            </div>
            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-slate-400">{t("crypto.shopFeeColon")}</span>
              <span
                className={`font-mono font-bold ${fee > 0 ? "text-emerald-400" : "text-slate-500"}`}
              >
                {feeCollectedSeparately && fee > 0
                  ? t("crypto.collectedSeparately")
                  : ""}
                ${fee.toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-slate-300 font-medium">
                {t("crypto.customerPayoutColon")}
              </span>
              <span className="text-white font-mono font-bold">
                ${payout.toFixed(2)}
              </span>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-700/50">
              <span className="text-slate-300 font-medium">
                {t("crypto.usdtSentColon")}
              </span>
              <span className="text-white font-mono font-bold">
                {sendUsdt.toFixed(2)} USDT
              </span>
            </div>
            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-slate-400">
                {t("crypto.shopProfitFeeColon")}
              </span>
              <span
                className={`font-mono font-bold ${fee > 0 ? "text-emerald-400" : "text-slate-500"}`}
              >
                ${fee.toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-slate-300 font-medium">
                {t("crypto.customerPaysColon")}
              </span>
              <span className="text-white font-mono font-bold">
                ${sendTotal.toFixed(2)}
              </span>
            </div>
          </>
        )}
      </div>

      {/* For Partner opt-in — routes this Binance transaction to a
          partner's ledger instead of a walk-in customer. No counter
          payment is ever collected in this mode (backend rejects any IN
          leg); the PaymentSheet below is replaced with a notice. */}
      {!activeSession && (
        <div className="flex flex-wrap items-center gap-3">
          <ForPartnerToggle
            testId="crypto-for-partner-toggle"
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

      {/* Client Name + Phone + Description — Client Name/Phone are hidden
          in partner mode (the backend rejects clientId/clientName once
          partnerMode is "FOR"); Notes stays available for a wallet/ref note. */}
      <div
        className={`grid gap-2 ${forPartner ? "grid-cols-1" : "grid-cols-3"}`}
      >
        {!forPartner && (
          <>
            <div>
              <label
                htmlFor="crypto-client"
                className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
              >
                <User size={12} /> {t("crypto.clientName")}{" "}
                {activeSession && t("crypto.sessionBadge")}
              </label>
              <ClientAutocompleteInput
                id="crypto-client"
                type="text"
                value={cryptoClientName}
                onChange={(v) => {
                  setCryptoClientName(v);
                  if (!v) {
                    setCryptoClientId(null);
                    setCryptoClientPhone("");
                  }
                }}
                onClientSelect={(c) => {
                  setCryptoClientId(c.id);
                  setCryptoClientPhone(c.phone_number || "");
                  setInitialPaymentMethod("CUSTOMER_ACCOUNT");
                  setPaymentInputKey((k) => k + 1);
                }}
                className={`w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
                placeholder={t("crypto.optional")}
              />
            </div>
            <div>
              <label
                htmlFor="crypto-client-phone"
                className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
              >
                <Phone size={12} /> {t("crypto.phone")}
              </label>
              <ClientAutocompleteInput
                id="crypto-client-phone"
                type="tel"
                value={cryptoClientPhone}
                onChange={(v) => {
                  setCryptoClientPhone(v);
                  if (!v) setCryptoClientId(null);
                }}
                onClientSelect={(c) => {
                  setCryptoClientId(c.id);
                  setCryptoClientName(c.full_name);
                  setInitialPaymentMethod("CUSTOMER_ACCOUNT");
                  setPaymentInputKey((k) => k + 1);
                }}
                searchByPhone
                className={`w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white font-mono focus:outline-none ${brand.focusBorder} transition-all`}
                placeholder={t("crypto.registersNewClient")}
              />
            </div>
          </>
        )}
        <div>
          <label
            htmlFor="crypto-description"
            className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
          >
            <Hash size={12} /> {t("crypto.notes")}
          </label>
          <input
            id="crypto-description"
            type="text"
            value={cryptoDescription}
            onChange={(e) => setCryptoDescription(e.target.value)}
            className={`w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none ${brand.focusBorder} transition-all`}
            placeholder={t("crypto.notesPlaceholder")}
          />
        </div>
      </div>

      {/* Spacer */}
      <div className="flex-1" />

      <TransactionTimeOverride
        value={transactionTime}
        onChange={(time) => {
          setTransactionTime(time);
          onTransactionTimeChange?.(time);
        }}
      />

      {/* Sticky Bottom Trigger Bar */}
      <div className="sticky bottom-0 bg-slate-800/95 backdrop-blur-sm rounded-xl border border-slate-700/50 p-3 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div className="leading-tight">
            <div className="text-xs text-slate-400">
              {cryptoType === "RECEIVE"
                ? t("crypto.payoutColon")
                : t("crypto.totalColon")}{" "}
              <span className="text-emerald-400 font-mono font-semibold">
                $
                {cryptoType === "RECEIVE"
                  ? payout.toFixed(2)
                  : sendTotal.toFixed(2)}
              </span>
            </div>
            {lbpEquivalentRate > 0 && parsedAmount > 0 && (
              <div className="text-xs text-slate-500 font-mono">
                ≈{" "}
                {formatNumber(
                  (cryptoType === "RECEIVE" ? payout : sendTotal) *
                    lbpEquivalentRate,
                )}{" "}
                LBP
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                // PFT-3b: a partner transaction bypasses the PaymentSheet AND
                // handleCryptoSubmit entirely — no walk-in customer, no
                // counter cash, so it never opens the sheet or adds to the
                // active session's cart either.
                if (forPartner) {
                  handleForPartnerSubmit();
                  return;
                }
                // Session mode: add to cart directly (basket owns the payment),
                // skipping the PaymentSheet. Non-session: open the PaymentSheet.
                if (activeSession) {
                  handleCryptoSubmit();
                } else {
                  setShowPaymentSheet(true);
                }
              }}
              data-testid="crypto-proceed"
              disabled={submitDisabled}
              className={`px-5 py-2.5 rounded-lg font-bold text-sm transition-all ${
                submitDisabled
                  ? "bg-slate-700 text-slate-300 cursor-not-allowed"
                  : brand.button
              }`}
            >
              {forPartner
                ? t("crypto.submitToPartner")
                : cryptoType === "RECEIVE"
                  ? t("crypto.confirmCashOut")
                  : t("crypto.proceedToPay")}
            </button>
          </div>
        </div>
      </div>

      {/* PaymentSheet is skipped entirely for a partner transaction: it
          collects no cash, so show a short notice instead. */}
      {forPartner ? (
        <ForPartnerNotice testId="crypto-partner-no-payment-notice">
          <Trans
            t={t}
            i18nKey={
              cryptoType === "RECEIVE"
                ? "crypto.partnerNoticeCredited"
                : "crypto.partnerNoticeOwe"
            }
            values={{
              amount: `$${(cryptoType === "RECEIVE" ? payout : sendTotal).toFixed(2)}`,
            }}
            components={{ bold: <span className="font-bold" /> }}
          />
        </ForPartnerNotice>
      ) : (
        <PaymentSheet
          open={showPaymentSheet}
          onClose={() => setShowPaymentSheet(false)}
          onConfirm={handleCryptoSubmit}
          isSubmitting={isSubmitting}
          // LIRA-321: Confirm waits while the "Customer pays" section is
          // over, short, or owes to an account with no client.
          confirmDisabled={customerSectionBlocksSubmit}
          title={
            cryptoType === "RECEIVE"
              ? t("crypto.confirmCashOut")
              : t("sheet.confirmPayment")
          }
          subtitle={
            cryptoType === "RECEIVE"
              ? t("crypto.sheetSubtitleCashOut", {
                  amount: `$${payout.toFixed(2)}`,
                })
              : t("crypto.sheetSubtitleSend", {
                  amount: `$${(sendCustomerPays + sendExtra).toFixed(2)}`,
                })
          }
          accentColor={brand.button}
          confirmLabel={
            cryptoType === "RECEIVE"
              ? t("crypto.confirmCashOutAmount", {
                  amount: `$${payout.toFixed(2)}`,
                })
              : t("sheet.pay", {
                  amount: `$${(sendCustomerPays + sendExtra).toFixed(2)}`,
                })
          }
          summary={
            cryptoType === "RECEIVE"
              ? [
                  ...(cryptoClientName.trim()
                    ? [
                        {
                          label: t("crypto.client"),
                          value: cryptoClientName.trim(),
                        },
                      ]
                    : []),
                  ...(cryptoClientPhone.trim()
                    ? [
                        {
                          label: t("crypto.phone"),
                          value: cryptoClientPhone.trim(),
                        },
                      ]
                    : []),
                  {
                    label: t("crypto.usdtReceived"),
                    value: `${receiveUsdt.toFixed(2)} USDT`,
                  },
                  ...(fee > 0
                    ? [
                        {
                          label: t("crypto.shopFee"),
                          // After the discount (LIRA-269) — what is booked.
                          value: `−$${commission.toFixed(2)}`,
                          color: "text-emerald-400",
                        },
                      ]
                    : []),
                  {
                    label: t("crypto.customerPayout"),
                    value: `$${payout.toFixed(2)}`,
                  },
                ]
              : [
                  ...(cryptoClientName.trim()
                    ? [
                        {
                          label: t("crypto.client"),
                          value: cryptoClientName.trim(),
                        },
                      ]
                    : []),
                  ...(cryptoClientPhone.trim()
                    ? [
                        {
                          label: t("crypto.phone"),
                          value: cryptoClientPhone.trim(),
                        },
                      ]
                    : []),
                  {
                    label: t("crypto.usdtSent"),
                    value: `${sendUsdt.toFixed(2)} USDT`,
                  },
                  ...(fee > 0
                    ? [
                        {
                          label: t("crypto.fee"),
                          // After the discount — what is booked.
                          value: `$${commission.toFixed(2)}`,
                          color: "text-amber-400",
                        },
                      ]
                    : []),
                  ...(sendExtra > 0
                    ? [
                        {
                          label: t("crypto.extra"),
                          value: `+$${sendExtra.toFixed(2)}`,
                          color: "text-emerald-400",
                        },
                      ]
                    : []),
                  {
                    label: t("crypto.customerPays"),
                    value: `$${(sendCustomerPays + sendExtra).toFixed(2)}`,
                  },
                ]
          }
          totalAmount={cryptoType === "RECEIVE" ? payout : sendTotal}
          currency="USD"
          paymentMethods={paymentMethods}
          exchangeRate={exchangeRate}
          onExchangeRateChange={handleSheetRateChange}
          // LIRA-269: on a cash-out the discount comes off the shop's fee
          // and `payout` above already includes it (a payout sheet never
          // subtracts a discount itself).
          adjust={{
            ...(feeDiscount.offered
              ? {
                  discount: {
                    onChange: (dm: Money[]) => {
                      const d = adjustAmount(dm);
                      setDiscount(d);
                      onDiscountChange?.(d);
                    },
                    max: [{ amount: fee, currency: "USD" }],
                  },
                }
              : {}),
            ...(extraOffered
              ? {
                  extra: {
                    onChange: (em: Money[]) => {
                      const e = adjustAmount(em);
                      setExtra(e);
                      onExtraChange?.(e);
                    },
                  },
                }
              : {}),
          }}
          // The client rules, from the ONE builder every recharge window
          // shares (rules 14/22). A cash-out is a payout: no automatic debt;
          // a send puts a shortfall on the client's account, like the other
          // sends and sales on this page.
          {...sheetClient}
          onPaymentChange={(lines) => {
            setSheetPaymentLines(lines);
            onPaymentLinesChange(lines);
          }}
          // A cash-out (RECEIVE) is a payout (owner decisions 2026-10-07):
          // no change (OUT) legs ever; a small shortfall is kept as profit
          // instead (FinancialServiceRepository verifies it).
          {...(cryptoType === "RECEIVE" ? { payer: "payout" as const } : {})}
          {...(onReturnChange && cryptoType !== "RECEIVE"
            ? { onReturnChange }
            : {})}
          {...(onKeptChange ? { onKeptChange } : {})}
          {...(onRoundUpChange && cryptoType === "RECEIVE"
            ? { onRoundUpChange }
            : {})}
          {...(addedChangeOffered ? { onAddedChange } : {})}
          // LIRA-321 (US4): the "Customer pays" section — the USDT line
          // (+ the fee line when paid separately), independent of the payout
          // lines. Two seed lines open it in split mode; one keeps it
          // single. Counted in USD (1 USDT = $1), so a leftover line is USD.
          {...(showCustomerSection
            ? {
                counterFlow: {
                  label: t("crypto.customerPaysSection"),
                  totalAmount: customerTotal,
                  currency: "USD",
                  seedLines: customerSeedLines,
                  // LIRA-413 T037 — no cap = no Discount field: the
                  // "Customer pays" Discount follows the shop's "Allow
                  // discount" switch (as on Exchange).
                  ...(allowDiscount ? { maxForgive: SHORTFALL_MAX.USD } : {}),
                  // USDT for the Binance line, USD/LBP for cash — this
                  // section only; the payout lines stay USD/LBP.
                  currencies: [
                    { code: "USDT", symbol: "USDT" },
                    { code: "USD", symbol: "$" },
                    { code: "LBP", symbol: "LBP" },
                  ],
                  onChange: onCustomerLinesChange,
                  onStateChange: handleCustomerSectionState,
                  // LIRA-336: money above what the customer owes is change
                  // they add (raises "Shop pays").
                  ...(addedChangeOffered ? { allowAddedChange: true } : {}),
                  paymentMethods: customerSectionMethods,
                  requiresClient: true,
                  hasClient: !!sheetClient.hasClient,
                },
              }
            : {})}
        >
          {cryptoClientName.trim() &&
            cryptoClientPhone.trim() &&
            !cryptoClientId && (
              <p className="text-xs text-orange-300/80 px-1">
                {t("crypto.newClientOnConfirm")}
              </p>
            )}
        </PaymentSheet>
      )}

      {/* History Modal */}
      {showHistory && (
        <HistoryModal
          transactions={binanceTransactions.map((tx) => {
            const result: FinancialTransaction = {
              id: tx.id,
              provider: "BINANCE",
              service_type: tx.type,
              amount: tx.amount,
              currency: tx.currency_code,
              cost: 0,
              commission: tx.commission ?? 0,
              client_name: tx.client_name ?? "",
              note: tx.description ?? "",
              paid_by: tx.paid_by ?? undefined,
              created_at: tx.created_at,
              // LIRA-131: without this, HistoryModal's already-wired
              // "Refunded" badge (gated on `tx.is_refunded`) stays dark for
              // every Binance row even after the repository/loadBinanceData
              // fixes — this re-mapping to FinancialTransaction dropped the
              // flag a second time.
              is_refunded: tx.is_refunded ?? 0,
              refunded_at: tx.refunded_at ?? null,
            };
            return result;
          })}
          loadAll={async () =>
            (
              (await api.getOMTHistory("BINANCE", {
                all: true,
              })) as FinancialTransaction[]
            ).map((tx) => ({ ...tx, cost: 0 }))
          }
          provider="Binance"
          onClose={() => setShowHistory(false)}
          onRefresh={loadCryptoData}
          profitLabel={t("crypto.fees")}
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
