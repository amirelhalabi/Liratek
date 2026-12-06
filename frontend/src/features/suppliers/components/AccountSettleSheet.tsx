import { useId, useMemo, useState, type ReactNode } from "react";
import {
  appEvents,
  MultiPaymentInput,
  type Money,
  type MultiPaymentAdjust,
  type PaymentLine,
} from "@liratek/ui";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePaymentPolicy } from "@liratek/ui/payment/PaymentPolicyProvider";
import { adjustByCurrency } from "@liratek/ui/payment/adjust";
import { formatNumber } from "@liratek/ui/i18n/format";
import { useFormat } from "@/i18n/useFormat";
import {
  buildDaySelections,
  buildSettleDays,
  settleDiscountRoom,
  SHORTFALL_MAX,
  coveredTypeLabel,
  owedSharesCollected,
  tickedOwedShares,
  deriveSmsCommission,
  smsBeyondMargin,
  smsIncludesNoCommission,
  expectedSmsFigure,
  outstandingEstimate,
  type SmsDerivation,
  daySelectionRowKey,
  isSettleStaleMessage,
  isSettleRowOpen,
  isSettleRowWaiting,
  monthLeft as sumMonthLeft,
  openDaysBefore,
  settleLegsNetIn,
  settleLegsTotalByCurrency,
  splitBoxLinesAcrossCurrencies,
  type AccountSettleAllocResult,
  type DaySelectionsResult,
  type OmtCoveredType,
  commissionPool,
} from "@liratek/core";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import { useSellRate } from "@/hooks/useSellRate";
import { localDay } from "@/shared/utils/localDay";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import {
  legFromMethodCode,
  withCashDrawerMethods,
} from "@/shared/utils/cashDrawerMethod";
import {
  countOpenSettleTransactions,
  SettleCalendar,
  SettleSelectionBar,
  SettleSheetLayout,
  SettleTransactionsPanel,
  type SettleRowOutcome,
  type SettleTransactionRow,
} from "@/shared/components/settleCalendar";
import {
  useSupplierAccountMonthRowsQuery,
  useSupplierAccountMonthsRowsQueries,
  useSupplierAccountOwedSharesQuery,
  useSupplierAccountUnsettledQuery,
  useSettleSupplierAccountMutation,
  type AccountBalance,
  type AccountUnsettledRow,
  type SettleAccountRequest,
} from "../hooks/useSuppliers";
import {
  accountRowKey,
  allocateSection,
  assignChangeLegs,
  directionFromOwed,
  roundMoney,
  rowRemaining,
  rowsInCurrency,
  sortOldestFirst,
  SETTLE_CURRENCIES,
  SETTLE_EPS,
  type SettleCurrency,
  type SettleDirection,
} from "../utils/accountSettleMath";
import OmtCoveredTypesPicker from "./OmtCoveredTypesPicker";
import { AccountCreditRemoval } from "./AccountCreditRemoval";
import {
  loadCoveredTypes,
  saveCoveredTypes,
} from "../utils/omtCoveredTypesStorage";

/**
 * Settle Account — ONE action pays or collects the OMT open-credit account
 * (the counter, OMT App and iPick) in a single call (rule 16).
 *
 * LIRA-343 (specs/343-omt-settle-by-day) — settle BY DAY:
 *
 * - The sheet opens on a calendar of the current month (today = this
 *   device's `localDay()`, rule 27). Month switching reads the month's rows
 *   (`useSupplierAccountMonthRowsQuery`); the days are worked out by core's
 *   `buildSettleDays`, never stored.
 * - The OPEN queue (`useSupplierAccountUnsettledQuery`) decides the money:
 *   the default pick is every open day before today, across months
 *   (`openDaysBefore`); today is never picked by default (FR-008).
 * - `buildDaySelections` is the ONE payload builder (rule 22): the picked
 *   days' open rows (`selections`), what they owe, the account credit (rows
 *   that sit on no day), `credit_used`, `expected_owed` and the pre-fill.
 * - "Use OMT credit [x] of [total]" per currency (FR-012): pre-filled with
 *   the builder's default, editable 0…limit. The payment box is pre-filled
 *   with `prefill` (= owed − credit) and is re-filled when the picked days or
 *   the credit change; a payment typed afterwards never moves the credit.
 * - The preview is the core allocator with the SAME inputs the server uses
 *   (`allocateSection` with the account credits and `credit_used`, FR-015).
 *
 * LIRA-322 rules kept: each currency on its own (`$` settles `$`, LBP
 * settles LBP), PAY / COLLECT per currency, the shared box for currencies
 * owed in the same direction, commission per currency, and the stale
 * refusal (FR-021) that refetches while keeping what the operator typed.
 *
 * Cash routing (D3): a CASH leg resolves to the OMT drawer server-side
 * (`resolveServiceCashDrawer` with the parent's provider). This component
 * never picks a drawer itself.
 */

/** "$497.00" / "900,000 LBP" — magnitudes only. */
function formatMoney(amount: number, currency: SettleCurrency): string {
  const abs = Math.abs(amount);
  return currency === "LBP"
    ? `${formatNumber(Math.round(abs))} LBP`
    : `$${abs.toFixed(2)}`;
}

/** Compact form for the preview chips: "$47", "$20.30", "100,000 LBP". */
/** What a section leaves owed after this payment (signed, OMT's sign). */
function stillOwedOf(s: SectionState): number {
  return s.alloc ? s.alloc.remaining_after : s.daysOwed;
}

/** LIRA-398 — what the payment being typed does to one picked row, from
 *  the section's allocation preview: ONE derivation for the summary line
 *  under the box and the Status column of the "See transactions" panel. */
function rowOutcome(
  section: SectionState,
  row: AccountUnsettledRow,
  t: ReturnType<typeof useTranslation>["t"],
): SettleRowOutcome {
  const { currency, alloc } = section;
  const key = accountRowKey(row);
  const before = rowRemaining(row, currency);
  const isPartial =
    alloc?.partial != null && accountRowKey(alloc.partial) === key;
  const closed = alloc?.closed.some((r) => accountRowKey(r) === key) ?? false;
  const status = isPartial ? "part-paid" : closed ? "closes" : "untouched";
  return {
    status,
    label:
      status === "closes"
        ? t("accountSettle.closes")
        : status === "part-paid" && alloc?.partial
          ? t("accountSettle.partialOf", {
              applied: formatCompact(alloc.partial.applied, currency),
              before: formatCompact(before, currency),
              remaining: formatCompact(alloc.partial.remaining, currency),
            })
          : t("accountSettle.untouched"),
    currency,
    kind: row.kind,
    rowId: row.id,
    credit: before < 0,
  };
}

function formatCompact(amount: number, currency: SettleCurrency): string {
  const abs = Math.abs(amount);
  if (currency === "LBP") return `${formatNumber(Math.round(abs))} LBP`;
  const cents = Math.round(abs * 100);
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

/** LIRA-370 — per currency: what OMT's SMS should say, what was typed and
 *  what it implies (see the `sms` memo in the sheet). */
type SmsFigures = PerCurrency<{
  expected: number;
  expectedCommission: number;
  owedShares: number;
  sms: number;
  derived: SmsDerivation;
  /** Commission of unticked types' transfers left owed by OMT. */
  staysOwed: number;
  /** LIRA-392 — nothing ticked: the gap below what is owed is not
   *  commission; it stays owed to OMT (shop pays: the last transfer stays
   *  part-open; OMT pays: its extra is OMT credit). */
  gapOwed: number;
  /** LIRA-398 — a typed figure further than $5 / 500,000 LBP from
   *  LiraTek's: the difference (0 when within, or nothing typed). */
  beyondMargin: number;
  /** LIRA-378 — nothing ticked: the commission is 0 by definition, so the
   *  commission line is not shown (the amber line says it). */
  noCommission: boolean;
}>;

/** The credit box's text for an amount: "8.70" / "450000". */
function formatCreditInput(amount: number, currency: SettleCurrency): string {
  return currency === "USD" ? amount.toFixed(2) : String(Math.round(amount));
}

/** LIRA-398 — the SMS figure the cashier typed, or null when the box is
 *  empty (LiraTek's own figure then applies). */
function typedSms(typed: string | null): number | null {
  return typed === null || typed === "" || typed === "-" ? null : Number(typed);
}

/** A "See transactions" row's own label: the transfer type, else the ledger entry
 *  type (data values, shown as stored like the Transactions window). */
function detailLabel(row: AccountUnsettledRow): string {
  return row.service_type || row.entry_type || "—";
}

/** "See transactions" — the name / reference column: "Nour A. · ref
 *  OMT-77610", else the phone, else the note. Display only. */
function txNameRef(
  row: AccountUnsettledRow,
  refLabel: (ref: string) => string,
): string | null {
  const parts: string[] = [];
  if (row.party_name) parts.push(row.party_name);
  if (row.reference) parts.push(refLabel(row.reference));
  else if (row.phone) parts.push(row.phone);
  if (parts.length === 0 && row.note) parts.push(row.note);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function parseAmount(raw: string): number {
  return parseFloat(raw.replace(/,/g, "")) || 0;
}

function sumAmounts(lines: PaymentLine[], currency?: SettleCurrency): number {
  return lines
    .filter((l) => l.amount > 0 && (!currency || l.currencyCode === currency))
    .reduce((s, l) => s + l.amount, 0);
}

/** LIRA-359 — payment lines as settle legs for the core conversion. */
function toLegs(lines: readonly PaymentLine[]) {
  return lines
    .filter((l) => l.amount > 0)
    .map((l) => ({ currency_code: l.currencyCode, amount: l.amount }));
}

/** `YYYY-MM` shifted by `delta` months. Pure arithmetic, no clock. */
function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  const year = Math.floor(index / 12);
  const mon = (index % 12) + 1;
  return `${year}-${mon < 10 ? `0${mon}` : mon}`;
}

/** A local-midnight Date for a `YYYY-MM-DD` key — display labels only. */
function dayDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d || 1);
}

type PerCurrency<T> = Record<SettleCurrency, T>;
const CURRENCY_KEY: PerCurrency<"usd" | "lbp"> = { USD: "usd", LBP: "lbp" };

/** What one currency section knows before any money is entered. */
interface SectionBase {
  currency: SettleCurrency;
  /** Picked rows that still owe something in this currency, oldest first. */
  rows: AccountUnsettledRow[];
  /** Signed: what the picked days owe in this currency (before credit). */
  daysOwed: number;
  /** Signed: what to pay (+) or collect (−) — the pre-fill (owed − credit). */
  owed: number;
  /** Account credit the user set, this currency (magnitude). */
  creditUsed: number;
  direction: SettleDirection;
  /** Nothing owed: the operator chooses the direction. */
  canChooseDirection: boolean;
  /** The picked days owe something, but the credit / netting covers it all:
   *  nothing to pay, the section is sent with `payments: []`. */
  coveredWithoutMoney: boolean;
  /** Rendered (rows owed, credit used, or the operator opened it). */
  shown: boolean;
}

/** Everything one currency section needs, derived once per render. */
interface SectionState extends SectionBase {
  /** Money or commission entered in this section. */
  hasMoney: boolean;
  commission: number;
  /** Sent in `per_currency` (see `included` below). */
  included: boolean;
  /** The preview: the allocation of what is sent, or null (untouched). */
  alloc: AccountSettleAllocResult | null;
  commissionProblem: string | null;
  /** LIRA-398 — the section header's figure: the SMS figure (typed, else
   *  LiraTek's) in SMS mode, what is owed otherwise. Signed, OMT's sign. */
  headline: number;
}

const EMPTY_LINES: PerCurrency<PaymentLine[]> = { USD: [], LBP: [] };

/**
 * LIRA-345 — who is being settled: the OMT account parent, or any other
 * supplier on the day calendar (`settlesByDay`) as an "account of one".
 * Only the id and the name are read.
 */
export type SettleSheetAccount = Pick<
  AccountBalance,
  "account_supplier_id" | "account_name"
>;

export interface AccountSettleSheetProps {
  account: SettleSheetAccount;
  /** LIRA-345 — the OMT "Which OMT shares" statement-type picker. Only the
   *  OMT account settles by statement type; default true (the OMT sheet). */
  showStatementTypes?: boolean | undefined;
  /** LIRA-345 — the settlement-day commission field. Off for a supplier
   *  with no commission to settle here (Katsh, product suppliers); default
   *  true. */
  showCommission?: boolean | undefined;
  onClose: () => void;
  /** Fired after a successful settle — the page closes the sheet and lets
   *  its own queries (already invalidated by the mutation) refresh. */
  onSettled: () => void;
  /** LIRA-343 T041 (FR-021) — offer "Settle old history up to…" (admin). */
  canSettleOldHistory?: boolean | undefined;
  /** LIRA-344 — offer "Remove credit" on each open account credit (admin). */
  canRemoveCredit?: boolean | undefined;
  /** LIRA-359 — a box may be paid in the other currency, converted at the
   *  box rate (`settleBoxConvertsCurrency`: every calendar supplier but the
   *  OMT account). Default false: each currency on its own (OMT). */
  convertsCurrency?: boolean | undefined;
  /** LIRA-370 — settle from the amount on OMT's SMS (`commissionCoversOwed`:
   *  the OMT account). The cashier types the SMS figure; the commission is
   *  worked out from it and closes the picked days with the money. */
  settlesFromSms?: boolean | undefined;
  /** LIRA-371 — the system cash drawer when this supplier runs on the
   *  shop's main system (the OMT account on an OMT shop, Whish on a Whish
   *  shop): offers "OMT Cash Drawer | General" when a cash line is paid.
   *  null / absent (Katsh, product suppliers, the other system) = no choice. */
  systemCashDrawer?: "OMT_System" | "Whish_System" | null | undefined;
}

/** Old-history (T041) preview of one picked day. */
interface OldHistoryDay {
  day: string;
  status: "closes" | "open";
  left: PerCurrency<number>;
}

export function AccountSettleSheet({
  account,
  onClose,
  onSettled,
  canSettleOldHistory = false,
  canRemoveCredit = false,
  showStatementTypes = true,
  showCommission = true,
  convertsCurrency = false,
  settlesFromSms = false,
  systemCashDrawer = null,
}: AccountSettleSheetProps) {
  const { t } = useTranslation("suppliers");
  const { t: tPayment } = useTranslation("payment");
  const { t: tc } = useTranslation("common");
  const fmt = useFormat();
  const { methods } = usePaymentMethods();
  const { buyRate: exchangeRate } = useSellRate();
  // Owner decision 2026-10-07: the rate the cashier actually used on a
  // payment box (hand-edited or not; reported on mount too). Stamp-only —
  // the server settles each currency natively.
  const [paymentRate, setPaymentRate] = useState<number | undefined>();
  // LIRA-359 — the rate a line in the other currency is converted at
  // (preview and server alike; the payload sends the same figure).
  const rate = paymentRate ?? exchangeRate;

  // LIRA-343 — the shop's today from THIS device (rule 27), fixed while the
  // sheet is open.
  const today = useMemo(() => localDay(), []);
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const currentMonth = today.slice(0, 7);
  // "Set custom time" — when the payment really happened (e.g. Monday's
  // payment recorded on Wednesday). Every row the settlement writes takes
  // this time on the server. The settlement's own shop day then stands in
  // for "today" in the day rules: the default pick is the open days BEFORE
  // it, and no later day can be picked (the server refuses a settlement
  // dated before a day it covers). The calendar still marks the real today.
  const [transactionTime, setTransactionTime] = useState<string | undefined>();
  const settleDay = useMemo(
    () => (transactionTime ? localDay(new Date(transactionTime)) : today),
    [transactionTime, today],
  );

  // `refetchOnMount: "always"` — this sheet decides how much money changes
  // hands, so it never works off a cached queue that predates a change made
  // elsewhere (see the hook's own doc comment).
  const unsettledQuery = useSupplierAccountUnsettledQuery(
    account.account_supplier_id,
    { refetchOnMount: "always" },
  );
  const rows = useMemo(
    () => sortOldestFirst((unsettledQuery.data ?? []) as AccountUnsettledRow[]),
    [unsettledQuery.data],
  );
  const monthQuery = useSupplierAccountMonthRowsQuery(
    account.account_supplier_id,
    month,
  );

  // LIRA-256 — the OMT commission types this statement covers (this
  // device's last choice; undefined = all types).
  // LIRA-345: none for a supplier that does not settle by statement type.
  // LIRA-370 (research R7) — settling from the SMS, the choice decides
  // where commission goes, so nothing is remembered between openings.
  // LIRA-378 (owner 2026-11-09) — and it opens with NOTHING ticked (`[]`):
  // OMT pays no commission unless the cashier says which types the SMS
  // includes. `undefined` (= all types) is never sent in SMS mode.
  const [coveredTypes, setCoveredTypes] = useState<
    OmtCoveredType[] | undefined
  >(() =>
    settlesFromSms
      ? []
      : showStatementTypes
        ? loadCoveredTypes(account.account_supplier_id)
        : undefined,
  );
  // LIRA-370 — settling from the SMS, the ticked types scope the commission
  // only: every transfer of the picked days stays in (owner 2026-11-03).
  const rowScopeTypes = settlesFromSms ? undefined : coveredTypes;
  const owedSharesQuery = useSupplierAccountOwedSharesQuery(
    settlesFromSms ? account.account_supplier_id : null,
    { refetchOnMount: "always" },
  );
  const owedShares = useMemo(
    () => (settlesFromSms ? (owedSharesQuery.data ?? []) : []),
    [settlesFromSms, owedSharesQuery.data],
  );

  // ── Days ────────────────────────────────────────────────────────────────
  const days = useMemo(
    () =>
      buildSettleDays(monthQuery.data ?? [], {
        today: settleDay,
        month,
        ...(rowScopeTypes ? { coveredTypes: rowScopeTypes } : {}),
      }),
    [monthQuery.data, settleDay, month, rowScopeTypes],
  );
  const monthLeftTotals = useMemo(() => sumMonthLeft(days), [days]);
  /** Every open day before the settlement's day (today unless a custom
   *  time is set), any month (the default pick). */
  const openDays = useMemo(
    () => openDaysBefore(rows, settleDay),
    [rows, settleDay],
  );

  // null = the default pick (follows the queue until the operator taps).
  const [pickedState, setPickedState] = useState<ReadonlySet<string> | null>(
    null,
  );
  const defaultPicked = useMemo(() => new Set(openDays), [openDays]);
  // A day after the settlement's day is never picked (a custom time set
  // after tapping days drops the later ones).
  const picked: ReadonlySet<string> = useMemo(() => {
    const base = pickedState ?? defaultPicked;
    return [...base].every((d) => d <= settleDay)
      ? base
      : new Set([...base].filter((d) => d <= settleDay));
  }, [pickedState, defaultPicked, settleDay]);
  // LIRA-343 FR-016a — open transfers of picked days the operator unticked
  // in the "See transactions" table (`"KIND:id"`); left out like an
  // unpicked day. (Owner 2026-10-27: a day tap only picks / unpicks; the
  // inline day details are gone.)
  const [untickedRows, setUntickedRows] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const handleToggleRow = (key: string) => {
    setUntickedRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const handleToggleDay = (day: string) => {
    const next = new Set(picked);
    if (next.has(day)) next.delete(day);
    else next.add(day);
    setPickedState(next);
  };

  const pickedSorted = useMemo(() => [...picked].sort(), [picked]);
  const newestPicked = pickedSorted[pickedSorted.length - 1] ?? null;
  const leftOutDays = useMemo(
    () =>
      new Set(
        newestPicked === null
          ? []
          : openDays.filter((d) => d < newestPicked && !picked.has(d)),
      ),
    [openDays, newestPicked, picked],
  );
  // Picked days with an open transfer unticked in the table: the
  // calendar marks them "partly picked". Same rows, same key and same open
  // rule as `buildDaySelections` (rule 14); an unpicked day is never in it,
  // even while its unticked keys are remembered.
  const partlyPickedDays = useMemo(
    () =>
      new Set(
        rows
          .filter(
            (r) =>
              r.row_scope === "DAY" &&
              picked.has(r.shop_day) &&
              isSettleRowOpen(r) &&
              untickedRows.has(daySelectionRowKey(r)),
          )
          .map((r) => r.shop_day),
      ),
    [rows, picked, untickedRows],
  );
  // FR-006 — the nearest earlier month that still has open days unpicked.
  const olderUnselected = useMemo(() => {
    const earlier = openDays.filter(
      (d) => d.slice(0, 7) < month && !picked.has(d),
    );
    if (earlier.length === 0) return undefined;
    const target = earlier[earlier.length - 1].slice(0, 7);
    return {
      count: earlier.filter((d) => d.startsWith(`${target}-`)).length,
      monthLabel: fmt.formatDate(dayDate(`${target}-01`), { month: "long" }),
      onOpen: () => setMonth(target),
    };
  }, [openDays, month, picked, fmt]);

  // ── Selection + credit (ONE builder, rule 22) ──────────────────────────
  // null = the builder's default credit for the picked days.
  const [creditInput, setCreditInput] = useState<PerCurrency<string | null>>({
    USD: null,
    LBP: null,
  });
  const baseSelection = useMemo(
    () =>
      buildDaySelections(rows, {
        pickedDays: picked,
        untickedRows,
        ...(rowScopeTypes ? { coveredTypes: rowScopeTypes } : {}),
      }),
    [rows, picked, untickedRows, rowScopeTypes],
  );
  const selectedKeys = useMemo(
    () => new Set(baseSelection.selections.map(accountRowKey)),
    [baseSelection],
  );
  const selectedRows = useMemo(
    () => rows.filter((r) => selectedKeys.has(accountRowKey(r))),
    [rows, selectedKeys],
  );
  const accountRows = useMemo(
    () => rows.filter((r) => r.row_scope === "ACCOUNT"),
    [rows],
  );

  /** Per currency: the credit available, the most that may be used, and
   *  what is used (the typed amount clamped, or the default). */
  const credit = useMemo(() => {
    const out = {} as PerCurrency<{
      total: number;
      limit: number;
      used: number;
    }>;
    for (const c of SETTLE_CURRENCIES) {
      const k = CURRENCY_KEY[c];
      const total = roundMoney(
        Math.max(0, -baseSelection.account_credit[k]),
        c,
      );
      const owed = baseSelection.owed[k];
      // LIRA-370 — OMT's SMS nets the WHOLE credit (owner 2026-11-03): a
      // credit bigger than the picked days flips to "OMT pays you".
      const limit = roundMoney(
        owed > 0 && !settlesFromSms ? Math.min(owed, total) : total,
        c,
      );
      const typed = creditInput[c];
      // The builder's default: 0 where the picked days owe nothing,
      // min(owed, credit) when the shop pays, the whole credit when OMT pays.
      // LIRA-370 — OMT's SMS covers the whole account: all usable credit
      // (the server uses the same).
      const wanted = settlesFromSms
        ? limit
        : typed === null
          ? baseSelection.credit_used[k]
          : parseAmount(typed);
      out[c] = {
        total,
        limit,
        used: roundMoney(Math.min(Math.max(wanted, 0), limit), c),
      };
    }
    return out;
  }, [baseSelection, creditInput, settlesFromSms]);

  const selection = useMemo(
    () =>
      buildDaySelections(rows, {
        pickedDays: picked,
        untickedRows,
        ...(rowScopeTypes ? { coveredTypes: rowScopeTypes } : {}),
        creditUsed: { usd: credit.USD.used, lbp: credit.LBP.used },
      }),
    [rows, picked, untickedRows, rowScopeTypes, credit],
  );

  const [directionChoice, setDirectionChoice] = useState<
    PerCurrency<SettleDirection | null>
  >({ USD: null, LBP: null });
  // The ONE payment box (every currency owed in the main direction): its
  // lines (any currency) and its change legs.
  const [mainLines, setMainLines] = useState<PaymentLine[]>([]);
  const [mainReturnLegs, setMainReturnLegs] = useState<PaymentLine[]>([]);
  // A currency outside the main box (the rare opposite direction, or one
  // the operator opened with nothing owed) keeps its own small box.
  const [sideLines, setSideLines] =
    useState<PerCurrency<PaymentLine[]>>(EMPTY_LINES);
  const [sideReturnLegs, setSideReturnLegs] =
    useState<PerCurrency<PaymentLine[]>>(EMPTY_LINES);
  const [commissionInput, setCommissionInput] = useState<PerCurrency<string>>({
    USD: "",
    LBP: "",
  });
  const [note, setNote] = useState("");
  // LIRA-371 — "OMT Cash Drawer | General"; SYSTEM each time the sheet opens
  // (the page mounts the sheet per open).
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settleMutation = useSettleSupplierAccountMutation(
    account.account_supplier_id,
  );

  const handleCoveredChange = (next: OmtCoveredType[] | undefined) => {
    // LIRA-378 — SMS mode never holds `undefined`: empty = no commission.
    setCoveredTypes(settlesFromSms ? (next ?? []) : next);
    if (!settlesFromSms) saveCoveredTypes(account.account_supplier_id, next);
  };

  const handleCreditChange = (c: SettleCurrency, raw: string) => {
    const clean = raw.replace(/,/g, "");
    const ok = c === "USD" ? /^\d*\.?\d*$/.test(clean) : /^\d*$/.test(clean);
    if (!ok) return;
    const limit = credit[c].limit;
    setCreditInput((prev) => ({
      ...prev,
      [c]: parseAmount(clean) > limit ? formatCreditInput(limit, c) : clean,
    }));
  };

  // ── LIRA-370 — settling from OMT's SMS amount ────────────────────────
  // Per currency: what the SMS should say (the ONE formula the server and
  // the statement panel use), the figure the cashier typed (null = that
  // expected figure), and the commission it implies. The scope is the one
  // the server rebuilds: the picked day rows plus every account row.
  const smsScopeKey = `${pickedSorted.join(",")}|${[...untickedRows].sort().join(",")}|${coveredTypes?.join(",") ?? "all"}`;
  const [smsTyped, setSmsTyped] = useState<{
    key: string;
    value: PerCurrency<string | null>;
  }>({ key: "", value: { USD: null, LBP: null } });
  const smsValue = useMemo<PerCurrency<string | null>>(
    () =>
      smsTyped.key === smsScopeKey ? smsTyped.value : { USD: null, LBP: null },
    [smsTyped, smsScopeKey],
  );
  const handleSmsChange = (c: SettleCurrency, raw: string) => {
    const clean = raw.replace(/,/g, "");
    const ok =
      c === "USD" ? /^-?\d*\.?\d*$/.test(clean) : /^-?\d*$/.test(clean);
    if (!ok) return;
    setSmsTyped({ key: smsScopeKey, value: { ...smsValue, [c]: clean } });
  };

  const bases: PerCurrency<SectionBase> = (() => {
    const out = {} as PerCurrency<SectionBase>;
    for (const currency of SETTLE_CURRENCIES) {
      const k = CURRENCY_KEY[currency];
      const cRows = rowsInCurrency(selectedRows, currency);
      const daysOwed = selection.owed[k];
      const prefill = roundMoney(selection.prefill[k], currency);
      const fromPrefill = directionFromOwed(prefill, currency);
      const fromDays =
        cRows.length > 0 ? directionFromOwed(daysOwed, currency) : null;
      const creditUsed = credit[currency].used;
      // LIRA-398 (owner 2026-11-18) — SMS mode: no Pay / Collect choice.
      // The sign of the figure typed decides (OMT's sign: + you pay OMT,
      // − OMT pays you); both currencies always show their empty SMS box.
      const typedNumber = settlesFromSms ? typedSms(smsValue[currency]) : null;
      const fromTyped =
        typedNumber === null
          ? null
          : directionFromOwed(roundMoney(typedNumber, currency), currency);
      out[currency] = {
        currency,
        rows: cRows,
        daysOwed,
        owed: prefill,
        creditUsed,
        direction:
          fromTyped ??
          fromPrefill ??
          fromDays ??
          directionChoice[currency] ??
          "PAY",
        canChooseDirection:
          fromTyped === null && fromPrefill === null && fromDays === null,
        coveredWithoutMoney: fromPrefill === null && fromDays !== null,
        shown:
          settlesFromSms ||
          cRows.length > 0 ||
          fromPrefill !== null ||
          directionChoice[currency] !== null,
      };
    }
    return out;
  })();

  const sms = useMemo(() => {
    if (!settlesFromSms) return null;
    const scopeRows = [
      ...selectedRows.filter((r) => r.row_scope !== "ACCOUNT"),
      ...accountRows,
    ];
    const out = {} as SmsFigures;
    for (const c of SETTLE_CURRENCIES) {
      const fig = expectedSmsFigure({
        rows: scopeRows,
        currency: c,
        coveredTypes,
        owedShares,
      });
      const typedNumber = typedSms(smsValue[c]);
      const value =
        typedNumber === null ? fig.expected : roundMoney(typedNumber, c);
      const unticked = selectedRows.filter(
        (r) =>
          r.kind === "FINANCIAL_SERVICE" &&
          r.commission_model === 1 &&
          r.source_provider === "OMT" &&
          coveredTypes !== undefined &&
          !coveredTypes.includes(
            (r.omt_service_type ?? "UNSPECIFIED") as OmtCoveredType,
          ),
      );
      const derived = deriveSmsCommission({
        ...fig,
        sms: value,
        currency: c,
        coveredTypes,
      });
      out[c] = {
        expected: fig.expected,
        expectedCommission: fig.expectedCommission,
        owedShares: fig.owedSharesIncluded,
        sms: value,
        derived,
        gapOwed: derived.gapOwed,
        beyondMargin:
          typedNumber === null ? 0 : smsBeyondMargin(fig.expected, value, c),
        noCommission: smsIncludesNoCommission(coveredTypes),
        staysOwed: roundMoney(
          unticked.reduce((t, r) => t + outstandingEstimate(r, c), 0),
          c,
        ),
      };
    }
    return out;
  }, [
    settlesFromSms,
    selectedRows,
    accountRows,
    coveredTypes,
    owedShares,
    smsValue,
  ]);
  /** LIRA-370 — the owed shares this SMS collects (whole, oldest first);
   *  the rest of the commission is the transfers' profit. */
  const smsSplit = (c: SettleCurrency): number => {
    if (!sms) return 0;
    return owedSharesCollected(
      tickedOwedShares(owedShares, c, coveredTypes),
      sms[c].derived.commission,
      c,
    ).split;
  };

  // ── LIRA-372 / LIRA-413 — the settle Discount and Extra, per currency ──
  // LIRA-413 (T031): both live in the payment box (`adjust.perCurrency`):
  // one field per currency owed, labelled "Discount" with Waive inside, or
  // "Extra". The Discount is capped at $5 / 450,000 LBP and at what the box
  // pays before it (the SMS figure in SMS mode, else what is owed after the
  // credit); the Extra at $5 / 450,000 LBP. The payment follows either
  // (owner 2026-11-05, option B); the commission worked out from the SMS
  // never changes with them (FR-006). Each box reports for its own
  // currencies; `discountOf` / `extraOf` read the box that owns `c` now.
  const [mainDiscountReport, setMainDiscountReport] = useState<Money[]>([]);
  const [mainExtraReport, setMainExtraReport] = useState<Money[]>([]);
  const [sideDiscountReport, setSideDiscountReport] = useState<
    PerCurrency<number>
  >({ USD: 0, LBP: 0 });
  const [sideExtraReport, setSideExtraReport] = useState<PerCurrency<number>>(
    { USD: 0, LBP: 0 },
  );
  const [discountReason, setDiscountReason] = useState("");
  /** What a box pays BEFORE the discount / extra, per currency (magnitude). */
  const grossOf = (c: SettleCurrency): number =>
    roundMoney(Math.abs(sms ? sms[c].sms : bases[c].owed), c);
  // LIRA-413 (FR-003) — "Allow discount" off applies nothing (the box also
  // hides the side and reports nothing).
  const { allowDiscount } = usePaymentPolicy();

  // LIRA-322 (owner 2026-10-15) — ONE payment box for every currency that
  // is owed in the same direction (the normal case). Only when OMT owes the
  // shop in one currency while the shop owes OMT in the other does that
  // other currency get its own small box.
  const owedSections = SETTLE_CURRENCIES.map((c) => bases[c]).filter(
    (b) =>
      directionFromOwed(sms ? sms[b.currency].sms : b.owed, b.currency) !==
      null,
  );
  const mainDirection: SettleDirection | null =
    owedSections[0]?.direction ?? null;
  const mainCurrencies = owedSections
    .filter((b) => b.direction === mainDirection)
    .map((b) => b.currency);
  const mainKeyCurrencies = mainCurrencies.join("-");
  /** The Discount on currency `c`, from the box that settles it. */
  const discountOf = (c: SettleCurrency): number =>
    bases[c].canChooseDirection || !allowDiscount
      ? 0
      : mainCurrencies.includes(c)
        ? adjustByCurrency(mainDiscountReport, c)
        : sideDiscountReport[c];
  /** LIRA-413 — the Extra on currency `c`, paid on top of what is owed (the
   *  shop pays more → expense; OMT pays more → income, booked by core).
   *  Core refuses it with the SMS amount, so it is never offered there. */
  const extraOf = (c: SettleCurrency): number =>
    bases[c].canChooseDirection || sms !== null
      ? 0
      : mainCurrencies.includes(c)
        ? adjustByCurrency(mainExtraReport, c)
        : sideExtraReport[c];
  /** What currency `c`'s lines must pay: gross − Discount + Extra. */
  const netOf = (c: SettleCurrency): number =>
    roundMoney(grossOf(c) - discountOf(c) + extraOf(c), c);
  /** The box's `adjust` group for `currencies` — one builder for the main
   *  box and the side boxes. Discount (label "Discount", Waive inside, the
   *  reason under it) capped at min($5 / 450,000 LBP, gross); Extra capped
   *  at $5 / 450,000 LBP, offered only where core accepts it (not with the
   *  SMS amount). The shop switches hide either side inside the box. */
  const adjustFor = (
    currencies: SettleCurrency[],
    onDiscount: (d: Money[]) => void,
    onExtra: (e: Money[]) => void,
  ): MultiPaymentAdjust => ({
    perCurrency: true,
    discount: {
      onChange: onDiscount,
      max: currencies.map((c) => ({
        amount: settleDiscountRoom(c, grossOf(c)),
        currency: c,
      })),
      reason: {
        value: discountReason,
        onChange: setDiscountReason,
        testId: "settle-discount-reason",
      },
    },
    ...(sms === null
      ? {
          extra: {
            onChange: onExtra,
            max: currencies.map((c) => ({
              amount: SHORTFALL_MAX[c],
              currency: c,
            })),
          },
        }
      : {}),
  });
  const discountFillKey = SETTLE_CURRENCIES.map(
    (c) => `${c}:${discountOf(c)}:${extraOf(c)}`,
  ).join("|");
  /** What the main box's lines pay, per currency (net of the Discount, plus
   *  the Extra). The box itself gets the GROSS figure (`mainGrossTotals`)
   *  and takes its own Discount off / adds its own Extra. */
  const mainTotals = mainCurrencies.map((c) => ({
    // LIRA-370 — settling from the SMS, the box pays what the SMS says.
    amount: netOf(c),
    currency: c,
  }));
  const mainGrossTotals = mainCurrencies.map((c) => ({
    amount: grossOf(c),
    currency: c,
  }));

  // Lines and change legs per currency section, from whichever box owns it.
  const linesByCurrency: PerCurrency<PaymentLine[]> = { USD: [], LBP: [] };
  const returnLegsByCurrency: PerCurrency<PaymentLine[]> = { USD: [], LBP: [] };
  if (mainCurrencies.length > 0 && convertsCurrency) {
    // LIRA-359 — each currency is paid by its own lines first; what one
    // currency's lines pay beyond its amount covers the other, converted at
    // the box rate (the ONE split, core). Extra stays in its own currency.
    const split = splitBoxLinesAcrossCurrencies(
      mainLines,
      Object.fromEntries(mainTotals.map((tot) => [tot.currency, tot.amount])),
      rate,
    );
    const extras: Partial<Record<SettleCurrency, number>> = {};
    for (const tot of mainTotals) {
      extras[tot.currency] =
        settleLegsNetIn(toLegs(split[tot.currency]), tot.currency, rate) -
        tot.amount;
    }
    const change = assignChangeLegs(mainReturnLegs, extras, mainCurrencies[0]);
    for (const c of mainCurrencies) {
      linesByCurrency[c] = split[c];
      returnLegsByCurrency[c] = change[c];
    }
  } else if (mainCurrencies.length > 0) {
    const extras: Partial<Record<SettleCurrency, number>> = {};
    for (const tot of mainTotals) {
      extras[tot.currency] = sumAmounts(mainLines, tot.currency) - tot.amount;
    }
    const change = assignChangeLegs(mainReturnLegs, extras, mainCurrencies[0]);
    for (const c of mainCurrencies) {
      linesByCurrency[c] = mainLines.filter((l) => l.currencyCode === c);
      returnLegsByCurrency[c] = change[c];
    }
  }
  for (const c of SETTLE_CURRENCIES) {
    if (mainCurrencies.includes(c) || !bases[c].shown) continue;
    if (bases[c].coveredWithoutMoney) continue;
    linesByCurrency[c] = sideLines[c];
    returnLegsByCurrency[c] = sideReturnLegs[c];
  }

  const sections: PerCurrency<SectionState> = (() => {
    const lines = linesByCurrency;
    const returnLegs = returnLegsByCurrency;
    const withMoney = {} as PerCurrency<
      SectionBase & { hasMoney: boolean; commission: number }
    >;
    for (const c of SETTLE_CURRENCIES) {
      const commission = sms
        ? sms[c].derived.commission
        : parseAmount(commissionInput[c]);
      withMoney[c] = {
        ...bases[c],
        hasMoney:
          sumAmounts(lines[c]) > 0 ||
          sumAmounts(returnLegs[c]) > 0 ||
          commission > 0 ||
          discountOf(c) > 0,
        commission,
      };
    }
    // LIRA-359 — when converting, every line counts toward its section at
    // the box rate, as the server counts it (settleLegsNetIn).
    // LIRA-413 — preview = server: the settle Extra is taken off the money
    // before the allocator sees it (rows close at what was owed, no overpay
    // credit for it).
    const moneyOf = (c: SettleCurrency) => ({
      inSame:
        (convertsCurrency
          ? settleLegsNetIn(toLegs(lines[c]), c, rate)
          : sumAmounts(lines[c], c)) - extraOf(c),
      outSame: convertsCurrency
        ? settleLegsNetIn(toLegs(returnLegs[c]), c, rate)
        : sumAmounts(returnLegs[c], c),
      commission: withMoney[c].commission,
      // LIRA-372 — preview = server: the discount closes rows like money.
      waive: discountOf(c),
    });
    // A currency goes in the payload when money or commission was entered
    // in it (FR-002: an untouched currency stays unchanged), or when the
    // credit / day netting covers the picked days on its own (nothing to
    // pay: sent with `payments: []`). With nothing entered anywhere, a
    // currency whose credits close debts on their own is sent the same way.
    const anyMoney = SETTLE_CURRENCIES.some((c) => withMoney[c].hasMoney);
    const out = {} as PerCurrency<SectionState>;
    for (const c of SETTLE_CURRENCIES) {
      const s = withMoney[c];
      let alloc: AccountSettleAllocResult | null = null;
      if (s.rows.length > 0 || s.hasMoney || s.creditUsed > 0) {
        const candidate = allocateSection(
          selectedRows,
          c,
          s.direction,
          moneyOf(c),
          { rows: accountRows, creditUsed: s.creditUsed },
          sms ? { coveredTypes, split: smsSplit(c) } : undefined,
        );
        if (
          s.hasMoney ||
          (s.coveredWithoutMoney && candidate.takes.length > 0) ||
          (!anyMoney && candidate.closed.length > 0)
        ) {
          alloc = candidate;
        }
      }
      out[c] = {
        ...s,
        included: alloc !== null,
        alloc,
        commissionProblem: null,
        headline: sms ? sms[c].sms : s.owed,
      };
    }
    // Owner 2026-10-15: the commission never changes what the money
    // covers (nor the box totals, nor the extra) — it is credited to the
    // account after the payment. It still needs a commission-carrying
    // transfer this payment closes, to be recognised as profit (FR-012).
    // LIRA-384: when none closes in its own currency, the transfers the
    // other currency closes carry it (`commissionPool`, the server's rule),
    // so the warning shows only when none closes in either.
    for (const c of SETTLE_CURRENCIES) {
      const sec = out[c];
      if (
        sms ||
        !sec.alloc ||
        sec.commission <= 0 ||
        !sec.alloc.commission_without_closed_model1
      ) {
        continue;
      }
      const pool = commissionPool(
        [],
        SETTLE_CURRENCIES.filter((o) => o !== c).flatMap(
          (o) => out[o].alloc?.commission_pool_ids ?? [],
        ),
      );
      if (pool.rows.length === 0) {
        out[c] = {
          ...sec,
          commissionProblem: t("accountSettle.commissionProblem"),
        };
      }
    }
    return out;
  })();

  const includedSections = SETTLE_CURRENCIES.map((c) => sections[c]).filter(
    (s) => s.included,
  );
  // LIRA-359 (owner 2026-10-29) — one line under the boxes: what every box
  // is paid, added up by the currency it is paid in ("$200.00 + 700,000 LBP").
  const paidTotal = (() => {
    const total = settleLegsTotalByCurrency(
      SETTLE_CURRENCIES.flatMap((c) => [
        ...toLegs(linesByCurrency[c]),
        ...toLegs(returnLegsByCurrency[c]).map((l) => ({
          ...l,
          direction: "OUT" as const,
        })),
      ]),
    );
    const parts = [
      ...(Math.abs(total.usd) >= SETTLE_EPS.USD
        ? [formatMoney(total.usd, "USD")]
        : []),
      ...(Math.abs(total.lbp) >= SETTLE_EPS.LBP
        ? [formatMoney(total.lbp, "LBP")]
        : []),
    ];
    return parts.length > 0 ? parts.join(" + ") : null;
  })();
  // LIRA-399 (owner 2026-11-18, option A) — on the main-system supplier the
  // Cash entry of the method list is split in two, drawer named: "Cash ·
  // OMT Cash Drawer" (CASH) and "Cash · General" (CASH_GENERAL). Each line
  // chooses its own drawer; the leg carries it (`legFromMethodCode`).
  const paymentMethodOptions = useMemo(
    () =>
      systemCashDrawer === null
        ? methods
        : withCashDrawerMethods(methods, {
            system:
              systemCashDrawer === "Whish_System"
                ? tPayment("cashDrawerChoice.whish")
                : tPayment("cashDrawerChoice.omt"),
            general: tPayment("cashDrawerChoice.general"),
          }),
    [methods, systemCashDrawer, tPayment],
  );
  const hasCommissionProblem = includedSections.some(
    (s) => s.commissionProblem !== null,
  );
  const creditTooHigh = includedSections.some(
    (s) => s.alloc?.credit_used_too_high === true,
  );
  // LIRA-372 — the server's discount refusals, shown before Confirm (R6).
  const discountProblem: string | null = (() => {
    const discounted = includedSections.filter(
      (s) => discountOf(s.currency) > 0,
    );
    if (discounted.length === 0) return null;
    if (new Set(discounted.map((s) => s.direction)).size > 1) {
      return t("accountSettle.discountOpposite", {
        name: account.account_name,
      });
    }
    for (const s of discounted) {
      const a = s.alloc;
      if (!a) continue;
      if (Math.abs(a.extra) > SETTLE_EPS[s.currency]) {
        return t("accountSettle.discountWithExtra");
      }
      const waivedPartial = [a.partial, a.account_partial].some(
        (part) =>
          part !== null &&
          a.takes.some(
            (tk) =>
              tk.source === "WAIVE" &&
              tk.kind === part.kind &&
              tk.id === part.id,
          ),
      );
      if (waivedPartial) return t("accountSettle.discountPartial");
    }
    return null;
  })();
  // LIRA-413 — the server's Extra refusal, shown before Confirm: with an
  // Extra the picked rows must close exactly (no part payment, no overpay
  // credit on top). The allocator already sees the money net of the Extra.
  const extraProblem: string | null = (() => {
    for (const s of includedSections) {
      const extra = extraOf(s.currency);
      const a = s.alloc;
      if (extra <= 0 || !a) continue;
      const eps = SETTLE_EPS[s.currency];
      if (Math.abs(a.remaining_after) > eps || Math.abs(a.extra) > eps) {
        return t("accountSettle.extraNotExact", {
          amount: formatMoney(extra, s.currency),
          defaultValue:
            "With an extra, pay exactly what is owed plus the extra of {{amount}}.",
        });
      }
    }
    return null;
  })();
  const confirmDisabled =
    submitting ||
    !unsettledQuery.isSuccess ||
    selection.selections.length === 0 ||
    includedSections.length === 0 ||
    hasCommissionProblem ||
    creditTooHigh ||
    discountProblem !== null ||
    extraProblem !== null;

  /**
   * THE settle payload (rule 22): the normal settle and "Settle old history
   * up to…" (T041) both build it here; only the selection, the sections and
   * the credit used differ. Every selection key comes from
   * `buildDaySelections`; `selections` is always sent (an absent list means
   * "the whole account" to the server).
   */
  const buildSettlePayload = (
    sel: DaySelectionsResult,
    perCurrency: NonNullable<SettleAccountRequest["per_currency"]>,
    creditUsed: { usd: number; lbp: number },
  ): SettleAccountRequest => {
    const trimmedNote = note.trim();
    return {
      per_currency: perCurrency,
      selections: sel.selections,
      include_account_credits: true,
      credit_used: creditUsed,
      expected_owed: sel.expected_owed,
      exchange_rate: rate,
      ...(trimmedNote ? { note: trimmedNote } : {}),
      // LIRA-256 — only when the statement covers some types.
      ...(coveredTypes ? { covered_omt_service_types: coveredTypes } : {}),
      // "Set custom time" — the old-history settle carries it too.
      ...(transactionTime ? { transaction_time: transactionTime } : {}),
      // LIRA-372 — the Discount line's reason, with a discount only.
      ...(SETTLE_CURRENCIES.some((c) => (perCurrency[c]?.waive ?? 0) > 0) &&
      discountReason.trim()
        ? { discount_reason: discountReason.trim() }
        : {}),
    };
  };

  const handleSubmit = async () => {
    if (confirmDisabled) return;
    setSubmitting(true);
    setError(null);
    try {
      const perCurrency: NonNullable<SettleAccountRequest["per_currency"]> = {};
      for (const s of includedSections) {
        const c = s.currency;
        perCurrency[c] = {
          direction: s.direction,
          // ONE payload (rule 22): money handed over + change handed back
          // (OUT legs, any currency, cash only — LIRA-315).
          payments: [
            ...linesByCurrency[c]
              .filter((l) => l.amount > 0)
              .map((l) => ({
                // LIRA-399 — "Cash · General" becomes CASH + cash_drawer.
                ...legFromMethodCode(l.method),
                currency_code: l.currencyCode,
                // LIRA-359 — a line may be in the other currency: round
                // it in its own currency.
                amount: roundMoney(
                  l.amount,
                  l.currencyCode === "LBP" ? "LBP" : "USD",
                ),
              })),
            ...returnLegsByCurrency[c]
              .filter((l) => l.amount > 0)
              .map((l) => ({
                ...legFromMethodCode(l.method),
                currency_code: l.currencyCode,
                amount: roundMoney(
                  l.amount,
                  l.currencyCode === "LBP" ? "LBP" : "USD",
                ),
                direction: "OUT" as const,
              })),
          ],
          // LIRA-370 — settling from the SMS: its figure, and the commission
          // it implies (the server works it out again and refuses a
          // different one as stale).
          ...(sms
            ? {
                sms_amount: roundMoney(sms[c].sms, c),
                commission: roundMoney(s.commission, c),
              }
            : s.commission > 0
              ? { commission: roundMoney(s.commission, c) }
              : {}),
          // LIRA-372 — the Discount line (the server's `waive`).
          ...(discountOf(c) > 0 ? { waive: roundMoney(discountOf(c), c) } : {}),
          // LIRA-413 — the settle Extra (never with `waive`: the box offers
          // one side at a time; never with `sms_amount`: not offered there).
          ...(extraOf(c) > 0 ? { extra: roundMoney(extraOf(c), c) } : {}),
        };
      }
      const usedIn = (c: SettleCurrency) =>
        sections[c].included ? selection.credit_used[CURRENCY_KEY[c]] : 0;
      const payload = buildSettlePayload(selection, perCurrency, {
        usd: usedIn("USD"),
        lbp: usedIn("LBP"),
      });

      const result = await settleMutation.mutateAsync(payload);
      if (!result.success) {
        const message = result.error || t("settle.failed");
        setError(message);
        // FR-021 — someone else changed the account: show the new amounts,
        // keep what the operator picked and typed (the picked days and the
        // credit are frozen so the payment box is not re-filled).
        if (isSettleStaleMessage(message)) {
          setPickedState(new Set(picked));
          setCreditInput({
            USD: formatCreditInput(credit.USD.used, "USD"),
            LBP: formatCreditInput(credit.LBP.used, "LBP"),
          });
          void unsettledQuery.refetch();
          void monthQuery.refetch();
        }
        return;
      }

      const summary = includedSections
        .map((s) => {
          const paid = sumAmounts(linesByCurrency[s.currency], s.currency);
          if (paid <= 0) return null;
          return s.direction === "PAY"
            ? t("accountSettle.summaryPaid", {
                money: formatMoney(paid, s.currency),
              })
            : t("accountSettle.summaryReceived", {
                money: formatMoney(paid, s.currency),
              });
        })
        .filter(Boolean)
        .join(", ");
      appEvents.emit(
        "notification:show",
        summary
          ? t("accountSettle.doneWithSummary", {
              name: account.account_name,
              summary,
            })
          : t("accountSettle.done", { name: account.account_name }),
        "success",
      );
      setTransactionTime(undefined);
      onSettled();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settle.failed"));
    } finally {
      setSubmitting(false);
    }
  };

  // ── Settle old history up to… (T041, FR-021) ───────────────────────────
  // One-time step: the account credits pay every open transfer on or before
  // a date, oldest first, per currency, with no money. Same builder, same
  // allocator and same settle call as the normal settle (rules 14 / 22).
  const [oldOpen, setOldOpen] = useState(false);
  const [oldUpTo, setOldUpTo] = useState("");
  const oldHistory = useMemo(() => {
    if (!oldOpen || !oldUpTo) return null;
    const pickedDays = new Set(
      rows
        .filter(
          (r) =>
            r.row_scope === "DAY" &&
            r.shop_day <= oldUpTo &&
            isSettleRowOpen(r),
        )
        .map((r) => r.shop_day),
    );
    const scope = rowScopeTypes ? { coveredTypes: rowScopeTypes } : {};
    const base = buildDaySelections(rows, { pickedDays, ...scope });
    // Credit = min(owed, credit) where the old days owe; none elsewhere.
    const creditWanted = { usd: 0, lbp: 0 };
    for (const c of SETTLE_CURRENCIES) {
      const k = CURRENCY_KEY[c];
      const owed = base.owed[k];
      const available = Math.max(0, -base.account_credit[k]);
      creditWanted[k] = owed > 0 ? roundMoney(Math.min(owed, available), c) : 0;
    }
    const sel = buildDaySelections(rows, {
      pickedDays,
      ...scope,
      creditUsed: creditWanted,
    });
    const selKeys = new Set(sel.selections.map(accountRowKey));
    const selRows = rows.filter((r) => selKeys.has(accountRowKey(r)));
    const perCurrency: NonNullable<SettleAccountRequest["per_currency"]> = {};
    const creditUsed = { usd: 0, lbp: 0 };
    const allocs: Partial<PerCurrency<AccountSettleAllocResult>> = {};
    for (const c of SETTLE_CURRENCIES) {
      const k = CURRENCY_KEY[c];
      if (rowsInCurrency(selRows, c).length === 0) continue;
      const direction: SettleDirection =
        directionFromOwed(sel.owed[k], c) === "COLLECT" ? "COLLECT" : "PAY";
      const alloc = allocateSection(
        selRows,
        c,
        direction,
        { inSame: 0, outSame: 0, commission: 0 },
        { rows: accountRows, creditUsed: creditWanted[k] },
      );
      // Only a currency the credit actually pays something in is sent.
      if (alloc.takes.length === 0 || alloc.credit_used_too_high) continue;
      perCurrency[c] = { direction, payments: [] };
      creditUsed[k] = creditWanted[k];
      allocs[c] = alloc;
    }
    // "Confirm is off when nothing would close": at least one old transfer
    // must end fully paid (a part-payment alone does not count).
    let closesAny = false;
    const days: OldHistoryDay[] = [...pickedDays].sort().map((day) => {
      const left: PerCurrency<number> = { USD: 0, LBP: 0 };
      for (const r of selRows.filter((x) => x.shop_day === day)) {
        const key = accountRowKey(r);
        for (const c of SETTLE_CURRENCIES) {
          const before = rowRemaining(r, c);
          if (Math.abs(before) <= SETTLE_EPS[c]) continue;
          const alloc = allocs[c];
          const after = !alloc
            ? before
            : alloc.partial && accountRowKey(alloc.partial) === key
              ? alloc.partial.remaining
              : alloc.closed.some((x) => accountRowKey(x) === key)
                ? 0
                : before;
          if (alloc && Math.abs(after) <= SETTLE_EPS[c]) closesAny = true;
          left[c] = roundMoney(left[c] + after, c);
        }
      }
      const open = SETTLE_CURRENCIES.some(
        (c) => Math.abs(left[c]) > SETTLE_EPS[c],
      );
      return { day, status: open ? "open" : "closes", left };
    });
    return {
      days,
      sel,
      perCurrency,
      creditUsed,
      anything: Object.keys(perCurrency).length > 0 && closesAny,
    };
  }, [oldOpen, oldUpTo, rows, rowScopeTypes, accountRows]);

  const handleOldHistorySubmit = async () => {
    if (!oldHistory?.anything || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await settleMutation.mutateAsync(
        buildSettlePayload(
          oldHistory.sel,
          oldHistory.perCurrency,
          oldHistory.creditUsed,
        ),
      );
      if (!result.success) {
        const message = result.error || t("settle.failed");
        setError(message);
        // FR-021 (LIRA-322) — the account changed meanwhile: reload.
        if (isSettleStaleMessage(message)) {
          void unsettledQuery.refetch();
          void monthQuery.refetch();
        }
        return;
      }
      appEvents.emit(
        "notification:show",
        t("accountSettle.oldHistory.done", {
          name: account.account_name,
          day: dayLabel(oldUpTo),
        }),
        "success",
      );
      setTransactionTime(undefined);
      onSettled();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settle.failed"));
    } finally {
      setSubmitting(false);
    }
  };

  // ── See transactions (owner mock 2026-10-26 §7) ─────────────────────────
  // The picked days' rows, paid ones too, beside the calendar. Paid rows and
  // full amounts come from the month reads (every month with a picked day,
  // shared cache with the calendar); open status, what is left and the tick
  // come from the open queue and `buildDaySelections` (`selectedKeys`), so
  // the table can never disagree with the payload (rule 14). Unticking here
  // writes the sheet's `untickedRows`.
  const [txOpen, setTxOpen] = useState(false);
  const [txScroll, setTxScroll] = useState<{ day: string; seq: number } | null>(
    null,
  );
  const txPanelId = useId();
  const pickedMonths = useMemo(
    () => [...new Set(pickedSorted.map((d) => d.slice(0, 7)))],
    [pickedSorted],
  );
  const txMonthQueries = useSupplierAccountMonthsRowsQueries(
    account.account_supplier_id,
    pickedMonths,
    txOpen,
  );
  // Worked out on every render (a few dozen rows): the month reads are a
  // variable-length list, which a hook dependency array cannot hold.
  // LIRA-398 — each picked row's outcome (closes / part-paid / untouched)
  // from the sections' allocation preview; a row in both currencies keeps
  // the weaker outcome (part-paid, then untouched).
  const outcomeByKey = (() => {
    const rank = { closes: 0, "part-paid": 1, untouched: 2 } as const;
    const out = new Map<string, SettleRowOutcome>();
    for (const c of SETTLE_CURRENCIES) {
      const sec = sections[c];
      for (const row of sec.rows) {
        const key = accountRowKey(row);
        const o = rowOutcome(sec, row, t);
        const prev = out.get(key);
        if (!prev || rank[o.status] > rank[prev.status]) out.set(key, o);
      }
    }
    return out;
  })();
  const txRows: SettleTransactionRow[] = (() => {
    const queueByKey = new Map(rows.map((r) => [accountRowKey(r), r]));
    const byKey = new Map<string, AccountUnsettledRow>();
    for (const { data } of txMonthQueries) {
      for (const r of (data ?? []) as AccountUnsettledRow[]) {
        if (r.row_scope === "DAY" && picked.has(r.shop_day)) {
          byKey.set(accountRowKey(r), r);
        }
      }
    }
    // A month not read yet (or the table closed): its open rows still show.
    for (const r of rows) {
      const key = accountRowKey(r);
      if (r.row_scope === "DAY" && picked.has(r.shop_day) && !byKey.has(key)) {
        byKey.set(key, r);
      }
    }
    return [...byKey.values()]
      .sort(
        (a, b) =>
          a.shop_day.localeCompare(b.shop_day) ||
          a.created_at.localeCompare(b.created_at) ||
          a.id - b.id,
      )
      .map((r): SettleTransactionRow => {
        const key = accountRowKey(r);
        const q = queueByKey.get(key);
        const open = q !== undefined && isSettleRowOpen(q);
        // LIRA-378 — the row scope, not the commission scope: in SMS mode
        // every picked transfer stays in whatever is ticked.
        const waiting = open && isSettleRowWaiting(q, rowScopeTypes);
        return {
          key,
          id: r.id,
          day: r.shop_day,
          label: detailLabel(r),
          memberTag: r.source_name || null,
          nameRef: txNameRef(q ?? r, (ref) =>
            t("accountSettle.transactions.ref", { ref }),
          ),
          amount_usd: r.amount_usd,
          amount_lbp: r.amount_lbp,
          left_usd: open ? q.remaining_usd : 0,
          left_lbp: open ? q.remaining_lbp : 0,
          status: !open ? "paid" : waiting ? "waiting" : "open",
          checked: selectedKeys.has(key),
          outcome: outcomeByKey.get(key) ?? null,
        };
      });
  })();
  const txCount = countOpenSettleTransactions(txRows, picked);
  /** Scroll the open table to `day`; nothing while it is closed (owner
   *  2026-10-27: a day tap only picks / unpicks). */
  const scrollTableTo = (day: string) => {
    if (txOpen) setTxScroll((prev) => ({ day, seq: (prev?.seq ?? 0) + 1 }));
  };

  // ── Account lines an undo / void wrote (T037, FR-016b) ──────────────────
  const reliefRows = accountRows.filter(
    (r) => r.relief_origin && isSettleRowOpen(r),
  );
  /** The ↺ line's day link: show that day's month (and its rows, when the
   *  table is open). */
  const goToDay = (day: string) => {
    setMonth(day.slice(0, 7));
    scrollTableTo(day);
  };

  // LIRA-398 — SMS mode: a currency with nothing owed and nothing typed has
  // no section at all (its SMS box lives in `SmsEntry`); no "Nothing owed"
  // line, no Pay / Collect choice.
  const sideSections = SETTLE_CURRENCIES.map((c) => sections[c]).filter(
    (s) =>
      s.shown &&
      !mainCurrencies.includes(s.currency) &&
      !(sms !== null && s.canChooseDirection),
  );
  const hiddenSections = sms
    ? []
    : SETTLE_CURRENCIES.map((c) => sections[c]).filter((s) => !s.shown);
  /** The sections on screen (main box first), for the "Still owed after"
   *  line under the Total. */
  const stillOwedSections = [
    ...mainCurrencies.map((c) => sections[c]),
    ...sideSections,
  ];
  // LIRA-398 — how many picked rows this payment closes / part-pays /
  // leaves, over the section's currencies (the per-row list is in the
  // "See transactions" panel).
  const outcomeSummary = (() => {
    const withRows = stillOwedSections.filter((s) => s.rows.length > 0);
    if (withRows.length === 0) return null;
    let closes = 0;
    let partial = 0;
    let untouched = 0;
    const partialLeft: string[] = [];
    for (const s of withRows) {
      for (const row of s.rows) {
        const o = rowOutcome(s, row, t);
        if (o.status === "closes") closes += 1;
        else if (o.status === "part-paid") {
          partial += 1;
          if (s.alloc?.partial) {
            partialLeft.push(
              formatMoney(s.alloc.partial.remaining, s.currency),
            );
          }
        } else untouched += 1;
      }
    }
    return { closes, partial, untouched, partialLeft: partialLeft.join(" · ") };
  })();

  const creditCurrencies = SETTLE_CURRENCIES.filter(
    (c) => credit[c].total > SETTLE_EPS[c],
  );
  // The boxes are re-created (re-filled with the new pre-fill) when the
  // operator changes WHAT is settled — the picked days, the credit, the
  // statement types — never when the queue refetches after a stale refusal
  // (FR-021: the lines the operator typed are kept).
  // LIRA-370 — and when the SMS figure changes (the box pays it).
  const scopeKey = `${pickedSorted.join(",")}|${[...untickedRows].sort().join(",")}|${credit.USD.used}|${credit.LBP.used}|${coveredTypes?.join(",") ?? "all"}${sms ? `|${sms.USD.sms}|${sms.LBP.sms}` : ""}`;

  const handleCommissionChange = (c: SettleCurrency, raw: string) =>
    setCommissionInput((prev) => ({ ...prev, [c]: raw }));

  const dayLabel = (day: string) =>
    fmt.formatDate(dayDate(day), { day: "numeric", month: "short" });

  return (
    <div
      className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="supplier-account-settle-sheet"
    >
      <SettleSheetLayout
        open={txOpen}
        panelId={txPanelId}
        onMouseDown={(e) => e.stopPropagation()}
        panel={
          <SettleTransactionsPanel
            rows={txRows}
            pickedDays={picked}
            dayLabel={(day) =>
              fmt.formatDate(dayDate(day), {
                weekday: "short",
                day: "numeric",
                month: "short",
              })
            }
            onToggleRow={handleToggleRow}
            onClose={() => setTxOpen(false)}
            scrollToDay={txScroll}
            loading={txMonthQueries.some((q) => q.isLoading)}
            error={txMonthQueries.some((q) => q.isError)}
          />
        }
      >
        <div className="flex items-start justify-between mb-4">
          <div>
            <h3 className="text-xl font-bold text-white">
              {t("accountSettle.title", { name: account.account_name })}
            </h3>
            <div className="text-xs text-slate-400 mt-1">
              {t("accountSettle.calendar.intro")}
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
          <div
            className="space-y-3"
            data-testid="supplier-account-settle-calendar"
          >
            {monthQuery.isError ? (
              <div className="text-red-400 text-xs py-4 text-center">
                {t("accountSettle.calendar.monthFailed")}
              </div>
            ) : monthQuery.isLoading ? (
              <div className="text-slate-400 text-xs py-4 text-center">
                {t("accountSettle.calendar.monthLoading")}
              </div>
            ) : (
              <SettleCalendar
                month={month}
                days={days}
                today={today}
                picked={picked}
                partlyPicked={partlyPickedDays}
                onToggleDay={handleToggleDay}
                onOpenDay={scrollTableTo}
                onPrevMonth={() => setMonth((m) => shiftMonth(m, -1))}
                onNextMonth={
                  month < currentMonth
                    ? () => setMonth((m) => shiftMonth(m, 1))
                    : undefined
                }
                leftOutDays={leftOutDays}
                monthLeft={monthLeftTotals}
                olderUnselected={olderUnselected}
                seeTransactions={{
                  count: txCount,
                  expanded: txOpen,
                  controlsId: txPanelId,
                  onToggle: () => setTxOpen(!txOpen),
                }}
                // LIRA-345 — the ↺ hover text names the supplier settled.
                formatMark={(m) => {
                  const params = {
                    amount: formatMoney(Math.abs(m.amount), m.currency),
                    ref: m.ref.startsWith("#") ? m.ref : `#${m.ref}`,
                    name: account.account_name,
                  };
                  return m.origin === "UNDO"
                    ? t("accountSettle.calendar.markOwedName", params)
                    : t("accountSettle.calendar.markCreditName", params);
                }}
              />
            )}
            {unsettledQuery.isSuccess && (
              <SettleSelectionBar
                count={picked.size}
                firstDay={pickedSorted[0] ? dayLabel(pickedSorted[0]) : ""}
                lastDay={newestPicked ? dayLabel(newestPicked) : ""}
                totals={selection.owed}
                leftOutCount={leftOutDays.size}
                onClear={() => setPickedState(new Set())}
                onPickAllOpen={() => setPickedState(new Set(openDays))}
              />
            )}
          </div>

          {showStatementTypes && (
            <OmtCoveredTypesPicker
              value={coveredTypes}
              onChange={handleCoveredChange}
              testIdPrefix="supplier-account-settle-covered"
              heading={t("settleTab.coveredHeading")}
              emptyMeans={settlesFromSms ? "none" : "all"}
            />
          )}

          {/* LIRA-370 (R7) — settling from the SMS, the ticked types decide
              whose commission this SMS pays: said out loud, never silent.
              LIRA-378 — nothing ticked is said out loud too. */}
          {/* LIRA-398 — nothing ticked needs no sentence: the picker reads
              "No commission". Ticked types are listed. */}
          {settlesFromSms &&
            coveredTypes !== undefined &&
            coveredTypes.length > 0 && (
              <p
                className="text-xs text-amber-300"
                data-testid="supplier-account-settle-sms-includes"
              >
                {t("accountSettle.sms.includes", {
                  types: coveredTypes
                    .map((ct) => coveredTypeLabel(ct))
                    .join(", "),
                })}
              </p>
            )}
          {/* LIRA-398 (owner 2026-11-18, option A) — ONE line: the commission
              OMT keeps owing after this settlement = what these days leave
              owed + the shares earlier settlements left; the split and the
              earlier shares' types in muted text. */}
          {sms &&
            (() => {
              const these = SETTLE_CURRENCIES.map((c) => ({
                c,
                amount: sms[c].staysOwed,
              })).filter((x) => x.amount > SETTLE_EPS[x.c]);
              const earlier = SETTLE_CURRENCIES.map((c) => ({
                c,
                amount: roundMoney(
                  owedShares
                    .filter((sh) => sh.currency === c)
                    .reduce((tot, sh) => tot + sh.amount, 0),
                  c,
                ),
              })).filter((x) => x.amount > SETTLE_EPS[x.c]);
              if (these.length === 0 && earlier.length === 0) return null;
              const total = SETTLE_CURRENCIES.map((c) => ({
                c,
                amount: roundMoney(
                  (these.find((x) => x.c === c)?.amount ?? 0) +
                    (earlier.find((x) => x.c === c)?.amount ?? 0),
                  c,
                ),
              })).filter((x) => x.amount > SETTLE_EPS[x.c]);
              const money = (xs: { c: SettleCurrency; amount: number }[]) =>
                xs.map((x) => formatMoney(x.amount, x.c)).join(" · ");
              const byType = new Map<string, string[]>();
              for (const c of SETTLE_CURRENCIES) {
                const sums = new Map<string, number>();
                for (const sh of owedShares.filter((x) => x.currency === c)) {
                  sums.set(
                    sh.omt_service_type,
                    roundMoney(
                      (sums.get(sh.omt_service_type) ?? 0) + sh.amount,
                      c,
                    ),
                  );
                }
                for (const [ty, v] of sums) {
                  byType.set(ty, [
                    ...(byType.get(ty) ?? []),
                    formatMoney(v, c),
                  ]);
                }
              }
              return (
                <div className="space-y-0.5 text-xs">
                  <p
                    className="text-indigo-200"
                    data-testid={
                      earlier.length === 0
                        ? "supplier-account-settle-sms-stays-owed"
                        : "supplier-account-settle-sms-owed-total"
                    }
                  >
                    {t("accountSettle.sms.owedTotal", {
                      name: account.account_name,
                      amount: money(total),
                    })}
                  </p>
                  {earlier.length > 0 && (
                    <p className="text-slate-400">
                      <span data-testid="supplier-account-settle-owed-shares">
                        {t("accountSettle.sms.owedEarlier", {
                          amount: money(earlier),
                        })}
                      </span>
                      {these.length > 0 && (
                        <>
                          {" · "}
                          <span data-testid="supplier-account-settle-sms-stays-owed">
                            {t("accountSettle.sms.owedTheseDays", {
                              amount: money(these),
                            })}
                          </span>
                        </>
                      )}
                    </p>
                  )}
                  {byType.size > 0 && (
                    <p className="text-slate-500">
                      {[...byType.entries()]
                        .map(
                          ([ty, amounts]) =>
                            `${coveredTypeLabel(ty)} ${amounts.join(" · ")}`,
                        )
                        .join(" · ")}
                    </p>
                  )}
                </div>
              );
            })()}

          {unsettledQuery.isLoading ? (
            <div className="text-slate-400 text-xs py-4 text-center">
              {t("accountSettle.loading")}
            </div>
          ) : unsettledQuery.isError ? (
            <div className="text-red-400 text-xs py-4 text-center">
              {t("accountSettle.loadFailed", { name: account.account_name })}
            </div>
          ) : rows.length === 0 ? (
            <div className="text-slate-500 text-xs py-4 text-center">
              {t("accountSettle.empty", { name: account.account_name })}
            </div>
          ) : null}

          {unsettledQuery.isSuccess &&
            creditCurrencies.map((c) => {
              const lc = c.toLowerCase();
              const typed = creditInput[c];
              const shownValue =
                typed !== null && parseAmount(typed) <= credit[c].limit
                  ? typed
                  : formatCreditInput(credit[c].used, c);
              return (
                <div
                  key={c}
                  data-testid={`supplier-account-settle-credit-line-${lc}`}
                  className="flex flex-wrap items-center gap-2 bg-emerald-950/40 border border-emerald-800/60 rounded-xl px-3 py-2 text-xs text-emerald-300"
                >
                  <label htmlFor={`supplier-account-settle-credit-${lc}`}>
                    {t("accountSettle.calendar.useCredit", {
                      name: account.account_name,
                    })}
                  </label>
                  <input
                    id={`supplier-account-settle-credit-${lc}`}
                    type="text"
                    inputMode={c === "USD" ? "decimal" : "numeric"}
                    data-testid={`supplier-account-settle-credit-${lc}`}
                    value={shownValue}
                    // LIRA-370 — from the SMS, all usable credit is used.
                    readOnly={settlesFromSms}
                    onChange={(e) => handleCreditChange(c, e.target.value)}
                    className="w-28 bg-slate-900 border border-slate-600 rounded-lg px-2 py-1 text-white text-sm font-mono focus:outline-none focus:border-emerald-500"
                  />
                  <span
                    data-testid={`supplier-account-settle-credit-total-${lc}`}
                  >
                    {t("accountSettle.calendar.creditOf", {
                      total: formatMoney(credit[c].total, c),
                    })}
                  </span>
                </div>
              );
            })}

          {/* LIRA-344 — "Remove credit" on each open account credit
              (admin). After a removal the credit box re-defaults. */}
          {unsettledQuery.isSuccess && canRemoveCredit && (
            <AccountCreditRemoval
              accountSupplierId={account.account_supplier_id}
              accountName={account.account_name}
              rows={accountRows}
              dayLabel={dayLabel}
              onRemoved={() => setCreditInput({ USD: null, LBP: null })}
              onStale={() => void unsettledQuery.refetch()}
            />
          )}

          {/* LIRA-343 T037 (FR-016b) — what an undo / void moved to the
              account, naming its origin, with a link to the day it
              happened (that day carries the ↺ mark). */}
          {unsettledQuery.isSuccess &&
            reliefRows.map((r) => {
              const lines: string[] = [];
              for (const c of SETTLE_CURRENCIES) {
                const amount = rowRemaining(r, c);
                if (Math.abs(amount) <= SETTLE_EPS[c]) continue;
                const params = {
                  amount: formatMoney(amount, c),
                  ref: r.relief_ref ?? "",
                  name: account.account_name,
                };
                lines.push(
                  r.relief_origin === "UNDO"
                    ? t("accountSettle.calendar.markOwedName", params)
                    : t("accountSettle.calendar.markCreditName", params),
                );
              }
              return (
                <div
                  key={accountRowKey(r)}
                  data-testid="supplier-account-settle-relief-line"
                  className="flex flex-wrap items-center gap-2 bg-indigo-950/40 border border-indigo-800/60 rounded-xl px-3 py-2 text-xs text-indigo-200"
                >
                  <span aria-hidden="true" className="font-bold">
                    ↺
                  </span>
                  <span className="flex-1">{lines.join(" · ")}</span>
                  <button
                    type="button"
                    onClick={() => goToDay(r.shop_day)}
                    className="font-semibold underline underline-offset-[3px] hover:text-white"
                  >
                    {t("accountSettle.calendar.reliefGoToDay", {
                      day: dayLabel(r.shop_day),
                    })}
                  </button>
                </div>
              );
            })}

          {unsettledQuery.isSuccess && sms && (
            <SmsEntry
              sms={sms}
              smsInput={smsValue}
              onSmsChange={handleSmsChange}
              accountName={account.account_name}
              discounts={{ USD: discountOf("USD"), LBP: discountOf("LBP") }}
              directions={{
                USD: bases.USD.direction,
                LBP: bases.LBP.direction,
              }}
            />
          )}

          {unsettledQuery.isSuccess && mainCurrencies.length > 0 && (
            <CurrencySection
              sections={mainCurrencies.map((c) => sections[c])}
              accountName={account.account_name}
              // LIRA-370 — the plain commission field is off in SMS mode.
              showCommission={showCommission && sms === null}
              commissionInput={commissionInput}
              onCommissionChange={handleCommissionChange}
              onChooseDirection={() => {}}
              paymentInput={
                <MultiPaymentInput
                  // Re-created when the currencies, the direction or the
                  // scope change (re-filled with the new pre-fill); NOT on
                  // a refetch after a stale refusal (FR-021).
                  key={`main-${mainDirection}-${mainKeyCurrencies}-${scopeKey}`}
                  label={
                    mainDirection === "PAY"
                      ? t("accountSettle.youPay", {
                          currencies: mainCurrencies.join(" · "),
                        })
                      : t("accountSettle.youReceive", {
                          currencies: mainCurrencies.join(" · "),
                        })
                  }
                  // LIRA-322 — each currency on its own: a line counts only
                  // toward its own currency, never converted or netted.
                  // LIRA-359 — other suppliers convert across currencies.
                  perCurrencyTotals={!convertsCurrency}
                  // LIRA-413 — the GROSS figure: the box takes its own
                  // Discount off and adds its own Extra, per currency.
                  totals={mainGrossTotals}
                  // LIRA-372 (owner option B) — a new Discount / Extra
                  // re-fills each currency's line to what the box pays
                  // with it, even a typed one (per currency, MPI).
                  fill={{ totals: mainTotals, key: discountFillKey }}
                  // LIRA-413 (T031) — Discount (Waive inside) | Extra.
                  adjust={adjustFor(
                    mainCurrencies,
                    setMainDiscountReport,
                    setMainExtraReport,
                  )}
                  // LIRA-343 — pre-filled with what the picked days owe
                  // minus the credit set, one Cash line per currency.
                  prefill={{
                    lines: mainGrossTotals.map((tot) => ({
                      method: "CASH",
                      currencyCode: tot.currency,
                      amount: tot.amount,
                    })),
                  }}
                  totalAmountCurrency={mainCurrencies[0]}
                  currency={mainCurrencies[0]}
                  onChange={setMainLines}
                  // LIRA-315 — change handed back (OUT legs) or, when not
                  // handed back, left on the account (server books it).
                  change={{
                    onReturn: setMainReturnLegs,
                    cashOnly: true,
                    currencies: ["USD", "LBP"],
                  }}
                  unreturnedChangeTo="ACCOUNT_BALANCE"
                  labels={{
                    account: t("accountSettle.accountLabel", {
                      name: account.account_name,
                    }),
                    ...(mainDirection === "COLLECT"
                      ? {
                          owed: t("accountSettle.stillOwes", {
                            name: account.account_name,
                          }),
                        }
                      : {}),
                  }}
                  paymentMethods={paymentMethodOptions}
                  // FR-001 — only the currencies this box settles; LIRA-359:
                  // both when the box converts (not OMT).
                  currencies={(convertsCurrency
                    ? SETTLE_CURRENCIES
                    : mainCurrencies
                  ).map((c) =>
                    c === "USD"
                      ? { code: "USD", symbol: "$" }
                      : { code: "LBP", symbol: "LBP" },
                  )}
                  rate={{ value: exchangeRate, onChange: setPaymentRate }}
                  payer={mainDirection === "PAY" ? "shop" : "customer"}
                />
              }
            />
          )}

          {unsettledQuery.isSuccess &&
            sideSections.map((s) => (
              <CurrencySection
                key={s.currency}
                sections={[s]}
                accountName={account.account_name}
                // LIRA-370 — the plain commission field is off in SMS mode.
                showCommission={showCommission && sms === null}
                commissionInput={commissionInput}
                onCommissionChange={handleCommissionChange}
                onChooseDirection={(dir) =>
                  setDirectionChoice((prev) => ({ ...prev, [s.currency]: dir }))
                }
                paymentInput={
                  s.coveredWithoutMoney ? null : (
                    <MultiPaymentInput
                      // Keyed by currency + direction + scope: a refetch
                      // after a stale refusal keeps the lines the operator
                      // typed.
                      key={`${s.currency}-${s.direction}-${scopeKey}`}
                      label={
                        s.direction === "PAY"
                          ? t("accountSettle.youPay", {
                              currencies: s.currency,
                            })
                          : t("accountSettle.youReceive", {
                              currencies: s.currency,
                            })
                      }
                      // LIRA-413 — the GROSS figure; the box applies its
                      // own Discount / Extra.
                      totals={[
                        { amount: grossOf(s.currency), currency: s.currency },
                      ]}
                      // LIRA-343 (FR-010) — pre-filled with the pre-fill like
                      // the main box; a currency with nothing owed (the
                      // operator chose a direction) starts empty.
                      // LIRA-372 — net of the Discount (plus the Extra),
                      // re-filled when either changes (owner option B).
                      fill={{
                        totals: [
                          {
                            amount: s.canChooseDirection
                              ? 0
                              : netOf(s.currency),
                            currency: s.currency,
                          },
                        ],
                        key: discountFillKey,
                      }}
                      // LIRA-413 (T031) — Discount (Waive inside) | Extra;
                      // none while the operator picks the direction.
                      adjust={
                        s.canChooseDirection
                          ? { waive: false }
                          : adjustFor(
                              [s.currency],
                              (d) =>
                                setSideDiscountReport((prev) => ({
                                  ...prev,
                                  [s.currency]: adjustByCurrency(d, s.currency),
                                })),
                              (e) =>
                                setSideExtraReport((prev) => ({
                                  ...prev,
                                  [s.currency]: adjustByCurrency(e, s.currency),
                                })),
                            )
                      }
                      totalAmountCurrency={s.currency}
                      currency={s.currency}
                      onChange={(next) =>
                        setSideLines((prev) => ({
                          ...prev,
                          [s.currency]: next,
                        }))
                      }
                      change={{
                        onReturn: (next) =>
                          setSideReturnLegs((prev) => ({
                            ...prev,
                            [s.currency]: next,
                          })),
                        cashOnly: true,
                        currencies: ["USD", "LBP"],
                      }}
                      unreturnedChangeTo="ACCOUNT_BALANCE"
                      labels={{
                        account: t("accountSettle.accountLabel", {
                          name: account.account_name,
                        }),
                        ...(s.direction === "COLLECT"
                          ? {
                              owed: t("accountSettle.stillOwes", {
                                name: account.account_name,
                              }),
                            }
                          : {}),
                      }}
                      paymentMethods={paymentMethodOptions}
                      // FR-001 — money in this section is in its own currency;
                      // LIRA-359: either currency when the box converts.
                      currencies={(convertsCurrency
                        ? SETTLE_CURRENCIES
                        : [s.currency]
                      ).map((c) =>
                        c === "USD"
                          ? { code: "USD", symbol: "$" }
                          : { code: "LBP", symbol: "LBP" },
                      )}
                      rate={{ value: exchangeRate, onChange: setPaymentRate }}
                      payer={s.direction === "PAY" ? "shop" : "customer"}
                    />
                  )
                }
              />
            ))}

          {unsettledQuery.isSuccess && hiddenSections.length > 0 && (
            <div className="space-y-1">
              {hiddenSections.map((s) => (
                <div
                  key={s.currency}
                  data-testid={`supplier-account-settle-nothing-owed-${s.currency.toLowerCase()}`}
                  className="flex items-center justify-between gap-2 text-xs text-slate-500 px-1"
                >
                  <span>
                    {t("accountSettle.nothingOwedIn", { currency: s.currency })}
                  </span>
                  <DirectionChoice
                    currency={s.currency}
                    accountName={account.account_name}
                    value={null}
                    onChoose={(dir) =>
                      setDirectionChoice((prev) => ({
                        ...prev,
                        [s.currency]: dir,
                      }))
                    }
                  />
                </div>
              ))}
            </div>
          )}

          {/* LIRA-398 — in SMS mode the box's Paid line already says it;
              "Still owed after" takes the Total's place. */}
          {unsettledQuery.isSuccess && paidTotal && !sms && (
            <div
              data-testid="supplier-account-settle-paid-total"
              className="flex items-center justify-between gap-2 rounded-xl bg-slate-800 px-4 py-3"
            >
              <span className="text-sm font-bold text-white">
                {t("accountSettle.paidTotal")}
              </span>
              <span className="font-mono text-base font-bold text-white">
                {paidTotal}
              </span>
            </div>
          )}
          {/* LIRA-398 (owner 2026-11-18, option A) — ONE result card after
              the payment boxes: what stays owed, what goes on the account
              as extra, how many picked rows close, and the link to the
              per-row Status column. */}
          {unsettledQuery.isSuccess && stillOwedSections.length > 0 && (
            <div
              className="rounded-xl bg-slate-800 px-4 py-3 space-y-2 text-sm"
              data-testid="supplier-account-settle-result"
            >
              <div
                className="flex items-center justify-between gap-2"
                data-testid="supplier-account-settle-still-owed"
              >
                <span className="font-bold text-white">
                  {stillOwedSections.some(
                    (s) => stillOwedOf(s) < -SETTLE_EPS[s.currency],
                  )
                    ? t("accountSettle.stillOwesYouAfter", {
                        name: account.account_name,
                      })
                    : t("accountSettle.stillOwedAfter")}
                </span>
                <span className="font-mono text-base font-bold text-white">
                  {stillOwedSections.map((s, i) => (
                    <span key={s.currency}>
                      {i > 0 && " · "}
                      <span
                        data-testid={`supplier-account-settle-still-owed-${s.currency.toLowerCase()}`}
                      >
                        {formatMoney(
                          roundMoney(stillOwedOf(s), s.currency),
                          s.currency,
                        )}
                      </span>
                    </span>
                  ))}
                </span>
              </div>
              {(() => {
                const extras = stillOwedSections
                  .map((s) => ({
                    currency: s.currency,
                    extra: s.alloc ? s.alloc.extra : 0,
                    changeOther: returnLegsByCurrency[s.currency].some(
                      (l) => l.amount > 0 && l.currencyCode !== s.currency,
                    ),
                  }))
                  .filter((x) => Math.abs(x.extra) > SETTLE_EPS[x.currency]);
                if (extras.length === 0) return null;
                return (
                  <div
                    className="flex items-center justify-between gap-2 text-emerald-300"
                    data-testid={`supplier-account-settle-extra-${extras
                      .map((x) => x.currency.toLowerCase())
                      .join("-")}`}
                  >
                    <span>
                      {extras.some((x) => x.changeOther)
                        ? t("accountSettle.after.extraChangeOther")
                        : t("accountSettle.after.extra", {
                            name: account.account_name,
                          })}
                    </span>
                    <span className="font-mono font-semibold">
                      {extras
                        .map((x) => formatMoney(x.extra, x.currency))
                        .join(t("accountSettle.and"))}
                    </span>
                  </div>
                );
              })()}
              {outcomeSummary && (
                <div
                  className="flex items-center justify-between gap-2 text-xs"
                  data-testid="supplier-account-settle-outcome-summary"
                >
                  <span
                    className={
                      outcomeSummary.partial + outcomeSummary.untouched > 0
                        ? "text-amber-300"
                        : "text-slate-300"
                    }
                  >
                    {[
                      outcomeSummary.closes > 0
                        ? t("accountSettle.outcome.closed", {
                            count: outcomeSummary.closes,
                          })
                        : null,
                      outcomeSummary.partial > 0
                        ? t("accountSettle.outcome.partial", {
                            count: outcomeSummary.partial,
                            left: outcomeSummary.partialLeft,
                          })
                        : null,
                      outcomeSummary.untouched > 0
                        ? t("accountSettle.outcome.untouched", {
                            count: outcomeSummary.untouched,
                          })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setTxOpen(true)}
                    className="font-semibold text-emerald-300 underline underline-offset-[3px] hover:text-white"
                  >
                    {t("accountSettle.transactions.see")} →
                  </button>
                </div>
              )}
            </div>
          )}

          {canSettleOldHistory && unsettledQuery.isSuccess && (
            <OldHistoryPanel
              open={oldOpen}
              onOpen={() => setOldOpen(true)}
              onCancel={() => {
                setOldOpen(false);
                setOldUpTo("");
              }}
              upTo={oldUpTo}
              maxDay={settleDay}
              onUpToChange={setOldUpTo}
              accountName={account.account_name}
              preview={oldHistory}
              dayLabel={dayLabel}
              submitting={submitting}
              onConfirm={handleOldHistorySubmit}
            />
          )}

          <div>
            <label className="block text-xs text-slate-400 mb-1">
              {t("form.noteOptional")}
            </label>
            <input
              data-testid="supplier-account-settle-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white text-sm"
              placeholder={t("accountSettle.notePlaceholder", {
                name: account.account_name,
              })}
            />
          </div>

          <TransactionTimeOverride
            value={transactionTime}
            onChange={setTransactionTime}
          />

          {discountProblem && (
            <p
              className="text-amber-400 text-xs"
              data-testid="supplier-account-settle-discount-problem"
            >
              {discountProblem}
            </p>
          )}

          {extraProblem && (
            <p
              className="text-amber-400 text-xs"
              data-testid="supplier-account-settle-extra-problem"
            >
              {extraProblem}
            </p>
          )}

          {error && (
            <p
              className="text-red-400 text-xs"
              data-testid="supplier-account-settle-error"
              role="alert"
            >
              {error}
            </p>
          )}

          <div className="pt-2 flex gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="flex-1 py-3 rounded-xl font-bold text-slate-400 hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-50"
            >
              {tc("actions.cancel")}
            </button>
            <button
              type="button"
              data-testid="supplier-account-settle-submit"
              onClick={handleSubmit}
              disabled={confirmDisabled}
              className="flex-1 py-3 rounded-xl font-bold text-white shadow-lg active:scale-95 transition-all disabled:bg-slate-700 disabled:text-slate-500 disabled:shadow-none bg-blue-600 hover:bg-blue-500 shadow-blue-900/20"
            >
              {submitting ? t("form.processing") : t("account.settle")}
            </button>
          </div>
        </div>
      </SettleSheetLayout>
    </div>
  );
}

/**
 * LIRA-343 T041 (FR-021) — "Settle old history up to…": a date, the
 * preview of each open day on or before it (closes / stays open with what
 * is left), the credit it uses, and its own confirm. Confirm is off when
 * nothing would be paid.
 */
function OldHistoryPanel({
  open,
  onOpen,
  onCancel,
  upTo,
  maxDay,
  onUpToChange,
  accountName,
  preview,
  dayLabel,
  submitting,
  onConfirm,
}: {
  open: boolean;
  onOpen: () => void;
  onCancel: () => void;
  upTo: string;
  maxDay: string;
  onUpToChange: (day: string) => void;
  accountName: string;
  preview: {
    days: OldHistoryDay[];
    creditUsed: { usd: number; lbp: number };
    anything: boolean;
  } | null;
  dayLabel: (day: string) => string;
  submitting: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("suppliers");
  const { t: tc } = useTranslation("common");
  const dateId = useId();
  if (!open) {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="text-xs font-semibold text-slate-400 underline underline-offset-[3px] hover:text-white"
      >
        {t("accountSettle.oldHistory.open")}
      </button>
    );
  }
  const usedParts: string[] = [];
  if (preview && preview.creditUsed.usd > 0)
    usedParts.push(formatMoney(preview.creditUsed.usd, "USD"));
  if (preview && preview.creditUsed.lbp > 0)
    usedParts.push(formatMoney(preview.creditUsed.lbp, "LBP"));
  return (
    <div
      data-testid="supplier-account-settle-old-history"
      className="bg-slate-800 rounded-xl p-4 space-y-3"
    >
      <div>
        <div className="text-white font-bold text-sm">
          {t("accountSettle.oldHistory.heading")}
        </div>
        <p className="text-xs text-slate-400 mt-1">
          {t("accountSettle.oldHistory.intro", { name: accountName })}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor={dateId} className="text-xs text-slate-400">
          {t("accountSettle.oldHistory.upTo")}
        </label>
        <input
          id={dateId}
          type="date"
          value={upTo}
          max={maxDay}
          onChange={(e) => onUpToChange(e.target.value)}
          className="bg-slate-900 border border-slate-600 rounded-lg px-2 py-1.5 text-white text-sm focus:outline-none focus:border-emerald-500 [color-scheme:dark]"
        />
      </div>
      {preview && (
        <div className="space-y-1 text-xs">
          {preview.days.map((d) => {
            const left: string[] = [];
            for (const c of SETTLE_CURRENCIES) {
              if (Math.abs(d.left[c]) > SETTLE_EPS[c])
                left.push(formatMoney(d.left[c], c));
            }
            return (
              <div
                key={d.day}
                data-testid="supplier-account-settle-old-day"
                data-day={d.day}
                data-status={d.status}
                className={
                  d.status === "closes" ? "text-emerald-300" : "text-amber-300"
                }
              >
                {d.status === "closes"
                  ? t("accountSettle.oldHistory.dayCloses", {
                      day: dayLabel(d.day),
                    })
                  : t("accountSettle.oldHistory.dayStaysOpen", {
                      day: dayLabel(d.day),
                      amounts: left.join(" + "),
                    })}
              </div>
            );
          })}
          {usedParts.length > 0 && (
            <div
              data-testid="supplier-account-settle-old-credit-used"
              className="text-slate-300 pt-1"
            >
              {t("accountSettle.oldHistory.creditUsed", {
                name: accountName,
                amounts: usedParts.join(" + "),
              })}
            </div>
          )}
          {!preview.anything && (
            <p
              data-testid="supplier-account-settle-old-nothing"
              className="text-slate-500"
            >
              {t("accountSettle.oldHistory.nothing")}
            </p>
          )}
        </div>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 py-2 rounded-lg text-sm font-semibold text-slate-400 hover:bg-slate-700 hover:text-white"
        >
          {tc("actions.cancel")}
        </button>
        <button
          type="button"
          data-testid="supplier-account-settle-old-confirm"
          onClick={onConfirm}
          disabled={submitting || !preview?.anything}
          className="flex-1 py-2 rounded-lg text-sm font-bold text-white bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-500"
        >
          {t("accountSettle.oldHistory.confirm")}
        </button>
      </div>
    </div>
  );
}

/** Pay OMT / Collect from OMT — only for a currency that owes nothing. */
function DirectionChoice({
  currency,
  value,
  onChoose,
  accountName,
}: {
  currency: SettleCurrency;
  value: SettleDirection | null;
  onChoose: (dir: SettleDirection) => void;
  /** LIRA-345 — "Pay Katsh" / "Collect from Katsh". */
  accountName: string;
}) {
  const { t } = useTranslation("suppliers");
  return (
    <div className="flex gap-1">
      {(["PAY", "COLLECT"] as const).map((dir) => (
        <button
          key={dir}
          type="button"
          data-testid={`supplier-account-settle-direction-${dir.toLowerCase()}-${currency.toLowerCase()}`}
          onClick={() => onChoose(dir)}
          className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
            value === dir
              ? dir === "PAY"
                ? "bg-red-600 text-white"
                : "bg-green-600 text-white"
              : "bg-slate-700 text-slate-300 hover:bg-slate-600"
          }`}
        >
          {dir === "PAY"
            ? t("accountSettle.payName", { name: accountName })
            : t("accountSettle.collectFromName", { name: accountName })}
        </button>
      ))}
    </div>
  );
}

/**
 * LIRA-398 (owner 2026-11-18) — the ONE OMT SMS entry: both currencies'
 * boxes side by side, rendered once above the payment sections so typing
 * never re-mounts the box the cashier is typing in (the sections below
 * re-key by direction; this block does not). Each box opens empty with
 * LiraTek's own figure as its placeholder; the sign typed decides who
 * pays whom (+ you pay OMT, − OMT pays you); what is typed is what is paid.
 */
function SmsEntry({
  sms,
  smsInput,
  onSmsChange,
  accountName,
  discounts,
  directions,
}: {
  sms: SmsFigures;
  smsInput: PerCurrency<string | null>;
  onSmsChange: (currency: SettleCurrency, raw: string) => void;
  accountName: string;
  /** LIRA-372 — the discount per currency (SMS summary line). */
  discounts: PerCurrency<number>;
  /** Who pays whom per currency, from the figure typed (else LiraTek's). */
  directions: PerCurrency<SettleDirection>;
}) {
  const { t } = useTranslation("suppliers");
  return (
    <div
      data-testid="supplier-account-settle-sms-entry"
      className="bg-slate-800 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3"
    >
      {SETTLE_CURRENCIES.map((currency) => {
        const lc = currency.toLowerCase();
        const f = sms[currency];
        const d = f.derived;
        const typed = smsInput[currency];
        const direction = directions[currency];
        return (
          <div key={currency} className="space-y-1 min-w-0">
            <label
              htmlFor={`supplier-account-settle-sms-${lc}`}
              className="block text-[10px] text-slate-400 uppercase tracking-wider"
            >
              {t("accountSettle.sms.label", {
                name: accountName,
                currency: currency,
              })}
            </label>
            {/* LIRA-398 (owner 2026-11-18) — the box opens empty with
                    LiraTek's own figure as its placeholder (OMT's sign:
                    minus = OMT pays you); what is typed is what is paid,
                    empty = LiraTek's figure. */}
            <input
              id={`supplier-account-settle-sms-${lc}`}
              type="text"
              inputMode={currency === "USD" ? "decimal" : "numeric"}
              data-testid={`supplier-account-settle-sms-${lc}`}
              value={typed ?? ""}
              placeholder={t("accountSettle.sms.expected", {
                amount:
                  (f.expected < 0 ? "-" : "") +
                  formatMoney(Math.abs(f.expected), currency),
              })}
              onChange={(e) => onSmsChange(currency, e.target.value)}
              className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm font-mono placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
            {f.beyondMargin > 0 && (
              <p
                className="text-amber-400 text-xs font-semibold"
                data-testid={`supplier-account-settle-sms-check-${lc}`}
              >
                {t("accountSettle.sms.checkTransactions", {
                  amount: formatMoney(f.beyondMargin, currency),
                  name: accountName,
                })}
              </p>
            )}
            {!f.noCommission && (
              <p
                className="text-xs text-slate-300"
                data-testid={`supplier-account-settle-sms-commission-${lc}`}
              >
                {t("accountSettle.sms.commission", {
                  commission: formatMoney(d.commission, currency),
                  expected: formatMoney(d.expectedPart, currency),
                  extra: formatMoney(d.extraPart, currency),
                })}
              </p>
            )}
            {/* LIRA-372 (US3 AS2) — SMS amount, Commission and
                    Discount stay three separate figures; the discount
                    never changes the commission. */}
            {discounts[currency] > 0 && (
              <p
                className="text-xs text-emerald-300"
                data-testid={`supplier-account-settle-sms-discount-${lc}`}
              >
                {t("accountSettle.sms.discount", {
                  amount: formatMoney(discounts[currency], currency),
                })}
              </p>
            )}
            {f.owedShares > SETTLE_EPS[currency] && (
              <p className="text-xs text-emerald-300">
                {t("accountSettle.sms.sharesIncluded", {
                  amount: formatMoney(f.owedShares, currency),
                  name: accountName,
                })}
              </p>
            )}
            {/* LIRA-392 — nothing ticked: the gap is not commission; it
                    stays owed to OMT until a later settlement. */}
            {f.gapOwed > SETTLE_EPS[currency] && (
              <p
                className="text-xs text-indigo-300"
                data-testid={`supplier-account-settle-sms-gap-owed-${lc}`}
              >
                {t(
                  direction === "PAY"
                    ? "accountSettle.sms.gapStaysOwed"
                    : "accountSettle.sms.gapOnAccount",
                  {
                    name: accountName,
                    amount: formatMoney(f.gapOwed, currency),
                  },
                )}
              </p>
            )}
            {d.omtAsksMore ? (
              <p
                className="text-amber-400 text-xs"
                data-testid={`supplier-account-settle-sms-asks-more-${lc}`}
              >
                {t(
                  direction === "PAY"
                    ? "accountSettle.sms.asksMore"
                    : "accountSettle.sms.paysLess",
                  {
                    name: accountName,
                    amount: formatMoney(d.difference, currency),
                  },
                )}
              </p>
            ) : (
              d.lessThanExpected &&
              d.shortOfExpected > SETTLE_EPS[currency] && (
                <p
                  className="text-slate-400 text-xs"
                  data-testid={`supplier-account-settle-sms-less-${lc}`}
                >
                  {t("accountSettle.sms.lessThanExpected", {
                    expected: formatMoney(
                      f.expectedCommission + f.owedShares,
                      currency,
                    ),
                  })}
                </p>
              )
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * One payment card: the header (what is owed, each currency in its own
 * currency, joined " · "), the commission per currency, the payment box and
 * the preview per currency (closes / part-paid / untouched, still owed
 * after). `sections` all share one direction. The card's test id lists its
 * currencies (`…-section-usd`, `…-section-usd-lbp`).
 */
function CurrencySection({
  sections,
  accountName,
  showCommission,
  commissionInput,
  onCommissionChange,
  onChooseDirection,
  paymentInput,
}: {
  sections: SectionState[];
  accountName: string;
  showCommission: boolean;
  commissionInput: PerCurrency<string>;
  onCommissionChange: (currency: SettleCurrency, raw: string) => void;
  onChooseDirection: (dir: SettleDirection) => void;
  paymentInput: ReactNode;
}) {
  const { t } = useTranslation("suppliers");
  const first = sections[0];
  const { direction } = first;
  const nothingOwed = sections.length === 1 && first.canChooseDirection;
  return (
    <div
      data-testid={`supplier-account-settle-section-${sections
        .map((s) => s.currency.toLowerCase())
        .join("-")}`}
      className="bg-slate-800 rounded-xl p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-white font-bold text-sm">
          {nothingOwed
            ? t("accountSettle.nothingOwedIn", { currency: first.currency })
            : direction === "PAY"
              ? t("accountSettle.youPayName", { name: accountName })
              : t("accountSettle.namePaysYou", { name: accountName })}
        </span>
        {nothingOwed ? (
          <DirectionChoice
            currency={first.currency}
            accountName={accountName}
            value={direction}
            onChoose={onChooseDirection}
          />
        ) : (
          <span
            className={`font-mono font-bold text-base ${
              direction === "PAY" ? "text-red-400" : "text-green-400"
            }`}
          >
            {sections.map((s, i) => (
              <span key={s.currency}>
                {i > 0 && " · "}
                <span
                  data-testid={`supplier-account-settle-owed-${s.currency.toLowerCase()}`}
                  data-owed={s.owed}
                >
                  {formatMoney(s.headline, s.currency)}
                </span>
              </span>
            ))}
          </span>
        )}
      </div>

      {showCommission && (
        <div
          className={sections.length > 1 ? "grid grid-cols-2 gap-2" : undefined}
        >
          {sections.map((s) => {
            const lc = s.currency.toLowerCase();
            return (
              <div key={s.currency}>
                <label className="block text-[10px] text-slate-400 mb-1 uppercase tracking-wider">
                  {t("accountSettle.commission", { currency: s.currency })}
                </label>
                <input
                  type="text"
                  inputMode={s.currency === "USD" ? "decimal" : "numeric"}
                  data-testid={`supplier-account-settle-commission-${lc}`}
                  value={commissionInput[s.currency]}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/,/g, "");
                    const ok =
                      s.currency === "USD"
                        ? /^\d*\.?\d*$/.test(raw)
                        : /^\d*$/.test(raw);
                    if (raw === "" || ok) onCommissionChange(s.currency, raw);
                  }}
                  placeholder={s.currency === "USD" ? "0.00" : "0"}
                  className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                />
                {s.commissionProblem && (
                  <p
                    className="text-amber-400 text-xs mt-1"
                    data-testid={`supplier-account-settle-commission-warning-${lc}`}
                  >
                    {s.commissionProblem}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {paymentInput}

      {/* LIRA-398 — "Still owed after" moved under the Total, sheet level. */}
      <div className="space-y-1 text-sm">
        {sections.map((s) => {
          const lc = s.currency.toLowerCase();
          return (
            <div key={s.currency} className="space-y-1">
              {/* LIRA-343 (FR-015) — the account credit this settlement uses. */}
              {s.alloc &&
                s.alloc.account_credit_applied > SETTLE_EPS[s.currency] && (
                  <div className="flex justify-between text-slate-300">
                    <span>
                      {t("accountSettle.calendar.creditUsed", {
                        name: accountName,
                      })}
                    </span>
                    <span
                      data-testid={`supplier-account-settle-credit-applied-${lc}`}
                      className="font-mono text-emerald-400"
                    >
                      {formatMoney(s.alloc.account_credit_applied, s.currency)}
                    </span>
                  </div>
                )}
              {s.alloc && s.alloc.cashout_commission_recognised > 0 && (
                <div className="flex justify-between text-slate-300">
                  <span>{t("accountSettle.deferredCommission")}</span>
                  <span
                    data-testid={`supplier-account-settle-deferred-commission-${lc}`}
                    className="font-mono text-emerald-400"
                  >
                    {formatMoney(
                      s.alloc.cashout_commission_recognised,
                      s.currency,
                    )}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default AccountSettleSheet;
