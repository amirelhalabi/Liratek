import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { formatNumber } from "@liratek/ui/i18n/format";
import { normalizeDigits } from "@liratek/ui/i18n/digits";
import { translateServerError } from "@liratek/ui/i18n/serverMessage";
import { Ltr } from "@liratek/ui/components/ui/Ltr";
import { useFormat } from "@/i18n/useFormat";
import logger from "@/utils/logger";
import { useModalFocusFix } from "@/shared/hooks/useModalFocusFix";
import {
  idempotencyOpts,
  useIdempotencyKey,
} from "@/shared/hooks/useIdempotencyKey";
import * as XLSX from "xlsx";
import {
  Search,
  User,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Eye,
  Briefcase,
  Clock,
  X as CloseIcon,
  Upload,
  Download,
  Plus,
  Eraser,
  Calendar,
} from "lucide-react";
import { saveAs } from "file-saver";
import {
  appEvents,
  BALANCE_BORDER_COLOR,
  BALANCE_EPS,
  balanceTextColor,
  combinedBalanceBucket,
  CounterpartySettleModal,
  PageHeader,
  Select,
  ServiceTypeTabs,
  useApi,
  type DebtorSummary,
  type DebtLedgerEntity,
} from "@liratek/ui";
import { useAuth } from "@/features/auth/context/AuthContext";
import { useSellRate } from "@/hooks/useSellRate";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import { DataTable } from "@liratek/ui";
import { type Money, type PaymentLine } from "@liratek/ui";
import { adjustByCurrency } from "@liratek/ui/payment/adjust";
import { toCamelLegs } from "@/utils/paymentUtils";
import { getApiErrorMessage } from "@/shared/utils/apiErrorMessage";
import { isGeneralCash } from "@/shared/utils/isGeneralCash";
import {
  CashDrawerChoice,
  type CashDrawerChoiceValue,
} from "@/shared/components/CashDrawerChoice";
import {
  computeRepaymentReduction,
  applyDebtDiscount,
  resolveKeptChangeForReduction,
} from "../../utils/repaymentReduction";
import {
  ServiceDebtDetailModal,
  type FinancialServiceData,
  type PaymentRowData,
} from "../../components/ServiceDebtDetailModal";
import { SessionDebtDetailModal } from "../../components/SessionDebtDetailModal";
import { ClientDebtDetailModal } from "../../components/ClientDebtDetailModal";
import DebtItemPicker from "../../components/DebtItemPicker";
import {
  buildClientStatementTemplate,
  statementFilename,
} from "../../utils/clientStatementTemplate";
import DebtDayCalendar from "../../components/DebtDayCalendar";
import { debtRowPaidState } from "../../utils/debtRowPaidState";
import {
  allocateRepayment,
  repaymentRoutesToSystemDrawer,
  ownTargetsOpen,
  planRepaymentTargets,
  settleDiscountRoom,
  SHORTFALL_MAX,
  type DebtDayTargets,
  type ClientDebtDetails,
  type DebtItemRef,
  type OpenDebtItem,
} from "@liratek/core";
import {
  ImportCleanupModal,
  type ImportClient,
} from "../../components/ImportCleanupModal";
import {
  ImportValidationModal,
  type ListNameEntry,
  type ParsedClientPage,
} from "../../components/ImportValidationModal";
import { getDebtAging } from "@/api/backendApi";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import { ClientAutocompleteInput } from "@/shared/components/ClientAutocompleteInput";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import {
  exportedRowDate,
  isLiraTekAccountsExport,
  isPaymentLedgerType,
  loadAccountsForExport,
  looksLikeSameShop,
} from "../../utils/debtExcelExport";
import {
  isCancelledPairRow,
  ledgerCancellations,
  ledgerRowState,
  ledgerSideType,
  type LedgerRowState,
} from "../../utils/ledgerCancellation";
import type { Client } from "@liratek/ui";

type DebtAgingBuckets = {
  client_id: number;
  current: { usd: number; lbp: number };
  days_31_60: { usd: number; lbp: number };
  days_61_90: { usd: number; lbp: number };
  over_90: { usd: number; lbp: number };
};

type DebtFilter = "ongoing" | "closed" | "all";

/**
 * LIRA-331 — display label of a debt_ledger `transaction_type`. The stored
 * value stays the code every comparison on this page uses; only the badge
 * text is translated. An unknown type shows as stored.
 */
const LEDGER_TYPE_KEYS = {
  "Sale Debt": "ledgerType.saleDebt",
  "Recharge Debt": "ledgerType.rechargeDebt",
  "Service Debt": "ledgerType.serviceDebt",
  "Custom Service Debt": "ledgerType.customServiceDebt",
  "Loto Debt": "ledgerType.lotoDebt",
  "Maintenance Debt": "ledgerType.maintenanceDebt",
  "Exchange Debt": "ledgerType.exchangeDebt",
  "Session Debt": "ledgerType.sessionDebt",
  "Manual Debt": "ledgerType.manualDebt",
  "Imported Debt": "ledgerType.importedDebt",
  Repayment: "ledgerType.repayment",
  "Debt Discount": "ledgerType.debtDiscount",
  "Refund Reversal": "ledgerType.refundReversal",
  CREDIT_DEPOSIT: "ledgerType.creditDeposit",
  CREDIT_USED: "ledgerType.creditUsed",
} as const;

function ledgerTypeLabel(type: string, t: TFunction<"debts">): string {
  return type in LEDGER_TYPE_KEYS
    ? t(LEDGER_TYPE_KEYS[type as keyof typeof LEDGER_TYPE_KEYS])
    : type;
}

/** The row badge's colour per ledger type (every row has a badge now,
 *  sales included — LIRA-350). */
const LEDGER_BADGE_CLASS: Record<string, string> = {
  "Sale Debt": "bg-violet-400/10 text-violet-400",
  "Service Debt": "bg-sky-400/10 text-sky-400",
  "Recharge Debt": "bg-cyan-400/10 text-cyan-400",
  "Custom Service Debt": "bg-teal-400/10 text-teal-400",
  "Session Debt": "bg-indigo-400/10 text-indigo-400",
  CREDIT_DEPOSIT: "bg-emerald-400/10 text-emerald-400",
  CREDIT_USED: "bg-orange-400/10 text-orange-400",
  "Manual Debt": "bg-rose-400/10 text-rose-400",
};
function ledgerBadgeClass(type: string): string {
  return LEDGER_BADGE_CLASS[type] ?? "bg-slate-700 text-slate-400";
}

/**
 * A Purchases-side amount cell. A cancellation row shows its own sign (a
 * charge's cancellation is negative); every other row shows the amount as
 * booked, struck through when the charge was voided / refunded in full.
 */
function ledgerAmountText(
  value: number,
  state: LedgerRowState,
  format: (abs: number) => string,
): string {
  const abs = format(Math.abs(value));
  if (state === "cancellation") {
    return `${value < 0 ? "\u2212" : "+"}${abs}`;
  }
  return abs;
}

/** en-US `toLocaleDateString()` / `toLocaleTimeString()` shapes. */
const SHORT_DATE: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
};
const LONG_TIME: Intl.DateTimeFormatOptions = {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
};
type SortOrder = "desc" | "asc";

export default function Debts() {
  const api = useApi();
  const { t } = useTranslation("debts");
  const { t: tc } = useTranslation("common");
  const { formatDate, formatTime } = useFormat();
  const { user } = useAuth();
  // CQ-10: standalone write-off is admin-only (D4) — bundled repayment
  // discounts stay admin+staff, same as the flow they're attached to.
  const isAdmin = user?.role === "admin";
  const { allMethods: methods, drawerAffectingMethods } = usePaymentMethods();
  // Debt repayment converts LBP↔USD at the BUY rate (owner decision
  // 2026-07-06): payments/repayments use buyRate across every
  // MultiPaymentInput, consistent with TelecomForm / SessionCheckout / Loto.
  const { buyRate: EXCHANGE_RATE } = useSellRate();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [parsedClients, setParsedClients] = useState<ImportClient[] | null>(
    null,
  );
  const [showCleanup, setShowCleanup] = useState(false);
  const [showValidation, setShowValidation] = useState(false);
  const [validationListNames, setValidationListNames] = useState<
    ListNameEntry[] | null
  >(null);
  const [validationPages, setValidationPages] = useState<
    ParsedClientPage[] | null
  >(null);

  type DebtHistoryItem = DebtLedgerEntity & {
    itemNames?: string[];
    is_refunded?: number;
    refunded_at?: string | null;
  };

  const [debtors, setDebtors] = useState<DebtorSummary[]>([]);
  const [selectedClient, setSelectedClient] = useState<DebtorSummary | null>(
    null,
  );
  const [history, setHistory] = useState<DebtHistoryItem[]>([]);
  // Shop-day 2026-10-16: which client the on-screen history / ledger balance
  // belong to. Switching client used to leave the PREVIOUS client's rows (and,
  // via the history-derived balance fallback, their Cash Out button) under
  // the new client's header until the new requests returned. The panel now
  // shows a loading state — no rows, no balance, no action buttons — until
  // both have settled for the selected client, and a late response for a
  // client no longer selected is dropped (see `selectedClientIdRef`).
  const [historyClientId, setHistoryClientId] = useState<number | null>(null);
  const [ledgerClientId, setLedgerClientId] = useState<number | null>(null);
  const selectedClientIdRef = useRef<number | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [showRepaymentModal, setShowRepaymentModal] = useState(false);
  useModalFocusFix(showRepaymentModal);
  // LIRA-401 — one repayment / cash-out per click-burst. The ref guards the
  // handler (two clicks in one tick both see the old state); the state
  // disables Confirm while the write is in flight.
  const repaySubmittingRef = useRef(false);
  const [repaySubmitting, setRepaySubmitting] = useState(false);
  // LIRA-401 — one idempotency key per open of the modal: a retry while it
  // stays open replays on the server; the next open is a new payment.
  const repayIdempotencyKey = useIdempotencyKey(showRepaymentModal);
  const [showCreditModal, setShowCreditModal] = useState(false);
  useModalFocusFix(showCreditModal);
  const [creditClientSearch, setCreditClientSearch] = useState("");
  const [creditSelectedClient, setCreditSelectedClient] = useState<{
    id: number;
    full_name: string;
  } | null>(null);
  const [creditAmountUsd, setCreditAmountUsd] = useState("");
  const [creditAmountLbp, setCreditAmountLbp] = useState("");
  const [creditNote, setCreditNote] = useState("");
  // Credit = customer hands the shop cash (drawer IN, shop owes them);
  // Debt = shop gives the customer cash (drawer OUT, they owe the shop).
  const [creditDirection, setCreditDirection] = useState<"credit" | "debt">(
    "credit",
  );
  // LIRA-080: "Cash moved" toggle — default ON, preserving today's
  // always-moves-the-drawer behavior. When OFF the entry posts a paper
  // (no-cash) ACCOUNT_ADJUSTMENT: the debt_ledger row is written exactly as
  // today, but with no payments row / drawer delta.
  const [creditMoveCash, setCreditMoveCash] = useState(true);

  const [debtFilter, setDebtFilter] = useState<DebtFilter>("ongoing");
  // LIRA-350 — the details window of a row (built by core: client_details).
  const [clientDetail, setClientDetail] = useState<{
    details: ClientDebtDetails;
    createdAt: string;
  } | null>(null);
  const [dateSortOrder, setDateSortOrder] = useState<SortOrder>("desc"); // Default: most recent first
  const [aging, setAging] = useState<DebtAgingBuckets | null>(null);

  // Service Debt detail modal state
  const [showServiceDetail, setShowServiceDetail] = useState(false);
  const [serviceDetail, setServiceDetail] = useState<{
    fs: FinancialServiceData;
    payments: PaymentRowData[];
    debtAmountUsd: number;
    debtAmountLbp: number;
  } | null>(null);

  // Session Debt detail modal state. `mode` selects which side of the basket
  // the modal shows: "charges" for the Purchases-side eye, "payouts" for the
  // Payments-side eye (a session cash-out settled to the account).
  const [sessionDetail, setSessionDetail] = useState<{
    sessionId: number;
    amountUsd: number;
    amountLbp: number;
    mode: "charges" | "payouts" | "all";
  } | null>(null);

  // Repayment State
  const [repayPaymentLines, setRepayPaymentLines] = useState<PaymentLine[]>([]);
  const [repayReturnLegs, setRepayReturnLegs] = useState<PaymentLine[]>([]);
  // The rate the repayment modal actually displays/converts with (seeded from
  // EXCHANGE_RATE on mount, updated when the operator edits it in the split
  // header). LBP legs MUST convert at this rate — using a different one books
  // a reduction the operator never saw.
  const [repayModalRate, setRepayModalRate] = useState<number | null>(null);
  // LIRA-304 — the client's open debt items and the ones the cashier ticked.
  // LIRA-308 — `repayTargets` holds the CASHIER's ticks only; the items the
  // amount ticks by itself are derived (`repayPlan` below), never stored,
  // so they follow the amount both ways. `repayFillKey` is bumped on every
  // tick change: the payment sheet then resets the amount to the ticked
  // sum, even a typed one (owner decision 2).
  const [repayOpenItems, setRepayOpenItems] = useState<OpenDebtItem[]>([]);
  const [repayTargets, setRepayTargets] = useState<DebtItemRef[]>([]);
  const [repayFillKey, setRepayFillKey] = useState(0);
  // LIRA-347 — the settle-by-day calendar inside the repayment: open or
  // not, and its last plan (picked days → ticks, expected owed, "Use
  // credit"). null = the calendar was not used: today's repayment exactly.
  const [repayCalendarOpen, setRepayCalendarOpen] = useState(false);
  const [repayDayPlan, setRepayDayPlan] = useState<DebtDayTargets | null>(null);
  // T3 keep-change: change the operator chose to KEEP as shop profit rather
  // than return. Excluded from the debt reduction (it is NOT the client's
  // credit) and stamped on the DEBT_REPAYMENT transaction as profit.
  // `exactUsd`/`exactLbp` (unrounded) are what the reduction math must
  // net out — see resolveKeptChangeForReduction's doc (owner note #8).
  const [repayKeptChange, setRepayKeptChange] = useState<{
    usd: number;
    lbp: number;
    exactUsd?: number;
    exactLbp?: number;
  } | null>(null);
  // LIRA-371 — "OMT Cash Drawer | General" on Repay; SYSTEM each time the
  // modal opens.
  const [repayCashDrawer, setRepayCashDrawer] =
    useState<CashDrawerChoiceValue>("SYSTEM");
  const [repayNote, setRepayNote] = useState("");
  const [repayTransactionTime, setRepayTransactionTime] = useState<
    string | undefined
  >();
  // CQ-10: bundled discount on the repayment modal — "repay" mode only
  // (forgiving part of a credit the shop is CASHING OUT has no defined
  // semantics). LIRA-413 — the payment box owns the Discount / Extra fields
  // (`adjust.perCurrency`); these hold what it reports, per currency.
  const [repayDiscountReport, setRepayDiscountReport] = useState<Money[]>([]);
  const [repayExtraReport, setRepayExtraReport] = useState<Money[]>([]);
  const [repayDiscountReason, setRepayDiscountReason] = useState("");

  // CQ-10: standalone "Write off debt" modal (admin-only, pure forgiveness).
  const [showWriteOffModal, setShowWriteOffModal] = useState(false);
  useModalFocusFix(showWriteOffModal);
  const [writeOffAmountUsd, setWriteOffAmountUsd] = useState("");
  const [writeOffAmountLbp, setWriteOffAmountLbp] = useState("");
  const [writeOffReason, setWriteOffReason] = useState("");
  const [writeOffSubmitting, setWriteOffSubmitting] = useState(false);

  const loadDebtors = useCallback(async () => {
    try {
      // `api.getDebtors()` already branches IPC vs REST internally via
      // `ipcOrHttp` (rule 19) — both branches agreed today, but a raw
      // `window.api` gate here is exactly how the repayment gate below
      // drifted into different field names on each branch.
      const data = await api.getDebtors();
      setDebtors(data);
    } catch (error) {
      logger.error("Failed to load debtors:", error);
    }
  }, []);

  useEffect(() => {
    loadDebtors();
  }, [loadDebtors]);

  useEffect(() => {
    window.addEventListener("debt-ledger-changed", loadDebtors);
    return () => window.removeEventListener("debt-ledger-changed", loadDebtors);
  }, [loadDebtors]);

  useEffect(() => {
    const clientId = selectedClient?.id ?? null;
    selectedClientIdRef.current = clientId;
    // Never show one client's data under another client's header.
    setHistory([]);
    setHistoryClientId(null);
    setLedgerClientId(null);
    setLedgerBalance(null);
    setAging(null);
    if (clientId !== null) {
      loadHistory(clientId);
      loadLedgerBalance(clientId);
      getDebtAging(clientId)
        .then((a) => {
          if (selectedClientIdRef.current === clientId) setAging(a);
        })
        .catch(() => {
          if (selectedClientIdRef.current === clientId) setAging(null);
        });
    }
  }, [selectedClient]);

  const loadHistory = async (clientId: number) => {
    try {
      // `api.getClientDebtHistory` is the dual-mode adapter (rule 19) — see
      // the loadDebtors comment above for why the two branches must not be
      // written out separately even when they agree today.
      const data = await api.getClientDebtHistory(clientId);

      // LIRA-350 — each row arrives with its line and details already
      // built by core (`client_details`); the per-row item fetches that used
      // to run here (one or two requests per row) are gone.
      // A late answer for a client the user already left is dropped.
      if (selectedClientIdRef.current !== clientId) return;
      setHistory(data);
      // Reset sort to default (desc) when loading new client
      setDateSortOrder("desc");
    } catch (error) {
      logger.error("Failed to load history:", error);
    } finally {
      if (selectedClientIdRef.current === clientId) {
        setHistoryClientId(clientId);
      }
    }
  };

  // Split history into debts (purchases) and payments (repayments + credit
  // deposits) — the rule lives in isPaymentLedgerType, shared with the Excel
  // export so the file splits rows exactly as this screen does.
  // Option A (2026-10-28): a charge (or credit deposit) a void/refund
  // cancelled in full stays listed, struck through; its 'Refund Reversal'
  // row reads as the cancellation, on the original's side. Derived from the
  // rows already loaded (one rule, shared with the client statement and the
  // Excel export — ledgerCancellation.ts).
  const cancellations = useMemo(() => ledgerCancellations(history), [history]);
  const cancelledIds = cancellations.cancelled;

  const debtEntries = useMemo(() => {
    return [...history]
      .filter(
        (item) => !isPaymentLedgerType(ledgerSideType(item, cancellations)),
      )
      .sort((a, b) => {
        const dateA = parseDbDate(a.created_at).getTime();
        const dateB = parseDbDate(b.created_at).getTime();
        return dateSortOrder === "desc" ? dateB - dateA : dateA - dateB;
      });
  }, [history, dateSortOrder, cancellations]);

  const paymentEntries = useMemo(() => {
    return [...history]
      .filter((item) =>
        isPaymentLedgerType(ledgerSideType(item, cancellations)),
      )
      .sort((a, b) => {
        const dateA = parseDbDate(a.created_at).getTime();
        const dateB = parseDbDate(b.created_at).getTime();
        return dateSortOrder === "desc" ? dateB - dateA : dateA - dateB;
      });
  }, [history, dateSortOrder, cancellations]);

  // Sessions that booked an on-account credit (a session-linked CREDIT_DEPOSIT
  // on the Payments side). For those the cash-out payout lives on the Payments
  // side, so the Purchases-side "Session Debt" eye shows CHARGES only. A session
  // with no such credit settled its payout in cash — that payout has nowhere
  // else to surface, so its basket eye shows the FULL basket (both signs).
  const sessionsWithOnAccountCredit = useMemo(
    () =>
      new Set(
        history
          .filter(
            (item) =>
              item.transaction_type === "CREDIT_DEPOSIT" &&
              item.session_id != null,
          )
          .map((item) => item.session_id),
      ),
    [history],
  );

  // A cancelled pair (original + its cancellation) nets to 0 and counts on
  // neither side, so the totals agree with the client statement.
  const debtTotals = useMemo(() => {
    return debtEntries
      .filter((item) => !isCancelledPairRow(item, cancellations))
      .reduce(
        (acc, item) => ({
          usd: acc.usd + (item.amount_usd > 0 ? item.amount_usd : 0),
          lbp: acc.lbp + (item.amount_lbp > 0 ? item.amount_lbp : 0),
        }),
        { usd: 0, lbp: 0 },
      );
  }, [debtEntries, cancellations]);

  const paymentTotals = useMemo(() => {
    return paymentEntries
      .filter((item) => !isCancelledPairRow(item, cancellations))
      .reduce(
        (acc, item) => ({
          usd: acc.usd + Math.abs(item.amount_usd < 0 ? item.amount_usd : 0),
          lbp: acc.lbp + Math.abs(item.amount_lbp < 0 ? item.amount_lbp : 0),
        }),
        { usd: 0, lbp: 0 },
      );
  }, [paymentEntries, cancellations]);

  const toggleDateSort = () => {
    setDateSortOrder((prev) => (prev === "desc" ? "asc" : "desc"));
  };

  // Raw per-currency ledger sums for the selected client (debt:client-balance).
  const [ledgerBalance, setLedgerBalance] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // Per-currency NET position: positive = client owes shop, negative = shop
  // owes client. A client can be mixed — e.g. a USD credit AND an LBP debt
  // that net to ~0 converted — so the currencies are tracked independently.
  //
  // Source of truth is the raw LEDGER SUM (debt:client-balance) — the same
  // number the backend cash-out guard enforces. The history-derived sums
  // below filter rows by type AND sign, so any row with an unexpected sign
  // (imports, voids, legacy fixes) silently diverges from the ledger: the
  // panel once showed a credit the service refused to cash out. The filtered
  // sums remain only as a fallback while the ledger balance loads (web mode).
  const netUsd = ledgerBalance?.usd ?? debtTotals.usd - paymentTotals.usd;
  const netLbp = ledgerBalance?.lbp ?? debtTotals.lbp - paymentTotals.lbp;

  // LIRA-350 (C14) — both tables export the client's statement: name and
  // phone, balance and totals per currency, purchases AND payments, date
  // and time apart, real numbers, each row's client line.
  const statementTemplate = useMemo(
    () =>
      selectedClient
        ? buildClientStatementTemplate({
            client: {
              full_name: selectedClient.full_name,
              phone_number: selectedClient.phone_number || null,
            },
            purchases: debtEntries,
            payments: paymentEntries,
            balance: { usd: netUsd, lbp: netLbp },
            labels: {
              title: t("statement.title"),
              client: t("statement.client"),
              phone: t("statement.phone"),
              printed: t("statement.printed"),
              balance: t("statement.balance"),
              purchases: t("history.purchasesAndCharges"),
              payments: t("statement.payments"),
              date: t("history.date"),
              time: t("statement.time"),
              description: t("statement.description"),
              total: t("statement.total"),
              totalCharged: t("history.totalCharged"),
              totalPaid: t("history.totalPaid"),
              voided: t("history.voided"),
              cancelledLine: (line: string) =>
                t("history.cancelledLine", { line }),
            },
            formatDate: (d) => formatDate(d, SHORT_DATE),
            formatTime: (d) => formatTime(d, LONG_TIME),
          })
        : undefined,
    [
      selectedClient,
      debtEntries,
      paymentEntries,
      netUsd,
      netLbp,
      t,
      formatDate,
      formatTime,
    ],
  );
  const statementFile = statementFilename(selectedClient?.full_name ?? "");
  const dueUsd = Math.max(0, netUsd);
  const dueLbp = Math.max(0, netLbp);
  const creditUsd = Math.max(0, -netUsd);
  const creditLbp = Math.max(0, -netLbp);

  // CQ-10: bundled repayment discount — "repay" mode only (a cash-OUT has no
  // discount concept). The MultiPaymentInput totals AND the reduction math
  // both consume `repayRemainingDue*` (never the raw `dueUsd/dueLbp`) so
  // "owed − paid − discount = remaining" holds structurally — see
  // applyDebtDiscount's header comment.
  const repayDiscountUsdNum = adjustByCurrency(repayDiscountReport, "USD");
  const repayDiscountLbpNum = adjustByCurrency(repayDiscountReport, "LBP");
  // LIRA-413 — the settle Extra (capped by the box at $5 / 450,000 LBP per
  // currency; the server re-checks): paid ON TOP of what is owed, so it is
  // taken out of the paid amount before the reduction and sent as
  // `extra_usd` / `extra_lbp`. Never with a discount (the box clears one
  // when the other side is chosen). Only the repay sheet offers it, and the
  // report is reset whenever the sheet opens.
  const repayExtraUsd = adjustByCurrency(repayExtraReport, "USD");
  const repayExtraLbp = adjustByCurrency(repayExtraReport, "LBP");
  const {
    appliedDiscountUsd: repayAppliedDiscountUsd,
    appliedDiscountLbp: repayAppliedDiscountLbp,
    remainingDueUsd: repayRemainingDueUsd,
    remainingDueLbp: repayRemainingDueLbp,
  } = applyDebtDiscount({
    dueUsd,
    dueLbp,
    discountUsd: repayDiscountUsdNum,
    discountLbp: repayDiscountLbpNum,
    // LIRA-372 — the settle Discount line: $5 / 450,000 LBP per currency.
    settleCap: true,
  });

  // CQ-10: standalone write-off amounts, capped at the outstanding balance
  // per currency (same clamp helper as the bundled discount above).
  const {
    appliedDiscountUsd: writeOffAppliedUsd,
    appliedDiscountLbp: writeOffAppliedLbp,
  } = applyDebtDiscount({
    dueUsd,
    dueLbp,
    discountUsd: parseFloat(writeOffAmountUsd.replace(/,/g, "")) || 0,
    discountLbp: parseFloat(writeOffAmountLbp.replace(/,/g, "")) || 0,
  });

  // Per-SIDE outstanding flags — never reduce the two currencies to one sign:
  // a mixed client (USD credit + LBP debt, or the reverse) is a creditor AND
  // a debtor at once, and each side needs its own action button. Keying the
  // single button (and the table framing) off netUsd alone made one whole
  // side of a mixed position unreachable. Epsilons match the list filter
  // (USD cents; LBP has no sub-unit).
  // True until the selected client's history AND ledger balance have both
  // settled — the panel then shows nothing that could belong to the
  // previously selected client, and offers no action on it.
  const clientDetailsLoading =
    selectedClient !== null &&
    (historyClientId !== selectedClient.id ||
      ledgerClientId !== selectedClient.id);
  const hasDebt = !clientDetailsLoading && (dueUsd > 0.01 || dueLbp > 0.5);
  const hasCredit =
    !clientDetailsLoading && (creditUsd > 0.01 || creditLbp > 0.5);
  // Table framing: a mixed account gets combined labels because its tables
  // genuinely contain both kinds of rows (charges AND purchases).
  const accountFraming: "creditor" | "debtor" | "mixed" =
    hasCredit && hasDebt ? "mixed" : hasCredit ? "creditor" : "debtor";
  // What the repayment modal is doing: collecting a debt or paying out credit.
  // Set by the panel button that opened it — never inferred from a converted
  // net total (a mixed position nets to ~0 and would misclassify).
  const [repayMode, setRepayMode] = useState<"repay" | "cashout">("repay");

  const loadLedgerBalance = async (clientId: number) => {
    try {
      const res = await api.getClientBalance(clientId);
      if (selectedClientIdRef.current !== clientId) return;
      if (res.success && res.data) {
        setLedgerBalance({
          usd: res.data.balance_usd,
          lbp: res.data.balance_lbp,
        });
      }
    } catch (error) {
      logger.error("Failed to load ledger balance:", error);
    } finally {
      if (selectedClientIdRef.current === clientId) {
        setLedgerClientId(clientId);
      }
    }
  };

  const loadServiceDebtDetails = async (
    transactionId: number,
    debtAmountUsd: number,
    debtAmountLbp: number,
  ) => {
    try {
      // Was gated `if (!window.api) return;` — clicking a service-backed
      // debt row silently did NOTHING in the browser (no error, no
      // fallback). `getTransactionById`/`getFinancialServiceById`/
      // `getPaymentsByTransaction` are all dual-mode adapter fns (rule 19);
      // no isElectron() gate needed.
      // 1. Get the unified transaction to find source_id
      const txn = await api.getTransactionById(transactionId);
      if (!txn || txn.source_table !== "financial_services") return;

      // 2. Load the financial service record
      const fs = (await api.getFinancialServiceById(
        txn.source_id as number,
      )) as FinancialServiceData | null;
      if (!fs) return;

      // 3. Load all payment rows for this transaction
      const payments = (await api.getPaymentsByTransaction(
        transactionId,
      )) as PaymentRowData[];

      setServiceDetail({ fs, payments, debtAmountUsd, debtAmountLbp });
      setShowServiceDetail(true);
    } catch (error) {
      logger.error("Failed to load service debt details:", error);
    }
  };

  const loadSessionDebtDetails = (
    sessionId: number,
    amountUsd: number,
    amountLbp: number,
    mode: "charges" | "payouts" | "all" = "charges",
  ) => {
    setSessionDetail({ sessionId, amountUsd, amountLbp, mode });
  };

  // LIRA-304 — load the open items whenever the repayment modal opens (repay
  // mode). `api` is read through a ref (rule 25).
  const apiRef = useRef(api);
  apiRef.current = api;

  // LIRA-350 (review C16) — "All" also lists the clients who never had an
  // account row, so a new client can be opened (to start an account, or to
  // check a zero balance). Read through the dual-mode clients list; the
  // debtors read itself stays "clients with ledger rows" (the dashboard,
  // the client picker and the Excel round-trip rely on that).
  const [zeroBalanceClients, setZeroBalanceClients] = useState<DebtorSummary[]>(
    [],
  );
  useEffect(() => {
    if (debtFilter !== "all") return;
    let cancelled = false;
    apiRef.current
      .getClients("")
      .then((rows) => {
        if (cancelled) return;
        setZeroBalanceClients(
          (rows ?? []).map((c) => ({
            id: c.id,
            full_name: c.full_name,
            phone_number: c.phone_number ?? "",
            total_debt: 0,
            total_debt_usd: 0,
            total_debt_lbp: 0,
          })),
        );
      })
      .catch((error: unknown) => {
        logger.error("Failed to load clients for the All filter:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [debtFilter]);

  const repayClientId = selectedClient?.id ?? null;
  useEffect(() => {
    setRepayTargets([]);
    setRepayDayPlan(null);
    setRepayCalendarOpen(false);
    if (!showRepaymentModal || repayMode !== "repay" || repayClientId == null) {
      setRepayOpenItems([]);
      return;
    }
    let cancelled = false;
    apiRef.current
      .getOpenDebtItems(repayClientId)
      .then((items) => {
        if (cancelled) return;
        setRepayOpenItems(items);
        // LIRA-383 (owner 2026-11-11, reverses LIRA-308 decision 1) —
        // nothing is ticked on open (the effect cleared the ticks above):
        // the amount stays the whole due, paid oldest first, until the
        // cashier ticks what this payment is for.
      })
      .catch((error) => {
        logger.error("Failed to load open debt items", { error });
        if (!cancelled) setRepayOpenItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [showRepaymentModal, repayMode, repayClientId]);

  // LIRA-304 (spec US3) — open items of the selected client, so a basket
  // line on the Purchases list can show what is still open on each of its
  // items. Reloaded whenever the history reloads (after a repayment).
  const [clientOpenItems, setClientOpenItems] = useState<OpenDebtItem[]>([]);
  // LIRA-383 — which client `clientOpenItems` was loaded for (null while
  // loading or after a failed load): the paid / left badges on the history
  // only show for that client, so a row is never called "Paid" from an
  // empty or another client's list.
  const [clientOpenItemsFor, setClientOpenItemsFor] = useState<number | null>(
    null,
  );
  useEffect(() => {
    if (repayClientId == null) {
      setClientOpenItems([]);
      setClientOpenItemsFor(null);
      return;
    }
    let cancelled = false;
    apiRef.current
      .getOpenDebtItems(repayClientId)
      .then((items) => {
        if (cancelled) return;
        setClientOpenItems(items);
        setClientOpenItemsFor(repayClientId);
      })
      .catch(() => {
        if (cancelled) return;
        setClientOpenItems([]);
        setClientOpenItemsFor(null);
      });
    return () => {
      cancelled = true;
    };
  }, [repayClientId, debtEntries]);

  // ONE computation of a repayment's figures (paid per currency, the debt
  // reduction, the rate) — used by the submit below AND the LIRA-304
  // "Goes to" preview, so the preview can never disagree with what is sent.
  // Change handed back (OUT legs) and kept change are netted out of the
  // reduction so an overpayment is not counted twice (repaymentReduction.ts;
  // kept uses the EXACT figure — owner note #8).
  const computeRepayFigures = () => {
    const validLines = repayPaymentLines.filter((l) => l.amount > 0);
    const paidUSD = validLines
      .filter((l) => l.currencyCode === "USD")
      .reduce((s, l) => s + l.amount, 0);
    const paidLBP = validLines
      .filter((l) => l.currencyCode === "LBP")
      .reduce((s, l) => s + l.amount, 0);
    const conversionRate = repayModalRate ?? EXCHANGE_RATE;
    const keptUsd = repayKeptChange?.usd ?? 0;
    const keptLbp = repayKeptChange?.lbp ?? 0;
    const { usd: keptUsdExact, lbp: keptLbpExact } =
      resolveKeptChangeForReduction(repayKeptChange);
    // LIRA-413 — the extra is paid on top of the debt: like change, it
    // never reduces what is owed.
    const returnedUsd =
      repayReturnLegs
        .filter((l) => l.currencyCode === "USD")
        .reduce((s, l) => s + l.amount, 0) +
      keptUsdExact +
      repayExtraUsd;
    const returnedLbp =
      repayReturnLegs
        .filter((l) => l.currencyCode === "LBP")
        .reduce((s, l) => s + l.amount, 0) +
      keptLbpExact +
      repayExtraLbp;
    // CQ-10: due is the DISCOUNT-ADJUSTED remaining due (see
    // applyDebtDiscount's header comment).
    const { reduceUsd, reduceLbp } = computeRepaymentReduction({
      paidUsd: paidUSD,
      paidLbp: paidLBP,
      returnedUsd,
      returnedLbp,
      dueUsd: repayRemainingDueUsd,
      dueLbp: repayRemainingDueLbp,
      rate: conversionRate,
    });
    return {
      validLines,
      paidUSD,
      paidLBP,
      conversionRate,
      keptUsd,
      keptLbp,
      returnedUsd,
      returnedLbp,
      reduceUsd,
      reduceLbp,
    };
  };

  // LIRA-308 (owner decisions 2026-10-11) — the ticks and the amount stay
  // in step. The ticked sum fills the amount (minus a bundled discount:
  // decision 8 applies payment + discount together); an amount above it
  // ticks the next items by itself (decision 5) and below it pays the
  // ticked items cash drawer first, then oldest (decision 4) — all from the
  // ONE allocation the server posts with (`planRepaymentTargets` →
  // `allocateRepayment`).
  const repayHasPicker = repayMode === "repay" && repayOpenItems.length > 0;
  // LIRA-383 — the ticks drive the fill / forgive cap only when something
  // IS ticked; with nothing ticked the box behaves exactly as a debt with
  // no item list (whole due, oldest first) — one fill, not a second one.
  const repayUsesTicks = repayHasPicker && repayTargets.length > 0;
  const repayTickedItems = repayOpenItems.filter((it) =>
    repayTargets.some((t) => t.kind === it.kind && t.id === it.id),
  );
  // Capped per currency at what is still due: items can add up to more
  // than the ledger balance (e.g. a separate account credit), and filling
  // above it would turn the difference into change/credit.
  // LIRA-318 (owner 2026-10-13) — a forgive amount NEVER moves the payment:
  // the amount fills to the GROSS ticked sum (capped at the gross due),
  // while Waive measures the ticked gap NET of the forgive
  // (`repayWaiveTotals`), so it still only closes what is left on the
  // ticked items after it.
  const repayTickedUsd = repayTickedItems.reduce((s, it) => s + it.openUsd, 0);
  const repayTickedLbp = repayTickedItems.reduce((s, it) => s + it.openLbp, 0);
  // LIRA-347 D2 — "Use credit" from the calendar: it pays the ticked items
  // too, so the amount fills to the ticked sum minus it (the credit already
  // lowered the balance, so `dueUsd` is unchanged).
  const repayCreditUseUsd =
    repayMode === "repay" ? (repayDayPlan?.credit_used.usd ?? 0) : 0;
  const repayCreditUseLbp =
    repayMode === "repay" ? (repayDayPlan?.credit_used.lbp ?? 0) : 0;
  const repayUsesCredit = repayCreditUseUsd > 0 || repayCreditUseLbp > 0;
  const handleRepayDayPlan = (plan: DebtDayTargets) => {
    setRepayDayPlan(plan);
    setRepayTargets(plan.targets);
    setRepayFillKey((k) => k + 1);
  };
  const repayTickedTotals = (
    usd: number,
    lbp: number,
    capUsd: number,
    capLbp: number,
  ): Money[] =>
    [
      {
        amount: Math.max(0, Math.min(capUsd, Math.round(usd * 100) / 100)),
        currency: "USD",
      },
      {
        amount: Math.max(0, Math.min(capLbp, Math.round(lbp))),
        currency: "LBP",
      },
    ].filter((t) => t.amount > 0);
  // What the ticks cover BEFORE the discount — the cap the plan below
  // measures the reduction (payment + discount + credit) against.
  const repayGrossFillTotals = repayUsesTicks
    ? repayTickedTotals(
        repayTickedUsd - repayCreditUseUsd,
        repayTickedLbp - repayCreditUseLbp,
        dueUsd,
        dueLbp,
      )
    : undefined;
  // LIRA-372 (owner 2026-11-05, option B) — the payment follows the
  // discount: it fills to the ticked sum (or, with no picker, the whole due)
  // NET of the discount, and `repayDiscountFillKey` re-fills it whenever the
  // discount changes, even over a payment typed by hand. (`fillTotals` beats
  // `discountMovesPayment` in MPI's prefill, so it must be net itself.)
  const repayFillTotals: Money[] = repayUsesTicks
    ? repayTickedTotals(
        repayTickedUsd - repayCreditUseUsd - repayAppliedDiscountUsd,
        repayTickedLbp - repayCreditUseLbp - repayAppliedDiscountLbp,
        repayRemainingDueUsd,
        repayRemainingDueLbp,
      )
    : [
        ...(repayRemainingDueUsd > 0
          ? [{ amount: repayRemainingDueUsd, currency: "USD" }]
          : []),
        ...(repayRemainingDueLbp > 0
          ? [{ amount: repayRemainingDueLbp, currency: "LBP" }]
          : []),
      ];
  // LIRA-413 — an Extra raises what the lines fill to, in its own currency.
  const repayFillWithExtra: Money[] =
    repayExtraUsd > 0 || repayExtraLbp > 0
      ? (["USD", "LBP"] as const)
          .map((c) => ({
            currency: c,
            amount:
              (repayFillTotals.find((t) => t.currency === c)?.amount ?? 0) +
              (c === "USD" ? repayExtraUsd : repayExtraLbp),
          }))
          .filter((t) => t.amount > 0)
      : repayFillTotals;
  const repayDiscountFillKey = `${repayFillKey}|discount:${repayAppliedDiscountUsd}:${repayAppliedDiscountLbp}|extra:${repayExtraUsd}:${repayExtraLbp}`;
  const repayWaiveTotals = repayUsesTicks
    ? repayTickedTotals(
        repayTickedUsd - repayAppliedDiscountUsd,
        repayTickedLbp - repayAppliedDiscountLbp,
        repayRemainingDueUsd,
        repayRemainingDueLbp,
      )
    : undefined;
  // LIRA-372 — the Discount's room per currency: min($5 / 450,000 LBP,
  // due), the payment box's `adjust.discount.max` (it shows "Capped to max").
  const repayDiscountRoom = {
    USD: settleDiscountRoom("USD", dueUsd),
    LBP: settleDiscountRoom("LBP", dueLbp),
  };

  // LIRA-318 (owner decision 2026-10-13, review follow-up) — the forgive
  // never moves the payment, so a payment that already covers what is
  // ticked (or the whole due, with no picker) plus a forgive would forgive
  // money the client paid: the excess would tick unticked items or become
  // change / account credit. Confirm is blocked then, with a hint naming the
  // payment to type. Measured on what is TENDERED (change not netted out),
  // through the same conversion as the reduction (`computeRepaymentReduction`
  // — over-reduction lands on USD). A genuine overpay with no forgive is
  // unaffected (LIRA-313 change box).
  const repayForgiveApplied =
    repayMode === "repay" &&
    (repayAppliedDiscountUsd > 0.004 || repayAppliedDiscountLbp > 0.5);
  const repayForgiveCapUsd = repayUsesTicks
    ? (repayWaiveTotals?.find((t) => t.currency === "USD")?.amount ?? 0)
    : repayRemainingDueUsd;
  const repayForgiveCapLbp = repayUsesTicks
    ? (repayWaiveTotals?.find((t) => t.currency === "LBP")?.amount ?? 0)
    : repayRemainingDueLbp;
  const repayForgiveBlocked = (() => {
    if (!repayForgiveApplied) return false;
    const rate = repayModalRate ?? EXCHANGE_RATE;
    if (!(Number.isFinite(rate) && rate > 0)) return false;
    const lines = repayPaymentLines.filter((l) => l.amount > 0);
    const { reduceUsd } = computeRepaymentReduction({
      paidUsd: lines
        .filter((l) => l.currencyCode === "USD")
        .reduce((s, l) => s + l.amount, 0),
      paidLbp: lines
        .filter((l) => l.currencyCode === "LBP")
        .reduce((s, l) => s + l.amount, 0),
      returnedUsd: 0,
      returnedLbp: 0,
      dueUsd: repayForgiveCapUsd,
      dueLbp: repayForgiveCapLbp,
      rate,
    });
    return reduceUsd - repayForgiveCapUsd > 0.005;
  })();
  const repayForgiveHint = (() => {
    if (!repayForgiveBlocked) return undefined;
    const rate = repayModalRate ?? EXCHANGE_RATE;
    const fmtMix = (usd: number, lbp: number) =>
      [
        usd > 0.004 || lbp <= 0.5 ? `$${usd.toFixed(2)}` : "",
        lbp > 0.5 ? `${formatNumber(Math.round(lbp))} LBP` : "",
      ]
        .filter(Boolean)
        .join(" + ");
    const lineCcys = new Set(
      repayPaymentLines.filter((l) => l.amount > 0).map((l) => l.currencyCode),
    );
    // In the payment's own currency when it is a single one.
    const target =
      lineCcys.size === 1 && lineCcys.has("LBP")
        ? `${formatNumber(Math.round(repayForgiveCapLbp + repayForgiveCapUsd * rate))} LBP`
        : lineCcys.size === 1 && lineCcys.has("USD")
          ? `$${(repayForgiveCapUsd + repayForgiveCapLbp / rate).toFixed(2)}`
          : fmtMix(repayForgiveCapUsd, repayForgiveCapLbp);
    return t("forgive.lowerPaymentHint", {
      target,
      forgive: fmtMix(repayAppliedDiscountUsd, repayAppliedDiscountLbp),
    });
  })();

  const repayPlan = (() => {
    if (!repayHasPicker || repayTargets.length === 0) return null;
    const f = computeRepayFigures();
    if (!Number.isFinite(f.reduceUsd) || !Number.isFinite(f.reduceLbp)) {
      return null;
    }
    // LIRA-318 — with a forgive, nothing beyond the ticked sum is fed to
    // the plan, so the ticks never change by themselves (Confirm is blocked
    // over it anyway — `repayForgiveBlocked`).
    const fillUsd =
      repayGrossFillTotals?.find((t) => t.currency === "USD")?.amount ?? 0;
    const fillLbp =
      repayGrossFillTotals?.find((t) => t.currency === "LBP")?.amount ?? 0;
    const reductionUsd =
      f.reduceUsd + repayAppliedDiscountUsd + repayCreditUseUsd;
    const reductionLbp =
      f.reduceLbp + repayAppliedDiscountLbp + repayCreditUseLbp;
    return planRepaymentTargets({
      items: repayOpenItems,
      ticked: repayTargets,
      reductionUsd: repayForgiveApplied
        ? Math.min(reductionUsd, fillUsd)
        : reductionUsd,
      reductionLbp: repayForgiveApplied
        ? Math.min(reductionLbp, fillLbp)
        : reductionLbp,
      rate: f.conversionRate,
    });
  })();
  // What is ticked on screen and sent: the cashier's ticks, then the
  // amount's own (`auto`).
  const repaySentTargets: DebtItemRef[] = repayPlan?.targets ?? repayTargets;
  const toggleRepayTarget = (item: OpenDebtItem) => {
    // A tick change starts from what the cashier SEES ticked (auto ticks
    // included) and resets the amount to the new ticked sum (decision 2).
    const shown = repaySentTargets.map((t) => ({ kind: t.kind, id: t.id }));
    const isShown = shown.some((t) => t.kind === item.kind && t.id === item.id);
    setRepayTargets(
      isShown
        ? shown.filter((t) => !(t.kind === item.kind && t.id === item.id))
        : [...shown, { kind: item.kind, id: item.id }],
    );
    setRepayFillKey((k) => k + 1);
  };
  const clearRepayTargets = () => {
    setRepayTargets([]);
    setRepayFillKey((k) => k + 1);
  };

  // LIRA-304 (spec FR-010) — "Goes to": where this repayment's cash lands,
  // computed by the SAME calculation the server posts with
  // (`allocateRepayment`, with the same targets). Shown when part of it goes
  // to the primary system's cash drawer, or (LIRA-308 decision 6) when
  // change goes to the customer's account as credit.
  const repayPreview = (() => {
    // No listed items still shows an account-credit line (decision 6);
    // routing then has nothing to route.
    if (repayMode !== "repay") return null;
    const f = computeRepayFigures();
    if (!Number.isFinite(f.reduceUsd) || !Number.isFinite(f.reduceLbp)) {
      return null;
    }
    // LIRA-371 — the shared cash test (same rule, one definition).
    const isCash = (code: string): boolean => isGeneralCash(code, methods);
    const appliedUsd = Math.max(0, f.paidUSD - f.returnedUsd);
    const appliedLbp = Math.max(0, f.paidLBP - f.returnedLbp);
    const cashOf = (ccy: string) =>
      f.validLines
        .filter((l) => l.currencyCode === ccy && isCash(l.method))
        .reduce((sum, l) => sum + l.amount, 0);
    const cashUsd = Math.min(cashOf("USD"), appliedUsd);
    const cashLbp = Math.min(cashOf("LBP"), appliedLbp);
    const result = allocateRepayment({
      items: repayOpenItems,
      targets: repaySentTargets,
      // LIRA-347 D2 — the credit used pays items too (same as the server).
      reductionUsd: f.reduceUsd + repayCreditUseUsd,
      reductionLbp: f.reduceLbp + repayCreditUseLbp,
      appliedUsd,
      appliedLbp,
      cashUsd,
      cashLbp,
      rate: f.conversionRate,
    });
    // LIRA-308 decision 6 — change sent to the customer's account (the
    // existing CUSTOMER_ACCOUNT change leg the server books as credit).
    const creditOf = (ccy: string) =>
      repayReturnLegs
        .filter(
          (l) => l.currencyCode === ccy && l.method === "CUSTOMER_ACCOUNT",
        )
        .reduce((sum, l) => sum + l.amount, 0);
    const creditUsd = creditOf("USD");
    const creditLbp = creditOf("LBP");
    // LIRA-371 — the choice applies when the DEFAULT allocation routes cash
    // to the system cash drawer (same function the server checks).
    const choiceApplies = repaymentRoutesToSystemDrawer(result);
    const routed = choiceApplies && repayCashDrawer !== "GENERAL";
    if (!choiceApplies && creditUsd <= 0 && creditLbp <= 0) return null;
    const fmt = (usd: number, lbp: number): string =>
      [
        usd > 0.004 ? `$${usd.toFixed(2).replace(/\.00$/, "")}` : "",
        lbp > 0.5 ? `${formatNumber(Math.round(lbp))} LBP` : "",
      ]
        .filter(Boolean)
        .join(" + ");
    // Cash physically left in General: the cash taken in, less cash change
    // handed back, less what moves to the primary cash drawer. (Change sent
    // to the account stays in the drawer.)
    const cashBackOf = (ccy: string) =>
      repayReturnLegs
        .filter((l) => l.currencyCode === ccy && isCash(l.method))
        .reduce((sum, l) => sum + l.amount, 0);
    // GENERAL keeps all of it in General (change still leaves General,
    // owner 2026-11-05).
    const movedUsd = routed ? result.routedUsd : 0;
    const movedLbp = routed ? result.routedLbp : 0;
    const systemDrawer: "OMT_System" | "Whish_System" =
      repayOpenItems.find((i) => i.primaryDrawer)?.primaryDrawer ===
      "Whish_System"
        ? "Whish_System"
        : "OMT_System";
    return {
      choiceApplies,
      systemDrawer,
      systemLabel:
        systemDrawer === "Whish_System"
          ? t("repay.whishCashDrawer")
          : t("repay.omtCashDrawer"),
      systemText: routed ? fmt(result.routedUsd, result.routedLbp) : "",
      generalText: choiceApplies
        ? fmt(
            Math.max(0, cashOf("USD") - cashBackOf("USD") - movedUsd),
            Math.max(0, cashOf("LBP") - cashBackOf("LBP") - movedLbp),
          )
        : "",
      creditText: fmt(creditUsd, creditLbp),
    };
  })();

  const handleProcessRepayment = async () => {
    if (!selectedClient) return;
    // LIRA-401 — a write is already in flight: never send a second one.
    if (repaySubmittingRef.current) return;

    // LIRA-318 — Confirm is disabled over this; never submit it anyway.
    if (repayForgiveBlocked) return;

    const validLines = repayPaymentLines.filter((l) => l.amount > 0);
    // LIRA-347 D2 — a repayment wholly from the client's credit moves no
    // money: no payment line needed.
    if (
      validLines.length === 0 &&
      !(repayMode === "repay" && repayUsesCredit)
    ) {
      alert(t("repay.enterAmount"));
      return;
    }

    // Compute USD and LBP totals from payment lines
    const paidUSD = validLines
      .filter((l) => l.currencyCode === "USD")
      .reduce((s, l) => s + l.amount, 0);
    const paidLBP = validLines
      .filter((l) => l.currencyCode === "LBP")
      .reduce((s, l) => s + l.amount, 0);

    // Map frontend PaymentLine[] → backend leg format (include OUT return leg
    // if present — repayment only; a cash-out is a payout and never carries
    // change legs, see the cash-out branch below).
    const paymentLegs = toCamelLegs(validLines, repayReturnLegs);

    // CASH OUT (opened via the panel's Cash Out button): the shop pays the
    // client their credit. Books a POSITIVE ledger entry PER CURRENCY and
    // DEBITS the drawers (debt:cash-out). Routing it through addRepayment
    // doubled the credit and moved the till the wrong way; deciding by the
    // converted net total misclassified mixed positions (USD credit + LBP
    // debt nets to ~0).
    if (repayMode === "cashout") {
      // `api.cashOut` (the dual-mode adapter below) already branches IPC vs
      // REST internally via `ipcOrHttp` — no transport gate needed here
      // (rule 19; BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §2 bug 10). A raw
      // `window.api` truthiness check blocked cash-out in the browser even
      // though the REST route (`POST /api/debts/cash-out`) is live.
      // Allocate the payout against the PER-CURRENCY credit; a remainder in
      // one currency settles the other's credit at the modal rate (paying an
      // LBP credit out in USD is legitimate). LIRA-313 (owner decision
      // 2026-10-12): paying out MORE than the credit is allowed — what is
      // left after clearing the credit is sent in its own tender currency
      // and the server books it as the client's debt.
      const cashOutRate = repayModalRate ?? EXCHANGE_RATE;
      const rateNeeded = paidLBP > 0 || creditLbp > 0;
      if (rateNeeded && !(Number.isFinite(cashOutRate) && cashOutRate > 0)) {
        alert(t("repay.rateMissingCashOut"));
        return;
      }
      // Kept change (payer "payout", owner decision 2026-10-07): the sheet
      // reports a small shortfall (e.g. $101 handed out of a $101.12
      // credit) only for a single-currency credit. The credit then clears
      // IN FULL — the shortfall is shop profit, not credit left behind — and
      // the server checks lines = credit − kept (resolveKeptChange).
      const cashOutKeptUsd = repayKeptChange?.usd ?? 0;
      const cashOutKeptLbp = repayKeptChange?.lbp ?? 0;
      const hasCashOutKept = cashOutKeptUsd > 0 || cashOutKeptLbp > 0;
      let outUsd = Math.min(paidUSD, creditUsd);
      let outLbp = Math.min(paidLBP, creditLbp);
      let leftUsd = paidUSD - outUsd;
      let leftLbp = paidLBP - outLbp;
      if (leftUsd > 0 && outLbp < creditLbp) {
        const lbpTaken = Math.min(creditLbp - outLbp, leftUsd * cashOutRate);
        outLbp += lbpTaken;
        leftUsd -= lbpTaken / cashOutRate;
      }
      if (leftLbp > 0 && outUsd < creditUsd) {
        const usdTaken = Math.min(creditUsd - outUsd, leftLbp / cashOutRate);
        outUsd += usdTaken;
        leftLbp -= usdTaken * cashOutRate;
      }
      if (hasCashOutKept) {
        outUsd = creditUsd;
        outLbp = creditLbp;
      } else {
        // LIRA-313 — paid out beyond the whole credit: the server books
        // this part (per currency) as the client's debt.
        if (leftUsd > 0.005) outUsd += Math.round(leftUsd * 100) / 100;
        if (leftLbp > 0.5) outLbp += Math.round(leftLbp);
      }
      repaySubmittingRef.current = true;
      setRepaySubmitting(true);
      try {
        // ONE payload (rule 22). Payout lines only — a payout never carries
        // OUT legs (the server refuses them), so the return-leg state is
        // not read here. The rate is ALWAYS sent: the server reconciles the
        // lines at it, and without it a cross-currency cash-out converted at
        // the sheet's buy rate would be checked at the sell rate.
        const result = await api.cashOut(
          {
            clientId: selectedClient.id,
            amountUSD: outUsd,
            amountLBP: outLbp,
            payments: toCamelLegs(validLines, []),
            note: repayNote,
            ...(Number.isFinite(cashOutRate) && cashOutRate > 0
              ? { tender_exchange_rate: cashOutRate }
              : {}),
            ...(hasCashOutKept
              ? { keptChangeUSD: cashOutKeptUsd, keptChangeLBP: cashOutKeptLbp }
              : {}),
            ...(repayTransactionTime
              ? { transaction_time: repayTransactionTime }
              : {}),
          },
          idempotencyOpts(repayIdempotencyKey),
        );
        if (result.success) {
          appEvents.emit("notification:show", "Cash out processed!", "success");
          // LIRA-212 Tier A: let TopBar's session balance badge refresh live.
          appEvents.emit("debt:changed");
          setShowRepaymentModal(false);
          setRepayPaymentLines([]);
          setRepayKeptChange(null);
          setRepayReturnLegs([]);
          setRepayNote("");
          setRepayTransactionTime(undefined);
          await loadDebtors();
          loadHistory(selectedClient.id);
          loadLedgerBalance(selectedClient.id);
        } else {
          alert("Error: " + result.error);
        }
      } catch (error) {
        logger.error("Cash out failed", { error });
        // LIRA-247: a thrown ApiError (e.g. a web 403 role refusal) used to
        // be discarded here in favor of this hardcoded string.
        alert(getApiErrorMessage(error, "Failed to process cash out"));
      } finally {
        repaySubmittingRef.current = false;
        setRepaySubmitting(false);
      }
      return;
    }

    // REPAYMENT — reduce the debt PER CURRENCY: USD paid settles USD debt,
    // LBP paid settles LBP debt, and only the cross-currency remainder is
    // converted (LBP→USD keeps the documented smart-rounding). Converting
    // everything into one USD figure used to leave offsetting USD-credit /
    // LBP-debt residues on clients who paid across currencies.
    const conversionRate = repayModalRate ?? EXCHANGE_RATE;
    // CQ-10: gate on the DISCOUNT-ADJUSTED remaining due — the reduction call
    // below uses the same adjusted figures, so this must match.
    const needsConversion =
      paidLBP > repayRemainingDueLbp ||
      (paidUSD > repayRemainingDueUsd && repayRemainingDueLbp > 0);
    if (
      needsConversion &&
      !(Number.isFinite(conversionRate) && conversionRate > 0)
    ) {
      alert(t("repay.rateMissingCross"));
      return;
    }

    // Change handed back to the customer (OUT/return legs) per currency. Netted
    // out of the debt reduction so an overpayment is not counted twice —
    // returned as change AND cleared from the debt (see repaymentReduction.ts).
    // Kept change (T3) behaves like a return for the REDUCTION math — the
    // kept extra must not shrink the debt (it is shop profit, not client
    // credit) — but no OUT legs exist, so the drawer keeps it.
    //
    // `keptUsd`/`keptLbp` (rounded, for the profit stamp below) vs
    // `keptUsdExact`/`keptLbpExact` (for the reduction math) are
    // deliberately different figures — see resolveKeptChangeForReduction's
    // doc. Feeding the ROUNDED figure into this cross-currency netting was
    // owner note #8's bug (2026-09-23): a $0.06-vs-$0.0562 rounding left a
    // client's debt short by 340 LBP after a repayment that should have
    // cleared it exactly.
    const { keptUsd, keptLbp, reduceUsd, reduceLbp } = computeRepayFigures();

    if (!Number.isFinite(reduceUsd) || !Number.isFinite(reduceLbp)) {
      alert(t("repay.computeFailed"));
      return;
    }

    const hasDiscount =
      repayAppliedDiscountUsd > 0 || repayAppliedDiscountLbp > 0;
    const discountFields = hasDiscount
      ? {
          discount: {
            amount_usd: repayAppliedDiscountUsd,
            amount_lbp: repayAppliedDiscountLbp,
            ...(repayDiscountReason.trim()
              ? { reason: repayDiscountReason.trim() }
              : {}),
          },
        }
      : {};
    // LIRA-413 — the settle Extra, per currency (`addRepaymentSchema`).
    const extraFields = {
      ...(repayExtraUsd > 0 ? { extra_usd: repayExtraUsd } : {}),
      ...(repayExtraLbp > 0 ? { extra_lbp: repayExtraLbp } : {}),
    };

    repaySubmittingRef.current = true;
    setRepaySubmitting(true);
    try {
      const keptFields =
        keptUsd > 0 || keptLbp > 0
          ? { keptChangeUSD: keptUsd, keptChangeLBP: keptLbp }
          : {};
      // ONE payload for both transports. This was a `window.api ? … : …` gate
      // whose two branches had drifted into different field names — the IPC
      // side sent clientId/amountUSD/amountLBP/userId, the REST side sent
      // client_id/amount_usd/amount_lbp/user_id. `addRepaymentSchema` is
      // shared by both routes and speaks camelCase, so on the web `clientId`
      // arrived undefined and Zod refused the whole repayment with
      // "Invalid input: expected number, received undefined" — a modal the
      // operator had already filled in, rejected for a reason naming no
      // field. (amountUSD/amountLBP default to 0 in the schema, so clientId
      // is the one that surfaced.) The adapter already picks the transport;
      // the component must not choose the shape (rule 19).
      const result = await api.addRepayment(
        {
          clientId: selectedClient.id,
          amountUSD: reduceUsd,
          amountLBP: reduceLbp,
          payments: paymentLegs,
          // LIRA-366: on a repayment (money in) the Note box is the cashier's
          // typed note. A cash-out (money out, above) keeps the plain `note`.
          typedNote: repayNote,
          // Always sent (not only after an edit): with kept change the server
          // reconciles the lines at this rate, and the reduction above was
          // computed at it (buy side) — the sell-rate fallback would falsely
          // refuse a cross-currency repayment.
          ...(Number.isFinite(conversionRate) && conversionRate > 0
            ? { tender_exchange_rate: conversionRate }
            : {}),
          ...keptFields,
          ...discountFields,
          ...extraFields,
          // LIRA-304 — the items the cashier ticked (the server re-checks
          // them); LIRA-308 — then the ones the amount ticked itself (`auto`).
          ...(repaySentTargets.length > 0 ? { targets: repaySentTargets } : {}),
          // LIRA-347 D1 — days were picked: the server refuses (nothing
          // written) if the ticked items no longer owe what was shown. The
          // figure comes from the ONE shared function the server uses.
          ...(repayDayPlan && repaySentTargets.length > 0
            ? { expectedOwed: ownTargetsOpen(repayOpenItems, repaySentTargets) }
            : {}),
          // LIRA-347 D2 — "Use credit".
          ...(repayCreditUseUsd > 0 ? { creditUseUSD: repayCreditUseUsd } : {}),
          ...(repayCreditUseLbp > 0 ? { creditUseLBP: repayCreditUseLbp } : {}),
          // LIRA-371 — only when the choice is shown (rule 22: one payload).
          ...(repayPreview?.choiceApplies
            ? { cashDrawer: repayCashDrawer }
            : {}),
          ...(repayTransactionTime
            ? { transaction_time: repayTransactionTime }
            : {}),
          ...(user?.id != null ? { userId: user.id } : {}),
        },
        idempotencyOpts(repayIdempotencyKey),
      );

      if (result.success) {
        appEvents.emit(
          "notification:show",
          hasDiscount
            ? t("repay.processedWithDiscount", {
                discount: `$${repayAppliedDiscountUsd.toFixed(2)}${
                  repayAppliedDiscountLbp > 0
                    ? ` + ${formatNumber(repayAppliedDiscountLbp)} LBP`
                    : ""
                }`,
              })
            : t("repay.processed"),
          "success",
        );
        // LIRA-212 Tier A: let TopBar's session balance badge refresh live.
        appEvents.emit("debt:changed");
        setShowRepaymentModal(false);
        setRepayPaymentLines([]);
        setRepayKeptChange(null);
        setRepayCashDrawer("SYSTEM");
        setRepayReturnLegs([]);
        setRepayNote("");
        setRepayTransactionTime(undefined);
        setRepayDiscountReport([]);
        setRepayExtraReport([]);
        setRepayDiscountReason("");

        // Reload debtors list
        await loadDebtors();

        // Keep the client selected while EITHER currency has an open balance
        // (debt or credit). The old check compared the USD-CONVERTED net
        // (getClientTotal) to 0.01, which deselected a mixed client whose
        // remaining debt was masked by the other currency's credit — and any
        // client left holding a credit — then auto-select jumped to a
        // different client right after the operator acted on this one.
        // `api.getClientBalance` is the dual-mode adapter (rule 19) — both
        // branches here agreed today (raw balance check vs the converted
        // debt-total fallback), which is exactly the shape that drifted for
        // the repayment payload itself (see addRepayment's comment above).
        let stillOpen = true;
        const balRes = await api.getClientBalance(selectedClient.id);
        if (balRes.success && balRes.data) {
          stillOpen =
            Math.abs(balRes.data.balance_usd) > 0.01 ||
            Math.abs(balRes.data.balance_lbp) > 0.5;
        } else {
          stillOpen = (await api.getClientDebtTotal(selectedClient.id)) > 0.01;
        }

        if (stillOpen) {
          // Client still has an open balance, reload their history
          loadHistory(selectedClient.id);
          loadLedgerBalance(selectedClient.id);
        } else {
          // Client's account is fully closed, deselect them
          setSelectedClient(null);
          setHistory([]);
        }
      } else {
        alert("Error: " + result.error);
      }
    } catch (error) {
      logger.error("Operation failed", { error });
      // LIRA-247: surface the server's real refusal reason instead of this
      // hardcoded string (a thrown ApiError is a plain object, not an Error).
      alert(getApiErrorMessage(error, "Failed to process repayment"));
    } finally {
      repaySubmittingRef.current = false;
      setRepaySubmitting(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Excel Import — execute the actual import to backend
  // ---------------------------------------------------------------------------
  const executeImport = useCallback(
    async (clients: ImportClient[]) => {
      setShowCleanup(false);
      setParsedClients(null);
      setIsImporting(true);

      try {
        // Filter out clients with no debt entries
        const clientsWithEntries = clients.filter((c) => c.entries.length > 0);
        const skippedEmpty = clients.length - clientsWithEntries.length;

        if (clientsWithEntries.length === 0) {
          alert(t("import.noClientsWithEntries"));
          setIsImporting(false);
          return;
        }

        const clients_ = clientsWithEntries;
        const totalEntries = clients_.reduce((s, c) => s + c.entries.length, 0);
        const withoutPhone = clients_.filter((c) => !c.phone).length;

        if (
          !confirm(
            [
              t("import.finalConfirm.title"),
              t("import.finalConfirm.clients", {
                count: clients_.length,
                withoutPhone,
              }),
              ...(skippedEmpty > 0
                ? [t("import.finalConfirm.skipped", { count: skippedEmpty })]
                : []),
              t("import.finalConfirm.entries", { count: totalEntries }),
              "",
              t("import.finalConfirm.proceed"),
            ].join("\n"),
          )
        ) {
          setIsImporting(false);
          return;
        }

        // Through the adapter, not `window.api` — this was the last raw IPC call
        // on the import path, and it is why importing in a browser died with
        // "Cannot read properties of undefined (reading 'clients')": `window.api`
        // does not exist there. The adapter picks IPC on desktop and the REST
        // route on web (rule 19a).
        const result = await api.importClientDebts(clients_);

        if (result.success && result.result) {
          const r = result.result;
          alert(
            `Import Complete!\n\n` +
              `\u2022 Clients created: ${r.clientsCreated}\n` +
              `\u2022 Clients already existed: ${r.clientsSkipped}\n` +
              `\u2022 Clients discarded (no phone): ${r.clientsDiscarded}\n` +
              `\u2022 Debt entries imported: ${r.entriesImported}\n` +
              (r.duplicatesSkipped > 0
                ? `\u2022 Duplicates skipped (already imported): ${r.duplicatesSkipped}\n`
                : "") +
              (r.errors.length > 0
                ? `\n\u26A0\uFE0F ${r.errors.length} errors occurred. Check console for details.`
                : ""),
          );
          if (r.errors.length > 0) {
            logger.error("Import errors:", { errors: r.errors });
          }
          loadDebtors();
          // Imported rows are also Debts-page account writes (reviewer finding
          // — minor #3): if the active session's client is among them, the
          // TopBar balance badge (LIRA-212 Tier A) must not stay stale until
          // the next sale or manual reload.
          appEvents.emit("debt:changed");
        } else {
          alert("Import failed: " + (result.error ?? "Unknown error"));
        }
      } catch (err) {
        // LIRA-247: `String(err)` on a thrown ApiError (a plain object, not an
        // Error) stringifies to "[object Object]", hiding the real refusal —
        // the same trap this file's other catches already guard against.
        logger.error("Excel import failed", { error: err });
        alert("Failed to import: " + getApiErrorMessage(err, "Unknown error"));
      } finally {
        setIsImporting(false);
      }
    },
    [t],
  );

  // ---------------------------------------------------------------------------
  // Excel Export — every client with account history, in the import template
  // ---------------------------------------------------------------------------
  const handleExportExcel = useCallback(async () => {
    setIsExporting(true);
    try {
      const clients = await loadAccountsForExport(apiRef.current);

      if (clients.length === 0) {
        alert(t("export.noAccounts"));
        return;
      }

      // Loaded on demand: the styled-Excel library is only needed here.
      const {
        buildDebtExportWorkbook,
        debtExportHeadings,
        writeDebtExportFile,
      } = await import("../../utils/debtExcelWorkbook");
      const buf = writeDebtExportFile(
        buildDebtExportWorkbook(clients, debtExportHeadings(t)),
      );
      const now = new Date();
      const day = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0"),
      ].join("-");
      saveAs(
        new Blob([buf], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        `accounts-${day}.xlsx`,
      );
    } catch (err) {
      logger.error("Excel export failed", { error: err });
      alert("Failed to export: " + getApiErrorMessage(err, "Unknown error"));
    } finally {
      setIsExporting(false);
    }
  }, [t]);

  // ---------------------------------------------------------------------------
  // Excel Import — parse file and show cleanup modal if needed
  // ---------------------------------------------------------------------------

  /** Normalise a phone string: keep digits only (strip /, spaces, etc.) */
  const normalizePhone = (raw: string): string => {
    if (!raw) return "";
    return String(raw).replace(/\D/g, "").trim();
  };

  /**
   * Footer rows in the ledger template carry summed amounts, not real
   * transactions: column A reads "TOTAL ON ACCOUNT", column F reads
   * "TOTAL PAID", and below them sit "Balance Remaining" rows. They must
   * never be imported as debts/payments. Detect them by the marker text in
   * the row's date/label cell — real entries only ever hold a date there.
   */
  const isSummaryRowLabel = (val: unknown): boolean => {
    const s = String(val ?? "")
      .toLowerCase()
      .trim();
    return s.includes("total") || s.includes("balance");
  };

  const handleImportFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      setIsImporting(true);
      try {
        const arrayBuffer = await file.arrayBuffer();
        const workbook = XLSX.read(arrayBuffer, {
          type: "array",
          cellDates: true,
          raw: true,
        });

        // Handwritten ledger sheets don't carry a trustworthy per-row date
        // (inconsistently formatted, sometimes mistyped). Stamp every entry
        // with yesterday's date so bulk-imported history never shows up
        // under "today" on the dashboard. A file made by our own Export
        // carries a marker and real dates: its rows keep their own time
        // (an empty or unreadable date cell still falls back to yesterday).
        const importDate = new Date(
          Date.now() - 24 * 60 * 60 * 1000,
        ).toISOString();
        const fromOurExport = isLiraTekAccountsExport(workbook);
        const rowDate = (cell: unknown): string =>
          (fromOurExport ? exportedRowDate(cell) : null) ?? importDate;

        type ImportEntryLocal = {
          date: string | null;
          amount_usd: number;
          amount_lbp: number;
          description: string;
          type: "debt" | "payment";
        };

        // ---------------------------------------------------------------
        // Parse "list name" sheet (master client list)
        // ---------------------------------------------------------------
        const listNameClients: ListNameEntry[] = [];
        const listNameSheet =
          workbook.Sheets[
            workbook.SheetNames.find((s) => s.toLowerCase() === "list name") ??
              ""
          ];
        if (listNameSheet) {
          const listRows: unknown[][] = XLSX.utils.sheet_to_json(
            listNameSheet,
            { header: 1, defval: "", raw: true },
          );
          // Each row: col A (or B) = name, col B (or C/D) = phone
          // Skip header row if present
          const startRow =
            listRows.length > 0 &&
            String(listRows[0][0] ?? "")
              .toLowerCase()
              .includes("name")
              ? 1
              : 0;
          for (let r = startRow; r < listRows.length; r++) {
            const row = listRows[r];
            if (!row) continue;
            const name = String(row[0] ?? "").trim();
            if (!name) continue;
            // Col B = phone number
            const phoneVal = String(row[1] ?? "").trim();
            const phone =
              phoneVal && /\d/.test(phoneVal) ? normalizePhone(phoneVal) : "";
            listNameClients.push({ name, phone });
          }
        }

        // ---------------------------------------------------------------
        // Parse individual client pages
        // ---------------------------------------------------------------
        const pages: ParsedClientPage[] = [];

        for (const sheetName of workbook.SheetNames) {
          if (sheetName.toLowerCase() === "list name") continue;
          if (
            sheetName.startsWith("NAME (") ||
            sheetName === "Sheet1" ||
            sheetName === "Sheet2"
          )
            continue;

          const sheet = workbook.Sheets[sheetName];
          if (!sheet) continue;

          const rows: unknown[][] = XLSX.utils.sheet_to_json(sheet, {
            header: 1,
            defval: "",
            raw: true,
          });

          if (rows.length < 3) continue;

          // Row 0: fixed layout — A=label, B=client name, C="mobile #", D=phone
          let clientName = sheetName.trim();
          let clientPhone = "";

          const row0 = rows[0];
          if (row0) {
            const nameVal = String(row0[1] ?? "").trim();
            if (nameVal) clientName = nameVal;

            const phoneVal = String(row0[3] ?? "").trim();
            if (phoneVal) clientPhone = normalizePhone(phoneVal);
          }

          const entries: ImportEntryLocal[] = [];

          for (let r = 2; r < rows.length; r++) {
            const row = rows[r];
            if (!row || row.length === 0) continue;

            const leftDate = row[0];
            const leftUsd = row[1];
            const leftLbp = row[2];
            const leftDesc = row[3];

            const leftUsdVal =
              typeof leftUsd === "number"
                ? leftUsd
                : parseFloat(String(leftUsd ?? "0").replace(/,/g, "")) || 0;
            const leftLbpVal =
              typeof leftLbp === "number"
                ? leftLbp
                : parseFloat(String(leftLbp ?? "0").replace(/,/g, "")) || 0;

            if (
              (leftUsdVal > 0 || leftLbpVal > 0) &&
              !isSummaryRowLabel(leftDate)
            ) {
              entries.push({
                date: rowDate(leftDate),
                amount_usd: leftUsdVal,
                amount_lbp: leftLbpVal,
                description: String(leftDesc ?? "").trim(),
                type: "debt",
              });
            }

            const rightDate = row[5];
            const rightUsd = row[6];
            const rightLbp = row[7];
            const rightDesc = row[8];

            const rightUsdVal =
              typeof rightUsd === "number"
                ? rightUsd
                : parseFloat(String(rightUsd ?? "0").replace(/,/g, "")) || 0;
            const rightLbpVal =
              typeof rightLbp === "number"
                ? rightLbp
                : parseFloat(String(rightLbp ?? "0").replace(/,/g, "")) || 0;

            if (
              (rightUsdVal > 0 || rightLbpVal > 0) &&
              !isSummaryRowLabel(rightDate)
            ) {
              entries.push({
                date: rowDate(rightDate),
                amount_usd: rightUsdVal,
                amount_lbp: rightLbpVal,
                description: String(rightDesc ?? "").trim(),
                type: "payment",
              });
            }
          }

          pages.push({
            sheetName,
            name: clientName,
            phone: clientPhone,
            entries,
          });
        }

        logger.info("Parsed Excel file", {
          listNameCount: listNameClients.length,
          totalPages: pages.length,
          totalEntries: pages.reduce((s, p) => s + p.entries.length, 0),
        });

        if (pages.length === 0 && listNameClients.length === 0) {
          alert(t("import.noData"));
          setIsImporting(false);
          return;
        }

        // An Export brought back into the shop it came from would add every
        // balance a second time (the imported rows never match the originals).
        if (fromOurExport) {
          const shopBalances = await apiRef.current.getDebtors();
          if (looksLikeSameShop(pages, shopBalances)) {
            alert(
              "These balances are already in this shop.\n\n" +
                "Importing this file would double them, so nothing was imported.",
            );
            setIsImporting(false);
            return;
          }
        }

        // ---------------------------------------------------------------
        // If we have a "list name" sheet, show the validation modal first
        // ---------------------------------------------------------------
        if (listNameClients.length > 0) {
          setValidationListNames(listNameClients);
          setValidationPages(pages);
          setShowValidation(true);
          setIsImporting(false);
        } else {
          // No list name sheet — use legacy flow
          const clients: ImportClient[] = pages.map((p) => ({
            name: p.name,
            phone: p.phone,
            entries: p.entries,
          }));
          const flagged = clients.filter((c) => !c.phone);
          if (flagged.length > 0) {
            setParsedClients(clients);
            setShowCleanup(true);
            setIsImporting(false);
          } else {
            setIsImporting(false);
            executeImport(clients);
          }
        }
      } catch (err) {
        logger.error("Excel import failed", { error: err });
        alert("Failed to parse Excel file: " + String(err));
        setIsImporting(false);
      } finally {
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [executeImport, t],
  );

  const debtorIds = new Set(debtors.map((d) => d.id));
  const listedClients =
    debtFilter === "all"
      ? [...debtors, ...zeroBalanceClients.filter((c) => !debtorIds.has(c.id))]
      : debtors;
  const filteredDebtors = listedClients.filter((d) => {
    const matchesSearch =
      d.full_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      d.phone_number?.includes(searchTerm);

    if (!matchesSearch) return false;

    // A debt is "ongoing" if EITHER currency still has an outstanding
    // balance — a client can owe LBP only (USD 0) and must not be hidden.
    // LBP has no sub-unit, so > 0.5 is effectively >= 1.
    const hasOutstanding =
      Math.abs(d.total_debt_usd) > 0.01 || Math.abs(d.total_debt_lbp) > 0.5;
    if (debtFilter === "ongoing") {
      return hasOutstanding;
    } else if (debtFilter === "closed") {
      return !hasOutstanding;
    }
    return true; // 'all' filter
  });

  // Auto-select first client when filtered list changes
  useEffect(() => {
    if (filteredDebtors.length > 0 && !selectedClient) {
      setSelectedClient(filteredDebtors[0]);
    } else if (filteredDebtors.length === 0) {
      setSelectedClient(null);
    }
  }, [filteredDebtors, selectedClient]);

  return (
    <div className="h-full bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 p-6 flex flex-col gap-6 overflow-hidden animate-in fade-in duration-500">
      {/* Hidden file input for Excel import */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls"
        className="hidden"
        onChange={handleImportFile}
      />

      <PageHeader
        title={t("page.title")}
        actions={
          <div className="flex items-center gap-2">
            <button
              data-testid="debts-add-entry-open"
              onClick={() => {
                setCreditMoveCash(true);
                setShowCreditModal(true);
              }}
              className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-lg font-medium transition-all"
            >
              <Plus size={18} />
              {t("page.addEntry")}
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isImporting}
              className="flex items-center gap-2 bg-slate-700 hover:bg-slate-600 text-white px-4 py-2 rounded-lg font-medium transition-all disabled:opacity-50"
            >
              <Upload size={18} />
              {isImporting ? t("page.importing") : t("page.importExcel")}
            </button>
            <button
              onClick={handleExportExcel}
              disabled={isExporting}
              className="flex items-center gap-2 bg-slate-700 hover:bg-slate-600 text-white px-4 py-2 rounded-lg font-medium transition-all disabled:opacity-50"
            >
              <Download size={18} />
              {isExporting ? t("page.exporting") : t("page.exportExcel")}
            </button>
          </div>
        }
      />

      <div className="flex flex-1 min-h-0 gap-6 overflow-hidden">
        {/* Left: Debtors List */}
        <div className="w-[280px] min-w-[280px] flex flex-col bg-slate-800 rounded-xl border border-slate-700 shadow-xl overflow-hidden">
          <div className="p-4 border-b border-slate-700 space-y-4">
            <div className="relative">
              <Search
                className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400"
                size={18}
              />
              <input
                type="text"
                placeholder={t("page.searchClient")}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-slate-900 border border-slate-600 rounded-lg ps-10 pe-4 py-2 text-white focus:outline-none focus:border-red-500"
              />
            </div>
            {/* New filter dropdown */}
            <div className="mt-4">
              <Select
                value={debtFilter}
                onChange={(value) => {
                  setDebtFilter(value as DebtFilter);
                  setSelectedClient(null); // Reset selected client
                }}
                options={[
                  { value: "ongoing", label: t("filter.ongoing") },
                  { value: "closed", label: t("filter.closed") },
                  { value: "all", label: t("filter.all") },
                ]}
                ringColor="ring-red-500"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-2">
            {filteredDebtors.map((client) => {
              // Per-currency position — coloring BOTH amounts by the USD
              // sign painted a mixed client's LBP debt emerald (as credit)
              // and labeled a pure-LBP creditor "Debtor".
              const rowHasCredit =
                client.total_debt_usd < -0.01 || client.total_debt_lbp < -0.5;
              const rowHasDebt =
                client.total_debt_usd > 0.01 || client.total_debt_lbp > 0.5;
              const isMixed = rowHasCredit && rowHasDebt;
              const isSelected = selectedClient?.id === client.id;
              return (
                <button
                  key={client.id}
                  onClick={() => setSelectedClient(client)}
                  className={`w-full text-start px-3 py-4 rounded-lg border transition-all ${
                    isMixed
                      ? isSelected
                        ? "bg-slate-500/10 border-slate-400/50 shadow-md"
                        : "bg-slate-500/5 border-slate-500/20 hover:bg-slate-500/10"
                      : rowHasCredit
                        ? isSelected
                          ? "bg-emerald-500/10 border-emerald-500/50 shadow-md"
                          : "bg-emerald-500/5 border-emerald-500/20 hover:bg-emerald-500/10"
                        : isSelected
                          ? "bg-red-500/10 border-red-500/50 shadow-md"
                          : "bg-red-500/5 border-red-500/20 hover:bg-red-500/10"
                  }`}
                >
                  <div>
                    <div className="font-bold text-slate-200 truncate">
                      {client.full_name}
                    </div>
                    <div className="flex justify-between items-baseline gap-2 mt-1.5">
                      <span className="text-sm text-slate-400 truncate min-w-0">
                        {client.phone_number || t("page.noPhone")}
                      </span>
                      <span className="flex items-baseline gap-2 shrink-0">
                        <span
                          dir="ltr"
                          className={`font-bold text-sm ${
                            client.total_debt_usd < -0.01
                              ? "text-emerald-400"
                              : client.total_debt_usd > 0.01
                                ? "text-red-400"
                                : "text-slate-400"
                          }`}
                        >
                          ${Math.abs(client.total_debt_usd).toFixed(2)}
                        </span>
                        {client.total_debt_lbp !== 0 && (
                          <span
                            dir="ltr"
                            className={`font-bold text-sm ${
                              client.total_debt_lbp < -0.5
                                ? "text-emerald-400"
                                : client.total_debt_lbp > 0.5
                                  ? "text-red-400"
                                  : "text-slate-400"
                            }`}
                          >
                            {formatNumber(Math.abs(client.total_debt_lbp))} LBP
                          </span>
                        )}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
            {filteredDebtors.length === 0 && (
              <div className="text-center text-slate-500 py-8">
                {t("page.noDebtors")}
              </div>
            )}
          </div>
        </div>

        {/* Right: Details & History */}
        <div className="flex-1 flex flex-col bg-slate-800 rounded-xl border border-slate-700 shadow-xl overflow-hidden">
          {selectedClient ? (
            <>
              <div className="px-5 py-3 border-b border-slate-700 bg-slate-800/50">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  {/* Left: Client name & phone number */}
                  <div className="flex items-baseline gap-2 min-w-0">
                    <h2 className="text-xl font-bold text-white">
                      {selectedClient.full_name}
                    </h2>
                    <span className="text-sm text-slate-400">
                      {selectedClient.phone_number || t("page.noPhone")}
                    </span>
                  </div>

                  {/* Center: Balance — each currency carries its OWN sign
                      and color: a client can hold a USD credit AND an LBP
                      debt at the same time (forcing one sign on both once
                      displayed a mixed position as double credit).
                      Debts' own polarity is already correct per the owner's
                      rule (2026-08-10 — "positive account should be green,
                      means shop owes the second party"): netUsd/netLbp
                      NEGATIVE means shop owes the client (see the field
                      comment above), so `-netUsd`/`-netLbp` is the
                      normalized "positive = shop owes" amount the shared
                      helper (`@liratek/ui`) expects. Was a bare strict
                      `< 0`/`<= 0`/`>= 0` with no epsilon (latent bug #2,
                      audit) — an exactly-settled client rendered a red
                      "-$0.00". Now epsilon'd via the shared bucket/colour
                      helpers; the mixed-sign case (one currency shop-owes,
                      the other counterparty-owes) renders neutral rather
                      than guessing which currency should win the border. */}
                  <div
                    className={`flex items-center gap-3 px-4 py-1.5 rounded-xl border whitespace-nowrap ${
                      BALANCE_BORDER_COLOR[
                        combinedBalanceBucket(-netUsd, -netLbp, BALANCE_EPS)
                      ]
                    }`}
                  >
                    <span className="text-xs font-medium text-slate-400 uppercase tracking-wider whitespace-nowrap">
                      {t("page.balance")}
                    </span>
                    {clientDetailsLoading ? (
                      <span className="font-mono text-xl font-bold text-slate-500">
                        …
                      </span>
                    ) : (
                      <span
                        dir="ltr"
                        className={`font-mono text-xl font-bold ${balanceTextColor(-netUsd, BALANCE_EPS)}`}
                      >
                        {netUsd < 0 ? "+" : "-"}${Math.abs(netUsd).toFixed(2)}
                      </span>
                    )}
                    {!clientDetailsLoading && netLbp !== 0 && (
                      <>
                        <span className="text-slate-600 text-lg">|</span>
                        <span
                          dir="ltr"
                          className={`font-mono text-xl font-bold ${balanceTextColor(-netLbp, BALANCE_EPS)}`}
                        >
                          {netLbp < 0 ? "+" : "-"}
                          {formatNumber(Math.abs(netLbp))} LBP
                        </span>
                      </>
                    )}
                  </div>

                  {/* Right: per-side actions. Each button is gated on ITS
                      side having an outstanding amount, so a mixed account
                      renders BOTH — the old single netUsd-picked button left
                      the other side unreachable (and offered "Settle Debt"
                      with zero due to a pure-LBP creditor, where any typed
                      amount booked a repayment that GREW the liability). */}
                  <div className="flex flex-wrap items-center justify-end gap-2 ms-auto">
                    {hasDebt && (
                      <button
                        data-testid="debts-settle-open"
                        onClick={() => {
                          setRepayMode("repay");
                          setRepayPaymentLines([]);
                          setRepayKeptChange(null);
                          setRepayCashDrawer("SYSTEM");
                          setRepayReturnLegs([]);
                          setRepayDiscountReport([]);
                          setRepayExtraReport([]);
                          setRepayDiscountReason("");
                          setShowRepaymentModal(true);
                        }}
                        className="px-4 py-2 rounded-lg text-sm font-bold whitespace-nowrap shadow-lg active:scale-95 transition-all flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-900/20"
                      >
                        <ArrowDownLeft size={16} />
                        {t("page.settleDebt")}
                      </button>
                    )}
                    {hasCredit && (
                      <button
                        data-testid="debts-cashout-open"
                        onClick={() => {
                          setRepayMode("cashout");
                          setRepayPaymentLines([]);
                          setRepayKeptChange(null);
                          setRepayReturnLegs([]);
                          setShowRepaymentModal(true);
                        }}
                        className="px-4 py-2 rounded-lg text-sm font-bold whitespace-nowrap shadow-lg active:scale-95 transition-all flex items-center gap-2 bg-red-600 hover:bg-red-500 text-white shadow-red-900/20"
                      >
                        <ArrowUpRight size={16} />
                        {t("page.cashOut")}
                      </button>
                    )}
                    {/* CQ-10 (D4): standalone write-off — admin-only, pure
                        forgiveness with no cash movement. */}
                    {hasDebt && isAdmin && (
                      <button
                        data-testid="debts-writeoff-open"
                        onClick={() => {
                          setWriteOffAmountUsd("");
                          setWriteOffAmountLbp("");
                          setWriteOffReason("");
                          setShowWriteOffModal(true);
                        }}
                        className="px-4 py-2 rounded-lg text-sm font-bold whitespace-nowrap shadow-lg active:scale-95 transition-all flex items-center gap-2 bg-slate-700 hover:bg-slate-600 text-slate-200"
                        title={t("page.writeOffTitle")}
                      >
                        <Eraser size={16} />
                        {t("page.writeOff")}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Debt Aging Buckets */}
              {aging &&
                (aging.current.usd > 0 ||
                  aging.current.lbp > 0 ||
                  aging.days_31_60.usd > 0 ||
                  aging.days_31_60.lbp > 0 ||
                  aging.days_61_90.usd > 0 ||
                  aging.days_61_90.lbp > 0 ||
                  aging.over_90.usd > 0 ||
                  aging.over_90.lbp > 0) && (
                  <div className="px-5 py-2 border-b border-slate-700 bg-slate-800/30">
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <Clock size={12} className="text-slate-500" />
                      <span className="text-[10px] font-medium text-slate-500 uppercase tracking-wider">
                        {t("aging.title")}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      <div className="bg-slate-900/50 rounded-lg px-3 py-1.5 border border-green-900/30">
                        <div className="text-[10px] text-green-400 font-medium mb-0.5">
                          {t("aging.current")}
                        </div>
                        <div className="text-xs font-bold text-white">
                          ${aging.current.usd.toFixed(2)}
                        </div>
                        {aging.current.lbp > 0 && (
                          <div className="text-[10px] text-slate-400">
                            {formatNumber(aging.current.lbp)} LBP
                          </div>
                        )}
                      </div>
                      <div className="bg-slate-900/50 rounded-lg px-3 py-1.5 border border-yellow-900/30">
                        <div className="text-[10px] text-yellow-400 font-medium mb-0.5">
                          {t("aging.days_31_60")}
                        </div>
                        <div className="text-xs font-bold text-white">
                          ${aging.days_31_60.usd.toFixed(2)}
                        </div>
                        {aging.days_31_60.lbp > 0 && (
                          <div className="text-[10px] text-slate-400">
                            {formatNumber(aging.days_31_60.lbp)} LBP
                          </div>
                        )}
                      </div>
                      <div className="bg-slate-900/50 rounded-lg px-3 py-1.5 border border-orange-900/30">
                        <div className="text-[10px] text-orange-400 font-medium mb-0.5">
                          {t("aging.days_61_90")}
                        </div>
                        <div className="text-xs font-bold text-white">
                          ${aging.days_61_90.usd.toFixed(2)}
                        </div>
                        {aging.days_61_90.lbp > 0 && (
                          <div className="text-[10px] text-slate-400">
                            {formatNumber(aging.days_61_90.lbp)} LBP
                          </div>
                        )}
                      </div>
                      <div className="bg-slate-900/50 rounded-lg px-3 py-1.5 border border-red-900/30">
                        <div className="text-[10px] text-red-400 font-medium mb-0.5">
                          {t("aging.over_90")}
                        </div>
                        <div className="text-xs font-bold text-white">
                          ${aging.over_90.usd.toFixed(2)}
                        </div>
                        {aging.over_90.lbp > 0 && (
                          <div className="text-[10px] text-slate-400">
                            {formatNumber(aging.over_90.lbp)} LBP
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

              {/* Two Tables Side by Side */}
              {clientDetailsLoading ? (
                <div
                  data-testid="debts-client-loading"
                  className="flex-1 flex items-center justify-center text-slate-400"
                >
                  {t("page.loadingAccount", { name: selectedClient.full_name })}
                </div>
              ) : (
                <div className="flex-1 flex gap-4 p-4 overflow-hidden">
                  {/* Left: Purchases (Debts) */}
                  <div className="flex-1 flex flex-col bg-slate-900/40 rounded-lg border border-slate-700/50 overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-slate-700/50 flex items-center justify-between">
                      <h3 className="text-xs font-bold text-red-400 uppercase tracking-wider">
                        {accountFraming === "mixed"
                          ? t("history.purchasesAndCharges")
                          : accountFraming === "creditor"
                            ? t("history.charges")
                            : t("history.purchases")}
                      </h3>
                      <span className="text-xs text-slate-500">
                        {debtEntries.length}
                      </span>
                    </div>
                    <div className="flex-1 overflow-y-auto">
                      <DataTable
                        columns={[
                          {
                            exportHeader: t("history.date"),
                            header: (
                              <button
                                onClick={toggleDateSort}
                                className="flex items-center gap-1 hover:text-slate-200 transition-colors"
                              >
                                {t("history.date")}
                                {dateSortOrder === "desc" ? (
                                  <ChevronDown
                                    size={14}
                                    className="text-slate-500"
                                  />
                                ) : (
                                  <ChevronUp
                                    size={14}
                                    className="text-slate-500"
                                  />
                                )}
                              </button>
                            ),
                            className: "px-4 py-2 text-xs font-medium",
                          },
                          {
                            header: t("history.note"),
                            className: "px-3 py-2 text-xs font-medium",
                          },
                          {
                            header: t("history.user"),
                            className: "px-3 py-2 text-xs font-medium",
                          },
                          {
                            header: "USD",
                            className: "px-3 py-2 text-xs font-medium text-end",
                          },
                          {
                            header: "LBP",
                            className: "px-3 py-2 text-xs font-medium text-end",
                          },
                        ]}
                        data={debtEntries}
                        exportExcel
                        exportPdf
                        exportDefaultColumns={[
                          t("history.date"),
                          t("history.note"),
                          t("history.user"),
                          "USD",
                          "LBP",
                        ]}
                        exportFilename={statementFile}
                        {...(statementTemplate
                          ? { exportTemplate: statementTemplate }
                          : {})}
                        className="w-full"
                        theadClassName="sticky top-0 bg-slate-900/95 backdrop-blur-sm text-start text-slate-400 border-b border-slate-700/50"
                        tbodyClassName="divide-y divide-slate-700/30"
                        emptyMessage={t("history.noPurchases")}
                        renderRow={(item) => {
                          const isRefunded = Boolean(item.is_refunded);
                          const rowState = ledgerRowState(item, cancelledIds);
                          const amountClass =
                            rowState === "cancellation"
                              ? "text-amber-400"
                              : rowState === "voided"
                                ? "text-slate-500"
                                : item.transaction_type === "CREDIT_DEPOSIT"
                                  ? "text-emerald-400"
                                  : item.transaction_type === "CREDIT_USED"
                                    ? "text-orange-400"
                                    : "text-red-400";
                          const struck =
                            rowState === "voided" ? "line-through" : "";
                          return (
                            <>
                              <tr
                                key={item.id}
                                className={`hover:bg-slate-800/50${isRefunded ? " opacity-50" : ""}`}
                              >
                                <td className="px-4 py-2.5 text-slate-300 text-sm whitespace-nowrap">
                                  {formatDate(
                                    parseDbDate(item.created_at),
                                    SHORT_DATE,
                                  )}
                                  <div className="text-[10px] text-slate-500">
                                    {formatTime(
                                      parseDbDate(item.created_at),
                                      LONG_TIME,
                                    )}
                                  </div>
                                </td>
                                <td className="px-3 py-2.5 text-slate-400 text-sm">
                                  <div
                                    className="flex flex-col gap-1"
                                    data-export-sep=" · "
                                  >
                                    {isRefunded && (
                                      <span className="inline-flex items-center self-start rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
                                        {t("history.refunded")}
                                      </span>
                                    )}
                                    {rowState === "voided" && (
                                      <span className="inline-flex items-center self-start rounded-full bg-slate-700 px-2 py-0.5 text-xs font-medium text-slate-300">
                                        {t("history.voided")}
                                      </span>
                                    )}
                                    {rowState === "cancellation" ? (
                                      <span className="inline-flex items-center self-start px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-400/10 text-amber-400">
                                        {t("history.cancellation")}
                                      </span>
                                    ) : (
                                      item.transaction_type && (
                                        <span
                                          className={`inline-flex items-center self-start px-1.5 py-0.5 rounded text-[10px] font-medium ${ledgerBadgeClass(item.transaction_type)}`}
                                        >
                                          {item.transaction_type ===
                                            "Custom Service Debt" && (
                                            <Briefcase
                                              size={10}
                                              className="me-1"
                                            />
                                          )}
                                          {item.client_details
                                            ? t(
                                                `clientDebt.kind.${item.client_details.kind}`,
                                              )
                                            : ledgerTypeLabel(
                                                item.transaction_type,
                                                t,
                                              )}
                                        </span>
                                      )
                                    )}
                                    <div className="flex items-center gap-1.5">
                                      {item.client_details?.line ? (
                                        <span
                                          data-testid={`debt-line-${item.id}`}
                                          className={`whitespace-normal break-words${rowState === "voided" ? " line-through" : ""}`}
                                        >
                                          {rowState === "cancellation"
                                            ? t("history.cancelledLine", {
                                                line: item.client_details.line,
                                              })
                                            : item.client_details.line}
                                        </span>
                                      ) : item.itemNames &&
                                        item.itemNames.length > 0 ? (
                                        <div className="flex flex-col gap-0.5 text-xs leading-tight">
                                          {item.itemNames.map((name) => (
                                            <div
                                              key={name}
                                              className="whitespace-normal break-words"
                                            >
                                              • {name}
                                            </div>
                                          ))}
                                        </div>
                                      ) : (
                                        <span className="whitespace-normal break-words">
                                          {item.note || "-"}
                                        </span>
                                      )}
                                      {/* LIRA-350 — a details window on
                                          every row. OMT/Whish services keep
                                          their own window (it lists each
                                          drawer leg), a session basket its
                                          basket window; every other row
                                          opens the client details. */}
                                      {item.transaction_id &&
                                      item.transaction_type ===
                                        "Service Debt" ? (
                                        <button
                                          onClick={() =>
                                            loadServiceDebtDetails(
                                              item.transaction_id!,
                                              item.amount_usd,
                                              item.amount_lbp,
                                            )
                                          }
                                          className="shrink-0 p-1 rounded bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 transition-all"
                                          title={t("history.viewTransaction")}
                                        >
                                          <Eye size={13} />
                                        </button>
                                      ) : item.session_id &&
                                        item.transaction_type ===
                                          "Session Debt" ? (
                                        <button
                                          onClick={() =>
                                            loadSessionDebtDetails(
                                              item.session_id!,
                                              item.amount_usd,
                                              item.amount_lbp,
                                              // On-account cash-out → its payout
                                              // shows on the Payments side, so
                                              // the basket eye shows CHARGES
                                              // only. A cash payout has no such
                                              // credit row, so show the FULL
                                              // basket (both signs). See
                                              // lira-session-cashout-credit /
                                              // lira-session-debt-payout-signs.
                                              sessionsWithOnAccountCredit.has(
                                                item.session_id,
                                              )
                                                ? "charges"
                                                : "all",
                                            )
                                          }
                                          className="shrink-0 p-1 rounded bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 transition-all"
                                          title={t("history.viewBasket")}
                                        >
                                          <Eye size={13} />
                                        </button>
                                      ) : item.client_details ? (
                                        <button
                                          onClick={() =>
                                            setClientDetail({
                                              details: item.client_details!,
                                              createdAt: item.created_at,
                                            })
                                          }
                                          className="shrink-0 p-1 rounded bg-violet-500/10 hover:bg-violet-500/20 text-violet-400 transition-all"
                                          title={t("clientDebt.seeDetails")}
                                        >
                                          <Eye size={13} />
                                        </button>
                                      ) : null}
                                    </div>
                                    {(() => {
                                      // LIRA-383 — paid / left per charge.
                                      const paid = debtRowPaidState(
                                        item,
                                        isRefunded || rowState !== "normal",
                                        clientOpenItemsFor != null &&
                                          clientOpenItemsFor ===
                                            selectedClient?.id
                                          ? clientOpenItems
                                          : null,
                                      );
                                      if (!paid) return null;
                                      const mix = (usd: number, lbp: number) =>
                                        [
                                          usd > 0.004 || lbp <= 0.5
                                            ? `$${usd.toFixed(2)}`
                                            : "",
                                          lbp > 0.5
                                            ? `${formatNumber(Math.round(lbp))} LBP`
                                            : "",
                                        ]
                                          .filter(Boolean)
                                          .join(" + ");
                                      return paid.state === "paid" ? (
                                        <span
                                          data-testid={`debt-row-paid-${item.id}`}
                                          className="inline-flex items-center self-start px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/10 text-emerald-400"
                                        >
                                          {t("history.paidInFull")}
                                        </span>
                                      ) : (
                                        <span
                                          data-testid={`debt-row-paid-${item.id}`}
                                          className="text-[11px] text-slate-400"
                                        >
                                          {t("history.paidLeft", {
                                            paid: mix(
                                              paid.paidUsd,
                                              paid.paidLbp,
                                            ),
                                            left: mix(
                                              paid.leftUsd,
                                              paid.leftLbp,
                                            ),
                                          })}
                                        </span>
                                      );
                                    })()}
                                    {item.session_id &&
                                      item.transaction_type ===
                                        "Session Debt" &&
                                      clientOpenItems.some(
                                        (o) => o.sessionId === item.session_id,
                                      ) && (
                                        <div
                                          data-testid={`basket-open-items-${item.id}`}
                                          className="mt-0.5 ps-2 border-s border-indigo-500/30 text-[11px] leading-snug"
                                        >
                                          <div className="text-slate-500">
                                            {t("history.stillOpen")}
                                          </div>
                                          {clientOpenItems
                                            .filter(
                                              (o) =>
                                                o.sessionId === item.session_id,
                                            )
                                            .map((o) => (
                                              <div
                                                key={`${o.kind}-${o.id}`}
                                                className="flex justify-between gap-2 max-w-[260px]"
                                              >
                                                <span className="truncate text-slate-300">
                                                  {o.label}
                                                </span>
                                                <span
                                                  dir="ltr"
                                                  className="font-mono text-red-300 shrink-0"
                                                >
                                                  {[
                                                    o.openUsd > 0.004
                                                      ? `$${o.openUsd.toFixed(2)}`
                                                      : "",
                                                    o.openLbp > 0.5
                                                      ? `${formatNumber(Math.round(o.openLbp))} LBP`
                                                      : "",
                                                  ]
                                                    .filter(Boolean)
                                                    .join(" + ")}
                                                </span>
                                              </div>
                                            ))}
                                        </div>
                                      )}
                                  </div>
                                </td>
                                <td className="px-3 py-2.5 text-slate-400 text-sm whitespace-nowrap">
                                  {item.created_by_username || "—"}
                                </td>
                                <td
                                  className={`px-3 py-2.5 text-end font-mono text-sm font-bold ${amountClass}`}
                                >
                                  {Math.abs(item.amount_usd) > 0 ? (
                                    <span dir="ltr" className={struck}>
                                      {ledgerAmountText(
                                        item.amount_usd,
                                        rowState,
                                        (n) => `$${n.toFixed(2)}`,
                                      )}
                                    </span>
                                  ) : (
                                    <span className="text-slate-600">-</span>
                                  )}
                                </td>
                                <td
                                  className={`px-3 py-2.5 text-end font-mono text-sm font-bold ${amountClass}`}
                                >
                                  {Math.abs(item.amount_lbp) > 0 ? (
                                    <span dir="ltr" className={struck}>
                                      {ledgerAmountText(
                                        item.amount_lbp,
                                        rowState,
                                        formatNumber,
                                      )}
                                    </span>
                                  ) : (
                                    <span className="text-slate-600">-</span>
                                  )}
                                </td>
                              </tr>
                            </>
                          );
                        }}
                      />
                    </div>
                    {/* Footer total */}
                    <div className="px-4 py-2.5 border-t border-slate-700/50 bg-slate-900/80 flex justify-between items-center">
                      <span className="text-xs font-bold text-slate-400 uppercase">
                        {accountFraming === "mixed"
                          ? t("history.totalDebited")
                          : accountFraming === "creditor"
                            ? t("history.totalCharged")
                            : t("history.totalOwed")}
                      </span>
                      <div className="flex gap-3">
                        <span className="font-mono text-sm font-bold text-red-400">
                          ${debtTotals.usd.toFixed(2)}
                        </span>
                        {debtTotals.lbp > 0 && (
                          <span
                            dir="ltr"
                            className="font-mono text-sm font-bold text-red-400"
                          >
                            {formatNumber(debtTotals.lbp)} LBP
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Payments (Repayments) */}
                  <div className="flex-1 flex flex-col bg-slate-900/40 rounded-lg border border-slate-700/50 overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-slate-700/50 flex items-center justify-between">
                      <h3 className="text-xs font-bold text-emerald-400 uppercase tracking-wider">
                        {accountFraming === "mixed"
                          ? "Payments & Deposits"
                          : accountFraming === "creditor"
                            ? "Deposits"
                            : "Payments"}
                      </h3>
                      <span className="text-xs text-slate-500">
                        {paymentEntries.length}
                      </span>
                    </div>
                    <div className="flex-1 overflow-y-auto">
                      <DataTable
                        columns={[
                          {
                            exportHeader: t("history.date"),
                            header: (
                              <button
                                onClick={toggleDateSort}
                                className="flex items-center gap-1 hover:text-slate-200 transition-colors"
                              >
                                {t("history.date")}
                                {dateSortOrder === "desc" ? (
                                  <ChevronDown
                                    size={14}
                                    className="text-slate-500"
                                  />
                                ) : (
                                  <ChevronUp
                                    size={14}
                                    className="text-slate-500"
                                  />
                                )}
                              </button>
                            ),
                            className: "px-4 py-2 text-xs font-medium",
                          },
                          {
                            header: t("history.note"),
                            className: "px-3 py-2 text-xs font-medium",
                          },
                          {
                            header: t("history.user"),
                            className: "px-3 py-2 text-xs font-medium",
                          },
                          {
                            header: "USD",
                            className: "px-3 py-2 text-xs font-medium text-end",
                          },
                          {
                            header: "LBP",
                            className: "px-3 py-2 text-xs font-medium text-end",
                          },
                        ]}
                        data={paymentEntries}
                        exportExcel
                        exportPdf
                        exportDefaultColumns={[
                          t("history.date"),
                          t("history.note"),
                          t("history.user"),
                          "USD",
                          "LBP",
                        ]}
                        exportFilename={statementFile}
                        {...(statementTemplate
                          ? { exportTemplate: statementTemplate }
                          : {})}
                        className="w-full"
                        theadClassName="sticky top-0 bg-slate-900/95 backdrop-blur-sm text-start text-slate-400 border-b border-slate-700/50"
                        tbodyClassName="divide-y divide-slate-700/30"
                        emptyMessage={t("history.noPayments")}
                        renderRow={(item) => {
                          const isRefunded = Boolean(item.is_refunded);
                          const rowState = ledgerRowState(item, cancelledIds);
                          const cancelledOriginal =
                            cancellations.reversalOf.get(item.id);
                          const amountClass =
                            rowState === "cancellation"
                              ? "text-amber-400"
                              : rowState === "voided"
                                ? "text-slate-500"
                                : "text-emerald-400";
                          const struck =
                            rowState === "voided" ? "line-through" : "";
                          return (
                            <>
                              <tr
                                key={item.id}
                                className={`hover:bg-slate-800/50${isRefunded ? " opacity-50" : ""}`}
                              >
                                <td className="px-4 py-2.5 text-slate-300 text-sm whitespace-nowrap">
                                  {formatDate(
                                    parseDbDate(item.created_at),
                                    SHORT_DATE,
                                  )}
                                  <div className="text-[10px] text-slate-500">
                                    {formatTime(
                                      parseDbDate(item.created_at),
                                      LONG_TIME,
                                    )}
                                  </div>
                                </td>
                                <td className="px-3 py-2.5 text-slate-400 text-sm">
                                  <span
                                    className="flex flex-col gap-1"
                                    data-export-sep=" · "
                                  >
                                    {rowState === "voided" && (
                                      <span className="inline-flex items-center self-start rounded-full bg-slate-700 px-2 py-0.5 text-xs font-medium text-slate-300">
                                        {t("history.voided")}
                                      </span>
                                    )}
                                    {rowState === "cancellation" ? (
                                      <span className="inline-flex items-center self-start px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-400/10 text-amber-400">
                                        {t("history.cancellation")}
                                      </span>
                                    ) : (
                                      item.transaction_type ===
                                        "CREDIT_DEPOSIT" && (
                                        <span className="inline-flex items-center self-start px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-400/10 text-emerald-400">
                                          {t("ledgerType.creditDeposit")}
                                        </span>
                                      )
                                    )}
                                    <span className="flex items-center gap-1">
                                      <span className={struck}>
                                        {cancelledOriginal
                                          ? t("history.cancelledLine", {
                                              line:
                                                cancelledOriginal.note ||
                                                cancelledOriginal.client_details
                                                  ?.line ||
                                                "-",
                                            })
                                          : item.note || "-"}
                                      </span>
                                      {isRefunded && (
                                        <span className="ms-2 inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
                                          {t("history.refunded")}
                                        </span>
                                      )}
                                      {item.session_id &&
                                        item.transaction_type ===
                                          "CREDIT_DEPOSIT" && (
                                          <button
                                            onClick={() =>
                                              loadSessionDebtDetails(
                                                item.session_id!,
                                                item.amount_usd,
                                                item.amount_lbp,
                                                "payouts",
                                              )
                                            }
                                            className="shrink-0 p-1 rounded bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 transition-all"
                                            title={t("history.viewBasket")}
                                          >
                                            <Eye size={13} />
                                          </button>
                                        )}
                                      {!(
                                        item.session_id &&
                                        item.transaction_type ===
                                          "CREDIT_DEPOSIT"
                                      ) &&
                                        item.transaction_id &&
                                        item.client_details && (
                                          <button
                                            onClick={() =>
                                              setClientDetail({
                                                details: item.client_details!,
                                                createdAt: item.created_at,
                                              })
                                            }
                                            className="shrink-0 p-1 rounded bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 transition-all"
                                            title={t("clientDebt.seeDetails")}
                                          >
                                            <Eye size={13} />
                                          </button>
                                        )}
                                    </span>
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-slate-400 text-sm whitespace-nowrap">
                                  {item.created_by_username || "—"}
                                </td>
                                {/* Payments-side figures read as paid:
                                    a cancellation shows minus. */}
                                <td
                                  className={`px-3 py-2.5 text-end font-mono text-sm font-bold ${amountClass}`}
                                >
                                  {Math.abs(item.amount_usd) > 0 ? (
                                    <span dir="ltr" className={struck}>
                                      {ledgerAmountText(
                                        -item.amount_usd,
                                        rowState,
                                        (n) => `$${n.toFixed(2)}`,
                                      )}
                                    </span>
                                  ) : (
                                    <span className="text-slate-600">-</span>
                                  )}
                                </td>
                                <td
                                  className={`px-3 py-2.5 text-end font-mono text-sm font-bold ${amountClass}`}
                                >
                                  {Math.abs(item.amount_lbp) > 0 ? (
                                    <span dir="ltr" className={struck}>
                                      {ledgerAmountText(
                                        -item.amount_lbp,
                                        rowState,
                                        formatNumber,
                                      )}
                                    </span>
                                  ) : (
                                    <span className="text-slate-600">-</span>
                                  )}
                                </td>
                              </tr>
                            </>
                          );
                        }}
                      />
                    </div>
                    {/* Footer total */}
                    <div className="px-4 py-2.5 border-t border-slate-700/50 bg-slate-900/80 flex justify-between items-center">
                      <span className="text-xs font-bold text-slate-400 uppercase">
                        {accountFraming === "mixed"
                          ? t("history.totalCredited")
                          : accountFraming === "creditor"
                            ? t("history.totalDeposited")
                            : t("history.totalPaid")}
                      </span>
                      <div className="flex gap-3">
                        <span className="font-mono text-sm font-bold text-emerald-400">
                          ${paymentTotals.usd.toFixed(2)}
                        </span>
                        {paymentTotals.lbp > 0 && (
                          <span
                            dir="ltr"
                            className="font-mono text-sm font-bold text-emerald-400"
                          >
                            {formatNumber(paymentTotals.lbp)} LBP
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-500">
              <div className="w-16 h-16 bg-slate-700/50 rounded-full flex items-center justify-center mb-4">
                <User size={32} className="opacity-50" />
              </div>
              <p>{t("page.selectClient")}</p>
            </div>
          )}
        </div>

        {/* Service Debt Detail Modal */}
        {showServiceDetail && serviceDetail && (
          <ServiceDebtDetailModal
            financialService={serviceDetail.fs}
            payments={serviceDetail.payments}
            debtAmountUsd={serviceDetail.debtAmountUsd}
            debtAmountLbp={serviceDetail.debtAmountLbp}
            // Frame by the client's balance in the ENTRY's own currency — the
            // account's USD sign painted a genuine LBP debt entry as a sky
            // "Account Charge" whenever the client held a USD credit.
            isCreditor={
              serviceDetail.fs.currency === "LBP" ? netLbp < 0 : netUsd < 0
            }
            onClose={() => {
              setShowServiceDetail(false);
              setServiceDetail(null);
            }}
          />
        )}

        {/* Session Debt Detail Modal */}
        {sessionDetail && (
          <SessionDebtDetailModal
            sessionId={sessionDetail.sessionId}
            debtAmountUsd={sessionDetail.amountUsd}
            debtAmountLbp={sessionDetail.amountLbp}
            mode={sessionDetail.mode}
            // Same per-entry-currency framing as the service modal above.
            isCreditor={sessionDetail.amountLbp !== 0 ? netLbp < 0 : netUsd < 0}
            onClose={() => setSessionDetail(null)}
          />
        )}

        {/* Import Validation Modal */}
        {showValidation && validationListNames && validationPages && (
          <ImportValidationModal
            listNameEntries={validationListNames}
            parsedPages={validationPages}
            onConfirm={(resolvedClients) => {
              setShowValidation(false);
              setValidationListNames(null);
              setValidationPages(null);
              // Check if any resolved clients still lack phone → show cleanup modal
              const flagged = resolvedClients.filter((c) => !c.phone);
              if (flagged.length > 0) {
                setParsedClients(resolvedClients);
                setShowCleanup(true);
              } else {
                executeImport(resolvedClients);
              }
            }}
            onCancel={() => {
              setShowValidation(false);
              setValidationListNames(null);
              setValidationPages(null);
            }}
          />
        )}

        {/* Import Cleanup Modal */}
        {showCleanup && parsedClients && (
          <ImportCleanupModal
            clients={parsedClients}
            onConfirm={(cleaned) => {
              setShowCleanup(false);
              setParsedClients(null);
              executeImport(cleaned);
            }}
            onCancel={() => {
              setShowCleanup(false);
              setParsedClients(null);
            }}
          />
        )}

        {/* Repayment Modal — CQ-11: shared CounterpartySettleModal
            (MultiPaymentInput with Debts' own dual-currency forgive line +
            note + TransactionTimeOverride + footer), replacing the
            hand-rolled modal shell byte-for-byte in behavior. */}
        {showRepaymentModal && (
          <CounterpartySettleModal
            title={
              repayMode === "cashout"
                ? t("repay.cashOutTitle")
                : t("repay.repayTitle")
            }
            onCancel={() => setShowRepaymentModal(false)}
            onConfirm={handleProcessRepayment}
            isSubmitting={repaySubmitting}
            confirmLabel={
              repayMode === "cashout"
                ? t("repay.confirmCashOut")
                : t("repay.confirmPayment")
            }
            // LIRA-383 (owner 2026-11-11) — nothing ticked is a valid
            // payment (oldest first), so only LIRA-318 blocks: a forgive on
            // top of a payment that already covers what is ticked / due.
            confirmDisabled={repayForgiveBlocked}
            beforeContent={
              repayHasPicker ? (
                <div className="space-y-3">
                  {/* LIRA-347 — pick days on a calendar, then pay them
                      through this same repayment. */}
                  {selectedClient && (
                    <button
                      type="button"
                      data-testid="repay-pick-days"
                      aria-expanded={repayCalendarOpen}
                      onClick={() => {
                        // Hiding the calendar drops its plan (credit use,
                        // stale figure): what is on screen is what is sent.
                        // The ticks stay; the amount re-fills to them.
                        if (repayCalendarOpen) {
                          setRepayDayPlan(null);
                          setRepayFillKey((k) => k + 1);
                        }
                        setRepayCalendarOpen(!repayCalendarOpen);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-white"
                    >
                      <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                      {repayCalendarOpen
                        ? t("dayCalendar.hide")
                        : t("dayCalendar.open")}
                    </button>
                  )}
                  {repayCalendarOpen && selectedClient && (
                    <DebtDayCalendar
                      clientId={selectedClient.id}
                      openItems={repayOpenItems}
                      onPlan={handleRepayDayPlan}
                    />
                  )}
                  <DebtItemPicker
                    items={repayOpenItems}
                    selected={repaySentTargets}
                    onToggle={toggleRepayTarget}
                    onClear={clearRepayTargets}
                    coverage={repayPlan?.coverage ?? []}
                    rate={repayModalRate ?? EXCHANGE_RATE}
                  />
                </div>
              ) : undefined
            }
            confirmColor="emerald"
            multiPaymentInput={{
              // Per-currency totals (multi-currency engine, T2 fix): the
              // debt keeps its native composition, so an LBP debt paid in
              // LBP is rate-invariant — editing the modal rate no longer
              // re-derives the LBP figure through a USD scalar
              // (docs/plans/done_plans/MULTI_CURRENCY_PAYMENT_PLAN.md, MCP-3).
              // LIRA-413 — repay mode feeds the GROSS due: the box takes its
              // own per-currency Discount off (and adds an Extra), so "Client
              // will owe" still reflects them.
              totals: [
                ...((repayMode === "cashout" ? creditUsd : dueUsd) > 0
                  ? [
                      {
                        amount: repayMode === "cashout" ? creditUsd : dueUsd,
                        currency: "USD",
                      },
                    ]
                  : []),
                ...((repayMode === "cashout" ? creditLbp : dueLbp) > 0
                  ? [
                      {
                        amount: repayMode === "cashout" ? creditLbp : dueLbp,
                        currency: "LBP",
                      },
                    ]
                  : []),
              ],
              // Repayments convert at the BUY side (owner decision
              // 2026-07-06) — passed explicitly, never defaulted silently.
              rate: {
                value: EXCHANGE_RATE,
                onChange: setRepayModalRate,
                side: "buy",
              },
              // Seeded ONCE on mount — the discount is 0 at that point, so
              // the raw due/credit is the correct initial prefill; the
              // reactive `totals` above carries any later discount.
              prefill: {
                lines: [
                  ...((repayMode === "cashout" ? creditUsd : dueUsd) > 0
                    ? [
                        {
                          currencyCode: "USD",
                          amount: repayMode === "cashout" ? creditUsd : dueUsd,
                        },
                      ]
                    : []),
                  ...((repayMode === "cashout" ? creditLbp : dueLbp) > 0
                    ? [
                        {
                          currencyCode: "LBP",
                          amount: repayMode === "cashout" ? creditLbp : dueLbp,
                        },
                      ]
                    : []),
                ],
              },
              currency: "USD",
              // LIRA-308 — the amount fills to the TICKED sum while `totals`
              // stays the whole debt: an amount between the two pays more
              // items, only one above the whole debt is change. LIRA-313
              // (owner decisions 2026-10-12): the change starts as "Return
              // change" (full); "To account" or a partial return sends the
              // rest to the customer's account (the CUSTOMER_ACCOUNT change
              // leg → "Overpayment kept as credit", reversed with the
              // repayment). Nothing is
              // kept as profit on a repayment any more. A tick change keeps
              // the cashier's payment lines (answer 3 — MPI `fill.key`).
              ...(repayMode === "repay"
                ? {
                    unreturnedChangeTo: "CUSTOMER_ACCOUNT" as const,
                    client: { known: true },
                    // `repayWaiveTotals` (the ticked sum net of the
                    // discount) still drives the "Remaining on ticked" row.
                    // LIRA-372 (owner option B) — the payment fills to the
                    // ticked sum / due NET of the discount, and re-fills
                    // when the discount changes, even over a typed amount.
                    fill: {
                      totals: repayFillWithExtra,
                      key: repayDiscountFillKey,
                      // LIRA-383 — the lines follow the ticked items' own
                      // currencies (an LBP tick seeds an LBP line).
                      followCurrencies: true,
                    },
                    // LIRA-413 (T030) — the settle Discount lives in the box:
                    // one field per currency owed, labelled "Discount", each
                    // capped at min($5 / 450,000 LBP, due) (the server
                    // re-checks); Waive inside it closes the gap (on the
                    // ticked items when some are ticked). The Extra side
                    // (same caps) closes the debt and is shop income. The
                    // shop switches hide either side.
                    adjust: hasDebt
                      ? {
                          perCurrency: true,
                          ...(repayWaiveTotals
                            ? { waive: { totals: repayWaiveTotals } }
                            : {}),
                          discount: {
                            onChange: setRepayDiscountReport,
                            max: [
                              {
                                amount: repayDiscountRoom.USD,
                                currency: "USD",
                              },
                              {
                                amount: repayDiscountRoom.LBP,
                                currency: "LBP",
                              },
                            ],
                            reason: {
                              value: repayDiscountReason,
                              onChange: setRepayDiscountReason,
                              testId: "settle-discount-reason",
                            },
                            ...(repayForgiveHint
                              ? {
                                  hint: (
                                    <span
                                      data-testid="debt-forgive-blocked-hint"
                                      className="text-amber-400"
                                    >
                                      {repayForgiveHint}
                                    </span>
                                  ),
                                }
                              : {}),
                          },
                          extra: {
                            onChange: setRepayExtraReport,
                            max: [
                              { amount: SHORTFALL_MAX.USD, currency: "USD" },
                              { amount: SHORTFALL_MAX.LBP, currency: "LBP" },
                            ],
                          },
                        }
                      : { waive: false },
                  }
                : {}),
              // Who pays (FEATURE_GUIDE §4.1): a repayment is the customer
              // paying the shop; a cash-out is the shop paying the client —
              // no change/return block, only a small kept shortfall. The
              // cash-out sheet owes in the credit's own currency when it is
              // LBP-only, so a kept shortfall is reported in LBP.
              payer: repayMode === "cashout" ? "payout" : "customer",
              // LIRA-313 — paying out more than the credit is the client's
              // new debt, not a mistake.
              ...(repayMode === "cashout"
                ? { payout: { excessToAccount: true } }
                : {}),
              // One labels object: "Client will owe" on a repayment with a
              // debt, the credit's own label on a cash-out.
              labels: {
                ...(repayMode === "repay" && hasDebt
                  ? { owed: t("forgive.clientWillOwe") }
                  : {}),
                ...(repayMode === "cashout"
                  ? { account: t("repay.clientsCredit") }
                  : {}),
              },
              ...(repayMode === "cashout" && creditUsd <= 0 && creditLbp > 0
                ? { totalAmountCurrency: "LBP" }
                : {}),
              onChange: setRepayPaymentLines,
              // LIRA-400: "+ fee" on wallet lines of a repayment (the debt
              // drops by the amount only); never on a cash-out (a payout).
              fees: { lineFees: repayMode === "repay" },
              // CQ-10: MultiPaymentInput's built-in discount is a single
              // scalar normalized to ONE target currency — it doesn't map
              // cleanly onto a mixed USD+LBP debt position, so the page's own
              // line (`adjust.pageLine` above) replaces it (repay mode only).
              // A cash-out must take money out of a drawer — account/gift
              // card lines are refused by the server.
              paymentMethods:
                repayMode === "cashout" ? drawerAffectingMethods : methods,
              currencies: [
                { code: "USD", symbol: "$" },
                { code: "LBP", symbol: "LBP" },
              ],
              // Kept change: cash-out keeps a small payout shortfall as
              // profit (owner decision 2026-10-07) — single-currency credits
              // only, since the server owes a payout in ONE currency and
              // refuses kept on a mixed USD + LBP credit. A repayment's
              // unreturned change goes to the customer's account by default
              // (LIRA-308 owner answer 1); the change box's "Keep" button
              // keeps it as profit instead (owner 2026-10-24).
              // ONE change object: the repayment's return legs and
              // tender-following currency, and the kept change above.
              change: {
                ...(repayMode === "repay"
                  ? {
                      onReturn: setRepayReturnLegs,
                      // Decision 9: an LBP overpay is LBP credit.
                      followsTender: true,
                    }
                  : {}),
                ...(repayMode !== "cashout" || creditUsd > 0 !== creditLbp > 0
                  ? { onKept: setRepayKeptChange }
                  : {}),
              },
            }}
          >
            {repayPreview && (
              <div
                data-testid="repay-goes-to"
                className="bg-slate-800/50 border border-slate-700/40 rounded-xl px-3 py-2 text-sm"
              >
                {repayPreview.choiceApplies ? (
                  // LIRA-371 — the choice carries its own "Goes to" label.
                  <div className="mb-1">
                    <CashDrawerChoice
                      value={repayCashDrawer}
                      onChange={setRepayCashDrawer}
                      systemDrawer={repayPreview.systemDrawer}
                      direction="IN"
                    />
                  </div>
                ) : (
                  <div className="text-xs font-medium text-slate-300 mb-1">
                    {t("repay.goesTo")}
                  </div>
                )}
                {repayPreview.systemText && (
                  <div
                    data-testid="repay-goes-to-system"
                    className="flex items-center justify-between"
                  >
                    <span className="text-slate-400">
                      {repayPreview.systemLabel}
                    </span>
                    <span dir="ltr" className="font-mono text-emerald-400">
                      {repayPreview.systemText}
                    </span>
                  </div>
                )}
                {repayPreview.generalText && (
                  <div
                    data-testid="repay-goes-to-general"
                    className="flex items-center justify-between"
                  >
                    <span className="text-slate-400">{t("repay.general")}</span>
                    <span dir="ltr" className="font-mono text-emerald-400">
                      {repayPreview.generalText}
                    </span>
                  </div>
                )}
                {repayPreview.creditText && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">
                      {t("repay.accountCredit")}
                    </span>
                    <span dir="ltr" className="font-mono text-emerald-400">
                      {repayPreview.creditText}
                    </span>
                  </div>
                )}
              </div>
            )}
            <div>
              <label
                htmlFor="repay-note"
                className="block text-xs font-medium text-slate-400 mb-1 uppercase"
              >
                {t("repay.note")}
              </label>
              <input
                id="repay-note"
                type="text"
                value={repayNote}
                onChange={(e) => setRepayNote(e.target.value)}
                className="w-full bg-slate-800 border border-slate-600 rounded-lg px-4 py-3 text-white focus:outline-none focus:border-emerald-500"
                placeholder={t("repay.notePlaceholder")}
              />
            </div>

            <TransactionTimeOverride
              value={repayTransactionTime}
              onChange={setRepayTransactionTime}
            />
          </CounterpartySettleModal>
        )}

        {/* CQ-10 (D4): standalone "Write off debt" modal — admin-only, pure
            forgiveness with no cash movement. Capped client-side at the
            client's outstanding balance per currency; the backend
            re-validates. */}
        {showWriteOffModal && selectedClient && (
          <div
            className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4"
            role="presentation"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setShowWriteOffModal(false);
            }}
          >
            <div
              className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-md shadow-2xl"
              role="presentation"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <h3 className="text-xl font-bold text-white mb-1">
                {t("writeOff.title")}
              </h3>
              <p className="text-xs text-slate-400 mb-4">
                {t("writeOff.subtitle", { name: selectedClient.full_name })}
              </p>
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase tracking-wider">
                    {t("writeOff.amountUsd")} <Ltr>${dueUsd.toFixed(2)}</Ltr>
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    data-testid="debts-writeoff-usd"
                    value={writeOffAmountUsd}
                    onChange={(e) => {
                      const raw = normalizeDigits(e.target.value).replace(
                        /,/g,
                        "",
                      );
                      if (raw === "" || /^\d*\.?\d*$/.test(raw)) {
                        setWriteOffAmountUsd(raw);
                      }
                    }}
                    className="w-full bg-slate-800 border border-slate-600 rounded-lg px-4 py-2.5 text-white text-sm focus:outline-none focus:border-orange-500"
                    placeholder="0.00"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase tracking-wider">
                    {t("writeOff.amountLbp")} <Ltr>{formatNumber(dueLbp)}</Ltr>
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    data-testid="debts-writeoff-lbp"
                    value={writeOffAmountLbp}
                    onChange={(e) => {
                      const raw = normalizeDigits(e.target.value).replace(
                        /,/g,
                        "",
                      );
                      if (raw === "" || /^\d+$/.test(raw)) {
                        setWriteOffAmountLbp(raw);
                      }
                    }}
                    className="w-full bg-slate-800 border border-slate-600 rounded-lg px-4 py-2.5 text-white text-sm focus:outline-none focus:border-orange-500"
                    placeholder="0"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase tracking-wider">
                    {t("writeOff.reason")}
                  </label>
                  <input
                    type="text"
                    data-testid="debts-writeoff-reason"
                    value={writeOffReason}
                    onChange={(e) => setWriteOffReason(e.target.value)}
                    className="w-full bg-slate-800 border border-slate-600 rounded-lg px-4 py-2.5 text-white text-sm focus:outline-none focus:border-orange-500"
                    placeholder={t("writeOff.reasonPlaceholder")}
                  />
                </div>

                <div className="pt-2 flex gap-3">
                  <button
                    onClick={() => setShowWriteOffModal(false)}
                    className="flex-1 py-3 rounded-xl font-bold text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
                  >
                    {tc("actions.cancel")}
                  </button>
                  <button
                    data-testid="debts-writeoff-confirm"
                    disabled={
                      writeOffSubmitting ||
                      (writeOffAppliedUsd <= 0 && writeOffAppliedLbp <= 0)
                    }
                    onClick={async () => {
                      setWriteOffSubmitting(true);
                      try {
                        const result = await api.debtWriteOff({
                          clientId: selectedClient.id,
                          // camelCase — matches core's debtWriteOffSchema
                          // (reconciled against the sibling's landed schema;
                          // suppliers/partners write-off use amount_usd/
                          // amount_lbp, debt does not).
                          amountUSD: writeOffAppliedUsd,
                          amountLBP: writeOffAppliedLbp,
                          ...(writeOffReason.trim()
                            ? { reason: writeOffReason.trim() }
                            : {}),
                        });
                        if (result.success) {
                          appEvents.emit(
                            "notification:show",
                            t("writeOff.done"),
                            "success",
                          );
                          // LIRA-212 Tier A: let TopBar's session balance badge refresh live.
                          appEvents.emit("debt:changed");
                          setShowWriteOffModal(false);
                          await loadDebtors();
                          loadHistory(selectedClient.id);
                          loadLedgerBalance(selectedClient.id);
                        } else {
                          alert(
                            t("errors.withMessage", {
                              message: translateServerError(result, t),
                            }),
                          );
                        }
                      } catch (error) {
                        logger.error("Debt write-off failed", { error });
                        // LIRA-247: surface the real refusal reason (e.g. a
                        // role check) instead of this hardcoded string.
                        alert(getApiErrorMessage(error, t("writeOff.failed")));
                      } finally {
                        setWriteOffSubmitting(false);
                      }
                    }}
                    className="flex-1 py-3 rounded-xl font-bold disabled:bg-slate-700 disabled:text-slate-500 text-white shadow-lg active:scale-95 transition-all bg-orange-600 hover:bg-orange-500 shadow-orange-900/20"
                  >
                    {writeOffSubmitting
                      ? t("writeOff.processing")
                      : t("page.writeOff")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Credit Modal */}
        {showCreditModal && (
          <div
            className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4"
            role="presentation"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setShowCreditModal(false);
            }}
          >
            <div
              className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-md shadow-2xl"
              role="presentation"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <h3 className="text-xl font-bold text-white mb-4">
                {creditDirection === "credit"
                  ? t("entry.addCredit")
                  : t("entry.addDebt")}
              </h3>
              <div className="space-y-4">
                {/* Credit / Debt toggle */}
                <ServiceTypeTabs
                  size="sm"
                  value={creditDirection}
                  onChange={(v) => setCreditDirection(v as "credit" | "debt")}
                  customColor={
                    creditDirection === "credit" ? "#059669" : "#dc2626"
                  }
                  options={[
                    {
                      id: "credit",
                      label: t("entry.credit"),
                      iconKey: "ArrowUpCircle",
                    },
                    {
                      id: "debt",
                      label: t("entry.debt"),
                      iconKey: "DollarSign",
                    },
                  ]}
                />
                {/* Client Search */}
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase tracking-wider">
                    {t("entry.client")}
                  </label>
                  {creditSelectedClient ? (
                    <div className="flex items-center justify-between bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                      <span className="text-white text-sm font-medium">
                        {creditSelectedClient.full_name}
                      </span>
                      <button
                        onClick={() => {
                          setCreditSelectedClient(null);
                          setCreditClientSearch("");
                        }}
                        className="text-slate-400 hover:text-white"
                      >
                        <CloseIcon size={14} />
                      </button>
                    </div>
                  ) : (
                    <ClientAutocompleteInput
                      value={creditClientSearch}
                      onChange={setCreditClientSearch}
                      onClientSelect={(client: Client) =>
                        setCreditSelectedClient({
                          id: client.id,
                          full_name: client.full_name,
                        })
                      }
                      placeholder={t("entry.searchClient")}
                      className="w-full bg-slate-800 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                      showDebtBadge
                    />
                  )}
                </div>

                {/* Amount USD */}
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase tracking-wider">
                    {t("entry.amountUsd")}
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    data-testid="debts-entry-usd"
                    value={creditAmountUsd}
                    onChange={(e) => {
                      const raw = normalizeDigits(e.target.value).replace(
                        /,/g,
                        "",
                      );
                      if (raw === "" || /^\d*\.?\d*$/.test(raw)) {
                        const parts = raw.split(".");
                        parts[0] = parts[0].replace(
                          /\B(?=(\d{3})+(?!\d))/g,
                          ",",
                        );
                        setCreditAmountUsd(parts.join("."));
                      }
                    }}
                    className="w-full bg-slate-800 border border-slate-600 rounded-lg px-4 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
                    placeholder="0.00"
                  />
                </div>

                {/* Amount LBP */}
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase tracking-wider">
                    {t("entry.amountLbp")}
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    data-testid="debts-entry-lbp"
                    value={creditAmountLbp}
                    onChange={(e) => {
                      const raw = normalizeDigits(e.target.value).replace(
                        /,/g,
                        "",
                      );
                      if (raw === "" || /^\d+$/.test(raw)) {
                        setCreditAmountLbp(
                          raw.replace(/\B(?=(\d{3})+(?!\d))/g, ","),
                        );
                      }
                    }}
                    className="w-full bg-slate-800 border border-slate-600 rounded-lg px-4 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
                    placeholder="0"
                  />
                </div>

                {/* Note */}
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1 uppercase tracking-wider">
                    {t("entry.note")}
                  </label>
                  <input
                    type="text"
                    data-testid="debts-entry-note"
                    value={creditNote}
                    onChange={(e) => setCreditNote(e.target.value)}
                    className="w-full bg-slate-800 border border-slate-600 rounded-lg px-4 py-2.5 text-white text-sm focus:outline-none focus:border-emerald-500"
                    placeholder={t("entry.notePlaceholder")}
                  />
                </div>

                {/* LIRA-080: "Cash moved" toggle — default ON (current
                    behavior). OFF = paper (no-cash) ledger correction. */}
                <label
                  className="flex items-start gap-2 bg-slate-800/60 border border-slate-700 rounded-lg px-3 py-2 cursor-pointer"
                  data-testid="account-cash-moved-toggle"
                >
                  <input
                    type="checkbox"
                    checked={creditMoveCash}
                    onChange={(e) => setCreditMoveCash(e.target.checked)}
                    className="mt-0.5 accent-emerald-500"
                  />
                  <span className="text-xs text-slate-300">
                    <span className="font-medium text-white">
                      {t("entry.cashMoved")}
                    </span>{" "}
                    {creditDirection === "credit"
                      ? t("entry.cashMovedIn")
                      : t("entry.cashMovedOut")}
                  </span>
                </label>

                <div className="pt-2 flex gap-3">
                  <button
                    onClick={() => setShowCreditModal(false)}
                    className="flex-1 py-3 rounded-xl font-bold text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
                  >
                    {tc("actions.cancel")}
                  </button>
                  <button
                    data-testid="debts-entry-confirm"
                    disabled={
                      !creditSelectedClient ||
                      (parseFloat(creditAmountUsd.replace(/,/g, "")) <= 0 &&
                        parseFloat(creditAmountLbp.replace(/,/g, "")) <= 0)
                    }
                    onClick={async () => {
                      if (!creditSelectedClient) return;
                      const result = await api.addAccountEntry({
                        direction: creditDirection,
                        clientId: creditSelectedClient.id,
                        amountUSD:
                          parseFloat(creditAmountUsd.replace(/,/g, "")) || 0,
                        amountLBP:
                          parseFloat(creditAmountLbp.replace(/,/g, "")) || 0,
                        ...(creditNote ? { note: creditNote } : {}),
                        // LIRA-080: default ON preserves today's behavior;
                        // sent explicit so a future default flip can't silently
                        // change the drawer effect.
                        moveCash: creditMoveCash,
                      });
                      if (result.success) {
                        appEvents.emit(
                          "notification:show",
                          creditDirection === "credit"
                            ? t("entry.creditAdded")
                            : t("entry.debtAdded"),
                          "success",
                        );
                        // LIRA-212 Tier A: let TopBar's session balance badge refresh live.
                        appEvents.emit("debt:changed");
                        setShowCreditModal(false);
                        setCreditClientSearch("");
                        setCreditSelectedClient(null);
                        setCreditAmountUsd("");
                        setCreditAmountLbp("");
                        setCreditNote("");
                        setCreditDirection("credit");
                        setCreditMoveCash(true);
                        loadDebtors();
                        if (selectedClient) {
                          loadHistory(selectedClient.id);
                          loadLedgerBalance(selectedClient.id);
                        }
                      } else {
                        alert(
                          t("errors.withMessage", {
                            message: translateServerError(result, t),
                          }),
                        );
                      }
                    }}
                    className={`flex-1 py-3 rounded-xl font-bold disabled:bg-slate-700 disabled:text-slate-500 text-white shadow-lg active:scale-95 transition-all ${
                      creditDirection === "credit"
                        ? "bg-emerald-600 hover:bg-emerald-500 shadow-emerald-900/20"
                        : "bg-red-600 hover:bg-red-500 shadow-red-900/20"
                    }`}
                  >
                    {creditDirection === "credit"
                      ? t("entry.addCredit")
                      : t("entry.addDebt")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {clientDetail && (
        <ClientDebtDetailModal
          details={clientDetail.details}
          createdAt={clientDetail.createdAt}
          onClose={() => setClientDetail(null)}
        />
      )}
    </div>
  );
}
