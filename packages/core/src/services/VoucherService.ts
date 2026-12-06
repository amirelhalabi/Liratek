/**
 * Voucher Service
 *
 * Business logic layer for voucher (gift card) operations.
 * Uses VoucherRepository for data access and DebtRepository (via the repo) for
 * partial-redemption credit deposits.
 */

import {
  paymentAdjustmentRefusal,
  anyPositiveAmount,
} from "./paymentAdjustmentPolicy.js";
import {
  VoucherRepository,
  getVoucherRepository,
  type UsdLbp,
  type VoucherEntity,
  type VoucherFilters,
} from "../repositories/VoucherRepository.js";
import type {
  VoucherCancelInput,
  VoucherPaymentLegInput,
} from "../validators/voucher.js";
import { getClientRepository } from "../repositories/ClientRepository.js";
import { voucherLogger } from "../utils/logger.js";

// =============================================================================
// Types
// =============================================================================

export interface CreateVoucherInput {
  clientId: number;
  amount: number;
  currency?: string;
  expiryDate?: string | null;
  note?: string | null;
  /** LIRA-366 — the cashier's typed note; wins over `note`. */
  typedNote?: string;
  /** LIRA-339 — the tender legs; omitted → one CASH leg for the face value. */
  payments?: VoucherPaymentLegInput[];
  /** The cashier's tender rate (LBP per USD). */
  exchange_rate?: number;
  /** Optional back-time, same rule as Hold Money. */
  transaction_time?: string;
  /** LIRA-365 — a discount on the sale, in the voucher's currency. */
  discount_amount?: number;
  /** LIRA-412 — an Extra on top of the face value, per currency. */
  extra_usd?: number;
  extra_lbp?: number;
}

export interface VoucherResult {
  success: boolean;
  voucher?: VoucherEntity;
  /** LIRA-339 — the VOUCHER_SALE / VOUCHER_CANCEL row written. */
  transactionId?: number;
  error?: string;
}

export interface VoucherCancelResult extends VoucherResult {
  /** What went back: the cash part through the payout legs, the on-account
   *  part to the customer's account. */
  refunded?: { cash: UsdLbp; toAccount: UsdLbp };
}

export interface VoucherListResult {
  success: boolean;
  vouchers?: VoucherEntity[];
  error?: string;
}

/** A GIFT_CARD payment leg to redeem against a transaction. */
export interface VoucherRedemptionLine {
  code: string;
  amount: number;
}

// =============================================================================
// Voucher Service Class
// =============================================================================

export class VoucherService {
  private repo: VoucherRepository;

  constructor(repo?: VoucherRepository) {
    this.repo = repo ?? getVoucherRepository();
  }

  // ---------------------------------------------------------------------------
  // Create
  // ---------------------------------------------------------------------------

  createVoucher(input: CreateVoucherInput, createdBy: number): VoucherResult {
    try {
      // LIRA-412 (FR-004): the owner's discount switch.
      const adjustmentRefusal = paymentAdjustmentRefusal({
        hasDiscount: anyPositiveAmount(input.discount_amount),
        hasExtra: anyPositiveAmount(input.extra_usd, input.extra_lbp),
      });
      if (adjustmentRefusal)
        return { success: false, error: adjustmentRefusal };
      if (!input.clientId) {
        return { success: false, error: "A client is required" };
      }
      if (!input.amount || input.amount <= 0) {
        return { success: false, error: "Amount must be greater than zero" };
      }

      const client = getClientRepository().findById(input.clientId);
      if (!client) {
        return { success: false, error: "Client not found" };
      }

      if (input.expiryDate) {
        const expiry = new Date(input.expiryDate);
        if (isNaN(expiry.getTime())) {
          return { success: false, error: "Invalid expiry date" };
        }
      }

      const code = this.repo.generateUniqueCode();
      const { voucher, transactionId } = this.repo.sellVoucher(
        {
          code,
          client_id: client.id,
          client_name: client.full_name,
          client_phone: client.phone_number ?? null,
          amount: input.amount,
          currency_code: input.currency ?? "USD",
          expiry_date: input.expiryDate ?? null,
          // LIRA-366: the typed note is the voucher's note (a snapshot).
          note: input.typedNote ?? input.note ?? null,
          created_by: createdBy,
          discount_amount: input.discount_amount,
          // LIRA-412 — the Extra (validated again in the repository).
          extra_usd: input.extra_usd,
          extra_lbp: input.extra_lbp,
        },
        input.payments ?? [],
        {
          exchangeRate: input.exchange_rate,
          transactionTime: input.transaction_time,
        },
      );

      voucherLogger.info(
        {
          voucherId: voucher.id,
          code: voucher.code,
          clientId: client.id,
          transactionId,
        },
        `Voucher ${voucher.code} sold (${voucher.amount} ${voucher.currency_code})`,
      );
      return { success: true, voucher, transactionId };
    } catch (error) {
      voucherLogger.error({ error, input }, "createVoucher failed");
      return { success: false, error: (error as Error).message };
    }
  }

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  /**
   * `day` is the CLIENT's own local calendar day (`YYYY-MM-DD`) — see
   * `VoucherRepository.withEffectiveStatus`'s doc for why the server's own
   * day is untrustworthy on web. Optional; falls back to the server's own
   * `localDay()`.
   */
  getVouchers(filters: VoucherFilters = {}, day?: string): VoucherListResult {
    try {
      const vouchers = this.repo.getAll(filters, day);
      return { success: true, vouchers };
    } catch (error) {
      voucherLogger.error({ error, filters }, "getVouchers failed");
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Look up a voucher by code and report whether it can currently be redeemed.
   * Used by the checkout UI for live validation. `day` is the CLIENT's own
   * local calendar day — see `getVouchers`' doc above.
   */
  validateVoucher(code: string, day?: string): VoucherResult {
    try {
      const normalized = (code || "").trim().toUpperCase();
      if (!normalized) {
        return { success: false, error: "Enter a voucher code" };
      }
      const voucher = this.repo.getByCode(normalized, day);
      if (!voucher) {
        return { success: false, error: "Voucher not found" };
      }
      if (voucher.status === "cancelled") {
        return { success: false, error: "Voucher has been cancelled" };
      }
      if (voucher.status === "redeemed") {
        return { success: false, error: "Voucher has already been redeemed" };
      }
      if (voucher.status === "expired") {
        return { success: false, error: "Voucher has expired" };
      }
      return { success: true, voucher };
    } catch (error) {
      voucherLogger.error({ error, code }, "validateVoucher failed");
      return { success: false, error: (error as Error).message };
    }
  }

  // ---------------------------------------------------------------------------
  // Cancel
  // ---------------------------------------------------------------------------

  /**
   * LIRA-339 — cancel a pending voucher and refund its sale, leg by leg
   * (`VoucherRepository.cancelWithRefund`). `input` is `{}` when the caller
   * sent nothing: the cash part is then refunded in cash.
   */
  cancelVoucher(
    id: number,
    input: VoucherCancelInput,
    cancelledBy: number,
  ): VoucherCancelResult {
    try {
      // Stored status, not the effective one: an expired-but-pending
      // voucher is still refundable.
      const existing = this.repo.findById(id);
      if (!existing) {
        return { success: false, error: "Voucher not found" };
      }
      if (existing.status !== "pending") {
        return {
          success: false,
          error: `Only pending vouchers can be cancelled (this one is ${existing.status})`,
        };
      }
      const { voucher, transactionId, refunded } = this.repo.cancelWithRefund(
        id,
        input.payments ?? [],
        {
          cancelledBy,
          exchangeRate: input.exchange_rate,
          clientDay: input.client_day,
        },
      );
      voucherLogger.info(
        { voucherId: id, cancelledBy, transactionId, refunded },
        `Voucher ${voucher.code} cancelled`,
      );
      return { success: true, voucher, transactionId, refunded };
    } catch (error) {
      voucherLogger.error({ error, id }, "cancelVoucher failed");
      return { success: false, error: (error as Error).message };
    }
  }
}

// =============================================================================
// Redemption helper (called inside transaction repositories)
// =============================================================================

/**
 * Redeem every GIFT_CARD payment leg against the given transaction.
 * MUST be called inside the parent db.transaction() so it rolls back together
 * with the originating sale / service / recharge / session.
 *
 * Throws on the first invalid voucher (caller's transaction rolls back).
 */
export function redeemVoucherLines(
  lines: VoucherRedemptionLine[],
  context: string,
  transactionId: number | null,
  userId: number,
  /** The CLIENT's own local calendar day — see `VoucherService.getVouchers`'
   *  doc. Optional; falls back to the server's own `localDay()`. */
  day?: string,
): void {
  const repo = getVoucherRepository();
  for (const line of lines) {
    repo.redeemByCode({
      code: line.code.trim().toUpperCase(),
      context,
      transactionId,
      userId,
      day,
    });
  }
}

// =============================================================================
// Singleton Instance
// =============================================================================

let voucherServiceInstance: VoucherService | null = null;

export function getVoucherService(): VoucherService {
  if (!voucherServiceInstance) {
    voucherServiceInstance = new VoucherService();
  }
  return voucherServiceInstance;
}

/** Reset the singleton (for testing) */
export function resetVoucherService(): void {
  voucherServiceInstance = null;
}
