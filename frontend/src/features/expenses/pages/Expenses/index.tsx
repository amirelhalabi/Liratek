import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import logger from "@/utils/logger";
import { useIdempotencyKeyWithReset } from "@/shared/hooks/useIdempotencyKey";
import { Plus, History, Package, X } from "lucide-react";
import {
  STOCK_EXPENSE_CATALOG_PROVIDERS,
  type CreateExpenseRequest,
  type CreateStockExpenseInput,
  type RecordWrongNumberInput,
} from "@liratek/core";
import {
  appEvents,
  PageHeader,
  Select,
  useApi,
  MultiPaymentInput,
  DecimalInput,
  type PaymentLine,
} from "@liratek/ui";
import { formatNumber } from "@liratek/ui/i18n/format";
import { normalizeDigits } from "@liratek/ui/i18n/digits";
import { Ltr } from "@liratek/ui/components/ui/Ltr";
import { HistoryModal } from "./components/HistoryModal";
import { expenseCategoryLabel } from "./expenseCategoryLabel";
import { StockUsePicker, type StockPick } from "./components/StockUsePicker";
import { StatsCards } from "../../components/StatsCards";
import { usdLbpTotals } from "@/shared/utils/usdLbpTotals";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import { useSellRate } from "@/hooks/useSellRate";
import { localDay } from "@/shared/utils/localDay";
import { getApiErrorMessage } from "@/shared/utils/apiErrorMessage";

interface Expense {
  id?: number;
  description: string;
  category: string;
  paid_by_method?: string;
  amount_usd: number;
  amount_lbp: number;
  expense_date: string;
  /** 1 when voided from the Transactions page (LIRA-131 returns the row so
   *  the History window can badge it). */
  is_refunded?: number;
}

// LIRA-145: `CarrierLineRepository.recordUsage` writes this category itself
// (`Line_Usage`, `paid_by_method` `LINE_CREDIT`) from the Recharge tab's
// "Record usage" action. It stays in this list so an existing `Line_Usage`
// row still resolves a label wherever the page displays a category — it is
// deliberately withheld from the manual create form below: a hand-booked one
// would move a cash drawer instead of the carrier's credit drawer, and no
// carrier line at all.
const LINE_USAGE_CATEGORY = "Line_Usage";

const EXPENSE_CATEGORIES = [
  "Shop_Supply",
  "Bill",
  "Inventory_Loss",
  "Refund_Damaged",
  LINE_USAGE_CATEGORY,
  "Other",
];

// What the manual create-form's category picker actually offers.
const MANUAL_EXPENSE_CATEGORIES = EXPENSE_CATEGORIES.filter(
  (cat) => cat !== LINE_USAGE_CATEGORY,
);

export default function Expenses() {
  const api = useApi();
  // LIRA-401 — one-time ticket for the always-visible form (web): a double
  // tap or a retry books once; a new key after every successful save.
  const { key: idempotencyKey, reset: resetIdempotencyKey } =
    useIdempotencyKeyWithReset(true);
  const writeOpts = idempotencyKey ? { idempotencyKey } : {};
  const { t } = useTranslation("expenses");
  // Expenses are a Money-OUT flow (shop pays out) — buy rate.
  const { buyRate: exchangeRate } = useSellRate();
  // An expense is the shop paying out of one of its drawers, so the payment
  // method picks WHICH drawer the money leaves. Offer every drawer-affecting
  // method (DB-driven, real labels — no emojis, no phantom "Credit Card").
  // CUSTOMER_ACCOUNT / GIFT_CARD are excluded by affects_drawer=0: an expense
  // has no customer, so neither is a source of shop funds (lira-093).
  const { drawerAffectingMethods } = usePaymentMethods();
  const descriptionRef = useRef<HTMLInputElement>(null);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [paymentLines, setPaymentLines] = useState<PaymentLine[]>([
    {
      id: crypto.randomUUID(),
      method: "CASH",
      currencyCode: "USD",
      amount: 0,
    },
  ]);
  // Owner decision 2026-10-07 (payer = "shop"): the BILL is typed on its
  // own; the payment lines are the cash HANDED. When the cash handed is more
  // than the bill, the change the vendor gives back comes INTO the drawer
  // (`returnLegs`, OUT direction) and change NOT given back is added to the
  // cost (`keptChange`) — never profit. Paying exactly works as before.
  const [billAmount, setBillAmount] = useState("");
  const [billCurrency, setBillCurrency] = useState<"USD" | "LBP">("USD");
  const [returnLegs, setReturnLegs] = useState<PaymentLine[]>([]);
  const [keptChange, setKeptChange] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // The rate the operator converted at on the sheet (rule 27) — sent as
  // tender_exchange_rate so the server reconciles at the same rate.
  const [tenderRate, setTenderRate] = useState<number | undefined>();
  // Remounts the payment sheet on reset so its internal lines / "amount
  // touched" state start fresh with the next bill.
  const [paymentFormKey, setPaymentFormKey] = useState(0);
  const [formData, setFormData] = useState<Expense>({
    description: "",
    category: "Shop_Supply",
    paid_by_method: "CASH",
    amount_usd: 0,
    amount_lbp: 0,
    expense_date: localDay(),
  });
  // LIRA-262 — "the shop uses its own stock": an item picked from the search
  // bar replaces the payment section (no cash moves; the server books the
  // item's cost).
  const [stockPick, setStockPick] = useState<StockPick | null>(null);
  const [stockQty, setStockQty] = useState("1");
  // LIRA-312 — "Wrong number": an MTC/Alfa card recharged onto the wrong
  // number (before the sale was saved). Recorded as a wrong-number card so
  // the credits sent back can be entered later from Transactions.
  const [wrongNumberTick, setWrongNumberTick] = useState(false);
  const [wrongNumber, setWrongNumber] = useState("");

  useEffect(() => {
    loadTodayExpenses();
    descriptionRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadTodayExpenses = async () => {
    try {
      const data = await api.getTodayExpenses();
      setExpenses(data);
    } catch (error) {
      logger.error("Failed to load expenses:", error);
    }
  };

  // The History window lists every day, not just today's rows above, so its
  // date filter can reach past days. Loaded when the window opens.
  const [historyExpenses, setHistoryExpenses] = useState<Expense[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const loadExpenseHistory = async () => {
    setHistoryLoading(true);
    try {
      setHistoryExpenses(await api.getExpenseHistory());
    } catch (error) {
      logger.error("Failed to load expense history:", error);
    } finally {
      setHistoryLoading(false);
    }
  };

  const resetForm = () => {
    setFormData({
      description: "",
      category: "Shop_Supply",
      paid_by_method: "CASH",
      amount_usd: 0,
      amount_lbp: 0,
      expense_date: localDay(),
    });
    setPaymentLines([
      {
        id: crypto.randomUUID(),
        method: "CASH",
        currencyCode: "USD",
        amount: 0,
      },
    ]);
    setBillAmount("");
    setReturnLegs([]);
    setKeptChange(null);
    setPaymentFormKey((k) => k + 1);
    setStockPick(null);
    setStockQty("1");
    setWrongNumberTick(false);
    setWrongNumber("");
    setTransactionTime(undefined);
  };

  // LIRA-312 — record a wrong-number card from the Expenses page (path A).
  // ONE payload, typed by the core schema's input (rules 21, 22).
  const handleAddWrongNumber = async (pick: StockPick) => {
    if (pick.source === "INVENTORY") return;
    const payload: RecordWrongNumberInput = {
      provider: STOCK_EXPENSE_CATALOG_PROVIDERS[
        pick.source
      ] as RecordWrongNumberInput["provider"],
      mobile_service_item_id: pick.item_id,
      // Optional (LIRA-325): sent only when typed.
      ...(wrongNumber.trim() ? { wrong_number: wrongNumber.trim() } : {}),
      expense_date: formData.expense_date.slice(0, 10),
      ...(formData.description.trim()
        ? { note: formData.description.trim() }
        : {}),
    };
    try {
      const result = await api.recordWrongNumber(payload, writeOpts);
      if (result.success) {
        resetIdempotencyKey();
        appEvents.emit("notification:show", t("toast.wrongNumber"), "success");
        resetForm();
        loadTodayExpenses();
      } else {
        alert(t("errors.withReason", { error: result.error }));
      }
    } catch (error) {
      logger.error("Operation failed", { error });
      alert(getApiErrorMessage(error, t("errors.wrongNumberFailed")));
    }
  };

  // LIRA-262 — record using an item from stock. ONE payload (rule 22), typed
  // by the core schema's input (rule 21); no amount — the server derives it.
  const handleAddStockExpense = async (pick: StockPick) => {
    const quantity = Number(stockQty);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      alert(t("errors.wholeQuantity"));
      return;
    }
    const payload: CreateStockExpenseInput = {
      source: pick.source,
      item_id: pick.item_id,
      quantity,
      category: formData.category,
      description: formData.description.trim() || undefined,
      expense_date: new Date(formData.expense_date).toISOString(),
      transaction_time: transactionTime,
    };
    try {
      const result = await api.addStockExpense(payload, writeOpts);
      if (result.success) {
        resetIdempotencyKey();
        appEvents.emit("notification:show", t("toast.stockUse"), "success");
        resetForm();
        loadTodayExpenses();
      } else {
        alert(t("errors.withReason", { error: result.error }));
      }
    } catch (error) {
      logger.error("Operation failed", { error });
      alert(getApiErrorMessage(error, t("errors.stockUseFailed")));
    }
  };

  const handleAddExpense = async () => {
    if (stockPick && stockPick.carrier && wrongNumberTick) {
      await handleAddWrongNumber(stockPick);
      return;
    }
    if (stockPick) {
      await handleAddStockExpense(stockPick);
      return;
    }
    if (!formData.description.trim()) {
      alert(t("errors.description"));
      return;
    }

    const bill = Number(billAmount);
    if (!Number.isFinite(bill) || bill <= 0) {
      alert(t("errors.billAmount"));
      return;
    }

    // Single-mode sheet: one handed line (see allowSplit below).
    const firstLine = paymentLines[0];
    const handedLines = paymentLines.filter((line) => line.amount > 0);
    if (!firstLine || handedLines.length === 0) {
      alert(t("errors.cashHanded"));
      return;
    }
    const rate = tenderRate ?? exchangeRate;
    const toUsd = (amount: number, currency: string) =>
      currency === "LBP" ? (rate > 0 ? amount / rate : 0) : amount;
    const handedUsd = handedLines.reduce(
      (sum, line) => sum + toUsd(line.amount, line.currencyCode),
      0,
    );
    if (handedUsd < toUsd(bill, billCurrency) - 0.05) {
      alert(t("errors.cashLess"));
      return;
    }

    // ONE payload for both transports (rule 22), typed by the core schema's
    // input (rule 21). amount_* is the bill; the server derives the stored
    // cost from the lines (handed − change back) and checks the
    // not-returned claim.
    const payload: CreateExpenseRequest = {
      category: formData.category,
      description: formData.description,
      paid_by_method: firstLine.method,
      amount_usd: billCurrency === "USD" ? bill : 0,
      amount_lbp: billCurrency === "LBP" ? bill : 0,
      expense_date: new Date(formData.expense_date).toISOString(),
      transaction_time: transactionTime,
      payments: [
        ...handedLines.map((line) => ({
          method: line.method,
          currencyCode: line.currencyCode,
          amount: line.amount,
        })),
        ...returnLegs
          .filter((leg) => leg.amount > 0)
          .map((leg) => ({
            method: leg.method,
            currencyCode: leg.currencyCode,
            amount: leg.amount,
            direction: "OUT" as const,
          })),
      ],
      ...(keptChange && (keptChange.usd > 0 || keptChange.lbp > 0)
        ? {
            kept_change_usd: keptChange.usd,
            kept_change_lbp: keptChange.lbp,
          }
        : {}),
      ...(rate > 0 ? { tender_exchange_rate: rate } : {}),
    };

    try {
      const result = await api.addExpense(payload, writeOpts);

      if (result.success) {
        resetIdempotencyKey();
        appEvents.emit("notification:show", t("toast.recorded"), "success");
        resetForm();
        loadTodayExpenses();
      } else {
        alert(t("errors.withReason", { error: result.error }));
      }
    } catch (error) {
      logger.error("Operation failed", { error });
      // LIRA-242 fallout: a thrown ApiError (e.g. requestJson's web 403,
      // `{status,message,details}` — NOT an `Error` instance) used to be
      // discarded here in favor of this hardcoded string, hiding the real
      // reason (a role refusal, a business-rule error, anything).
      alert(getApiErrorMessage(error, t("errors.addFailed")));
    }
  };

  const handleVoid = async (id: number) => {
    if (!confirm(t("confirm.void"))) return;
    try {
      const result = await api.deleteExpense(id);
      if (result.success) {
        loadTodayExpenses();
        if (showHistoryModal) loadExpenseHistory();
      } else {
        // Rule 19c: a server refusal is a resolved { success: false, error }
        // envelope on BOTH transports, not a thrown error — mirrors
        // handleAddExpense's existing failure branch above so a refusal
        // (e.g. an already-voided expense) is surfaced instead of silently
        // leaving the row in the list with no feedback.
        alert(t("errors.withReason", { error: result.error }));
      }
    } catch (error) {
      logger.error("Operation failed", { error });
      // LIRA-247: a thrown ApiError (e.g. a web 403 role refusal) used to be
      // discarded here in favor of this hardcoded string, mirroring the same
      // fix already applied to handleAddExpense above.
      alert(getApiErrorMessage(error, t("errors.voidFailed")));
    }
  };

  // LIRA-185 expenses lead 1: a row voided from the Transactions page comes
  // back flagged is_refunded (the History window badges it) — its money was
  // already returned, so the header total leaves it out, matching Profits
  // and the closing report.
  const { usd: totalUSD, lbp: totalLBP } = usdLbpTotals(expenses, (e) => ({
    usd: e.amount_usd,
    lbp: e.amount_lbp,
  }));
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [transactionTime, setTransactionTime] = useState<string | undefined>();

  return (
    <div className="h-full bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 p-6 min-h-0 flex flex-col gap-6 overflow-hidden animate-in fade-in duration-500">
      {/* Header with Stats and History */}
      <PageHeader
        title={t("page.title")}
        actions={
          <div className="flex items-center gap-2">
            <StatsCards totalUSD={totalUSD} totalLBP={totalLBP} />
            <button
              onClick={() => {
                setShowHistoryModal(true);
                loadExpenseHistory();
              }}
              className="px-4 py-2 rounded-lg font-medium text-sm transition-all flex items-center gap-2 bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 hover:text-white"
            >
              <History size={16} />
              <span className="font-medium">{t("page.history")}</span>
            </button>
          </div>
        }
      />

      <div className="flex-1 min-h-0 flex flex-col">
        {/* Add Expense Form */}
        <div className="w-full bg-slate-800 rounded-xl border border-slate-700/50 shadow-xl p-5 flex flex-col overflow-hidden flex-1 min-h-0">
          <h2 className="text-lg font-bold text-white mb-6 flex items-center gap-2">
            <Plus className="text-orange-500" size={20} />
            {t("form.title")}
          </h2>

          <div className="space-y-4 flex-1 overflow-auto pe-2 custom-scrollbar">
            {/* LIRA-262 — use an item from the shop's own stock */}
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider">
                <Package size={12} className="inline me-1" />
                {t("form.stockUse")}
              </label>
              {stockPick ? (
                <div
                  data-testid="expense-stock-pick"
                  className="space-y-3 bg-orange-500/10 border border-orange-500/30 rounded-lg px-4 py-3"
                >
                  <div className="flex items-center gap-2">
                    <Package size={14} className="text-orange-400" />
                    <span className="text-white font-medium text-sm flex-1">
                      {stockPick.name}
                    </span>
                    <span className="text-xs text-slate-400">
                      {stockPick.sourceLabel}
                    </span>
                    <button
                      type="button"
                      aria-label={t("form.removeItem")}
                      onClick={() => {
                        setStockPick(null);
                        setStockQty("1");
                        setWrongNumberTick(false);
                        setWrongNumber("");
                      }}
                      className="text-slate-400 hover:text-white transition-colors"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="flex items-center gap-3">
                    <label
                      htmlFor="expense-stock-qty"
                      className="text-xs text-slate-400 uppercase tracking-wider"
                    >
                      {t("form.quantity")}
                    </label>
                    <input
                      id="expense-stock-qty"
                      // LIRA-331 (R13): a number input drops Arabic-Indic
                      // digits; a text field normalised to 0-9 keeps them.
                      type="text"
                      inputMode="numeric"
                      value={stockQty}
                      onChange={(e) =>
                        setStockQty(normalizeDigits(e.target.value))
                      }
                      // LIRA-312 — a wrong number is always one card.
                      disabled={wrongNumberTick}
                      className="w-24 bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-white text-sm focus:border-orange-500 outline-none disabled:opacity-50"
                    />
                    <span className="text-xs text-slate-400">
                      {t("form.approxCost")}{" "}
                      <Ltr>
                        {stockPick.currency === "USD"
                          ? `$${(stockPick.unitCost * (Number(stockQty) || 0)).toFixed(2)}`
                          : `${formatNumber(stockPick.unitCost * (Number(stockQty) || 0))} LBP`}
                      </Ltr>
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">
                    {stockPick.source === "INVENTORY"
                      ? t("form.stockNoCash")
                      : t("form.catalogNoCash", {
                          source: stockPick.sourceLabel,
                        })}
                  </p>
                  {stockPick.carrier && (
                    <div
                      className="space-y-2"
                      data-testid="expense-wrong-number"
                    >
                      <label className="flex items-center gap-2 text-sm text-slate-300">
                        <input
                          type="checkbox"
                          checked={wrongNumberTick}
                          onChange={(e) => {
                            setWrongNumberTick(e.target.checked);
                            if (e.target.checked) setStockQty("1");
                          }}
                        />
                        {t("form.wrongNumberTick")}
                      </label>
                      {wrongNumberTick && (
                        <div>
                          <label
                            htmlFor="expense-wrong-number"
                            className="text-xs text-slate-400 block mb-1"
                          >
                            {t("form.wrongNumberLabel")}
                          </label>
                          <input
                            id="expense-wrong-number"
                            inputMode="tel"
                            value={wrongNumber}
                            onChange={(e) => setWrongNumber(e.target.value)}
                            className="w-48 bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-white text-sm focus:border-orange-500 outline-none"
                          />
                          <p className="text-xs text-slate-400 mt-1">
                            {t("form.wrongNumberHint")}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <StockUsePicker
                  onPick={(pick) => {
                    setStockPick(pick);
                    setStockQty("1");
                  }}
                />
              )}
            </div>

            {/* Description */}
            <div>
              <label
                htmlFor="expense-description"
                className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider"
              >
                {stockPick
                  ? t("form.descriptionOptional")
                  : t("form.descriptionRequired")}
              </label>
              <input
                id="expense-description"
                ref={descriptionRef}
                type="text"
                value={formData.description}
                onChange={(e) =>
                  setFormData({ ...formData, description: e.target.value })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-4 py-2.5 text-white focus:border-orange-500 focus:ring-2 focus:ring-orange-500/50 outline-none transition-all"
                placeholder={t("form.descriptionPlaceholder")}
              />
            </div>

            {/* Category */}
            <div>
              <label
                htmlFor="expense-category"
                className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider"
              >
                {t("form.category")}
              </label>
              <Select
                value={formData.category}
                onChange={(value) =>
                  setFormData({ ...formData, category: value })
                }
                options={MANUAL_EXPENSE_CATEGORIES.map((cat) => ({
                  value: cat,
                  label: expenseCategoryLabel(cat, t),
                }))}
                ringColor="ring-orange-500"
                buttonClassName="text-sm"
              />
            </div>

            {/* Bill amount — the cost. Hidden for shop use (no cash moves). */}
            {!stockPick && (
              <div>
                <label
                  htmlFor="expense-bill-amount"
                  className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider"
                >
                  {t("form.billAmount")}
                </label>
                <div className="flex gap-2">
                  {/* The app's one amount input: shows 100,000 while the
                      state keeps the plain number (same as Exchange / POS). */}
                  <DecimalInput
                    id="expense-bill-amount"
                    data-testid="expense-bill-amount"
                    value={Number(billAmount) || 0}
                    onChange={(v) => setBillAmount(v ? String(v) : "")}
                    decimals={billCurrency === "USD" ? 2 : 0}
                    className="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded-lg px-4 py-2.5 text-white font-mono focus:border-orange-500 focus:ring-2 focus:ring-orange-500/50 outline-none transition-all"
                    placeholder={billCurrency === "USD" ? "0.00" : "0"}
                  />
                  <div
                    role="group"
                    aria-label={t("form.billCurrency")}
                    className="flex rounded-lg border border-slate-700 overflow-hidden"
                  >
                    {(["USD", "LBP"] as const).map((code) => (
                      <button
                        key={code}
                        type="button"
                        data-testid={`expense-bill-currency-${code}`}
                        aria-pressed={billCurrency === code}
                        onClick={() => setBillCurrency(code)}
                        className={`px-3 text-sm font-medium transition-colors ${
                          billCurrency === code
                            ? "bg-orange-600 text-white"
                            : "bg-slate-900 text-slate-400 hover:text-white"
                        }`}
                      >
                        {code === "USD" ? "$" : "LBP"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Cash handed — hidden for shop use (no cash moves) */}
            {!stockPick && (
              <MultiPaymentInput
                key={paymentFormKey}
                payer="shop"
                totals={[
                  { amount: Number(billAmount) || 0, currency: billCurrency },
                ]}
                currency={billCurrency}
                totalAmountCurrency={billCurrency}
                onChange={setPaymentLines}
                change={{
                  onReturn: setReturnLegs,
                  onKept: (kept) =>
                    setKeptChange(
                      kept ? { usd: kept.usd, lbp: kept.lbp } : null,
                    ),
                  // The vendor hands change back in cash, into the drawer.
                  cashOnly: true,
                }}
                rate={{ value: exchangeRate, onChange: setTenderRate }}
                // Owner rule 2026-10-12 (LIRA-310 follow-up): Waive only
                // when money comes IN to the shop. An expense is money going
                // OUT (the shop pays a vendor), so there is no Waive here —
                // and (LIRA-413) no Discount / Extra line: no `adjust`.
                paymentMethods={drawerAffectingMethods.map((m) => ({
                  code: m.code,
                  label: m.label,
                }))}
                currencies={[
                  { code: "USD", symbol: "$" },
                  { code: "LBP", symbol: "LBP" },
                ]}
                label={t("form.cashHanded")}
                // LIRA-185: split stays off — an expense is paid with ONE
                // method (the server refuses a handed line with a different
                // method than paid_by_method). The bill above is now the
                // total the sheet reconciles against.
                allowSplit={false}
              />
            )}

            {/* Date */}
            <div>
              <label
                htmlFor="expense-date"
                className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider"
              >
                {t("form.date")}
              </label>
              <input
                id="expense-date"
                type="date"
                value={formData.expense_date}
                onChange={(e) =>
                  setFormData({ ...formData, expense_date: e.target.value })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-4 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none transition-all"
              />
            </div>
          </div>

          {/* LIRA-312 — a wrong-number card is recorded on its expense day;
              the backdate override does not apply to it, so it is hidden. */}
          {!(stockPick?.carrier && wrongNumberTick) && (
            <TransactionTimeOverride
              value={transactionTime}
              onChange={setTransactionTime}
            />
          )}

          <button
            data-testid="expense-record"
            onClick={handleAddExpense}
            className="w-full py-4 mt-6 rounded-xl font-bold text-lg bg-orange-600 hover:bg-orange-500 text-white shadow-lg shadow-orange-900/20 active:scale-95 transition-all flex items-center justify-center gap-2"
          >
            {t("form.record")}
          </button>
        </div>
      </div>

      {/* History Modal */}
      {showHistoryModal && (
        <HistoryModal
          expenses={historyExpenses}
          loading={historyLoading}
          onClose={() => setShowHistoryModal(false)}
          onRefresh={loadExpenseHistory}
          onVoid={handleVoid}
          methodLabels={Object.fromEntries(
            drawerAffectingMethods.map((m) => [m.code, m.label]),
          )}
        />
      )}
    </div>
  );
}
