import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "@liratek/ui/i18n/format";
import { Ltr } from "@liratek/ui/components/ui/Ltr";
import { X, HandCoins, RefreshCw } from "lucide-react";
import {
  appEvents,
  useApi,
  DecimalInput,
  MultiPaymentInput,
  type PaymentLine,
  type LinesSectionState,
} from "@liratek/ui";
import { useIdempotencyKeyWithReset } from "@/shared/hooks/useIdempotencyKey";
import { HOLD_PICKUP_EPSILON, holdPickupKeptPerCurrency } from "@liratek/core";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import { useSellRate } from "@/hooks/useSellRate";
import { toHoldMoneyLegs } from "@/utils/paymentUtils";
import logger from "@/utils/logger";
import { getApiErrorMessage } from "@/shared/utils/apiErrorMessage";
import {
  holdMoneyLegsHaveMethods,
  holdMoneyMethodOptions,
} from "./holdMoneyMethods";

/** Shape shared by every Hold Money list/active/collect read — the fields
 *  this sheet actually needs. A structural subset so both HoldMoneySection
 *  and the Dashboard card (which each keep their own slightly different
 *  local row type) can pass their row straight through with no mapping. */
export interface HoldMoneyPickupTarget {
  id: number;
  client_name: string;
  remaining_usd: number;
  remaining_lbp: number;
}

interface HoldMoneyPickupSheetProps {
  hold: HoldMoneyPickupTarget;
  onClose: () => void;
  /** Called after a successful pickup — the caller reloads its own list. */
  onCollected: () => void;
}

const EPS_USD = HOLD_PICKUP_EPSILON.USD;
const EPS_LBP = HOLD_PICKUP_EPSILON.LBP;

/**
 * "Return hold" — the shared pickup sheet for Hold Money (LIRA-214,
 * OWNER_NOTES_REMAINING_BUILD.md #24, migration v183). Used by both
 * HoldMoneySection's Active Holds list and the Dashboard's held-money
 * cards, so there is exactly ONE place that builds a pickup payload
 * (rule 22 — never a payload built per call site). Supports a PARTIAL
 * pickup: the two amount fields default to the hold's full remaining
 * balance and are editable down to any smaller nonzero split.
 */
export function HoldMoneyPickupSheet({
  hold,
  onClose,
  onCollected,
}: HoldMoneyPickupSheetProps) {
  const api = useApi();
  // LIRA-401: one key per pickup, renewed after a success, so a double tap or
  // a retry on Confirm pays the customer once.
  const { key: idempotencyKey, reset: resetIdempotencyKey } =
    useIdempotencyKeyWithReset(true);
  const { t } = useTranslation("customServices");
  const { t: tc } = useTranslation("common");
  const { t: tp } = useTranslation("payment");
  const { methods } = usePaymentMethods();
  const { buyRate } = useSellRate();

  const [returnUsd, setReturnUsd] = useState(hold.remaining_usd);
  const [returnLbp, setReturnLbp] = useState(hold.remaining_lbp);
  const [paymentLines, setPaymentLines] = useState<PaymentLine[]>([]);
  // Kept change (owner decision 2026-10-07): a pickup is a PAYOUT — handing
  // out the round figure (held $50.12, hands $50) keeps the leftover as shop
  // profit, under $1 / 100,000 LBP, reported by MultiPaymentInput (ONE-
  // currency pickups only — see `twoCurrencyKept` below).
  const [keptChange, setKeptChange] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // LIRA-334 — payout round-up: handing out a little MORE than is returned
  // (held $50.90, hands $51) books the difference as change rounding.
  // ONE-currency pickups only (the cap and the claim are in that currency);
  // the sheet is always a payout, so (like `keptChange`) no mode flag.
  const [roundUp, setRoundUp] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // LIRA-336 — change the customer adds (ONE-currency pickups only): held
  // $197, the customer hands over $3 and gets a round $200. The optional
  // "Customer gives change" section's lines, its balance (over the cap or an
  // account line = overpaid, which blocks Confirm) and the claim in the
  // pickup's currency reported by MultiPaymentInput.
  const [customerLines, setCustomerLines] = useState<PaymentLine[]>([]);
  const [customerState, setCustomerState] = useState<LinesSectionState | null>(
    null,
  );
  const [addedChange, setAddedChange] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  const [effectiveRate, setEffectiveRate] = useState<number | undefined>(
    undefined,
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Owner answer #24: cash from any drawer + the shop's own wallets — no
  // customer account, no gift card. HOLD_MONEY_METHODS is the SAME allow-
  // list the server enforces (packages/core/src/validators/holdMoney.ts),
  // imported rather than re-typed (rule 14).
  // Cash alone while the list loads, so the dropdown is never empty
  // (shop-day 2026-10-16).
  const allowedMethods = useMemo(
    () => holdMoneyMethodOptions(methods),
    [methods],
  );

  // ONE-currency pickup: MultiPaymentInput reports the kept change (payout
  // mode, capped, in that currency) via `onKeptChange`.
  // TWO-currency pickup (owner decision 2026-10-07): kept per currency, NO
  // cap. MultiPaymentInput cannot report that — its payout kept logic owes a
  // single `totalAmountCurrency` and is capped — so `onKeptChange` is not
  // wired and the sheet derives it from its own payout lines vs the amounts
  // being returned, with the SAME helper the server verifies the claim with
  // (`holdPickupKeptPerCurrency`, rule 14). A cross-currency payout (more of
  // one currency handed than is returned in it) claims nothing and is
  // reconciled exactly, as before. Any stale one-currency figure is ignored.
  const pickupCurrency: "USD" | "LBP" | null =
    returnUsd > EPS_USD && returnLbp > EPS_LBP
      ? null
      : returnLbp > EPS_LBP
        ? "LBP"
        : "USD";
  // Built ONCE and used for both the kept math and the payload (rule 22).
  const payoutLegs = useMemo(
    () => toHoldMoneyLegs(paymentLines),
    [paymentLines],
  );
  const twoCurrencyKept = useMemo(() => {
    if (pickupCurrency !== null || payoutLegs.length === 0) return null;
    const k = holdPickupKeptPerCurrency(
      { usd: returnUsd, lbp: returnLbp },
      payoutLegs,
    );
    if (k.overUsd || k.overLbp) return null;
    if (k.keptUsd < EPS_USD && k.keptLbp < EPS_LBP) return null;
    return { usd: k.keptUsd, lbp: k.keptLbp };
  }, [pickupCurrency, payoutLegs, returnUsd, returnLbp]);
  const keptToSend = pickupCurrency ? keptChange : twoCurrencyKept;
  // A two-currency pickup never claims a round-up — any stale one-currency
  // figure is ignored (the server refuses a claim there).
  const roundUpToSend = pickupCurrency ? roundUp : null;
  // LIRA-336 — the customer's lines and the claim travel together or not at
  // all: one-currency pickups only, non-zero lines only (opening the section
  // seeds a 0 CASH line), and only with a positive claim — so stale lines
  // from a section the box has since dropped never reach the server.
  const customerPayments = useMemo(
    () =>
      customerLines
        .filter((l) => l.amount > 0)
        .map((l) => ({
          method: l.method,
          currencyCode: l.currencyCode,
          amount: l.amount,
        })),
    [customerLines],
  );
  const addedChangeToSend =
    pickupCurrency &&
    addedChange &&
    (addedChange.usd > 0 || addedChange.lbp > 0) &&
    customerPayments.length > 0
      ? addedChange
      : null;
  const customerSectionBlocked =
    pickupCurrency !== null && !!customerState?.overpaid;
  // The payment box remounts whenever this key changes (its section comes
  // back closed and reports nothing on the way out), so the customer
  // section's last lines/state/claim are cleared with it — a stale
  // "overpaid" would otherwise block Confirm with the section closed.
  const paymentBoxKey = `${returnUsd}-${returnLbp > 0 ? "lbp" : "no-lbp"}-${pickupCurrency ?? "mixed"}`;
  useEffect(() => {
    setCustomerLines([]);
    setCustomerState(null);
    setAddedChange(null);
  }, [paymentBoxKey]);

  const isPartial =
    returnUsd < hold.remaining_usd - EPS_USD ||
    returnLbp < hold.remaining_lbp - EPS_LBP;

  // Never submit a leg with an empty / unoffered method.
  const canSubmit =
    !isSubmitting &&
    !customerSectionBlocked &&
    (returnUsd > EPS_USD || returnLbp > EPS_LBP) &&
    holdMoneyLegsHaveMethods(paymentLines, allowedMethods);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setIsSubmitting(true);
    try {
      // ONE payload (rule 22). A payout never sends OUT (change) legs.
      const res = await api.holdMoney.collect(
        {
          id: hold.id,
          usd_amount: returnUsd,
          lbp_amount: returnLbp,
          payments: payoutLegs,
          exchange_rate: effectiveRate ?? buyRate,
          ...(keptToSend && (keptToSend.usd > 0 || keptToSend.lbp > 0)
            ? {
                kept_change_usd: keptToSend.usd,
                kept_change_lbp: keptToSend.lbp,
              }
            : {}),
          ...(roundUpToSend && (roundUpToSend.usd > 0 || roundUpToSend.lbp > 0)
            ? {
                rounding_given_usd: roundUpToSend.usd,
                rounding_given_lbp: roundUpToSend.lbp,
              }
            : {}),
          ...(addedChangeToSend
            ? {
                customerPayments,
                added_change_usd: addedChangeToSend.usd,
                added_change_lbp: addedChangeToSend.lbp,
              }
            : {}),
        },
        { idempotencyKey },
      );
      if (res.success) {
        resetIdempotencyKey();
        appEvents.emit(
          "notification:show",
          isPartial
            ? t("pickup.returnedPart", { name: hold.client_name })
            : t("pickup.returnedAll", { name: hold.client_name }),
          "success",
        );
        appEvents.emit("holdMoney:changed");
        onCollected();
        onClose();
      } else {
        appEvents.emit(
          "notification:show",
          res.error ?? t("pickup.failed"),
          "error",
        );
      }
    } catch (err) {
      // LIRA-247: a thrown ApiError used to be discarded in favor of this
      // hardcoded string.
      logger.error("[HoldMoney] pickup failed", err);
      appEvents.emit(
        "notification:show",
        getApiErrorMessage(err, t("pickup.failed")),
        "error",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="hold-money-pickup-sheet"
    >
      <div
        className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl"
        role="presentation"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-4">
          <div>
            <h3 className="text-xl font-bold text-white">
              {t("pickup.title", { name: hold.client_name })}
            </h3>
            <div className="text-xs text-slate-400 mt-1">
              {t("pickup.stillHeld")}{" "}
              {hold.remaining_usd > EPS_USD && (
                <span className="font-mono text-orange-300">
                  ${hold.remaining_usd.toFixed(2)}
                </span>
              )}
              {hold.remaining_usd > EPS_USD && hold.remaining_lbp > EPS_LBP
                ? " + "
                : ""}
              {hold.remaining_lbp > EPS_LBP && (
                <span className="font-mono text-orange-300">
                  {formatNumber(hold.remaining_lbp)} LBP
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white transition-colors"
            aria-label={tc("actions.close")}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-orange-400/5 border border-orange-400/20 space-y-3">
            <span className="block text-xs font-medium text-orange-400 uppercase tracking-wider">
              {t("pickup.amountToReturn")}
            </span>
            <p className="text-[11px] text-slate-500">
              {t("pickup.amountHint")}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="pickup-usd"
                  className="block text-[10px] text-slate-500 mb-1 uppercase"
                >
                  USD
                </label>
                <DecimalInput
                  id="pickup-usd"
                  value={returnUsd}
                  onChange={(v) =>
                    setReturnUsd(Math.max(0, Math.min(v, hold.remaining_usd)))
                  }
                  decimals={2}
                  className="w-full bg-slate-900/80 border border-slate-700 rounded-lg px-3 py-2.5 text-white font-mono text-sm focus:ring-2 focus:ring-orange-500 outline-none transition-all"
                  placeholder="0.00"
                  data-testid="hold-pickup-usd"
                />
              </div>
              <div>
                <label
                  htmlFor="pickup-lbp"
                  className="block text-[10px] text-slate-500 mb-1 uppercase"
                >
                  LBP
                </label>
                <DecimalInput
                  id="pickup-lbp"
                  value={returnLbp}
                  onChange={(v) =>
                    setReturnLbp(Math.max(0, Math.min(v, hold.remaining_lbp)))
                  }
                  className="w-full bg-slate-900/80 border border-slate-700 rounded-lg px-3 py-2.5 text-white font-mono text-sm focus:ring-2 focus:ring-orange-500 outline-none transition-all"
                  placeholder="0"
                  data-testid="hold-pickup-lbp"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 uppercase tracking-wider mb-1.5">
              {t("pickup.paidOutVia")}
            </label>
            <MultiPaymentInput
              key={paymentBoxKey}
              totals={[
                ...(returnUsd > EPS_USD
                  ? [{ amount: returnUsd, currency: "USD" }]
                  : []),
                ...(returnLbp > EPS_LBP
                  ? [{ amount: returnLbp, currency: "LBP" }]
                  : []),
              ]}
              payer="payout"
              currency={pickupCurrency ?? "USD"}
              totalAmountCurrency={pickupCurrency ?? "USD"}
              onChange={setPaymentLines}
              {...(pickupCurrency
                ? {
                    change: {
                      onKept: (k: { usd: number; lbp: number } | null) =>
                        setKeptChange(k ? { usd: k.usd, lbp: k.lbp } : null),
                    },
                    payout: {
                      onRoundUp: (r: { usd: number; lbp: number } | null) =>
                        setRoundUp(r ? { usd: r.usd, lbp: r.lbp } : null),
                      onAddedChange: setAddedChange,
                    },
                    counterFlow: {
                      label: tp("counterFlow.customerGivesChange"),
                      optional: true,
                      allowAddedChange: true,
                      totalAmount: 0,
                      currency: pickupCurrency,
                      onChange: setCustomerLines,
                      onStateChange: setCustomerState,
                      paymentMethods: allowedMethods,
                    },
                  }
                : {})}
              showDiscount={false}
              paymentMethods={allowedMethods}
              currencies={[
                { code: "USD", symbol: "$" },
                { code: "LBP", symbol: "LBP" },
              ]}
              rate={{ value: buyRate, onChange: setEffectiveRate, side: "buy" }}
              label={t("pickup.payoutLabel")}
            />
          </div>

          {twoCurrencyKept && (
            <p
              className="text-xs text-emerald-400"
              data-testid="hold-pickup-kept-note"
            >
              {t("pickup.keeping")}{" "}
              <Ltr>
                {[
                  twoCurrencyKept.usd >= EPS_USD
                    ? `$${twoCurrencyKept.usd.toFixed(2)}`
                    : null,
                  twoCurrencyKept.lbp >= EPS_LBP
                    ? `${formatNumber(twoCurrencyKept.lbp)} LBP`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" + ")}
              </Ltr>{" "}
              {isPartial ? t("pickup.asProfitPart") : t("pickup.asProfitAll")}
            </p>
          )}

          <div className="pt-2 flex gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="flex-1 py-3 rounded-xl font-bold text-slate-400 hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-50"
            >
              {tc("actions.cancel")}
            </button>
            <button
              type="button"
              data-testid="hold-money-pickup-submit"
              onClick={handleSubmit}
              disabled={!canSubmit}
              className="flex-1 py-3 rounded-xl font-bold text-white shadow-lg shadow-orange-900/20 active:scale-95 transition-all bg-orange-600 hover:bg-orange-500 disabled:bg-slate-700 disabled:text-slate-500 disabled:shadow-none flex items-center justify-center gap-2"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw size={16} className="animate-spin" />{" "}
                  {t("hold.processingEllipsis")}
                </>
              ) : (
                <>
                  <HandCoins size={16} />
                  {isPartial ? t("pickup.returnPart") : t("pickup.returnHold")}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default HoldMoneyPickupSheet;
