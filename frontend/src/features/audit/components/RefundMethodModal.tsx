import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "@liratek/ui/i18n/format";
import {
  CounterpartySettleModal,
  type LinesSectionState,
  type PaymentLine,
} from "@liratek/ui";
import type { Money } from "@liratek/ui";
import {
  SHORTFALL_MAX,
  type RefundAddedChangeInput,
  type RefundAdjustInput,
  type RefundKeptChangeInput,
} from "@liratek/core";
import type { TransactionPaymentLeg } from "../cashFlow";
import {
  buildDefaultRefundLines,
  buildUnitExtras,
  linesMatchDefault,
  netByCurrency,
  toRefundLegs,
  validateRefundKeptChange,
  validateRefundValue,
  type RefundLegOverride,
  type RefundUnitExtraOverride,
  type UnitFlagState,
} from "../refundLegOverride";

/** A linked phone unit the refund UI can flag — LIRA-143 Phase 6b. Only the
 *  fields the modal actually renders; `ProductUnitDto` (@/api/backendApi)
 *  and `ProductUnit` (features/inventory/hooks/useProductUnits) both carry
 *  strictly more fields and are structurally assignable here. */
export interface RefundableUnit {
  id: number;
  imei: string;
}

/** LIRA-232 (SESSION_ITEM_REFUND_PLAN.md §2 owner decision #3 / §4) — how much
 *  of a customer's outstanding session-basket account charge this refund
 *  cancels FIRST, before any drawer-affecting money is handed back. Both
 *  fields are non-negative; the modal shows whichever is non-zero (one or
 *  both currencies — a mixed-currency basket can reduce both at once). */
export interface AccountReductionInfo {
  usd: number;
  lbp: number;
  /** e.g. "amir" — the customer whose account balance drops. Falls back to
   *  a generic "the customer" when omitted. */
  clientLabel?: string;
}

export interface RefundMethodModalProps {
  /** The original transaction's structured customer-cash legs — `row.payments`
   *  (LIRA-064's `getRecent` field), NEVER `row.account_payments`
   *  (CUSTOMER_ACCOUNT never moves a drawer, so it is out of scope for a
   *  method-override return). May be empty when `units` is non-empty (a
   *  CUSTOMER_ACCOUNT-only phone sale with no drawer legs to override) —
   *  the caller falls back to the plain confirm()-based refund only when
   *  BOTH `legs` and `units` are empty. */
  legs: TransactionPaymentLeg[];
  /** Phase 6b — phone units linked to the sale being refunded
   *  (`productUnits.getForSaleItems`). Empty/omitted renders no "Returned
   *  phones" section at all, same as before this ticket. */
  units?: RefundableUnit[];
  /** LIRA-232 — when set, renders a read-only line ABOVE the payment lines
   *  ("Reduces amir's account by $1,500") showing how much of the customer's
   *  session-basket account charge this refund cancels first. Omitted (the
   *  default) renders no such line — every existing caller (LIRA-078/
   *  LIRA-231 POS + Transactions-page refunds, neither of which is
   *  session-account-aware) is unaffected. */
  accountReduction?: AccountReductionInfo;
  /** Active, drawer-affecting payment methods only (CUSTOMER_ACCOUNT/GIFT_CARD
   *  excluded) — usePaymentMethods().drawerAffectingMethods. */
  paymentMethods: Array<{ code: string; label: string }>;
  /**
   * LIRA-236 — the rate the popup OPENS with: the caller's `bookedRate`
   * (the sale's/transaction's own recorded rate, or the day's rate when
   * nothing was recorded — see `bookedRateSource`). No longer cosmetic: it
   * seeds MultiPaymentInput's own editable rate field
   * (`rate.onChange`/`rate.onTyped`), which now drives BOTH the
   * account-reduction math upstream (via this modal's own `onRateChange`
   * prop below) and the value-based currency-mix matching that replaced the
   * old per-currency equality check (`validateRefundValue`,
   * refundLegOverride.ts). Falls back to MultiPaymentInput's own default
   * (89000) when the caller has nothing better, same as before.
   */
  exchangeRate: number;
  /** LIRA-236 — provenance of `exchangeRate` (the popup's default/booked
   *  rate). `"fallback"` renders a small note explaining that no rate was
   *  recorded for this sale/transaction and today's rate was used instead.
   *  Omitted renders no note (same as `"sale"`/`"transaction"`) — every
   *  caller that doesn't yet compute this is unaffected. */
  bookedRateSource?: "sale" | "transaction" | "fallback";
  /** LIRA-236 F15 — what kind of row the fallback note calls this ("No rate
   *  was recorded for this ___"). "sale" for the POS SaleDetailModal
   *  callers, "transaction" (the default) for the Transactions-page/generic
   *  callers — never hardcoded inside the note itself. */
  entityLabel?: "sale" | "transaction";
  /** LIRA-236 — fires whenever the operator EDITS the rate field (never on
   *  mount/prop-resync — mirrors MultiPaymentInput's own `rate.onTyped`).
   *  A session-refund caller uses this to debounce a re-preview at the new
   *  rate (account reduction + remainder legs). Omitted by a caller with
   *  nothing rate-dependent to re-fetch. */
  onRateChange?: (rate: number) => void;
  /** Owner decision 2026-10-07 — refund kept change: this refund may hand
   *  back a little less cash than owed (under $1 / 100,000 LBP, same
   *  currency, cash only) and the shop keeps the leftover as profit. The
   *  caller decides from the refunded row's type
   *  (`REFUND_KEPT_CHANGE_TYPES`, the server's own list) — and only a
   *  caller whose transport carries the kept amount may pass `true`.
   *  Default false: the exact amount is required, as before. */
  allowKeptChange?: boolean;
  /** LIRA-342 (owner decision 2026-10-25) — offer "+ Customer gives change":
   *  the customer hands back change they got in another currency (e.g. the
   *  250,000 LBP of a $55 sale) and the shop hands back that much more
   *  (the full $55). Shown only when the hand-back is ONE USD/LBP currency
   *  and no customer account is being reduced; only a caller whose
   *  transport carries `addedChange` may pass `true`. Default false. */
  allowAddedChange?: boolean;
  /** LIRA-373 (owner decision 2026-11-05) — refund by exact reversal only
   *  (the caller decides from the row's type, `isSettlementTransactionType`).
   *  The original legs are shown one per line, read-only — no method or
   *  amount to change, no change folding, no kept/added change — and Confirm
   *  sends NO override, so the server negates each leg in its own drawer. */
  exactReversal?: boolean;
  /** LIRA-412 — offer a refund Discount: hand back less, and the shop keeps
   *  the difference as profit. The server allows it only for
   *  `REFUND_KEPT_CHANGE_TYPES` (the caller decides from the row's type),
   *  and only a caller whose transport carries `refundDiscount` may pass
   *  `true`. The shop switch can still hide it. Default false. */
  allowRefundDiscount?: boolean;
  /** LIRA-412 — offer a refund Extra: hand back more, booked as an expense.
   *  Only a caller whose transport carries `refundExtra` may pass `true`.
   *  The shop switch can still hide it. Default false. */
  allowRefundExtra?: boolean;
  /** Why the refund is exact only — picks the subtitle (default settlement). */
  exactReason?: "settlement" | "binance";
  /** LIRA-381 — `from_customer`: refunding a basket PAYOUT (a loto prize, a
   *  cash-out): the customer pays the money back. The window reads "Customer
   *  pays back", its lines are what the customer hands over (the caller
   *  passes methods incl. the customer's account), and kept / added change
   *  are never offered. Default `to_customer` — unchanged for every caller. */
  direction?: "to_customer" | "from_customer";
  isSubmitting?: boolean;
  onCancel: () => void;
  /**
   * `refundLegs === undefined` means the operator changed nothing from the
   * pre-filled default — the caller must call `refundTransaction(id)` with NO
   * override so an untouched confirm stays byte-identical to the
   * pre-LIRA-078 behavior (mirrors the original legs verbatim).
   *
   * `unitExtras` (Phase 6b) is passed as a SECOND argument only when at
   * least one linked unit was actually touched (`buildUnitExtras` returned
   * non-`undefined`) — when there is nothing to report, `onConfirm` is
   * called with just the one argument, so a caller/test that never passes
   * `units` sees the EXACT pre-Phase-6b call shape.
   *
   * `exchangeRate` (LIRA-236) is passed as a THIRD argument whenever
   * `refundLegs` is a real override (non-`undefined`) — the rate the popup
   * was showing at confirm time, so the server can validate the override's
   * TOTAL VALUE at that rate instead of the old per-currency rule. An
   * untouched confirm (`refundLegs === undefined`) never sends a rate
   * either, matching "today's default behaviour is unchanged".
   *
   * `keptChange` (owner decision 2026-10-07) is a FOURTH argument, passed
   * only when the shop keeps a leftover (always alongside a real
   * `refundLegs` override and the rate). Field names are the core schema's
   * (`refundKeptChangeSchema`).
   *
   * `addedChange` (LIRA-342) is a FIFTH argument, passed only when the
   * customer gave change back (always with a real `refundLegs` override and
   * the rate; `keptChange` is then `undefined` — the two never combine).
   * Shape is the core schema's (`refundAddedChangeSchema`).
   *
   * `adjust` (LIRA-412) is a SIXTH argument, passed only when the cashier
   * typed a refund Discount or Extra (always with a real `refundLegs`
   * override and the rate; `keptChange` / `addedChange` are then
   * `undefined` — the server refuses them together). Shape is the core
   * schema's (`refundAdjustSchema`).
   */
  onConfirm: (
    refundLegs: RefundLegOverride[] | undefined,
    unitExtras?: RefundUnitExtraOverride[],
    exchangeRate?: number,
    keptChange?: RefundKeptChangeInput,
    addedChange?: RefundAddedChangeInput,
    adjust?: RefundAdjustInput,
  ) => void;
}

/** LIRA-412 — the box's Discount / Extra report (Money[]) as the schema's
 *  `{ usd, lbp }` amount; null when nothing was typed. */
function usdLbpOrNull(list: Money[]): { usd: number; lbp: number } | null {
  let usd = 0;
  let lbp = 0;
  for (const m of list) {
    if (m.currency === "USD") usd += m.amount;
    else if (m.currency === "LBP") lbp += m.amount;
  }
  return usd > 0 || lbp > 0 ? { usd, lbp } : null;
}

/**
 * LIRA-078 — refund tender-selection modal. Wraps the shared
 * `CounterpartySettleModal` + `MultiPaymentInput` (same pattern as the Debts
 * repayment modal) so the operator can choose which drawer(s)/method(s) a
 * refund pays back through, instead of the money always mirroring the
 * original payment legs.
 *
 * Money contract: MultiPaymentInput has no native read-only-amount mode, so
 * amounts are "validated-equal" instead of hard-locked — the Confirm button
 * is disabled until the chosen legs check out (mirroring the backend's own
 * hard-reject check, which remains the real authority).
 *
 * LIRA-236 — the check is now VALUE-based, at the popup's own (editable)
 * rate (`validateRefundValue`, refundLegOverride.ts), not per-currency
 * equality: any currency mix whose total value matches the refund is
 * accepted, replacing the original LIRA-078 "same currency, same amount"
 * rule.
 */
export function RefundMethodModal({
  legs,
  units = [],
  accountReduction,
  paymentMethods,
  exchangeRate,
  bookedRateSource,
  entityLabel = "transaction",
  onRateChange,
  allowKeptChange = false,
  allowAddedChange = false,
  exactReversal = false,
  allowRefundDiscount = false,
  allowRefundExtra = false,
  exactReason = "settlement",
  direction = "to_customer",
  isSubmitting = false,
  onCancel,
  onConfirm,
}: RefundMethodModalProps) {
  // Labels only: nothing translated here reaches `onConfirm`'s arguments.
  const { t } = useTranslation("audit");
  const { t: tp } = useTranslation("payment");
  // Computed once from the legs snapshot the caller passed in when opening
  // this modal — stable for the lifetime of one refund attempt.
  const originalNet = useMemo(() => netByCurrency(legs), [legs]);
  const selectableMethodCodes = useMemo(
    () => paymentMethods.map((m) => m.code),
    [paymentMethods],
  );
  // LIRA-342 — the pre-fill is the NET value in the currency the customer
  // paid (change given in another currency folded in at the popup's opening
  // rate). `mirrorDefaults` is the old one-line-per-currency mirror of the
  // original legs: an untouched confirm sends NO override only when the
  // lines still equal THAT (the server's default reversal mirrors the legs
  // verbatim). A folded pre-fill differs from the mirror, so confirming it
  // untouched sends it as a real override.
  const mirrorDefaults = useMemo(
    () => buildDefaultRefundLines(legs, selectableMethodCodes),
    [legs, selectableMethodCodes],
  );
  // A net value of ~0 (an even exchange) folds to nothing — keep showing
  // the mirror then, so the reversal stays visible and editable.
  const defaults = useMemo(() => {
    const folded = buildDefaultRefundLines(
      legs,
      selectableMethodCodes,
      exchangeRate,
    );
    return folded.length > 0 ? folded : mirrorDefaults;
  }, [legs, selectableMethodCodes, exchangeRate, mirrorDefaults]);
  // Phase 6b: a sale refunded entirely on CUSTOMER_ACCOUNT has NO
  // drawer-affecting legs at all — `defaults` (and therefore the payment
  // section) is legitimately empty. Gate the MultiPaymentInput/"Returning"
  // rendering AND the confirm-disabled rule on this, so a units-only refund
  // (no legs, but linked phones to flag) can still be confirmed.
  const hasLegsToOverride = !exactReversal && defaults.length > 0;
  // Owner decision 2026-10-07 — refund kept change needs a refund in ONE
  // currency (the server refuses a mixed one); MultiPaymentInput's payout
  // mode then reports the small shortfall it keeps.
  const fromCustomer = direction === "from_customer";
  const keptEligible =
    !exactReversal && !fromCustomer && allowKeptChange && defaults.length === 1;
  const refundCurrency = defaults[0]?.currencyCode ?? "USD";
  // LIRA-342 — "+ Customer gives change": one USD/LBP hand-back currency
  // (the server's rule), and never while a customer account is reduced.
  const addedEligible =
    !exactReversal &&
    !fromCustomer &&
    allowAddedChange &&
    defaults.length === 1 &&
    !(
      accountReduction &&
      (accountReduction.usd > 0 || accountReduction.lbp > 0)
    );
  // LIRA-412 — refund Discount / Extra: one USD/LBP hand-back currency (the
  // server values it at the refund's rate), never on an exact reversal or a
  // refund the customer pays back. Capped at the ONE shared cap, in that
  // currency; the box hides a side the shop switch turns off.
  const adjustCurrency: "USD" | "LBP" | null =
    refundCurrency === "USD" || refundCurrency === "LBP"
      ? refundCurrency
      : null;
  const adjustBase =
    !exactReversal &&
    !fromCustomer &&
    defaults.length === 1 &&
    adjustCurrency != null;
  const discountOffered = adjustBase && allowRefundDiscount;
  const extraOffered = adjustBase && allowRefundExtra;
  const adjustCap: Money[] = adjustCurrency
    ? [{ currency: adjustCurrency, amount: SHORTFALL_MAX[adjustCurrency] }]
    : [];
  // The ONE shared cap (LIRA-310, owner decision 2026-10-11: up to AND
  // including it — `isWithinShortfallMax`, which both MultiPaymentInput's
  // payout keep and resolveKeptChange apply), in the refund's one currency —
  // never hand-typed.
  const keptCapText =
    refundCurrency === "LBP"
      ? `${formatNumber(SHORTFALL_MAX.LBP)} LBP`
      : `$${formatNumber(SHORTFALL_MAX.USD)}`;

  const totals: Money[] = useMemo(
    () => defaults.map((d) => ({ currency: d.currencyCode, amount: d.amount })),
    [defaults],
  );
  const initialLines = useMemo(
    () =>
      defaults.map((d) => ({
        method: d.method,
        currencyCode: d.currencyCode,
        amount: d.amount,
      })),
    [defaults],
  );

  const [currentLines, setCurrentLines] = useState<PaymentLine[]>([]);
  const [unitFlags, setUnitFlags] = useState<Record<number, UnitFlagState>>({});
  // LIRA-236 — the popup's CURRENT rate, mirroring MultiPaymentInput's own
  // effective rate (seeded from `exchangeRate`, the caller's `bookedRate`;
  // kept in sync via `rate.onChange` below, which MPI fires on mount,
  // on every user edit, AND whenever its own `rate.value` prop resyncs —
  // see MultiPaymentInput.tsx). Used for value-based matching and forwarded
  // on confirm.
  const [currentRate, setCurrentRate] = useState<number>(exchangeRate);
  // LIRA-236 F2 — true once the operator has GENUINELY edited the rate field
  // (mirrors MPI's own `rate.onTyped` contract: never fires on mount/prop
  // resync). A ref, not state: it only gates a value read inside
  // `handleConfirm`'s click handler, never something the render needs to
  // react to. Comparing `currentRate` against the caller's live `exchangeRate`
  // PROP instead would look reasonable but is NOT equivalent — the session
  // caller's own `bookedRate` state gets overwritten to match the typed rate
  // once the debounced re-preview resolves (`useSessionItemRefund.changeRate`
  // sets `bookedRate: rate`), which would silently resync the prop back to
  // `currentRate` and make a real edit look untouched again. This ref is
  // immune to that resync — it is set exactly once, the moment the operator
  // types, and nothing after can clear it.
  const rateWasTouchedRef = useRef(false);
  // What MultiPaymentInput (payout mode) reports the shop keeps — null when
  // the lines cover the refund, or the shortfall is not a small leftover.
  const [kept, setKept] = useState<{ usd: number; lbp: number } | null>(null);
  // LIRA-342 — the customer's own lines in "Customer gives change" and what
  // MultiPaymentInput reports they add (in the hand-back currency).
  const [givesLines, setGivesLines] = useState<PaymentLine[]>([]);
  // Over the $5 / 450,000 LBP cap the section shows as overpaid and the
  // claim drops — Confirm stays disabled until it is fixed or closed.
  const [givesOverpaid, setGivesOverpaid] = useState(false);
  const [added, setAdded] = useState<{ usd: number; lbp: number } | null>(null);
  // LIRA-412 — what the box's Discount / Extra line reports (Money[]).
  const [discountMoney, setDiscountMoney] = useState<Money[]>([]);
  const [extraMoney, setExtraMoney] = useState<Money[]>([]);

  const overrideLines = toRefundLegs(currentLines);
  const activeDiscount = discountOffered ? usdLbpOrNull(discountMoney) : null;
  const activeExtra = extraOffered ? usdLbpOrNull(extraMoney) : null;
  const adjustActive = activeDiscount != null || activeExtra != null;
  // The customer's lines and the claim travel together or not at all: only
  // non-zero lines (opening the section seeds a 0 line), only with a claim.
  const givesPayments = givesLines
    .filter((l) => l.amount > 0)
    .map((l) => ({
      method: l.method,
      currencyCode: l.currencyCode,
      amount: l.amount,
    }));
  const activeAdded =
    addedEligible &&
    added &&
    (added.usd > 0 || added.lbp > 0) &&
    givesPayments.length > 0
      ? added
      : null;
  // Kept change and added change never combine — nor with a refund
  // Discount / Extra (the server refuses both on one refund).
  const reportedKept =
    keptEligible && !activeAdded && !adjustActive ? kept : null;
  const adjustWithChange = adjustActive && activeAdded != null;
  // Payout mode reports ANY small shortfall, including a cross-currency
  // refund that is a cent or two short — which the value check has always
  // accepted (LIRA-236 tolerance). So the kept report is used only when it
  // is keepable (cash or wallet lines — `paymentMethods` is drawer-affecting
  // only — in the refund currency); otherwise the plain check decides, and
  // the method/currency reason shows only when that fails too.
  const keptError = validateRefundKeptChange(
    overrideLines,
    refundCurrency,
    reportedKept,
    selectableMethodCodes,
  );
  const activeKept = keptError == null ? reportedKept : null;
  // A Discount lowers the target exactly like kept change and an Extra
  // raises it exactly like added change (the server's own value check), and
  // neither ever combines with those — so they take the same two slots.
  const plainError = validateRefundValue(
    overrideLines,
    originalNet,
    currentRate,
    activeKept ?? activeDiscount,
    activeAdded ?? activeExtra,
  );
  const validationError = adjustWithChange
    ? t("refundModal.adjustWithChange")
    : plainError == null
      ? null
      : (keptError ?? plainError);
  const isDefault =
    !activeAdded &&
    !adjustActive &&
    linesMatchDefault(overrideLines, mirrorDefaults);

  const methodLabel = (code: string): string =>
    paymentMethods.find((m) => m.code === code)?.label ?? code;

  // Display only — the payload is built from `overrideLines`, never this text.
  const returningText = overrideLines
    .map((l) =>
      t("refundModal.via", {
        amount:
          l.currencyCode === "USD"
            ? `$${formatNumber(l.amount)}`
            : `${formatNumber(l.amount)} LBP`,
        method: methodLabel(l.method),
      }),
    )
    .join(" + ");

  const setKeptFromMpi = (next: { usd: number; lbp: number } | null): void => {
    setKept(next ? { usd: next.usd, lbp: next.lbp } : null);
  };

  const getUnitFlag = (unitId: number): UnitFlagState =>
    unitFlags[unitId] ?? { isDefective: false };

  const setUnitFlag = (unitId: number, patch: Partial<UnitFlagState>) => {
    setUnitFlags((prev) => ({
      ...prev,
      [unitId]: { ...getUnitFlag(unitId), ...patch },
    }));
  };

  const handleConfirm = () => {
    if (exactReversal) {
      onConfirm(undefined);
      return;
    }
    const finalLegs = isDefault ? undefined : overrideLines;
    const unitExtras = buildUnitExtras(
      units.map((u) => u.id),
      unitFlags,
    );
    // LIRA-236 — the rate rides alongside a REAL override (finalLegs
    // defined), matching "today's default behaviour is unchanged"
    // (REFUND_EXCHANGE_RATE_PLAN.md §3) for an untouched confirm. F2 fix
    // (round-2/final review, HIGH): it ALSO rides whenever the operator
    // genuinely typed a new rate, even when the resulting line set still
    // equals the (possibly re-previewed) default — e.g. a same-currency
    // single line, which a rate edit alone never changes, so `isDefault`
    // stays true. Omitting the rate there used to silently apply the
    // server's OLD booked rate instead of the one just typed. Only pass the
    // trailing argument(s) that are actually present — see the prop doc
    // comment for why this keeps a caller that supplies neither `units` nor
    // a touched rate seeing the EXACT pre-LIRA-236 call shape (rule 24's own
    // guard, "untouched default sends no override").
    const rateArg =
      finalLegs !== undefined || rateWasTouchedRef.current
        ? currentRate
        : undefined;
    const keptArg: RefundKeptChangeInput | undefined =
      finalLegs !== undefined &&
      activeKept &&
      (activeKept.usd > 0 || activeKept.lbp > 0)
        ? { kept_change_usd: activeKept.usd, kept_change_lbp: activeKept.lbp }
        : undefined;
    const addedArg: RefundAddedChangeInput | undefined =
      finalLegs !== undefined && activeAdded
        ? {
            added_change_usd: activeAdded.usd,
            added_change_lbp: activeAdded.lbp,
            customerPayments: givesPayments,
          }
        : undefined;
    const adjustArg: RefundAdjustInput | undefined =
      finalLegs !== undefined && !activeAdded
        ? activeDiscount
          ? { refundDiscount: activeDiscount }
          : activeExtra
            ? { refundExtra: activeExtra }
            : undefined
        : undefined;
    if (adjustArg !== undefined) {
      onConfirm(finalLegs, unitExtras, rateArg, undefined, undefined, adjustArg);
    } else if (addedArg !== undefined) {
      onConfirm(finalLegs, unitExtras, rateArg, undefined, addedArg);
    } else if (keptArg !== undefined) {
      onConfirm(finalLegs, unitExtras, rateArg, keptArg);
    } else if (rateArg !== undefined) {
      onConfirm(finalLegs, unitExtras, rateArg);
    } else if (unitExtras !== undefined) {
      onConfirm(finalLegs, unitExtras);
    } else {
      onConfirm(finalLegs);
    }
  };

  return (
    <CounterpartySettleModal
      title={
        fromCustomer
          ? t("refundModal.titleFromCustomer")
          : t("refundModal.title")
      }
      subtitle={
        <span data-testid="refund-subtitle">
          {fromCustomer
            ? t("refundModal.subtitleFromCustomer")
            : exactReversal
              ? exactReason === "binance"
                ? t("refundModal.subtitleExactBinance")
                : t("refundModal.subtitleExact")
              : !hasLegsToOverride
                ? t("refundModal.subtitleUnitsOnly")
                : keptEligible
                  ? t("refundModal.subtitleKept", {
                      currency: refundCurrency,
                      cap: keptCapText,
                    })
                  : t("refundModal.subtitle")}
        </span>
      }
      onCancel={onCancel}
      onConfirm={handleConfirm}
      confirmLabel={t("refundModal.confirm")}
      confirmColor="red"
      isSubmitting={isSubmitting}
      confirmDisabled={
        !exactReversal &&
        (validationError != null ||
          (addedEligible && givesOverpaid) ||
          (hasLegsToOverride && overrideLines.length === 0))
      }
      multiPaymentInput={
        hasLegsToOverride
          ? {
              label: t("refundModal.paymentLabel"),
              currency: defaults[0]?.currencyCode ?? "USD",
              totalAmountCurrency: defaults[0]?.currencyCode ?? "USD",
              totals,
              prefill: { lines: initialLines },
              onChange: setCurrentLines,
              paymentMethods,
              currencies: [
                { code: "USD", symbol: "$" },
                { code: "LBP", symbol: "LBP" },
              ],
              rate: {
                value: exchangeRate,
                // LIRA-236 — `rate.onChange` mirrors MPI's effective rate
                // into `currentRate` unconditionally (fires on mount, on
                // every edit, and whenever MPI's own `rate.value` prop
                // resyncs); `rate.onTyped` fires ONLY on a genuine operator
                // edit (never on mount) and is the one forwarded to the
                // caller's own `onRateChange` prop, so a session-refund
                // caller re-previews only when the operator actually typed a
                // new rate, not once redundantly on open.
                onChange: setCurrentRate,
                onTyped: (rate: number) => {
                  rateWasTouchedRef.current = true;
                  setCurrentRate(rate);
                  onRateChange?.(rate);
                },
              },
              // A refund's lines are money the shop hands BACK, not money
              // the customer paid (production test 2026-10-07).
              labels: {
                paid: fromCustomer
                  ? t("refundModal.customerPaysBack")
                  : t("refundModal.handBack"),
              },
              // Refund kept change — the shop hands money OUT, and only a
              // caller that may keep change wires the report (opt-in).
              ...(keptEligible || addedEligible
                ? { payer: "payout" as const }
                : {}),
              ...(keptEligible ? { change: { onKept: setKeptFromMpi } } : {}),
              // LIRA-412 — refund Discount / Extra: the box's own line.
              // "lowers" explicitly (a kept / added payout sets
              // `payer: "payout"`, whose default is the fee view): the
              // Discount lowers what is handed back, the Extra raises it.
              ...(discountOffered || extraOffered
                ? {
                    adjust: {
                      ...(discountOffered
                        ? {
                            discount: {
                              max: adjustCap,
                              onChange: setDiscountMoney,
                            },
                          }
                        : {}),
                      ...(extraOffered
                        ? {
                            extra: { max: adjustCap, onChange: setExtraMoney },
                          }
                        : {}),
                      waive: false as const,
                      mode: "lowers" as const,
                    },
                  }
                : {}),
              // LIRA-342 — "+ Customer gives change" (the LIRA-336 optional
              // section): what the customer hands back raises "Shop pays".
              ...(addedEligible
                ? {
                    payout: {
                      onAddedChange: (
                        next: { usd: number; lbp: number } | null,
                      ) =>
                        setAdded(
                          next ? { usd: next.usd, lbp: next.lbp } : null,
                        ),
                    },
                    counterFlow: {
                      label: tp("counterFlow.customerGivesChange"),
                      optional: true,
                      allowAddedChange: true,
                      totalAmount: 0,
                      currency: refundCurrency,
                      onChange: setGivesLines,
                      onStateChange: (st: LinesSectionState | null) =>
                        setGivesOverpaid(!!st?.overpaid),
                      paymentMethods,
                    },
                  }
                : {}),
            }
          : undefined
      }
    >
      {bookedRateSource === "fallback" && (
        <div
          data-testid="refund-rate-fallback-note"
          className="rounded-xl border border-amber-700/40 bg-amber-950/30 px-4 py-2 text-xs text-amber-300"
        >
          {entityLabel === "sale"
            ? t("refundModal.rateFallbackSale")
            : t("refundModal.rateFallbackTransaction")}
        </div>
      )}
      {accountReduction &&
        (accountReduction.usd > 0 || accountReduction.lbp > 0) && (
          <div
            data-testid="refund-account-reduction"
            className="rounded-xl border border-sky-700/40 bg-sky-950/30 px-4 py-3 text-sm text-sky-200"
          >
            {t("refundModal.reducesAccount", {
              client:
                accountReduction.clientLabel || t("refundModal.theCustomer"),
              amount: [
                accountReduction.usd > 0
                  ? `$${formatNumber(accountReduction.usd)}`
                  : null,
                accountReduction.lbp > 0
                  ? `${formatNumber(accountReduction.lbp)} LBP`
                  : null,
              ]
                .filter(Boolean)
                .join(t("refundModal.and")),
            })}
          </div>
        )}
      {exactReversal && (
        <ul
          data-testid="refund-exact-legs"
          className="rounded-xl border border-slate-700/50 bg-slate-900/50 px-4 py-3 text-sm space-y-1"
        >
          {legs.map((leg, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="text-slate-400">
                {leg.signed_amount >= 0
                  ? t("refundModal.exactHandBack")
                  : t("refundModal.exactTakeBack")}
              </span>
              <span className="font-mono text-white">
                {t("refundModal.via", {
                  amount:
                    leg.currency_code === "USD"
                      ? `$${formatNumber(Math.abs(leg.signed_amount))}`
                      : `${formatNumber(Math.abs(leg.signed_amount))} ${leg.currency_code}`,
                  method: methodLabel(leg.method),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {hasLegsToOverride && (
        <div
          data-testid="refund-return-summary"
          className="rounded-xl border border-slate-700/50 bg-slate-900/50 px-4 py-3 text-sm"
        >
          <span className="text-slate-400">
            {fromCustomer
              ? t("refundModal.receiving")
              : t("refundModal.returning")}
          </span>
          <span className="font-mono text-white">{returningText || "—"}</span>
          {validationError && (
            <p
              data-testid="refund-validation-error"
              className="mt-1 text-xs text-red-400"
            >
              {validationError}
            </p>
          )}
        </div>
      )}
      {units.length > 0 && (
        <div
          data-testid="refund-units-section"
          className="rounded-xl border border-slate-700/50 bg-slate-900/50 p-4 space-y-3"
        >
          <div>
            <h4 className="text-sm font-semibold text-white">
              {t("refundModal.returnedPhones")}
            </h4>
            {/* LIRA-296 follow-up (owner decision 2026-10-10): no warranty
                date here — a returned phone's warranty is set at the till
                when it is sold again. */}
            <p className="text-xs text-slate-400 mt-1">
              {t("refundModal.warrantyNote")}
            </p>
          </div>
          {units.map((u) => {
            const flag = getUnitFlag(u.id);
            return (
              <div
                key={u.id}
                data-testid={`refund-unit-${u.id}`}
                className="flex flex-wrap items-center gap-3 bg-slate-950/50 rounded-lg px-3 py-2"
              >
                <span className="font-mono text-sm text-white">{u.imei}</span>
                <label className="flex items-center gap-1.5 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={flag.isDefective}
                    onChange={(e) =>
                      setUnitFlag(u.id, { isDefective: e.target.checked })
                    }
                    className="w-3.5 h-3.5 rounded border-slate-600 bg-slate-700 accent-red-600"
                  />
                  {t("refundModal.defective")}
                </label>
              </div>
            );
          })}
        </div>
      )}
    </CounterpartySettleModal>
  );
}

export default RefundMethodModal;
