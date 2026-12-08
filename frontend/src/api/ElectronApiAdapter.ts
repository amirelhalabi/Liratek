/**
 * ElectronApiAdapter — implements the @liratek/ui ApiAdapter interface by
 * delegating every call to the existing backendApi.ts functions.
 *
 * This is a thin shim: it does NOT duplicate ipcOrHttp logic.
 * All transport branching stays in backendApi.ts (the "dual-mode facade").
 */

import type { LedgerFilters } from "@liratek/core";
import type { ApiAdapter, WriteOptions } from "@liratek/ui";
// LIRA-333 — open a WhatsApp link outside LiraTek (rule 21).
import type { OpenExternalUrlInput } from "@liratek/core";
import type { TransactionSummaryInput } from "@liratek/core";
import type { RefundAdjustInput } from "@liratek/core";
// LIRA-415 US6 Settings › ChatGPT (rule 21).
import type {
  ChatGptCallsQueryPayload,
  ChatGptConnectionIdParams,
} from "@liratek/core";
// LIRA-335 — checkpoint differences (rule 21).
import type {
  CheckpointFilters,
  OpenDifferencesAfterInput,
  CloseCheckpointDifferenceInput,
  ReopenCheckpointDifferenceInput,
} from "@liratek/core";
import type {
  // LIRA-331 — a user's own UI language (rule 21).
  SetMyLanguageInput,
  // LIRA-309 — phone lines held for sale.
  ListResaleLinesQueryInput,
  SaveResaleLineInput,
  WriteOffResaleLineInput,
  RechargeResaleLineInput,
  GiveBackResaleLineInput,
  // LIRA-312 — wrong-number card recharges.
  ListWrongNumbersQueryInput,
  RecordWrongNumberInput,
  WrongNumberCreditsInput,
  // LIRA-306 — offline desktop fallback (desktop-only, E1; rule 21).
  DesktopPairInput,
  DesktopUnpairInput,
  // LIRA-306 — offline work review (web-only, E1; rule 21).
  OfflineHistoryQuery,
  ReviewApplyInput,
  ReviewDismissInput,
  ReviewListQuery,
  ProductListFilters,
  CreateUserInput,
  SupplierAccountLinkInput,
  SupplierArchiveInput,
  KpiProgressResponse,
  TopUpFromClientInput,
  DailyStatsSnapshotQuery,
  HoldMoneyCreateInput,
  HoldMoneyCollectPayload,
  // LIRA-231 — POS refund-leg-override payloads, derived from the core
  // schema (rule 21).
  SaleRefundPayload,
  SaleRefundItemPayload,
  // LIRA-147 — admin "Undo refund" payload, derived from the core schema
  // (rule 21).
  SaleUndoItemRefundInput,
  // LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §7) — session-basket
  // single-item refund payload/preview shapes, derived from the core
  // schema/repository (rule 21).
  SessionItemRefundPayload,
  SessionItemRefundPreviewPayload,
  // LIRA-185 #1 — recharge payload derived from the core schema (rule 21).
  CreateRechargePayload,
  // LIRA-252 wave 2 — carrier-line manual-drawer-adjustment filters, derived
  // from ClosingRepository (rule 21).
  CarrierLineAdjustmentFilters,
  // Exchange submit payload (incl. payout kept change), derived from the
  // core schema (rule 21).
  ExchangeSubmitPayload,
  // Debts repayment / credit cash-out payloads (incl. kept change), derived
  // from the core schemas (rule 21).
  AddRepaymentPayload,
  DebtCashOutPayload,
  // LIRA-258 — loto sell/settle payloads derived from the core schemas
  // (rule 21).
  LotoSellPayload,
  CreateCustomServicePayload,
  LotoCheckpointSettlePayload,
  LotoCheckpointsSettleBatchPayload,
  // LIRA-262 — "shop used its own stock" expense payload (rule 21).
  CreateStockExpenseInput,
  CreateExpenseRequest,
} from "@liratek/core";
// LIRA-297 — write payloads derived from the core schemas (rule 21):
// `z.input<…>` aliases computed inside core, never hand-copied literals.
import type {
  SaleProcessPayload,
  SaleUpdateMetadataPayload,
  DebtAccountEntryPayload,
  DebtUseCreditPayload,
  DebtUpdateMetadataPayload,
  DebtWriteOffPayload,
  ExpenseUpdateMetadataPayload,
  FinancialUpdateMetadataPayload,
  PartnerCreatePayload,
  PartnerRecordTransactionPayload,
  PartnerUpdatePayload,
  PartnerWriteOffPayload,
  RechargeCashoutPayload,
  SelfChargeTelecomItemPayload,
  TopUpAppPayload,
  TopUpFromPartnerPayload,
  TopUpFromSupplierPayload,
  UpdateExchangeMetadataPayload,
  UpdateRechargeMetadataPayload,
  VoucherCreatePayload,
  VoucherCancelPayload,
  CreateFinancialServicePayload,
  AdjustLotPositionPayload,
  CarrierLineCreatePayload,
  CarrierLineUpdateBalancePayload,
  CarrierLineUpdatePayload,
  CreateCheckpointPayload,
  CreateDrawerCashoutPayload,
  CreateDrawerTransferPayload,
  CreateServiceProviderPayload,
  CreateWalletExchangePayload,
  CustomServiceUpdateMetadataPayload,
  DatabaseResetPayload,
  LotoCashPrizePayload,
  LotoCheckpointCreatePayload,
  LotoCheckpointUpdatePayload,
  LotoFeePayload,
  LotoTicketUpdatePayload,
  LotoUpdateMetadataPayload,
  MobileServiceItemCreatePayload,
  MobileServiceItemUpdatePayload,
  PreviewLotSettlementPayload,
  ReceiveStockPayload,
  MergeProductSupplierPayload,
  RegisterProductUnitsPayload,
  ServicePresetCreatePayload,
  ServicePresetUpdatePayload,
  SetRatePayload,
  SupplierCashflowPayload,
  SupplierLedgerEntryPayload,
  SupplierPurchaseCreatePayload,
  SupplierRecordDebtPayload,
  SupplierSettleAccountPayload,
  RemoveAccountCreditPayload,
  UpdateCustomServiceFulfillmentPayload,
  UpdateCustomServiceWorkStatusPayload,
  InsuranceRenewalsQueryPayload,
  DismissInsuranceRenewalPayload,
  UpdateServiceProviderPayload,
  CreateClientPayload,
  RecordCarrierLineUsagePayload,
  StockAdjustPayload,
  CreateProductPayload,
  UpdateProductPayload,
  SetItemCostPayload,
} from "@liratek/core";
import * as api from "./backendApi";
// LIRA-263 — maintenance save payload derived from the core schema (rule 21).
import type { SaveMaintenanceJobPayload } from "@liratek/core";
import type { ShopBackupPayload } from "@liratek/core";
// LIRA-377 web shop restore payloads (rule 21).
import type {
  PrepareRestorePayload,
  ConfirmRestorePayload,
  CancelRestorePayload,
} from "@liratek/core";
// LIRA-306 T093 — maintenance metadata edit payload (rule 21).
import type { MaintenanceUpdateMetadataInput } from "@liratek/core";
// Session basket checkout payload, derived from the core schema (rule 21).
import type {
  SessionCheckoutPayload,
  RechargeBasketCheckoutPayload,
  RechargePartnerOrderPayload,
} from "@liratek/core";
// LIRA-297 item 3 — session / daily-closing / voucher-image / setup write
// payloads, derived from the core schemas (rule 21).
import type {
  StartSessionInput,
  UpdateSessionInput,
  SessionCartAddInput,
  LinkSessionTransactionInput,
  UpdateDailyClosingInput,
  SetVoucherImageInput,
  CompleteSetupInput,
} from "@liratek/core";
import type { PartnerSettleInput, SupplierSettleInput } from "@liratek/core";
import type { PartnerSettleDaysPayload } from "@liratek/core";
// LIRA-256 — OMT statement covered commission types (rule 21).
import type {
  OmtCoveredTypesInput,
  AccountExpectedStatementParamsInput,
  AccountMonthInput,
  AccountDayInput,
} from "@liratek/core";
import type { SupplierDayRangeInput } from "@liratek/core";
// LIRA-297 (rule 21) — currency / payment-method / supplier-create / drawer
// top-up payloads, derived from the core schemas.
import type {
  UpdateCurrencyPayload,
  CreatePaymentMethodPayload,
  UpdatePaymentMethodPayload,
  SupplierCreatePayload,
  DrawerTopUpCreatePayload,
  DrawerTopUpFromDrawerPayload,
} from "@liratek/core";
import type {
  SalesDateRangeInput,
  UpdateCategoryPayload,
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
} from "@liratek/core";

export class ElectronApiAdapter implements ApiAdapter {
  // ---------------------------------------------------------------------------
  // Auth
  // ---------------------------------------------------------------------------
  login = (username: string, password: string, rememberMe?: boolean) =>
    api.login(username, password, rememberMe);
  logout = () => api.logout();
  me = () => api.me();
  /** "Signed-in devices" (SESSION_RESILIENCE_AND_DEVICES_PLAN.md Part 2 step
   *  4) — the caller's own active sessions, never the bearer token. Named
   *  `listUserSessions` (matching `AuthService.listUserSessions`), NOT
   *  `listSessions` — that name is already taken below by the unrelated
   *  Customer Sessions (POS basket) list. */
  listUserSessions = () => api.listUserSessions();
  revokeSession = (id: number) => api.revokeSession(id);
  revokeOtherSessions = () => api.revokeOtherSessions();
  // LIRA-331: the caller's own UI language.
  getMyPreferences = () => api.getMyPreferences();
  setMyLanguage = (payload: SetMyLanguageInput) => api.setMyLanguage(payload);

  // ---------------------------------------------------------------------------
  // Clients
  // ---------------------------------------------------------------------------
  getClients = (search?: string) => api.getClients(search ?? "");
  createClient = (payload: CreateClientPayload) => api.createClient(payload);
  deleteClient = (id: number) => api.deleteClient(id);
  importClientDebts = (clients: api.ImportedClientPayload[]) =>
    api.importClientDebts(clients);

  // ---------------------------------------------------------------------------
  // Inventory / Products
  // ---------------------------------------------------------------------------
  getProducts = (search?: string, filters?: ProductListFilters) =>
    api.getProducts(search ?? "", filters);
  getProductFilterOptions = () => api.getProductFilterOptions();
  getProductSuppliers = () => api.getProductSuppliers();
  /** LIRA-143 Phase 5 — Settings manager: id/name/sort_order/is_active/
   *  product_count rows, distinct from the plain-names `getProductSuppliers`
   *  above. */
  getProductSuppliersFull = () => api.getProductSuppliersFull();
  createProductSupplier = (name: string) => api.createProductSupplier(name);
  updateProductSupplier = (id: number, name: string) =>
    api.updateProductSupplier(id, name);
  deleteProductSupplier = (id: number) => api.deleteProductSupplier(id);
  getProductSupplierImpact = (id: number) => api.getProductSupplierImpact(id);
  mergeProductSupplier = (payload: MergeProductSupplierPayload) =>
    api.mergeProductSupplier(payload);
  createProduct = (payload: CreateProductPayload) => api.createProduct(payload);
  updateProduct = (id: number, payload: Omit<UpdateProductPayload, "id">) =>
    api.updateProduct(id, payload);
  deleteProduct = (id: number) => api.deleteProduct(id);
  batchDeleteProducts = (ids: number[]) => api.batchDeleteProducts(ids);
  /** Inventory grid's multi-select edit (category / min-stock-threshold /
   *  supplier for many products in one call). */
  batchUpdateProducts = (payload: api.BatchUpdateProductsPayload) =>
    api.batchUpdateProducts(payload);
  getLowStockProducts = () => api.getLowStockProducts();
  /** Look up a product by its exact barcode (null when no match) — the
   *  ProductForm barcode generator's uniqueness check. */
  getProductByBarcode = (barcode: string) => api.getProductByBarcode(barcode);
  /** LIRA-225 — single-row product read by id (null when missing), used by
   *  the edit form's Adjust Stock hand-off instead of a filtered list scan. */
  getProductById = (id: number) => api.getProductById(id);
  /** Plain category NAMES, distinct from `getCategoriesFull` below (which
   *  carries id/sort_order/tracks_imei_units). */
  getCategories = () => api.getCategories();
  receiveStock = (payload: ReceiveStockPayload, opts?: WriteOptions) =>
    api.receiveStock(payload, opts);
  adjustStock = (payload: StockAdjustPayload, opts?: WriteOptions) =>
    api.adjustStock(payload, opts);
  getStockAdjustments = (productId?: number) =>
    api.getStockAdjustments(productId);
  /** A product's remaining cost batches, FIFO/oldest-first — "where are my
   *  other units and what did each one cost" (owner report 2026-09-07). */
  getOpenStockBatches = (productId: number) =>
    api.getOpenStockBatches(productId);
  resolveScanCode = (code: string) => api.resolveScanCode(code);
  /** LIRA-296 — warranty lookup for any item. */
  searchWarranties = (input: WarrantySearchInput) =>
    api.searchWarranties(input);
  createWarrantyClaim = (input: CreateWarrantyClaimInput) =>
    api.createWarrantyClaim(input);
  getWarrantyClaims = (input: WarrantyClaimsForInput) =>
    api.getWarrantyClaims(input);
  voidWarrantyClaim = (input: VoidWarrantyClaimInput) =>
    api.voidWarrantyClaim(input);
  listDefectiveItems = (input: ListDefectiveItemsInput = {}) =>
    api.listDefectiveItems(input);
  resolveDefectiveItem = (input: ResolveDefectiveInput) =>
    api.resolveDefectiveItem(input);
  createSupplierReturn = (input: CreateSupplierReturnInput) =>
    api.createSupplierReturn(input);
  closeSupplierReturn = (input: CloseSupplierReturnInput) =>
    api.closeSupplierReturn(input);
  listSupplierReturns = (input: ListSupplierReturnsInput = {}) =>
    api.listSupplierReturns(input);
  getWarrantyReport = (input: WarrantyReportInput) =>
    api.getWarrantyReport(input);

  // ---------------------------------------------------------------------------
  // Categories (LIRA-143 Phase 5 — Settings manager)
  // ---------------------------------------------------------------------------
  getCategoriesFull = () => api.getCategoriesFull();
  createCategory = (name: string) => api.createCategory(name);
  updateCategory = (id: number, data: UpdateCategoryPayload) =>
    api.updateCategory(id, data);
  deleteCategory = (id: number) => api.deleteCategory(id);

  // ---------------------------------------------------------------------------
  // Sales
  // ---------------------------------------------------------------------------
  getDrafts = () => api.getDrafts();
  deleteDraft = (saleId: number) => api.deleteDraft(saleId);
  processSale = (payload: SaleProcessPayload, opts?: WriteOptions) =>
    api.processSale(payload, opts);
  /** LIRA-296 SF-2 — sales between two shop days (IPC or REST). */
  getSalesByDateRange = (range: SalesDateRangeInput) =>
    api.getSalesByDateRange(range);
  getSale = (saleId: number) => api.getSale(saleId);
  getSaleItems = (saleId: number) => api.getSaleItems(saleId);
  /** LIRA-333 — open a WhatsApp link outside LiraTek. NOT async: the web
   *  arm must call window.open inside the click's synchronous stack. */
  openExternalUrl = (input: OpenExternalUrlInput) => api.openExternalUrl(input);
  /** Refund a WHOLE sale (admin only). LIRA-231: refundLegs optional.
   *  2026-09-26: unitExtras optional too (POS "Returned phones").
   *  LIRA-236: exchangeRate optional too. */
  refundSale = (
    saleId: number,
    refundLegs?: SaleRefundPayload["refundLegs"],
    unitExtras?: SaleRefundPayload["unitExtras"],
    exchangeRate?: number,
    keptChange?: SaleRefundPayload["keptChange"],
    addedChange?: SaleRefundPayload["addedChange"],
    opts?: WriteOptions,
    /** LIRA-413 — refund Discount / Extra. */
    adjust?: RefundAdjustInput,
  ) =>
    adjust !== undefined
      ? api.refundSale(
          saleId,
          refundLegs,
          unitExtras,
          exchangeRate,
          keptChange,
          addedChange,
          opts,
          adjust,
        )
      : opts !== undefined
        ? api.refundSale(
            saleId,
            refundLegs,
            unitExtras,
            exchangeRate,
            keptChange,
            addedChange,
            opts,
          )
        : addedChange !== undefined
          ? api.refundSale(
              saleId,
              refundLegs,
              unitExtras,
              exchangeRate,
              keptChange,
              addedChange,
            )
          : keptChange !== undefined
            ? api.refundSale(
                saleId,
                refundLegs,
                unitExtras,
                exchangeRate,
                keptChange,
              )
            : api.refundSale(saleId, refundLegs, unitExtras, exchangeRate);
  /** Refund a specific line item off a sale, by quantity (admin only).
   *  LIRA-231: refundLegs optional. 2026-09-26: unitExtras optional too.
   *  LIRA-236: exchangeRate optional too. */
  refundSaleItem = (
    saleId: number,
    saleItemId: number,
    refundQuantity: number,
    refundLegs?: SaleRefundItemPayload["refundLegs"],
    unitExtras?: SaleRefundItemPayload["unitExtras"],
    exchangeRate?: number,
    keptChange?: SaleRefundItemPayload["keptChange"],
    opts?: WriteOptions,
    /** LIRA-413 — refund Discount / Extra. */
    adjust?: RefundAdjustInput,
  ) =>
    adjust !== undefined
      ? api.refundSaleItem(
          saleId,
          saleItemId,
          refundQuantity,
          refundLegs,
          unitExtras,
          exchangeRate,
          keptChange,
          opts,
          adjust,
        )
      : opts !== undefined
        ? api.refundSaleItem(
            saleId,
            saleItemId,
            refundQuantity,
            refundLegs,
            unitExtras,
            exchangeRate,
            keptChange,
            opts,
          )
        : keptChange !== undefined
          ? api.refundSaleItem(
              saleId,
              saleItemId,
              refundQuantity,
              refundLegs,
              unitExtras,
              exchangeRate,
              keptChange,
            )
          : api.refundSaleItem(
              saleId,
              saleItemId,
              refundQuantity,
              refundLegs,
              unitExtras,
              exchangeRate,
            );
  /** LIRA-147 — admin-only "Undo refund" for a standalone per-item refund. */
  undoItemRefund = (
    refundTransactionId: SaleUndoItemRefundInput["refundTransactionId"],
    opts?: WriteOptions,
  ) => api.undoItemRefund(refundTransactionId, opts);
  /** LIRA-231 — POS refund preview (both refund buttons). */
  getSaleRefundPreview = (
    saleId: number,
    item?: { saleItemId: number; refundQuantity: number },
  ) => api.getSaleRefundPreview(saleId, item);
  /** Edit non-financial metadata (walk-in name/phone, note) on a sale row. */
  updateSaleMetadata = (data: SaleUpdateMetadataPayload) =>
    api.updateSaleMetadata(data);

  // ---------------------------------------------------------------------------
  // Debts
  // ---------------------------------------------------------------------------
  getDebtors = () => api.getDebtors();
  getClientDebtHistory = (clientId: number) =>
    api.getClientDebtHistory(clientId);
  getAllDebtHistory = () => api.getAllDebtHistory();
  getClientDebtTotal = (clientId: number) => api.getClientDebtTotal(clientId);
  addRepayment = (payload: AddRepaymentPayload, opts?: WriteOptions) =>
    api.addRepayment(payload, opts);
  getOpenDebtItems = (clientId: number) => api.getOpenDebtItems(clientId);
  getDebtMonthRows = (clientId: number, month: string) =>
    api.getDebtMonthRows(clientId, month);
  debtWriteOff = (payload: DebtWriteOffPayload, opts?: WriteOptions) =>
    api.debtWriteOff(payload, opts);
  getClientBalance = (clientId: number) => api.getClientBalance(clientId);
  cashOut = (payload: DebtCashOutPayload, opts?: WriteOptions) =>
    api.debtCashOut(payload, opts);
  addAccountEntry = (payload: DebtAccountEntryPayload, opts?: WriteOptions) =>
    api.debtAccountEntry(payload, opts);
  consumeCredit = (payload: DebtUseCreditPayload, opts?: WriteOptions) =>
    api.debtUseCredit(payload, opts);
  updateDebtMetadata = (payload: DebtUpdateMetadataPayload) =>
    api.debtUpdateMetadata(payload);

  // ---------------------------------------------------------------------------
  // Exchange
  // ---------------------------------------------------------------------------
  getExchangeRates = () => api.getExchangeRates();
  getCurrenciesList = () => api.getCurrenciesList();
  getExchangeHistory = (limit?: number, opts?: { all?: boolean }) =>
    api.getExchangeHistory(limit, opts);
  addExchangeTransaction = (
    payload: ExchangeSubmitPayload,
    opts?: WriteOptions,
  ) => api.addExchangeTransaction(payload, opts);
  updateExchangeMetadata = (payload: UpdateExchangeMetadataPayload) =>
    api.updateExchangeMetadata(payload);

  // ---------------------------------------------------------------------------
  // Expenses
  // ---------------------------------------------------------------------------
  getTodayExpenses = () => api.getTodayExpenses();
  getExpenseHistory = () => api.getExpenseHistory();
  addExpense = (payload: CreateExpenseRequest, opts?: WriteOptions) =>
    api.addExpense(payload, opts);
  deleteExpense = (id: number) => api.deleteExpense(id);
  /** LIRA-262 — the shop used one of its own items (expense at cost, no
   *  cash moves). */
  addStockExpense = (payload: CreateStockExpenseInput, opts?: WriteOptions) =>
    api.addStockExpense(payload, opts);
  /** Edit non-financial metadata (description/category/note) on an expense
   *  row (the History modal's inline edit). */
  updateExpenseMetadata = (data: ExpenseUpdateMetadataPayload) =>
    api.updateExpenseMetadata(data);

  // ---------------------------------------------------------------------------
  // Dashboard
  // ---------------------------------------------------------------------------
  getDashboardStats = () => api.getDashboardStats();
  getProfitSalesChart = (type: "Sales" | "Profit", clientDay?: string) =>
    clientDay === undefined
      ? api.getProfitSalesChart(type)
      : api.getProfitSalesChart(type, clientDay);
  getTodaysSales = (date?: string) => api.getTodaysSales(date);
  getDrawerBalances = () => api.getDrawerBalances();
  getDebtSummary = () => api.getDebtSummary();
  getInventoryStockStats = () => api.getInventoryStockStats();
  /** DC-11 — "Net Profit — last 30 days" tile. */
  getNetProfitLast30Days = (clientDay?: string) =>
    clientDay === undefined
      ? api.getNetProfitLast30Days()
      : api.getNetProfitLast30Days(clientDay);
  getDrawerNames = () => api.getDrawerNames();

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------
  getAllSettings = () => api.getAllSettings();
  getSetting = (key: string) => api.getSetting(key);
  updateSetting = (key: string, value: string) => api.updateSetting(key, value);

  // ---------------------------------------------------------------------------
  // Recharge
  // ---------------------------------------------------------------------------
  getRechargeStock = () => api.getRechargeStock();
  getRechargeHistory = (provider: "MTC" | "Alfa", opts?: { all?: boolean }) =>
    api.getRechargeHistory(provider, opts);
  getRechargeTodayStats = (provider: "MTC" | "Alfa") =>
    api.getRechargeTodayStats(provider);
  getRechargeDrawerBalances = () => api.getRechargeDrawerBalances();
  processRecharge = (payload: CreateRechargePayload, opts?: WriteOptions) =>
    api.processRecharge(payload, opts);
  updateRechargeMetadata = (payload: UpdateRechargeMetadataPayload) =>
    api.updateRechargeMetadata(payload);
  topUpApp = (payload: TopUpAppPayload, opts?: WriteOptions) =>
    api.topUpApp(payload, opts);
  topUpFromSupplier = (
    payload: TopUpFromSupplierPayload,
    opts?: WriteOptions,
  ) => api.topUpFromSupplier(payload, opts);
  /** OMT open-credit account (LIRA-192) — mirror of topUpFromSupplier. */
  cashoutToSupplier = (payload: RechargeCashoutPayload, opts?: WriteOptions) =>
    api.cashoutToSupplier(payload, opts);
  topUpFromPartner = (payload: TopUpFromPartnerPayload, opts?: WriteOptions) =>
    api.topUpFromPartner(payload, opts);
  /** Payload type is `TopUpFromClientInput`, derived from
   *  `topUpFromClientSchema` (rule 21) — never hand-copied. */
  topUpFromClient = (payload: TopUpFromClientInput, opts?: WriteOptions) =>
    api.topUpFromClient(payload, opts);

  // ---------------------------------------------------------------------------
  // Services (OMT / Whish / BOB)
  // ---------------------------------------------------------------------------
  getOMTHistory = (provider?: string, opts?: { all?: boolean }) =>
    api.getOMTHistory(provider, opts);
  getOMTAnalytics = (providers?: string[]) => api.getOMTAnalytics(providers);
  addOMTTransaction = (
    payload: CreateFinancialServicePayload,
    opts?: WriteOptions,
  ) => api.addOMTTransaction(payload, opts);
  /** LIRA-326 — Mobile Recharge basket across providers, paid once. */
  rechargeBasketCheckout = (
    payload: RechargeBasketCheckoutPayload,
    opts?: WriteOptions,
  ) => api.rechargeBasketCheckout(payload, opts);
  /** LIRA-327 — basket-wide For Partner submit (all-or-nothing). */
  rechargePartnerOrder = (
    payload: RechargePartnerOrderPayload,
    opts?: WriteOptions,
  ) => api.rechargePartnerOrder(payload, opts);
  /** A single financial_services record by id — the Debts page's
   *  service-backed debt-detail "eye" button. */
  getFinancialServiceById = (id: number) => api.getFinancialServiceById(id);
  /** All payment rows for a unified transaction — the same debt-detail
   *  "eye" button drills into this alongside `getFinancialServiceById`. */
  getPaymentsByTransaction = (transactionId: number) =>
    api.getPaymentsByTransaction(transactionId);
  /** Edit non-financial metadata on a financial_services row (OMT/Whish/
   *  iPick/Katsh/Binance history modals' inline edit — one shared channel). */
  updateFinancialMetadata = (data: FinancialUpdateMetadataPayload) =>
    api.updateFinancialMetadata(data);
  /** LIRA-090 §5.2: charge a telecom catalog item to the shop's own carrier line.
   *  Admin or staff only. */
  selfChargeTelecomItem = (
    data: SelfChargeTelecomItemPayload,
    opts?: WriteOptions,
  ) => api.selfChargeTelecomItem(data, opts);

  // ---------------------------------------------------------------------------
  // Maintenance
  // ---------------------------------------------------------------------------
  getMaintenanceJobs = (statusFilter?: string) =>
    api.getMaintenanceJobs(statusFilter);
  saveMaintenanceJob = (
    payload: SaveMaintenanceJobPayload,
    opts?: WriteOptions,
  ) => api.saveMaintenanceJob(payload, opts);
  deleteMaintenanceJob = (id: number) => api.deleteMaintenanceJob(id);
  getMaintenanceStatusHistory = (jobId: number) =>
    api.getMaintenanceStatusHistory(jobId);
  updateMaintenanceMetadata = (data: MaintenanceUpdateMetadataInput) =>
    api.updateMaintenanceMetadata(data);

  // ---------------------------------------------------------------------------
  // Currencies (CRUD)
  // ---------------------------------------------------------------------------
  getCurrencies = () => api.getCurrencies();
  createCurrency = (
    code: string,
    name: string,
    symbol?: string,
    decimalPlaces?: number,
  ) => api.createCurrency(code, name, symbol, decimalPlaces);
  updateCurrency = (id: number, data: UpdateCurrencyPayload) =>
    api.updateCurrency(id, data);
  deleteCurrency = (id: number) => api.deleteCurrency(id);

  // ---------------------------------------------------------------------------
  // Closing
  // ---------------------------------------------------------------------------
  getSystemExpectedBalancesDynamic = () =>
    api.getSystemExpectedBalancesDynamic();
  hasOpeningBalanceToday = (day?: string) => api.hasOpeningBalanceToday(day);
  getDailyStatsSnapshot = (input?: DailyStatsSnapshotQuery) =>
    api.getDailyStatsSnapshot(input);
  recalculateDrawerBalances = () => api.recalculateDrawerBalances();
  updateDailyClosing = (id: number, data: UpdateDailyClosingInput) =>
    api.updateDailyClosing(id, data);
  completeSetup = (data: CompleteSetupInput) => api.completeSetup(data);
  // LIRA-306 — offline desktop fallback (desktop-only, E1).
  getOfflineStatus = () => api.getOfflineStatus();
  pairThisPc = (data: DesktopPairInput) => api.pairThisPc(data);
  unpairThisPc = (data: DesktopUnpairInput) => api.unpairThisPc(data);
  goOffline = () => api.goOffline();
  backToWeb = () => api.backToWeb();
  sendOfflineNow = () => api.sendOfflineNow();
  openWebApp = () => api.openWebApp();
  installOfflineUpdate = () => api.installOfflineUpdate();
  dismissOfflineRestoreNotice = () => api.dismissOfflineRestoreNotice();
  // LIRA-306 — offline work review + paired PCs (web-only, E1).
  getOfflineReviewItems = (query?: ReviewListQuery) =>
    api.getOfflineReviewItems(query);
  getOfflineHistory = (query?: OfflineHistoryQuery) =>
    api.getOfflineHistory(query);
  applyOfflineReviewItem = (id: number, data?: ReviewApplyInput) =>
    api.applyOfflineReviewItem(id, data);
  dismissOfflineReviewItem = (id: number, data?: ReviewDismissInput) =>
    api.dismissOfflineReviewItem(id, data);
  markOfflineReviewItemReviewed = (id: number) =>
    api.markOfflineReviewItemReviewed(id);
  bookOfflineReviewItemAnyway = (id: number) =>
    api.bookOfflineReviewItemAnyway(id);
  getPairedPcs = () => api.getPairedPcs();
  revokePairedPc = (id: number) => api.revokePairedPc(id);
  getOfflineReviewPreview = (id: number) => api.getOfflineReviewPreview(id);
  renumberPairedPc = (id: number) => api.renumberPairedPc(id);
  // LIRA-411 Settings › Support access — web-only.
  getSupportAccess = () => api.getSupportAccess();
  switchOffSupportAccess = () => api.switchOffSupportAccess();
  // LIRA-415 US6 Settings › ChatGPT — web-only (the desktop branch lives in
  // backendApi's ipcOrHttp: empty list / refusal).
  getChatGptConnections = () => api.getChatGptConnections();
  disconnectChatGptConnection = (
    id: ChatGptConnectionIdParams["id"],
    opts?: WriteOptions,
  ) => api.disconnectChatGptConnection(id, opts);
  getChatGptCalls = (limit?: ChatGptCallsQueryPayload["limit"]) =>
    api.getChatGptCalls(limit);
  // Web "Download backup" (Settings › Backup) — web-only.
  downloadShopBackup = (query: ShopBackupPayload) =>
    api.downloadShopBackup(query);
  // LIRA-377 web shop restore (Settings › Backup › Restore) — web-only.
  getRestorePoints = () => api.getRestorePoints();
  prepareRestore = (payload: PrepareRestorePayload) =>
    api.prepareRestore(payload);
  uploadRestoreFile = (file: Blob, clientTzOffsetMin: number) =>
    api.uploadRestoreFile(file, clientTzOffsetMin);
  confirmRestore = (payload: ConfirmRestorePayload) =>
    api.confirmRestore(payload);
  cancelRestore = (payload: CancelRestorePayload) => api.cancelRestore(payload);
  createCheckpoint = (data: CreateCheckpointPayload, opts?: WriteOptions) =>
    api.createCheckpoint(data, opts);
  getCheckpointTimeline = (filters?: CheckpointFilters) =>
    api.getCheckpointTimeline(filters);
  // LIRA-335 — checkpoint differences.
  getOpenDifferencesAfter = (input: OpenDifferencesAfterInput) =>
    api.getOpenDifferencesAfter(input);
  closeCheckpointDifference = (
    input: CloseCheckpointDifferenceInput,
    opts?: WriteOptions,
  ) => api.closeCheckpointDifference(input, opts);
  reopenCheckpointDifference = (input: ReopenCheckpointDifferenceInput) =>
    api.reopenCheckpointDifference(input);
  getCarrierLineAdjustments = (filters?: CarrierLineAdjustmentFilters) =>
    api.getCarrierLineAdjustments(filters);
  getInitialCheckpointDate = () => api.getInitialCheckpointDate();
  getLastCheckpointPerDrawer = () => api.getLastCheckpointPerDrawer();
  getTransactionsSinceLastCount = (drawers: string[]) =>
    api.getTransactionsSinceLastCount(drawers);
  hasInitialBalancesSet = () => api.hasInitialBalancesSet();
  hasStartingCheckpoint = () => api.hasStartingCheckpoint();

  // ---------------------------------------------------------------------------
  // Suppliers
  // ---------------------------------------------------------------------------
  getSuppliers = (search?: string, includeInactive?: boolean) =>
    api.getSuppliers(search, includeInactive);
  getSupplierBalances = (includeInactive?: boolean) =>
    api.getSupplierBalances(includeInactive);
  getSupplierLedger = (supplierId: number, limit?: number) =>
    api.getSupplierLedger(supplierId, limit);
  /** OMT open-credit account (LIRA-188) — account parent + children rollup. */
  getSupplierAccountBalances = () => api.getSupplierAccountBalances();
  getSupplierAccountLedger = (
    accountSupplierId: number,
    limit?: number,
    range?: SupplierDayRangeInput,
  ) => api.getSupplierAccountLedger(accountSupplierId, limit, range);
  getSupplierAccountUnsettled = (accountSupplierId: number) =>
    api.getSupplierAccountUnsettled(accountSupplierId);
  getSupplierAccountOwedShares = (accountSupplierId: number) =>
    api.getSupplierAccountOwedShares(accountSupplierId);
  /** LIRA-343 — every account row whose shop day is in `month` (calendar). */
  getSupplierAccountMonthRows = (
    accountSupplierId: number,
    month: AccountMonthInput["month"],
  ) => api.getSupplierAccountMonthRows(accountSupplierId, month);
  /** LIRA-343 — what is behind one shop day (rows, payers, R7 tag). */
  getSupplierAccountDayDetail = (
    accountSupplierId: number,
    day: AccountDayInput["day"],
  ) => api.getSupplierAccountDayDetail(accountSupplierId, day);
  /** LIRA-255 — gross owed minus unsettled commission, in OMT's own sign. */
  getSupplierAccountExpectedStatement = (
    accountSupplierId: number,
    coveredTypes?: OmtCoveredTypesInput,
    upToDay?: AccountExpectedStatementParamsInput["up_to_day"],
  ) =>
    api.getSupplierAccountExpectedStatement(
      accountSupplierId,
      coveredTypes,
      upToDay,
    );
  updateSupplierAccountLink = (data: SupplierAccountLinkInput) =>
    api.updateSupplierAccountLink(data);
  setSupplierArchived = (data: SupplierArchiveInput) =>
    api.setSupplierArchived(data);
  getKpiSnapshots = (): Promise<KpiProgressResponse> => api.getKpiSnapshots();
  createSupplier = (data: SupplierCreatePayload) => api.createSupplier(data);
  addSupplierLedgerEntry = (
    supplierId: number,
    data: Omit<SupplierLedgerEntryPayload, "supplier_id">,
    opts?: WriteOptions,
  ) => api.addSupplierLedgerEntry(supplierId, data, opts);
  getUnsettledTransactions = (provider: string) =>
    api.getUnsettledTransactions(provider);
  // Payload derived from the core supplierSettleSchema (rule 21).
  settleTransactions = (data: SupplierSettleInput, opts?: WriteOptions) =>
    api.settleTransactions(data, opts);
  recordSupplierCashflow = (
    data: SupplierCashflowPayload,
    opts?: WriteOptions,
  ) => api.recordSupplierCashflow(data, opts);
  /** OMT open-credit account settlement (LIRA-189) — mirror of
   *  settleTransactions above, but scoped to the whole account and taking
   *  the account parent's id separately (matching getSupplierAccountLedger's
   *  two-arg shape) since backendApi.ts needs it to build the REST URL. */
  settleSupplierAccount = (
    accountSupplierId: number,
    data: Omit<SupplierSettleAccountPayload, "account_supplier_id">,
    opts?: WriteOptions,
  ) => api.settleSupplierAccount(accountSupplierId, data, opts);
  /** LIRA-344 — Remove credit on the OMT account (admin). */
  removeSupplierAccountCredit = (
    accountSupplierId: number,
    data: Omit<RemoveAccountCreditPayload, "account_supplier_id">,
    opts?: WriteOptions,
  ) => api.removeSupplierAccountCredit(accountSupplierId, data, opts);
  // supplierWriteOff REMOVED (supplier stock-intake, D8) — the standalone
  // write-off is gone; the bundled pay-form discount in
  // recordSupplierCashflow above is the only surviving forgive-debt path.
  getAllSupplierTransactions = (
    provider: string,
    limit?: number,
    range?: SupplierDayRangeInput,
  ) => api.getAllSupplierTransactions(provider, limit, range);
  /** LIRA-343 T033a — an account parent's Transactions window (every member). */
  getSupplierAccountTransactions = (
    accountSupplierId: number,
    limit?: number,
    range?: SupplierDayRangeInput,
  ) => api.getSupplierAccountTransactions(accountSupplierId, limit, range);
  getUnsettledSummary = () => api.getUnsettledSummary();
  getSupplierProductBalances = () => api.getSupplierProductBalances();
  getSupplierProductStockValue = () => api.getSupplierProductStockValue();
  getSupplierProductItems = (supplierId: number) =>
    api.getSupplierProductItems(supplierId);
  getSupplierPurchases = (supplierId: number) =>
    api.getSupplierPurchases(supplierId);
  createSupplierPurchase = (
    data: SupplierPurchaseCreatePayload,
    opts?: WriteOptions,
  ) => api.createSupplierPurchase(data, opts);
  // LIRA-087 (migration v189)
  recordSupplierDebt = (data: SupplierRecordDebtPayload, opts?: WriteOptions) =>
    api.recordSupplierDebt(data, opts);
  getOpenRecordedSupplierDebts = (supplierId: number) =>
    api.getOpenRecordedSupplierDebts(supplierId);

  // ---------------------------------------------------------------------------
  // Rates
  // ---------------------------------------------------------------------------
  getRates = () => api.getRates();
  setRate = (data: SetRatePayload) => api.setRate(data);
  deleteRate = (to_code: string) => api.deleteRate(to_code);

  // ---------------------------------------------------------------------------
  // Users
  // ---------------------------------------------------------------------------
  getNonAdminUsers = () => api.getNonAdminUsers();
  getUsers = () => api.getUsers();
  createUser = (data: CreateUserInput) => api.createUser(data);
  setUserActive = (userId: number, is_active: boolean) =>
    api.setUserActive(userId, is_active);
  setUserRole = (userId: number, role: string) => api.setUserRole(userId, role);
  setUserPassword = (userId: number, password: string) =>
    api.setUserPassword(userId, password);

  // ---------------------------------------------------------------------------
  // Activity
  // ---------------------------------------------------------------------------
  getRecentActivity = (limit?: number) => api.getRecentActivity(limit);

  // ---------------------------------------------------------------------------
  // Transactions (unified)
  // ---------------------------------------------------------------------------
  getRecentTransactions = (
    limit?: number,
    filters?: api.TransactionFiltersParam,
  ) => api.getRecentTransactions(limit, filters);
  /** LIRA-389 — the Summary view (rule 21: payload from the core schema). */
  getTransactionSummary = (payload: TransactionSummaryInput) =>
    api.getTransactionSummary(payload);
  getTransactionById = (id: number) => api.getTransactionById(id);
  /** RCP-3 service-receipt reprint (rule 19 fix). */
  getCustomerFacingLegs = (transactionId: number) =>
    api.getCustomerFacingLegs(transactionId);
  /** D1 — currency in/out by business date (the Audit page's Cash Report). */
  getCashFlowByDate = (from: string, to: string) =>
    api.getCashFlowByDate(from, to);
  getTransactionBySource = (sourceTable: string, sourceId: number) =>
    api.getTransactionBySource(sourceTable, sourceId);
  getClientTransactions = (clientId: number, limit?: number) =>
    api.getClientTransactions(clientId, limit);
  voidTransaction = (id: number, opts?: WriteOptions) =>
    api.voidTransaction(id, opts);
  /** LIRA-236 — the Transactions-page refund modal's `bookedRate`/
   *  `bookedRateSource` default. */
  getRefundBookedRate = (id: number) => api.getRefundBookedRate(id);
  // Forwards EVERY argument the ApiAdapter declares. It used to stop at
  // `unitExtras`, silently dropping LIRA-236's `exchangeRate` for any caller
  // going through `useApi()` (a shorter parameter list still satisfies the
  // interface, so TypeScript never flagged it).
  refundTransaction = (
    id: number,
    refundLegs?: api.RefundLegOverride[],
    unitExtras?: api.RefundUnitExtraOverride[],
    exchangeRate?: number,
    keptChange?: Parameters<typeof api.refundTransaction>[4],
    addedChange?: Parameters<typeof api.refundTransaction>[5],
    opts?: WriteOptions,
    /** LIRA-413 — refund Discount / Extra. */
    adjust?: RefundAdjustInput,
  ) =>
    adjust !== undefined
      ? api.refundTransaction(
          id,
          refundLegs,
          unitExtras,
          exchangeRate,
          keptChange,
          addedChange,
          opts,
          adjust,
        )
      : opts !== undefined
        ? api.refundTransaction(
            id,
            refundLegs,
            unitExtras,
            exchangeRate,
            keptChange,
            addedChange,
            opts,
          )
        : addedChange !== undefined
          ? api.refundTransaction(
              id,
              refundLegs,
              unitExtras,
              exchangeRate,
              keptChange,
              addedChange,
            )
          : api.refundTransaction(
              id,
              refundLegs,
              unitExtras,
              exchangeRate,
              keptChange,
            );
  voidCheckoutGroup = (groupId: string, opts?: WriteOptions) =>
    api.voidCheckoutGroup(groupId, opts);
  /** LIRA-201c (OWNER_NOTES_REMAINING_BUILD.md #11-C) — whole-basket
   *  void/refund, replacing the "Basket item — see admin to reverse" dead
   *  end. Mirrors voidCheckoutGroup immediately above (rule 14). */
  voidSessionBasket = (sessionId: number, opts?: WriteOptions) =>
    api.voidSessionBasket(sessionId, opts);
  refundSessionBasket = (sessionId: number, opts?: WriteOptions) =>
    api.refundSessionBasket(sessionId, opts);
  /** LIRA-232 phase 2 — item-level sibling of refundSessionBasket above. */
  refundSessionBasketItem = (
    payload: SessionItemRefundPayload,
    opts?: WriteOptions,
  ) => api.refundSessionBasketItem(payload, opts);
  getSessionItemRefundPreview = (payload: SessionItemRefundPreviewPayload) =>
    api.getSessionItemRefundPreview(payload);
  getTransactionDailySummary = (date: string) =>
    api.getTransactionDailySummary(date);
  getDebtAging = (clientId: number) => api.getDebtAging(clientId);
  getOverdueDebts = () => api.getOverdueDebts();
  getRevenueByType = (from: string, to: string) =>
    api.getRevenueByType(from, to);
  getRevenueByUser = (from: string, to: string) =>
    api.getRevenueByUser(from, to);

  // ---------------------------------------------------------------------------
  // Reporting (aggregated analytics)
  // ---------------------------------------------------------------------------
  getDailySummaries = (from: string, to: string) =>
    api.getDailySummaries(from, to);
  getClientHistory = (clientId: number, limit?: number) =>
    api.getClientHistory(clientId, limit);
  getRevenueByModule = (from: string, to: string) =>
    api.getRevenueByModule(from, to);
  getReportOverdueDebts = () => api.getReportOverdueDebts();

  // ---------------------------------------------------------------------------
  // Profits (admin analytics)
  // ---------------------------------------------------------------------------
  getProfitSummary = (from: string, to: string) =>
    api.getProfitSummary(from, to);
  getProfitByModule = (from: string, to: string) =>
    api.getProfitByModule(from, to);
  getProfitByDate = (from: string, to: string) => api.getProfitByDate(from, to);
  getProfitByPaymentMethod = (from: string, to: string) =>
    api.getProfitByPaymentMethod(from, to);
  getProfitByUser = (from: string, to: string) => api.getProfitByUser(from, to);
  getProfitsPasswordStatus = () => api.getProfitsPasswordStatus();
  setProfitsPassword = (password: string) => api.setProfitsPassword(password);
  unlockProfits = (password: string) => api.unlockProfits(password);
  lockProfits = () => api.lockProfits();
  getProfitByClient = (from: string, to: string, limit?: number) =>
    api.getProfitByClient(from, to, limit);
  // PROF-DD (2026-09-24, OWNER_NOTES_REMAINING_BUILD.md #14 slice 2) — the
  // By Module drill-down's "Show transactions" list.
  getProfitModuleDetail = (moduleKey: string, from: string, to: string) =>
    api.getProfitModuleDetail(moduleKey, from, to);
  getPendingProfit = (from: string, to: string) =>
    api.getPendingProfit(from, to);
  getProfitsCommissions = (from: string, to: string) =>
    api.getProfitsCommissions(from, to);

  // ---------------------------------------------------------------------------
  // Reports / Backup
  // ---------------------------------------------------------------------------
  generatePDF = (html: string, filename?: string) =>
    api.generatePDF(html, filename);
  backupDatabase = () => api.backupDatabase();
  listBackups = () => api.listBackups();
  verifyBackup = (path: string) => api.verifyBackup(path);
  restoreDatabase = (path: string) => api.restoreDatabase(path);

  // ---------------------------------------------------------------------------
  // Database Reset (LIRA-165)
  // ---------------------------------------------------------------------------
  getDatabaseResetPreview = () => api.getDatabaseResetPreview();
  resetDatabase = (input: DatabaseResetPayload) => api.resetDatabase(input);

  // ---------------------------------------------------------------------------
  // Modules
  // ---------------------------------------------------------------------------
  getModules = () => api.getModules();
  getEnabledModules = () => api.getEnabledModules();
  getToggleableModules = () => api.getToggleableModules();
  setModuleEnabled = (key: string, enabled: boolean) =>
    api.setModuleEnabled(key, enabled);
  reorderModules = (orderedKeys: string[]) => api.reorderModules(orderedKeys);

  // ---------------------------------------------------------------------------
  // Payment Methods
  // ---------------------------------------------------------------------------
  getPaymentMethods = () => api.getPaymentMethods();
  getActivePaymentMethods = () => api.getActivePaymentMethods();
  createPaymentMethod = (data: CreatePaymentMethodPayload) =>
    api.createPaymentMethod(data);
  updatePaymentMethod = (id: number, data: UpdatePaymentMethodPayload) =>
    api.updatePaymentMethod(id, data);
  deletePaymentMethod = (id: number) => api.deletePaymentMethod(id);
  reorderPaymentMethods = (ids: number[]) => api.reorderPaymentMethods(ids);

  // ---------------------------------------------------------------------------
  // Service Providers (FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phases 4a + 5)
  // ---------------------------------------------------------------------------
  getActiveServiceProviders = () => api.getActiveServiceProviders();
  getServiceProviders = () => api.getServiceProviders();
  createServiceProvider = (data: CreateServiceProviderPayload) =>
    api.createServiceProvider(data);
  updateServiceProvider = (id: number, data: UpdateServiceProviderPayload) =>
    api.updateServiceProvider(id, data);
  deleteServiceProvider = (id: number) => api.deleteServiceProvider(id);

  // ---------------------------------------------------------------------------
  // Resale lines (LIRA-309 — phone lines the shop holds for sale)
  // ---------------------------------------------------------------------------
  getResaleLines = (query?: ListResaleLinesQueryInput) =>
    api.getResaleLines(query);
  saveResaleLine = (data: SaveResaleLineInput) => api.saveResaleLine(data);
  writeOffResaleLine = (data: WriteOffResaleLineInput, opts?: WriteOptions) =>
    api.writeOffResaleLine(data, opts);
  rechargeResaleLine = (data: RechargeResaleLineInput, opts?: WriteOptions) =>
    api.rechargeResaleLine(data, opts);
  giveBackResaleLineCredit = (
    data: GiveBackResaleLineInput,
    opts?: WriteOptions,
  ) => api.giveBackResaleLineCredit(data, opts);

  // ---------------------------------------------------------------------------
  // Wrong-number cards (LIRA-312)
  // ---------------------------------------------------------------------------
  getWrongNumbers = (query?: ListWrongNumbersQueryInput) =>
    api.getWrongNumbers(query);
  getWrongNumberSaleCard = (saleTransactionId: number) =>
    api.getWrongNumberSaleCard(saleTransactionId);
  recordWrongNumber = (data: RecordWrongNumberInput, opts?: WriteOptions) =>
    api.recordWrongNumber(data, opts);
  recordWrongNumberCredits = (
    data: WrongNumberCreditsInput,
    opts?: WriteOptions,
  ) => api.recordWrongNumberCredits(data, opts);

  // ---------------------------------------------------------------------------
  // Carrier Lines (LIRA W6.a — shop SIM-line tracking)
  // ---------------------------------------------------------------------------
  getActiveCarrierLines = (carrier: "alfa" | "mtc") =>
    api.getActiveCarrierLines(carrier);
  getAllActiveCarrierLines = () => api.getAllActiveCarrierLines();
  getAdminCarrierLines = () => api.getAdminCarrierLines();
  createCarrierLine = (data: CarrierLineCreatePayload, opts?: WriteOptions) =>
    api.createCarrierLine(data, opts);
  updateCarrierLine = (
    id: number,
    data: Omit<CarrierLineUpdatePayload, "id">,
  ) => api.updateCarrierLine(id, data);
  updateCarrierLineBalance = (
    id: number,
    data: Omit<CarrierLineUpdateBalancePayload, "id">,
  ) => api.updateCarrierLineBalance(id, data);
  archiveCarrierLine = (id: number) => api.archiveCarrierLine(id);
  toggleCarrierLineActive = (id: number) => api.toggleCarrierLineActive(id);
  /** LIRA-090: get the current primary line for a carrier. */
  getPrimaryCarrierLine = (carrier: "alfa" | "mtc") =>
    api.getPrimaryCarrierLine(carrier);
  /** LIRA-090: designate a line as the primary for its carrier (admin only). */
  setPrimaryCarrierLine = (id: number) => api.setPrimaryCarrierLine(id);
  /** LIRA-145: book a line's consumed credits as a `Line_Usage` expense. */
  recordCarrierLineUsage = (
    data: RecordCarrierLineUsagePayload,
    opts?: WriteOptions,
  ) => api.recordCarrierLineUsage(data, opts);
  /** v184 (#28, LIRA-218): the "days still to send" list. */
  getPendingCarrierLineOwedDeliveries = () =>
    api.getPendingCarrierLineOwedDeliveries();
  /** v184 (#28): mark a pending delivery as physically sent. */
  markCarrierLineOwedDeliverySent = (deliveryId: number) =>
    api.markCarrierLineOwedDeliverySent(deliveryId);

  // ---------------------------------------------------------------------------
  // Mobile Service Items — admin (LIRA W6.b) + LIRA-090
  // ---------------------------------------------------------------------------
  getActiveMobileServiceItems = () => api.getActiveMobileServiceItems();
  getAdminMobileServiceItems = () => api.getAdminMobileServiceItems();
  /** Catalog row count — used to decide whether to re-seed an empty catalog. */
  countMobileServiceItems = () => api.countMobileServiceItems();
  /** Bulk-insert the fresh-install catalog (no-ops server-side if non-empty). */
  seedMobileServiceItems = (items: MobileServiceItemCreatePayload[]) =>
    api.seedMobileServiceItems(items);
  createMobileServiceItem = (data: MobileServiceItemCreatePayload) =>
    api.createMobileServiceItem(data);
  updateMobileServiceItem = (
    id: number,
    data: Omit<MobileServiceItemUpdatePayload, "id">,
  ) => api.updateMobileServiceItem(id, data);
  toggleActiveMobileServiceItem = (id: number) =>
    api.toggleActiveMobileServiceItem(id);
  deleteMobileServiceItem = (id: number) => api.deleteMobileServiceItem(id);

  // ---------------------------------------------------------------------------
  // Currency–Module & Currency–Drawer mapping
  // ---------------------------------------------------------------------------
  getModulesForCurrency = (code: string) => api.getModulesForCurrency(code);
  getCurrenciesByModule = (moduleKey: string) =>
    api.getCurrenciesByModule(moduleKey);
  getFullCurrenciesByDrawer = (drawerName: string) =>
    api.getFullCurrenciesByDrawer(drawerName);
  setModulesForCurrency = (code: string, modules: string[]) =>
    api.setModulesForCurrency(code, modules);
  getAllDrawerCurrencies = () => api.getAllDrawerCurrencies();
  getCountableDrawerCurrencies = () => api.getCountableDrawerCurrencies();
  getCurrenciesForDrawer = (drawerName: string) =>
    api.getCurrenciesForDrawer(drawerName);
  getDrawersForCurrency = (code: string) => api.getDrawersForCurrency(code);
  setDrawerCurrencies = (drawerName: string, currencies: string[]) =>
    api.setDrawerCurrencies(drawerName, currencies);
  getConfiguredDrawerNames = () => api.getConfiguredDrawerNames();

  // ---------------------------------------------------------------------------
  // Customer Sessions
  // ---------------------------------------------------------------------------
  startSession = (data: StartSessionInput, opts?: WriteOptions) =>
    api.startSession(data, opts);
  getActiveSession = () => api.getActiveSession();
  getSessionDetails = (sessionId: number) => api.getSessionDetails(sessionId);
  updateSession = (sessionId: number, data: UpdateSessionInput) =>
    api.updateSession(sessionId, data);
  closeSession = (sessionId: number, opts?: WriteOptions) =>
    api.closeSession(sessionId, opts);
  listSessions = (limit?: number, offset?: number) =>
    api.listSessions(limit, offset);
  linkTransactionToSession = (
    data: LinkSessionTransactionInput,
    opts?: WriteOptions,
  ) => api.linkTransactionToSession(data, opts);

  // Nested namespace mirroring window.api.session — so the session page /
  // context call the SAME method names on desktop (IPC) and web (REST).
  session = {
    getActiveSessions: () => api.getActiveSessions(),
    getTodaySessions: () => api.getTodaySessions(),
    getTodayAllSessions: () => api.getTodayAllSessions(),
    getByDateRange: (from: string, to: string) =>
      api.getSessionsByDateRange(from, to),
    getByCustomer: (data: { customerName: string; customerPhone?: string }) =>
      api.getSessionsByCustomer(data),
    delete: (sessionId: number) => api.deleteSession(sessionId),
    getTransactions: (sessionId: number) => api.getSessionDetails(sessionId),
    cartGet: (sessionId: number) => api.sessionCartGet(sessionId),
    cartAdd: (
      sessionId: number,
      item: SessionCartAddInput,
      opts?: WriteOptions,
    ) => api.sessionCartAdd(sessionId, item, opts),
    cartRemove: (sessionId: number, itemId: string) =>
      api.sessionCartRemove(sessionId, itemId),
    cartClear: (sessionId: number) => api.sessionCartClear(sessionId),
    checkout: (data: SessionCheckoutPayload, opts?: WriteOptions) =>
      api.processSessionCheckout(data, opts),
  };

  // Nested namespace mirroring window.api.holdMoney (dual-mode IPC/REST).
  holdMoney = {
    list: (filter?: { status?: "held" | "collected" }) =>
      api.holdMoneyList(filter),
    active: () => api.holdMoneyActive(),
    create: (data: HoldMoneyCreateInput, opts?: WriteOptions) =>
      api.holdMoneyCreate(data, opts),
    pickups: (holdMoneyId: number) => api.holdMoneyPickups(holdMoneyId),
    collect: (data: HoldMoneyCollectPayload, opts?: WriteOptions) =>
      api.holdMoneyCollect(data, opts),
    voidPickup: (pickupId: number, opts?: WriteOptions) =>
      api.holdMoneyVoidPickup(pickupId, opts),
  };

  // Nested namespace mirroring window.api.servicePresets (dual-mode IPC/REST).
  servicePresets = {
    list: (filter?: { category?: string; includeInactive?: boolean }) =>
      api.servicePresetsList(filter),
    create: (data: ServicePresetCreatePayload) =>
      api.servicePresetsCreate(data),
    update: (id: number, data: ServicePresetUpdatePayload) =>
      api.servicePresetsUpdate(id, data),
    delete: (id: number) => api.servicePresetsDelete(id),
  };

  // Nested namespace mirroring window.api.audit (dual-mode, read-only).
  audit = {
    getRecent: (limit?: number) => api.auditGetRecent(limit),
    search: (filters: Parameters<typeof api.auditSearch>[0]) =>
      api.auditSearch(filters),
    getByEntity: (entityType: string, entityId: string) =>
      api.auditGetByEntity(entityType, entityId),
  };

  // Nested namespace mirroring window.api.partners (dual-mode IPC/REST).
  // Reads return raw values (array / statement object) to match the IPC
  // handlers; writes return the { success, data? } envelope.
  partners = {
    getAll: (includeInactive?: boolean) =>
      api.partnersGetAll(includeInactive ?? false),
    getById: (id: number) => api.partnersGetById(id),
    getAllBalances: (includeInactive?: boolean) =>
      api.partnersGetAllBalances(includeInactive ?? false),
    getBalance: (partnerId: number) => api.partnersGetBalance(partnerId),
    getLedger: (partnerId: number, filters?: LedgerFilters) =>
      api.partnersGetLedger(partnerId, filters),
    create: (data: PartnerCreatePayload) => api.partnersCreate(data),
    update: (id: number, data: PartnerUpdatePayload) =>
      api.partnersUpdate(id, data),
    deactivate: (id: number) => api.partnersDeactivate(id),
    activate: (id: number) => api.partnersActivate(id),
    recordTransaction: (
      data: PartnerRecordTransactionPayload,
      opts?: WriteOptions,
    ) => api.partnersRecordTransaction(data, opts),
    // Payload derived from the core partnerSettleSchema (rule 21).
    settle: (data: PartnerSettleInput, opts?: WriteOptions) =>
      api.partnersSettle(data, opts),
    writeOff: (data: PartnerWriteOffPayload, opts?: WriteOptions) =>
      api.partnerWriteOff(data, opts),
    // LIRA-346 — settle by day (reads raw, write envelope).
    getSettleOpenRows: (partnerId: number) =>
      api.partnersGetSettleOpenRows(partnerId),
    getSettleMonthRows: (partnerId: number, month: string) =>
      api.partnersGetSettleMonthRows(partnerId, month),
    getSettleDayDetail: (partnerId: number, day: string) =>
      api.partnersGetSettleDayDetail(partnerId, day),
    settleDays: (data: PartnerSettleDaysPayload, opts?: WriteOptions) =>
      api.partnersSettleDays(data, opts),
  };

  // Nested namespace mirroring window.api.vouchers (dual-mode IPC/REST).
  // All channels return the service envelope directly.
  vouchers = {
    getAll: (filters?: { status?: string; clientId?: number }, day?: string) =>
      api.vouchersGetAll(filters, day),
    create: (data: VoucherCreatePayload, opts?: WriteOptions) =>
      api.vouchersCreate(data, opts),
    validate: (code: string, day?: string) => api.vouchersValidate(code, day),
    cancel: (id: number, data?: VoucherCancelPayload, opts?: WriteOptions) =>
      api.vouchersCancel(id, data, opts),
  };

  // Nested namespace mirroring window.api.drawerTopUp (dual-mode).
  drawerTopUp = {
    /** External (Cash In) mode only accepts `extra_currencies` — top-ups
     *  in currencies other than USD/LBP. Never sent by createFromDrawer. */
    create: (data: DrawerTopUpCreatePayload, opts?: WriteOptions) =>
      api.drawerTopUpCreate(data, opts),
    createFromDrawer: (
      data: DrawerTopUpFromDrawerPayload,
      opts?: WriteOptions,
    ) => api.drawerTopUpCreateFromDrawer(data, opts),
    getSourceDrawers: () => api.drawerTopUpSourceDrawers(),
    getHistory: (limit?: number) => api.drawerTopUpHistory(limit),
  };

  /** Generic, reversible cash transfer between any two of the shop's own
   *  drawers (Primary Cash Drawer plan §8.6) — replaces the retired
   *  `drawerTopUp.fundSystem`. Flat (not nested) per the plan's exact
   *  adapter contract: `useApi().transferBetweenDrawers(data)`. */
  transferBetweenDrawers = (
    data: CreateDrawerTransferPayload,
    opts?: WriteOptions,
  ) => api.transferBetweenDrawers(data, opts);

  // Nested namespace mirroring window.api.drawerCashout (dual-mode).
  drawerCashout = {
    create: (data: CreateDrawerCashoutPayload, opts?: WriteOptions) =>
      api.drawerCashoutCreate(data, opts),
    getHistory: (limit?: number) => api.drawerCashoutHistory(limit),
  };

  // Nested namespace mirroring window.api.walletExchange (dual-mode).
  walletExchange = {
    create: (data: CreateWalletExchangePayload, opts?: WriteOptions) =>
      api.walletExchangeCreate(data, opts),
    getHistory: (drawerName?: "OMT_App" | "Whish_App", limit?: number) =>
      api.walletExchangeHistory(drawerName, limit),
  };

  // Nested namespace mirroring window.api.exchangeLots (dual-mode) — cost-
  // basis lot tracking read/admin API (EXCHANGE_LOT_SETTLEMENT.md Phase 4a).
  exchangeLots = {
    preview: (data: PreviewLotSettlementPayload) =>
      api.previewLotSettlement(data),
    getPositions: () => api.getLotPositions(),
    getBreakdown: (exchangeId: number) => api.getLotBreakdown(exchangeId),
    adjust: (data: AdjustLotPositionPayload, opts?: WriteOptions) =>
      api.adjustLotPosition(data, opts),
  };

  // Nested namespace mirroring window.api.productUnits (dual-mode) — LIRA-143
  // Phase 5 (phone IMEI units & warranty) intake/read API.
  productUnits = {
    register: (data: RegisterProductUnitsPayload) =>
      api.registerProductUnits(data),
    getForProduct: (productId: number, status?: "IN_STOCK" | "SOLD") =>
      api.getProductUnitsForProduct(productId, status),
    list: (filters: api.ProductUnitListFiltersDto) =>
      api.listProductUnits(filters),
    getSummary: (productIds: number[]) =>
      api.getProductUnitsSummary(productIds),
    delete: (unitId: number) => api.deleteProductUnit(unitId),
    getStory: (imei: string) => api.getUnitStory(imei),
    getForSaleItems: (saleItemIds: number[]) =>
      api.getProductUnitsForSaleItems(saleItemIds),
  };

  // ---------------------------------------------------------------------------
  // WhatsApp
  // ---------------------------------------------------------------------------
  sendWhatsAppTestMessage = (recipientPhone: string, shopName: string) =>
    api.sendWhatsAppTestMessage(recipientPhone, shopName);
  sendWhatsAppMessage = (recipientPhone: string, message: string) =>
    api.sendWhatsAppMessage(recipientPhone, message);

  // ---------------------------------------------------------------------------
  // Item Costs
  // ---------------------------------------------------------------------------
  getItemCosts = () => api.getItemCosts();
  setItemCost = (data: SetItemCostPayload) => api.setItemCost(data);

  // ---------------------------------------------------------------------------
  // Voucher Images
  // ---------------------------------------------------------------------------
  getVoucherImages = () => api.getVoucherImages();
  setVoucherImage = (data: SetVoucherImageInput) => api.setVoucherImage(data);
  deleteVoucherImage = (id: number) => api.deleteVoucherImage(id);

  // ---------------------------------------------------------------------------
  // Custom Services
  // ---------------------------------------------------------------------------
  getCustomServices = (filter?: {
    date?: string;
    workStatus?: "Received" | "In_Progress" | "Ready" | "Delivered";
  }) => api.getCustomServices(filter);
  getCustomServicesSummary = () => api.getCustomServicesSummary();
  getCustomServiceById = (id: number) => api.getCustomServiceById(id);
  addCustomService = (data: CreateCustomServicePayload, opts?: WriteOptions) =>
    api.addCustomService(data, opts);
  deleteCustomService = (id: number) => api.deleteCustomService(id);
  advanceCustomServiceFulfillment = (
    data: UpdateCustomServiceFulfillmentPayload,
    opts?: WriteOptions,
  ) => api.advanceCustomServiceFulfillment(data, opts);
  /** LIRA-083 — set a custom service's WORK status. */
  setCustomServiceWorkStatus = (data: UpdateCustomServiceWorkStatusPayload) =>
    api.setCustomServiceWorkStatus(data);
  /** LIRA-360 — insurance renewal reminders + "Won't renew". */
  getInsuranceRenewals = (query?: InsuranceRenewalsQueryPayload) =>
    api.getInsuranceRenewals(query);
  dismissInsuranceRenewal = (data: DismissInsuranceRenewalPayload) =>
    api.dismissInsuranceRenewal(data);
  /** Edit non-financial metadata (description/client name/phone/note) on a
   *  custom_services row (the History modal's inline edit). */
  updateCustomServiceMetadata = (data: CustomServiceUpdateMetadataPayload) =>
    api.updateCustomServiceMetadata(data);

  // ---------------------------------------------------------------------------
  // Loto
  // ---------------------------------------------------------------------------
  loto = {
    sell: (data: LotoSellPayload, opts?: WriteOptions) =>
      api.lotoSell(data, opts),
    get: (id: number) => api.lotoGet(id),
    getByDateRange: (from: string, to: string) =>
      api.lotoGetByDateRange(from, to),
    getUncheckpointed: () => api.lotoGetUncheckpointed(),
    update: (id: number, data: LotoTicketUpdatePayload) =>
      api.lotoUpdate(id, data),
    /** Edits a loto TICKET's note (loto_tickets) — NOT a checkpoint's;
     *  see lotoUpdateMetadata in backendApi.ts. No UI caller currently. */
    updateMetadata: (data: LotoUpdateMetadataPayload) =>
      api.lotoUpdateMetadata(data),
    report: (from: string, to: string) => api.lotoReport(from, to),
    settlement: (from: string, to: string) => api.lotoSettlement(from, to),
    checkpoint: {
      create: (data: LotoCheckpointCreatePayload, opts?: WriteOptions) =>
        api.lotoCheckpointCreate(data, opts),
      get: (id: number) => api.lotoCheckpointGet(id),
      getByDate: (date: string) => api.lotoCheckpointGetByDate(date),
      getByDateRange: (from: string, to: string) =>
        api.lotoCheckpointGetByDateRange(from, to),
      getUnsettled: () => api.lotoCheckpointGetUnsettled(),
      update: (id: number, data: LotoCheckpointUpdatePayload) =>
        api.lotoCheckpointUpdate(id, data),
      markSettled: (
        id: number,
        settledAt?: string,
        settlementId?: number,
        opts?: WriteOptions,
      ) => api.lotoCheckpointMarkSettled(id, settledAt, settlementId, opts),
      settle: (data: LotoCheckpointSettlePayload, opts?: WriteOptions) =>
        api.lotoCheckpointSettle(data, opts),
      settleBatch: (
        data: LotoCheckpointsSettleBatchPayload,
        opts?: WriteOptions,
      ) => api.lotoCheckpointSettleBatch(data, opts),
      getTotalSalesUnsettled: () => api.lotoCheckpointGetTotalSalesUnsettled(),
      getTotalCommissionUnsettled: () =>
        api.lotoCheckpointGetTotalCommissionUnsettled(),
      getLast: () => api.lotoCheckpointGetLast(),
      createScheduled: (checkpointDate?: string) =>
        api.lotoCheckpointCreateScheduled(checkpointDate),
      delete: (id: number) => api.lotoCheckpointDelete(id),
    },
    cashPrize: {
      create: (data: LotoCashPrizePayload, opts?: WriteOptions) =>
        api.lotoCashPrizeCreate(data, opts),
      getByDateRange: (from: string, to: string) =>
        api.lotoCashPrizeGetByDateRange(from, to),
      getUnreimbursed: () => api.lotoCashPrizeGetUnreimbursed(),
      markReimbursed: (
        id: number,
        reimbursedDate?: string,
        settlementId?: number,
        opts?: WriteOptions,
      ) =>
        api.lotoCashPrizeMarkReimbursed(id, reimbursedDate, settlementId, opts),
      getTotalUnreimbursed: () => api.lotoCashPrizeGetTotalUnreimbursed(),
    },
    fees: {
      create: (data: LotoFeePayload, opts?: WriteOptions) =>
        api.lotoFeesCreate(data, opts),
      get: (year: number) => api.lotoFeesGet(year),
      pay: (id: number, opts?: WriteOptions) => api.lotoFeesPay(id, opts),
    },
    settings: {
      get: () => api.lotoSettingsGet(),
      update: (key: string, value: string) =>
        api.lotoSettingsUpdate(key, value),
    },
  };
}
