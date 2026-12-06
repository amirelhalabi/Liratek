import { ipcMain } from "electron";
import {
  getTransactionService,
  getReportingService,
  getTransactionSummaryService,
  ipcLogger,
} from "@liratek/core";
import type { TransactionFilters } from "@liratek/core";
import { requireRole } from "../session.js";
import { audit } from "./auditHelper.js";
import {
  PositiveIdSchema,
  VoidCheckoutGroupSchema,
  SessionBasketReversalSchema,
  TransactionVoidSchema,
  TransactionRefundSchema,
  SessionItemRefundSchema,
  SessionItemRefundPreviewSchema,
  TransactionPageFiltersSchema,
  TransactionSummarySchema,
  TransactionSaleDrillFiltersSchema,
  validatePayload,
} from "../schemas/index.js";

/** Drop keys whose value is undefined so a merge never adds `key: undefined`. */
function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

export function registerTransactionHandlers(): void {
  const txnService = getTransactionService();

  // ==================== READ ====================

  /**
   * Get recent transactions with optional filters.
   * Replaces `activity:get-recent` for unified transaction view.
   */
  ipcMain.handle(
    "transactions:get-recent",
    (_e, limit?: number, filters?: TransactionFilters) => {
      // LIRA-348 — validate ONLY the paging keys (day range + keyset
      // cursor) and merge them back; every other filter key passes through
      // exactly as before (rule 23). A malformed key is refused, never
      // silently dropped (that would quietly widen the page to all days).
      if (filters) {
        const paging = validatePayload(TransactionPageFiltersSchema, {
          day_from: filters.day_from,
          day_to: filters.day_to,
          before: filters.before,
        });
        if (!paging.ok) throw new Error(paging.error);
        filters = { ...filters, ...stripUndefined(paging.data) };
        // LIRA-389 — the Summary drill-down keys, same treatment: validated
        // with the core schema the REST route uses, merged back, refused
        // when malformed (never dropped — that would widen the list).
        // `sale_category: null` (no category) is a real value, kept.
        const drill = validatePayload(TransactionSaleDrillFiltersSchema, {
          sale_product_id: filters.sale_product_id,
          sale_category: filters.sale_category,
        });
        if (!drill.ok) throw new Error(drill.error);
        filters = { ...filters, ...stripUndefined(drill.data) };
      }
      return txnService.getRecent(limit, filters);
    },
  );

  /**
   * LIRA-389 — the Summary view of Audit & Transactions: the list's own rows
   * grouped by type / service type / product / category. Every role that
   * can open the page (no Profits password); never a profit figure.
   */
  ipcMain.handle("transactions:summary", (e, payload: unknown) => {
    try {
      const auth = requireRole(e.sender.id, ["admin", "staff"]);
      if (!auth.ok) return { success: false, error: auth.error };
      const parsed = validatePayload(TransactionSummarySchema, payload);
      if (!parsed.ok) return { success: false, error: parsed.error };
      const data = getTransactionSummaryService().summarize(parsed.data);
      return { success: true, data };
    } catch (error) {
      ipcLogger.error({ error }, "transactions:summary failed");
      return {
        success: false,
        error:
          error instanceof Error ? error.message : "Failed to load the summary",
      };
    }
  });

  /** D1 — currency in/out by business date (Cash Report on /audit) */
  ipcMain.handle(
    "transactions:cash-flow-by-date",
    (_e, from: string, to: string) => {
      return txnService.getCashFlowByDate(from, to);
    },
  );

  /** Get a single transaction by ID */
  ipcMain.handle("transactions:get-by-id", (_e, id: number) => {
    return txnService.getById(id);
  });

  /**
   * Resolve the unified transaction for a module row (LIRA-069 W1.c/d): the
   * History-modal Print button and the auto-print-on-success hook only know
   * the module's own PK (recharges.id, financial_services.id, …) — this
   * finds the transaction that wraps it, so the shared
   * printServiceReceiptByTransaction(txnId) path can be reused unchanged.
   */
  ipcMain.handle(
    "transactions:get-by-source",
    (_e, sourceTable: string, sourceId: number) => {
      return txnService.getBySourceId(sourceTable, sourceId);
    },
  );

  ipcMain.handle("transactions:get-customer-legs", (_e, id: number) => {
    return txnService.getCustomerFacingLegs(id);
  });

  /**
   * LIRA-236 — the Transactions-page refund modal's `bookedRate`/
   * `bookedRateSource` default. Read-only, no role gate (matches
   * `transactions:get-customer-legs` immediately above — both feed the
   * refund modal's pre-fill, not the write itself, which stays admin-gated
   * on `transactions:refund`).
   */
  ipcMain.handle("transactions:get-refund-booked-rate", (_e, id: unknown) => {
    const idV = validatePayload(PositiveIdSchema, id);
    if (!idV.ok) return { success: false, error: idV.error };
    return txnService.getRefundBookedRate(idV.data);
  });

  /** Get transactions for a specific client */
  ipcMain.handle(
    "transactions:get-by-client",
    (_e, clientId: number, limit?: number) => {
      return txnService.getByClientId(clientId, limit);
    },
  );

  /** Get transactions in a date range */
  ipcMain.handle(
    "transactions:get-by-date-range",
    (_e, from: string, to: string, type?: string) => {
      return txnService.getByDateRange(
        from,
        to,
        type as Parameters<typeof txnService.getByDateRange>[2],
      );
    },
  );

  // ==================== ACCOUNTING ====================

  /** Void a transaction (marks as VOIDED + creates reversal) */
  ipcMain.handle("transactions:void", (e, id: unknown) => {
    try {
      const auth = requireRole(e.sender.id, ["admin"]);
      if (!auth.ok) throw new Error(auth.error ?? "Admin access required");
      // LIRA-306 T041: one core schema for the named payload (recorded and
      // replayed offline with the same object).
      const idV = validatePayload(TransactionVoidSchema, { transactionId: id });
      if (!idV.ok) return { success: false, error: idV.error };
      const userId = auth.userId ?? 1;
      const reversalId = txnService.voidTransaction(
        idV.data.transactionId,
        userId,
      );
      audit(e.sender.id, {
        action: "void",
        entity_type: "transaction",
        entity_id: String(id),
        summary: `Voided transaction #${id}`,
        metadata: { reversalId },
      });
      return { success: true, reversalId };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  /**
   * Refund a transaction (creates refund row, original stays ACTIVE).
   *
   * LIRA-078: the optional `refundLegs` positional arg lets the operator
   * choose the return method(s) instead of the default mirror-verbatim
   * reversal — validated only when present (a plain refund, the common
   * case, is byte-identical to pre-LIRA-078 behavior).
   *
   * LIRA-143 phase 5: the optional `refundUnitExtras` third positional arg
   * rides alongside `refundLegs` on the SAME call (rule 16 — one IPC
   * payload, no follow-up call) — the phone-refund UI's per-unit
   * defective/warranty-override flags, validated only when present.
   */
  ipcMain.handle(
    "transactions:refund",
    (
      e,
      id: unknown,
      refundLegs?: unknown,
      refundUnitExtras?: unknown,
      exchangeRate?: unknown,
      keptChange?: unknown,
      // LIRA-342 — the customer gives money back (6th positional).
      addedChange?: unknown,
      // LIRA-412 — refund Discount / Extra (7th / 8th positional).
      refundDiscount?: unknown,
      refundExtra?: unknown,
    ) => {
      try {
        // LIRA-388 (FR-007): everyone may refund — the ONE refund entry
        // point for every row type. "Undo refund" keeps its admin gate.
        const auth = requireRole(e.sender.id, ["admin", "staff"]);
        if (!auth.ok) throw new Error(auth.error ?? "Access denied");
        // LIRA-306 T041: the five positional arguments are ONE named payload
        // parsed by core's transactionRefundSchema — built from the same
        // component schemas used here before; null still means "not given".
        const v = validatePayload(TransactionRefundSchema, {
          transactionId: id,
          refundLegs,
          refundUnitExtras,
          exchangeRate,
          keptChange,
          addedChange,
          refundDiscount,
          refundExtra,
        });
        if (!v.ok) return { success: false, error: v.error };
        const legs = v.data.refundLegs ?? undefined;
        const unitExtras = v.data.refundUnitExtras ?? undefined;
        const rate = v.data.exchangeRate ?? undefined;
        const kept: { usd?: number; lbp?: number } | undefined = v.data
          .keptChange
          ? {
              usd: v.data.keptChange.kept_change_usd,
              lbp: v.data.keptChange.kept_change_lbp,
            }
          : undefined;

        const userId = auth.userId ?? 1;
        const refundId = txnService.refundTransaction(
          v.data.transactionId,
          userId,
          {
            refundLegs: legs,
            refundUnitExtras: unitExtras,
            exchangeRate: rate,
            keptChange: kept,
            addedChange: v.data.addedChange ?? undefined,
            refundDiscount: v.data.refundDiscount,
            refundExtra: v.data.refundExtra,
            // LIRA-388: the actor's role is derived server-side from userId
            // (TransactionService falls back to the user row), so the IPC,
            // REST and offline bindings pass identical arguments (T110).
          },
        );
        audit(e.sender.id, {
          action: "refund",
          entity_type: "transaction",
          entity_id: String(id),
          summary: `Refunded transaction #${id}`,
          metadata: {
            refundId,
            refundLegs: legs,
            refundUnitExtras: unitExtras,
            exchangeRate: rate,
            keptChange: kept,
            addedChange: v.data.addedChange ?? undefined,
            refundDiscount: v.data.refundDiscount ?? undefined,
            refundExtra: v.data.refundExtra ?? undefined,
          },
        });
        return { success: true, refundId };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  /**
   * Void every non-voided member of a multi-unit split checkout in ONE
   * transaction (CARRIER_LEGS_VOID_ASYMMETRY.md, design B+). A single void
   * of one member alone is refused by `transactions:void`/`transactions:refund`
   * above — this is the only legitimate way to reverse one.
   */
  ipcMain.handle("transactions:void-checkout-group", (e, data: unknown) => {
    try {
      const auth = requireRole(e.sender.id, ["admin"]);
      if (!auth.ok) throw new Error(auth.error ?? "Admin access required");
      const v = validatePayload(VoidCheckoutGroupSchema, data);
      if (!v.ok) return { success: false, error: v.error };
      const userId = auth.userId ?? 1;
      const result = txnService.voidCheckoutGroup(v.data.groupId, userId);
      audit(e.sender.id, {
        action: "void",
        entity_type: "transaction_group",
        entity_id: v.data.groupId,
        summary: `Voided checkout group ${v.data.groupId} (${result.memberCount} units)`,
        metadata: {
          memberCount: result.memberCount,
          voidedTransactionIds: result.voidedTransactionIds,
          reversalIds: result.reversalIds,
        },
      });
      return { success: true, ...result };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  /**
   * LIRA-201c (OWNER_NOTES_REMAINING_BUILD.md #11-C) — void every item in a
   * customer-session basket, plus its pooled cash leg(s) and pooled debt
   * (Session Debt / CREDIT_DEPOSIT), in ONE db transaction. Replaces the
   * "Basket item — see admin to reverse" dead end — a bare
   * `transactions:void`/`transactions:refund` on a session-linked row is
   * refused by the repository guard; this is now the only legitimate way to
   * reverse one. Mirrors `transactions:void-checkout-group` immediately
   * above (rule 14).
   */
  ipcMain.handle("transactions:void-session-basket", (e, data: unknown) => {
    try {
      const auth = requireRole(e.sender.id, ["admin"]);
      if (!auth.ok) throw new Error(auth.error ?? "Admin access required");
      const v = validatePayload(SessionBasketReversalSchema, data);
      if (!v.ok) return { success: false, error: v.error };
      const userId = auth.userId ?? 1;
      const result = txnService.voidSessionBasket(v.data.sessionId, userId);
      audit(e.sender.id, {
        action: "void",
        entity_type: "session_basket",
        entity_id: String(v.data.sessionId),
        summary: `Voided session basket #${v.data.sessionId} (${result.itemCount} items)`,
        metadata: {
          itemCount: result.itemCount,
          reversedTransactionIds: result.reversedTransactionIds,
          reversalIds: result.reversalIds,
        },
      });
      return { success: true, ...result };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  /** Same shape as `transactions:void-session-basket` (rule 14) but keeps
   *  every original item ACTIVE and creates a REFUND row per item. */
  ipcMain.handle("transactions:refund-session-basket", (e, data: unknown) => {
    try {
      const auth = requireRole(e.sender.id, ["admin"]);
      if (!auth.ok) throw new Error(auth.error ?? "Admin access required");
      const v = validatePayload(SessionBasketReversalSchema, data);
      if (!v.ok) return { success: false, error: v.error };
      const userId = auth.userId ?? 1;
      const result = txnService.refundSessionBasket(v.data.sessionId, userId);
      audit(e.sender.id, {
        action: "refund",
        entity_type: "session_basket",
        entity_id: String(v.data.sessionId),
        summary: `Refunded session basket #${v.data.sessionId} (${result.itemCount} items)`,
        metadata: {
          itemCount: result.itemCount,
          reversedTransactionIds: result.reversedTransactionIds,
          reversalIds: result.reversalIds,
        },
      });
      return { success: true, ...result };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  /**
   * LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §3/§7) — refund ONE (or,
   * with saleItemId omitted on a SALE member, every remaining) line of a
   * customer-session basket item, in ONE db transaction. The item-level
   * sibling of transactions:refund-session-basket immediately above (same
   * admin-only gate, rule 14) — that channel reverses the WHOLE basket;
   * this one reverses a single sold item, reducing the basket's outstanding
   * account charge first and handing back only the remainder (owner
   * decisions, SESSION_ITEM_REFUND_PLAN.md §9). userId always comes from
   * the authenticated session, never the client payload (rule 19c).
   */
  ipcMain.handle(
    "transactions:refund-session-basket-item",
    (e, data: unknown) => {
      try {
        const auth = requireRole(e.sender.id, ["admin"]);
        if (!auth.ok) throw new Error(auth.error ?? "Admin access required");
        const v = validatePayload(SessionItemRefundSchema, data);
        if (!v.ok) return { success: false, error: v.error };
        const userId = auth.userId ?? 1;
        const result = txnService.refundSessionBasketItem({
          ...v.data,
          userId,
        });
        audit(e.sender.id, {
          action: "refund",
          entity_type: "session_basket_item",
          entity_id: String(v.data.transactionId),
          summary: `Refunded session #${v.data.sessionId} item (txn #${v.data.transactionId})`,
          metadata: {
            sessionId: v.data.sessionId,
            transactionId: v.data.transactionId,
            saleItemId: v.data.saleItemId,
            quantity: v.data.quantity,
            refundTransactionId: result.refundTransactionId,
            itemAmountUsd: result.itemAmountUsd,
            itemAmountLbp: result.itemAmountLbp,
            accountReductionUsd: result.accountReductionUsd,
            accountReductionLbp: result.accountReductionLbp,
            remainderUsd: result.remainderUsd,
            remainderLbp: result.remainderLbp,
          },
        });
        return { success: true, ...result };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  /**
   * Read-only preview for the item-refund form's pre-fill (the account
   * reduction + default proportional legs), same admin-only gate as the
   * write path immediately above. TransactionService.getSessionItemRefundPreview
   * already wraps its own success/error envelope (mirrors SalesService
   * .getRefundPreview, LIRA-231), so the handler forwards it as-is.
   *
   * Round-2 finding #10b (LOW) — this handler had no try/catch at all
   * (every other handler in this file does — electron-app/CLAUDE.md's
   * checklist: "Wrap every handler in try-catch"). The service call itself
   * already self-catches, but `requireRole`/`validatePayload` do not carry
   * a documented never-throws contract, so an unexpected error from either
   * would have propagated as an unhandled IPC rejection instead of the
   * `{ success: false, error }` envelope every other failure mode here
   * returns.
   */
  ipcMain.handle(
    "transactions:session-basket-item-refund-preview",
    (e, data: unknown) => {
      try {
        const v = validatePayload(SessionItemRefundPreviewSchema, data);
        if (!v.ok) return { success: false, error: v.error };
        const auth = requireRole(e.sender.id, ["admin"]);
        if (!auth.ok) return { success: false, error: auth.error };
        return txnService.getSessionItemRefundPreview(v.data);
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // ==================== ANALYTICS ====================

  /** Daily summary for a given date */
  ipcMain.handle("transactions:daily-summary", (_e, date: string) => {
    return txnService.getDailySummary(date);
  });

  /** Debt aging buckets for a client */
  ipcMain.handle("transactions:debt-aging", (_e, clientId: number) => {
    return txnService.getClientDebtAging(clientId);
  });

  /** All clients with overdue debts */
  ipcMain.handle("transactions:overdue-debts", () => {
    return txnService.getOverdueDebts();
  });

  /** Revenue breakdown by module/type for a date range */
  ipcMain.handle(
    "transactions:revenue-by-type",
    (_e, from: string, to: string) => {
      return txnService.getRevenueByType(from, to);
    },
  );

  /** Revenue breakdown by user for a date range */
  ipcMain.handle(
    "transactions:revenue-by-user",
    (_e, from: string, to: string) => {
      return txnService.getRevenueByUser(from, to);
    },
  );

  // ==================== REPORTING ====================

  const reportingService = getReportingService();

  /** Daily summaries for a date range (multi-day) */
  ipcMain.handle("reports:daily-summaries", (_e, from: string, to: string) => {
    return reportingService.getDailySummaries(from, to);
  });

  /** Full client transaction history with running balance + debt aging */
  ipcMain.handle(
    "reports:client-history",
    (_e, clientId: number, limit?: number) => {
      return reportingService.getClientHistory(clientId, limit);
    },
  );

  /** Revenue by module/type for a date range */
  ipcMain.handle(
    "reports:revenue-by-module",
    (_e, from: string, to: string) => {
      return reportingService.getRevenueByModule(from, to);
    },
  );

  /** All overdue debts */
  ipcMain.handle("reports:overdue-debts", () => {
    return reportingService.getOverdueDebts();
  });
}
