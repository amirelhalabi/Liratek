import { paymentAdjustmentRefusal, anyPositiveAmount } from "./paymentAdjustmentPolicy.js";
import { isOfflineReplay } from "../db/replayGuard.js";
import {
  MAINTENANCE_ALREADY_PAID_ERROR,
  MaintenanceRepository,
  MaintenanceRow,
  MaintenanceJob,
  MaintenancePaymentLine,
  MaintenancePartInput,
  MaintenancePartRow,
  MaintenanceStatusHistoryRow,
} from "../repositories/MaintenanceRepository.js";
import { WARRANTY_JOB_NOT_CHARGEABLE_ERROR } from "../repositories/MaintenanceRepository.js";
import { getWarrantyService } from "./WarrantyService.js";
import { addMonthsIso } from "../utils/dates.js";
import { clientDay } from "../utils/requestDay.js";
import { toErrorString } from "../utils/errors.js";
import { maintenanceLogger } from "../utils/logger.js";
import {
  normalizeMaintenancePhone,
  maintenanceDiscountOf,
  maintenanceExtraInJobCurrency,
  MAINTENANCE_EXTRA_CURRENCY_MESSAGE,
  maintenancePartnerProblem,
} from "../validators/maintenance.js";
import {
  hasExtraCharge,
  DISCOUNT_AND_EXTRA_MESSAGE,
  EXTRA_ON_SESSION_ITEM_MESSAGE,
} from "../validators/common.js";

/** LIRA-403 — a charged repair keeps its partner switch, like its amounts. */
export const MAINTENANCE_PARTNER_LOCKED_ERROR =
  "Cannot change the partner of a paid repair while its transaction is still active — refund it first.";

/**
 * A jobs-list row with its attached parts (LIRA-176 phase 6). `parts` is
 * always an array — `[]` when the job has none — never `undefined`, so
 * consumers don't need an extra null-check.
 */
export interface MaintenanceJobWithParts extends MaintenanceRow {
  parts: MaintenancePartRow[];
}

export interface SaveJobParams {
  id?: number;
  /** LIRA-296 — the repair's own warranty (months, 0–60; null clears it;
   *  omitted leaves it). Stamped as an end day at Delivered_Paid. */
  warranty_months?: number | null;
  /** LIRA-296 (rule 27) — the shop's own day; the repair warranty starts on
   *  it. Omitted: `clientDay()`. */
  client_day?: string;
  client_id?: number | null;
  client_name?: string | null;
  client_phone?: string | null;
  device_name: string;
  issue_description?: string | null;
  cost_usd?: number;
  price_usd?: number;
  cost_lbp?: number;
  price_lbp?: number;
  discount_usd?: number;
  final_amount_usd?: number;
  final_amount_lbp?: number;
  /** Job pricing currency: "USD" or "LBP". Defaults to "USD". */
  currency?: string;
  paid_usd?: number;
  paid_lbp?: number;
  exchange_rate?: number;
  status?: string;
  paid_by?: string;
  note?: string | null;
  /** Split-method payment lines (from CheckoutModal) */
  payments?: MaintenancePaymentLine[];
  change_given_usd?: number;
  change_given_lbp?: number;
  /** T3 keep-change (KC-3): kept change per currency → profit stamp. */
  kept_change_usd?: number;
  kept_change_lbp?: number;
  /** LIRA-319: the extra charged on top of the checkout total, in the job's
   *  currency. Joins the MAINTENANCE row's amount (never its profit) and is
   *  stamped on its `extra_usd`/`extra_lbp`. */
  extra_usd?: number;
  extra_lbp?: number;
  transaction_time?: string;
  /**
   * Session-basket deferred payment mode. When true, the job + its unified
   * transaction are created but the customer-cash drawer post, change, and debt
   * are skipped — the basket recorder owns the customer payment and back-fills
   * the job's paid state. Non-session callers leave this falsy → unchanged.
   */
  deferPayment?: boolean;
  /** LIRA-329 — the session whose basket paid for this job. Server-injected
   *  by `SessionCheckoutService` (like `deferPayment`), never on the wire. */
  paid_in_session?: number;
  /**
   * LIRA-176 phase 4 — attached parts (always USD-priced/costed). `undefined`
   * means "leave the job's parts untouched" (see
   * `MaintenanceRepository.syncParts`'s doc comment) — NEVER default this to
   * `[]` anywhere on this path, or a legacy/status-only resave would wipe a
   * job's parts and leak stock.
   */
  parts?: MaintenancePartInput[];
  /** Bypass the stock-availability guard in `syncParts` (rare/admin override). */
  allowOutOfStock?: boolean;
  /** LIRA-403 — the partner switch: 'FOR' (done for the partner, who owes
   *  the full price), 'VIA' (an outside technician does it; the shop owes
   *  them the labour cost), null (customer job). Omitted = leave the job's
   *  stored value. */
  partner_mode?: "FOR" | "VIA" | null;
  partner_id?: number | null;
}

export class MaintenanceService {
  private repo: MaintenanceRepository;

  constructor(repo?: MaintenanceRepository) {
    this.repo = repo ?? new MaintenanceRepository();
  }

  /**
   * Save (create or update) a maintenance job.
   *
   * `actorUserId` (LIRA-246a) is the user performing this save — the CALLER
   * (IPC handler / REST route) resolves it from the session/JWT and passes
   * it here explicitly; it is NEVER read off `params`, so a client cannot
   * claim to be someone else. Threaded down to
   * `MaintenanceRepository.createJob`/`updateJob`, which stamp it on the
   * `maintenance_status_history` row this save appends.
   */
  saveJob(
    params: SaveJobParams,
    actorUserId?: number | null,
  ): {
    success: boolean;
    id?: number;
    error?: string;
  } {
    try {
      if (params.transaction_time) {
        const txTime = new Date(params.transaction_time);
        if (isNaN(txTime.getTime())) {
          throw new Error("Invalid transaction_time format");
        }
        if (txTime > new Date()) {
          throw new Error("transaction_time cannot be in the future");
        }
      }

      // LIRA-319: the extra rules both transports share, checked before any
      // write (the schema refuses the same; the session basket calls this
      // method without it). The cap needs the parts total and is checked in
      // `processPayments`.
      if ((params.extra_usd ?? 0) < 0 || (params.extra_lbp ?? 0) < 0) {
        throw new Error("The extra can't be negative.");
      }
      if (hasExtraCharge(params)) {
        if (params.deferPayment === true) {
          throw new Error(EXTRA_ON_SESSION_ITEM_MESSAGE);
        }
        if (maintenanceDiscountOf(params) > 0) {
          throw new Error(DISCOUNT_AND_EXTRA_MESSAGE);
        }
        if (!maintenanceExtraInJobCurrency(params)) {
          throw new Error(MAINTENANCE_EXTRA_CURRENCY_MESSAGE);
        }
      }

      return this.repo.withTransaction(() => {
        // Client resolution — owner decision 2026-10-06: "the phone field
        // is what gets saved".
        //  1. A client picked from the search (`client_id`, rule 11) wins.
        //  2. A typed phone links the existing client with that phone, or
        //     creates a new client with the typed name + phone
        //     (`findOrCreateClient`). Never matched by name — that linked a
        //     different person who shared a name and dropped the phone.
        //  3. No phone: a walk-in — no link, the name stays free text on the
        //     job (LIRA-246c).
        let clientId = params.client_id ?? null;
        const typedPhone = normalizeMaintenancePhone(params.client_phone);

        // LIRA-263: a resave of an EXISTING job keeps its client link when
        // the operator didn't touch the client. The page never sends
        // `client_id` on a draft edit or a status transition, and sends the
        // phone BLANK when it is unchanged (the reopened job's phone field is
        // the job's own phone, else the linked client's stored number). So "untouched" = no client_id,
        // blank phone, same name. Before LIRA-263 the first such resave
        // wrote `client_id = NULL`, unlinking the job. A changed name with no
        // phone still unlinks (the old link must not stick to a different
        // person); a typed phone re-resolves by that phone below — unless it
        // is the linked client's own number, which keeps the link as is.
        const stored = params.id ? this.repo.findById(params.id) : undefined;
        const sameName =
          (stored?.client_name ?? "").trim() ===
          (params.client_name ?? "").trim();
        if (!clientId && params.id && params.client_id === undefined) {
          if (stored?.client_id) {
            if (typedPhone) {
              const linkedPhone = normalizeMaintenancePhone(
                this.repo.getClientPhone(stored.client_id),
              );
              if (linkedPhone === typedPhone) clientId = stored.client_id;
            } else if (sameName) {
              clientId = stored.client_id;
            }
          }
        }

        if (!clientId && typedPhone) {
          try {
            clientId = this.repo.findOrCreateClient(
              params.client_name,
              typedPhone,
            );
          } catch (e) {
            maintenanceLogger.error(
              { error: e, clientName: params.client_name },
              "Auto-create client failed",
            );
          }
        }

        // Migration v194 — the phone kept on the job itself (owner decision
        // 2026-10-06: a phone typed with no name that no client owns is kept
        // on the job, never dropped). Rule: a typed phone is ALWAYS stored
        // on the job (normalised), linked client or not. A blank phone
        // writes nothing — an untouched re-save keeps the job's phone —
        // except a re-save that changed the name, which clears it, the same
        // way it drops the client link (the old phone must not stick to a
        // different person). `undefined` = leave the stored value alone.
        // LIRA-403 — the job's EFFECTIVE partner switch: what this save
        // sends, else what the job already has (status steps send neither).
        const partnerSent =
          params.partner_mode !== undefined || params.partner_id !== undefined;
        const partnerMode: "FOR" | "VIA" | null =
          params.partner_mode !== undefined
            ? (params.partner_mode ?? null)
            : stored?.partner_mode === "FOR" || stored?.partner_mode === "VIA"
              ? stored.partner_mode
              : null;
        const partnerId: number | null = partnerMode
          ? params.partner_id !== undefined
            ? (params.partner_id ?? null)
            : (stored?.partner_id ?? null)
          : null;
        const partnerProblem = maintenancePartnerProblem({
          ...params,
          partner_mode: partnerMode,
          partner_id: partnerId,
        });
        if (partnerProblem) throw new Error(partnerProblem);
        if (
          params.id &&
          stored &&
          partnerSent &&
          ((stored.partner_mode ?? null) !== partnerMode ||
            (stored.partner_id ?? null) !== partnerId) &&
          this.repo.isMoneyLocked(params.id)
        ) {
          throw new Error(MAINTENANCE_PARTNER_LOCKED_ERROR);
        }

        const jobPhone: string | null | undefined = typedPhone
          ? typedPhone
          : params.id && stored && !sameName
            ? null
            : undefined;

        // LIRA-176 phase 4, owner decision 2026-09-07 ("option 4"): parts are
        // ALWAYS USD (products only carry cost_price_usd/selling_price_usd;
        // nothing here is ever converted). Labour keeps its existing
        // job-currency columns/meaning. The frontend sends LABOUR-ONLY final
        // amounts — this service folds the parts total in before it reaches
        // the repository.
        const isLbpJob = (params.currency ?? "USD") === "LBP";
        const labourFinal = isLbpJob
          ? (params.final_amount_lbp ?? 0)
          : (params.final_amount_usd ?? 0);
        const labourCost = isLbpJob
          ? (params.cost_lbp ?? 0)
          : (params.cost_usd ?? 0);
        const labourProfit = labourFinal - labourCost;

        // Fields shared by every write on this save — final_amount_*/parts_*
        // are handled separately below since they depend on parts, which
        // aren't known (create path) or must be synced first (update path).
        const baseJobData: Omit<
          MaintenanceJob,
          | "final_amount_usd"
          | "final_amount_lbp"
          | "parts_cost_usd"
          | "parts_price_usd"
        > = {
          client_id: clientId,
          client_name: params.client_name ?? null,
          device_name: params.device_name,
          issue_description: params.issue_description ?? null,
          cost_usd: params.cost_usd ?? 0,
          price_usd: params.price_usd ?? 0,
          cost_lbp: params.cost_lbp ?? 0,
          price_lbp: params.price_lbp ?? 0,
          discount_usd: params.discount_usd ?? 0,
          currency: params.currency ?? "USD",
          paid_usd: params.paid_usd ?? 0,
          paid_lbp: params.paid_lbp ?? 0,
          exchange_rate: params.exchange_rate ?? 0,
          // "Received" mirrors the validator's own default. "In Progress"
          // (with a space) was never a valid status — the real enum value is
          // `In_Progress` — so an omitted status silently landed a job in an
          // unfilterable state.
          status: params.status ?? "Received",
          paid_by: params.paid_by ?? "CASH",
          note: params.note ?? null,
          transaction_time: params.transaction_time,
        };

        // Determine primary payment method from payment lines
        if (params.payments?.length) {
          // Use the first non-DEBT method as primary paid_by
          const primaryMethod = params.payments.find(
            (p) => p.method !== "CUSTOMER_ACCOUNT",
          );
          if (primaryMethod) {
            baseJobData.paid_by = primaryMethod.method;
          }
        }

        const defer = params.deferPayment === true;
        const isPaidStatus =
          params.status === "Delivered_Paid" || params.status === "Delivered";
        // Does this save ask to post money? (payment lines on a paid status,
        // or a session-basket deferral, whose basket then posts the legs.)
        // LIRA-403: a For-Partner repair has no payment legs — it is charged
        // (the partner billed) on the save that moves the job INTO a paid
        // status, never on a resave of an already-paid job (a notes edit,
        // a refunded job reopened), which would bill the partner again.
        const storedPaid =
          stored?.status === "Delivered_Paid" || stored?.status === "Delivered";
        const wantsToCharge =
          defer ||
          (isPaidStatus &&
            ((params.payments?.length ?? 0) > 0 ||
              (partnerMode === "FOR" && !storedPaid)));

        // LIRA-258 / D8: never charge a job twice. Checked BEFORE any write so
        // a refused save leaves the job untouched (no partial update), and so
        // a re-checkout with different amounts gets this message rather than
        // the amount-lock one. A save that posts no money (status/notes only)
        // is unaffected.
        if (params.id && wantsToCharge && this.repo.isJobCharged(params.id)) {
          throw new Error(MAINTENANCE_ALREADY_PAID_ERROR);
        }
        // LIRA-413 (FR-004): the owner's discount / extra switches — only on
        // the save that books the charge, so a status / notes edit of a job
        // saved with a discount stays possible (a switch never changes past
        // bookings). Thrown inside the transaction: nothing above commits.
        if (wantsToCharge) {
          const adjustmentRefusal = paymentAdjustmentRefusal({
            hasDiscount: anyPositiveAmount(maintenanceDiscountOf(params)),
            hasExtra: anyPositiveAmount(params.extra_usd, params.extra_lbp),
          });
          if (adjustmentRefusal) throw new Error(adjustmentRefusal);
        }
        // LIRA-296: a job opened by a live warranty claim is free for the
        // customer — its cost is the warranty's (WARRANTY_COST), never a
        // MAINTENANCE charge.
        const isWarrantyJob =
          params.id != null && this.repo.isLiveWarrantyJob(params.id);
        if (isWarrantyJob && wantsToCharge) {
          throw new Error(WARRANTY_JOB_NOT_CHARGEABLE_ERROR);
        }

        // Shared processPayments opts builder. `parts` here is a PRICE-ONLY
        // receipt snapshot (never cost/margin — see processPayments' own
        // doc), read fresh from the just-synced part rows.
        const buildPaymentOpts = (
          jobId: number,
          partsPriceUsd: number,
          partsMarginUsd: number,
        ) => ({
          currency: params.currency ?? "USD",
          finalAmount: labourFinal,
          profit: labourProfit,
          partsPriceUsd,
          partsMarginUsd,
          exchangeRate: params.exchange_rate ?? 1,
          clientId,
          clientName: params.client_name,
          clientPhone: params.client_phone,
          changeUsd: params.change_given_usd,
          changeLbp: params.change_given_lbp,
          keptChangeUsd: params.kept_change_usd,
          keptChangeLbp: params.kept_change_lbp,
          extraUsd: params.extra_usd,
          extraLbp: params.extra_lbp,
          note: params.note,
          // LIRA-185 D9: the SAME transaction_time that backdates the job
          // row (baseJobData.transaction_time above) also backdates its
          // unified transaction/payment rows, so a backdated checkout no
          // longer splits across two days (which recreated D2 for every
          // same-call checkout).
          transactionTime: params.transaction_time,
          defer,
          paidInSession: params.paid_in_session,
          deviceName: baseJobData.device_name,
          issueDescription: baseJobData.issue_description,
          parts: this.repo.getParts(jobId).map((row) => ({
            name: row.product_name,
            quantity: row.quantity,
            unit_price_usd: row.unit_price_usd,
          })),
          partnerMode,
          partnerId,
          labourCost,
        });

        if (params.id) {
          // ---- Update path ----
          // `syncParts` MUST run BEFORE `updateJob`. `updateJob`'s
          // post-payment amount lock compares the INCOMING final_amount_*/
          // parts_* fields against the STORED ones (MAINTENANCE_AMOUNT_FIELDS
          // includes parts_cost_usd/parts_price_usd). If updateJob ran first
          // with labour-only finals while the stored row already held
          // labour-plus-parts, an innocent notes-only edit of a paid job
          // would falsely trip the lock (stored parts total != incoming 0).
          // Running syncParts first and folding the resulting parts totals
          // into jobData BEFORE calling updateJob keeps both sides of that
          // comparison consistent. Do not reorder this — a later "tidy up"
          // would reintroduce the bug.
          this.repo.syncParts(params.id, params.parts, {
            // LIRA-306 FR-028: a replayed offline repair always may use parts
            allowOutOfStock: params.allowOutOfStock || isOfflineReplay(),
          });

          const jobAfterParts = this.repo.findById(params.id);
          const partsPriceUsd = jobAfterParts?.parts_price_usd ?? 0;
          const partsCostUsd = jobAfterParts?.parts_cost_usd ?? 0;
          const partsMarginUsd = partsPriceUsd - partsCostUsd;

          const jobData: MaintenanceJob = {
            ...baseJobData,
            final_amount_usd: partsPriceUsd + (isLbpJob ? 0 : labourFinal),
            final_amount_lbp: isLbpJob ? labourFinal : 0,
            parts_price_usd: partsPriceUsd,
            parts_cost_usd: partsCostUsd,
          };

          this.repo.updateJob(params.id, jobData, actorUserId);
          if (partnerSent) {
            this.repo.setJobPartner(params.id, partnerMode, partnerId);
          }
          if (jobPhone !== undefined) {
            this.repo.setJobClientPhone(params.id, jobPhone);
          }
          const warrantyUntil = this.applyRepairWarranty(params.id, params);

          // Process payments only when this save charges the job (already-
          // charged jobs were refused above). Deferred (session basket): always
          // create the unified transaction (so the basket can link + back-fill
          // it) even with no payment lines.
          if (wantsToCharge) {
            this.repo.processPayments(
              params.id,
              params.payments ?? [],
              {
                ...buildPaymentOpts(params.id, partsPriceUsd, partsMarginUsd),
                warrantyUntil,
              },
              actorUserId,
            );
          }

          // LIRA-296: a delivered warranty repair books its cost once
          // (WARRANTY_COST) and closes its claim.
          if (isWarrantyJob && isPaidStatus) {
            getWarrantyService().onRepairDelivered(params.id, actorUserId);
          }

          // Log status change for completion
          if (isPaidStatus) {
            maintenanceLogger.info(
              {
                jobId: params.id,
                device: params.device_name,
                amountUSD: jobData.final_amount_usd,
                status: params.status,
              },
              `Job ${params.id} completed: ${params.device_name} - $${jobData.final_amount_usd}`,
            );
          }
          return { success: true, id: params.id };
        } else {
          // ---- Create path ----
          // Parts totals aren't known until the job row exists (syncParts
          // needs a jobId), so create with labour-only finals first.
          const jobData: MaintenanceJob = {
            ...baseJobData,
            final_amount_usd: isLbpJob ? 0 : labourFinal,
            final_amount_lbp: isLbpJob ? labourFinal : 0,
          };
          const newId = this.repo.createJob(jobData, actorUserId);
          if (jobPhone) this.repo.setJobClientPhone(newId, jobPhone);
          if (partnerMode) {
            this.repo.setJobPartner(newId, partnerMode, partnerId);
          }

          this.repo.syncParts(newId, params.parts, {
            // LIRA-306 FR-028: a replayed offline repair always may use parts
            allowOutOfStock: params.allowOutOfStock || isOfflineReplay(),
          });

          const jobAfterParts = this.repo.findById(newId);
          const partsPriceUsd = jobAfterParts?.parts_price_usd ?? 0;
          const partsCostUsd = jobAfterParts?.parts_cost_usd ?? 0;
          const partsMarginUsd = partsPriceUsd - partsCostUsd;

          // Only issue the corrective write when the job actually has parts
          // — keeps the no-parts path at exactly as many writes as before
          // parts existed.
          if (partsPriceUsd !== 0 || partsCostUsd !== 0) {
            this.repo.updateJob(
              newId,
              {
                ...jobData,
                final_amount_usd: partsPriceUsd + (isLbpJob ? 0 : labourFinal),
                parts_price_usd: partsPriceUsd,
                parts_cost_usd: partsCostUsd,
              },
              actorUserId,
            );
          }

          const newWarrantyUntil = this.applyRepairWarranty(newId, params);

          // If creating with payment data (checkout from new job form).
          // Deferred (session basket): always create the unified transaction (so
          // the basket can link + back-fill it) even with no payment lines.
          if (wantsToCharge) {
            this.repo.processPayments(
              newId,
              params.payments ?? [],
              {
                ...buildPaymentOpts(newId, partsPriceUsd, partsMarginUsd),
                warrantyUntil: newWarrantyUntil,
              },
              actorUserId,
            );
          }

          maintenanceLogger.info(
            {
              jobId: newId,
              device: params.device_name,
              priceUSD: params.price_usd,
            },
            `New job: ${params.device_name} - $${params.price_usd}`,
          );
          return { success: true, id: newId };
        }
      });
    } catch (error) {
      maintenanceLogger.error(
        { error, params },
        "MaintenanceService.saveJob error",
      );
      return { success: false, error: toErrorString(error) };
    }
  }

  /**
   * LIRA-296 (user story 5) — save the repair's warranty length and, the
   * first time the job reaches Delivered_Paid, stamp its end day from the
   * shop's own day (`client_day`, else `clientDay()`, rule 27). Returns the
   * job's warranty end day (null when it has none) for the receipt.
   */
  private applyRepairWarranty(
    jobId: number,
    params: SaveJobParams,
  ): string | null {
    if (!this.repo.hasWarrantyColumns()) return null;
    if (params.warranty_months !== undefined) {
      this.repo.setWarrantyMonths(jobId, params.warranty_months);
    }
    const job = this.repo.findById(jobId);
    if (!job) return null;
    if (
      params.status === "Delivered_Paid" &&
      !job.warranty_until &&
      (job.warranty_months ?? 0) > 0
    ) {
      const until = addMonthsIso(
        params.client_day ?? clientDay(),
        job.warranty_months!,
      );
      this.repo.stampWarrantyUntil(jobId, until);
      return until;
    }
    return job.warranty_until ?? null;
  }

  /**
   * Get all jobs, optionally filtered by status. Each row carries its
   * attached parts (LIRA-176 phase 6) — fetched in ONE batch query via
   * `getPartsForJobs`, never per-row, to avoid an N+1.
   */
  getJobs(statusFilter?: string): MaintenanceJobWithParts[] {
    try {
      const rows = this.repo.getJobs(statusFilter);
      const partsByJobId = this.repo.getPartsForJobs(rows.map((r) => r.id));
      return rows.map((row) => ({
        ...row,
        parts: partsByJobId.get(row.id) ?? [],
      }));
    } catch (error) {
      maintenanceLogger.error(
        { error, statusFilter },
        "MaintenanceService.getJobs error",
      );
      return [];
    }
  }

  /**
   * Full status transition history for one job, chronological (oldest
   * first). Thin pass-through, following the same shape as `getJobs`.
   */
  getStatusHistory(jobId: number): MaintenanceStatusHistoryRow[] {
    try {
      return this.repo.getStatusHistory(jobId);
    } catch (error) {
      maintenanceLogger.error(
        { error, jobId },
        "MaintenanceService.getStatusHistory error",
      );
      return [];
    }
  }

  /**
   * Delete a job by ID
   */
  deleteJob(id: number): { success: boolean; error?: string } {
    try {
      this.repo.deleteJob(id);
      return { success: true };
    } catch (error) {
      return { success: false, error: toErrorString(error) };
    }
  }

  /**
   * Update non-financial metadata on a maintenance job.
   * Records old/new values for audit trail.
   */
  updateMaintenanceMetadata(
    id: number,
    data: {
      client_name?: string;
      device_name?: string;
      issue_description?: string;
      note?: string;
    },
    editedBy: string,
  ): {
    success: boolean;
    entity?: MaintenanceRow;
    oldValues?: Record<string, unknown>;
    error?: string;
  } {
    const existing = this.repo.findById(id);
    if (!existing) {
      return { success: false, error: "Maintenance job not found" };
    }

    const oldValues: Record<string, unknown> = {};
    const newValues: Record<string, unknown> = {};

    const fields = [
      "client_name",
      "device_name",
      "issue_description",
      "note",
    ] as const;

    for (const field of fields) {
      if (data[field] !== undefined && data[field] !== existing[field]) {
        oldValues[field] = existing[field];
        newValues[field] = data[field];
      }
    }

    if (Object.keys(newValues).length === 0) {
      return { success: true, entity: existing };
    }

    const updated = this.repo.updateMetadata(id, data, editedBy);
    if (!updated) {
      return { success: false, error: "Failed to update" };
    }

    maintenanceLogger.info(
      { id, editedBy, oldValues, newValues },
      "Maintenance metadata updated",
    );

    return { success: true, entity: updated, oldValues };
  }
}

// Singleton instance
let maintenanceServiceInstance: MaintenanceService | null = null;

export function getMaintenanceService(): MaintenanceService {
  if (!maintenanceServiceInstance) {
    maintenanceServiceInstance = new MaintenanceService();
  }
  return maintenanceServiceInstance;
}

export function resetMaintenanceService(): void {
  maintenanceServiceInstance = null;
}
