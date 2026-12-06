// LIRA-219 (C.2/C.4) — the closing checkpoint's daily-stats-snapshot
// contract, imported directly from `@liratek/core` rather than hand-copied
// (rule 21). `browser.ts` re-exports `DailyStatsSnapshot` as a type-only
// export (rule 29), which is all a `.d.ts` needs.
import type {
  // LIRA-306 — offline desktop fallback (desktop-only channels, E1).
  OfflineStatusView,
  DesktopPairInput,
  DesktopUnpairInput,
  // LIRA-256 — OMT statement covered commission types (core schema input).
  OmtCoveredTypesInput,
  AccountExpectedStatementParamsInput,
  // LIRA-343 — the calendar's month read (core schema input).
  AccountMonthInput,
  // LIRA-343 — one shop day's details (core schema input + row).
  AccountDayInput,
  AccountDayDetailRow,
  SupplierDayRangeInput,
  // LIRA-313 — supplier Pay/Receive payload incl. change legs (rule 21).
  SupplierCashflowPayload,
  SupplierLedgerEntryPayload,
  // LIRA-362 — archive/unarchive a supplier (core schema input).
  SupplierArchiveInput,
  // LIRA-364 — the Monthly progress read.
  KpiProgressResponse,
  // LIRA-322 — account settlement payload (rule 21).
  SupplierSettleAccountPayload,
  RemoveAccountCreditPayload,
  // LIRA-322 (rule 14) — the OMT account queue row, core's own type. Not
  // from @liratek/ui: tsconfig.playwright.json includes this file and has
  // no JSX, which the @liratek/ui barrel needs.
  AccountUnsettledRow,
  AccountOwedShare,
  UnitWarrantyDisplay,
  DailyStatsSnapshot,
  DailyStatsSnapshotQuery,
  NetProfitWindowResult,
  LotoReportData,
  // LIRA-258 — loto sell/settle payloads derived from the core schemas.
  LotoSellPayload,
  LotoCheckpointSettlePayload,
  LotoCheckpointsSettleBatchPayload,
  // LIRA-262 — "shop used its own stock" expense payload (core schema input).
  CreateStockExpenseInput,
  CreateExpenseRequest,
  // Owner decision 2026-10-07 — refund kept change (core schema input).
  RefundKeptChangeInput,
  // LIRA-342 — the customer gives change back during a refund (core schema input).
  RefundAddedChangeInput,
  RefundAdjustInput,
  // Rule 21 — custom-services:add payload (core schema input).
  CreateCustomServicePayload,
  // Rule 21 — session:checkout payload (core schema input).
  SessionCheckoutPayload,
  RechargeBasketCheckoutPayload,
  RechargePartnerOrderPayload,
  // LIRA-293 — change your own password (core schema input + answer).
  ChangeOwnPasswordInput,
  ChangeOwnPasswordResult,
  // LIRA-331 — a user's own UI language (core schema input + answer).
  SetMyLanguageInput,
  MyPreferences,
  // LIRA-296 — warranty search (core schema input + row) and the category
  // update payload (incl. warranty_months).
  WarrantySearchInput,
  WarrantySearchRow,
  WarrantyInStockUnit,
  UpdateCategoryPayload,
  CreateWarrantyClaimInput,
  WarrantyClaimsForInput,
  VoidWarrantyClaimInput,
  ListDefectiveItemsInput,
  ResolveDefectiveInput,
  CreateSupplierReturnInput,
  CloseSupplierReturnInput,
  ListSupplierReturnsInput,
  WarrantyReportInput,
  SupplierReturnView,
  WarrantyReport,
  WarrantyClaimResultData,
  WarrantyClaimView,
  DefectiveItemView,
  WarrantyEnvelope,
  // LIRA-309 — phone lines held for sale.
  ResaleLineRow,
  ResaleLineEntity,
  ListResaleLinesQueryInput,
  SaveResaleLineInput,
  WriteOffResaleLineInput,
  RechargeResaleLineInput,
  ResaleLineRechargeResult,
  GiveBackResaleLineInput,
  ResaleLineGiveBackResult,
  // LIRA-312 — wrong-number card recharges.
  ListWrongNumbersQueryInput,
  RecordWrongNumberInput,
  WrongNumberCreditsInput,
  WrongNumberCardRow,
  WrongNumberResult,
  RecordWrongNumberResultData,
  WrongNumberCreditsResultData,
  WrongNumberCardItem,
  WrongNumberSaleCardQueryInput,
  InsuranceType,
  InsuranceRenewal,
  InsuranceRenewalsQueryPayload,
  DismissInsuranceRenewalPayload,
  ExchangeSubmitPayload,
} from "@liratek/core";

/** LIRA-306 — the plain envelope the offline:* channels reply with. */
type OfflineEnvelope = {
  success: boolean;
  data?: unknown;
  error?: string;
  code?: string;
};
// LIRA-297 item 3 — session / daily-closing / voucher-image / setup payloads
// (core schema inputs, rule 21). Must match preload.ts's bindings.
import type {
  StartSessionIpcInput,
  UpdateSessionInput,
  SessionCartAddInput,
  LinkSessionTransactionInput,
  UpdateDailyClosingIpcInput,
  CompleteSetupInput,
  OpenExternalUrlInput,
} from "@liratek/core";
// LIRA-339 — voucher sale / cancel payloads (rule 21).
import type { VoucherCreatePayload, VoucherCancelPayload } from "@liratek/core";
// LIRA-389 — Audit & Transactions Summary view (rule 21).
import type {
  TransactionSummaryInput,
  TransactionSummaryResult,
} from "@liratek/core";
import type {
  PartnerDayDetailRow,
  PartnerSettleDaysPayload,
  PartnerSettleRow,
} from "@liratek/core";
import type { AuditPageFiltersInput } from "@liratek/core";

/**
 * LIRA-143 Phase 5 — one `product_units` row (per-IMEI phone unit
 * tracking). Mirrors `@liratek/core`'s `ProductUnitEntity`
 * (packages/core/src/repositories/ProductUnitRepository.ts) verbatim
 * (rule 14).
 */
export interface ProductUnit {
  id: number;
  tenant_id: number | null;
  product_id: number;
  imei: string;
  status: "IN_STOCK" | "SOLD";
  sale_item_id: number | null;
  is_defective: number;
  warranty_override_until: string | null;
  created_at: string;
  updated_at: string;
}

/** Per-product IN_STOCK/SOLD/defective rollup — see
 *  `ProductUnitRepository.getSummaryForProducts`'s doc for why a unit-less
 *  product gets no key at all rather than a zeroed entry. */
export interface ProductUnitSummary {
  in_stock: number;
  sold: number;
  defective: number;
}

/** The walk-in lookup row (decision #7) — a `ProductUnit` joined with its
 *  sale provenance and computed warranty status. */
export interface ProductUnitStory extends ProductUnit {
  product_name: string | null;
  /** `products.is_deleted` off the same join as `product_name` — `null` when
   *  the product row is missing, `1` when soft-deleted, `0` when live. Only a
   *  truthy `1` means deleted (LIRA-152). */
  product_deleted: number | null;
  /** The owning MODEL's warranty term (`products.warranty_months`) —
   *  display-only (decision #4 starts the clock at the sale), never a
   *  coverage claim. */
  product_warranty_months: number | null;
  warranty_until: string | null;
  is_refunded: number | null;
  refunded_quantity: number | null;
  quantity: number | null;
  sold_price_usd: number | null;
  sale_id: number | null;
  sold_at: string | null;
  client_id: number | null;
  client_name: string | null;
  warranty: {
    source: "OVERRIDE" | "REFUND" | "SALE" | null;
    until: string | null;
    state: "COVERED" | "EXPIRED" | "VOID" | "NONE";
  };
  /** What the Warranty column shows — `NOT_SOLD` for a unit on the shelf
   *  (core `unitWarrantyDisplay`, LIRA-296 follow-up). Optional: older
   *  servers do not stamp it; the UI derives it with the same helper. */
  warranty_display?: UnitWarrantyDisplay;
}

/** One row of the Phone Units management view: the unit's own columns, its
 *  product model's name, the sale provenance it was last sold on, and the
 *  computed warranty verdict. Every sale-side field is `null` for a unit
 *  that has never been sold — `sale_refunded` included, which is how "never
 *  sold" stays distinguishable from "sold and not refunded" (`0`). */
export interface ProductUnitListRow {
  id: number;
  product_id: number;
  imei: string;
  status: "IN_STOCK" | "SOLD";
  is_defective: number;
  warranty_override_until: string | null;
  created_at: string;
  product_name: string;
  /** `products.is_deleted` off the same join as `product_name` — `null` when
   *  the product row is missing, `1` when soft-deleted, `0` when live. Only a
   *  truthy `1` means deleted (LIRA-152). */
  product_deleted: number | null;
  /** The owning MODEL's warranty term (`products.warranty_months`) —
   *  display-only, so unsold stock can show "Not sold (N mo from sale)" instead
   *  of "No warranty". Never a coverage claim (decision #4). */
  product_warranty_months: number | null;
  sale_item_id: number | null;
  sold_at: string | null;
  sold_price_usd: number | null;
  client_name: string | null;
  warranty_until: string | null;
  sale_refunded: 0 | 1 | null;
  warranty: {
    source: "OVERRIDE" | "REFUND" | "SALE" | null;
    until: string | null;
    state: "COVERED" | "EXPIRED" | "VOID" | "NONE";
  };
  /** What the Warranty column shows — `NOT_SOLD` for a unit on the shelf
   *  (core `unitWarrantyDisplay`, LIRA-296 follow-up). Optional: older
   *  servers do not stamp it; the UI derives it with the same helper. */
  warranty_display?: UnitWarrantyDisplay;
}

/** One page of {@link ProductUnitListRow}s plus the UNPAGED total over the
 *  same filters — the pager's denominator. */
export interface ProductUnitListResult {
  rows: ProductUnitListRow[];
  total: number;
}

/** Filter/page payload for the Phone Units management view.
 *  `limit`/`offset` may be omitted — the shared Zod schema applies 50/0. */
export interface ProductUnitListFilters {
  status?: "IN_STOCK" | "SOLD";
  defectiveOnly?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

/** A voucher / gift card */
export interface Voucher {
  id: number;
  code: string;
  client_id: number;
  client_name: string;
  client_phone: string | null;
  amount: number;
  currency_code: string;
  expiry_date: string | null;
  status: "pending" | "redeemed" | "expired" | "cancelled";
  redeemed_at: string | null;
  redeemed_by: number | null;
  redeemed_in_transaction: string | null;
  redeemed_transaction_id: number | null;
  /** LIRA-339 (v224): the session the voucher was redeemed in, if any. */
  redeemed_session_id: number | null;
  /** LIRA-339: what the voucher's sale took in — total and on-account part
   *  (0 for a voucher created before vouchers were sold). Filled by core
   *  from T021; optional until then. */
  sale_usd?: number;
  sale_lbp?: number;
  sale_account_usd?: number;
  sale_account_lbp?: number;
  cancelled_at: string | null;
  cancelled_by: number | null;
  note: string | null;
  created_by: number;
  created_at: string;
  updated_at: string;
}

/**
 * EXCHANGE_LOT_SETTLEMENT.md Phase 4b — per-currency cost-basis lot summary
 * attached to an exchange history row. `SourceSummary` (a row that CREATED a
 * lot, i.e. an exotic-currency BUY leg) extends `SettlerSummary` (a row that
 * CONSUMED lot(s), i.e. an exotic-currency SELL leg) with the source lot's
 * own remaining/voided state. Mirrors `@liratek/core`'s
 * `SettlerSummary`/`SourceSummary` (packages/core/src/services/ExchangeService.ts)
 * verbatim (rule 14).
 */
export interface SettlerSummary {
  settled_qty: number;
  realized_profit_usd: number;
}

/** @see SettlerSummary */
export interface SourceSummary extends SettlerSummary {
  original_qty: number;
  remaining_qty: number;
  is_voided: number;
}

/** A single financial_services row as returned by the Suppliers history tab. */
export interface SupplierTransaction {
  id: number;
  service_type: "SEND" | "RECEIVE" | "BILL";
  amount: number;
  currency: string;
  commission: number;
  cost: number;
  omt_service_type: string | null;
  omt_fee: number | null;
  settlement_id: number | null;
  is_settled: number;
  /**
   * Repository-computed owed-per-row (SUPPLIER_OWED_EXPR): 0 for
   * wallet-provider transfers, cost for cost-flow rows, amount + provider
   * fee for OMT/WHISH SEND, amount + commission for RECEIVE.
   */
  supplier_owed: number;
  fifo_status: "paid" | "partial" | "unpaid" | "voided";
  fifo_paid_usd: number;
  /** LIRA-322 — LBP paid so far (coverage); OMT account members only. */
  fifo_paid_lbp?: number;
  created_at: string;
  /** Display-only LEFT JOIN enrichment (FinancialServiceRepository.getAllByProvider)
   *  — this row's per-currency share of the commission entered at settlement
   *  time, for a settled BILL row whose own `commission` column is 0 by
   *  design (commission is entered AT settlement, not creation). */
  settled_commission_usd?: number | null;
  /** @see settled_commission_usd */
  settled_commission_lbp?: number | null;
}

/**
 * LIRA-159 D2: per-provider unsettled commission rollup
 * (`FinancialServiceRepository.getUnsettledSummaryByProvider`).
 *
 * `pending_commission_usd`/`_lbp` are LEGACY-model-only (`commission_model =
 * 0`) — 0 for providers whose unsettled rows are all post-cutover
 * (`commission_model = 1`). For those, `awaiting_settlement_count` is the
 * only honest figure: a model-1 row's commission is unknowable until the
 * operator enters it at settlement (owner decision D15), so it must render
 * as a transaction count, never as a dollar amount.
 */
export interface UnsettledSummary {
  provider: string;
  count: number;
  bill_count: number;
  pending_commission_usd: number;
  pending_commission_lbp: number;
  total_owed_usd: number;
  total_owed_lbp: number;
  awaiting_settlement_count: number;
}

/**
 * OMT open-credit account (LIRA-187/188) — `'OMT'` is the account parent;
 * `'OMT App'` and `'iPick'` are children linked via
 * `suppliers.account_supplier_id`. Ledger rows never move (plan §2); this is
 * a read-time rollup. Mirrors `@liratek/core`'s `AccountBalance`
 * (`SupplierRepository.ts`) verbatim (rule 14).
 */
export interface AccountBalance {
  account_supplier_id: number;
  account_name: string;
  /** Parent + children, summed. */
  total_usd: number;
  total_lbp: number;
  children: AccountChildBalance[];
}

/** @see AccountBalance */
export interface AccountChildBalance {
  supplier_id: number;
  name: string;
  provider: string | null;
  /** From `service_providers.drawer_name`; null if unknown. */
  drawer_name: string | null;
  total_usd: number;
  total_lbp: number;
  /** true for the OMT counter row itself (the account parent). */
  is_parent: boolean;
}

/**
 * One row of the OMT account's unioned ledger (parent + every child),
 * newest first. `source_name` is the Suppliers page's Type column value.
 * Mirrors `@liratek/core`'s `AccountLedgerEntry` verbatim (rule 14).
 */
export interface AccountLedgerEntry {
  id: number;
  supplier_id: number;
  /** 'OMT' | 'OMT_APP' | 'iPick' */
  source_provider: string | null;
  /** 'OMT' | 'OMT App' | 'iPick' — the Type column. */
  source_name: string;
  entry_type: string;
  amount_usd: number;
  amount_lbp: number;
  note: string | null;
  created_at: string;
  is_refunded: number;
  settlement_id: number | null;
}

// LIRA-322 (rule 14) — the OMT account queue row is core's own type
// (imported at the top); the hand-copied duplicate that lived here had
// already drifted (no commission_* / covered_* / remaining_* fields).
export type { AccountUnsettledRow };

/**
 * LIRA-255 — "check against OMT's statement" panel. Mirrors `@liratek/core`'s
 * `AccountExpectedStatement` (`SupplierRepository.ts`) verbatim (rule 14).
 */
export interface AccountExpectedStatement {
  account_supplier_id: number;
  gross_owed_usd: number;
  gross_owed_lbp: number;
  unsettled_commission_usd: number;
  unsettled_commission_lbp: number;
  /** gross_owed − unsettled_commission, in OMT's own sign convention
   *  (minus = OMT owes the shop, plus = the shop owes OMT). */
  expected_usd: number;
  expected_lbp: number;
  /** LIRA-256 — echo of the covered-types choice; null = all types. */
  covered_omt_service_types?: string[] | null;
  /** LIRA-256 — per OMT commission type: stored commission + count. */
  commission_by_type?: Array<{
    omt_service_type: string;
    commission_usd: number;
    commission_lbp: number;
    count: number;
  }>;
  /** 2026-10-27 — only when cut at a day: the signed net still open on
   *  later shop days (left out of every figure above). */
  after_day_usd?: number;
  after_day_lbp?: number;
}

/**
 * LIRA-064: a single structured in/out payment leg for a transaction.
 *
 * `direction` is from the shop's perspective: `"in"` is money the customer
 * paid, `"out"` is money the shop returned/disbursed. `amount` is the absolute
 * value; `signed_amount` preserves the original signed payment amount.
 *
 * This shape is shared with the backend (TransactionPaymentLeg) and is designed
 * to also power a future expandable detail row (LIRA-067) with no data changes.
 */
export interface TransactionPaymentLeg {
  direction: "in" | "out";
  amount: number;
  signed_amount: number;
  currency_code: string;
  method: string;
  /** The drawer this leg moved money in/out of; absent for legs with no drawer (e.g. CUSTOMER_ACCOUNT). */
  drawer_name?: string;
  /** A session basket's pooled leg that reverses the checkout (whole-basket
   *  void/refund) — mirrors core's `TransactionPaymentLeg.reversal`. */
  reversal?: true;
  /** LIRA-400 — the payment-method fee inside `signed_amount` (same sign);
   *  absent when none. A refund gives back `signed_amount - fee_amount`. */
  fee_amount?: number;
}

/**
 * LIRA-064: a row from the unified transactions journal as returned by
 * `window.api.transactions.getRecent`, including the structured `payments`
 * array. Only the fields the renderer relies on are typed explicitly; the
 * remaining journal columns are passed through.
 */
export interface RecentTransaction {
  id: number;
  type: string;
  status: string;
  source_table: string;
  source_id: number;
  user_id: number;
  amount_usd: number;
  amount_lbp: number;
  /** Real, always-populated journal columns (`TransactionEntity`) — the SQL
   *  behind this endpoint used to silently drop both (LIRA-189 fix), which
   *  masked a settlement's recognised profit (D14) from any reader of this
   *  list. Typed now rather than left to "passed through". */
  profit_usd: number;
  profit_lbp: number;
  exchange_rate: number | null;
  client_id: number | null;
  client_phone: string | null;
  reverses_id: number | null;
  summary: string | null;
  metadata_json: string | null;
  device_id: string | null;
  created_at: string;
  username: string;
  client_name: string | null;
  /** Set when this transaction belongs to a customer-session basket (WS8). */
  session_id: number | null;
  payments: TransactionPaymentLeg[];
  /**
   * CUSTOMER_ACCOUNT settlement charged directly against THIS transaction
   * (not a session basket). Always absent on a session-basket row — see
   * `session_account_payments` below.
   */
  account_payments?: TransactionPaymentLeg[];
  /**
   * LIRA-201b — the session basket's pooled cash legs, present on EVERY row
   * belonging to a session that has any (not just the row that happens to
   * hold its own legs). Distinct from `payments` (always this row's own
   * legs only, empty when it has none). The Transactions viewer reads this
   * to render the pooled in/out and payment detail ONCE, on a single
   * session-group header row, while member rows show only their own amount
   * and legs. Display only.
   */
  session_payments?: TransactionPaymentLeg[];
  /**
   * LIRA-201b — the session-basket analogue of `session_payments`, for the
   * pooled CUSTOMER_ACCOUNT settlement of the basket.
   */
  session_account_payments?: TransactionPaymentLeg[];
  /**
   * LIRA-205 — net telecom credit returned to the shop on this transaction
   * (Only-Days sale of an MTC/Alfa card through iPick/Katsh), in USD.
   * Absent (never 0) when no CREDIT_RETURN leg was posted — a zero here
   * would claim a return happened and came to nothing. Signed: a
   * void/refund row carries the negated mirror.
   */
  returned_credits_usd?: number;
  /** LIRA-304 — internal drawer→drawer moves of the customer's cash (a
   *  repayment's primary-system share). Display only. */
  drawer_moves?: Array<{
    from: string;
    to: string;
    currency_code: string;
    amount: number;
  }>;
  /**
   * LIRA-236 follow-up (2026-09-27 review) — server-computed: true when THIS
   * row is a session-basket member that was netted as a payout at checkout
   * (a loto cash prize, a wallet/Binance cash-out, a negative-amount
   * custom-service payout). Derived from the member's customer-side
   * (`customer_session_transactions`) amount via the shared
   * `isSessionPayoutMember` predicate (`@liratek/core`), never the row's own
   * `amount_usd`/`amount_lbp` — see `TransactionRepository.getRecent`'s own
   * doc. Always `false` for a non-session row.
   */
  is_session_payout: boolean;
  /** Server-computed: linked to a customer account in `debt_ledger` (the
   *  Debts Type-filter options also show these rows). */
  paid_via_account?: boolean;
  /** Server-computed (LIRA-339): paid with a gift card (the Vouchers
   *  Type-filter options also show these rows). */
  paid_via_voucher?: boolean;
  /**
   * Coordinator follow-up (2026-09-27), item 5 — true when THIS row belongs
   * to a session basket where EVERY member has already been refunded (item
   * by item, or by an earlier whole-member refund/void) — i.e.
   * `voidSessionBasket`/`refundSessionBasket` would now refuse the basket.
   * Server-computed by `getRecent()`, stamped identically onto every row of
   * the session. Always `false` for a non-session row.
   */
  session_fully_refunded: boolean;
  /** Shop-day 2026-10-16 — see `TransactionWithUser.item_refund_of_id`
   *  (core TransactionRepository): the SALE row a sale-item refund belongs
   *  to; null otherwise. */
  item_refund_of_id?: number | null;
  /** True on an active, not-whole-refunded SALE with an item refund. */
  item_refunded?: boolean;
  /** With `item_refunded`: quantity is still refundable item by item. */
  item_refund_remaining?: boolean;
}

/** A mobile service catalog item stored in the database */
export interface MobileServiceItem {
  id: number;
  provider: string;
  category: string;
  subcategory: string;
  label: string;
  cost_lbp: number;
  sell_lbp: number;
  sort_order: number;
  is_active: number;
  /** Structured validity (days) — LIRA W6.b. Null when not applicable. */
  validity_days: number | null;
  /** Structured credit amount (USD) — LIRA W6.b. Null when not applicable. */
  credits: number | null;
  /** LIRA-090 (v140): LBP cost attributable to validity days alone (spec §2.3).
   *  Null until a shop admin fills in the split. */
  days_cost_lbp: number | null;
  /** LIRA-090 (v140): customer-facing price when only the days are sold.
   *  Null until configured. */
  sell_days_lbp: number | null;
  /** LIRA-090 (v140): decision-aid display price for resold recovered credit
   *  (spec §2.4). Null until configured. */
  sell_credit_lbp: number | null;
  /** v160: per-card override of the returnable credit maximum; null = computed. */
  max_returned_credits_usd: number | null;
  /** v218 (LIRA-324): USD price pair; null = not sold in USD. */
  cost_usd: number | null;
  sell_usd: number | null;
  created_at: string;
  updated_at: string;
}

/** A shop-owned alfa/mtc SIM line (LIRA W6.a, extended by LIRA-090 v140). */
export interface CarrierLine {
  id: number;
  carrier: "alfa" | "mtc";
  phone_number: string;
  label: string | null;
  credits: number;
  validity_expires_at: string | null;
  /** v184 (#28) — sold-ahead balance: days a DAYS sale promised the customer
   *  that the line's real remaining days couldn't cover at sale time. Paid
   *  off 1:1 by the next charge before it stacks onto the real expiry. */
  days_owed: number;
  notes: string | null;
  is_active: number;
  /** LIRA-090 (v140): 1 if this is the primary line for its carrier (receives
   *  automated Only-Days credit returns and self-charges by default). At most
   *  one primary per carrier per tenant — enforced by a partial unique index.
   *  Set via `window.api.carrierLines.setPrimary(id)`. */
  is_primary: number;
  created_at: string;
  updated_at: string;
}

/** v184 (#28, LIRA-218) — one "days still to send" list entry. */
export interface CarrierLineOwedDelivery {
  id: number;
  carrier_line_id: number;
  transaction_id: number | null;
  client_id: number | null;
  client_name: string | null;
  days_owed: number;
  status: "PENDING" | "SENT";
  sent_at: string | null;
  sent_by: number | null;
  created_at: string;
  updated_at: string;
}

/**
 * What `window.api.carrierLines.recordUsage` returns on success (LIRA-145).
 * Mirrors core's `RecordCarrierLineUsageResult`.
 */
export interface RecordCarrierLineUsageResult {
  /** The `Line_Usage` expenses row that was written. */
  expenseId: number;
  /** The unified `transactions` row the expense created — the same id the
   *  `carrier_line_movements` row hangs off, which is what makes the whole
   *  thing reversible through the generic void path. */
  transactionId: number;
  /** The booked expense magnitude in USD — the delta rounded to cents,
   *  identical to the drawer leg and the line movement (both are rounded
   *  once, from the same snapped-to-cents balance, so there is no drift). */
  creditsUsed: number;
  /** The line's balance after the write — the sent figure snapped to
   *  cents. */
  newCredits: number;
}

/** An audit log entry */
export interface AuditLogEntry {
  id: number;
  user_id: number;
  username: string;
  role: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  old_values: string | null;
  new_values: string | null;
  metadata: string | null;
  created_at: string;
  updated_at: string;
}

/** Filters for searching audit logs */
/** LIRA-348 — `dayFrom`/`dayTo`/`beforeId` come from the core schema. */
export interface AuditSearchFilters extends AuditPageFiltersInput {
  userId?: number;
  action?: string;
  entityType?: string;
  entityId?: string;
  from?: string;
  to?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface Partner {
  id: number;
  name: string;
  phone: string | null;
  notes: string | null;
  is_active: number;
  system_association: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A `service_providers` config row (FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md
 * §5b phase 4a) — powers the Partners "System Association" dropdown with
 * the real, tenant-scoped provider list instead of a hardcoded pair.
 */
export interface ServiceProviderEntity {
  id: number;
  code: string;
  label: string;
  drawer_name: string;
  /** 1 = OMT/WHISH — eligible for Primary-Cash-Drawer routing; 0 otherwise. */
  is_system_provider: number;
  sort_order: number;
  is_active: number;
  is_system: number;
  created_at: string;
}

/**
 * All `partner_ledger.transaction_type` values that may be returned for display.
 *
 * Plain types + SETTLEMENT/ADJUSTMENT/CUSTOM_SERVICE are recordable manually
 * (see Partners "Record Transaction"). The `THROUGH_*` / `FOR_*` variants are
 * written automatically by real OMT/Whish transactions (LIRA-047) and remain
 * here so historical ledger rows stay type-safe even though they are no longer
 * offered in the manual dropdown (LIRA-051).
 */
export type PartnerTransactionType =
  | "OMT_SEND"
  | "OMT_RECEIVE"
  | "WHISH_SEND"
  | "WHISH_RECEIVE"
  | "THROUGH_OMT_SEND"
  | "THROUGH_OMT_RECEIVE"
  | "THROUGH_WHISH_SEND"
  | "THROUGH_WHISH_RECEIVE"
  | "THROUGH_OMT_APP_SEND"
  | "THROUGH_OMT_APP_RECEIVE"
  | "THROUGH_WHISH_APP_SEND"
  | "THROUGH_WHISH_APP_RECEIVE"
  | "THROUGH_BINANCE_SEND"
  | "THROUGH_BINANCE_RECEIVE"
  | "THROUGH_IPICK_SEND"
  | "THROUGH_KATSH_SEND"
  | "FOR_OMT_SEND"
  | "FOR_OMT_RECEIVE"
  | "FOR_WHISH_SEND"
  | "FOR_WHISH_RECEIVE"
  | "FOR_POS"
  | "FOR_RECHARGE"
  | "FOR_KATSH"
  | "FOR_IPICK"
  | "FOR_OMT_APP_SEND"
  | "FOR_OMT_APP_RECEIVE"
  | "FOR_WHISH_APP_SEND"
  | "FOR_WHISH_APP_RECEIVE"
  | "FOR_BINANCE_SEND"
  | "FOR_BINANCE_RECEIVE"
  | "FOR_LOTO"
  | "FOR_EXCHANGE"
  | "FOR_CUSTOM_SERVICE"
  | "THROUGH_CUSTOM_SERVICE"
  | "FOR_MAINTENANCE"
  | "THROUGH_MAINTENANCE"
  | "DISCOUNT"
  | "CUSTOM_SERVICE"
  | "WHISH_TOPUP"
  | "SETTLEMENT"
  | "ADJUSTMENT";

export interface PartnerLedgerEntry {
  id: number;
  partner_id: number;
  transaction_type: PartnerTransactionType;
  reference_table: string | null;
  reference_id: number | null;
  amount: number;
  currency: string;
  direction: "DEBIT" | "CREDIT";
  notes: string | null;
  user_id: number | null;
  settlement_method: string | null;
  created_at: string;
  // Enriched from financial_services JOIN (null when not linked)
  fs_provider: string | null;
  fs_service_type: string | null;
  fs_amount: number | null;
  fs_currency: string | null;
  fs_fee: number | null;
  fs_customer: string | null;
  fs_reference_number: string | null;
  fs_phone_number: string | null;
  /** Transactions window only: settle status from core's settle units. */
  settle_status?: "PAID" | "PARTIAL" | "UNPAID" | "VOIDED" | null;
  /** Covered amount in the row's currency, with `settle_status`. */
  settle_paid?: number | null;
  /** History list: balance in `currency` after this row (positive = partner owes us). */
  balance_after?: number | null;
}

export interface PartnerBalance {
  usd: number;
  lbp: number;
  usdt: number;
}

export interface PartnerBalanceBreakdown {
  usd: { for: number; through: number; other: number; total: number };
  lbp: { for: number; through: number; other: number; total: number };
  usdt: { for: number; through: number; other: number; total: number };
}

// LIRA-340 — derived from core, not hand-copied (rule 21).
export type LedgerFilters = import("@liratek/core").LedgerFilters;

export interface PartnerWithBalance extends Partner, PartnerBalance {}

/**
 * "Signed-in devices" row (SESSION_RESILIENCE_AND_DEVICES_PLAN.md Part 2).
 * Mirrors `@liratek/core`'s `SafeSession` verbatim (rule 14) —
 * `packages/core/src/repositories/SessionRepository.ts`. This file has no
 * imports (every type here is a leaf mirror), so it is redeclared rather
 * than imported; keep it byte-for-byte in sync with the core shape,
 * including the doc comment's point: NEVER add `token` here. That is the
 * bearer credential this shape exists specifically to keep off the wire.
 */
export interface SafeSession {
  id: number;
  device_type: string;
  device_info: string | null;
  ip_address: string | null;
  created_at: string;
  last_activity_at: string;
  is_current: boolean;
}

export interface ElectronAPI {
  // LIRA-331: the caller's own preferences (user from the session guard).
  userPreferences: {
    get: () => Promise<{
      success: boolean;
      data?: MyPreferences;
      error?: string;
      code?: string;
    }>;
    setLanguage: (data: SetMyLanguageInput) => Promise<{
      success: boolean;
      data?: MyPreferences;
      error?: string;
      code?: string;
    }>;
  };
  // Auth & Users
  auth: {
    login: (
      username: string,
      password: string,
      rememberMe?: boolean,
    ) => Promise<{
      success: boolean;
      user?: { id: number; username: string; role: string };
      sessionToken?: string | null;
      error?: string;
    }>;
    logout: (sessionToken: string) => Promise<{ success: boolean }>;
    restoreSession: (sessionToken?: string) => Promise<{
      success: boolean;
      user?: { id: number; username: string; role: string };
      sessionToken?: string;
      error?: string;
    }>;
    onSessionExpired: (callback: () => void) => () => void;
    getCurrentUser: (
      userId: number,
    ) => Promise<{ id: number; username: string; role: string } | null>;
    // Signed-in devices (SESSION_RESILIENCE_AND_DEVICES_PLAN.md Part 2) —
    // no id/token params: the main process derives both from the DESKTOP
    // session guard, so these always act on the CALLER's own sessions.
    listSessions: () => Promise<{
      success: boolean;
      data?: SafeSession[];
      error?: string;
    }>;
    revokeSession: (
      id: number,
    ) => Promise<{ success: boolean; data?: boolean; error?: string }>;
    revokeOtherSessions: () => Promise<{
      success: boolean;
      data?: { revoked: number };
      error?: string;
    }>;
    changeOwnPassword: (data: ChangeOwnPasswordInput) => Promise<{
      success: boolean;
      data?: ChangeOwnPasswordResult;
      error?: string;
      code?: string;
    }>;
    getNonAdminUsers: () => Promise<
      Array<{ id: number; username: string; role: string; is_active: number }>
    >;
    // LIRA-355: every user, admins included.
    getUsers: () => Promise<
      Array<{ id: number; username: string; role: string; is_active: number }>
    >;
    setUserActive: (
      id: number,
      is_active: number,
    ) => Promise<{ success: boolean; error?: string }>;
    setUserRole: (
      id: number,
      role: "admin" | "staff",
    ) => Promise<{ success: boolean; error?: string }>;
    createUser: (
      username: string,
      password: string,
      role: "admin" | "staff",
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    setUserPassword: (
      id: number,
      password: string,
    ) => Promise<{ success: boolean; error?: string }>;
  };

  // Expenses
  expenses: {
    /** Manual expense — core's createExpenseSchema input (bill + cash
     *  lines + change back; rule 21). */
    add: (
      data: CreateExpenseRequest,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    /** LIRA-262 — the shop used one of its own items (expense at cost, no
     *  cash moves). */
    addStockUse: (
      data: CreateStockExpenseInput,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    getToday: () => Promise<
      Array<{
        id: number;
        description: string;
        category: string;
        paid_by_method?: string;
        amount_usd: number;
        amount_lbp: number;
        expense_date: string;
        created_at?: string;
        updated_at?: string;
        // LIRA-131: now projected by ExpenseRepository.getColumns().
        is_refunded?: number;
        refunded_at?: string | null;
      }>
    >;
    /** Every listed expense, any day (History window) — same rows as getToday. */
    getHistory: () => ReturnType<ElectronAPI["expenses"]["getToday"]>;
    delete: (id: number) => Promise<{ success: boolean; error?: string }>;
    updateMetadata: (data: {
      id: number;
      description?: string;
      category?: string;
      note?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
  };
  inventory: {
    getProducts: (
      search?: string,
      filters?: import("@liratek/core").ProductListFilters,
    ) => Promise<Array<import("@liratek/core").Product>>;
    getProductFilterOptions: () => Promise<{
      categories: string[];
      suppliers: string[];
    }>;
    getProduct: (id: number) => Promise<import("@liratek/core").Product | null>;
    getProductByBarcode: (
      barcode: string,
    ) => Promise<import("@liratek/core").Product | null>;
    /** LIRA-143 Phase 3 (owner decision #2): barcode first, then an active
     *  (IN_STOCK) unit IMEI. `matched_unit` is null on a barcode hit. */
    resolveScanCode: (code: string) => Promise<{
      success: boolean;
      data?: {
        product: import("@liratek/core").Product;
        matched_unit: ProductUnit | null;
      } | null;
      error?: string;
    }>;
    /** Rule 21: derived from core's productFormCreateSchema — the schema
     *  `inventory:create-product` validates against. */
    createProduct: (
      product: import("@liratek/core").CreateProductPayload,
    ) => Promise<{
      success: boolean;
      id?: number;
      error?: string;
      code?: "DUPLICATE_BARCODE";
      suggested_barcode?: string;
    }>;
    /** Rule 12: must track `batchUpdateProductsSchema`
     *  (packages/core/src/validators/product.ts) — the single schema both
     *  transports validate against (rule 14). The field is `supplier`
     *  (string name), not `supplier_id`; `InventoryService.batchUpdateProducts`,
     *  `ProductRepository.batchUpdateProducts`, `backendApi.ts`'s
     *  `BatchUpdateProductsPayload`, and `ApiAdapter.batchUpdateProducts`
     *  (packages/ui/src/api/types.ts) all agree on `supplier`. */
    batchUpdate: (payload: {
      ids: number[];
      category?: string;
      min_stock_level?: number;
      supplier?: string | null;
      unit?: string | null;
    }) => Promise<{ success: boolean; updated: number; error?: string }>;
    /** Rule 21: derived from core's productFormUpdateSchema — the schema
     *  `inventory:update-product` validates against. */
    updateProduct: (
      product: import("@liratek/core").UpdateProductPayload,
    ) => Promise<{
      success: boolean;
      error?: string;
      /** `INVALID_NUMBER` (N13-R2-4): a lines-category number that
       *  normalizes to '' (e.g. an isolated "+961" fragment) is rejected
       *  rather than silently stored as an empty barcode — update has no
       *  create-side "fall through to auto-generate" escape hatch. */
      code?: "DUPLICATE_BARCODE" | "INVALID_NUMBER";
      suggested_barcode?: string;
    }>;
    deleteProduct: (
      id: number,
    ) => Promise<{ success: boolean; error?: string }>;
    batchDelete: (ids: number[]) => Promise<{
      success: boolean;
      deleted?: number;
      /** LIRA-149: cascades IN_STOCK units for every id, same as the
       *  singular deleteProduct above — see InventoryService.batchDeleteProducts. */
      removed_unit_count?: number;
      removed_unit_imeis?: string[];
      error?: string;
    }>;
    adjustStock: (payload: {
      id: number;
      newQuantity?: number;
      delta?: number;
      reason: string;
    }) => Promise<{ success: boolean; error?: string }>;
    getStockAdjustments: (productId?: number) => Promise<
      Array<{
        id: number;
        product_id: number;
        delta: number;
        old_quantity: number;
        new_quantity: number;
        reason: string;
        user_id: number | null;
        /** Migration v165: null except for a real delivery
         *  (ProductRepository.receiveStock) — no cost applies to a plain
         *  increase/decrease/set-absolute correction, and a pre-v165 row
         *  never recorded one. */
        unit_cost_usd: number | null;
        username: string | null;
        created_at: string;
        updated_at: string;
      }>
    >;
    /** A product's remaining cost batches (FIFO/oldest-first) — "where are
     *  my other units and what did each one cost" (owner report
     *  2026-09-07). Safe to reference the real core entity directly here
     *  (unlike frontend/src/api/backendApi.ts, ElectronApiAdapter.ts and
     *  packages/ui/src/api/types.ts, which hand-mirror it structurally
     *  instead): this ambient .d.ts is type-checked against @liratek/core's
     *  real "types" package-entry (dist/index.d.ts) — it is never bundled by
     *  Vite nor loaded by frontend jest, so the browser.ts-only entrypoint
     *  those tools alias to doesn't apply here, same as the
     *  Product/ProductListFilters references already used above. */
    getOpenStockBatches: (
      productId: number,
    ) => Promise<Array<import("@liratek/core").StockBatchEntity>>;
    /** Supplier stock intake (SUPPLIER_STOCK_INTAKE_PLAN.md) — raises stock,
     *  writes a cost batch, and books a supplier_ledger debit unless
     *  is_old_stock or no supplier is set. */
    receiveStock: (data: {
      product_id: number;
      quantity: number;
      unit_cost_usd: number;
      supplier?: string | null;
      is_old_stock: boolean;
      reason?: string;
      /** LIRA-087 — attach to an already-recorded open supplier debt
       *  instead of booking a new one. */
      attach_to_recorded_debt_id?: number | null;
    }) => Promise<{ success: boolean; error?: string; batch_id?: number }>;
    getStockStats: () => Promise<{
      stock_budget_usd: number;
      stock_count: number;
    }>;
    getLowStockProducts: () => Promise<Array<import("@liratek/core").Product>>;
    getNegativeStock: () => Promise<
      Array<{
        id: number;
        name: string;
        barcode: string | null;
        stock_quantity: number;
      }>
    >;
    getCategories: () => Promise<string[]>;
    getCategoriesFull: () => Promise<
      Array<{
        id: number;
        name: string;
        sort_order: number;
        is_active: number;
        /** LIRA-143 v157 (decision #9): products in this category require
         *  per-unit IMEI tracking when set. */
        tracks_imei_units: number;
        /** LIRA-296 v205: default warranty in months; null = none. */
        warranty_months: number | null;
        /** LIRA-296 P3 (v207): the serial name and the sale-without-unit rule. */
        serial_label?: "IMEI" | "Serial";
        serial_required?: "BLOCK" | "WARN";
      }>
    >;
    createCategory: (
      name: string,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    /** LIRA-143 Phase 5 (decision #9): a bare name (legacy shape) OR an
     *  object setting name and/or the tracks_imei_units Settings toggle. */
    updateCategory: (
      id: number,
      data: string | UpdateCategoryPayload,
    ) => Promise<{ success: boolean; updated?: boolean; error?: string }>;
    deleteCategory: (
      id: number,
    ) => Promise<{ success: boolean; error?: string }>;
    getProductSuppliers: () => Promise<string[]>;
    getProductSuppliersFull: () => Promise<
      Array<{
        id: number;
        name: string;
        sort_order: number;
        is_active: number;
        product_count: number;
      }>
    >;
    createProductSupplier: (
      name: string,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    updateProductSupplier: (
      id: number,
      name: string,
    ) => Promise<{ success: boolean; error?: string }>;
    deleteProductSupplier: (
      id: number,
    ) => Promise<{ success: boolean; error?: string }>;
    getProductSupplierImpact: (id: number) => Promise<{
      success: boolean;
      data?: {
        product_count: number;
        ledger_entry_count: number;
        balance_usd: number;
        balance_lbp: number;
      };
      error?: string;
    }>;
    mergeProductSupplier: (data: {
      sourceId: number;
      targetId: number;
    }) => Promise<{
      success: boolean;
      data?: { moved_products: number; moved_ledger_entries: number };
      error?: string;
    }>;
  };

  // Clients
  clients: {
    getAll: (search?: string) => Promise<Array<import("@liratek/core").Client>>;
    get: (id: number) => Promise<import("@liratek/core").Client | null>;
    create: (client: {
      full_name: string;
      phone_number: string;
      notes?: string | null;
      whatsapp_opt_in?: boolean | number;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    update: (
      client: Partial<import("@liratek/core").Client> & { id: number },
    ) => Promise<{ success: boolean; error?: string }>;
    delete: (id: number) => Promise<{ success: boolean; error?: string }>;
    importDebts: (
      data: Array<{
        name: string;
        phone: string;
        entries: Array<{
          date: string | null;
          amount_usd: number;
          amount_lbp: number;
          description: string;
          type: "debt" | "payment";
        }>;
      }>,
    ) => Promise<{
      success: boolean;
      error?: string;
      result?: {
        clientsCreated: number;
        clientsSkipped: number;
        clientsDiscarded: number;
        entriesImported: number;
        duplicatesSkipped: number;
        errors: string[];
      };
    }>;
  };

  // Sales
  sales: {
    process: (
      // Rule 21: the schema's input type (carries extra_usd/extra_lbp).
      saleData: import("@liratek/core").SaleProcessPayload,
    ) => Promise<{
      success: boolean;
      id?: number;
      error?: string;
      /** LIRA-296 P3: `SERIAL_REQUIRED` when a BLOCK category refused it. */
      code?: string;
      /** LIRA-296 P3: notes for the cashier on a sale that went through. */
      warnings?: string[];
    }>;
    get: (saleId: number) => Promise<any>;
    getItems: (saleId: number) => Promise<any[]>;
    getDrafts: () => Promise<
      Array<
        import("@liratek/core").SaleRequest & { id: number; status: "draft" }
      >
    >;
    deleteDraft: (
      saleId: number,
    ) => Promise<{ success: boolean; error?: string }>;
    getTodaysSales: (date?: string) => Promise<
      Array<{
        id: number;
        client_name: string | null;
        paid_usd: number;
        paid_lbp: number;
        final_amount_usd: number;
        discount_usd: number;
        status: string;
        item_count: number;
        created_at: string;
      }>
    >;
    getTopProducts: () => Promise<
      { name: string; total_quantity: number; total_revenue: number }[]
    >;
    /** LIRA-231: refundLegs is optional — omit for the default (mirror the
     *  original payment legs verbatim) reversal, same LIRA-078 contract the
     *  Transactions page uses. 2026-09-26: unitExtras is optional too — the
     *  POS "Returned phones" per-unit defective/warranty-override flags.
     *  LIRA-236: exchangeRate is optional too — the rate the refund popup
     *  was showing at confirm time (meaningful only alongside refundLegs). */
    refund: (
      saleId: number,
      refundLegs?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
      }>,
      unitExtras?: Array<{
        unit_id: number;
        is_defective?: boolean;
        warranty_override_until?: string | null;
      }>,
      exchangeRate?: number,
      /** Owner decision 2026-10-07 — refund kept change. */
      keptChange?: RefundKeptChangeInput,
      /** LIRA-342 — the customer gave change back. */
      addedChange?: RefundAddedChangeInput,
      /** LIRA-413 — refund Discount / Extra (7th / 8th positional). */
      refundDiscount?: RefundAdjustInput["refundDiscount"],
      refundExtra?: RefundAdjustInput["refundExtra"],
    ) => Promise<{
      success: boolean;
      refundId?: number;
      error?: string;
    }>;
    refundItem: (
      saleId: number,
      saleItemId: number,
      refundQuantity: number,
      refundLegs?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
      }>,
      unitExtras?: Array<{
        unit_id: number;
        is_defective?: boolean;
        warranty_override_until?: string | null;
      }>,
      exchangeRate?: number,
      /** Owner decision 2026-10-07 — refund kept change. */
      keptChange?: RefundKeptChangeInput,
      /** LIRA-413 — refund Discount / Extra. */
      refundDiscount?: RefundAdjustInput["refundDiscount"],
      refundExtra?: RefundAdjustInput["refundExtra"],
    ) => Promise<{
      success: boolean;
      refundId?: number;
      error?: string;
    }>;
    /** LIRA-147 — admin-only "Undo refund" for a standalone per-item
     *  refund. */
    undoItemRefund: (refundTransactionId: number) => Promise<{
      success: boolean;
      undoId?: number;
      error?: string;
    }>;
    /** LIRA-231 — POS refund preview: the sale's (or, with `item`, one
     *  item's proportional share of the sale's) own customer-facing payment
     *  legs, plus whether the sale is session-linked. LIRA-236:
     *  bookedRate/bookedRateSource are the popup's default rate + its
     *  provenance. */
    getRefundPreview: (
      saleId: number,
      item?: { saleItemId: number; refundQuantity: number },
    ) => Promise<{
      success: boolean;
      legs?: Array<{
        direction: "in" | "out";
        amount: number;
        signed_amount: number;
        currency_code: string;
        method: string;
        drawer_name?: string;
      }>;
      sessionLinked?: boolean;
      bookedRate?: number;
      bookedRateSource?: "sale" | "transaction" | "fallback";
      error?: string;
    }>;
    getByDateRange: (
      startDate: string,
      endDate: string,
    ) => Promise<
      Array<{
        id: number;
        client_id: number | null;
        client_name: string | null;
        client_phone: string | null;
        total_amount_usd: number;
        discount_usd: number;
        final_amount_usd: number;
        paid_usd: number;
        paid_lbp: number;
        change_given_usd: number;
        change_given_lbp: number;
        exchange_rate_snapshot: number;
        drawer_name: string;
        status: string;
        note: string | null;
        created_at: string;
        item_count: number;
      }>
    >;
    updateMetadata: (data: {
      id: number;
      note?: string;
      client_name?: string;
      client_phone?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
  };

  // Dashboard
  dashboard: {
    getStats: () => Promise<{
      totalSalesUSD: number;
      totalSalesLBP: number;
      cashCollectedUSD: number;
      cashCollectedLBP: number;
      ordersCount: number;
      activeClients: number;
      lowStockCount: number;
    }>;
    getDrawerBalances: () => Promise<{
      /** Accumulated drawer balances (not filtered by date) */
      generalDrawer: { usd: number; lbp: number };
      omtDrawer: { usd: number; lbp: number };
    }>;
    getProfitSalesChart: (
      type: "Sales" | "Profit",
      clientDay?: string,
    ) => Promise<
      Array<{ date: string; usd?: number; lbp?: number; profit?: number }>
    >;
    /** DC-11 — "Net Profit — last 30 days" tile. */
    getNetProfitLast30Days: (
      clientDay?: string,
    ) => Promise<NetProfitWindowResult>;
  };

  // Debt
  debt: {
    getSummary: () => Promise<{
      totalDebt: number;
      topDebtors: { full_name: string; total_debt: number }[];
    }>;
    getDebtors: () => Promise<
      {
        id: number;
        full_name: string;
        phone_number: string;
        total_debt: number;
        total_debt_usd: number;
        total_debt_lbp: number;
      }[]
    >;
    getClientHistory: (clientId: number) => Promise<
      Array<{
        id: number;
        client_id: number;
        transaction_id: number | null;
        transaction_type: string;
        amount_usd: number;
        amount_lbp: number;
        note: string | null;
        created_at: string;
        created_by: number | null;
        /** Set on 'Session Debt' rows — the basket this charge belongs to. Null otherwise. */
        session_id: number | null;
        // LIRA-131: now projected by DebtRepository.getColumns().
        is_refunded?: number;
        refunded_at?: string | null;
        /** LIRA-241 — display name of the recording user (created_by joined
         *  to users.username), for the Debts page's User column. */
        created_by_username?: string | null;
      }>
    >;
    /** LIRA-330 — every client's history in one call (Accounts export). */
    getAllHistory: () => ReturnType<ElectronAPI["debt"]["getClientHistory"]>;
    addRepayment: (data: {
      clientId: number;
      amountUSD: number;
      amountLBP: number;
      note?: string;
      userId?: number;
      paidByMethod?: string;
      payments?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
        direction?: "IN" | "OUT";
        /** LIRA-399 — this leg's own drawer choice (cash lines). */
        cash_drawer?: "SYSTEM" | "GENERAL";
        /** LIRA-400 — payment-method fee on a wallet line. */
        feeAmount?: number;
      }>;
      transaction_time?: string;
      tender_exchange_rate?: number;
      /** Kept change (payer "customer"): overpay the shop keeps as profit —
       *  verified server-side against the payment lines. */
      keptChangeUSD?: number;
      keptChangeLBP?: number;
      /** CQ-10: bundled discount — forgives part of the debt alongside the
       *  cash payment. Posts a signed-profit 'Debt Discount' ledger row. */
      discount?: { amount_usd: number; amount_lbp: number; reason?: string };
      /** LIRA-304 — ticked debt items. */
      targets?: Array<{
        kind: "sale" | "charge" | "member" | "balance";
        id: number;
        auto?: boolean;
      }>;
      /** LIRA-347 — stale check for picked days. */
      expectedOwed?: { usd: number; lbp: number };
      /** LIRA-347 — "Use credit", per currency. */
      creditUseUSD?: number;
      creditUseLBP?: number;
      /** LIRA-371 — "OMT Cash Drawer | General" (addRepaymentSchema). */
      cashDrawer?: "SYSTEM" | "GENERAL";
      /** LIRA-413 — an Extra on top of what is owed (addRepaymentSchema). */
      extra_usd?: number;
      extra_lbp?: number;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    /** CQ-10: standalone debt write-off (admin-only) — pure forgiveness, no
     *  cash movement. Capped server-side at the client's outstanding balance
     *  per currency. */
    writeOff: (data: {
      clientId: number;
      // NOTE camelCase (unlike suppliers/partners write-off): mirrors
      // debtWriteOffSchema/addRepaymentSchema's existing amountUSD/amountLBP
      // convention — reconciled against the sibling's landed core schema
      // (packages/core/src/validators/debt.ts) rather than the ticket's
      // generic amount_usd/amount_lbp shorthand.
      amountUSD: number;
      amountLBP: number;
      reason?: string;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    cashOut: (data: {
      clientId: number;
      amountUSD: number;
      amountLBP: number;
      payments?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
        direction?: "IN" | "OUT";
        /** LIRA-399 — this leg's own drawer choice (cash lines). */
        cash_drawer?: "SYSTEM" | "GENERAL";
      }>;
      note?: string;
      transaction_time?: string;
      tender_exchange_rate?: number;
      /** Kept change (payer "payout"): the small shortfall the shop keeps as
       *  profit — verified server-side (debtCashOutSchema). */
      keptChangeUSD?: number;
      keptChangeLBP?: number;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    addAccountEntry: (data: {
      direction: "credit" | "debt";
      clientId: number;
      amountUSD: number;
      amountLBP: number;
      payments?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
        direction?: "IN" | "OUT";
        /** LIRA-399 — this leg's own drawer choice (cash lines). */
        cash_drawer?: "SYSTEM" | "GENERAL";
      }>;
      note?: string;
      transaction_time?: string;
      /** LIRA-080 — "Cash moved" toggle; default true when omitted. */
      moveCash?: boolean;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    getClientBalance: (clientId: number) => Promise<{
      success: boolean;
      data?: { balance_usd: number; balance_lbp: number };
      error?: string;
    }>;
    getClientTotal: (clientId: number) => Promise<number>;
    /** LIRA-304 — open debt items (repayment picker / preview). */
    getOpenItems: (clientId: number) => Promise<unknown[]>;
    /** LIRA-347 — one month of debt items for the settle calendar. */
    getMonthRows: (data: {
      clientId: number;
      month: string;
    }) => Promise<unknown>;
    updateMetadata: (data: {
      id: number;
      note?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
    addCredit: (data: {
      clientId: number;
      amountUsd: number;
      amountLbp: number;
      note?: string;
      transactionTime?: string;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    useCredit: (data: {
      clientId: number;
      amountUsd: number;
      amountLbp: number;
      note?: string;
      transactionTime?: string;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    getClientBalance: (clientId: number) => Promise<{
      success: boolean;
      data?: { balance_usd: number; balance_lbp: number };
      error?: string;
    }>;
  };

  // Vouchers (Gift Cards)
  vouchers: {
    create: (data: VoucherCreatePayload) => Promise<{
      success: boolean;
      voucher?: Voucher;
      transactionId?: number;
      error?: string;
    }>;
    /** `day` is the CLIENT's own local calendar day (`YYYY-MM-DD`, e.g. the
     *  frontend's `localDay()`), sent because the server can't be trusted to
     *  know the shop's timezone. */
    getAll: (
      filters?: {
        status?: "pending" | "redeemed" | "expired" | "cancelled";
        clientId?: number;
      },
      day?: string,
    ) => Promise<{ success: boolean; vouchers?: Voucher[]; error?: string }>;
    validate: (
      code: string,
      day?: string,
    ) => Promise<{ success: boolean; voucher?: Voucher; error?: string }>;
    /** LIRA-339: `data` = payout legs for the cash part, tender rate and the
     *  shop's own day. Omitted → cash refund. */
    cancel: (
      id: number,
      data?: VoucherCancelPayload,
    ) => Promise<{
      success: boolean;
      voucher?: Voucher;
      transactionId?: number;
      refunded?: {
        cash: { usd: number; lbp: number };
        toAccount: { usd: number; lbp: number };
      };
      error?: string;
    }>;
  };

  // Financial
  financial: {
    getDrawerNames: () => Promise<string[]>;
    // NOTE: field name must match what "financial:update-metadata" (omtHandlers.ts)
    // actually reads (client_name) — a prior mismatch (customer_name) type-checked
    // fine but silently dropped every client-name edit at runtime (rule 12).
    updateMetadata: (data: {
      id: number;
      client_name?: string;
      phone_number?: string;
      sender_name?: string;
      sender_phone?: string;
      receiver_name?: string;
      receiver_phone?: string;
      note?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
    /** LIRA-090 §5.2: charge a telecom catalog item to the shop's own carrier
     *  line (no customer, no sale row, no profit). Admin only.
     *  Debits the item's `cost_lbp` from the iPick/Katsh drawer and credits
     *  the item's full `credits` (USD) + `validity_days` to the target line. */
    selfChargeTelecomItem: (data: {
      mobileServiceItemId: number;
      carrierLineId?: number;
      transaction_time?: string;
      /** The CLIENT's own local calendar day (`YYYY-MM-DD`, e.g. the
       *  frontend's `localDay()`) — fed to the validity-extension projection
       *  so the shop's own day (not the server's, untrustworthy on web)
       *  decides VALID/GRACE/BURNED classification and the 365-day ceiling. */
      client_day?: string;
    }) => Promise<{
      success: boolean;
      data?: {
        transactionId: number;
        carrierLineId: number;
        costLbp: number;
        creditsAdded: number;
        validityDaysAdded: number;
      };
      error?: string;
    }>;
  };

  // Exchange
  exchange: {
    // LIRA-369 (rule 21): derived from exchangeSubmitSchema, never hand-copied.
    addTransaction: (data: ExchangeSubmitPayload) => Promise<{
      success: boolean;
      id?: number;
      error?: string;
      /**
       * The server-authoritative final `transactions.profit_usd` for this
       * exchange — ALWAYS present on success (mirrors `ExchangeOpResult` in
       * packages/core/src/services/ExchangeService.ts). The session-link
       * profit stamp (FEATURE_GUIDE §10/§11) must prefer this over both
       * `realizedProfitUsd` and the client's own pre-submit total.
       */
      bookedProfitUsd?: number;
      /**
       * EXCHANGE_LOT_SETTLEMENT.md Phase 3 — the SERVER-computed realized
       * profit for a lot-tracked toCurrency sell leg (mirrors
       * `ExchangeOpResult` in packages/core/src/services/ExchangeService.ts).
       * Wins over the client's pre-submit spread estimate when present.
       */
      realizedProfitUsd?: number;
      lotCoveredQty?: number;
      lotMarketQty?: number;
    }>;
    getHistory: (opts?: { all?: boolean }) => Promise<
      Array<{
        id: number;
        created_at: string;
        from_currency: string;
        to_currency: string;
        rate: number;
        amount_in: number;
        amount_out: number;
        // LIRA-131: now projected by ExchangeRepository.getColumns().
        is_refunded?: number;
        refunded_at?: string | null;
        /** EXCHANGE_LOT_SETTLEMENT.md Phase 4b — populated when this
         *  exchange created a lot (exotic-currency BUY leg); null otherwise. */
        lot_summary: SourceSummary | null;
        /** @see lot_summary — populated when this exchange consumed lot(s)
         *  (exotic-currency SELL leg); null otherwise. */
        settler_summary: SettlerSummary | null;
      }>
    >;
    updateMetadata: (data: {
      id: number;
      client_name?: string;
      note?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
  };

  // Binance
  binance: {
    addTransaction: (data: {
      type: "SEND" | "RECEIVE";
      amount: number;
      currencyCode?: string;
      description?: string;
      clientName?: string;
    }) => Promise<{
      success: boolean;
      id?: number;
      error?: string;
      // Structured error contract carried through FinancialService so the
      // frontend can switch on `code` instead of matching an error message
      // string (e.g. the FOR-partner secondary-system BusinessRuleError).
      // No drawer operation is blocked on insufficient funds: the RECEIVE
      // insufficient-funds panel this originally described
      // (InsufficientDrawerFundsError) was deleted when the owner reversed
      // the no-overdraw rule 2026-08-01 — the primary cash drawer may go
      // negative.
      code?: string;
      details?: unknown;
    }>;
    getHistory: (limit?: number) => Promise<
      Array<{
        id: number;
        created_at: string;
        type: string;
        amount: number;
        currency_code?: string;
        description?: string;
        client_name?: string;
      }>
    >;
    getTodayStats: () => Promise<{
      totalSent: number;
      totalReceived: number;
      count: number;
    }>;
  };

  // OMT/Whish Financial Services
  omt: {
    /**
     * NOTE (rule 12 parity pass, float-model fix 2026-07-30): this ambient
     * type previously described a stale `amountUSD`/`amountLBP`/
     * `commissionUSD`/`commissionLBP` shape that never matched
     * `electron-app/preload.ts`'s real `omt:add-transaction` signature — the
     * only caller, `addOMTTransaction` in `frontend/src/api/backendApi.ts`,
     * has always bypassed this type via `(window as any).api.omt
     * .addTransaction(payload)`, so the mismatch was silently inert. Rewritten
     * here to mirror preload.ts's actual parameter shape (including
     * omtFee/whishFee/includingFees — direction-agnostic, SEND and RECEIVE
     * both read them, per the owner's 2026-07-29 float-model decision) so the
     * two no longer drift if the `any` cast is ever removed.
     */
    // LIRA-319 (rule 21/12): core's schema input, never a hand copy.
    addTransaction: (
      data: import("@liratek/core").CreateFinancialServicePayload,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    getHistory: (
      provider?: string,
      opts?: { all?: boolean },
    ) => Promise<
      Array<{
        id: number;
        provider: string;
        service_type: string;
        amount_usd: number;
        amount_lbp: number;
        commission_usd: number;
        commission_lbp: number;
        created_at: string;
      }>
    >;
    getAnalytics: () => Promise<{
      today: { commissionUSD: number; commissionLBP: number; count: number };
      month: { commissionUSD: number; commissionLBP: number; count: number };
      byProvider: {
        provider: string;
        commission_usd: number;
        commission_lbp: number;
        count: number;
      }[];
    }>;
    getById: (id: number) => Promise<Record<string, unknown> | null>;
    getPaymentsByTransaction: (transactionId: number) => Promise<
      Array<{
        id: number;
        method: string;
        drawer_name: string;
        currency_code: string;
        amount: number;
        note: string | null;
        created_at: string;
      }>
    >;
  };

  // Recharge
  recharge: {
    getStock: () => Promise<{ mtc: number; alfa: number }>;
    getHistory: (
      provider: "MTC" | "Alfa",
      opts?: { all?: boolean },
    ) => Promise<
      Array<{
        id: number;
        carrier: string;
        recharge_type: string;
        amount: number;
        cost: number;
        price: number;
        currency_code: string;
        paid_by: string;
        phone_number: string | null;
        client_id: number | null;
        client_name: string | null;
        note: string | null;
        created_at: string;
        created_by: number;
        edited_by: string | null;
        edited_at: string | null;
        // LIRA-131: now projected by RechargeRepository.getColumns().
        is_refunded?: number;
        refunded_at?: string | null;
      }>
    >;
    // LIRA-250 follow-up — today's MTC/Alfa sales count/profit for the
    // Recharge page's Count/Profit + Total Profit cards.
    getTodayStats: (provider: "MTC" | "Alfa") => Promise<{
      count: number;
      profit_usd: number;
      profit_lbp: number;
      byCurrency: Array<{
        currency: string;
        commission: number;
        count: number;
      }>;
    }>;
    // Rule 21 (LIRA-319): the core schema's input type — incl. the extra
    // charge (`extra_usd`/`extra_lbp`).
    process: (
      data: import("@liratek/core").CreateRechargePayload,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    topUpApp: (data: {
      provider:
        | "MTC"
        | "Alfa"
        | "OMT_APP"
        | "WHISH_APP"
        | "OMT_SYSTEM"
        | "WHISH_SYSTEM"
        | "iPick"
        | "Katsh";
      amount: number;
      currency: "USD" | "LBP";
      sourceDrawer: string;
    }) => Promise<{ success: boolean; error?: string }>;
    topUpFromSupplier: (data: {
      provider: "iPick" | "Katsh" | "OMT_APP";
      amount: number;
      currency: "USD" | "LBP";
    }) => Promise<{ success: boolean; error?: string }>;
    // OMT open-credit account (LIRA-192) — the mirror of topUpFromSupplier:
    // wallet balance leaves OMT_App and the OMT account is credited
    // principal + commission (recognised at settlement, wave 2). Admin-only.
    cashoutToSupplier: (data: {
      provider: "OMT_APP";
      amount: number;
      currency: "USD" | "LBP";
    }) => Promise<{ success: boolean; error?: string; commission?: number }>;
    topUpFromPartner: (data: {
      provider: "WHISH_APP";
      partnerId: number;
      amount: number;
      currency: "USD" | "LBP";
    }) => Promise<{ success: boolean; error?: string }>;
    /** Payload type is `TopUpFromClientInput` (packages/core/src/validators/
     *  recharge.ts), not hand-copied (rule 21) — `payments[]` is required
     *  (the retired `cashPaid` scalar is gone from the wire) and every field
     *  the frontend sends (including `clientId`) must be declared here (rule
     *  12) or it is silently dropped by the IPC boundary. */
    topUpFromClient: (
      data: import("@liratek/core").TopUpFromClientInput,
    ) => Promise<{ success: boolean; error?: string }>;
    getDrawerBalances: () => Promise<
      Array<{
        name: string;
        usdBalance: number;
        lbpBalance: number;
        usdtBalance: number;
      }>
    >;
    updateMetadata: (data: {
      id: number;
      phone_number?: string;
      client_name?: string;
      note?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
  };

  // Suppliers
  suppliers: {
    list: (
      search?: string,
      includeInactive?: boolean,
    ) => Promise<
      Array<{
        id: number;
        name: string;
        contact_name: string | null;
        phone: string | null;
        note: string | null;
        is_active: number;
        module_key: string | null;
        provider: string | null;
        is_system: number;
        created_at: string;
        /** COMMISSION_AT_SETTLEMENT_PLAN.md D8 — Settlement UI's LUMP/RATE pre-select. */
        commission_entry_mode?: "LUMP" | "RATE";
        commission_rate?: number | null;
        /** LIRA-112 (D12, v151) — does this supplier earn commission at all
         *  (0 = never, e.g. iPick; 1 = yes, e.g. Katsh/every other supplier). */
        commission_eligible?: number;
        /** LIRA-112 (v151) — the currency `commission_rate` is denominated in. */
        commission_rate_currency?: "USD" | "LBP";
        /** OMT_OPEN_CREDIT_ACCOUNT_PLAN.md (LIRA-187/191, v176) — the
         *  account-parent self-FK; null for a standalone supplier and for
         *  an account parent itself (a parent is found by being pointed
         *  AT, never by pointing anywhere). Undefined on a connection that
         *  predates v176. */
        account_supplier_id?: number | null;
      }>
    >;
    getBalances: (
      includeInactive?: boolean,
    ) => Promise<
      Array<{ supplier_id: number; total_usd: number; total_lbp: number }>
    >;
    getLedger: (
      supplierId: number,
      limit?: number,
    ) => Promise<
      Array<{
        id: number;
        supplier_id: number;
        entry_type:
          | "TOP_UP"
          | "PAYMENT"
          | "ADJUSTMENT"
          | "SETTLEMENT"
          | "SALE_COST"
          | "CASH_PRIZE"
          | "STOCK_INTAKE"
          | "RECORDED_DEBT"
          | "DISCOUNT";
        amount_usd: number;
        amount_lbp: number;
        note: string | null;
        created_by: number | null;
        transaction_id: number | null;
        transaction_type: string | null;
        is_refunded?: number;
        refunded_at?: string | null;
        created_at: string;
        /** Display-only LEFT JOIN enrichment (SupplierRepository.getSupplierLedger)
         *  — the batch commission collected at a bills-only settlement, when
         *  this row IS that settlement's SETTLEMENT row. Not a ledger amount;
         *  never summed into the balance. */
        settlement_commission_usd?: number | null;
        /** @see settlement_commission_usd */
        settlement_commission_lbp?: number | null;
      }>
    >;
    // OMT open-credit account (LIRA-188) — read-only rollup across the
    // account parent (OMT) and its children (OMT App, iPick). No role gate.
    getAccountBalances: () => Promise<AccountBalance[]>;
    getAccountLedger: (
      accountSupplierId: number,
      limit?: number,
      range?: SupplierDayRangeInput,
    ) => Promise<AccountLedgerEntry[]>;
    /** LIRA-343 T033a — an account parent's Transactions window. */
    getAccountTransactions: (
      accountSupplierId: number,
      limit?: number,
      range?: SupplierDayRangeInput,
    ) => Promise<SupplierTransaction[]>;
    getAccountUnsettled: (
      accountSupplierId: number,
    ) => Promise<AccountUnsettledRow[]>;
    /** LIRA-370 — the shares OMT still owes the shop on this account. */
    getAccountOwedShares: (
      accountSupplierId: number,
    ) => Promise<AccountOwedShare[]>;
    /** LIRA-343 — every account row whose shop day is in `month`. */
    getAccountMonthRows: (
      accountSupplierId: number,
      month: AccountMonthInput["month"],
    ) => Promise<AccountUnsettledRow[]>;
    /** LIRA-343 — what is behind one shop day (rows, payers, R7 tag). */
    getAccountDayDetail: (
      accountSupplierId: number,
      shopDay: AccountDayInput["day"],
    ) => Promise<AccountDayDetailRow[]>;
    getAccountExpectedStatement: (
      accountSupplierId: number,
      coveredTypes?: OmtCoveredTypesInput,
      upToDay?: AccountExpectedStatementParamsInput["up_to_day"],
    ) => Promise<AccountExpectedStatement>;
    create: (data: {
      name: string;
      contact_name?: string;
      phone?: string;
      note?: string;
      // LIRA-297 (rule 12): the adapter has always sent these and the handler
      // forwards them (SupplierCreateSchema) — the type just never said so.
      module_key?: string;
      provider?: string;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    /** LIRA-191 (OMT_OPEN_CREDIT_ACCOUNT_PLAN.md §5) — set (a positive id) or
     *  clear (null) a supplier's account parent. Mirrors
     *  `supplierAccountLinkSchema` (rule 12). */
    updateAccountLink: (data: {
      supplier_id: number;
      account_supplier_id: number | null;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    /** LIRA-362 — archive/unarchive a supplier. */
    setArchived: (
      data: SupplierArchiveInput,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    // Derived from the core schema (rule 21) — includes LIRA-352's
    // transaction_time.
    addLedgerEntry: (
      data: SupplierLedgerEntryPayload,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    getUnsettledTransactions: (provider: string) => Promise<
      Array<{
        id: number;
        service_type: string;
        amount: number;
        currency: string;
        commission: number;
        omt_fee: number | null;
        omt_service_type: string | null;
        client_name: string | null;
        /** Repository-computed owed-per-row (SUPPLIER_OWED_EXPR). */
        supplier_owed: number;
        created_at: string;
      }>
    >;
    getAllTransactions: (
      provider: string,
      limit?: number,
      range?: SupplierDayRangeInput,
    ) => Promise<SupplierTransaction[]>;
    getUnsettledSummary: () => Promise<UnsettledSummary[]>;
    settleTransactions: (data: {
      supplier_id: number;
      financial_service_ids: number[];
      amount_usd: number;
      amount_lbp: number;
      commission_usd: number;
      commission_lbp: number;
      // COMMISSION_AT_SETTLEMENT_PLAN.md D8 — entry mode + audit snapshot of
      // the rate/count used for a new-model (commission_model=1) batch.
      // Ignored for a legacy batch.
      entry_mode?: "LUMP" | "RATE";
      commission_rate?: number;
      commission_unit_count?: number;
      /** Owner follow-up (2026-08-13) — bills-only batch only: 'TOP_UP'
       *  (default) credits the provider's own drawer, 'OTHER_PAYMENT' means
       *  `payments` below carries the real collection legs instead. See
       *  SupplierRepository.SettleTransactionsData for the full contract. */
      commission_collection_mode?: "TOP_UP" | "OTHER_PAYMENT";
      /** @deprecated no longer used to move money — see SupplierRepository.SettleTransactionsData */
      drawer_name?: string;
      note?: string;
      /** Owner decision 2026-10-07 — the Settle sheet's payment-input
       *  rate, stamped on SUPPLIER_SETTLEMENT (supplierSettleSchema). */
      exchange_rate?: number;
      payments?: Array<{
        method: string;
        currency_code: string;
        amount: number;
        direction?: "IN" | "OUT";
        /** LIRA-399 — this leg's own drawer choice (cash lines). */
        cash_drawer?: "SYSTEM" | "GENERAL";
      }>;
      /** LIRA-256 — OMT commission types this settlement's statement covers
       *  (absent = all types). Rule 12: mirrors the core settle schema. */
      covered_omt_service_types?: OmtCoveredTypesInput;
      /** LIRA-310 — Waive (supplier settle discount, ≤ $5 / 450,000 LBP).
       *  Rule 12/23: mirrors the core settle schema's `discount`. */
      discount?: { amount_usd: number; amount_lbp: number; reason?: string };
      /** LIRA-371 — "OMT Cash Drawer | General" (supplierSettleSchema). */
      cash_drawer?: "SYSTEM" | "GENERAL";
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    // OMT open-credit account settlement (LIRA-189, CONTRACT_W2.md §2.1) — ONE
    // payment across the account parent (OMT) + its children (OMT App,
    // iPick), allocated per child by the repository. `account_supplier_id`
    // travels inside `data` (unlike the REST route, IPC has no URL to source
    // it from). The repository re-validates every selected id against
    // account membership — the client's selection is never trusted.
    // LIRA-322 (rules 12/21) — the core schema's input type, never a
    // hand-copied literal (it lacked `per_currency`/`expected_owed`).
    settleAccount: (
      data: SupplierSettleAccountPayload,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    // LIRA-344 — Remove credit on the OMT account (admin). Rule 21: the core
    // schema's input type.
    removeAccountCredit: (data: RemoveAccountCreditPayload) => Promise<{
      success: boolean;
      id?: number;
      transaction_id?: number;
      expense_id?: number;
      error?: string;
    }>;
    // LIRA-313 (rule 21) — the core schema's input type: per-leg
    // `direction` (change legs) and the PAY-only bundled `discount`.
    recordCashflow: (
      data: SupplierCashflowPayload,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    // NOTE: the standalone write-off (CQ-10) was REMOVED (owner decision D8,
    // SUPPLIER_STOCK_INTAKE_PLAN.md) — the bundled Pay-form discount above
    // (recordCashflow's `discount` field) is the surviving forgiveness path.
    getProductBalances: () => Promise<
      Array<{ supplier_id: number; total_usd: number; total_lbp: number }>
    >;
    /** Event-based product-supplier stock value: SUM(quantity_remaining *
     *  unit_cost_usd) per supplier over open batches — replaces the
     *  recomputed-from-live-stock balance model. */
    getProductStockValue: () => Promise<
      Array<{ supplier_id: number; stock_value_usd: number }>
    >;
    getProductItems: (supplierId: number) => Promise<
      Array<{
        product_id: number;
        name: string;
        quantity: number;
        cost: number;
        total: number;
        created_at: string;
      }>
    >;
    getPurchases: (supplierId: number) => Promise<
      Array<{
        id: number;
        supplier_id: number;
        total_usd: number;
        paid_usd: number;
        status: "PAID" | "PARTIAL" | "UNPAID";
        note: string | null;
        created_by: number | null;
        created_at: string;
        updated_at: string;
      }>
    >;
    createPurchase: (data: {
      supplier_id: number;
      total_usd: number;
      note?: string;
    }) => Promise<
      | { success: boolean; id?: number; error?: string }
      | {
          id: number;
          supplier_id: number;
          total_usd: number;
          paid_usd: number;
          status: "PAID" | "PARTIAL" | "UNPAID";
          note: string | null;
          created_by: number | null;
          created_at: string;
          updated_at: string;
        }
    >;
    /** LIRA-087 (migration v189) — record a supplier debt without a product
     *  line yet; a later `inventory.receiveStock` call can attach products
     *  to it via `attach_to_recorded_debt_id`. */
    recordDebt: (data: {
      supplier_id: number;
      amount_usd: number;
      amount_lbp: number;
      note?: string | null;
    }) => Promise<{
      success: boolean;
      ledgerEntryId?: number;
      transactionId?: number;
      error?: string;
    }>;
    getOpenRecordedDebts: (
      supplierId: number,
    ) => Promise<Array<import("@liratek/core").SupplierLedgerEntryEntity>>;
  };

  // Loto
  loto: {
    sell: (
      data: LotoSellPayload,
    ) => Promise<{ success: boolean; ticket?: any; error?: string }>;
    get: (
      id: number,
    ) => Promise<{ success: boolean; ticket?: any; error?: string }>;
    getByDateRange: (
      from: string,
      to: string,
    ) => Promise<{
      success: boolean;
      tickets?: any[];
      error?: string;
    }>;
    getUncheckpointed: () => Promise<{
      success: boolean;
      tickets?: any[];
      error?: string;
    }>;
    update: (
      id: number,
      data: any,
    ) => Promise<{
      success: boolean;
      ticket?: any;
      error?: string;
    }>;
    report: (
      from: string,
      to: string,
    ) => Promise<{
      success: boolean;
      reportData?: LotoReportData;
      error?: string;
    }>;
    settlement: (
      from: string,
      to: string,
    ) => Promise<{
      success: boolean;
      settlement?: {
        totalSales: number;
        totalFees: number;
        totalCommission: number;
        totalPrizes: number;
        shopPaysSupplier: number;
        supplierPaysShop: number;
        netSettlement: number;
      };
      error?: string;
    }>;
    checkpoint: {
      create: (data: {
        checkpoint_date: string;
        period_start: string;
        period_end: string;
        note?: string;
      }) => Promise<{ success: boolean; checkpoint?: any; error?: string }>;
      get: (
        id: number,
      ) => Promise<{ success: boolean; checkpoint?: any; error?: string }>;
      getByDate: (
        date: string,
      ) => Promise<{ success: boolean; checkpoint?: any; error?: string }>;
      getByDateRange: (
        from: string,
        to: string,
      ) => Promise<{
        success: boolean;
        checkpoints?: any[];
        error?: string;
      }>;
      getUnsettled: () => Promise<{
        success: boolean;
        checkpoints?: any[];
        error?: string;
      }>;
      update: (
        id: number,
        data: any,
      ) => Promise<{
        success: boolean;
        checkpoint?: any;
        error?: string;
      }>;
      markSettled: (
        id: number,
        settledAt?: string,
        settlementId?: number,
      ) => Promise<{
        success: boolean;
        checkpoint?: any;
        error?: string;
      }>;
      settle: (data: LotoCheckpointSettlePayload) => Promise<{
        success: boolean;
        checkpoint?: any;
        error?: string;
      }>;
      getTotalSalesUnsettled: () => Promise<{
        success: boolean;
        totalSales?: number;
        error?: string;
      }>;
      getTotalCommissionUnsettled: () => Promise<{
        success: boolean;
        totalCommission?: number;
        error?: string;
      }>;
      getLast: () => Promise<{
        success: boolean;
        checkpoint?: any;
        error?: string;
      }>;
      createScheduled: (
        checkpointDate?: string,
      ) => Promise<{ success: boolean; checkpoint?: any; error?: string }>;
      delete: (id: number) => Promise<{ success: boolean; error?: string }>;
      settleBatch: (
        data: LotoCheckpointsSettleBatchPayload,
      ) => Promise<{ success: boolean; checkpoints?: any[]; error?: string }>;
    };
    cashPrize: {
      create: (data: {
        ticket_number?: string;
        prize_amount: number;
        customer_name?: string;
        prize_date?: string;
        note?: string;
      }) => Promise<{ success: boolean; prize?: any; error?: string }>;
      getByDateRange: (
        from: string,
        to: string,
      ) => Promise<{
        success: boolean;
        prizes?: any[];
        error?: string;
      }>;
      getUnreimbursed: () => Promise<{
        success: boolean;
        prizes?: any[];
        error?: string;
      }>;
      markReimbursed: (
        id: number,
        reimbursedDate?: string,
        settlementId?: number,
      ) => Promise<{
        success: boolean;
        prize?: any;
        error?: string;
      }>;
      getTotalUnreimbursed: () => Promise<{
        success: boolean;
        total?: number;
        error?: string;
      }>;
    };
    fees: {
      create: (data: {
        fee_amount: number;
        fee_month: string;
        fee_year: number;
        recorded_date?: string;
        note?: string;
      }) => Promise<{ success: boolean; fee?: any; error?: string }>;
      get: (
        year: number,
      ) => Promise<{ success: boolean; fees?: any[]; error?: string }>;
      pay: (
        id: number,
      ) => Promise<{ success: boolean; fee?: any; error?: string }>;
    };
    settings: {
      get: () => Promise<{
        success: boolean;
        settings?: Record<string, string>;
        error?: string;
      }>;
      update: (
        key: string,
        value: string,
      ) => Promise<{
        success: boolean;
        setting?: any;
        error?: string;
      }>;
    };
    updateMetadata: (data: {
      id: number;
      note?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
  };

  // Maintenance
  maintenance: {
    save: (job: {
      id?: number;
      device_name: string;
      issue_description: string;
      cost_usd: number;
      price_usd: number;
      cost_lbp?: number;
      price_lbp?: number;
      currency?: "USD" | "LBP";
      client_id?: number | null;
      client_name?: string;
      client_phone?: string;
      discount_usd?: number;
      final_amount_usd?: number;
      final_amount_lbp?: number;
      paid_usd?: number;
      paid_lbp?: number;
      exchange_rate?: number;
      status?: "Received" | "In_Progress" | "Ready" | "Delivered";
      transaction_time?: string;
      // LIRA-176 phase 6 — attached parts. `undefined` means "leave the
      // job's parts untouched"; never default this to [] at any call site
      // (see MaintenanceRepository.syncParts's doc comment) or a
      // status-only resave wipes the job's parts and leaks stock.
      parts?: Array<{
        id?: number;
        product_id: number;
        quantity: number;
        unit_price_usd?: number;
      }>;
      allowOutOfStock?: boolean;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    getJobs: (statusFilter?: string) => Promise<
      Array<{
        id: number;
        device_name: string;
        issue_description: string;
        cost_usd: number;
        price_usd: number;
        cost_lbp: number;
        price_lbp: number;
        currency: string;
        final_amount_lbp?: number;
        client_name?: string;
        client_phone?: string;
        status: string;
        created_at: string;
        paid_usd: number;
        paid_lbp: number;
        parts_cost_usd?: number;
        parts_price_usd?: number;
        // LIRA-176 phase 6 — jobs list now carries each job's attached parts.
        parts: Array<{
          id: number;
          maintenance_id: number;
          product_id: number;
          product_name: string;
          quantity: number;
          unit_cost_usd: number;
          unit_price_usd: number;
          stock_restored: number;
          created_at: string;
          updated_at: string;
        }>;
      }>
    >;
    // LIRA-176 phase 6 — one job's status transition history, chronological
    // (oldest first). A read — returns the RAW array (empty on failure),
    // matching getJobs above, never an envelope.
    getStatusHistory: (jobId: number) => Promise<
      Array<{
        id: number;
        maintenance_id: number;
        from_status: string | null;
        to_status: string;
        changed_by: number | null;
        note: string | null;
        created_at: string;
      }>
    >;
    delete: (id: number) => Promise<{ success: boolean; error?: string }>;
    updateMetadata: (data: {
      id: number;
      client_name?: string;
      device_name?: string;
      issue_description?: string;
      note?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
  };

  // Settings
  settings: {
    getAll: () => Promise<Array<{ key_name: string; value: string }>>;
    update: (key: string, value: string) => Promise<{ success: boolean }>;
  };

  // WhatsApp
  whatsapp: {
    sendTest: (
      recipientPhone: string,
      shopName: string,
    ) => Promise<{ success: boolean; messageId?: string; error?: string }>;
    sendMessage: (
      recipientPhone: string,
      message: string,
    ) => Promise<{ success: boolean; messageId?: string; error?: string }>;
  };

  // Voice Bot
  voicebot: {
    parse: (
      text: string,
      currentModule: string,
    ) => Promise<{
      success: boolean;
      command?: {
        module: string;
        action: string;
        entities: {
          amount?: number;
          phone?: string;
          name?: string;
          product?: string;
          quantity?: number;
          serviceType?: "SEND" | "RECEIVE";
        };
      };
      error?: string;
    }>;
    execute: (command: {
      module: string;
      action: string;
      entities: {
        amount?: number;
        phone?: string;
        name?: string;
        product?: string;
        quantity?: number;
        serviceType?: "SEND" | "RECEIVE";
      };
    }) => Promise<{
      success: boolean;
      message?: string;
      entities?: any;
      error?: string;
      route?: string;
    }>;
  };

  // Closing
  closing: {
    getSystemExpectedBalancesDynamic: () => Promise<
      Record<string, Record<string, number>>
    >;
    getDailyStatsSnapshot: (
      data?: DailyStatsSnapshotQuery,
    ) => Promise<DailyStatsSnapshot>;
    recalculateDrawerBalances: () => Promise<{
      success: boolean;
      error?: string;
    }>;
    getCheckpointTimeline: (
      filters: import("@liratek/core").CheckpointFilters,
    ) => Promise<{
      success: boolean;
      checkpoints?: Array<import("@liratek/core").CheckpointRecord>;
      /** LIRA-335 — how many differences are still open. */
      open_count?: number;
      error?: string;
    }>;
    /** LIRA-335 — differences money saved at `at` could still resolve.
     *  Admin and staff; for staff `resolutions` is [] and `closed_by_name`
     *  is null. */
    getOpenDifferencesAfter: (
      data: import("@liratek/core").OpenDifferencesAfterInput,
    ) => Promise<{
      success: boolean;
      data?: Array<import("@liratek/core").CheckpointDifferenceView>;
      error?: string;
    }>;
    /** LIRA-335 — admin only. */
    closeDifference: (
      data: import("@liratek/core").CloseCheckpointDifferenceInput,
    ) => Promise<{
      success: boolean;
      data?: import("@liratek/core").CheckpointDifferenceView;
      error?: string;
    }>;
    /** LIRA-335 — admin only. */
    reopenDifference: (
      data: import("@liratek/core").ReopenCheckpointDifferenceInput,
    ) => Promise<{
      success: boolean;
      data?: import("@liratek/core").CheckpointDifferenceView;
      error?: string;
    }>;
    /** LIRA-252 wave 2 — Checkpoint Timeline companion read for manual
     *  carrier-line (MTC/Alfa) drawer adjustments (CARRIER_LINE_ADJUSTMENT
     *  transactions). */
    getCarrierLineAdjustments: (filters: {
      date_from?: string;
      date_to?: string;
      drawer_name?: string;
    }) => Promise<{
      success: boolean;
      adjustments?: Array<{
        id: number;
        created_at: string;
        user_id: number | null;
        user_name: string;
        amount_usd: number;
        summary: string;
        metadata_json: string | null;
      }>;
      error?: string;
    }>;
    // Unified checkpoint API
    createCheckpoint: (data: {
      /** Ignored: the main process books the checkpoint under the
       *  session's user (LIRA-297, REST parity). Kept optional for older
       *  callers. */
      user_id?: number;
      drawer_name: string;
      notes?: string;
      report_path?: string;
      amounts: Array<{
        drawer_name: string;
        currency_code: string;
        expected_amount: number;
        physical_amount: number;
      }>;
      /** The CLIENT's own local calendar day (YYYY-MM-DD, e.g. from the
       *  frontend's `localDay()` helper), sent because the server can't be
       *  trusted to know the shop's timezone. */
      closing_date?: string;
      /** Per-line SIM counts, MTC/Alfa only (carrier-lines-validity Phase 3). */
      carrier_lines?: Array<{
        carrier_line_id: number;
        counted_credits: number;
        counted_expires_at?: string | null;
      }>;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    getLastCheckpointActuals: () => Promise<{
      success: boolean;
      data?: Record<string, Record<string, number>>;
      error?: string;
    }>;
    /** LIRA-289 — per drawer, its last count and the sales recorded since. */
    getSinceLastCount: (data: { drawers: string[] }) => Promise<{
      success: boolean;
      data?: Array<import("@liratek/core").SinceLastCountDrawer>;
      error?: string;
    }>;
    getLastCheckpointPerDrawer: () => Promise<{
      success: boolean;
      data?: Record<
        string,
        {
          drawer_name: string;
          checked_at: string;
          amounts: Record<string, { physical: number; expected: number }>;
        }
      >;
      error?: string;
    }>;
    /** `day` is the CLIENT's own local calendar day (`YYYY-MM-DD`, e.g. the
     *  frontend's `localDay()`), sent because the server can't be trusted to
     *  know the shop's timezone. */
    hasOpeningBalanceToday: (day?: string) => Promise<boolean>;
    hasInitialBalancesSet: () => Promise<boolean>;
    hasStartingCheckpoint: () => Promise<boolean>;
    getInitialCheckpointDate: () => Promise<string | null>;
    updateDailyClosing: (
      data: UpdateDailyClosingIpcInput,
    ) => Promise<{ success: boolean; error?: string }>;
  };

  // Drawer Top-Up
  drawerTopUp: {
    create: (data: {
      amount_usd: number;
      amount_lbp: number;
      notes?: string;
      transaction_time?: string;
      /** External (Cash In) mode only — see preload.ts doc. */
      extra_currencies?: {
        currency_code: string;
        amount: number;
        /** EXCHANGE_LOT_SETTLEMENT.md Q3, refined 2026-08-23 — operator
         *  cost-basis override, sent only via the modal's "edit" link. */
        acquisition_usd_per_unit?: number;
        /** NEW (2026-08-23 refinement) — live-feed USD-per-unit rate for a
         *  currency with no configured exchange_rates row. */
        market_usd_per_unit_hint?: number;
      }[];
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    createFromDrawer: (data: {
      amount_usd: number;
      amount_lbp: number;
      source_drawer: string;
      notes?: string;
      transaction_time?: string;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    /** Generic, reversible cash transfer between any two of the shop's own
     *  drawers (Primary Cash Drawer plan §8.6) — General <-> the primary
     *  cash drawer (OMT_System/Whish_System) is the pair the UI exposes.
     *  Replaces the retired `fundSystem` (one-directional, owner-confirmed
     *  2026-07-29 float model). `code`/`details` surface
     *  any AppError's structured payload (the general envelope contract) —
     *  switch on `code`, never a message string match. */
    transfer: (data: {
      fromDrawer: string;
      toDrawer: string;
      amount_usd: number;
      amount_lbp: number;
      notes?: string;
      transaction_time?: string;
    }) => Promise<{
      success: boolean;
      id?: number;
      error?: string;
      code?: string;
      details?: unknown;
    }>;
    getSourceDrawers: () => Promise<{
      success: boolean;
      data?: Array<{
        drawer_name: string;
        balance_usd: number;
        balance_lbp: number;
      }>;
      error?: string;
    }>;
    getHistory: (limit?: number) => Promise<{
      success: boolean;
      data?: Array<{
        id: number;
        amount_usd: number;
        amount_lbp: number;
        notes: string | null;
        created_by: number;
        created_at: string;
      }>;
      error?: string;
    }>;
  };

  // Drawer Cash-Out
  drawerCashout: {
    create: (data: {
      amount_usd: number;
      amount_lbp: number;
      extra_currencies?: { currency_code: string; amount: number }[];
      notes: string;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    getHistory: (limit?: number) => Promise<{
      success: boolean;
      data?: Array<{
        id: number;
        amount_usd: number;
        amount_lbp: number;
        notes: string;
        created_by: number | null;
        created_at: string;
        updated_at: string;
      }>;
      error?: string;
    }>;
  };

  // Wallet Exchange — convert a provider wallet's own USD balance to LBP
  // (or vice versa), OMT App / Whish App only.
  walletExchange: {
    create: (data: {
      drawerName: "OMT_App" | "Whish_App";
      fromCurrency: "USD" | "LBP";
      toCurrency: "USD" | "LBP";
      amountIn: number;
      rate: number;
      note?: string;
    }) => Promise<{
      success: boolean;
      id?: number;
      amountOut?: number;
      error?: string;
    }>;
    getHistory: (
      drawerName?: "OMT_App" | "Whish_App",
      limit?: number,
    ) => Promise<{
      success: boolean;
      data?: Array<{
        id: number;
        drawer_name: "OMT_App" | "Whish_App";
        from_currency: "USD" | "LBP";
        to_currency: "USD" | "LBP";
        amount_in: number;
        amount_out: number;
        rate: number;
        note: string | null;
        created_by: number | null;
        is_refunded: number;
        refunded_at: string | null;
        created_at: string;
        updated_at: string;
      }>;
      error?: string;
    }>;
  };

  // Exchange Lots (EXCHANGE_LOT_SETTLEMENT.md Phase 4a) — cost-basis lot
  // tracking read/admin API for exotic-currency exchange positions.
  exchangeLots: {
    preview: (data: {
      currencyCode: string;
      qty: number;
      unitProceedsUsd: number;
      /** The exchange's fromCurrency — lets the server detect a cross pair
       *  (both sides non-USD) with no USD rate anchor and skip a fabricated
       *  preview (reason: "NO_RATE_ANCHOR") rather than mirroring reality. */
      fromCurrency?: string;
    }) => Promise<
      | { success: true; lotTracked: false; reason?: "NO_RATE_ANCHOR" }
      | {
          success: true;
          lotTracked: true;
          marketUnitCostUsd: number;
          settlements: Array<{
            id: number | null;
            lot_id: number | null;
            basis_source: "LOT" | "MARKET";
            qty: number;
            unit_cost_usd: number;
            unit_proceeds_usd: number;
            profit_usd: number;
          }>;
          realizedProfitUsd: number;
          coveredQty: number;
          marketQty: number;
        }
      | { success: false; error: string }
    >;
    getPositions: () => Promise<{
      success: boolean;
      data?: Array<{
        currency_code: string;
        open_qty: number;
        avg_unit_cost_usd: number;
        lot_count: number;
        current_market_unit_usd: number | null;
        unrealized_profit_usd: number | null;
      }>;
      error?: string;
    }>;
    getBreakdown: (exchangeId: number) => Promise<{
      success: boolean;
      data?: {
        asSettler: Array<{
          id: number;
          tenant_id: number | null;
          lot_id: number | null;
          basis_source: "LOT" | "MARKET";
          settled_by_table: string;
          settled_by_id: number;
          qty: number;
          unit_cost_usd: number;
          unit_proceeds_usd: number;
          profit_usd: number;
          is_refunded: number;
          refunded_at: string | null;
          created_at: string;
          updated_at: string;
          lot_acquired_at: string | null;
          lot_source_table: string | null;
          lot_source_id: number | null;
        }>;
        againstSource: Array<{
          id: number;
          tenant_id: number | null;
          lot_id: number | null;
          basis_source: "LOT" | "MARKET";
          settled_by_table: string;
          settled_by_id: number;
          qty: number;
          unit_cost_usd: number;
          unit_proceeds_usd: number;
          profit_usd: number;
          is_refunded: number;
          refunded_at: string | null;
          created_at: string;
          updated_at: string;
        }>;
      };
      error?: string;
    }>;
    adjust: (data: {
      currencyCode: string;
      qty: number;
      unitCostUsd?: number;
      note?: string;
    }) => Promise<{
      success: boolean;
      data?: {
        adjustment: {
          id: number;
          tenant_id: number | null;
          currency_code: string;
          qty: number;
          unit_cost_usd: number | null;
          note: string | null;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        lot?: {
          id: number;
          tenant_id: number | null;
          currency_code: string;
          drawer_name: string;
          source_type: "EXCHANGE_BUY" | "DRAWER_TOPUP" | "ADJUSTMENT";
          source_table: string | null;
          source_id: number | null;
          original_qty: number;
          remaining_qty: number;
          unit_cost_usd: number;
          acquired_at: string;
          is_voided: number;
          created_at: string;
          updated_at: string;
        };
        consume?: {
          settlements: Array<{
            id: number | null;
            lot_id: number | null;
            basis_source: "LOT" | "MARKET";
            qty: number;
            unit_cost_usd: number;
            unit_proceeds_usd: number;
            profit_usd: number;
          }>;
          realizedProfitUsd: number;
          coveredQty: number;
          marketQty: number;
        };
      };
      error?: string;
    }>;
  };

  // Warranty (LIRA-296 — warranty for any item).
  warranty: {
    search: (data: WarrantySearchInput) => Promise<{
      success: boolean;
      data?: WarrantySearchRow[];
      /** LIRA-296 follow-up: in-stock units whose serial is the query. */
      inStockUnits?: WarrantyInStockUnit[];
      error?: string;
    }>;
    claim: (
      data: CreateWarrantyClaimInput,
    ) => Promise<WarrantyEnvelope<WarrantyClaimResultData>>;
    claimsFor: (
      data: WarrantyClaimsForInput,
    ) => Promise<WarrantyEnvelope<WarrantyClaimView[]>>;
    voidClaim: (
      data: VoidWarrantyClaimInput,
    ) => Promise<WarrantyEnvelope<WarrantyClaimView>>;
    listDefective: (
      data: ListDefectiveItemsInput,
    ) => Promise<WarrantyEnvelope<DefectiveItemView[]>>;
    resolveDefective: (
      data: ResolveDefectiveInput,
    ) => Promise<WarrantyEnvelope<DefectiveItemView>>;
    // P3 — supplier returns and the report (admin).
    createSupplierReturn: (
      data: CreateSupplierReturnInput,
    ) => Promise<WarrantyEnvelope<SupplierReturnView>>;
    closeSupplierReturn: (
      data: CloseSupplierReturnInput,
    ) => Promise<WarrantyEnvelope<SupplierReturnView>>;
    listSupplierReturns: (
      data: ListSupplierReturnsInput,
    ) => Promise<WarrantyEnvelope<SupplierReturnView[]>>;
    report: (
      data: WarrantyReportInput,
    ) => Promise<WarrantyEnvelope<WarrantyReport>>;
  };

  // Product Units (LIRA-143 Phase 5 — phone IMEI units & warranty) —
  // intake/read API over the per-IMEI phone unit tracker.
  productUnits: {
    register: (data: { product_id: number; imeis: string[] }) => Promise<{
      success: boolean;
      data?: {
        units: ProductUnit[];
        drift: {
          inStockUnits: number;
          stockQuantity: number;
          matches: boolean;
        };
      };
      error?: string;
    }>;
    getForProduct: (
      productId: number,
      status?: "IN_STOCK" | "SOLD",
    ) => Promise<{ success: boolean; data?: ProductUnit[]; error?: string }>;
    /** The Phone Units management view — filtered, paginated, warranty-
     *  stamped units across all products. */
    list: (filters: ProductUnitListFilters) => Promise<{
      success: boolean;
      data?: ProductUnitListResult;
      error?: string;
    }>;
    getSummary: (productIds: number[]) => Promise<{
      success: boolean;
      data?: Record<number, ProductUnitSummary>;
      error?: string;
    }>;
    delete: (unitId: number) => Promise<{ success: boolean; error?: string }>;
    getStory: (imei: string) => Promise<{
      success: boolean;
      data?: ProductUnitStory[];
      error?: string;
    }>;
    /** Phase 6 refund UI — the units linked to a sale being refunded. */
    getForSaleItems: (
      saleItemIds: number[],
    ) => Promise<{ success: boolean; data?: ProductUnit[]; error?: string }>;
  };

  // Session
  session: {
    start: (
      data: StartSessionIpcInput,
    ) => Promise<{ success: boolean; sessionId?: number; error?: string }>;
    getActiveSessions: () => Promise<{
      success: boolean;
      sessions?: Array<{
        id: number;
        customer_name?: string;
        customer_phone?: string;
        customer_notes?: string;
        user_id?: number;
        started_at: string;
        closed_at?: string;
        started_by: string;
        closed_by?: string;
        is_active: 1 | 0;
      }>;
      error?: string;
    }>;
    close: (
      sessionId: number,
      closedBy: string,
    ) => Promise<{ success: boolean; error?: string }>;
    delete: (
      sessionId: number,
    ) => Promise<{ success: boolean; error?: string }>;
    update: (
      sessionId: number,
      data: UpdateSessionInput,
    ) => Promise<{ success: boolean; error?: string }>;
    list: () => Promise<{ success: boolean; sessions?: any[]; error?: string }>;
    linkTransaction: (
      data: LinkSessionTransactionInput,
    ) => Promise<{ success: boolean; linked: boolean; error?: string }>;
    /** Rule 21: the core schema's input type (sessionCheckoutSchema),
     *  including kept_change_usd / kept_change_lbp. */
    checkout: (data: SessionCheckoutPayload) => Promise<{
      success: boolean;
      results?: Array<{
        cartItemId: string;
        module: string;
        transactionId: number;
        success: boolean;
        error?: string;
      }>;
      checkoutTotal?: number;
      itemCount?: number;
      error?: string;
    }>;
    getTransactions: (sessionId: number) => Promise<{
      success: boolean;
      transactions?: any[];
      error?: string;
    }>;
    getTodaySessions: () => Promise<{
      success: boolean;
      sessions?: Array<{
        id: number;
        customer_name?: string;
        customer_phone?: string;
        customer_notes?: string;
        started_at: string;
        closed_at?: string;
        started_by: string;
        closed_by?: string;
        is_active: 0 | 1;
        checkout_total_usd: number;
        checkout_total_lbp: number;
        checkout_profit_usd: number;
        checkout_profit_lbp: number;
        item_count: number;
        total_usd: number;
        total_lbp: number;
        total_profit_usd: number;
        total_profit_lbp: number;
      }>;
      error?: string;
    }>;
    getTodayAllSessions: () => Promise<{
      success: boolean;
      sessions?: Array<{
        id: number;
        customer_name?: string;
        customer_phone?: string;
        customer_notes?: string;
        started_at: string;
        closed_at?: string;
        started_by: string;
        closed_by?: string;
        is_active: 0 | 1;
      }>;
      error?: string;
    }>;
    getByDateRange: (
      from: string,
      to: string,
    ) => Promise<{
      success: boolean;
      sessions?: Array<{
        id: number;
        customer_name?: string;
        customer_phone?: string;
        customer_notes?: string;
        started_at: string;
        closed_at?: string;
        started_by: string;
        closed_by?: string;
        is_active: 0 | 1;
        checkout_total_usd: number;
        checkout_total_lbp: number;
        checkout_profit_usd: number;
        checkout_profit_lbp: number;
        item_count: number;
        total_usd: number;
        total_lbp: number;
        total_profit_usd: number;
        total_profit_lbp: number;
      }>;
      error?: string;
    }>;
    getByCustomer: (data: {
      customerName: string;
      customerPhone?: string | undefined;
    }) => Promise<{ success: boolean; sessions?: any[]; error?: string }>;

    // Cart persistence
    cartAdd: (
      sessionId: number,
      item: SessionCartAddInput,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    cartGet: (sessionId: number) => Promise<{
      success: boolean;
      items?: Array<{
        id: number;
        session_id: number;
        item_id: string;
        module: string;
        label: string;
        amount: number;
        currency: string;
        form_data: string;
        ipc_channel: string;
        user_id?: number;
        created_at: string;
      }>;
      error?: string;
    }>;
    cartRemove: (
      sessionId: number,
      itemId: string,
    ) => Promise<{ success: boolean; error?: string }>;
    cartClear: (
      sessionId: number,
    ) => Promise<{ success: boolean; error?: string }>;
  };

  // Currencies
  currencies: {
    list: () => Promise<
      Array<{ code: string; name: string; is_active: number }>
    >;
    get: (
      code: string,
    ) => Promise<{ code: string; name: string; is_active: number } | null>;
    allDrawerCurrencies: () => Promise<Record<string, string[]>>;
    countableDrawerCurrencies: () => Promise<Record<string, string[]>>;
    setDrawerCurrencies: (
      drawerName: string,
      currencies: string[],
    ) => Promise<{ success: boolean; error?: string }>;
  };

  // Transactions
  transactions: {
    list: (filter?: { date?: string; type?: string }) => Promise<any[]>;
    get: (id: number) => Promise<any | null>;
    getById: (id: number) => Promise<any | null>;
    /** LIRA-069 W1.c/d: resolve the unified transaction for a module row
     *  (e.g. sourceTable "recharges", sourceId recharges.id). */
    getBySource: (sourceTable: string, sourceId: number) => Promise<any | null>;
    /** RCP-3: customer-facing payment legs for one transaction (service receipts). */
    getCustomerLegs: (id: number) => Promise<
      Array<{
        method: string;
        currency_code: string;
        amount: number;
        direction: "IN" | "OUT";
      }>
    >;
    // LIRA-064: returns the unified journal rows, each with a structured
    // `payments` array (in/out legs joined from the payments table). The
    // handler returns the raw array (no { success } envelope).
    getRecent: (
      limit?: number,
      filters?: Record<string, unknown>,
    ) => Promise<RecentTransaction[]>;
    /** LIRA-389 — the Summary view (`transactions:summary`). */
    summary: (payload: TransactionSummaryInput) => Promise<{
      success: boolean;
      data?: TransactionSummaryResult;
      error?: string;
    }>;
    getCashFlowByDate: (
      from: string,
      to: string,
    ) => Promise<
      Array<{
        date: string;
        currency_code: string;
        total_in: number;
        total_out: number;
      }>
    >;
    void: (id: number) => Promise<{
      success: boolean;
      reversalId?: number;
      error?: string;
    }>;
    /** LIRA-236 — the Transactions-page refund modal's `bookedRate`/
     *  `bookedRateSource` default (the transaction's own recorded rate, else
     *  the day's fallback). Read-only, no write. */
    getRefundBookedRate: (id: number) => Promise<
      | {
          success: true;
          bookedRate: number;
          bookedRateSource: "sale" | "transaction" | "fallback";
        }
      | { success: false; error?: string }
    >;
    /** LIRA-078: refundLegs is optional — omit for the default reversal
     *  (mirrors the original payment legs verbatim); when provided, each
     *  entry overrides the return method for one currency (method-override
     *  only — amount/currencyCode must net to the original's own total).
     *  LIRA-143 phase 5: refundUnitExtras is optional too — the phone-refund
     *  UI's per-unit defective/warranty-override flags, riding alongside
     *  refundLegs on the SAME call. LIRA-236: exchangeRate is optional too —
     *  the rate the refund popup was showing at confirm time (meaningful
     *  only alongside refundLegs, whose TOTAL VALUE is then validated at
     *  that rate instead of the old per-currency rule). */
    refund: (
      id: number,
      refundLegs?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
      }>,
      refundUnitExtras?: Array<{
        unit_id: number;
        is_defective?: boolean;
        warranty_override_until?: string | null;
      }>,
      exchangeRate?: number,
      /** Owner decision 2026-10-07 — refund kept change (the server checks
       *  it against refundLegs). */
      keptChange?: RefundKeptChangeInput,
      /** LIRA-342 — the customer gave change back (6th positional arg). */
      addedChange?: RefundAddedChangeInput,
      /** LIRA-413 — refund Discount / Extra (7th / 8th positional). */
      refundDiscount?: RefundAdjustInput["refundDiscount"],
      refundExtra?: RefundAdjustInput["refundExtra"],
    ) => Promise<{
      success: boolean;
      refundId?: number;
      error?: string;
    }>;
    /** CARRIER_LEGS_VOID_ASYMMETRY.md (design B+): void every non-voided
     *  member of a multi-unit split checkout in ONE transaction. A single
     *  void/refund of one member alone is refused (see the guard error). */
    voidCheckoutGroup: (groupId: string) => Promise<{
      success: boolean;
      groupId?: string;
      memberCount?: number;
      voidedTransactionIds?: number[];
      reversalIds?: number[];
      error?: string;
    }>;
    /** LIRA-201c (OWNER_NOTES_REMAINING_BUILD.md #11-C): void/refund every
     *  item in a customer-session basket, plus its pooled cash leg(s) and
     *  pooled debt (Session Debt / CREDIT_DEPOSIT), in ONE transaction.
     *  Replaces the "Basket item — see admin to reverse" dead end. */
    voidSessionBasket: (sessionId: number) => Promise<{
      success: boolean;
      sessionId?: number;
      itemCount?: number;
      reversedTransactionIds?: number[];
      reversalIds?: number[];
      error?: string;
    }>;
    refundSessionBasket: (sessionId: number) => Promise<{
      success: boolean;
      sessionId?: number;
      itemCount?: number;
      reversedTransactionIds?: number[];
      reversalIds?: number[];
      error?: string;
    }>;
    /** LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §7) — refund ONE (or,
     *  with saleItemId omitted on a SALE member, every remaining) line of a
     *  customer-session basket item, in ONE db transaction. The item-level
     *  sibling of refundSessionBasket above, which reverses the WHOLE
     *  basket. Payload/result types imported directly from @liratek/core
     *  (rule 21) rather than hand-copied. */
    refundSessionBasketItem: (
      data: import("@liratek/core").SessionItemRefundInput,
    ) => Promise<
      | ({
          success: true;
        } & import("@liratek/core").RefundSessionBasketItemResult)
      | { success: false; error?: string }
    >;
    /** Read-only preview for the item-refund form's pre-fill (the account
     *  reduction + default proportional legs). */
    getSessionItemRefundPreview: (
      data: import("@liratek/core").SessionItemRefundPreviewInput,
    ) => Promise<
      | ({ success: true } & import("@liratek/core").SessionItemRefundPreview)
      | { success: false; error?: string }
    >;
  };

  // Profits
  profits: {
    // PFU-types-1 (verifier round-1 fix) — was a stale hand-typed shape
    // (`totalRevenueUsd`/...) that hasn't matched the real
    // ProfitService.getSummary return in a long time; now the core type
    // itself (rule 21), imported directly instead of hand-copied.
    summary: (
      startDate: string,
      endDate: string,
    ) => Promise<import("@liratek/core").ProfitSummary>;
    byModule: (
      startDate: string,
      endDate: string,
    ) => Promise<import("@liratek/core").ProfitByModule[]>;
    byDate: (startDate: string, endDate: string) => Promise<any[]>;
    byPaymentMethod: (startDate: string, endDate: string) => Promise<any[]>;
    byUser: (startDate: string, endDate: string) => Promise<any[]>;
    byClient: (
      startDate: string,
      endDate: string,
      clientId?: number,
    ) => Promise<any[]>;
    pending: (startDate: string, endDate: string) => Promise<any[]>;
    // By Module drill-down "Show transactions" list (2026-09-24,
    // OWNER_NOTES_REMAINING_BUILD.md #14 slice 2).
    moduleDetail: (
      moduleKey: string,
      startDate: string,
      endDate: string,
    ) => Promise<import("@liratek/core").ProfitModuleDetail>;
    // Commissions tab (OWNER_NOTES_2026-09-21.md §6, lane LC) — Profits-gated,
    // separate from the pre-existing `getOMTAnalytics`/supplier
    // unsettled-summary channels the Services/Recharge pages use.
    commissions: (
      startDate: string,
      endDate: string,
    ) => Promise<import("@liratek/core").CommissionsReport>;
    // Profits password gate (frozen contract). passwordStatus returns the
    // RAW shape (reads are raw); the other three return the write envelope.
    passwordStatus: () => Promise<{ isSet: boolean }>;
    setPassword: (
      password: string,
    ) => Promise<{ success: boolean; error?: string }>;
    unlock: (password: string) => Promise<{ success: boolean; error?: string }>;
    lock: () => Promise<{ success: boolean; error?: string }>;
  };

  // Diagnostics
  diagnostics: {
    getSyncErrors: () => Promise<any[]>;
    foreignKeyCheck: () => Promise<{
      success: boolean;
      rows?: any[];
      error?: string;
    }>;
    getDbPath: () => Promise<{
      success: boolean;
      path?: string;
      source?: string;
      error?: string;
    }>;
  };

  // Database path management + reset (LIRA-165)
  database: {
    isJoinInstallation: () => Promise<{
      success: boolean;
      isJoin: boolean;
      error?: string;
    }>;
    browse: () => Promise<{
      success: boolean;
      canceled?: boolean;
      path?: string;
      error?: string;
    }>;
    changePath: (newPath: string) => Promise<{
      success: boolean;
      error?: string;
    }>;
    resetPreview: () => Promise<{
      success: boolean;
      data?: DatabaseResetPreview;
      error?: string;
    }>;
    reset: (data: { confirmation: string }) => Promise<{
      success: boolean;
      data?: DatabaseResetResult;
      error?: string;
    }>;
  };

  // Report
  report: {
    generateDaily: (
      date: string,
    ) => Promise<{ success: boolean; path?: string; error?: string }>;
    generateWeekly: (
      startDate: string,
      endDate: string,
    ) => Promise<{ success: boolean; path?: string; error?: string }>;
    generateMonthly: (
      year: number,
      month: number,
    ) => Promise<{ success: boolean; path?: string; error?: string }>;
    listBackups: () => Promise<{
      success: boolean;
      backups?: any[];
      error?: string;
    }>;
    backupDatabase: () => Promise<{
      success: boolean;
      path?: string;
      error?: string;
    }>;
    verifyBackup: (
      backupPath: string,
    ) => Promise<{ ok: boolean; success?: boolean; error?: string }>;
    restoreDatabase: (
      backupPath: string,
    ) => Promise<{ success: boolean; error?: string }>;
    deleteBackup: (
      backupPath: string,
    ) => Promise<{ success: boolean; error?: string }>;
    getBackupDir: () => Promise<{
      success: boolean;
      path?: string;
      error?: string;
    }>;
    pickBackupDir: () => Promise<{
      success: boolean;
      path?: string;
      canceled?: boolean;
      error?: string;
    }>;
    setBackupDir: (dir: string) => Promise<{
      success: boolean;
      path?: string;
      error?: string;
    }>;
  };

  // Updater
  updater: {
    getStatus: () => Promise<{
      packaged: boolean;
      platform: string;
      version: string;
      updateAvailable?: boolean;
      downloadProgress?: number;
      devMode?: boolean;
      updateInfo?: {
        version: string;
        releaseDate: string;
        releaseNotes: string;
      };
    }>;
    check: () => Promise<{
      success: boolean;
      updateAvailable?: boolean;
      devMode?: boolean;
      updateInfo?: {
        version: string;
        releaseDate: string;
        releaseNotes: string;
      };
      error?: string;
    }>;
    download: () => Promise<{ success: boolean; error?: string }>;
    quitAndInstall: () => void;
    onUpdateAvailable: (cb: (_event: any, info: any) => void) => () => void;
    onUpdateNotAvailable: (cb: (_event: any) => void) => () => void;
    onDownloadProgress: (
      cb: (_event: any, progress: any) => void,
    ) => () => void;
    onUpdateDownloaded: (cb: (info: any) => void) => () => void;
    onError: (cb: (error: any) => void) => () => void;
  };

  // Setup Wizard
  setup: {
    isRequired: () => Promise<{
      success: boolean;
      isRequired: boolean;
      error?: string;
    }>;
    // Core schema input (validators/setup.ts). drawer_amounts and
    // drawer_currency_config travel with the wizard state but the handler
    // ignores them — StepComplete.tsx applies them after logging in.
    complete: (
      payload: CompleteSetupInput,
    ) => Promise<{ success: boolean; adminUserId?: number; error?: string }>;
    reset: () => Promise<{ success: boolean; error?: string }>;
    testDatabasePath: (
      path: string,
    ) => Promise<{ success: boolean; error?: string }>;
    detectNetworkDb: () => Promise<{
      success: boolean;
      databases: Array<{ path: string; shopName: string }>;
      error?: string;
    }>;
    joinExistingShop: (payload: {
      dbPath: string;
      users: Array<{ username: string; password: string; role: string }>;
    }) => Promise<{
      success: boolean;
      requiresRestart?: boolean;
      shopName?: string;
      error?: string;
    }>;
    browseForDatabase: () => Promise<{
      success: boolean;
      path?: string;
      shopName?: string;
      canceled?: boolean;
      error?: string;
    }>;
    relaunch: () => Promise<void>;
  };

  // Mobile Service Items (dynamic catalog)
  mobileServiceItems: {
    getAll: () => Promise<{
      success: boolean;
      data?: MobileServiceItem[];
      error?: string;
    }>;
    getAllAdmin: () => Promise<{
      success: boolean;
      data?: MobileServiceItem[];
      error?: string;
    }>;
    getByProvider: (provider: string) => Promise<{
      success: boolean;
      data?: MobileServiceItem[];
      error?: string;
    }>;
    getByProviderCategory: (
      provider: string,
      category: string,
    ) => Promise<{
      success: boolean;
      data?: MobileServiceItem[];
      error?: string;
    }>;
    getCategories: (provider: string) => Promise<{
      success: boolean;
      data?: string[];
      error?: string;
    }>;
    getSubcategories: (
      provider: string,
      category: string,
    ) => Promise<{
      success: boolean;
      data?: string[];
      error?: string;
    }>;
    create: (data: {
      provider: string;
      category: string;
      subcategory: string;
      label: string;
      cost_lbp: number;
      sell_lbp: number;
      sort_order?: number;
      is_active?: number;
      validity_days?: number | null;
      credits?: number | null;
      /** LIRA-090 (v140) Only-Days split columns — nullable, all optional. */
      days_cost_lbp?: number | null;
      sell_days_lbp?: number | null;
      sell_credit_lbp?: number | null;
      /** v160: per-card override of the returnable credit maximum; null = computed. */
      max_returned_credits_usd?: number | null;
      /** v218 (LIRA-324): USD price pair; null = not sold in USD. */
      cost_usd?: number | null;
      sell_usd?: number | null;
    }) => Promise<{
      success: boolean;
      data?: MobileServiceItem;
      error?: string;
    }>;
    update: (
      id: number,
      data: {
        label?: string;
        cost_lbp?: number;
        sell_lbp?: number;
        sort_order?: number;
        is_active?: number;
        validity_days?: number | null;
        credits?: number | null;
        /** LIRA-090 (v140) Only-Days split columns — nullable, all optional. */
        days_cost_lbp?: number | null;
        sell_days_lbp?: number | null;
        sell_credit_lbp?: number | null;
        /** v160: per-card override of the returnable credit maximum; null = computed. */
        max_returned_credits_usd?: number | null;
        /** v218 (LIRA-324): USD price pair; null = not sold in USD. */
        cost_usd?: number | null;
        sell_usd?: number | null;
      },
    ) => Promise<{
      success: boolean;
      data?: MobileServiceItem;
      error?: string;
    }>;
    toggleActive: (id: number) => Promise<{
      success: boolean;
      data?: MobileServiceItem;
      error?: string;
    }>;
    delete: (id: number) => Promise<{
      success: boolean;
      error?: string;
    }>;
    seed: (
      items: {
        provider: string;
        category: string;
        subcategory: string;
        label: string;
        cost_lbp: number;
        sell_lbp: number;
        sort_order?: number;
        validity_days?: number | null;
        credits?: number | null;
        // TELECOM_DAYS_COST_PLAN.md §4.3 — fresh-install Only-Days split cost.
        days_cost_lbp?: number | null;
        // TELECOM_CREDIT_RATE_PLAN.md — fresh-install days-only sell price.
        sell_days_lbp?: number | null;
        /** v218 (LIRA-324): Whish App USD price pair. */
        cost_usd?: number | null;
        sell_usd?: number | null;
      }[],
    ) => Promise<{
      success: boolean;
      count?: number;
      error?: string;
    }>;
    count: () => Promise<{
      success: boolean;
      data?: number;
      error?: string;
    }>;
  };

  // Carrier Lines (LIRA W6.a — shop SIM-line tracking; informational only)
  /** LIRA-364 — Monthly progress (admin-only, read-only). */
  kpi: {
    listSnapshots: () => Promise<KpiProgressResponse>;
  };
  /**
   * Licence / subscription (desktop only).
   *
   * `status` reads the LOCAL subscription row, so it is instant and works
   * offline. `check` and `setKey` talk to the licence server and both fail
   * open: a caller never has to handle a network error to keep working.
   */
  license: {
    status: () => Promise<{
      success: boolean;
      data?: {
        licenseKeyMasked: string | null;
        hasLicenseKey: boolean;
        serverUrl: string | null;
        subscription: {
          status: string;
          plan: string;
          canWrite: boolean;
          currentPeriodEnd: string | null;
          graceEndsAt: string | null;
          entitledModules: string[] | null;
        } | null;
      };
      error?: string;
    }>;
    setKey: (data: { licenseKey: string | null }) => Promise<{
      success: boolean;
      data?: { checked: boolean; detail: string };
      error?: string;
    }>;
    check: () => Promise<{
      success: boolean;
      data?: { checked: boolean; detail: string };
      error?: string;
    }>;
  };

  /**
   * LIRA-306 offline desktop fallback (desktop-only, E1). Reach these through
   * `useApi()` (getOfflineStatus, pairThisPc, …), never directly.
   */
  offline: {
    status: () => Promise<{
      success: boolean;
      data?: OfflineStatusView;
      error?: string;
    }>;
    pair: (payload: DesktopPairInput) => Promise<{
      success: boolean;
      data?: { deviceNo: number; shopName: string };
      error?: string;
      code?: string;
    }>;
    unpair: (payload: DesktopUnpairInput) => Promise<OfflineEnvelope>;
    goOffline: () => Promise<OfflineEnvelope>;
    backToWeb: () => Promise<OfflineEnvelope>;
    sendNow: () => Promise<{
      success: boolean;
      data?: { sent: number; waiting: number };
      error?: string;
    }>;
    openWebApp: () => Promise<OfflineEnvelope>;
    installUpdate: () => Promise<OfflineEnvelope>;
    /** LIRA-377 — clears the status view's `restoreNotice` banner. */
    dismissRestoreNotice: () => Promise<{ success: boolean; error?: string }>;
  };

  /** LIRA-312 — must match preload.ts's `wrongNumbers` binding. */
  wrongNumbers: {
    list: (query?: ListWrongNumbersQueryInput) => Promise<{
      success: boolean;
      data?: WrongNumberCardRow[];
      error?: string;
    }>;
    /** LIRA-325 — the card a sale sold (data: null when unknown). */
    saleCard: (query: WrongNumberSaleCardQueryInput) => Promise<{
      success: boolean;
      data?: WrongNumberCardItem | null;
      error?: string;
    }>;
    record: (
      data: RecordWrongNumberInput,
    ) => Promise<WrongNumberResult<RecordWrongNumberResultData>>;
    credits: (
      data: WrongNumberCreditsInput,
    ) => Promise<WrongNumberResult<WrongNumberCreditsResultData>>;
  };

  /** LIRA-309 — must match preload.ts's `resaleLines` binding. */
  resaleLines: {
    list: (query?: ListResaleLinesQueryInput) => Promise<{
      success: boolean;
      data?: ResaleLineRow[];
      error?: string;
    }>;
    save: (data: SaveResaleLineInput) => Promise<{
      success: boolean;
      data?: ResaleLineEntity;
      error?: string;
    }>;
    writeOff: (data: WriteOffResaleLineInput) => Promise<{
      success: boolean;
      data?: { expense_id: number };
      error?: string;
    }>;
    recharge: (
      data: RechargeResaleLineInput,
    ) => Promise<ResaleLineRechargeResult>;
    /** LIRA-337 — give part of a line's credit back to a shop line. */
    giveBack: (
      data: GiveBackResaleLineInput,
    ) => Promise<ResaleLineGiveBackResult>;
  };

  carrierLines: {
    getActiveByCarrier: (carrier: "alfa" | "mtc") => Promise<{
      success: boolean;
      data?: CarrierLine[];
      error?: string;
    }>;
    getAllActive: () => Promise<{
      success: boolean;
      data?: CarrierLine[];
      error?: string;
    }>;
    getAllAdmin: () => Promise<{
      success: boolean;
      data?: CarrierLine[];
      error?: string;
    }>;
    create: (data: {
      carrier: "alfa" | "mtc";
      phone_number: string;
      label?: string | null;
      credits?: number;
      validity_expires_at?: string | null;
      notes?: string | null;
    }) => Promise<{ success: boolean; data?: CarrierLine; error?: string }>;
    update: (
      id: number,
      data: {
        carrier?: "alfa" | "mtc";
        phone_number?: string;
        label?: string | null;
        credits?: number;
        validity_expires_at?: string | null;
        notes?: string | null;
        is_active?: number;
      },
    ) => Promise<{ success: boolean; data?: CarrierLine; error?: string }>;
    updateBalance: (
      id: number,
      data: { credits?: number; validity_expires_at?: string | null },
    ) => Promise<{ success: boolean; data?: CarrierLine; error?: string }>;
    /** LIRA-145: record CONSUMPTION of a line's credits as a `Line_Usage`
     *  expense (admin + staff). NOT a balance edit — `updateBalance` above
     *  overwrites `credits` and books nothing; this books the difference at
     *  face value ($1/credit, USD), debits the carrier's credit drawer, and
     *  links a `carrier_line_movements` row to the expense's transaction so
     *  the generic void path restores the line.
     *
     *  `newCredits` is the line's NEW balance (the UI resolves an
     *  "amount used" entry to this before calling). `expectedCurrentCredits`
     *  is the optimistic-concurrency guard: send the balance the form was
     *  rendered against and the server rejects if the line has moved since.
     *  The server rejects a missing/archived line and any delta below $0.01. */
    recordUsage: (data: {
      carrierLineId: number;
      newCredits: number;
      expectedCurrentCredits?: number;
      note?: string;
    }) => Promise<{
      success: boolean;
      data?: RecordCarrierLineUsageResult;
      error?: string;
    }>;
    archive: (
      id: number,
    ) => Promise<{ success: boolean; data?: CarrierLine; error?: string }>;
    toggleActive: (
      id: number,
    ) => Promise<{ success: boolean; data?: CarrierLine; error?: string }>;
    /** LIRA-090: get the current primary line for a carrier (null when none
     *  is configured). Read-only; no role gate. */
    getPrimary: (carrier: "alfa" | "mtc") => Promise<{
      success: boolean;
      data?: CarrierLine | null;
      error?: string;
    }>;
    /** LIRA-090: designate a line as the primary for its carrier (admin only).
     *  Atomically clears the previous holder. */
    setPrimary: (
      id: number,
    ) => Promise<{ success: boolean; data?: CarrierLine; error?: string }>;
    /** v184 (#28, LIRA-218) — the "days still to send" list: every PENDING
     *  delivery, across every line. Read-only; no role gate. */
    getOwedDeliveriesPending: () => Promise<{
      success: boolean;
      data?: CarrierLineOwedDelivery[];
      error?: string;
    }>;
    /** v184 (#28) — mark a pending delivery as physically sent (admin +
     *  staff). Pure checklist bookkeeping: no second sale, no second charge,
     *  no `days_owed` write. */
    markOwedDeliverySent: (data: { deliveryId: number }) => Promise<{
      success: boolean;
      data?: CarrierLineOwedDelivery;
      error?: string;
    }>;
  };

  // LIRA-333 — open a WhatsApp link outside LiraTek (preload `app`).
  app: {
    openExternal: (
      data: OpenExternalUrlInput,
    ) => Promise<{ success: boolean; error?: string }>;
  };

  // Display / Zoom
  display: {
    setZoomFactor: (factor: number) => void;
    getZoomFactor: () => number;
    fixFocus: () => void;
  };

  print: {
    getPrinters: () => Promise<
      { name: string; displayName: string; description: string }[]
    >;
    silentPrint: (
      html: string,
      printerName: string,
      options?: any,
    ) => Promise<{ success: boolean; error?: string }>;
    printWithDialog: (
      html: string,
    ) => Promise<{ success: boolean; error?: string }>;
  };

  // Custom Services
  customServices: {
    list: (filter?: {
      date?: string;
      /** LIRA-083 — filter by work status. */
      workStatus?: "Received" | "In_Progress" | "Ready" | "Delivered";
    }) => Promise<
      Array<{
        id: number;
        description: string;
        cost_usd: number;
        cost_lbp: number;
        price_usd: number;
        price_lbp: number;
        profit_usd: number;
        profit_lbp: number;
        paid_by: string;
        status: string;
        client_id: number | null;
        client_name: string | null;
        phone_number: string | null;
        note: string | null;
        created_by: number | null;
        created_at: string;
        /** LIRA-155 — where an insurance-style service's paperwork sits, or
         *  null for a non-insurance service (not fulfilment-tracked). */
        fulfillment_status:
          | "ORDERED"
          | "ISSUED"
          | "RECEIVED"
          | "DELIVERED"
          | null;
        /** Stamped only when fulfillment_status reaches 'DELIVERED'. */
        fulfilled_at: string | null;
        /** LIRA-083 — work-in-progress lifecycle, separate from `status`
         *  (accounting). Defaults to 'Received' for new rows. */
        work_status: "Received" | "In_Progress" | "Ready" | "Delivered";
        /** LIRA-360 — NULL for non-insurance and pre-v227 insurance. */
        insurance_type: InsuranceType | null;
      }>
    >;
    get: (id: number) => Promise<{
      id: number;
      description: string;
      cost_usd: number;
      cost_lbp: number;
      price_usd: number;
      price_lbp: number;
      profit_usd: number;
      profit_lbp: number;
      paid_by: string;
      status: string;
      client_id: number | null;
      client_name: string | null;
      phone_number: string | null;
      note: string | null;
      created_by: number | null;
      created_at: string;
      /** LIRA-155 — where an insurance-style service's paperwork sits, or
       *  null for a non-insurance service (not fulfilment-tracked). */
      fulfillment_status:
        | "ORDERED"
        | "ISSUED"
        | "RECEIVED"
        | "DELIVERED"
        | null;
      /** Stamped only when fulfillment_status reaches 'DELIVERED'. */
      fulfilled_at: string | null;
      /** LIRA-083 — work-in-progress lifecycle, separate from `status`
       *  (accounting). Defaults to 'Received' for new rows. */
      work_status: "Received" | "In_Progress" | "Ready" | "Delivered";
      /** LIRA-360 — NULL for non-insurance and pre-v227 insurance. */
      insurance_type: InsuranceType | null;
    } | null>;
    summary: () => Promise<{
      count: number;
      totalCostUsd: number;
      totalCostLbp: number;
      totalPriceUsd: number;
      totalPriceLbp: number;
      totalProfitUsd: number;
      totalProfitLbp: number;
    }>;
    /** Rule 21: the core schema's input type (createCustomServiceSchema). */
    add: (
      data: CreateCustomServicePayload,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
    delete: (id: number) => Promise<{ success: boolean; error?: string }>;
    updateMetadata: (data: {
      id: number;
      description?: string;
      client_name?: string;
      phone_number?: string;
      note?: string;
      category?: string;
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
    /** LIRA-155 — advance an insurance-style custom service's fulfilment
     *  status. Moves no money; a request whose transition isn't the single
     *  legal next step (or targets a non-tracked/not-found row) answers
     *  { success: false, error } — enforced server-side, not by this type. */
    advanceFulfillment: (data: {
      id: number;
      fulfillment_status: "ORDERED" | "ISSUED" | "RECEIVED" | "DELIVERED";
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
    /** LIRA-083 — set a custom service's WORK status. Moves no money; no
     *  transition-legality check (by design, unlike advanceFulfillment). */
    setWorkStatus: (data: {
      id: number;
      work_status: "Received" | "In_Progress" | "Ready" | "Delivered";
    }) => Promise<{ success: boolean; data?: unknown; error?: string }>;
    /** LIRA-360 — insurance renewal reminders + "Won't renew". */
    insuranceRenewals: (
      query?: InsuranceRenewalsQueryPayload,
    ) => Promise<InsuranceRenewal[]>;
    dismissInsuranceRenewal: (
      data: DismissInsuranceRenewalPayload,
    ) => Promise<{ success: boolean; error?: string }>;
  };

  // LIRA-326 — Mobile Recharge basket checkout (automatic walk-in session).
  rechargeBasket: {
    checkout: (data: RechargeBasketCheckoutPayload) => Promise<{
      success: boolean;
      sessionId?: number;
      results?: Array<{
        cartItemId: string;
        module: string;
        transactionId: number;
        success: boolean;
        error?: string;
      }>;
      checkoutTotalUsd?: number;
      checkoutTotalLbp?: number;
      itemCount?: number;
      error?: string;
    }>;
    // LIRA-327 — basket-wide For Partner submit (all-or-nothing).
    partnerOrder: (data: RechargePartnerOrderPayload) => Promise<{
      success: boolean;
      ids?: number[];
      error?: string;
    }>;
  };

  // Hold Money (cash held on behalf of a client)
  holdMoney: {
    list: (filter?: { status?: "held" | "collected" }) => Promise<{
      success: boolean;
      data?: Array<{
        id: number;
        client_name: string;
        phone_number: string | null;
        client_id: number | null;
        usd_amount: number;
        lbp_amount: number;
        status: "held" | "collected";
        notes: string | null;
        created_by: number | null;
        collected_by: number | null;
        collected_at: string | null;
        created_at: string;
        updated_at: string;
        remaining_usd: number;
        remaining_lbp: number;
      }>;
      error?: string;
    }>;
    active: () => Promise<{
      success: boolean;
      data?: Array<{
        id: number;
        client_name: string;
        phone_number: string | null;
        client_id: number | null;
        usd_amount: number;
        lbp_amount: number;
        status: "held" | "collected";
        notes: string | null;
        created_by: number | null;
        collected_by: number | null;
        collected_at: string | null;
        created_at: string;
        updated_at: string;
        remaining_usd: number;
        remaining_lbp: number;
      }>;
      error?: string;
    }>;
    create: (data: {
      client_name: string;
      phone_number?: string;
      client_id?: number | null;
      usd_amount?: number;
      lbp_amount?: number;
      notes?: string;
      transaction_time?: string;
      payments?: Array<{
        method: string;
        currency_code: string;
        amount: number;
        direction?: "IN" | "OUT";
        /** LIRA-399 — this leg's own drawer choice (cash lines). */
        cash_drawer?: "SYSTEM" | "GENERAL";
      }>;
      exchange_rate?: number;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    pickups: (holdMoneyId: number) => Promise<{
      success: boolean;
      data?: Array<{
        id: number;
        hold_money_id: number;
        transaction_id: number | null;
        usd_amount: number;
        lbp_amount: number;
        is_voided: number;
        voided_by: number | null;
        voided_at: string | null;
        created_by: number | null;
        created_at: string;
        updated_at: string;
      }>;
      error?: string;
    }>;
    collect: (data: {
      id: number;
      usd_amount?: number;
      lbp_amount?: number;
      payments?: Array<{
        method: string;
        currency_code: string;
        amount: number;
        direction?: "IN" | "OUT";
        /** LIRA-399 — this leg's own drawer choice (cash lines). */
        cash_drawer?: "SYSTEM" | "GENERAL";
      }>;
      exchange_rate?: number;
      transaction_time?: string;
      // Kept change on a one-currency pickup (owner decision 2026-10-07) —
      // a claim the server verifies (resolveKeptChange, payer "payout").
      kept_change_usd?: number;
      kept_change_lbp?: number;
      // LIRA-334: payout round-up (roundingGivenFields).
      rounding_given_usd?: number;
      rounding_given_lbp?: number;
      // LIRA-336: change the customer adds (addedChangeFields) + their lines
      // (one-currency pickups only).
      added_change_usd?: number;
      added_change_lbp?: number;
      customerPayments?: Array<import("@liratek/core").CustomerLegInput>;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    voidPickup: (
      pickupId: number,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
  };

  // Service Presets
  servicePresets: {
    list: (filter?: {
      category?: string;
      includeInactive?: boolean;
    }) => Promise<{
      success: boolean;
      data?: Array<{
        id: number;
        name: string;
        category: string;
        cost_usd: number;
        cost_lbp: number;
        price_usd: number;
        price_lbp: number;
        is_active: number;
        sort_order: number;
        created_at: string;
        updated_at: string;
      }>;
      error?: string;
    }>;
    create: (data: {
      name: string;
      category: string;
      cost_usd?: number;
      cost_lbp?: number;
      price_usd?: number;
      price_lbp?: number;
      is_active?: number;
      sort_order?: number;
    }) => Promise<{
      success: boolean;
      data?: {
        id: number;
        name: string;
        category: string;
        cost_usd: number;
        cost_lbp: number;
        price_usd: number;
        price_lbp: number;
        is_active: number;
        sort_order: number;
        created_at: string;
        updated_at: string;
      };
      error?: string;
    }>;
    update: (
      id: number,
      data: {
        name?: string;
        category?: string;
        cost_usd?: number;
        cost_lbp?: number;
        price_usd?: number;
        price_lbp?: number;
        is_active?: number;
        sort_order?: number;
      },
    ) => Promise<{
      success: boolean;
      data?: {
        id: number;
        name: string;
        category: string;
        cost_usd: number;
        cost_lbp: number;
        price_usd: number;
        price_lbp: number;
        is_active: number;
        sort_order: number;
        created_at: string;
        updated_at: string;
      };
      error?: string;
    }>;
    delete: (id: number) => Promise<{ success: boolean; error?: string }>;
  };

  // Audit Log
  audit: {
    getRecent: (limit?: number) => Promise<{
      success: boolean;
      rows?: AuditLogEntry[];
      error?: string;
    }>;
    search: (filters: AuditSearchFilters) => Promise<{
      success: boolean;
      rows?: AuditLogEntry[];
      total?: number;
      error?: string;
    }>;
    getByEntity: (
      entityType: string,
      entityId: string,
    ) => Promise<{
      success: boolean;
      rows?: AuditLogEntry[];
      error?: string;
    }>;
  };

  // Partners
  partners: {
    getAll: (includeInactive?: boolean) => Promise<Partner[]>;
    getById: (id: number) => Promise<Partner>;
    create: (data: {
      name: string;
      phone?: string;
      notes?: string;
      system_association?: string | null;
    }) => Promise<{ success: boolean; data?: Partner; error?: string }>;
    update: (
      id: number,
      data: {
        name?: string;
        phone?: string;
        notes?: string;
        system_association?: string | null;
      },
    ) => Promise<{ success: boolean; data?: Partner; error?: string }>;
    deactivate: (id: number) => Promise<{ success: boolean; error?: string }>;
    activate: (id: number) => Promise<{ success: boolean; error?: string }>;
    getBalance: (partnerId: number) => Promise<PartnerBalance>;
    getAllBalances: (
      includeInactive?: boolean,
    ) => Promise<PartnerWithBalance[]>;
    getLedger: (
      partnerId: number,
      filters?: LedgerFilters,
    ) => Promise<{
      partner: Partner;
      balance: PartnerBalance;
      breakdown: PartnerBalanceBreakdown;
      entries: PartnerLedgerEntry[];
    }>;
    recordTransaction: (data: {
      partnerId: number;
      transactionType: string;
      referenceTable?: string;
      referenceId?: number;
      amount: number;
      currency: string;
      direction: "DEBIT" | "CREDIT";
      notes?: string;
    }) => Promise<{
      success: boolean;
      data?: PartnerLedgerEntry;
      error?: string;
    }>;
    settle: (data: {
      partnerId: number;
      amount: number;
      currency: string;
      settlementMethod: string;
      notes?: string;
      /** CQ-10: bundled discount — forgives part of what the partner owes
       *  alongside the settlement. Posts a signed-profit 'DISCOUNT' row. */
      discount?: { amount_usd: number; amount_lbp: number; reason?: string };
      /** CQ-11 — split-leg settlement (MultiPaymentInput), e.g. $60 CASH +
       *  $40 OMT. Every leg's currency_code must match `currency` above and
       *  legs must sum to `amount` (±0.005); when present it supersedes
       *  `settlementMethod` for money movement (still required — stamped on
       *  the partner_ledger row; CHECK-constrained, so it must be a real
       *  method, never "SPLIT"). CLIENT_ACCOUNT settles no money and can
       *  never appear as a leg. */
      payments?: Array<{
        method: string;
        currency_code: string;
        amount: number;
      }>;
      /** Owner decision 2026-10-07 — the settle modal's payment-input rate,
       *  stamped on PARTNER_SETTLEMENT (partnerSettleSchema). */
      exchange_rate?: number;
    }) => Promise<{
      success: boolean;
      data?: PartnerLedgerEntry;
      error?: string;
    }>;
    /** CQ-10: standalone partner write-off (admin-only) — we forgive what
     *  the partner owes us; capped server-side at the outstanding balance
     *  per currency. */
    writeOff: (data: {
      partnerId: number;
      amount_usd: number;
      amount_lbp: number;
      reason?: string;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    /** LIRA-346 — settle partners by day (reads raw, write envelope). */
    getSettleOpenRows: (partnerId: number) => Promise<PartnerSettleRow[]>;
    getSettleMonthRows: (
      partnerId: number,
      month: string,
    ) => Promise<PartnerSettleRow[]>;
    getSettleDayDetail: (
      partnerId: number,
      day: string,
    ) => Promise<PartnerDayDetailRow[]>;
    settleDays: (
      data: PartnerSettleDaysPayload,
    ) => Promise<{ success: boolean; id?: number; error?: string }>;
  };

  // Service Providers (FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phases 4a + 5)
  serviceProviders: {
    list: () => Promise<ServiceProviderEntity[]>;
    listActive: () => Promise<ServiceProviderEntity[]>;
    create: (data: {
      code: string;
      label: string;
    }) => Promise<{ success: boolean; id?: number; error?: string }>;
    update: (
      id: number,
      data: { label?: string; is_active?: number },
    ) => Promise<{ success: boolean; error?: string }>;
    delete: (id: number) => Promise<{ success: boolean; error?: string }>;
  };
}

/**
 * LIRA-165 — Database Reset (Settings > Reset Data). Mirrors `@liratek/core`'s
 * `DatabaseResetPreview` (packages/core/src/services/DatabaseResetService.ts)
 * verbatim (rule 14).
 */
export interface DatabaseResetPreview {
  counts: Record<string, number>;
  totalRows: number;
}

/** Mirrors `@liratek/core`'s `DatabaseResetResult` verbatim (rule 14). */
export interface DatabaseResetResult {
  deletedRows: Record<string, number>;
  totalDeleted: number;
  backupPath?: string;
}

declare global {
  interface Window {
    api: ElectronAPI;
  }
}
