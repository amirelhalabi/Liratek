/**
 * Transaction Service
 *
 * Thin service layer over TransactionRepository. Provides the public API
 * for creating, querying, voiding, and refunding unified transactions.
 */

import type { TransactionType } from "../constants/transactionTypes.js";
import {
  type CreateTransactionInput,
  type DailySummary,
  type DebtAgingBuckets,
  type OverdueDebtEntry,
  type TransactionEntity,
  type TransactionFilters,
  type TransactionWithUser,
  type VoidCheckoutGroupResult,
  type RefundLegOverride,
  type RefundUnitExtra,
  type SessionBasketReversalResult,
  type RefundSessionBasketItemInput,
  type RefundSessionBasketItemResult,
  type SessionItemRefundPreview,
  TransactionRepository,
  getTransactionRepository,
} from "../repositories/TransactionRepository.js";
import type { KeptChange } from "../repositories/moneyPosting.js";
import type {
  RefundAddedChange,
  RefundAdjustInput,
} from "../validators/transaction.js";
import logger from "../utils/logger.js";
import { refundPlanOf } from "../constants/refundKinds.js";
import { DatabaseError } from "../utils/errors.js";
import { getHoldMoneyService } from "./HoldMoneyService.js";
import { getVoucherService } from "./VoucherService.js";
import { getWarrantyService } from "./WarrantyService.js";
import { getUserRepository } from "../repositories/UserRepository.js";
import { voucherRefundLegSchema } from "../validators/voucher.js";
import { claimsRefundAdjust } from "../repositories/refundAdjust.js";
import { paymentAdjustmentRefusal } from "./paymentAdjustmentPolicy.js";

/** LIRA-413 — refused when a refund Discount / Extra reaches a page-owned
 *  reversal that has no place for it. */
export const REFUND_ADJUST_OWNED_MESSAGE =
  "A refund discount or extra is not available for this kind of entry — hand back the exact amount.";

/**
 * LIRA-413 (FR-004) — the owner's "Allow discount" / "Allow extra" switches
 * on a refund's Discount / Extra (`paymentAdjustmentRefusal`; an offline
 * replay is never refused). Throws before any write.
 */
function assertRefundAdjustAllowed(
  input: RefundAdjustInput,
  entityId: number,
): void {
  const refusal = paymentAdjustmentRefusal(claimsRefundAdjust(input));
  if (refusal) throw new DatabaseError(refusal, { entityId });
}

export class TransactionService {
  private repo: TransactionRepository;

  constructor(repo?: TransactionRepository) {
    this.repo = repo ?? getTransactionRepository();
  }

  // ---------------------------------------------------------------------------
  // Create
  // ---------------------------------------------------------------------------

  /**
   * Create a transaction. The repository stamps the current exchange rate
   * when none is provided (see TransactionRepository.snapshotExchangeRate).
   */
  createTransaction(data: CreateTransactionInput): number {
    try {
      if (data.transaction_time) {
        const txTime = new Date(data.transaction_time);
        if (isNaN(txTime.getTime())) {
          throw new Error("Invalid transaction_time format");
        }
        if (txTime > new Date()) {
          throw new Error("transaction_time cannot be in the future");
        }
      }

      return this.repo.createTransaction(data);
    } catch (error) {
      logger.error(
        { error, data },
        "TransactionService.createTransaction error",
      );
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Read
  // ---------------------------------------------------------------------------

  /** D1 — currency in/out by business date (customer-facing cash legs). */
  getCashFlowByDate(from: string, to: string) {
    try {
      return this.repo.getCashFlowByDate(from, to);
    } catch (error) {
      logger.error({ error }, "TransactionService.getCashFlowByDate error");
      throw error;
    }
  }

  getRecent(
    limit?: number,
    filters?: TransactionFilters,
  ): TransactionWithUser[] {
    try {
      return this.repo.getRecent(limit, filters);
    } catch (error) {
      logger.error({ error }, "TransactionService.getRecent error");
      return [];
    }
  }

  getById(id: number): TransactionEntity | null {
    try {
      return this.repo.findById(id);
    } catch (error) {
      logger.error({ error, id }, "TransactionService.getById error");
      return null;
    }
  }

  /** Customer-facing payment legs for a transaction (RCP-3 service receipts). */
  getCustomerFacingLegs(transactionId: number) {
    try {
      return this.repo.getCustomerFacingLegs(transactionId);
    } catch (error) {
      logger.error(
        { error, transactionId },
        "TransactionService.getCustomerFacingLegs error",
      );
      return [];
    }
  }

  /**
   * LIRA-236 — the Transactions-page refund modal's `bookedRate`/
   * `bookedRateSource` default (see `TransactionRepository.getRefundBookedRate`'s
   * own doc). Mirrors `getSessionItemRefundPreview`'s envelope (`{success:true,
   * ...}` / `{success:false, error}`), unlike `getCustomerFacingLegs` above
   * (a pre-existing, unenveloped read this ticket leaves unchanged).
   */
  getRefundBookedRate(
    transactionId: number,
  ):
    | { success: true; bookedRate: number; bookedRateSource: "sale" | "transaction" | "fallback" }
    | { success: false; error: string } {
    try {
      const result = this.repo.getRefundBookedRate(transactionId);
      return { success: true, ...result };
    } catch (error) {
      logger.error(
        { error, transactionId },
        "TransactionService.getRefundBookedRate error",
      );
      return {
        success: false,
        error: error instanceof Error ? error.message : "Failed to load booked rate",
      };
    }
  }

  getBySourceId(
    sourceTable: string,
    sourceId: number,
  ): TransactionEntity | null {
    try {
      return this.repo.getBySourceId(sourceTable, sourceId);
    } catch (error) {
      logger.error(
        { error, sourceTable, sourceId },
        "TransactionService.getBySourceId error",
      );
      return null;
    }
  }

  getByClientId(clientId: number, limit?: number): TransactionEntity[] {
    try {
      return this.repo.getByClientId(clientId, limit);
    } catch (error) {
      logger.error(
        { error, clientId },
        "TransactionService.getByClientId error",
      );
      return [];
    }
  }

  getByDateRange(
    from: string,
    to: string,
    type?: TransactionType,
  ): TransactionEntity[] {
    try {
      return this.repo.getByDateRange(from, to, type);
    } catch (error) {
      logger.error({ error }, "TransactionService.getByDateRange error");
      return [];
    }
  }

  // ---------------------------------------------------------------------------
  // Accounting Journal Operations
  // ---------------------------------------------------------------------------

  /**
   * Void a transaction: marks the original as VOIDED and creates a reversal row.
   * Returns the reversal transaction ID.
   */
  voidTransaction(id: number, userId: number): number {
    try {
      return this.repo.voidTransaction(id, userId);
    } catch (error) {
      logger.error(
        { error, id, userId },
        "TransactionService.voidTransaction error",
      );
      throw error;
    }
  }

  /**
   * Refund a sale by its sale ID. Resolves the transaction internally.
   *
   * LIRA-231: `opts.refundLegs` is the operator's chosen return-method
   * override (LIRA-078 contract, same as `refundTransaction` below) —
   * forwarded verbatim; the repository owns all validation, including the
   * session-basket refusal.
   *
   * 2026-09-26: `opts.refundUnitExtras` — the POS "Returned phones"
   * per-unit defective/warranty-override flags — rides alongside it,
   * forwarded verbatim (same as `refundTransaction`'s own field below).
   */
  refundBySaleId(
    saleId: number,
    userId: number,
    opts?: {
      refundLegs?: RefundLegOverride[];
      refundUnitExtras?: RefundUnitExtra[];
      /** LIRA-236 — forwarded verbatim; see `TransactionRepository
       *  .refundBySaleId`'s own doc. */
      exchangeRate?: number;
      /** Owner decision 2026-10-07 — refund kept change, forwarded. */
      keptChange?: KeptChange;
      /** LIRA-342 — the customer gives money back, forwarded verbatim. */
      addedChange?: RefundAddedChange;
      /** LIRA-413 — refund Discount / Extra, forwarded verbatim. */
      refundDiscount?: RefundAdjustInput["refundDiscount"];
      refundExtra?: RefundAdjustInput["refundExtra"];
    },
  ): number {
    try {
      assertRefundAdjustAllowed(opts ?? {}, saleId);
      return this.repo.refundBySaleId(saleId, userId, opts);
    } catch (error) {
      logger.error(
        { error, saleId, userId },
        "TransactionService.refundBySaleId error",
      );
      throw error;
    }
  }

  /**
   * Create a refund for a transaction. Original stays ACTIVE.
   *
   * LIRA-078: `opts.refundLegs` lets the operator choose the return
   * method(s) instead of always mirroring the original payment legs —
   * validated by the repository to net to the SAME per-currency total as the
   * original (method-override only, see TransactionRepository's money
   * contract doc). Omit for the pre-existing default-reversal behavior.
   *
   * LIRA-143 phase 5: `opts.refundUnitExtras` rides alongside `refundLegs` on
   * the SAME call (rule 16 — one IPC/REST payload, no follow-up call) —
   * per-unit defective/warranty-override flags applied as the sale's units
   * flip back to IN_STOCK. Forwarded verbatim to the repository, which
   * validates it against the sale being refunded
   * (`_validateRefundUnitExtras`) — this service adds no logic of its own.
   *
   * Returns the refund transaction ID.
   */
  refundTransaction(
    id: number,
    userId: number,
    opts?: {
      refundLegs?: RefundLegOverride[];
      refundUnitExtras?: RefundUnitExtra[];
      /** LIRA-236 — forwarded verbatim; see `TransactionRepository
       *  .refundTransaction`'s own doc. */
      exchangeRate?: number;
      /** Owner decision 2026-10-07 — refund kept change, forwarded
       *  verbatim; the repository checks it (`resolveKeptChange`). */
      keptChange?: KeptChange;
      /** LIRA-342 — the customer gives money back during the refund,
       *  forwarded verbatim; the repository checks it. */
      addedChange?: RefundAddedChange;
      /** LIRA-413 — refund Discount / Extra, forwarded verbatim; the
       *  repository checks it, the Settings switches are checked here. */
      refundDiscount?: RefundAdjustInput["refundDiscount"];
      refundExtra?: RefundAdjustInput["refundExtra"];
      /** LIRA-388 — the caller's role, for an owner that checks it itself
       *  (the warranty claim). Omitted → read from the user record. */
      actorRole?: string;
    },
  ): number {
    try {
      assertRefundAdjustAllowed(opts ?? {}, id);
      return this._refundByOwner(id, userId, opts ?? {});
    } catch (error) {
      logger.error(
        { error, id, userId },
        "TransactionService.refundTransaction error",
      );
      throw error;
    }
  }

  /**
   * LIRA-388 — the ONE refund entry point both transports reach
   * (`transactions:refund`, `POST /api/transactions/:id/refund`, the offline
   * binding). Core's single classification (`refundPlanOf`) names who
   * reverses the row; page-owned reversals are INVOKED, never re-implemented
   * (rule 14). Returns the reversal row's id; throws on a refusal.
   */
  private _refundByOwner(
    id: number,
    userId: number,
    opts: Parameters<TransactionService["refundTransaction"]>[2] & object,
  ): number {
    const original = this.repo.findById(id);
    if (!original) return this.repo.refundTransaction(id, userId, opts);
    const plan = refundPlanOf(original);
    const hasLegs = (opts.refundLegs?.length ?? 0) > 0;
    // LIRA-413 — a page-owned reversal (hold pickup, voucher, warranty)
    // never reads a refund Discount / Extra: refuse it rather than drop it
    // silently (rule 23).
    if (plan.owner && plan.owner !== "generic") {
      const claims = claimsRefundAdjust(opts);
      if (claims.hasDiscount || claims.hasExtra) {
        throw new DatabaseError(REFUND_ADJUST_OWNED_MESSAGE, { entityId: id });
      }
    }
    switch (plan.owner) {
      case undefined:
        // kind "none": let the repository give its own refusal (reversal
        // row, structural type) — one message source.
        return this.repo.refundTransaction(id, userId, opts);
      case "generic": {
        if (plan.kind === "confirm" && hasLegs) {
          throw new DatabaseError(
            "This entry is reversed exactly as it was written — choosing a return method is not supported for it",
            { entityId: id },
          );
        }
        return this.repo.refundTransaction(id, userId, {
          ...opts,
          allowOwnedRefund: true,
        });
      }
      case "holdPickup": {
        const pickup = getHoldMoneyService().getPickupByTransactionId(id);
        if (!pickup) {
          throw new DatabaseError("This pickup was not found", {
            entityId: id,
          });
        }
        const res = getHoldMoneyService().voidPickup(pickup.id, userId);
        if (!res.success) {
          throw new DatabaseError(res.error ?? "Could not void the pickup", {
            entityId: id,
          });
        }
        return res.id ?? id;
      }
      case "voucher": {
        const res = getVoucherService().cancelVoucher(
          original.source_id,
          {
            // The refund window's lines in the Vouchers page's own leg
            // shape, checked by its own schema (a method a voucher cannot
            // be paid back with is refused there, not here).
            payments: hasLegs
              ? voucherRefundLegSchema.array().parse(
                  opts.refundLegs!.map((l) => ({
                    method: l.method,
                    currency_code: l.currencyCode,
                    amount: l.amount,
                  })),
                )
              : undefined,
            exchange_rate: opts.exchangeRate,
          },
          userId,
        );
        if (!res.success) {
          throw new DatabaseError(res.error ?? "Could not cancel the voucher", {
            entityId: id,
          });
        }
        return res.transactionId ?? id;
      }
      case "warranty": {
        const role =
          opts.actorRole ??
          (getUserRepository().findById(userId) as { role?: string } | null)
            ?.role ??
          "staff";
        const res = getWarrantyService().voidClaim(
          { claim_id: original.source_id },
          { userId, role },
        );
        if (!res.success) {
          throw new DatabaseError(res.error, { entityId: id });
        }
        return id;
      }
    }
  }

  /**
   * Void every non-voided member of a multi-unit split checkout in ONE
   * transaction (CARRIER_LEGS_VOID_ASYMMETRY.md, design B+). A single void
   * of one member alone is blocked by the repository guard — see
   * voidTransaction/refundTransaction.
   */
  voidCheckoutGroup(groupId: string, userId: number): VoidCheckoutGroupResult {
    try {
      return this.repo.voidCheckoutGroup(groupId, userId);
    } catch (error) {
      logger.error(
        { error, groupId, userId },
        "TransactionService.voidCheckoutGroup error",
      );
      throw error;
    }
  }

  /**
   * LIRA-201c (OWNER_NOTES_REMAINING_BUILD.md #11-C) — void every item in a
   * customer-session basket, plus the basket's pooled cash leg(s) and pooled
   * debt (Session Debt / CREDIT_DEPOSIT), in ONE db transaction. Replaces
   * the dead-end "Basket item — see admin to reverse" cell: this is now the
   * one legitimate way to reverse a basket member (a bare
   * voidTransaction/refundTransaction on a session-linked row is refused by
   * the repository guard — see TransactionRepository._assertReversible).
   */
  voidSessionBasket(
    sessionId: number,
    userId: number,
  ): SessionBasketReversalResult {
    try {
      return this.repo.voidSessionBasket(sessionId, userId);
    } catch (error) {
      logger.error(
        { error, sessionId, userId },
        "TransactionService.voidSessionBasket error",
      );
      throw error;
    }
  }

  /**
   * Same shape as {@link voidSessionBasket} (rule 14) but keeps every
   * original item ACTIVE and creates a REFUND row per item, matching
   * refundTransaction's own accounting.
   */
  refundSessionBasket(
    sessionId: number,
    userId: number,
  ): SessionBasketReversalResult {
    try {
      return this.repo.refundSessionBasket(sessionId, userId);
    } catch (error) {
      logger.error(
        { error, sessionId, userId },
        "TransactionService.refundSessionBasket error",
      );
      throw error;
    }
  }

  /**
   * LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §3/§7) — thin passthrough
   * to `TransactionRepository.refundSessionBasketItem` (rethrow pattern,
   * matching `voidSessionBasket`/`refundSessionBasket` immediately above —
   * the IPC handler / REST route own the try/catch-into-envelope + audit).
   */
  refundSessionBasketItem(
    input: RefundSessionBasketItemInput,
  ): RefundSessionBasketItemResult {
    try {
      assertRefundAdjustAllowed(input, input.transactionId);
      return this.repo.refundSessionBasketItem(input);
    } catch (error) {
      logger.error(
        { error, input },
        "TransactionService.refundSessionBasketItem error",
      );
      throw error;
    }
  }

  /**
   * Read-only preview for the item-refund form's pre-fill. Mirrors
   * `SalesService.getRefundPreview`'s (LIRA-231) own success/error envelope,
   * fields spread flat alongside `success` — wrapped HERE at the service
   * layer rather than by the caller, so both transports' handlers can
   * return this value directly with no extra try/catch of their own (same
   * shape `sales:refund-preview` / `GET /:id/refund-preview` already
   * depend on).
   */
  getSessionItemRefundPreview(input: {
    sessionId: number;
    transactionId: number;
    saleItemId?: number;
    quantity?: number;
    /** LIRA-236 — forwarded verbatim; see `TransactionRepository
     *  .getSessionItemRefundPreview`'s own doc. */
    exchangeRate?: number;
  }):
    | (SessionItemRefundPreview & { success: true })
    | { success: false; error: string } {
    try {
      const preview = this.repo.getSessionItemRefundPreview(input);
      return { success: true, ...preview };
    } catch (error) {
      logger.error(
        { error, input },
        "TransactionService.getSessionItemRefundPreview error",
      );
      return {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to load session item refund preview",
      };
    }
  }

  // ---------------------------------------------------------------------------
  // Analytics
  // ---------------------------------------------------------------------------

  getDailySummary(date: string): DailySummary {
    try {
      return this.repo.getDailySummary(date);
    } catch (error) {
      logger.error({ error, date }, "TransactionService.getDailySummary error");
      return {
        date,
        total_usd: 0,
        total_lbp: 0,
        by_type: [],
        void_count: 0,
        void_usd: 0,
        void_lbp: 0,
      };
    }
  }

  getClientDebtAging(clientId: number): DebtAgingBuckets {
    try {
      return this.repo.getClientDebtAging(clientId);
    } catch (error) {
      logger.error(
        { error, clientId },
        "TransactionService.getClientDebtAging error",
      );
      return {
        client_id: clientId,
        current: { usd: 0, lbp: 0 },
        days_31_60: { usd: 0, lbp: 0 },
        days_61_90: { usd: 0, lbp: 0 },
        over_90: { usd: 0, lbp: 0 },
      };
    }
  }

  getOverdueDebts(): OverdueDebtEntry[] {
    try {
      return this.repo.getOverdueDebts();
    } catch (error) {
      logger.error({ error }, "TransactionService.getOverdueDebts error");
      return [];
    }
  }

  getRevenueByType(
    from: string,
    to: string,
  ): Array<{
    type: string;
    count: number;
    total_usd: number;
    total_lbp: number;
  }> {
    try {
      return this.repo.getRevenueByType(from, to);
    } catch (error) {
      logger.error({ error }, "TransactionService.getRevenueByType error");
      return [];
    }
  }

  getRevenueByUser(
    from: string,
    to: string,
  ): Array<{
    user_id: number;
    username: string;
    count: number;
    total_usd: number;
    total_lbp: number;
  }> {
    try {
      return this.repo.getRevenueByUser(from, to);
    } catch (error) {
      logger.error({ error }, "TransactionService.getRevenueByUser error");
      return [];
    }
  }
}

// =============================================================================
// Singleton Instance
// =============================================================================

let transactionServiceInstance: TransactionService | null = null;

export function getTransactionService(): TransactionService {
  if (!transactionServiceInstance) {
    transactionServiceInstance = new TransactionService();
  }
  return transactionServiceInstance;
}

/** Reset the singleton (for testing) */
export function resetTransactionService(): void {
  transactionServiceInstance = null;
}
