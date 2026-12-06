/**
 * Partners Module – LIRA-037
 * Full partner management: balances, ledger, settlements, transactions.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { Trans, useTranslation } from "react-i18next";
import { usePaymentPolicy } from "@liratek/ui/payment/PaymentPolicyProvider";
import { adjustByCurrency } from "@liratek/ui/payment/adjust";
import { formatNumber } from "@liratek/ui/i18n/format";
import { DirIcon } from "@liratek/ui/components/ui/DirIcon";
import { Ltr } from "@liratek/ui/components/ui/Ltr";
import { useFormat } from "@/i18n/useFormat";
import {
  Users,
  Plus,
  Phone,
  FileText,
  TrendingUp,
  TrendingDown,
  Minus,
  X,
  Edit2,
  DollarSign,
  Wallet,
  ArrowDownLeft,
  ArrowUpRight,
  RefreshCw,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  ToggleLeft,
  Eraser,
} from "lucide-react";
import { useShopBase } from "@/hooks/useShopBase";
import { PROVIDER_BRANDS, brandOf } from "@/shared/brand/providerBrands";
import { ProviderLogo } from "@/shared/components/ProviderLogo";
import { useAuth } from "@/features/auth/context/AuthContext";
import { useSellRate } from "@/hooks/useSellRate";
import type {
  Partner,
  PartnerLedgerEntry,
  PartnerBalance,
  PartnerBalanceBreakdown,
  LedgerFilters,
  PartnerWithBalance,
} from "@/types/electron";
import type { PartnerLedgerGroup } from "@liratek/core";
import {
  appEvents,
  BALANCE_BORDER_COLOR,
  BALANCE_EPS,
  BALANCE_TEXT_COLOR,
  balanceTextColor,
  combinedBalanceBucket,
  CounterpartySettleModal,
  PageHeader,
  DecimalInput,
  SettleDiscountLine,
  Select,
  useApi,
  type Money,
  type PaymentLine,
  type ServiceProviderEntity,
} from "@liratek/ui";
import { useModalFocusFix } from "@/shared/hooks/useModalFocusFix";
import { useIdempotencyKey } from "@/shared/hooks/useIdempotencyKey";
import { TableModal } from "@/shared/components/TableModal";
import { DayRangeFilter } from "@/shared/components/DayRangeFilter";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import { formatCurrency } from "@/utils/currency";
import {
  capPartnerDiscount,
  partnerDiscountOverpaid,
  partnerDiscountRoom,
} from "../../utils/settlementDiscount";
import { partnerLegMethods } from "../../utils/partnerLegMethods";
import { PartnerSettleSheet } from "../../components/PartnerSettleSheet";

// ─── helpers ─────────────────────────────────────────────────────────────────

function fmtUSD(n: number) {
  return formatNumber(n, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

/** Was `Intl.NumberFormat("en-LB", …)`: en-LB and en-US print the LBP
 *  currency format identically ("LBP 1,500,000"). */
function fmtLBP(n: number) {
  return formatNumber(n, {
    style: "currency",
    currency: "LBP",
    maximumFractionDigits: 0,
  });
}

/**
 * USDT — `partner_ledger.currency` and `financial_services.currency` both
 * carry USDT as a real third currency (neither column has a CHECK
 * constraint; the Binance flow writes it explicitly, e.g. `CryptoForm.tsx`'s
 * `currency: "USDT"` on `addOMTTransaction`). Reuses the existing generic
 * `formatCurrency` (rule 14) — the SAME "N.NN USDT" suffix convention
 * already displayed inline for USDT elsewhere in the app (`CryptoForm.tsx`,
 * `CompactStats.tsx`) — rather than inventing a new one.
 */
function fmtUSDT(n: number) {
  return formatCurrency(n, "USDT");
}

/**
 * Single named dispatcher (rule 14) for a ledger amount's USD/LBP/USDT
 * formatter choice. Before this fix, `LedgerRow` had TWO copies of a
 * two-way `currency === "USD" ? fmtUSD(...) : fmtLBP(...)` ternary (its own
 * amount cell, and the expanded financial-service detail row's amount) —
 * both silently ran a USDT amount through `fmtLBP`, which is not just the
 * wrong symbol but also the wrong rounding (`fmtLBP` has
 * `maximumFractionDigits: 0`): a 45.50 USDT entry rendered "LBP 46".
 * Unrecognized/null currency falls through to `fmtLBP`, matching the prior
 * ternaries' behaviour for anything that wasn't literally "USD".
 */
function fmtByCurrency(amount: number, currency: string | null): string {
  if (currency === "USD") return fmtUSD(amount);
  if (currency === "USDT") return fmtUSDT(amount);
  return fmtLBP(amount);
}

const LEDGER_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
};

/**
 * `usd`/`lbp` = `SUM(DEBIT) - SUM(CREDIT)` (`PartnerRepository.getBalance`):
 * DEBIT = partner owes the shop (positive), CREDIT = shop owes the partner
 * (negative) — see the ledger comment above `LedgerRow`. So POSITIVE here
 * means the OPPOSITE of the owner's rule ("positive = shop owes"); the
 * normalized "shop owes" amount is `-usd`/`-lbp`, which is what gets handed
 * to the shared `@liratek/ui` bucket/colour helpers. Two bugs fixed
 * together (Balance Pages colour audit, 2026-08-11):
 *   1. Polarity — CREDIT (negative usd/lbp, shop owes) is now GREEN, DEBIT
 *      (positive, partner owes shop) is now RED. Was the reverse.
 *   2. OR-across-currency — the old `usd > 0 || lbp > 0` colored a partner
 *      owed +$5 USD but owing 100,000 LBP an all-green card off the USD
 *      alone. `combinedBalanceBucket` buckets each currency independently
 *      and only agrees on a colour when both currencies agree (or one is
 *      zero) — a genuine mixed-sign row renders NEUTRAL, not a guess.
 * Callers that already zero-pad one side (`balanceColor(partner.usd, 0)`,
 * `balanceColor(0, partner.lbp)`) get a plain per-currency decision, same as
 * before except for polarity + epsilon; only `PartnerCard`'s combined calls
 * (passing both real values) are affected by the OR-bug fix.
 */
function balanceColor(usd: number, lbp: number) {
  return BALANCE_TEXT_COLOR[combinedBalanceBucket(-usd, -lbp, BALANCE_EPS)];
}

function balanceBorderColor(usd: number, lbp: number) {
  return BALANCE_BORDER_COLOR[combinedBalanceBucket(-usd, -lbp, BALANCE_EPS)];
}

function BalanceIcon({ usd, lbp }: { usd: number; lbp: number }) {
  const bucket = combinedBalanceBucket(-usd, -lbp, BALANCE_EPS);
  if (bucket === "SHOP_OWES")
    return <TrendingUp className="w-4 h-4 text-emerald-400" />;
  if (bucket === "COUNTERPARTY_OWES")
    return <TrendingDown className="w-4 h-4 text-red-400" />;
  return <Minus className="w-4 h-4 text-slate-400" />;
}

// CQ-11 — split-leg settlement methods (MultiPaymentInput): ONE fixed list
// shared with the by-day sheet (`utils/partnerLegMethods.ts`, rule 14).
// CLIENT_ACCOUNT stays reachable only via the old modal's separate "Cash
// moved" checkbox below (unticked).

// ─── Modal shell ──────────────────────────────────────────────────────────────

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useModalFocusFix(true);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
      <div className="bg-slate-800 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-md">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-700">
          <h2 className="text-white font-semibold text-base">{title}</h2>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

// ─── Add/Edit Partner Modal ───────────────────────────────────────────────────

interface PartnerFormModalProps {
  partner: Partner | null; // null = add mode
  onClose: () => void;
  onSaved: () => void;
}

function PartnerFormModal({
  partner,
  onClose,
  onSaved,
}: PartnerFormModalProps) {
  const { t } = useTranslation(["partners", "common"]);
  const { partnerSystem } = useShopBase();
  const [name, setName] = useState(partner?.name ?? "");
  const [phone, setPhone] = useState(partner?.phone ?? "");
  const [notes, setNotes] = useState(partner?.notes ?? "");
  const [systemAssociation, setSystemAssociation] = useState<string>(
    partner?.system_association ?? partnerSystem,
  );
  // FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 4a — the real,
  // tenant-scoped provider list from `service_providers`, replacing the
  // hardcoded `{None, <shop's non-owned system>}` pair. `partnerSystem`
  // (OMT/WHISH) is still a valid provider `code` in this list, so the
  // default selection above keeps working unchanged once it loads.
  const [providers, setProviders] = useState<ServiceProviderEntity[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const api = useApi();

  useEffect(() => {
    api
      .getActiveServiceProviders()
      .then(setProviders)
      .catch(() => setProviders([]));
  }, [api]);

  async function handleSubmit() {
    if (!name.trim()) {
      appEvents.emit("notification:show", t("form.nameRequired"), "error");
      return;
    }
    setSubmitting(true);
    try {
      let result;
      if (partner) {
        result = await api.partners.update(partner.id, {
          name: name.trim(),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          system_association: systemAssociation || null,
        });
      } else {
        result = await api.partners.create({
          name: name.trim(),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          system_association: systemAssociation || null,
        });
      }
      if (result.success) {
        appEvents.emit(
          "notification:show",
          partner ? t("form.updated") : t("form.created"),
          "success",
        );
        onSaved();
        onClose();
      } else {
        appEvents.emit(
          "notification:show",
          result.error ?? t("form.saveFailed"),
          "error",
        );
      }
    } catch {
      appEvents.emit("notification:show", t("form.saveError"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      title={partner ? t("form.editTitle") : t("form.addTitle")}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div>
          <label className="text-xs text-slate-400 block mb-1">
            {t("form.name")} <span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            data-testid="partner-form-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
            placeholder={t("form.namePlaceholder")}
            autoFocus
          />
        </div>
        <div>
          <label className="text-xs text-slate-400 block mb-1">
            {t("form.phone")}
          </label>
          <input
            type="text"
            data-testid="partner-form-phone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
            placeholder="+961 XX XXX XXX" // i18n-exempt: phone format sample
          />
        </div>
        <div>
          <label className="text-xs text-slate-400 block mb-1">
            {t("form.systemAssociation")}
          </label>
          <Select
            value={systemAssociation}
            onChange={(v) => setSystemAssociation(v)}
            options={[
              { value: "", label: t("form.none") },
              ...providers.map((p) => ({ value: p.code, label: p.label })),
            ]}
            buttonClassName="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
          />
          <p className="text-xs text-slate-500 mt-1">{t("form.systemHint")}</p>
        </div>
        <div>
          <label className="text-xs text-slate-400 block mb-1">
            {t("common.notes")}
          </label>
          <textarea
            data-testid="partner-form-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500 resize-none"
            placeholder={t("common.notesPlaceholder")}
          />
        </div>
        <div className="flex gap-3 pt-1">
          <button
            onClick={onClose}
            className="flex-1 py-2.5 bg-slate-700 hover:bg-slate-600 text-slate-300 font-medium rounded-lg transition-colors text-sm"
          >
            {t("common:actions.cancel")}
          </button>
          <button
            data-testid="partner-form-submit"
            onClick={handleSubmit}
            disabled={submitting || !name.trim()}
            className="flex-1 py-2.5 bg-violet-600 hover:bg-violet-700 disabled:bg-slate-700 disabled:text-slate-500 text-white font-semibold rounded-lg transition-colors text-sm"
          >
            {submitting
              ? t("form.saving")
              : partner
                ? t("form.update")
                : t("form.create")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Settlement Modal ─────────────────────────────────────────────────────────

interface SettleModalProps {
  partner: PartnerWithBalance;
  onClose: () => void;
  onSettled: () => void;
}

function SettleModal({ partner, onClose, onSettled }: SettleModalProps) {
  const { t } = useTranslation(["partners", "common"]);
  // LIRA-412 (FR-003) — "Allow discount" off: no Discount line, none sent.
  const { allowDiscount } = usePaymentPolicy();
  const [currency, setCurrency] = useState<"USD" | "LBP">("USD");
  // CQ-11: split-leg settlement (MultiPaymentInput) is the default path —
  // legs are locked to `currency` (the `currencies` prop below offers only
  // the one selected currency, so the operator can never build a
  // cross-currency leg the backend would reject).
  //
  // LIRA-080 convention (matches the Suppliers / Accounts "Add Credit/Debt"
  // modals): a "Cash moved" checkbox, default TICKED — ticked keeps today's
  // default split-leg cash settlement; unticked swaps to a plain manual
  // amount with no legs, settling the partner balance on paper only (no
  // drawer change). `useClientAccount` is kept as the internal flag the rest
  // of this component already branches on; CLIENT_ACCOUNT settles no money
  // at all (partner_ledger.settlement_method CHECK + PartnerService both
  // keep it legacy-field-only) — it's the WIRE value the paper path still
  // sends (see the settlementMethod comment in handleSettle below), even
  // though the UI no longer calls it "Client Account" (no client is ever
  // involved).
  const [cashMoved, setCashMoved] = useState(true);
  const useClientAccount = !cashMoved;
  const [clientAccountAmount, setClientAccountAmount] = useState("");
  const [settleLines, setSettleLines] = useState<PaymentLine[]>([]);
  // LIRA-313 — change handed back on an overpaid settlement (OUT legs).
  // Change NOT handed back stays on the partner's balance: the settlement
  // amount is the net (paid − change), so it simply crosses zero.
  const [settleReturnLegs, setSettleReturnLegs] = useState<PaymentLine[]>([]);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // CQ-10: bundled discount — forgives part of what the partner owes,
  // alongside the settlement. Denominated in the SAME currency as the
  // settlement itself (the settle API is single-amount/single-currency), and
  // capped at that currency's balance.
  // LIRA-412 (T032) — with cash moved, the payment box owns the Discount
  // (`adjust.perCurrency`, Waive inside); this holds what it reports. The
  // paper-only settle has no box, so it keeps its own typed field.
  const [discountReport, setDiscountReport] = useState<Money[]>([]);
  const [discountAmount, setDiscountAmount] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const api = useApi();
  // LIRA-401 — mounted only while open: one key per open, so a double
  // tap or a retry books once and the next open is a new payment.
  const idempotencyKey = useIdempotencyKey(true);
  // Settlements convert at the BUY side (owner decision 2026-07-06), same as
  // every other MultiPaymentInput in the app — inert here in practice since
  // legs are locked to one currency, but kept real (not the 89000 fallback)
  // for consistency and safety if that ever changes.
  const { buyRate: exchangeRate } = useSellRate();
  // Owner decision 2026-10-07: the rate the cashier actually used — the
  // payment input's rate box, hand-edited or not (reported via
  // onExchangeRateChange, also on mount). Sent as `exchange_rate` and
  // stamped on the PARTNER_SETTLEMENT row; never converts an amount.
  const [paymentRate, setPaymentRate] = useState<number | undefined>();
  const usedRate = paymentRate ?? exchangeRate;

  const validLines = settleLines.filter((l) => l.amount > 0);
  const validReturnLegs = settleReturnLegs.filter((l) => l.amount > 0);
  // LIRA-313 — the settlement pays what was paid minus the change handed
  // back; the server re-derives the same net from the legs.
  const legsAmount =
    validLines.reduce((s, l) => s + l.amount, 0) -
    validReturnLegs.reduce((s, l) => s + l.amount, 0);
  const parsedAmount = useClientAccount
    ? parseFloat(clientAccountAmount) || 0
    : legsAmount;
  const isValid = parsedAmount > 0;
  // LIRA-313 — what this settlement settles, in EITHER direction: the
  // server settles toward zero from the balance's sign, so a balance we owe
  // the partner (negative) is just as much "owed" as one they owe us. The
  // old Math.max(0, …) showed "Total $0.00" whenever we owed them.
  const signedBalanceInCurrency =
    currency === "USD" ? partner.usd : partner.lbp;
  const balanceInCurrency = Math.abs(signedBalanceInCurrency);
  // Negative balance = we owe the partner = the shop pays (FEATURE_GUIDE
  // §4.1 payer "shop": change is something we GET back).
  const shopPays = signedBalanceInCurrency < 0;
  // LIRA-372 (owner 2026-11-05) — the ONE settle Discount line: capped at
  // $5 / 450,000 LBP and at what is owed, measured BEFORE the payment (the
  // payment line follows the discount, so a room measured after it would
  // shrink to 0). PartnerService.settle re-checks amount + discount ≤
  // balance; Confirm is blocked here when a payment edited after the
  // discount would overshoot it.
  const discountRoom = partnerDiscountRoom(currency, balanceInCurrency);
  // The box's report (cash moved) or the paper field — never both: a box
  // that unmounted for the paper settle leaves its last report in state.
  const typedDiscount = useClientAccount
    ? parseFloat(discountAmount) || 0
    : adjustByCurrency(discountReport, currency);
  const parsedDiscount = capPartnerDiscount(
    currency,
    balanceInCurrency,
    allowDiscount ? Math.max(0, typedDiscount) : 0,
  );
  const discountOverpaid =
    !useClientAccount &&
    partnerDiscountOverpaid(
      currency,
      balanceInCurrency,
      parsedAmount,
      parsedDiscount,
    );
  const fmtCur = (n: number) => (currency === "USD" ? fmtUSD(n) : fmtLBP(n));
  // What the payment box is fed as owed: the balance minus the discount, so
  // the line fills to it (and re-fills when the discount changes).
  const nettedBalance = Math.max(0, balanceInCurrency - parsedDiscount);

  const overpaidHint = discountOverpaid ? (
    <span
      data-testid="partner-settle-discount-overpaid"
      className="text-amber-400"
    >
      {t("settle.discountOverpaid", {
        amount: fmtCur(nettedBalance),
      })}
    </span>
  ) : undefined;

  // Paper-only settle (no payment box): the same Discount, below the plain
  // amount. Hidden when the shop's "Allow discount" switch is off.
  const paperDiscountLine =
    useClientAccount && allowDiscount && balanceInCurrency > 0 ? (
      <SettleDiscountLine
        currencies={[currency]}
        values={{ [currency]: discountAmount }}
        onChange={(_c, raw) => setDiscountAmount(raw)}
        room={{ [currency]: discountRoom }}
        reason={{ value: discountReason, onChange: setDiscountReason }}
      />
    ) : null;

  async function handleSettle() {
    if (!isValid) {
      appEvents.emit(
        "notification:show",
        t("common.enterValidAmount"),
        "error",
      );
      return;
    }
    setSubmitting(true);
    try {
      // With legs, the server records the method from the legs themselves
      // (one method, or SPLIT — PartnerService.settle via
      // partnerSettlementMethod; shop-day bug 2026-10-16), so this field
      // only decides a settlement with no legs. The schema still requires
      // it; the first leg's method is sent as a harmless placeholder.
      // CLIENT_ACCOUNT is a legacy wire value (CHECK-constrained column,
      // changing it needs a migration) — the UI says "Cash moved" / paper.
      const settlementMethod = useClientAccount
        ? "CLIENT_ACCOUNT"
        : (validLines[0]?.method ?? "CASH");
      const result = await api.partners.settle(
        {
          partnerId: partner.id,
          amount: parsedAmount,
          currency,
          settlementMethod,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          // Paper (CLIENT_ACCOUNT) settles show no payment input — no rate.
          ...(!useClientAccount && usedRate > 0
            ? { exchange_rate: usedRate }
            : {}),
          ...(!useClientAccount && validLines.length > 0
            ? {
                // ONE payload (rule 22): paid legs + change handed back
                // (LIRA-313, `direction: "OUT"`).
                payments: [
                  ...validLines.map((l) => ({
                    method: l.method,
                    currency_code: l.currencyCode,
                    amount: l.amount,
                  })),
                  ...validReturnLegs.map((l) => ({
                    method: l.method,
                    currency_code: l.currencyCode,
                    amount: l.amount,
                    direction: "OUT" as const,
                  })),
                ],
              }
            : {}),
          ...(parsedDiscount > 0
            ? {
                discount: {
                  amount_usd: currency === "USD" ? parsedDiscount : 0,
                  amount_lbp: currency === "LBP" ? parsedDiscount : 0,
                  ...(discountReason.trim()
                    ? { reason: discountReason.trim() }
                    : {}),
                },
              }
            : {}),
        },
        { idempotencyKey },
      );
      if (result.success) {
        appEvents.emit(
          "notification:show",
          parsedDiscount > 0
            ? t("settle.recordedDiscount", {
                amount: `${currency === "USD" ? "$" : ""}${parsedDiscount.toFixed(currency === "USD" ? 2 : 0)}${currency === "LBP" ? " LBP" : ""}`,
              })
            : t("settle.recorded"),
          "success",
        );
        onSettled();
        onClose();
      } else {
        appEvents.emit(
          "notification:show",
          result.error ?? t("settle.failed"),
          "error",
        );
      }
    } catch {
      appEvents.emit("notification:show", t("settle.error"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CounterpartySettleModal
      title={t("settle.title", { name: partner.name })}
      showCloseButton
      panelClassName="max-w-md"
      onCancel={onClose}
      onConfirm={handleSettle}
      confirmLabel={t("settle.confirm")}
      confirmColor="emerald"
      confirmDisabled={!isValid || discountOverpaid}
      isSubmitting={submitting}
      beforeContent={
        <>
          {/* Current balance reference */}
          <div className="bg-slate-900 rounded-lg p-3 flex gap-4 text-sm">
            <div>
              <span className="text-slate-400 text-xs block">
                {t("common.balanceUsd")}
              </span>
              <span className={`font-semibold ${balanceColor(partner.usd, 0)}`}>
                {fmtUSD(partner.usd)}
              </span>
            </div>
            <div>
              <span className="text-slate-400 text-xs block">
                {t("common.balanceLbp")}
              </span>
              <span className={`font-semibold ${balanceColor(0, partner.lbp)}`}>
                {fmtLBP(partner.lbp)}
              </span>
            </div>
          </div>

          <div className="flex items-end gap-3">
            <div>
              <label className="text-xs text-slate-400 block mb-1">
                {t("common.currency")}
              </label>
              <Select
                value={currency}
                onChange={(v) => setCurrency(v as "USD" | "LBP")}
                options={[
                  { value: "USD", label: "USD" },
                  { value: "LBP", label: "LBP" },
                ]}
                buttonClassName="bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
              />
            </div>
          </div>

          {/* LIRA-080 convention: "Cash moved" toggle — default ON (today's
              split-leg cash settlement). OFF = paper-only settlement, no
              drawer change. */}
          <label
            className="flex items-start gap-2 bg-slate-900/60 border border-slate-700 rounded-lg px-3 py-2 cursor-pointer"
            data-testid="partner-settle-cash-moved-toggle"
          >
            <input
              type="checkbox"
              checked={cashMoved}
              onChange={(e) => setCashMoved(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-slate-600 bg-slate-900 accent-violet-500"
            />
            <span className="text-xs text-slate-300">
              <span className="font-medium text-white">
                {t("common.cashMoved")}
              </span>{" "}
              {t("settle.cashMovedHint")}
            </span>
          </label>

          {useClientAccount && (
            <div>
              <label className="text-xs text-slate-400 block mb-1">
                {t("common.amount")}
              </label>
              <DecimalInput
                data-testid="partner-settle-paper-amount"
                value={parseFloat(clientAccountAmount) || 0}
                onChange={(n) => setClientAccountAmount(n ? String(n) : "")}
                className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
                placeholder="0.00"
                autoFocus
              />
            </div>
          )}
        </>
      }
      multiPaymentInputKey={currency}
      // CLIENT_ACCOUNT settles no cash — no legs make sense there, so the
      // split-leg form is skipped entirely (not just visually hidden) in
      // that mode; only the plain manual amount above applies.
      multiPaymentInput={
        useClientAccount
          ? undefined
          : {
              // LIRA-412 — the GROSS balance: the box takes its own
              // Discount off.
              totals: [{ amount: balanceInCurrency, currency }],
              // LIRA-372 (owner 2026-11-05, option B) — the payment follows
              // the discount: a new discount re-fills the line to owed −
              // discount, even one the cashier typed (fill.key).
              fill: {
                totals: [{ amount: nettedBalance, currency }],
                key: `discount:${parsedDiscount}`,
              },
              // LIRA-412 (T032, FR-006/007) — the settle Discount lives in
              // the box, labelled "Discount", capped at min($5 / 450,000
              // LBP, owed); Waive inside it closes a short payment's gap.
              // No Extra here: `partnerSettleSchema` (the "by amount"
              // settle) has no extra field — the by-day sheet offers it.
              ...(balanceInCurrency > 0
                ? {
                    adjust: {
                      perCurrency: true,
                      discount: {
                        onChange: setDiscountReport,
                        max: [{ amount: discountRoom, currency }],
                        reason: {
                          value: discountReason,
                          onChange: setDiscountReason,
                          testId: "settle-discount-reason",
                        },
                        ...(overpaidHint ? { hint: overpaidHint } : {}),
                      },
                    },
                  }
                : { adjust: { waive: false as const } }),
              labels: {
                owed: t("settle.partnerWillOwe"),
                account: t("settle.partnerAccount"),
              },
              totalAmountCurrency: currency,
              currency,
              onChange: setSettleLines,
              // LIRA-313 (owner decisions 2026-10-12) — an overpay is change
              // handed back (default) or left on the partner's account.
              // Change comes back only in the settlement currency (every
              // leg must be in it) and only as cash.
              change: {
                onReturn: setSettleReturnLegs,
                cashOnly: true,
                currencies: [currency],
              },
              unreturnedChangeTo: "ACCOUNT_BALANCE",
              payer: shopPays ? "shop" : "customer",
              // Locked to the single selected currency — the operator can
              // never build a leg in the OTHER currency (the backend rejects
              // a mixed-currency settle outright; this keeps the constraint
              // visible in the UI itself, not just enforced post-submit).
              paymentMethods: partnerLegMethods(t("common:payment.CASH")),
              currencies: [
                currency === "USD"
                  ? { code: "USD", symbol: "$" }
                  : { code: "LBP", symbol: "LBP" },
              ],
              rate: { value: exchangeRate, onChange: setPaymentRate },
            }
      }
      // Paper-only settle: no payment box, so the same line sits below.
      discountSlot={
        paperDiscountLine ? (
          <div className="bg-slate-900/60 border border-slate-700 rounded-lg px-3 py-1">
            {paperDiscountLine}
          </div>
        ) : undefined
      }
    >
      <div>
        <label className="text-xs text-slate-400 block mb-1">
          {t("common.notes")}
        </label>
        <input
          type="text"
          data-testid="partner-settle-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
          placeholder={t("common.notesPlaceholder")}
        />
      </div>
    </CounterpartySettleModal>
  );
}

// ─── Add Credit / Debt Modal ───────────────────────────────────────────────────

interface RecordTxModalProps {
  partner: PartnerWithBalance;
  onClose: () => void;
  onRecorded: () => void;
}

/**
 * PFT-7 "Add credit / debt" — a focused manual partner_ledger adjustment
 * (DEBIT = partner owes shop, CREDIT = shop owes partner), matching the
 * Accounts page's "Add Credit / Debt". Always writes transaction type
 * ADJUSTMENT via the `recordTransaction` IPC/REST call.
 *
 * LIRA-096: this used to double as the generic "Record Transaction" modal
 * (a type picker exposing SETTLEMENT/OMT_SEND/OMT_RECEIVE/WHISH_SEND/
 * WHISH_RECEIVE/CUSTOM_SERVICE too). Removed — confirmed redundant: those
 * non-ADJUSTMENT types are bucketed identically to ADJUSTMENT everywhere
 * money/balance math runs (PartnerRepository only special-cases
 * `SETTLEMENT`/`DISCOUNT` for FIFO coverage), and the dedicated "Settle"
 * button already writes a real `SETTLEMENT` row — including the
 * no-cash-moved paper case via its own "Cash moved" checkbox — with a
 * correctly auto-computed direction, split legs and discount support that
 * the manual type picker never had. The only thing lost is a cosmetic
 * ledger-row label for a hand-typed paper entry; the Notes field already
 * covers that.
 */
function RecordTxModal({ partner, onClose, onRecorded }: RecordTxModalProps) {
  const { t } = useTranslation(["partners", "common"]);
  const txType = "ADJUSTMENT";
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"USD" | "LBP">("USD");
  const [direction, setDirection] = useState<"DEBIT" | "CREDIT">("DEBIT");
  const [notes, setNotes] = useState("");
  // PFT-7b: "cash moved" — the entry records a physical cash event, so the
  // drawer moves with it (add debt = cash OUT to the partner, add credit =
  // cash IN), like the Accounts-page cash-in/cash-out buttons. Unticked =
  // paper-style tab correction (no drawer change).
  const [moveCash, setMoveCash] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const api = useApi();
  // LIRA-401 — mounted only while open: one key per open, so a double
  // tap or a retry books once and the next open is a new payment.
  const idempotencyKey = useIdempotencyKey(true);

  const parsedAmount = parseFloat(amount) || 0;
  const isValid = parsedAmount > 0;

  async function handleRecord() {
    if (!isValid) {
      appEvents.emit(
        "notification:show",
        t("common.enterValidAmount"),
        "error",
      );
      return;
    }
    setSubmitting(true);
    try {
      const result = await api.partners.recordTransaction(
        {
          partnerId: partner.id,
          transactionType: txType,
          amount: parsedAmount,
          currency,
          direction,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(moveCash ? { moveCash: true } : {}),
        },
        { idempotencyKey },
      );
      if (result.success) {
        appEvents.emit("notification:show", t("record.recorded"), "success");
        onRecorded();
        onClose();
      } else {
        appEvents.emit(
          "notification:show",
          result.error ?? t("record.failed"),
          "error",
        );
      }
    } catch {
      appEvents.emit("notification:show", t("record.error"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title={t("record.title", { name: partner.name })} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex gap-3">
          <div className="flex-1">
            <label className="text-xs text-slate-400 block mb-1">
              {t("common.amount")}
            </label>
            <DecimalInput
              data-testid="partner-record-amount"
              value={parseFloat(amount) || 0}
              onChange={(n) => setAmount(n ? String(n) : "")}
              className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
              placeholder="0.00"
              autoFocus
            />
          </div>
          <div>
            <label className="text-xs text-slate-400 block mb-1">
              {t("common.currency")}
            </label>
            <Select
              value={currency}
              onChange={(v) => setCurrency(v as "USD" | "LBP")}
              options={[
                { value: "USD", label: "USD" },
                { value: "LBP", label: "LBP" },
              ]}
              buttonClassName="bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
            />
          </div>
        </div>

        <div>
          <label className="text-xs text-slate-400 block mb-1">
            {t("common.direction")}
          </label>
          {/* Colour flipped (owner's rule, 2026-08-11): DEBIT = "they owe
              us" = counterparty owes = RED; CREDIT = "we owe them" = shop
              owes = GREEN. Labels/meaning unchanged. */}
          <div className="flex gap-2">
            <button
              data-testid="partner-record-direction-debit"
              onClick={() => setDirection("DEBIT")}
              className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-medium transition-colors border ${
                direction === "DEBIT"
                  ? "bg-red-900/40 border-red-600 text-red-300"
                  : "bg-slate-700 border-slate-600 text-slate-400 hover:text-white"
              }`}
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
              {t("common.debitTheyOweUs")}
            </button>
            <button
              data-testid="partner-record-direction-credit"
              onClick={() => setDirection("CREDIT")}
              className={`flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-medium transition-colors border ${
                direction === "CREDIT"
                  ? "bg-emerald-900/40 border-emerald-600 text-emerald-300"
                  : "bg-slate-700 border-slate-600 text-slate-400 hover:text-white"
              }`}
            >
              <ArrowDownLeft className="w-3.5 h-3.5" />
              {t("common.creditWeOweThem")}
            </button>
          </div>
        </div>

        <label
          className="flex items-start gap-2 bg-slate-900/60 border border-slate-700 rounded-lg px-3 py-2 cursor-pointer"
          data-testid="partner-cash-moved-toggle"
        >
          <input
            type="checkbox"
            checked={moveCash}
            onChange={(e) => setMoveCash(e.target.checked)}
            className="mt-0.5 accent-violet-500"
          />
          <span className="text-xs text-slate-300">
            <span className="font-medium text-white">
              {t("common.cashMoved")}
            </span>{" "}
            {t("record.cashMovedHint")}{" "}
            {direction === "DEBIT" ? t("record.cashOut") : t("record.cashIn")}
            {t("record.paperHint")}
          </span>
        </label>

        <div>
          <label className="text-xs text-slate-400 block mb-1">
            {t("common.notes")}
          </label>
          <input
            type="text"
            data-testid="partner-record-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
            placeholder={t("common.notesPlaceholder")}
          />
        </div>

        <div className="flex gap-3 pt-1">
          <button
            onClick={onClose}
            className="flex-1 py-2.5 bg-slate-700 hover:bg-slate-600 text-slate-300 font-medium rounded-lg transition-colors text-sm"
          >
            {t("common:actions.cancel")}
          </button>
          <button
            data-testid="partner-record-submit"
            onClick={handleRecord}
            disabled={submitting || !isValid}
            className="flex-1 py-2.5 bg-violet-600 hover:bg-violet-700 disabled:bg-slate-700 disabled:text-slate-500 text-white font-semibold rounded-lg transition-colors text-sm"
          >
            {submitting ? t("record.recording") : t("record.submit")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Write-off Modal (CQ-10, D4: admin-only) ──────────────────────────────────
//
// Standalone pure forgiveness — WE forgive part of what the PARTNER owes us
// (mirrors Debts' "Write off debt"). No cash movement. Applies only when the
// partner has a positive balance in a currency (balance.usd/lbp > 0 = "they
// owe us" per the DetailPanel's own labels) — there is nothing to forgive
// on the side we owe them.
//
// SINGLE currency per call (unlike Debts/Suppliers): partner_ledger is
// one-currency-per-row, so PartnerService.writeOff rejects a call supplying
// both amount_usd AND amount_lbp — reconciled against the sibling's landed
// core (packages/core/src/services/PartnerService.ts writeOff) after this
// modal was first drafted as a dual-currency row like Debts'. A currency
// picker (mirroring SettleModal) keeps this single-amount/single-currency.

interface WriteOffModalProps {
  partner: PartnerWithBalance;
  onClose: () => void;
  onWrittenOff: () => void;
}

function WriteOffModal({ partner, onClose, onWrittenOff }: WriteOffModalProps) {
  const { t } = useTranslation(["partners", "common"]);
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"USD" | "LBP">("USD");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const api = useApi();
  // LIRA-401 — mounted only while open: one key per open, so a double
  // tap or a retry books once and the next open is a new payment.
  const idempotencyKey = useIdempotencyKey(true);

  const owedInCurrency = Math.max(
    0,
    currency === "USD" ? partner.usd : partner.lbp,
  );
  const parsedAmount = Math.min(
    Math.max(0, parseFloat(amount) || 0),
    owedInCurrency,
  );
  const isValid = parsedAmount > 0;

  async function handleWriteOff() {
    if (!isValid) {
      appEvents.emit(
        "notification:show",
        t("common.enterValidAmount"),
        "error",
      );
      return;
    }
    setSubmitting(true);
    try {
      const result = await api.partners.writeOff(
        {
          partnerId: partner.id,
          amount_usd: currency === "USD" ? parsedAmount : 0,
          amount_lbp: currency === "LBP" ? parsedAmount : 0,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
        { idempotencyKey },
      );
      if (result.success) {
        appEvents.emit("notification:show", t("writeOff.done"), "success");
        onWrittenOff();
        onClose();
      } else {
        appEvents.emit(
          "notification:show",
          result.error ?? t("writeOff.failed"),
          "error",
        );
      }
    } catch {
      appEvents.emit("notification:show", t("common.unexpectedError"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      title={t("writeOff.title", { name: partner.name })}
      onClose={onClose}
    >
      <div className="space-y-4">
        <p className="text-xs text-slate-400">
          {t("writeOff.intro", { name: partner.name })}
        </p>
        {/* Current balance reference (same layout as SettleModal). */}
        <div className="bg-slate-900 rounded-lg p-3 flex gap-4 text-sm">
          <div>
            <span className="text-slate-400 text-xs block">
              {t("common.balanceUsd")}
            </span>
            <span className={`font-semibold ${balanceColor(partner.usd, 0)}`}>
              {fmtUSD(partner.usd)}
            </span>
          </div>
          <div>
            <span className="text-slate-400 text-xs block">
              {t("common.balanceLbp")}
            </span>
            <span className={`font-semibold ${balanceColor(0, partner.lbp)}`}>
              {fmtLBP(partner.lbp)}
            </span>
          </div>
        </div>

        <div className="flex gap-3">
          <div className="flex-1">
            <label className="text-xs text-slate-400 block mb-1">
              {t("writeOff.amountOwed", {
                amount:
                  currency === "USD"
                    ? fmtUSD(owedInCurrency)
                    : fmtLBP(owedInCurrency),
              })}
            </label>
            <DecimalInput
              data-testid="partner-writeoff-amount"
              value={parsedAmount}
              onChange={(n) => setAmount(n ? String(n) : "")}
              className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
              placeholder="0.00"
              autoFocus
            />
          </div>
          <div>
            <label className="text-xs text-slate-400 block mb-1">
              {t("common.currency")}
            </label>
            <Select
              value={currency}
              onChange={(v) => {
                setCurrency(v as "USD" | "LBP");
                setAmount("");
              }}
              options={[
                { value: "USD", label: "USD" },
                { value: "LBP", label: "LBP" },
              ]}
              buttonClassName="bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
            />
          </div>
        </div>

        <div>
          <label className="text-xs text-slate-400 block mb-1">
            {t("writeOff.reason")}
          </label>
          <input
            type="text"
            data-testid="partner-writeoff-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-violet-500"
            placeholder={t("writeOff.reasonPlaceholder")}
          />
        </div>

        <div className="flex gap-3 pt-1">
          <button
            onClick={onClose}
            className="flex-1 py-2.5 bg-slate-700 hover:bg-slate-600 text-slate-300 font-medium rounded-lg transition-colors text-sm"
          >
            {t("common:actions.cancel")}
          </button>
          <button
            data-testid="partner-writeoff-submit"
            onClick={handleWriteOff}
            disabled={submitting || !isValid}
            className="flex-1 py-2.5 bg-orange-600 hover:bg-orange-700 disabled:bg-slate-700 disabled:text-slate-500 text-white font-semibold rounded-lg transition-colors text-sm"
          >
            {submitting ? t("common.processing") : t("writeOff.submit")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Deactivate Confirm Modal ─────────────────────────────────────────────────

function DeactivateModal({
  partner,
  onClose,
  onDeactivated,
}: {
  partner: PartnerWithBalance;
  onClose: () => void;
  onDeactivated: () => void;
}) {
  const { t } = useTranslation(["partners", "common"]);
  const [submitting, setSubmitting] = useState(false);
  const api = useApi();

  async function handleDeactivate() {
    setSubmitting(true);
    try {
      const result = await api.partners.deactivate(partner.id);
      if (result.success) {
        appEvents.emit("notification:show", t("deactivate.done"), "success");
        onDeactivated();
        onClose();
      } else {
        appEvents.emit(
          "notification:show",
          result.error ?? t("deactivate.failed"),
          "error",
        );
      }
    } catch {
      appEvents.emit("notification:show", t("common.unexpectedError"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title={t("deactivate.title")} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-slate-300 text-sm">
          <Trans
            t={t}
            i18nKey="deactivate.confirm"
            values={{ name: partner.name }}
            components={{
              name: <span className="text-white font-semibold" />,
            }}
          />
        </p>
        <div className="flex gap-3 pt-1">
          <button
            onClick={onClose}
            className="flex-1 py-2.5 bg-slate-700 hover:bg-slate-600 text-slate-300 font-medium rounded-lg transition-colors text-sm"
          >
            {t("common:actions.cancel")}
          </button>
          <button
            data-testid="partner-deactivate-confirm"
            onClick={handleDeactivate}
            disabled={submitting}
            className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 disabled:bg-slate-700 disabled:text-slate-500 text-white font-semibold rounded-lg transition-colors text-sm"
          >
            {submitting ? t("deactivate.deactivating") : t("deactivate.submit")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Ledger Table Row ─────────────────────────────────────────────────────────

function parseTransactionType(raw: string | null): {
  modeBadge: string | null;
  modeColor: string;
  typeLabel: string;
} {
  if (!raw) return { modeBadge: null, modeColor: "", typeLabel: "—" };
  if (raw.startsWith("FOR_")) {
    return {
      modeBadge: "FOR",
      modeColor: "bg-violet-900/50 text-violet-300 border-violet-700/50",
      typeLabel: raw.slice(4).replace(/_/g, " "),
    };
  }
  if (raw.startsWith("THROUGH_")) {
    return {
      modeBadge: "THROUGH",
      modeColor: "bg-sky-900/50 text-sky-300 border-sky-700/50",
      typeLabel: raw.slice(8).replace(/_/g, " "),
    };
  }
  return { modeBadge: null, modeColor: "", typeLabel: raw.replace(/_/g, " ") };
}

/** Owner 2026-11-07 — the Status chip, same wording and colours as the
 *  Suppliers Transactions window. The status itself comes from core. */
function SettleStatusChip({ entry }: { entry: PartnerLedgerEntry }) {
  const { t } = useTranslation("partners");
  const chip = "px-1.5 py-0.5 rounded text-[10px] font-bold";
  switch (entry.settle_status) {
    case "PAID":
      return (
        <span className={`${chip} bg-green-900/50 text-green-300`}>
          {t("ledger.settle.paid")}
        </span>
      );
    case "PARTIAL":
      return (
        <span className={`${chip} bg-amber-900/50 text-amber-300`}>
          {t("ledger.settle.partialPaid", {
            amount: fmtByCurrency(entry.settle_paid ?? 0, entry.currency),
          })}
        </span>
      );
    case "UNPAID":
      return (
        <span className={`${chip} bg-red-900/50 text-red-400`}>
          {t("ledger.settle.unpaid")}
        </span>
      );
    case "VOIDED":
      return (
        <span className={`${chip} bg-slate-600/50 text-slate-300`}>
          {t("ledger.settle.voided")}
        </span>
      );
    default:
      return <span className="text-slate-600">—</span>;
  }
}

function LedgerRow({
  entry,
  showFee,
  showStatus,
  showBalance,
}: {
  entry: PartnerLedgerEntry;
  showFee: boolean;
  showStatus: boolean;
  showBalance: boolean;
}) {
  const { t } = useTranslation(["partners", "common"]);
  const { formatDateTime } = useFormat();
  const [expanded, setExpanded] = useState(false);
  const isDebit = entry.direction === "DEBIT";
  // `entry.amount` is UNSIGNED (partner_ledger's `direction` enum carries the
  // sign) — normalize to "positive = shop owes" so the badge, hover, and
  // amount cell all derive from the SAME value (rule 14, and the exact class
  // of bug LIRA-129 fixed on Suppliers: a badge coloured off `direction`
  // alone and an amount coloured off a separate sign can silently disagree).
  // DEBIT = partner owes shop (counterparty owes) = negative normalized;
  // CREDIT = shop owes partner = positive normalized.
  const normalizedAmount = isDebit ? -entry.amount : entry.amount;
  const amountColor = balanceTextColor(normalizedAmount, BALANCE_EPS);
  const { modeBadge, modeColor, typeLabel } = parseTransactionType(
    entry.transaction_type,
  );
  const hasDetails =
    entry.reference_table === "financial_services" &&
    entry.reference_id != null;

  return (
    <>
      <tr
        className={`transition-colors ${
          isDebit ? "hover:bg-red-900/10" : "hover:bg-emerald-900/10"
        } ${hasDetails ? "cursor-pointer" : ""} ${
          entry.settle_status === "VOIDED" ? "opacity-60" : ""
        }`}
        onClick={() => hasDetails && setExpanded((v) => !v)}
      >
        <td className="px-4 py-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            {modeBadge && (
              <span
                className={`inline-block text-[10px] px-1.5 py-0.5 rounded border font-semibold ${modeColor}`}
              >
                {modeBadge}
              </span>
            )}
            <span className="text-slate-300 text-xs font-medium">
              {typeLabel}
            </span>
            {entry.settlement_method && (
              <span className="text-xs text-slate-500">
                {t("ledger.via", { method: entry.settlement_method })}
              </span>
            )}
          </div>
        </td>
        <td className="px-4 py-3">
          {isDebit ? (
            <span
              className={`inline-flex items-center gap-1 text-xs font-medium ${amountColor}`}
            >
              <ArrowUpRight className="w-3 h-3" />
              {t("ledger.debit")}
            </span>
          ) : (
            <span
              className={`inline-flex items-center gap-1 text-xs font-medium ${amountColor}`}
            >
              <ArrowDownLeft className="w-3 h-3" />
              {t("ledger.credit")}
            </span>
          )}
        </td>
        <td className="px-4 py-3 text-end font-mono font-semibold whitespace-nowrap">
          <span className={amountColor}>
            <Ltr>{fmtByCurrency(entry.amount, entry.currency)}</Ltr>
          </span>
        </td>
        {showBalance && (
          // Same sign and colour as the balance cards: positive = they owe us.
          <td className="px-4 py-3 text-end font-mono text-xs whitespace-nowrap">
            {entry.balance_after == null ? (
              // A server older than this list sends none: show a dash.
              <span className="text-slate-600">—</span>
            ) : (
              <span
                className={balanceTextColor(-entry.balance_after, BALANCE_EPS)}
              >
                <Ltr>{fmtByCurrency(entry.balance_after, entry.currency)}</Ltr>
              </span>
            )}
          </td>
        )}
        {showFee && (
          <td className="px-4 py-3 text-end font-mono text-slate-300 text-xs whitespace-nowrap">
            {entry.fs_fee != null && entry.fs_fee > 0 ? (
              <Ltr>{fmtByCurrency(entry.fs_fee, entry.fs_currency)}</Ltr>
            ) : (
              "—"
            )}
          </td>
        )}
        {showStatus && (
          <td className="px-4 py-3 whitespace-nowrap">
            <SettleStatusChip entry={entry} />
          </td>
        )}
        <td className="px-4 py-3 text-slate-400 text-xs max-w-[180px] truncate">
          {entry.notes ?? "—"}
        </td>
        <td className="px-4 py-3 text-slate-300 whitespace-nowrap text-xs">
          {formatDateTime(parseDbDate(entry.created_at), LEDGER_DATE_OPTIONS)}
        </td>
        <td className="px-3 py-3 text-center w-8">
          {hasDetails ? (
            expanded ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400 mx-auto" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 mx-auto" />
            )
          ) : null}
        </td>
      </tr>
      {expanded && hasDetails && (
        <tr className="bg-slate-900/60">
          <td
            colSpan={
              6 +
              (showFee ? 1 : 0) +
              (showStatus ? 1 : 0) +
              (showBalance ? 1 : 0)
            }
            className="px-6 py-3"
          >
            <div className="grid grid-cols-2 gap-x-8 gap-y-1 text-xs">
              {entry.fs_customer && (
                <div className="flex gap-2">
                  <span className="text-slate-500 w-20 shrink-0">
                    {t("ledger.customer")}
                  </span>
                  <span className="text-slate-200 font-medium">
                    {entry.fs_customer}
                  </span>
                </div>
              )}
              {entry.fs_reference_number && (
                <div className="flex gap-2">
                  <span className="text-slate-500 w-20 shrink-0">
                    {t("ledger.ref")}
                  </span>
                  <span className="text-slate-200 font-medium">
                    {entry.fs_reference_number}
                  </span>
                </div>
              )}
              {entry.fs_phone_number && (
                <div className="flex gap-2">
                  <span className="text-slate-500 w-20 shrink-0">
                    {t("ledger.phone")}
                  </span>
                  <span className="text-slate-200">
                    <Ltr>{entry.fs_phone_number}</Ltr>
                  </span>
                </div>
              )}
              {entry.fs_provider && (
                <div className="flex gap-2">
                  <span className="text-slate-500 w-20 shrink-0">
                    {t("ledger.provider")}
                  </span>
                  <span className="text-slate-200">
                    {entry.fs_provider} {entry.fs_service_type}
                  </span>
                </div>
              )}
              {entry.fs_amount != null && (
                <div className="flex gap-2">
                  <span className="text-slate-500 w-20 shrink-0">
                    {t("ledger.amount")}
                  </span>
                  <span className="text-slate-200">
                    <Ltr>
                      {fmtByCurrency(entry.fs_amount, entry.fs_currency)}
                    </Ltr>
                    {entry.fs_fee != null && entry.fs_fee > 0 && (
                      <span className="text-slate-400 ms-1">
                        {t("ledger.fee", { amount: fmtUSD(entry.fs_fee) })}
                      </span>
                    )}
                  </span>
                </div>
              )}
              <div className="flex gap-2">
                <span className="text-slate-500 w-20 shrink-0">
                  {t("ledger.txnId")}
                </span>
                <span className="text-slate-400">#{entry.reference_id}</span>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// ─── Ledger Table (LIRA-340: shown inside each window) ────────────────────────

interface LedgerGroupState {
  entries: PartnerLedgerEntry[];
  loading: boolean;
  error: string | null;
}

const LEDGER_LOADING: LedgerGroupState = {
  entries: [],
  loading: true,
  error: null,
};

function LedgerTable({
  state,
  onRetry,
  emptyLabel,
  variant,
}: {
  state: LedgerGroupState;
  onRetry: () => void;
  emptyLabel: string;
  /** Owner 2026-11-07: only Transactions has Fee and Status columns; only
   *  the History list (every row) has the Balance column. */
  variant: PartnerLedgerGroup | "history";
}) {
  const { t } = useTranslation(["partners", "common"]);
  const showStatus = variant === "transactions";
  const showBalance = variant === "history";
  // Like the Suppliers OMT Fee column: only when some row has a fee.
  const showFee =
    showStatus && state.entries.some((e) => e.fs_fee != null && e.fs_fee > 0);
  return (
    <div className="overflow-auto rounded-xl border border-slate-700/50">
      {state.loading ? (
        <div className="flex items-center justify-center h-32 text-slate-400 text-sm gap-2">
          <div className="w-5 h-5 border-2 border-slate-600 border-t-violet-500 rounded-full animate-spin" />
          {t("ledger.loading")}
        </div>
      ) : state.error ? (
        <div className="flex flex-col items-center justify-center h-32 text-red-400 text-sm gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4" />
            {state.error}
          </div>
          <button
            type="button"
            onClick={onRetry}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded-lg text-xs font-medium transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t("common:actions.retry")}
          </button>
        </div>
      ) : state.entries.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-32 text-slate-500 text-sm gap-2">
          <FileText className="w-8 h-8 opacity-30" />
          {emptyLabel}
        </div>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-slate-900 sticky top-0 z-10">
            <tr>
              <th className="text-start text-xs text-slate-400 px-4 py-3 font-medium">
                {t("ledger.type")}
              </th>
              <th className="text-start text-xs text-slate-400 px-4 py-3 font-medium">
                {t("common.direction")}
              </th>
              <th className="text-end text-xs text-slate-400 px-4 py-3 font-medium">
                {t("ledger.amount")}
              </th>
              {showBalance && (
                <th className="text-end text-xs text-slate-400 px-4 py-3 font-medium">
                  {t("ledger.balanceAfter")}
                </th>
              )}
              {showFee && (
                <th className="text-end text-xs text-slate-400 px-4 py-3 font-medium">
                  {t("ledger.feeColumn")}
                </th>
              )}
              {showStatus && (
                <th className="text-start text-xs text-slate-400 px-4 py-3 font-medium">
                  {t("ledger.status")}
                </th>
              )}
              <th className="text-start text-xs text-slate-400 px-4 py-3 font-medium">
                {t("ledger.notes")}
              </th>
              <th className="text-start text-xs text-slate-400 px-4 py-3 font-medium">
                {t("ledger.date")}
              </th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700/60">
            {state.entries.map((entry) => (
              <LedgerRow
                key={entry.id}
                entry={entry}
                showFee={showFee}
                showStatus={showStatus}
                showBalance={showBalance}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ─── Partner Detail Panel ─────────────────────────────────────────────────────

interface DetailPanelProps {
  partner: PartnerWithBalance;
  onEdit: () => void;
  onSettle: () => void;
  onAddCredit: () => void;
  onDeactivate: () => void;
  onActivate: () => void;
  /** CQ-10 (D4): standalone write-off (admin-only, pure forgiveness). */
  onWriteOff: () => void;
  /** LIRA-340 — bumped after any money action so both windows reload. */
  reloadToken: number;
}

function DetailPanel({
  partner,
  onEdit,
  onSettle,
  onAddCredit,
  onDeactivate,
  onActivate,
  onWriteOff,
  reloadToken,
}: DetailPanelProps) {
  const { t } = useTranslation(["partners", "common"]);
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  // CQ-10 (D4): only when the partner has something left to forgive — a
  // positive balance means "they owe us" (see the USD/LBP balance cards
  // below), the same sign the write-off applies to.
  const canWriteOff = partner.usd > 0.01 || partner.lbp > 0.5;
  const [balance, setBalance] = useState<PartnerBalance>({
    usd: partner.usd,
    lbp: partner.lbp,
    usdt: partner.usdt,
  });
  const [breakdown, setBreakdown] = useState<PartnerBalanceBreakdown | null>(
    null,
  );
  // LIRA-340 — two reads of the same ledger, one per window: Transactions
  // (with the existing filters) and Payments (dates only). The split is the
  // core `group` filter (PARTNER_PAYMENT_ENTRY_TYPES), never re-derived here.
  const [txns, setTxns] = useState<LedgerGroupState>(LEDGER_LOADING);
  const [payments, setPayments] = useState<LedgerGroupState>(LEDGER_LOADING);
  // Owner 2026-11-07 (CornerTag) — the History list: every row, no group.
  const [history, setHistory] = useState<LedgerGroupState>(LEDGER_LOADING);
  const [openTable, setOpenTable] = useState<PartnerLedgerGroup | null>(null);
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [filterMode, setFilterMode] = useState<"" | "FOR" | "THROUGH">("");
  const [filterProvider, setFilterProvider] = useState<
    "" | "OMT" | "WHISH" | "BINANCE"
  >("");
  const [filterDirection, setFilterDirection] = useState<
    "" | "DEBIT" | "CREDIT"
  >("");
  const [payFrom, setPayFrom] = useState("");
  const [payTo, setPayTo] = useState("");
  const api = useApi();
  // Rule 25: read `api` through a ref so the loaders' identity only changes
  // with their filters.
  const apiRef = useRef(api);
  useEffect(() => {
    apiRef.current = api;
  }, [api]);

  const loadTxns = useCallback(async () => {
    setTxns(LEDGER_LOADING);
    try {
      const filters: LedgerFilters = { group: "transactions" };
      if (filterFrom) filters.startDate = filterFrom;
      if (filterTo) filters.endDate = filterTo;
      if (filterMode) filters.mode = filterMode;
      if (filterProvider) filters.provider = filterProvider;
      if (filterDirection) filters.direction = filterDirection;
      const result = await apiRef.current.partners.getLedger(
        partner.id,
        filters,
      );
      setTxns({ entries: result.entries, loading: false, error: null });
      setBalance(result.balance);
      setBreakdown(result.breakdown ?? null);
    } catch {
      setTxns({ entries: [], loading: false, error: t("ledger.loadFailed") });
    }
  }, [
    partner.id,
    filterFrom,
    filterTo,
    filterMode,
    filterProvider,
    filterDirection,
    t,
  ]);

  const loadPayments = useCallback(async () => {
    setPayments(LEDGER_LOADING);
    try {
      const filters: LedgerFilters = { group: "payments" };
      if (payFrom) filters.startDate = payFrom;
      if (payTo) filters.endDate = payTo;
      const result = await apiRef.current.partners.getLedger(
        partner.id,
        filters,
      );
      setPayments({ entries: result.entries, loading: false, error: null });
    } catch {
      setPayments({
        entries: [],
        loading: false,
        error: t("ledger.loadFailed"),
      });
    }
  }, [partner.id, payFrom, payTo, t]);

  const loadHistory = useCallback(async () => {
    setHistory(LEDGER_LOADING);
    try {
      const result = await apiRef.current.partners.getLedger(partner.id);
      setHistory({ entries: result.entries, loading: false, error: null });
    } catch {
      setHistory({
        entries: [],
        loading: false,
        error: t("ledger.loadFailed"),
      });
    }
  }, [partner.id, t]);

  // `reloadToken` re-runs every read after a money action (FR-008).
  useEffect(() => {
    loadHistory();
  }, [loadHistory, reloadToken]);
  useEffect(() => {
    loadTxns();
  }, [loadTxns, reloadToken]);
  useEffect(() => {
    loadPayments();
  }, [loadPayments, reloadToken]);
  const closeTable = useCallback(() => setOpenTable(null), []);
  useModalFocusFix(openTable !== null);

  return (
    <div className="flex flex-col h-full">
      {/* Partner Info Header */}
      <div className="bg-slate-800 border border-slate-700/50 rounded-xl p-4 mb-4">
        <div className="flex items-start justify-between mb-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-white text-lg font-bold">{partner.name}</h2>
              {!partner.is_active && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-slate-700 text-slate-400 border border-slate-600">
                  {t("detail.inactive")}
                </span>
              )}
              {partner.system_association && (
                <span
                  className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border font-semibold ${PROVIDER_BRANDS[brandOf(partner.system_association) ?? "WHISH"].badge} ${PROVIDER_BRANDS[brandOf(partner.system_association) ?? "WHISH"].border}`}
                >
                  <ProviderLogo
                    brand={brandOf(partner.system_association) ?? "WHISH"}
                    variant="icon"
                    size={14}
                  />
                  {t("detail.system", { system: partner.system_association })}
                </span>
              )}
            </div>
            {partner.phone && (
              <div className="flex items-center gap-1.5 mt-1 text-slate-400 text-sm">
                <Phone className="w-3.5 h-3.5" />
                <Ltr>{partner.phone}</Ltr>
              </div>
            )}
            {partner.notes && (
              <div className="flex items-start gap-1.5 mt-1 text-slate-400 text-sm">
                <FileText className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>{partner.notes}</span>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap gap-2">
            <button
              data-testid="partner-action-edit"
              onClick={onEdit}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-slate-300 hover:text-white rounded-lg text-xs font-medium transition-colors"
            >
              <Edit2 className="w-3.5 h-3.5" />
              {t("detail.edit")}
            </button>
            <button
              data-testid="partner-action-settle"
              onClick={onSettle}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-emerald-100 rounded-lg text-xs font-medium transition-colors"
            >
              <DollarSign className="w-3.5 h-3.5" />
              {t("detail.settle")}
            </button>
            <button
              data-testid="partner-action-add-credit"
              onClick={onAddCredit}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-700 hover:bg-amber-600 text-amber-100 rounded-lg text-xs font-medium transition-colors"
            >
              <Wallet className="w-3.5 h-3.5" />
              {t("detail.addCredit")}
            </button>
            {/* CQ-10 (D4): standalone write-off — admin-only, pure
                forgiveness with no cash movement. */}
            {isAdmin && canWriteOff && (
              <button
                data-testid="partner-action-write-off"
                onClick={onWriteOff}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded-lg text-xs font-medium transition-colors"
                title={t("detail.writeOffTitle")}
              >
                <Eraser className="w-3.5 h-3.5" />
                {t("detail.writeOff")}
              </button>
            )}
            {partner.is_active === 1 && (
              <button
                data-testid="partner-action-deactivate"
                onClick={onDeactivate}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-red-900/60 hover:bg-red-700 text-red-300 hover:text-red-100 rounded-lg text-xs font-medium transition-colors"
              >
                <ToggleLeft className="w-3.5 h-3.5" />
                {t("detail.deactivate")}
              </button>
            )}
            {partner.is_active === 0 && (
              <button
                data-testid="partner-action-activate"
                onClick={onActivate}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-900/60 hover:bg-emerald-700 text-emerald-300 hover:text-emerald-100 rounded-lg text-xs font-medium transition-colors"
              >
                <ToggleLeft className="w-3.5 h-3.5" />
                {t("detail.activate")}
              </button>
            )}
          </div>
        </div>

        {/* Balances */}
        <div className="grid grid-cols-2 gap-3">
          <div
            className={`rounded-lg border p-3 ${balanceBorderColor(balance.usd, 0)}`}
          >
            <div className="flex items-center gap-2 mb-1">
              <BalanceIcon usd={balance.usd} lbp={0} />
              <span className="text-xs text-slate-400">
                {t("detail.usdBalance")}
              </span>
            </div>
            <p className={`text-xl font-bold ${balanceColor(balance.usd, 0)}`}>
              {fmtUSD(balance.usd)}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {balance.usd > 0
                ? t("detail.theyOweUs")
                : balance.usd < 0
                  ? t("detail.weOweThem")
                  : t("detail.settled")}
            </p>
            {breakdown && (
              // Same DEBIT-positive/CREDIT-negative convention as `balance.usd`
              // (`PartnerRepository.getBalanceBreakdown` — a FOR/THROUGH/other
              // split of the identical SUM(DEBIT)-SUM(CREDIT)), so each
              // component gets the SAME owner's-rule polarity as the parent
              // card above it (negated -> shared helper): a positive
              // component means "they owe us for this slice" (RED), negative
              // means "we owe them" (GREEN). Left unflipped, a mixed FOR/
              // THROUGH split could show a green sub-line inside a card
              // whose own (correctly red) total says the opposite.
              <div className="mt-2 pt-2 border-t border-slate-700/50 space-y-0.5">
                {breakdown.usd.for !== 0 && (
                  <div className="flex justify-between text-[10px]">
                    <span className="text-violet-400">
                      {t("detail.forOurSystem")}
                    </span>
                    <span
                      className={balanceTextColor(
                        -breakdown.usd.for,
                        BALANCE_EPS,
                      )}
                    >
                      {fmtUSD(breakdown.usd.for)}
                    </span>
                  </div>
                )}
                {breakdown.usd.through !== 0 && (
                  <div className="flex justify-between text-[10px]">
                    <span className="text-sky-400">
                      {t("detail.throughTheirSystem")}
                    </span>
                    <span
                      className={balanceTextColor(
                        -breakdown.usd.through,
                        BALANCE_EPS,
                      )}
                    >
                      {fmtUSD(breakdown.usd.through)}
                    </span>
                  </div>
                )}
                {breakdown.usd.other !== 0 && (
                  <div className="flex justify-between text-[10px]">
                    <span className="text-slate-500">
                      {t("detail.settlementsAdj")}
                    </span>
                    <span
                      className={balanceTextColor(
                        -breakdown.usd.other,
                        BALANCE_EPS,
                      )}
                    >
                      {fmtUSD(breakdown.usd.other)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
          <div
            className={`rounded-lg border p-3 ${balanceBorderColor(0, balance.lbp)}`}
          >
            <div className="flex items-center gap-2 mb-1">
              <BalanceIcon usd={0} lbp={balance.lbp} />
              <span className="text-xs text-slate-400">
                {t("detail.lbpBalance")}
              </span>
            </div>
            <p className={`text-xl font-bold ${balanceColor(0, balance.lbp)}`}>
              {fmtLBP(balance.lbp)}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {balance.lbp > 0
                ? t("detail.theyOweUs")
                : balance.lbp < 0
                  ? t("detail.weOweThem")
                  : t("detail.settled")}
            </p>
            {breakdown && (
              // Same polarity note as the USD breakdown above.
              <div className="mt-2 pt-2 border-t border-slate-700/50 space-y-0.5">
                {breakdown.lbp.for !== 0 && (
                  <div className="flex justify-between text-[10px]">
                    <span className="text-violet-400">
                      {t("detail.forOurSystem")}
                    </span>
                    <span
                      className={balanceTextColor(
                        -breakdown.lbp.for,
                        BALANCE_EPS,
                      )}
                    >
                      {fmtLBP(breakdown.lbp.for)}
                    </span>
                  </div>
                )}
                {breakdown.lbp.through !== 0 && (
                  <div className="flex justify-between text-[10px]">
                    <span className="text-sky-400">
                      {t("detail.throughTheirSystem")}
                    </span>
                    <span
                      className={balanceTextColor(
                        -breakdown.lbp.through,
                        BALANCE_EPS,
                      )}
                    >
                      {fmtLBP(breakdown.lbp.through)}
                    </span>
                  </div>
                )}
                {breakdown.lbp.other !== 0 && (
                  <div className="flex justify-between text-[10px]">
                    <span className="text-slate-500">
                      {t("detail.settlementsAdj")}
                    </span>
                    <span
                      className={balanceTextColor(
                        -breakdown.lbp.other,
                        BALANCE_EPS,
                      )}
                    >
                      {fmtLBP(breakdown.lbp.other)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* LIRA-340 — the ledger opens in two windows, like Suppliers. */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="partner-open-transactions"
          onClick={() => setOpenTable("transactions")}
          className="px-3 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 text-sm"
        >
          {t("tables.transactions")}
          {txns.loading ? "" : ` (${txns.entries.length})`}
        </button>
        <button
          type="button"
          data-testid="partner-open-payments"
          onClick={() => setOpenTable("payments")}
          className="px-3 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 text-sm"
        >
          {t("tables.payments")}
          {payments.loading ? "" : ` (${payments.entries.length})`}
        </button>
      </div>

      <div className="mt-4 flex min-h-0 flex-1 flex-col">
        <div className="mb-2 flex items-center gap-2 px-1">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            {t("tables.history")}
          </h3>
          <span className="text-xs text-slate-500">
            {t("tables.historyHint")}
          </span>
          <button
            type="button"
            data-testid="partner-history-refresh"
            onClick={loadHistory}
            className="ms-auto flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t("common:actions.refresh")}
          </button>
        </div>
        <div
          data-testid="partner-history"
          className="min-h-0 max-h-[45vh] flex-1 overflow-auto"
        >
          <LedgerTable
            variant="history"
            state={history}
            onRetry={loadHistory}
            emptyLabel={t("ledger.empty")}
          />
        </div>
      </div>

      {openTable === "transactions" && (
        <TableModal
          title={t("tables.transactionsTitle", { name: partner.name })}
          onClose={closeTable}
          testId="partner-table-modal-backdrop"
        >
          <div className="flex flex-wrap items-center gap-2 mb-3">
            {/* Owner 2026-11-07: the Suppliers From / To filter. */}
            <DayRangeFilter
              testId="partner-txns-date-filter"
              accent="violet"
              from={filterFrom}
              to={filterTo}
              onChange={(from, to) => {
                setFilterFrom(from);
                setFilterTo(to);
              }}
            />
            <Select
              value={filterMode}
              onChange={(v) => setFilterMode(v as "" | "FOR" | "THROUGH")}
              options={[
                { value: "", label: t("filters.allModes") },
                { value: "FOR", label: t("detail.forOurSystem") },
                { value: "THROUGH", label: t("detail.throughTheirSystem") },
              ]}
              buttonClassName="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-white text-xs focus:outline-none focus:border-violet-500"
            />
            <Select
              value={filterProvider}
              onChange={(v) =>
                setFilterProvider(v as "" | "OMT" | "WHISH" | "BINANCE")
              }
              options={[
                { value: "", label: t("filters.allProviders") },
                { value: "OMT", label: "OMT" },
                { value: "WHISH", label: "Whish" },
                { value: "BINANCE", label: "Binance" },
              ]}
              buttonClassName="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-white text-xs focus:outline-none focus:border-violet-500"
            />
            <Select
              value={filterDirection}
              onChange={(v) => setFilterDirection(v as "" | "DEBIT" | "CREDIT")}
              options={[
                { value: "", label: t("filters.allDirections") },
                { value: "DEBIT", label: t("filters.debit") },
                { value: "CREDIT", label: t("filters.credit") },
              ]}
              buttonClassName="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-white text-xs focus:outline-none focus:border-violet-500"
            />
            {(filterFrom ||
              filterTo ||
              filterMode ||
              filterProvider ||
              filterDirection) && (
              <button
                onClick={() => {
                  setFilterFrom("");
                  setFilterTo("");
                  setFilterMode("");
                  setFilterProvider("");
                  setFilterDirection("");
                }}
                className="text-xs text-slate-400 hover:text-white transition-colors"
              >
                {t("filters.clearAll")}
              </button>
            )}
            <button
              onClick={loadTxns}
              className="ms-auto flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {t("common:actions.refresh")}
            </button>
          </div>
          <LedgerTable
            variant="transactions"
            state={txns}
            onRetry={loadTxns}
            emptyLabel={t("ledger.empty")}
          />
        </TableModal>
      )}

      {openTable === "payments" && (
        <TableModal
          title={t("tables.paymentsTitle", { name: partner.name })}
          onClose={closeTable}
          testId="partner-table-modal-backdrop"
        >
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <DayRangeFilter
              testId="partner-payments-date-filter"
              accent="violet"
              from={payFrom}
              to={payTo}
              onChange={(from, to) => {
                setPayFrom(from);
                setPayTo(to);
              }}
            />
            <button
              onClick={loadPayments}
              className="ms-auto flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {t("common:actions.refresh")}
            </button>
          </div>
          <LedgerTable
            variant="payments"
            state={payments}
            onRetry={loadPayments}
            emptyLabel={t("tables.paymentsEmpty")}
          />
        </TableModal>
      )}
    </div>
  );
}

// ─── Partner List Card ────────────────────────────────────────────────────────

function PartnerCard({
  partner: p,
  isSelected,
  onToggle,
}: {
  partner: PartnerWithBalance;
  isSelected: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation(["partners", "common"]);
  return (
    <button
      onClick={onToggle}
      className={`w-full text-start rounded-xl border p-3 transition-all ${
        isSelected
          ? "border-violet-500/60 bg-violet-900/20"
          : `${balanceBorderColor(p.usd, p.lbp)} hover:border-slate-600`
      }`}
    >
      <div className="flex items-center justify-between mb-1.5">
        <div className="flex items-center gap-2">
          <span className="text-white text-sm font-semibold truncate max-w-[130px]">
            {p.name}
          </span>
          {!p.is_active && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-slate-700 text-slate-500">
              {t("card.off")}
            </span>
          )}
          {p.system_association && (
            <span
              className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded font-semibold ${PROVIDER_BRANDS[brandOf(p.system_association) ?? "WHISH"].badge}`}
            >
              <ProviderLogo
                brand={brandOf(p.system_association) ?? "WHISH"}
                variant="icon"
                size={14}
              />
              {p.system_association}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <BalanceIcon usd={p.usd} lbp={p.lbp} />
          <DirIcon
            icon={ChevronRight}
            className={`w-3.5 h-3.5 transition-transform text-slate-500 ${
              isSelected ? "rotate-90 text-violet-400" : ""
            }`}
          />
        </div>
      </div>
      {p.phone && (
        <div className="flex items-center gap-1 text-slate-500 text-xs mb-1.5">
          <Phone className="w-3 h-3" />
          <Ltr>{p.phone}</Ltr>
        </div>
      )}
      {/* Each currency's own text is coloured off ITS OWN sign only — zero-
          padding the other side (`balanceColor(p.usd, 0)` / `(0, p.lbp)`),
          same pattern the detail panel and settle modal already use below.
          This is the fix for the OR-across-currency bug at the AMOUNT level
          (latent bug #3): previously both spans shared ONE combined call
          with both real values, so a +$5 USD / -100,000 LBP partner showed
          BOTH numbers in green off the USD alone. The border/icon above
          still need ONE shared verdict for the whole card — that's what
          `balanceBorderColor`/`BalanceIcon`'s `combinedBalanceBucket` fix is
          for (neutral on genuine disagreement, never a same-currency-only
          guess). */}
      <div className="flex gap-2">
        <span
          className={`text-xs font-mono font-medium ${balanceColor(p.usd, 0)}`}
        >
          {fmtUSD(p.usd)}
        </span>
        <span className="text-slate-600 text-xs">·</span>
        <span
          className={`text-xs font-mono font-medium ${balanceColor(0, p.lbp)}`}
        >
          {fmtLBP(p.lbp)}
        </span>
      </div>
    </button>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export function PartnersPage() {
  const { t } = useTranslation(["partners", "common"]);
  const [partners, setPartners] = useState<PartnerWithBalance[]>([]);
  const [loading, setLoading] = useState(true);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // Modal visibility
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingPartner, setEditingPartner] = useState<Partner | null>(null);
  const [settlingPartner, setSettlingPartner] =
    useState<PartnerWithBalance | null>(null);
  // LIRA-346 — Settle opens the by-day calendar sheet; the old balance-based
  // modal stays reachable from it ("Settle by amount (old way)") until the
  // owner decides its removal.
  const [settleByAmount, setSettleByAmount] = useState(false);
  const closeSettle = useCallback(() => {
    setSettlingPartner(null);
    setSettleByAmount(false);
  }, []);
  const { user } = useAuth();
  const [addingCreditPartner, setAddingCreditPartner] =
    useState<PartnerWithBalance | null>(null);
  const [deactivatingPartner, setDeactivatingPartner] =
    useState<PartnerWithBalance | null>(null);
  // CQ-10 (D4): standalone write-off (admin-only, pure forgiveness).
  const [writingOffPartner, setWritingOffPartner] =
    useState<PartnerWithBalance | null>(null);
  const api = useApi();

  const selectedPartner = partners.find((p) => p.id === selectedId) ?? null;

  const loadPartners = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.partners.getAllBalances(true);
      const filtered = includeInactive
        ? data
        : data.filter((p) => p.is_active === 1);
      setPartners(filtered);
      // If currently selected is no longer in list, clear selection
      if (selectedId && !filtered.find((p) => p.id === selectedId)) {
        setSelectedId(null);
      }
    } catch {
      appEvents.emit("notification:show", t("page.loadFailed"), "error");
    } finally {
      setLoading(false);
    }
  }, [includeInactive, api, t]); // eslint-disable-line react-hooks/exhaustive-deps

  // LIRA-340 FR-008 — after a settle / write-off / add credit-debt, reload
  // the list AND both ledger windows of the open partner.
  const [ledgerVersion, setLedgerVersion] = useState(0);
  const afterMoneyAction = useCallback(() => {
    setLedgerVersion((v) => v + 1);
    loadPartners();
  }, [loadPartners]);

  useEffect(() => {
    loadPartners();
  }, [loadPartners]);

  // Summary stats
  const totalOwedToUs = partners.reduce(
    (acc, p) => ({
      usd: acc.usd + Math.max(0, p.usd),
      lbp: acc.lbp + Math.max(0, p.lbp),
    }),
    { usd: 0, lbp: 0 },
  );
  const totalWeOwe = partners.reduce(
    (acc, p) => ({
      usd: acc.usd + Math.abs(Math.min(0, p.usd)),
      lbp: acc.lbp + Math.abs(Math.min(0, p.lbp)),
    }),
    { usd: 0, lbp: 0 },
  );

  return (
    <div className="h-full flex flex-col gap-6 bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 p-6 min-h-0 overflow-hidden animate-in fade-in duration-500">
      {/* ── Header ── */}
      <PageHeader
        title={t("page.title")}
        actions={
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="partner-show-inactive"
                checked={includeInactive}
                onChange={(e) => setIncludeInactive(e.target.checked)}
                className="rounded border-slate-600 bg-slate-700 text-violet-500"
              />
              {t("page.showInactive")}
            </label>
            <button
              data-testid="partner-add"
              onClick={() => setShowAddModal(true)}
              className="flex items-center gap-2 px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold rounded-lg transition-colors"
            >
              <Plus className="w-4 h-4" />
              {t("page.addPartner")}
            </button>
          </div>
        }
      />

      {/* ── Summary Cards ──
          Third polarity bug found in this same audit pass, not named in the
          original audit doc: these two cards are each FIXED to one meaning
          ("Partners owe us" only ever sums the counterparty-owes side;
          "We owe partners" only ever sums the shop-owes side — see
          `totalOwedToUs`/`totalWeOwe` above), so unlike `balanceColor` their
          colour never depended on a live sign — it was just the wrong
          colour hard-coded per card. Per the owner's rule, "Partners owe
          us" (counterparty owes) is RED and "We owe partners" (shop owes)
          is GREEN — the reverse of what was here. Icon SHAPES (trending
          up/down = money-flow direction) are unchanged; only their colour
          and the card colours flip, matching `balanceColor` elsewhere on
          this page. */}
      <div className="shrink-0">
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-slate-800 border border-red-700/30 rounded-xl p-3">
            <div className="flex items-center gap-2 mb-1.5">
              <TrendingUp className="w-4 h-4 text-red-400" />
              <span className="text-xs text-slate-400">
                {t("page.partnersOweUs")}
              </span>
            </div>
            <div className="flex items-baseline gap-3">
              <div>
                <span className="text-[10px] text-slate-500 uppercase tracking-wide">
                  USD
                </span>
                <p className="text-lg font-bold text-red-400">
                  {fmtUSD(totalOwedToUs.usd)}
                </p>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase tracking-wide">
                  LBP
                </span>
                <p className="text-lg font-bold text-red-400">
                  {fmtLBP(totalOwedToUs.lbp)}
                </p>
              </div>
            </div>
          </div>
          <div className="bg-slate-800 border border-emerald-700/30 rounded-xl p-3">
            <div className="flex items-center gap-2 mb-1.5">
              <TrendingDown className="w-4 h-4 text-emerald-400" />
              <span className="text-xs text-slate-400">
                {t("page.weOwePartners")}
              </span>
            </div>
            <div className="flex items-baseline gap-3">
              <div>
                <span className="text-[10px] text-slate-500 uppercase tracking-wide">
                  USD
                </span>
                <p className="text-lg font-bold text-emerald-400">
                  {fmtUSD(totalWeOwe.usd)}
                </p>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase tracking-wide">
                  LBP
                </span>
                <p className="text-lg font-bold text-emerald-400">
                  {fmtLBP(totalWeOwe.lbp)}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Main Body: Partner List + Detail ── */}
      <div className="flex flex-1 gap-4 px-6 pb-6 overflow-hidden min-h-0">
        {/* Left: Partner List */}
        <div className="w-72 shrink-0 flex flex-col gap-2 overflow-y-auto">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-32 text-slate-400 text-sm gap-2">
              <div className="w-6 h-6 border-2 border-slate-600 border-t-violet-500 rounded-full animate-spin" />
              {t("page.loading")}
            </div>
          ) : partners.length === 0 ? (
            <div className="flex flex-col items-center justify-center flex-1 text-slate-500 text-sm gap-2">
              <Users className="w-8 h-8 opacity-30" />
              {t("page.empty")}
            </div>
          ) : (
            partners.map((p) => (
              <PartnerCard
                key={p.id}
                partner={p}
                isSelected={selectedId === p.id}
                onToggle={() =>
                  setSelectedId(p.id === selectedId ? null : p.id)
                }
              />
            ))
          )}
        </div>

        {/* Right: Detail Panel */}
        <div className="flex-1 min-w-0">
          {selectedPartner ? (
            <DetailPanel
              key={selectedPartner.id}
              partner={selectedPartner}
              reloadToken={ledgerVersion}
              onEdit={() => setEditingPartner(selectedPartner)}
              onSettle={() => setSettlingPartner(selectedPartner)}
              onAddCredit={() => setAddingCreditPartner(selectedPartner)}
              onDeactivate={() => setDeactivatingPartner(selectedPartner)}
              onWriteOff={() => setWritingOffPartner(selectedPartner)}
              onActivate={async () => {
                const result = await api.partners.activate(selectedPartner.id);
                if (result.success) {
                  appEvents.emit(
                    "notification:show",
                    t("page.activated"),
                    "success",
                  );
                  loadPartners();
                } else {
                  appEvents.emit(
                    "notification:show",
                    result.error ?? t("page.activateFailed"),
                    "error",
                  );
                }
              }}
            />
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-slate-500 gap-3">
              <div className="p-4 bg-slate-800 rounded-2xl border border-slate-700">
                <Users className="w-10 h-10 opacity-30" />
              </div>
              <p className="text-sm">{t("page.selectPrompt")}</p>
            </div>
          )}
        </div>
      </div>

      {/* ── Modals ── */}
      {showAddModal && (
        <PartnerFormModal
          partner={null}
          onClose={() => setShowAddModal(false)}
          onSaved={loadPartners}
        />
      )}
      {editingPartner && (
        <PartnerFormModal
          partner={editingPartner}
          onClose={() => setEditingPartner(null)}
          onSaved={loadPartners}
        />
      )}
      {settlingPartner && !settleByAmount && (
        <PartnerSettleSheet
          partner={{ id: settlingPartner.id, name: settlingPartner.name }}
          onClose={closeSettle}
          onSettled={afterMoneyAction}
          // Same role gate as the page's write-off (admins).
          canSettleOldHistory={user?.role === "admin"}
          onSettleByAmount={() => setSettleByAmount(true)}
        />
      )}
      {settlingPartner && settleByAmount && (
        <SettleModal
          partner={settlingPartner}
          onClose={closeSettle}
          onSettled={afterMoneyAction}
        />
      )}
      {addingCreditPartner && (
        <RecordTxModal
          partner={addingCreditPartner}
          onClose={() => setAddingCreditPartner(null)}
          onRecorded={afterMoneyAction}
        />
      )}
      {deactivatingPartner && (
        <DeactivateModal
          partner={deactivatingPartner}
          onClose={() => setDeactivatingPartner(null)}
          onDeactivated={() => {
            setSelectedId(null);
            loadPartners();
          }}
        />
      )}
      {writingOffPartner && (
        <WriteOffModal
          partner={writingOffPartner}
          onClose={() => setWritingOffPartner(null)}
          onWrittenOff={afterMoneyAction}
        />
      )}
    </div>
  );
}

export default PartnersPage;
