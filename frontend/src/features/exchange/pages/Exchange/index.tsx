import { useState, useEffect, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import logger from "@/utils/logger";
import { useIdempotencyKeyWithReset } from "@/shared/hooks/useIdempotencyKey";
import {
  ArrowRightLeft,
  ArrowRight,
  AlertCircle,
  History,
  ChevronDown,
  Info,
} from "lucide-react";
import {
  appEvents,
  PageHeader,
  useApi,
  DecimalInput,
  roundForCurrency,
  ConfirmModal,
  PaymentNoteField,
  type PaymentLine,
  type LinesSectionState,
  type Money,
} from "@liratek/ui";
import { formatNumber } from "@liratek/ui/i18n/format";
// Subpath (a leaf): suites that mock "@liratek/ui" with a fixed export list
// keep rendering.
import { usePaymentPolicy } from "@liratek/ui/payment/PaymentPolicyProvider";
import { adjustAmount } from "@liratek/ui/payment/adjust";
import { payoutRoundingFields } from "@liratek/ui/payment/payoutAdjust";
import { normalizeDigits } from "@liratek/ui/i18n/digits";
import { Ltr } from "@liratek/ui/components/ui/Ltr";
import { DirIcon } from "@liratek/ui/components/ui/DirIcon";
import { PaymentSheet } from "@/features/recharge/components/PaymentSheet";
import { ClientAutocompleteInput } from "@/shared/components/ClientAutocompleteInput";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import { toCamelLegs } from "@/utils/paymentUtils";
import { useSession } from "@/features/sessions/context/SessionContext";
import { useSessionAutoFill } from "@/features/sessions/hooks/useSessionAutoFill";
import { useCurrencyContext } from "@/contexts/CurrencyContext";
import { getApiErrorMessage } from "@/shared/utils/apiErrorMessage";
import { HistoryModal } from "./components/HistoryModal";
import { LiveRatesPanel } from "./components/LiveRatesPanel";
import { YourRatesModal } from "./components/YourRatesModal";
import { PositionsPanel } from "./components/PositionsPanel";
import type { ExchangeRate } from "@/utils/currencyUtils";
import {
  calculateExchange,
  calculateAmountInForTarget,
  computeOverrideLegProfitUsd,
  convertFromUSD,
  TAKE_USD,
  SHORTFALL_MAX,
  isLotTrackedCurrency,
  type CurrencyRate,
  type CurrencyExchangeResult,
  type ExchangeSubmitPayload,
} from "@liratek/core";
import { CURRENCY_NAMES, getCurrencySymbol } from "@/utils/liveExchangeRates";
import {
  useExchangeCurrencyList,
  type ExchangeCurrencyOption,
} from "@/hooks/useExchangeCurrencyList";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import {
  ForPartnerToggle,
  ForPartnerNotice,
} from "@/features/partners/components/ForPartnerToggle";
import { useForPartnerOffInSession } from "@/features/partners/hooks/useForPartnerOffInSession";
import {
  exchangeUnitUsd,
  isUsdOrLbp,
} from "@/features/exchange/utils/exchangeUnitUsd";
import { exchangeBasketLine } from "@/features/exchange/utils/exchangeBasketLine";

// ─── Types ────────────────────────────────────────────────────────────────────

type ExchangeTx = {
  id: number;
  created_at: string;
  from_currency: string;
  to_currency: string;
  rate: number;
  leg1_rate: number | null;
  leg1_market_rate: number | null;
  leg1_profit_usd: number | null;
  leg2_rate: number | null;
  leg2_market_rate: number | null;
  leg2_profit_usd: number | null;
  via_currency: string | null;
  profit_usd: number | null;
  amount_in: string | number;
  amount_out: string | number;
};

// EXCHANGE_LOT_SETTLEMENT.md Phase 5 — mirrors the ApiAdapter's inline
// `exchangeLots.preview` return shape (packages/ui/src/api/types.ts) verbatim;
// kept as a local type since that shape isn't exported there as a standalone
// named type.
type LotSettlementResult = {
  id: number | null;
  lot_id: number | null;
  basis_source: "LOT" | "MARKET";
  qty: number;
  unit_cost_usd: number;
  unit_proceeds_usd: number;
  profit_usd: number;
};

type LotSettlementPreview =
  | { lotTracked: false; reason?: "NO_RATE_ANCHOR" }
  | {
      lotTracked: true;
      marketUnitCostUsd: number;
      settlements: LotSettlementResult[];
      realizedProfitUsd: number;
      coveredQty: number;
      marketQty: number;
    };

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toCurrencyRates(
  rows: Array<{
    to_code: string;
    market_rate: number;
    buy_rate: number;
    sell_rate: number;
    is_stronger: number;
  }>,
): CurrencyRate[] {
  return rows.map((r) => ({
    to_code: r.to_code,
    market_rate: r.market_rate,
    buy_rate: r.buy_rate,
    sell_rate: r.sell_rate,
    is_stronger: r.is_stronger as 1 | -1,
  }));
}

/**
 * The unit a leg's rate reads in, in the displayed language.
 * e.g. "LBP per USD" (LBP-like: X LBP per 1 USD) or "USD per EUR"
 * (EUR-like: X USD per 1 EUR). Empty when the pair has no rate row.
 */
function legRateUnitText(
  fromCurrency: string,
  toCurrency: string,
  rates: CurrencyRate[],
  t: TFunction<"exchange">,
): string {
  const nonUsd = fromCurrency === "USD" ? toCurrency : fromCurrency;
  const cr = rates.find((r) => r.to_code === nonUsd);
  if (!cr) return "";
  return cr.is_stronger === 1
    ? t("calc.unitPerUsd", { code: nonUsd })
    : t("calc.unitUsdPer", { code: nonUsd });
}

/**
 * Compact unit label for a leg's rate input.
 * e.g. "LBP/USD" (LBP-like, rate = X LBP per USD) or "USD/EUR" (EUR-like).
 */
function legRateUnit(
  fromCurrency: string,
  toCurrency: string,
  rates: CurrencyRate[],
): string {
  const nonUsd = fromCurrency === "USD" ? toCurrency : fromCurrency;
  const cr = rates.find((r) => r.to_code === nonUsd);
  if (!cr) return "";
  return cr.is_stronger === 1 ? `${nonUsd}/USD` : `USD/${nonUsd}`;
}

/**
 * Format an amount with its currency code.
 */
function formatAmount(amount: number, currency: string, decimals = 2): string {
  const d = currency === "LBP" ? 0 : decimals;
  return `${formatNumber(amount, { maximumFractionDigits: d })} ${currency}`;
}

/**
 * LIRA-213 #20 FIX ROUND 1 (override-mapping-second-definition, rule 14) —
 * the ONE definition of "which currency does leg i's rate override apply
 * to": leg 0 is the direct pair's non-USD side, or (for a cross pair) the
 * X→USD leg's fromCurrency; leg 1 only exists for a cross pair and is its
 * USD→Y leg's toCurrency. `applyCustomRates` (forward direction) and
 * `overrideAdjustedRates` (reverse direction, LIRA-213 #20) both call this
 * — previously each restated the same mapping its own way (one off the
 * already-computed leg objects, one off the page's selected from/to
 * currencies before any calc ran); they happened to agree but nothing
 * forced them to stay that way.
 */
function legOverrideCurrency(
  legIndex: number,
  isCross: boolean,
  fromCurrency: string,
  toCurrency: string,
): string {
  if (isCross) return legIndex === 0 ? fromCurrency : toCurrency;
  return fromCurrency === "USD" ? toCurrency : fromCurrency;
}

/**
 * LIRA-329 — the ONE predicate (rule 14) for "the cashier's typed rate is
 * what leg i actually uses": the leg is marked overridden AND its typed rate
 * is a positive number. `applyCustomRates` applies a leg-1 override only
 * when this returns a rate, and the submit payload's `leg1RateOverridden` /
 * `leg2RateOverridden` flags read the same answer, so the flag saved on the
 * transaction can never disagree with the rate that was booked.
 */
function appliedCustomRate(
  rateOverridden: { [leg: number]: boolean },
  customRates: { [leg: number]: string },
  legIndex: number,
): number | null {
  if (!rateOverridden[legIndex]) return null;
  const rate = parseFloat(customRates[legIndex] ?? "");
  return isNaN(rate) || rate <= 0 ? null : rate;
}

/** LIRA-369 — does this set of payment lines put anything on the client's
 *  account? One predicate for Confirm and the payload (rule 14). */
function hasAccountLine(lines: ReadonlyArray<{ method: string }>): boolean {
  return lines.some((l) => l.method === "CUSTOMER_ACCOUNT");
}

// ─── Currency Selector ────────────────────────────────────────────────────────

interface CurrencySelectorProps {
  selected: string;
  onSelect: (code: string) => void;
  /** The merged (configured + live-feed) currency list — from
   *  `useExchangeCurrencyList` (extracted 2026-08-23, EXCHANGE_LOT_SETTLEMENT.md
   *  Q3 refinement, so DrawerTopUpModal's picker can share it too). */
  options: ExchangeCurrencyOption[];
}

/**
 * Currency selector with USD + LBP as fixed buttons, and a searchable dropdown
 * for EUR (from settings) + all other live currencies from the public API.
 */
function CurrencySelector({
  selected,
  onSelect,
  options,
}: CurrencySelectorProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [search, setSearch] = useState("");
  const { t } = useTranslation("exchange");
  const { t: tc } = useTranslation("common");

  // Fixed currencies always shown as buttons
  const fixedCodes = ["USD", "LBP"];
  const dropdownOptions = options;

  // Filter options by search
  const filteredOptions = useMemo(() => {
    if (!search.trim()) return dropdownOptions;
    const q = search.toLowerCase();
    return dropdownOptions.filter(
      (opt) =>
        opt.code.toLowerCase().includes(q) ||
        opt.symbol.toLowerCase().includes(q),
    );
  }, [dropdownOptions, search]);

  // Is the selected currency one from the dropdown?
  const isDropdownSelection = selected && !fixedCodes.includes(selected);
  const dropdownLabel = isDropdownSelection ? selected : t("calc.more");

  return (
    <div className="flex gap-1 bg-slate-900 p-1 rounded-lg relative">
      {fixedCodes.map((code) => (
        <button
          key={code}
          onClick={() => {
            onSelect(code);
            setDropdownOpen(false);
          }}
          className={`flex-1 py-2 rounded text-xs font-bold transition-all ${
            selected === code
              ? "bg-slate-700 text-white shadow"
              : "text-slate-500 hover:text-slate-300"
          }`}
        >
          {code}
        </button>
      ))}

      {/* Dropdown trigger for other currencies */}
      <div className="relative flex-1">
        <button
          onClick={() => {
            setDropdownOpen(!dropdownOpen);
            if (!dropdownOpen) setSearch("");
          }}
          className={`w-full py-2 rounded text-xs font-bold transition-all flex items-center justify-center gap-1 ${
            isDropdownSelection
              ? "bg-slate-700 text-white shadow"
              : "text-slate-500 hover:text-slate-300"
          }`}
        >
          {dropdownLabel}
          <ChevronDown
            size={12}
            className={`transition-transform ${dropdownOpen ? "rotate-180" : ""}`}
          />
        </button>

        {dropdownOpen && (
          <div className="absolute top-full start-0 mt-1 bg-slate-800 border border-slate-700 rounded-lg shadow-xl z-50 w-48">
            {/* Search input */}
            <div className="p-2 border-b border-slate-700/50">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("calc.searchCurrency")}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-violet-500"
                autoFocus
              />
            </div>

            {/* Options list */}
            <div className="max-h-52 overflow-y-auto">
              {filteredOptions.map((opt) => (
                <button
                  key={opt.code}
                  onClick={() => {
                    onSelect(opt.code);
                    setDropdownOpen(false);
                    setSearch("");
                  }}
                  className={`w-full px-3 py-2 text-start text-xs font-medium transition-colors flex items-center justify-between ${
                    selected === opt.code
                      ? "bg-violet-600/30 text-violet-300"
                      : "text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  <span>{opt.code}</span>
                  <span className="text-slate-500">{opt.symbol}</span>
                </button>
              ))}
              {filteredOptions.length === 0 && (
                <div className="px-3 py-2 text-xs text-slate-500">
                  {dropdownOptions.length === 0
                    ? tc("state.loading")
                    : t("calc.noMatch")}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function Exchange() {
  const api = useApi();
  const { allowDiscount } = usePaymentPolicy();
  // LIRA-401 — one-time ticket for the always-visible form (web): a double
  // tap or a retry books once; a new key after every successful exchange.
  const { key: idempotencyKey, reset: resetIdempotencyKey } =
    useIdempotencyKeyWithReset(true);
  const { t } = useTranslation("exchange");
  const { t: tc } = useTranslation("common");
  const { activeSession, addToCart } = useSession();
  const { activeCurrencies: currencies, getDecimals } = useCurrencyContext();

  const [transactions, setTransactions] = useState<ExchangeTx[]>([]);
  const [fromCurrency, setFromCurrency] = useState<string>("");
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [toCurrency, setToCurrency] = useState<string>("");
  const [amountIn, setAmountIn] = useState<number>(0);
  const [amountOut, setAmountOut] = useState<string>("");
  // LIRA-213 #20 FIX ROUND 1 (override-after-target-drift) — which box the
  // cashier last typed into. `amountIn` stays the page's single source of
  // truth (unchanged), but a rate override edited AFTER a target was typed
  // needs to re-derive amountIn from the ORIGINAL typed target, not from
  // whatever amountOut has drifted to — so the exact typed figure survives
  // a rate edit. `lastTypedTarget` holds that original typed value; it is
  // only meaningful while `lastEditedSide === "out"`.
  const [lastEditedSide, setLastEditedSide] = useState<"in" | "out">("in");
  const [lastTypedTarget, setLastTypedTarget] = useState<number | null>(null);
  const [rates, setRates] = useState<CurrencyRate[]>([]);
  // Raw `exchange_rates` rows — kept alongside `rates` because
  // toCurrencyRates() narrows to CurrencyRate and drops `updated_at`, which
  // the RatesPanel needs for its staleness indicator.
  const [rateRows, setRateRows] = useState<ExchangeRate[]>([]);
  const [ratesLoading, setRatesLoading] = useState(true);
  // Live FX feed + the merged (configured + feed) currency-picker options —
  // extracted into a shared hook (2026-08-23, EXCHANGE_LOT_SETTLEMENT.md Q3
  // refinement) so DrawerTopUpModal's "Other Currencies" picker can offer the
  // exact same list. `marketRates`/`liveUpdatedUtc`/`liveLoading` feed the
  // side panel (full feed, keeps LBP/EUR so the operator can compare against
  // their own configured rates) — the free tier updates roughly once a day,
  // so it must never be styled as a live ticker.
  const {
    options: currencyOptions,
    liveCurrencyRates,
    marketRates,
    liveUpdatedUtc,
    liveLoading,
  } = useExchangeCurrencyList();
  const [showRatesModal, setShowRatesModal] = useState(false);
  const [clientName, setClientName] = useState("");
  // LIRA-321: the saved client picked from the autocomplete (rule 11). Typing
  // a name by hand clears it — the typed name still travels as clientName.
  const [clientId, setClientId] = useState<number | null>(null);
  const [clientPhone, setClientPhone] = useState("");
  const [transactionTime, setTransactionTime] = useState<string | undefined>();
  // LIRA-366: the cashier's optional note, sent as `typedNote`.
  const [typedNote, setTypedNote] = useState("");

  // LIRA-081 (PFT-R): "For Partner" — the partner stands in for the walk-in
  // customer, no counter cash is taken, and the toCurrency amount is still
  // disbursed for real. Partner debt is booked in fromCurrency, so it is
  // restricted to USD/LBP (same restriction the repository enforces).
  const [forPartner, setForPartner] = useState(false);
  const [selectedPartnerId, setSelectedPartnerId] = useState<number | null>(
    null,
  );
  const [isSubmittingPartner, setIsSubmittingPartner] = useState(false);
  // Owner rule 2026-10-16: a customer session never has partner sales —
  // For Partner is hidden in a session and turned off if it was on.
  useForPartnerOffInSession(!!activeSession, forPartner, () => {
    setForPartner(false);
    setSelectedPartnerId(null);
  });

  // Split payout (owner-requested 2026-07-30): every walk-in exchange with a
  // USD/LBP target confirms through the PaymentSheet, so the payout can be
  // split across lines (e.g. $100 + 11,050,000 LBP for one 20,000,000 LBP
  // payout). Cash-only in v1 (owner decision); the repository reconciles the
  // legs hard-reject against amountOut. Partner mode and exotic target
  // currencies keep the direct one-click submit.
  const [showPayoutSheet, setShowPayoutSheet] = useState(false);
  const [payoutLines, setPayoutLines] = useState<PaymentLine[]>([]);
  // The USD→LBP rate the sheet is ACTUALLY converting at (seed, or the
  // operator's edit of the sheet's header field) — sent as
  // tender_exchange_rate so the repository reconciles at the till's rate.
  const [payoutTenderRate, setPayoutTenderRate] = useState<
    number | undefined
  >();
  const [payoutSheetKey, setPayoutSheetKey] = useState(0);
  // Payout "keep the change" (owner decision 2026-10-06, D9 refined): the
  // small leftover the cashier does NOT hand out (e.g. $101.12 owed, $101
  // paid, $0.12 kept) — reported by the payout sheet, sent in the ONE
  // payload below as kept_change_usd/kept_change_lbp, booked as profit.
  const [payoutKept, setPayoutKept] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // LIRA-334 — the payout round-up: the cashier hands out a little MORE than
  // owed (8,950,000 LBP on 8,900,000) and the shop books the difference as
  // change rounding. Reported by the payout sheet, sent next to the payout
  // legs. The sheet is always a payout, so (like `payoutKept`) no mode flag.
  const [payoutRoundUp, setPayoutRoundUp] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // LIRA-412 T037 (owner 2026-12-06) — the payout's "− Discount | + Extra"
  // line (fee view, it replaces the LIRA-382 "− Less | + Extra" line):
  // Discount = the shop gives up margin, MORE is handed out; Extra = the
  // shop keeps more, LESS is handed out. In the payout currency, reported by
  // the sheet; mapped to the payload by `payoutRoundingFields` (one
  // derivation, shared with the other fee payouts). Reset with the sheet.
  const [payoutDiscount, setPayoutDiscount] = useState(0);
  const [payoutExtra, setPayoutExtra] = useState(0);
  // LIRA-336 — change the customer adds: money above amountIn in the
  // "Customer pays" section raises the payout (owed 8,900,000, the customer
  // adds $1, the shop hands out 8,989,000). Reported by the payout sheet in
  // the payout currency, sent next to the payout legs; reset like the
  // round-up.
  const [payoutAddedChange, setPayoutAddedChange] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // LIRA-321 "Customer pays — <fromCurrency>" (IN) section of the payout
  // sheet: the lines the customer hands over (a short one leaves a leftover
  // on the client's account) and the section's balance, which gates Confirm.
  const [customerLines, setCustomerLines] = useState<PaymentLine[]>([]);
  const [customerState, setCustomerState] = useState<LinesSectionState | null>(
    null,
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { methods: allPaymentMethods } = usePaymentMethods();

  // Live calculation result (auto from DB rates)
  const [calcResult, setCalcResult] = useState<CurrencyExchangeResult | null>(
    null,
  );
  const [calcError, setCalcError] = useState<string | null>(null);
  const [profitWarning, setProfitWarning] = useState<string | null>(null);

  // Custom rate overrides (per leg — user editable, never saved to DB)
  // Key: 0 = leg1 rate, 1 = leg2 rate
  const [customRates, setCustomRates] = useState<{ [leg: number]: string }>({});
  // Whether user has overridden each leg's rate
  const [rateOverridden, setRateOverridden] = useState<{
    [leg: number]: boolean;
  }>({});

  // EXCHANGE_LOT_SETTLEMENT.md Q8/Q10 — debounced FIFO realized-profit
  // preview for a lot-tracked (exotic) toCurrency, and the loss-confirm
  // dialog it feeds. Any operator may confirm a loss — never a hard block;
  // the >10% sanity guard below is bypassed for this case instead (recalculate()).
  const [lotPreview, setLotPreview] = useState<LotSettlementPreview | null>(
    null,
  );
  const [lotPreviewLoading, setLotPreviewLoading] = useState(false);
  // FIX 3 (adversarial review) — true only when the preview call itself
  // errored (network/IPC failure), never merely "not started yet" or "not
  // applicable" (both of which also leave lotPreview at null). Drives a
  // visible warning; never gates submit.
  const [lotPreviewError, setLotPreviewError] = useState(false);
  const [showLossConfirm, setShowLossConfirm] = useState(false);
  // LIRA-369 (R8) — the payout lines the loss confirmation will save with
  // when it was opened from the payment window's Confirm; undefined when it
  // was opened from the direct (For Partner) path.
  const [lossConfirmLines, setLossConfirmLines] = useState<
    PaymentLine[] | undefined
  >();
  // LIRA-369 — the typed "1 <currency> = X USD" rates for an account line in
  // a currency other than USD/LBP (payout side = toCurrency, customer side =
  // fromCurrency). Seeded from `exchangeUnitUsd` (R5) below.
  const [payoutAccountRate, setPayoutAccountRate] = useState(0);
  const [customerAccountRate, setCustomerAccountRate] = useState(0);
  // Q16 — bumped whenever history reloads so PositionsPanel refetches
  // without a second independent polling loop.
  const [positionsRefreshKey, setPositionsRefreshKey] = useState(0);
  // Preset by PositionsPanel's per-row "view" action (Q16).
  const [historyCurrencyFilter, setHistoryCurrencyFilter] = useState<
    string | undefined
  >();

  // Lot policy (Q1) — USD/LBP are exempt; every other currency is lot-tracked.
  const fromIsLotTracked = !!fromCurrency && isLotTrackedCurrency(fromCurrency);
  const toIsLotTracked = !!toCurrency && isLotTrackedCurrency(toCurrency);

  // Set initial currencies once loaded. Owner default (LIRA-261): the page
  // opens on USD → LBP whenever both are active; otherwise fall back to the
  // first two active currencies. There is no remembered pair — this runs on
  // every mount.
  useEffect(() => {
    if (currencies.length >= 2 && !fromCurrency && !toCurrency) {
      const codes = currencies.map((c) => c.code);
      if (codes.includes("USD") && codes.includes("LBP")) {
        setFromCurrency("USD");
        setToCurrency("LBP");
      } else {
        setFromCurrency(currencies[0].code);
        setToCurrency(currencies[1].code);
      }
    }
  }, [currencies, fromCurrency, toCurrency]);

  // Load history + auto-fill session customer, clear when session closes
  useSessionAutoFill([
    { select: (s) => s.customer_name, set: setClientName, clearValue: "" },
  ]);

  useEffect(() => {
    loadHistory();
  }, [activeSession]);

  // Load rates from DB (new 4-column schema)
  useEffect(() => {
    const load = async () => {
      try {
        const list = (await api.getRates()) as ExchangeRate[];
        setRateRows(list);
        setRates(toCurrencyRates(list));
      } catch (e) {
        logger.error("Failed to load rates", e);
      } finally {
        setRatesLoading(false);
      }
    };
    load();
  }, []);

  // Combined rates: local DB rates + selected live currency rate (if applicable)
  const effectiveRates = useMemo(() => {
    const localCodes = new Set(rates.map((r) => r.to_code));
    // Find live rates for currencies not in local DB
    const selectedCodes = [fromCurrency, toCurrency];
    const extras = liveCurrencyRates.filter(
      (lr) => selectedCodes.includes(lr.to_code) && !localCodes.has(lr.to_code),
    );
    return [...rates, ...extras];
  }, [rates, liveCurrencyRates, fromCurrency, toCurrency]);

  // Reset custom rate overrides when currencies change
  useEffect(() => {
    setCustomRates({});
    setRateOverridden({});
    // A typed target from the previous currency pair has no meaning for the
    // new one — fall back to forward mode (rule 25 family: never let a
    // stale value from a prior selection silently keep driving state).
    setLastEditedSide("in");
    setLastTypedTarget(null);
  }, [fromCurrency, toCurrency]);

  /**
   * Apply custom rate overrides to a base calculation result.
   * Recomputes leg amounts and profits based on user-edited rates.
   * Never touches DB rates.
   */
  const applyCustomRates = useCallback(
    (base: CurrencyExchangeResult): CurrencyExchangeResult => {
      if (!Object.keys(rateOverridden).some((k) => rateOverridden[Number(k)])) {
        return base; // no overrides — return as-is
      }

      const isCross = base.legs.length === 2;
      const legs = base.legs.map((leg, i) => {
        const customRate = appliedCustomRate(rateOverridden, customRates, i);
        if (customRate === null) return leg;

        const cr = effectiveRates.find(
          (r) =>
            r.to_code ===
            legOverrideCurrency(i, isCross, fromCurrency, toCurrency),
        );
        if (!cr) return leg;

        // Recompute amountOut with custom rate
        let amountOut: number;
        if (cr.is_stronger === 1) {
          // LBP-like
          amountOut =
            leg.fromCurrency === "USD"
              ? leg.amountIn * customRate // USD → LBP: multiply
              : leg.amountIn / customRate; // LBP → USD: divide
        } else {
          // EUR-like
          amountOut =
            leg.fromCurrency === "USD"
              ? leg.amountIn / customRate // USD → EUR: divide
              : leg.amountIn * customRate; // EUR → USD: multiply
        }

        // Recompute profit vs market rate
        const marketOut =
          leg.fromCurrency === "USD"
            ? cr.is_stronger === 1
              ? leg.amountIn * cr.market_rate
              : leg.amountIn / cr.market_rate
            : cr.is_stronger === 1
              ? leg.amountIn / cr.market_rate
              : leg.amountIn * cr.market_rate;

        // Signed profit vs market, in USD — computeOverrideLegProfitUsd is
        // the ONE definition of this math (rule 14, @liratek/core). NEVER
        // wrap in Math.abs: a losing override (operator gives the customer
        // BETTER than market) must book a real negative, not a phantom gain.
        // marketOut/amountOut are already in leg.toCurrency; outCurrencyRate
        // is null when that's USD (usdPerOutUnit=1), else the OUT currency's
        // own rate row.
        const profitUsd = computeOverrideLegProfitUsd(
          marketOut,
          amountOut,
          leg.toCurrency === "USD" ? null : cr,
        );

        return { ...leg, rate: customRate, amountOut, profitUsd };
      });

      // Recompute leg2 amountIn for cross-currency (= leg1 amountOut)
      if (isCross && legs[1]) {
        const leg1Out = legs[0].amountOut;
        const leg2 = legs[1];
        const cr = effectiveRates.find(
          (r) =>
            r.to_code ===
            legOverrideCurrency(1, isCross, fromCurrency, toCurrency),
        );
        const rate2 = rateOverridden[1]
          ? parseFloat(customRates[1] ?? "") || leg2.rate
          : leg2.rate;

        let amountOut2: number;
        if (cr) {
          amountOut2 =
            cr.is_stronger === 1
              ? leg1Out * rate2 // USD → LBP
              : leg1Out / rate2; // USD → EUR
          const marketOut2 =
            cr.is_stronger === 1
              ? leg1Out * cr.market_rate
              : leg1Out / cr.market_rate;
          // Cross leg2 (USD → Y): OUT currency is Y (never USD here), so
          // outCurrencyRate is always `cr` — signed, never Math.abs'd.
          const profitUsd2 = computeOverrideLegProfitUsd(
            marketOut2,
            amountOut2,
            cr,
          );
          legs[1] = {
            ...leg2,
            amountIn: leg1Out,
            rate: rate2,
            amountOut: amountOut2,
            profitUsd: profitUsd2,
          };
        }
      }

      const totalAmountOut = legs[legs.length - 1].amountOut;
      const totalProfitUsd = legs.reduce((s, l) => s + l.profitUsd, 0);
      return { ...base, legs, totalAmountOut, totalProfitUsd };
    },
    // fromCurrency/toCurrency were added when the per-leg override-currency
    // lookup moved onto the shared `legOverrideCurrency` helper (rule 14,
    // FIX ROUND 1) — it now closes over the page's selected currencies
    // rather than only over the already-computed leg objects.
    [customRates, rateOverridden, effectiveRates, fromCurrency, toCurrency],
  );

  // Effective result (base calc + any custom rate overrides)
  const effectiveResult = calcResult ? applyCustomRates(calcResult) : null;

  // The leg that disburses toCurrency — for a direct exchange this is the
  // sole leg; for cross-currency (via USD) it's always leg2 (USD→toCurrency
  // structurally, since isCrossCurrency requires both sides ≠ USD). Reused
  // by the lot-preview effect below AND the profit-display overrides in the
  // render (Q7/Q8/Q10) — never invent a second way to find "the leg that
  // sells toCurrency".
  const consumingLeg = effectiveResult
    ? effectiveResult.legs[effectiveResult.legs.length - 1]
    : null;

  // Q8 — a buy leg (acquire, from-side exotic) books ZERO profit until sold;
  // a consume leg (to-side exotic) books the FIFO-realized profit from the
  // preview below, replacing the local spread estimate entirely. Neither
  // override applies to a USD/LBP leg — byte-identical to the pre-lot
  // behavior for those (Q1).
  //
  // LIRA-185 lead 3: the acquire-leg deferral applies only when the server
  // will actually open a lot. A cross with no USD anchor (preview reports
  // NO_RATE_ANCHOR — the same `crossPairHasUsdAnchor` decision the write
  // path makes) skips lot tracking for the WHOLE trade and keeps leg 1's
  // spread profit, so zeroing it here showed +$0 for a trade booked at +$100.
  const acquireLegDeferred =
    fromIsLotTracked &&
    !(
      lotPreview &&
      !lotPreview.lotTracked &&
      lotPreview.reason === "NO_RATE_ANCHOR"
    );
  const displayLegProfits = useMemo<number[]>(() => {
    if (!effectiveResult) return [];
    const lastIdx = effectiveResult.legs.length - 1;
    return effectiveResult.legs.map((leg, i) => {
      if (i === 0 && acquireLegDeferred) return 0;
      if (i === lastIdx && toIsLotTracked) {
        return lotPreview?.lotTracked
          ? lotPreview.realizedProfitUsd
          : leg.profitUsd;
      }
      return leg.profitUsd;
    });
  }, [effectiveResult, acquireLegDeferred, toIsLotTracked, lotPreview]);

  const displayTotalProfitUsd = useMemo(
    () => displayLegProfits.reduce((sum, p) => sum + p, 0),
    [displayLegProfits],
  );

  /**
   * Dual-currency view of what the customer receives.
   * Surfaces the output amount in BOTH USD and LBP simultaneously, mirroring
   * the POS Checkout Modal's dual-currency display — regardless of the exchange
   * direction. Both values are derived from the same effective (possibly custom)
   * rates already used by the calculation; no new conversion math is invented.
   */
  const outputDual = useMemo<{ usd: number; lbp: number } | null>(() => {
    if (!effectiveResult) return null;

    const total = effectiveResult.totalAmountOut;

    // USD-equivalent of the output, taken from the transaction's internal USD pivot.
    let usd: number;
    if (toCurrency === "USD") {
      usd = total; // output already in USD
    } else if (fromCurrency === "USD") {
      usd = effectiveResult.legs[0]?.amountIn ?? 0; // USD the customer gave
    } else {
      // Cross-currency (X → USD → Y): leg2 receives the USD pivot as its input.
      usd =
        effectiveResult.legs[1]?.amountIn ??
        effectiveResult.legs[0]?.amountOut ??
        0;
    }

    // LBP-equivalent of the output.
    let lbp: number;
    if (toCurrency === "LBP") {
      lbp = total; // output already in LBP — exact, no re-conversion
    } else {
      const lbpRate = effectiveRates.find((r) => r.to_code === "LBP");
      // Customer receives currency → shop sells USD (TAKE_USD), same direction
      // as the final leg of the calculation.
      lbp = lbpRate ? convertFromUSD(usd, lbpRate, TAKE_USD).amountOut : 0;
    }

    return { usd, lbp };
  }, [effectiveResult, fromCurrency, toCurrency, effectiveRates]);

  // The exchange's OWN USD↔LBP rate seeds the payout sheet (owner decision
  // 2026-07-30): the LBP leg's effective (possibly operator-overridden) rate
  // when the exchange touches LBP — leg rates for LBP-like currencies are
  // always LBP-per-USD (currencyConverter, is_stronger = +1) — otherwise the
  // rate table's LBP buy side (paying out LBP in lieu of USD converts in the
  // same direction as a USD→LBP exchange). The operator can still edit the
  // sheet's header rate; the edit is captured via onExchangeRateChange.
  const payoutSeedRate = useMemo<number | undefined>(() => {
    const lbpLeg = effectiveResult?.legs.find(
      (l) => l.fromCurrency === "LBP" || l.toCurrency === "LBP",
    );
    if (lbpLeg) return lbpLeg.rate;
    const lbpRate = effectiveRates.find((r) => r.to_code === "LBP");
    return lbpRate?.buy_rate;
  }, [effectiveResult, effectiveRates]);

  // LIRA-369 (owner 2026-11-01): EVERY walk-in exchange confirms through the
  // payment window, whatever the currencies. Only partner mode (no walk-in
  // customer) keeps the direct one-click submit.
  // LIRA-380 (owner 2026-11-11): with a customer session open, the exchange
  // is a basket line — Confirm adds it and nothing is booked until the
  // session's checkout. No payment window: the basket's one payment pays it,
  // so the window's exchange-only controls (Discount, account, keep change,
  // round-up, added change) never show. For Partner is already hidden in a
  // session (useForPartnerOffInSession).
  const inBasket = !!activeSession && !forPartner;
  const canSplitPayout = !forPartner && !inBasket;
  // A payout in a currency other than USD/LBP ("native"): Cash in that
  // currency + Customer account only, no keep / round-up / added change and
  // no USD↔LBP tender rate (the schema refuses them there).
  const payoutIsNative = !!toCurrency && !isUsdOrLbp(toCurrency);
  const toCurrencySymbol = toCurrency ? getCurrencySymbol(toCurrency) : "";
  const fromCurrencySymbol = fromCurrency
    ? getCurrencySymbol(fromCurrency)
    : "";
  // Shop pays: cash (today's method) plus the client's account, in both
  // modes. Memoised so the sheet sees a stable identity (rule 25).
  const payoutPaymentMethods = useMemo(() => {
    const cash = allPaymentMethods.find((m) => m.code === "CASH");
    const account = allPaymentMethods.find(
      (m) => m.code === "CUSTOMER_ACCOUNT",
    );
    return [
      cash ?? { code: "CASH", label: tc("payment.CASH") },
      {
        code: "CUSTOMER_ACCOUNT",
        label: account?.label ?? tc("payment.CUSTOMER_ACCOUNT"),
      },
    ];
  }, [allPaymentMethods, tc]);
  const nativeSheetCurrencies = useMemo(
    () => [{ code: toCurrency, symbol: toCurrencySymbol }],
    [toCurrency, toCurrencySymbol],
  );
  const nativeCustomerCurrencies = useMemo(
    () => [{ code: fromCurrency, symbol: fromCurrencySymbol }],
    [fromCurrency, fromCurrencySymbol],
  );

  // LIRA-369 (R5) — seed each typed account rate at the exchange's own USD
  // value per unit (ONE helper), against the amounts the page actually
  // sends, and reseed whenever the calculation changes. Primitive deps only.
  const sentAmountOut = parseFloat(amountOut);
  const payoutAccountRateSeed =
    effectiveResult && toCurrency && !isUsdOrLbp(toCurrency)
      ? exchangeUnitUsd(effectiveResult, toCurrency, {
          amountIn,
          amountOut: sentAmountOut,
        })
      : null;
  const customerAccountRateSeed =
    effectiveResult && fromCurrency && !isUsdOrLbp(fromCurrency)
      ? exchangeUnitUsd(effectiveResult, fromCurrency, {
          amountIn,
          amountOut: sentAmountOut,
        })
      : null;
  useEffect(() => {
    setPayoutAccountRate(payoutAccountRateSeed ?? 0);
  }, [payoutAccountRateSeed]);
  useEffect(() => {
    setCustomerAccountRate(customerAccountRateSeed ?? 0);
  }, [customerAccountRateSeed]);

  // LIRA-321 — "Customer pays — <fromCurrency>" on the payout sheet (only
  // reached when canSplitPayout, so never in For-Partner mode). One CASH
  // line at amountIn, locked to fromCurrency; drawer methods plus the
  // client's account (never a gift card — the server refuses non-drawer
  // legs). Memoised so the section sees stable identities (rule 25).
  const customerSeedLines = useMemo(
    () => [{ method: "CASH", currencyCode: fromCurrency, amount: amountIn }],
    [fromCurrency, amountIn],
  );
  // LIRA-336 — the customer may add change only when BOTH sides are USD/LBP
  // (core refuses it otherwise), never for a partner (canSplitPayout already
  // excludes that) and never inside a customer session (FR-010).
  const customerCanAddChange =
    isUsdOrLbp(fromCurrency) && isUsdOrLbp(toCurrency) && !activeSession;
  const customerPaymentMethods = useMemo(() => {
    const drawer = allPaymentMethods
      .filter(
        (m) =>
          m.affects_drawer === 1 &&
          m.code !== "GIFT_CARD" &&
          m.code !== "CUSTOMER_ACCOUNT",
      )
      .map((m) => ({ code: m.code, label: m.label }));
    const account = allPaymentMethods.find(
      (m) => m.code === "CUSTOMER_ACCOUNT",
    );
    return [
      ...(drawer.length > 0
        ? drawer
        : [{ code: "CASH", label: tc("payment.CASH") }]),
      // LIRA-369 (owner 2026-11-01): the account is offered for EVERY
      // currency; a non-USD/LBP line is charged in USD at the typed rate.
      {
        code: "CUSTOMER_ACCOUNT",
        label: account?.label ?? tc("payment.CUSTOMER_ACCOUNT"),
      },
    ];
  }, [allPaymentMethods, tc]);
  // The discount cap is per currency (USD/LBP only — the same SHORTFALL_MAX
  // the server checks with isWithinShortfallMax).
  // LIRA-412: offered only while the shop's "Allow discount" switch is on
  // (no cap = no Discount field on the Customer pays side).
  // LIRA-412 T037 — the payout line's cap, in the payout currency (USD/LBP
  // payouts only; a native payout has no rounding fields at all).
  const payoutAdjustCap: Money | undefined =
    toCurrency === "USD" || toCurrency === "LBP"
      ? { amount: SHORTFALL_MAX[toCurrency], currency: toCurrency }
      : undefined;
  const customerMaxForgive =
    allowDiscount && (fromCurrency === "USD" || fromCurrency === "LBP")
      ? SHORTFALL_MAX[fromCurrency]
      : undefined;
  // LIRA-321 (owner decision 2026-10-14): ONE pair of client handlers shared
  // by the page's client field and the client row inside the payment
  // window, so both read and write the same clientId / name / phone.
  const handleClientNameChange = (v: string) => {
    setClientName(v);
    setClientId(null);
    setClientPhone("");
  };
  const handleClientSelect = (c: {
    id: number;
    phone_number?: string | null;
  }) => {
    setClientId(c.id);
    setClientPhone(c.phone_number || "");
  };
  // Confirm stays off while the customer's side does not add up, adds up to
  // more than owed, or puts money on an account with no client picked. The
  // server check stays authoritative.
  const customerConfirmBlocked =
    customerState !== null &&
    (customerState.overpaid ||
      customerState.needsClient ||
      !customerState.balanced);
  // LIRA-369 — the ONE answer (used by Confirm AND the payload) to "does this
  // side carry an account line that needs a typed USD rate": a
  // CUSTOMER_ACCOUNT line, on the lines that are actually sent, in a
  // currency other than USD/LBP. The server requires the rate exactly then
  // and refuses it otherwise.
  const payoutHasAccount = hasAccountLine(payoutLines);
  const payoutNeedsAccountRate = payoutIsNative && payoutHasAccount;
  const customerNeedsAccountRate =
    !!fromCurrency &&
    !isUsdOrLbp(fromCurrency) &&
    hasAccountLine(customerLines.filter((l) => l.amount > 0));
  // Confirm also stays off while a payout account line has no client (same
  // rule as the customer side) or a needed rate is not above 0.
  const payoutConfirmBlocked =
    (payoutHasAccount && clientId === null) ||
    (payoutNeedsAccountRate && !(payoutAccountRate > 0)) ||
    (customerNeedsAccountRate && !(customerAccountRate > 0));
  // Q10 — a lot-tracked sell whose FIFO preview realizes a loss is never a
  // hard block, but the operator confirms it first (direct and window path).
  const lossNeedsConfirm =
    toIsLotTracked &&
    !!lotPreview?.lotTracked &&
    lotPreview.realizedProfitUsd < 0;

  // Sync amountOut with effectiveResult
  useEffect(() => {
    if (effectiveResult) {
      const decimals = getDecimals(toCurrency);
      setAmountOut(effectiveResult.totalAmountOut.toFixed(decimals));
    }
  }, [effectiveResult, toCurrency, getDecimals]);

  // Recalculate whenever inputs change (base calculation from DB rates)
  const recalculate = useCallback(() => {
    const val = amountIn;
    if (!fromCurrency || !toCurrency || fromCurrency === toCurrency) {
      setCalcResult(null);
      setCalcError(null);
      setAmountOut("");
      return;
    }
    if (!effectiveRates.length) return;

    try {
      if (!isNaN(val) && val > 0) {
        const result = calculateExchange(
          fromCurrency,
          toCurrency,
          val,
          effectiveRates,
        );
        setCalcResult(result);
        setCalcError(null);
        const decimals = getDecimals(toCurrency);
        setAmountOut(result.totalAmountOut.toFixed(decimals));

        // Sanity check: profit should not exceed 10% of input USD equivalent.
        // EXCHANGE_LOT_SETTLEMENT.md Q10 — for a GENUINELY lot-tracked sell
        // (server confirms it consumed cost-basis lots) this spread-based
        // totalProfitUsd is no longer authoritative (realized profit comes
        // from the FIFO preview instead, which CAN legitimately exceed 10%
        // either way on a real rate move); the loss-confirm dialog on submit
        // replaces this guard for that case rather than stacking on top of
        // it. USD/LBP stays byte-identical.
        //
        // Gating bug fix (adversarial review, FIX 2 item 3): whether the
        // bypass applies can NOT be decided here, synchronously, off
        // `isLotTrackedCurrency(toCurrency)` alone — a lot-tracked
        // toCurrency with no USD rate anchor (NO_RATE_ANCHOR) keeps the OLD
        // spread-based profit model server-side, for which this guard is
        // exactly as meaningful as it always was. That decision needs the
        // (debounced, async) lot-preview result, so it now lives in its own
        // effect below that reacts to `lotPreview`/`lotPreviewLoading`
        // settling — this branch only ever handles the plain, never-lot-
        // tracked case (byte-identical to before).
        if (!isLotTrackedCurrency(toCurrency)) {
          const inputUsd =
            fromCurrency === "USD"
              ? val
              : (result.legs[0]?.amountOut ?? val / 89500);
          const profitPct =
            inputUsd > 0 ? (result.totalProfitUsd / inputUsd) * 100 : 0;
          if (profitPct > 10) {
            setProfitWarning(
              t("calc.highProfit", {
                profit: result.totalProfitUsd.toFixed(2),
                pct: profitPct.toFixed(1),
              }),
            );
          } else {
            setProfitWarning(null);
          }
        }
      } else {
        setCalcResult(null);
        setCalcError(null);
        setAmountOut("");
        setProfitWarning(null);
      }
    } catch (err) {
      setCalcError(err instanceof Error ? err.message : t("calc.error"));
      setCalcResult(null);
      setAmountOut("");
      setProfitWarning(null);
    }
  }, [amountIn, fromCurrency, toCurrency, effectiveRates, getDecimals, t]);

  useEffect(() => {
    recalculate();
  }, [recalculate]);

  // EXCHANGE_LOT_SETTLEMENT.md Q10 gating-bug fix (adversarial review, FIX 2
  // item 3) — the >10% sanity-guard bypass for a lot-tracked toCurrency,
  // moved out of recalculate() into its own effect. recalculate() runs
  // SYNCHRONOUSLY on amountIn/fromCurrency/toCurrency/rate changes and
  // computes calcResult/effectiveResult BEFORE the debounced lot-preview
  // effect (400ms) has resolved a fresh `lotPreview` for the new inputs —
  // so `lotPreview` at that moment may be stale (from the previous input)
  // or null. This effect instead reacts to `effectiveResult` (the base calc
  // + any custom-rate overrides) and `lotPreview`/`lotPreviewLoading`
  // settling, so it always judges the CURRENT inputs' actual preview
  // outcome, never a stale one.
  //
  // - Not lot-tracked: nothing to do — recalculate() above already applies
  //   the guard for this case, unaffected by any of this.
  // - Lot-tracked, preview still in flight / not yet resolved: suppress the
  //   warning (as before) rather than flashing something that immediately
  //   changes once the preview settles.
  // - Lot-tracked, preview genuinely tracked (server confirms it consumed
  //   cost-basis lots): suppress permanently — FIFO-realized profit can
  //   legitimately exceed 10% either way on a real rate move; the
  //   loss-confirm dialog is the guard for this case.
  // - Lot-tracked, preview resolved `lotTracked: false` (NO_RATE_ANCHOR —
  //   the only way this case reaches here, since `toIsLotTracked` is
  //   already true by definition): the server falls back to the plain
  //   spread-based profit model, so apply the SAME 10% check non-lot-tracked
  //   currencies get, off `effectiveResult.totalProfitUsd` — the total the
  //   server will actually keep.
  useEffect(() => {
    if (!toIsLotTracked) return;
    if (!effectiveResult) {
      setProfitWarning(null);
      return;
    }
    if (lotPreviewLoading || lotPreview === null) {
      setProfitWarning(null);
      return;
    }
    if (lotPreview.lotTracked) {
      setProfitWarning(null);
      return;
    }
    const val = amountIn;
    const inputUsd =
      fromCurrency === "USD"
        ? val
        : (effectiveResult.legs[0]?.amountOut ?? val / 89500);
    const profitPct =
      inputUsd > 0 ? (effectiveResult.totalProfitUsd / inputUsd) * 100 : 0;
    if (profitPct > 10) {
      setProfitWarning(
        t("calc.highProfit", {
          profit: effectiveResult.totalProfitUsd.toFixed(2),
          pct: profitPct.toFixed(1),
        }),
      );
    } else {
      setProfitWarning(null);
    }
  }, [
    toIsLotTracked,
    effectiveResult,
    lotPreview,
    lotPreviewLoading,
    amountIn,
    fromCurrency,
    t,
  ]);

  // EXCHANGE_LOT_SETTLEMENT.md Q10 — debounced FIFO realized-profit preview
  // for a lot-tracked toCurrency. `unitProceedsUsd` is the executed USD
  // notional per unit disbursed: direct USD→X reuses amountIn/amountOut off
  // the sole leg; cross-currency (via USD) reuses the SAME ratio off the
  // final leg (always USD→toCurrency structurally — see consumingLeg above),
  // never new math. `lotPreviewLoading` flips true synchronously (before the
  // debounce fires) so a rushed submit click can be gated on it below.
  useEffect(() => {
    // FIX 3 (adversarial review) — reset at the start of every attempt,
    // including an early bail-out below, so a stale error from a previous
    // (now-inapplicable) input never lingers.
    setLotPreviewError(false);

    // FIX 4 (adversarial review) — the guard below still checks the raw,
    // unrounded leg amount; the `qty` SENT to the preview call AND the
    // per-unit price are both computed from the same rounded value
    // `handleProcess` sends as `amountOut` (see below, LIRA-185 lead 4).
    const rawQty = consumingLeg?.amountOut;
    const usdIn = consumingLeg?.amountIn;

    if (!toCurrency || !toIsLotTracked || !rawQty || rawQty <= 0 || !usdIn) {
      setLotPreview(null);
      setLotPreviewLoading(false);
      return;
    }
    // FIX 4 — mirrors handleProcess's `out = parseFloat(amountOut)` exactly:
    // consumingLeg.amountOut === effectiveResult.totalAmountOut === the raw
    // value `amountOut` (string state) was rounded from, so this is the
    // SAME number submit will actually send as amountOut/qty — never the
    // raw unrounded leg amount, which the server never sees.
    const previewQty = parseFloat(amountOut);

    // LIRA-185 lead 4: the price per unit is divided by the SAME rounded
    // quantity, because the server prices the consume as amountIn /
    // amountOut with the submitted (rounded) amountOut. Dividing by the raw
    // leg amount previewed $33.33 for a sale the books stamp at $33.34.
    const unitProceedsUsd = usdIn / previewQty;
    if (
      !(previewQty > 0) ||
      !Number.isFinite(unitProceedsUsd) ||
      unitProceedsUsd <= 0
    ) {
      setLotPreview(null);
      setLotPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setLotPreviewLoading(true);
    const timer = setTimeout(() => {
      api.exchangeLots
        .preview({
          currencyCode: toCurrency,
          qty: previewQty,
          unitProceedsUsd,
          fromCurrency,
        })
        .then((preview) => {
          if (!cancelled) setLotPreview(preview);
        })
        .catch((err) => {
          if (!cancelled) {
            logger.error("Failed to preview exchange lot settlement", err);
            setLotPreview(null);
            setLotPreviewError(true);
          }
        })
        .finally(() => {
          if (!cancelled) setLotPreviewLoading(false);
        });
    }, 400);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    toCurrency,
    toIsLotTracked,
    consumingLeg?.amountOut,
    consumingLeg?.amountIn,
    amountOut,
    fromCurrency,
  ]);

  // Handler: user edits a leg rate
  const handleRateChange = (legIndex: number, value: string) => {
    setCustomRates((prev) => ({ ...prev, [legIndex]: value }));
    setRateOverridden((prev) => ({ ...prev, [legIndex]: value !== "" }));
  };

  // Reset a leg rate back to DB default
  const resetRate = (legIndex: number) => {
    setCustomRates((prev) => {
      const n = { ...prev };
      delete n[legIndex];
      return n;
    });
    setRateOverridden((prev) => ({ ...prev, [legIndex]: false }));
  };

  const loadHistory = async () => {
    try {
      const history = await api.getExchangeHistory();
      setTransactions(history);
    } catch (error) {
      logger.error("Failed to load history:", error);
    } finally {
      // Q16 — keep the open-positions panel in sync with newly created or
      // settled lots whenever history reloads (no second polling loop).
      setPositionsRefreshKey((k) => k + 1);
    }
  };

  const handleSwap = () => {
    const prev = fromCurrency;
    setFromCurrency(toCurrency);
    setToCurrency(prev);
    setAmountIn(parseFloat(amountOut) || 0);
    // LIRA-213 #20 FIX ROUND — reset in the SAME batch as the currency
    // swap, not just via the [fromCurrency, toCurrency] effect below. That
    // effect's reset lands a render later; on the render that lands FIRST,
    // the override-recalc effect (deps include fromCurrency/toCurrency)
    // would otherwise still see the stale lastEditedSide === "out" /
    // lastTypedTarget from before the swap and overwrite the amountIn set
    // above using the NEW (post-swap) currencies against the OLD typed
    // target — a mismatched-currency recalculation. Setting these here,
    // batched with the rest, means every effect this commit already sees
    // lastEditedSide === "in".
    setLastEditedSide("in");
    setLastTypedTarget(null);
  };

  // LIRA-213 #20 FIX ROUND 2 (selector-change-race) — same reasoning as
  // handleSwap just above: a currency picked from either CurrencySelector
  // must reset the reverse-mode driver in the SAME batch as the currency
  // change, not rely on the separate `[fromCurrency, toCurrency]` reset
  // effect a render later. Passive effects for a single commit all run
  // with the closure captured at render time — the reset effect below
  // firing first does NOT make the override re-derive effect (which also
  // depends on fromCurrency/toCurrency) see the new lastEditedSide/
  // lastTypedTarget, because that effect's closure was already created
  // before the reset effect's setState calls are processed. Concretely:
  // typing an LBP target, then changing "To" from LBP to EUR via the
  // selector, let the override re-derive effect run with the STALE
  // lastEditedSide === "out" and the OLD (LBP-denominated) lastTypedTarget
  // against the NEW EUR rates — reinterpreting an LBP figure as EUR and
  // overwriting `amountIn` with garbage. Resetting here, batched with the
  // currency change itself, means every effect in the commit that follows
  // already observes lastEditedSide === "in".
  const handleFromCurrencySelect = (code: string) => {
    setFromCurrency(code);
    setLastEditedSide("in");
    setLastTypedTarget(null);
  };

  const handleToCurrencySelect = (code: string) => {
    setToCurrency(code);
    setLastEditedSide("in");
    setLastTypedTarget(null);
  };

  const handleProcess = async (lines?: PaymentLine[]) => {
    const inp = amountIn;
    const out = parseFloat(amountOut);

    if (!inp || !out || !effectiveResult) {
      alert(t("errors.validAmount"));
      return;
    }
    if (forPartner && !selectedPartnerId) {
      alert(t("errors.selectPartner"));
      return;
    }

    // LIRA-321 — the customer's lines ride only with the payout sheet (the
    // `lines` path), never in For-Partner mode. Zero lines are dropped and
    // each line is mapped to the schema's own keys (no UI ids).
    const onSheet = lines !== undefined && !forPartner;
    const customerPayments = onSheet
      ? customerLines
          .filter((l) => l.amount > 0)
          .map((l) => ({
            method: l.method,
            currencyCode: l.currencyCode,
            amount: l.amount,
            // LIRA-400 — the payment-method fee typed on a wallet line.
            ...((l.fee ?? 0) > 0 ? { feeAmount: l.fee } : {}),
          }))
      : [];
    const customerWaived = onSheet ? (customerState?.forgiven ?? 0) : 0;

    try {
      const leg1 = effectiveResult.legs[0];
      const leg2 = effectiveResult.legs[1];

      setIsSubmitting(true);
      setIsSubmittingPartner(forPartner);
      // ONE payload (rule 22) — the mode decides only where it goes.
      const payload: ExchangeSubmitPayload = {
        fromCurrency,
        toCurrency,
        amountIn: inp,
        amountOut: out,
        // Leg data for backend (new schema) — uses effective (possibly custom) rates
        leg1Rate: leg1.rate,
        leg1MarketRate: leg1.marketRate,
        leg1ProfitUsd: leg1.profitUsd,
        leg2Rate: leg2?.rate,
        leg2MarketRate: leg2?.marketRate,
        leg2ProfitUsd: leg2?.profitUsd,
        // LIRA-329 (informational, kept on the transaction's details):
        // whether each leg used the cashier's own rate.
        leg1RateOverridden:
          appliedCustomRate(rateOverridden, customRates, 0) !== null,
        ...(leg2
          ? {
              leg2RateOverridden:
                appliedCustomRate(rateOverridden, customRates, 1) !== null,
            }
          : {}),
        viaCurrency: effectiveResult.viaCurrency ?? undefined,
        totalProfitUsd: effectiveResult.totalProfitUsd,
        clientName: clientName || undefined,
        // Stored English note: data, never translated (OD-2, research R9).
        note: `Exchange ${fromCurrency} → ${toCurrency}${effectiveResult.viaCurrency ? ` via ${effectiveResult.viaCurrency}` : ""}`, // i18n-exempt: stored note
        // LIRA-366: the cashier's own note (the label above stays as is).
        ...(typedNote.trim() ? { typedNote } : {}),
        fromCurrencyName: CURRENCY_NAMES[fromCurrency] ?? fromCurrency,
        toCurrencyName: CURRENCY_NAMES[toCurrency] ?? toCurrency,
        transaction_time: transactionTime,
        ...(forPartner && selectedPartnerId
          ? { partnerId: selectedPartnerId, partnerMode: "FOR" as const }
          : {}),
        // LIRA-321 (rule 11): the picked client travels on every walk-in
        // exchange; a CUSTOMER_ACCOUNT line is booked to it.
        ...(!forPartner && clientId ? { clientId } : {}),
        // LIRA-329: the picked client's phone rides with the client (picking
        // fills it; typing a name by hand clears it).
        ...(!forPartner && clientId && clientPhone.trim()
          ? { clientPhone: clientPhone.trim() }
          : {}),
        ...(customerPayments.length > 0 ? { customerPayments } : {}),
        ...(customerWaived > 0
          ? { customer_waived_amount: customerWaived }
          : {}),
        // LIRA-369 — the typed USD rate for an account line in a currency
        // other than USD/LBP, only when that side carries one (the server
        // refuses the key otherwise).
        ...(onSheet && customerNeedsAccountRate
          ? { customer_account_usd_rate: customerAccountRate }
          : {}),
        // Split payout: the sheet's lines (IN legs) + the rate it actually
        // converted at — the repository reconciles hard-reject against
        // amountOut and debits each leg per-currency (a Customer account leg
        // credits the client instead). A native (non-USD/LBP) payout sends
        // its legs and, with an account leg, its typed USD rate only.
        ...(lines && lines.length > 0 && payoutIsNative
          ? {
              payments: toCamelLegs(lines),
              ...(hasAccountLine(lines)
                ? { payout_account_usd_rate: payoutAccountRate }
                : {}),
            }
          : {}),
        ...(lines && lines.length > 0 && !payoutIsNative
          ? {
              payments: toCamelLegs(lines),
              tender_exchange_rate: payoutTenderRate ?? payoutSeedRate,
              // Kept leftover (D9), the LIRA-334 round-up and the LIRA-412
              // "− Discount | + Extra" line ride with the payout legs only —
              // the server refuses them without. ONE mapping: no line → the
              // plain rounding, unmarked; a line → one net figure against
              // what is owed, with `payout_adjustment: true`.
              ...payoutRoundingFields({
                currency: toCurrency,
                discount: payoutDiscount,
                extra: payoutExtra,
                roundUp: payoutRoundUp,
                kept: payoutKept,
              }),
              // LIRA-336: so does the change the customer added (only on an
              // eligible sheet, and only with the customer's lines).
              ...(customerCanAddChange &&
              customerPayments.length > 0 &&
              payoutAddedChange &&
              (payoutAddedChange.usd > 0 || payoutAddedChange.lbp > 0)
                ? {
                    added_change_usd: payoutAddedChange.usd,
                    added_change_lbp: payoutAddedChange.lbp,
                  }
                : {}),
            }
          : {}),
      };

      // Clears the form after a save (walk-in) or a basket add (session).
      const resetForm = () => {
        setAmountIn(0);
        setAmountOut("");
        setLastEditedSide("in");
        setLastTypedTarget(null);
        setClientName("");
        setClientId(null);
        setClientPhone("");
        setCustomerLines([]);
        setCustomerState(null);
        setCalcResult(null);
        setLotPreview(null);
        setTransactionTime(undefined);
        setTypedNote("");
        setShowPayoutSheet(false);
        setPayoutLines([]);
        setPayoutKept(null);
        setPayoutRoundUp(null);
        setPayoutDiscount(0);
        setPayoutExtra(0);
        setPayoutAddedChange(null);
        setPayoutTenderRate(undefined);
        setLossConfirmLines(undefined);
      };

      // LIRA-380: in a customer session the exchange waits in the basket —
      // nothing is booked, no drawer moves, no lot is consumed until the
      // session's checkout books it with the basket's one payment. The old
      // book-now-then-link path (lira-094) is gone. A refused line keeps
      // the form as it is (addToCart has told the cashier why).
      if (inBasket) {
        const added = await addToCart(exchangeBasketLine(payload));
        if (added) {
          appEvents.emit(
            "notification:show",
            t("toast.addedToBasket"),
            "success",
          );
          resetForm();
        }
        return;
      }

      const result = await api.addExchangeTransaction(
        payload,
        idempotencyKey ? { idempotencyKey } : {},
      );

      if (result.success) {
        resetIdempotencyKey();
        appEvents.emit("notification:show", t("toast.processed"), "success");
        resetForm();
        loadHistory();
      } else {
        alert(t("errors.withReason", { error: result.error }));
      }
    } catch (error) {
      logger.error("Operation failed", { error });
      // LIRA-247: a thrown ApiError (e.g. a web 403 role refusal) used to be
      // discarded here in favor of this hardcoded string.
      alert(getApiErrorMessage(error, t("errors.failed")));
    } finally {
      setIsSubmitting(false);
      setIsSubmittingPartner(false);
    }
  };

  const isCrossCurrency =
    fromCurrency &&
    toCurrency &&
    fromCurrency !== "USD" &&
    toCurrency !== "USD";

  // "Customer Gets" hierarchy: the box matching the SELECTED target currency
  // is the actual payout; the other is only its conversion (prefixed "≈",
  // dimmed). For an exotic target (EUR etc.) neither USD nor LBP is the
  // payout — both render as dimmed equivalents (the label already says
  // "(X equivalent)") — and a THIRD box (below) renders the actual exotic
  // quantity prominently (FIX 6, owner-reported 2026-08-23): without it the
  // till operator had no way to see how many EUR (etc.) to hand the
  // customer, only its USD/LBP value-equivalents.
  const usdIsPayout = toCurrency === "USD";
  const lbpIsPayout = toCurrency === "LBP";
  const exoticIsPayout = !!toCurrency && !usdIsPayout && !lbpIsPayout;

  // LIRA-213 #20 — rates with any active per-leg override substituted in,
  // fed to the reverse helper below. Building this array is data plumbing
  // only (rule 14): the actual rate math stays entirely inside
  // @liratek/core (computeRate / convertToUSD / convertFromUSD, via
  // calculateAmountInForTarget). This mirrors, for the reverse direction,
  // the exact same leg→currency mapping applyCustomRates already uses for
  // the forward direction above: leg 0 is the direct pair's non-USD
  // currency (or the cross pair's fromCurrency), leg 1 is the cross pair's
  // toCurrency.
  const overrideAdjustedRates = useMemo<CurrencyRate[]>(() => {
    const hasOverride = Object.keys(rateOverridden).some(
      (k) => rateOverridden[Number(k)],
    );
    if (!hasOverride || !fromCurrency || !toCurrency) return effectiveRates;

    const isCross = !!isCrossCurrency;
    const legIndices = isCross ? [0, 1] : [0];
    const legCurrency: { [i: number]: string } = {};
    for (const i of legIndices) {
      legCurrency[i] = legOverrideCurrency(
        i,
        isCross,
        fromCurrency,
        toCurrency,
      );
    }

    return effectiveRates.map((r) => {
      const legIdx = Object.entries(legCurrency).find(
        ([, code]) => code === r.to_code,
      )?.[0];
      if (legIdx === undefined || !rateOverridden[Number(legIdx)]) return r;
      const customRate = parseFloat(customRates[Number(legIdx)] ?? "");
      if (isNaN(customRate) || customRate <= 0) return r;
      return { ...r, buy_rate: customRate, sell_rate: customRate };
    });
  }, [
    effectiveRates,
    rateOverridden,
    customRates,
    isCrossCurrency,
    fromCurrency,
    toCurrency,
  ]);

  // Typing directly into the "Customer Gets" box for the SELECTED target
  // currency (owner answer, LIRA-213 #20, Part A only): compute the exact
  // amount the customer must hand over via the one core reverse helper, and
  // write it into `amountIn` — the page's single source of truth. The
  // existing forward pipeline (recalculate() + applyCustomRates(), both
  // unchanged) then derives every downstream value — amountOut, legs,
  // profit, the payout sheet, the lot preview, the submit payload — exactly
  // as it already does for a forward-typed amount. Rule 22: ONE payload is
  // ever built; this only changes what value feeds `amountIn` before that
  // single pipeline runs. No rounding (owner answer): the exact float goes
  // into `amountIn`, with no leftover to book into profit.
  const handleTargetAmountChange = useCallback(
    (typed: number) => {
      if (!fromCurrency || !toCurrency || fromCurrency === toCurrency) return;
      setLastEditedSide("out");
      if (!typed || typed <= 0) {
        setLastTypedTarget(null);
        setAmountIn(0);
        return;
      }
      setLastTypedTarget(typed);
      try {
        const nextAmountIn = calculateAmountInForTarget(
          fromCurrency,
          toCurrency,
          typed,
          overrideAdjustedRates,
        );
        setAmountIn(nextAmountIn);
        setCalcError(null);
      } catch (err) {
        logger.error("Reverse exchange calculation failed", err);
        setCalcError(err instanceof Error ? err.message : t("calc.error"));
      }
    },
    [fromCurrency, toCurrency, overrideAdjustedRates, t],
  );

  // Typing into "You Receive" is forward mode — it always wins over
  // whatever the target box was last driving (rule 25 family: no stale
  // driver silently persists past an explicit new input on the other side).
  const handleAmountInChange = useCallback((value: number) => {
    setLastEditedSide("in");
    setLastTypedTarget(null);
    setAmountIn(value);
  }, []);

  // LIRA-213 #20 FIX ROUND 1 (override-after-target-drift) — `amountIn` is
  // the single source of truth, so editing a leg's rate override AFTER
  // typing a target does nothing to `amountIn` on its own: `recalculate()`
  // only reacts to amountIn/fromCurrency/toCurrency/effectiveRates, and the
  // override is applied ON TOP of that by `applyCustomRates` — so without
  // this effect, "Customer Gets" would silently drift off the cashier's
  // typed target the instant they adjust a rate while a reverse-typed
  // target is still active (e.g. 50 EUR → 49.6 EUR, LIRA-213 #20 fix-round
  // finding). Re-run the SAME reverse helper against the ORIGINAL typed
  // target whenever the override-adjusted rates change, for as long as the
  // target box (not "You Receive") is still the one driving —
  // `handleAmountInChange` flips `lastEditedSide` back to "in" and this
  // effect stops firing until the cashier types a target again.
  useEffect(() => {
    if (lastEditedSide !== "out" || lastTypedTarget === null) return;
    if (!fromCurrency || !toCurrency || fromCurrency === toCurrency) return;
    try {
      const nextAmountIn = calculateAmountInForTarget(
        fromCurrency,
        toCurrency,
        lastTypedTarget,
        overrideAdjustedRates,
      );
      setAmountIn(nextAmountIn);
      setCalcError(null);
    } catch (err) {
      logger.error(
        "Reverse exchange recalculation on rate override failed",
        err,
      );
    }
  }, [
    overrideAdjustedRates,
    lastEditedSide,
    lastTypedTarget,
    fromCurrency,
    toCurrency,
  ]);

  return (
    <div className="h-full bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-6 pt-6 flex flex-col min-h-0 gap-6 overflow-hidden animate-in fade-in duration-500">
      <PageHeader
        title={t("page.title")}
        actions={
          <>
            {/* Your Rates — the shop's own configured buy/sell spreads and the
                profit they earn. Occasional reference, so it lives here rather
                than in the always-visible side column. */}
            <button
              data-testid="exchange-your-rates-button"
              onClick={() => setShowRatesModal(true)}
              title={t("rates.configuredAria")}
              className="px-4 py-2 rounded-lg font-medium text-sm transition-all flex items-center gap-2 bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 hover:text-white"
            >
              <Info size={16} />
              <span className="font-medium">{t("rates.yourRates")}</span>
            </button>
            <button
              onClick={() => setShowHistoryModal(true)}
              className="px-4 py-2 rounded-lg font-medium text-sm transition-all flex items-center gap-2 bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 hover:text-white"
            >
              <History size={16} />
              <span className="font-medium">{t("page.history")}</span>
            </button>
          </>
        }
      />

      <div className="flex-1 min-h-0 overflow-y-auto -me-6 pe-6 pb-6">
        <div className="w-full flex flex-col gap-6">
          <div className="w-full flex flex-col lg:flex-row lg:items-stretch gap-6">
            {/* ── Exchange Calculator ── */}
            <div className="w-full lg:flex-1 max-w-2xl lg:max-w-none mx-auto lg:mx-0 bg-slate-800 rounded-xl border border-slate-700/50 shadow-xl p-4 flex flex-col gap-4">
              {/* Currency Selectors */}
              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <span className="block text-xs font-medium text-slate-400 mb-1 uppercase">
                    {t("calc.from")}
                  </span>
                  <CurrencySelector
                    selected={fromCurrency}
                    onSelect={handleFromCurrencySelect}
                    options={currencyOptions}
                  />
                </div>

                <button
                  data-testid="exchange-swap-button"
                  onClick={handleSwap}
                  className="mt-5 p-2 rounded-full bg-slate-700 text-slate-400 hover:bg-violet-600 hover:text-white transition-all"
                >
                  <ArrowRightLeft size={16} />
                </button>

                <div className="flex-1">
                  <span className="block text-xs font-medium text-slate-400 mb-1 uppercase">
                    {t("calc.to")}
                  </span>
                  <CurrencySelector
                    selected={toCurrency}
                    onSelect={handleToCurrencySelect}
                    options={currencyOptions}
                  />
                </div>
              </div>

              {/* Error Banner */}
              {calcError && (
                <div className="flex items-center gap-2 text-sm text-red-400 bg-red-500/10 px-3 py-2 rounded border border-red-500/20">
                  <AlertCircle size={14} />
                  {calcError}
                </div>
              )}

              {/* Profit Sanity Warning */}
              {profitWarning && (
                <div className="flex items-center gap-2 text-sm text-amber-400 bg-amber-500/10 px-3 py-2 rounded border border-amber-500/20">
                  <AlertCircle size={14} className="shrink-0" />
                  {profitWarning}
                </div>
              )}

              {/* FIX 3 (adversarial review) — the FIFO preview call itself
              errored; distinct from "not yet started"/"not applicable"
              (both leave lotPreview at null too). Never blocks or disables
              submit — the server still computes profit authoritatively. */}
              {toIsLotTracked && lotPreviewError && (
                <div className="flex items-center gap-2 text-sm text-amber-400 bg-amber-500/10 px-3 py-2 rounded border border-amber-500/20">
                  <AlertCircle size={14} className="shrink-0" />
                  {t("calc.previewUnavailable")}
                </div>
              )}

              {/* Cross-Currency Leg Breakdown (2 legs, each with editable rate,
              one compact row per leg; total profit lives in the header) */}
              {isCrossCurrency && effectiveResult && (
                <div className="bg-slate-900/60 rounded-xl border border-amber-500/20 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-400 uppercase tracking-wide">
                      {t("calc.crossViaUsd")}
                    </span>
                    <span
                      data-testid="exchange-cross-total-profit"
                      className={`text-xs font-semibold whitespace-nowrap ${
                        displayTotalProfitUsd >= 0
                          ? "text-emerald-400"
                          : "text-red-400"
                      }`}
                    >
                      {/* Sign BEFORE the "$" (matches the direct panel's
                      lot-tracked "Realized profit" line) — `.toFixed(4)`
                      already prints its own "-" for a negative number, which
                      would otherwise land after the "$" as "$-0.6480". */}
                      {t("calc.total")}{" "}
                      <Ltr>
                        {displayTotalProfitUsd >= 0 ? "+" : "-"}$
                        {Math.abs(displayTotalProfitUsd).toFixed(4)}
                      </Ltr>
                    </span>
                  </div>
                  {effectiveResult.legs.map((leg, i) => {
                    const isAcquireLeg = i === 0 && acquireLegDeferred;
                    const isConsumeLeg =
                      i === effectiveResult.legs.length - 1 && toIsLotTracked;
                    const legProfit = displayLegProfits[i] ?? leg.profitUsd;
                    return (
                      <div
                        key={i}
                        className="flex items-center gap-2 text-xs bg-slate-800/50 rounded px-2 py-1.5"
                      >
                        <span className="w-4 h-4 rounded-full bg-slate-700 text-slate-400 text-[10px] font-bold flex items-center justify-center shrink-0">
                          {i + 1}
                        </span>
                        <span
                          className="font-mono text-slate-300 whitespace-nowrap"
                          dir="ltr"
                        >
                          {formatAmount(leg.amountIn, leg.fromCurrency)}
                          <span className="text-slate-500"> → </span>
                          {formatAmount(leg.amountOut, leg.toCurrency)}
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          data-testid={`exchange-cross-rate-input-${i + 1}`}
                          value={customRates[i] ?? leg.rate}
                          onChange={(e) =>
                            handleRateChange(i, normalizeDigits(e.target.value))
                          }
                          title={t("calc.rateTitle", {
                            unit: legRateUnit(
                              leg.fromCurrency,
                              leg.toCurrency,
                              effectiveRates,
                            ),
                          })}
                          className={`flex-1 min-w-[70px] bg-slate-700 border rounded px-2 py-1 text-xs font-mono text-white focus:outline-none transition-colors ${
                            rateOverridden[i]
                              ? "border-amber-500/60 bg-amber-500/10"
                              : "border-slate-600 focus:border-violet-500"
                          }`}
                        />
                        <span className="text-[10px] text-slate-500 shrink-0">
                          {legRateUnit(
                            leg.fromCurrency,
                            leg.toCurrency,
                            effectiveRates,
                          )}
                        </span>
                        {rateOverridden[i] && (
                          <button
                            onClick={() => resetRate(i)}
                            className="text-xs text-slate-500 hover:text-white transition-colors shrink-0"
                            title={t("calc.resetRate")}
                          >
                            ↺
                          </button>
                        )}
                        {isAcquireLeg ? (
                          // Deferred-profit annotation (owner-reported
                          // confusion: buying cheaper LOOKED like earning
                          // less). `leg.profitUsd` here is the RAW,
                          // non-zeroed leg-1 signed profit (displayLegProfits
                          // zeroes it only for the booked/submitted total —
                          // Q8, the server defers it to sale) — i.e. exactly
                          // what WOULD book if this lot were sold today.
                          // Display-only: never fed back into what's submitted.
                          <span
                            data-testid="exchange-cross-deferred-1"
                            className={`text-[10px] italic whitespace-nowrap shrink-0 ${
                              leg.profitUsd >= 0
                                ? "text-slate-500"
                                : "text-red-400"
                            }`}
                            title={t("calc.deferredTitle")}
                          >
                            <Ltr>
                              {leg.profitUsd >= 0 ? "+" : "-"}$
                              {Math.abs(leg.profitUsd).toFixed(2)}
                            </Ltr>{" "}
                            {t("calc.booksAtSale")}
                            {leg.profitUsd < 0 ? t("calc.lossSuffix") : ""}
                          </span>
                        ) : isConsumeLeg && lotPreviewLoading && !lotPreview ? (
                          <span className="text-[10px] text-slate-500 whitespace-nowrap shrink-0">
                            {t("calc.calculating")}
                          </span>
                        ) : (
                          <span
                            data-testid={`exchange-cross-leg-profit-${i + 1}`}
                            className={`font-semibold whitespace-nowrap shrink-0 ${
                              legProfit >= 0
                                ? "text-emerald-400"
                                : "text-red-400"
                            }`}
                          >
                            <Ltr>
                              {legProfit >= 0 ? "+" : "-"}$
                              {Math.abs(legProfit).toFixed(4)}
                            </Ltr>
                          </span>
                        )}
                      </div>
                    );
                  })}
                  {toIsLotTracked && lotPreview?.lotTracked && (
                    <div className="text-[10px] text-slate-500 pt-1">
                      {t("calc.fifo")}
                      {lotPreview.marketQty > 0 && (
                        <span className="text-amber-400">
                          {" "}
                          ·{" "}
                          {t("calc.uncovered", {
                            qty: formatNumber(lotPreview.marketQty, {
                              maximumFractionDigits: 4,
                            }),
                            code: toCurrency,
                          })}
                        </span>
                      )}
                    </div>
                  )}
                  {/* FIX 2 item 3 (adversarial review) — no cost-basis was
                  actually calculated for this pair (no USD rate anchor), so
                  the "FIFO vs cost basis" line above must NOT show; the
                  profit figures above already fall back to the plain
                  spread model, which is what the server will actually keep. */}
                  {toIsLotTracked &&
                    lotPreview?.lotTracked === false &&
                    lotPreview.reason === "NO_RATE_ANCHOR" && (
                      <div className="text-[10px] text-amber-400 pt-1">
                        {t("calc.noAnchor")}
                      </div>
                    )}
                </div>
              )}

              {/* Direct Exchange Rate Info (1 leg, editable rate) */}
              {!isCrossCurrency && effectiveResult && (
                <div className="bg-slate-900/50 px-3 py-2 rounded border border-slate-700 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-400 shrink-0">
                      {t("calc.rate")}
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      data-testid="exchange-direct-rate-input"
                      value={
                        customRates[0] ?? effectiveResult.legs[0]?.rate ?? ""
                      }
                      onChange={(e) =>
                        handleRateChange(0, normalizeDigits(e.target.value))
                      }
                      className={`flex-1 bg-slate-700 border rounded px-2 py-1 text-xs font-mono text-white focus:outline-none transition-colors ${
                        rateOverridden[0]
                          ? "border-amber-500/60 bg-amber-500/10"
                          : "border-slate-600 focus:border-violet-500"
                      }`}
                    />
                    <span className="text-xs text-slate-500 shrink-0">
                      {effectiveResult.legs[0]
                        ? legRateUnitText(
                            effectiveResult.legs[0].fromCurrency,
                            effectiveResult.legs[0].toCurrency,
                            effectiveRates,
                            t,
                          )
                        : ""}
                    </span>
                    {rateOverridden[0] && (
                      <button
                        onClick={() => resetRate(0)}
                        className="text-xs text-slate-500 hover:text-white transition-colors"
                        title={t("calc.resetRate")}
                      >
                        ↺
                      </button>
                    )}
                  </div>
                  <div className="flex justify-between text-xs">
                    {fromIsLotTracked ? (
                      <span
                        className="text-slate-500 italic"
                        title={t("calc.buyTitle")}
                      >
                        {t("calc.buyBooksLater", { code: fromCurrency })}
                      </span>
                    ) : toIsLotTracked ? (
                      lotPreviewLoading && !lotPreview ? (
                        <span className="text-slate-500">
                          {t("calc.calculatingRealized")}
                        </span>
                      ) : (
                        <span className="text-slate-400">
                          {t("calc.realizedProfit")}{" "}
                          <span
                            className={`font-bold ${
                              displayTotalProfitUsd >= 0
                                ? "text-emerald-400"
                                : "text-red-400"
                            }`}
                          >
                            <Ltr>
                              {displayTotalProfitUsd >= 0 ? "" : "-"}$
                              {Math.abs(displayTotalProfitUsd).toFixed(4)} USD
                            </Ltr>
                          </span>
                        </span>
                      )
                    ) : (
                      <span className="text-slate-400">
                        {t("calc.profit")}{" "}
                        <span
                          data-testid="exchange-direct-total-profit"
                          dir="ltr"
                          className={`font-bold ${
                            displayTotalProfitUsd >= 0
                              ? "text-emerald-400"
                              : "text-red-400"
                          }`}
                        >
                          {displayTotalProfitUsd >= 0 ? "" : "-"}$
                          {Math.abs(displayTotalProfitUsd).toFixed(4)} USD
                        </span>
                      </span>
                    )}
                    {rateOverridden[0] && (
                      <span className="text-amber-400 text-xs">
                        {t("calc.customRate")}
                      </span>
                    )}
                  </div>
                  {toIsLotTracked && lotPreview?.lotTracked && (
                    <div className="text-[10px] text-slate-500">
                      {t("calc.fifo")}
                      {lotPreview.marketQty > 0 && (
                        <span className="text-amber-400">
                          {" "}
                          ·{" "}
                          {t("calc.uncovered", {
                            qty: formatNumber(lotPreview.marketQty, {
                              maximumFractionDigits: 4,
                            }),
                            code: toCurrency,
                          })}
                        </span>
                      )}
                    </div>
                  )}
                  {/* FIX 2 item 3 (adversarial review) — see cross-currency
                  block above for the reasoning: no cost-basis was actually
                  calculated for this pair, so no "FIFO vs cost basis" line. */}
                  {toIsLotTracked &&
                    lotPreview?.lotTracked === false &&
                    lotPreview.reason === "NO_RATE_ANCHOR" && (
                      <div className="text-[10px] text-amber-400">
                        {t("calc.noAnchor")}
                      </div>
                    )}
                </div>
              )}

              {/* Amount Inputs */}
              <div className="p-4 rounded-xl bg-slate-900/50 border border-slate-700/50 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase">
                    {t("calc.youReceive", { code: fromCurrency })}
                  </label>
                  <div className="relative">
                    <span className="absolute start-4 top-1/2 -translate-y-1/2 text-emerald-500 font-bold z-10 pointer-events-none">
                      {getCurrencySymbol(fromCurrency)}
                    </span>
                    <DecimalInput
                      value={amountIn}
                      onChange={handleAmountInChange}
                      decimals={getDecimals(fromCurrency)}
                      className="w-full bg-slate-800/50 border border-slate-700 rounded-lg ps-14 pe-4 py-4 text-xl font-bold text-white focus:outline-none focus:border-emerald-500 transition-colors"
                      placeholder="0.00"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-center -my-1">
                  <div className="bg-slate-700 rounded-full p-1.5 border-4 border-slate-800">
                    <DirIcon
                      icon={ArrowRight}
                      width={16}
                      height={16}
                      className="text-slate-400"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase">
                    {t("calc.customerGets")}
                    {toCurrency !== "USD" && toCurrency !== "LBP" && (
                      <span className="ms-1 normal-case text-slate-500">
                        {t("calc.equivalent", { code: toCurrency })}
                      </span>
                    )}
                  </label>
                  {/* FIX 6 (owner-reported 2026-08-23) — for an exotic target
                  (neither USD nor LBP), show the ACTUAL payout quantity in
                  that currency prominently, first. Before this, only the
                  USD/LBP value-equivalents below existed, so the till
                  operator had no way to see how many (e.g.) EUR to hand the
                  customer. Styled identically to the USD box's own
                  "prominent" treatment below (same classes, no new visual
                  language) — USD-target and LBP-target rendering is
                  untouched; this is purely an added third case. */}
                  {exoticIsPayout && (
                    <div
                      data-testid="exchange-exotic-payout"
                      className="relative mb-2"
                    >
                      {/* LIRA-213 #20 (owner answer, Part A only) — the
                      payout box for the SELECTED target currency is
                      typeable; exact figure, no rounding. */}
                      <DecimalInput
                        value={parseFloat(amountOut) || 0}
                        onChange={handleTargetAmountChange}
                        decimals={getDecimals(toCurrency)}
                        zeroAsEmpty
                        className="w-full rounded-lg ps-4 pe-16 py-4 text-xl font-bold bg-slate-800/80 border border-violet-500/50 text-white focus:outline-none focus:border-violet-400 transition-colors"
                        placeholder="0.00"
                        data-testid="exchange-target-exotic-input"
                      />
                      <span className="absolute end-4 top-1/2 -translate-y-1/2 text-xs font-medium text-violet-300">
                        {toCurrency}
                      </span>
                    </div>
                  )}

                  {/* The two values are EQUIVALENTS of one payout, not a sum —
                  the target-currency box is primary, the other is a dimmed
                  "≈" conversion, and the "or" separator seals the reading.
                  For an exotic target (above), both boxes below render
                  dimmed automatically (usdIsPayout/lbpIsPayout are both
                  false) — no change needed to their own logic. */}
                  <div className="flex items-center gap-2">
                    {/* USD output */}
                    <div className="relative flex-1 min-w-0">
                      <span
                        className={`absolute start-4 top-1/2 -translate-y-1/2 font-bold ${
                          usdIsPayout ? "text-red-400" : "text-slate-500"
                        }`}
                      >
                        $
                      </span>
                      {usdIsPayout ? (
                        // LIRA-213 #20 (owner answer, Part A only) — typeable
                        // only for the currency actually handed over; the
                        // dimmed "≈" box below stays display-only.
                        <DecimalInput
                          value={parseFloat(amountOut) || 0}
                          onChange={handleTargetAmountChange}
                          decimals={getDecimals("USD")}
                          zeroAsEmpty
                          className="w-full rounded-lg ps-9 pe-12 py-4 text-xl font-bold bg-slate-800/80 border border-violet-500/50 text-white focus:outline-none focus:border-violet-400 transition-colors"
                          placeholder="0.00"
                          data-testid="exchange-target-usd-input"
                        />
                      ) : (
                        <input
                          type="text"
                          value={
                            outputDual
                              ? `≈ ${formatNumber(outputDual.usd, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}`
                              : ""
                          }
                          readOnly
                          className="w-full rounded-lg ps-9 pe-12 py-4 text-xl font-bold cursor-not-allowed bg-slate-800/40 border border-slate-700/60 text-slate-500"
                          placeholder="0.00"
                          data-testid="exchange-dimmed-usd-input"
                        />
                      )}
                      <span
                        className={`absolute end-4 top-1/2 -translate-y-1/2 text-xs font-medium ${
                          usdIsPayout ? "text-violet-300" : "text-slate-600"
                        }`}
                      >
                        USD
                      </span>
                    </div>

                    <span className="text-[11px] font-semibold text-slate-500 uppercase shrink-0">
                      {t("calc.or")}
                    </span>

                    {/* LBP output */}
                    <div className="relative flex-1 min-w-0">
                      {lbpIsPayout ? (
                        // LIRA-213 #20 (owner answer, Part A only) — typeable
                        // only for the currency actually handed over; the
                        // dimmed "≈" box above stays display-only.
                        <DecimalInput
                          value={parseFloat(amountOut) || 0}
                          onChange={handleTargetAmountChange}
                          decimals={getDecimals("LBP")}
                          zeroAsEmpty
                          className="w-full rounded-lg ps-4 pe-12 py-4 text-xl font-bold bg-slate-800/80 border border-violet-500/50 text-white focus:outline-none focus:border-violet-400 transition-colors"
                          placeholder="0"
                          data-testid="exchange-target-lbp-input"
                        />
                      ) : (
                        <input
                          type="text"
                          value={
                            outputDual
                              ? `≈ ${formatNumber(Math.round(outputDual.lbp))}`
                              : ""
                          }
                          readOnly
                          className="w-full rounded-lg ps-4 pe-12 py-4 text-xl font-bold cursor-not-allowed bg-slate-800/40 border border-slate-700/60 text-slate-500"
                          placeholder="0"
                          data-testid="exchange-dimmed-lbp-input"
                        />
                      )}
                      <span
                        className={`absolute end-4 top-1/2 -translate-y-1/2 text-xs font-medium ${
                          lbpIsPayout ? "text-violet-300" : "text-slate-600"
                        }`}
                      >
                        LBP
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* LIRA-081 (PFT-R): "For Partner" — takes no counter cash; the
              partner owes the exchange's fromCurrency amount instead. */}
              {!activeSession && (
                <div>
                  <ForPartnerToggle
                    testId="exchange-for-partner-toggle"
                    checked={forPartner}
                    onChange={setForPartner}
                    selectedPartnerId={selectedPartnerId}
                    onPartnerChange={setSelectedPartnerId}
                    activeClassName="bg-violet-600 text-white"
                  />
                </div>
              )}

              {/* Client Name — kept in BOTH modes per the owner's 2026-09-12
              decision (FOR_PARTNER_AND_COST_UNIFICATION_PLAN §4's last
              checkbox): the walk-in customer's identity is still captured on
              a For-Partner exchange (who physically received the currency),
              even though the partner owes the money. `clientName` was
              already submitted ungated below (~:952) in both modes — this
              only makes the UI honest about what was always being recorded,
              it does not change what gets stored. The notice explains no
              payment is collected; the field records who received it. */}
              {forPartner && (
                <ForPartnerNotice
                  testId="exchange-partner-no-payment-notice"
                  tone="violet"
                >
                  {t("partner.noticeStart")}{" "}
                  <span className="font-bold">
                    <Ltr>
                      {formatNumber(amountIn)} {fromCurrency}
                    </Ltr>
                  </span>{" "}
                  {t("partner.noticeEnd")}
                </ForPartnerNotice>
              )}
              {/* LIRA-321: the shared client picker (saved client → id +
                  name + phone). A typed name with no pick still travels as
                  clientName; only a picked client can carry an account
                  line. */}
              <div>
                <label
                  htmlFor="exchange-client-name"
                  className="block text-xs font-medium text-slate-400 mb-1 uppercase"
                >
                  {t("client.nameOptional")}
                </label>
                <ClientAutocompleteInput
                  id="exchange-client-name"
                  value={clientName}
                  onChange={handleClientNameChange}
                  onClientSelect={handleClientSelect}
                  showDebtBadge
                  className="w-full bg-slate-900 border border-slate-600 rounded-lg px-4 py-3 text-white focus:outline-none focus:border-violet-500 transition-colors"
                  placeholder={t("client.walkIn")}
                />
                {clientId !== null && (
                  <div
                    data-testid="exchange-linked-client"
                    className="mt-1 text-xs text-emerald-300"
                  >
                    {t("client.linked")}
                    {clientPhone ? (
                      <>
                        {" · "}
                        <Ltr>{clientPhone}</Ltr>
                      </>
                    ) : (
                      ""
                    )}
                  </div>
                )}
              </div>

              <PaymentNoteField value={typedNote} onChange={setTypedNote} />

              <TransactionTimeOverride
                value={transactionTime}
                onChange={setTransactionTime}
              />

              <button
                data-testid="exchange-submit"
                onClick={() => {
                  // LIRA-369: every walk-in exchange confirms through the
                  // PaymentSheet; partner mode keeps the direct submit.
                  if (canSplitPayout) {
                    setPayoutLines([]);
                    setCustomerLines([]);
                    setCustomerState(null);
                    setPayoutKept(null);
                    setPayoutRoundUp(null);
                    setPayoutDiscount(0);
                    setPayoutExtra(0);
                    setPayoutAddedChange(null);
                    setPayoutTenderRate(undefined);
                    setPayoutAccountRate(payoutAccountRateSeed ?? 0);
                    setCustomerAccountRate(customerAccountRateSeed ?? 0);
                    setPayoutSheetKey((k) => k + 1);
                    setShowPayoutSheet(true);
                  } else if (lossNeedsConfirm) {
                    // Q10 — a legitimate loss is never a hard block; any
                    // operator confirms before it submits.
                    setLossConfirmLines(undefined);
                    setShowLossConfirm(true);
                  } else {
                    void handleProcess();
                  }
                }}
                disabled={
                  !effectiveResult ||
                  !!calcError ||
                  !!profitWarning ||
                  isSubmitting ||
                  isSubmittingPartner ||
                  (forPartner && !selectedPartnerId) ||
                  (toIsLotTracked && lotPreviewLoading)
                }
                className="w-full py-4 mt-2 rounded-xl font-bold text-lg bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-900/20 active:scale-95 transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {forPartner
                  ? t("submit.partner")
                  : inBasket
                    ? t("submit.addToBasket")
                    : canSplitPayout
                      ? t("submit.payout")
                      : t("submit.confirm")}
              </button>
            </div>

            {/* ── Rates: the shop's configured rates (LBP, EUR — from Settings)
                pinned above the market reference for every other currency the
                feed carries. Full spread + stamped-profit detail is behind the
                "Your Rates" button in the header. ── */}
            {/* The wrapper stretches to the row's height — which the calculator
              alone determines, because on `lg` the panel inside is absolutely
              positioned and so contributes no intrinsic height. That is what
              makes the two columns exactly equal: without it, 165 rows of
              content would make the panel the tallest item and drive the row.
              Below `lg` the panel is static and self-caps instead. */}
            <div className="w-full lg:w-72 shrink-0 relative">
              <LiveRatesPanel
                rates={marketRates}
                configuredRates={rateRows}
                lastUpdatedUtc={liveUpdatedUtc}
                loading={liveLoading || ratesLoading}
                className="w-full max-h-[28rem] lg:max-h-none lg:absolute lg:inset-0"
              />
            </div>
          </div>

          {/* Open Positions (Q16) — one row per lot-tracked currency the shop
            currently holds; links into the History modal pre-filtered to
            that currency. */}
          <PositionsPanel
            refreshKey={positionsRefreshKey}
            marketRates={marketRates}
            onViewCurrency={(code) => {
              setHistoryCurrencyFilter(code);
              setShowHistoryModal(true);
            }}
          />
        </div>
      </div>

      {/* Payout Sheet — how the shop pays the customer's amountOut. Cash-only
          in v1 (owner decision); the repository reconciles the legs
          hard-reject against amountOut and debits each leg per-currency. */}
      <PaymentSheet
        open={showPayoutSheet}
        onClose={() => setShowPayoutSheet(false)}
        onConfirm={() => {
          // LIRA-369 (R8): the loss confirmation now runs from the window's
          // Confirm, before saving with the window's lines.
          if (lossNeedsConfirm) {
            setLossConfirmLines(payoutLines);
            setShowLossConfirm(true);
          } else {
            void handleProcess(payoutLines);
          }
        }}
        isSubmitting={isSubmitting}
        confirmDisabled={customerConfirmBlocked || payoutConfirmBlocked}
        title={t("sheet.title")}
        {...(effectiveResult
          ? {
              subtitle: t("sheet.subtitle", {
                amount: formatAmount(
                  effectiveResult.totalAmountOut,
                  toCurrency,
                ),
              }),
              confirmLabel: t("sheet.confirm", {
                amount: formatAmount(
                  effectiveResult.totalAmountOut,
                  toCurrency,
                ),
              }),
            }
          : {})}
        accentColor="bg-violet-600 hover:bg-violet-500 text-white"
        summary={[
          {
            label: t("sheet.youReceive", { code: fromCurrency }),
            value: formatAmount(amountIn, fromCurrency),
            color: "text-emerald-400",
          },
          {
            label: t("sheet.customerGets", { code: toCurrency }),
            value: effectiveResult
              ? formatAmount(effectiveResult.totalAmountOut, toCurrency)
              : "",
            color: "text-red-400",
          },
        ]}
        totalAmount={
          effectiveResult
            ? roundForCurrency({
                amount: effectiveResult.totalAmountOut,
                currency: toCurrency,
              }).amount
            : 0
        }
        totalAmountCurrency={toCurrency}
        currency={toCurrency}
        paymentMethods={payoutPaymentMethods}
        // A payout account line is booked to the picked client (LIRA-369).
        hasClient={clientId !== null}
        {...(payoutIsNative
          ? {
              // Native payout: the sheet works in toCurrency only, and an
              // account line converts at the typed "1 <cur> = X USD" rate.
              currencies: nativeSheetCurrencies,
              accountRate: {
                currency: toCurrency,
                value: payoutAccountRate,
                onChange: setPayoutAccountRate,
              },
            }
          : {
              ...(payoutSeedRate !== undefined
                ? { exchangeRate: payoutSeedRate }
                : {}),
              onExchangeRateChange: setPayoutTenderRate,
              onKeptChange: setPayoutKept,
              onRoundUpChange: setPayoutRoundUp,
              onAddedChange: setPayoutAddedChange,
              // LIRA-412 T037 — the fee-view line on a USD/LBP payout; each
              // side still follows the shop's switch inside the box. Capped
              // at the shared $5 / 450,000 LBP (the server re-checks).
              ...(payoutAdjustCap !== undefined
                ? {
                    adjust: {
                      mode: "payout" as const,
                      waive: false as const,
                      discount: {
                        onChange: (d: Money[]) =>
                          setPayoutDiscount(adjustAmount(d)),
                        max: [payoutAdjustCap],
                      },
                      extra: {
                        onChange: (e: Money[]) =>
                          setPayoutExtra(adjustAmount(e)),
                        max: [payoutAdjustCap],
                      },
                    },
                  }
                : {}),
            })}
        paymentInputKey={payoutSheetKey}
        initialPaymentMethod="CASH"
        onPaymentChange={setPayoutLines}
        direction="payout"
        {...(canSplitPayout && fromCurrency && amountIn > 0
          ? {
              counterFlow: {
                label: t("sheet.customerPays"),
                totalAmount: amountIn,
                currency: fromCurrency,
                lockCurrency: true,
                seedLines: customerSeedLines,
                onChange: setCustomerLines,
                onStateChange: setCustomerState,
                paymentMethods: customerPaymentMethods,
                requiresClient: true,
                hasClient: clientId !== null,
                // LIRA-400 — "+ fee" on the customer's wallet lines.
                lineFees: true,
                ...(customerMaxForgive !== undefined
                  ? { maxForgive: customerMaxForgive }
                  : {}),
                ...(customerCanAddChange ? { allowAddedChange: true } : {}),
                // The sheet's own list is toCurrency only on a native payout;
                // the customer's lines are in fromCurrency.
                ...(payoutIsNative
                  ? { currencies: nativeCustomerCurrencies }
                  : {}),
                ...(!isUsdOrLbp(fromCurrency)
                  ? {
                      accountRate: {
                        currency: fromCurrency,
                        value: customerAccountRate,
                        onChange: setCustomerAccountRate,
                      },
                    }
                  : {}),
              },
            }
          : {})}
      >
        {/* LIRA-321 (owner decision 2026-10-14): pick or change the client
            without leaving the payment window — the same picker and state
            as the page's client field, so "Still to settle … pick a client"
            is settled right here. Never on a partner exchange. */}
        {!forPartner && (
          <div data-testid="exchange-sheet-client">
            <label
              htmlFor="exchange-sheet-client-name"
              className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1"
            >
              {t("client.label")}
            </label>
            <ClientAutocompleteInput
              id="exchange-sheet-client-name"
              value={clientName}
              onChange={handleClientNameChange}
              onClientSelect={handleClientSelect}
              showDebtBadge
              className="w-full bg-slate-800 border border-slate-600 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-violet-500 transition-colors"
              placeholder={t("client.walkIn")}
            />
            {clientId !== null && (
              <div className="mt-1 text-xs text-emerald-300">
                {t("client.linked")}
                {clientPhone ? (
                  <>
                    {" · "}
                    <Ltr>{clientPhone}</Ltr>
                  </>
                ) : (
                  ""
                )}
              </div>
            )}
          </div>
        )}
      </PaymentSheet>

      {/* Your Rates — configured buy/sell spreads + stamped-profit preview */}
      {showRatesModal && (
        <YourRatesModal
          rates={rateRows}
          loading={ratesLoading}
          onClose={() => setShowRatesModal(false)}
        />
      )}

      {/* History Modal */}
      {showHistoryModal && (
        <HistoryModal
          transactions={transactions}
          loadAll={() => api.getExchangeHistory(undefined, { all: true })}
          loading={false}
          onClose={() => {
            setShowHistoryModal(false);
            setHistoryCurrencyFilter(undefined);
          }}
          onRefresh={loadHistory}
          {...(historyCurrencyFilter !== undefined
            ? { initialCurrencyFilter: historyCurrencyFilter }
            : {})}
        />
      )}

      {/* Loss confirm (Q10) — a lot-tracked toCurrency sell whose FIFO
          preview realizes a loss is never hard-blocked; any operator
          confirms before it submits. */}
      {showLossConfirm && lotPreview?.lotTracked && (
        <ConfirmModal
          isOpen={showLossConfirm}
          title={t("loss.title")}
          message={t("loss.message", {
            amount: Math.abs(lotPreview.realizedProfitUsd).toFixed(2),
          })}
          confirmLabel={t("loss.proceed")}
          cancelLabel={tc("actions.cancel")}
          variant="warning"
          onConfirm={() => {
            setShowLossConfirm(false);
            void handleProcess(lossConfirmLines);
          }}
          onCancel={() => {
            setShowLossConfirm(false);
            setLossConfirmLines(undefined);
          }}
        />
      )}
    </div>
  );
}
