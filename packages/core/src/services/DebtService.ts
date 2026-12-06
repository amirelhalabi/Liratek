/**
 * Debt Service
 *
 * Business logic layer for debt operations.
 * Uses DebtRepository for data access.
 *
 * This service encapsulates:
 * - Debt queries and lookups
 * - Repayment processing
 * - Dashboard debt summaries
 */

import {
  paymentAdjustmentRefusal,
  anyPositiveAmount,
} from "./paymentAdjustmentPolicy.js";
import type { OpenDebtItem } from "../utils/debtRepaymentAllocation.js";
import type { DebtMonthRows } from "../utils/debtSettleDays.js";
import type { CashDrawerChoice } from "../constants/cashDrawerChoice.js";
import {
  DebtRepository,
  getDebtRepository,
  type DebtLedgerEntity,
  type DebtorSummary,
  type DebtSummary,
  type RepaymentPaymentLine,
  type CounterpartyDiscountData,
} from "../repositories/index.js";
import { debtLogger } from "../utils/logger.js";
import { settleDiscountCapError } from "../validators/counterparty.js";
import { partitionLegs } from "../utils/payments.js";

// =============================================================================
// Types
// =============================================================================

export interface RepaymentResult {
  success: boolean;
  id?: number;
  error?: string;
}

export interface RepaymentData {
  clientId: number;
  amountUSD: number;
  amountLBP: number;
  note?: string;
  /** LIRA-366: the note the cashier typed (wins over `note`). */
  typedNote?: string;
  userId: number;
  paidByMethod?: string;
  payments?: RepaymentPaymentLine[];
  /** T3 keep-change: kept (not returned) change per currency — profit stamp
   *  on the repayment transaction, never part of the debt reduction. */
  keptChangeUSD?: number;
  keptChangeLBP?: number;
  /** LIRA-413 — an Extra on top of what is owed, per currency (see
   *  DebtRepository.CreateRepaymentData `extra_usd`). Never part of the debt
   *  reduction. */
  extra_usd?: number;
  extra_lbp?: number;
  transaction_time?: string;
  /** CQ-10: a forgiven remainder bundled with this repayment ("owed X, paid
   *  Y, discount Z"). Posts its own 'Debt Discount' ledger row + a signed
   *  COUNTERPARTY_DISCOUNT transaction. */
  discount?: CounterpartyDiscountData;
  /** See `DebtRepository.CreateRepaymentData.tender_exchange_rate`'s doc —
   *  the payment sheet's operator-tendered rate, threaded straight through
   *  to the repository (no business logic here). */
  tender_exchange_rate?: number;
  /** LIRA-304 — ticked debt items (see DebtRepository.CreateRepaymentData). */
  targets?: Array<{
    kind: "sale" | "charge" | "member" | "balance";
    id: number;
    auto?: boolean;
  }>;
  /** LIRA-347 D1 — stale check (see DebtRepository.CreateRepaymentData
   *  `expected_owed`). */
  expectedOwed?: { usd: number; lbp: number };
  /** LIRA-347 D2 — "Use credit" (see DebtRepository.CreateRepaymentData
   *  `credit_use_usd`). */
  creditUseUSD?: number;
  creditUseLBP?: number;
  /** LIRA-371 — drawer choice (see DebtRepository.CreateRepaymentData
   *  `cash_drawer`). */
  cashDrawer?: CashDrawerChoice;
}

/** Input for DebtService.addCredit / addCreditOrThrow. */
export interface AddCreditData {
  clientId: number;
  amountUsd: number;
  amountLbp: number;
  note?: string;
  userId: number;
  transactionTime?: string;
  /** Session basket this credit belongs to (session cash-out → account). */
  sessionId?: number;
  /** The unified transaction this credit is a side effect of (rule 20) —
   *  see DebtRepository.addCredit's doc. Omit for standalone/manual
   *  credits with no originating transaction. */
  transactionId?: number;
}

// =============================================================================
// Legs-only repayment reduction
// =============================================================================

/**
 * The debt reduction for a repayment that sent ONLY payment lines (amountUSD
 * and amountLBP both 0). Owner decision 2026-10-07: the debt goes down by the
 * money that came IN minus the change handed back, never by the sum of every
 * line (a $120 payment with $20 change used to book $140).
 *
 * Per currency: IN − OUT (rule 16, `partitionLegs`) − the kept-change claim
 * in that currency. The kept claim is subtracted here so the repository's
 * `resolveKeptChange` (which still runs, unchanged) sees IN − OUT − kept =
 * reduction; it keeps refusing a negative claim, a claim without payment
 * lines, and a claim not funded by cash/wallet money.
 *
 * A currency is never booked negative (that would RAISE the debt in that
 * currency). When change was given in the other currency, the deficit is
 * settled against the other side at the payload's tender rate — the client's
 * own rate (rule 27), the same one the repository stamps and reconciles kept
 * change at. Without a tender rate the request is refused: this service may
 * not read the server rate itself (rule 13), and guessing one would book a
 * figure the cashier never saw.
 */
function legsOnlyReduction(args: {
  payments: RepaymentPaymentLine[] | undefined;
  keptChangeUSD: number | undefined;
  keptChangeLBP: number | undefined;
  tenderExchangeRate: number | undefined;
}): { usd: number; lbp: number } | { error: string } {
  const { inLegs, outLegs } = partitionLegs(args.payments);
  const sum = (legs: RepaymentPaymentLine[], ccy: string): number =>
    legs
      .filter((l) => l.currencyCode === ccy)
      .reduce((s, l) => s + Math.abs(l.amount), 0);

  let usd =
    sum(inLegs, "USD") - sum(outLegs, "USD") - (args.keptChangeUSD ?? 0);
  let lbp =
    sum(inLegs, "LBP") - sum(outLegs, "LBP") - (args.keptChangeLBP ?? 0);

  if ((usd < 0 && lbp > 0) || (lbp < 0 && usd > 0)) {
    const rate = args.tenderExchangeRate;
    if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
      return {
        error:
          "The change was given in a different currency from the payment. Send the exchange rate used so the debt reduction can be worked out.",
      };
    }
    if (usd < 0) {
      lbp += usd * rate;
      usd = 0;
    } else {
      usd += lbp / rate;
      lbp = 0;
    }
  }

  if (usd <= 0 && lbp <= 0) {
    return {
      error:
        "There is nothing left to repay: the change given back is as much as the money received.",
    };
  }
  return { usd: Math.max(0, usd), lbp: Math.max(0, lbp) };
}

// =============================================================================
// Debt Service Class
// =============================================================================

export class DebtService {
  private debtRepo: DebtRepository;

  constructor(debtRepo?: DebtRepository) {
    this.debtRepo = debtRepo ?? getDebtRepository();
  }

  // ---------------------------------------------------------------------------
  // Debtor Queries
  // ---------------------------------------------------------------------------

  /**
   * Get all clients with outstanding debt
   */
  getDebtors(): DebtorSummary[] {
    return this.debtRepo.findAllDebtors();
  }

  /**
   * Get debt history for a specific client
   */
  getClientHistory(clientId: number): DebtLedgerEntity[] {
    if (!clientId) {
      return [];
    }
    return this.debtRepo.findClientHistory(clientId);
  }

  /**
   * Every client's debt history in one read (Accounts Excel export).
   */
  getAllHistory(): DebtLedgerEntity[] {
    return this.debtRepo.findAllHistory();
  }

  /**
   * Get total debt amount for a specific client
   */
  getClientTotal(clientId: number): number {
    if (!clientId) {
      return 0;
    }
    return this.debtRepo.getClientDebtTotal(clientId);
  }

  // ---------------------------------------------------------------------------
  // Repayment Operations
  // ---------------------------------------------------------------------------

  /**
   * LIRA-304 — a client's open debt items for the repayment screen (picker
   * + "Goes to" preview). Read-only; returns the raw array.
   */
  getOpenDebtItems(clientId: number): OpenDebtItem[] {
    return this.debtRepo.findOpenDebtItems(clientId);
  }

  /**
   * LIRA-347 — one month of a client's debt items for the settle calendar
   * (rows by shop day + the account lines). Read-only; returns the raw
   * shape.
   */
  getClientDebtMonthRows(clientId: number, month: string): DebtMonthRows {
    return this.debtRepo.getClientDebtMonthRows(clientId, month);
  }

  /**
   * Process a debt repayment
   */
  addRepayment(data: RepaymentData): RepaymentResult {
    const {
      clientId,
      amountUSD,
      amountLBP,
      note,
      typedNote,
      userId,
      paidByMethod,
      payments,
      keptChangeUSD,
      keptChangeLBP,
      extra_usd,
      extra_lbp,
      transaction_time,
      discount,
      tender_exchange_rate,
      targets,
      expectedOwed,
      creditUseUSD,
      creditUseLBP,
      cashDrawer,
    } = data;

    // Validate
    if (!clientId) {
      return { success: false, error: "Client ID is required" };
    }
    // LIRA-413 (FR-004): the owner's discount switch (the settle Discount,
    // formerly "Forgive").
    const adjustmentRefusal = paymentAdjustmentRefusal({
      hasDiscount: anyPositiveAmount(
        discount?.amount_usd,
        discount?.amount_lbp,
      ),
      hasExtra: anyPositiveAmount(extra_usd, extra_lbp),
    });
    if (adjustmentRefusal) return { success: false, error: adjustmentRefusal };

    if (transaction_time) {
      const txTime = new Date(transaction_time);
      if (isNaN(txTime.getTime())) {
        return { success: false, error: "Invalid transaction_time format" };
      }
      if (txTime > new Date()) {
        return {
          success: false,
          error: "transaction_time cannot be in the future",
        };
      }
    }
    // When multi-payment legs are provided, validate their total > 0
    const hasLegs =
      payments && payments.length > 0 && payments.some((p) => p.amount > 0);
    // LIRA-347 D2 — a repayment paid wholly from the client's credit moves
    // no money: allowed when "Use credit" is set.
    const usesCredit = (creditUseUSD ?? 0) > 0 || (creditUseLBP ?? 0) > 0;
    if (!hasLegs && amountUSD <= 0 && amountLBP <= 0 && !usesCredit) {
      return {
        success: false,
        error: "Repayment amount must be greater than zero",
      };
    }

    // LIRA-372 (owner decision B) — the settle-discount cap ($5 / 450,000
    // LBP) holds on the server too, whatever the caller skipped. Admin Write
    // off (`writeOffDebt`) is a different path and stays uncapped.
    if (discount) {
      const capError = settleDiscountCapError({
        usd: discount.amount_usd,
        lbp: discount.amount_lbp,
      });
      if (capError) return { success: false, error: capError };
    }

    // amountUSD/amountLBP are the DEBT REDUCTION; payments[] is the cash the
    // customer handed over. When the caller provides ANY explicit reduction,
    // trust both fields verbatim — the Debts page converts LBP legs into the
    // USD figure and sends amountLBP: 0, and re-deriving LBP from the legs
    // here double-counted the reduction (paid $30-worth, credited $30 + the
    // LBP legs again). Only derive from legs when BOTH amounts are absent
    // (legs-only callers) — see legsOnlyReduction for how change is netted.
    const callerProvidedAmounts = amountUSD > 0 || amountLBP > 0;
    let resolvedAmountUSD = amountUSD;
    let resolvedAmountLBP = amountLBP;
    if (!callerProvidedAmounts && hasLegs) {
      // LIRA-413 — the Extra is shop profit, never debt reduction: netted
      // off the legs exactly like kept change.
      const derived = legsOnlyReduction({
        payments,
        keptChangeUSD: (keptChangeUSD ?? 0) + (extra_usd ?? 0),
        keptChangeLBP: (keptChangeLBP ?? 0) + (extra_lbp ?? 0),
        tenderExchangeRate: tender_exchange_rate,
      });
      if ("error" in derived) {
        return { success: false, error: derived.error };
      }
      resolvedAmountUSD = derived.usd;
      resolvedAmountLBP = derived.lbp;
    }

    try {
      const result = this.debtRepo.addRepayment({
        client_id: clientId,
        amount_usd: resolvedAmountUSD,
        amount_lbp: resolvedAmountLBP,
        // LIRA-366: the typed note, else today's note — it becomes the
        // repayment row's note and the transaction's details.note.
        note: typedNote?.trim() || note || null,
        created_by: userId,
        paid_by_method: paidByMethod,
        payments,
        kept_change_usd: keptChangeUSD,
        kept_change_lbp: keptChangeLBP,
        // LIRA-413 — the Extra (refusals repeated in the repository).
        ...(extra_usd ? { extra_usd } : {}),
        ...(extra_lbp ? { extra_lbp } : {}),
        transaction_time,
        discount,
        tender_exchange_rate,
        targets,
        ...(expectedOwed ? { expected_owed: expectedOwed } : {}),
        ...(creditUseUSD ? { credit_use_usd: creditUseUSD } : {}),
        ...(creditUseLBP ? { credit_use_lbp: creditUseLBP } : {}),
        // LIRA-371 — "OMT Cash Drawer | General"; absent stays absent.
        ...(cashDrawer ? { cash_drawer: cashDrawer } : {}),
      });

      debtLogger.info(
        {
          clientId,
          amountUSD,
          amountLBP,
          repaymentId: result.id,
        },
        `Repayment of $${amountUSD} and ${amountLBP} LBP for client ${clientId}`,
      );

      return { success: true, id: result.id };
    } catch (error) {
      debtLogger.error(
        { error, clientId, amountUSD, amountLBP },
        "Failed to add repayment",
      );
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * CQ-10 (D4: admin-only, enforced by the IPC handler / REST route) —
   * standalone write-off: forgive part of a client's debt with NO settlement
   * attached. amountUSD/amountLBP are validated PER CURRENCY against the
   * client's OUTSTANDING debt (mirrors cashOut's per-currency credit guard,
   * mirrored for the opposite balance sign) — a write-off must never exceed
   * what the client actually owes in that currency.
   */
  writeOffDebt(data: {
    clientId: number;
    amountUSD: number;
    amountLBP: number;
    reason?: string;
    userId: number;
    transaction_time?: string;
  }): RepaymentResult {
    const { clientId, amountUSD, amountLBP, reason, userId, transaction_time } =
      data;

    if (!clientId) {
      return { success: false, error: "Client ID is required" };
    }
    if ((amountUSD ?? 0) <= 0 && (amountLBP ?? 0) <= 0) {
      return {
        success: false,
        error: "Write-off amount must be greater than zero",
      };
    }

    // The write-off may not exceed the client's DEBT per currency — the
    // mirror image of cashOut's "may not exceed the client's credit" guard.
    const balance = this.debtRepo.getClientBalance(clientId);
    const debtUsd = Math.max(0, balance.balance_usd);
    const debtLbp = Math.max(0, balance.balance_lbp);
    if (debtUsd <= 0 && debtLbp <= 0) {
      return {
        success: false,
        error: "Client has no outstanding debt to write off",
      };
    }
    if (amountUSD > debtUsd + 0.05) {
      return {
        success: false,
        error: `Write-off ($${amountUSD.toFixed(2)}) exceeds the client's USD debt ($${debtUsd.toFixed(2)})`,
      };
    }
    if ((amountLBP ?? 0) > debtLbp + 1000) {
      return {
        success: false,
        error: `Write-off (${(amountLBP ?? 0).toLocaleString()} LBP) exceeds the client's LBP debt (${debtLbp.toLocaleString()} LBP)`,
      };
    }

    try {
      const result = this.debtRepo.writeOffDebt({
        client_id: clientId,
        amount_usd: amountUSD,
        amount_lbp: amountLBP ?? 0,
        reason,
        created_by: userId,
        transaction_time,
      });

      debtLogger.info(
        { clientId, amountUSD, amountLBP, txnId: result.id },
        `Debt write-off of $${amountUSD} and ${amountLBP} LBP for client ${clientId}`,
      );

      return { success: true, id: result.id };
    } catch (error) {
      debtLogger.error(
        { error, clientId, amountUSD, amountLBP },
        "Failed to write off debt",
      );
      return { success: false, error: (error as Error).message };
    }
  }

  // ---------------------------------------------------------------------------
  // Credit Operations
  // ---------------------------------------------------------------------------

  /**
   * Add credit to a client's account (shop owes customer) — THROWING variant.
   *
   * Use this from any caller running inside a money flow's `db.transaction`
   * (a sale's change kept as store credit, a payout credited to the account,
   * …): a failed credit write must abort the whole flow so it rolls back,
   * never let the sale/transaction commit without the customer's credit
   * (LIRA-258, POSTING_MAP.md §7 gap G13). Validation failures throw a plain
   * Error; a database error is rethrown unchanged.
   */
  addCreditOrThrow(data: AddCreditData): { id: number } {
    const {
      clientId,
      amountUsd,
      amountLbp,
      note,
      userId,
      transactionTime,
      sessionId,
      transactionId,
    } = data;

    if (!clientId) {
      throw new Error("Client ID is required");
    }
    if ((amountUsd ?? 0) <= 0 && (amountLbp ?? 0) <= 0) {
      throw new Error("At least one amount must be greater than 0");
    }

    const result = this.debtRepo.addCredit({
      clientId,
      amountUsd: amountUsd ?? 0,
      amountLbp: amountLbp ?? 0,
      note: note || "",
      createdBy: String(userId),
      transactionTime,
      sessionId,
      transactionId,
    });

    debtLogger.info(
      { clientId, amountUsd, amountLbp, creditId: result.id },
      `Credit of $${amountUsd} and ${amountLbp} LBP added for client ${clientId}`,
    );

    return { id: result.id };
  }

  /**
   * Add credit to a client's account (shop owes customer) — envelope variant:
   * never throws, returns `{ success: false, error }` instead.
   *
   * Only for standalone callers that surface the envelope to the user (the
   * Debts-page "add credit" IPC handler / REST route). A caller inside a
   * money flow's transaction MUST use `addCreditOrThrow` — ignoring this
   * result there silently commits the flow without the credit (G13).
   */
  addCredit(data: AddCreditData): {
    success: boolean;
    id?: number;
    error?: string;
  } {
    try {
      const { id } = this.addCreditOrThrow(data);
      return { success: true, id };
    } catch (error) {
      debtLogger.error(
        {
          error,
          clientId: data.clientId,
          amountUsd: data.amountUsd,
          amountLbp: data.amountLbp,
        },
        "Failed to add credit",
      );
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Cash out a client's credit: the shop PAYS the customer. amountUSD is the
   * credit reduction (LBP legs pre-converted by the caller, like repayments);
   * payments[] are the physical payout legs that debit the drawers.
   */
  cashOut(data: {
    clientId: number;
    amountUSD: number;
    amountLBP: number;
    payments?: RepaymentPaymentLine[];
    note?: string;
    userId: number;
    transaction_time?: string;
    /** See `RepaymentData.tender_exchange_rate`'s doc — threaded straight
     *  through to the repository. */
    tender_exchange_rate?: number;
    /** Kept change claim (payer "payout") — threaded straight through; the
     *  repository verifies it (resolveKeptChange). */
    keptChangeUSD?: number;
    keptChangeLBP?: number;
  }): RepaymentResult {
    const { clientId, amountUSD, amountLBP } = data;

    if (!clientId) {
      return { success: false, error: "Client ID is required" };
    }
    if ((amountUSD ?? 0) <= 0 && (amountLBP ?? 0) <= 0) {
      return {
        success: false,
        error: "Cash out amount must be greater than zero",
      };
    }

    // LIRA-313 (owner decision 2026-10-12): a payout ABOVE the client's
    // credit is allowed — the excess becomes client debt ("the extra goes
    // into the account"). Split PER CURRENCY (a mixed position — USD credit
    // + LBP debt — must never be netted on a converted total): the part up
    // to the credit clears it, the rest is booked as debt by the repository
    // in the SAME transaction. A cash-out still needs SOME credit to start
    // from; lending to a client with no credit is Add Credit / Debt.
    const balance = this.debtRepo.getClientBalance(clientId);
    const creditUsd = Math.max(0, -balance.balance_usd);
    const creditLbp = Math.max(0, -balance.balance_lbp);
    if (creditUsd <= 0 && creditLbp <= 0) {
      return { success: false, error: "Client has no credit to cash out" };
    }
    const debtExcessUsd = Math.max(0, (amountUSD ?? 0) - creditUsd);
    const debtExcessLbp = Math.max(0, (amountLBP ?? 0) - creditLbp);

    try {
      const result = this.debtRepo.cashOutCredit({
        client_id: clientId,
        amount_usd: amountUSD,
        amount_lbp: amountLBP ?? 0,
        payments: data.payments,
        note: data.note || null,
        created_by: data.userId,
        transaction_time: data.transaction_time,
        tender_exchange_rate: data.tender_exchange_rate,
        kept_change_usd: data.keptChangeUSD,
        kept_change_lbp: data.keptChangeLBP,
        debt_excess_usd: debtExcessUsd > 0.005 ? debtExcessUsd : 0,
        debt_excess_lbp: debtExcessLbp > 0.5 ? debtExcessLbp : 0,
      });

      debtLogger.info(
        {
          clientId,
          amountUSD,
          amountLBP,
          debtExcessUsd,
          debtExcessLbp,
          cashOutId: result.id,
        },
        `Credit cash out of $${amountUSD} for client ${clientId}`,
      );

      return { success: true, id: result.id };
    } catch (error) {
      debtLogger.error(
        { error, clientId, amountUSD, amountLBP },
        "Failed to cash out credit",
      );
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Manual, till-moving account entry from the Accounts (Debts) page.
   *  - direction "credit": customer hands the shop cash → drawer IN, shop owes
   *    customer (negative ledger row).
   *  - direction "debt": shop gives the customer cash (a cash advance) → drawer
   *    OUT, customer owes shop (positive ledger row).
   * Unlike cashOut, the debt side has NO sufficiency guard — it deliberately
   * creates fresh debt (that is the whole point). The drawer may go negative,
   * consistent with cashOutCredit.
   */
  addAccountCashEntry(data: {
    direction: "credit" | "debt";
    clientId: number;
    amountUSD: number;
    amountLBP: number;
    payments?: RepaymentPaymentLine[];
    note?: string;
    userId: number;
    transaction_time?: string;
    /** LIRA-080 — "Cash moved" toggle; default true (absent/undefined) keeps
     *  today's always-moves-the-drawer behavior byte-identical. */
    moveCash?: boolean;
  }): RepaymentResult {
    const { direction, clientId, amountUSD, amountLBP, transaction_time } =
      data;

    if (!clientId) {
      return { success: false, error: "Client ID is required" };
    }
    if ((amountUSD ?? 0) <= 0 && (amountLBP ?? 0) <= 0) {
      return {
        success: false,
        error: "At least one amount must be greater than 0",
      };
    }
    if (transaction_time) {
      const txTime = new Date(transaction_time);
      if (isNaN(txTime.getTime())) {
        return { success: false, error: "Invalid transaction_time format" };
      }
      if (txTime > new Date()) {
        return {
          success: false,
          error: "transaction_time cannot be in the future",
        };
      }
    }

    try {
      const result = this.debtRepo.addAccountCashEntry({
        direction,
        client_id: clientId,
        amount_usd: amountUSD ?? 0,
        amount_lbp: amountLBP ?? 0,
        payments: data.payments,
        note: data.note || null,
        created_by: data.userId,
        transaction_time,
        move_cash: data.moveCash,
      });

      debtLogger.info(
        { direction, clientId, amountUSD, amountLBP, entryId: result.id },
        `Account ${direction} of $${amountUSD} and ${amountLBP} LBP for client ${clientId}`,
      );

      return { success: true, id: result.id };
    } catch (error) {
      debtLogger.error(
        { error, direction, clientId, amountUSD, amountLBP },
        "Failed to add account cash entry",
      );
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Use credit from a client's account (reduce credit balance)
   */
  useCredit(data: {
    clientId: number;
    amountUsd: number;
    amountLbp: number;
    note?: string;
    userId: number;
    transactionTime?: string;
  }): { success: boolean; id?: number; error?: string } {
    const { clientId, amountUsd, amountLbp, note, userId, transactionTime } =
      data;

    if (!clientId) {
      return { success: false, error: "Client ID is required" };
    }
    if ((amountUsd ?? 0) <= 0 && (amountLbp ?? 0) <= 0) {
      return {
        success: false,
        error: "At least one amount must be greater than 0",
      };
    }

    // Validate available credit (balance must be negative = has credit)
    const balance = this.debtRepo.getClientBalance(clientId);
    // Credit available = negative balance means shop owes customer
    // If balance_usd is -50 and they want to use $60, reject
    if (amountUsd > 0 && balance.balance_usd > -amountUsd + 0.01) {
      // balance_usd should be <= -amountUsd (i.e. they have enough credit)
      // balance_usd = -50 means $50 credit. Using $60 → -50 > -60+0.01 = -59.99 → -50 > -59.99 → true → reject
      // Actually: available credit USD = -balance_usd (when negative). If balance_usd >= 0, no credit.
      const availableUsd = balance.balance_usd < 0 ? -balance.balance_usd : 0;
      if (amountUsd > availableUsd + 0.01) {
        return {
          success: false,
          error: `Insufficient USD credit. Available: $${availableUsd.toFixed(2)}`,
        };
      }
    }
    if (amountLbp > 0) {
      const availableLbp = balance.balance_lbp < 0 ? -balance.balance_lbp : 0;
      if (amountLbp > availableLbp + 0.01) {
        return {
          success: false,
          error: `Insufficient LBP credit. Available: ${availableLbp.toFixed(0)} LBP`,
        };
      }
    }

    try {
      const result = this.debtRepo.useCredit({
        clientId,
        amountUsd: amountUsd ?? 0,
        amountLbp: amountLbp ?? 0,
        note: note || "",
        createdBy: String(userId),
        transactionTime,
      });

      debtLogger.info(
        { clientId, amountUsd, amountLbp, creditUsedId: result.id },
        `Credit of $${amountUsd} and ${amountLbp} LBP used for client ${clientId}`,
      );

      return { success: true, id: result.id };
    } catch (error) {
      debtLogger.error(
        { error, clientId, amountUsd, amountLbp },
        "Failed to use credit",
      );
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Get net balance for a client.
   * Positive = owes shop. Negative = shop owes customer (has credit).
   */
  getClientBalance(clientId: number): {
    balance_usd: number;
    balance_lbp: number;
  } {
    if (!clientId) {
      return { balance_usd: 0, balance_lbp: 0 };
    }
    return this.debtRepo.getClientBalance(clientId);
  }

  // ---------------------------------------------------------------------------
  // Dashboard Queries
  // ---------------------------------------------------------------------------

  /**
   * Get debt summary for dashboard display
   */
  getDebtSummary(): DebtSummary {
    return this.debtRepo.getDebtSummary(5);
  }

  /**
   * Update non-financial metadata on a debt ledger entry.
   * Records old/new values for audit trail.
   */
  updateDebtMetadata(
    id: number,
    data: { note?: string },
    editedBy: string,
  ): {
    success: boolean;
    entity?: DebtLedgerEntity;
    oldValues?: Record<string, unknown>;
    error?: string;
  } {
    const existing = this.debtRepo.findById(id);
    if (!existing) {
      return { success: false, error: "Debt entry not found" };
    }

    const oldValues: Record<string, unknown> = {};
    const newValues: Record<string, unknown> = {};

    if (data.note !== undefined && data.note !== existing.note) {
      oldValues.note = existing.note;
      newValues.note = data.note;
    }

    if (Object.keys(newValues).length === 0) {
      return { success: true, entity: existing };
    }

    const updated = this.debtRepo.updateMetadata(id, data, editedBy);
    if (!updated) {
      return { success: false, error: "Failed to update" };
    }

    debtLogger.info(
      { id, editedBy, oldValues, newValues },
      "Debt entry metadata updated",
    );

    return { success: true, entity: updated, oldValues };
  }
}

// =============================================================================
// Singleton Instance
// =============================================================================

let debtServiceInstance: DebtService | null = null;

export function getDebtService(): DebtService {
  if (!debtServiceInstance) {
    debtServiceInstance = new DebtService();
  }
  return debtServiceInstance;
}

/** Reset the singleton (for testing) */
export function resetDebtService(): void {
  debtServiceInstance = null;
}
