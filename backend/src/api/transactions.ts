/**
 * Transactions API Endpoints
 *
 * Unified transaction queries, void/refund operations, analytics.
 */

import { Router } from "express";
import {
  requireAuth,
  requireRole,
  type AuthRequest,
} from "../middleware/auth.js";
import {
  getTransactionService,
  getReportingService,
  voidCheckoutGroupSchema,
  refundLegsSchema,
  transactionVoidSchema,
  refundUnitExtrasSchema,
  transactionTypeFiltersSchema,
  // LIRA-348 — day range + keyset cursor (Audit & Transactions paging).
  transactionPageFiltersSchema,
  // LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §7) — session-basket
  // single-item refund payload/preview contracts, shared with the Electron
  // IPC handler the same way (rule 14): packages/core/src/validators/
  // transaction.ts.
  sessionItemRefundSchema,
  sessionItemRefundPreviewSchema,
  // LIRA-236 — the cashier-typed exchange rate, shared (rule 14) with every
  // other refund payload schema.
  refundExchangeRateSchema,
  // Owner decision 2026-10-07 — refund kept change (POST /:id/refund).
  refundKeptChangeSchema,
  // LIRA-342 — the customer gives money back during a refund.
  refundAddedChangeSchema,
  refundAdjustSchema,
  // Rule 19c sweep — REST path-param variant of `sessionBasketReversalSchema`
  // (z.coerce, same pattern as `saleIdParamSchema`), used by
  // POST /session-basket/:sessionId/void|refund below.
  sessionBasketSessionIdParamSchema,
  // LIRA-389 — Summary view request + the list's drill-down keys (shared
  // with the IPC handler, rule 14).
  getTransactionSummaryService,
  transactionSummarySchema,
  transactionSaleDrillFiltersSchema,
} from "@liratek/core";
import { validateParams } from "../middleware/validation.js";
import { logger } from "../server.js";
import { auditRest } from "../middleware/audit.js";
import { sendIdempotent } from "../middleware/idempotency.js";

const router = Router();

// GET /api/transactions/recent?limit=50&type=SALE&status=ACTIVE&from=...&to=...
router.get("/recent", requireAuth, async (req, res) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;
    const filters: Record<string, unknown> = {};
    if (req.query.type) filters.type = req.query.type;
    if (req.query.status) filters.status = req.query.status;
    if (req.query.user_id)
      filters.user_id = parseInt(req.query.user_id as string);
    if (req.query.client_id)
      filters.client_id = parseInt(req.query.client_id as string);
    if (req.query.session_id)
      filters.session_id = parseInt(req.query.session_id as string);
    if (req.query.source_table) filters.source_table = req.query.source_table;
    if (req.query.from) filters.from = req.query.from;
    if (req.query.to) filters.to = req.query.to;
    if (req.query.provider) filters.provider = req.query.provider;
    if (req.query.service_type) filters.service_type = req.query.service_type;
    // Query params arrive as strings — `Boolean("false")` is `true`, so this
    // must compare against the literal string rather than coerce. A present
    // "false" maps to the boolean filter `false`; an absent param leaves
    // has_item_key unset (no filter at all), mirroring
    // useTransactionRows.ts's `activeOption?.has_item_key !== undefined`
    // check on the desktop/IPC side.
    if (req.query.has_item_key !== undefined) {
      filters.has_item_key = req.query.has_item_key === "true";
    }
    if (req.query.search) filters.search = req.query.search;
    // backendApi.ts's web branch serializes `excludeTypes: string[]` via
    // `String(v)`, which for an array is `Array.prototype.join(",")` — undo
    // that same encoding here instead of guessing a different format.
    if (req.query.excludeTypes) {
      const excludeTypes = String(req.query.excludeTypes)
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      if (excludeTypes.length > 0) filters.excludeTypes = excludeTypes;
    }
    // Transactions page multi-select Type filter (rule 22: one payload
    // shape, built once by useTransactionRows.ts regardless of transport).
    // `String(v)` on an array of OBJECTS collapses to "[object Object]" —
    // unlike excludeTypes above, a comma-join can't round-trip a tuple, so
    // the web adapter JSON-encodes the array into this one query param
    // instead. Never trust that string blind: it's about to feed
    // `json_extract(...) = ?` placeholders, so validate its shape with the
    // SAME schema the IPC side implicitly relies on (rule 23) before it
    // reaches the repository.
    if (req.query.typeFilters) {
      let rawTypeFilters: unknown;
      try {
        rawTypeFilters = JSON.parse(String(req.query.typeFilters));
      } catch {
        res.status(400).json({
          success: false,
          error: "typeFilters must be valid JSON",
        });
        return;
      }
      const parsedTypeFilters =
        transactionTypeFiltersSchema.safeParse(rawTypeFilters);
      if (!parsedTypeFilters.success) {
        res.status(400).json({
          success: false,
          error:
            parsedTypeFilters.error.issues[0]?.message ?? "Invalid typeFilters",
        });
        return;
      }
      if (parsedTypeFilters.data.length > 0) {
        filters.typeFilters = parsedTypeFilters.data;
      }
    }

    // LIRA-348 — the paging keys, validated with the SAME core schema the
    // IPC handler uses (rule 14) and merged into the filters above (rule
    // 23: nothing else is touched). `before` is JSON-encoded by the web
    // adapter for the same reason `typeFilters` is. A malformed key is
    // refused (HTTP 200 + `{ success: false, error }`, rule 19c), never
    // silently dropped (that would quietly widen the page to every day).
    if (
      req.query.day_from !== undefined ||
      req.query.day_to !== undefined ||
      req.query.before !== undefined
    ) {
      let before: unknown;
      if (req.query.before !== undefined) {
        try {
          before = JSON.parse(String(req.query.before));
        } catch {
          // Rule 19c: IPC-identical envelope, HTTP 200 even on failure.
          res.json({ success: false, error: "before must be valid JSON" });
          return;
        }
      }
      const paging = transactionPageFiltersSchema.safeParse({
        day_from:
          req.query.day_from !== undefined
            ? String(req.query.day_from)
            : undefined,
        day_to:
          req.query.day_to !== undefined ? String(req.query.day_to) : undefined,
        before,
      });
      if (!paging.success) {
        res.json({
          success: false,
          error: paging.error.issues[0]?.message ?? "Invalid paging filters",
        });
        return;
      }
      for (const [k, v] of Object.entries(paging.data)) {
        if (v !== undefined) filters[k] = v;
      }
    }

    // LIRA-389 — the Summary drill-down keys. `sale_category` is JSON so a
    // null ("no category") survives the query string. Validated with the
    // same core schema as IPC; malformed → refused, never dropped (rule 23).
    if (
      req.query.sale_product_id !== undefined ||
      req.query.sale_category !== undefined
    ) {
      let saleCategory: unknown;
      if (req.query.sale_category !== undefined) {
        try {
          saleCategory = JSON.parse(String(req.query.sale_category));
        } catch {
          res.json({
            success: false,
            error: "sale_category must be valid JSON",
          });
          return;
        }
      }
      const drill = transactionSaleDrillFiltersSchema.safeParse({
        sale_product_id:
          req.query.sale_product_id !== undefined
            ? Number(req.query.sale_product_id)
            : undefined,
        sale_category: saleCategory,
      });
      if (!drill.success) {
        res.json({
          success: false,
          error: drill.error.issues[0]?.message ?? "Invalid drill-down filter",
        });
        return;
      }
      for (const [k, v] of Object.entries(drill.data)) {
        if (v !== undefined) filters[k] = v;
      }
    }

    const txnService = getTransactionService();
    const transactions = txnService.getRecent(
      limit,
      filters as Parameters<typeof txnService.getRecent>[1],
    );
    res.json({ success: true, transactions });
  } catch (error) {
    logger.error({ error }, "Get recent transactions error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get transactions" });
  }
});

// GET /api/transactions/summary?payload=<JSON> — LIRA-389: the Summary view
// of Audit & Transactions (desktop twin: IPC `transactions:summary`). Same
// access as /recent (every signed-in role, no Profits gate). The request is
// JSON in one param, like /recent's `typeFilters`, and parsed with the core
// schema the IPC handler uses. IPC-identical envelope, HTTP 200 on refusal.
router.get("/summary", requireAuth, async (req, res) => {
  try {
    let raw: unknown;
    try {
      raw = JSON.parse(String(req.query.payload ?? ""));
    } catch {
      res.json({ success: false, error: "payload must be valid JSON" });
      return;
    }
    const parsed = transactionSummarySchema.safeParse(raw);
    if (!parsed.success) {
      res.json({
        success: false,
        error: parsed.error.issues[0]?.message ?? "Invalid summary request",
      });
      return;
    }
    const data = getTransactionSummaryService().summarize(parsed.data);
    res.json({ success: true, data });
  } catch (error) {
    logger.error({ error }, "Transactions summary error");
    res.json({ success: false, error: "Failed to load the summary" });
  }
});

// GET /api/transactions/by-source/:sourceTable/:sourceId
// LIRA-069 W1.c/d: resolve the unified transaction for a module row (the
// History-modal Print button and auto-print-on-success hook only know the
// module's own PK). Static path — placed before /:id so it can never be
// swallowed by that single-segment route.
router.get(
  "/by-source/:sourceTable/:sourceId",
  requireAuth,
  async (req, res) => {
    try {
      const { sourceTable } = req.params;
      const sourceId = parseInt(req.params.sourceId, 10);
      const txnService = getTransactionService();
      const transaction = txnService.getBySourceId(sourceTable, sourceId);
      res.json({ success: true, transaction });
    } catch (error) {
      logger.error({ error }, "Get transaction by source error");
      res
        .status(500)
        .json({ success: false, error: "Failed to get transaction" });
    }
  },
);

// GET /api/transactions/cash-flow-by-date?from=...&to=... — D1: currency
// in/out by business date (Cash Report on /audit). Mirrors IPC
// `transactions:cash-flow-by-date`, which carries no requireRole beyond an
// authenticated app session — same baseline here (requireAuth only). Static
// path, placed before `/:id` below (same convention as `/by-source` above)
// so it can never be swallowed by that single-segment route regardless of
// declaration order.
router.get("/cash-flow-by-date", requireAuth, async (req, res) => {
  try {
    const { from, to } = req.query as { from?: string; to?: string };
    if (!from || !to) {
      res.status(400).json({
        success: false,
        error: "from and to query parameters required",
      });
      return;
    }
    const txnService = getTransactionService();
    const cashFlow = txnService.getCashFlowByDate(from, to);
    res.json({ success: true, cashFlow });
  } catch (error) {
    logger.error({ error }, "Get cash flow by date error");
    res.status(500).json({ success: false, error: "Failed to get cash flow" });
  }
});

// GET /api/transactions/:id
router.get("/:id", requireAuth, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const txnService = getTransactionService();
    const transaction = txnService.getById(id);
    if (!transaction) {
      res.status(404).json({ success: false, error: "Transaction not found" });
      return;
    }
    res.json({ success: true, transaction });
  } catch (error) {
    logger.error({ error }, "Get transaction by ID error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get transaction" });
  }
});

// GET /api/transactions/:id/customer-legs — RCP-3 service-receipt reprint
// (rule 19 fix): the customer-facing payment legs for one transaction,
// mirroring IPC `transactions:get-customer-legs`
// (TransactionService.getCustomerFacingLegs, which already self-catches and
// returns `[]` on error — nothing here can throw past this handler's own
// try/catch). Read-only, no role gate — matches `/:id/refund-booked-rate`
// above (feeds a receipt preview, not a write). Returns the RAW array under
// `legs`, same convention as `getCashFlowByDate`'s `cashFlow` key.
router.get("/:id/customer-legs", requireAuth, (req: AuthRequest, res) => {
  try {
    const id = parseInt(req.params.id);
    const txnService = getTransactionService();
    const legs = txnService.getCustomerFacingLegs(id);
    res.json({ success: true, legs });
  } catch (error) {
    logger.error({ error }, "Get customer-facing legs error");
    res.json({ success: false, error: (error as Error).message });
  }
});

// GET /api/transactions/client/:clientId?limit=100
router.get("/client/:clientId", requireAuth, async (req, res) => {
  try {
    const clientId = parseInt(req.params.clientId);
    const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
    const txnService = getTransactionService();
    const transactions = txnService.getByClientId(clientId, limit);
    res.json({ success: true, transactions });
  } catch (error) {
    logger.error({ error }, "Get client transactions error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get client transactions" });
  }
});

// POST /api/transactions/:id/void
router.post(
  "/:id/void",
  requireAuth,
  requireRole(["admin"]),
  async (req: AuthRequest, res) => {
    try {
      // LIRA-306 T041: the same named contract the IPC handler and the
      // offline replay parse (core transactionVoidSchema).
      const v = transactionVoidSchema.safeParse({
        transactionId: Number(req.params.id),
      });
      if (!v.success) {
        res.json({
          success: false,
          error: v.error.issues[0]?.message ?? "Invalid transaction id",
        });
        return;
      }
      const id = v.data.transactionId;
      const userId = req.user?.userId ?? 1;
      const txnService = getTransactionService();
      sendIdempotent(
        req,
        res,
        () => ({
          success: true as const,
          reversalId: txnService.voidTransaction(id, userId),
        }),
        {
          onBooked: ({ reversalId }) => {
            // Reaching here means the void committed — voidTransaction throws on
            // any business-rule failure (caught below as a 500), it never returns
            // a { success: false } result. Mirrors transactionHandlers.ts's
            // transactions:void audit (void/transaction).
            auditRest(req, {
              action: "void",
              entity_type: "transaction",
              entity_id: String(id),
              summary: `Voided transaction #${id}`,
              metadata: { reversalId },
            });
          },
        },
      );
    } catch (error) {
      logger.error({ error }, "Void transaction error");
      // Rule 19c: HTTP 200 even on failure — the adapter branches on
      // `result.success`, never on status code.
      res.json({ success: false, error: (error as Error).message });
    }
  },
);

// GET /api/transactions/:id/refund-booked-rate (no role gate — read-only
// pre-fill for the refund modal, mirrors the IPC channel's own gate-free
// shape; the WRITE stays admin-gated on POST /:id/refund below).
// LIRA-236 — the Transactions-page refund modal's `bookedRate`/
// `bookedRateSource` default.
router.get("/:id/refund-booked-rate", requireAuth, (req: AuthRequest, res) => {
  try {
    const id = parseInt(req.params.id);
    const txnService = getTransactionService();
    const result = txnService.getRefundBookedRate(id);
    res.json(result);
  } catch (error) {
    logger.error({ error }, "Get refund booked rate error");
    res.json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

// POST /api/transactions/:id/refund
// LIRA-078: an optional `refundLegs` body field lets the operator choose the
// return method(s) instead of the default mirror-verbatim reversal. Validated
// with the SAME core schema the IPC handler uses (rule 14) — but only when
// present: a plain `POST /:id/refund` with no body must still work exactly as
// before (`validateRequest`'s whole-body `schema.parse` would choke on an
// undefined/empty body here, so this validates the field directly instead of
// wrapping the route in that middleware).
//
// LIRA-143 phase 5: an optional `refundUnitExtras` body field rides alongside
// `refundLegs` on the SAME call (rule 16 — one payload, no follow-up call) —
// the phone-refund UI's per-unit defective/warranty-override flags, also
// validated only when present.
router.post(
  "/:id/refund",
  requireAuth,
  // LIRA-388 (FR-007): everyone may refund — mirrors transactions:refund.
  requireRole(["admin", "staff"]),
  async (req: AuthRequest, res) => {
    try {
      const id = parseInt(req.params.id);
      const userId = req.user?.userId ?? 1;

      let refundLegs: ReturnType<typeof refundLegsSchema.parse> | undefined;
      if (req.body?.refundLegs !== undefined) {
        const parsed = refundLegsSchema.safeParse(req.body.refundLegs);
        if (!parsed.success) {
          const firstError = parsed.error.issues[0];
          // Rule 19c: HTTP 200 even on a validation failure — the adapter
          // branches on `success`, never on status code (matches the
          // exchangeRate block below, F13's fix).
          res.json({
            success: false,
            error: firstError?.message ?? "Invalid refundLegs",
          });
          return;
        }
        refundLegs = parsed.data;
      }

      let refundUnitExtras:
        | ReturnType<typeof refundUnitExtrasSchema.parse>
        | undefined;
      if (req.body?.refundUnitExtras !== undefined) {
        const parsed = refundUnitExtrasSchema.safeParse(
          req.body.refundUnitExtras,
        );
        if (!parsed.success) {
          const firstError = parsed.error.issues[0];
          // Rule 19c — see the note on the refundLegs block above.
          res.json({
            success: false,
            error: firstError?.message ?? "Invalid refundUnitExtras",
          });
          return;
        }
        refundUnitExtras = parsed.data;
      }

      // LIRA-236 — same "validate only when present" discipline as
      // refundLegs/refundUnitExtras above (rule 23: a bare POST /:id/refund
      // with no body keeps working exactly as before). `refundExchangeRateSchema`
      // is `.nullish()` (F13, round-3 review), so a literal `exchangeRate:
      // null` — `!== undefined`, so it still reaches `safeParse` here — comes
      // back `parsed.success === true` with `parsed.data === undefined`,
      // exactly like omitting the key.
      let exchangeRate: number | undefined;
      if (req.body?.exchangeRate !== undefined) {
        const parsed = refundExchangeRateSchema.safeParse(
          req.body.exchangeRate,
        );
        if (!parsed.success) {
          const firstError = parsed.error.issues[0];
          // F13 (round-3 review) — rule 19c envelope parity: every other
          // validation failure on this route (refundLegs/refundUnitExtras
          // above, and every OTHER refund route in this file) already
          // answers HTTP 200 `{ success: false, error }` so the adapter can
          // branch on `success` alone. This block was the one exception,
          // copy-pasted from the two blocks above it before rule 19c was
          // enforced here — bringing it in line, not introducing a new
          // convention.
          res.json({
            success: false,
            error: firstError?.message ?? "Invalid exchangeRate",
          });
          return;
        }
        exchangeRate = parsed.data;
      }

      // Owner decision 2026-10-07 — refund kept change. Same "validate only
      // when present" discipline and the SAME core schema the IPC handler's
      // fifth positional argument uses (rule 14); the repository checks the
      // claim itself (`resolveKeptChange`).
      let keptChange: { usd?: number; lbp?: number } | undefined;
      if (req.body?.keptChange !== undefined && req.body?.keptChange !== null) {
        const parsed = refundKeptChangeSchema.safeParse(req.body.keptChange);
        if (!parsed.success) {
          const firstError = parsed.error.issues[0];
          // Rule 19c — HTTP 200 envelope, like every block above.
          res.json({
            success: false,
            error: firstError?.message ?? "Invalid keptChange",
          });
          return;
        }
        keptChange = {
          usd: parsed.data.kept_change_usd,
          lbp: parsed.data.kept_change_lbp,
        };
      }

      // LIRA-342 — the customer gives money back during the refund. Same
      // "validate only when present" discipline and the SAME core schema
      // the IPC handler's sixth positional argument uses (rule 14).
      let addedChange:
        | ReturnType<typeof refundAddedChangeSchema.parse>
        | undefined;
      if (
        req.body?.addedChange !== undefined &&
        req.body?.addedChange !== null
      ) {
        const parsed = refundAddedChangeSchema.safeParse(req.body.addedChange);
        if (!parsed.success) {
          const firstError = parsed.error.issues[0];
          res.json({
            success: false,
            error: firstError?.message ?? "Invalid addedChange",
          });
          return;
        }
        addedChange = parsed.data;
      }

      // LIRA-413 — refund Discount / Extra: the SAME core schema the IPC
      // handler's 7th / 8th positional arguments use (rule 14); the
      // repository checks the amounts, the service the Settings switches.
      const adjustParsed = refundAdjustSchema.safeParse({
        refundDiscount: req.body?.refundDiscount,
        refundExtra: req.body?.refundExtra,
      });
      if (!adjustParsed.success) {
        const firstError = adjustParsed.error.issues[0];
        res.json({
          success: false,
          error: firstError?.message ?? "Invalid refund discount / extra",
        });
        return;
      }
      const { refundDiscount, refundExtra } = adjustParsed.data;

      const txnService = getTransactionService();
      sendIdempotent(
        req,
        res,
        () => ({
          success: true as const,
          refundId: txnService.refundTransaction(id, userId, {
            refundLegs,
            refundUnitExtras,
            exchangeRate,
            keptChange,
            addedChange,
            refundDiscount,
            refundExtra,
            // LIRA-388: role derived server-side from userId (see the IPC handler).
          }),
        }),
        {
          onBooked: ({ refundId }) => {
            // Mirrors transactionHandlers.ts's transactions:refund audit
            // (refund/transaction) — reaching here means the refund committed
            // (refundTransaction throws on any business-rule failure).
            auditRest(req, {
              action: "refund",
              entity_type: "transaction",
              entity_id: String(id),
              summary: `Refunded transaction #${id}`,
              metadata: {
                refundId,
                refundLegs,
                refundUnitExtras,
                exchangeRate,
                keptChange,
                addedChange,
                refundDiscount,
                refundExtra,
              },
            });
          },
        },
      );
    } catch (error) {
      logger.error({ error }, "Refund transaction error");
      // Rule 19c: HTTP 200 even on failure — the adapter branches on
      // `result.success`, never on status code.
      res.json({ success: false, error: (error as Error).message });
    }
  },
);

// POST /api/transactions/checkout-group/:groupId/void
// CARRIER_LEGS_VOID_ASYMMETRY.md (design B+): void every non-voided member of
// a multi-unit split checkout in ONE transaction. A single void/refund of one
// member alone is refused by /:id/void and /:id/refund above — this is the
// only legitimate way to reverse one. Static "checkout-group" segment, so
// this can never collide with /:id/void (different segment count, and Express
// routes GET/POST independently regardless).
router.post(
  "/checkout-group/:groupId/void",
  requireAuth,
  requireRole(["admin"]),
  validateParams(voidCheckoutGroupSchema),
  async (req: AuthRequest, res) => {
    try {
      const { groupId } = req.params as unknown as { groupId: string };
      const userId = req.user?.userId ?? 1;
      const txnService = getTransactionService();
      sendIdempotent(
        req,
        res,
        () => ({
          success: true as const,
          ...txnService.voidCheckoutGroup(groupId, userId),
        }),
        {
          onBooked: (result) => {
            // Mirrors transactionHandlers.ts's void-checkout-group audit
            // (void/transaction_group) — reaching here means it committed
            // (voidCheckoutGroup throws on any business-rule failure).
            auditRest(req, {
              action: "void",
              entity_type: "transaction_group",
              entity_id: groupId,
              summary: `Voided checkout group ${groupId} (${result.memberCount} units)`,
              metadata: {
                memberCount: result.memberCount,
                voidedTransactionIds: result.voidedTransactionIds,
                reversalIds: result.reversalIds,
              },
            });
          },
        },
      );
    } catch (error) {
      logger.error({ error }, "Void checkout group error");
      // Rule 19c: HTTP 200 even on failure — the adapter branches on
      // `result.success`, never on status code.
      res.json({ success: false, error: (error as Error).message });
    }
  },
);

// POST /api/transactions/session-basket/:sessionId/void
// LIRA-201c (OWNER_NOTES_REMAINING_BUILD.md #11-C): void every item in a
// customer-session basket, plus its pooled cash leg(s) and pooled debt
// (Session Debt / CREDIT_DEPOSIT), in ONE transaction. Replaces the
// "Basket item — see admin to reverse" dead end — a bare void/refund on a
// session-linked row is refused by the repository guard.
//
// `sessionId` is parsed via `validateParams(sessionBasketSessionIdParamSchema)`
// (rule 19c) — the manual `parseInt` + `res.status(400)` this route used to
// carry answered a real 4xx on a bad id, unlike every other validation
// failure on this file's routes; `validateParams` already answers the SAME
// HTTP 200 `{ success: false, error }` envelope (see validation.ts), so a bad
// sessionId is indistinguishable from any other rejected payload to the
// adapter.
router.post(
  "/session-basket/:sessionId/void",
  requireAuth,
  requireRole(["admin"]),
  validateParams(sessionBasketSessionIdParamSchema),
  async (req: AuthRequest, res) => {
    try {
      const sessionId = req.params.sessionId as unknown as number;
      const userId = req.user?.userId ?? 1;
      const txnService = getTransactionService();
      sendIdempotent(
        req,
        res,
        () => ({
          success: true as const,
          ...txnService.voidSessionBasket(sessionId, userId),
        }),
        {
          onBooked: (result) => {
            // Mirrors transactionHandlers.ts's void-session-basket audit
            // (void/session_basket) — reaching here means it committed.
            auditRest(req, {
              action: "void",
              entity_type: "session_basket",
              entity_id: String(sessionId),
              summary: `Voided session basket #${sessionId} (${result.itemCount} items)`,
              metadata: {
                itemCount: result.itemCount,
                reversedTransactionIds: result.reversedTransactionIds,
                reversalIds: result.reversalIds,
              },
            });
          },
        },
      );
    } catch (error) {
      logger.error({ error }, "Void session basket error");
      // Rule 19c: HTTP 200 even on failure — the adapter branches on
      // `result.success`, never on status code.
      res.json({ success: false, error: (error as Error).message });
    }
  },
);

// POST /api/transactions/session-basket/:sessionId/refund
// Same shape as /session-basket/:sessionId/void above (rule 14) but keeps
// every original item ACTIVE and creates a REFUND row per item.
router.post(
  "/session-basket/:sessionId/refund",
  requireAuth,
  requireRole(["admin"]),
  validateParams(sessionBasketSessionIdParamSchema),
  async (req: AuthRequest, res) => {
    try {
      const sessionId = req.params.sessionId as unknown as number;
      const userId = req.user?.userId ?? 1;
      const txnService = getTransactionService();
      sendIdempotent(
        req,
        res,
        () => ({
          success: true as const,
          ...txnService.refundSessionBasket(sessionId, userId),
        }),
        {
          onBooked: (result) => {
            auditRest(req, {
              action: "refund",
              entity_type: "session_basket",
              entity_id: String(sessionId),
              summary: `Refunded session basket #${sessionId} (${result.itemCount} items)`,
              metadata: {
                itemCount: result.itemCount,
                reversedTransactionIds: result.reversedTransactionIds,
                reversalIds: result.reversalIds,
              },
            });
          },
        },
      );
    } catch (error) {
      logger.error({ error }, "Refund session basket error");
      // Rule 19c: HTTP 200 even on failure — the adapter branches on
      // `result.success`, never on status code.
      res.json({ success: false, error: (error as Error).message });
    }
  },
);

// POST /api/transactions/session-basket/:sessionId/items/refund
// LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §3/§7) — refund ONE (or,
// with saleItemId omitted on a SALE member, every remaining) line of a
// customer-session basket item, in ONE transaction. The item-level sibling
// of /session-basket/:sessionId/refund above (same admin-only gate) — that
// route reverses the WHOLE basket; this one reverses a single sold item,
// reducing the basket's outstanding account charge first (owner decisions,
// SESSION_ITEM_REFUND_PLAN.md §9). Every failure path returns HTTP 200
// (rule 19c) — including a malformed body/sessionId — so the adapter can
// branch on `success` alone, matching the IPC envelope exactly; this
// deliberately does NOT copy /session-basket/:sessionId/void|refund's
// 400-on-bad-sessionId convention above.
router.post(
  "/session-basket/:sessionId/items/refund",
  requireAuth,
  requireRole(["admin"]),
  async (req: AuthRequest, res) => {
    try {
      const parsed = sessionItemRefundSchema.safeParse({
        sessionId: req.params.sessionId,
        transactionId: req.body?.transactionId,
        saleItemId: req.body?.saleItemId,
        quantity: req.body?.quantity,
        refundLegs: req.body?.refundLegs,
        unitExtras: req.body?.unitExtras,
        clientDay: req.body?.clientDay,
        exchangeRate: req.body?.exchangeRate,
        // Owner decision 2026-10-07 — refund kept change (schema keys).
        kept_change_usd: req.body?.kept_change_usd,
        kept_change_lbp: req.body?.kept_change_lbp,
        // LIRA-342 — the customer gives money back (schema keys).
        added_change_usd: req.body?.added_change_usd,
        added_change_lbp: req.body?.added_change_lbp,
        customerPayments: req.body?.customerPayments,
        // LIRA-413 — refund Discount / Extra (schema keys).
        refundDiscount: req.body?.refundDiscount,
        refundExtra: req.body?.refundExtra,
      });
      if (!parsed.success) {
        const firstError = parsed.error.issues[0];
        res.json({
          success: false,
          error: firstError?.message ?? "Invalid session item refund request",
        });
        return;
      }
      // userId always comes from the JWT, never the client body — rule 19c.
      const userId = req.user?.userId ?? 1;
      const txnService = getTransactionService();
      sendIdempotent(
        req,
        res,
        () => ({
          success: true as const,
          ...txnService.refundSessionBasketItem({
            ...parsed.data,
            userId,
          }),
        }),
        {
          onBooked: (result) => {
            // Mirrors transactionHandlers.ts's transactions:refund-session-basket-
            // item audit (refund/session_basket_item) — reaching here means the
            // refund committed (refundSessionBasketItem throws on any
            // business-rule failure).
            auditRest(req, {
              action: "refund",
              entity_type: "session_basket_item",
              entity_id: String(parsed.data.transactionId),
              summary: `Refunded session #${parsed.data.sessionId} item (txn #${parsed.data.transactionId})`,
              metadata: {
                sessionId: parsed.data.sessionId,
                transactionId: parsed.data.transactionId,
                saleItemId: parsed.data.saleItemId,
                quantity: parsed.data.quantity,
                refundTransactionId: result.refundTransactionId,
                itemAmountUsd: result.itemAmountUsd,
                itemAmountLbp: result.itemAmountLbp,
                accountReductionUsd: result.accountReductionUsd,
                accountReductionLbp: result.accountReductionLbp,
                remainderUsd: result.remainderUsd,
                remainderLbp: result.remainderLbp,
              },
            });
          },
        },
      );
    } catch (error) {
      logger.error({ error }, "Refund session basket item error");
      res.json({ success: false, error: (error as Error).message });
    }
  },
);

// GET /api/transactions/session-basket/:sessionId/items/refund-preview
// ?transactionId=&saleItemId=&quantity= (admin only — matches the refund
// action's own gate). Read-only preview for the item-refund form's
// pre-fill (the account reduction + default proportional legs). Static
// enough placement: the "refund-preview" segment never collides with the
// POST route immediately above (different HTTP method + trailing segment).
// TransactionService.getSessionItemRefundPreview already wraps its own
// success/error envelope (mirrors SalesService.getRefundPreview, LIRA-231),
// so the route forwards it as-is.
router.get(
  "/session-basket/:sessionId/items/refund-preview",
  requireAuth,
  requireRole(["admin"]),
  (req: AuthRequest, res) => {
    // Round-2 finding #10b (LOW) — this route had no try/catch at all,
    // unlike the POST route immediately above (and every other write
    // route in this file). The service call itself already self-catches,
    // but an unexpected error from `.safeParse()` or anything else in this
    // handler would have propagated as an unhandled rejection instead of
    // the `{ success: false, error }` envelope IPC parity requires.
    try {
      const parsed = sessionItemRefundPreviewSchema.safeParse({
        sessionId: req.params.sessionId,
        transactionId: req.query.transactionId,
        saleItemId: req.query.saleItemId,
        quantity: req.query.quantity,
        exchangeRate: req.query.exchangeRate,
      });
      if (!parsed.success) {
        const firstError = parsed.error.issues[0];
        res.json({
          success: false,
          error: firstError?.message ?? "Invalid refund-preview request",
        });
        return;
      }
      const txnService = getTransactionService();
      const result = txnService.getSessionItemRefundPreview(parsed.data);
      res.json(result);
    } catch (error) {
      logger.error({ error }, "Session item refund preview error");
      res.json({ success: false, error: (error as Error).message });
    }
  },
);

// GET /api/transactions/analytics/daily-summary?date=2025-01-15
router.get("/analytics/daily-summary", requireAuth, async (req, res) => {
  try {
    const date = req.query.date as string;
    if (!date) {
      res
        .status(400)
        .json({ success: false, error: "date query parameter required" });
      return;
    }
    const txnService = getTransactionService();
    const summary = txnService.getDailySummary(date);
    res.json({ success: true, summary });
  } catch (error) {
    logger.error({ error }, "Daily summary error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get daily summary" });
  }
});

// GET /api/transactions/analytics/debt-aging/:clientId
router.get("/analytics/debt-aging/:clientId", requireAuth, async (req, res) => {
  try {
    const clientId = parseInt(req.params.clientId);
    const txnService = getTransactionService();
    const aging = txnService.getClientDebtAging(clientId);
    res.json({ success: true, aging });
  } catch (error) {
    logger.error({ error }, "Debt aging error");
    res.status(500).json({ success: false, error: "Failed to get debt aging" });
  }
});

// GET /api/transactions/analytics/overdue-debts
router.get("/analytics/overdue-debts", requireAuth, async (_req, res) => {
  try {
    const txnService = getTransactionService();
    const overdueDebts = txnService.getOverdueDebts();
    res.json({ success: true, overdueDebts });
  } catch (error) {
    logger.error({ error }, "Overdue debts error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get overdue debts" });
  }
});

// GET /api/transactions/analytics/revenue-by-type?from=...&to=...
router.get("/analytics/revenue-by-type", requireAuth, async (req, res) => {
  try {
    const { from, to } = req.query as { from: string; to: string };
    if (!from || !to) {
      res.status(400).json({
        success: false,
        error: "from and to query parameters required",
      });
      return;
    }
    const txnService = getTransactionService();
    const revenue = txnService.getRevenueByType(from, to);
    res.json({ success: true, revenue });
  } catch (error) {
    logger.error({ error }, "Revenue by type error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get revenue by type" });
  }
});

// GET /api/transactions/analytics/revenue-by-user?from=...&to=...
router.get("/analytics/revenue-by-user", requireAuth, async (req, res) => {
  try {
    const { from, to } = req.query as { from: string; to: string };
    if (!from || !to) {
      res.status(400).json({
        success: false,
        error: "from and to query parameters required",
      });
      return;
    }
    const txnService = getTransactionService();
    const revenue = txnService.getRevenueByUser(from, to);
    res.json({ success: true, revenue });
  } catch (error) {
    logger.error({ error }, "Revenue by user error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get revenue by user" });
  }
});

// ==================== REPORTING ====================

// GET /api/transactions/reports/daily-summaries?from=...&to=...
router.get("/reports/daily-summaries", requireAuth, async (req, res) => {
  try {
    const { from, to } = req.query as { from: string; to: string };
    if (!from || !to) {
      res.status(400).json({
        success: false,
        error: "from and to query parameters required",
      });
      return;
    }
    const reporting = getReportingService();
    const summaries = reporting.getDailySummaries(from, to);
    res.json({ success: true, summaries });
  } catch (error) {
    logger.error({ error }, "Daily summaries report error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get daily summaries" });
  }
});

// GET /api/transactions/reports/client-history/:clientId?limit=500
router.get(
  "/reports/client-history/:clientId",
  requireAuth,
  async (req, res) => {
    try {
      const clientId = parseInt(req.params.clientId);
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 500;
      const reporting = getReportingService();
      const history = reporting.getClientHistory(clientId, limit);
      res.json({ success: true, history });
    } catch (error) {
      logger.error({ error }, "Client history report error");
      res
        .status(500)
        .json({ success: false, error: "Failed to get client history" });
    }
  },
);

// GET /api/transactions/reports/revenue-by-module?from=...&to=...
router.get("/reports/revenue-by-module", requireAuth, async (req, res) => {
  try {
    const { from, to } = req.query as { from: string; to: string };
    if (!from || !to) {
      res.status(400).json({
        success: false,
        error: "from and to query parameters required",
      });
      return;
    }
    const reporting = getReportingService();
    const revenue = reporting.getRevenueByModule(from, to);
    res.json({ success: true, revenue });
  } catch (error) {
    logger.error({ error }, "Revenue by module report error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get revenue by module" });
  }
});

// GET /api/transactions/reports/overdue-debts
router.get("/reports/overdue-debts", requireAuth, async (_req, res) => {
  try {
    const reporting = getReportingService();
    const overdueDebts = reporting.getOverdueDebts();
    res.json({ success: true, overdueDebts });
  } catch (error) {
    logger.error({ error }, "Overdue debts report error");
    res
      .status(500)
      .json({ success: false, error: "Failed to get overdue debts" });
  }
});

export default router;
