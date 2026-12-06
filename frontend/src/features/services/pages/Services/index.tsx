import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Trans, useTranslation } from "react-i18next";
import { formatNumber } from "@liratek/ui/i18n/format";
import { useFormat } from "@/i18n/useFormat";
import logger from "@/utils/logger";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import { useModalFocusFix } from "@/shared/hooks/useModalFocusFix";
import { useIdempotencyKeyWithReset } from "@/shared/hooks/useIdempotencyKey";
import { useDateRangeFilter } from "@/shared/hooks/useDateRangeFilter";
import { UsdLbpTotalChips } from "@/shared/components/UsdLbpTotalChips";
import { usdLbpTotals } from "@/shared/utils/usdLbpTotals";
import { useSaveAsClient } from "@/shared/hooks/useSaveAsClient";
import { SaveAsClientCheckbox } from "@/shared/components/SaveAsClientCheckbox";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import {
  Send,
  ArrowDownToLine,
  History,
  User,
  Hash,
  Phone,
  RefreshCw,
  AlertTriangle,
  X,
  Pencil,
  Check,
} from "lucide-react";
import { useSession } from "@/features/sessions/context/SessionContext";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import {
  PageHeader,
  Select,
  useApi,
  appEvents,
  DecimalInput,
} from "@liratek/ui";
import { DataTable, DateRangeFilter, PaymentNoteField } from "@liratek/ui";
import {
  MultiPaymentInput,
  type Money,
  type PaymentLine,
  type LinesSectionState,
} from "@liratek/ui";
import { adjustAmount } from "@liratek/ui/payment/adjust";
import { payoutRoundingFields } from "@liratek/ui/payment/payoutAdjust";
import { toCamelLegs, lumpMethodOf } from "@/utils/paymentUtils";
import { StatsCards } from "../../components/StatsCards";
import { ClientAutocompleteInput } from "@/shared/components/ClientAutocompleteInput";
import {
  accountMethodOnPick,
  clientPaymentProps,
  mpiClientProps,
  hasResolvableClient,
} from "@/shared/utils/clientPaymentProps";
import { useSellRate } from "@/hooks/useSellRate";
import { PartnerSelector } from "@/features/partners/components/PartnerSelector";
import { useShopBase } from "@/hooks/useShopBase";
import {
  ForPartnerNotice,
  ForPartnerToggle,
} from "@/features/partners/components/ForPartnerToggle";
import { useForPartnerOffInSession } from "@/features/partners/hooks/useForPartnerOffInSession";
import type { Partner } from "@/types/electron";
import type { CreateFinancialServicePayload } from "@liratek/core";
import { getLoadErrorMessage } from "@/shared/utils/apiErrorMessage";
import { PROVIDER_BRANDS } from "@/shared/brand/providerBrands";
import { ProviderLogo } from "@/shared/components/ProviderLogo";
import {
  OMT_COMMISSION_RATES,
  INTRA_FEE_TIERS,
  WESTERN_UNION_FEE_TIERS,
  lookupOmtFee,
  lookupIntraLbpFee,
  isForPartnerPayload,
  OMT_SERVICE_TYPES,
  SHORTFALL_MAX,
  type OmtServiceType,
} from "@liratek/core";
import {
  historyCommission,
  historyCommissionSortValue,
  type HistoryCommission,
} from "@/shared/utils/historyCommission";
import { labelCashByDrawer } from "@/shared/utils/cashDrawerMethod";

type Provider = "OMT" | "WHISH";
type ServiceType = "SEND" | "RECEIVE";

// LIRA-256 — values come from the ONE list in core (rule 14); only the
// rate-suffixed labels are this page's own (catalog `services:omtService.*`,
// translated at render time — the option value stays the code, LIRA-331).

// OMT commission rates, the INTRA / Western Union / Whish fee tiers and the
// fee lookups come from @liratek/core (utils/omtFees.ts, utils/whishFees.ts)
// — the SAME tables the repository books with. This page used to carry its
// own "must match omtFees.ts" copies, which nothing forced to agree with the
// originals (rule 14, LIRA-185 lead 11).

// Online Brokerage: flat $3 profit per transaction (no rate needed)

const PM_FEE_DEFAULT_RATE = 0.01;

// CASH-equivalent method codes — these do NOT trigger PM fee
const CASH_EQUIVALENT_METHODS = new Set(["CASH", "CUSTOMER_ACCOUNT"]);

/**
 * Returns true if the payment method code is a non-cash wallet method
 * that should trigger the payment method fee surcharge.
 */
function isNonCashMethod(methodCode: string): boolean {
  return !CASH_EQUIVALENT_METHODS.has(methodCode);
}

/**
 * Calculate max sendable amount when customer wants to pay a fixed total
 * (includingFees=true) with a non-cash payment method.
 *
 * totalBudget = sentAmount + providerFee(sentAmount) + sentAmount * pmFeeRate
 *
 * Since providerFee is tiered, we iterate fee tiers to find the max sentAmount.
 */
function calcMaxSentAmountWithPmFee(
  totalBudget: number,
  pmFeeRate: number,
  feeTiers: Array<{ maxAmount: number; fee: number }>,
): { sentAmount: number; providerFee: number; pmFee: number } | null {
  for (const tier of [...feeTiers].reverse()) {
    // For this tier: sentAmount + tier.fee + sentAmount * pmFeeRate <= totalBudget
    // sentAmount * (1 + pmFeeRate) <= totalBudget - tier.fee
    const maxSent = (totalBudget - tier.fee) / (1 + pmFeeRate);
    // sentAmount must be within the tier range
    const prevTierMax = feeTiers[feeTiers.indexOf(tier) - 1]?.maxAmount ?? 0;
    if (maxSent > prevTierMax && maxSent > 0) {
      const sentAmount = Math.floor(maxSent * 100) / 100; // floor to 2dp
      const pmFee = parseFloat((sentAmount * pmFeeRate).toFixed(2));
      return { sentAmount, providerFee: tier.fee, pmFee };
    }
  }
  return null;
}

const PROVIDERS: Provider[] = ["OMT", "WHISH"];
const SERVICE_TYPES: ServiceType[] = ["SEND", "RECEIVE"];

const PROVIDER_DEFAULT_METHOD: Record<Provider, string> = {
  OMT: "CASH",
  WHISH: "CASH",
};

const PROVIDER_BADGE_COLORS: Record<Provider, string> = {
  OMT: PROVIDER_BRANDS.OMT.badge,
  WHISH: PROVIDER_BRANDS.WHISH.badge,
};

const SERVICE_TYPE_ICONS: Record<ServiceType, typeof Send> = {
  SEND: Send, // Customer sends money out → shop processes a send transaction
  RECEIVE: ArrowDownToLine, // Customer receives/cashes out → money comes down to them
};

const INPUT_CLASS =
  "w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-violet-500 transition-all";

function formatAmount(amount: number, currency: string): string {
  if (currency === "USD")
    return `$${formatNumber(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (currency === "LBP") return `${formatNumber(amount)} LBP`;
  if (currency === "EUR")
    return `\u20ac${formatNumber(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `${formatNumber(amount)} ${currency}`;
}

/**
 * History-table commission cell: denominated in the row's own currency
 * (LIRA-185 lead 1 — it used to print "$" + toFixed(4) for every row, so a
 * 5,000 LBP estimate read "$5000.0000"). USD keeps its 4 decimals so small
 * commissions (10% of a $1 fee = $0.1000) stay visible; every other currency
 * goes through formatAmount.
 */
function formatCommission(amount: number, currency: string): string {
  if (currency === "USD") return `$${amount.toFixed(4)}`;
  return formatAmount(amount, currency);
}

/**
 * LIRA-384 — the History "Profit" cell text. A settled share is shown in the
 * row's own currency, plus the other currency only when the settlement put a
 * share there (e.g. a USD commission over LBP transfers).
 */
function formatHistoryCommission(
  c: HistoryCommission,
  currency: string,
): string {
  if (c.kind !== "settled") return formatCommission(c.amount, currency);
  const other = currency === "LBP" ? "USD" : "LBP";
  const own = currency === "LBP" ? c.lbp : c.usd;
  const otherAmount = currency === "LBP" ? c.usd : c.lbp;
  if (otherAmount === 0) return formatCommission(own, currency);
  if (own === 0) return formatCommission(otherAmount, other);
  return `${formatCommission(own, currency)} + ${formatCommission(otherAmount, other)}`;
}

/** History table sort values: the Profit column sorts by what it shows. */
function historySortValue(tx: Transaction, key: string): string | number {
  if (key === "commission") return historyCommissionSortValue(tx);
  const v = (tx as unknown as Record<string, unknown>)[key];
  return typeof v === "number" || typeof v === "string" ? v : "";
}

interface CurrencyStats {
  currency: string;
  commission: number;
  count: number;
}

interface Analytics {
  today: {
    commission: number;
    pending_commission: number;
    count: number;
    /** LIRA-163: count of today's commission_model = 1 rows still awaiting
     *  settlement — the header's "Today"/"Month" chips otherwise read a bare
     *  $0.00 for an all-post-cutover period, on the very page these
     *  transactions are entered. */
    awaiting_settlement_count?: number;
    byCurrency?: CurrencyStats[];
  };
  month: {
    commission: number;
    pending_commission: number;
    count: number;
    /** @see today.awaiting_settlement_count */
    awaiting_settlement_count?: number;
    byCurrency?: CurrencyStats[];
  };
  byProvider: {
    provider: string;
    commission: number;
    currency: string;
    count: number;
  }[];
}

interface Transaction {
  id: number;
  provider: Provider;
  service_type: ServiceType;
  amount: number;
  currency: string;
  commission: number;
  /** 0 = EMBEDDED (commission booked at creation), 1 = AT_SETTLEMENT
   *  (`commission` is only an estimate until the supplier settles — every
   *  money surface books 0 for it meanwhile). Projected by getHistory(). */
  commission_model?: number | null;
  omt_fee?: number | null;
  whish_fee?: number | null;
  is_settled: number;
  settled_at?: string | null;
  /** LIRA-384 — this row's share of its settlement commission
   *  (`settlement_commission_allocations`, joined by getHistory); NULL while
   *  unsettled. What the Profits page counts for a settled row. */
  settled_commission_usd?: number | null;
  /** @see settled_commission_usd */
  settled_commission_lbp?: number | null;
  client_name?: string;
  reference_number?: string;
  phone_number?: string;
  omt_service_type?: OmtServiceType;
  note?: string;
  created_at: string;
  /** LIRA-131: set by `TransactionRepository._markSourceRefunded` when the
   *  unified transaction sourced from this row is voided/refunded. Now
   *  projected by `FinancialServiceRepository.getColumns()` (via
   *  `FinancialService.getHistory()` -> IPC `omt:get-history` / REST
   *  `GET /api/services/history`) — this table had NO badge code at all
   *  before this fix (unlike the sibling recharge/HistoryModal.tsx). */
  is_refunded?: number | null;
  refunded_at?: string | null;
}

interface SupplierOwed {
  usd: number;
  lbp: number;
}

export default function Services() {
  const { t } = useTranslation("services");
  const { t: tc } = useTranslation("common");
  const { formatDate, formatTime } = useFormat();
  const api = useApi();
  const { baseSystem, partnerSystem } = useShopBase();
  const {
    activeSession,
    linkTransaction,
    addToCart: addToSessionCart,
  } = useSession();
  const { methods: loadedPaymentMethods } = usePaymentMethods();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [analytics, setAnalytics] = useState<Analytics>({
    today: { commission: 0, pending_commission: 0, count: 0, byCurrency: [] },
    month: { commission: 0, pending_commission: 0, count: 0, byCurrency: [] },
    byProvider: [],
  });
  const [owedByProvider, setOwedByProvider] = useState<
    Record<string, SupplierOwed>
  >({});
  // LIRA-114 §4: the active partner list, reused (not re-fetched) from the
  // same `api.partners.getAll(false)` call `loadData` already makes for
  // `hasPartnerForSystem` — purely so the For-Partner notice below can show
  // the actual partner name instead of a generic "the partner".
  const [activePartnersList, setActivePartnersList] = useState<Partner[]>([]);

  // Loading / error state
  const [_isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Form State
  const [provider, setProvider] = useState<Provider>("OMT");
  // Owner 2026-11-18 — the Cash label names the drawer the cash goes to: a
  // transfer on the shop's main system puts its cash in the OMT (Whish)
  // Cash Drawer (resolveServiceCashDrawer); any other provider in General
  // (the hook's default label).
  const { t: tPayment } = useTranslation("payment");
  const allPaymentMethods = useMemo(
    () =>
      provider === baseSystem
        ? labelCashByDrawer(
            loadedPaymentMethods,
            baseSystem === "WHISH"
              ? tPayment("cashDrawerChoice.whish")
              : tPayment("cashDrawerChoice.omt"),
          )
        : loadedPaymentMethods,
    [provider, baseSystem, loadedPaymentMethods, tPayment],
  );
  // LIRA-391: the method used before any payment line exists (the
  // provider's default); once lines exist the method is derived from them.
  const [defaultPaidByMethod, setDefaultPaidByMethod] = useState("CASH");
  const [serviceType, setServiceType] = useState<ServiceType>("SEND");
  const [currency, setCurrency] = useState<"USD" | "LBP">("USD");
  const [amount, setAmount] = useState<string>("");
  // Sender/Receiver fields (Phase 2)
  const [senderName, setSenderName] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [receiverName, setReceiverName] = useState("");
  const [receiverPhone, setReceiverPhone] = useState("");
  // LIRA-387 F3 (rule 11): the client PICKED from the search, per party. It
  // counts only while the name still reads as picked — retyping the name
  // means another person, while correcting the phone keeps the client (the
  // server books to the id, never to a duplicate found by the new phone).
  // Every form reset clears the name, and so the pick, with no extra code.
  const [senderPick, setSenderPick] = useState<{
    id: number;
    name: string;
  } | null>(null);
  const [receiverPick, setReceiverPick] = useState<{
    id: number;
    name: string;
  } | null>(null);
  const senderClientId =
    senderPick && senderPick.name === senderName ? senderPick.id : null;
  const receiverClientId =
    receiverPick && receiverPick.name === receiverName ? receiverPick.id : null;
  // The payment box's method after a pick (a SEND switches to the picked
  // client's account, as on POS / Loto / Custom Services).
  const [paymentInitialMethod, setPaymentInitialMethod] = useState<
    string | undefined
  >(undefined);
  const pickSender = (c: {
    id: number;
    full_name: string;
    phone_number?: string | null;
  }) => {
    setSenderPick({ id: c.id, name: c.full_name });
    const onPick = accountMethodOnPick({
      methods: allPaymentMethods,
      name: c.full_name,
      phone: c.phone_number,
    });
    if (onPick) setPaymentInitialMethod(onPick);
  };
  const [referenceNumber, setReferenceNumber] = useState("");
  const [omtServiceType, setOmtServiceType] = useState<OmtServiceType | null>(
    "INTRA", // Default to INTRA for OMT — most common service type
  );
  const [note, setNote] = useState("");
  const [selectedPartnerId, setSelectedPartnerId] = useState<number | null>(
    null,
  );
  // The THROUGH partner only counts on the secondary system's own tab. The
  // Whish tab auto-selects its only partner; without this, switching back
  // to OMT kept it, and the OMT transaction went out THROUGH the Whish
  // partner (owner report 2026-10-19, CornerTech).
  const throughPartnerId =
    provider === partnerSystem ? selectedPartnerId : null;
  const [forPartner, setForPartner] = useState(false);
  const [forPartnerId, setForPartnerId] = useState<number | null>(null);
  // Owner rule 2026-10-16: a customer session never has partner sales —
  // For Partner is hidden in a session and turned off if it was on.
  useForPartnerOffInSession(!!activeSession, forPartner, () => {
    setForPartner(false);
    setForPartnerId(null);
  });
  const [hasPartnerForSystem, setHasPartnerForSystem] = useState(true); // assume true until loaded
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [transactionTime, setTransactionTime] = useState<string | undefined>();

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

  // New fields for Phase 2
  const [omtFee, setOmtFee] = useState<string>("");
  const [whishFee, setWhishFee] = useState<string>("");
  // Online Brokerage: flat $3 profit (no profitRate state needed)

  // BINANCE-specific fields
  const [payFee, setPayFee] = useState<boolean>(false); // Charge fee to customer
  const [binanceSupplier, setBinanceSupplier] = useState<string>(""); // Supplier account

  // Payment lines (MultiPaymentInput manages single/split internally)
  const [paymentLines, setPaymentLines] = useState<PaymentLine[]>([]);
  // LIRA-391: the single method of ALL the current lines (undefined for a
  // split of different methods). These used to be state set only while the
  // box had ONE line, so after a split `cashoutMethod` could still read
  // CUSTOMER_ACCOUNT next to the split legs and the whole payout went to
  // the account.
  const lumpMethod = lumpMethodOf(paymentLines);
  const paidByMethod = lumpMethod ?? defaultPaidByMethod;
  // The payout's kind for the gates below (a mixed split reads as cash, as
  // the server reads it); sent as `cashoutMethod` only when every line
  // shares one method.
  const cashoutMethod = lumpMethod ?? "CASH";
  const [returnLegs, setReturnLegs] = useState<PaymentLine[]>([]);
  // Kept change (owner decisions 2026-10-06/2026-10-07 — automatic, no
  // button), booked as profit by FinancialServiceRepository:
  //  - walk-in SEND (customer pays): change the cashier did not hand back;
  //  - RECEIVE (a payout, `payer="payout"`): the cashier hands out a round
  //    figure a little short of the payout (under $1 / 100,000 LBP) — only
  //    on a cash-family payout, the one the repository can shorten (a
  //    customer-account credit or a wallet payout is paid in full there,
  //    and a partner transaction refuses kept change).
  // Never inside a session (the basket owns the payment).
  //
  // `payout` records which mode reported the amount: the payment form does
  // not re-report when it flips between SEND (customer) and RECEIVE (payout)
  // mode, so a SEND's kept change would otherwise ride a later RECEIVE.
  const [keptChange, setKeptChange] = useState<{
    usd: number;
    lbp: number;
    payout: boolean;
  } | null>(null);
  // LIRA-319 — the extra the cashier adds on top of a walk-in SEND (the
  // payment box's extra-only line: no discount on a system transfer, see
  // the MultiPaymentInput below). Never on a RECEIVE payout, a For-Partner
  // transaction, or inside a session (the session checkout takes it).
  // Sent as its own field, in the entry currency — never folded into the
  // amount or the fee, so the provider fee and the supplier amount stay
  // exactly as without it.
  const [extraCharge, setExtraCharge] = useState(0);
  const extraApplies = serviceType === "SEND" && !activeSession && !forPartner;
  // LIRA-365 (owner 2026-10-31) — the discount on a walk-in SEND. The
  // whole transfer + fee is still owed to OMT/Whish, so core books it as a
  // shop "Discount given" expense. Same exclusions as the extra: never on a
  // RECEIVE payout, a For-Partner transaction or inside a session (the
  // basket checkout's Waive owns it). Capped by the shared shortfall cap.
  const [discount, setDiscount] = useState(0);
  const discountApplies = extraApplies;
  const discountGiven = discountApplies ? discount : 0;
  // Bumped after a successful submit so the payment box remounts empty
  // (its extra field is its own state).
  const [paymentBoxNonce, setPaymentBoxNonce] = useState(0);
  const keptChangeApplies =
    !activeSession &&
    (serviceType === "SEND" ||
      (serviceType === "RECEIVE" && !forPartner && cashoutMethod === "CASH"));
  // LIRA-334 — payout round-up: the shop hands out a little MORE than owed
  // ($102.90 owed, $103 handed over) and books the difference as change
  // rounding. A CASH walk-in RECEIVE payout only (the payout half of
  // `keptChangeApplies`). `payout` is the same stale guard as `keptChange`.
  const roundUpApplies = keptChangeApplies && serviceType === "RECEIVE";
  // LIRA-413 T037 (owner 2026-12-06) — the CASH walk-in RECEIVE payout's
  // "− Discount | + Extra" line (fee view; it replaces the LIRA-382
  // "− Less | + Extra" line): Discount = the shop gives up margin, MORE is
  // handed out; Extra = the shop keeps more, LESS is handed out. In the entry
  // currency, reported by the payment box; mapped to the payload by
  // `payoutRoundingFields` (one derivation, shared with Exchange). Same
  // gate as the round-up; reset with the box.
  const [payoutDiscount, setPayoutDiscount] = useState(0);
  const [payoutExtra, setPayoutExtra] = useState(0);
  const payoutAdjustCap: Money = {
    amount: currency === "LBP" ? SHORTFALL_MAX.LBP : SHORTFALL_MAX.USD,
    currency,
  };
  const [roundUp, setRoundUp] = useState<{
    usd: number;
    lbp: number;
    payout: boolean;
  } | null>(null);
  // LIRA-336 — change the customer adds on the payout ($197 owed, the
  // customer hands over $3, the shop hands out $200). Any walk-in RECEIVE
  // outside a session, THROUGH partner included (FR-013), paid out in cash
  // or by wallet (FR-014) — never For Partner (no customer, and no payment
  // box at all) and never into the customer's account (FR-009: the account
  // is credited in full, there is no cash to make change with). Its own gate,
  // not `roundUpApplies`: round-up and kept change stay cash-only.
  // Any account line keeps added change off (conservative: no payload the
  // server would refuse or book to the account).
  const payoutHasAccountLine =
    cashoutMethod === "CUSTOMER_ACCOUNT" ||
    paymentLines.some((l) => l.method === "CUSTOMER_ACCOUNT");
  // Reported by the payment box in the payout currency (`onAddedChange`);
  // `section` is the stale guard: which customer section reported it (see
  // `showAddedChangeSection` for which one is used).
  const addedChangeApplies =
    serviceType === "RECEIVE" &&
    !activeSession &&
    !forPartner &&
    !payoutHasAccountLine;
  const [addedChange, setAddedChange] = useState<{
    usd: number;
    lbp: number;
    section: "fee" | "optional";
  } | null>(null);
  // The optional section's lines and balance (Confirm waits while it is
  // over the cap).
  const [addedChangeLines, setAddedChangeLines] = useState<PaymentLine[]>([]);
  const [addedChangeSectionState, setAddedChangeSectionState] =
    useState<LinesSectionState | null>(null);
  // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase C: the counter-flow lines
  // collecting a customer-paid fee-on-top on an OMT/WHISH system RECEIVE.
  // Independent of paymentLines (the shop's payout) — never merged into it.
  const [feePaymentLines, setFeePaymentLines] = useState<PaymentLine[]>([]);
  // LIRA-321: the "Customer pays" section's balance (onStateChange).
  const [feeSectionState, setFeeSectionState] =
    useState<LinesSectionState | null>(null);
  const isSplitPayment = paymentLines.length > 1;
  // Direction-agnostic (float model, owner-confirmed 2026-07-29): SEND nets
  // the fee out of what the customer pays; RECEIVE nets it out of the payout.
  const [includingFees, setIncludingFees] = useState<boolean>(false);
  // Payment-Legs Integrity plan (false-reject fix, pattern from
  // FinancialForm/TelecomForm/PaymentSheet): the rate MultiPaymentInput
  // ACTUALLY converted the tendered legs at — the operator's own edit of
  // "1 USD = X LBP" if touched, else the buyRate default fed to it on
  // mount. Sent as tender_exchange_rate so reconcileLegs compares
  // change/legs at the SAME rate the till used, instead of the live
  // stamped sell rate (false-reject: operator tendered at 89,000, repo
  // reconciled at the live 90,000 sell rate).
  const [effectiveRate, setEffectiveRate] = useState<number | undefined>(
    undefined,
  );

  // History modal
  const [showHistory, setShowHistory] = useState(false);
  useModalFocusFix(showHistory);

  // ── Inline edit state for history ──────────────────────────────────
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState({
    client_name: "",
    phone_number: "",
    note: "",
  });
  const [editSaving, setEditSaving] = useState(false);

  function startEditTx(tx: Transaction) {
    setEditingId(tx.id);
    setEditForm({
      client_name: tx.client_name || "",
      phone_number: tx.phone_number || "",
      note: tx.note || "",
    });
  }

  async function saveEditTx(id: number) {
    setEditSaving(true);
    try {
      // Migrated off raw window.api (rule 19) onto the shared
      // updateFinancialMetadata adapter fn, which also has a REST twin.
      // NOTE: the field is `client_name` (matching the adapter contract and
      // the underlying service), not `customer_name` — the old raw call
      // sent `customer_name`, a key the IPC handler never reads, so this
      // edit's name field was a silent no-op.
      const result = await api.updateFinancialMetadata({
        id,
        ...(editForm.client_name && { client_name: editForm.client_name }),
        ...(editForm.phone_number && { phone_number: editForm.phone_number }),
        ...(editForm.note && { note: editForm.note }),
      });
      if (result.success) {
        setEditingId(null);
        loadData();
        void loadFullHistory();
      }
    } finally {
      setEditSaving(false);
    }
  }

  // Exchange rate for multi-currency payments (loaded from settings).
  // NOTE: always uses the sell rate, matching this page's pre-existing
  // behavior — it does not yet branch by serviceType (SEND vs RECEIVE) the
  // way FinancialForm/OmtWhishAppTransferForm do.
  // Payments use the BUY rate (owner decision 2026-07-06): every
  // MultiPaymentInput converts LBP↔USD at buyRate.
  const { buyRate: exchangeRate } = useSellRate();

  // Payment method fee (PM fee) — surcharge for non-cash wallet payments
  // Stored as a USD amount string; auto-filled from amount * 1% default rate
  const [pmFeeAmount, setPmFeeAmount] = useState<string>("");

  // Multi-payment PM fees: map of paymentLine.id → pmFee amount (from MultiPaymentInput callback)
  const [multiPmFees, setMultiPmFees] = useState<Record<string, number>>({});

  // Derived: whether PM fee applies (SEND + non-cash + single payment)
  const pmFeeApplies =
    serviceType === "SEND" &&
    !isSplitPayment &&
    isNonCashMethod(paidByMethod) &&
    provider !== "WHISH";

  // The single-line payment-method fee the customer pays on top — ONE value
  // for both the payment box total (`sendCustomerTotal` below) and the
  // payload's `paymentMethodFee` (handleSubmit), so they cannot disagree
  // (rule 14). Shop-day bug 2026-10-16: the box total left it out, so a
  // wallet-paid $100 INTRA send carried a $101 leg next to a $1 fee and core
  // refused it ("expected $102.00 … got $101.00").
  const singlePmFee = pmFeeApplies ? parseFloat(pmFeeAmount) || 0 : 0;

  // For multi-payment: PM fee applies on SEND transactions
  const multiPmFeeApplies =
    serviceType === "SEND" && isSplitPayment && provider !== "WHISH";

  // Render-level provider fee — mirrors the logic in handleSubmit for display purposes
  const renderProviderFee = (() => {
    const amtVal = parseFloat(amount) || 0;
    if (!amtVal || provider === "WHISH") return 0;
    // A MANUALLY ENTERED fee wins over the tier table — and it must be checked
    // FIRST, in the same precedence order `resolvedOmtFee` uses when building
    // the payload (`omtFee !== "" ? parseFloat(omtFee) : lookupOmtFee(...)`).
    //
    // This check used to sit BELOW the tier lookups, so for OMT INTRA /
    // WESTERN_UNION it was unreachable: the tier fee always won here while the
    // payload sent the typed fee. The seeded payment total and the amount the
    // backend reconciles against then disagreed, and the SEND was hard
    // rejected. Caught by lira-131 driving the real form: typing a $5 fee on a
    // $100 INTRA send produced `payments:[{CASH,USD,101}]` (100 + the tier's
    // $1) against a payload carrying `omtFee: 5`, so the reconciler wanted
    // $105 and got $101.
    //
    // An explicitly typed "0" is authoritative too (the operator waiving the
    // fee), which is why this tests `!== ""` rather than truthiness — matching
    // resolvedOmtFee exactly. Same decision, one precedence (rule 14).
    // Online Brokerage: the fee counts only while it is charged to the
    // customer — the same condition `resolvedOmtFee` uses, so the seeded
    // payment total and the payload never disagree.
    if (provider === "OMT" && omtServiceType === "ONLINE_BROKERAGE" && !payFee)
      return 0;
    if (omtFee !== "") return parseFloat(omtFee) || 0;
    if (provider === "OMT" && omtServiceType === "INTRA") {
      if (currency === "LBP") {
        return lookupIntraLbpFee(amtVal) ?? 0;
      }
      for (const tier of INTRA_FEE_TIERS) {
        if (amtVal <= tier.maxAmount) return tier.fee;
      }
    }
    if (provider === "OMT" && omtServiceType === "WESTERN_UNION") {
      for (const tier of WESTERN_UNION_FEE_TIERS) {
        if (amtVal <= tier.maxAmount) return tier.fee;
      }
    }
    return 0;
  })();

  // D1 (owner decision, 2026-09-23): Whish system RECEIVE now carries an
  // OPTIONAL, manually-entered fee (no tier table — WHISH_FEE_TIERS is only
  // ever consulted by the SEND includingFees back-calc above) that DOES
  // affect the drawer and is booked as shop profit — the mirror of OMT App /
  // Whish App's existing model, now extended to the Whish "system" tab's
  // RECEIVE direction only. `renderProviderFee` stays OMT-only by design
  // (hardcodes 0 for WHISH), so this is a separate render-time value rather
  // than widening that one (rule 14 — OMT's tier auto-lookup must never run
  // for WHISH).
  const renderWhishFee =
    provider === "WHISH" && whishFee ? parseFloat(whishFee) || 0 : 0;

  // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase C: a WHISH system RECEIVE
  // with a fee-on-top (never fee-included, never inside a session — the
  // basket path doesn't wire fee collection yet, §2 bug 1) shows the
  // MultiPaymentInput counter-flow section so the operator can choose how
  // the customer pays the fee back (any method, split allowed — owner
  // decision #1). Mirrors (render-time) the `resolvedFee > 0` gate handleSubmit
  // computes from its own `resolvedFee` for the actual payload.
  // §6bis finding 1: a FOR-partner transaction has no walk-in fee to collect —
  // the toggle alone (before a partner is even selected) must hide this
  // section, since `forPartner` is what routes to the no-fee-collection
  // dispatch, not just a fully-selected `forPartnerId`.
  //
  // D1 (owner decision, 2026-09-23): OMT system RECEIVE no longer offers a
  // fee-on-top/deducted choice at all — the fee is informational only, never
  // touches the drawer, and is never collected as a counter-flow leg. This
  // section is now WHISH-only (`provider === "WHISH"`); `renderProviderFee`
  // (OMT-only by construction) is replaced with `renderWhishFee` so the
  // condition can never accidentally re-open for OMT via a shared fee value.
  //
  // LIRA-336 phase 2: a THROUGH partner does NOT hide this section — the
  // walk-in customer still pays the fee on top, so the page sends
  // `feePayments` with the partner (the server accepts it from T024).
  const showFeeCounterFlow =
    serviceType === "RECEIVE" &&
    provider === "WHISH" &&
    !includingFees &&
    renderWhishFee > 0 &&
    !activeSession &&
    !forPartner;
  // LIRA-321: Confirm waits while the customer's side is over, short, or
  // owes to an account with no client. Only while the section is shown —
  // a stale report from an earlier RECEIVE must not block a SEND.
  const feeSectionBlocksSubmit =
    showFeeCounterFlow &&
    feeSectionState !== null &&
    (feeSectionState.overpaid ||
      feeSectionState.needsClient ||
      !feeSectionState.balanced);
  // LIRA-336 — where the customer's added change goes. The payment box has
  // ONE customer section, so the rule is: the fee section takes it whenever
  // that section is shown (a Whish fee-on-top receive — its lines go out as
  // `feePayments`, walk-in or THROUGH partner alike), else the optional
  // "Customer gives change" section (`customerPayments`). A partner never
  // changes which section is used.
  const showAddedChangeSection = addedChangeApplies && !showFeeCounterFlow;
  const feeSectionTakesAddedChange = addedChangeApplies && showFeeCounterFlow;
  // Confirm waits while the optional section is over the cap (the box
  // reports it as overpaid). Only while it is shown — a stale report must
  // not block anything else.
  const addedChangeSectionBlocksSubmit =
    showAddedChangeSection && addedChangeSectionState?.overpaid === true;

  // The render-time SEND total: what the customer pays on a walk-in SEND,
  // AND (LIRA-258) what the partner owes the shop on a For-Partner SEND —
  // core books that same amount + fee as the partner's debt and as the
  // shop's debt to the provider (with "including fees" ticked the entered
  // amount already is amount + fee). This single value feeds BOTH the
  // `totals` prop MultiPaymentInput reconciles against (walk-in SEND) and
  // the For-Partner SEND notice. Extracted once per rule 14 so the notice
  // reuses it instead of pasting a second copy of the formula.
  const sendPayoutTotal =
    serviceType === "SEND"
      ? includingFees
        ? parseFloat(amount) || 0
        : (parseFloat(amount) || 0) + renderProviderFee
      : 0;

  // What the walk-in customer pays on a SEND, the payment box's total: the
  // send total plus the single-line payment-method fee. With "including
  // fees" ticked the entered amount already IS the budget (the fee is
  // back-calculated out of it in handleSubmit), so nothing is added. A split
  // payment adds each line's fee to its own leg instead (`multiPmFees`).
  // Not used for the For-Partner notice: a partner send has no PM fee.
  const sendCustomerTotal = sendPayoutTotal + (includingFees ? 0 : singlePmFee);

  // Shop-owner-facing provider name for the For-Partner SEND notice
  // ("Whish", not the "WHISH" code). Provider is only ever OMT | WHISH here.
  const providerDisplayName = provider === "WHISH" ? "Whish" : "OMT";

  // Real partner name for the notice, falling back to a generic label if
  // the list hasn't loaded yet or the id doesn't (yet) match anything.
  // Two copies on purpose (LIRA-331): `forPartnerName` goes into the stored
  // session-cart label, so it stays English whatever the screen language;
  // `forPartnerDisplayName` is only shown on screen.
  const forPartnerFound = activePartnersList.find(
    (p) => p.id === forPartnerId,
  )?.name;
  const forPartnerName = forPartnerFound ?? "the partner";
  const forPartnerDisplayName = forPartnerFound ?? t("form.genericPartner");

  // Auto-fill PM fee when amount or eligibility changes
  useEffect(() => {
    if (!pmFeeApplies) {
      setPmFeeAmount("");
      return;
    }
    const amtVal = parseFloat(amount) || 0;
    if (amtVal > 0) {
      setPmFeeAmount((amtVal * PM_FEE_DEFAULT_RATE).toFixed(2));
    } else {
      setPmFeeAmount("");
    }
  }, [amount, pmFeeApplies]);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const [history, stats, suppliers, balances, activePartners] =
        await Promise.all([
          api.getOMTHistory(provider),
          api.getOMTAnalytics(["OMT", "WHISH"]),
          api.getSuppliers(),
          api.getSupplierBalances(),
          api.partners.getAll(false),
        ]);
      setTransactions(
        history.map((h: Transaction) => ({
          ...h,
          provider: h.provider as Provider,
          service_type: h.service_type as ServiceType,
        })),
      );
      setAnalytics(stats);
      setActivePartnersList(activePartners);

      // Check if any active partner has the partner-system association
      const partnerExists = activePartners.some(
        (p: { system_association: string | null }) =>
          p.system_association === partnerSystem,
      );
      setHasPartnerForSystem(partnerExists);
      // If partner system is selected but no partner exists, force switch to base system
      if (!partnerExists && provider === partnerSystem) {
        const baseSystem = partnerSystem === "WHISH" ? "OMT" : "WHISH";
        setProvider(baseSystem);
        setDefaultPaidByMethod(PROVIDER_DEFAULT_METHOD[baseSystem]);
      }

      // Build owed map by provider
      const owed: Record<string, SupplierOwed> = {};
      for (const s of suppliers) {
        if (s.provider && (s.provider === "OMT" || s.provider === "WHISH")) {
          const bal = balances.find(
            (b: { supplier_id: number }) => b.supplier_id === s.id,
          );
          owed[s.provider] = {
            usd: Number(bal?.total_usd || 0),
            lbp: Number(bal?.total_lbp || 0),
          };
        }
      }
      setOwedByProvider(owed);
    } catch (error) {
      logger.error("Failed to load data:", error);
      // LIRA-282: a rate-limit refusal says "wait a minute" instead.
      setLoadError(getLoadErrorMessage(error, t("page.loadError")));
    } finally {
      setIsLoading(false);
    }
  }, [api, provider, partnerSystem, t]);

  // History window: every row for this provider, not the page's latest 50,
  // so its date filter and totals cover every day (LIRA-314). `api` is read
  // through a ref so an unstable identity never re-fires the load (rule 25).
  const historyApiRef = useRef(api);
  historyApiRef.current = api;
  const [historyRows, setHistoryRows] = useState<Transaction[] | null>(null);
  const loadFullHistory = useCallback(async () => {
    try {
      const rows = (await historyApiRef.current.getOMTHistory(provider, {
        all: true,
      })) as Transaction[];
      setHistoryRows(rows);
    } catch (error) {
      logger.error("Failed to load full history:", error);
    }
  }, [provider]);
  useEffect(() => {
    if (showHistory) void loadFullHistory();
  }, [showHistory, loadFullHistory]);
  const {
    filteredData: historyShown,
    from: historyFrom,
    to: historyTo,
    setFrom: setHistoryFrom,
    setTo: setHistoryTo,
  } = useDateRangeFilter(historyRows ?? transactions, "created_at");
  // Totals of the rows on screen — the Amount column, USD and LBP only;
  // refunded left out.
  const historyTotals = usdLbpTotals(historyShown, (tx) =>
    tx.currency === "LBP"
      ? { usd: 0, lbp: tx.amount }
      : tx.currency === "USD"
        ? { usd: tx.amount, lbp: 0 }
        : { usd: 0, lbp: 0 },
  );

  useEffect(() => {
    loadData();

    // Auto-fill sender/receiver from active session based on service type, clear when session closes
    if (activeSession) {
      if (serviceType === "SEND") {
        // Session customer is the sender
        setSenderName(activeSession.customer_name || "");
        setSenderPhone(activeSession.customer_phone || "");
      } else {
        // Session customer is the receiver
        setReceiverName(activeSession.customer_name || "");
        setReceiverPhone(activeSession.customer_phone || "");
      }
    } else {
      setSenderName("");
      setSenderPhone("");
      setReceiverName("");
      setReceiverPhone("");
    }
  }, [activeSession, serviceType, loadData]);

  // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F: a RECEIVE fee typed inside
  // an active session is now REAL — the session model pools it into the
  // basket's charge bucket (`splitBasketCashSides`, §1.5) instead of the
  // fee being silently zeroed (Phase 0's §2 bug-1 fix, superseded here). So
  // the fee/includingFees state is intentionally NOT cleared on entering a
  // session/RECEIVE anymore; it rides into the cart payload exactly as
  // entered, same as the non-session path.

  // Ref to track if we should auto-submit after voice command
  const shouldAutoSubmitRef = useRef(false);

  // Auto-submit when form fields are populated by voice command
  useEffect(() => {
    if (
      shouldAutoSubmitRef.current &&
      amount &&
      (receiverPhone || senderPhone)
    ) {
      console.warn("[Services] ✅ Form fields populated, auto-submitting...");
      shouldAutoSubmitRef.current = false;

      // Small delay to ensure UI is updated
      setTimeout(() => {
        handleSubmit();
      }, 100);
    }
  }, [amount, receiverPhone, senderPhone]);

  // Handle voice/text commands from VoiceBot
  useEffect(() => {
    const handleVoiceCommand = async (event: Event) => {
      const customEvent = event as CustomEvent;
      const { command, entities } = customEvent.detail;

      console.warn("🎤 [SERVICES] VOICE COMMAND RECEIVED!", {
        action: command.action,
        hasReceiverPhone: !!entities.receiverPhone,
        hasSenderPhone: !!entities.senderPhone,
      });

      // Only handle OMT/WHISH commands
      if (command.module !== "omt_whish") {
        console.warn(
          "[Services] Ignoring non-omt_whish module:",
          command.module,
        );
        return;
      }

      try {
        console.warn("[Services] Checking conditions:", {
          action: command.action,
          receiverPhone: entities.receiverPhone,
          hasReceiverPhone: !!entities.receiverPhone,
        });

        // For SEND: session customer is sender, voice provides receiver
        if (command.action === "send" && entities.receiverPhone) {
          console.warn("[Services] SEND condition met! Processing...");

          // Update form fields for visual feedback
          setAmount(entities.amount.toString());
          setReceiverName(entities.receiverName || "");
          setReceiverPhone(entities.receiverPhone);

          // Mark that we should auto-submit when fields are updated
          shouldAutoSubmitRef.current = true;

          // Session customer should already be auto-filled as sender from useEffect
          console.warn("[Services] Form fields updated:", {
            amount: entities.amount,
            receiverName: entities.receiverName,
            receiverPhone: entities.receiverPhone,
          });
        }

        // For RECEIVE: session customer is receiver, voice provides sender
        if (command.action === "receive" && entities.senderPhone) {
          console.warn("[Services] RECEIVE condition met! Processing...");

          // Update form fields for visual feedback
          setAmount(entities.amount.toString());
          setSenderName(entities.senderName || "");
          setSenderPhone(entities.senderPhone);

          // Mark that we should auto-submit when fields are updated
          shouldAutoSubmitRef.current = true;

          // Session customer should already be auto-filled as receiver from useEffect
          console.warn("[Services] Form fields updated:", {
            amount: entities.amount,
            senderName: entities.senderName,
            senderPhone: entities.senderPhone,
          });
        }
      } catch (err) {
        logger.error("[VoiceBot] Error handling command:", err);
        console.error("[Services] Voice command error:", err);
        appEvents.emit(
          "notification:show",
          err instanceof Error ? err.message : t("toast.voiceFailed"),
          "error",
        );
      }
    };

    window.addEventListener("voicebot:command", handleVoiceCommand);
    return () => {
      window.removeEventListener("voicebot:command", handleVoiceCommand);
    };
  }, [provider, activeSession, api, loadData, t]);

  // LIRA-401: the form is always on screen, so one key per payment: the
  // same key for every submit/retry until one succeeds (a double tap or a
  // retry books once), then a fresh key for the next customer.
  const { key: serviceIdempotencyKey, reset: resetServiceIdempotencyKey } =
    useIdempotencyKeyWithReset(true);

  // Submits the built OMT/Whish payload and handles the result — factored
  // out of handleSubmit (Primary Cash Drawer plan §8.5, owner decision #11)
  // so the exact same payload can be retried, unmodified, after the operator
  // resolves a blocked RECEIVE payout by moving cash from General. `payload`
  // and `linkTotal` are snapshotted at call time — never recomputed from
  // current form state — so a retry submits precisely what was rejected.
  const submitOMTPayload = useCallback(
    async (payload: CreateFinancialServicePayload, linkTotal: number) => {
      const result = await api.addOMTTransaction(payload, {
        idempotencyKey: serviceIdempotencyKey,
      });

      if (result.success) {
        resetServiceIdempotencyKey();
        // Link to active session if exists
        if (activeSession && result.id) {
          try {
            await linkTransaction({
              transactionType: "financial_service",
              transactionId: result.id,
              amountUsd: linkTotal,
              amountLbp: 0,
            });
          } catch (err) {
            logger.error("Failed to link service to session:", err);
            // Don't block the transaction completion
          }
        }

        appEvents.emit(
          "notification:show",
          t(`toast.recorded${serviceType}`, { provider }),
          "success",
        );

        // Reset form
        setAmount("");
        setSenderPick(null);
        setReceiverPick(null);
        setPaymentInitialMethod(undefined);
        setSenderName("");
        setSenderPhone("");
        setReceiverName("");
        setReceiverPhone("");
        setReferenceNumber("");
        setOmtServiceType("INTRA" as OmtServiceType);
        setOmtFee("");
        setWhishFee("");
        setPayFee(false);
        setBinanceSupplier("");
        setPaymentLines([]);
        setExtraCharge(0);
        setDiscount(0);
        setPayoutDiscount(0);
        setPayoutExtra(0);
        setPaymentBoxNonce((n) => n + 1);
        setReturnLegs([]);
        setKeptChange(null);
        setRoundUp(null);
        setAddedChange(null);
        setAddedChangeLines([]);
        setAddedChangeSectionState(null);
        setFeePaymentLines([]);
        setIncludingFees(false);
        setPmFeeAmount("");
        setMultiPmFees({});
        setNote("");
        setSelectedPartnerId(null);
        setForPartner(false);
        setForPartnerId(null);
        setTransactionTime(undefined);
        loadData();
        resetSaveAsClient();
        return;
      }

      appEvents.emit(
        "notification:show",
        result.error || t("toast.failed"),
        "error",
      );
    },
    [
      api,
      activeSession,
      linkTransaction,
      provider,
      serviceType,
      loadData,
      resetSaveAsClient,
      t,
      serviceIdempotencyKey,
      resetServiceIdempotencyKey,
    ],
  );

  const handleSubmit = useCallback(async () => {
    // LIRA-321: the voice auto-submit calls this directly, past the
    // disabled button — refuse while the customer's side does not balance.
    if (feeSectionBlocksSubmit || addedChangeSectionBlocksSubmit) return;
    // Validate: client name + phone required when debt is used (single or split)
    // A For-Partner transaction has no payment section at all (LIRA-258 /
    // PFT-3b) and sends no legs, so a stale Customer Account pick made
    // before "For Partner" was ticked must not demand a sender/receiver.
    const hasDebtLeg =
      !forPartner &&
      ((!isSplitPayment && paidByMethod === "CUSTOMER_ACCOUNT") ||
        (isSplitPayment &&
          paymentLines.some((p) => p.method === "CUSTOMER_ACCOUNT")));
    // For SEND: check sender; for RECEIVE: check receiver
    const primaryName = serviceType === "SEND" ? senderName : receiverName;
    const primaryPhone = serviceType === "SEND" ? senderPhone : receiverPhone;

    if (hasDebtLeg && !primaryName.trim()) {
      appEvents.emit(
        "notification:show",
        t(
          serviceType === "SEND"
            ? "toast.senderNameRequired"
            : "toast.receiverNameRequired",
        ),
        "warning",
      );
      return;
    }
    if (hasDebtLeg && !primaryPhone.trim()) {
      appEvents.emit(
        "notification:show",
        t(
          serviceType === "SEND"
            ? "toast.senderPhoneRequired"
            : "toast.receiverPhoneRequired",
        ),
        "warning",
      );
      return;
    }
    if (!amount) {
      appEvents.emit("notification:show", t("toast.enterAmount"), "warning");
      return;
    }
    if (provider === partnerSystem && selectedPartnerId === null) {
      appEvents.emit(
        "notification:show",
        t("toast.partnerRequired", { system: partnerSystem }),
        "warning",
      );
      return;
    }
    if (forPartner && forPartnerId === null) {
      appEvents.emit("notification:show", t("toast.selectPartner"), "warning");
      return;
    }

    setIsSubmitting(true);
    try {
      // Save as client if checkbox is checked. The id it returns rides the
      // payload (rule 11), and the choice itself does too: unchecked tells
      // the server NOT to create a client from the name + phone (shop-day
      // 2026-10-16 — it used to create one anyway).
      const savedClient = await trySaveAsClient();
      const primaryClientIdToSend =
        (serviceType === "SEND" ? senderClientId : receiverClientId) ??
        savedClient.clientId;

      const amtVal = parseFloat(amount) || 0;

      // Resolve the OMT fee: prefer user-entered value, fall back to auto-lookup.
      // If the user explicitly typed a value (even "0"), use it as-is.
      let resolvedOmtFee: number | undefined;
      if (
        provider === "OMT" &&
        omtServiceType &&
        omtServiceType !== "OMT_WALLET" &&
        omtServiceType !== "ONLINE_BROKERAGE"
      ) {
        if (omtFee !== "") {
          resolvedOmtFee = parseFloat(omtFee) || 0;
        } else {
          resolvedOmtFee =
            lookupOmtFee(omtServiceType as OmtServiceType, amtVal, currency) ??
            undefined;
        }
      } else if (
        provider === "OMT" &&
        omtServiceType === "ONLINE_BROKERAGE" &&
        payFee &&
        omtFee !== ""
      ) {
        // The BINANCE fee charged to the customer is part of the payment
        // total (`renderProviderFee`), so it must travel as the transfer's
        // fee — dropping it made the server refuse every brokerage send with
        // a fee ("payment is more than the total"). No tier table here: only
        // a typed fee, and only when it is charged to the customer.
        resolvedOmtFee = parseFloat(omtFee) || 0;
      }

      // Resolve the WHISH fee: user-entered only, no tier table (unlike OMT).
      // SEND still has no fee input at all (LIRA-023, unchanged by D1), so
      // `whishFee` stays "" there and this resolves to 0. RECEIVE (D1, owner
      // decision 2026-09-23) now has a fee input — only use a fee if the
      // operator explicitly entered one.
      let resolvedWhishFee: number | undefined;
      if (provider === "WHISH") {
        if (whishFee && parseFloat(whishFee) > 0) {
          resolvedWhishFee = parseFloat(whishFee);
        } else {
          resolvedWhishFee = 0;
        }
      }

      // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F: a session RECEIVE's
      // fee is no longer zeroed here (Phase 0's §2 bug-1 fix superseded) —
      // the session model now pools it into the basket's charge bucket
      // (`splitBasketCashSides`, §1.5) instead of silently dropping it, so
      // `resolvedOmtFee`/`resolvedWhishFee` ride through exactly as resolved
      // above for both the session and non-session paths.

      // Resolved fee for the active provider
      const resolvedFee =
        provider === "WHISH" ? resolvedWhishFee : resolvedOmtFee;

      // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase C: whether this submit
      // carries operator-chosen fee-collection legs. Mirrors showFeeCounterFlow
      // (render-time) but recomputed from THIS submit's own resolvedFee/
      // includingFees/activeSession — the authoritative gate for the payload.
      // §6bis finding 1: a FOR-partner transaction has no walk-in fee to
      // collect — the toggle alone (before a partner is even selected) must
      // suppress these legs, since `forPartner` is what routes to the
      // no-fee-collection dispatch, not just a fully-selected `forPartnerId`.
      //
      // D1 (owner decision, 2026-09-23): OMT system RECEIVE's fee is
      // informational only and must NEVER become a counter-flow leg — this
      // gate is now WHISH-only, mirroring showFeeCounterFlow above.
      const feeCounterFlowActive =
        serviceType === "RECEIVE" &&
        provider === "WHISH" &&
        !includingFees &&
        (resolvedFee ?? 0) > 0 &&
        !activeSession &&
        !forPartner;

      // D1 (owner decision, 2026-09-23): OMT system RECEIVE never carries
      // includingFees:true — the on-top/deducted choice doesn't exist for it
      // any more (the checkbox is hidden for this combination, see the
      // "Including Fees Checkbox" render gate), so `includingFees` state
      // should already be false here. This is a belt-and-suspenders
      // invariant at the payload boundary itself — the core validator
      // hard-rejects a non-empty feePayments/includingFees:true on an OMT
      // RECEIVE, per the contract with the backend change landing alongside
      // this one.
      const omtSystemReceiveInformationalOnly =
        provider === "OMT" && serviceType === "RECEIVE";

      // LIRA-258: a FOR-partner transaction on this page (the shop's own
      // OMT/WHISH system) carries no payment legs, no PM fee and no
      // paidByMethod — see the payload's legs block below. Same condition
      // as the partnerId/partnerMode spread, so the two cannot disagree.
      const isForPartnerTxn = !!(forPartner && forPartnerId);
      // A RECEIVE is a payout: it never carries a change (OUT) leg — not
      // even one left in state by an earlier SEND (owner decisions
      // 2026-10-07; the repository refuses them).
      const changeLegs = serviceType === "RECEIVE" ? [] : returnLegs;

      // Determine PM fee for non-cash single payments on SEND — the same
      // render-time value the payment box total includes (rule 14).
      const activePmFeeApplies = pmFeeApplies;

      // PM fee: user-entered USD amount (auto-filled at 1% but fully editable)
      const resolvedPmFee = singlePmFee;
      // Derive rate for backend audit storage (pmFee / sentAmount)
      const resolvedPmFeeRate =
        resolvedPmFee > 0 && amtVal > 0
          ? resolvedPmFee / amtVal
          : PM_FEE_DEFAULT_RATE;

      // When includingFees=true: the customer's entered amount is their total budget.
      // We need to back-calculate the max sentAmount from that budget.
      // When includingFees=false: fee is charged on top, actual sent amount = amount.
      let sentAmount = amtVal;
      let finalPmFee = resolvedPmFee;

      if (
        serviceType === "SEND" &&
        includingFees &&
        resolvedFee !== undefined
      ) {
        if (activePmFeeApplies && resolvedPmFee > 0) {
          // Budget = sentAmount + providerFee(tiered) + pmFee
          // Since pmFee is now a user-entered fixed USD amount, subtract both directly:
          // sentAmount = totalBudget - providerFee - pmFee
          // But pmFee was auto-calculated on amtVal (the budget), so we need to iterate.
          // Use the stored pmFee as an approximation and subtract from budget:

          if (
            currency === "LBP" &&
            provider === "OMT" &&
            omtServiceType === "INTRA"
          ) {
            // LBP formula-based: sentAmount = (total - lbpFee(total)) / (1 + pmFeeRate)
            const lbpFee = lookupIntraLbpFee(amtVal) ?? 0;
            sentAmount = Math.floor(
              (amtVal - lbpFee) / (1 + resolvedPmFeeRate),
            );
            finalPmFee = parseFloat(
              (sentAmount * resolvedPmFeeRate).toFixed(2),
            );
          } else {
            // No WHISH arm: a payment-method fee never applies to a Whish
            // system send (`pmFeeApplies`), so this branch is OMT-only.
            const feeTiers =
              provider === "OMT" && omtServiceType === "INTRA"
                ? INTRA_FEE_TIERS
                : provider === "OMT" && omtServiceType === "WESTERN_UNION"
                  ? WESTERN_UNION_FEE_TIERS
                  : null;

            if (feeTiers) {
              // Use the pmFee rate derived from user input for the back-calculation
              const calc = calcMaxSentAmountWithPmFee(
                amtVal,
                resolvedPmFeeRate,
                feeTiers,
              );
              if (calc) {
                sentAmount = calc.sentAmount;
                finalPmFee = calc.pmFee;
              } else {
                sentAmount = amtVal - resolvedFee - resolvedPmFee;
              }
            } else {
              // No tiered table: straightforward subtraction
              sentAmount = amtVal - resolvedFee - resolvedPmFee;
              sentAmount = Math.max(0, Math.floor(sentAmount * 100) / 100);
            }
          }
        } else {
          // Cash payment with includingFees: simple fee subtraction
          if (
            currency === "LBP" &&
            provider === "OMT" &&
            omtServiceType === "INTRA"
          ) {
            const lbpFee = lookupIntraLbpFee(amtVal) ?? resolvedFee ?? 0;
            sentAmount = amtVal - lbpFee;
          } else {
            sentAmount = amtVal - resolvedFee;
          }
        }
      }

      // Tendered rate: prefer the operator's own edit, else the buyRate
      // MultiPaymentInput was seeded with on mount (onExchangeRateChange
      // fires at least once either way — see effectiveRate above). Guard
      // against ever forwarding a non-positive/non-finite value: the
      // repository's reconcileLegs would use it as-is when the stamped
      // rate isn't a positive number (moneyPosting.ts), and the core
      // validator's z.number().positive() would otherwise just reject the
      // whole transaction. Omitting it entirely on a bad value lets the
      // repository's existing live-sell-rate fallback apply, unchanged.
      const resolvedTenderRate = effectiveRate ?? exchangeRate;
      const tenderExchangeRate =
        Number.isFinite(resolvedTenderRate) && resolvedTenderRate > 0
          ? resolvedTenderRate
          : undefined;

      // LIRA-336 — the customer's added change, only as reported by the
      // section on screen for THIS submit (stale guard: a report from the
      // other section, or from before a partner was picked, is never sent).
      // The optional section's lines go out as `customerPayments` with the
      // 0-amount line it opens with dropped (core refuses an empty array and
      // a 0 line); the fee section's lines already ride `feePayments`.
      const addedChangeSection: "fee" | "optional" | null =
        feeSectionTakesAddedChange
          ? "fee"
          : showAddedChangeSection
            ? "optional"
            : null;
      const addedChangeCustomerLines =
        addedChangeSection === "optional"
          ? addedChangeLines.filter((l) => l.amount > 0)
          : [];
      const sentAddedChange =
        addedChangeSection !== null &&
        addedChange !== null &&
        addedChange.section === addedChangeSection &&
        (addedChange.usd > 0 || addedChange.lbp > 0) &&
        (addedChangeSection === "fee" || addedChangeCustomerLines.length > 0)
          ? addedChange
          : null;

      // Typed from the core schema (rule 21) so a key the REST route would
      // strip is a compile error here, not a silent web-only data loss.
      const apiPayload: CreateFinancialServicePayload = {
        provider,
        serviceType,
        amount: sentAmount,
        currency: currency,
        ...(tenderExchangeRate !== undefined
          ? { tender_exchange_rate: tenderExchangeRate }
          : {}),
        // For backward compatibility: set primary client based on service type
        ...(serviceType === "SEND"
          ? { clientName: senderName, phoneNumber: senderPhone }
          : { clientName: receiverName, phoneNumber: receiverPhone }),
        // LIRA-387 F3 (rule 11): the picked client's id, else the one
        // "Save as client" just created. The server prefers it over a phone
        // lookup.
        ...(primaryClientIdToSend ? { clientId: primaryClientIdToSend } : {}),
        ...(serviceType === "SEND" && senderClientId ? { senderClientId } : {}),
        ...(serviceType !== "SEND" && receiverClientId
          ? { receiverClientId }
          : {}),
        saveAsClient,
        ...(referenceNumber ? { referenceNumber } : {}),
        // New sender/receiver fields
        senderName,
        senderPhone,
        receiverName,
        receiverPhone,
        ...(provider === "OMT" && omtServiceType ? { omtServiceType } : {}),
        // Always pass the resolved fee so backend can record it correctly
        ...(resolvedOmtFee != null ? { omtFee: resolvedOmtFee } : {}),
        ...(resolvedWhishFee != null ? { whishFee: resolvedWhishFee } : {}),
        ...(payFee ? { payFee: true } : {}),
        ...(binanceSupplier ? { itemKey: binanceSupplier } : {}),
        // Float model (owner-confirmed 2026-07-29): includingFees is
        // direction-agnostic — SEND nets it out of what the customer pays,
        // RECEIVE nets it out of the payout. D1 (2026-09-23) narrows this:
        // an OMT system RECEIVE forces the flag to false regardless of state
        // (omtSystemReceiveInformationalOnly, defined above) — see that
        // constant's comment for why this is enforced here as well as at the
        // render gate.
        includingFees: omtSystemReceiveInformationalOnly
          ? false
          : includingFees,
        // Payment legs / paid-by / PM fee — built ONCE (rule 22), two cases:
        //
        // FOR-partner (LIRA-258, owner decision D1 2026-10-06, and PFT-3b for
        // RECEIVE): this page only serves the shop's OWN OMT/WHISH system
        // (Provider = "OMT" | "WHISH"; OMT_APP/WHISH_APP live in
        // OmtWhishAppTransferForm.tsx and keep their disbursement legs). On
        // that system a FOR-partner SEND books obligations only — the shop
        // owes the provider amount + fee, the partner owes the shop the same
        // amount + fee — and NO drawer moves; a FOR-partner RECEIVE credits
        // the provider drawer server-side. Either way the payload carries no
        // legs, no PM fee and NO paidByMethod: core rejects any leg ("A
        // partner OMT/Whish SEND has no payment legs") and any non-CASH
        // paidByMethod (assertNoCounterPayment), and the paid-by state can
        // still hold a stale method picked before "For Partner" was ticked.
        // The walk-in block is therefore not spread at all here — never
        // spread-then-override, which would leak paidByMethod /
        // paymentMethodFeeRate through.
        ...(isForPartnerTxn
          ? { payments: [], paymentMethodFee: 0 }
          : {
              // S1 — never gate legs on split: forward the full leg set whenever
              // ANY payment line exists (a single-line payment still carries the
              // tender's amount + currency the backend needs). This matches the
              // shape a split payload already produced (payments via toCamelLegs,
              // no paidByMethod — the repository reads payments[] as authoritative
              // over paidByMethod whenever it's present, so paidByMethod is only
              // ever a legacy fallback for callers with no legs at all).
              ...(paymentLines.length > 0
                ? {
                    payments: toCamelLegs(
                      paymentLines.map((p) => ({
                        ...p,
                        // For non-cash legs on SEND, bake in the PM fee so the backend
                        // credits the correct (amount + pmFee) to the wallet drawer
                        amount:
                          multiPmFeeApplies && multiPmFees[p.id]
                            ? p.amount + multiPmFees[p.id]
                            : p.amount,
                      })),
                      changeLegs,
                    ),
                  }
                : changeLegs.length > 0
                  ? {
                      payments: changeLegs.map((l) => ({
                        method: l.method,
                        currencyCode: l.currencyCode,
                        amount: l.amount,
                        direction: "OUT" as const,
                      })),
                      paidByMethod,
                    }
                  : { paidByMethod }),
              // Kept change rides the SAME payload as the legs it balances
              // (rule 22) — here the walk-in SEND's (customer mode).
              ...(serviceType === "SEND" &&
              keptChangeApplies &&
              keptChange &&
              !keptChange.payout &&
              (keptChange.usd > 0 || keptChange.lbp > 0)
                ? {
                    kept_change_usd: keptChange.usd,
                    kept_change_lbp: keptChange.lbp,
                  }
                : {}),
              // A CASH walk-in RECEIVE: kept change (D9), the LIRA-334
              // round-up and the LIRA-413 "− Discount | + Extra" line, all
              // reported in payout mode, through ONE mapping — no line →
              // plain rounding, unmarked; a line → one net figure against
              // what is owed, with `payout_adjustment: true`.
              ...(serviceType === "RECEIVE"
                ? payoutRoundingFields({
                    currency,
                    discount: roundUpApplies ? payoutDiscount : 0,
                    extra: roundUpApplies ? payoutExtra : 0,
                    roundUp: roundUpApplies && roundUp?.payout ? roundUp : null,
                    kept:
                      keptChangeApplies && keptChange?.payout
                        ? keptChange
                        : null,
                  })
                : {}),
              // LIRA-336: the change the customer added, with its lines
              // (see `sentAddedChange`) — never one without the other.
              ...(sentAddedChange
                ? {
                    added_change_usd: sentAddedChange.usd,
                    added_change_lbp: sentAddedChange.lbp,
                    ...(addedChangeCustomerLines.length > 0
                      ? {
                          customerPayments: addedChangeCustomerLines.map(
                            (l) => ({
                              method: l.method,
                              currencyCode: l.currencyCode,
                              amount: l.amount,
                            }),
                          ),
                        }
                      : {}),
                  }
                : {}),
              // LIRA-365: the discount rides its own field (walk-in SEND
              // only), in the entry currency — whole lira, cents in USD.
              ...(discountGiven > 0
                ? {
                    discount_amount:
                      currency === "LBP"
                        ? Math.round(discountGiven)
                        : Math.round(discountGiven * 100) / 100,
                  }
                : {}),
              // LIRA-319: the extra rides its own field (walk-in SEND only).
              ...(extraApplies && extraCharge > 0
                ? currency === "LBP"
                  ? { extra_lbp: extraCharge }
                  : { extra_usd: extraCharge }
                : {}),
              // Payment method fee — single non-cash SEND: pass explicit fields
              // Multi-payment: total PM fee derived from per-leg fees above (baked into amounts)
              ...(finalPmFee > 0
                ? {
                    paymentMethodFee: finalPmFee,
                    paymentMethodFeeRate: resolvedPmFeeRate,
                  }
                : multiPmFeeApplies && Object.keys(multiPmFees).length > 0
                  ? {
                      paymentMethodFee: Object.values(multiPmFees).reduce(
                        (s, f) => s + f,
                        0,
                      ),
                      paymentMethodFeeRate: PM_FEE_DEFAULT_RATE,
                    }
                  : {}),
            }),
        note: `${provider} - ${serviceType}`,
        // LIRA-366: the cashier's own note (the label above stays as is).
        ...(note.trim() ? { typedNote: note } : {}),
        // THROUGH is hardcoded (not derived from
        // `provider === partner.system_association`) — this is safe ONLY
        // because the partner is read through `throughPartnerId` (only on
        // the secondary system's own tab) and `selectedPartnerId` can only
        // be set by the
        // `<PartnerSelector systemFilter={partnerSystem} .../>` block above
        // (~line 1428), which itself only mounts when
        // `provider === partnerSystem` (~line 1426) and hard-filters its
        // options to `p.system_association === systemFilter`
        // (PartnerSelector.tsx:47, `allPartners.filter(...)`). A partner
        // whose system_association differs from this tab's provider is
        // UNSELECTABLE here, so the mismatch case THROUGH mode would need
        // to worry about cannot occur BY CONSTRUCTION — deriving the mode
        // would just recompute an answer the filtered UI already
        // guarantees. Every other partner-aware module (Exchange, Custom
        // Services, POS/CheckoutModal, Recharge forms, Loto — see the
        // `partnerMode?: "FOR"`-only types in electron.d.ts) is
        // structurally on-behalf-of-a-partner; THROUGH exists ONLY on this
        // page, and ONLY because of the filtered selector above. If that
        // filter is ever widened (e.g. to show every partner on this tab
        // instead of same-system ones only), this hardcode becomes wrong
        // and partnerMode must become derived from
        // `provider === partner.system_association`. See
        // docs/plans/ongoing_plans/PARTNER_DISBURSEMENT_MATRIX.md and the
        // guard test Services.throughPartnerInvariant.test.tsx, which fails
        // the moment the filter is removed.
        ...(throughPartnerId
          ? { partnerId: throughPartnerId, partnerMode: "THROUGH" as const }
          : {}),
        ...(forPartner && forPartnerId
          ? { partnerId: forPartnerId, partnerMode: "FOR" as const }
          : {}),
        // LIRA-391: only when every payout line shares one method.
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
        // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase C: operator-chosen
        // fee-collection legs for a fee-on-top RECEIVE, outside a session.
        // Zero-amount lines are dropped. Sent ONLY when feeCounterFlowActive
        // — false (includingFees checked, no fee, or inside a session) means
        // this key is entirely absent, preserving the legacy single-leg
        // fallback in FinancialServiceRepository for every other caller.
        ...(feeCounterFlowActive
          ? {
              feePayments: toCamelLegs(
                feePaymentLines.filter((l) => l.amount > 0),
              ),
            }
          : {}),
        transaction_time: transactionTime,
      };

      // If session is active, add to cart instead of submitting
      if (activeSession) {
        const clientLabel = serviceType === "SEND" ? senderName : receiverName;
        const feeTotal = (resolvedFee ?? 0) + finalPmFee;
        // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F: a RECEIVE fee-on-top
        // is now real in a session too — shown on the cart label instead of
        // being suppressed (Phase 0 forced this to "" for every RECEIVE).
        // Fee-included has nothing extra to show here: it's already netted
        // out of the (smaller) payout below.
        const receiveFee = resolvedFee ?? 0;
        // Production testing 2026-10-07: OMT never charges the customer a
        // fee on a receive (D1 — the fee there only estimates the
        // commission), so the label must not show one.
        const omtReceiveNoFeeLabel =
          provider === "OMT" && serviceType === "RECEIVE";
        const feeLabelStr =
          serviceType === "RECEIVE"
            ? receiveFee > 0 && !omtReceiveNoFeeLabel
              ? currency === "LBP"
                ? ` · fee ${formatNumber(receiveFee)} LBP${includingFees ? " (incl.)" : ""}`
                : ` · fee $${receiveFee.toFixed(2)}${includingFees ? " (incl.)" : ""}`
              : ""
            : currency === "LBP"
              ? feeTotal > 0
                ? ` + ${formatNumber(feeTotal)} LBP fees`
                : ""
              : feeTotal > 0
                ? ` + $${feeTotal.toFixed(2)} fees`
                : "";
        const amountStr =
          currency === "LBP"
            ? `${formatNumber(sentAmount)} LBP`
            : `$${sentAmount.toFixed(2)}`;
        // The label is STORED with the session item (data, LIRA-331): it is
        // never translated, so it reads the same whatever the screen language.
        // A For-Partner line costs the walk-in customer nothing — the basket
        // counts it as $0 by the same shared rule (`isForPartnerPayload`,
        // behind `sessionBasketCustomerAmount`) — so its label says where it
        // goes instead of quoting fees the customer does not pay.
        const label = isForPartnerPayload(apiPayload)
          ? `${provider} ${serviceType} - ${clientLabel || "Unknown"} - ${amountStr} for ${forPartnerName} — on partner account`
          : `${provider} ${serviceType} - ${clientLabel || "Unknown"} - ${amountStr}${feeLabelStr}`;
        // Customer total — the WIRE CONTRACT payout: for SEND, customer pays
        // amount + fees (unchanged). For RECEIVE (BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md
        // §1.5/§4 Phase F): fee-on-top → the FULL requested amount `x` (the
        // fee is collected separately, pooled into the basket's charge
        // bucket by splitBasketCashSides — never subtracted here); fee-
        // included → the netted `x - f` payout, mirroring the non-session
        // `receivePayout` calc above (the "Including Fees Checkbox" block).
        const customerTotal =
          serviceType === "RECEIVE"
            ? includingFees && receiveFee > 0
              ? Math.max(0, sentAmount - receiveFee)
              : sentAmount
            : includingFees
              ? amtVal
              : sentAmount + (resolvedFee ?? 0) + finalPmFee;

        addToSessionCart({
          module: provider === "OMT" ? "omt_system" : "whish_system",
          label,
          amount: serviceType === "SEND" ? customerTotal : -customerTotal,
          currency: currency,
          ipcChannel: "financial:create",
          formData: apiPayload,
        });

        // Reset form
        setAmount("");
        setSenderPick(null);
        setReceiverPick(null);
        setPaymentInitialMethod(undefined);
        setSenderName("");
        setSenderPhone("");
        setReceiverName("");
        setReceiverPhone("");
        setReferenceNumber("");
        setOmtServiceType("INTRA" as OmtServiceType);
        setOmtFee("");
        setWhishFee("");
        setPayFee(false);
        setBinanceSupplier("");
        setPaymentLines([]);
        setReturnLegs([]);
        setKeptChange(null);
        setRoundUp(null);
        setAddedChange(null);
        setAddedChangeLines([]);
        setAddedChangeSectionState(null);
        setFeePaymentLines([]);
        setIncludingFees(false);
        setPmFeeAmount("");
        setMultiPmFees({});
        setNote("");
        setSelectedPartnerId(null);
        setForPartner(false);
        setForPartnerId(null);
        setIsSubmitting(false);
        resetSaveAsClient();
        return;
      }

      const linkTotal = includingFees
        ? amtVal
        : sentAmount + (resolvedFee ?? 0) + finalPmFee;
      await submitOMTPayload(apiPayload, linkTotal);
    } catch (error) {
      logger.error("Operation failed", { error });
      const msg =
        error instanceof Error ? error.message : t("toast.failedRetry");
      appEvents.emit("notification:show", msg, "error");
    } finally {
      setIsSubmitting(false);
    }
  }, [
    amount,
    currency,
    // LIRA-387 F3: the picked clients' ids ride the payload.
    senderClientId,
    receiverClientId,
    provider,
    serviceType,
    omtServiceType,
    omtFee,
    whishFee,
    senderName,
    senderPhone,
    receiverName,
    receiverPhone,
    referenceNumber,
    paidByMethod,
    payFee,
    binanceSupplier,
    isSplitPayment,
    paymentLines,
    lumpMethod,
    returnLegs,
    keptChange,
    keptChangeApplies,
    roundUp,
    roundUpApplies,
    extraCharge,
    extraApplies,
    discountGiven,
    feePaymentLines,
    feeSectionBlocksSubmit,
    addedChangeSectionBlocksSubmit,
    addedChange,
    addedChangeLines,
    showAddedChangeSection,
    feeSectionTakesAddedChange,
    includingFees,
    exchangeRate,
    effectiveRate,
    pmFeeAmount,
    pmFeeApplies,
    singlePmFee,
    multiPmFees,
    multiPmFeeApplies,
    note,
    transactionTime,
    selectedPartnerId,
    throughPartnerId,
    forPartner,
    forPartnerId,
    forPartnerName,
    api,
    activeSession,
    linkTransaction,
    addToSessionCart,
    loadData,
    saveAsClient,
    trySaveAsClient,
    resetSaveAsClient,
    submitOMTPayload,
    t,
  ]);

  // Close history modal on Escape key
  useEffect(() => {
    if (!showHistory) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowHistory(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [showHistory]);

  // RECEIVE insufficient-funds recovery (Primary Cash Drawer plan §8.5/§8.6,
  // owner decision #11): move the shortfall from General into the primary
  // cash drawer via the generic reversible transfer, then retry the exact
  // payload that was blocked — the operator never retypes the transaction.
  // Replaces the old float "Top Up" affordance (see the header/JSX diff);
  // that one-directional, non-reversible recharge.topUpApp mechanism has no
  // place once OMT_System/Whish_System are physical cash drawers — the
  // dashboard's DrawerTopUpModal now owns the bidirectional General <-> PCD
  // transfer UI for the general (non-blocked) case.

  // Derived accent colors based on active provider
  const providerAccent = useMemo(
    () => ({
      ring: PROVIDER_BRANDS[provider].ring,
      glow: PROVIDER_BRANDS[provider].glow,
    }),
    [provider],
  );

  return (
    <div className="h-full bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-6 pt-6 min-h-0 flex flex-col gap-4 overflow-hidden animate-in fade-in duration-300">
      {/* Header with Stats on Right */}
      <PageHeader
        title={t("page.title")}
        actions={
          <div className="flex items-center gap-2">
            <StatsCards
              todayCommission={analytics.today.commission}
              monthCommission={analytics.month.commission}
              todayByCurrency={analytics.today.byCurrency}
              monthByCurrency={analytics.month.byCurrency}
              todayAwaitingSettlementCount={
                analytics.today.awaiting_settlement_count
              }
              monthAwaitingSettlementCount={
                analytics.month.awaiting_settlement_count
              }
              owedByProvider={owedByProvider}
            />
            <button
              type="button"
              onClick={() => setShowHistory(true)}
              className="px-4 py-2 rounded-lg font-medium text-sm bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 hover:text-white transition-all"
            >
              {t("page.history")}
            </button>
          </div>
        }
      />

      {/* Loading / Error banner */}
      {loadError && (
        <div className="flex items-center gap-2 bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3 text-sm text-red-300">
          <AlertTriangle size={16} className="text-red-400 flex-shrink-0" />
          <span className="flex-1">{loadError}</span>
          <button
            onClick={loadData}
            className="text-xs px-2 py-1 rounded bg-red-500/20 hover:bg-red-500/30 text-red-300 transition-colors"
          >
            {tc("actions.retry")}
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto -me-6 pe-6 pb-6">
        <div className="w-full flex flex-col gap-4 pb-1">
          {/* ── Form Card ── */}
          <div
            className={`w-full bg-slate-800/80 rounded-2xl border border-slate-700/60 shadow-xl ring-1 ${providerAccent.ring} flex flex-col overflow-hidden`}
          >
            {/* Provider + Service Type — single combined row */}
            <div className="flex border-b border-slate-700/60">
              {PROVIDERS.map((prov) => {
                return SERVICE_TYPES.map((type) => {
                  const Icon = SERVICE_TYPE_ICONS[type];
                  const isActive = provider === prov && serviceType === type;
                  const isOmt = prov === "OMT";
                  const isDisabled =
                    prov === partnerSystem && !hasPartnerForSystem;
                  return (
                    <button
                      key={`${prov}-${type}`}
                      data-testid={`services-tab-${prov}-${type}`}
                      disabled={isDisabled}
                      title={
                        isDisabled
                          ? t("tabs.noPartner", { system: partnerSystem })
                          : undefined
                      }
                      onClick={() => {
                        // A partner picked on another provider's tab never
                        // carries over (see `throughPartnerId`).
                        if (prov !== provider) setSelectedPartnerId(null);
                        setProvider(prov);
                        setServiceType(type);
                        setPaymentInitialMethod(undefined);
                        setDefaultPaidByMethod(
                          PROVIDER_DEFAULT_METHOD[prov] || "CASH",
                        );
                        setCurrency("USD");
                        // A2: the other party's fields are hidden per mode —
                        // clear them so stale values never reach the payload.
                        if (type === "SEND") {
                          setReceiverName("");
                          setReceiverPhone("");
                        } else {
                          setSenderName("");
                          setSenderPhone("");
                        }
                        // Float model (owner-confirmed 2026-07-29): omtFee/
                        // whishFee/includingFees now drive a REAL money leg on
                        // a RECEIVE too (not just SEND). Without this reset, a
                        // fee typed while on SEND silently rode along into a
                        // RECEIVE payload the fee UI never showed the operator
                        // (Suspected Bug B) — clear the whole fee section on
                        // every SEND↔RECEIVE / OMT↔WHISH switch so the
                        // operator always sees exactly what they're about to
                        // submit.
                        setOmtFee("");
                        setWhishFee("");
                        setIncludingFees(false);
                        setOmtServiceType("INTRA" as OmtServiceType);
                      }}
                      className={`flex-1 py-3 font-bold text-sm tracking-wide transition-all flex items-center justify-center gap-1.5 border-e border-slate-700/40 last:border-e-0 ${
                        isDisabled
                          ? "bg-slate-900/60 text-slate-600 cursor-not-allowed opacity-50"
                          : isActive
                            ? isOmt
                              ? PROVIDER_BRANDS.OMT.solid
                              : PROVIDER_BRANDS.WHISH.solid
                            : "bg-slate-900/60 text-slate-500 hover:text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      <Icon size={14} />
                      <ProviderLogo brand={prov} variant="icon" size={18} />
                      <span>{prov}</span>
                      <span
                        className={`text-[11px] font-medium ${isActive ? "opacity-80" : "opacity-50"}`}
                      >
                        {type === "SEND" ? "↑" : "↓"}
                      </span>
                    </button>
                  );
                });
              })}
            </div>

            <div className="space-y-3 flex-1 min-h-0 overflow-y-auto px-4 py-3">
              {/* OMT Service Type - Only shown for OMT provider */}
              {provider === "OMT" && (
                <div>
                  <label
                    htmlFor="service-omt-type"
                    className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider"
                  >
                    {t("form.omtService")}
                  </label>
                  <Select
                    value={omtServiceType ?? ""}
                    onChange={(v) =>
                      setOmtServiceType(v === "" ? null : (v as OmtServiceType))
                    }
                    options={[
                      { value: "", label: t("form.selectService") },
                      ...OMT_SERVICE_TYPES.filter(
                        (value) =>
                          !(currency === "LBP" && value === "WESTERN_UNION"),
                      ).map((value) => ({
                        value,
                        label: t(`omtService.${value}`),
                      })),
                    ]}
                  />
                </div>
              )}

              {/* Partner Selector — required for the shop's SECONDARY
                  system (THROUGH mode). Derived from useShopBase(), not a
                  literal: for a WHISH-base shop, OMT is the secondary
                  system and must gate here instead (LIRA-127). */}
              {provider === partnerSystem && (
                <div>
                  <PartnerSelector
                    selectedPartnerId={selectedPartnerId}
                    onSelect={setSelectedPartnerId}
                    required
                    autoSelectSingle
                    systemFilter={partnerSystem}
                  />
                  {selectedPartnerId === null && (
                    <p className="mt-1.5 text-xs text-amber-400 font-medium">
                      {t("form.partnerRequired", { system: partnerSystem })}
                    </p>
                  )}
                  {/* D7 (owner decision): THROUGH mode — the partner's
                      system carries the transfer, so spell out what each
                      field means. Text only; no payload change. */}
                  {selectedPartnerId !== null && (
                    <p
                      data-testid="services-through-partner-amount-hint"
                      className="mt-1.5 text-xs text-slate-400"
                    >
                      {t("form.throughHint")}
                    </p>
                  )}
                </div>
              )}

              {/* "For Partner" toggle — shown on base system (OMT) */}
              {provider !== partnerSystem && !activeSession && (
                <div className="rounded-lg bg-slate-900/60 border border-slate-700 p-3">
                  <div className="flex items-center gap-3">
                    <ForPartnerToggle
                      testId="services-for-partner-toggle"
                      checked={forPartner}
                      onChange={setForPartner}
                      selectedPartnerId={forPartnerId}
                      onPartnerChange={setForPartnerId}
                      activeClassName="bg-violet-600 text-white"
                      showSelector={false}
                    />
                    <span className="text-xs text-slate-500 shrink-0">
                      {t("form.forPartnerHint")}
                    </span>
                    {forPartner && (
                      <div className="flex-1 flex items-center gap-2">
                        <PartnerSelector
                          selectedPartnerId={forPartnerId}
                          onSelect={setForPartnerId}
                          required
                          autoSelectSingle
                        />
                        {forPartnerId === null && (
                          <p className="text-xs text-amber-400 font-medium whitespace-nowrap">
                            {t("form.selectPartner")}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Amount Field */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="service-amount"
                    className="block text-xs font-medium text-slate-400 uppercase tracking-wider"
                  >
                    {t("form.amount")}
                  </label>
                  {/* Currency selector */}
                  <div className="flex items-center gap-1 bg-slate-900 rounded-lg border border-slate-600 p-0.5">
                    {(["USD", "LBP"] as const).map((cur) => (
                      <button
                        key={cur}
                        type="button"
                        data-testid={`service-currency-${cur}`}
                        onClick={() => {
                          setCurrency(cur);
                          setAmount("");
                          // If switching to LBP and WU is selected, reset to INTRA
                          if (
                            cur === "LBP" &&
                            omtServiceType === "WESTERN_UNION"
                          ) {
                            setOmtServiceType("INTRA");
                          }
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
                    id="service-amount"
                    value={parseFloat(amount) || 0}
                    onChange={(n) => setAmount(n ? String(n) : "")}
                    className={
                      INPUT_CLASS +
                      (currency === "USD" ? " ps-8 pe-16" : " ps-4 pe-16")
                    }
                    placeholder={currency === "LBP" ? "0" : "0.00"}
                  />
                  <span className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs font-medium">
                    {currency}
                  </span>
                </div>
              </div>

              {/* Including Fees Checkbox — D1 (owner decision, 2026-09-23):
                  OMT system RECEIVE no longer has this on-top/deducted choice
                  at all (the fee is informational only, see the OMT Fee Input
                  block below), so this section is now:
                    - OMT SEND (unchanged, float model owner-confirmed
                      2026-07-29): on-top vs included, drives a real drawer
                      leg.
                    - WHISH RECEIVE (new): the fee the shop charges the
                      receiver — on top or deducted from the payout — is shop
                      profit and moves the drawer, mirroring Whish App/Binance.
                  Never OMT RECEIVE, never WHISH SEND (Whish System has no
                  SEND fee, LIRA-023, unchanged by D1).
                  BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F: RECEIVE fee
                  entry is not suppressed inside an active session/basket —
                  the session model pools the fee into the basket's charge
                  bucket (splitBasketCashSides, §1.5), so this input is just
                  as real in-session as it is standalone. */}
              {((provider === "OMT" && serviceType === "SEND") ||
                (provider === "WHISH" && serviceType === "RECEIVE")) &&
                (() => {
                  const isOmt = provider === "OMT";
                  const amtVal = parseFloat(amount) || 0;
                  // Whish has no fee tier table (manual entry only, matching
                  // the pre-existing SEND-side `resolvedWhishFee` behavior in
                  // handleSubmit) — the OMT tier auto-lookup must never run
                  // for a Whish fee.
                  const autoFee = isOmt
                    ? omtServiceType &&
                      omtServiceType !== "OMT_WALLET" &&
                      omtServiceType !== "ONLINE_BROKERAGE" &&
                      amtVal > 0
                      ? lookupOmtFee(
                          omtServiceType as OmtServiceType,
                          amtVal,
                          currency,
                        )
                      : null
                    : null;
                  const feeLabel = isOmt
                    ? t("fees.omtFee")
                    : t("fees.whishFee");
                  const feeInputState = isOmt ? omtFee : whishFee;
                  const userEnteredFee =
                    feeInputState && parseFloat(feeInputState) > 0
                      ? parseFloat(feeInputState)
                      : null;
                  const feeVal = userEnteredFee ?? autoFee ?? 0;

                  // PM fee for breakdown display — SEND-only concept (a
                  // wallet-payment surcharge); always 0 on RECEIVE.
                  const showPmFee = serviceType === "SEND" && pmFeeApplies;
                  const pmFeeDisplay = showPmFee
                    ? parseFloat(pmFeeAmount) || 0
                    : 0;
                  // Derived rate for includingFees back-calculation
                  const pmFeeRateForCalc =
                    pmFeeDisplay > 0 && amtVal > 0
                      ? pmFeeDisplay / amtVal
                      : PM_FEE_DEFAULT_RATE;

                  // includingFees + PM fee: back-calculate sentAmount (SEND only)
                  let breakdownSent = amtVal;
                  let breakdownPmFee = pmFeeDisplay;
                  if (
                    serviceType === "SEND" &&
                    includingFees &&
                    feeVal > 0 &&
                    showPmFee &&
                    pmFeeDisplay > 0
                  ) {
                    if (currency === "LBP" && omtServiceType === "INTRA") {
                      // LBP formula: sentAmount = (total - lbpFee(total)) / (1 + pmFeeRate)
                      const lbpFee = lookupIntraLbpFee(amtVal) ?? 0;
                      breakdownSent = Math.floor(
                        (amtVal - lbpFee) / (1 + pmFeeRateForCalc),
                      );
                      breakdownPmFee = parseFloat(
                        (breakdownSent * pmFeeRateForCalc).toFixed(2),
                      );
                    } else {
                      const feeTiers =
                        omtServiceType === "INTRA"
                          ? INTRA_FEE_TIERS
                          : omtServiceType === "WESTERN_UNION"
                            ? WESTERN_UNION_FEE_TIERS
                            : null;
                      if (feeTiers) {
                        const calc = calcMaxSentAmountWithPmFee(
                          amtVal,
                          pmFeeRateForCalc,
                          feeTiers,
                        );
                        if (calc) {
                          breakdownSent = calc.sentAmount;
                          breakdownPmFee = calc.pmFee;
                        } else {
                          breakdownSent = Math.max(
                            0,
                            amtVal - feeVal - pmFeeDisplay,
                          );
                        }
                      } else {
                        breakdownSent = Math.max(
                          0,
                          amtVal - feeVal - pmFeeDisplay,
                        );
                      }
                    }
                  } else if (
                    serviceType === "SEND" &&
                    includingFees &&
                    feeVal > 0
                  ) {
                    if (currency === "LBP" && omtServiceType === "INTRA") {
                      const lbpFee = lookupIntraLbpFee(amtVal) ?? feeVal;
                      breakdownSent = amtVal - lbpFee;
                    } else {
                      breakdownSent = amtVal - feeVal;
                    }
                    breakdownPmFee = 0;
                  }

                  // RECEIVE: payout is the amount the shop hands the customer
                  // in cash. fee-on-top → full amount (fee is a SEPARATE
                  // customer-paid-in leg, matching FinancialServiceRepository's
                  // "receive fee leg" booking); fee-included → amount net of
                  // fee (mirrors the repo's payoutAmount = max(0, x - f)).
                  const receivePayout =
                    includingFees && feeVal > 0
                      ? Math.max(0, amtVal - feeVal)
                      : amtVal;

                  // Format helpers for LBP vs USD
                  const fmtAmt = (v: number) =>
                    currency === "LBP"
                      ? `${formatNumber(v)} LBP`
                      : `$${v.toFixed(2)}`;

                  return (
                    <div className="rounded-lg bg-slate-900/60 border border-slate-700 p-3 space-y-2">
                      <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="service-including-fees-toggle"
                          checked={includingFees}
                          onChange={(e) => setIncludingFees(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                        />
                        <span className="text-sm font-medium">
                          {serviceType === "RECEIVE"
                            ? t("fees.includedInPayout")
                            : t("fees.includedInAmount")}
                        </span>
                      </label>
                      {amtVal > 0 && feeVal > 0 && serviceType === "SEND" && (
                        <div className="text-xs space-y-0.5 ps-6 border-s border-slate-600 ms-2">
                          {includingFees ? (
                            <>
                              <p className="text-slate-400">
                                {t("fees.customerPaid")}{" "}
                                <span className="text-white font-mono font-medium">
                                  {fmtAmt(amtVal)}
                                </span>
                              </p>
                              <p className="text-slate-400">
                                {feeLabel}:{" "}
                                <span className="text-amber-400 font-mono font-medium">
                                  -{fmtAmt(feeVal)}
                                </span>
                              </p>
                              {showPmFee && breakdownPmFee > 0 && (
                                <p className="text-slate-400">
                                  {t("fees.pmFee")}{" "}
                                  <span className="text-violet-400 font-mono font-medium">
                                    -${breakdownPmFee.toFixed(2)}
                                  </span>
                                </p>
                              )}
                              <p className="text-slate-400">
                                {t("fees.sentToRecipient")}{" "}
                                <span className="text-emerald-400 font-mono font-medium">
                                  {fmtAmt(breakdownSent)}
                                </span>
                              </p>
                            </>
                          ) : (
                            <>
                              <p className="text-slate-400">
                                {t("fees.sentAmount")}{" "}
                                <span className="text-white font-mono font-medium">
                                  {fmtAmt(amtVal)}
                                </span>
                              </p>
                              <p className="text-slate-400">
                                {t("fees.extra", { fee: feeLabel })}{" "}
                                <span className="text-amber-400 font-mono font-medium">
                                  +{fmtAmt(feeVal)}
                                </span>
                              </p>
                              {showPmFee && pmFeeDisplay > 0 && (
                                <p className="text-slate-400">
                                  {t("fees.pmFee")}{" "}
                                  <span className="text-violet-400 font-mono font-medium">
                                    +${pmFeeDisplay.toFixed(2)}
                                  </span>
                                </p>
                              )}
                              <p className="text-slate-400">
                                {t("fees.customerPaysTotal")}{" "}
                                <span className="text-emerald-400 font-mono font-medium">
                                  {fmtAmt(
                                    amtVal +
                                      feeVal +
                                      (showPmFee ? pmFeeDisplay : 0),
                                  )}
                                </span>
                              </p>
                            </>
                          )}
                        </div>
                      )}
                      {/* RECEIVE: two SEPARATE cash movements in opposite
                          directions — the operator must see both before
                          confirming (customer receives x in cash AND, on
                          fee-on-top, hands back f separately). */}
                      {amtVal > 0 &&
                        feeVal > 0 &&
                        serviceType === "RECEIVE" && (
                          <div
                            data-testid="service-receive-fee-breakdown"
                            className="text-xs space-y-0.5 ps-6 border-s border-slate-600 ms-2"
                          >
                            {includingFees ? (
                              <>
                                <p className="text-slate-400">
                                  {t("fees.requested")}{" "}
                                  <span className="text-white font-mono font-medium">
                                    {fmtAmt(amtVal)}
                                  </span>
                                </p>
                                <p className="text-slate-400">
                                  {t("fees.deducted", { fee: feeLabel })}{" "}
                                  <span className="text-amber-400 font-mono font-medium">
                                    -{fmtAmt(feeVal)}
                                  </span>
                                </p>
                                <p className="text-slate-400">
                                  {t("fees.receivesNet")}{" "}
                                  <span className="text-emerald-400 font-mono font-medium">
                                    {fmtAmt(receivePayout)}
                                  </span>
                                </p>
                              </>
                            ) : (
                              <>
                                <p className="text-slate-400">
                                  {t("fees.customerReceives")}{" "}
                                  <span className="text-emerald-400 font-mono font-medium">
                                    {fmtAmt(amtVal)}
                                  </span>{" "}
                                  {t("fees.inCash")}
                                </p>
                                <p className="text-slate-400">
                                  {t("fees.paysSeparately", { fee: feeLabel })}{" "}
                                  <span className="text-amber-400 font-mono font-medium">
                                    +{fmtAmt(feeVal)}
                                  </span>
                                </p>
                              </>
                            )}
                          </div>
                        )}
                    </div>
                  );
                })()}

              {/* OMT Fee Input — shown for all OMT SEND/RECEIVE types except
                  WALLET and ONLINE_BROKERAGE. Float model (owner-confirmed
                  2026-07-29): the fee is direction-agnostic, so this is not
                  SEND-only. BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase F:
                  no longer suppressed inside an active session/basket either
                  — see the "Including Fees Checkbox" block above. */}
              {provider === "OMT" &&
                omtServiceType &&
                omtServiceType !== "OMT_WALLET" &&
                omtServiceType !== "ONLINE_BROKERAGE" &&
                (() => {
                  const amtVal = parseFloat(amount) || 0;
                  const autoFee =
                    amtVal > 0 && omtServiceType
                      ? lookupOmtFee(
                          omtServiceType as OmtServiceType,
                          amtVal,
                          currency,
                        )
                      : null;
                  const feeVal = omtFee ? parseFloat(omtFee) : (autoFee ?? 0);
                  const rate = OMT_COMMISSION_RATES[omtServiceType] ?? 0;
                  const profit = feeVal * rate;
                  const isLbp = currency === "LBP";
                  return (
                    <div>
                      <label
                        htmlFor="service-omt-fee"
                        className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider"
                      >
                        {t("fees.omtFeeLabel")}
                      </label>
                      <div className="relative">
                        {!isLbp && (
                          <span className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold">
                            $
                          </span>
                        )}
                        <DecimalInput
                          id="service-omt-fee"
                          data-testid="service-omt-fee-input"
                          value={parseFloat(omtFee) || 0}
                          // A typed "0" waives the fee; only an EMPTY field
                          // falls back to the auto fee (resolvedOmtFee).
                          onChange={(n, raw) =>
                            setOmtFee(raw === "" ? "" : String(n))
                          }
                          zeroAsEmpty={omtFee === ""}
                          className={INPUT_CLASS + (isLbp ? "" : " ps-8")}
                          placeholder={
                            autoFee != null
                              ? t("fees.auto", {
                                  value: isLbp
                                    ? formatNumber(autoFee)
                                    : autoFee.toFixed(2),
                                })
                              : isLbp
                                ? "0"
                                : "0.00"
                          }
                        />
                      </div>
                      {/* Auto-fee hint */}
                      {autoFee != null && !omtFee && (
                        <p className="text-sm text-slate-400 mt-1">
                          {t("fees.autoCalculated")}{" "}
                          <span className="text-white font-medium">
                            {isLbp
                              ? formatNumber(autoFee) + " LBP"
                              : "$" + autoFee.toFixed(2)}
                          </span>{" "}
                          {t("fees.basedOnAmount")}
                        </p>
                      )}
                      {/* RECEIVE (D1, owner decision 2026-09-23): "always show
                          the fee amount ... but it shouldnt affect the
                          drawer, and further more it will help us understand
                          how much commission." The fee is informational
                          only — no customer charge, no drawer leg, nothing
                          owed to OMT from it — used purely to compute the
                          commission estimate below. */}
                      {serviceType === "RECEIVE" && (
                        <p
                          data-testid="service-omt-receive-fee-informational-note"
                          className="text-xs text-slate-400 mt-1"
                        >
                          {t("fees.informational")}
                        </p>
                      )}
                      {/* Live profit preview — DISPLAY ESTIMATE ONLY
                          (COMMISSION_AT_SETTLEMENT_PLAN.md §4 Phase 2, D1):
                          the whole OMT fee is now owed to OMT in full (SEND);
                          the shop's cut is no longer withheld here — it is
                          entered by the operator at supplier settlement.
                          This figure (and the value this form submits, which
                          never includes a commission field — the backend's
                          own auto-calc stamps the SAME estimate onto the row
                          for display purposes) is not money kept today. */}
                      {feeVal > 0 && (
                        <p className="text-sm text-emerald-400 mt-1 font-medium">
                          {serviceType === "SEND"
                            ? t("fees.estCommissionSend")
                            : t("fees.estCommissionReceive")}
                          <span className="font-mono">
                            {isLbp
                              ? formatNumber(Math.round(profit)) + " LBP"
                              : "$" + profit.toFixed(4)}
                          </span>{" "}
                          {t(
                            serviceType === "SEND"
                              ? "fees.estOfSend"
                              : "fees.estOfReceive",
                            {
                              pct: (rate * 100).toFixed(0),
                              fee: isLbp
                                ? formatNumber(feeVal) + " LBP"
                                : "$" + feeVal.toFixed(2),
                            },
                          )}
                        </p>
                      )}
                    </div>
                  );
                })()}

              {/* Whish Fee Input — D1 (owner decision, 2026-09-23): Whish
                  system RECEIVE now takes an OPTIONAL, manually-entered fee
                  (no tier table for Whish, matching the pre-existing
                  SEND-side "user-entered only" resolvedWhishFee behavior in
                  handleSubmit). Whish system SEND still has no fee at all
                  (LIRA-023, unchanged by D1). Unlike the OMT Fee Input above,
                  this one DOES affect the drawer — see the "Including Fees
                  Checkbox" block above for the on-top/deducted choice and the
                  counter-flow fee collection it drives. */}
              {provider === "WHISH" && serviceType === "RECEIVE" && (
                <div>
                  <label
                    htmlFor="service-whish-fee"
                    className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider"
                  >
                    {t("fees.whishFeeLabel")}
                  </label>
                  <div className="relative">
                    {currency === "USD" && (
                      <span className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold">
                        $
                      </span>
                    )}
                    <DecimalInput
                      id="service-whish-fee"
                      data-testid="service-whish-fee-input"
                      value={parseFloat(whishFee) || 0}
                      onChange={(n) => setWhishFee(n ? String(n) : "")}
                      className={
                        INPUT_CLASS + (currency === "USD" ? " ps-8" : "")
                      }
                      placeholder={currency === "LBP" ? "0" : "0.00"}
                    />
                  </div>
                  <p className="text-xs text-slate-400 mt-1">
                    {t("fees.whishFeeHint")}
                  </p>
                </div>
              )}

              {/* WHISH Fee Input — SEND still has no fee at all (LIRA-023,
                  unchanged by D1). RECEIVE's fee input now lives above, right
                  after the OMT Fee Input block. */}

              {/* Online Brokerage — Flat $3 estimated commission (DISPLAY
                  ESTIMATE ONLY, Phase 2 D1 — see the OMT Fee preview above) */}
              {provider === "OMT" && omtServiceType === "ONLINE_BROKERAGE" && (
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-sm font-semibold text-emerald-400 mb-1">
                        {t("fees.brokerageTitle")}
                      </h4>
                      <p className="text-xs text-slate-400">
                        {t("fees.brokerageText")}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* OMT Wallet Zero-Fee Alert — DISPLAY ESTIMATE ONLY (Phase 2 D1) */}
              {provider === "OMT" && omtServiceType === "OMT_WALLET" && (
                <div className="p-4 rounded-xl bg-blue-500/10 border border-blue-500/30">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-blue-400 flex-shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-sm font-semibold text-blue-400 mb-1">
                        {t("fees.walletTitle")}
                      </h4>
                      <p className="text-xs text-blue-300/80">
                        {t("fees.walletText")}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Sender/Receiver Info — only the mode's own party (A2):
                  SEND collects the sender, RECEIVE collects the receiver. */}
              <div className="grid grid-cols-2 gap-2">
                {serviceType === "SEND" && (
                  <>
                    <div>
                      <label
                        htmlFor="service-sender-name"
                        className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                      >
                        <User size={12} /> {t("form.sender")}{" "}
                        {activeSession &&
                          serviceType === "SEND" &&
                          t("form.sessionTag")}
                      </label>
                      <ClientAutocompleteInput
                        id="service-sender-name"
                        type="text"
                        value={senderName}
                        onChange={(v) => setSenderName(v)}
                        onClientSelect={(c) => {
                          setSenderPhone(c.phone_number || "");
                          pickSender(c);
                        }}
                        className={INPUT_CLASS}
                        placeholder={
                          activeSession && serviceType === "SEND"
                            ? t("form.fromSession")
                            : t("form.senderNamePlaceholder")
                        }
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="service-sender-phone"
                        className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                      >
                        <Phone size={12} /> {t("form.senderPhone")}{" "}
                        {activeSession &&
                          serviceType === "SEND" &&
                          t("form.sessionTag")}
                      </label>
                      <ClientAutocompleteInput
                        id="service-sender-phone"
                        type="tel"
                        value={senderPhone}
                        onChange={(v) => setSenderPhone(v)}
                        onClientSelect={(c) => {
                          setSenderName(c.full_name);
                          pickSender(c);
                        }}
                        searchByPhone
                        className={INPUT_CLASS}
                        placeholder={
                          activeSession && serviceType === "SEND"
                            ? t("form.fromSession")
                            : t("form.senderPhonePlaceholder")
                        }
                      />
                    </div>
                  </>
                )}
                {serviceType === "RECEIVE" && (
                  <>
                    <div>
                      <label
                        htmlFor="service-receiver-name"
                        className="block text-xs font-medium text-emerald-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                      >
                        <User size={12} /> {t("form.receiver")}{" "}
                        {activeSession &&
                          serviceType === "RECEIVE" &&
                          t("form.sessionTag")}
                      </label>
                      <ClientAutocompleteInput
                        id="service-receiver-name"
                        type="text"
                        value={receiverName}
                        onChange={(v) => setReceiverName(v)}
                        onClientSelect={(c) => {
                          setReceiverPhone(c.phone_number || "");
                          setReceiverPick({ id: c.id, name: c.full_name });
                        }}
                        className={INPUT_CLASS}
                        placeholder={
                          activeSession && serviceType === "RECEIVE"
                            ? t("form.fromSession")
                            : t("form.receiverNamePlaceholder")
                        }
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="service-receiver-phone"
                        className="block text-xs font-medium text-emerald-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                      >
                        <Phone size={12} /> {t("form.receiverPhone")}{" "}
                        {activeSession &&
                          serviceType === "RECEIVE" &&
                          t("form.sessionTag")}
                      </label>
                      <ClientAutocompleteInput
                        id="service-receiver-phone"
                        type="tel"
                        value={receiverPhone}
                        onChange={(v) => setReceiverPhone(v)}
                        onClientSelect={(c) => {
                          setReceiverName(c.full_name);
                          setReceiverPick({ id: c.id, name: c.full_name });
                        }}
                        searchByPhone
                        className={INPUT_CLASS}
                        placeholder={
                          activeSession && serviceType === "RECEIVE"
                            ? t("form.fromSession")
                            : t("form.receiverPhonePlaceholder")
                        }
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

              {/* Reference Number */}
              <div>
                <label
                  htmlFor="service-reference"
                  className="block text-xs font-medium text-slate-400 mb-1.5 uppercase tracking-wider flex items-center gap-1"
                >
                  <Hash size={12} /> {t("form.reference")}
                </label>
                <input
                  id="service-reference"
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  className={INPUT_CLASS}
                  placeholder={t("form.optional")}
                />
              </div>

              {/* Payment Method — For-Partner gating. A For-Partner
                  transaction on this page (the shop's own OMT/Whish system)
                  has no payment method to choose in either direction, so
                  the section is replaced by a plain-language notice instead
                  of offering a choice the payload would discard:
                    - RECEIVE (LIRA-114 §4 / PFT-3b): the provider drawer is
                      credited server-side; the shop owes the partner
                      amount − fee.
                    - SEND (LIRA-258, owner decision D1 2026-10-06):
                      obligations only — the shop owes the provider
                      amount + fee, the partner owes the shop amount + fee,
                      and no drawer moves. Core rejects any payment leg and
                      any non-CASH paid-by method on this path, so the
                      former "Paid from" disbursement picker is gone.
                  OMT App / Whish App For-Partner SENDs are a different form
                  (OmtWhishAppTransferForm.tsx) and keep their disbursement
                  legs. */}
              {forPartner && serviceType === "SEND" ? (
                <ForPartnerNotice testId="services-for-partner-send-obligation-notice">
                  <Trans
                    t={t}
                    i18nKey="forPartner.sendNotice"
                    values={{
                      partner: forPartnerDisplayName,
                      amount: formatAmount(sendPayoutTotal, currency),
                      provider: providerDisplayName,
                    }}
                    components={{ b: <span className="font-bold" /> }}
                  />
                </ForPartnerNotice>
              ) : forPartner && serviceType === "RECEIVE" ? (
                <ForPartnerNotice testId="services-for-partner-receive-no-payout-notice">
                  <Trans
                    t={t}
                    i18nKey="forPartner.receiveNotice"
                    values={{ partner: forPartnerDisplayName, provider }}
                    components={{ b: <span className="font-bold" /> }}
                  />
                </ForPartnerNotice>
              ) : (
                <div>
                  <MultiPaymentInput
                    // Remount on toggle so the seeded payment line re-opens in
                    // the newly selected currency (line currency is mount-only).
                    key={`${currency}-${paymentBoxNonce}`}
                    // LIRA-319: the extra on a walk-in SEND. With the
                    // discount on too, the line is the "− Discount | + Extra"
                    // switch.
                    // LIRA-365: a walk-in SEND takes a discount. There is no
                    // margin at creation (the whole fee is owed to the
                    // provider, the commission comes at settlement), so core
                    // books it as a "Discount given" expense — never off the
                    // fee. Off on a RECEIVE payout, in a session and For a
                    // partner. Capped by the shared shortfall cap.
                    adjust={{
                      // LIRA-413 T037 — the fee-view line on a CASH walk-in
                      // RECEIVE (each side still follows the shop switch
                      // inside the box), capped at $5 / 450,000 LBP; the
                      // server re-checks.
                      ...(roundUpApplies
                        ? {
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
                          }
                        : {}),
                      ...(extraApplies
                        ? {
                            extra: {
                              onChange: (e: Money[]) =>
                                setExtraCharge(adjustAmount(e)),
                            },
                          }
                        : {}),
                      ...(discountApplies
                        ? {
                            discount: {
                              onChange: (d: Money[]) =>
                                setDiscount(adjustAmount(d)),
                              max: [
                                {
                                  amount:
                                    currency === "LBP"
                                      ? SHORTFALL_MAX.LBP
                                      : SHORTFALL_MAX.USD,
                                  currency,
                                },
                              ],
                            },
                          }
                        : {}),
                    }}
                    totals={[
                      {
                        // On SEND:
                        // - includingFees=false: customer pays amount + fee on top
                        // - includingFees=true: fee is already inside amount, customer pays just amount
                        // On RECEIVE (float model, owner-confirmed 2026-07-29,
                        // narrowed by D1 2026-09-23 to WHISH only — OMT
                        // RECEIVE's includingFees is always false, see the
                        // "Including Fees Checkbox" gate above) this sheet
                        // books the shop's PAYOUT to the customer — the
                        // fee-on-top leg is a separate customer-paid-IN amount
                        // FinancialServiceRepository books itself, never part
                        // of these payout legs:
                        // - includingFees=false (fee on top): payout is the
                        //   full requested amount — the fee never touches this
                        //   sheet.
                        // - includingFees=true (fee included, WHISH only):
                        //   payout is netted down by the fee, mirroring the
                        //   repository's payoutAmount = max(0, receiveAmount -
                        //   fee) so the legs entered here reconcile against
                        //   exactly what the backend expects to pay out.
                        //   Uses renderWhishFee, NOT renderProviderFee — the
                        //   latter is hardcoded 0 for WHISH (it's the OMT
                        //   tier-lookup fee), so using it here would silently
                        //   pay out the FULL amount on a Whish deducted-fee
                        //   RECEIVE instead of the netted-down figure.
                        amount:
                          serviceType === "SEND"
                            ? sendCustomerTotal
                            : includingFees
                              ? Math.max(
                                  0,
                                  (parseFloat(amount) || 0) - renderWhishFee,
                                )
                              : parseFloat(amount) || 0,
                        // The toggle denominates BOTH the amount and
                        // renderProviderFee (LBP fee table for LBP INTRA), so the
                        // sum is entirely in the entry currency. Hardcoding USD
                        // here made a 420,000 LBP send read "$420,000" in the
                        // payment section and mislabeled split legs.
                        currency,
                      },
                    ]}
                    currency={currency}
                    totalAmountCurrency={currency}
                    onChange={setPaymentLines}
                    // LIRA-387: the shared client rules. SEND is a sale (a
                    // shortfall goes on the sender's account; change not
                    // handed back can too, outside a session). RECEIVE is a
                    // payout: never an automatic debt, and a client is
                    // needed once a payout line goes to the receiver's
                    // account (the server registers a new one from the
                    // name + phone). A For-Partner transaction never reaches
                    // this sheet (LIRA-258).
                    {...mpiClientProps(
                      serviceType === "SEND"
                        ? clientPaymentProps({
                            clientId: senderClientId,
                            name: senderName,
                            phone: senderPhone,
                            flow: "sale",
                            paymentLines,
                            inSession: !!activeSession,
                            changeToAccount: true,
                          })
                        : clientPaymentProps({
                            clientId: receiverClientId,
                            name: receiverName,
                            phone: receiverPhone,
                            flow: "payout",
                            paymentLines,
                            inSession: !!activeSession,
                            changeToAccount: false,
                          }),
                    )}
                    // Only while the pick still holds (a retyped name drops
                    // it, so a remount never re-seeds an account line).
                    {...(serviceType === "SEND" &&
                    senderClientId &&
                    paymentInitialMethod
                      ? { prefill: { method: paymentInitialMethod } }
                      : {})}
                    // Deliberately SEND-only (not a leftover hardcode): this
                    // prop drives MultiPaymentInput's OWN built-in breakdown,
                    // hardcoded inside that shared component as "Send Amount" /
                    // "Provider Fee" / "Subtotal" — labels that are simply
                    // wrong for a RECEIVE payout (nothing is being "sent" by
                    // the shop here). Editing that component's copy is out of
                    // this lane's owned files (packages/ui components, as
                    // opposed to packages/ui/src/api/types.ts). The RECEIVE
                    // fee arithmetic is instead shown with correct, explicit
                    // copy in the "Including Fees Checkbox" block above
                    // (data-testid="service-receive-fee-breakdown"), and the
                    // payout total this sheet reconciles against is already
                    // fee-netted via `totals` above.
                    // Everything on top of the send amount — the provider fee
                    // plus the single-line payment-method fee the total above
                    // now carries — so the box's "Send Amount" (total − this)
                    // still reads the amount sent.
                    fees={{
                      ...(multiPmFeeApplies
                        ? {
                            pm: {
                              rate: PM_FEE_DEFAULT_RATE,
                              onChange: setMultiPmFees,
                            },
                          }
                        : {}),
                      provider:
                        serviceType === "SEND" && !includingFees
                          ? renderProviderFee + singlePmFee
                          : 0,
                    }}
                    paymentMethods={
                      serviceType === "RECEIVE"
                        ? allPaymentMethods.filter(
                            (pm) =>
                              pm.code === "CASH" ||
                              pm.code === "CUSTOMER_ACCOUNT" ||
                              pm.code === "OMT" ||
                              pm.code === "WHISH" ||
                              pm.code === "BINANCE",
                          )
                        : allPaymentMethods
                    }
                    label={
                      serviceType === "RECEIVE"
                        ? t("form.cashout")
                        : t("form.payment")
                    }
                    currencies={[
                      { code: "USD", symbol: "$" },
                      { code: "LBP", symbol: "LBP" },
                    ]}
                    rate={{ value: exchangeRate, onChange: setEffectiveRate }}
                    // RECEIVE is a payout (owner decisions 2026-10-07): no
                    // change (OUT) legs ever; a small shortfall is kept as
                    // profit instead (see `keptChangeApplies`).
                    {...(serviceType === "RECEIVE"
                      ? { payer: "payout" as const }
                      : {})}
                    {...(serviceType !== "RECEIVE" || keptChangeApplies
                      ? {
                          change: {
                            ...(serviceType !== "RECEIVE"
                              ? { onReturn: setReturnLegs }
                              : {}),
                            ...(keptChangeApplies
                              ? {
                                  onKept: (
                                    k: { usd: number; lbp: number } | null,
                                  ) =>
                                    setKeptChange(
                                      k
                                        ? {
                                            usd: k.usd,
                                            lbp: k.lbp,
                                            payout: serviceType === "RECEIVE",
                                          }
                                        : null,
                                    ),
                                }
                              : {}),
                          },
                        }
                      : {})}
                    // LIRA-334: a small overpay on the payout is a round-up
                    // (booked as change rounding) — CASH walk-in RECEIVE only.
                    // LIRA-336: change the customer adds (payout currency),
                    // keyed to the section that reported it.
                    {...(roundUpApplies || addedChangeApplies
                      ? {
                          payout: {
                            ...(roundUpApplies
                              ? {
                                  onRoundUp: (
                                    r: { usd: number; lbp: number } | null,
                                  ) =>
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
                              : {}),
                            ...(addedChangeApplies
                              ? {
                                  onAddedChange: (
                                    a: { usd: number; lbp: number } | null,
                                  ) =>
                                    setAddedChange(
                                      a
                                        ? {
                                            usd: a.usd,
                                            lbp: a.lbp,
                                            section: showFeeCounterFlow
                                              ? "fee"
                                              : "optional",
                                          }
                                        : null,
                                    ),
                                }
                              : {}),
                          },
                        }
                      : {})}
                    // BIDIRECTIONAL_PAYMENT_LEGS_PLAN.md §4 Phase C: a WHISH
                    // system RECEIVE with a fee-on-top collects the customer's
                    // fee payment via this counter-flow section, independent of
                    // the payout lines above (D1, 2026-09-23: OMT RECEIVE no
                    // longer reaches this at all — showFeeCounterFlow is now
                    // WHISH-only). GIFT_CARD is excluded — its fee leg would
                    // hard-reject server-side (FinancialServiceRepository only
                    // accepts CUSTOMER_ACCOUNT or a drawer-affecting method;
                    // GIFT_CARD is neither, and this section has no voucher
                    // picker to back it anyway).
                    counterFlow={
                      showFeeCounterFlow
                        ? {
                            label: t("form.customerPaysFee", { provider }),
                            totalAmount: renderWhishFee,
                            currency,
                            onChange: setFeePaymentLines,
                            onStateChange: setFeeSectionState,
                            paymentMethods: allPaymentMethods.filter(
                              (pm) => pm.code !== "GIFT_CARD",
                            ),
                            requiresClient: true,
                            hasClient: hasResolvableClient({
                              clientId: receiverClientId,
                              name: receiverName,
                              phone: receiverPhone,
                            }),
                            // LIRA-336: money above the fee is change the
                            // customer adds (all lines go as feePayments).
                            ...(feeSectionTakesAddedChange
                              ? { allowAddedChange: true }
                              : {}),
                          }
                        : showAddedChangeSection
                          ? {
                              // LIRA-336: hidden behind "+ Customer gives
                              // change"; the box titles it itself.
                              label: "",
                              optional: true,
                              allowAddedChange: true,
                              totalAmount: 0,
                              currency,
                              onChange: setAddedChangeLines,
                              onStateChange: setAddedChangeSectionState,
                              // Money that really comes in: never the
                              // account (FR-009) nor a voucher.
                              paymentMethods: allPaymentMethods.filter(
                                (pm) =>
                                  pm.code !== "GIFT_CARD" &&
                                  pm.code !== "CUSTOMER_ACCOUNT",
                              ),
                            }
                          : undefined
                    }
                  />
                </div>
              )}

              {/* PM Fee Amount Input — shown for SEND with non-cash single
                  payment. Gated off `forPartner` (LIRA-142): a For-Partner
                  SEND has no payment legs at all (LIRA-258), and the submit
                  payload forces `paymentMethodFee: 0` for it (the
                  For-Partner legs block in handleSubmit) — the input's prior unconditional
                  render let an operator type a value that was then
                  silently discarded on submit, the same
                  offered-but-discarded shape LIRA-114 §4 fixed elsewhere.
                  Presentation only: the zeroing itself is unchanged. */}
              {pmFeeApplies && !forPartner && (
                <div className="rounded-lg bg-violet-900/20 border border-violet-500/30 p-3 space-y-2">
                  <label
                    htmlFor="service-pm-fee"
                    className="block text-xs font-medium text-violet-300 uppercase tracking-wider"
                  >
                    {t("fees.pmFeeLabel")}
                  </label>
                  <div className="relative">
                    <span className="absolute start-3 top-1/2 -translate-y-1/2 text-violet-400 font-bold">
                      $
                    </span>
                    <DecimalInput
                      id="service-pm-fee"
                      value={parseFloat(pmFeeAmount) || 0}
                      onChange={(n) => setPmFeeAmount(n ? String(n) : "")}
                      className={
                        INPUT_CLASS +
                        " ps-8 border-violet-500/40 focus:border-violet-400"
                      }
                      placeholder="0.00"
                    />
                  </div>
                  {amount && parseFloat(amount) > 0 && (
                    <p className="text-xs text-violet-300">
                      {t("fees.pmFeeAuto", {
                        amount: parseFloat(amount).toFixed(2),
                      })}{" "}
                      <span className="font-medium">{t("fees.pmFeeEdit")}</span>{" "}
                      {t("fees.pmFeeStays", { method: paidByMethod })}
                    </p>
                  )}
                </div>
              )}

              {/* BINANCE-specific fields */}
              {provider === "OMT" && omtServiceType === "ONLINE_BROKERAGE" && (
                <div className="p-4 rounded-xl bg-purple-500/10 border border-purple-500/30">
                  <label className="flex items-center gap-2 text-purple-300 cursor-pointer mb-3">
                    <input
                      type="checkbox"
                      data-testid="service-binance-charge-toggle"
                      checked={payFee}
                      onChange={(e) => setPayFee(e.target.checked)}
                      className="w-4 h-4 rounded border-purple-700 bg-slate-950 text-purple-600 focus:ring-purple-500"
                    />
                    <span className="text-sm font-medium">
                      {t("fees.binanceCharge")}
                    </span>
                  </label>
                  {payFee && (
                    <>
                      <div className="mb-3">
                        <label
                          htmlFor="binance-supplier"
                          className="block text-xs text-purple-300 mb-1.5 uppercase tracking-wider"
                        >
                          {t("fees.binanceSupplier")}
                        </label>
                        <input
                          id="binance-supplier"
                          type="text"
                          value={binanceSupplier}
                          onChange={(e) => setBinanceSupplier(e.target.value)}
                          className="w-full bg-slate-900 border border-purple-500/30 rounded-lg px-3 py-2 text-white"
                          placeholder={t("fees.binanceSupplierPlaceholder")}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="binance-fee"
                          className="block text-xs text-purple-300 mb-1.5 uppercase tracking-wider"
                        >
                          {t("fees.binanceFee")}
                        </label>
                        <div className="relative">
                          <span className="absolute start-3 top-1/2 -translate-y-1/2 text-purple-300 font-bold">
                            $
                          </span>
                          <DecimalInput
                            id="binance-fee"
                            value={parseFloat(omtFee) || 0}
                            onChange={(n) => setOmtFee(n ? String(n) : "")}
                            className="w-full bg-slate-900 border border-purple-500/30 rounded-lg ps-8 pe-4 py-2 text-purple-300 font-mono focus:outline-none focus:border-purple-500"
                            placeholder="0.00"
                          />
                        </div>
                        <p className="text-xs text-purple-300/70 mt-1">
                          {t("fees.binanceHint")}
                        </p>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Footer: Submit */}
            <div className="p-3 border-t border-slate-700/40 bg-slate-900/20 mt-auto">
              <PaymentNoteField
                className="mb-2"
                value={note}
                onChange={setNote}
              />
              <TransactionTimeOverride
                value={transactionTime}
                onChange={setTransactionTime}
              />
              <button
                data-testid="services-submit"
                onClick={handleSubmit}
                disabled={
                  isSubmitting ||
                  feeSectionBlocksSubmit ||
                  addedChangeSectionBlocksSubmit
                }
                className={`w-full py-3.5 rounded-xl font-bold text-base shadow-lg active:scale-[0.98] transition-all flex items-center justify-center gap-2 ${
                  isSubmitting ||
                  feeSectionBlocksSubmit ||
                  addedChangeSectionBlocksSubmit
                    ? "bg-slate-700 text-slate-300 cursor-not-allowed"
                    : PROVIDER_BRANDS[provider].button
                }`}
              >
                {isSubmitting ? (
                  <>
                    <RefreshCw size={16} className="animate-spin" />{" "}
                    {t("form.processing")}
                  </>
                ) : (
                  <>
                    {(() => {
                      const Icon = SERVICE_TYPE_ICONS[serviceType];
                      return <Icon size={18} />;
                    })()}
                    {t(`form.record${serviceType}`)}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* History Modal — full-screen overlay, checkout-modal style */}
      {showHistory && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 animate-in fade-in duration-200"
          onClick={() => setShowHistory(false)}
        >
          <div
            className="relative w-full max-w-5xl max-h-[85vh] bg-slate-900 rounded-2xl border border-slate-700 shadow-2xl flex flex-col animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-700/60">
              <h2 className="text-base font-semibold text-white flex items-center gap-2">
                <History className="text-slate-400" size={18} />
                {t("history.title")}
                <span className="text-xs text-slate-500 font-normal ms-1">
                  {t("history.records", { n: historyShown.length })}
                </span>
              </h2>
              <div className="flex items-center gap-2">
                <UsdLbpTotalChips
                  usd={historyTotals.usd}
                  lbp={historyTotals.lbp}
                />
                <DateRangeFilter
                  from={historyFrom}
                  to={historyTo}
                  onFromChange={setHistoryFrom}
                  onToChange={setHistoryTo}
                />
                <button
                  onClick={() => {
                    loadData();
                    void loadFullHistory();
                  }}
                  className="p-1.5 rounded-lg hover:bg-slate-700 text-slate-400 hover:text-white transition-colors"
                  title={tc("actions.refresh")}
                >
                  <RefreshCw size={14} />
                </button>
                <button
                  onClick={() => setShowHistory(false)}
                  className="p-1.5 rounded-lg hover:bg-slate-700 text-slate-400 hover:text-white transition-colors"
                  title={tc("actions.close")}
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Table */}
            <div className="flex-1 min-h-0 overflow-auto p-4">
              <DataTable<Transaction>
                columns={[
                  {
                    header: t("history.provider"),
                    className: "px-6 py-3",
                    sortKey: "provider",
                  },
                  {
                    header: t("history.type"),
                    className: "px-6 py-3",
                    sortKey: "service_type",
                  },
                  {
                    header: t("history.amount"),
                    className: "px-6 py-3",
                    sortKey: "amount",
                  },
                  {
                    header: t("history.fee"),
                    className: "px-6 py-3",
                    sortKey: "omt_fee",
                  },
                  {
                    header: t("history.profit"),
                    className: "px-6 py-3",
                    sortKey: "commission",
                  },
                  {
                    header: t("history.status"),
                    className: "px-6 py-3",
                    sortKey: "is_settled",
                  },
                  {
                    header: t("history.client"),
                    className: "px-6 py-3",
                    sortKey: "client_name",
                  },
                  {
                    header: t("history.time"),
                    className: "px-6 py-3",
                    sortKey: "created_at",
                  },
                  {
                    header: "",
                    className: "px-3 py-3 w-10",
                  },
                ]}
                data={historyShown}
                getSortValue={historySortValue}
                exportExcel
                exportPdf
                exportFilename="services-history"
                className="w-full"
                theadClassName="bg-slate-900/50 text-start text-xs font-medium text-slate-400 uppercase tracking-wider sticky top-0"
                tbodyClassName="divide-y divide-slate-700/50"
                emptyMessage={t("history.empty")}
                renderRow={(tx) => {
                  const Icon = SERVICE_TYPE_ICONS[tx.service_type];
                  const omtLabel =
                    tx.omt_service_type &&
                    (OMT_SERVICE_TYPES as readonly string[]).includes(
                      tx.omt_service_type,
                    )
                      ? t(`omtService.${tx.omt_service_type}`)
                      : null;
                  // LIRA-131: this inline history table had NO refund
                  // display at all — `is_refunded` is now projected by
                  // FinancialServiceRepository.getColumns(), so build the
                  // same badge + row-dim + neutralised-profit pattern every
                  // other module's history already uses (recharge/exchange/
                  // expenses/debts/custom-services).
                  const isRefunded = Boolean(tx.is_refunded);
                  // LIRA-185 lead 1: an AT_SETTLEMENT commission is only a
                  // guess until the supplier settles (booked as 0 until
                  // then) — say so instead of presenting it as profit.
                  // LIRA-384: once settled, the row's settled share instead.
                  const commissionCell = historyCommission(tx);
                  const isCommissionEstimate =
                    commissionCell.kind === "estimate";
                  return (
                    <tr
                      key={tx.id}
                      className={`hover:bg-slate-700/20 transition-colors${isRefunded ? " opacity-50" : ""}`}
                    >
                      <td className="px-6 py-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${PROVIDER_BADGE_COLORS[tx.provider]}`}
                        >
                          <ProviderLogo
                            brand={tx.provider}
                            variant="icon"
                            size={18}
                          />
                          {tx.provider}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-2">
                          <Icon size={14} className="text-slate-400 shrink-0" />
                          <span
                            className={`text-sm font-mono font-semibold ${tx.service_type === "SEND" ? "text-red-400" : "text-emerald-400"}`}
                          >
                            {tx.service_type === "SEND"
                              ? t("history.send")
                              : t("history.receive")}
                          </span>
                          {isRefunded && (
                            <span className="ms-1 inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
                              {t("history.refunded")}
                            </span>
                          )}
                        </div>
                        {omtLabel && (
                          <div className="text-xs text-slate-500 mt-0.5">
                            {omtLabel}
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-4 text-sm font-medium text-white">
                        {formatAmount(tx.amount, tx.currency)}
                      </td>
                      <td className="px-6 py-4 text-sm font-mono text-amber-400">
                        {(() => {
                          const fee =
                            tx.provider === "WHISH" ? tx.whish_fee : tx.omt_fee;
                          return fee != null && fee > 0 ? (
                            formatAmount(fee, tx.currency)
                          ) : (
                            <span className="text-slate-600">—</span>
                          );
                        })()}
                      </td>
                      <td
                        className={`px-6 py-4 text-sm font-bold font-mono ${
                          isRefunded
                            ? "text-slate-500 line-through"
                            : "text-emerald-400"
                        }`}
                        title={
                          isRefunded
                            ? t("history.refundedTitle")
                            : isCommissionEstimate
                              ? t("history.estimateTitle")
                              : undefined
                        }
                      >
                        {formatHistoryCommission(commissionCell, tx.currency)}
                        {isCommissionEstimate && (
                          <span className="ms-1 text-xs font-medium text-amber-400">
                            {t("history.est")}
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-sm">
                        {tx.service_type === "RECEIVE" && tx.commission > 0 ? (
                          tx.is_settled ? (
                            <span className="text-xs font-medium text-emerald-400">
                              {t("history.settled")}
                            </span>
                          ) : (
                            <span className="text-xs font-medium text-amber-400">
                              {t("history.profitPending")}
                            </span>
                          )
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-sm text-slate-300">
                        {editingId === tx.id ? (
                          <div className="space-y-1">
                            <input
                              type="text"
                              value={editForm.client_name}
                              onChange={(e) =>
                                setEditForm((f) => ({
                                  ...f,
                                  client_name: e.target.value,
                                }))
                              }
                              className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-sm text-white focus:outline-none focus:border-orange-500"
                              placeholder={t("history.clientName")}
                            />
                            <input
                              type="text"
                              value={editForm.phone_number}
                              onChange={(e) =>
                                setEditForm((f) => ({
                                  ...f,
                                  phone_number: e.target.value,
                                }))
                              }
                              className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-orange-500"
                              placeholder={t("history.phone")}
                            />
                          </div>
                        ) : (
                          <>
                            {tx.client_name || "-"}
                            {tx.phone_number && (
                              <div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                                <Phone size={10} />
                                {tx.phone_number}
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="px-6 py-4 text-sm text-slate-400">
                        {formatTime(parseDbDate(tx.created_at), {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                        <div className="text-xs text-slate-500">
                          {formatDate(parseDbDate(tx.created_at), {
                            year: "numeric",
                            month: "numeric",
                            day: "numeric",
                          })}
                        </div>
                      </td>
                      <td className="px-3 py-4">
                        {editingId === tx.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => saveEditTx(tx.id)}
                              disabled={editSaving}
                              className="p-1.5 rounded bg-emerald-600/20 hover:bg-emerald-600/40 text-emerald-400 transition-colors disabled:opacity-50"
                              title={tc("actions.save")}
                            >
                              <Check size={13} />
                            </button>
                            <button
                              onClick={() => setEditingId(null)}
                              disabled={editSaving}
                              className="p-1.5 rounded bg-slate-700 hover:bg-slate-600 text-slate-400 transition-colors"
                              title={tc("actions.cancel")}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => startEditTx(tx)}
                            className="p-1.5 rounded hover:bg-slate-700 text-slate-500 hover:text-slate-300 transition-colors"
                            title={t("history.editMetadata")}
                          >
                            <Pencil size={13} />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
