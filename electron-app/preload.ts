import { contextBridge, ipcRenderer, webFrame } from "electron";
// Type-only: erased at compile time, so the preload bundle gains no runtime
// dependency on @liratek/core (which is main-process only). preload.ts is
// compiled to CommonJS (tsconfig.preload.json, module: Node16) while core is
// ESM, hence the explicit resolution-mode attribute — without it TS1541.
import type {
  ProductListFilters,
  SaveJobParams,
  DailyStatsSnapshotQuery,
  // LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §7) — session-basket
  // single-item refund payload/preview contracts.
  SessionItemRefundInput,
  SessionItemRefundPreviewInput,
  // Owner decision 2026-10-07 — refund kept change (transactions.refund).
  RefundKeptChangeInput,
  // LIRA-342 — the customer gives money back during a refund.
  RefundAddedChangeInput,
  RefundAdjustInput,
  // LIRA-258 — loto sell/settle payloads, derived from the core schemas
  // (rule 21) so tender_exchange_rate / voucherCode / split settle legs
  // cannot drift from what the handlers validate.
  LotoSellPayload,
  LotoCheckpointSettlePayload,
  LotoCheckpointsSettleBatchPayload,
  // LIRA-262 — "shop used its own stock" expense payload (rule 21).
  CreateStockExpenseInput,
  // LIRA-339 — voucher sale legs / cancel refund payloads (rule 21).
  VoucherCreatePayload,
  VoucherCancelPayload,
  // Manual expense payload — bill + cash lines + change back (rule 21).
  CreateExpenseRequest,
  // Rule 21 — session:checkout and custom-services:add payloads.
  SessionCheckoutPayload,
  // LIRA-326 — Mobile Recharge basket checkout payload (rule 21).
  RechargeBasketCheckoutPayload,
  // LIRA-327 — basket-wide For Partner submit payload (rule 21).
  RechargePartnerOrderPayload,
  CreateCustomServicePayload,
  // LIRA-360 — insurance renewal list + "Won't renew" (rule 21).
  InsuranceRenewalsQueryPayload,
  DismissInsuranceRenewalPayload,
  // LIRA-293 — change your own password (core schema input, rule 21).
  ChangeOwnPasswordInput,
  // LIRA-331 — a user's own UI language (core schema input, rule 21).
  SetMyLanguageInput,
  // LIRA-296 — warranty payloads (core schema inputs, rule 21).
  WarrantySearchInput,
  CreateWarrantyClaimInput,
  WarrantyClaimsForInput,
  VoidWarrantyClaimInput,
  ListDefectiveItemsInput,
  ResolveDefectiveInput,
  CreateSupplierReturnInput,
  CloseSupplierReturnInput,
  ListSupplierReturnsInput,
  WarrantyReportInput,
  // LIRA-296 — category update payload incl. warranty_months (rule 21).
  UpdateCategoryPayload,
  // LIRA-296 — the sale payload (per-line warranty_months, client_day).
  SaleProcessPayload,
  // LIRA-256 — OMT statement covered commission types (core schema input).
  OmtCoveredTypesInput,
  AccountExpectedStatementParamsInput,
  // LIRA-343 — the calendar's month read (core schema input).
  AccountMonthInput,
  // LIRA-343 — one shop day's details (core schema input).
  AccountDayInput,
  // LIRA-343 T033a — Transactions window shop-day range (core schema input).
  SupplierDayRangeInput,
  // LIRA-313 — supplier Pay/Receive payload incl. change legs (rule 21).
  SupplierCashflowPayload,
  SupplierLedgerEntryPayload,
  // LIRA-362 — archive/unarchive a supplier (core schema input).
  SupplierArchiveInput,
  // LIRA-364 — the Monthly progress read (core type).
  KpiProgressResponse,
  // LIRA-322 — account settlement payload (rule 21).
  SupplierSettleAccountPayload,
  // LIRA-344 — Remove credit payload (rule 21).
  RemoveAccountCreditPayload,
  // LIRA-319 — the recharge sale payload incl. extra_usd/extra_lbp (rule 21).
  CreateRechargePayload,
  // LIRA-319 — the financial-service payload incl. extra_usd/extra_lbp (rule 21).
  CreateFinancialServicePayload,
  // LIRA-369 — the exchange submit payload (rule 21).
  ExchangeSubmitPayload,
  // LIRA-389 — Audit & Transactions Summary view request (rule 21).
  TransactionSummaryInput,
} from "@liratek/core" with {
  "resolution-mode": "import",
};
// LIRA-297 item 3 — session / daily-closing / voucher-image / setup payloads,
// derived from the core schemas (rule 21/23).
import type {
  StartSessionIpcInput,
  UpdateSessionInput,
  SessionCartAddInput,
  LinkSessionTransactionInput,
  UpdateDailyClosingIpcInput,
  SetVoucherImageInput,
  CompleteSetupInput,
} from "@liratek/core" with {
  "resolution-mode": "import",
};
// LIRA-306 — desktop-only offline controls (E1); payloads from the core schemas (rule 21).
import type { DesktopPairInput, DesktopUnpairInput } from "@liratek/core" with {
  "resolution-mode": "import",
};
// LIRA-340 — partner ledger read filters incl. the display group (rule 21).
import type { LedgerFilters } from "@liratek/core" with {
  "resolution-mode": "import",
};
// LIRA-346 — settle partners by day: payload from the core schema (rule 21).
import type { PartnerSettleDaysPayload } from "@liratek/core" with {
  "resolution-mode": "import",
};
// LIRA-333 — open a WhatsApp link outside LiraTek (rule 21).
import type { OpenExternalUrlInput } from "@liratek/core" with {
  "resolution-mode": "import",
};
// LIRA-335 — checkpoint differences; payloads from the core schemas (rule 21).
import type {
  CheckpointFilters,
  OpenDifferencesAfterInput,
  CloseCheckpointDifferenceInput,
  ReopenCheckpointDifferenceInput,
} from "@liratek/core" with {
  "resolution-mode": "import",
};

console.log("[PRELOAD] Starting preload script...");

contextBridge.exposeInMainWorld("api", {
  // LIRA-331: the CALLER's own preferences (user from the session guard,
  // never the payload).
  userPreferences: {
    get: () => ipcRenderer.invoke("user-preferences:get"),
    setLanguage: (data: SetMyLanguageInput) =>
      ipcRenderer.invoke("user-preferences:set-language", data),
  },
  // Auth & Users
  auth: {
    login: (username: string, password: string, rememberMe?: boolean) =>
      ipcRenderer.invoke("auth:login", username, password, rememberMe),
    logout: (sessionToken: string) =>
      ipcRenderer.invoke("auth:logout", sessionToken),
    restoreSession: (sessionToken?: string) =>
      ipcRenderer.invoke("auth:restore-session", sessionToken),
    onSessionExpired: (callback: () => void) => {
      const cb = () => callback();
      ipcRenderer.on("session:expired", cb);
      return () => ipcRenderer.removeListener("session:expired", cb);
    },
    getCurrentUser: (userId: number) =>
      ipcRenderer.invoke("auth:get-current-user", userId),
    // Signed-in devices (SESSION_RESILIENCE_AND_DEVICES_PLAN.md Part 2).
    // No token/userId args — the main process derives both from the
    // DESKTOP session guard (requireRole), never from what the renderer
    // sends, so these three always act on the CALLER's own sessions.
    listSessions: () => ipcRenderer.invoke("auth:list-sessions"),
    revokeSession: (id: number) =>
      ipcRenderer.invoke("auth:revoke-session", id),
    revokeOtherSessions: () => ipcRenderer.invoke("auth:revoke-other-sessions"),
    // LIRA-293: the CALLER changes their own password (user from the
    // session guard, never the payload).
    changeOwnPassword: (data: ChangeOwnPasswordInput) =>
      ipcRenderer.invoke("auth:change-own-password", data),
    getNonAdminUsers: () => ipcRenderer.invoke("users:get-non-admins"),
    // LIRA-355: every user, admins included.
    getUsers: () => ipcRenderer.invoke("users:list"),
    setUserActive: (id: number, is_active: number) =>
      ipcRenderer.invoke("users:set-active", { id, is_active }),
    setUserRole: (id: number, role: "admin" | "staff") =>
      ipcRenderer.invoke("users:set-role", { id, role }),
    createUser: (username: string, password: string, role: "admin" | "staff") =>
      ipcRenderer.invoke("users:create", { username, password, role }),
    setUserPassword: (id: number, password: string) =>
      ipcRenderer.invoke("users:set-password", { id, password }),
  },

  // Expenses
  expenses: {
    // Core's createExpenseSchema input (rule 12/21 — bill, cash lines,
    // change back, not-returned claim, tender rate, transaction_time).
    add: (data: CreateExpenseRequest) =>
      ipcRenderer.invoke("db:add-expense", data),
    // LIRA-262 — the shop used its own stock. Payload is core's
    // `createStockExpenseSchema` input — no amount: the server derives the
    // cost.
    addStockUse: (data: CreateStockExpenseInput) =>
      ipcRenderer.invoke("expenses:add-stock-use", data),
    getToday: () => ipcRenderer.invoke("db:get-today-expenses"),
    getHistory: () => ipcRenderer.invoke("db:get-expense-history"),
    delete: (id: number) => ipcRenderer.invoke("db:delete-expense", id),
    updateMetadata: (data: {
      id: number;
      description?: string;
      category?: string;
      note?: string;
    }) => ipcRenderer.invoke("expenses:update-metadata", data),
  },

  // Inventory
  inventory: {
    getProducts: (search?: string, filters?: ProductListFilters) =>
      ipcRenderer.invoke("inventory:get-products", search, filters),
    getProductFilterOptions: () =>
      ipcRenderer.invoke("inventory:get-product-filter-options"),
    getProduct: (id: number) => ipcRenderer.invoke("inventory:get-product", id),
    getProductByBarcode: (barcode: string) =>
      ipcRenderer.invoke("inventory:get-product-by-barcode", barcode),
    /** LIRA-143 Phase 3 (owner decision #2): barcode first, then an active
     *  (IN_STOCK) unit IMEI — resolves the owning product and, on an IMEI
     *  hit, the specific matched unit. */
    resolveScanCode: (code: string) =>
      ipcRenderer.invoke("inventory:resolve-scan-code", { code }),
    createProduct: (product: unknown) =>
      ipcRenderer.invoke("inventory:create-product", product),
    updateProduct: (product: unknown) =>
      ipcRenderer.invoke("inventory:update-product", product),
    batchUpdate: (payload: unknown) =>
      ipcRenderer.invoke("inventory:batch-update", payload),
    deleteProduct: (id: number) =>
      ipcRenderer.invoke("inventory:delete-product", id),
    batchDelete: (ids: number[]) =>
      ipcRenderer.invoke("inventory:batch-delete", ids),
    adjustStock: (payload: {
      id: number;
      newQuantity?: number;
      delta?: number;
      reason: string;
    }) => ipcRenderer.invoke("inventory:adjust-stock", payload),
    getStockAdjustments: (productId?: number) =>
      ipcRenderer.invoke("inventory:get-stock-adjustments", productId),
    /** A product's remaining cost batches (FIFO/oldest-first) — "where are
     *  my other units and what did each one cost" (owner report
     *  2026-09-07). */
    getOpenStockBatches: (productId: number) =>
      ipcRenderer.invoke("inventory:get-open-stock-batches", productId),
    // Supplier stock intake (SUPPLIER_STOCK_INTAKE_PLAN.md) — raises stock,
    // writes a cost batch, and books a supplier_ledger debit unless
    // is_old_stock or no supplier.
    receiveStock: (data: {
      product_id: number;
      quantity: number;
      unit_cost_usd: number;
      supplier?: string | null;
      is_old_stock: boolean;
      reason?: string;
      // LIRA-087 — attach to an already-recorded open supplier debt instead
      // of booking a new one.
      attach_to_recorded_debt_id?: number | null;
    }) => ipcRenderer.invoke("inventory:receive-stock", data),
    getLowStockProducts: () =>
      ipcRenderer.invoke("inventory:get-low-stock-products"),
    getNegativeStock: () => ipcRenderer.invoke("inventory:get-negative-stock"),
    getStockStats: () => ipcRenderer.invoke("inventory:get-stock-stats"),
    getCategories: () => ipcRenderer.invoke("inventory:get-categories"),
    getCategoriesFull: () =>
      ipcRenderer.invoke("inventory:get-categories-full"),
    createCategory: (name: string) =>
      ipcRenderer.invoke("inventory:create-category", name),
    /** LIRA-143 Phase 5 (decision #9): `data` accepts a bare name (legacy
     *  shape, kept so pre-existing callers compile/behave unchanged) OR an
     *  object setting name and/or the tracks_imei_units Settings toggle —
     *  normalized to the object shape before crossing the IPC boundary. */
    updateCategory: (
      id: number,
      // LIRA-296: derived from updateCategorySchema (rule 21) — carries
      // warranty_months too.
      data: string | UpdateCategoryPayload,
    ) =>
      ipcRenderer.invoke(
        "inventory:update-category",
        id,
        typeof data === "string" ? { name: data } : data,
      ),
    deleteCategory: (id: number) =>
      ipcRenderer.invoke("inventory:delete-category", id),
    getProductSuppliers: () =>
      ipcRenderer.invoke("inventory:get-product-suppliers"),
    getProductSuppliersFull: () =>
      ipcRenderer.invoke("inventory:get-product-suppliers-full"),
    createProductSupplier: (name: string) =>
      ipcRenderer.invoke("inventory:create-product-supplier", name),
    updateProductSupplier: (id: number, name: string) =>
      ipcRenderer.invoke("inventory:update-product-supplier", id, name),
    deleteProductSupplier: (id: number) =>
      ipcRenderer.invoke("inventory:delete-product-supplier", id),
    // LIRA-361 — supplier merge.
    getProductSupplierImpact: (id: number) =>
      ipcRenderer.invoke("inventory:product-supplier-impact", id),
    mergeProductSupplier: (data: { sourceId: number; targetId: number }) =>
      ipcRenderer.invoke("inventory:merge-product-supplier", data),
  },

  // Clients
  clients: {
    getAll: (search?: string) => ipcRenderer.invoke("clients:get-all", search),
    get: (id: number) => ipcRenderer.invoke("clients:get-one", id),
    create: (client: unknown) => ipcRenderer.invoke("clients:create", client),
    update: (client: unknown) => ipcRenderer.invoke("clients:update", client),
    delete: (id: number) => ipcRenderer.invoke("clients:delete", id),
    importDebts: (data: unknown) =>
      ipcRenderer.invoke("clients:import-debts", data),
  },

  // Sales
  sales: {
    // Rule 21: derived from core's saleProcessSchema input — it carries the
    // per-line `warranty_months`, `client_day` (LIRA-296) and the extra
    // charge `extra_usd`/`extra_lbp` (LIRA-319).
    process: (saleData: SaleProcessPayload) =>
      ipcRenderer.invoke("sales:process", saleData),
    get: (saleId: number) => ipcRenderer.invoke("sales:get", saleId),
    getItems: (saleId: number) => ipcRenderer.invoke("sales:get-items", saleId),
    getDrafts: () => ipcRenderer.invoke("sales:get-drafts"),
    deleteDraft: (saleId: number) =>
      ipcRenderer.invoke("sales:delete-draft", saleId),
    getTodaysSales: (date?: string) =>
      ipcRenderer.invoke("sales:get-todays-sales", date),
    getTopProducts: () => ipcRenderer.invoke("sales:get-top-products"),
    /** LIRA-231: refundLegs is optional — omit for the default (mirror the
     *  original payment legs verbatim) reversal, same LIRA-078 contract the
     *  Transactions page uses. 2026-09-26: unitExtras is optional too — the
     *  POS "Returned phones" per-unit defective/warranty-override flags,
     *  riding alongside refundLegs on the SAME call, same shape
     *  `transactions.refund`'s `refundUnitExtras` above already uses.
     *  LIRA-236: exchangeRate is optional too — the cashier-typed rate;
     *  omitted, the sale's own booked rate applies (per-currency exact
     *  match, unchanged). */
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
      /** LIRA-342 — the customer gives money back during the refund. */
      addedChange?: RefundAddedChangeInput,
      /** LIRA-412 — refund Discount / Extra (7th / 8th positional). */
      refundDiscount?: RefundAdjustInput["refundDiscount"],
      refundExtra?: RefundAdjustInput["refundExtra"],
    ) =>
      ipcRenderer.invoke(
        "sales:refund",
        saleId,
        refundLegs,
        unitExtras,
        exchangeRate,
        keptChange,
        addedChange,
        refundDiscount,
        refundExtra,
      ),
    /** LIRA-231: refundLegs is optional — same contract as `refund` above,
     *  validated against this item's PROPORTIONAL share of the sale.
     *  2026-09-26: unitExtras — same shape as `refund` above, validated
     *  against THIS ITEM's own linked unit(s) only. LIRA-236: exchangeRate —
     *  same contract as `refund` above. */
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
      /** LIRA-412 — refund Discount / Extra. */
      refundDiscount?: RefundAdjustInput["refundDiscount"],
      refundExtra?: RefundAdjustInput["refundExtra"],
    ) =>
      ipcRenderer.invoke("sales:refund-item", {
        saleId,
        saleItemId,
        refundQuantity,
        refundLegs,
        unitExtras,
        exchangeRate,
        keptChange,
        refundDiscount,
        refundExtra,
      }),
    /** LIRA-147 — admin-only "Undo refund" for a standalone per-item
     *  refund. `refundTransactionId` is the REFUND row's own transaction
     *  id — everything else undo needs is read back server-side from that
     *  row's own metadata. */
    undoItemRefund: (refundTransactionId: number) =>
      ipcRenderer.invoke("sales:undo-item-refund", { refundTransactionId }),
    /** LIRA-231 — POS refund preview: the sale's (or, with `item`, one
     *  item's proportional share of the sale's) own customer-facing payment
     *  legs, plus whether the sale is session-linked (both POS refund
     *  buttons are blocked for a session-paid sale). */
    getRefundPreview: (
      saleId: number,
      item?: { saleItemId: number; refundQuantity: number },
    ) => ipcRenderer.invoke("sales:refund-preview", { saleId, item }),
    getByDateRange: (startDate: string, endDate: string) =>
      ipcRenderer.invoke("sales:get-by-date-range", startDate, endDate),
    updateMetadata: (data: {
      id: number;
      note?: string;
      client_name?: string;
      client_phone?: string;
    }) => ipcRenderer.invoke("sales:update-metadata", data),
  },

  // Dashboard
  dashboard: {
    getStats: () => ipcRenderer.invoke("sales:get-dashboard-stats"),
    getDrawerBalances: () =>
      ipcRenderer.invoke("dashboard:get-drawer-balances"),
    getProfitSalesChart: (type: "Sales" | "Profit", clientDay?: string) =>
      ipcRenderer.invoke("dashboard:get-profit-sales-chart", type, clientDay),
    // DC-11 — "Net Profit — last 30 days" tile.
    getNetProfitLast30Days: (clientDay?: string) =>
      ipcRenderer.invoke("dashboard:get-net-profit-last-30-days", clientDay),
  },

  // Debt
  debt: {
    getSummary: () => ipcRenderer.invoke("dashboard:get-debt-summary"),
    getDebtors: () => ipcRenderer.invoke("debt:get-debtors"),
    getClientHistory: (clientId: number) =>
      ipcRenderer.invoke("debt:get-client-history", clientId),
    getAllHistory: () => ipcRenderer.invoke("debt:get-all-history"),
    getClientTotal: (clientId: number) =>
      ipcRenderer.invoke("debt:get-client-total", clientId),
    addRepayment: (data: {
      clientId: number;
      amountUSD: number;
      amountLBP: number;
      note?: string;
      /** LIRA-366: the cashier's typed note. */
      typedNote?: string;
      userId?: number;
      paidByMethod?: string;
      payments?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
        direction?: "IN" | "OUT";
        /** LIRA-400 — payment-method fee on a wallet line. */
        feeAmount?: number;
      }>;
      keptChangeUSD?: number;
      keptChangeLBP?: number;
      transaction_time?: string;
      tender_exchange_rate?: number;
      /** CQ-10 bundled discount — the page sends it; addRepaymentSchema
       *  carries it (rule 12: the binding type lists every field sent). */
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
      /** LIRA-412 — an Extra on top of what is owed (addRepaymentSchema). */
      extra_usd?: number;
      extra_lbp?: number;
    }) => ipcRenderer.invoke("debt:add-repayment", data),
    getOpenItems: (clientId: number) =>
      ipcRenderer.invoke("debt:get-open-items", clientId),
    /** LIRA-347 — one month of debt items for the settle calendar. */
    getMonthRows: (data: { clientId: number; month: string }) =>
      ipcRenderer.invoke("debt:get-month-rows", data),
    cashOut: (data: {
      clientId: number;
      amountUSD: number;
      amountLBP: number;
      payments?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
        direction?: "IN" | "OUT";
      }>;
      note?: string;
      transaction_time?: string;
      tender_exchange_rate?: number;
      /** Kept change (payer "payout"): the small shortfall the shop keeps
       *  as profit — a claim the server verifies (debtCashOutSchema). */
      keptChangeUSD?: number;
      keptChangeLBP?: number;
    }) => ipcRenderer.invoke("debt:cash-out", data),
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
      }>;
      note?: string;
      transaction_time?: string;
      /** LIRA-080 — "Cash moved" toggle; default true when omitted. */
      moveCash?: boolean;
    }) => ipcRenderer.invoke("debt:add-account-entry", data),
    updateMetadata: (data: { id: number; note?: string }) =>
      ipcRenderer.invoke("debts:update-metadata", data),
    addCredit: (data: {
      clientId: number;
      amountUsd: number;
      amountLbp: number;
      note?: string;
      transactionTime?: string;
    }) => ipcRenderer.invoke("debt:add-credit", data),
    useCredit: (data: {
      clientId: number;
      amountUsd: number;
      amountLbp: number;
      note?: string;
      transactionTime?: string;
    }) => ipcRenderer.invoke("debt:use-credit", data),
    getClientBalance: (clientId: number) =>
      ipcRenderer.invoke("debt:client-balance", clientId),
    // CQ-10 (D4): standalone write-off — admin-only, no cash movement.
    writeOff: (data: {
      clientId: number;
      amountUSD: number;
      amountLBP: number;
      reason?: string;
    }) => ipcRenderer.invoke("debt:write-off", data),
  },

  // Vouchers (Gift Cards)
  vouchers: {
    create: (data: VoucherCreatePayload) =>
      ipcRenderer.invoke("voucher:create", data),
    /** `day` is the CLIENT's own local calendar day (`YYYY-MM-DD`, e.g. the
     *  frontend's `localDay()`) — the server can't be trusted to know the
     *  shop's timezone (web deploys run on a UTC machine while the shop is
     *  Beirut, UTC+3). Falls back to the server's own `localDay()` when
     *  omitted. */
    getAll: (filters?: { status?: string; clientId?: number }, day?: string) =>
      ipcRenderer.invoke("voucher:get-all", filters, day),
    validate: (code: string, day?: string) =>
      ipcRenderer.invoke("voucher:validate", code, day),
    /** LIRA-339: `data` = payout legs for the cash part, tender rate and the
     *  shop's own day. Omitted → cash refund (fallback leg). */
    cancel: (id: number, data?: VoucherCancelPayload) =>
      ipcRenderer.invoke("voucher:cancel", id, data),
  },

  // Financial
  financial: {
    getDrawerNames: () => ipcRenderer.invoke("financial:get-drawer-names"),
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
    }) => ipcRenderer.invoke("financial:update-metadata", data),
    // LIRA-090 §5.2 — self-charge a telecom catalog item to the shop's own
    // carrier line. Admin only. Fields: mobileServiceItemId (required),
    // carrierLineId (optional — defaults to the item's carrier's primary line),
    // transaction_time (optional), client_day (optional — the CLIENT's own
    // local calendar day, fed to the validity-extension projection so it
    // isn't decided by the server's day, untrustworthy on web).
    selfChargeTelecomItem: (data: {
      mobileServiceItemId: number;
      carrierLineId?: number;
      transaction_time?: string;
      client_day?: string;
    }) => ipcRenderer.invoke("financial:self-charge-telecom-item", data),
  },

  // Exchange
  exchange: {
    // LIRA-369 (rule 21/12/23): the payload IS core's schema input. The
    // hand-written copy that lived here lacked typedNote and the account
    // conversion rates (customer_account_usd_rate / payout_account_usd_rate).
    addTransaction: (data: ExchangeSubmitPayload) =>
      ipcRenderer.invoke("exchange:add-transaction", data),
    getHistory: (opts?: { all?: boolean }) =>
      ipcRenderer.invoke("exchange:get-history", opts),
    updateMetadata: (data: {
      id: number;
      client_name?: string;
      note?: string;
    }) => ipcRenderer.invoke("exchange:update-metadata", data),
  },

  // OMT/Whish Financial Services
  omt: {
    // LIRA-319 (rule 21/12): the payload IS core's schema input — the
    // hand-written copy that lived here lacked extra_usd/extra_lbp (and drifted
    // from the schema the handler validates with).
    addTransaction: (data: CreateFinancialServicePayload) =>
      ipcRenderer.invoke("omt:add-transaction", data),
    getHistory: (provider?: string, opts?: { all?: boolean }) =>
      ipcRenderer.invoke("omt:get-history", provider, opts),
    getAnalytics: (providers?: string[]) =>
      ipcRenderer.invoke("omt:get-analytics", providers),
    getById: (id: number) => ipcRenderer.invoke("omt:get-by-id", id),
    getPaymentsByTransaction: (transactionId: number) =>
      ipcRenderer.invoke("omt:get-payments-by-transaction", transactionId),
  },

  // Recharge (Alfa/MTC)
  recharge: {
    getStock: () => ipcRenderer.invoke("recharge:get-stock"),
    getHistory: (provider: "MTC" | "Alfa", opts?: { all?: boolean }) =>
      ipcRenderer.invoke("recharge:get-history", provider, opts),
    // LIRA-250 follow-up — today's MTC/Alfa sales count/profit for the
    // Recharge page's stat cards.
    getTodayStats: (provider: "MTC" | "Alfa") =>
      ipcRenderer.invoke("recharge:get-today-stats", provider),
    getDrawerBalances: () => ipcRenderer.invoke("recharge:get-drawer-balances"),
    // Rule 21 (LIRA-319): derived from core's createRechargeSchema input —
    // carries every key the handler validates, incl. the extra charge
    // (`extra_usd`/`extra_lbp`), `discount`, `client_day` and the legs.
    process: (data: CreateRechargePayload) =>
      ipcRenderer.invoke("recharge:process", data),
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
    }) => ipcRenderer.invoke("recharge:top-up-app", data),
    topUpFromSupplier: (data: {
      provider: "iPick" | "Katsh" | "OMT_APP";
      amount: number;
      currency: "USD" | "LBP";
    }) => ipcRenderer.invoke("recharge:top-up-from-supplier", data),
    // OMT open-credit account (LIRA-192) — the mirror of topUpFromSupplier:
    // wallet balance leaves OMT_App and the OMT account is credited
    // principal + commission. Admin-only write (RechargeCashoutSchema).
    cashoutToSupplier: (data: {
      provider: "OMT_APP";
      amount: number;
      currency: "USD" | "LBP";
    }) => ipcRenderer.invoke("recharge:cashout-to-supplier", data),
    topUpFromPartner: (data: {
      provider: "WHISH_APP";
      partnerId: number;
      amount: number;
      currency: "USD" | "LBP";
    }) => ipcRenderer.invoke("recharge:top-up-from-partner", data),
    topUpFromClient: (data: {
      amount: number;
      currency: "USD" | "LBP";
      fee: number;
      payments: Array<{
        method: string;
        currencyCode: string;
        amount: number;
        direction?: "IN" | "OUT";
      }>;
      exchangeRate?: number;
      clientName?: string;
      clientId?: number;
      kept_change_usd?: number;
      kept_change_lbp?: number;
      // LIRA-334: payout round-up (roundingGivenFields).
      rounding_given_usd?: number;
      rounding_given_lbp?: number;
      // LIRA-336: change the client adds (addedChangeFields) + their lines.
      added_change_usd?: number;
      added_change_lbp?: number;
      customerPayments?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
      }>;
      includingFees?: boolean;
    }) => ipcRenderer.invoke("recharge:top-up-from-client", data),
    updateMetadata: (data: {
      id: number;
      phone_number?: string;
      client_name?: string;
      note?: string;
    }) => ipcRenderer.invoke("recharge:update-metadata", data),
  },

  // Suppliers
  suppliers: {
    list: (search?: string, includeInactive?: boolean) =>
      ipcRenderer.invoke("suppliers:list", search, includeInactive),
    getBalances: (includeInactive?: boolean) =>
      ipcRenderer.invoke("suppliers:balances", includeInactive),
    getLedger: (supplierId: number, limit?: number) =>
      ipcRenderer.invoke("suppliers:ledger", supplierId, limit),
    // OMT open-credit account (LIRA-188) — read-only rollup across the
    // account parent (OMT) and its children (OMT App, iPick). No role gate:
    // these are reads, same as getBalances/getLedger above.
    getAccountBalances: () => ipcRenderer.invoke("suppliers:account-balances"),
    // LIRA-343 T033a — optional shop-day range, last argument.
    getAccountLedger: (
      accountSupplierId: number,
      limit?: number,
      range?: SupplierDayRangeInput,
    ) =>
      ipcRenderer.invoke(
        "suppliers:account-ledger",
        accountSupplierId,
        limit,
        range,
      ),
    // LIRA-343 T033a — an account parent's Transactions window: every
    // member's rows (OMT, OMT App, iPick), optional shop-day range.
    getAccountTransactions: (
      accountSupplierId: number,
      limit?: number,
      range?: SupplierDayRangeInput,
    ) =>
      ipcRenderer.invoke(
        "suppliers:account-transactions",
        accountSupplierId,
        limit,
        range,
      ),
    getAccountUnsettled: (accountSupplierId: number) =>
      ipcRenderer.invoke("suppliers:account-unsettled", accountSupplierId),
    // LIRA-370 — the shares OMT still owes the shop on this account.
    getAccountOwedShares: (accountSupplierId: number) =>
      ipcRenderer.invoke("suppliers:account-owed-shares", accountSupplierId),
    // LIRA-343 — every account row whose shop day is in `month` (YYYY-MM),
    // settled or not (settle calendar). Raw rows array, no role gate.
    getAccountMonthRows: (
      accountSupplierId: number,
      month: AccountMonthInput["month"],
    ) =>
      ipcRenderer.invoke(
        "suppliers:account-month-rows",
        accountSupplierId,
        month,
      ),
    // LIRA-343 — what is behind one shop day (YYYY-MM-DD): rows, who paid
    // each one, "added after settlement". Raw rows array, no role gate.
    getAccountDayDetail: (
      accountSupplierId: number,
      shopDay: AccountDayInput["day"],
    ) =>
      ipcRenderer.invoke(
        "suppliers:account-day-detail",
        accountSupplierId,
        shopDay,
      ),
    // LIRA-256 — optional covered OMT commission types (undefined = all).
    // 2026-10-27 — optional shop day (YYYY-MM-DD) the statement covers.
    getAccountExpectedStatement: (
      accountSupplierId: number,
      coveredTypes?: OmtCoveredTypesInput,
      upToDay?: AccountExpectedStatementParamsInput["up_to_day"],
    ) =>
      ipcRenderer.invoke(
        "suppliers:account-expected-statement",
        accountSupplierId,
        coveredTypes,
        upToDay,
      ),
    create: (data: {
      name: string;
      contact_name?: string;
      phone?: string;
      note?: string;
      // LIRA-297 (rule 12): the adapter has always sent these and the handler
      // forwards them (SupplierCreateSchema) — the type just never said so.
      module_key?: string;
      provider?: string;
    }) => ipcRenderer.invoke("suppliers:create", data),
    // LIRA-191 (OMT_OPEN_CREDIT_ACCOUNT_PLAN.md §5) — set (a positive id) or
    // clear (null) a supplier's account parent. Admin-only (requireRole in
    // the handler); the repository re-validates every invariant (self-parent,
    // one-level chains, parent existence/tenant/active, orphaned unsettled
    // rows) server-side — never trusted from the renderer beyond shape.
    updateAccountLink: (data: {
      supplier_id: number;
      account_supplier_id: number | null;
    }) => ipcRenderer.invoke("suppliers:update-account-link", data),
    // LIRA-362 — archive/unarchive (admin-only; refused while owed).
    setArchived: (data: SupplierArchiveInput) =>
      ipcRenderer.invoke("suppliers:set-archived", data),
    // Derived from the core schema (rule 21) — includes drawer_name and
    // LIRA-352's transaction_time.
    addLedgerEntry: (data: SupplierLedgerEntryPayload) =>
      ipcRenderer.invoke("suppliers:add-ledger-entry", data),
    getUnsettledTransactions: (provider: string) =>
      ipcRenderer.invoke("suppliers:unsettled-transactions", provider),
    getAllTransactions: (
      provider: string,
      limit?: number,
      range?: SupplierDayRangeInput,
    ) =>
      ipcRenderer.invoke("suppliers:all-transactions", provider, limit, range),
    getUnsettledSummary: () =>
      ipcRenderer.invoke("suppliers:unsettled-summary"),
    settleTransactions: (data: {
      supplier_id: number;
      financial_service_ids: number[];
      amount_usd: number;
      amount_lbp: number;
      commission_usd: number;
      commission_lbp: number;
      // COMMISSION_AT_SETTLEMENT_PLAN.md D8 — entry mode + audit snapshot of
      // the rate/count used for a new-model (commission_model=1) batch.
      // Ignored for a legacy batch. Rule 12: must mirror supplierSettleSchema.
      entry_mode?: "LUMP" | "RATE";
      commission_rate?: number;
      commission_unit_count?: number;
      /** Owner follow-up (2026-08-13) — bills-only batch only: 'TOP_UP'
       *  (default) credits the provider's own drawer, 'OTHER_PAYMENT' means
       *  `payments` below carries the real collection legs instead. Rule 12:
       *  must mirror supplierSettleSchema. */
      commission_collection_mode?: "TOP_UP" | "OTHER_PAYMENT";
      /** @deprecated no longer used to move money — see SupplierRepository.SettleTransactionsData */
      drawer_name?: string;
      note?: string;
      // OMT_OPEN_CREDIT_ACCOUNT_PLAN.md §9.5 (rule-12 completeness gap): typed
      // in electron.d.ts but missing here — closed alongside settleAccount
      // below (LIRA-189's collect direction needs a leg markable OUT).
      /** Owner decision 2026-10-07 — the Settle sheet's payment-input
       *  rate, stamped on SUPPLIER_SETTLEMENT (supplierSettleSchema). */
      exchange_rate?: number;
      payments?: Array<{
        method: string;
        currency_code: string;
        amount: number;
        direction?: "IN" | "OUT";
      }>;
      /** LIRA-256 — OMT commission types this settlement's statement covers
       *  (absent = all types). Rule 12: mirrors the core settle schema. */
      covered_omt_service_types?: OmtCoveredTypesInput;
      /** LIRA-310 — Waive: the supplier accepted `amount − discount`.
       *  Rule 12/23: mirrors supplierSettleSchema.discount. */
      discount?: { amount_usd: number; amount_lbp: number; reason?: string };
      /** LIRA-371 — "OMT Cash Drawer | General" (supplierSettleSchema). */
      cash_drawer?: "SYSTEM" | "GENERAL";
    }) => ipcRenderer.invoke("suppliers:settle-transactions", data),
    // OMT open-credit account settlement (LIRA-189, CONTRACT_W2.md §2.1) — ONE
    // payment across the account parent (OMT) + its children (OMT App,
    // iPick), allocated per child by the repository. `account_supplier_id`
    // travels inside `data` (unlike the REST route, IPC has no URL to source
    // it from). The repository re-validates every selected id against
    // account membership — the client's selection is never trusted.
    // LIRA-322 (rules 12/21) — derived from the core schema, never hand-typed:
    // the hand-copied shape lacked `per_currency`/`expected_owed`.
    settleAccount: (data: SupplierSettleAccountPayload) =>
      ipcRenderer.invoke("suppliers:settle-account", data),
    // LIRA-344 — close one open OMT account credit OMT will not accept and
    // book it as an expense (admin). Derived from the core schema (rule 21).
    removeAccountCredit: (data: RemoveAccountCreditPayload) =>
      ipcRenderer.invoke("suppliers:remove-account-credit", data),
    // LIRA-313 (rule 12/21) — derived from the core schema: the hand-copied
    // type lacked the per-leg `direction` (change legs) and `discount`.
    recordCashflow: (data: SupplierCashflowPayload) =>
      ipcRenderer.invoke("suppliers:record-cashflow", data),
    // NOTE: the standalone write-off (CQ-10) was REMOVED (owner decision D8,
    // SUPPLIER_STOCK_INTAKE_PLAN.md) — the bundled Pay-form discount above
    // (recordCashflow's `discount` field) is the surviving forgiveness path.
    getProductBalances: () => ipcRenderer.invoke("suppliers:product-balances"),
    // Event-based product-supplier stock value (StockBatchRepository sum of
    // open batches), replacing the recomputed-from-live-stock balance model.
    getProductStockValue: () =>
      ipcRenderer.invoke("suppliers:product-stock-value"),
    getProductItems: (supplierId: number) =>
      ipcRenderer.invoke("suppliers:product-items", supplierId),
    getPurchases: (supplierId: number) =>
      ipcRenderer.invoke("suppliers:purchases", supplierId),
    createPurchase: (data: {
      supplier_id: number;
      total_usd: number;
      note?: string;
    }) => ipcRenderer.invoke("suppliers:purchase-create", data),
    // LIRA-087 (migration v189) — record a supplier debt without a product
    // line yet; a later inventory:receive-stock call can attach products to
    // it via attach_to_recorded_debt_id.
    recordDebt: (data: {
      supplier_id: number;
      amount_usd: number;
      amount_lbp: number;
      note?: string | null;
    }) => ipcRenderer.invoke("suppliers:record-debt", data),
    getOpenRecordedDebts: (supplierId: number) =>
      ipcRenderer.invoke("suppliers:open-recorded-debts", supplierId),
  },

  // Loto
  loto: {
    sell: (data: LotoSellPayload) => ipcRenderer.invoke("loto:sell", data),
    get: (id: number) => ipcRenderer.invoke("loto:get", id),
    getByDateRange: (from: string, to: string) =>
      ipcRenderer.invoke("loto:get-by-date-range", from, to),
    getUncheckpointed: () => ipcRenderer.invoke("loto:get-uncheckpointed"),
    update: (id: number, data: any) =>
      ipcRenderer.invoke("loto:update", id, data),
    report: (from: string, to: string) =>
      ipcRenderer.invoke("loto:report", from, to),
    settlement: (from: string, to: string) =>
      ipcRenderer.invoke("loto:settlement", from, to),
    checkpoint: {
      create: (data: {
        checkpoint_date: string;
        period_start: string;
        period_end: string;
        note?: string;
      }) => ipcRenderer.invoke("loto:checkpoint:create", data),
      get: (id: number) => ipcRenderer.invoke("loto:checkpoint:get", id),
      getByDate: (date: string) =>
        ipcRenderer.invoke("loto:checkpoint:get-by-date", date),
      getByDateRange: (from: string, to: string) =>
        ipcRenderer.invoke("loto:checkpoint:get-by-date-range", from, to),
      getUnsettled: () => ipcRenderer.invoke("loto:checkpoint:get-unsettled"),
      update: (id: number, data: any) =>
        ipcRenderer.invoke("loto:checkpoint:update", id, data),
      markSettled: (id: number, settledAt?: string, settlementId?: number) =>
        ipcRenderer.invoke(
          "loto:checkpoint:mark-settled",
          id,
          settledAt,
          settlementId,
        ),
      settle: (data: LotoCheckpointSettlePayload) =>
        ipcRenderer.invoke("loto:checkpoint:settle", data),
      settleBatch: (data: LotoCheckpointsSettleBatchPayload) =>
        ipcRenderer.invoke("loto:checkpoints:settle-batch", data),
      getTotalSalesUnsettled: () =>
        ipcRenderer.invoke("loto:checkpoint:get-total-sales-unsettled"),
      getTotalCommissionUnsettled: () =>
        ipcRenderer.invoke("loto:checkpoint:get-total-commission-unsettled"),
      getLast: () => ipcRenderer.invoke("loto:checkpoint:get-last"),
      createScheduled: (checkpointDate?: string) =>
        ipcRenderer.invoke("loto:checkpoint:create-scheduled", checkpointDate),
      delete: (id: number) => ipcRenderer.invoke("loto:checkpoint:delete", id),
    },
    cashPrize: {
      create: (data: {
        ticket_number?: string;
        prize_amount: number;
        customer_name?: string;
        prize_date?: string;
        note?: string;
      }) => ipcRenderer.invoke("loto:cash-prize:create", data),
      getByDateRange: (from: string, to: string) =>
        ipcRenderer.invoke("loto:cash-prize:get-by-date-range", from, to),
      getUnreimbursed: () =>
        ipcRenderer.invoke("loto:cash-prize:get-unreimbursed"),
      markReimbursed: (
        id: number,
        reimbursedDate?: string,
        settlementId?: number,
      ) =>
        ipcRenderer.invoke(
          "loto:cash-prize:mark-reimbursed",
          id,
          reimbursedDate,
          settlementId,
        ),
      getTotalUnreimbursed: () =>
        ipcRenderer.invoke("loto:cash-prize:get-total-unreimbursed"),
    },
    fees: {
      create: (data: {
        fee_amount: number;
        fee_month: string;
        fee_year: number;
        recorded_date?: string;
        note?: string;
      }) => ipcRenderer.invoke("loto:fees:create", data),
      get: (year: number) => ipcRenderer.invoke("loto:fees:get", year),
      pay: (id: number) => ipcRenderer.invoke("loto:fees:pay", id),
    },
    settings: {
      get: () => ipcRenderer.invoke("loto:settings:get"),
      update: (key: string, value: string) =>
        ipcRenderer.invoke("loto:settings:update", key, value),
    },
    updateMetadata: (data: { id: number; note?: string }) =>
      ipcRenderer.invoke("loto:update-metadata", data),
  },

  // Maintenance
  maintenance: {
    // LIRA-176 phase 6 — `job: unknown` used to let every field (including
    // `parts`/`allowOutOfStock`) through silently untyped. Typed against
    // core's own SaveJobParams (rule 12: the data param type must list every
    // field the frontend sends) so a future refactor that drops a field here
    // is a compile error, not a silent no-op.
    save: (job: SaveJobParams) => ipcRenderer.invoke("maintenance:save", job),
    getJobs: (statusFilter?: string) =>
      ipcRenderer.invoke("maintenance:get-jobs", statusFilter),
    getStatusHistory: (jobId: number) =>
      ipcRenderer.invoke("maintenance:getStatusHistory", { id: jobId }),
    delete: (id: number) => ipcRenderer.invoke("maintenance:delete", id),
    updateMetadata: (data: {
      id: number;
      client_name?: string;
      device_name?: string;
      issue_description?: string;
      note?: string;
    }) => ipcRenderer.invoke("maintenance:update-metadata", data),
  },

  // Closing
  closing: {
    getSystemExpectedBalancesDynamic: () =>
      ipcRenderer.invoke("closing:get-system-expected-balances-dynamic"),
    // LIRA-335 — core's own filter type (incl. `open_only`), shared with the
    // handler, so the binding cannot drop a filter key (rules 12, 23).
    getCheckpointTimeline: (filters: CheckpointFilters) =>
      ipcRenderer.invoke("closing:getCheckpointTimeline", filters),
    // LIRA-335 — checkpoint differences. The actor of close/reopen is the
    // session's user; the client sends only the difference id.
    getOpenDifferencesAfter: (data: OpenDifferencesAfterInput) =>
      ipcRenderer.invoke("closing:get-open-differences-after", data),
    closeDifference: (data: CloseCheckpointDifferenceInput) =>
      ipcRenderer.invoke("closing:close-difference", data),
    reopenDifference: (data: ReopenCheckpointDifferenceInput) =>
      ipcRenderer.invoke("closing:reopen-difference", data),
    getCarrierLineAdjustments: (filters: {
      date_from?: string;
      date_to?: string;
      drawer_name?: string;
    }) => ipcRenderer.invoke("closing:getCarrierLineAdjustments", filters),
    getDailyStatsSnapshot: (data?: DailyStatsSnapshotQuery) =>
      ipcRenderer.invoke("closing:get-daily-stats-snapshot", data),
    recalculateDrawerBalances: () =>
      ipcRenderer.invoke("closing:recalculate-drawer-balances"),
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
       *  frontend's `localDay()` helper). The server can't be trusted to
       *  know the shop's timezone (web deploys run on a UTC machine while
       *  the shop is Beirut, UTC+3), so the client stamps its own day and
       *  the server's `localDay()` is only a fallback for callers that omit
       *  this (rule 12 — the preload data type must include every field the
       *  frontend sends, or it's silently dropped at the type level even
       *  though nothing strips it at runtime). */
      closing_date?: string;
      /** Per-line SIM counts, MTC/Alfa only (rule 12 — spelled out in full so
       *  a future refactor cannot silently drop a field). Only the COUNTED
       *  values travel; the expected side is read server-side off
       *  carrier_lines. `counted_expires_at` absent/null = validity was not
       *  counted, and the stored expiry is left untouched. */
      carrier_lines?: Array<{
        carrier_line_id: number;
        counted_credits: number;
        counted_expires_at?: string | null;
      }>;
    }) => ipcRenderer.invoke("closing:create-checkpoint", data),
    getLastCheckpointActuals: () =>
      ipcRenderer.invoke("closing:get-last-checkpoint-actuals"),
    getLastCheckpointPerDrawer: () =>
      ipcRenderer.invoke("closing:get-last-checkpoint-per-drawer"),
    // LIRA-289 — sales on each drawer since its last count.
    getSinceLastCount: (data: { drawers: string[] }) =>
      ipcRenderer.invoke("closing:get-since-last-count", data),
    /** `day` is the CLIENT's own local calendar day (`YYYY-MM-DD`, e.g. the
     *  frontend's `localDay()`), sent because the server can't be trusted to
     *  know the shop's timezone (web deploys run on a UTC machine while the
     *  shop is Beirut, UTC+3). Falls back to the server's own `localDay()`
     *  when omitted. */
    hasOpeningBalanceToday: (day?: string) =>
      ipcRenderer.invoke("closing:has-opening-balance-today", day),
    hasInitialBalancesSet: () =>
      ipcRenderer.invoke("closing:has-initial-balances-set"),
    hasStartingCheckpoint: () =>
      ipcRenderer.invoke("closing:has-starting-checkpoint"),
    getInitialCheckpointDate: () =>
      ipcRenderer.invoke("closing:get-initial-checkpoint-date"),
    updateDailyClosing: (data: UpdateDailyClosingIpcInput) =>
      ipcRenderer.invoke("closing:update-daily-closing", data),
  },

  // Drawer Top-Up
  drawerTopUp: {
    create: (data: {
      amount_usd: number;
      amount_lbp: number;
      notes?: string;
      /** External (Cash In) mode only — top-ups in currencies other than
       *  USD/LBP already enabled for the General drawer (Settings →
       *  Currencies). Not accepted by createFromDrawer (transfer mode). */
      extra_currencies?: {
        currency_code: string;
        amount: number;
        /** EXCHANGE_LOT_SETTLEMENT.md Q3, refined 2026-08-23 — operator
         *  cost-basis override (USD per one unit of currency_code), sent
         *  ONLY when the "edit" link in the top-up modal was used. */
        acquisition_usd_per_unit?: number;
        /** NEW (2026-08-23 refinement) — live-feed USD-per-unit rate,
         *  attached by the frontend for a currency with no configured
         *  exchange_rates row. */
        market_usd_per_unit_hint?: number;
      }[];
    }) => ipcRenderer.invoke("drawer-topup:create", data),
    createFromDrawer: (data: {
      amount_usd: number;
      amount_lbp: number;
      source_drawer: string;
      notes?: string;
    }) => ipcRenderer.invoke("drawer-topup:create-from-drawer", data),
    /** Generic, reversible cash transfer between any two of the shop's own
     *  drawers (Primary Cash Drawer plan §8.6) — General <-> the primary
     *  cash drawer (OMT_System/Whish_System) is the pair the UI exposes.
     *  Replaces the retired `fundSystem` (one-directional, owner-confirmed
     *  2026-07-29 float model). */
    transfer: (data: {
      fromDrawer: string;
      toDrawer: string;
      amount_usd: number;
      amount_lbp: number;
      notes?: string;
      transaction_time?: string;
    }) => ipcRenderer.invoke("drawer-topup:transfer", data),
    getSourceDrawers: () => ipcRenderer.invoke("drawer-topup:source-drawers"),
    getHistory: (limit?: number) =>
      ipcRenderer.invoke("drawer-topup:history", { limit }),
  },

  // Drawer Cash-Out
  drawerCashout: {
    create: (data: {
      amount_usd: number;
      amount_lbp: number;
      extra_currencies?: { currency_code: string; amount: number }[];
      notes: string;
    }) => ipcRenderer.invoke("drawer-cashout:create", data),
    getHistory: (limit?: number) =>
      ipcRenderer.invoke("drawer-cashout:history", { limit }),
  },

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
    }) => ipcRenderer.invoke("wallet-exchange:create", data),
    getHistory: (drawerName?: "OMT_App" | "Whish_App", limit?: number) =>
      ipcRenderer.invoke("wallet-exchange:history", { drawerName, limit }),
  },

  // Exchange Lots (EXCHANGE_LOT_SETTLEMENT.md Phase 4a) — cost-basis lot
  // tracking read/admin API for exotic-currency exchange positions.
  exchangeLots: {
    preview: (data: {
      currencyCode: string;
      qty: number;
      unitProceedsUsd: number;
      fromCurrency?: string;
    }) => ipcRenderer.invoke("exchange-lots:preview", data),
    getPositions: () => ipcRenderer.invoke("exchange-lots:positions"),
    getBreakdown: (exchangeId: number) =>
      ipcRenderer.invoke("exchange-lots:breakdown", { exchangeId }),
    adjust: (data: {
      currencyCode: string;
      qty: number;
      unitCostUsd?: number;
      note?: string;
    }) => ipcRenderer.invoke("exchange-lots:adjust", data),
  },

  // Warranty (LIRA-296 — warranty for any item). Payload types come from
  // the core schemas (rule 21).
  warranty: {
    search: (data: WarrantySearchInput) =>
      ipcRenderer.invoke("warranty:search", data),
    claim: (data: CreateWarrantyClaimInput) =>
      ipcRenderer.invoke("warranty:claim", data),
    claimsFor: (data: WarrantyClaimsForInput) =>
      ipcRenderer.invoke("warranty:claims-for", data),
    voidClaim: (data: VoidWarrantyClaimInput) =>
      ipcRenderer.invoke("warranty:void-claim", data),
    listDefective: (data: ListDefectiveItemsInput) =>
      ipcRenderer.invoke("warranty:defective", data),
    resolveDefective: (data: ResolveDefectiveInput) =>
      ipcRenderer.invoke("warranty:defective-resolve", data),
    // P3 — supplier returns and the report (admin).
    createSupplierReturn: (data: CreateSupplierReturnInput) =>
      ipcRenderer.invoke("warranty:supplier-return-create", data),
    closeSupplierReturn: (data: CloseSupplierReturnInput) =>
      ipcRenderer.invoke("warranty:supplier-return-close", data),
    listSupplierReturns: (data: ListSupplierReturnsInput) =>
      ipcRenderer.invoke("warranty:supplier-returns", data),
    report: (data: WarrantyReportInput) =>
      ipcRenderer.invoke("warranty:report", data),
  },

  // Product Units (LIRA-143 Phase 5 — phone IMEI units & warranty) —
  // intake/read API over the per-IMEI phone unit tracker.
  productUnits: {
    register: (data: { product_id: number; imeis: string[] }) =>
      ipcRenderer.invoke("product-units:register", data),
    getForProduct: (productId: number, status?: "IN_STOCK" | "SOLD") =>
      ipcRenderer.invoke("product-units:for-product", { productId, status }),
    /** The Phone Units management view — one filters object carries status,
     *  defective narrowing, the IMEI/product-name search term and the page
     *  window. `limit`/`offset` may be omitted; the shared Zod schema
     *  applies 50/0. */
    list: (filters: {
      status?: "IN_STOCK" | "SOLD";
      defectiveOnly?: boolean;
      search?: string;
      limit?: number;
      offset?: number;
    }) => ipcRenderer.invoke("product-units:list", filters),
    getSummary: (productIds: number[]) =>
      ipcRenderer.invoke("product-units:summary", {
        product_ids: productIds,
      }),
    delete: (unitId: number) =>
      ipcRenderer.invoke("product-units:delete", { id: unitId }),
    getStory: (imei: string) =>
      ipcRenderer.invoke("product-units:story", { imei }),
    getForSaleItems: (saleItemIds: number[]) =>
      ipcRenderer.invoke("product-units:for-sale-items", {
        sale_item_ids: saleItemIds,
      }),
  },

  // Partners
  partners: {
    getAll: (includeInactive?: boolean) =>
      ipcRenderer.invoke("partners:get-all", includeInactive),
    getById: (id: number) => ipcRenderer.invoke("partners:get-by-id", id),
    create: (data: {
      name: string;
      phone?: string;
      notes?: string;
      system_association?: string | null;
    }) => ipcRenderer.invoke("partners:create", data),
    update: (
      id: number,
      data: {
        name?: string;
        phone?: string;
        notes?: string;
        system_association?: string | null;
      },
    ) => ipcRenderer.invoke("partners:update", id, data),
    deactivate: (id: number) => ipcRenderer.invoke("partners:deactivate", id),
    activate: (id: number) => ipcRenderer.invoke("partners:activate", id),
    getBalance: (partnerId: number) =>
      ipcRenderer.invoke("partners:get-balance", partnerId),
    getAllBalances: (includeInactive?: boolean) =>
      ipcRenderer.invoke("partners:get-all-balances", includeInactive),
    getLedger: (partnerId: number, filters?: LedgerFilters) =>
      ipcRenderer.invoke("partners:get-ledger", partnerId, filters),
    recordTransaction: (data: unknown) =>
      ipcRenderer.invoke("partners:record-transaction", data),
    settle: (data: unknown) => ipcRenderer.invoke("partners:settle", data),
    // CQ-10 (D4): standalone write-off — admin-only, no settlement attached.
    writeOff: (data: {
      partnerId: number;
      amount_usd: number;
      amount_lbp: number;
      reason?: string;
    }) => ipcRenderer.invoke("partners:write-off", data),
    // LIRA-346 — settle by day: calendar reads + settle picked days.
    getSettleOpenRows: (partnerId: number) =>
      ipcRenderer.invoke("partners:settle-open-rows", partnerId),
    getSettleMonthRows: (partnerId: number, month: string) =>
      ipcRenderer.invoke("partners:settle-month-rows", partnerId, month),
    getSettleDayDetail: (partnerId: number, day: string) =>
      ipcRenderer.invoke("partners:settle-day-detail", partnerId, day),
    settleDays: (data: PartnerSettleDaysPayload) =>
      ipcRenderer.invoke("partners:settle-days", data),
  },

  // Settings
  settings: {
    getAll: () => ipcRenderer.invoke("settings:get-all"),
    update: (key: string, value: string) =>
      ipcRenderer.invoke("settings:update", key, value),
  },

  // WhatsApp
  whatsapp: {
    sendTest: (recipientPhone: string, shopName: string) =>
      ipcRenderer.invoke("whatsapp:send-test", { recipientPhone, shopName }),
    sendMessage: (recipientPhone: string, message: string) =>
      ipcRenderer.invoke("whatsapp:send-message", { recipientPhone, message }),
  },

  // Voice Bot
  voicebot: {
    parse: (text: string, currentModule: string) =>
      ipcRenderer.invoke("voicebot:parse", text, currentModule),
    execute: (command: any) => ipcRenderer.invoke("voicebot:execute", command),

    // Qwen-ASR WebSocket methods
    qwenConnect: (windowId: number) =>
      ipcRenderer.invoke("voicebot:qwen:connect", windowId),
    qwenDisconnect: () => ipcRenderer.invoke("voicebot:qwen:disconnect"),
    qwenSendAudio: (audioData: string, format?: string) =>
      ipcRenderer.invoke("voicebot:qwen:send-audio", audioData, format),
    qwenStop: () => ipcRenderer.invoke("voicebot:qwen:stop"),

    // Listen for transcription events
    onTranscription: (cb: (_event: unknown, data: any) => void) => {
      ipcRenderer.on("voicebot:transcription", cb);
      return () => ipcRenderer.removeListener("voicebot:transcription", cb);
    },
    onTranscriptionError: (cb: (_event: unknown, data: any) => void) => {
      ipcRenderer.on("voicebot:transcription-error", cb);
      return () =>
        ipcRenderer.removeListener("voicebot:transcription-error", cb);
    },
  },

  // Diagnostics
  diagnostics: {
    getSyncErrors: () => ipcRenderer.invoke("diagnostics:get-sync-errors"),
    foreignKeyCheck: () => ipcRenderer.invoke("diagnostics:foreign-key-check"),
    getDbPath: () => ipcRenderer.invoke("diagnostics:getDbPath"),
  },

  // Database path management + reset (LIRA-165)
  database: {
    isJoinInstallation: () => ipcRenderer.invoke("database:isJoinInstallation"),
    browse: () => ipcRenderer.invoke("database:browse"),
    changePath: (newPath: string) =>
      ipcRenderer.invoke("database:changePath", newPath),
    resetPreview: () => ipcRenderer.invoke("database:resetPreview"),
    reset: (data: { confirmation: string }) =>
      ipcRenderer.invoke("database:reset", data),
  },

  // Updater
  updater: {
    getStatus: () => ipcRenderer.invoke("updater:get-status"),
    check: () => ipcRenderer.invoke("updater:check"),
    download: () => ipcRenderer.invoke("updater:download"),
    quitAndInstall: () => ipcRenderer.invoke("updater:quit-and-install"),
    // Push events from main process
    onUpdateAvailable: (cb: (_event: unknown, info: any) => void) => {
      ipcRenderer.on("updater:update-available", cb);
      return () => ipcRenderer.removeListener("updater:update-available", cb);
    },
    onDownloadProgress: (cb: (_event: unknown, progress: any) => void) => {
      ipcRenderer.on("updater:download-progress", cb);
      return () => ipcRenderer.removeListener("updater:download-progress", cb);
    },
    onUpdateDownloaded: (cb: (_event: unknown, info: any) => void) => {
      ipcRenderer.on("updater:update-downloaded", cb);
      return () => ipcRenderer.removeListener("updater:update-downloaded", cb);
    },
    onUpdateNotAvailable: (cb: (_event: unknown) => void) => {
      ipcRenderer.on("updater:update-not-available", cb);
      return () =>
        ipcRenderer.removeListener("updater:update-not-available", cb);
    },
    onError: (cb: (_event: unknown, message: string) => void) => {
      ipcRenderer.on("updater:error", cb);
      return () => ipcRenderer.removeListener("updater:error", cb);
    },
  },

  // Reports
  report: {
    generatePDF: (html: string, filename?: string) =>
      ipcRenderer.invoke("report:generate-pdf", { html, filename }),
    backupDatabase: () => ipcRenderer.invoke("report:backup-db"),
    listBackups: () => ipcRenderer.invoke("report:list-backups"),
    verifyBackup: (path: string) =>
      ipcRenderer.invoke("report:verify-backup", { path }),
    restoreDatabase: (path: string) =>
      ipcRenderer.invoke("report:restore-db", { path }),
    getBackupDir: () => ipcRenderer.invoke("backup:getDir"),
    pickBackupDir: () => ipcRenderer.invoke("backup:pickDir"),
    setBackupDir: (dir: string) => ipcRenderer.invoke("backup:setDir", dir),
  },

  // Activity
  activity: {
    getRecent: (limit?: number) =>
      ipcRenderer.invoke("activity:get-recent", limit),
  },

  // Audit Log
  audit: {
    getRecent: (limit?: number) =>
      ipcRenderer.invoke("audit:get-recent", limit),
    search: (filters: Record<string, unknown>) =>
      ipcRenderer.invoke("audit:search", filters),
    getByEntity: (entityType: string, entityId: string) =>
      ipcRenderer.invoke("audit:get-by-entity", entityType, entityId),
  },

  // Transactions (unified)
  transactions: {
    // LIRA-064: each returned row carries a structured `payments` array
    // (in/out legs with currency + method) joined from the payments table.
    // See RecentTransaction / TransactionPaymentLeg in electron.d.ts.
    getRecent: (limit?: number, filters?: Record<string, unknown>) =>
      ipcRenderer.invoke("transactions:get-recent", limit, filters),
    /** LIRA-389 — the Summary view: the list's rows grouped by type /
     *  service type / product / category (`{ success, data }`). */
    summary: (payload: TransactionSummaryInput) =>
      ipcRenderer.invoke("transactions:summary", payload),
    getCashFlowByDate: (from: string, to: string) =>
      ipcRenderer.invoke("transactions:cash-flow-by-date", from, to),
    getById: (id: number) => ipcRenderer.invoke("transactions:get-by-id", id),
    /** LIRA-069 W1.c/d: resolve the unified transaction for a module row
     *  (e.g. sourceTable "recharges", sourceId recharges.id). */
    getBySource: (sourceTable: string, sourceId: number) =>
      ipcRenderer.invoke("transactions:get-by-source", sourceTable, sourceId),
    getCustomerLegs: (id: number) =>
      ipcRenderer.invoke("transactions:get-customer-legs", id),
    /** LIRA-236 — the Transactions-page refund modal's `bookedRate`/
     *  `bookedRateSource` default. */
    getRefundBookedRate: (id: number) =>
      ipcRenderer.invoke("transactions:get-refund-booked-rate", id),
    getByClient: (clientId: number, limit?: number) =>
      ipcRenderer.invoke("transactions:get-by-client", clientId, limit),
    getByDateRange: (from: string, to: string, type?: string) =>
      ipcRenderer.invoke("transactions:get-by-date-range", from, to, type),
    void: (id: number) => ipcRenderer.invoke("transactions:void", id),
    /** LIRA-078: refundLegs is optional — omit for the default (mirror the
     *  original payment legs verbatim) reversal. LIRA-143 phase 5:
     *  refundUnitExtras is optional too — the phone-refund UI's per-unit
     *  defective/warranty-override flags, riding alongside refundLegs on
     *  the SAME call. LIRA-236: exchangeRate is optional too — the
     *  cashier-typed rate; omitted, the transaction's own booked rate
     *  applies (per-currency exact match, unchanged). */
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
      /** Owner decision 2026-10-07 — refund kept change: the cash handed
       *  back is short of the refund by a small leftover the shop keeps. */
      keptChange?: RefundKeptChangeInput,
      /** LIRA-342 — the customer gives money back during the refund. */
      addedChange?: RefundAddedChangeInput,
      /** LIRA-412 — refund Discount / Extra (7th / 8th positional). */
      refundDiscount?: RefundAdjustInput["refundDiscount"],
      refundExtra?: RefundAdjustInput["refundExtra"],
    ) =>
      ipcRenderer.invoke(
        "transactions:refund",
        id,
        refundLegs,
        refundUnitExtras,
        exchangeRate,
        keptChange,
        addedChange,
        refundDiscount,
        refundExtra,
      ),
    /** CARRIER_LEGS_VOID_ASYMMETRY.md (design B+): void every non-voided
     *  member of a multi-unit split checkout in ONE transaction. */
    voidCheckoutGroup: (groupId: string) =>
      ipcRenderer.invoke("transactions:void-checkout-group", { groupId }),
    /** LIRA-201c: void every item in a customer-session basket, plus its
     *  pooled cash leg(s) and pooled debt, in ONE transaction. Replaces the
     *  "Basket item — see admin to reverse" dead end. */
    voidSessionBasket: (sessionId: number) =>
      ipcRenderer.invoke("transactions:void-session-basket", { sessionId }),
    /** Same shape as voidSessionBasket but refunds (keeps items ACTIVE,
     *  creates a REFUND row per item). */
    refundSessionBasket: (sessionId: number) =>
      ipcRenderer.invoke("transactions:refund-session-basket", {
        sessionId,
      }),
    /** LIRA-232 phase 2 — refund ONE (or, with saleItemId omitted on a SALE
     *  member, every remaining) line of a customer-session basket item.
     *  refundLegs/clientDay are optional — omit refundLegs for the default
     *  proportional pre-fill. */
    refundSessionBasketItem: (data: SessionItemRefundInput) =>
      ipcRenderer.invoke("transactions:refund-session-basket-item", data),
    /** Read-only preview for the item-refund form's pre-fill. */
    getSessionItemRefundPreview: (data: SessionItemRefundPreviewInput) =>
      ipcRenderer.invoke(
        "transactions:session-basket-item-refund-preview",
        data,
      ),
    dailySummary: (date: string) =>
      ipcRenderer.invoke("transactions:daily-summary", date),
    debtAging: (clientId: number) =>
      ipcRenderer.invoke("transactions:debt-aging", clientId),
    overdueDebts: () => ipcRenderer.invoke("transactions:overdue-debts"),
    revenueByType: (from: string, to: string) =>
      ipcRenderer.invoke("transactions:revenue-by-type", from, to),
    revenueByUser: (from: string, to: string) =>
      ipcRenderer.invoke("transactions:revenue-by-user", from, to),
  },

  // Reporting (aggregated analytics)
  reporting: {
    dailySummaries: (from: string, to: string) =>
      ipcRenderer.invoke("reports:daily-summaries", from, to),
    clientHistory: (clientId: number, limit?: number) =>
      ipcRenderer.invoke("reports:client-history", clientId, limit),
    revenueByModule: (from: string, to: string) =>
      ipcRenderer.invoke("reports:revenue-by-module", from, to),
    overdueDebts: () => ipcRenderer.invoke("reports:overdue-debts"),
  },

  // Profits (admin analytics)
  profits: {
    summary: (from: string, to: string) =>
      ipcRenderer.invoke("profits:summary", from, to),
    byModule: (from: string, to: string) =>
      ipcRenderer.invoke("profits:by-module", from, to),
    byDate: (from: string, to: string) =>
      ipcRenderer.invoke("profits:by-date", from, to),
    byPaymentMethod: (from: string, to: string) =>
      ipcRenderer.invoke("profits:by-payment-method", from, to),
    byUser: (from: string, to: string) =>
      ipcRenderer.invoke("profits:by-user", from, to),
    byClient: (from: string, to: string, limit?: number) =>
      ipcRenderer.invoke("profits:by-client", from, to, limit),
    pending: (from: string, to: string) =>
      ipcRenderer.invoke("profits:pending", from, to),
    // By Module drill-down "Show transactions" list (2026-09-24,
    // OWNER_NOTES_REMAINING_BUILD.md #14 slice 2).
    moduleDetail: (moduleKey: string, from: string, to: string) =>
      ipcRenderer.invoke("profits:module-detail", moduleKey, from, to),
    // Commissions tab (OWNER_NOTES_2026-09-21.md §6, lane LC) — Profits-gated,
    // separate from the pre-existing `omt:get-analytics`/
    // `suppliers:unsettled-summary` channels the Services/Recharge pages use.
    commissions: (from: string, to: string) =>
      ipcRenderer.invoke("profits:commissions", from, to),
    // Profits password gate (frozen contract). passwordStatus returns the
    // RAW { isSet } shape (reads are raw, writes are the envelope — the
    // adapter contract); the other three return { success, error? }.
    passwordStatus: () => ipcRenderer.invoke("profits:password-status"),
    setPassword: (password: string) =>
      ipcRenderer.invoke("profits:set-password", { password }),
    unlock: (password: string) =>
      ipcRenderer.invoke("profits:unlock", { password }),
    lock: () => ipcRenderer.invoke("profits:lock"),
  },

  // Rates
  rates: {
    list: () => ipcRenderer.invoke("rates:list"),
    set: (data: {
      to_code: string;
      market_rate: number;
      delta: number;
      is_stronger: 1 | -1;
    }) => ipcRenderer.invoke("rates:set", data),
    delete: (to_code: string) => ipcRenderer.invoke("rates:delete", to_code),
  },

  // Currencies
  currencies: {
    list: () => ipcRenderer.invoke("currencies:list"),
    create: (
      code: string,
      name: string,
      symbol?: string,
      decimalPlaces?: number,
    ) =>
      ipcRenderer.invoke("currencies:create", {
        code,
        name,
        symbol,
        decimal_places: decimalPlaces,
      }),
    update: (data: {
      id: number;
      code?: string;
      name?: string;
      symbol?: string;
      decimal_places?: number;
      is_active?: number;
    }) => ipcRenderer.invoke("currencies:update", data),
    delete: (id: number) => ipcRenderer.invoke("currencies:delete", id),
    getModules: (code: string) =>
      ipcRenderer.invoke("currencies:getModules", code),
    byModule: (moduleKey: string) =>
      ipcRenderer.invoke("currencies:byModule", moduleKey),
    setModules: (code: string, modules: string[]) =>
      ipcRenderer.invoke("currencies:setModules", code, modules),
    allDrawerCurrencies: () =>
      ipcRenderer.invoke("currencies:allDrawerCurrencies"),
    countableDrawerCurrencies: () =>
      ipcRenderer.invoke("currencies:countableDrawerCurrencies"),
    forDrawer: (drawerName: string) =>
      ipcRenderer.invoke("currencies:forDrawer", drawerName),
    fullForDrawer: (drawerName: string) =>
      ipcRenderer.invoke("currencies:fullForDrawer", drawerName),
    getDrawers: (code: string) =>
      ipcRenderer.invoke("currencies:getDrawers", code),
    setDrawerCurrencies: (drawerName: string, currencies: string[]) =>
      ipcRenderer.invoke(
        "currencies:setDrawerCurrencies",
        drawerName,
        currencies,
      ),
    configuredDrawers: () => ipcRenderer.invoke("currencies:configuredDrawers"),
  },

  // Modules
  modules: {
    list: () => ipcRenderer.invoke("modules:list"),
    enabled: () => ipcRenderer.invoke("modules:enabled"),
    toggleable: () => ipcRenderer.invoke("modules:toggleable"),
    setEnabled: (key: string, enabled: boolean) =>
      ipcRenderer.invoke("modules:setEnabled", key, enabled),
    bulkSetEnabled: (updates: { key: string; is_enabled: boolean }[]) =>
      ipcRenderer.invoke("modules:bulkSetEnabled", updates),
    reorder: (orderedKeys: string[]) =>
      ipcRenderer.invoke("modules:reorder", orderedKeys),
  },

  // Payment Methods
  paymentMethods: {
    list: () => ipcRenderer.invoke("payment-methods:list"),
    listActive: () => ipcRenderer.invoke("payment-methods:list-active"),
    create: (data: {
      code: string;
      label: string;
      drawer_name: string;
      affects_drawer?: number;
    }) => ipcRenderer.invoke("payment-methods:create", data),
    update: (
      id: number,
      data: {
        label?: string;
        drawer_name?: string;
        affects_drawer?: number;
        is_active?: number;
        sort_order?: number;
      },
    ) => ipcRenderer.invoke("payment-methods:update", id, data),
    delete: (id: number) => ipcRenderer.invoke("payment-methods:delete", id),
    reorder: (ids: number[]) =>
      ipcRenderer.invoke("payment-methods:reorder", ids),
  },

  // Service Providers (FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phases 4a + 5)
  serviceProviders: {
    list: () => ipcRenderer.invoke("service-providers:list"),
    listActive: () => ipcRenderer.invoke("service-providers:list-active"),
    create: (data: { code: string; label: string }) =>
      ipcRenderer.invoke("service-providers:create", data),
    update: (id: number, data: { label?: string; is_active?: number }) =>
      ipcRenderer.invoke("service-providers:update", id, data),
    delete: (id: number) => ipcRenderer.invoke("service-providers:delete", id),
  },

  // Customer Sessions
  session: {
    start: (data: StartSessionIpcInput) =>
      ipcRenderer.invoke("session:start", data),
    getActive: () => ipcRenderer.invoke("session:getActive"),
    getActiveSessions: () => ipcRenderer.invoke("session:getActiveSessions"),
    get: (sessionId: number) =>
      ipcRenderer.invoke("session:getDetails", sessionId),
    update: (sessionId: number, data: UpdateSessionInput) =>
      ipcRenderer.invoke("session:update", sessionId, data),
    close: (sessionId: number, closedBy: string) =>
      ipcRenderer.invoke("session:close", sessionId, closedBy),
    delete: (sessionId: number) =>
      ipcRenderer.invoke("session:delete", sessionId),
    list: (limit: number, offset: number) =>
      ipcRenderer.invoke("session:list", limit, offset),
    getTodaySessions: () => ipcRenderer.invoke("session:today"),
    getTodayAllSessions: () => ipcRenderer.invoke("session:todayAll"),
    getByDateRange: (from: string, to: string) =>
      ipcRenderer.invoke("session:byDateRange", from, to),
    linkTransaction: (data: LinkSessionTransactionInput) =>
      ipcRenderer.invoke("session:linkTransaction", data),
    /** Rule 21: the core schema's input type (sessionCheckoutSchema) —
     *  carries kept_change_usd / kept_change_lbp, which the hand-written
     *  type here used to omit. */
    checkout: (data: SessionCheckoutPayload) =>
      ipcRenderer.invoke("session:checkout", data),

    // Cart persistence
    cartAdd: (sessionId: number, item: SessionCartAddInput) =>
      ipcRenderer.invoke("session:cart:add", sessionId, item),
    cartGet: (sessionId: number) =>
      ipcRenderer.invoke("session:cart:get", sessionId),
    cartRemove: (sessionId: number, itemId: string) =>
      ipcRenderer.invoke("session:cart:remove", sessionId, itemId),
    cartClear: (sessionId: number) =>
      ipcRenderer.invoke("session:cart:clear", sessionId),

    // Aliases / additional bindings
    getTransactions: (sessionId: number) =>
      ipcRenderer.invoke("session:getDetails", sessionId),
    getByCustomer: (data: { customerName: string; customerPhone?: string }) =>
      ipcRenderer.invoke("session:getByCustomer", data),
  },

  // Item Costs
  itemCosts: {
    getAll: () => ipcRenderer.invoke("item-costs:get-all"),
    set: (data: {
      provider: string;
      category: string;
      itemKey: string;
      cost: number;
      currency: string;
    }) => ipcRenderer.invoke("item-costs:set", data),
  },

  // Voucher Images
  voucherImages: {
    getAll: () => ipcRenderer.invoke("voucher-images:get-all"),
    set: (data: SetVoucherImageInput) =>
      ipcRenderer.invoke("voucher-images:set", data),
    delete: (id: number) => ipcRenderer.invoke("voucher-images:delete", id),
  },

  // Mobile Service Items (dynamic catalog)
  mobileServiceItems: {
    getAll: () => ipcRenderer.invoke("mobile-service-items:get-all"),
    getAllAdmin: () => ipcRenderer.invoke("mobile-service-items:get-all-admin"),
    getByProvider: (provider: string) =>
      ipcRenderer.invoke("mobile-service-items:get-by-provider", provider),
    getByProviderCategory: (provider: string, category: string) =>
      ipcRenderer.invoke(
        "mobile-service-items:get-by-provider-category",
        provider,
        category,
      ),
    getCategories: (provider: string) =>
      ipcRenderer.invoke("mobile-service-items:get-categories", provider),
    getSubcategories: (provider: string, category: string) =>
      ipcRenderer.invoke(
        "mobile-service-items:get-subcategories",
        provider,
        category,
      ),
    create: (data: {
      provider: string;
      category: string;
      subcategory: string;
      label: string;
      cost_lbp: number;
      sell_lbp: number;
      sort_order?: number;
      is_active?: number;
      // W6.b: structured validity/credits (nullable, both optional).
      validity_days?: number | null;
      credits?: number | null;
      // LIRA-090 (v140) Only-Days split columns — nullable, all optional.
      days_cost_lbp?: number | null;
      sell_days_lbp?: number | null;
      sell_credit_lbp?: number | null;
      /** v160: per-card override of the returnable credit maximum; null = computed. */
      max_returned_credits_usd?: number | null;
      /** v218 (LIRA-324): USD price pair; null = not sold in USD. */
      cost_usd?: number | null;
      sell_usd?: number | null;
    }) => ipcRenderer.invoke("mobile-service-items:create", data),
    update: (
      id: number,
      data: {
        label?: string;
        cost_lbp?: number;
        sell_lbp?: number;
        sort_order?: number;
        is_active?: number;
        // W6.b: structured validity/credits (nullable, both optional).
        validity_days?: number | null;
        credits?: number | null;
        // LIRA-090 (v140) Only-Days split columns — nullable, all optional.
        days_cost_lbp?: number | null;
        sell_days_lbp?: number | null;
        sell_credit_lbp?: number | null;
        /** v160: per-card override of the returnable credit maximum; null = computed. */
        max_returned_credits_usd?: number | null;
        /** v218 (LIRA-324): USD price pair; null = not sold in USD. */
        cost_usd?: number | null;
        sell_usd?: number | null;
      },
    ) => ipcRenderer.invoke("mobile-service-items:update", id, data),
    toggleActive: (id: number) =>
      ipcRenderer.invoke("mobile-service-items:toggle-active", id),
    delete: (id: number) =>
      ipcRenderer.invoke("mobile-service-items:delete", id),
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
        // Rule 12: this MUST be listed even though TypeScript does not strip
        // properties at runtime, or the next person refactoring the seed
        // payload has no signal the field is meant to be here.
        sell_days_lbp?: number | null;
        /** v218 (LIRA-324): Whish App USD price pair. */
        cost_usd?: number | null;
        sell_usd?: number | null;
      }[],
    ) => ipcRenderer.invoke("mobile-service-items:seed", items),
    count: () => ipcRenderer.invoke("mobile-service-items:count"),
  },

  // Carrier Lines (LIRA W6.a — shop SIM-line tracking; informational only,
  // no drawer legs, no checkout/closing involvement)

  // LIRA-364 — Monthly progress (admin-only, read-only).
  kpi: {
    listSnapshots: (): Promise<KpiProgressResponse> =>
      ipcRenderer.invoke("kpi:list-snapshots"),
  },
  /**
   * Licence / subscription. Admin-only in the main process.
   *
   * `status` reads the LOCAL row (instant, works offline); `check` and
   * `setKey` talk to the licence server and both fail open, so a caller
   * never has to handle a network error to keep working.
   */
  license: {
    status: () =>
      ipcRenderer.invoke("license:status") as Promise<{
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
      }>,
    setKey: (data: { licenseKey: string | null }) =>
      ipcRenderer.invoke("license:setKey", data) as Promise<{
        success: boolean;
        data?: { checked: boolean; detail: string };
        error?: string;
      }>,
    check: () =>
      ipcRenderer.invoke("license:check") as Promise<{
        success: boolean;
        data?: { checked: boolean; detail: string };
        error?: string;
      }>,
  },

  // LIRA-309 — phone lines the shop holds for sale (details per product).
  resaleLines: {
    list: (query?: { carrier?: "mtc" | "alfa"; include_sold?: boolean }) =>
      ipcRenderer.invoke("resale-lines:list", query ?? {}),
    save: (data: {
      product_id: number;
      carrier: "mtc" | "alfa";
      validity_expires_at?: string | null;
      credits?: number;
    }) => ipcRenderer.invoke("resale-lines:save", data),
    writeOff: (data: {
      product_id: number;
      note?: string;
      client_day?: string;
    }) => ipcRenderer.invoke("resale-lines:write-off", data),
    recharge: (data: {
      product_id: number;
      source: "CARD" | "SHOP_LINE_CREDIT" | "DAYS";
      mobile_service_item_id?: number;
      credits?: number;
      days?: number;
      days_cost_usd?: number;
      source_carrier_line_id?: number;
      exchange_rate?: number;
      client_day?: string;
    }) => ipcRenderer.invoke("resale-lines:recharge", data),
    // LIRA-337 — give part of a line's credit back to a shop line.
    giveBack: (data: {
      product_id: number;
      credits_kept: number;
      carrier_line_id?: number;
      credit_sell_price_lbp: number;
      exchange_rate?: number;
      client_day?: string;
    }) => ipcRenderer.invoke("resale-lines:give-back", data),
  },

  // LIRA-312 — a MTC/Alfa card recharged onto the wrong number.
  wrongNumbers: {
    list: (query?: {
      id?: number;
      sale_transaction_id?: number;
      expense_transaction_id?: number;
      status?: "WAITING" | "PARTLY_RECOVERED" | "RECOVERED" | "VOIDED";
    }) => ipcRenderer.invoke("wrong-numbers:list", query ?? {}),
    saleCard: (query: { sale_transaction_id: number }) =>
      ipcRenderer.invoke("wrong-numbers:sale-card", query),
    record: (data: {
      provider: "iPick" | "Katsh" | "WHISH_APP";
      mobile_service_item_id: number;
      wrong_number?: string | null;
      right_number?: string;
      sale_transaction_id?: number;
      credits_received?: { amount_usd: number; carrier_line_id: number };
      expense_date: string;
      note?: string;
    }) => ipcRenderer.invoke("wrong-numbers:record", data),
    credits: (data: {
      wrong_number_card_id: number;
      amount_usd: number;
      carrier_line_id: number;
      client_day?: string;
    }) => ipcRenderer.invoke("wrong-numbers:credits", data),
  },
  carrierLines: {
    getActiveByCarrier: (carrier: "alfa" | "mtc") =>
      ipcRenderer.invoke("carrier-lines:get-active-by-carrier", carrier),
    getAllActive: () => ipcRenderer.invoke("carrier-lines:get-all-active"),
    getAllAdmin: () => ipcRenderer.invoke("carrier-lines:get-all-admin"),
    create: (data: {
      carrier: "alfa" | "mtc";
      phone_number: string;
      label?: string | null;
      credits?: number;
      validity_expires_at?: string | null;
      notes?: string | null;
    }) => ipcRenderer.invoke("carrier-lines:create", data),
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
    ) => ipcRenderer.invoke("carrier-lines:update", id, data),
    updateBalance: (
      id: number,
      data: { credits?: number; validity_expires_at?: string | null },
    ) => ipcRenderer.invoke("carrier-lines:update-balance", id, data),
    // LIRA-145: books the consumed credits as a `Line_Usage` expense — a
    // money write, unlike `updateBalance` above which just overwrites the
    // number. Every field the renderer sends is typed here (rule 12).
    recordUsage: (data: {
      carrierLineId: number;
      newCredits: number;
      expectedCurrentCredits?: number;
      note?: string;
    }) => ipcRenderer.invoke("carrier-lines:record-usage", data),
    archive: (id: number) => ipcRenderer.invoke("carrier-lines:archive", id),
    toggleActive: (id: number) =>
      ipcRenderer.invoke("carrier-lines:toggle-active", id),
    // LIRA-090: primary-line support for Only-Days and self-charge flows.
    getPrimary: (carrier: "alfa" | "mtc") =>
      ipcRenderer.invoke("carrier-lines:get-primary", carrier),
    setPrimary: (id: number) =>
      ipcRenderer.invoke("carrier-lines:set-primary", id),
    // v184 (#28, LIRA-218) — "days still to send" list.
    getOwedDeliveriesPending: () =>
      ipcRenderer.invoke("carrier-lines:get-owed-deliveries-pending"),
    markOwedDeliverySent: (data: { deliveryId: number }) =>
      ipcRenderer.invoke("carrier-lines:mark-owed-delivery-sent", data),
  },

  // Custom Services
  customServices: {
    list: (filter?: {
      date?: string;
      /** LIRA-083 — Received/In_Progress/Ready/Delivered. */
      workStatus?: "Received" | "In_Progress" | "Ready" | "Delivered";
    }) => ipcRenderer.invoke("custom-services:list", filter),
    get: (id: number) => ipcRenderer.invoke("custom-services:get", id),
    summary: () => ipcRenderer.invoke("custom-services:summary"),
    /** Rule 21: the core schema's input type (createCustomServiceSchema). */
    add: (data: CreateCustomServicePayload) =>
      ipcRenderer.invoke("custom-services:add", data),
    delete: (id: number) => ipcRenderer.invoke("custom-services:delete", id),
    updateMetadata: (data: {
      id: number;
      description?: string;
      client_name?: string;
      phone_number?: string;
      note?: string;
      category?: string;
    }) => ipcRenderer.invoke("custom-services:update-metadata", data),
    // LIRA-155 — advance an insurance-style custom service's fulfilment
    // status. `fulfillment_status` mirrors FULFILLMENT_STATUSES in
    // packages/core/src/utils/insuranceFulfillment.ts (rule 14 — inlined
    // here rather than imported since this whole block is a hand-maintained
    // duplicate, same as partnerMode above).
    advanceFulfillment: (data: {
      id: number;
      fulfillment_status: "ORDERED" | "ISSUED" | "RECEIVED" | "DELIVERED";
    }) => ipcRenderer.invoke("custom-services:advance-fulfillment", data),
    // LIRA-083 — set a custom service's WORK status (separate axis from
    // fulfillment_status above and from the accounting `status`). Mirrors
    // WORK_STATUSES in packages/core/src/utils/customServiceWorkStatus.ts
    // (rule 14 — inlined here, same convention as advanceFulfillment).
    setWorkStatus: (data: {
      id: number;
      work_status: "Received" | "In_Progress" | "Ready" | "Delivered";
    }) => ipcRenderer.invoke("custom-services:set-work-status", data),
    // LIRA-360 — insurance renewal reminders + "Won't renew".
    insuranceRenewals: (query?: InsuranceRenewalsQueryPayload) =>
      ipcRenderer.invoke("custom-services:insurance-renewals", query),
    dismissInsuranceRenewal: (data: DismissInsuranceRenewalPayload) =>
      ipcRenderer.invoke("custom-services:dismiss-insurance-renewal", data),
  },

  // LIRA-326 — Mobile Recharge basket across providers: paid once, recorded
  // as an automatic walk-in customer session (core RechargeBasketService).
  rechargeBasket: {
    checkout: (data: RechargeBasketCheckoutPayload) =>
      ipcRenderer.invoke("recharge-basket:checkout", data),
    // LIRA-327 — every provider's partner sales in one all-or-nothing submit.
    partnerOrder: (data: RechargePartnerOrderPayload) =>
      ipcRenderer.invoke("recharge-basket:partner-order", data),
  },

  // Hold Money (cash held on behalf of a client)
  holdMoney: {
    list: (filter?: { status?: "held" | "collected" }) =>
      ipcRenderer.invoke("hold-money:list", filter),
    active: () => ipcRenderer.invoke("hold-money:active"),
    create: (data: {
      client_name: string;
      phone_number?: string;
      client_id?: number | null;
      usd_amount?: number;
      lbp_amount?: number;
      notes?: string;
      transaction_time?: string;
      // LIRA-214 (migration v183) — the payment form's own legs (rule 16)
      // and the tender rate it converted a cross-currency leg at.
      payments?: Array<{
        method: string;
        currency_code: string;
        amount: number;
        direction?: "IN" | "OUT";
      }>;
      exchange_rate?: number;
    }) => ipcRenderer.invoke("hold-money:create", data),
    // Pickups (all events, voided or not) for one hold.
    pickups: (holdMoneyId: number) =>
      ipcRenderer.invoke("hold-money:pickups", holdMoneyId),
    // LIRA-214 (migration v183): collect is now a payload — payout legs plus
    // the optional partial amounts (omitted = full remaining balance).
    collect: (data: {
      id: number;
      usd_amount?: number;
      lbp_amount?: number;
      payments?: Array<{
        method: string;
        currency_code: string;
        amount: number;
        direction?: "IN" | "OUT";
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
      // (one-currency pickups only; camelCase, customerLegSchema).
      added_change_usd?: number;
      added_change_lbp?: number;
      customerPayments?: Array<{
        method: string;
        currencyCode: string;
        amount: number;
      }>;
    }) => ipcRenderer.invoke("hold-money:collect", data),
    // Void (reverse) one pickup event — rule-20 reversal owner.
    voidPickup: (pickupId: number) =>
      ipcRenderer.invoke("hold-money:void-pickup", { pickup_id: pickupId }),
  },

  // Service Presets (digital accounts, repairs, etc.)
  servicePresets: {
    list: (filter?: { category?: string; includeInactive?: boolean }) =>
      ipcRenderer.invoke("service-presets:list", filter),
    create: (data: {
      name: string;
      category: string;
      cost_usd?: number;
      cost_lbp?: number;
      price_usd?: number;
      price_lbp?: number;
      is_active?: number;
      sort_order?: number;
    }) => ipcRenderer.invoke("service-presets:create", data),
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
    ) => ipcRenderer.invoke("service-presets:update", { id, data }),
    delete: (id: number) => ipcRenderer.invoke("service-presets:delete", id),
  },

  // Setup Wizard
  setup: {
    isRequired: () => ipcRenderer.invoke("setup:isRequired"),
    complete: (payload: CompleteSetupInput) =>
      ipcRenderer.invoke("setup:complete", payload),
    reset: () => ipcRenderer.invoke("setup:reset"),
    detectNetworkDb: () => ipcRenderer.invoke("setup:detectNetworkDb"),
    joinExistingShop: (payload: {
      dbPath: string;
      users: Array<{ username: string; password: string; role: string }>;
    }) => ipcRenderer.invoke("setup:joinExistingShop", payload),
    browseForDatabase: () => ipcRenderer.invoke("setup:browseForDatabase"),
    relaunch: () => ipcRenderer.invoke("setup:relaunch"),
  },

  // LIRA-306 — offline desktop fallback (desktop-only, E1). All run before
  // sign-in except backToWeb / sendNow. Envelope replies.
  offline: {
    status: () => ipcRenderer.invoke("offline:status"),
    pair: (payload: DesktopPairInput) =>
      ipcRenderer.invoke("offline:pair", payload),
    unpair: (payload: DesktopUnpairInput) =>
      ipcRenderer.invoke("offline:unpair", payload),
    goOffline: () => ipcRenderer.invoke("offline:go-offline"),
    backToWeb: () => ipcRenderer.invoke("offline:back-to-web"),
    sendNow: () => ipcRenderer.invoke("offline:send-now"),
    openWebApp: () => ipcRenderer.invoke("offline:open-web-app"),
    installUpdate: () => ipcRenderer.invoke("offline:install-update"),
    // LIRA-377: clears the "Shop restored" banner (before sign-in too)
    dismissRestoreNotice: () =>
      ipcRenderer.invoke("offline:dismiss-restore-notice"),
  },

  // LIRA-333 — open a link outside LiraTek (WhatsApp hosts only; the
  // handler refuses anything else). Only backendApi.ts calls it.
  app: {
    openExternal: (data: OpenExternalUrlInput) =>
      ipcRenderer.invoke("app:open-external", data),
  },

  // Display / Zoom
  display: {
    setZoomFactor: (factor: number) => webFrame.setZoomFactor(factor),
    getZoomFactor: () => webFrame.getZoomFactor(),
    fixFocus: () => ipcRenderer.send("display:fix-focus"),
  },

  // Printing
  print: {
    getPrinters: () => ipcRenderer.invoke("print:get-printers"),
    silentPrint: (html: string, printerName: string, options?: any) =>
      ipcRenderer.invoke("print:silent", html, printerName, options),
    printWithDialog: (html: string) =>
      ipcRenderer.invoke("print:with-dialog", html),
  },
});

console.log("[PRELOAD] window.api exposed successfully");
