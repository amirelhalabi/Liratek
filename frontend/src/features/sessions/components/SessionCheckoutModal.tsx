import { useState, useMemo, useEffect } from "react";
import {
  ShoppingCart,
  X,
  AlertTriangle,
  CheckCircle,
  Loader2,
  Printer,
} from "lucide-react";
import logger from "@/utils/logger";
import { useIdempotencyKeyWithReset } from "@/shared/hooks/useIdempotencyKey";
import { useModalFocusFix } from "@/shared/hooks/useModalFocusFix";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import { getApiErrorMessage } from "@/shared/utils/apiErrorMessage";
import {
  appEvents,
  canChargeToCustomerAccount,
  DecimalInput,
  MultiPaymentInput,
  useApi,
  type PaymentLine,
} from "@liratek/ui";
import {
  basketHasNothingToCollect,
  buildSessionCheckoutLegs,
  payoutBoxMethodFor,
  splitBasketCashOmtFirst,
  type SessionCheckoutPaymentInput,
} from "@liratek/core";
import { useShopBase } from "@/hooks/useShopBase";
import { useSession } from "../context/SessionContext";
import {
  binanceCashSide,
  netCashPayoutAgainstCharge,
  splitBasketCashSides,
} from "../utils/binanceCart";
import { useAuth } from "@/features/auth/context/AuthContext";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import { useSellRate } from "@/hooks/useSellRate";
import { useShopInfo } from "@/hooks/useShopName";
import { fetchClientVouchers } from "@/shared/utils/clientVouchers";
import { printReceipt } from "@/shared/utils/printReceipt";
import {
  buildSessionCheckoutReceiptText,
  type SessionReceiptItem,
  type SessionReceiptLeg,
} from "../utils/sessionReceipt";
import type { CartItem } from "../types/cart";
import { Trans, useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { formatNumber } from "@liratek/ui/i18n/format";
import { adjustAmount } from "@liratek/ui/payment/adjust";
import { Ltr } from "@liratek/ui/components/ui/Ltr";

/** W1.b — snapshot taken BEFORE clearCart()/session-close so the Print
 *  button (rendered AFTER checkout, once activeSession has already gone
 *  null — checkout always closes the session) still has everything the
 *  receipt needs. See sessionReceipt.ts for why this can't reuse
 *  printServiceReceiptByTransaction. */
interface CheckoutSuccessState {
  itemCount: number;
  sessionId: number;
  customerName?: string | undefined;
  customerPhone?: string | undefined;
  items: SessionReceiptItem[];
  legs: SessionReceiptLeg[];
  /** LIRA-319 — the basket extra, per currency (absent when none). */
  extra?: { usd: number; lbp: number };
}

interface SessionCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** Module label for display, translated from the module code (the code
 *  itself is the data; an unknown code shows as-is). */
function moduleLabel(module: string, t: TFunction<"sessions">): string {
  const labels: Record<string, string> = {
    pos: t("module.pos"),
    recharge_mtc: t("module.recharge_mtc"),
    recharge_alfa: t("module.recharge_alfa"),
    omt_app: t("module.omt_app"),
    whish_app: t("module.whish_app"),
    ipick: t("module.ipick"),
    katsh: t("module.katsh"),
    binance_send: t("module.binance_send"),
    binance_receive: t("module.binance_receive"),
    omt_system: t("module.omt_system"),
    whish_system: t("module.whish_system"),
    loto_ticket: t("module.loto_ticket"),
    loto_prize: t("module.loto_prize"),
    custom_service: t("module.custom_service"),
    maintenance: t("module.maintenance"),
    exchange: t("module.exchange"),
  };
  return labels[module] || module;
}

/**
 * Read a cart item's profit cap (in the item's own currency). The per-item
 * discount cannot exceed this. Returns 0 for items with no profit concept
 * (POS / loto / maintenance / custom_service), which hides the discount input.
 *
 *  - Batch items (FinancialForm / KatshForm): sum of each sub-item's commission.
 *  - Non-batch items (app transfer / recharge / crypto): top-level commission.
 */
function getItemProfitCap(item: CartItem): number {
  const fd = item.formData;

  if (fd._batch && Array.isArray(fd.items)) {
    return (fd.items as Array<Record<string, unknown>>).reduce((sum, sub) => {
      const c = sub.commission;
      return sum + (typeof c === "number" && c > 0 ? c : 0);
    }, 0);
  }

  const c = fd.commission;
  return typeof c === "number" && c > 0 ? c : 0;
}

/**
 * Apply a per-item discount to a cart item's formData (returns a new copy).
 * The discount reduces the recorded profit so the net commission is stamped on
 * the transaction. For batch items the discount is distributed proportionally
 * across sub-items by their commission.
 */
function applyItemDiscount(
  item: CartItem,
  discount: number,
): Record<string, unknown> {
  const fd = { ...item.formData };
  if (discount <= 0) return fd;

  if (fd._batch && Array.isArray(fd.items)) {
    const subs = fd.items as Array<Record<string, unknown>>;
    const totalCommission = subs.reduce((sum, sub) => {
      const c = sub.commission;
      return sum + (typeof c === "number" && c > 0 ? c : 0);
    }, 0);
    if (totalCommission <= 0) return fd;
    fd.items = subs.map((sub) => {
      const c = typeof sub.commission === "number" ? sub.commission : 0;
      const share = Math.round((discount * Math.max(0, c)) / totalCommission);
      return { ...sub, commission: Math.max(0, c - share) };
    });
    return fd;
  }

  const c = typeof fd.commission === "number" ? fd.commission : 0;
  fd.commission = Math.max(0, c - discount);
  return fd;
}

/** One leg sent to `api.session.checkout` — the schema's own type, built
 *  by the ONE builder `buildSessionCheckoutLegs` (LIRA-402, rule 21/22). */
type SessionCheckoutLeg = SessionCheckoutPaymentInput;

/**
 * Payout methods the operator may route a basket's cash-out payout through,
 * in display order. CUSTOMER_ACCOUNT is filtered out by the caller when the
 * session has no chargeable client (see `hasClient` below).
 */
const PAYOUT_METHOD_ORDER = [
  "CASH",
  "OMT",
  "WHISH",
  "BINANCE",
  "CUSTOMER_ACCOUNT",
];

/** Stable empty line list (LIRA-270) — one identity, so clearing stale
 *  payment lines never churns memo dependencies. */
const NO_LINES: PaymentLine[] = [];

/** OMT/Whish SYSTEM modules — their payout keeps its own row and method
 *  select (a different cash box, never in the payout box; LIRA-402). */
const SYSTEM_CASHOUT_MODULES = new Set(["omt_system", "whish_system"]);

/** Modules where only cashout methods are valid (CASH, CUSTOMER_ACCOUNT, OMT, WHISH, BINANCE) */
const CASHOUT_ONLY_MODULES = new Set(["binance_receive"]);

/** Check if a cart item is a RECEIVE/cashout transaction */
function isCashoutItem(item: CartItem): boolean {
  if (CASHOUT_ONLY_MODULES.has(item.module)) return true;
  // OMT/Whish system or app RECEIVE: amount is negative
  if (
    (item.module === "omt_system" ||
      item.module === "whish_system" ||
      item.module === "omt_app" ||
      item.module === "whish_app") &&
    item.amount < 0
  )
    return true;
  return false;
}

function formatAmount(amount: number, currency: string): string {
  if (currency === "LBP") {
    return `${formatNumber(Math.abs(amount))} LBP`;
  }
  if (currency === "USDT") {
    return `${Math.abs(amount).toFixed(2)} USDT`;
  }
  return `$${Math.abs(amount).toFixed(2)}`;
}

/**
 * Determine the initial payment method for MultiPaymentInput.
 * Returns "CUSTOMER_ACCOUNT" when a client is in session and the method is available,
 * otherwise "CASH".
 */
function resolveInitialMethod(
  hasClient: boolean,
  methods: Array<{ code: string }>,
): string {
  if (hasClient && methods.some((m) => m.code === "CUSTOMER_ACCOUNT")) {
    return "CUSTOMER_ACCOUNT";
  }
  return "CASH";
}

export function SessionCheckoutModal({
  isOpen,
  onClose,
}: SessionCheckoutModalProps) {
  useModalFocusFix(isOpen);
  const { t } = useTranslation("sessions");
  const { t: tc } = useTranslation("common");
  const api = useApi();
  // LIRA-401 — one-time ticket per opening of the checkout (web): a double
  // tap or a retry books the basket once; a new key after each success.
  const { key: idempotencyKey, reset: resetIdempotencyKey } =
    useIdempotencyKeyWithReset(isOpen);
  const {
    activeSession,
    cartItems,
    clearCart,
    getCartTotals,
    refreshActiveSessions,
  } = useSession();
  const { user } = useAuth();
  const { allMethods } = usePaymentMethods();

  // Payments use the BUY rate (owner decision 2026-07-06): every
  // MultiPaymentInput converts LBP↔USD at buyRate. Seeded from the hook but kept
  // editable: the operator overrides it via the rate field inside
  // MultiPaymentInput (see onRateChange below), and the chosen rate is sent in
  // the checkout payload (and used for the USD↔LBP coverage math below).
  const { buyRate } = useSellRate();
  const [exchangeRate, setExchangeRate] = useState(buyRate);
  // Track whether the operator has manually edited the rate so the seeded value
  // doesn't clobber their override once the async rate resolves.
  const [rateEdited, setRateEdited] = useState(false);
  useEffect(() => {
    if (!rateEdited) setExchangeRate(buyRate);
  }, [buyRate, rateEdited]);

  // Mirror the rate edited inside either MultiPaymentInput up to the parent so
  // both instances stay in sync and the coverage math + payload use it.
  const handleRateChange = (rate: number) => {
    setRateEdited(true);
    setExchangeRate(rate);
  };

  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bug #4: the "Set custom time" for the whole checkout (ISO). Every row it
  // writes carries it; an item added with its own time keeps that one.
  const [checkoutTime, setCheckoutTime] = useState<string | undefined>();
  const shopInfo = useShopInfo();

  // W1.b — set once checkout succeeds; renders the Print + Close success view
  // INSTEAD OF the cart/payment form. Checkout always closes the session
  // (recordCheckoutClose sets is_active = 0), so `activeSession` goes null
  // almost immediately after — this snapshot is the only thing the Print
  // button can rely on.
  const [checkoutSuccess, setCheckoutSuccess] =
    useState<CheckoutSuccessState | null>(null);

  // Per-item discount (in the item's own currency), capped at each item's
  // profit. Keyed by cart item id. Items with no profit have no input.
  const [itemDiscounts, setItemDiscounts] = useState<Record<string, number>>(
    {},
  );

  // Reset per-item discounts AND the manual rate override whenever the modal
  // (re)opens with a fresh cart. The component stays mounted between checkouts
  // (it early-returns null when closed), so without clearing rateEdited a rate
  // typed in one checkout would stick for the component's lifetime and block the
  // re-seed effect above from picking up the current DB rate on the next one.
  useEffect(() => {
    if (isOpen) {
      setItemDiscounts({});
      setRateEdited(false);
      setKeptChange(null);
      setWaived(null);
      setExtraUsdEq(0);
      setDiscountUsdEq(0);
      setCheckoutSuccess(null);
      setPayoutMethodOverride({});
      setChosenFirstMethod(null);
      setPayoutLines(NO_LINES);
      setPayoutKept(null);
      setPayoutRoundUp(null);
      setPayoutBoxKey((k) => k + 1);
      // Bug #4: a time picked for one basket never carries to the next.
      setCheckoutTime(undefined);
    }
  }, [isOpen]);

  // Resolve the session's client id from its phone so the basket GIFT_CARD leg
  // can offer that client's vouchers. The session object only carries the
  // customer name/phone, not a numeric client id.
  const [sessionClientId, setSessionClientId] = useState<number | null>(null);
  const sessionPhone = activeSession?.customer_phone?.trim() ?? "";
  useEffect(() => {
    if (!isOpen || !sessionPhone) {
      setSessionClientId(null);
      return;
    }
    let cancelled = false;
    // Dual-mode (IPC on desktop, REST in the browser) — matches the rest of
    // this component's `api` usage (rule 19).
    api
      .getClients(sessionPhone)
      .then((clients) => {
        if (cancelled) return;
        const match = clients.find(
          (c) => (c.phone_number ?? "").trim() === sessionPhone,
        );
        setSessionClientId(match?.id ?? null);
      })
      .catch(() => {
        if (!cancelled) setSessionClientId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, sessionPhone]);

  // ── MultiPaymentInput state ──────────────────────────────────────────────
  // One pooled instance covers both currencies (any line, in either currency,
  // can cover any part of the combined total — matches how the backend already
  // treats payments[] as one flat pool per basket, see FEATURE_GUIDE §11).
  const [paymentLines, setPaymentLines] = useState<PaymentLine[]>([]);
  // The method the operator last left on the FIRST payment line. A remount of
  // MultiPaymentInput (paymentInputKey below) must re-seed from THIS, not from
  // the derived default: picking Cash for a customer who has an account flips
  // the derived payout default, which remounts the input — and re-seeding
  // from the default (Customer Account) snapped the line straight back, so
  // the basket could only be checked out on account (found live 2026-10-11).
  const [chosenFirstMethod, setChosenFirstMethod] = useState<string | null>(
    null,
  );
  const handlePaymentLinesChange = (lines: PaymentLine[]) => {
    setPaymentLines(lines);
    // Only an operator change counts — the input re-reporting its own seed
    // (on mount, or when the methods finish loading) must not pin the
    // default, or the Customer Account default could never apply.
    const first = lines[0]?.method;
    if (first && first !== (chosenFirstMethod ?? initialMethod)) {
      setChosenFirstMethod(first);
    }
  };
  // Return/change (OUT) legs emitted by MultiPaymentInput
  const [returnLines, setReturnLines] = useState<PaymentLine[]>([]);
  // T3 keep-change: kept change → standalone KEPT_CHANGE profit row.
  const [keptChange, setKeptChange] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // LIRA-310 Waive: the gap the shop accepts not to collect, per currency,
  // exactly as the payment input reported it (its own allocation — never
  // re-derived here). Comes off the totals the input must cover; sent as
  // waived_usd/waived_lbp and verified by the server against the real gap.
  const [waived, setWaived] = useState<{ usd: number; lbp: number } | null>(
    null,
  );
  // LIRA-319 — the ONE extra for the whole basket, as the payment input
  // reports it (USD, its totalAmountCurrency). An extra and a Waive never
  // ride together ("a discount or an extra, not both"): typing an extra
  // drops any waive, and the Waive is not offered while an extra is set.
  const [extraUsdEq, setExtraUsdEq] = useState(0);
  const handleExtraChange = (extra: number) => {
    const value = extra > 0 ? extra : 0;
    setExtraUsdEq(value);
    if (value > 0) setWaived(null);
  };
  // LIRA-341 — the ONE discount for the whole basket, as the payment input
  // reports it (USD, its totalAmountCurrency; 0 in extra mode — the input's
  // "- Discount | + Extra" switch keeps one of the two). Never with a Waive:
  // typing a discount drops any waive, and the Waive is not offered while a
  // discount is set (the server refuses both together).
  const [discountUsdEq, setDiscountUsdEq] = useState(0);
  const handleDiscountChange = (discount: number) => {
    const value = discount > 0 ? discount : 0;
    setDiscountUsdEq(value);
    if (value > 0) setWaived(null);
  };
  const handleWaiveRemaining = (
    _amount: number,
    byCurrency: Array<{ currency: string; amount: number }>,
  ) => {
    const pick = (c: string) =>
      byCurrency
        .filter((m) => m.currency === c)
        .reduce((sum, m) => sum + Math.max(0, m.amount), 0);
    const usd = Math.round(pick("USD") * 100) / 100;
    const lbp = Math.round(pick("LBP"));
    setWaived(usd > 0 || lbp > 0 ? { usd, lbp } : null);
  };

  // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F — operator override of the
  // per-currency payout method (undefined = "follow the derived default", see
  // `resolvedPayoutMethodUsd`/`resolvedPayoutMethodLbp` below). Reset whenever
  // the modal (re)opens, same as the other per-checkout state above.
  const [payoutMethodOverride, setPayoutMethodOverride] = useState<{
    USD?: string;
    LBP?: string;
  }>({});

  // LIRA-402 — the payout box (payout mode): its OWN lines, kept change
  // ("− Less") and round-up ("+ Extra"), never mixed with the pay-in box's
  // state (a payout line must not feed `payoutOnAccount` or the pay-in
  // remount key, or picking Customer Account on it would swap the form).
  const [payoutLines, setPayoutLines] = useState<PaymentLine[]>(NO_LINES);
  const [payoutKept, setPayoutKept] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  const [payoutRoundUp, setPayoutRoundUp] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  const [payoutBoxKey, setPayoutBoxKey] = useState(0);

  // Key used to force-remount MultiPaymentInput when client context changes
  const [paymentInputKey, setPaymentInputKey] = useState(0);

  // Whether the session can charge to the customer's account. CUSTOMER_ACCOUNT
  // needs BOTH a name and a phone — for a first-time walk-in the backend creates
  // the client on the fly from name+phone, so a name-only session has no account
  // to charge. Gating here stops the basket from auto-selecting CUSTOMER_ACCOUNT,
  // which otherwise fails server-side with
  // "Client is required for CUSTOMER_ACCOUNT cashout".
  const hasClient = canChargeToCustomerAccount({
    name: activeSession?.customer_name,
    phone: activeSession?.customer_phone,
  });

  // Initial method for MultiPaymentInput — recomputed when methods load or client changes
  const initialMethod = useMemo(
    () => resolveInitialMethod(hasClient, allMethods),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasClient, allMethods.map((m) => m.code).join(",")],
  );

  const totals = useMemo(() => getCartTotals(), [getCartTotals]);

  // Customer NET position per currency (+ pays / − is paid). Every part of
  // this modal — the Total row, the payment seeds, the required total, the
  // payout instruction, and the net OUT leg — must speak this ONE number:
  // a $50 purchase and a $50 cash-out cancel, so nothing is collected and
  // nothing is paid out. The usdt fold covers legacy carts saved while
  // Binance items still carried the old "USDT" bucket tag (their amount is
  // the cash side in USD).
  const netUsd = totals.usd + totals.usdt;
  const netLbp = totals.lbp;

  // GROSS split — charges (customer pays, +) and cash-out payouts (shop pays,
  // −) are tracked SEPARATELY per currency, never cancelled against each other.
  // The Debts page must list both in full: a $10 charge + a $20 cash-out books
  // a $10 debt AND a $20 credit (net −$10), not one collapsed −$10 line. The
  // charges seed the payment / debt; the payouts become the cash payout or the
  // account credit. (binanceCashSide folds a Binance item's USDT tag into its
  // USD cash side.)
  const {
    chargeUsd,
    chargeLbp,
    payoutUsd,
    payoutLbp,
    systemPayoutUsd,
    systemPayoutLbp,
    systemChargeUsd,
    systemChargeLbp,
    exchangePayoutUsd,
    exchangePayoutLbp,
  } = useMemo(() => splitBasketCashSides(cartItems), [cartItems]);

  // General-drawer-eligible payout (loto prize, wallet/Binance cash-out) —
  // excludes OMT/Whish SYSTEM payouts, which always keep their own box and
  // are never netted below (owner decision #11-A,
  // OWNER_NOTES_REMAINING_BUILD.md, 2026-09-24).
  // LIRA-380: an exchange's payout is excluded too — it is never netted
  // (the checkout rate must not re-price the exchange) and always leaves as
  // its own gross General leg below.
  const generalPayoutUsd = payoutUsd - systemPayoutUsd - exchangePayoutUsd;
  const generalPayoutLbp = payoutLbp - systemPayoutLbp - exchangePayoutLbp;

  // General-drawer-eligible NETTING BASE (fix-round finding #3, 2026-09-24):
  // excludes any OMT/Whish SYSTEM charge (a SEND item, or a SYSTEM RECEIVE's
  // fee-on-top) from what a General payout may net against. OMT_System /
  // Whish_System and General are physically different cash boxes — netting
  // a loto prize or a wallet/Binance cash-out against a SYSTEM charge would
  // silently move money between them (e.g. an OMT SEND $100 + a $20 phone
  // case paid from a Binance cash-out must book OMT_System +$100, General
  // -$20 exactly like a SYSTEM payout would, never a blended $80/$0 split).
  const generalChargeUsd = chargeUsd - systemChargeUsd;
  const generalChargeLbp = chargeLbp - systemChargeLbp;

  // Does the operator settle this basket on the customer's account BY
  // DEFAULT? Then the cash-out payouts (shop owes the customer, e.g. a
  // Binance/OMT/Whish cash-out) are booked as store CREDIT on their account —
  // reducing their balance and showing on the Debts Payments side — rather
  // than handed over as cash. Requires a chargeable client (name + phone). A
  // cash-paid or clientless basket keeps the cash payout (lira-098). This is
  // now only the DEFAULT the per-currency payout-method select below seeds —
  // the operator can override it to any method (BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md
  // §4 Phase F), so an untouched basket behaves exactly as before.
  const payoutOnAccount =
    hasClient && paymentLines.some((l) => l.method === "CUSTOMER_ACCOUNT");
  const defaultPayoutMethod = payoutOnAccount ? "CUSTOMER_ACCOUNT" : "CASH";

  // Effective per-currency payout method: the operator's override if they
  // touched the select, else the pre-existing derived default above.
  // `payoutMethodChoices` (the select's options — needs `paymentMethodOptions`,
  // defined further below) computes the actual list.
  const resolvedPayoutMethodUsd =
    payoutMethodOverride.USD ?? defaultPayoutMethod;
  const resolvedPayoutMethodLbp =
    payoutMethodOverride.LBP ?? defaultPayoutMethod;

  // Remount MultiPaymentInput whenever initialMethod OR the resolved payout
  // method changes, so the pre-seeded first line always tracks the current
  // net charge. Fix-round finding #8 (2026-09-24): `paymentInitialLines`
  // below is only re-derived when `paymentInputKey` bumps, but `netChargeUsd`/
  // `netChargeLbp` also depend on the payout method (switching a General
  // payout off CASH, e.g. to WHISH wallet, un-nets the charge back to gross)
  // — without this, the seeded lines silently go stale after such a switch.
  // Deliberately NOT keyed on `netChargeUsd`/`netChargeLbp` themselves: those
  // also change on every live cart edit (a discount, a rate override), which
  // would wipe the operator's in-progress payment lines on every keystroke.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPaymentInputKey((k) => k + 1);
  }, [initialMethod, resolvedPayoutMethodUsd, resolvedPayoutMethodLbp]);

  // Owner decision #11-A: only a CASH-routed General payout nets against the
  // charge — one settled to the customer's account or a wallet stays gross
  // ("Non-cash payouts ... stay gross"). The OMT/Whish SYSTEM portion is
  // excluded regardless of the chosen method — see generalPayoutUsd/Lbp above.
  const cashNetEligibleUsd =
    resolvedPayoutMethodUsd === "CASH" ? generalPayoutUsd : 0;
  const cashNetEligibleLbp =
    resolvedPayoutMethodLbp === "CASH" ? generalPayoutLbp : 0;

  // Net the eligible General-drawer cash payout against the charge (owner
  // decision #11-A): change is computed on the NET, and only the physical
  // difference is recorded — the 390,000 LBP drawer gap a GROSS payout leg
  // used to create. `excessPayoutUsd/Lbp` is what's left when the payout is
  // BIGGER than the charge — that portion still has to leave the drawer as
  // a real leg (see the `allPaymentLegs` construction below).
  // Net against the GENERAL-bound share of the charge only (fix-round finding
  // #3) — never the raw gross `chargeUsd`/`chargeLbp`, which would include a
  // SYSTEM charge from a different physical box. `netGeneralChargeUsd/Lbp`
  // below is therefore the General drawer's OWN remaining charge after
  // netting; the SYSTEM charge (if any) is added back on top, gross and
  // untouched, when building the combined MultiPaymentInput total.
  const {
    netChargeUsd: netGeneralChargeUsd,
    netChargeLbp: netGeneralChargeLbp,
    excessPayoutUsd,
    excessPayoutLbp,
  } = useMemo(
    () =>
      netCashPayoutAgainstCharge({
        chargeUsd: generalChargeUsd,
        chargeLbp: generalChargeLbp,
        cashPayoutUsd: cashNetEligibleUsd,
        cashPayoutLbp: cashNetEligibleLbp,
        rate: exchangeRate,
      }),
    [
      generalChargeUsd,
      generalChargeLbp,
      cashNetEligibleUsd,
      cashNetEligibleLbp,
      exchangeRate,
    ],
  );

  // LIRA-402 — which box the basket needs, decided on the CASH basis
  // (owner decision #11-A netting as if every General payout is cash), so
  // the choice of method on a payout line can never swap the form. Payout
  // mode: nothing left to collect (a SYSTEM charge always counts — a
  // different box, never netted) and General money still to hand out — the
  // payout left after netting plus any exchange payout (LIRA-380: carried
  // at its agreed amount, never netted).
  const cashBasis = useMemo(
    () =>
      netCashPayoutAgainstCharge({
        chargeUsd: generalChargeUsd,
        chargeLbp: generalChargeLbp,
        cashPayoutUsd: generalPayoutUsd,
        cashPayoutLbp: generalPayoutLbp,
        rate: exchangeRate,
      }),
    [
      generalChargeUsd,
      generalChargeLbp,
      generalPayoutUsd,
      generalPayoutLbp,
      exchangeRate,
    ],
  );
  const payoutBoxUsd = cashBasis.excessPayoutUsd + exchangePayoutUsd;
  const payoutBoxLbp = cashBasis.excessPayoutLbp + exchangePayoutLbp;
  const payoutMode =
    basketHasNothingToCollect(
      {
        usd: systemChargeUsd + cashBasis.netChargeUsd,
        lbp: systemChargeLbp + cashBasis.netChargeLbp,
      },
      exchangeRate,
    ) &&
    (payoutBoxUsd >= 0.01 || payoutBoxLbp >= 0.5);
  /** The box's own currency: LBP for an LBP-only payout (its Less/Extra
   *  line is then measured in LBP), else USD. */
  const payoutBoxCurrency =
    payoutBoxUsd < 0.01 && payoutBoxLbp >= 0.5 ? "LBP" : "USD";
  const payoutBoxLines = payoutMode ? payoutLines : NO_LINES;
  // The "Payout to customer" rows (one method select per currency): every
  // payout in collect mode, as before; only the OMT/Whish SYSTEM payout in
  // payout mode — the box carries the rest (one control per amount, rule 14).
  const rowPayoutUsd = payoutMode ? systemPayoutUsd : payoutUsd;
  const rowPayoutLbp = payoutMode ? systemPayoutLbp : payoutLbp;

  // Combined NET charge MultiPaymentInput must cover: the SYSTEM charge
  // (always gross — a different physical box, fix-round finding #3) plus the
  // General charge after netting against any General-drawer cash payout.
  const netChargeUsd = systemChargeUsd + netGeneralChargeUsd;
  const netChargeLbp = systemChargeLbp + netGeneralChargeLbp;

  // LIRA-270 — is there anything left for the customer to pay? The ONE
  // condition the payment input's render gate, the legs below and the kept
  // claim all read. When it is false the input unmounts, and any lines it
  // reported earlier are stale: they must never be sent (a stale
  // "IN CASH $105" was once posted as a real payment). The rule is the ONE
  // shared with the server's refusal (`basketHasNothingToCollect`,
  // @liratek/core): on these already-netted figures (both ≥ 0) it is the
  // per-currency dust test — anything owed in EITHER currency is collected.
  const hasChargeToCollect =
    !payoutMode &&
    !basketHasNothingToCollect(
      { usd: netChargeUsd, lbp: netChargeLbp },
      exchangeRate,
    );
  const collectLines = hasChargeToCollect ? paymentLines : NO_LINES;

  // LIRA-304 (spec FR-010a) — "Goes to": where the customer's cash lands,
  // shown only when the basket has a primary-system transfer that receives
  // cash. Computed by the SAME calculation the checkout posting uses
  // (`splitBasketCashOmtFirst`, "OMT first"), so the preview cannot disagree
  // with what is booked. Change handed back comes out of General.
  const { baseSystem } = useShopBase();
  const goesTo = useMemo(() => {
    const primaryModule =
      baseSystem === "WHISH" ? "whish_system" : "omt_system";
    let primaryUsd = 0;
    let primaryLbp = 0;
    for (const item of cartItems) {
      if (item.module !== primaryModule || item.amount <= 0) continue;
      if (item.currency === "USD") primaryUsd += item.amount;
      else if (item.currency === "LBP") primaryLbp += item.amount;
    }
    if (primaryUsd <= 0 && primaryLbp <= 0) return null;
    const isCashFamily = (code: string): boolean => {
      if (code === "GIFT_CARD" || code === "CUSTOMER_ACCOUNT") return false;
      const m = allMethods.find((x) => x.code === code) as
        | { drawer_name?: string; affects_drawer?: number }
        | undefined;
      return m && m.drawer_name !== undefined
        ? m.affects_drawer === 1 && m.drawer_name === "General"
        : code === "CASH";
    };
    const legs = collectLines
      .filter((l) => l.amount > 0)
      .map((l) => ({
        currencyCode: l.currencyCode,
        amount: l.amount,
        eligible: isCashFamily(l.method),
      }));
    const splits = splitBasketCashOmtFirst({
      primaryChargeUsd: primaryUsd,
      primaryChargeLbp: primaryLbp,
      legs,
      rate: exchangeRate,
    });
    const system = { USD: 0, LBP: 0 } as Record<string, number>;
    const general = { USD: 0, LBP: 0 } as Record<string, number>;
    legs.forEach((leg, i) => {
      if (!leg.eligible) return;
      system[leg.currencyCode] =
        (system[leg.currencyCode] ?? 0) + splits[i].pcdAmount;
      general[leg.currencyCode] =
        (general[leg.currencyCode] ?? 0) + splits[i].generalAmount;
    });
    for (const r of returnLines) {
      if (r.amount > 0 && isCashFamily(r.method)) {
        general[r.currencyCode] = (general[r.currencyCode] ?? 0) - r.amount;
      }
    }
    if ((system.USD ?? 0) <= 0 && (system.LBP ?? 0) <= 0) return null;
    const fmt = (byCur: Record<string, number>): string =>
      [
        byCur.USD > 0.004
          ? `$${byCur.USD.toFixed(2).replace(/\.00$/, "")}`
          : "",
        byCur.LBP > 0.5 ? `${formatNumber(Math.round(byCur.LBP))} LBP` : "",
      ]
        .filter(Boolean)
        .join(" + ");
    return {
      systemDrawer: baseSystem === "WHISH" ? "WHISH" : "OMT",
      systemText: fmt(system),
      generalText: fmt(general),
    };
  }, [
    baseSystem,
    cartItems,
    collectLines,
    returnLines,
    allMethods,
    exchangeRate,
  ]);
  const collectReturnLines = hasChargeToCollect ? returnLines : NO_LINES;
  useEffect(() => {
    if (!hasChargeToCollect) {
      setPaymentLines((prev) => (prev.length === 0 ? prev : NO_LINES));
      setReturnLines((prev) => (prev.length === 0 ? prev : NO_LINES));
      setKeptChange(null);
      setWaived(null);
      setExtraUsdEq(0);
      setDiscountUsdEq(0);
    }
  }, [hasChargeToCollect]);
  // LIRA-402 — leaving payout mode drops the payout box's lines and claims
  // (they are never sent outside it); entering it mounts a fresh box.
  useEffect(() => {
    if (!payoutMode) {
      setPayoutLines((prev) => (prev.length === 0 ? prev : NO_LINES));
      setPayoutKept(null);
      setPayoutRoundUp(null);
    } else {
      setPayoutBoxKey((k) => k + 1);
    }
  }, [payoutMode]);

  // Group items by module for display
  const groupedItems = useMemo(() => {
    const groups = new Map<string, CartItem[]>();
    for (const item of cartItems) {
      const existing = groups.get(item.module) || [];
      existing.push(item);
      groups.set(item.module, existing);
    }
    return groups;
  }, [cartItems]);

  // Currency configs for MultiPaymentInput
  const currencies = [
    { code: "USD", symbol: "$" },
    { code: "LBP", symbol: "LBP" },
  ];

  // Payment methods typed as required by MultiPaymentInput. GIFT_CARD is offered
  // at the basket level — the customer can redeem a voucher against the whole
  // basket (its code + value flow through the GIFT_CARD payment leg).
  const paymentMethodOptions = allMethods.map((m) => ({
    code: m.code,
    label: m.label,
  }));

  // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F — method choices offered by
  // the per-currency payout select — CASH / OMT Wallet / Whish Wallet /
  // Binance always; Customer Account only when the session has a chargeable
  // client (matches the debt-leg gating everywhere else in this modal).
  // Labels come from the DB-backed payment methods list so a
  // relabeled/deactivated method stays in sync automatically.
  const payoutMethodChoices = useMemo(() => {
    const byCode = new Map(paymentMethodOptions.map((m) => [m.code, m]));
    return PAYOUT_METHOD_ORDER.filter(
      (code) => code !== "CUSTOMER_ACCOUNT" || hasClient,
    )
      .map((code) => byCode.get(code))
      .filter((m): m is { code: string; label: string } => !!m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentMethodOptions.map((m) => m.code).join(","), hasClient]);

  // Combined total the pooled MultiPaymentInput must cover — the NET charge
  // (owner decision #11-A: the General-drawer CASH payout is netted in
  // above; an OMT/Whish SYSTEM payout or a non-cash payout never reduces
  // this — see netChargeUsd/Lbp). LBP is converted to USD via the operator
  // rate.
  const combinedTotalUSD = useMemo(() => {
    return netChargeUsd + (exchangeRate > 0 ? netChargeLbp / exchangeRate : 0);
  }, [netChargeUsd, netChargeLbp, exchangeRate]);

  // Seed one line per currency that still has a NET charge due — this opens
  // MultiPaymentInput directly in split mode with both rows pre-filled instead
  // of showing two separate widget instances (initialLines is read once, on
  // mount/remount, per the component's own contract).
  const paymentInitialLines = useMemo(() => {
    const lines: Array<{ currencyCode: string; amount: number }> = [];
    if (netChargeUsd > 0)
      lines.push({ currencyCode: "USD", amount: netChargeUsd });
    if (netChargeLbp > 0)
      lines.push({ currencyCode: "LBP", amount: netChargeLbp });
    return lines;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentInputKey]);

  // Derive combined payment legs from the pooled MultiPaymentInput. IN legs are
  // what the customer paid; OUT legs are change handed back OR the basket's
  // payout — `direction` is carried through so the checkout handler can
  // record the change (e.g. paid $100, returned 180,000 LBP) rather than just
  // the net, and `kind` (BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F)
  // distinguishes the two OUT flavors for anything downstream that needs to
  // tell them apart (receipt printing, refund tooling). GIFT_CARD legs carry
  // their voucher_code so the basket recorder can redeem the voucher.
  //
  // LIRA-402: built by the ONE builder (rule 22) — the mode is a parameter.
  // Payout mode: the payout box's lines go OUT/PAYOUT/GENERAL; OMT/Whish
  // SYSTEM payouts keep their own gross leg (owner decision #11-A).
  // Collect mode: byte-identical to the legs before LIRA-402 — change, the
  // SYSTEM leg, the exchange's gross payout (LIRA-380) and the General
  // payout (only the excess after netting when routed to cash, else gross).
  const allPaymentLegs: SessionCheckoutLeg[] = useMemo(
    () =>
      buildSessionCheckoutLegs({
        mode: payoutMode ? "payout" : "collect",
        collectLines,
        returnLines: collectReturnLines,
        payoutLines: payoutBoxLines,
        payoutMethod: {
          USD: resolvedPayoutMethodUsd,
          LBP: resolvedPayoutMethodLbp,
        },
        systemPayout: { usd: systemPayoutUsd, lbp: systemPayoutLbp },
        exchangePayout: { usd: exchangePayoutUsd, lbp: exchangePayoutLbp },
        generalPayoutLeg: {
          usd:
            resolvedPayoutMethodUsd === "CASH"
              ? excessPayoutUsd
              : generalPayoutUsd,
          lbp:
            resolvedPayoutMethodLbp === "CASH"
              ? excessPayoutLbp
              : generalPayoutLbp,
        },
      }),
    [
      payoutMode,
      collectLines,
      collectReturnLines,
      payoutBoxLines,
      systemPayoutUsd,
      systemPayoutLbp,
      exchangePayoutUsd,
      exchangePayoutLbp,
      generalPayoutUsd,
      generalPayoutLbp,
      excessPayoutUsd,
      excessPayoutLbp,
      resolvedPayoutMethodUsd,
      resolvedPayoutMethodLbp,
    ],
  );

  // Primary method is the first non-zero leg's method, or CASH as fallback
  const primaryMethod =
    allPaymentLegs.find((l) => l.amount > 0)?.method ?? "CASH";

  // A CUSTOMER_ACCOUNT (charge-to-account) leg — whether auto-selected or chosen
  // manually — requires a chargeable client (name + phone). Block checkout
  // otherwise so it fails fast in the UI instead of server-side mid-transaction
  // with "Client is required for CUSTOMER_ACCOUNT cashout".
  const usesCustomerAccount = allPaymentLegs.some(
    (l) => l.method === "CUSTOMER_ACCOUNT",
  );
  const customerAccountBlocked = usesCustomerAccount && !hasClient;

  // Validate the combined (USD-equivalent) total is covered. Any line, in
  // either currency, counts toward the whole pool — see combinedTotalUSD above.
  const usdPaymentTolerance = 0.01;
  const lbpPaymentTolerance = 100;
  const combinedTolerance =
    usdPaymentTolerance + lbpPaymentTolerance / (exchangeRate || 1);

  const paidUSD = useMemo(
    () =>
      collectLines.reduce((sum, l) => {
        if (l.currencyCode === "USD") return sum + (l.amount || 0);
        if (l.currencyCode === "LBP")
          return sum + (exchangeRate > 0 ? (l.amount || 0) / exchangeRate : 0);
        return sum;
      }, 0),
    [collectLines, exchangeRate],
  );

  // Payment is valid once the total is COVERED. Overpayment is allowed — the
  // operator hands back the difference as change (the Return/Change row), so we
  // must not require an exact match (that disabled Confirm whenever the customer
  // paid more than the total, e.g. $100 paid on a $98 total with $2 change).
  //
  // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F: a system RECEIVE's
  // fee-on-top (§1.5) flows into this check FOR FREE — it's added into
  // chargeUsd/chargeLbp by splitBasketCashSides (binanceCart.ts), which
  // combinedTotalUSD is derived from a few lines up, so no separate gate is
  // needed here. Deliberately NOT adding a "payout must be covered" gate: the
  // shop's primary cash drawer is allowed to go negative on a payout by
  // design (FEATURE_GUIDE §7) — there is no balance check anywhere for this
  // (PRIMARY_CASH_DRAWER_PLAN open item 6e, still open on purpose).
  // LIRA-310: a waive covers its part of the total (USD-equivalent at the
  // operator rate, the same rate the server checks it at).
  const waivedUSD = waived
    ? waived.usd + (exchangeRate > 0 ? waived.lbp / exchangeRate : 0)
    : 0;
  // LIRA-319: the extra is owed on top of the basket (the input adds it to
  // its own total, so the gate must too).
  const extraUSD = hasChargeToCollect ? extraUsdEq : 0;
  // LIRA-341: the discount comes off the basket (the input takes it off its
  // own total, so the gate must too).
  const discountUSD = hasChargeToCollect && !(extraUSD > 0) ? discountUsdEq : 0;
  // LIRA-402 — the payout box is valid once its lines, plus what the shop
  // keeps ("− Less") and minus its round-up ("+ Extra"), hand out exactly
  // what is owed (USD-equivalent at the checkout rate). The box reports a
  // Less/Extra only within the $5 / 450,000 LBP cap, so anything else stays
  // "Remaining to pay out" or over-paid and Confirm stays off.
  const toUsd = (usd: number, lbp: number) =>
    usd + (exchangeRate > 0 ? lbp / exchangeRate : 0);
  const payoutBoxValid = (() => {
    if (!payoutMode) return true;
    const owed = toUsd(payoutBoxUsd, payoutBoxLbp);
    const paid = payoutBoxLines.reduce(
      (sum, l) =>
        sum +
        (l.currencyCode === "USD"
          ? l.amount || 0
          : l.currencyCode === "LBP"
            ? toUsd(0, l.amount || 0)
            : 0),
      0,
    );
    const kept = payoutKept ? toUsd(payoutKept.usd, payoutKept.lbp) : 0;
    const round = payoutRoundUp
      ? toUsd(payoutRoundUp.usd, payoutRoundUp.lbp)
      : 0;
    return Math.abs(paid + kept - round - owed) <= combinedTolerance;
  })();
  // Payout mode has nothing to collect by definition (cash basis), so only
  // the payout box decides — a stale per-currency override from collect
  // mode can never leave a phantom charge blocking Confirm.
  const isPaymentValid = payoutMode
    ? payoutBoxValid
    : combinedTotalUSD <= 0 ||
      paidUSD + waivedUSD + discountUSD >=
        combinedTotalUSD + extraUSD - combinedTolerance;
  // LIRA-319 — the extra in the basket's currency (owner decision): an
  // LBP-only basket books it in LBP (back from the input's USD at the same
  // operator rate, whole LBP), every other basket in USD (cents).
  const basketExtra = (() => {
    if (!(extraUSD > 0)) return { usd: 0, lbp: 0 };
    if (netChargeUsd <= 0 && netChargeLbp > 0 && exchangeRate > 0) {
      return { usd: 0, lbp: Math.round(extraUSD * exchangeRate) };
    }
    return { usd: Math.round(extraUSD * 100) / 100, lbp: 0 };
  })();

  // LIRA-341 — the discount in the basket's currency, by the same rule as
  // the extra: an LBP-only basket books it in LBP, every other in USD.
  const basketDiscount = (() => {
    if (!(discountUSD > 0)) return { usd: 0, lbp: 0 };
    if (netChargeUsd <= 0 && netChargeLbp > 0 && exchangeRate > 0) {
      return { usd: 0, lbp: Math.round(discountUSD * exchangeRate) };
    }
    return { usd: Math.round(discountUSD * 100) / 100, lbp: 0 };
  })();

  // LIRA-310: a waive is only good for the gap it was taken on. When the
  // payment (or the basket) changes so the gap no longer equals the waived
  // amount, drop it — a stale claim would be refused by the server, and the
  // full total is due again.
  useEffect(() => {
    if (!waived) return;
    const gap = combinedTotalUSD + extraUSD - discountUSD - paidUSD;
    if (Math.abs(gap - waivedUSD) > combinedTolerance) setWaived(null);
  }, [
    waived,
    waivedUSD,
    combinedTotalUSD,
    extraUSD,
    discountUSD,
    paidUSD,
    combinedTolerance,
  ]);

  if (!isOpen) return null;
  // Checkout closes the session (is_active = 0), so activeSession goes null
  // right after a successful checkout — keep rendering the success view.
  if (!activeSession && !checkoutSuccess) return null;

  const handleCheckout = async () => {
    if (!activeSession) {
      setError(t("checkout.errorNoSession"));
      return;
    }

    if (!user) {
      setError(t("checkout.errorNoUser"));
      return;
    }

    if (cartItems.length === 0) {
      setError(t("checkout.errorEmptyCart"));
      return;
    }

    if (!isPaymentValid) {
      setError(t("checkout.errorPaymentMismatch"));
      return;
    }

    if (customerAccountBlocked) {
      setError(t("checkout.errorAccountNeedsPhone"));
      return;
    }

    setIsProcessing(true);
    setError(null);

    try {
      // Build cart items: apply the per-item discount (reduces recorded profit)
      // and, for cashout items, stamp the OPERATOR-CHOSEN payout method for
      // that item's own currency — never the basket's charge-collection
      // primaryMethod, which answers a different question (how the customer
      // paid IN, not how the shop pays OUT). Payment is collected once at the
      // basket level — the item formData carries no payment method of its
      // own otherwise.
      const updatedCartItems = cartItems.map((item) => {
        const discount = itemDiscounts[item.id] ?? 0;
        const updatedFormData = applyItemDiscount(item, discount);

        // For RECEIVE/cashout items, stamp the resolved payout method for
        // THIS item's currency (financial.ts's cashoutMethod enum — CASH /
        // CUSTOMER_ACCOUNT / OMT / WHISH / BINANCE — is shared across every
        // provider this repository handles, including app wallets/Binance).
        // A Binance item's cart `currency` is the mechanical "USDT" tag, not
        // USD/LBP — but its cash side is folded into the USD payout bucket
        // (`binanceCashSide`), so it correctly falls through to the USD
        // method below.
        // LIRA-402: in payout mode a General cash-out was paid through the
        // payout box — stamp the method its lines in that currency share
        // (else CASH); an OMT/Whish SYSTEM item keeps its own row's method.
        if (isCashoutItem(item)) {
          const itemCurrency = item.currency === "LBP" ? "LBP" : "USD";
          updatedFormData.cashoutMethod =
            payoutMode && !SYSTEM_CASHOUT_MODULES.has(item.module)
              ? payoutBoxMethodFor(payoutBoxLines, itemCurrency)
              : itemCurrency === "LBP"
                ? resolvedPayoutMethodLbp
                : resolvedPayoutMethodUsd;
        }

        return {
          id: item.id,
          module: item.module,
          label: item.label,
          amount: item.amount,
          currency: item.currency,
          formData: updatedFormData,
          ipcChannel: item.ipcChannel,
        };
      });

      const result = await api.session.checkout(
        {
          sessionId: activeSession.id,
          cartItems: updatedCartItems,
          paidByMethod: primaryMethod,
          payments: allPaymentLegs,
          exchangeRate,
          // T3 keep-change: standalone profit-only row, not linked to any item.
          // The server verifies it against the basket's net charge (G42). Only
          // sent while there is a charge to keep it from — when the payment
          // input is hidden (net charge 0) a stale value from an earlier
          // render must not ride along and get the checkout refused.
          ...(keptChange &&
          hasChargeToCollect &&
          (keptChange.usd > 0 || keptChange.lbp > 0)
            ? {
                kept_change_usd: keptChange.usd,
                kept_change_lbp: keptChange.lbp,
              }
            : {}),
          // LIRA-402: the payout box's "− Less" (kept change) and "+ Extra"
          // (round-up), only while the payout box is shown — the same keys
          // every standalone payout screen sends.
          ...(payoutMode &&
          payoutKept &&
          (payoutKept.usd > 0 || payoutKept.lbp > 0)
            ? {
                kept_change_usd: payoutKept.usd,
                kept_change_lbp: payoutKept.lbp,
              }
            : {}),
          ...(payoutMode &&
          payoutRoundUp &&
          (payoutRoundUp.usd > 0 || payoutRoundUp.lbp > 0)
            ? {
                rounding_given_usd: payoutRoundUp.usd,
                rounding_given_lbp: payoutRoundUp.lbp,
              }
            : {}),
          // LIRA-310 Waive: sent next to the kept fields, each only when > 0
          // and only while there is a charge to waive from.
          ...(waived && hasChargeToCollect && waived.usd > 0
            ? { waived_usd: waived.usd }
            : {}),
          ...(waived && hasChargeToCollect && waived.lbp > 0
            ? { waived_lbp: waived.lbp }
            : {}),
          // LIRA-319: the basket extra, each currency only when > 0 (the
          // schema has no default — an absent key means "no extra").
          ...(basketExtra.usd > 0 ? { extra_usd: basketExtra.usd } : {}),
          ...(basketExtra.lbp > 0 ? { extra_lbp: basketExtra.lbp } : {}),
          // LIRA-341: the basket discount, each currency only when > 0 (no
          // schema default). Never with an extra (basketDiscount is 0 then)
          // or a waive (typing a discount drops it).
          ...(basketDiscount.usd > 0 && !waived
            ? { discount_usd: basketDiscount.usd }
            : {}),
          ...(basketDiscount.lbp > 0 && !waived
            ? { discount_lbp: basketDiscount.lbp }
            : {}),
          // Bug #4: absent = booked now.
          ...(checkoutTime ? { transaction_time: checkoutTime } : {}),
          userId: user.id,
        },
        idempotencyKey ? { idempotencyKey } : {},
      );

      if (result.success) {
        resetIdempotencyKey();
        logger.info(`Session checkout completed: ${result.itemCount} items`);
        // W1.b — snapshot everything the receipt needs BEFORE clearCart()
        // wipes cartItems and the session closes (activeSession -> null).
        const itemCount = result.itemCount ?? cartItems.length;
        const receiptSnapshot: CheckoutSuccessState = {
          itemCount,
          sessionId: activeSession.id,
          customerName: activeSession.customer_name,
          customerPhone: activeSession.customer_phone,
          items: cartItems.map((item) => ({
            label: item.label,
            amount: item.amount,
            currency: item.currency,
            // POST-discount effective fee, in the item's own currency — what
            // was actually charged. getItemProfitCap returns 0 for item types
            // with no profit concept, which the receipt hides via its own
            // `> 0` check.
            fee: getItemProfitCap({
              ...item,
              formData: applyItemDiscount(item, itemDiscounts[item.id] ?? 0),
            }),
          })),
          legs: allPaymentLegs.map((l) => ({
            method: l.method,
            currency_code: l.currency_code,
            amount: l.amount,
            direction: l.direction ?? "IN",
            ...(l.kind ? { kind: l.kind } : {}),
          })),
          ...(basketExtra.usd > 0 || basketExtra.lbp > 0
            ? { extra: basketExtra }
            : {}),
        };
        clearCart();
        await refreshActiveSessions();
        appEvents.emit(
          "notification:show",
          t("checkout.completeNotice", { n: result.itemCount }),
          "success",
        );
        // LIRA-212 Tier A: a checkout can book a 'Session Debt' row on the
        // client's account — let TopBar's session balance badge refresh live.
        appEvents.emit("debt:changed");
        // No auto-print (ticket: sessions skip the auto-dialog) — show the
        // Print + Close success view instead of closing immediately.
        setCheckoutSuccess(receiptSnapshot);
      } else {
        setError(result.error || t("checkout.failed"));
        logger.error(`Session checkout failed: ${result.error}`);
      }
    } catch (err) {
      // LIRA-247: `err instanceof Error` is false for a thrown ApiError (a
      // plain `{status,message,details}` object, e.g. a web 403 role
      // refusal), so it used to fall back to "Checkout failed" and hide the
      // real reason.
      const msg = getApiErrorMessage(err, t("checkout.failed"));
      setError(msg);
      logger.error(`Session checkout error: ${msg}`);
    } finally {
      setIsProcessing(false);
    }
  };

  /** W1.b explicit Print button (no auto-print for sessions). Builds the
   *  receipt purely from the checkout snapshot — see sessionReceipt.ts for
   *  why this can't go through printServiceReceiptByTransaction. */
  const handlePrintReceipt = async () => {
    if (!checkoutSuccess) return;
    let printer = "";
    try {
      const settings = await api.getAllSettings();
      printer =
        (settings?.find(
          (s: { key_name: string; value: string }) =>
            s.key_name === "receipt_printer",
        )?.value as string) || "";
    } catch {
      // no configured printer — printReceipt falls back to a print window
    }
    const text = buildSessionCheckoutReceiptText({
      shop: shopInfo,
      sessionId: checkoutSuccess.sessionId,
      customerName: checkoutSuccess.customerName,
      customerPhone: checkoutSuccess.customerPhone,
      items: checkoutSuccess.items,
      legs: checkoutSuccess.legs,
      ...(checkoutSuccess.extra ? { extra: checkoutSuccess.extra } : {}),
    });
    await printReceipt({
      text,
      printer,
      ...(shopInfo.logo ? { logo: shopInfo.logo } : {}),
    });
  };

  const handleSuccessClose = () => {
    setCheckoutSuccess(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/70"
        onClick={checkoutSuccess ? handleSuccessClose : onClose}
      />

      {/* Modal */}
      <div className="relative bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {checkoutSuccess ? (
          <>
            {/* Success header (W1.b) — activeSession is already null here
                (checkout closes the session), so everything renders from the
                snapshot captured right before clearCart(). */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-700/50">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 bg-emerald-600/20 rounded-lg flex items-center justify-center">
                  <CheckCircle className="w-5 h-5 text-emerald-400" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-white">
                    {t("checkout.completeTitle")}
                  </h2>
                  <p className="text-xs text-slate-400">
                    {checkoutSuccess.customerName || t("checkout.walkIn")} —{" "}
                    {t(
                      checkoutSuccess.itemCount !== 1
                        ? "checkout.itemsProcessed"
                        : "checkout.itemProcessed",
                      { n: checkoutSuccess.itemCount },
                    )}
                  </p>
                </div>
              </div>
              <button
                onClick={handleSuccessClose}
                className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Success body */}
            <div className="flex-1 overflow-y-auto px-5 py-10 flex flex-col items-center justify-center gap-3 text-center">
              <CheckCircle className="w-12 h-12 text-emerald-400" />
              <p className="text-sm text-slate-300">
                {t("checkout.completeBody")}
              </p>
            </div>

            {/* Success footer — explicit Print button only, no auto-print
                (the ticket: sessions skip the auto-dialog). */}
            <div className="px-5 py-4 border-t border-slate-700/50 flex gap-3">
              <button
                onClick={handlePrintReceipt}
                className="flex-1 py-2.5 rounded-lg font-medium text-sm text-slate-200 bg-slate-800 hover:bg-slate-700 transition-colors flex items-center justify-center gap-2"
              >
                <Printer className="w-4 h-4" />
                {t("checkout.printReceipt")}
              </button>
              <button
                onClick={handleSuccessClose}
                className="flex-1 py-2.5 rounded-lg font-semibold text-sm text-white bg-emerald-600 hover:bg-emerald-500 transition-colors"
              >
                {tc("actions.close")}
              </button>
            </div>
          </>
        ) : (
          activeSession && (
            <>
              {/* Header */}
              <div className="flex items-center justify-between px-5 py-4 border-b border-slate-700/50">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 bg-emerald-600/20 rounded-lg flex items-center justify-center">
                    <ShoppingCart className="w-5 h-5 text-emerald-400" />
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-white">
                      {t("checkout.title")}
                    </h2>
                    <p className="text-xs text-slate-400">
                      {activeSession.customer_name || t("checkout.walkIn")} —{" "}
                      {t(
                        cartItems.length !== 1
                          ? "checkout.itemMany"
                          : "checkout.itemOne",
                        { n: cartItems.length },
                      )}
                    </p>
                  </div>
                </div>
                <button
                  onClick={onClose}
                  disabled={isProcessing}
                  className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Body — scrollable */}
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {/* Cart Items with Per-Item Payment Method */}
                <div className="space-y-3">
                  <h3 className="text-sm font-medium text-slate-300">
                    {t("checkout.cartItems")}
                  </h3>
                  {Array.from(groupedItems.entries()).map(([module, items]) => (
                    <div
                      key={module}
                      className="bg-slate-800/50 border border-slate-700/40 rounded-lg p-3"
                    >
                      <div className="text-xs font-medium text-slate-400 mb-2">
                        {moduleLabel(module, t)}
                      </div>
                      <div className="space-y-2">
                        {items.map((item) => {
                          const profitCap = getItemProfitCap(item);
                          const discount = itemDiscounts[item.id] ?? 0;
                          return (
                            <div key={item.id} className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-sm text-slate-200 truncate flex-1 min-w-0">
                                  {item.label}
                                </span>
                                {/* Amount — customer perspective only. Binance
                              items show their CASH side in USD (the USDT is
                              the service, named in the label; the wallet
                              movement is shop bookkeeping). */}
                                <span
                                  className={`text-sm font-mono whitespace-nowrap min-w-[5rem] text-end shrink-0 ${
                                    item.amount < 0
                                      ? "text-red-400"
                                      : "text-emerald-400"
                                  }`}
                                >
                                  <Ltr>
                                    {item.amount < 0 ? "-" : "+"}
                                    {binanceCashSide(item)
                                      ? `$${Math.abs(item.amount).toFixed(2)}`
                                      : formatAmount(
                                          item.amount,
                                          item.currency,
                                        )}
                                  </Ltr>
                                </span>
                              </div>

                              {/* Per-item discount — capped at the item's profit.
                            Hidden for items with no profit concept. */}
                              {profitCap > 0 && (
                                <div className="flex items-center justify-end gap-2 ps-1">
                                  <label className="text-[11px] text-slate-400 whitespace-nowrap">
                                    <Trans
                                      t={t}
                                      i18nKey="checkout.discountMax"
                                      values={{
                                        amount: formatAmount(
                                          profitCap,
                                          item.currency,
                                        ),
                                      }}
                                      components={{ ltr: <bdi dir="ltr" /> }}
                                    />
                                  </label>
                                  <DecimalInput
                                    value={discount}
                                    decimals={item.currency === "LBP" ? 0 : 2}
                                    onChange={(raw) => {
                                      const clamped = Math.min(
                                        Math.max(0, raw || 0),
                                        profitCap,
                                      );
                                      setItemDiscounts((prev) => ({
                                        ...prev,
                                        [item.id]: clamped,
                                      }));
                                    }}
                                    className="w-28 bg-slate-900 border border-slate-600 rounded-md px-2 py-1 text-xs text-white font-mono text-end focus:outline-none focus:border-orange-500"
                                    placeholder="0"
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Basket total — combined USD/LBP breakdown, shown once before the
              payment section since the pooled MultiPaymentInput below only
              displays its running total in USD-equivalent. */}
                {(netUsd !== 0 || netLbp !== 0) && (
                  <div className="bg-slate-800/50 border border-slate-700/40 rounded-lg px-3 py-2 flex items-center justify-between">
                    <span className="text-sm font-medium text-slate-300">
                      {t("checkout.total")}
                    </span>
                    <span className="flex items-center gap-3 font-mono text-sm">
                      {netUsd !== 0 && (
                        <span
                          className={
                            netUsd < 0 ? "text-red-400" : "text-emerald-400"
                          }
                        >
                          <Ltr>
                            {netUsd < 0 ? "-" : ""}
                            {formatAmount(netUsd, "USD")}
                          </Ltr>
                        </span>
                      )}
                      {netLbp !== 0 && (
                        <span
                          className={
                            netLbp < 0 ? "text-red-400" : "text-emerald-400"
                          }
                        >
                          <Ltr>
                            {netLbp < 0 ? "-" : ""}
                            {formatAmount(netLbp, "LBP")}
                          </Ltr>
                        </span>
                      )}
                    </span>
                  </div>
                )}

                {/* MultiPaymentInput — one pooled section covering both currencies.
              Pre-seeded with one row per positive currency total, opening
              directly in split mode instead of two separate widgets.
              Gated on the NET charge (owner decision #11-A, 2026-09-24):
              netChargeUsd/Lbp already excludes any OMT/Whish SYSTEM payout
              (that box never reduces this — BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md
              §2 bug 2's exact scenario, a same-currency SYSTEM payout hiding
              the charge collection, still can't happen), so only a
              General-drawer CASH payout can bring this to 0 — correctly, by
              design: when it fully covers the charge there is nothing left
              to collect. */}
                {hasChargeToCollect && (
                  <div className="space-y-1">
                    <MultiPaymentInput
                      key={`payment-${paymentInputKey}`}
                      // Per-currency totals (multi-currency engine): the NET
                      // charge (owner decision #11-A) keeps its native
                      // composition, so an LBP-only basket's prefill is
                      // rate-invariant — editing the modal rate no longer
                      // re-derives it through a USD scalar (the T2 bug,
                      // docs/plans/done_plans/MULTI_CURRENCY_PAYMENT_PLAN.md MCP-4).
                      // LIRA-310: a Waive comes off its own currency's
                      // bucket, so Remaining (and the Waive) go away.
                      totals={[
                        ...(netChargeUsd - (waived?.usd ?? 0) > 0
                          ? [
                              {
                                amount: netChargeUsd - (waived?.usd ?? 0),
                                currency: "USD",
                              },
                            ]
                          : []),
                        ...(netChargeLbp - (waived?.lbp ?? 0) > 0
                          ? [
                              {
                                amount: netChargeLbp - (waived?.lbp ?? 0),
                                currency: "LBP",
                              },
                            ]
                          : []),
                      ]}
                      // Session payments convert at the BUY side (owner decision
                      // 2026-07-06), stated explicitly.
                      rate={{
                        side: "buy",
                        value: exchangeRate,
                        onTyped: handleRateChange,
                      }}
                      currency="USD"
                      totalAmountCurrency="USD"
                      prefill={{
                        lines: paymentInitialLines,
                        method: chosenFirstMethod ?? initialMethod,
                      }}
                      onChange={handlePaymentLinesChange}
                      change={{
                        onReturn: setReturnLines,
                        onKept: setKeptChange,
                        // Owner decision #11-A: suggest whole USD notes + an
                        // LBP remainder for change (the dual-currency drawer
                        // convention) instead of one lump-sum USD figure, so
                        // the owner's "40$ + 10,000 LBP" example seeds itself.
                        smartSplit: true,
                      }}
                      // The customer pays the shop: change kept = profit.
                      payer="customer"
                      client={{
                        requiredForDebt: true,
                        known: hasClient,
                        id: sessionClientId,
                        fetchVouchers: fetchClientVouchers,
                      }}
                      // Change the cashier does not hand back becomes store
                      // credit: one more OUT CUSTOMER_ACCOUNT leg, booked by
                      // SessionPaymentService against the session client
                      // (resolved from name+phone, the same rule `hasClient`
                      // applies). Without a client the change is kept.
                      unreturnedChangeTo="CUSTOMER_ACCOUNT"
                      paymentMethods={paymentMethodOptions}
                      currencies={currencies}
                      // LIRA-319 / LIRA-341 (owner decisions): the basket
                      // takes ONE extra or ONE discount, here at the
                      // checkout — the input's "- Discount | + Extra"
                      // switch. It adjusts its own total and reports each;
                      // the discount's cap (the basket's profit) is checked
                      // by the server, whose message shows the limit.
                      // LIRA-319 / LIRA-341: no Waive while an extra or a
                      // discount is set (`waive: false` also stops the
                      // input's built-in waive, which would grow the
                      // discount); otherwise the page books it as `waived`.
                      adjust={{
                        discount: {
                          onChange: (d) =>
                            handleDiscountChange(adjustAmount(d)),
                        },
                        extra: {
                          onChange: (e) => handleExtraChange(adjustAmount(e)),
                        },
                        waive:
                          extraUSD > 0 || discountUSD > 0
                            ? false
                            : { onWaive: handleWaiveRemaining },
                      }}
                      label={t("checkout.payment")}
                    />
                  </div>
                )}

                {/* LIRA-402 — the payout box: the SAME payment box the
              standalone payout screens use (payer "payout"), for the General
              money the shop hands out — the payout left after netting plus
              any exchange payout. Split, both currencies, a method per line,
              and the "− Less | + Extra" line (kept change / change rounding,
              $5 / 450,000 LBP cap). */}
                {payoutMode && (
                  <div className="space-y-1" data-testid="checkout-payout-box">
                    {generalChargeUsd + generalChargeLbp > 0 && (
                      <p className="text-[11px] text-slate-400">
                        {t("checkout.payoutBoxNettedNote")}
                      </p>
                    )}
                    <MultiPaymentInput
                      key={`payout-${payoutBoxKey}`}
                      totals={[
                        ...(payoutBoxUsd >= 0.01
                          ? [{ amount: payoutBoxUsd, currency: "USD" }]
                          : []),
                        ...(payoutBoxLbp >= 0.5
                          ? [{ amount: payoutBoxLbp, currency: "LBP" }]
                          : []),
                      ]}
                      rate={{
                        side: "buy",
                        value: exchangeRate,
                        onTyped: handleRateChange,
                      }}
                      currency={payoutBoxCurrency}
                      totalAmountCurrency={payoutBoxCurrency}
                      prefill={{
                        method: "CASH",
                        lines: [
                          ...(payoutBoxUsd >= 0.01
                            ? [
                                {
                                  method: "CASH",
                                  currencyCode: "USD",
                                  amount: payoutBoxUsd,
                                },
                              ]
                            : []),
                          ...(payoutBoxLbp >= 0.5
                            ? [
                                {
                                  method: "CASH",
                                  currencyCode: "LBP",
                                  amount: payoutBoxLbp,
                                },
                              ]
                            : []),
                        ],
                      }}
                      onChange={setPayoutLines}
                      change={{ onKept: setPayoutKept }}
                      payout={{ onRoundUp: setPayoutRoundUp }}
                      payer="payout"
                      client={{ requiredForDebt: true, known: hasClient }}
                      paymentMethods={payoutMethodChoices}
                      currencies={currencies}
                      label={t("checkout.payoutBox")}
                    />
                  </div>
                )}

                {goesTo && (
                  <div
                    data-testid="checkout-goes-to"
                    className="bg-slate-800/50 border border-slate-700/40 rounded-lg px-3 py-2 text-sm"
                  >
                    <div className="text-xs font-medium text-slate-300 mb-1">
                      {t("checkout.goesTo")}
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">
                        {goesTo.systemDrawer === "WHISH"
                          ? t("checkout.whishCashDrawer")
                          : t("checkout.omtCashDrawer")}
                      </span>
                      <span className="font-mono text-emerald-400">
                        <Ltr>{goesTo.systemText}</Ltr>
                      </span>
                    </div>
                    {goesTo.generalText && (
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">
                          {t("checkout.general")}
                        </span>
                        <span className="font-mono text-emerald-400">
                          <Ltr>{goesTo.generalText}</Ltr>
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Payout to customer (loto prize / RECEIVE / Binance cash out) —
              the GROSS cash-out per currency, shown here for full visibility
              regardless of what actually still needs a separate leg, with an
              operator-chosen METHOD per currency (BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md
              §4 Phase F): CASH / OMT Wallet / Whish Wallet / Binance / Customer
              Account. Defaults to the pre-existing derivation (CUSTOMER_ACCOUNT
              when the basket's charge is already on account, else CASH —
              lira-098), so an untouched basket behaves exactly as before.
              Binance cash-outs live in the usdt bucket (their payout is
              self-posted at replay) but still route through this same
              selectable payout leg.
              Owner decision #11-A (2026-09-24): a CASH-routed payout that is
              NOT an OMT/Whish SYSTEM item (loto prize / wallet / Binance) is
              netted against the charge above (see the "Payment" total) —
              only the physical excess, if any, still posts as its own leg.
              An OMT/Whish SYSTEM payout, or any non-cash payout, always
              posts here in full, unaffected by that netting. */}
                {(rowPayoutUsd > 0 || rowPayoutLbp > 0) && (
                  <div className="bg-slate-800/50 border border-slate-700/40 rounded-lg p-3 space-y-2">
                    <div className="text-xs font-medium text-slate-300">
                      {payoutMode
                        ? t("checkout.systemPayoutToCustomer")
                        : t("checkout.payoutToCustomer")}
                    </div>
                    {!payoutMode &&
                      hasChargeToCollect &&
                      (cashNetEligibleUsd > 0 || cashNetEligibleLbp > 0) && (
                        <p className="text-[11px] text-slate-400">
                          {t("checkout.payoutNetNote")}
                        </p>
                      )}
                    {rowPayoutUsd > 0 && (
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <span className="text-slate-400 shrink-0">
                          {tc("currency.USD")}
                        </span>
                        <span
                          className={`font-mono ${
                            resolvedPayoutMethodUsd === "CUSTOMER_ACCOUNT"
                              ? "text-emerald-400"
                              : "text-amber-400"
                          }`}
                        >
                          <Ltr>{formatAmount(-rowPayoutUsd, "USD")}</Ltr>
                        </span>
                        <select
                          data-testid="payout-method-select-USD"
                          value={resolvedPayoutMethodUsd}
                          onChange={(e) =>
                            setPayoutMethodOverride((prev) => ({
                              ...prev,
                              USD: e.target.value,
                            }))
                          }
                          className="bg-slate-900 border border-slate-600 rounded-md px-2 py-1 text-xs text-white focus:outline-none focus:border-orange-500"
                        >
                          {payoutMethodChoices.map((m) => (
                            <option key={m.code} value={m.code}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {rowPayoutLbp > 0 && (
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <span className="text-slate-400 shrink-0">
                          {tc("currency.LBP")}
                        </span>
                        <span
                          className={`font-mono ${
                            resolvedPayoutMethodLbp === "CUSTOMER_ACCOUNT"
                              ? "text-emerald-400"
                              : "text-amber-400"
                          }`}
                        >
                          <Ltr>{formatAmount(-rowPayoutLbp, "LBP")}</Ltr>
                        </span>
                        <select
                          data-testid="payout-method-select-LBP"
                          value={resolvedPayoutMethodLbp}
                          onChange={(e) =>
                            setPayoutMethodOverride((prev) => ({
                              ...prev,
                              LBP: e.target.value,
                            }))
                          }
                          className="bg-slate-900 border border-slate-600 rounded-md px-2 py-1 text-xs text-white focus:outline-none focus:border-orange-500"
                        >
                          {payoutMethodChoices.map((m) => (
                            <option key={m.code} value={m.code}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}

                <TransactionTimeOverride
                  value={checkoutTime}
                  onChange={setCheckoutTime}
                />

                {/* Error Display */}
                {error && (
                  <div className="flex items-start gap-2 bg-red-500/10 border border-red-500/30 rounded-lg p-3">
                    <AlertTriangle className="w-4 h-4 text-red-400 mt-0.5 shrink-0" />
                    <p className="text-sm text-red-300">{error}</p>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="px-5 py-4 border-t border-slate-700/50 flex gap-3">
                <button
                  onClick={onClose}
                  disabled={isProcessing}
                  className="flex-1 py-2.5 rounded-lg font-medium text-sm text-slate-300 bg-slate-800 hover:bg-slate-700 transition-colors disabled:opacity-50"
                >
                  {tc("actions.cancel")}
                </button>
                <button
                  data-testid="session-checkout-confirm"
                  onClick={handleCheckout}
                  disabled={
                    isProcessing ||
                    cartItems.length === 0 ||
                    !isPaymentValid ||
                    customerAccountBlocked
                  }
                  className="flex-1 py-2.5 rounded-lg font-semibold text-sm text-white bg-emerald-600 hover:bg-emerald-500 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {isProcessing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {t("checkout.processing")}
                    </>
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4" />
                      {t("checkout.confirm")}
                    </>
                  )}
                </button>
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
}
