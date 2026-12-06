/**
 * Loto Module - Ticket Sales Page
 */

import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "@liratek/ui/i18n/format";
import { Ltr } from "@liratek/ui/components/ui/Ltr";
import { usePaymentMethods } from "@/hooks/usePaymentMethods";
import { localDay } from "@/shared/utils/localDay";
import { addDaysToDateString, type LotoSellPayload } from "@liratek/core";
import { appEvents, useApi, PageHeader, DecimalInput } from "@liratek/ui";
import { useIdempotencyKeyWithReset } from "@/shared/hooks/useIdempotencyKey";
import {
  MultiPaymentInput,
  PaymentNoteField,
  type Money,
  type PaymentLine,
} from "@liratek/ui";
import { adjustAmount } from "@liratek/ui/payment/adjust";
import { useSellRate } from "@/hooks/useSellRate";
import { useSession } from "@/features/sessions/context/SessionContext";
import {
  Plus,
  History,
  ClipboardCheck,
  Trophy,
  Phone,
  Receipt,
} from "lucide-react";
import { StatsCards } from "../../components/StatsCards";
import { CheckpointHistory } from "../../components/CheckpointHistory";
import { TicketHistoryModal } from "../../components/TicketHistoryModal";
import { CheckpointScheduler } from "../../components/CheckpointScheduler";
import { TransactionTimeOverride } from "@/shared/components/TransactionTimeOverride";
import { ClientAutocompleteInput } from "@/shared/components/ClientAutocompleteInput";
import { ensureRechargeClient } from "@/features/recharge/utils/ensureClient";
import { useAutoPrintReceipt } from "@/shared/hooks/useAutoPrintReceipt";
import { getApiErrorMessage } from "@/shared/utils/apiErrorMessage";
import { fetchClientVouchers } from "@/shared/utils/clientVouchers";
import {
  ForPartnerToggle,
  ForPartnerNotice,
} from "@/features/partners/components/ForPartnerToggle";
import { useForPartnerOffInSession } from "@/features/partners/hooks/useForPartnerOffInSession";

interface LotoSettings {
  commission_rate: string;
  monthly_fee_amount: string;
  auto_record_monthly_fee: string;
}

interface TodayStats {
  ticketsSold: number;
  totalSales: number;
  totalCommission: number;
  totalKeptChangeUsd: number;
  totalKeptChangeLbp: number;
  totalPrizes: number;
}

export function LotoPage() {
  const api = useApi();
  // LIRA-401 — one key per always-visible form; the same key rides every
  // retry/double tap until a submit succeeds, then a fresh key.
  const sellKey = useIdempotencyKeyWithReset(true);
  const prizeKey = useIdempotencyKeyWithReset(true);
  const checkpointKey = useIdempotencyKeyWithReset(true);
  const { t } = useTranslation("loto");
  const { activeSession, addToCart: addToSessionCart } = useSession();
  // LIRA-069 W1.d — auto-print on a successful STANDALONE ticket sale
  // (skipped when a session is active; the session gets its own Print
  // button at checkout, W1.b). Never fires for a "for partner" ticket — no
  // cash is collected from a walk-in customer, so there's no one to hand a
  // receipt to.
  const autoPrintReceipt = useAutoPrintReceipt();
  // Tab state: "sell" or "cashPrize"
  const [activeTab, setActiveTab] = useState<"sell" | "cashPrize">("sell");

  // Sell ticket form state
  const [saleAmount, setSaleAmount] = useState<string>("");
  const [paymentLines, setPaymentLines] = useState<PaymentLine[]>([]);
  const [returnLegs, setReturnLegs] = useState<PaymentLine[]>([]);
  // T3 keep-change: kept (not returned) change → profit stamp on the ticket.
  const [keptChange, setKeptChange] = useState<{
    usd: number;
    lbp: number;
  } | null>(null);
  // LIRA-310: the payment input's Discount (and its Waive), in LBP — booked
  // and sent as `discount_lbp`; lowers the shop's commission profit only.
  const [discount, setDiscount] = useState(0);
  // LIRA-319: the payment input's "+ Extra" (its other side), in LBP — the
  // ticket's currency. Sent as `extra_lbp`; raises what the customer pays,
  // never the commission or what LOTO is owed. Not offered in a session
  // basket (the basket checkout owns it) or on a partner ticket.
  const [extra, setExtra] = useState(0);
  const [clientId, setClientId] = useState<number | null>(null);
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [paymentInputKey, setPaymentInputKey] = useState(0);
  const [initialPaymentMethod, setInitialPaymentMethod] =
    useState<string>("CASH");
  // PFT-R "For Partner": this ticket is sold on a partner's behalf — no
  // walk-in customer, no counter cash. The partner owes the full sale_amount,
  // settled later on the Partners page (loto:sell already enforces this
  // server-side: any counter-payment leg in partner mode is rejected).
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

  // Cash prize form state
  const [cashPrizeTicketNumber, setCashPrizeTicketNumber] = useState("");
  const [cashPrizeAmount, setCashPrizeAmount] = useState<string>("");
  const [isSubmittingCashPrize, setIsSubmittingCashPrize] = useState(false);

  const [settings, setSettings] = useState<LotoSettings | null>(null);
  const [stats, setStats] = useState<TodayStats>({
    ticketsSold: 0,
    totalSales: 0,
    totalCommission: 0,
    totalKeptChangeUsd: 0,
    totalKeptChangeLbp: 0,
    totalPrizes: 0,
  });
  // Payments use the BUY rate (owner decision 2026-07-06): every
  // MultiPaymentInput converts LBP↔USD at buyRate.
  const { buyRate: exchangeRate } = useSellRate();
  // Owner decision 2026-10-07: the rate the cashier actually used — the
  // payment input's header rate, hand-edited or not (MultiPaymentInput
  // reports it via onExchangeRateChange, also on mount). Sent as
  // tender_exchange_rate, so the server reconciles at it and stamps it.
  const [tenderRate, setTenderRate] = useState<number | undefined>();
  const usedRate = tenderRate ?? exchangeRate;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [transactionTime, setTransactionTime] = useState<string | undefined>();
  // LIRA-366: the optional note typed under the payment box.
  const [typedNote, setTypedNote] = useState("");
  const { methods } = usePaymentMethods();

  // Modal states
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  // LIRA-100 — ticket-level History/reprint UI (checkpoint history above is
  // aggregate-only: total_tickets, settlement_id, no per-ticket reprint).
  const [showTicketHistoryModal, setShowTicketHistoryModal] = useState(false);
  const [isCreatingCheckpoint, setIsCreatingCheckpoint] = useState(false);

  const commissionRate = settings
    ? parseFloat(settings.commission_rate)
    : 0.0445;
  // LIRA-310: the most a discount (or a Waive) may take off a ticket — the
  // shop's own commission on it; the server enforces the same cap.
  const ticketCommission = saleAmount
    ? (parseFloat(saleAmount) || 0) * commissionRate
    : 0;
  const discountLbp = Math.round(discount);
  const extraLbp = Math.round(extra);

  useEffect(() => {
    loadSettings();
    loadTodayStats();
  }, []);

  async function loadSettings() {
    try {
      const lotoApi = (api as any)?.loto;
      if (!lotoApi) {
        return;
      }

      const result = await lotoApi.settings.get();
      if (result.success && result.settings) {
        setSettings(result.settings as unknown as LotoSettings);
      }
    } catch {
      // silent
    }
  }

  async function loadTodayStats() {
    try {
      const lotoApi = (api as any)?.loto;
      if (!lotoApi) {
        return;
      }

      const today = localDay();
      const result = await lotoApi.report(today, today);
      if (result.success && result.reportData) {
        setStats({
          ticketsSold: result.reportData.total_tickets,
          totalSales: result.reportData.total_sales,
          totalCommission: result.reportData.total_commission,
          // LIRA-185 — `?? 0` keeps the card rendering against an older
          // backend that does not send kept change yet.
          totalKeptChangeUsd: result.reportData.total_kept_change_usd ?? 0,
          totalKeptChangeLbp: result.reportData.total_kept_change_lbp ?? 0,
          totalPrizes: result.reportData.total_cash_prizes,
        });
      }
    } catch {
      // silent
    }
  }

  async function handleCreateCheckpoint() {
    setIsCreatingCheckpoint(true);
    try {
      const lotoApi = (api as any)?.loto;
      if (!lotoApi) {
        alert(t("msg.apiUnavailable"));
        return;
      }

      // Get the last checkpoint to determine period_start
      const lastResult = await lotoApi.checkpoint.getLast();
      let periodStart = "1970-01-01";
      if (lastResult.success && lastResult.checkpoint) {
        // Start from the day AFTER the last checkpoint's period_end.
        // Pure UTC calendar-date arithmetic (rule 14/29) — a `new
        // Date(...)`/`setDate` round-trip mixes UTC parsing with local
        // stepping and drops/repeats a day at negative UTC offsets and
        // across DST transitions (same defect class fixed in core's
        // 3a3c96bd for LotoService/ReportingService).
        periodStart = addDaysToDateString(lastResult.checkpoint.period_end, 1);
      }

      const today = localDay();

      // Check if there are any uncheckpointed sales or cash prizes
      const ticketsResult = await lotoApi.getUncheckpointed();
      const tickets = ticketsResult.tickets || [];
      const cashPrizeResult = await lotoApi.cashPrize.getTotalUnreimbursed();
      const hasCashPrizes =
        cashPrizeResult.success && cashPrizeResult.total > 0;

      if (tickets.length === 0 && !hasCashPrizes) {
        alert(t("msg.nothingToCheckpoint"));
        return;
      }

      const result = await lotoApi.checkpoint.create(
        {
          checkpoint_date: today,
          period_start: periodStart,
          period_end: today,
          // i18n-exempt: stored text sent to server (checkpoint note)
          note: `Manual checkpoint for ${new Date().toLocaleDateString()}`,
        },
        { idempotencyKey: checkpointKey.key },
      );

      if (result.success) {
        checkpointKey.reset();
        appEvents.emit(
          "notification:show",
          t("msg.checkpointCreated"),
          "success",
        );
        loadTodayStats();
      } else {
        alert(t("msg.checkpointFailed", { error: result.error }));
      }
    } catch (error) {
      // LIRA-247: `error instanceof Error` is false for a thrown ApiError
      // (a plain `{status,message,details}` object, e.g. a web 403 role
      // refusal), so it used to fall back to "Unknown error" and hide the
      // real reason.
      alert(
        t("msg.checkpointError", {
          error: getApiErrorMessage(error, t("msg.unknownError")),
        }),
      );
    } finally {
      setIsCreatingCheckpoint(false);
    }
  }

  async function handleSubmit() {
    if (!saleAmount || parseFloat(saleAmount) <= 0) {
      alert(t("msg.invalidSale"));
      return;
    }

    const lotoApi = (api as any)?.loto;
    if (!lotoApi) {
      alert(t("msg.apiUnavailable"));
      return;
    }

    // PFT-R "For Partner": block + notify if no partner is selected — the
    // backend requires partnerId whenever partnerMode is "FOR".
    if (forPartner && !selectedPartnerId) {
      alert(t("msg.selectPartner"));
      return;
    }

    // Resolve client (creates one on-the-fly if name+phone entered without existing clientId)
    const clientResult = await ensureRechargeClient({
      clientId,
      // Same condition as the session-basket branch below: a partner ticket
      // submits directly, outside the basket.
      inSession: !!activeSession && !forPartner,
      name: clientName,
      phone: clientPhone,
      // A partner ticket sends no payment legs at all (see `payments` below),
      // so evaluate the CUSTOMER_ACCOUNT requirement against what's actually
      // submitted — not against stale lines left over from before the toggle.
      // Change put on the account is an OUT CUSTOMER_ACCOUNT leg, so it
      // needs a real client just as much as an on-account charge does.
      paymentLines: forPartner ? [] : [...paymentLines, ...returnLegs],
    });
    if (!clientResult.ok) {
      alert(clientResult.error);
      return;
    }

    const resolvedClientId = clientResult.id;
    // LIRA-329: the typed name and phone travel even when no client record
    // was made (a name with no phone never creates one), so the ticket's
    // transaction carries who it was sold to.
    const typedClientName = clientName.trim() || undefined;
    const typedClientPhone = clientPhone.trim() || undefined;

    // Typed from the core schema's input (rule 21) so a key the handler
    // would strip fails typecheck here. (`commission_amount` used to ride
    // along but was never in the schema — Zod stripped it on both
    // transports and the service derives it from sale_amount × rate.)
    const ticketData: LotoSellPayload = {
      sale_amount: parseFloat(saleAmount),
      commission_rate: commissionRate,
      sale_date: localDay(),
      // PFT-R: omit entirely in partner mode — the backend rejects the
      // ticket if payment_method resolves to ANY drawer-affecting value
      // (including an unrecognized code, which defaults drawer-affecting),
      // so this key must not be present at all, not just falsy.
      ...(forPartner
        ? {}
        : {
            payment_method:
              paymentLines.length > 1
                ? "SPLIT"
                : paymentLines[0]?.method || "CASH",
          }),
      currency: "LBP",
      // What the customer ACTUALLY handed over, per currency — the backend
      // books these legs into the drawers (a 500,000 LBP ticket paid with $5
      // must credit General +$5, not +500,000 LBP).
      // PFT-R: a for-partner ticket collects NO counter cash at all — the
      // backend rejects any leg here when partnerMode is "FOR".
      payments: forPartner
        ? []
        : [
            ...paymentLines.map((l) => ({
              method: l.method,
              currencyCode: l.currencyCode,
              amount: l.amount,
              ...(l.direction ? { direction: l.direction } : {}),
              // GIFT_CARD: the voucher the repository redeems (LIRA-258
              // G14). Without it the leg is refused ("needs its gift card
              // code").
              ...(l.voucherCode ? { voucherCode: l.voucherCode } : {}),
            })),
            // Change handed back to the customer — booked negative by the repo.
            ...returnLegs.map((l) => ({
              method: l.method,
              currencyCode: l.currencyCode,
              amount: l.amount,
              direction: "OUT" as const,
            })),
          ],
      // LIRA-258 G14: the rate MultiPaymentInput converted cross-currency
      // tender at (the BUY rate, or the one the cashier typed) — the repository reconciles the legs
      // against the ticket at this rate instead of the sell rate. Omitted
      // in partner mode (no legs) and if the rate is somehow not positive
      // (the schema would refuse the whole sale).
      ...(!forPartner && usedRate > 0
        ? { tender_exchange_rate: usedRate }
        : {}),
      transaction_time: transactionTime,
      // T3 keep-change: kept amounts join the ticket's profit stamp. Never
      // applicable in partner mode (no counter cash to keep).
      ...(keptChange &&
      !forPartner &&
      (keptChange.usd > 0 || keptChange.lbp > 0)
        ? {
            kept_change_usd: keptChange.usd,
            kept_change_lbp: keptChange.lbp,
          }
        : {}),
      // LIRA-310: the discount, whole LBP. Never on a partner ticket (no
      // counter payment) or a session-cart line (the basket's Waive owns it).
      ...(!forPartner && !activeSession && discountLbp > 0
        ? { discount_lbp: discountLbp }
        : {}),
      // LIRA-319: the extra, whole LBP. Same exclusions as the discount —
      // the server refuses it on a partner or session-basket ticket.
      ...(!forPartner && !activeSession && extraLbp > 0
        ? { extra_lbp: extraLbp }
        : {}),
      clientId: resolvedClientId,
      clientName: typedClientName,
      ...(typedClientPhone ? { clientPhone: typedClientPhone } : {}),
      // LIRA-366: the cashier's own note (also kept on a basket line).
      ...(typedNote.trim() ? { typedNote } : {}),
      // PFT-R: routes the FULL sale amount to the selected partner's ledger
      // (FOR_LOTO DEBIT) instead of a client's debt_ledger.
      ...(forPartner && selectedPartnerId
        ? { partnerId: selectedPartnerId, partnerMode: "FOR" as const }
        : {}),
    };

    // If session is active, add to cart instead of submitting — EXCEPT a
    // partner ticket, which never joins a walk-in customer's basket: the
    // session-basket replay forces deferPayment:true on every cart item
    // (SessionCheckoutService), which would silently skip the partner_ledger
    // write (isForPartner requires !deferPayment). A partner ticket always
    // submits directly below so the partner is charged immediately.
    if (activeSession && !forPartner) {
      addToSessionCart({
        module: "loto_ticket",
        // i18n-exempt: stored text sent to server (session basket item label)
        label: `Loto Ticket - ${formatNumber(parseFloat(saleAmount))} LBP`,
        amount: parseFloat(saleAmount),
        currency: "LBP",
        ipcChannel: "loto:sell",
        formData: ticketData,
      });

      setSaleAmount("");
      setPaymentLines([]);
      setReturnLegs([]);
      setKeptChange(null);
      setDiscount(0);
      setExtra(0);
      setClientId(null);
      setClientName("");
      setClientPhone("");
      setInitialPaymentMethod("CASH");
      setPaymentInputKey((k) => k + 1);
      setForPartner(false);
      setSelectedPartnerId(null);
      setTypedNote("");
      return;
    }

    setIsSubmitting(true);

    try {
      const result = await lotoApi.sell(ticketData, {
        idempotencyKey: sellKey.key,
      });

      if (result.success) {
        sellKey.reset();
        appEvents.emit("notification:show", t("msg.ticketSold"), "success");
        if (!forPartner) {
          void autoPrintReceipt({
            type: "LOTO",
            sourceTable: "loto_tickets",
            sourceId: result.ticket?.id,
            hasActiveSession: !!activeSession,
          });
        }
        setSaleAmount("");
        setPaymentLines([]);
        setReturnLegs([]);
        setDiscount(0);
        setExtra(0);
        setClientId(null);
        setClientName("");
        setClientPhone("");
        setInitialPaymentMethod("CASH");
        setPaymentInputKey((k) => k + 1);
        setTransactionTime(undefined);
        setTypedNote("");
        setForPartner(false);
        setSelectedPartnerId(null);
        loadTodayStats();
      } else {
        alert(t("msg.sellFailed", { error: result.error }));
      }
    } catch (error) {
      // LIRA-247: the bare `catch {}` used to discard the thrown ApiError
      // entirely (e.g. a web 403 role refusal), always showing this generic
      // string regardless of the real reason.
      alert(getApiErrorMessage(error, t("msg.sellFailedGeneric")));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleCashPrizeSubmit() {
    if (!cashPrizeAmount || parseFloat(cashPrizeAmount) <= 0) {
      alert(t("msg.invalidPrize"));
      return;
    }

    const lotoApi = (api as any)?.loto;
    if (!lotoApi) {
      alert(t("msg.apiUnavailable"));
      return;
    }

    const prizeData = {
      prize_amount: parseFloat(cashPrizeAmount),
      prize_date: localDay(),
      ticket_number: cashPrizeTicketNumber.trim() || undefined,
    };

    // If session is active, add to cart instead of submitting
    if (activeSession) {
      addToSessionCart({
        module: "loto_prize",
        // i18n-exempt: stored text sent to server (session basket item label)
        label: `Loto Prize - ${formatNumber(parseFloat(cashPrizeAmount))} LBP${cashPrizeTicketNumber.trim() ? ` (#${cashPrizeTicketNumber.trim()})` : ""}`,
        amount: -parseFloat(cashPrizeAmount),
        currency: "LBP",
        ipcChannel: "loto:cash-prize:create",
        formData: prizeData,
      });

      setCashPrizeAmount("");
      setCashPrizeTicketNumber("");
      return;
    }

    setIsSubmittingCashPrize(true);

    try {
      const result = await lotoApi.cashPrize.create(prizeData, {
        idempotencyKey: prizeKey.key,
      });

      if (result.success) {
        prizeKey.reset();
        appEvents.emit("notification:show", t("msg.prizeRecorded"), "success");
        // Reset form
        setCashPrizeTicketNumber("");
        setCashPrizeAmount("");
        // Reload stats
        loadTodayStats();
      } else {
        alert(t("msg.prizeFailed", { error: result.error }));
      }
    } catch (error) {
      // LIRA-247: the bare `catch {}` used to discard the thrown ApiError
      // entirely, always showing this generic string.
      alert(getApiErrorMessage(error, t("msg.prizeFailedGeneric")));
    } finally {
      setIsSubmittingCashPrize(false);
    }
  }

  return (
    <div className="h-full bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-6 pt-6 min-h-0 flex flex-col gap-6 overflow-hidden animate-in fade-in duration-500">
      <PageHeader
        title={t("page.title")}
        actions={
          <div className="flex items-center gap-2">
            <StatsCards
              ticketsSold={stats.ticketsSold}
              totalSales={stats.totalSales}
              totalCommission={stats.totalCommission}
              totalKeptChangeUsd={stats.totalKeptChangeUsd}
              totalKeptChangeLbp={stats.totalKeptChangeLbp}
              totalPrizes={stats.totalPrizes}
            />
            <button
              onClick={handleCreateCheckpoint}
              disabled={isCreatingCheckpoint}
              className="px-4 py-2 rounded-lg font-medium text-sm transition-all flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-800 text-white"
            >
              <ClipboardCheck size={16} />
              <span className="font-medium">
                {isCreatingCheckpoint
                  ? t("header.creating")
                  : t("header.checkpoint")}
              </span>
            </button>
            <button
              onClick={() => setShowHistoryModal(true)}
              className="px-4 py-2 rounded-lg font-medium text-sm transition-all flex items-center gap-2 bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 hover:text-white"
            >
              <History size={16} />
              <span className="font-medium">{t("header.history")}</span>
            </button>
            <button
              onClick={() => setShowTicketHistoryModal(true)}
              className="px-4 py-2 rounded-lg font-medium text-sm transition-all flex items-center gap-2 bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 hover:text-white"
            >
              <Receipt size={16} />
              <span className="font-medium">{t("header.ticketHistory")}</span>
            </button>
          </div>
        }
      />

      {/* Centered Forms with Tabs */}
      <div className="flex-1 min-h-0 overflow-y-auto -me-6 pe-6 pb-6">
        <div className="max-w-3xl mx-auto">
          {/* Tab Switcher */}
          <div className="flex gap-1 mb-4 bg-slate-800 rounded-lg p-1 border border-slate-700/50">
            <button
              onClick={() => setActiveTab("sell")}
              className={`flex-1 py-2.5 px-4 rounded-md text-sm font-medium transition-all flex items-center justify-center gap-2 ${
                activeTab === "sell"
                  ? "bg-orange-500 text-white shadow-lg"
                  : "text-slate-400 hover:text-white hover:bg-slate-700"
              }`}
            >
              <Plus className="w-4 h-4" />
              {t("tabs.sell")}
            </button>
            <button
              onClick={() => setActiveTab("cashPrize")}
              className={`flex-1 py-2.5 px-4 rounded-md text-sm font-medium transition-all flex items-center justify-center gap-2 ${
                activeTab === "cashPrize"
                  ? "bg-yellow-500 text-white shadow-lg"
                  : "text-slate-400 hover:text-white hover:bg-slate-700"
              }`}
            >
              <Trophy className="w-4 h-4" />
              {t("tabs.cashPrize")}
            </button>
          </div>

          {activeTab === "sell" ? (
            <div className="bg-slate-800 rounded-xl border border-slate-700/50 p-6 shadow-2xl">
              <h2 className="text-xl font-bold text-white mb-6 flex items-center gap-2">
                <Plus className="w-5 h-5 text-orange-500" />
                {t("sell.title")}
              </h2>

              <div className="space-y-5">
                {/* Sale Amount */}
                <div>
                  <label className="text-xs text-slate-400 block mb-1">
                    {t("sell.amountLabel")}
                  </label>
                  <DecimalInput
                    value={parseFloat(saleAmount) || 0}
                    onChange={(n) => setSaleAmount(n ? String(n) : "")}
                    className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2.5 text-white text-sm focus:outline-none focus:border-orange-500 transition-colors"
                    placeholder={t("sell.amountPlaceholder")}
                  />
                </div>

                {/* Client Name + Phone */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    {t("sell.client")}
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <ClientAutocompleteInput
                      type="text"
                      value={clientName}
                      onChange={(v) => {
                        setClientName(v);
                        if (!v) {
                          setClientId(null);
                          setClientPhone("");
                        }
                      }}
                      onClientSelect={(c) => {
                        setClientId(c.id);
                        setClientName(c.full_name || "");
                        setClientPhone(c.phone_number || "");
                        setInitialPaymentMethod("CUSTOMER_ACCOUNT");
                        setPaymentInputKey((k) => k + 1);
                      }}
                      placeholder={t("sell.clientPlaceholder")}
                      className="w-full bg-slate-800 border border-slate-600 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-orange-500"
                    />
                    <div className="relative">
                      <div className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-500">
                        <Phone size={14} />
                      </div>
                      <input
                        type="tel"
                        inputMode="numeric"
                        value={clientPhone}
                        onChange={(e) => setClientPhone(e.target.value)}
                        placeholder={t("sell.phonePlaceholder")}
                        className="w-full bg-slate-800 border border-slate-600 rounded-lg ps-9 pe-3 py-2 text-sm text-white font-mono focus:outline-none focus:border-orange-500"
                      />
                    </div>
                  </div>
                  {clientName.trim() && clientPhone.trim() && !clientId && (
                    <p className="text-xs text-orange-300/80 px-1">
                      {t("sell.newClient")}
                    </p>
                  )}
                </div>

                {/* For Partner — sells this ticket on a partner's behalf.
                    No counter cash is collected; the partner owes the full
                    sale amount, settled later on the Partners page. */}
                {!activeSession && (
                  <div className="flex flex-wrap items-center gap-3">
                    <ForPartnerToggle
                      testId="loto-for-partner-toggle"
                      checked={forPartner}
                      onChange={setForPartner}
                      selectedPartnerId={selectedPartnerId}
                      onPartnerChange={setSelectedPartnerId}
                      selectorClassName=""
                    />
                  </div>
                )}

                {/* Payment Method — hidden for a partner ticket: no counter
                    cash is collected, the full sale amount goes on the
                    selected partner's tab instead. */}
                {forPartner ? (
                  <ForPartnerNotice testId="loto-partner-no-payment-notice">
                    {t("sell.partnerNoticeBefore")}{" "}
                    <span className="font-bold">
                      <Ltr>
                        {saleAmount ? formatNumber(parseFloat(saleAmount)) : 0}{" "}
                        LBP
                      </Ltr>
                    </span>{" "}
                    {t("sell.partnerNoticeAfter")}
                  </ForPartnerNotice>
                ) : (
                  <div>
                    <MultiPaymentInput
                      key={paymentInputKey}
                      totals={[
                        {
                          amount: saleAmount ? parseFloat(saleAmount) : 0,
                          currency: "LBP",
                        },
                      ]}
                      totalAmountCurrency="LBP"
                      currency="LBP"
                      onChange={setPaymentLines}
                      change={{
                        onReturn: setReturnLegs,
                        onKept: setKeptChange,
                      }}
                      // LIRA-310: the Discount is booked (sent as
                      // discount_lbp) and capped at the commission, so the
                      // built-in Waive works too. Hidden in session-cart
                      // mode: the basket checkout's Waive owns that case.
                      // LIRA-319: "+ Extra" on the same line, capped at the
                      // ticket itself; the payment line follows the new
                      // total. Not in a session basket (FR-010).
                      {...(!activeSession
                        ? {
                            adjust: {
                              discount: {
                                onChange: (d: Money[]) =>
                                  setDiscount(adjustAmount(d)),
                                max: [
                                  { amount: ticketCommission, currency: "LBP" },
                                ],
                              },
                              extra: {
                                onChange: (e: Money[]) =>
                                  setExtra(adjustAmount(e)),
                                max: [
                                  {
                                    amount: saleAmount
                                      ? parseFloat(saleAmount) || 0
                                      : 0,
                                    currency: "LBP",
                                  },
                                ],
                              },
                            },
                          }
                        : {})}
                      paymentMethods={methods}
                      currencies={[
                        { code: "USD", symbol: "$" },
                        { code: "LBP", symbol: "LBP" },
                      ]}
                      rate={{ value: exchangeRate, onChange: setTenderRate }}
                      prefill={{ method: initialPaymentMethod }}
                      client={{
                        // GIFT_CARD lines pick the selected client's voucher
                        // (same wiring as POS/Recharge); the code rides on the
                        // leg as `voucherCode`.
                        id: clientId,
                        fetchVouchers: fetchClientVouchers,
                        known:
                          !!clientId ||
                          (!!clientName.trim() && !!clientPhone.trim()),
                        // Ticket sale (charge flow): shortfall → client debt.
                        autoDebtRemainder:
                          !!clientId ||
                          (!!clientName.trim() && !!clientPhone.trim()),
                      }}
                      // Change not handed back → store credit (OUT
                      // CUSTOMER_ACCOUNT leg). The submit resolves/creates
                      // the client from id or name+phone before saving.
                      // Never in a session: the ticket joins the basket, the
                      // server drops its OUT legs and the basket checkout
                      // owns the change.
                      {...(!activeSession
                        ? { unreturnedChangeTo: "CUSTOMER_ACCOUNT" as const }
                        : {})}
                    />
                  </div>
                )}

                <TransactionTimeOverride
                  value={transactionTime}
                  onChange={setTransactionTime}
                />

                <PaymentNoteField
                  value={typedNote}
                  onChange={setTypedNote}
                  className="mt-4"
                />

                {/* Submit Button */}
                <button
                  onClick={handleSubmit}
                  disabled={isSubmitting || !saleAmount}
                  className="w-full py-3.5 bg-orange-500 hover:bg-orange-600 disabled:bg-slate-700 disabled:text-slate-500 text-white font-bold rounded-lg transition-all mt-6 shadow-lg hover:shadow-orange-500/20"
                >
                  {isSubmitting ? t("sell.selling") : t("sell.submit")}
                </button>
              </div>
            </div>
          ) : (
            <div className="bg-slate-800 rounded-xl border border-slate-700/50 p-6 shadow-2xl">
              <h2 className="text-xl font-bold text-white mb-6 flex items-center gap-2">
                <Trophy className="w-5 h-5 text-yellow-500" />
                {t("prize.title")}
              </h2>

              <div className="space-y-5">
                {/* Prize Amount */}
                <div>
                  <label className="text-xs text-slate-400 block mb-1">
                    {t("prize.amountLabel")}
                  </label>
                  <DecimalInput
                    value={parseFloat(cashPrizeAmount) || 0}
                    onChange={(n) => setCashPrizeAmount(n ? String(n) : "")}
                    className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2.5 text-white text-sm focus:outline-none focus:border-yellow-500 transition-colors"
                    placeholder={t("prize.amountPlaceholder")}
                  />
                </div>

                {/* Ticket Number */}
                <div>
                  <label className="text-xs text-slate-400 block mb-1">
                    {t("prize.ticketLabel")}
                  </label>
                  <input
                    type="text"
                    value={cashPrizeTicketNumber}
                    onChange={(e) => setCashPrizeTicketNumber(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-600 rounded-lg px-3 py-2.5 text-white text-sm focus:outline-none focus:border-yellow-500 transition-colors"
                    placeholder={t("prize.ticketPlaceholder")}
                  />
                </div>

                {/* Submit Button */}
                <button
                  onClick={handleCashPrizeSubmit}
                  disabled={isSubmittingCashPrize || !cashPrizeAmount}
                  className="w-full py-3.5 bg-yellow-500 hover:bg-yellow-600 disabled:bg-slate-700 disabled:text-slate-500 text-white font-bold rounded-lg transition-all mt-6 shadow-lg hover:shadow-yellow-500/20"
                >
                  {isSubmittingCashPrize
                    ? t("prize.recording")
                    : t("prize.submit")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Scheduled Checkpoint Popup (Thu/Mon 7pm) */}
      <CheckpointScheduler onCheckpointCreated={() => loadTodayStats()} />

      {/* Checkpoint History Modal */}
      {showHistoryModal && (
        <CheckpointHistory onClose={() => setShowHistoryModal(false)} />
      )}

      {/* Ticket History Modal (LIRA-100) */}
      {showTicketHistoryModal && (
        <TicketHistoryModal onClose={() => setShowTicketHistoryModal(false)} />
      )}
    </div>
  );
}

export default LotoPage;
