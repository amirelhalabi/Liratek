/**
 * Repository exports
 */

// Base Repository
export { BaseRepository } from "./BaseRepository.js";
export type {
  BaseEntity,
  FindOptions,
  UpdateOptions,
  PaginatedResult,
} from "./BaseRepository.js";

// User Repository
export {
  UserRepository,
  getUserRepository,
  resetUserRepository,
  normalizeEmail,
  FIRST_ADMIN_WHERE,
  FIRST_ADMIN_ORDER,
} from "./UserRepository.js";
export type {
  UserEntity,
  SafeUser,
  CreateUserData,
  UpdateUserData,
  UserEmailInfo,
  UserWithEmail,
  UserEmailRow,
  SigninUserFacts,
} from "./UserRepository.js";

// Product Repository
export {
  ProductRepository,
  getProductRepository,
  resetProductRepository,
} from "./ProductRepository.js";
export type {
  ProductEntity,
  ProductDTO,
  CreateProductData,
  UpdateProductData,
  StockStats,
  LowStockProduct,
  NegativeStockProduct,
  ProductFilterOptions,
} from "./ProductRepository.js";

// Stock Adjustment Repository (LIRA-077 audit trail)
export {
  StockAdjustmentRepository,
  getStockAdjustmentRepository,
  resetStockAdjustmentRepository,
} from "./StockAdjustmentRepository.js";
export type {
  StockAdjustmentEntity,
  StockAdjustmentWithUser,
  CreateStockAdjustmentData,
} from "./StockAdjustmentRepository.js";

// Client Repository
export {
  ClientRepository,
  getClientRepository,
  resetClientRepository,
} from "./ClientRepository.js";
export type {
  ClientEntity,
  CreateClientData,
  UpdateClientData,
} from "./ClientRepository.js";

// Sales Repository
export {
  SalesRepository,
  getSalesRepository,
  resetSalesRepository,
} from "./SalesRepository.js";
export type {
  SaleEntity,
  SaleItemEntity,
  SaleWithClient,
  SaleItemWithProduct,
  DraftSaleWithItems,
  SaleRequest,
  DashboardStats,
  DrawerBalance,
  DrawerBalances,
  TopProduct,
  RecentSale,
  ChartDataPoint,
} from "./SalesRepository.js";

// Debt Repository
export {
  DebtRepository,
  getDebtRepository,
  resetDebtRepository,
} from "./DebtRepository.js";
export type {
  DebtLedgerEntity,
  DebtorSummary,
  TopDebtor,
  DebtSummary,
  CreateRepaymentData,
  RepaymentPaymentLine,
  CounterpartyDiscountData,
} from "./DebtRepository.js";

// Voucher Repository
export {
  VoucherRepository,
  getVoucherRepository,
  resetVoucherRepository,
} from "./VoucherRepository.js";
export type {
  VoucherEntity,
  VoucherStatus,
  CreateVoucherData,
  VoucherFilters,
  RedeemVoucherParams,
  UsdLbp,
  VoucherSaleTotals,
  SellVoucherOptions,
  SellVoucherResult,
  CancelWithRefundOptions,
  CancelWithRefundResult,
} from "./VoucherRepository.js";

// Exchange Repository
export {
  ExchangeRepository,
  getExchangeRepository,
  resetExchangeRepository,
} from "./ExchangeRepository.js";
export type {
  ExchangeTransactionEntity,
  ExchangeHistoryEntity,
  CreateExchangeData,
  CreateExchangeResult,
} from "./ExchangeRepository.js";

// Exchange Lot Repository (EXCHANGE_LOT_SETTLEMENT.md Phase 2 — FIFO cost-basis engine)
export {
  ExchangeLotRepository,
  getExchangeLotRepository,
  resetExchangeLotRepository,
} from "./ExchangeLotRepository.js";
export type {
  LotSourceType,
  LotBasisSource,
  ExchangeLotEntity,
  ExchangeLotSettlementEntity,
  LotSettlementWithLot,
  ExchangePositionAdjustmentEntity,
  CreateLotInput,
  LotSettlementResult,
  FifoConsumeResult,
  ConsumeFifoInput,
  PreviewConsumeInput,
  RestoreSettlementsInput,
  VoidLotsBySourceInput,
  HasActiveSettlementsAgainstSourceInput,
  LotPosition,
  SettlerSummary,
  SourceSummary,
  AdjustInput,
  AdjustResult,
} from "./ExchangeLotRepository.js";

// Product Unit Repository (LIRA-143 phase 2 — per-IMEI phone unit tracking)
export {
  ProductUnitRepository,
  getProductUnitRepository,
  resetProductUnitRepository,
} from "./ProductUnitRepository.js";
export {
  ResaleLineRepository,
  getResaleLineRepository,
  resetResaleLineRepository,
  UNSOLD_LINE_SQL,
  RESALE_LINE_CUSTOMER_RECHARGE_ERROR,
  type ResaleLineEntity,
  type ResaleLineRow,
} from "./ResaleLineRepository.js";
// LIRA-312 — wrong-number card recharges.
export {
  WrongNumberRepository,
  getWrongNumberRepository,
  resetWrongNumberRepository,
  type WrongNumberCardEntity,
  type WrongNumberCardItem,
  type WrongNumberCardRow,
  type WrongNumberCreditEntry,
} from "./WrongNumberRepository.js";
export {
  activeWrongNumberCreditsSql,
  UNDO_CREDITS_FIRST_ERROR,
} from "./wrongNumberSql.js";
export type {
  ProductUnitStatus,
  ProductUnitEntity,
  ProductUnitSummary,
  UnitStory,
  UnitListFilters,
  UnitListRow,
  UnitListPage,
  MarkInStockOptions,
} from "./ProductUnitRepository.js";

// Financial Service Repository (OMT, WHISH, BOB, OTHER, iPick, Katsh, WHISH_APP, OMT_APP, BINANCE)
export {
  FinancialServiceRepository,
  getFinancialServiceRepository,
  resetFinancialServiceRepository,
} from "./FinancialServiceRepository.js";
export type {
  FinancialServiceEntity,
  FifoPrefixRow,
  CreateFinancialServiceData,
  TelecomCreditReturnLine,
  SelfChargeTelecomItemData,
  SelfChargeTelecomItemResult,
  ProviderStats,
  CurrencyStats,
  FinancialServiceAnalytics,
  UnsettledSummary,
} from "./FinancialServiceRepository.js";

// Financial Repository
export {
  FinancialRepository,
  getFinancialRepository,
} from "./FinancialRepository.js";

// Payment Method Repository
export {
  PaymentMethodRepository,
  getPaymentMethodRepository,
  resetPaymentMethodRepository,
} from "./PaymentMethodRepository.js";
export type {
  PaymentMethodEntity,
  CreatePaymentMethodData,
  UpdatePaymentMethodData,
} from "./PaymentMethodRepository.js";

// Service Provider Repository (FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phases 1-2)
export {
  ServiceProviderRepository,
  getServiceProviderRepository,
  resetServiceProviderRepository,
} from "./ServiceProviderRepository.js";
export type {
  ServiceProviderEntity,
  CreateServiceProviderData,
  UpdateServiceProviderData,
} from "./ServiceProviderRepository.js";

// Rate Repository
export {
  RateRepository,
  getRateRepository,
  resetRateRepository,
} from "./RateRepository.js";
export type { ExchangeRateEntity, SetRateData } from "./RateRepository.js";

// Currency Repository
export {
  CurrencyRepository,
  getCurrencyRepository,
  resetCurrencyRepository,
} from "./CurrencyRepository.js";
export type {
  CurrencyEntity,
  CreateCurrencyData,
  UpdateCurrencyData,
} from "./CurrencyRepository.js";

// Module Repository
export {
  ModuleRepository,
  getModuleRepository,
  resetModuleRepository,
} from "./ModuleRepository.js";
export type { ModuleEntity } from "./ModuleRepository.js";

// Recharge Repository
export {
  RechargeRepository,
  getRechargeRepository,
  resetRechargeRepository,
} from "./RechargeRepository.js";
export type {
  VirtualStock,
  RechargeData,
  RechargeEntity,
  RechargeTodayStats,
  RechargeCurrencyStat,
} from "./RechargeRepository.js";

// Supplier Repository
export {
  SupplierRepository,
  getSupplierRepository,
  resetSupplierRepository,
  ACCOUNT_ROW_COVERED_SQL,
  isSettlementCommissionCredit,
} from "./SupplierRepository.js";
export type {
  SupplierEntity,
  SupplierLedgerEntryEntity,
  SupplierLedgerEntryType,
  CreateSupplierData,
  CreateSupplierLedgerEntryData,
  SettleTransactionsData,
  SupplierCashflowData,
  SupplierBalance,
  SupplierDiscountData,
  AccountBalance,
  AccountChildBalance,
  AccountExpectedStatement,
  AccountLedgerEntry,
  AccountUnsettledRow,
  AccountOwedShare,
  AccountDayDetailRow,
  AccountDaySettlement,
  SettleAccountData,
  SettleAccountRequest,
  RemoveAccountCreditData,
  SettleAccountCurrencySectionData,
} from "./SupplierRepository.js";

// Maintenance Repository
export {
  MaintenanceRepository,
  MAINTENANCE_AMOUNT_EDIT_BLOCKED_ERROR,
  MAINTENANCE_PARTS_EDIT_BLOCKED_ERROR,
} from "./MaintenanceRepository.js";
export type {
  MaintenanceJob,
  MaintenanceRow,
  MaintenancePaymentLine,
  MaintenancePartInput,
  MaintenancePartRow,
  MaintenanceStatusHistoryRow,
} from "./MaintenanceRepository.js";

// Maintenance parts stock helpers (shared by MaintenanceRepository and,
// from LIRA-176 phase 4, TransactionRepository's void/refund path — kept in
// their own module to avoid an import cycle; see maintenancePartsStock.ts).
export {
  restoreMaintenanceJobParts,
  recomputeMaintenancePartsTotals,
} from "./maintenancePartsStock.js";

// Settings Repository
export {
  SettingsRepository,
  getSettingsRepository,
  resetSettingsRepository,
} from "./SettingsRepository.js";
export type { SettingEntity } from "./SettingsRepository.js";

// Session Repository
export {
  SessionRepository,
  getSessionRepository,
  resetSessionRepository,
  SESSION_DURATION,
} from "./SessionRepository.js";
export type {
  SessionEntity,
  CreateSessionData,
  UpdateSessionData,
} from "./SessionRepository.js";

// Expense Repository
export {
  ExpenseRepository,
  getExpenseRepository,
  resetExpenseRepository,
} from "./ExpenseRepository.js";
export type {
  ExpenseEntity,
  CreateExpenseData,
  ExpenseDrawerOverride,
  ExpenseStockItem,
} from "./ExpenseRepository.js";
// Owner decision 2026-10-16 — LBP change rounding booked as an expense.
export {
  bookChangeRoundingExpense,
  bookPayoutRoundingExpense,
  CHANGE_ROUNDING_EXPENSE_CATEGORY,
} from "./changeRoundingExpense.js";
export type {
  ChangeRoundingExpenseInput,
  PayoutRoundingExpenseInput,
} from "./changeRoundingExpense.js";
// LIRA-334 — payout round-up check.
export { resolveRoundingGiven } from "./roundingGiven.js";
export type {
  ResolveRoundingGivenInput,
  RoundingGiven,
} from "./roundingGiven.js";
// LIRA-336 — change the customer adds on a payout.
export { resolveAddedChange } from "./addedChange.js";
export type { ResolveAddedChangeInput, AddedChange } from "./addedChange.js";

// Closing Repository
export {
  ClosingRepository,
  getClosingRepository,
  resetClosingRepository,
  drawerAffectingPayments,
} from "./ClosingRepository.js";
// LIRA-335 — checkpoint open differences.
export {
  CheckpointDifferenceRepository,
  getCheckpointDifferenceRepository,
  resetCheckpointDifferenceRepository,
  ACTIVE_RESOLUTION_SQL,
} from "./CheckpointDifferenceRepository.js";
export type {
  CheckpointDifferenceView,
  CheckpointDifferenceResolutionView,
  CheckpointDifferenceAdjustment,
  CheckpointDifferenceEntity,
} from "./CheckpointDifferenceRepository.js";
export {
  bookDrawerShortageExpense,
  DRAWER_SHORTAGE_EXPENSE_CURRENCIES,
} from "./drawerShortageExpense.js";
export type { DrawerShortageExpenseInput } from "./drawerShortageExpense.js";
export type {
  DailyClosingEntity,
  ClosingAmountEntity,
  DynamicSystemExpectedBalances,
  DailyActivityStats,
  CheckpointAmount,
  CheckpointCarrierLineCount,
  CheckpointCarrierLineRecord,
  CreateCheckpointData,
  CheckpointRecord,
  CheckpointFilters,
  CheckpointCurrency,
  DrawerCheckpointStatus,
  CarrierLineAdjustmentRecord,
  CarrierLineAdjustmentFilters,
} from "./ClosingRepository.js";

// Customer Session Repository
export {
  CustomerSessionRepository,
  getCustomerSessionRepository,
  resetCustomerSessionRepository,
} from "./CustomerSessionRepository.js";
export type {
  CustomerSession,
  CreateCustomerSessionData,
  SessionTransaction,
  SessionCartItem,
} from "./CustomerSessionRepository.js";

// Item Cost Repository
export {
  ItemCostRepository,
  getItemCostRepository,
  resetItemCostRepository,
} from "./ItemCostRepository.js";
export type { ItemCostEntity } from "./ItemCostRepository.js";

// Voucher Image Repository
export {
  VoucherImageRepository,
  getVoucherImageRepository,
  resetVoucherImageRepository,
} from "./VoucherImageRepository.js";
export type { VoucherImageEntity } from "./VoucherImageRepository.js";

// Custom Service Repository
export {
  CustomServiceRepository,
  getCustomServiceRepository,
  resetCustomServiceRepository,
} from "./CustomServiceRepository.js";
export type {
  CustomServiceEntity,
  CustomServiceSummary,
} from "./CustomServiceRepository.js";

// Hold Money Repository
export {
  HoldMoneyRepository,
  getHoldMoneyRepository,
  resetHoldMoneyRepository,
} from "./HoldMoneyRepository.js";
export type {
  HoldMoneyEntity,
  HoldMoneyStatus,
  CreateHoldMoneyInput,
  HoldMoneyResult,
  HoldMoneyPickupEntity,
} from "./HoldMoneyRepository.js";

// Transaction Repository
export {
  TransactionRepository,
  getTransactionRepository,
  resetTransactionRepository,
} from "./TransactionRepository.js";
export type {
  TransactionEntity,
  CreateTransactionInput,
  TransactionFilters,
  TransactionWithUser,
  DailySummary,
  DebtAgingBuckets,
  OverdueDebtEntry,
  VoidCheckoutGroupResult,
  RefundLegOverride,
  RefundUnitExtra,
  TransactionPaymentLeg,
  SessionBasketReversalResult,
  // LIRA-232 phase 1 — refundSessionBasketItem's payload/result/preview
  // shapes, exported so phase 2's transports (IPC handler, REST route,
  // backendApi.ts) can derive their own types from these (rule 21) instead
  // of hand-copying the field names a second time.
  RefundSessionBasketItemInput,
  RefundSessionBasketItemResult,
  SessionItemRefundPreview,
} from "./TransactionRepository.js";

// Category Repository
export {
  CategoryRepository,
  getCategoryRepository,
  resetCategoryRepository,
} from "./CategoryRepository.js";
export type { ProductCategory } from "./CategoryRepository.js";

// Product Supplier Repository
export {
  ProductSupplierRepository,
  getProductSupplierRepository,
  resetProductSupplierRepository,
} from "./ProductSupplierRepository.js";
export type {
  ProductSupplier,
  ProductSupplierWithCount,
  ProductSupplierItem,
  ProductSupplierImpact,
  ProductSupplierMergeResult,
} from "./ProductSupplierRepository.js";
// LIRA-364 — monthly KPI snapshot storage
export {
  KpiSnapshotRepository,
  getKpiSnapshotRepository,
  resetKpiSnapshotRepository,
} from "./KpiSnapshotRepository.js";
export type { NewKpiSnapshot } from "./KpiSnapshotRepository.js";

// Supplier Purchase Repository
export {
  SupplierPurchaseRepository,
  getSupplierPurchaseRepository,
  resetSupplierPurchaseRepository,
} from "./SupplierPurchaseRepository.js";
export type {
  SupplierPurchase,
  CreateSupplierPurchaseData,
} from "./SupplierPurchaseRepository.js";

// Loto Repository (facade - backward compat)
export {
  LotoRepository,
  getLotoRepository,
  resetLotoRepository,
} from "./LotoRepository.js";
export type { LotoReportData } from "./LotoRepository.js";

// Loto Ticket Repository
export {
  LotoTicketRepository,
  getLotoTicketRepository,
  resetLotoTicketRepository,
} from "./LotoTicketRepository.js";
export type {
  LotoTicket,
  LotoTicketCreate,
  LotoTicketUpdate,
} from "./LotoTicketRepository.js";

// Loto Settings Repository
export {
  LotoSettingsRepository,
  getLotoSettingsRepository,
  resetLotoSettingsRepository,
} from "./LotoSettingsRepository.js";
export type { LotoSetting } from "./LotoSettingsRepository.js";

// Loto Monthly Fee Repository
export {
  LotoMonthlyFeeRepository,
  getLotoMonthlyFeeRepository,
  resetLotoMonthlyFeeRepository,
} from "./LotoMonthlyFeeRepository.js";
export type {
  LotoMonthlyFee,
  LotoMonthlyFeeCreate,
} from "./LotoMonthlyFeeRepository.js";

// Loto Checkpoint Repository
export {
  LotoCheckpointRepository,
  getLotoCheckpointRepository,
  resetLotoCheckpointRepository,
} from "./LotoCheckpointRepository.js";
export type {
  LotoCheckpoint,
  LotoCheckpointCreate,
  LotoCheckpointUpdate,
  LotoSettlement,
} from "./LotoCheckpointRepository.js";

// Loto Cash Prize Repository
export {
  LotoCashPrizeRepository,
  getLotoCashPrizeRepository,
  resetLotoCashPrizeRepository,
} from "./LotoCashPrizeRepository.js";
export type {
  LotoCashPrize,
  LotoCashPrizeCreate,
} from "./LotoCashPrizeRepository.js";

// Mobile Service Item Repository
export {
  MobileServiceItemRepository,
  getMobileServiceItemRepository,
  resetMobileServiceItemRepository,
} from "./MobileServiceItemRepository.js";
export type {
  MobileServiceItemEntity,
  CreateMobileServiceItemData,
  UpdateMobileServiceItemData,
} from "./MobileServiceItemRepository.js";

// Carrier Line Repository (LIRA W6.a)
export {
  CarrierLineRepository,
  getCarrierLineRepository,
  resetCarrierLineRepository,
  CARRIER_DRAWER_NAMES,
  carrierDrawerName,
  LINE_USAGE_EXPENSE_CATEGORY,
  LINE_USAGE_PAID_BY_METHOD,
  LINE_USAGE_MOVEMENT_REASON,
  LINE_USAGE_MIN_DELTA_USD,
} from "./CarrierLineRepository.js";
export type {
  CarrierKey,
  CarrierLineEntity,
  CreateCarrierLineData,
  UpdateCarrierLineData,
  UpdateBalanceData,
  RecordCarrierLineUsageData,
  RecordCarrierLineUsageResult,
} from "./CarrierLineRepository.js";

// Carrier Line Movement Repository (LIRA-090 §8 — rule-20 reversal owner)
export {
  CarrierLineMovementRepository,
  getCarrierLineMovementRepository,
  resetCarrierLineMovementRepository,
} from "./CarrierLineMovementRepository.js";
export type {
  CarrierLineMovementEntity,
  CreateCarrierLineMovementData,
} from "./CarrierLineMovementRepository.js";

// Carrier Line Owed Delivery Repository (v184 — #28, LIRA-218 "days still to send")
export {
  CarrierLineOwedDeliveryRepository,
  getCarrierLineOwedDeliveryRepository,
  resetCarrierLineOwedDeliveryRepository,
} from "./CarrierLineOwedDeliveryRepository.js";
export type {
  CarrierLineOwedDeliveryEntity,
  CarrierLineOwedDeliveryStatus,
  CreateCarrierLineOwedDeliveryData,
} from "./CarrierLineOwedDeliveryRepository.js";

// Audit Repository
export {
  AuditRepository,
  getAuditRepository,
  resetAuditRepository,
} from "./AuditRepository.js";
export type {
  AuditLogEntity,
  CreateAuditLogData,
  AuditFilters,
} from "./AuditRepository.js";

// Drawer Top-Up Repository
// NOTE (Primary Cash Drawer plan §8.1/§8.7 — core-money agent, 2026-07-30):
// renamed from SYSTEM_FLOAT_DRAWER_NAMES/SystemFloatDrawerName. The
// DrawerTopUpRepository/Service consumers are owned by a parallel agent —
// this barrel now expects them to re-export the renamed identifiers below;
// see crossFileNeeds in this slice's report if that hasn't landed yet.
export {
  DrawerTopUpRepository,
  getDrawerTopUpRepository,
  resetDrawerTopUpRepository,
  GENERAL_DRAWER,
  PRIMARY_CASH_DRAWER_NAMES,
} from "./DrawerTopUpRepository.js";
export type {
  DrawerTopUpEntity,
  CreateDrawerTopUpData,
  CreateDrawerTopUpFromDrawerData,
  CreateSystemFloatTopupData,
  SourceDrawerBalance,
  PrimaryCashDrawerName,
} from "./DrawerTopUpRepository.js";

// Drawer Cash-Out Repository
export {
  DrawerCashoutRepository,
  getDrawerCashoutRepository,
  resetDrawerCashoutRepository,
} from "./DrawerCashoutRepository.js";
export type {
  DrawerCashoutEntity,
  CreateDrawerCashoutData,
} from "./DrawerCashoutRepository.js";

// Wallet Exchange Repository
export {
  WalletExchangeRepository,
  getWalletExchangeRepository,
  resetWalletExchangeRepository,
} from "./WalletExchangeRepository.js";
export type {
  WalletExchangeEntity,
  CreateWalletExchangeData,
  WalletDrawerName,
  WalletCurrency,
} from "./WalletExchangeRepository.js";

export {
  ServicePresetRepository,
  getServicePresetRepository,
  resetServicePresetRepository,
} from "./ServicePresetRepository.js";
export type { ServicePresetEntity } from "./ServicePresetRepository.js";

// Profit Repository (cross-entity reporting)
export {
  ProfitRepository,
  getProfitRepository,
  resetProfitRepository,
} from "./ProfitRepository.js";
export type {
  SalesRevCostRow,
  SalesProfitRow,
  FinCurrencyRow,
  MobileCurrencyRow,
  RechargeCurrencyRow,
  CustomTotalsRow,
  MaintTotalsRow,
  ExchangeTotalsRow,
  ExpenseTotalsRow,
  FinByProviderRow,
  RechargeByCarrierRow,
  ProfitByDateRow,
  PaymentMethodRow,
  CommissionTotalsRow,
  PendingCommissionByProviderRow,
  ProfitByUserRow,
  ProfitByClientRow,
  PendingSaleProfitRow,
  UnsettledCommissionRow,
} from "./ProfitRepository.js";

// Session Payment Repository (basket-payment recorder data access)
export {
  SessionPaymentRepository,
  getSessionPaymentRepository,
  resetSessionPaymentRepository,
} from "./SessionPaymentRepository.js";
export type {
  InsertSessionLegInput,
  InsertBasketDebtInput,
  SessionSaleRow,
} from "./SessionPaymentRepository.js";

// Partner Repository
export {
  PartnerRepository,
  getPartnerRepository,
  resetPartnerRepository,
  PARTNER_PAYMENT_ENTRY_TYPES,
} from "./PartnerRepository.js";
export type {
  Partner,
  PartnerLedgerEntry,
  PartnerBalance,
  PartnerBalanceBreakdown,
  LedgerFilters,
  PartnerLedgerGroup,
  CreatePartnerData,
  UpdatePartnerData,
  CreateLedgerEntryData,
} from "./PartnerRepository.js";

// LIRA-346 — partner settlement by day (partner_settlement_coverage, v225)
export {
  PartnerSettlementRepository,
  getPartnerSettlementRepository,
  resetPartnerSettlementRepository,
  PARTNER_PROFIT_COVERAGE_SOURCES,
} from "./PartnerSettlementRepository.js";
export type {
  PartnerSettleRow,
  PartnerDayDetailRow,
  PartnerDaySettlement,
  PartnerCoverageWrite,
  PartnerCoverageSource,
  PartnerReversalPlan,
} from "./PartnerSettlementRepository.js";

// Tenant Repository (control plane — plan §5, WP5/WP6)
export {
  TenantRepository,
  getTenantRepository,
  resetTenantRepository,
  MODULE_SEED_ROWS,
} from "./TenantRepository.js";
export type { ModuleSeedRow } from "./TenantRepository.js";

// Subscription Repository (control plane — commercial standing, v173)
export {
  SubscriptionRepository,
  getSubscriptionRepository,
  resetSubscriptionRepository,
} from "./SubscriptionRepository.js";
export type {
  SubscriptionEntity,
  SubscriptionStatus,
  UpdateSubscriptionData,
} from "./SubscriptionRepository.js";
export type {
  TenantEntity,
  TenantWithStats,
  TenantStatus,
  CreateTenantData,
  UpdateTenantData,
} from "./TenantRepository.js";

// Email outbox + sign-up invitations (platform level, LIRA-267). Node-only:
// exported from index.ts via this barrel, never from browser.ts.
export {
  EmailOutboxRepository,
  getEmailOutboxRepository,
  resetEmailOutboxRepository,
  EMAIL_OUTBOX_MAX_ERROR_LENGTH,
} from "./EmailOutboxRepository.js";
export type {
  EmailOutboxEntity,
  EmailOutboxStatus,
  EmailTemplateData,
  EnqueueEmailData,
} from "./EmailOutboxRepository.js";
export {
  SignupInvitationRepository,
  getSignupInvitationRepository,
  resetSignupInvitationRepository,
  deriveStatus as deriveSignupInvitationStatus,
} from "./SignupInvitationRepository.js";
export type {
  SignupInvitationEntity,
  SignupInvitationSource,
  SignupInvitationStatus,
  SignupInvitationListRow,
  CreateSignupInvitationData,
  TenantByContactEmail,
} from "./SignupInvitationRepository.js";

// Account email + sign-in tokens (v196, SELF_SERVE_SIGNUP_AND_GOOGLE_PLAN.md).
// Tenant-scoped: user invitations, password reset, email verification, Google
// identities. Platform-level: the www -> shop sign-in hand-off. Node-only.
export { USABLE_TOKEN_WHERE } from "./authTokenSql.js";
export {
  UserInvitationRepository,
  getUserInvitationRepository,
  resetUserInvitationRepository,
  deriveUserInvitationStatus,
} from "./UserInvitationRepository.js";
export type {
  UserInvitationEntity,
  UserInvitationRole,
  UserInvitationStatus,
  CreateUserInvitationData,
} from "./UserInvitationRepository.js";
export {
  PasswordResetTokenRepository,
  getPasswordResetTokenRepository,
  resetPasswordResetTokenRepository,
} from "./PasswordResetTokenRepository.js";
export type {
  PasswordResetTokenEntity,
  CreatePasswordResetTokenData,
} from "./PasswordResetTokenRepository.js";
export {
  EmailVerificationTokenRepository,
  getEmailVerificationTokenRepository,
  resetEmailVerificationTokenRepository,
} from "./EmailVerificationTokenRepository.js";
export type {
  EmailVerificationTokenEntity,
  CreateEmailVerificationTokenData,
} from "./EmailVerificationTokenRepository.js";
export {
  UserIdentityRepository,
  getUserIdentityRepository,
  resetUserIdentityRepository,
} from "./UserIdentityRepository.js";
export type {
  UserIdentityEntity,
  IdentityProvider,
  IdentityMatch,
  LinkUserIdentityData,
} from "./UserIdentityRepository.js";
export {
  SsoHandoffTokenRepository,
  getSsoHandoffTokenRepository,
  resetSsoHandoffTokenRepository,
} from "./SsoHandoffTokenRepository.js";
export type {
  SsoHandoffTokenEntity,
  CreateSsoHandoffTokenData,
} from "./SsoHandoffTokenRepository.js";
// LIRA-287: www sign-in codes (platform level, v199).
export {
  SigninCodeRepository,
  getSigninCodeRepository,
  resetSigninCodeRepository,
} from "./SigninCodeRepository.js";
export type {
  SigninCodeEntity,
  CreateSigninCodeData,
} from "./SigninCodeRepository.js";
// LIRA-288: the www sign-in directory (platform level, v200). Node-only
// consumers; never re-exported from browser.ts.
export {
  SigninDirectoryRepository,
  getSigninDirectoryRepository,
  resetSigninDirectoryRepository,
  DIRECTORY_USABLE,
} from "./SigninDirectoryRepository.js";
export type {
  SigninDirectoryKind,
  SigninDirectoryRowInput,
  SigninDirectoryTenantRow,
  SigninDirectoryEntry,
  DirectoryAccount,
} from "./SigninDirectoryRepository.js";

// Money posting helpers (moneyPosting.ts — seeded by the Payment-Legs
// Integrity plan's S2 hard-reject leg reconciliation; grown by CQ-3 with the
// shared drawer-upsert/payments-INSERT helpers)
export {
  reconcileLegs,
  expectedTotalIn,
  LEG_RECONCILIATION_EPSILON_USD,
  applyDrawerDelta,
  insertPaymentRow,
  // LIRA-321: "Customer pays" lines on payout screens.
  bookCustomerLegs,
  // LIRA-336: the measure / write halves of bookCustomerLegs.
  measureCustomerLegs,
  writeCustomerLegs,
  CUSTOMER_LEGS_OVERPAID_MESSAGE,
  CUSTOMER_LEGS_SHORT_MESSAGE,
  CUSTOMER_LEGS_NEEDS_CLIENT_MESSAGE,
  CUSTOMER_LEGS_FORGIVE_TOO_MUCH_MESSAGE,
  CUSTOMER_LEGS_FORGIVE_OVER_CAP_MESSAGE,
} from "./moneyPosting.js";
export type {
  ReconciliationLeg,
  KeptChange,
  ExpectedTotals,
  ReconcileLegsInput,
  ApplyDrawerDeltaInput,
  InsertPaymentRowInput,
  BookCustomerLegsInput,
  BookCustomerLegsResult,
  MeasureCustomerLegsInput,
  MeasuredCustomerLegs,
  WriteCustomerLegsInput,
} from "./moneyPosting.js";
// LIRA-321 FR-012: the one writer of a forgiven "Customer pays" leftover.
export {
  bookForgivenShortfallSibling,
  forgivenShortfallProfit,
} from "./forgivenShortfall.js";
export type { ForgivenShortfallSiblingInput } from "./forgivenShortfall.js";

// Stock Batch Repository (Supplier Stock Intake — FIFO cost batches)
export {
  StockBatchRepository,
  getStockBatchRepository,
  resetStockBatchRepository,
} from "./StockBatchRepository.js";
export type {
  StockBatchEntity,
  CreateStockBatchData,
  BatchTake,
  ConsumeResult,
} from "./StockBatchRepository.js";

// Backup Repository (consistent whole-file snapshot for BackupService)
export {
  BackupRepository,
  getBackupRepository,
  resetBackupRepository,
} from "./BackupRepository.js";

// Database Reset Repository (LIRA-165 — Settings › Reset Data)
export {
  DatabaseResetRepository,
  getDatabaseResetRepository,
  resetDatabaseResetRepository,
} from "./DatabaseResetRepository.js";

// Warranty Repository (LIRA-296 — warranty lookup for any item)
export {
  WarrantyRepository,
  getWarrantyRepository,
  resetWarrantyRepository,
  WarrantyClaimSideRepository,
  getWarrantyClaimSideRepository,
} from "./WarrantyRepository.js";
export type {
  WarrantyLineRow,
  WarrantyUnitRow,
  WarrantyLineFilters,
} from "./WarrantyRepository.js";

// Warranty claims + defective holding (LIRA-296 P2)
export {
  WarrantyClaimRepository,
  getWarrantyClaimRepository,
  resetWarrantyClaimRepository,
} from "./WarrantyClaimRepository.js";
export type {
  WarrantyClaimEntity,
  WarrantyClaimAction,
  WarrantyClaimStatus,
  NewWarrantyClaimRow,
} from "./WarrantyClaimRepository.js";
export {
  DefectiveItemRepository,
  getDefectiveItemRepository,
  resetDefectiveItemRepository,
} from "./DefectiveItemRepository.js";
export type {
  DefectiveItemEntity,
  DefectiveItemStatus,
} from "./DefectiveItemRepository.js";
export {
  SupplierReturnRepository,
  getSupplierReturnRepository,
  resetSupplierReturnRepository,
} from "./SupplierReturnRepository.js";
export type { SupplierReturnEntity } from "./SupplierReturnRepository.js";
export {
  WarrantyReportRepository,
  getWarrantyReportRepository,
  resetWarrantyReportRepository,
} from "./WarrantyReportRepository.js";

// LIRA-289 v208: stored replies for Idempotency-Key submissions.
export {
  IdempotencyRepository,
  getIdempotencyRepository,
  resetIdempotencyRepository,
} from "./IdempotencyRepository.js";
export type {
  IdempotencyEntity,
  IdempotencyScope,
} from "./IdempotencyRepository.js";

// LIRA-306 offline desktop fallback (server event store + PC outbox).
export * from "./OfflineDeviceRepository.js";
export * from "./OfflineEventRepository.js";
export * from "./OfflineIdMapRepository.js";
export * from "./OfflineReviewRepository.js";
export * from "./OfflineSnapshotRepository.js";
export * from "./OfflineOutboxRepository.js";
export * from "./DuplicateFingerprintRepository.js";
export * from "./RowCaptureRepository.js";

// LIRA-389 — Audit & Transactions Summary view reads.
export {
  TransactionSummaryRepository,
  getTransactionSummaryRepository,
  resetTransactionSummaryRepository,
} from "./TransactionSummaryRepository.js";
export type {
  SummarySaleLine,
  SummaryReversalRow,
} from "./TransactionSummaryRepository.js";

// LIRA-415 LiraTek in ChatGPT — platform-only OAuth/MCP tables (server-only;
// this barrel is exported from index.ts only, never browser.ts).
export * from "./ChatGptConnectionRepository.js";
