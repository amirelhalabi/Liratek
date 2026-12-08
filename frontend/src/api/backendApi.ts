import type { LedgerFilters } from "@liratek/core";
import {
  requestJson,
  setToken,
  getToken,
  isImpersonationActive,
  clearImpersonationSession,
  storeNewLoginToken,
  requestFile,
  requestRawBody,
} from "./httpClient";
import { decodeJwtPayload } from "@/shared/utils/jwt";
// LIRA-401 — per-call write options (idempotency key, web transport only).
import type { WriteOptions } from "@liratek/ui";
// LIRA-263 — maintenance save payload derived from the core schema (rule 21).
import type { SaveMaintenanceJobPayload } from "@liratek/core";
// LIRA-306 T093 — maintenance metadata edit payload (rule 21).
import type { MaintenanceUpdateMetadataInput } from "@liratek/core";
import type { SinceLastCountDrawer } from "@liratek/core";
// LIRA-335 — checkpoint differences: payloads derived from the core schemas,
// rows from core's own view types (rule 21).
import type {
  CheckpointFilters,
  CheckpointRecord,
  CheckpointDifferenceView,
  OpenDifferencesAfterInput,
  CloseCheckpointDifferenceInput,
  ReopenCheckpointDifferenceInput,
} from "@liratek/core";
import type { UnitWarrantyDisplay } from "@liratek/core";
import type {
  SubscriptionStatusView as CoreSubscriptionStatusView,
  ActivateSubscriptionInput,
  SetEnabledFeaturesInput,
  OptInFeature,
  ExtendTrialInput,
  TrialView,
  SubscriptionStanding,
  SubscriptionHistoryEntry,
} from "@liratek/core";
import type { DebtLedgerEntity } from "@liratek/ui";
// LIRA-309 — phone lines held for sale (schema-derived payloads, rule 21).
import type {
  ListResaleLinesQueryInput,
  SaveResaleLineInput,
  WriteOffResaleLineInput,
  RechargeResaleLineInput,
  ResaleLineRechargeResult,
  GiveBackResaleLineInput,
  ResaleLineGiveBackResult,
  ResaleLineRow,
  ResaleLineEntity,
} from "@liratek/core";
// LIRA-312 — wrong-number card recharges (schema-derived payloads, rule 21).
import type {
  ListWrongNumbersQueryInput,
  RecordWrongNumberInput,
  WrongNumberCreditsInput,
  WrongNumberCardRow,
  WrongNumberResult,
  RecordWrongNumberResultData,
  WrongNumberCreditsResultData,
  WrongNumberCardItem,
} from "@liratek/core";
// Session basket checkout payload, derived from the core schema (rule 21).
import type {
  SessionCheckoutPayload,
  RechargeBasketCheckoutPayload,
  RechargePartnerOrderPayload,
} from "@liratek/core";
// LIRA-306 — offline desktop fallback controls (desktop-only, E1; rule 21).
import type {
  DesktopPairInput,
  DesktopUnpairInput,
  OfflineStatusView,
} from "@liratek/core";
// LIRA-306 — offline work review + paired PCs (web-only, E1; rule 21).
import type {
  OfflineHistoryQuery,
  OfflineHistoryView,
  OfflineReviewPreview,
  PairedDeviceView,
  ReviewActionResult,
  ReviewApplyInput,
  ReviewDismissInput,
  ReviewItemView,
  ReviewListQuery,
} from "@liratek/core";
// LIRA-411 — support key: superadmin panel + Settings › Support access.
import type {
  ShopSupportAccess,
  SupportAccessSummary,
  SupportKeyAdminStatus,
  SupportKeyCreated,
  SupportKeyEmptyBodyPayload,
  SupportKeyRenewed,
  SwitchOffSupportAccessPayload,
} from "@liratek/core";
// LIRA-415 US6 — Settings › ChatGPT (contracts/shop-settings-api.md).
import { CHATGPT_CALLS_MAX } from "@liratek/core";
import type {
  ChatGptCallsList,
  ChatGptCallsQueryPayload,
  ChatGptConnectionIdParams,
  ChatGptConnectionsView,
  DisconnectChatGptConnectionPayload,
} from "@liratek/core";
// LIRA-412 — superadmin platform health (contracts/admin-health.md).
import type {
  HealthCheckId,
  HealthCheckView,
  HealthCheckTrend,
  CostsSummary,
  HealthHistoryEntry,
  HealthRunBody,
  PlatformHealthSummary,
  HealthAlertStatus,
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
import type {
  PartnerDayDetailRow,
  PartnerSettleDaysPayload,
  PartnerSettleRow,
} from "@liratek/core";
// LIRA-256 — OMT statement covered commission types (rule 21).
import type {
  OmtCoveredTypesInput,
  AccountExpectedStatementParamsInput,
  AccountMonthInput,
  AccountDayInput,
} from "@liratek/core";
import type { SupplierDayRangeInput } from "@liratek/core";

/** LIRA-343 T033a — the optional shop-day range as REST query params. An
 *  empty bound (the cleared date field) is no bound, so it is not sent. */
function setDayRangeParams(
  qs: URLSearchParams,
  range: SupplierDayRangeInput | undefined,
): void {
  if (range?.from) qs.set("from", range.from);
  if (range?.to) qs.set("to", range.to);
}
// LIRA-267 — sign-up / invite payloads and views, derived from the core
// schemas (rule 21). The `*BodyInput`/`*Input` aliases are `z.input<…>`
// computed inside core, against core's own zod major.
import type {
  SignupBodyInput,
  CreateTenantBodyInput,
  CreateSignupInvitationInput,
  RequestSignupLinkInput,
  ListSignupInvitationsQuery,
  SignupInvitationView,
  SignupInviteCheckResult,
} from "@liratek/core";
// [auth-D] Google sign-in payloads, derived from the core schemas (rule 21).
import type {
  GoogleChooseInput,
  GoogleSignupBodyInput,
  SsoExchangeInput,
} from "@liratek/core";
// Debts write payloads derived from the core schemas (rule 21).
import type {
  AddRepaymentPayload,
  DebtCashOutPayload,
  DebtMonthRows,
  OpenDebtItem,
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
  InsuranceRenewal,
  InsuranceRenewalsQueryPayload,
  DismissInsuranceRenewalPayload,
  UpdateServiceProviderPayload,
  CreateClientPayload,
  UpdateClientPayload,
  ImportClientDebtsPayload,
  BatchUpdateProductsPayload as CoreBatchUpdateProductsPayload,
  StockAdjustPayload as CoreStockAdjustPayload,
  CreateProductPayload,
  UpdateProductPayload,
  CreateProductRestBody,
  SetItemCostPayload,
  UpdateTenantPayload,
  RecordCarrierLineUsagePayload,
} from "@liratek/core";
import { messageFrom } from "./apiError";
import { localDay } from "@/shared/utils/localDay";
// LIRA-333 — the allow-list for links opened outside LiraTek (rule 21).
import {
  openExternalUrlSchema,
  OPEN_EXTERNAL_URL_NOT_ALLOWED,
  type OpenExternalUrlInput,
} from "@liratek/core";
import type {
  ProductListFilters,
  DatabaseResetPreview,
  DatabaseResetResult,
  SafeSession,
  Client,
  CreateUserInput,
  TransactionTypeFilterInput,
  TransactionPageFiltersInput,
  TransactionSaleDrillFiltersInput,
  TransactionSummaryInput,
  TransactionSummaryResult,
  AuditPageFiltersInput,
  SupplierAccountLinkInput,
  SupplierArchiveInput,
  KpiProgressResponse,
  TopUpFromClientInput,
  CommissionsReport,
  NetProfitWindowResult,
  ProfitSummary,
  ProfitByModule,
  ProfitModuleDetail,
  // LIRA-214 (migration v183) — Hold Money's create/collect payloads,
  // derived from the core schema (rule 21) instead of a hand-typed literal.
  HoldMoneyCreateInput,
  HoldMoneyCollectPayload,
  // LIRA-231 — POS "Refund Sale"/"Refund item" refund-leg-override payloads,
  // derived from the core schema (rule 21).
  SaleRefundPayload,
  SaleRefundItemPayload,
  // LIRA-147 — admin "Undo refund" payload, derived from the core schema
  // (rule 21).
  SaleUndoItemRefundInput,
  // Typing follow-up (rule 21/24) — `RefundLegOverride`/`RefundUnitExtraOverride`
  // below are type aliases for these, never a hand-copied second definition
  // of `refundLegSchema`/`refundUnitExtraSchema`'s shape.
  RefundLegInput,
  RefundUnitExtraInput,
  // Owner decision 2026-10-07 — refund kept change (rule 21).
  RefundKeptChangeInput,
  // LIRA-342 — the customer gives change back during a refund (rule 21).
  RefundAddedChangeInput,
  RefundAdjustInput,
  // LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §7) — session-basket
  // single-item refund payload (derived from the core schema, rule 21) +
  // result/preview shapes (derived from the repository, rule 21).
  SessionItemRefundPayload,
  SessionItemRefundPreviewPayload,
  RefundSessionBasketItemResult,
  SessionItemRefundPreview,
  // LIRA-185 — Loto report shape incl. kept change (rule 21).
  LotoReportData,
  // LIRA-185 #1 — recharge payload derived from the core schema (rule 21).
  CreateRechargePayload,
  // LIRA-252 wave 2 — carrier-line manual-drawer-adjustment read shape,
  // derived from ClosingRepository instead of a hand-copied literal
  // (rule 21).
  CarrierLineAdjustmentRecord,
  CarrierLineAdjustmentFilters,
  // Exchange submit payload (incl. payout kept change), derived from the
  // core schema (rule 21).
  ExchangeSubmitPayload,
  // LIRA-258 — loto sell/settle payloads derived from the core schemas
  // (rule 21): tender_exchange_rate, GIFT_CARD voucherCode, split settle legs.
  LotoSellPayload,
  CreateCustomServicePayload,
  LotoCheckpointSettlePayload,
  LotoCheckpointsSettleBatchPayload,
  // LIRA-262 — "shop used its own stock" expense payload (rule 21).
  CreateStockExpenseInput,
  CreateExpenseRequest,
} from "@liratek/core";
import type {
  UnsettledSummary,
  OMTAnalytics,
  DailyStatsSnapshot,
  DailyStatsSnapshotQuery,
  MaintenanceStatusHistoryRow,
  AccountBalance,
  AccountExpectedStatement,
  AccountLedgerEntry,
  AccountUnsettledRow,
  AccountOwedShare,
  AccountDayDetailRow,
  ChartDataPoint,
  ExpenseListRow,
} from "@liratek/ui";

import type { AccountPicture, GoogleLinkView } from "@liratek/core";
import type { ShopBackupPayload } from "@liratek/core";
// LIRA-377 web shop restore payloads (rule 21).
import type {
  PrepareRestorePayload,
  ConfirmRestorePayload,
  CancelRestorePayload,
} from "@liratek/core";
import type {
  RestoreResult,
  RestorePoints,
  PreparedRestore,
  ConfirmedRestore,
} from "@liratek/ui";
import type {
  SalesDateRangeInput,
  UpdateCategoryPayload,
  WarrantySearchInput,
  WarrantySearchRow,
  WarrantySearchResult,
  WarrantyInStockUnit,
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
} from "@liratek/core";
// LIRA-297 (rule 21) — currency / payment-method / supplier-create / drawer
// top-up payloads, derived from the core schemas both transports validate
// against (never hand-copied).
import type {
  CreateCurrencyPayload,
  UpdateCurrencyPayload,
  CreatePaymentMethodPayload,
  UpdatePaymentMethodPayload,
  SupplierCreatePayload,
  DrawerTopUpCreatePayload,
  DrawerTopUpFromDrawerPayload,
} from "@liratek/core";

export type { ProductListFilters };

export function isElectron(): boolean {
  // The e2e web-mode `window.api` shim (tests/e2e-electron/helpers/webApiShim.ts)
  // sets this flag so it does NOT masquerade as a real Electron preload bridge:
  // app code keeps taking the HTTP path (identical to shim-absent web mode),
  // while the shim exists only to serve the specs' direct `window.api.*` calls.
  if (typeof window !== "undefined" && (window as any).__LIRATEK_WEB_API_SHIM)
    return false;
  return typeof window !== "undefined" && !!(window as any).api;
}

function getElectronApi(): any {
  return (window as any).api;
}

async function ipcOrHttp<T>(
  ipc: () => Promise<T>,
  http: () => Promise<T>,
): Promise<T> {
  if (isElectron()) {
    try {
      return await ipc();
    } catch (err) {
      // If Electron API fails, fall back to HTTP
      console.warn("Electron API call failed, falling back to HTTP:", err);
      return await http();
    }
  }
  return http();
}

export type ApiUser = {
  id: number;
  username: string;
  role: string;
  /**
   * Web-mode only — decoded client-side from the JWT `tenantId` claim
   * (plan §3: null only for `super_admin`). Undefined when decoding wasn't
   * possible, e.g. Electron sessions, which use opaque session tokens, not
   * JWTs, and never carry a tenant concept.
   */
  tenantId?: number | null;
  /** LIRA-294 (web): the account photo — the user's Google profile picture
   * (https, *.googleusercontent.com only) — or null / absent. */
  pictureUrl?: AccountPicture["pictureUrl"];
};

/** Merges a decoded JWT's `tenantId` claim onto a login/me response user
 * object — the response body's `ApiUser` shape doesn't carry `tenantId` on
 * the wire, only the JWT does. `role` is trusted as-is from the response
 * (the `ApiUser` type guarantees it's present — it's the DB `users.role`
 * value). No-ops (returns `user` unchanged) if there's no token to decode or
 * the payload doesn't carry a usable `tenantId` claim. */
function withDecodedTenant(
  user: ApiUser | undefined,
  token: string | null | undefined,
): ApiUser | undefined {
  if (!user || !token) return user;
  const decoded = decodeJwtPayload(token);
  if (!decoded) return user;
  const tenantId =
    typeof decoded.tenantId === "number" || decoded.tenantId === null
      ? decoded.tenantId
      : undefined;
  return tenantId !== undefined ? { ...user, tenantId } : user;
}

/**
 * The public sign-up body: the shop fields plus `inviteToken`, the emailed
 * single-use link (the only proof of invitation since LIRA-267 Stage B).
 * Derived from `signupSchema` (rule 21) — it replaced a hand-written copy
 * that could only ever say `inviteCode`.
 */
export type SignupInput = SignupBodyInput;

/**
 * Create a tenant via self-service signup.
 *
 * WEB ONLY, deliberately not routed through ipcOrHttp: the desktop app has no
 * tenant-provisioning channel at all (it owns a single local database and is
 * set up by its own first-run wizard), so there is no IPC branch to fall back
 * to. Calling this from Electron is a programming error, not a transport
 * choice.
 *
 * auth:false -- the whole point is that it works with no token. The server
 * gates it on a single-use invite link and a success-counting rate limiter.
 */
export async function signup(input: SignupInput) {
  return requestJson<{
    success: boolean;
    error?: string | { message?: string };
    data?: {
      tenant: { id: number; name: string; slug: string };
      /**
       * Where the new shop signs in, or null when host-based tenancy is
       * off (no APP_BASE_DOMAIN). Server-built on purpose -- the browser
       * cannot know whether subdomain tenancy is enabled, and guessing
       * `<slug>.<current host>` would hand out a dead link on
       * liratek.vercel.app or a bare IP.
       */
      loginUrl?: string | null;
    };
  }>("/api/auth/signup", {
    method: "POST",
    body: input,
    auth: false,
  });
}

/** What both transports report about a shop's commercial standing. */
/**
 * What `GET /api/subscription/status` returns: core's view (rule 21 — never a
 * hand-copied shape) plus the shop's name and address for the WhatsApp
 * activation link (LIRA-332). `standing` and `trial` are computed on the
 * server; screens render them and never re-derive them (rule 14, US4-4).
 * On desktop the view comes from the local licence row: never a trial, and
 * no `shop`.
 */
export type SubscriptionStatusView = CoreSubscriptionStatusView & {
  shop?: { name: string; address: string } | null;
};

/**
 * The signed-in shop's subscription standing.
 *
 * Dual-mode, but the two sides answer from different places and that is the
 * design, not an inconsistency: on the web the server knows directly from the
 * JWT, while desktop reads its LOCAL cached row (instant, works offline) that
 * `licenseSync` refreshes in the background.
 *
 * Returns null rather than throwing when standing cannot be determined, so
 * every caller's natural handling of null is the fail-open one: no banner, no
 * restriction. A version that threw would push each caller into inventing its
 * own fallback, and one of them would get it backwards.
 */
export async function getSubscriptionStatus(): Promise<SubscriptionStatusView | null> {
  return ipcOrHttp(
    async () => {
      // The desktop channel is admin-only and may be absent under the web
      // e2e shim, which installs a partial window.api.
      if (typeof window.api?.license?.status !== "function") return null;
      const res = await window.api.license.status();
      const sub = res.success ? res.data?.subscription : null;
      return sub ? (sub as SubscriptionStatusView) : null;
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: SubscriptionStatusView;
      }>("/api/subscription/status");
      return res.success && res.data ? res.data : null;
    },
  );
}

/**
 * Public, logged-out facts about the host the login page is being served from:
 * whether signup is open, and whether this is the shared platform hostname
 * (where only super admins may sign in).
 */
export async function publicAuthInfo() {
  return requestJson<{
    success: boolean;
    data?: {
      /** LIRA-267: the platform can email invite links. */
      emailInvitesEnabled?: boolean;
      /** LIRA-267 US4: a visitor can ask for a sign-up link by email (mail
       *  AND Turnstile configured). Optional so an older backend reads as
       *  "off". */
      selfServeEnabled?: boolean;
      /** Public Turnstile site key; null unless self-serve is on. */
      turnstileSiteKey?: string | null;
      platformHost: boolean;
      baseDomain: string | null;
      /** The tenant's name, resolved from the HOST — available before login,
       *  unlike the tenant-scoped settings read. Null off a tenant subdomain. */
      shopName: string | null;
    };
  }>("/api/auth/signup-status", { auth: false });
}

/** One error envelope shape these public routes can answer with: a bare
 * string (zod / self-serve refusals) or createErrorResponse's object. */
export type PublicRouteError = string | { code?: string; message?: string };

/**
 * Is this emailed invite link usable? (LIRA-267, PUBLIC)
 *
 * The token goes in the BODY so it never lands in access logs. Every unusable
 * link — unknown, expired, used, revoked, mid-claim — gets the same 200 +
 * `success:false`, so the page can only say "not valid", never why. A 429
 * (signupCheckLimiter) THROWS, like every non-2xx from requestJson.
 *
 * Web only: the desktop app has no sign-up at all.
 */
export async function checkSignupInvite(token: string) {
  return requestJson<{
    success: boolean;
    data?: SignupInviteCheckResult;
    error?: PublicRouteError;
  }>("/api/auth/signup/invite/check", {
    method: "POST",
    body: { token },
    auth: false,
  });
}

/**
 * "Email me a sign-up link" (LIRA-267 US4, PUBLIC).
 *
 * LIRA-278: Turnstile is optional (sent only when the server has its keys);
 * the payload also carries the optional shop name, the honeypot `website`
 * and `formElapsedMs`. Past the refusals, the server answers the SAME
 * generic message whether or not it sent anything, so the form cannot
 * reveal which addresses already have a shop. Refusals (not available / complete the check / try later) are
 * 200 + `success:false` with a string error; the per-IP limit is a 429, which
 * THROWS.
 */
export async function requestSignupLink(input: RequestSignupLinkInput) {
  return requestJson<{
    success: boolean;
    data?: { message: string };
    error?: PublicRouteError;
    /** LIRA-290: `EMAIL_ALREADY_HAS_SHOP` when the email owns a shop. */
    code?: string;
  }>("/api/auth/signup/request", {
    method: "POST",
    body: input,
    auth: false,
  });
}

export async function login(
  username: string,
  password: string,
  rememberMe: boolean = false,
) {
  if (isElectron()) {
    return (window as any).api.auth.login(username, password, rememberMe);
  }

  // A refused login is HTTP 401, and requestJson throws on any non-2xx — so
  // without this catch the adapter never returns an envelope at all, and the
  // caller's generic "unexpected error" replaces the real reason. Every failed
  // web login read "An unexpected error occurred", wrong password included.
  //
  // Caught HERE rather than in AuthContext because this is the transport
  // boundary: the IPC branch above returns `{ success: false, error }` for a
  // bad password, so the REST branch must too (rule 19c, envelope parity).
  // AuthContext's own catch then means what it says — something genuinely
  // unexpected, like the network being down.
  let res: {
    success: boolean;
    user?: ApiUser;
    token?: string;
    sessionToken?: string;
    error?: string;
    data?: { user?: ApiUser; token?: string; sessionToken?: string };
  };
  try {
    res = await requestJson<typeof res>("/api/auth/login", {
      method: "POST",
      body: { username, password, rememberMe },
      auth: false,
    });
  } catch (err) {
    return {
      success: false as const,
      user: undefined,
      token: undefined,
      sessionToken: undefined,
      // messageFrom unwraps the nested `{ code, message }` the backend sends;
      // reading `.message` directly yields an object here.
      error: messageFrom(err, "Sign-in failed"),
    };
  }

  // The backend wraps the login payload in `data` (createSuccessResponse),
  // unlike /api/auth/me which responds flat — accept both shapes.
  const payload = res.data ?? res;
  if (res.success && payload.token) {
    // A deliberate login SUPERSEDES any impersonation session in this tab.
    //
    // Without this, signing in normally in a tab that had once been used for
    // "Connect as admin" was futile: getToken() prefers the impersonation
    // token in sessionStorage over the login token in localStorage, so the
    // OLD token kept winning the lookup and every authenticated request 401'd
    // while the login itself returned 200 (login sends no token). Because
    // sessionStorage outlives a reload, not even a hard refresh cleared it --
    // the tab had to be closed. Observed live with an impersonation token 7.5
    // hours older than the fresh login sitting next to it.
    clearImpersonationSession();
    // Also ends this browser's PREVIOUS sign-in on the server (best effort).
    await storeNewLoginToken(payload.token);
  }
  return {
    success: res.success,
    user: withDecodedTenant(payload.user, payload.token),
    token: payload.token,
    sessionToken: payload.sessionToken,
    error: res.error,
  };
}

export async function logout(): Promise<void> {
  if (isElectron()) {
    const sessionToken = localStorage.getItem("sessionToken") || "";
    // Some Electron implementations require the sessionToken, but older ones may ignore the arg.
    return getElectronApi().auth.logout(sessionToken);
  }

  // Impersonation-aware: getToken() (used by requestJson) already prefers
  // the impersonation session, so this correctly revokes the IMPERSONATION
  // token's DB session server-side. The bug this guards against: unconditionally
  // clearing localStorage here would wipe the super admin's OWN session —
  // localStorage is shared across every tab of this origin, so a naive
  // `setToken(null)` from inside the impersonation tab would log the super
  // admin out of their own, untouched tab. Only clear whichever session was
  // actually active in THIS tab.
  const impersonating = isImpersonationActive();
  try {
    await requestJson("/api/auth/logout", { method: "POST" });
  } finally {
    if (impersonating) {
      clearImpersonationSession();
    } else {
      setToken(null);
    }
  }
}

export async function me() {
  type MeResult = { success: boolean; user?: ApiUser; error?: string };

  return ipcOrHttp<MeResult>(
    async () => {
      const token = localStorage.getItem("sessionToken") || undefined;
      const res = await getElectronApi().auth.restoreSession(token);
      const out: MeResult = { success: !!res?.success };
      if (res?.user) out.user = res.user;
      if (res?.error) out.error = res.error;
      return out;
    },
    async () => {
      const res = await requestJson<MeResult>("/api/auth/me");
      // /api/auth/me doesn't carry tenantId in its body — decode it from
      // whichever token is currently active (impersonation-aware via
      // getToken()'s precedence), so a page reload doesn't lose it.
      if (res.success && res.user) {
        const user = withDecodedTenant(res.user, getToken());
        if (user) return { ...res, user };
      }
      return res;
    },
  );
}

/**
 * "Signed-in devices" (SESSION_RESILIENCE_AND_DEVICES_PLAN.md Part 2 step 4)
 * — the caller's own active sessions, `is_current` flagged SERVER-SIDE
 * (compared against the caller's own token; the client never holds the
 * material to compute this itself — see `SafeSession`'s doc comment).
 * `token` never appears in this shape on either transport.
 *
 * Named `listUserSessions` (matching `AuthService.listUserSessions`
 * end-to-end), NOT `listSessions` — that name is already taken below by the
 * unrelated Customer Sessions (POS basket) list
 * (`listSessions(limit?, offset?)`); reusing it would be a duplicate
 * declaration, not a namespace clash a caller could resolve.
 *
 * Read: returns the RAW `SafeSession[]` array on both transports, throwing
 * on failure — same shape as `getDatabaseResetPreview` above.
 */
export async function listUserSessions(): Promise<SafeSession[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().auth.listSessions();
      if (!res?.success || !res.data) {
        throw new Error(res?.error ?? "Failed to load sessions");
      }
      return res.data as SafeSession[];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: SafeSession[];
        error?: string;
      }>("/api/auth/sessions");
      if (!res.success || !res.data) {
        throw new Error(res.error ?? "Failed to load sessions");
      }
      return res.data;
    },
  );
}

/**
 * Revoke one of the caller's own sessions, by `id` — never by token, since
 * the client has no token to send for a session that isn't its own. Refused
 * for an id belonging to another user or another tenant
 * (`SessionRepository.deleteByIdForUser`, scoped by id + user_id + tenant_id).
 *
 * Write: returns the `{ success, error? }` envelope untouched (rule 19). The
 * REST route answers HTTP 200 even on a refused revoke, but a role/auth
 * failure ahead of it (401/403) or an unhandled 500 is still a non-2xx, and
 * `requestJson` REJECTS with a plain `{status, message, details}` object on
 * those — NOT an `Error` — so the try/catch here (mirroring `resetDatabase`
 * below) turns that throw back into the envelope instead of letting it
 * escape to the UI as an unhandled rejection. `messageFrom` (not
 * `instanceof Error`) is what actually recovers the real reason.
 */
export async function revokeSession(
  id: number,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().auth.revokeSession(id),
    async () => {
      try {
        return await requestJson<{ success: boolean; error?: string }>(
          `/api/auth/sessions/${id}`,
          { method: "DELETE" },
        );
      } catch (err) {
        return { success: false, error: messageFrom(err, "Revoke failed") };
      }
    },
  );
}

/**
 * "Sign out everywhere else" — revokes every OTHER active session for the
 * caller, leaving the current one (and therefore the caller's own login)
 * intact.
 *
 * Write: returns the `{ success, data?: { revoked }, error? }` envelope
 * untouched (rule 19). Same throw-to-envelope guard as `revokeSession`
 * above — see its comment for why the try/catch and `messageFrom` are both
 * load-bearing here.
 */
export async function revokeOtherSessions(): Promise<{
  success: boolean;
  data?: { revoked: number };
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().auth.revokeOtherSessions(),
    async () => {
      try {
        return await requestJson<{
          success: boolean;
          data?: { revoked: number };
          error?: string;
        }>("/api/auth/sessions/revoke-others", { method: "POST" });
      } catch (err) {
        return { success: false, error: messageFrom(err, "Revoke failed") };
      }
    },
  );
}

// Clients
export type ClientWriteResult = {
  success: boolean;
  id?: number;
  error?: string;
};

export async function createClient(
  payload: CreateClientPayload,
): Promise<ClientWriteResult> {
  if (isElectron()) {
    return (window as any).api.clients.create(payload);
  }
  try {
    // REST createClientSchema wants a boolean whatsapp_opt_in (IPC accepts 0/1)
    const body = {
      ...payload,
      ...(payload.whatsapp_opt_in != null
        ? { whatsapp_opt_in: Boolean(payload.whatsapp_opt_in) }
        : {}),
    };
    // Route wraps in createSuccessResponse ({success, data:{id}})
    const res = await requestJson<
      ClientWriteResult & { data?: { id?: number } }
    >(`/api/clients`, { method: "POST", body });
    const id = res.id ?? res.data?.id;
    return id != null ? { ...res, id } : res;
  } catch (err) {
    const e = err as { message?: string };
    return { success: false, error: e.message ?? "Failed to create client" };
  }
}

/** One client and their debt history, as parsed from the Excel sheet. */
export type ImportedClientPayload = ImportClientDebtsPayload["clients"][number];

export type ImportDebtsResult = {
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
};

/**
 * Bulk-import clients and debt history.
 *
 * The Debts page used to call `window.api.clients.importDebts()` directly,
 * which threw "Cannot read properties of undefined (reading 'clients')" in any
 * browser — the feature had a desktop half and nothing else.
 *
 * Both branches return the SAME `{ success, result }` shape, because the page
 * reads `result.result.clientsCreated` and friends straight out of it.
 */
export async function importClientDebts(
  clients: ImportedClientPayload[],
): Promise<ImportDebtsResult> {
  if (isElectron()) {
    return (window as any).api.clients.importDebts(clients);
  }
  try {
    // REST takes `{ clients }`; IPC takes the bare array. The wrapper exists so
    // the payload can grow options later without breaking the schema.
    const res = await requestJson<
      ImportDebtsResult & { data?: { result?: ImportDebtsResult["result"] } }
    >(`/api/clients/import-debts`, {
      method: "POST",
      body: { clients },
    });
    // Built conditionally rather than assigning `result: undefined`:
    // `exactOptionalPropertyTypes` distinguishes "absent" from "present and
    // undefined", and the IPC branch omits the key entirely on failure.
    const imported = res.data?.result ?? res.result;
    return imported
      ? { success: res.success, result: imported }
      : { success: res.success };
  } catch (err) {
    // requestJson THROWS on non-2xx and its `message` may itself be an object,
    // so unwrap it rather than surfacing "[object Object]" to the user.
    return { success: false, error: messageFrom(err, "Import failed") };
  }
}

export async function updateClient(
  payload: UpdateClientPayload,
): Promise<ClientWriteResult> {
  if (isElectron()) {
    return (window as any).api.clients.update(payload);
  }
  try {
    const { id, ...rest } = payload;
    const body = {
      ...rest,
      ...(rest.whatsapp_opt_in != null
        ? { whatsapp_opt_in: Boolean(rest.whatsapp_opt_in) }
        : {}),
    };
    return await requestJson<ClientWriteResult>(`/api/clients/${id}`, {
      method: "PUT",
      body,
    });
  } catch (err) {
    const e = err as { message?: string };
    return { success: false, error: e.message ?? "Failed to update client" };
  }
}

export async function getClients(search: string): Promise<Client[]> {
  return ipcOrHttp(
    async () => getElectronApi().clients.getAll(search),
    async () => {
      const qs = new URLSearchParams();
      if (search) qs.set("search", search);
      // Route wraps in createSuccessResponse ({success, data:{clients}})
      const res = await requestJson<{
        success: boolean;
        clients?: Client[];
        data?: { clients?: Client[] };
      }>(`/api/clients?${qs.toString()}`);
      return (res.data ?? res).clients ?? [];
    },
  );
}

export async function deleteClient(id: number) {
  return ipcOrHttp(
    async () => getElectronApi().clients.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(`/api/clients/${id}`, {
        method: "DELETE",
      }),
  );
}

// Inventory

/** Appends a scalar query param ONLY when it carries a value — the REST route
 *  rejects an EMPTY param (`?costMin=`) rather than treating it as absent, so
 *  unset filters must be omitted from the query string entirely. */
function setIfPresent(
  qs: URLSearchParams,
  key: string,
  value: string | number | undefined,
): void {
  if (value === undefined) return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return;
    qs.set(key, String(value));
    return;
  }
  if (value === "") return;
  qs.set(key, value);
}

/**
 * Product list. `filters` is applied SERVER-SIDE (SQL) on both transports, so
 * the returned array is already the filtered set.
 *
 * REST takes `category` / `supplier` as REPEATED params (one per selected
 * value), not a comma-joined list.
 */
export async function getProducts(
  search: string = "",
  filters?: ProductListFilters,
) {
  return ipcOrHttp(
    async () => getElectronApi().inventory.getProducts(search, filters),
    async () => {
      const qs = new URLSearchParams();
      if (search) qs.set("search", search);
      if (filters) {
        for (const c of filters.categories ?? []) {
          if (c) qs.append("category", c);
        }
        for (const s of filters.suppliers ?? []) {
          if (s) qs.append("supplier", s);
        }
        setIfPresent(qs, "addedFrom", filters.addedFrom);
        setIfPresent(qs, "addedTo", filters.addedTo);
        setIfPresent(qs, "costMin", filters.costMin);
        setIfPresent(qs, "costMax", filters.costMax);
        setIfPresent(qs, "retailMin", filters.retailMin);
        setIfPresent(qs, "retailMax", filters.retailMax);
        setIfPresent(qs, "profitPctMin", filters.profitPctMin);
        setIfPresent(qs, "profitPctMax", filters.profitPctMax);
        setIfPresent(qs, "stockMin", filters.stockMin);
        setIfPresent(qs, "stockMax", filters.stockMax);
      }
      // Route wraps in createSuccessResponse ({success, data:{products}})
      const res = await requestJson<{
        success: boolean;
        error?: string;
        products?: any[];
        data?: { products?: any[] };
      }>(`/api/inventory/products?${qs.toString()}`);
      // A refused call (a filter bound the core schema rejects, a tenant/auth
      // problem) answers `{success:false}` with HTTP 200. Falling through to
      // `?? []` would render that as "no products match" and hide the error;
      // throwing puts web on the SAME path as desktop, where the IPC handler
      // throws and the caller's catch reports it.
      if (res.success === false) {
        throw new Error(res.error ?? "Failed to load products");
      }
      return (res.data ?? res).products ?? [];
    },
  );
}

/** The curated `product_suppliers` list (Settings-created suppliers,
 *  including ones with no products yet) — the ProductForm supplier datalist
 *  source. NOT the same as `getProductFilterOptions().suppliers`, which is
 *  only names already attached to a listable product: a supplier must be
 *  pickable before it has any products. Reads return the RAW array. */
export async function getProductSuppliers(): Promise<string[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().inventory.getProductSuppliers();
      return Array.isArray(res) ? res : [];
    },
    async () => {
      const res = await requestJson<{ success: boolean; data?: string[] }>(
        "/api/inventory/product-suppliers",
      );
      return Array.isArray(res?.data) ? res.data : [];
    },
  );
}

/** LIRA-143 Phase 5 — Settings manager: id/name/sort_order/is_active/
 *  product_count rows, distinct from the plain-names `getProductSuppliers`
 *  above. Was a raw, unguarded `window.api?.inventory.getProductSuppliersFull()`
 *  call with no REST twin (rule 19a) — the CategoriesManager's supplier tab
 *  silently failed in a real browser. Read: returns the RAW array. */
export async function getProductSuppliersFull(): Promise<
  Array<{
    id: number;
    name: string;
    sort_order: number;
    is_active: number;
    product_count: number;
  }>
> {
  return ipcOrHttp(
    async () => {
      const data = await getElectronApi().inventory.getProductSuppliersFull();
      return data ?? [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: Array<{
          id: number;
          name: string;
          sort_order: number;
          is_active: number;
          product_count: number;
        }>;
      }>("/api/inventory/product-suppliers-full");
      return res.data ?? [];
    },
  );
}

export async function createProductSupplier(
  name: string,
): Promise<{ success: boolean; id?: number; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.createProductSupplier(name),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/inventory/product-suppliers",
        { method: "POST", body: { name } },
      ),
  );
}

export async function updateProductSupplier(
  id: number,
  name: string,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.updateProductSupplier(id, name),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/inventory/product-suppliers/${id}`,
        { method: "PUT", body: { name } },
      ),
  );
}

export async function deleteProductSupplier(
  id: number,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.deleteProductSupplier(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/inventory/product-suppliers/${id}`,
        { method: "DELETE" },
      ),
  );
}

// LIRA-361 — what deleting a supplier would orphan (drives "Merge into…").
export type ProductSupplierImpact = {
  product_count: number;
  ledger_entry_count: number;
  balance_usd: number;
  balance_lbp: number;
};

export async function getProductSupplierImpact(
  id: number,
): Promise<{ success: boolean; data?: ProductSupplierImpact; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.getProductSupplierImpact(id),
    async () =>
      requestJson<{
        success: boolean;
        data?: ProductSupplierImpact;
        error?: string;
      }>(`/api/inventory/product-suppliers/${id}/impact`),
  );
}

export async function mergeProductSupplier(
  payload: MergeProductSupplierPayload,
): Promise<{
  success: boolean;
  data?: { moved_products: number; moved_ledger_entries: number };
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.mergeProductSupplier(payload),
    async () =>
      requestJson<{
        success: boolean;
        data?: { moved_products: number; moved_ledger_entries: number };
        error?: string;
      }>("/api/inventory/product-suppliers/merge", {
        method: "POST",
        body: payload,
      }),
  );
}

/** Distinct category / supplier values across the tenant's products — feeds
 *  the inventory filter dropdowns. Reads return the RAW object shape. */
export async function getProductFilterOptions(): Promise<{
  categories: string[];
  suppliers: string[];
}> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().inventory.getProductFilterOptions();
      return {
        categories: res?.categories ?? [],
        suppliers: res?.suppliers ?? [],
      };
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        categories?: string[];
        suppliers?: string[];
        data?: { categories?: string[]; suppliers?: string[] };
      }>(`/api/inventory/product-filter-options`);
      const payload = res.data ?? res;
      return {
        categories: payload.categories ?? [],
        suppliers: payload.suppliers ?? [],
      };
    },
  );
}

export type ProductWriteResult = {
  success: boolean;
  id?: number;
  error?: string;
  code?: string;
  suggested_barcode?: string;
};

/** Look up a product by its exact barcode (null when no match) — the
 *  ProductForm barcode generator uses this to confirm a candidate barcode is
 *  unused before offering it. Was a raw, optional-chained
 *  `window.api?.inventory?.getProductByBarcode?.()` call with no REST twin
 *  (rule 19a) — silently resolved to `undefined` in a real browser, which
 *  the caller's own catch already treats as "assume unique", so this was a
 *  silent no-op rather than a crash, but it meant the uniqueness check never
 *  actually ran on web. */
export async function getProductByBarcode(
  barcode: string,
): Promise<import("@liratek/core").Product | null> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.getProductByBarcode(barcode),
    async () => {
      const res = await requestJson<{ success: boolean; product?: any }>(
        `/api/inventory/product-by-barcode?barcode=${encodeURIComponent(barcode)}`,
      );
      return res.product ?? null;
    },
  );
}

/** LIRA-225 — single-row product read by id (null when missing or the read
 *  failed). The product edit form's Adjust Stock hand-off
 *  (`ProductList.tsx`'s `handleAdjustFromForm`) uses this instead of
 *  searching the list's current (filtered/searched) `products` array, which
 *  dead-ends when the active filters hide the product being edited. The IPC
 *  channel (`inventory:get-product`) already catches and returns null on a
 *  missing id; the REST branch mirrors that rather than letting a 404
 *  `requestJson` throw propagate to a caller that only expects a value. */
export async function getProductById(
  id: number,
): Promise<import("@liratek/core").Product | null> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.getProduct(id),
    async () => {
      try {
        const res = await requestJson<{ success: boolean; product?: any }>(
          `/api/inventory/products/${id}`,
        );
        return res.product ?? null;
      } catch {
        return null;
      }
    },
  );
}

/**
 * The ONE place the product form payload (`CreateProductPayload`, IPC field
 * names) becomes the REST create body (`createProductSchema`'s names).
 * Exported for its test. `backendApi.createProduct.dualmode.test.ts` walks
 * the form schema's keys and fails if one stops reaching this body — the web
 * create used to drop `warranty_months` here, so a warranty set while
 * creating a product was silently lost in the web app.
 *
 * Not sent: `whish_price` (no handler on either transport reads it) and
 * `image_url` (the REST route has no mapping for it; no caller sends it).
 * A blank barcode is omitted so the server auto-generates one.
 */
export function toRestCreateProductBody(
  payload: CreateProductPayload,
): CreateProductRestBody {
  return {
    name: payload.name,
    category: payload.category,
    ...(payload.barcode ? { barcode: payload.barcode } : {}),
    cost_price_usd: payload.cost_price,
    retail_price_usd: payload.retail_price,
    stock: payload.stock_quantity ?? 0,
    min_stock_threshold: payload.min_stock_level ?? 0,
    supplier: payload.supplier ?? null,
    ...(payload.warranty_months !== undefined
      ? { warranty_months: payload.warranty_months }
      : {}),
    // Supplier stock-intake: same name on both transports — per-entry,
    // only meaningful when `supplier` is set.
    ...(payload.is_old_stock !== undefined
      ? { is_old_stock: payload.is_old_stock }
      : {}),
  };
}

export async function createProduct(
  payload: CreateProductPayload,
): Promise<ProductWriteResult> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.createProduct(payload),
    async () => {
      try {
        // Route wraps in createSuccessResponse ({success, data:{id}})
        const res = await requestJson<
          ProductWriteResult & { data?: { id?: number } }
        >(`/api/inventory/products`, {
          method: "POST",
          body: toRestCreateProductBody(payload),
        });
        const id = res.id ?? res.data?.id;
        return id != null ? { ...res, id } : res;
      } catch (err) {
        // A refusal (incl. DUPLICATE_BARCODE + suggested_barcode) now comes
        // back as HTTP 200 + the envelope above (rule 19c). This catch only
        // sees real HTTP failures (403 role refusal, 5xx, network) —
        // recover the server's message.
        const e = err as { message?: string };
        return {
          success: false,
          error: e.message ?? "Failed to create product",
        };
      }
    },
  );
}

/** `payload` is the product form (rule 21: `UpdateProductPayload` minus the
 *  `id`, which travels as the first argument). The REST PUT passes its body
 *  straight to `InventoryService.updateProduct`, which speaks these same IPC
 *  names, so no translation is needed. */
export async function updateProduct(
  id: number,
  payload: Omit<UpdateProductPayload, "id">,
): Promise<ProductWriteResult> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.updateProduct({ ...payload, id }),
    async () =>
      requestJson<ProductWriteResult>(`/api/inventory/products/${id}`, {
        method: "PUT",
        body: payload,
      }),
  );
}

export async function deleteProduct(id: number): Promise<ProductWriteResult> {
  if (isElectron()) {
    return (window as any).api.inventory.deleteProduct(id);
  }
  return requestJson<ProductWriteResult>(`/api/inventory/products/${id}`, {
    method: "DELETE",
  });
}

/**
 * LIRA-149 — dual-transport twin of `inventory:batch-delete` /
 * `POST /api/inventory/products/batch-delete`. Mirrors
 * `InventoryService.batchDeleteProducts`'s own return shape on both
 * transports (IPC returns it raw; REST returns the SAME envelope,
 * `res.status(200).json(result)` — see backend/src/api/inventory.ts).
 */
export type BatchDeleteProductsResult = {
  success: boolean;
  deleted?: number;
  removed_unit_count?: number;
  removed_unit_imeis?: string[];
  error?: string;
};

export async function batchDeleteProducts(
  ids: number[],
): Promise<BatchDeleteProductsResult> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.batchDelete(ids),
    async () =>
      requestJson<BatchDeleteProductsResult>(
        `/api/inventory/products/batch-delete`,
        { method: "POST", body: { ids } },
      ),
  );
}

/**
 * Inventory grid's multi-select edit — category / min-stock-threshold /
 * supplier / unit for many products in one call. `unit` (`products.unit`, a
 * nullable TEXT column) is wired end-to-end on both transports, the same as
 * `supplier` — see `batchUpdateProductsSchema` in
 * packages/core/src/validators/product.ts.
 */
export type BatchUpdateProductsPayload = CoreBatchUpdateProductsPayload;

export async function batchUpdateProducts(
  payload: BatchUpdateProductsPayload,
): Promise<{ success: boolean; updated: number; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.batchUpdate(payload),
    async () =>
      requestJson<{ success: boolean; updated: number; error?: string }>(
        `/api/inventory/products/batch-update`,
        { method: "POST", body: payload },
      ),
  );
}

export type StockAdjustPayload = CoreStockAdjustPayload;

export type StockAdjustmentEntity = {
  id: number;
  product_id: number;
  delta: number;
  old_quantity: number;
  new_quantity: number;
  reason: string;
  user_id: number | null;
  username: string | null;
  /** Migration v165. Set only when the change was a delivery through
   *  `receiveStock`; null on corrections and on every pre-v165 row, which
   *  never recorded a cost. Third hand-kept copy of this shape (see also
   *  `packages/ui/src/api/types.ts` and `frontend/src/types/electron.d.ts`) —
   *  all three must gain a field together or `ElectronApiAdapter` stops
   *  satisfying `ApiAdapter`. */
  unit_cost_usd: number | null;
  created_at: string;
  updated_at: string;
};

/**
 * LIRA-077: adjust a product's stock (absolute set via `newQuantity`, or a
 * +/- correction via `delta`), always with a `reason` for the
 * `stock_adjustments` audit trail. `userId` is injected server-side (IPC:
 * auth.userId; REST: req.user) — never sent from here (rule 19c).
 */
export async function adjustStock(
  payload: StockAdjustPayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; error?: string }> {
  if (isElectron()) {
    return getElectronApi().inventory.adjustStock(payload);
  }
  try {
    const { id, ...body } = payload;
    return await requestJson<{ success: boolean; error?: string }>(
      `/api/inventory/products/${id}/stock`,
      { method: "POST", idempotencyKey: opts?.idempotencyKey, body },
    );
  } catch (err) {
    const e = err as { message?: string };
    return { success: false, error: e.message ?? "Failed to adjust stock" };
  }
}

/** LIRA-077: adjustment audit history — one product, or the most recent
 *  across all products when productId is omitted. */
export async function getStockAdjustments(
  productId?: number,
): Promise<StockAdjustmentEntity[]> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.getStockAdjustments(productId),
    async () => {
      const qs = new URLSearchParams();
      if (productId != null) qs.set("productId", String(productId));
      const res = await requestJson<{
        success: boolean;
        adjustments?: StockAdjustmentEntity[];
        data?: { adjustments?: StockAdjustmentEntity[] };
      }>(`/api/inventory/stock-adjustments?${qs.toString()}`);
      return (res.data ?? res).adjustments ?? [];
    },
  );
}

/**
 * One row of a product's remaining cost batches — a product can hold stock
 * bought at several different prices (owner report 2026-09-07: 2 iPhones
 * received at $1,300 on top of 2 already held at $1,200, with no way to see
 * the split). Mirrors `StockBatchEntity`
 * (packages/core/src/repositories/StockBatchRepository.ts) field-for-field,
 * hand-kept in sync — NOT imported directly, since `@liratek/core` resolves
 * to browser.ts for Vite and frontend jest and this entity isn't (and
 * needn't be) exported there.
 */
export type StockBatchRow = {
  id: number;
  tenant_id: number;
  product_id: number;
  supplier_id: number | null;
  quantity: number;
  quantity_remaining: number;
  unit_cost_usd: number;
  books_debt: number;
  ledger_entry_id: number | null;
  transaction_id: number | null;
  is_opening: number;
  created_by: number | null;
  created_at: string;
  updated_at: string;
};

/** A product's remaining cost batches, FIFO/oldest-first — mirrors IPC
 *  `inventory:get-open-stock-batches` / REST
 *  `GET /api/inventory/products/:id/stock-batches`
 *  (InventoryService.getOpenStockBatches). Read returns the RAW array on
 *  both transports: REST wraps in `createSuccessResponse({ batches })`,
 *  unwrapped here to match the IPC channel's raw-array shape (same pattern
 *  as getStockAdjustments above). */
export async function getOpenStockBatches(
  productId: number,
): Promise<StockBatchRow[]> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.getOpenStockBatches(productId),
    async () => {
      const res = await requestJson<{
        success: boolean;
        batches?: StockBatchRow[];
        data?: { batches?: StockBatchRow[] };
      }>(`/api/inventory/products/${productId}/stock-batches`);
      return (res.data ?? res).batches ?? [];
    },
  );
}

export async function getLowStockProducts() {
  return ipcOrHttp(
    async () => getElectronApi().inventory.getLowStockProducts(),
    async () => {
      // Web fallback: derive from products list (if min_stock/quantity fields exist).
      const products = await getProducts("");
      return (products || []).filter((p: any) => {
        const qty = Number(p?.quantity ?? p?.stock_quantity ?? p?.stock ?? NaN);
        const min = Number(
          p?.min_stock ?? p?.minimum_stock ?? p?.low_stock_threshold ?? NaN,
        );
        if (!Number.isFinite(qty) || !Number.isFinite(min)) return false;
        return qty <= min;
      });
    },
  );
}

// Sales
export async function getDrafts() {
  if (isElectron()) {
    return (window as any).api.sales.getDrafts();
  }
  const res = await requestJson<{ success: boolean; drafts: any[] }>(
    `/api/sales/drafts`,
  );
  return res.drafts;
}

export async function deleteDraft(
  saleId: number,
): Promise<{ success: boolean; error?: string }> {
  if (isElectron()) {
    return (window as any).api.sales.deleteDraft(saleId);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/sales/drafts/${saleId}`,
    { method: "DELETE" },
  );
}

export type ProcessSaleResult = {
  success: boolean;
  id?: number;
  error?: string;
  /** LIRA-296 P3: `SERIAL_REQUIRED` when a BLOCK category refused it. */
  code?: string;
  /** LIRA-296 P3: notes for the cashier on a sale that went through. */
  warnings?: string[];
};

export async function processSale(
  payload: SaleProcessPayload,
  opts?: WriteOptions,
): Promise<ProcessSaleResult> {
  if (isElectron()) {
    return (window as any).api.sales.process(payload);
  }
  return requestJson<ProcessSaleResult>(`/api/sales/process`, {
    method: "POST",
    idempotencyKey: opts?.idempotencyKey,
    body: payload,
  });
}

export async function getSale(saleId: number) {
  if (isElectron()) {
    return (window as any).api.sales.get(saleId);
  }
  const res = await requestJson<{ success: boolean; sale: any }>(
    `/api/sales/${saleId}`,
  );
  return res.sale;
}

export async function getSaleItems(saleId: number) {
  if (isElectron()) {
    return (window as any).api.sales.getItems(saleId);
  }
  const res = await requestJson<{ success: boolean; items: any[] }>(
    `/api/sales/${saleId}/items`,
  );
  return res.items;
}

/**
 * LIRA-333 (contracts/open-external.md) — open a WhatsApp link OUTSIDE
 * LiraTek. The only place this transport is branched on.
 *
 * Deliberately NOT `ipcOrHttp`: its catch falls back to the HTTP arm, which
 * here would `window.open` inside Electron and create a LiraTek window
 * (FR-016). The desktop arm reports its own failure instead.
 *
 * NOT async: the web arm must reach `window.open` inside the click's
 * synchronous call stack or the browser blocks it as a pop-up. No
 * "noopener" feature string — with it `window.open` always returns null, so
 * every click would read as blocked; the opener is cut by hand instead.
 */
export function openExternalUrl(
  input: OpenExternalUrlInput,
): Promise<{ success: boolean; error?: string }> {
  if (isElectron()) {
    return (async () => {
      try {
        return await getElectronApi().app.openExternal(input);
      } catch (err) {
        return {
          success: false,
          error: messageFrom(err, "The link could not be opened"),
        };
      }
    })();
  }
  if (!openExternalUrlSchema.safeParse(input).success) {
    return Promise.resolve({
      success: false,
      error: OPEN_EXTERNAL_URL_NOT_ALLOWED,
    });
  }
  const tab = window.open(input.url, "_blank");
  if (!tab) return Promise.resolve({ success: false, error: "blocked" });
  try {
    tab.opener = null;
  } catch {
    // cross-origin already: nothing to detach
  }
  return Promise.resolve({ success: true });
}

/** Refund a WHOLE sale (admin only). Was a raw, unguarded
 *  `window.api.sales.refund()` call with no REST twin (rule 19a) — the
 *  SaleDetailModal's refund button silently failed in a real browser.
 *
 *  LIRA-231: `refundLegs` is optional — omit for the default (mirror the
 *  original payment legs verbatim) reversal; pass the operator's chosen
 *  return method(s) — same LIRA-078 contract the Transactions page uses —
 *  to override it. Type derived from `SaleRefundInput` (rule 21). A
 *  session-paid sale is refused server-side regardless of transport.
 *
 *  2026-09-26: `unitExtras` is optional too — the POS "Returned phones"
 *  per-unit defective/warranty-override flags, same shape/type-derivation
 *  as `refundLegs` above.
 *
 *  LIRA-236: `exchangeRate` is optional too — the rate RefundMethodModal was
 *  showing when the operator confirmed a legs override. Only meaningful
 *  alongside `refundLegs` (server validates the override's TOTAL VALUE at
 *  this rate instead of the old per-currency rule); omitted when
 *  `refundLegs` is omitted, matching "today's default behaviour is
 *  unchanged". Type derived straight off `SaleRefundInput` (rule 21) — it is
 *  a real schema field now (`saleRefundSchema`'s `exchangeRate`), not a
 *  hand-added forward declaration. */
export async function refundSale(
  saleId: number,
  refundLegs?: SaleRefundPayload["refundLegs"],
  unitExtras?: SaleRefundPayload["unitExtras"],
  exchangeRate?: SaleRefundPayload["exchangeRate"],
  /** Owner decision 2026-10-07 — refund kept change (type derived from
   *  `saleRefundSchema`, rule 21); rides only when present. */
  keptChange?: SaleRefundPayload["keptChange"],
  /** LIRA-342 — the customer gave change back (type derived from
   *  `saleRefundSchema`, rule 21); rides only when present. */
  addedChange?: SaleRefundPayload["addedChange"],
  opts?: WriteOptions,
  /** LIRA-413 — refund Discount / Extra (`refundAdjustSchema`): the IPC
   *  channel's 7th / 8th positional arguments, or the REST body's
   *  `refundDiscount` / `refundExtra` keys. Rides only when present. */
  adjust?: RefundAdjustInput,
): Promise<{ success: boolean; refundId?: number; error?: string }> {
  if (adjust !== undefined) {
    return ipcOrHttp(
      async () =>
        getElectronApi().sales.refund(
          saleId,
          refundLegs,
          unitExtras,
          exchangeRate,
          keptChange,
          addedChange,
          adjust.refundDiscount ?? undefined,
          adjust.refundExtra ?? undefined,
        ),
      async () =>
        requestJson<{ success: boolean; refundId?: number; error?: string }>(
          `/api/sales/${saleId}/refund`,
          {
            method: "POST",
            idempotencyKey: opts?.idempotencyKey,
            body: {
              refundLegs,
              unitExtras,
              exchangeRate,
              keptChange,
              addedChange,
              refundDiscount: adjust.refundDiscount ?? undefined,
              refundExtra: adjust.refundExtra ?? undefined,
            },
          },
        ),
    );
  }
  return ipcOrHttp(
    async () =>
      addedChange !== undefined
        ? getElectronApi().sales.refund(
            saleId,
            refundLegs,
            unitExtras,
            exchangeRate,
            keptChange,
            addedChange,
          )
        : keptChange !== undefined
          ? getElectronApi().sales.refund(
              saleId,
              refundLegs,
              unitExtras,
              exchangeRate,
              keptChange,
            )
          : getElectronApi().sales.refund(
              saleId,
              refundLegs,
              unitExtras,
              exchangeRate,
            ),
    async () =>
      requestJson<{ success: boolean; refundId?: number; error?: string }>(
        `/api/sales/${saleId}/refund`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body:
            refundLegs ||
            unitExtras ||
            exchangeRate ||
            keptChange ||
            addedChange
              ? addedChange !== undefined
                ? {
                    refundLegs,
                    unitExtras,
                    exchangeRate,
                    keptChange,
                    addedChange,
                  }
                : keptChange !== undefined
                  ? { refundLegs, unitExtras, exchangeRate, keptChange }
                  : { refundLegs, unitExtras, exchangeRate }
              : undefined,
        },
      ),
  );
}

/** Refund a specific line item off a sale, by quantity (admin only). Was a
 *  raw, unguarded `window.api.sales.refundItem()` call with no REST twin
 *  (rule 19a).
 *
 *  LIRA-231: same optional `refundLegs` override as `refundSale`, validated
 *  server-side against THIS ITEM's proportional share of the sale. Type
 *  derived from `SaleRefundItemInput` (rule 21).
 *
 *  2026-09-26: `unitExtras` — same as `refundSale` above, validated
 *  server-side against THIS ITEM's own linked unit(s) only.
 *
 *  LIRA-236: `exchangeRate` — same as `refundSale` above (type derived off
 *  `SaleRefundItemInput` directly, rule 21). */
export async function refundSaleItem(
  saleId: number,
  saleItemId: number,
  refundQuantity: number,
  refundLegs?: SaleRefundItemPayload["refundLegs"],
  unitExtras?: SaleRefundItemPayload["unitExtras"],
  exchangeRate?: SaleRefundItemPayload["exchangeRate"],
  /** Owner decision 2026-10-07 — refund kept change (type derived from
   *  `saleRefundItemSchema`, rule 21); rides only when present, so every
   *  existing call is unchanged. */
  keptChange?: SaleRefundItemPayload["keptChange"],
  opts?: WriteOptions,
  /** LIRA-413 — refund Discount / Extra (`refundAdjustSchema`); rides only
   *  when present. */
  adjust?: RefundAdjustInput,
): Promise<{ success: boolean; refundId?: number; error?: string }> {
  if (adjust !== undefined) {
    return ipcOrHttp(
      async () =>
        getElectronApi().sales.refundItem(
          saleId,
          saleItemId,
          refundQuantity,
          refundLegs,
          unitExtras,
          exchangeRate,
          keptChange,
          adjust.refundDiscount ?? undefined,
          adjust.refundExtra ?? undefined,
        ),
      async () =>
        requestJson<{ success: boolean; refundId?: number; error?: string }>(
          `/api/sales/${saleId}/refund-item`,
          {
            method: "POST",
            idempotencyKey: opts?.idempotencyKey,
            body: {
              saleItemId,
              refundQuantity,
              refundLegs,
              unitExtras,
              exchangeRate,
              ...(keptChange !== undefined ? { keptChange } : {}),
              refundDiscount: adjust.refundDiscount ?? undefined,
              refundExtra: adjust.refundExtra ?? undefined,
            },
          },
        ),
    );
  }
  return ipcOrHttp(
    async () =>
      keptChange !== undefined
        ? getElectronApi().sales.refundItem(
            saleId,
            saleItemId,
            refundQuantity,
            refundLegs,
            unitExtras,
            exchangeRate,
            keptChange,
          )
        : getElectronApi().sales.refundItem(
            saleId,
            saleItemId,
            refundQuantity,
            refundLegs,
            unitExtras,
            exchangeRate,
          ),
    async () =>
      requestJson<{ success: boolean; refundId?: number; error?: string }>(
        `/api/sales/${saleId}/refund-item`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: {
            saleItemId,
            refundQuantity,
            refundLegs,
            unitExtras,
            exchangeRate,
            ...(keptChange !== undefined ? { keptChange } : {}),
          },
        },
      ),
  );
}

/** LIRA-147 — admin-only "Undo refund" for a standalone per-item refund.
 *  `refundTransactionId` is the REFUND row's own transaction id —
 *  everything else the undo needs is read back server-side from that row's
 *  own metadata. Type derived from `SaleUndoItemRefundInput` (rule 21). */
export async function undoItemRefund(
  refundTransactionId: SaleUndoItemRefundInput["refundTransactionId"],
  opts?: WriteOptions,
): Promise<{ success: boolean; undoId?: number; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().sales.undoItemRefund(refundTransactionId),
    async () =>
      requestJson<{ success: boolean; undoId?: number; error?: string }>(
        `/api/sales/undo-item-refund`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: { refundTransactionId },
        },
      ),
  );
}

/** LIRA-231 — POS refund preview leg. Mirrors
 *  `frontend/src/features/audit/cashFlow.ts`'s `TransactionPaymentLeg` —
 *  each layer of the dual-mode stack keeps its own small DTO rather than
 *  cross-importing a feature-level type into the api layer (same pattern as
 *  `RefundLegOverride` below). */
export interface SaleRefundPreviewLeg {
  direction: "in" | "out";
  amount: number;
  signed_amount: number;
  currency_code: string;
  method: string;
  drawer_name?: string;
}

/** LIRA-236 — provenance of a refund preview's `bookedRate` (the default
 *  rate RefundMethodModal opens with): the sale's/transaction's own
 *  recorded rate, or the day's rate when nothing was recorded ("fallback").
 *  ONE definition (rule 14), reused by every refund preview's return type
 *  below and by `SessionItemRefundPreviewState.bookedRateSource` in
 *  `useSessionItemRefund.ts`. */
export type BookedRateSource = "sale" | "transaction" | "fallback";

/**
 * LIRA-231 — POS refund preview (both "Refund Sale" and "Refund item"
 * buttons): the sale's (or, with `item`, one item's proportional share of
 * the sale's) own customer-facing payment legs, for RefundMethodModal's
 * pre-fill, plus whether the sale is session-linked (both POS refund
 * buttons are blocked server-side for a session-paid sale).
 *
 * LIRA-232 round-2 review (finding 1) — when `sessionLinked` is true, the
 * preview ALSO carries `sessionId`/`sessionTransactionId`: the basket the
 * sale belongs to, and the unified SALE transaction that is the basket
 * member. SaleDetailModal reads these directly instead of a separate
 * `getTransactionBySource` + `getSessionForTransaction` round trip — that
 * two-hop lookup resolved the member via "newest ACTIVE row for this
 * source", which breaks after the FIRST item refund (the newest active row
 * becomes the REFUND, not the SALE). Both fields are optional so the
 * pre-existing (non-session) shape is unchanged.
 *
 * LIRA-236 — `bookedRate`/`bookedRateSource` are the popup's default rate +
 * its provenance (a concurrent core change; forward-declared here per rule
 * 21 — undefined at runtime until core's `TransactionRepository`/
 * `SalesRepository` preview methods add them, harmless in the meantime since
 * SaleDetailModal falls back to `sale.exchange_rate_snapshot` either way).
 */
export async function getSaleRefundPreview(
  saleId: number,
  item?: { saleItemId: number; refundQuantity: number },
): Promise<{
  success: boolean;
  legs?: SaleRefundPreviewLeg[];
  sessionLinked?: boolean;
  sessionId?: number;
  sessionTransactionId?: number;
  bookedRate?: number;
  bookedRateSource?: BookedRateSource;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().sales.getRefundPreview(saleId, item),
    async () => {
      const query = new URLSearchParams();
      if (item) {
        query.set("saleItemId", String(item.saleItemId));
        query.set("refundQuantity", String(item.refundQuantity));
      }
      const qs = query.toString();
      return requestJson<{
        success: boolean;
        legs?: SaleRefundPreviewLeg[];
        sessionLinked?: boolean;
        sessionId?: number;
        sessionTransactionId?: number;
        bookedRate?: number;
        bookedRateSource?: BookedRateSource;
        error?: string;
      }>(`/api/sales/${saleId}/refund-preview${qs ? `?${qs}` : ""}`);
    },
  );
}

/** Edit non-financial metadata (walk-in name/phone, note) on a sale row (the
 *  SaleDetailModal's inline customer-rename edit). Was a raw, unguarded
 *  `window.api.sales.updateMetadata()` call with no REST twin (rule 19a). */
export async function updateSaleMetadata(
  data: SaleUpdateMetadataPayload,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().sales.updateMetadata(data),
    async () =>
      requestJson<{ success: boolean; data?: unknown; error?: string }>(
        `/api/sales/update-metadata`,
        { method: "POST", body: data },
      ),
  );
}

// Debts
export async function getDebtors() {
  if (isElectron()) {
    return (window as any).api.debt.getDebtors();
  }
  const res = await requestJson<{ success: boolean; debtors: any[] }>(
    `/api/debts/debtors`,
  );
  return res.debtors;
}

export async function getClientDebtHistory(clientId: number) {
  if (isElectron()) {
    return (window as any).api.debt.getClientHistory(clientId);
  }
  const res = await requestJson<{ success: boolean; history: any[] }>(
    `/api/debts/clients/${clientId}/history`,
  );
  return res.history;
}

/** LIRA-330 — every client's debt history in one call (Accounts export). */
export async function getAllDebtHistory(): Promise<DebtLedgerEntity[]> {
  return ipcOrHttp(
    async () => getElectronApi().debt.getAllHistory(),
    async () =>
      (
        await requestJson<{ success: boolean; history: DebtLedgerEntity[] }>(
          `/api/debts/history`,
        )
      ).history,
  );
}

export async function getClientDebtTotal(clientId: number) {
  return ipcOrHttp(
    async () => getElectronApi().debt.getClientTotal(clientId),
    async () => {
      const res = await requestJson<{ success: boolean; total: number }>(
        `/api/debts/clients/${clientId}/total`,
      );
      return res.total;
    },
  );
}

// LIRA-304 — a client's open debt items (repayment picker + "Goes to"
// preview). Read → raw array, both transports.
export async function getOpenDebtItems(
  clientId: number,
): Promise<OpenDebtItem[]> {
  return ipcOrHttp(
    async () =>
      (await getElectronApi().debt.getOpenItems(clientId)) as OpenDebtItem[],
    async () => {
      const res = await requestJson<{
        success: boolean;
        items?: OpenDebtItem[];
        error?: string;
      }>(`/api/debts/clients/${clientId}/open-items`);
      return res.items ?? [];
    },
  );
}

// LIRA-347 — one month of a client's debt items for the settle calendar
// (rows by shop day + the account lines). Read → raw object, both
// transports. The month is the shop's month; the server works out each
// row's shop day from the request's own zone (rule 27).
export async function getDebtMonthRows(
  clientId: number,
  month: string,
): Promise<DebtMonthRows> {
  return ipcOrHttp(
    async () =>
      (await getElectronApi().debt.getMonthRows({
        clientId,
        month,
      })) as DebtMonthRows,
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: DebtMonthRows;
        error?: string;
      }>(
        `/api/debts/clients/${clientId}/month-rows?month=${encodeURIComponent(month)}`,
      );
      if (!res.success || !res.data) {
        throw new Error(res.error ?? "Failed to load the month");
      }
      return res.data;
    },
  );
}

export async function addRepayment(
  payload: AddRepaymentPayload,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.debt.addRepayment(payload);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/debts/repayments`,
    { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
  );
}

// Standalone debt write-off (CQ-10, admin-only) — pure forgiveness, no cash
// movement. Envelope { success, id?, error? }.
// Payload derived from core's debtWriteOffSchema (rule 21) — validated
// identically on both IPC and REST; no per-transport field translation.
export async function debtWriteOff(
  payload: DebtWriteOffPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().debt.writeOff(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/debts/write-off`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Per-currency raw client balance ({success, data:{balance_usd, balance_lbp}}).
export async function getClientBalance(clientId: number) {
  return ipcOrHttp(
    async () => getElectronApi().debt.getClientBalance(clientId),
    async () =>
      requestJson<{
        success: boolean;
        data?: { balance_usd: number; balance_lbp: number };
        error?: string;
      }>(`/api/debts/clients/${clientId}/balance`),
  );
}

// Cash out a client's prepaid credit (drawer OUT).
export async function debtCashOut(
  payload: DebtCashOutPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().debt.cashOut(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/debts/cash-out`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Manual till-moving account credit/debt entry.
export async function debtAccountEntry(
  payload: DebtAccountEntryPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().debt.addAccountEntry(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/debts/account-entry`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Consume a client's prepaid credit balance (mirrors IPC "debt:use-credit" /
// DebtService.useCredit). CQ-9: no REST route existed for this before; zero
// frontend call sites today (grepped — nothing calls
// window.api.debt.useCredit), added for transport parity ahead of a caller.
export async function debtUseCredit(
  payload: DebtUseCreditPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().debt.useCredit(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/debts/use-credit`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Edit a debt_ledger row's note (mirrors IPC channel "debts:update-metadata",
// exposed at window.api.debt.updateMetadata — note the singular/plural
// SPLIT between the `debt` namespace and its `debts:*` channel name, verified
// against electron-app/preload.ts). CQ-9: no REST route existed for this
// before; zero frontend call sites today (grepped — nothing calls
// window.api.debt.updateMetadata), added for transport parity ahead of a
// caller.
export async function debtUpdateMetadata(payload: DebtUpdateMetadataPayload) {
  return ipcOrHttp(
    async () => getElectronApi().debt.updateMetadata(payload),
    async () =>
      requestJson<{ success: boolean; data?: any; error?: string }>(
        `/api/debts/update-metadata`,
        { method: "POST", body: payload },
      ),
  );
}

// Partners (config CRUD + partner_ledger money writes).
// Reads mirror the IPC handlers' RAW return shape (array / statement object);
// writes return the { success, data? } envelope.
export async function partnersGetAll(includeInactive = false) {
  return ipcOrHttp(
    async () => getElectronApi().partners.getAll(includeInactive),
    async () => {
      const res = await requestJson<{ success: boolean; partners: any[] }>(
        `/api/partners?includeInactive=${includeInactive}`,
      );
      return res.partners;
    },
  );
}

export async function partnersGetById(id: number) {
  return ipcOrHttp(
    async () => getElectronApi().partners.getById(id),
    async () => {
      const res = await requestJson<{ success: boolean; partner?: any }>(
        `/api/partners/${id}`,
      );
      return res.partner;
    },
  );
}

export async function partnersGetAllBalances(includeInactive = false) {
  return ipcOrHttp(
    async () => getElectronApi().partners.getAllBalances(includeInactive),
    async () => {
      const res = await requestJson<{ success: boolean; balances: any[] }>(
        `/api/partners/balances?includeInactive=${includeInactive}`,
      );
      return res.balances;
    },
  );
}

export async function partnersGetBalance(partnerId: number) {
  return ipcOrHttp(
    async () => getElectronApi().partners.getBalance(partnerId),
    async () => {
      const res = await requestJson<{ success: boolean; balance?: any }>(
        `/api/partners/${partnerId}/balance`,
      );
      return res.balance;
    },
  );
}

export async function partnersGetLedger(
  partnerId: number,
  filters?: LedgerFilters,
) {
  return ipcOrHttp(
    async () => getElectronApi().partners.getLedger(partnerId, filters),
    async () => {
      const qs = new URLSearchParams();
      if (filters?.startDate) qs.set("startDate", filters.startDate);
      if (filters?.endDate) qs.set("endDate", filters.endDate);
      if (filters?.type) qs.set("type", filters.type);
      if (filters?.mode) qs.set("mode", filters.mode);
      if (filters?.provider) qs.set("provider", filters.provider);
      if (filters?.direction) qs.set("direction", filters.direction);
      if (filters?.group) qs.set("group", filters.group);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const res = await requestJson<{ success: boolean; statement?: any }>(
        `/api/partners/${partnerId}/ledger${suffix}`,
      );
      return res.statement;
    },
  );
}

export async function partnersCreate(payload: PartnerCreatePayload) {
  return ipcOrHttp(
    async () => getElectronApi().partners.create(payload),
    async () =>
      requestJson<{ success: boolean; data?: any; error?: string }>(
        `/api/partners`,
        { method: "POST", body: payload },
      ),
  );
}

export async function partnersUpdate(
  id: number,
  payload: PartnerUpdatePayload,
) {
  return ipcOrHttp(
    async () => getElectronApi().partners.update(id, payload),
    async () =>
      requestJson<{ success: boolean; data?: any; error?: string }>(
        `/api/partners/${id}`,
        { method: "PUT", body: payload },
      ),
  );
}

export async function partnersDeactivate(id: number) {
  return ipcOrHttp(
    async () => getElectronApi().partners.deactivate(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/partners/${id}/deactivate`,
        { method: "POST" },
      ),
  );
}

export async function partnersActivate(id: number) {
  return ipcOrHttp(
    async () => getElectronApi().partners.activate(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/partners/${id}/activate`,
        { method: "POST" },
      ),
  );
}

export async function partnersRecordTransaction(
  payload: PartnerRecordTransactionPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().partners.recordTransaction(payload),
    async () =>
      requestJson<{ success: boolean; data?: any; error?: string }>(
        `/api/partners/transactions`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Payload derived from the core partnerSettleSchema (rule 21).
export async function partnersSettle(
  payload: PartnerSettleInput,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().partners.settle(payload),
    async () =>
      requestJson<{ success: boolean; data?: any; error?: string }>(
        `/api/partners/settle`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// LIRA-346 — settle partners by day. The three calendar reads return the
// RAW rows array on both transports; the write returns the envelope.
// `PartnerSettleRow` amounts are signed: + the partner owes the shop.
export async function partnersGetSettleOpenRows(
  partnerId: number,
): Promise<PartnerSettleRow[]> {
  return ipcOrHttp(
    async () => getElectronApi().partners.getSettleOpenRows(partnerId),
    async () => {
      const res = await requestJson<{
        success: boolean;
        rows?: PartnerSettleRow[];
      }>(`/api/partners/${partnerId}/settle-open-rows`);
      return res.rows || [];
    },
  );
}

export async function partnersGetSettleMonthRows(
  partnerId: number,
  month: string,
): Promise<PartnerSettleRow[]> {
  return ipcOrHttp(
    async () => getElectronApi().partners.getSettleMonthRows(partnerId, month),
    async () => {
      const qs = new URLSearchParams({ month });
      const res = await requestJson<{
        success: boolean;
        rows?: PartnerSettleRow[];
      }>(`/api/partners/${partnerId}/settle-month-rows?${qs.toString()}`);
      return res.rows || [];
    },
  );
}

export async function partnersGetSettleDayDetail(
  partnerId: number,
  day: string,
): Promise<PartnerDayDetailRow[]> {
  return ipcOrHttp(
    async () => getElectronApi().partners.getSettleDayDetail(partnerId, day),
    async () => {
      const qs = new URLSearchParams({ day });
      const res = await requestJson<{
        success: boolean;
        rows?: PartnerDayDetailRow[];
      }>(`/api/partners/${partnerId}/settle-day-detail?${qs.toString()}`);
      return res.rows || [];
    },
  );
}

// Payload derived from the core partnerSettleDaysSchema (rule 21).
export async function partnersSettleDays(
  payload: PartnerSettleDaysPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().partners.settleDays(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/partners/settle-days`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Standalone partner write-off (CQ-10, admin-only) — we forgive what the
// partner owes us. Envelope { success, id?, error? }.
export async function partnerWriteOff(
  payload: PartnerWriteOffPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().partners.writeOff(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/partners/write-off`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Vouchers (gift cards) — config CRUD; all channels return the service
// envelope directly ({ success, voucher?/vouchers?, error? }).
// `day` on both reads below is the CLIENT's own local calendar day
// (`YYYY-MM-DD`, e.g. `localDay()`) — the server can't be trusted to know the
// shop's timezone (web runs on a UTC Fly machine, the shop is Beirut UTC+3),
// so an expired-today voucher would otherwise read pending/expired up to 3h
// out of step with the shop. See `VoucherRepository.withEffectiveStatus`.
export async function vouchersGetAll(
  filters?: {
    status?: string;
    clientId?: number;
  },
  day?: string,
) {
  return ipcOrHttp(
    async () => getElectronApi().vouchers.getAll(filters, day),
    async () => {
      const qs = new URLSearchParams();
      if (filters?.status) qs.set("status", filters.status);
      if (filters?.clientId != null)
        qs.set("clientId", String(filters.clientId));
      if (day) qs.set("day", day);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return requestJson<{
        success: boolean;
        vouchers?: any[];
        error?: string;
      }>(`/api/vouchers${suffix}`);
    },
  );
}

export async function vouchersCreate(
  payload: VoucherCreatePayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().vouchers.create(payload),
    async () =>
      requestJson<{ success: boolean; voucher?: any; error?: string }>(
        `/api/vouchers`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

export async function vouchersValidate(code: string, day?: string) {
  return ipcOrHttp(
    async () => getElectronApi().vouchers.validate(code, day),
    async () =>
      requestJson<{ success: boolean; voucher?: any; error?: string }>(
        `/api/vouchers/validate`,
        { method: "POST", body: { code, day } },
      ),
  );
}

// LIRA-339: `data` = refund legs / rate / shop day (core voucherCancelSchema,
// rule 21). Omitted → the server refunds the cash part in cash.
export async function vouchersCancel(
  id: number,
  data?: VoucherCancelPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().vouchers.cancel(id, data),
    async () =>
      requestJson<{ success: boolean; voucher?: any; error?: string }>(
        `/api/vouchers/${id}/cancel`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data ?? {},
        },
      ),
  );
}

// Exchange
export async function getExchangeRates() {
  return ipcOrHttp(
    async () => getElectronApi().rates.list(),
    async () => {
      const res = await requestJson<{ success: boolean; rates: any[] }>(
        `/api/exchange/rates`,
      );
      return res.rates;
    },
  );
}

export async function getCurrenciesList() {
  return ipcOrHttp(
    async () => getElectronApi().currencies.list(),
    async () => {
      const res = await requestJson<{ success: boolean; currencies: any[] }>(
        `/api/exchange/currencies`,
      );
      return res.currencies;
    },
  );
}

/** `opts.all` — every row instead of the latest 50 (History window). */
export async function getExchangeHistory(
  limit?: number,
  opts?: { all?: boolean },
) {
  if (isElectron()) {
    // Electron preload exposes getExchangeHistory() without limit
    return (window as any).api.exchange.getHistory(opts);
  }
  const qs = new URLSearchParams();
  if (limit) qs.set("limit", String(limit));
  if (opts?.all) qs.set("all", "1");
  const res = await requestJson<{ success: boolean; history: any[] }>(
    `/api/exchange/history?${qs.toString()}`,
  );
  return res.history;
}

export async function addExchangeTransaction(
  payload: ExchangeSubmitPayload,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.exchange.addTransaction(payload);
  }
  // EXCHANGE_LOT_SETTLEMENT.md "Named follow-up" F3: the REST route now
  // validates against exchangeSubmitSchema — the same full leg-based
  // contract the IPC handler uses — and calls
  // ExchangeService.addDirectTransaction, so the payload the form already
  // built (leg1/leg2 rates, profits, viaCurrency, payments, ...) travels
  // through unchanged. No more field-stripping, no more server-side rate
  // recompute.
  return requestJson<{
    success: boolean;
    id?: number;
    error?: string;
    // Server-authoritative final transactions.profit_usd — always present
    // on success; the session-link profit stamp must prefer this over both
    // realizedProfitUsd and the client's own pre-submit total.
    bookedProfitUsd?: number;
    realizedProfitUsd?: number;
    lotCoveredQty?: number;
    lotMarketQty?: number;
  }>(`/api/exchange/transactions`, {
    method: "POST",
    idempotencyKey: opts?.idempotencyKey,
    body: payload,
  });
}

// Edit non-financial metadata (client name / note) on an exchange row — the
// History modal's inline edit (EXCHANGE_LOT_SETTLEMENT.md Phase 5). Was the
// last raw, unguarded `window.api.exchange.updateMetadata()` call in the
// Exchange feature (rule 19a) — no REST twin existed, so editing a history
// row's metadata silently failed in a real browser.
export async function updateExchangeMetadata(
  payload: UpdateExchangeMetadataPayload,
) {
  return ipcOrHttp(
    async () => getElectronApi().exchange.updateMetadata(payload),
    async () =>
      requestJson<{ success: boolean; data?: any; error?: string }>(
        `/api/exchange/update-metadata`,
        { method: "POST", body: payload },
      ),
  );
}

// Expenses
export async function getTodayExpenses() {
  if (isElectron()) {
    return (window as any).api.expenses.getToday();
  }
  const res = await requestJson<{ success: boolean; expenses: any[] }>(
    `/api/expenses/today`,
  );
  return res.expenses;
}

/** Every listed expense, any day — the History window's rows. */
export async function getExpenseHistory(): Promise<ExpenseListRow[]> {
  return ipcOrHttp(
    async () => getElectronApi().expenses.getHistory(),
    async () =>
      (
        await requestJson<{ success: boolean; expenses: ExpenseListRow[] }>(
          `/api/expenses/history`,
        )
      ).expenses,
  );
}

/** Manual expense — payload is core's createExpenseSchema input (rule 21):
 *  the bill, the cash lines (IN = handed, OUT = change back) and the
 *  not-returned claim, ONE shape for both transports (rule 22). */
export async function addExpense(
  payload: CreateExpenseRequest,
  opts?: WriteOptions,
): Promise<{ success: boolean; id?: number; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().expenses.add(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/expenses`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

export async function deleteExpense(id: number) {
  if (isElectron()) {
    return (window as any).api.expenses.delete(id);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/expenses/${id}`,
    { method: "DELETE" },
  );
}

// LIRA-262 — record that the shop used one of its own items (inventory
// product, or a Katsh / iPick / Whish App catalog item) as an expense at
// cost; no cash moves. Payload type is core's schema input (rule 21) — no
// amount, the server derives the cost. Returns the write envelope.
export async function addStockExpense(
  payload: CreateStockExpenseInput,
  opts?: WriteOptions,
): Promise<{ success: boolean; id?: number; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().expenses.addStockUse(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/expenses/stock-use`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Edit non-financial metadata (description/category/note) on an expense row
// (the History modal's inline edit). Was a raw, unguarded
// `window.api.expenses.updateMetadata()` call with no REST twin (rule 19a) —
// editing a history row's metadata silently failed in a real browser.
export async function updateExpenseMetadata(
  data: ExpenseUpdateMetadataPayload,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().expenses.updateMetadata(data),
    async () =>
      requestJson<{ success: boolean; data?: unknown; error?: string }>(
        `/api/expenses/update-metadata`,
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

// Dashboard
export async function getDashboardStats() {
  return ipcOrHttp(
    async () => getElectronApi().dashboard.getStats(),
    async () => {
      const res = await requestJson<{ success: boolean; stats: any }>(
        `/api/dashboard/stats`,
      );
      return res.stats;
    },
  );
}

/**
 * DC-10 (OWNER_NOTES_2026-09-21.md §7.2, rule 27): `clientDay` is the day
 * this rolling-30-day chart window ENDS on. Defaults to the browser's own
 * `localDay()` — the frontend's clock, not the server's (the web backend
 * has no idea what timezone the tenant is in) — so every EXISTING caller of
 * `getProfitSalesChart(type)` keeps working unchanged while still supplying
 * a correct, client-derived day on both transports.
 */
export async function getProfitSalesChart(
  type: "Sales" | "Profit",
  clientDay: string = localDay(),
): Promise<ChartDataPoint[]> {
  return ipcOrHttp(
    async () => getElectronApi().dashboard.getProfitSalesChart(type, clientDay),
    async () => {
      const qs = new URLSearchParams({ type, client_day: clientDay });
      const res = await requestJson<{
        success: boolean;
        chart: ChartDataPoint[];
        error?: string;
      }>(`/api/dashboard/chart?${qs.toString()}`);
      // DC7-WEB (round-1 review, OWNER_NOTES_2026-09-21.md §7.1): the
      // `/chart` route now returns HTTP 200 `{success:false,error}` instead
      // of letting a thrown DatabaseError become an uncaught 500 (rule 19c
      // envelope parity with the IPC channel, which has no try/catch of its
      // own and simply rejects on the same failure). Returning `res.chart`
      // unconditionally used to resolve to `undefined` on that failure —
      // `Array.isArray` then silently skips it in Dashboard.tsx's
      // `loadData`, so the chart widget was never flagged even though IPC
      // rejects on the identical failure. Throwing here restores parity:
      // both transports now reject on a chart-load failure, so DC-7's
      // `Promise.allSettled` surfaces it the same way on desktop and web.
      if (!res.success) {
        throw new Error(res.error || "Failed to load chart data");
      }
      return res.chart;
    },
  );
}

export async function getTodaysSales(date?: string) {
  return ipcOrHttp(
    async () => getElectronApi().sales.getTodaysSales(date),
    async () => {
      const qs = date ? `?date=${encodeURIComponent(date)}` : "";
      const res = await requestJson<{ success: boolean; sales: any[] }>(
        `/api/dashboard/todays-sales${qs}`,
      );
      return res.sales;
    },
  );
}

/**
 * LIRA-296 SF-2 — completed/refunded sales between two shop days
 * (inclusive). Desktop: IPC `sales:get-by-date-range`; web: `GET
 * /api/sales/by-date-range`. Read: returns the raw row array; a refusal
 * throws. Payload type derived from core's `salesDateRangeSchema` (rule 21).
 */
/** One row of {@link getSalesByDateRange} — the IPC channel's declared row. */
export type SalesDateRangeRow = Awaited<
  ReturnType<Window["api"]["sales"]["getByDateRange"]>
>[number];

export async function getSalesByDateRange(
  range: SalesDateRangeInput,
): Promise<SalesDateRangeRow[]> {
  return ipcOrHttp(
    async () => {
      const rows = await getElectronApi().sales.getByDateRange(
        range.from,
        range.to,
      );
      return Array.isArray(rows) ? rows : [];
    },
    async () => {
      const qs = new URLSearchParams({ from: range.from, to: range.to });
      const res = await requestJson<{
        success: boolean;
        data?: SalesDateRangeRow[];
        error?: string;
      }>(`/api/sales/by-date-range?${qs.toString()}`);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load sales for the range");
      }
      return res.data ?? [];
    },
  );
}

export async function getDrawerBalances() {
  return ipcOrHttp(
    async () => getElectronApi().dashboard.getDrawerBalances(),
    async () => {
      const res = await requestJson<{ success: boolean; balances: any }>(
        `/api/dashboard/drawer-balances`,
      );
      return res.balances;
    },
  );
}

export async function getDebtSummary() {
  return ipcOrHttp(
    async () => getElectronApi().debt.getSummary(),
    async () => {
      const res = await requestJson<{ success: boolean; debt: any }>(
        `/api/dashboard/debt-summary`,
      );
      return res.debt;
    },
  );
}

export async function getInventoryStockStats() {
  return ipcOrHttp(
    async () => getElectronApi().inventory.getStockStats(),
    async () => {
      const res = await requestJson<{ success: boolean; stats: any }>(
        `/api/dashboard/inventory-stock-stats`,
      );
      return res.stats;
    },
  );
}

/**
 * DC-11 (OWNER_NOTES_2026-09-21.md §7.2) — the "Net Profit — last 30 days"
 * tile. Same rule-27 default as `getProfitSalesChart` above: `clientDay`
 * defaults to the browser's own `localDay()` so an existing no-arg caller
 * keeps working while still supplying a correct, client-derived day.
 */
export async function getNetProfitLast30Days(
  clientDay: string = localDay(),
): Promise<NetProfitWindowResult> {
  return ipcOrHttp(
    async () => getElectronApi().dashboard.getNetProfitLast30Days(clientDay),
    async () => {
      const qs = new URLSearchParams({ client_day: clientDay });
      const res = await requestJson<{
        success: boolean;
        netProfit?: NetProfitWindowResult;
        error?: string;
      }>(`/api/dashboard/net-profit-last-30-days?${qs.toString()}`);
      if (!res.success || !res.netProfit) {
        throw new Error(res.error || "Failed to load net profit");
      }
      return res.netProfit;
    },
  );
}

export async function getDrawerNames(): Promise<string[]> {
  return ipcOrHttp(
    async () => getElectronApi().financial.getDrawerNames(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        drawerNames: string[];
      }>(`/api/dashboard/drawer-names`);
      return res.drawerNames;
    },
  );
}

// Settings
export async function getAllSettings() {
  return ipcOrHttp(
    async () => getElectronApi().settings.getAll(),
    async () => {
      const res = await requestJson<{ success: boolean; settings: any[] }>(
        `/api/settings`,
      );
      return res.settings;
    },
  );
}

export async function getSetting(key: string) {
  return ipcOrHttp(
    async () => {
      const all = await getElectronApi().settings.getAll();
      return all.find((s: any) => s.key_name === key) ?? null;
    },
    async () => {
      const res = await requestJson<{ success: boolean; setting: any }>(
        `/api/settings/${key}`,
      );
      return res.setting;
    },
  );
}

export async function updateSetting(key: string, value: string) {
  return ipcOrHttp(
    async () => getElectronApi().settings.update(key, value),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/settings/${key}`,
        {
          method: "PUT",
          body: { value },
        },
      ),
  );
}

// Recharge
export async function getRechargeStock() {
  if (isElectron()) {
    return (window as any).api.recharge.getStock();
  }
  const res = await requestJson<{ success: boolean; stock: any }>(
    `/api/recharge/stock`,
  );
  return res.stock;
}

export type RechargeHistoryEntry = {
  id: number;
  carrier: string;
  recharge_type: string;
  amount: number;
  cost: number;
  price: number;
  default_price_to_client: number | null;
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
  // LIRA-131: mirrors RechargeEntity — now projected by
  // RechargeRepository.getColumns(). Kept here for type completeness (rule
  // 12) even though this passthrough doesn't strip properties at runtime.
  is_refunded?: number;
  refunded_at?: string | null;
};

// MTC/Alfa recharge history for the history tab (Recharge/index.tsx's
// `loadRechargeHistory`). LIRA-103: was a raw, unguarded
// `window.api.recharge.getHistory()` call with no REST twin, so in the
// browser it threw before `setRechargeHistory` ever ran, silently yielding
// an empty history list (wrapped in try/catch, so no crash — just no data).
/** `opts.all` — every row instead of the latest 100 (History window). */
export async function getRechargeHistory(
  provider: "MTC" | "Alfa",
  opts?: { all?: boolean },
): Promise<RechargeHistoryEntry[]> {
  if (isElectron()) {
    return (window as any).api.recharge.getHistory(provider, opts);
  }
  const res = await requestJson<{
    success: boolean;
    history: RechargeHistoryEntry[];
  }>(
    `/api/recharge/history?provider=${encodeURIComponent(provider)}${opts?.all ? "&all=1" : ""}`,
  );
  return res.history;
}

export type RechargeCurrencyStat = {
  currency: string;
  commission: number;
  count: number;
};

export type RechargeTodayStats = {
  count: number;
  profit_usd: number;
  profit_lbp: number;
  byCurrency: RechargeCurrencyStat[];
};

// LIRA-250 follow-up — today's MTC/Alfa sales count/profit for the Recharge
// page's Count/Profit + Total Profit cards (Recharge/index.tsx). Types are
// the frontend twin of `@liratek/core`'s `RechargeTodayStats`/
// `RechargeCurrencyStat` (`RechargeRepository.getTodayStats`) — not imported
// directly since this is a plain read shape, not a Zod-schema input (rule 21
// applies to WRITE payloads; a read's row shape has no schema to derive
// from).
export async function getRechargeTodayStats(
  provider: "MTC" | "Alfa",
): Promise<RechargeTodayStats> {
  if (isElectron()) {
    return (window as any).api.recharge.getTodayStats(provider);
  }
  const res = await requestJson<{
    success: boolean;
    stats: RechargeTodayStats;
  }>(`/api/recharge/today-stats?provider=${encodeURIComponent(provider)}`);
  return res.stats;
}

export async function processRecharge(
  payload: CreateRechargePayload,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.recharge.process(payload);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/recharge/process`,
    {
      method: "POST",
      idempotencyKey: opts?.idempotencyKey,
      body: payload,
    },
  );
}

// Funding-source drawer balances for the top-up modal `handleTopUpClick`
// opens — feeds the four top-up arms below. Was a raw, unguarded
// `window.api.recharge.getDrawerBalances()` call with no REST twin, so in
// web mode it threw before the modal ever opened (rule 19 gap).
export async function getRechargeDrawerBalances(): Promise<
  Array<{
    name: string;
    usdBalance: number;
    lbpBalance: number;
    usdtBalance: number;
  }>
> {
  if (isElectron()) {
    return (window as any).api.recharge.getDrawerBalances();
  }
  const res = await requestJson<{
    success: boolean;
    balances: Array<{
      name: string;
      usdBalance: number;
      lbpBalance: number;
      usdtBalance: number;
    }>;
  }>(`/api/recharge/drawer-balances`);
  return res.balances;
}

export async function topUpApp(payload: TopUpAppPayload, opts?: WriteOptions) {
  if (isElectron()) {
    return (window as any).api.recharge.topUpApp(payload);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/recharge/top-up-app`,
    {
      method: "POST",
      idempotencyKey: opts?.idempotencyKey,
      body: payload,
    },
  );
}

// CARRIER_LINES_VALIDITY_PLAN.md Phase 8.4 — the remaining three top-up arms
// (Katsh/iPick supplier credit, Whish App via partner, Whish App from a
// client) close the same rule-19 gap `topUpApp` above already had a (dead)
// REST branch for.
export async function topUpFromSupplier(
  payload: TopUpFromSupplierPayload,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.recharge.topUpFromSupplier(payload);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/recharge/top-up-from-supplier`,
    {
      method: "POST",
      idempotencyKey: opts?.idempotencyKey,
      body: payload,
    },
  );
}

// OMT open-credit account (LIRA-192) — the mirror of topUpFromSupplier:
// OMT_App wallet balance leaves, the OMT account is credited principal +
// commission (recognised as profit at settlement, wave 2). Admin only.
export async function cashoutToSupplier(
  payload: RechargeCashoutPayload,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.recharge.cashoutToSupplier(payload);
  }
  return requestJson<{ success: boolean; error?: string; commission?: number }>(
    `/api/recharge/cashout-to-supplier`,
    {
      method: "POST",
      idempotencyKey: opts?.idempotencyKey,
      body: payload,
    },
  );
}

export async function topUpFromPartner(
  payload: TopUpFromPartnerPayload,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.recharge.topUpFromPartner(payload);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/recharge/top-up-from-partner`,
    {
      method: "POST",
      idempotencyKey: opts?.idempotencyKey,
      body: payload,
    },
  );
}

/**
 * Payload type is DERIVED from `topUpFromClientSchema`
 * (packages/core/src/validators/recharge.ts), not hand-copied (rule 21):
 * `payments[]` is REQUIRED (the retired `cashPaid` scalar is gone from the
 * wire) and `clientId` must reach here for rule 11 propagation to hold. The
 * SAME payload object is forwarded to whichever transport `isElectron()`
 * picks — never a second, per-transport literal (rule 22).
 */
export async function topUpFromClient(
  payload: TopUpFromClientInput,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.recharge.topUpFromClient(payload);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/recharge/top-up-from-client`,
    {
      method: "POST",
      idempotencyKey: opts?.idempotencyKey,
      body: payload,
    },
  );
}

// Edit non-financial metadata (phone number / client name / note) on a
// recharge row — the History modal's inline edit (LIRA-109). Was the last
// raw, unguarded `window.api.recharge.updateMetadata()` call in the Recharge
// feature: no REST twin existed, so editing a history row's metadata
// silently failed in a real browser (the call site threw before
// `onRefreshHistory` ever ran).
export async function updateRechargeMetadata(
  payload: UpdateRechargeMetadataPayload,
) {
  if (isElectron()) {
    return (window as any).api.recharge.updateMetadata(payload);
  }
  return requestJson<{ success: boolean; data?: any; error?: string }>(
    `/api/recharge/update-metadata`,
    {
      method: "POST",
      body: payload,
    },
  );
}

// Services (OMT/Whish/BOB)
/** `opts.all` — every row instead of the latest 50 (History window). */
export async function getOMTHistory(
  provider?: string,
  opts?: { all?: boolean },
) {
  if (isElectron()) {
    return (window as any).api.omt.getHistory(provider, opts);
  }
  const qs = new URLSearchParams();
  if (provider) qs.set("provider", provider);
  if (opts?.all) qs.set("all", "1");
  const res = await requestJson<{ success: boolean; history: any[] }>(
    `/api/services/history?${qs.toString()}`,
  );
  return res.history;
}

export async function getOMTAnalytics(
  providers?: string[],
): Promise<OMTAnalytics> {
  if (isElectron()) {
    // LIRA-163: `omt.getAnalytics`'s ambient electron.d.ts type is stale
    // (pre-dates this shape entirely — see that declaration's own note) and
    // this call has always bypassed it via `as any`; the real runtime shape
    // is `FinancialServiceRepository.getAnalytics`'s (mirrored here as
    // `OMTAnalytics`), asserted below rather than left as `any` end-to-end.
    return (window as any).api.omt.getAnalytics(
      providers,
    ) as Promise<OMTAnalytics>;
  }
  const qs = new URLSearchParams();
  if (providers) qs.set("providers", providers.join(","));
  const res = await requestJson<{ success: boolean; analytics: OMTAnalytics }>(
    `/api/services/analytics?${qs.toString()}`,
  );
  return res.analytics;
}

export async function addOMTTransaction(
  payload: CreateFinancialServicePayload,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.omt.addTransaction(payload);
  }
  // `code`/`details` surface any AppError's structured payload (e.g. the
  // FOR-partner secondary-system BusinessRuleError) — the route forwards
  // the service result verbatim, so the fields are present on the wire
  // whenever the core layer sets them. No drawer operation is blocked on
  // insufficient funds: the RECEIVE-payout guard this originally carried
  // (InsufficientDrawerFundsError) was deleted when the owner reversed the
  // no-overdraw rule 2026-08-01 — the primary cash drawer may go negative.
  return requestJson<{
    success: boolean;
    error?: string;
    id?: number;
    code?: string;
    details?: unknown;
  }>(`/api/services/transactions`, {
    method: "POST",
    idempotencyKey: opts?.idempotencyKey,
    body: payload,
  });
}

/** A single financial_services record by id — the Debts page's
 *  service-backed debt-detail "eye" button. Was a raw, unguarded
 *  `window.api.omt.getById()` call with no REST twin (rule 19a) — clicking
 *  a service-backed debt row silently did nothing in a real browser. Read:
 *  returns the RAW record (or null), matching the IPC channel's shape. */
export async function getFinancialServiceById(id: number): Promise<any> {
  return ipcOrHttp(
    async () => getElectronApi().omt.getById(id),
    async () => {
      const res = await requestJson<{ success: boolean; record?: any }>(
        `/api/services/${id}`,
      );
      return res.record ?? null;
    },
  );
}

/** All payment rows for a unified transaction — the same debt-detail "eye"
 *  button drills into this alongside `getFinancialServiceById`. Was a raw,
 *  unguarded `window.api.omt.getPaymentsByTransaction()` call with no REST
 *  twin (rule 19a). Read: returns the RAW array. */
export async function getPaymentsByTransaction(
  transactionId: number,
): Promise<any[]> {
  return ipcOrHttp(
    async () => getElectronApi().omt.getPaymentsByTransaction(transactionId),
    async () => {
      const res = await requestJson<{ success: boolean; payments?: any[] }>(
        `/api/services/transactions/${transactionId}/payments`,
      );
      return res.payments ?? [];
    },
  );
}

/** Edit non-financial metadata on a financial_services row (OMT/Whish/
 *  iPick/Katsh/Binance history modals' inline edit — CryptoForm, KatshForm,
 *  FinancialForm, OmtWhishAppTransferForm, Services/index all share this one
 *  channel). Was a raw, unguarded `window.api.financial.updateMetadata()`
 *  call with no REST twin (rule 19a). */
export async function updateFinancialMetadata(
  data: FinancialUpdateMetadataPayload,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().financial.updateMetadata(data),
    async () =>
      requestJson<{ success: boolean; data?: unknown; error?: string }>(
        `/api/services/update-metadata`,
        { method: "POST", body: data },
      ),
  );
}

// Maintenance
export async function getMaintenanceJobs(statusFilter?: string) {
  if (isElectron()) {
    return (window as any).api.maintenance.getJobs(statusFilter);
  }
  const qs = new URLSearchParams();
  if (statusFilter) qs.set("status", statusFilter);
  const res = await requestJson<{ success: boolean; jobs: any[] }>(
    `/api/maintenance/jobs?${qs.toString()}`,
  );
  return res.jobs;
}

export async function saveMaintenanceJob(
  payload: SaveMaintenanceJobPayload,
  opts?: WriteOptions,
) {
  if (isElectron()) {
    return (window as any).api.maintenance.save(payload);
  }
  return requestJson<{ success: boolean; error?: string; id?: number }>(
    `/api/maintenance/jobs`,
    {
      method: "POST",
      idempotencyKey: opts?.idempotencyKey,
      body: payload,
    },
  );
}

export async function deleteMaintenanceJob(id: number) {
  if (isElectron()) {
    return (window as any).api.maintenance.delete(id);
  }
  return requestJson<{ success: boolean; error?: string }>(
    `/api/maintenance/jobs/${id}`,
    {
      method: "DELETE",
    },
  );
}

// LIRA-306 T093 — edit a job's non-financial details (client name, device,
// issue, note). Mirrors IPC "maintenance:update-metadata" and its new REST
// twin POST /api/maintenance/update-metadata (rule 19); payload type derived
// from the core schema (rule 21). A write: returns the envelope.
export async function updateMaintenanceMetadata(
  data: MaintenanceUpdateMetadataInput,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().maintenance.updateMetadata(data),
    async () =>
      requestJson<{ success: boolean; data?: unknown; error?: string }>(
        `/api/maintenance/update-metadata`,
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

// LIRA-176 phase 6 — one job's status transition history. A read: returns
// the RAW array on both transports (dual-transport contract — reads return
// the raw IPC shape, writes return the envelope). The REST route still
// answers `{ success, data?, error? }` on the wire (same as
// getMaintenanceJobs's `res.jobs` unwrap below), so this function pulls the
// array back out, falling back to `[]`.
export async function getMaintenanceStatusHistory(
  jobId: number,
): Promise<MaintenanceStatusHistoryRow[]> {
  return ipcOrHttp(
    () => getElectronApi().maintenance.getStatusHistory(jobId),
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: MaintenanceStatusHistoryRow[];
        error?: string;
      }>(`/api/maintenance/jobs/${jobId}/history`);
      return res.data ?? [];
    },
  );
}

// Currencies
export async function getCurrencies() {
  if (isElectron()) {
    return (window as any).api.currencies.list();
  }
  const res = await requestJson<{ success: boolean; currencies: any[] }>(
    `/api/currencies`,
  );
  return res.currencies;
}

// ==================== Closing API ====================

/**
 * Get system expected balances in dynamic format: Record<drawerName, Record<currencyCode, balance>>
 */
export async function getSystemExpectedBalancesDynamic(): Promise<
  Record<string, Record<string, number>>
> {
  if (isElectron()) {
    return (window as any).api.closing.getSystemExpectedBalancesDynamic();
  }
  const res = await requestJson<{
    success: boolean;
    balances: Record<string, Record<string, number>>;
  }>("/api/closing/system-expected-balances-dynamic");
  return res.balances;
}

export async function hasOpeningBalanceToday(day?: string) {
  if (isElectron()) {
    return (window as any).api.closing.hasOpeningBalanceToday(day);
  }
  const qs = day ? `?day=${encodeURIComponent(day)}` : "";
  const res = await requestJson<{ success: boolean; hasOpening: boolean }>(
    `/api/closing/has-opening-balance-today${qs}`,
  );
  return res.hasOpening;
}

// LIRA-289 FR-010 — per drawer, its last count and the sales recorded on it
// since. Same envelope on both transports; unwrapped to the raw array, null on
// failure (a non-critical read, like getLastCheckpointPerDrawer below).
export async function getTransactionsSinceLastCount(
  drawers: string[],
): Promise<SinceLastCountDrawer[] | null> {
  const res = await ipcOrHttp<{
    success: boolean;
    data?: SinceLastCountDrawer[];
  }>(
    () => (window as any).api.closing.getSinceLastCount({ drawers }),
    () =>
      requestJson(
        `/api/closing/since-last-count?drawers=${encodeURIComponent(drawers.join(","))}`,
      ),
  ).catch(() => null);
  return res?.success && res.data ? res.data : null;
}

// CQ-9 follow-up (dashboard staleness badges) — mirrors IPC's
// closing:get-last-checkpoint-per-drawer envelope ({success, data}) on both
// transports, unwrapped here so callers get the raw Record directly (matches
// getInitialCheckpointDate's "raw value" convention below). Returns null on
// failure (non-critical read — callers already treat it as such).
export async function getLastCheckpointPerDrawer(): Promise<Record<
  string,
  {
    drawer_name: string;
    checked_at: string;
    amounts: Record<string, { physical: number; expected: number }>;
  }
> | null> {
  if (isElectron()) {
    const res = await (window as any).api.closing.getLastCheckpointPerDrawer();
    return res?.success && res.data ? res.data : null;
  }
  try {
    const res = await requestJson<{
      success: boolean;
      data?: Record<
        string,
        {
          drawer_name: string;
          checked_at: string;
          amounts: Record<string, { physical: number; expected: number }>;
        }
      >;
    }>("/api/closing/last-checkpoint-per-drawer");
    return res.success && res.data ? res.data : null;
  } catch {
    return null;
  }
}

// CQ-9 follow-up — mirrors closing:has-initial-balances-set. The IPC handler
// never throws to its caller; it resolves with a conservative default (false)
// on internal failure. The REST route matches that (always 200), and this
// wrapper additionally swallows any network-level failure to the same
// default, so both transports share one never-rejects contract.
export async function hasInitialBalancesSet(): Promise<boolean> {
  if (isElectron()) {
    return (window as any).api.closing.hasInitialBalancesSet();
  }
  try {
    const res = await requestJson<{ success: boolean; isSet: boolean }>(
      "/api/closing/has-initial-balances-set",
    );
    return res.isSet;
  } catch {
    return false;
  }
}

// CQ-9 follow-up — mirrors closing:has-starting-checkpoint. Conservative
// default on failure is `true` here (opposite of hasInitialBalancesSet above)
// so the session-management setup banner never wrongly fires — matches
// dbHandlers.ts:373-389.
export async function hasStartingCheckpoint(): Promise<boolean> {
  if (isElectron()) {
    return (window as any).api.closing.hasStartingCheckpoint();
  }
  try {
    const res = await requestJson<{ success: boolean; isSet: boolean }>(
      "/api/closing/has-starting-checkpoint",
    );
    return res.isSet;
  } catch {
    return true;
  }
}

// LIRA-219 (C.4, rule 22): ONE payload built once — `input` — handed to
// BOTH branches unchanged; `ipcOrHttp` is the only place that branches on
// transport. `input` is typed as the schema's own `z.input` (rule 21), not a
// hand-copied shape.
export async function getDailyStatsSnapshot(
  input?: DailyStatsSnapshotQuery,
): Promise<DailyStatsSnapshot> {
  return ipcOrHttp(
    async () => getElectronApi().closing.getDailyStatsSnapshot(input),
    async () => {
      const qs = new URLSearchParams();
      if (input?.day) qs.set("day", input.day);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const res = await requestJson<{
        success: boolean;
        stats?: DailyStatsSnapshot;
        error?: string;
      }>(`/api/closing/daily-stats-snapshot${suffix}`);
      // Rule 19c: the route answers HTTP 200 even on failure, so a failed
      // read is a `{success:false}` body here, not a thrown HTTP error —
      // convert it to a rejected promise so callers don't have to special-
      // case a missing `stats` (same as every other IPC-shaped read).
      if (!res.success || !res.stats) {
        throw new Error(res.error ?? "Failed to get daily stats");
      }
      return res.stats;
    },
  );
}

export async function recalculateDrawerBalances(): Promise<{
  success: boolean;
  error?: string;
}> {
  if (isElectron()) {
    return (window as any).api.closing.recalculateDrawerBalances();
  }
  return requestJson<{ success: boolean; error?: string }>(
    "/api/closing/recalculate-drawer-balances",
    { method: "POST" },
  );
}

/** Timeline read. `open_only` (LIRA-335) keeps only checkpoints with an
 *  open difference; `open_count` is how many differences are still open. */
export type CheckpointTimelineResult = {
  success: boolean;
  checkpoints?: CheckpointRecord[];
  open_count?: number;
  error?: string;
};

export async function getCheckpointTimeline(
  filters?: CheckpointFilters,
): Promise<CheckpointTimelineResult> {
  return ipcOrHttp(
    async () => getElectronApi().closing.getCheckpointTimeline(filters),
    async () => {
      const qs = new URLSearchParams();
      if (filters?.date_from) qs.set("date_from", filters.date_from);
      if (filters?.date_to) qs.set("date_to", filters.date_to);
      if (filters?.type) qs.set("type", filters.type);
      if (filters?.drawer_name) qs.set("drawer_name", filters.drawer_name);
      if (filters?.user_id != null) qs.set("user_id", String(filters.user_id));
      if (filters?.open_only === true) qs.set("open_only", "1");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return requestJson<CheckpointTimelineResult>(
        `/api/closing/checkpoint-timeline${suffix}`,
      );
    },
  );
}

/** LIRA-335 — differences that money saved at `at` could still resolve
 *  (the hint under Set custom time). Admin and staff; for staff the server
 *  returns `resolutions: []` and `closed_by_name: null`. */
export async function getOpenDifferencesAfter(
  input: OpenDifferencesAfterInput,
): Promise<{
  success: boolean;
  data?: CheckpointDifferenceView[];
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().closing.getOpenDifferencesAfter(input),
    async () =>
      requestJson<{
        success: boolean;
        data?: CheckpointDifferenceView[];
        error?: string;
      }>(
        `/api/closing/differences/open-after?${new URLSearchParams({ at: input.at }).toString()}`,
      ),
  );
}

/** LIRA-335 — close a checkpoint difference (admin). The actor is the
 *  signed-in user on both transports. */
export async function closeCheckpointDifference(
  input: CloseCheckpointDifferenceInput,
  opts?: WriteOptions,
): Promise<{
  success: boolean;
  data?: CheckpointDifferenceView;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().closing.closeDifference(input),
    async () =>
      requestJson<{
        success: boolean;
        data?: CheckpointDifferenceView;
        error?: string;
      }>("/api/closing/differences/close", {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: input,
      }),
  );
}

/** LIRA-335 — reopen a closed checkpoint difference (admin). */
export async function reopenCheckpointDifference(
  input: ReopenCheckpointDifferenceInput,
): Promise<{
  success: boolean;
  data?: CheckpointDifferenceView;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().closing.reopenDifference(input),
    async () =>
      requestJson<{
        success: boolean;
        data?: CheckpointDifferenceView;
        error?: string;
      }>("/api/closing/differences/reopen", { method: "POST", body: input }),
  );
}

/** Checkpoint-Timeline companion read for `CARRIER_LINE_ADJUSTMENT`
 *  transactions (sibling of `getCheckpointTimeline` above — same
 *  IPC-channel/REST-route naming and filter-shape idiom). Both the filters
 *  and the row shape are core's own `ClosingRepository` types (rule 21),
 *  re-exported type-only from `@liratek/core`'s browser entry. */
export async function getCarrierLineAdjustments(
  filters?: CarrierLineAdjustmentFilters,
) {
  return ipcOrHttp(
    async () =>
      getElectronApi().closing.getCarrierLineAdjustments(filters ?? {}),
    async () => {
      const qs = new URLSearchParams();
      if (filters?.date_from) qs.set("date_from", filters.date_from);
      if (filters?.date_to) qs.set("date_to", filters.date_to);
      if (filters?.drawer_name) qs.set("drawer_name", filters.drawer_name);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return requestJson<{
        success: boolean;
        adjustments?: CarrierLineAdjustmentRecord[];
        error?: string;
      }>(`/api/closing/carrier-line-adjustments${suffix}`);
    },
  );
}

// LIRA-252 item A (rule 19/21) — the first-run Setup wizard's finish step.
// Desktop-only: the wizard (network-DB detection, browse-for-database,
// relaunch) has no web counterpart, so the HTTP branch is a clear refusal
// rather than a route — still routed through the adapter, never a raw
// `window.api.setup.complete` call in `StepComplete.tsx` (rule 19).
export async function completeSetup(payload: CompleteSetupInput) {
  return ipcOrHttp(
    async () => getElectronApi().setup.complete(payload),
    async () => ({
      success: false,
      error: "Setup is only available in the desktop app.",
    }),
  );
}

// ── LIRA-306 offline desktop fallback (desktop-only, constitution E1) ──────
// The PC's own copy, working copy and outbox exist only on a desktop, so the
// web branch is a clear refusal (never a route) — still routed through
// ipcOrHttp so no component branches on transport (rule 19/22).
export type OfflineEnvelope = {
  success: boolean;
  data?: unknown;
  error?: string;
  code?: string;
};
const DESKTOP_ONLY = "Available on the desktop app";

export async function getOfflineStatus(): Promise<{
  success: boolean;
  data?: OfflineStatusView;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().offline.status(),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

export async function pairThisPc(payload: DesktopPairInput): Promise<{
  success: boolean;
  data?: { deviceNo: number; shopName: string };
  error?: string;
  code?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().offline.pair(payload),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

export async function unpairThisPc(
  payload: DesktopUnpairInput,
): Promise<OfflineEnvelope> {
  return ipcOrHttp(
    async () => getElectronApi().offline.unpair(payload),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

export async function goOffline(): Promise<OfflineEnvelope> {
  return ipcOrHttp(
    async () => getElectronApi().offline.goOffline(),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

export async function backToWeb(): Promise<OfflineEnvelope> {
  return ipcOrHttp(
    async () => getElectronApi().offline.backToWeb(),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

export async function sendOfflineNow(): Promise<{
  success: boolean;
  data?: { sent: number; waiting: number };
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().offline.sendNow(),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

export async function openWebApp(): Promise<OfflineEnvelope> {
  return ipcOrHttp(
    async () => getElectronApi().offline.openWebApp(),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

export async function installOfflineUpdate(): Promise<OfflineEnvelope> {
  return ipcOrHttp(
    async () => getElectronApi().offline.installUpdate(),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

/** LIRA-377 — clears the "Shop restored to …" banner on this PC. */
export async function dismissOfflineRestoreNotice(): Promise<OfflineEnvelope> {
  return ipcOrHttp(
    async () => getElectronApi().offline.dismissRestoreNotice(),
    async () => ({ success: false, error: DESKTOP_ONLY }),
  );
}

// ── LIRA-306 offline work review + paired PCs (web-only, constitution E1) ──
// Review acts on the server's shop data, which a PC never holds, so the
// desktop branch is a clear refusal — still routed through ipcOrHttp so no
// component branches on transport (rule 19/22). Payload/query types come
// from the core schemas (rule 21).
const WEB_ONLY = "Available on the web app";

function offlineQs(q: Record<string, unknown>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (typeof v === "string" || typeof v === "number") {
      if (v !== "") qs.set(k, String(v));
    }
  }
  const text = qs.toString();
  return text ? `?${text}` : "";
}

export async function getOfflineReviewItems(
  query: ReviewListQuery = {},
): Promise<{
  success: boolean;
  data?: {
    items: ReviewItemView[];
    groups: Array<{ kind: string; label: string; count: number }>;
  };
  error?: string;
}> {
  return ipcOrHttp<{
    success: boolean;
    data?: {
      items: ReviewItemView[];
      groups: Array<{ kind: string; label: string; count: number }>;
    };
    error?: string;
  }>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => requestJson(`/api/offline/review${offlineQs(query)}`),
  );
}

export async function getOfflineHistory(
  query: OfflineHistoryQuery = {},
): Promise<{
  success: boolean;
  data?: { events: OfflineHistoryView[] };
  error?: string;
}> {
  return ipcOrHttp<{
    success: boolean;
    data?: { events: OfflineHistoryView[] };
    error?: string;
  }>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => requestJson(`/api/offline/history${offlineQs(query)}`),
  );
}

// LIRA-377: a `restore_removed` item names its replacement client or the
// walk-in choice in the body; an empty body is the ordinary Apply.
export async function applyOfflineReviewItem(
  id: number,
  payload: ReviewApplyInput = {},
): Promise<ReviewActionResult> {
  return ipcOrHttp<ReviewActionResult>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson<ReviewActionResult>(`/api/offline/review/${id}/apply`, {
        method: "POST",
        body: payload,
      }),
  );
}

export async function dismissOfflineReviewItem(
  id: number,
  payload: ReviewDismissInput = {},
): Promise<ReviewActionResult> {
  return ipcOrHttp<ReviewActionResult>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson<ReviewActionResult>(`/api/offline/review/${id}/dismiss`, {
        method: "POST",
        body: payload,
      }),
  );
}

export async function markOfflineReviewItemReviewed(
  id: number,
): Promise<ReviewActionResult> {
  return ipcOrHttp<ReviewActionResult>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson<ReviewActionResult>(`/api/offline/review/${id}/reviewed`, {
        method: "POST",
      }),
  );
}

export async function bookOfflineReviewItemAnyway(
  id: number,
): Promise<ReviewActionResult> {
  return ipcOrHttp<ReviewActionResult>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson<ReviewActionResult>(`/api/offline/review/${id}/book-anyway`, {
        method: "POST",
      }),
  );
}

export async function getOfflineReviewPreview(
  id: number,
): Promise<{ success: boolean; data?: OfflineReviewPreview; error?: string }> {
  return ipcOrHttp<{
    success: boolean;
    data?: OfflineReviewPreview;
    error?: string;
  }>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => requestJson(`/api/offline/review/${id}/preview`),
  );
}

export async function renumberPairedPc(id: number): Promise<{
  success: boolean;
  data?: { renumberRequested: true };
  error?: string;
}> {
  return ipcOrHttp<{
    success: boolean;
    data?: { renumberRequested: true };
    error?: string;
  }>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson(`/api/offline/devices/${id}/renumber`, { method: "POST" }),
  );
}

export async function getPairedPcs(): Promise<{
  success: boolean;
  data?: { devices: PairedDeviceView[] };
  error?: string;
}> {
  return ipcOrHttp<{
    success: boolean;
    data?: { devices: PairedDeviceView[] };
    error?: string;
  }>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => requestJson(`/api/offline/devices`),
  );
}

export async function revokePairedPc(
  id: number,
): Promise<{ success: boolean; data?: { revoked: true }; error?: string }> {
  return ipcOrHttp<{
    success: boolean;
    data?: { revoked: true };
    error?: string;
  }>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson(`/api/offline/devices/${id}/revoke`, { method: "POST" }),
  );
}

// ── LIRA-411 — Settings › Support access (contracts/shop-support-access.md)
// Web-only: a desktop shop has no web support key, and Settings hides the
// tab there. The desktop branch is still a clear refusal routed through
// ipcOrHttp (rule 19/22). Types come from the core schemas (rule 21).

/** Read: the RAW `{ status, expiresAt?, lastUsedAt? }`; throws on failure. */
export async function getSupportAccess(): Promise<ShopSupportAccess> {
  return ipcOrHttp<ShopSupportAccess>(
    async () => {
      throw new Error(WEB_ONLY);
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: ShopSupportAccess;
        error?: string;
      }>("/api/support-access");
      if (!res.success || !res.data) {
        throw new Error(res.error ?? "Failed to load support access");
      }
      return res.data;
    },
  );
}

/** Write: the `{ success, error?, code? }` envelope. `NO_ACTIVE_KEY` when it
 *  was already off. A thrown 4xx is turned back into the envelope. */
export async function switchOffSupportAccess(): Promise<{
  success: boolean;
  error?: string;
  code?: string;
}> {
  type Envelope = { success: boolean; error?: string; code?: string };
  return ipcOrHttp<Envelope>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => {
      try {
        // `.strict()` empty-body schema: send `{}`, never no body.
        const body: SwitchOffSupportAccessPayload = {};
        return await requestJson<Envelope>("/api/support-access/switch-off", {
          method: "POST",
          body,
        });
      } catch (err) {
        const details = (err as { details?: Envelope } | null)?.details;
        return {
          success: false,
          error: messageFrom(
            details?.error ?? err,
            "Failed to switch off support access",
          ),
          ...(typeof details?.code === "string" ? { code: details.code } : {}),
        };
      }
    },
  );
}

// ── LIRA-415 US6 — Settings › ChatGPT (contracts/shop-settings-api.md)
// Web-only: a desktop shop has no ChatGPT connection, and Settings hides the
// tab there. The desktop branch still answers through ipcOrHttp: an empty
// list for the read, a clear refusal for the write (rule 19/22). Types come
// from the core schemas (rule 21).

/** Read: the RAW `{ connections, available }`; throws on failure. Desktop
 *  shops have no ChatGPT connection, so desktop answers "not available". */
export async function getChatGptConnections(): Promise<ChatGptConnectionsView> {
  return ipcOrHttp<ChatGptConnectionsView>(
    async () => ({ connections: [], available: false }),
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: ChatGptConnectionsView;
        error?: string;
      }>("/api/chatgpt-connections");
      if (!res.success || !res.data) {
        throw new Error(res.error ?? "Failed to load ChatGPT connections");
      }
      return res.data;
    },
  );
}

/** Read (US7): the RAW `{ calls }` — newest first, this shop only, at most
 *  100; throws on failure. Desktop shops have no ChatGPT connection, so the
 *  desktop answers an empty list. */
export async function getChatGptCalls(
  limit: ChatGptCallsQueryPayload["limit"] = CHATGPT_CALLS_MAX,
): Promise<ChatGptCallsList> {
  return ipcOrHttp<ChatGptCallsList>(
    async () => ({ calls: [] }),
    async () => {
      const qs = new URLSearchParams();
      if (limit !== undefined) qs.set("limit", String(limit));
      const res = await requestJson<{
        success: boolean;
        data?: ChatGptCallsList;
        error?: string;
      }>(`/api/chatgpt-connections/calls?${qs.toString()}`);
      if (!res.success || !res.data) {
        throw new Error(res.error ?? "Failed to load recent questions");
      }
      return res.data;
    },
  );
}

/** Write: the `{ success, error?, code? }` envelope. Disconnecting an
 *  already-ended connection answers `success: true`. A thrown 4xx is turned
 *  back into the envelope. */
export async function disconnectChatGptConnection(
  id: ChatGptConnectionIdParams["id"],
  opts?: WriteOptions,
): Promise<{ success: boolean; error?: string; code?: string }> {
  type Envelope = { success: boolean; error?: string; code?: string };
  return ipcOrHttp<Envelope>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => {
      try {
        // `.strict()` empty-body schema: send `{}`, never no body.
        const body: DisconnectChatGptConnectionPayload = {};
        return await requestJson<Envelope>(
          `/api/chatgpt-connections/${id}/disconnect`,
          { method: "POST", idempotencyKey: opts?.idempotencyKey, body },
        );
      } catch (err) {
        const details = (err as { details?: Envelope } | null)?.details;
        return {
          success: false,
          error: messageFrom(
            details?.error ?? err,
            "Failed to disconnect ChatGPT",
          ),
          ...(typeof details?.code === "string" ? { code: details.code } : {}),
        };
      }
    },
  );
}

// ── Web "Download backup" (Settings › Backup) — web-only ──────────────────
// The desktop keeps its local backups (Settings › Diagnostics), so its branch
// is a clear refusal, still routed through ipcOrHttp (rule 19/22). The query
// type comes from the core schema (rule 21); `stamp` is the browser's local
// time for the file name (rule 27).
export async function downloadShopBackup(query: ShopBackupPayload): Promise<{
  success: boolean;
  data?: { blob: Blob; fileName: string };
  error?: string;
}> {
  return ipcOrHttp<{
    success: boolean;
    data?: { blob: Blob; fileName: string };
    error?: string;
  }>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => {
      const qs = query.stamp ? `?stamp=${encodeURIComponent(query.stamp)}` : "";
      const res = await requestFile(`/api/backup/download${qs}`);
      if (!res.success) return res;
      return {
        success: true,
        data: {
          blob: res.data.blob,
          // The server names the file; only when the header is unreadable
          // does the page fall back to a generic name with the same stamp.
          fileName:
            res.data.fileName ??
            `liratek-backup${query.stamp ? `-${query.stamp}` : ""}.db`,
        },
      };
    },
  );
}

// ── Web shop restore (Settings › Backup › Restore, LIRA-377) — web-only ───
// Same desktop refusal as downloadShopBackup, still through ipcOrHttp (rule
// 19/22). Payload types come from the core schemas (rule 21);
// `clientTzOffsetMin` is the browser's own offset (rule 27).
export async function getRestorePoints(): Promise<
  RestoreResult<RestorePoints>
> {
  return ipcOrHttp<RestoreResult<RestorePoints>>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => requestJson(`/api/restore/points`),
  );
}

export async function prepareRestore(
  payload: PrepareRestorePayload,
): Promise<RestoreResult<PreparedRestore>> {
  return ipcOrHttp<RestoreResult<PreparedRestore>>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson(`/api/restore/prepare`, { method: "POST", body: payload }),
  );
}

/** gzip a file in the browser (whole body buffered: streaming a request
 * body needs `duplex`, which not every browser supports). */
async function gzipBlob(file: Blob): Promise<Blob> {
  const stream = file.stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).blob();
}

/** POST /api/restore/file — the raw file, gzipped when the browser can.
 * `compress` is injectable for tests only. */
export async function uploadRestoreFile(
  file: Blob,
  clientTzOffsetMin: number,
  compress: (file: Blob) => Promise<Blob> = gzipBlob,
): Promise<RestoreResult<PreparedRestore>> {
  return ipcOrHttp<RestoreResult<PreparedRestore>>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () => {
      const canGzip = typeof globalThis.CompressionStream === "function";
      const body = canGzip ? await compress(file) : file;
      return requestRawBody<RestoreResult<PreparedRestore>>(
        `/api/restore/file?clientTzOffsetMin=${encodeURIComponent(String(clientTzOffsetMin))}`,
        body,
        {
          contentType: "application/octet-stream",
          ...(canGzip ? { contentEncoding: "gzip" } : {}),
        },
      );
    },
  );
}

export async function confirmRestore(
  payload: ConfirmRestorePayload,
): Promise<RestoreResult<ConfirmedRestore>> {
  return ipcOrHttp<RestoreResult<ConfirmedRestore>>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson(`/api/restore/confirm`, { method: "POST", body: payload }),
  );
}

export async function cancelRestore(
  payload: CancelRestorePayload,
): Promise<RestoreResult<{ cancelled?: boolean }>> {
  return ipcOrHttp<RestoreResult<{ cancelled?: boolean }>>(
    async () => ({ success: false, error: WEB_ONLY }),
    async () =>
      requestJson(`/api/restore/cancel`, { method: "POST", body: payload }),
  );
}

// Create a unified checkpoint (money write — drawer_balances + payments
// journal reconciliation). Envelope { success, id?, error? }.
export async function createCheckpoint(
  payload: CreateCheckpointPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().closing.createCheckpoint(payload),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/closing/checkpoint",
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// The setup (initial) checkpoint's closing_date, or null. Raw value (matches IPC).
export async function getInitialCheckpointDate(): Promise<string | null> {
  return ipcOrHttp(
    async () => getElectronApi().closing.getInitialCheckpointDate(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        date?: string | null;
      }>("/api/closing/initial-checkpoint-date");
      return res.date ?? null;
    },
  );
}

// LIRA-297 item 3 — payload is the core schema's input; the editor is the
// signed-in user on both transports (never a client-sent user_id).
export async function updateDailyClosing(
  id: number,
  data: UpdateDailyClosingInput,
) {
  return ipcOrHttp(
    async () => getElectronApi().closing.updateDailyClosing({ id, ...data }),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/closing/daily-closing/${id}`,
        {
          method: "PUT",
          body: data,
        },
      ),
  );
}

// ==================== Suppliers API ====================

export async function getSuppliers(search?: string, includeInactive?: boolean) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.list(search, includeInactive),
    async () => {
      const qs = new URLSearchParams();
      if (search) qs.set("search", search);
      if (includeInactive) qs.set("includeInactive", "true");
      const res = await requestJson<{ success: boolean; suppliers: any[] }>(
        `/api/suppliers?${qs.toString()}`,
      );
      return res.suppliers || [];
    },
  );
}

export async function getSupplierBalances(includeInactive?: boolean) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getBalances(includeInactive),
    async () => {
      const params = includeInactive ? "?includeInactive=true" : "";
      const res = await requestJson<{ success: boolean; balances: any[] }>(
        `/api/suppliers/balances${params}`,
      );
      return res.balances || [];
    },
  );
}

export async function getSupplierLedger(supplierId: number, limit?: number) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getLedger(supplierId, limit),
    async () => {
      const qs = new URLSearchParams();
      if (limit) qs.set("limit", limit.toString());
      const res = await requestJson<{ success: boolean; ledger: any[] }>(
        `/api/suppliers/${supplierId}/ledger?${qs.toString()}`,
      );
      return res.ledger || [];
    },
  );
}

// OMT open-credit account (LIRA-188) — read-only rollup across the account
// parent (OMT) and its children (OMT App, iPick). No role gate.
export async function getSupplierAccountBalances(): Promise<AccountBalance[]> {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getAccountBalances(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        balances: AccountBalance[];
      }>(`/api/suppliers/account-balances`);
      return res.balances || [];
    },
  );
}

export async function getSupplierAccountLedger(
  accountSupplierId: number,
  limit?: number,
  // LIRA-343 T033a — optional shop-day range, filtered on the server.
  range?: SupplierDayRangeInput,
): Promise<AccountLedgerEntry[]> {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.getAccountLedger(
        accountSupplierId,
        limit,
        range,
      ),
    async () => {
      const qs = new URLSearchParams();
      if (limit) qs.set("limit", limit.toString());
      setDayRangeParams(qs, range);
      const res = await requestJson<{
        success: boolean;
        ledger: AccountLedgerEntry[];
      }>(`/api/suppliers/${accountSupplierId}/account-ledger?${qs.toString()}`);
      return res.ledger || [];
    },
  );
}

export async function getSupplierAccountUnsettled(
  accountSupplierId: number,
): Promise<AccountUnsettledRow[]> {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.getAccountUnsettled(accountSupplierId),
    async () => {
      const res = await requestJson<{
        success: boolean;
        transactions: AccountUnsettledRow[];
      }>(`/api/suppliers/${accountSupplierId}/account-unsettled`);
      return res.transactions || [];
    },
  );
}

// LIRA-370 — the shares OMT still owes the shop on this account, oldest
// first. A read: the RAW rows array on both transports.
export async function getSupplierAccountOwedShares(
  accountSupplierId: number,
): Promise<AccountOwedShare[]> {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.getAccountOwedShares(accountSupplierId),
    async () => {
      const res = await requestJson<{
        success: boolean;
        shares: AccountOwedShare[];
      }>(`/api/suppliers/${accountSupplierId}/account-owed-shares`);
      return res.shares || [];
    },
  );
}

// LIRA-343 (contracts/calendar-reads.md §1) — every account row whose shop
// day is in `month` (YYYY-MM), settled or not: feeds the settle calendar.
// A read, so it returns the RAW rows array on both transports.
export async function getSupplierAccountMonthRows(
  accountSupplierId: number,
  month: AccountMonthInput["month"],
): Promise<AccountUnsettledRow[]> {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.getAccountMonthRows(accountSupplierId, month),
    async () => {
      const qs = new URLSearchParams({ month });
      const res = await requestJson<{
        success: boolean;
        rows: AccountUnsettledRow[];
      }>(
        `/api/suppliers/${accountSupplierId}/account-month-rows?${qs.toString()}`,
      );
      return res.rows || [];
    },
  );
}

// LIRA-343 (contracts/calendar-reads.md §3) — what is behind one shop day
// (YYYY-MM-DD): its rows, who paid each one, and the "added after
// settlement" tag. A read, so it returns the RAW rows array on both
// transports.
export async function getSupplierAccountDayDetail(
  accountSupplierId: number,
  day: AccountDayInput["day"],
): Promise<AccountDayDetailRow[]> {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.getAccountDayDetail(accountSupplierId, day),
    async () => {
      const qs = new URLSearchParams({ day });
      const res = await requestJson<{
        success: boolean;
        rows: AccountDayDetailRow[];
      }>(
        `/api/suppliers/${accountSupplierId}/account-day-detail?${qs.toString()}`,
      );
      return res.rows || [];
    },
  );
}

// LIRA-255 — "check against OMT's statement" panel: gross owed minus
// unsettled commission, in OMT's own sign convention. Display-only.
export async function getSupplierAccountExpectedStatement(
  accountSupplierId: number,
  // LIRA-256 — covered OMT commission types; undefined = all types. One
  // call site per transport, the choice built once by the caller (rule 22).
  coveredTypes?: OmtCoveredTypesInput,
  // 2026-10-27 (owner option B) — the shop's day (YYYY-MM-DD, the
  // BROWSER's, rule 27) OMT's SMS covers, inclusive; undefined = every
  // open row. Same value on both transports.
  upToDay?: AccountExpectedStatementParamsInput["up_to_day"],
): Promise<AccountExpectedStatement> {
  const params = new URLSearchParams();
  if (coveredTypes !== undefined) params.set("covered", coveredTypes.join(","));
  if (upToDay !== undefined) params.set("up_to_day", upToDay);
  const qs = params.toString();
  const query = qs ? `?${qs}` : "";
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.getAccountExpectedStatement(
        accountSupplierId,
        coveredTypes,
        upToDay,
      ),
    async () => {
      const res = await requestJson<{
        success: boolean;
        statement?: AccountExpectedStatement;
        error?: string;
      }>(
        `/api/suppliers/${accountSupplierId}/account-expected-statement${query}`,
      );
      // LIRA-256 — a refused choice must surface as an error on BOTH
      // transports (the IPC handler throws), never as a silent zeroed
      // statement that would look like "nothing owed".
      if (res.success === false) {
        throw new Error(
          res.error ?? "Failed to get account expected statement",
        );
      }
      return (
        res.statement ?? {
          account_supplier_id: accountSupplierId,
          gross_owed_usd: 0,
          gross_owed_lbp: 0,
          unsettled_commission_usd: 0,
          unsettled_commission_lbp: 0,
          expected_usd: 0,
          expected_lbp: 0,
          covered_omt_service_types: null,
          commission_by_type: [],
        }
      );
    },
  );
}

export async function createSupplier(data: SupplierCreatePayload) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.create(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/suppliers",
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

// LIRA-191 (OMT_OPEN_CREDIT_ACCOUNT_PLAN.md §5) — set/clear a supplier's
// account parent. Payload typed as `SupplierAccountLinkInput` (rule 21 —
// derived from `supplierAccountLinkSchema`, never hand-copied). `:id` in the
// REST URL is the child supplier's id; `data.supplier_id` travels in the
// body too (server-side middleware overwrites it from the URL either way —
// same double-carry `settleTransactions` above already uses for its own
// `:id`/`supplier_id` pair).
export async function updateSupplierAccountLink(
  data: SupplierAccountLinkInput,
) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.updateAccountLink(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/suppliers/${data.supplier_id}/account-link`,
        { method: "PUT", body: data },
      ),
  );
}

// LIRA-364 — the Monthly progress read (admin-only; `enabled: false` while
// super admin has not switched the feature on for the shop).
export async function getKpiSnapshots(): Promise<KpiProgressResponse> {
  return ipcOrHttp(
    async () => getElectronApi().kpi.listSnapshots(),
    async () => requestJson<KpiProgressResponse>(`/api/kpi/snapshots`),
  );
}

// LIRA-362 — archive/unarchive a supplier (`supplierArchiveSchema`).
export async function setSupplierArchived(data: SupplierArchiveInput) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.setArchived(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/suppliers/${data.supplier_id}/archived`,
        { method: "PUT", body: data },
      ),
  );
}

export async function addSupplierLedgerEntry(
  supplierId: number,
  data: Omit<SupplierLedgerEntryPayload, "supplier_id">,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.addLedgerEntry({
        supplier_id: supplierId,
        ...data,
      }),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/suppliers/${supplierId}/ledger`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function getUnsettledTransactions(provider: string) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getUnsettledTransactions(provider),
    async () => {
      const res = await requestJson<{ success: boolean; transactions: any[] }>(
        `/api/suppliers/unsettled?provider=${encodeURIComponent(provider)}`,
      );
      return res.transactions || [];
    },
  );
}

// Payload derived from the core supplierSettleSchema (rule 21).
export async function settleTransactions(
  data: SupplierSettleInput,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.settleTransactions(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/suppliers/${data.supplier_id}/settle`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

// OMT open-credit account settlement (LIRA-189, CONTRACT_W2.md §2.1) — ONE
// payment across the account parent (OMT) + its children (OMT App, iPick),
// allocated per child by the repository. `accountSupplierId` is the account
// parent's supplier id, matching getSupplierAccountLedger's two-arg shape;
// the REST route sources it from the URL (`/:id/settle-account`) exactly
// like settleTransactions above does for `/:id/settle`, so it is deliberately
// NOT duplicated into the REST body here. The IPC channel has no URL, so it
// IS merged into the payload sent to `suppliers.settleAccount`.
export async function settleSupplierAccount(
  accountSupplierId: number,
  data: Omit<SupplierSettleAccountPayload, "account_supplier_id">,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.settleAccount({
        account_supplier_id: accountSupplierId,
        ...data,
      }),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/suppliers/${accountSupplierId}/settle-account`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

// LIRA-344 — Remove credit: close one open OMT account credit OMT will not
// accept and book it as an expense (no drawer). Same split as
// settleSupplierAccount: the REST route takes the account id from the URL,
// the IPC channel from the payload. Payload type derived from the core
// schema (rule 21); built once by the caller (rule 22).
export async function removeSupplierAccountCredit(
  accountSupplierId: number,
  data: Omit<RemoveAccountCreditPayload, "account_supplier_id">,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.removeAccountCredit({
        account_supplier_id: accountSupplierId,
        ...data,
      }),
    async () =>
      requestJson<{
        success: boolean;
        id?: number;
        transaction_id?: number;
        expense_id?: number;
        error?: string;
      }>(`/api/suppliers/${accountSupplierId}/remove-account-credit`, {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

// Pay a supplier down / record a supplier paying us, via payment-method legs
// (CQ-9 — this had NO dual-mode wrapper at all before, so it was `undefined`
// in the browser; useSuppliers.ts called window.api.suppliers.recordCashflow
// directly).
export async function recordSupplierCashflow(
  data: SupplierCashflowPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.recordCashflow(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/suppliers/${data.supplier_id}/cashflow`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

// LIRA supplier-stock-intake (D8): the standalone supplier write-off is
// REMOVED — a supplier no longer "forgives" debt directly; the bundled
// pay-form discount (recordSupplierCashflow's `discount` leg, CQ-10) is the
// only surviving write-off path. Do NOT resurrect `supplierWriteOff` here —
// `debtWriteOff` and `partnerWriteOff` above are separate, unrelated live
// features and are untouched.

// Receive stock into inventory, optionally against a supplier (supplier
// stock-intake feature). Writes a product_stock_batches row and, unless
// is_old_stock or there's no supplier, a supplier_ledger 'STOCK_INTAKE' row
// (see InventoryService.receiveStock). Envelope { success, error?, batch_id? }.
// `userId` is injected server-side by BOTH transports — never sent by the
// client (rule 19c) — so it is deliberately absent from this payload type.
//
// REST route merges the URL :id into the body before validating (matches
// the /products/:id/stock adjust-stock convention), so product_id travels
// in the path, not the payload — the payload itself still sends the rest.
export async function receiveStock(
  payload: ReceiveStockPayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; error?: string; batch_id?: number }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.receiveStock(payload),
    async () =>
      requestJson<{ success: boolean; error?: string; batch_id?: number }>(
        `/api/inventory/products/${payload.product_id}/receive-stock`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: payload },
      ),
  );
}

// Informational per-supplier stock value (SUM(quantity_remaining * unit_cost)
// across open batches). Raw array, matching the getSupplierProductBalances
// convention above — READS return the raw shape, not the envelope.
export async function getSupplierProductStockValue(): Promise<
  { supplier_id: number; stock_value_usd: number }[]
> {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getProductStockValue(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        stockValue?: { supplier_id: number; stock_value_usd: number }[];
      }>(`/api/suppliers/product-stock-value`);
      return res.stockValue ?? [];
    },
  );
}

// All transactions for a provider (history tab) — wider scope than
// getUnsettledTransactions (settled + unsettled). Raw array, matching IPC.
export async function getAllSupplierTransactions(
  provider: string,
  limit?: number,
  // LIRA-343 T033a — optional shop-day range, filtered on the server
  // before the row limit (FR-016c).
  range?: SupplierDayRangeInput,
) {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.getAllTransactions(provider, limit, range),
    async () => {
      const qs = new URLSearchParams({ provider });
      if (limit) qs.set("limit", String(limit));
      setDayRangeParams(qs, range);
      const res = await requestJson<{ success: boolean; transactions: any[] }>(
        `/api/suppliers/all-transactions?${qs.toString()}`,
      );
      return res.transactions || [];
    },
  );
}

// LIRA-343 T033a (FR-016c) — an OMT open-credit ACCOUNT parent's
// Transactions window: every member's rows (OMT, OMT App, iPick), newest
// first, same row shape as getAllSupplierTransactions. Raw array on both
// transports, matching IPC.
export async function getSupplierAccountTransactions(
  accountSupplierId: number,
  limit?: number,
  range?: SupplierDayRangeInput,
) {
  return ipcOrHttp(
    async () =>
      getElectronApi().suppliers.getAccountTransactions(
        accountSupplierId,
        limit,
        range,
      ),
    async () => {
      const qs = new URLSearchParams();
      if (limit) qs.set("limit", String(limit));
      setDayRangeParams(qs, range);
      // Same row type the IPC binding declares (one definition).
      const res = await requestJson<{
        success: boolean;
        transactions: Awaited<
          ReturnType<Window["api"]["suppliers"]["getAccountTransactions"]>
        >;
      }>(
        `/api/suppliers/${accountSupplierId}/account-transactions?${qs.toString()}`,
      );
      return res.transactions || [];
    },
  );
}

// Per-provider unsettled commission summary (dashboard + profits page).
// NOTE: named to match the pre-existing (until now dead) `(api as
// any).getUnsettledSummary?.()` fallback already written in
// frontend/src/features/dashboard/pages/Dashboard.tsx and
// frontend/src/features/profits/pages/Profits.tsx — those files are outside
// this ticket's ownership (not the suppliers feature) and still gate on raw
// `window.api` truthiness (a separate rule-19a violation), but adding this
// method under the name they already expect means their REST fallback starts
// working the moment the backend route lands, instead of silently resolving
// to `undefined`.
export async function getUnsettledSummary() {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getUnsettledSummary(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        summary: UnsettledSummary[];
      }>(`/api/suppliers/unsettled-summary`);
      return res.summary || [];
    },
  );
}

// Product-supplier aggregate balances (Inventory-linked suppliers). Raw array.
export async function getSupplierProductBalances() {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getProductBalances(),
    async () => {
      const res = await requestJson<{ success: boolean; balances: any[] }>(
        `/api/suppliers/product-balances`,
      );
      return res.balances || [];
    },
  );
}

// Inventory items sourced from one product supplier. Raw array.
export async function getSupplierProductItems(supplierId: number) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getProductItems(supplierId),
    async () => {
      const res = await requestJson<{ success: boolean; items: any[] }>(
        `/api/suppliers/${supplierId}/product-items`,
      );
      return res.items || [];
    },
  );
}

// Purchase (delivery batch) records for a product supplier. Raw array.
export async function getSupplierPurchases(supplierId: number) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getPurchases(supplierId),
    async () => {
      const res = await requestJson<{ success: boolean; purchases: any[] }>(
        `/api/suppliers/${supplierId}/purchases`,
      );
      return res.purchases || [];
    },
  );
}

// Log a delivery batch for a product supplier (FIFO payment coverage).
// NOTE: the core SupplierService.createPurchase return shape is unusual — on
// success it returns the raw SupplierPurchase entity (no `success` wrapper),
// only returning `{ success: false, error }` on failure (see
// packages/core/src/services/SupplierService.ts createPurchase). This wrapper
// passes the result through unchanged on both transports rather than
// reshaping it, matching what the (currently unused-by-the-page)
// useCreatePurchaseMutation hook already expected from the Electron path.
export async function createSupplierPurchase(
  data: SupplierPurchaseCreatePayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.createPurchase(data),
    async () =>
      requestJson<any>(`/api/suppliers/${data.supplier_id}/purchases`, {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

// LIRA-087 (migration v189) — record a supplier debt without a product line
// yet; a later `receiveStock` call can attach products to it via
// `attach_to_recorded_debt_id`. Envelope { success, ledgerEntryId?,
// transactionId?, error? } — WRITE path, returns the envelope (not the raw
// IPC shape — reads return raw, writes return the envelope, per the adapter
// contract).
export async function recordSupplierDebt(
  data: SupplierRecordDebtPayload,
  opts?: WriteOptions,
): Promise<{
  success: boolean;
  ledgerEntryId?: number;
  transactionId?: number;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.recordDebt(data),
    async () =>
      requestJson<{
        success: boolean;
        ledgerEntryId?: number;
        transactionId?: number;
        error?: string;
      }>(`/api/suppliers/${data.supplier_id}/record-debt`, {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

// LIRA-087 — the picker list for stock intake's "attach to a recorded debt"
// flow. READ path, raw array (not the envelope), matching
// getSupplierProductStockValue's convention above.
export async function getOpenRecordedSupplierDebts(
  supplierId: number,
): Promise<any[]> {
  return ipcOrHttp(
    async () => getElectronApi().suppliers.getOpenRecordedDebts(supplierId),
    async () => {
      const res = await requestJson<{
        success: boolean;
        debts: any[];
      }>(`/api/suppliers/${supplierId}/recorded-debts`);
      return res.debts || [];
    },
  );
}

// ==================== Rates API ====================
// New schema (v30): one row per non-USD currency
// { to_code, market_rate, delta, is_stronger }

export async function getRates() {
  if (isElectron()) {
    return (window as any).api.rates.list();
  }
  const res = await requestJson<{ success: boolean; rates: any[] }>(
    `/api/rates`,
  );
  return res.rates || [];
}

export async function setRate(data: SetRatePayload) {
  return ipcOrHttp(
    async () => getElectronApi().rates.set(data),
    async () =>
      requestJson<{ success: boolean; error?: string }>("/api/rates", {
        method: "POST",
        body: data,
      }),
  );
}

export async function deleteRate(to_code: string) {
  return ipcOrHttp(
    async () => getElectronApi().rates.delete(to_code),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/rates/${to_code}`,
        { method: "DELETE" },
      ),
  );
}

// ==================== Users API ====================

/** One row of the Settings › Users list (every non-admin account this
 *  tenant has). Not imported from `@liratek/core`: `UserRepository`'s safe
 *  user shape isn't re-exported from either entry point, so this is
 *  hand-kept in sync (same convention as `StockBatchRow` in
 *  `packages/ui/src/api/types.ts`) rather than forcing an import. */
export type NonAdminUser = {
  id: number;
  username: string;
  role: "admin" | "staff";
  is_active: number;
};

/**
 * Read: was a raw `isElectron() ? window.api… : fetch…` transport gate
 * (CLAUDE.md rule 19a) instead of going through `ipcOrHttp` like every other
 * dual-mode function here — it worked on both transports today only because
 * nothing else touched it, not because the pattern was safe. Rewritten to
 * match `createUser` below: the Electron branch returns the RAW array (the
 * preload binding already does, same as before), and the HTTP branch reads
 * `res.users` off the envelope and unwraps to the same raw array — the
 * adapter's read contract (CLAUDE.md Dual-Transport section: reads return
 * the raw shape, writes return the envelope).
 */
/** LIRA-355: every active user, admins included (Settings → Users). Same
 *  read contract as `getNonAdminUsers`: the raw array on both transports. */
export async function getUsers(): Promise<NonAdminUser[]> {
  return ipcOrHttp(
    async () => getElectronApi().auth.getUsers(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        users: NonAdminUser[];
      }>("/api/users");
      return res.users || [];
    },
  );
}

export async function getNonAdminUsers(): Promise<NonAdminUser[]> {
  return ipcOrHttp(
    async () => getElectronApi().auth.getNonAdminUsers(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        users: NonAdminUser[];
      }>("/api/users/non-admins");
      return res.users || [];
    },
  );
}

/** Payload type is DERIVED from `createUserSchema`
 *  (packages/core/src/validators/user.ts), not hand-copied (rule 21) —
 *  same import as `packages/ui/src/api/types.ts`'s `ApiAdapter.createUser`. */
export async function createUser(data: CreateUserInput) {
  return ipcOrHttp(
    async () =>
      getElectronApi().auth.createUser(data.username, data.password, data.role),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/users",
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

export async function setUserActive(userId: number, is_active: boolean) {
  return ipcOrHttp(
    async () => getElectronApi().auth.setUserActive(userId, is_active ? 1 : 0),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/users/${userId}/active`,
        {
          method: "PUT",
          body: { is_active },
        },
      ),
  );
}

export async function setUserRole(userId: number, role: string) {
  return ipcOrHttp(
    async () => getElectronApi().auth.setUserRole(userId, role),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/users/${userId}/role`,
        {
          method: "PUT",
          body: { role },
        },
      ),
  );
}

export async function setUserPassword(userId: number, password: string) {
  return ipcOrHttp(
    async () => getElectronApi().auth.setUserPassword(userId, password),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/users/${userId}/password`,
        {
          method: "PUT",
          body: { password },
        },
      ),
  );
}

// ==================== Activity API ====================

export async function getRecentActivity(limit: number = 100) {
  if (isElectron()) {
    // Electron exposes activity.getRecent(limit)
    return (window as any).api.activity.getRecent(limit);
  }
  const res = await requestJson<{ success: boolean; activities: any[] }>(
    `/api/activity/recent?limit=${limit}`,
  );
  return res.activities || [];
}

// ==================== Transactions API ====================

/** LIRA-348 — `day_from` / `day_to` (the operator's days) and the keyset
 *  cursor `before` come from the shared core schema (rule 21). */
export interface TransactionFiltersParam
  extends TransactionPageFiltersInput, TransactionSaleDrillFiltersInput {
  type?: string;
  status?: string;
  user_id?: number;
  client_id?: number;
  session_id?: number;
  source_table?: string;
  from?: string;
  to?: string;
  provider?: string;
  service_type?: string;
  has_item_key?: boolean;
  search?: string;
  excludeTypes?: string[];
  /** Transactions page multi-select Type filter: a UNION of tuples, OR'd
   *  together server-side (TransactionRepository.getRecent). Type derived
   *  from the shared core schema (rule 21), not hand-written, so this can
   *  never drift from what the REST route/repository actually accept. */
  typeFilters?: TransactionTypeFilterInput[];
}

/**
 * LIRA-389 — the Summary view of Audit & Transactions: the list's own rows
 * grouped by type / service type / product / category, computed on the
 * server for both transports. Payload type from the core schema (rule 21);
 * returns the `{ success, data?, error? }` envelope.
 */
export async function getTransactionSummary(
  payload: TransactionSummaryInput,
): Promise<{
  success: boolean;
  data?: TransactionSummaryResult;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().transactions.summary(payload),
    async () =>
      requestJson<{
        success: boolean;
        data?: TransactionSummaryResult;
        error?: string;
      }>(
        `/api/transactions/summary?${new URLSearchParams({
          payload: JSON.stringify(payload),
        })}`,
      ),
  );
}

export async function getRecentTransactions(
  limit: number = 50,
  filters?: TransactionFiltersParam,
) {
  if (isElectron()) {
    return (window as any).api.transactions.getRecent(limit, filters);
  }
  const params = new URLSearchParams({ limit: String(limit) });
  if (filters) {
    Object.entries(filters).forEach(([k, v]) => {
      if (v === undefined) return;
      if (k === "typeFilters") {
        // `String(v)` on an array of OBJECTS collapses to "[object Object]"
        // (unlike `excludeTypes` above, whose plain strings survive a
        // comma-join) — encode deliberately as JSON instead. The route
        // (backend/src/api/transactions.ts) parses this back and validates
        // it with the same core schema before it ever reaches
        // `json_extract(...) = ?` placeholders (rule 23: never trust a
        // client string without validating its shape first).
        const typeFilters = v as TransactionTypeFilterInput[];
        if (Array.isArray(typeFilters) && typeFilters.length > 0) {
          params.set("typeFilters", JSON.stringify(typeFilters));
        }
        return;
      }
      if (k === "before") {
        // LIRA-348 — the keyset cursor is an object; JSON-encode it like
        // `typeFilters` (the route parses and validates it back).
        params.set("before", JSON.stringify(v));
        return;
      }
      if (k === "sale_category") {
        // LIRA-389 — JSON, so `null` ("no category") survives the query
        // string; the route parses it back through the core schema.
        params.set("sale_category", JSON.stringify(v));
        return;
      }
      params.set(k, String(v));
    });
  }
  const res = await requestJson<{
    success: boolean;
    transactions?: any[];
    error?: string;
  }>(`/api/transactions/recent?${params}`);
  // Rule 19c: a refused read is HTTP 200 + `success: false`. Surface it
  // (the IPC handler throws the same way), never read it as "no rows".
  if (res.success === false) {
    throw new Error(res.error || "Failed to get transactions");
  }
  return res.transactions || [];
}

export async function getTransactionById(id: number) {
  if (isElectron()) {
    return (window as any).api.transactions.getById(id);
  }
  const res = await requestJson<{ success: boolean; transaction: any }>(
    `/api/transactions/${id}`,
  );
  return res.transaction || null;
}

/** RCP-3 service-receipt reprint (rule 19 fix) — the customer-facing payment
 *  legs for a transaction, used by `serviceReceipt.ts`'s
 *  `buildServiceReceiptTextByTransaction`. Was a raw, unguarded
 *  `window.api.transactions.getCustomerLegs()` call with no REST twin —
 *  the Transactions page's reprint button silently couldn't work on web.
 *  Read: returns the RAW array, matching the IPC channel's shape. */
export async function getCustomerFacingLegs(
  transactionId: number,
): Promise<any[]> {
  return ipcOrHttp(
    async () => getElectronApi().transactions.getCustomerLegs(transactionId),
    async () => {
      const res = await requestJson<{ success: boolean; legs?: any[] }>(
        `/api/transactions/${transactionId}/customer-legs`,
      );
      return res.legs ?? [];
    },
  );
}

/** D1 — currency in/out by business date (the Audit page's Cash Report
 *  modal). Was a raw, unguarded `window.api.transactions.getCashFlowByDate()`
 *  call with no REST twin (rule 19a). Read: returns the RAW array. */
export async function getCashFlowByDate(
  from: string,
  to: string,
): Promise<
  Array<{
    date: string;
    currency_code: string;
    total_in: number;
    total_out: number;
  }>
> {
  return ipcOrHttp(
    async () => getElectronApi().transactions.getCashFlowByDate(from, to),
    async () => {
      const res = await requestJson<{
        success: boolean;
        cashFlow?: Array<{
          date: string;
          currency_code: string;
          total_in: number;
          total_out: number;
        }>;
      }>(`/api/transactions/cash-flow-by-date?from=${from}&to=${to}`);
      return res.cashFlow ?? [];
    },
  );
}

/**
 * Resolve the unified transaction for a module row (LIRA-069 W1.c/d) — the
 * History-modal Print button and the auto-print-on-success hook only know
 * the module's own PK (e.g. recharges.id, financial_services.id), never the
 * unified transactions.id `printServiceReceiptByTransaction` needs.
 */
export async function getTransactionBySource(
  sourceTable: string,
  sourceId: number,
) {
  if (isElectron()) {
    return (window as any).api.transactions.getBySource(sourceTable, sourceId);
  }
  const res = await requestJson<{ success: boolean; transaction: any }>(
    `/api/transactions/by-source/${encodeURIComponent(sourceTable)}/${sourceId}`,
  );
  return res.transaction || null;
}

export async function getClientTransactions(
  clientId: number,
  limit: number = 100,
) {
  if (isElectron()) {
    return (window as any).api.transactions.getByClient(clientId, limit);
  }
  const res = await requestJson<{ success: boolean; transactions: any[] }>(
    `/api/transactions/client/${clientId}?limit=${limit}`,
  );
  return res.transactions || [];
}

export async function voidTransaction(id: number, opts?: WriteOptions) {
  if (isElectron()) {
    return (window as any).api.transactions.void(id);
  }
  return requestJson<{ success: boolean; reversalId?: number; error?: string }>(
    `/api/transactions/${id}/void`,
    { method: "POST", idempotencyKey: opts?.idempotencyKey },
  );
}

/**
 * LIRA-236 — the Transactions-page refund modal's `bookedRate`/
 * `bookedRateSource` default (the transaction's own recorded rate, else the
 * day's fallback rate). Read-only, no write — mirrors {@link getSaleRefundPreview}
 * (rule 14: one payload shape, `ipcOrHttp` the only transport branch). Was
 * wired end-to-end on both transports (IPC channel + REST route) with NO
 * frontend caller — `TransactionsViewer.tsx` derived its own fallback rate
 * from `row.exchange_rate` instead, a second definition of the rule (rule
 * 14). This closes that gap.
 */
export async function getRefundBookedRate(
  transactionId: number,
): Promise<
  | { success: true; bookedRate: number; bookedRateSource: BookedRateSource }
  | { success: false; error?: string }
> {
  return ipcOrHttp(
    async () =>
      getElectronApi().transactions.getRefundBookedRate(transactionId),
    async () =>
      requestJson<
        | {
            success: true;
            bookedRate: number;
            bookedRateSource: BookedRateSource;
          }
        | { success: false; error?: string }
      >(`/api/transactions/${transactionId}/refund-booked-rate`),
  );
}

/** A single operator-chosen refund return leg (LIRA-078 method-override).
 *  Type alias for the core schema's own `RefundLegInput` (`refundLegSchema`,
 *  rule 21) — `currencyCode` is `"USD" | "LBP"`, never a hand-typed loose
 *  `string`, so a non-USD/LBP value is a TYPE ERROR here, matching what the
 *  server hard-rejects at runtime. */
export type RefundLegOverride = RefundLegInput;

/** LIRA-143 phase 5 — the phone-refund UI's per-unit flag override, riding
 *  alongside `refundLegs` on the SAME `refundTransaction` call. Type alias
 *  for the core schema's own `RefundUnitExtraInput` (rule 21). */
export type RefundUnitExtraOverride = RefundUnitExtraInput;

/**
 * Refund a transaction. `refundLegs` is optional — omit for the default
 * reversal (mirrors the original payment legs verbatim, pre-LIRA-078
 * behavior, byte-identical); pass one entry per currency to let the operator
 * choose which drawer/method the money returns through instead.
 * `unitExtras` is optional too (LIRA-143 phase 5) — the phone-refund UI's
 * per-unit defective/warranty-override flags, sent on the SAME call.
 *
 * LIRA-236: `exchangeRate` is optional too — the rate RefundMethodModal was
 * showing when the operator confirmed a legs override, so the server can
 * validate the override's TOTAL VALUE at that rate instead of the old
 * per-currency rule. Only meaningful alongside `refundLegs`; omitted when
 * `refundLegs` is (matching "today's default behaviour is unchanged").
 *
 * Owner decision 2026-10-07: `keptChange` is optional too — the cash handed
 * back (`refundLegs`) is short of the refund by a small leftover the shop
 * keeps as profit. Built ONCE here and handed to whichever transport runs
 * (rule 22): the IPC channel's fifth positional argument, or the REST
 * body's `keptChange` key — the same core schema validates both.
 */
export async function refundTransaction(
  id: number,
  refundLegs?: RefundLegOverride[],
  unitExtras?: RefundUnitExtraOverride[],
  exchangeRate?: number,
  keptChange?: RefundKeptChangeInput,
  /** LIRA-342 — the customer gave change back: the IPC channel's sixth
   *  positional argument, or the REST body's `addedChange` key (one core
   *  schema, `refundAddedChangeSchema`). Rides only when present. */
  addedChange?: RefundAddedChangeInput,
  opts?: WriteOptions,
  /** LIRA-413 — refund Discount / Extra (`refundAdjustSchema`): the IPC
   *  channel's 7th / 8th positional arguments, or the REST body's
   *  `refundDiscount` / `refundExtra` keys. Rides only when present. */
  adjust?: RefundAdjustInput,
) {
  if (adjust !== undefined) {
    return ipcOrHttp(
      async () =>
        getElectronApi().transactions.refund(
          id,
          refundLegs,
          unitExtras,
          exchangeRate,
          keptChange,
          addedChange,
          adjust.refundDiscount ?? undefined,
          adjust.refundExtra ?? undefined,
        ),
      async () =>
        requestJson<{ success: boolean; refundId?: number; error?: string }>(
          `/api/transactions/${id}/refund`,
          {
            method: "POST",
            idempotencyKey: opts?.idempotencyKey,
            body: {
              refundLegs,
              refundUnitExtras: unitExtras,
              exchangeRate,
              keptChange,
              ...(addedChange !== undefined ? { addedChange } : {}),
              refundDiscount: adjust.refundDiscount ?? undefined,
              refundExtra: adjust.refundExtra ?? undefined,
            },
          },
        ),
    );
  }
  if (isElectron()) {
    return addedChange !== undefined
      ? (window as any).api.transactions.refund(
          id,
          refundLegs,
          unitExtras,
          exchangeRate,
          keptChange,
          addedChange,
        )
      : (window as any).api.transactions.refund(
          id,
          refundLegs,
          unitExtras,
          exchangeRate,
          keptChange,
        );
  }
  return requestJson<{ success: boolean; refundId?: number; error?: string }>(
    `/api/transactions/${id}/refund`,
    {
      method: "POST",
      idempotencyKey: opts?.idempotencyKey,
      body:
        refundLegs || unitExtras || exchangeRate || keptChange || addedChange
          ? {
              refundLegs,
              refundUnitExtras: unitExtras,
              exchangeRate,
              keptChange,
              ...(addedChange !== undefined ? { addedChange } : {}),
            }
          : undefined,
    },
  );
}

export interface VoidCheckoutGroupResult {
  success: boolean;
  groupId?: string;
  memberCount?: number;
  voidedTransactionIds?: number[];
  reversalIds?: number[];
  error?: string;
}

/**
 * Void every non-voided member of a multi-unit split checkout in ONE
 * transaction (CARRIER_LEGS_VOID_ASYMMETRY.md, design B+). A single void of
 * one member alone (via `voidTransaction`/`refundTransaction` above) is
 * refused by the repository guard — this is the only legitimate way to
 * reverse one.
 */
export async function voidCheckoutGroup(
  groupId: string,
  opts?: WriteOptions,
): Promise<VoidCheckoutGroupResult> {
  if (isElectron()) {
    return (window as any).api.transactions.voidCheckoutGroup(groupId);
  }
  return requestJson<VoidCheckoutGroupResult>(
    `/api/transactions/checkout-group/${encodeURIComponent(groupId)}/void`,
    { method: "POST", idempotencyKey: opts?.idempotencyKey },
  );
}

export interface SessionBasketReversalResult {
  success: boolean;
  sessionId?: number;
  itemCount?: number;
  reversedTransactionIds?: number[];
  reversalIds?: number[];
  error?: string;
}

/**
 * LIRA-201c (OWNER_NOTES_REMAINING_BUILD.md #11-C) — void every item in a
 * customer-session basket, plus its pooled cash leg(s) and pooled debt
 * (Session Debt / CREDIT_DEPOSIT), in ONE transaction. Replaces the
 * "Basket item — see admin to reverse" dead end — a bare
 * `voidTransaction`/`refundTransaction` on a session-linked row is refused
 * by the repository guard. Mirrors `voidCheckoutGroup` immediately above
 * (rule 14).
 */
export async function voidSessionBasket(
  sessionId: number,
  opts?: WriteOptions,
): Promise<SessionBasketReversalResult> {
  if (isElectron()) {
    return (window as any).api.transactions.voidSessionBasket(sessionId);
  }
  return requestJson<SessionBasketReversalResult>(
    `/api/transactions/session-basket/${encodeURIComponent(String(sessionId))}/void`,
    { method: "POST", idempotencyKey: opts?.idempotencyKey },
  );
}

/** Same shape as {@link voidSessionBasket} (rule 14) but keeps every
 *  original item ACTIVE and creates a REFUND row per item. */
export async function refundSessionBasket(
  sessionId: number,
  opts?: WriteOptions,
): Promise<SessionBasketReversalResult> {
  if (isElectron()) {
    return (window as any).api.transactions.refundSessionBasket(sessionId);
  }
  return requestJson<SessionBasketReversalResult>(
    `/api/transactions/session-basket/${encodeURIComponent(String(sessionId))}/refund`,
    { method: "POST", idempotencyKey: opts?.idempotencyKey },
  );
}

/**
 * LIRA-232 phase 2 (SESSION_ITEM_REFUND_PLAN.md §7) — refund ONE (or, with
 * `saleItemId` omitted on a SALE member, every remaining) line of a
 * customer-session basket item. The item-level sibling of
 * {@link refundSessionBasket} above, which reverses the WHOLE basket.
 * `payload` is built ONCE by the caller and handed to this function
 * unchanged (rule 22) — `ipcOrHttp` is the only transport branch. `userId`
 * is never part of the payload: both transports derive it server-side from
 * the authenticated session/JWT, never the client (rule 19c).
 */
export async function refundSessionBasketItem(
  payload: SessionItemRefundPayload,
  opts?: WriteOptions,
): Promise<
  | ({ success: true } & RefundSessionBasketItemResult)
  | { success: false; error?: string }
> {
  return ipcOrHttp(
    async () => getElectronApi().transactions.refundSessionBasketItem(payload),
    async () => {
      const { sessionId, ...body } = payload;
      return requestJson<
        | ({ success: true } & RefundSessionBasketItemResult)
        | { success: false; error?: string }
      >(
        `/api/transactions/session-basket/${encodeURIComponent(String(sessionId))}/items/refund`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body },
      );
    },
  );
}

/**
 * Read-only preview for the item-refund form's pre-fill (the account
 * reduction + default proportional legs). Mirrors {@link getSaleRefundPreview}
 * (LIRA-231) — one payload shape, `ipcOrHttp` as the only transport branch.
 */
export async function getSessionItemRefundPreview(
  payload: SessionItemRefundPreviewPayload,
): Promise<
  | ({ success: true } & SessionItemRefundPreview)
  | { success: false; error?: string }
> {
  return ipcOrHttp(
    async () =>
      getElectronApi().transactions.getSessionItemRefundPreview(payload),
    async () => {
      const { sessionId, transactionId, saleItemId, quantity } = payload;
      const query = new URLSearchParams();
      query.set("transactionId", String(transactionId));
      if (saleItemId !== undefined) query.set("saleItemId", String(saleItemId));
      if (quantity !== undefined) query.set("quantity", String(quantity));
      return requestJson<
        | ({ success: true } & SessionItemRefundPreview)
        | { success: false; error?: string }
      >(
        `/api/transactions/session-basket/${encodeURIComponent(String(sessionId))}/items/refund-preview?${query.toString()}`,
      );
    },
  );
}

export async function getTransactionDailySummary(date: string) {
  if (isElectron()) {
    return (window as any).api.transactions.dailySummary(date);
  }
  const res = await requestJson<{ success: boolean; summary: any }>(
    `/api/transactions/analytics/daily-summary?date=${date}`,
  );
  return res.summary || null;
}

export async function getDebtAging(clientId: number) {
  if (isElectron()) {
    return (window as any).api.transactions.debtAging(clientId);
  }
  const res = await requestJson<{ success: boolean; aging: any }>(
    `/api/transactions/analytics/debt-aging/${clientId}`,
  );
  return res.aging || null;
}

export async function getOverdueDebts() {
  if (isElectron()) {
    return (window as any).api.transactions.overdueDebts();
  }
  const res = await requestJson<{ success: boolean; overdueDebts: any[] }>(
    `/api/transactions/analytics/overdue-debts`,
  );
  return res.overdueDebts || [];
}

export async function getRevenueByType(from: string, to: string) {
  if (isElectron()) {
    return (window as any).api.transactions.revenueByType(from, to);
  }
  const res = await requestJson<{ success: boolean; revenue: any[] }>(
    `/api/transactions/analytics/revenue-by-type?from=${from}&to=${to}`,
  );
  return res.revenue || [];
}

export async function getRevenueByUser(from: string, to: string) {
  if (isElectron()) {
    return (window as any).api.transactions.revenueByUser(from, to);
  }
  const res = await requestJson<{ success: boolean; revenue: any[] }>(
    `/api/transactions/analytics/revenue-by-user?from=${from}&to=${to}`,
  );
  return res.revenue || [];
}

// ==================== Reporting API ====================

export async function getDailySummaries(from: string, to: string) {
  if (isElectron()) {
    return (window as any).api.reporting.dailySummaries(from, to);
  }
  const res = await requestJson<{ success: boolean; summaries: any[] }>(
    `/api/transactions/reports/daily-summaries?from=${from}&to=${to}`,
  );
  return res.summaries || [];
}

export async function getClientHistory(clientId: number, limit?: number) {
  if (isElectron()) {
    return (window as any).api.reporting.clientHistory(clientId, limit);
  }
  const limitParam = limit ? `?limit=${limit}` : "";
  const res = await requestJson<{ success: boolean; history: any }>(
    `/api/transactions/reports/client-history/${clientId}${limitParam}`,
  );
  return res.history || null;
}

export async function getRevenueByModule(from: string, to: string) {
  if (isElectron()) {
    return (window as any).api.reporting.revenueByModule(from, to);
  }
  const res = await requestJson<{ success: boolean; revenue: any[] }>(
    `/api/transactions/reports/revenue-by-module?from=${from}&to=${to}`,
  );
  return res.revenue || [];
}

export async function getReportOverdueDebts() {
  if (isElectron()) {
    return (window as any).api.reporting.overdueDebts();
  }
  const res = await requestJson<{ success: boolean; overdueDebts: any[] }>(
    `/api/transactions/reports/overdue-debts`,
  );
  return res.overdueDebts || [];
}

// ==================== Profits API ====================

export async function getProfitSummary(
  from: string,
  to: string,
): Promise<ProfitSummary> {
  return ipcOrHttp(
    async () => getElectronApi().profits.summary(from, to),
    async () => {
      const qs = new URLSearchParams({ from, to });
      const res = await requestJson<{ success: boolean; data: ProfitSummary }>(
        `/api/profits/summary?${qs}`,
      );
      return res.data;
    },
  );
}

export async function getProfitByModule(
  from: string,
  to: string,
): Promise<ProfitByModule[]> {
  return ipcOrHttp(
    async () => getElectronApi().profits.byModule(from, to),
    async () => {
      const qs = new URLSearchParams({ from, to });
      const res = await requestJson<{
        success: boolean;
        data: ProfitByModule[];
      }>(`/api/profits/by-module?${qs}`);
      return res.data || [];
    },
  );
}

// PROF-DD (2026-09-24, OWNER_NOTES_REMAINING_BUILD.md #14 slice 2) — the By
// Module drill-down's "Show transactions" list.
export async function getProfitModuleDetail(
  moduleKey: string,
  from: string,
  to: string,
): Promise<ProfitModuleDetail> {
  return ipcOrHttp(
    async () => getElectronApi().profits.moduleDetail(moduleKey, from, to),
    async () => {
      const qs = new URLSearchParams({ module: moduleKey, from, to });
      const res = await requestJson<{
        success: boolean;
        data: ProfitModuleDetail;
        error?: string;
      }>(`/api/profits/module-detail?${qs}`);
      // LC-2 precedent (getProfitsCommissions, same file) — this route's
      // query is schema-validated (a missing `module` fails it) and a
      // module the service doesn't support yet (slice 3) throws too, both
      // as HTTP 200 `{success:false, error}` (rule 19c), never a non-2xx
      // requestJson would reject on its own. Throwing here lets the
      // Profits.tsx caller's own catch block show the real reason instead
      // of silently rendering `undefined` as an empty drill-down.
      if (!res.success) {
        throw new Error(
          res.error || "Failed to load transactions for this module.",
        );
      }
      return res.data;
    },
  );
}

export async function getProfitByDate(from: string, to: string) {
  return ipcOrHttp(
    async () => getElectronApi().profits.byDate(from, to),
    async () => {
      const qs = new URLSearchParams({ from, to });
      const res = await requestJson<{ success: boolean; data: any[] }>(
        `/api/profits/by-date?${qs}`,
      );
      return res.data || [];
    },
  );
}

export async function getProfitByPaymentMethod(from: string, to: string) {
  return ipcOrHttp(
    async () => getElectronApi().profits.byPaymentMethod(from, to),
    async () => {
      const qs = new URLSearchParams({ from, to });
      const res = await requestJson<{ success: boolean; data: any[] }>(
        `/api/profits/by-payment-method?${qs}`,
      );
      return res.data || [];
    },
  );
}

// Commissions tab (OWNER_NOTES_2026-09-21.md §6, lane LC) — a NEW,
// Profits-gated read path, separate from `getOMTAnalytics`/
// `getSuppliersUnsettledSummary` (those keep serving the Services/Recharge
// pages unchanged). Read — raw shape (adapter contract: reads return raw).
export async function getProfitsCommissions(
  from: string,
  to: string,
): Promise<CommissionsReport> {
  return ipcOrHttp(
    async () => getElectronApi().profits.commissions(from, to),
    async () => {
      const qs = new URLSearchParams({ from, to });
      const res = await requestJson<{
        success: boolean;
        data: CommissionsReport;
        error?: string;
      }>(`/api/profits/commissions?${qs}`);
      // LC-2 (round-2 review, OWNER_NOTES_2026-09-21.md §6, lane LC): the
      // route answers a validation failure — including an EMPTY from/to,
      // which `commissionsReportQuerySchema`'s regex rejects rather than
      // falling back to today() the way every other Profits route's
      // `|| todayISO()` would have — with HTTP 200 `{success:false, error}`
      // (rule 19c). `return res.data` used to swallow that into
      // `setCommissionsReport(undefined)`: no error box, no loading state,
      // a silently blank tab, defeating the PA-4.16 error state this same
      // lane ships for every other failure mode. Throwing here lets
      // Profits.tsx's `loadCommissions` catch block (already wired for
      // PA-4.16) show it instead.
      if (!res.success) {
        throw new Error(res.error || "Failed to load commissions report");
      }
      return res.data;
    },
  );
}

// ---------------------------------------------------------------------------
// Profits password gate — status/set/unlock/lock. IPC returns the raw shape
// for the status check (no envelope), the envelope for the write/mutating
// calls, matching the frozen contract. REST mirrors the same shapes; the 7
// profit data routes now 403 `{ success: false, error: "Profits locked" }`
// when locked, which surfaces here as a thrown ApiError (httpClient.ts) —
// callers (ProfitsPasswordGate, Profits.tsx's existing bare `catch` blocks)
// already treat a rejected fetch as "failed to load", so a lock 403 is a
// catchable error, never an unhandled crash.
// ---------------------------------------------------------------------------

export async function getProfitsPasswordStatus(): Promise<{
  isSet: boolean;
}> {
  return ipcOrHttp(
    async () => getElectronApi().profits.passwordStatus(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        data: { isSet: boolean };
      }>(`/api/profits/password-status`);
      return res.data;
    },
  );
}

export async function setProfitsPassword(
  password: string,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().profits.setPassword(password),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/profits/password`,
        { method: "PUT", body: { password } },
      ),
  );
}

export async function unlockProfits(
  password: string,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().profits.unlock(password),
    async () =>
      requestJson<{ success: boolean; error?: string }>(`/api/profits/unlock`, {
        method: "POST",
        body: { password },
      }),
  );
}

export async function lockProfits(): Promise<{ success: boolean }> {
  return ipcOrHttp(
    async () => getElectronApi().profits.lock(),
    async () =>
      requestJson<{ success: boolean }>(`/api/profits/lock`, {
        method: "POST",
      }),
  );
}

export async function getProfitByUser(from: string, to: string) {
  return ipcOrHttp(
    async () => getElectronApi().profits.byUser(from, to),
    async () => {
      const qs = new URLSearchParams({ from, to });
      const res = await requestJson<{ success: boolean; data: any[] }>(
        `/api/profits/by-user?${qs}`,
      );
      return res.data || [];
    },
  );
}

export async function getProfitByClient(
  from: string,
  to: string,
  limit?: number,
) {
  return ipcOrHttp(
    async () => getElectronApi().profits.byClient(from, to, limit),
    async () => {
      const qs = new URLSearchParams({ from, to });
      if (limit) qs.set("limit", String(limit));
      const res = await requestJson<{ success: boolean; data: any[] }>(
        `/api/profits/by-client?${qs}`,
      );
      return res.data || [];
    },
  );
}

export async function getPendingProfit(from: string, to: string) {
  return ipcOrHttp(
    async () => getElectronApi().profits.pending(from, to),
    async () => {
      const qs = new URLSearchParams({ from, to });
      const res = await requestJson<{ success: boolean; data: any }>(
        `/api/profits/pending?${qs}`,
      );
      return res.data;
    },
  );
}

// ==================== Reports API ====================

export async function generatePDF(html: string, filename?: string) {
  return ipcOrHttp(
    async () => getElectronApi().report.generatePDF(html, filename),
    async () =>
      requestJson<{ success: boolean; path?: string; error?: string }>(
        "/api/reports/pdf",
        {
          method: "POST",
          body: { html, filename },
        },
      ),
  );
}

export async function backupDatabase() {
  return ipcOrHttp(
    async () => getElectronApi().report.backupDatabase(),
    async () =>
      requestJson<{ success: boolean; path?: string; error?: string }>(
        "/api/reports/backup",
        {
          method: "POST",
        },
      ),
  );
}

export async function listBackups() {
  return ipcOrHttp(
    async () => getElectronApi().report.listBackups(),
    async () =>
      requestJson<{ success: boolean; backups?: any[]; error?: string }>(
        "/api/reports/backups",
      ),
  );
}

export async function verifyBackup(path: string) {
  return ipcOrHttp(
    async () => getElectronApi().report.verifyBackup(path),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        "/api/reports/backup/verify",
        {
          method: "POST",
          body: { path },
        },
      ),
  );
}

export async function restoreDatabase(path: string) {
  return ipcOrHttp(
    async () => getElectronApi().report.restoreDatabase(path),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        "/api/reports/restore",
        {
          method: "POST",
          body: { path },
        },
      ),
  );
}

// ==================== Database Reset API (LIRA-165) ====================

/**
 * The destructive-action preview: exact per-table row counts a reset would
 * delete, shown before the confirmation modal even opens. A READ — resolves
 * to the RAW `DatabaseResetPreview` shape on both transports (rule 19's
 * reads-return-raw-shape convention, same as `getProductSuppliers` above),
 * throwing on a `{success:false}` envelope so the panel's existing
 * loading/error state machine handles it like any other failed load.
 */
export async function getDatabaseResetPreview(): Promise<DatabaseResetPreview> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().database.resetPreview();
      if (!res?.success || !res.data) {
        throw new Error(res?.error ?? "Failed to load reset preview");
      }
      return res.data as DatabaseResetPreview;
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: DatabaseResetPreview;
        error?: string;
      }>("/api/database/reset/preview");
      if (!res.success || !res.data) {
        throw new Error(res.error ?? "Failed to load reset preview");
      }
      return res.data;
    },
  );
}

/**
 * The actual wipe. A WRITE — resolves to the `{ success, data?, error? }`
 * envelope UNTOUCHED (rule 19), so `ResetDataModal` branches on
 * `result.success` itself instead of this function throwing away a failure's
 * `error`.
 *
 * The REST route answers HTTP 200 even on a rejected reset (rule 19c
 * envelope parity), but a role/auth failure ahead of the route (403/401) or
 * an unhandled 500 is still a non-2xx, and `requestJson` REJECTS with a
 * plain `{status, message, details}` object on those — NOT an `Error` — so
 * `messageFrom` (not `instanceof Error`) is what actually recovers the real
 * reason instead of a generic "unexpected error".
 */
export async function resetDatabase(input: DatabaseResetPayload): Promise<{
  success: boolean;
  data?: DatabaseResetResult;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().database.reset(input),
    async () => {
      try {
        return await requestJson<{
          success: boolean;
          data?: DatabaseResetResult;
          error?: string;
        }>("/api/database/reset", { method: "POST", body: input });
      } catch (err) {
        return { success: false, error: messageFrom(err, "Reset failed") };
      }
    },
  );
}

export async function createCurrency(
  code: string,
  name: string,
  symbol?: string,
  decimalPlaces?: number,
) {
  // The REST body is the schema's own shape (rule 21); the preload binding
  // builds the identical object from the same positional args.
  const body: CreateCurrencyPayload = {
    code,
    name,
    symbol,
    decimal_places: decimalPlaces,
  };
  return ipcOrHttp(
    async () =>
      getElectronApi().currencies.create(code, name, symbol, decimalPlaces),
    async () =>
      requestJson<{ success: boolean; error?: string; id?: number }>(
        `/api/currencies`,
        { method: "POST", body },
      ),
  );
}

export async function updateCurrency(id: number, data: UpdateCurrencyPayload) {
  return ipcOrHttp(
    async () => getElectronApi().currencies.update({ id, ...data }),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/currencies/${id}`,
        {
          method: "PUT",
          body: data,
        },
      ),
  );
}

export async function deleteCurrency(id: number) {
  return ipcOrHttp(
    async () => getElectronApi().currencies.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/currencies/${id}`,
        {
          method: "DELETE",
        },
      ),
  );
}

// ==================== Module API ====================

export async function getModules() {
  return ipcOrHttp(
    async () => getElectronApi().modules.list(),
    async () => {
      const res = await requestJson<{ success: boolean; modules: any[] }>(
        `/api/modules`,
      );
      return res.modules;
    },
  );
}

export async function getEnabledModules() {
  return ipcOrHttp(
    async () => getElectronApi().modules.enabled(),
    async () => {
      const res = await requestJson<{ success: boolean; modules: any[] }>(
        `/api/modules/enabled`,
      );
      return res.modules;
    },
  );
}

export async function getToggleableModules() {
  return ipcOrHttp(
    async () => getElectronApi().modules.toggleable(),
    async () => {
      const res = await requestJson<{ success: boolean; modules: any[] }>(
        `/api/modules/toggleable`,
      );
      return res.modules;
    },
  );
}

export async function setModuleEnabled(key: string, enabled: boolean) {
  return ipcOrHttp(
    async () => getElectronApi().modules.setEnabled(key, enabled),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/modules/${key}/enabled`,
        {
          method: "PATCH",
          body: { enabled },
        },
      ),
  );
}

export async function reorderModules(orderedKeys: string[]) {
  return ipcOrHttp(
    async () => getElectronApi().modules.reorder(orderedKeys),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/modules/reorder`,
        {
          method: "POST",
          body: { orderedKeys },
        },
      ),
  );
}

// ==================== Payment Method API ====================

export type PaymentMethodEntity = {
  id: number;
  code: string;
  label: string;
  drawer_name: string;
  affects_drawer: number;
  sort_order: number;
  is_active: number;
  is_system: number;
  created_at: string;
};

export async function getPaymentMethods(): Promise<PaymentMethodEntity[]> {
  return ipcOrHttp(
    async () => getElectronApi().paymentMethods.list(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        methods: PaymentMethodEntity[];
      }>(`/api/payment-methods`);
      return res.methods;
    },
  );
}

export async function getActivePaymentMethods(): Promise<
  PaymentMethodEntity[]
> {
  return ipcOrHttp(
    async () => getElectronApi().paymentMethods.listActive(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        methods: PaymentMethodEntity[];
      }>(`/api/payment-methods/active`);
      return res.methods;
    },
  );
}

export async function createPaymentMethod(data: CreatePaymentMethodPayload) {
  return ipcOrHttp(
    async () => getElectronApi().paymentMethods.create(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/payment-methods`,
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

export async function updatePaymentMethod(
  id: number,
  data: UpdatePaymentMethodPayload,
) {
  return ipcOrHttp(
    async () => getElectronApi().paymentMethods.update(id, data),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/payment-methods/${id}`,
        {
          method: "PUT",
          body: data,
        },
      ),
  );
}

export async function deletePaymentMethod(id: number) {
  return ipcOrHttp(
    async () => getElectronApi().paymentMethods.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/payment-methods/${id}`,
        {
          method: "DELETE",
        },
      ),
  );
}

export async function reorderPaymentMethods(ids: number[]) {
  return ipcOrHttp(
    async () => getElectronApi().paymentMethods.reorder(ids),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/payment-methods/reorder`,
        {
          method: "PUT",
          body: { ids },
        },
      ),
  );
}

// ==================== Service Provider API ====================
// FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 4a — the real provider
// list behind the Partners "System Association" dropdown (previously
// hardcoded to `{None, <shop's non-owned system>}`).

export type ServiceProviderEntity = {
  id: number;
  code: string;
  label: string;
  drawer_name: string;
  is_system_provider: number;
  sort_order: number;
  is_active: number;
  is_system: number;
  created_at: string;
};

export async function getActiveServiceProviders(): Promise<
  ServiceProviderEntity[]
> {
  return ipcOrHttp(
    async () => getElectronApi().serviceProviders.listActive(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        providers: ServiceProviderEntity[];
      }>(`/api/service-providers/active`);
      return res.providers;
    },
  );
}

// §5b phase 5 — the write path: ServiceProviderRepository's create/update/
// delete existed since phase 1 but nothing exposed them. See
// ServiceProviderService's own doc comment for the two money-safety
// invariants (new providers always settle to `General`; `code` is never
// editable) enforced at the service layer on BOTH transports.

/** ALL service providers (including inactive/system) — the Settings
 *  management UI. */
export async function getServiceProviders(): Promise<ServiceProviderEntity[]> {
  return ipcOrHttp(
    async () => getElectronApi().serviceProviders.list(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        providers: ServiceProviderEntity[];
      }>(`/api/service-providers`);
      return res.providers;
    },
  );
}

export async function createServiceProvider(
  data: CreateServiceProviderPayload,
) {
  return ipcOrHttp(
    async () => getElectronApi().serviceProviders.create(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/service-providers`,
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

export async function updateServiceProvider(
  id: number,
  data: UpdateServiceProviderPayload,
) {
  return ipcOrHttp(
    async () => getElectronApi().serviceProviders.update(id, data),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/service-providers/${id}`,
        {
          method: "PUT",
          body: data,
        },
      ),
  );
}

export async function deleteServiceProvider(id: number) {
  return ipcOrHttp(
    async () => getElectronApi().serviceProviders.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/service-providers/${id}`,
        {
          method: "DELETE",
        },
      ),
  );
}

// ==================== Currency–Module API ====================

export async function getModulesForCurrency(code: string) {
  return ipcOrHttp(
    async () => getElectronApi().currencies.getModules(code),
    async () => {
      const res = await requestJson<{ success: boolean; modules: string[] }>(
        `/api/currencies/${code}/modules`,
      );
      return res.modules;
    },
  );
}

export async function getCurrenciesByModule(moduleKey: string) {
  return ipcOrHttp(
    async () => getElectronApi().currencies.byModule(moduleKey),
    async () => {
      const res = await requestJson<{ success: boolean; currencies: any[] }>(
        `/api/currencies/by-module/${moduleKey}`,
      );
      return res.currencies;
    },
  );
}

export async function getFullCurrenciesByDrawer(drawerName: string) {
  return ipcOrHttp(
    async () => getElectronApi().currencies.fullForDrawer(drawerName),
    async () => {
      const res = await requestJson<{ success: boolean; currencies: any[] }>(
        `/api/currencies/by-drawer/${drawerName}`,
      );
      return res.currencies;
    },
  );
}

export async function setModulesForCurrency(code: string, modules: string[]) {
  return ipcOrHttp(
    async () => getElectronApi().currencies.setModules(code, modules),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/currencies/${code}/modules`,
        {
          method: "PUT",
          body: { modules },
        },
      ),
  );
}

// ==================== Currency–Drawer API ====================

export async function getAllDrawerCurrencies(): Promise<
  Record<string, string[]>
> {
  return ipcOrHttp(
    async () => getElectronApi().currencies.allDrawerCurrencies(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        drawerCurrencies: Record<string, string[]>;
      }>(`/api/currencies/drawer-currencies`);
      return res.drawerCurrencies;
    },
  );
}

export async function getCountableDrawerCurrencies(): Promise<
  Record<string, string[]>
> {
  return ipcOrHttp(
    async () => getElectronApi().currencies.countableDrawerCurrencies(),
    async () => {
      const res = await requestJson<{
        success: boolean;
        drawerCurrencies: Record<string, string[]>;
      }>(`/api/currencies/countable-drawer-currencies`);
      return res.drawerCurrencies;
    },
  );
}

export async function getCurrenciesForDrawer(
  drawerName: string,
): Promise<string[]> {
  return ipcOrHttp(
    async () => getElectronApi().currencies.forDrawer(drawerName),
    async () => {
      const res = await requestJson<{
        success: boolean;
        currencies: string[];
      }>(`/api/currencies/drawers/${drawerName}/currencies`);
      return res.currencies;
    },
  );
}

export async function getDrawersForCurrency(code: string): Promise<string[]> {
  return ipcOrHttp(
    async () => getElectronApi().currencies.getDrawers(code),
    async () => {
      const res = await requestJson<{
        success: boolean;
        drawers: string[];
      }>(`/api/currencies/${code}/drawers`);
      return res.drawers;
    },
  );
}

export async function setDrawerCurrencies(
  drawerName: string,
  currencies: string[],
) {
  return ipcOrHttp(
    async () =>
      getElectronApi().currencies.setDrawerCurrencies(drawerName, currencies),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/currencies/drawers/${drawerName}/currencies`,
        {
          method: "PUT",
          body: { currencies },
        },
      ),
  );
}

// Customer Sessions

export async function getConfiguredDrawerNames(): Promise<string[]> {
  return ipcOrHttp(
    async () => getElectronApi().currencies.configuredDrawers(),
    async () => {
      // Fall back to getting drawer names from drawer currencies keys
      const all = await getAllDrawerCurrencies();
      return Object.keys(all);
    },
  );
}

export async function startSession(
  data: StartSessionInput,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => {
      const api = getElectronApi();
      if (!api.session?.start) {
        throw new Error("Electron session API not available");
      }
      const username = localStorage.getItem("username") || "unknown";
      return api.session.start({ ...data, started_by: username });
    },
    async () =>
      requestJson<{ success: boolean; sessionId?: number; error?: string }>(
        "/api/sessions/start",
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function getActiveSession() {
  return ipcOrHttp(
    async () => {
      const api = getElectronApi();
      if (!api.session?.getActive) {
        throw new Error("Electron session API not available");
      }
      return api.session.getActive();
    },
    async () =>
      requestJson<{
        success: boolean;
        session?: {
          id: number;
          customer_name?: string;
          customer_phone?: string;
          customer_notes?: string;
          started_at: string;
          closed_at?: string;
          started_by: string;
          closed_by?: string;
          is_active: 1 | 0;
        };
        error?: string;
      }>("/api/sessions/active"),
  );
}

export async function getSessionDetails(sessionId: number) {
  return ipcOrHttp(
    async () => {
      const api = getElectronApi();
      if (!api.session?.get) {
        throw new Error("Electron session API not available");
      }
      return api.session.get(sessionId);
    },
    async () =>
      requestJson<{
        success: boolean;
        session?: any;
        transactions?: any[];
        error?: string;
      }>(`/api/sessions/${sessionId}`),
  );
}

export async function updateSession(
  sessionId: number,
  data: UpdateSessionInput,
) {
  return ipcOrHttp(
    async () => {
      const api = getElectronApi();
      if (!api.session?.update) {
        throw new Error("Electron session API not available");
      }
      return api.session.update(sessionId, data);
    },
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/sessions/${sessionId}`,
        {
          method: "PUT",
          body: data,
        },
      ),
  );
}

export async function closeSession(sessionId: number, opts?: WriteOptions) {
  return ipcOrHttp(
    async () => {
      const api = getElectronApi();
      if (!api.session?.close) {
        throw new Error("Electron session API not available");
      }
      const username = localStorage.getItem("username") || "unknown";
      return api.session.close(sessionId, username);
    },
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/sessions/${sessionId}/close`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
        },
      ),
  );
}

export async function listSessions(limit = 50, offset = 0) {
  return ipcOrHttp(
    async () => {
      const api = getElectronApi();
      if (!api.session?.list) {
        throw new Error("Electron session API not available");
      }
      return api.session.list(limit, offset);
    },
    async () => {
      const qs = new URLSearchParams({
        limit: limit.toString(),
        offset: offset.toString(),
      });
      return requestJson<{
        success: boolean;
        sessions?: any[];
        error?: string;
      }>(`/api/sessions?${qs.toString()}`);
    },
  );
}

export async function linkTransactionToSession(
  data: LinkSessionTransactionInput,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => {
      const api = getElectronApi();
      if (!api.session?.linkTransaction) {
        throw new Error("Electron session API not available");
      }
      return api.session.linkTransaction(data);
    },
    async () =>
      requestJson<{ success: boolean; linked: boolean; error?: string }>(
        "/api/sessions/link-transaction",
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

// ── Session read + cart (WP2) — dual-mode, matching window.api.session ──────

export async function getActiveSessions() {
  return ipcOrHttp(
    async () => getElectronApi().session.getActiveSessions(),
    async () =>
      requestJson<{ success: boolean; sessions?: any[]; error?: string }>(
        "/api/sessions/active-list",
      ),
  );
}

export async function getSessionsByDateRange(from: string, to: string) {
  return ipcOrHttp(
    async () => getElectronApi().session.getByDateRange(from, to),
    async () =>
      requestJson<{ success: boolean; sessions?: any[]; error?: string }>(
        `/api/sessions/range?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      ),
  );
}

export async function getTodaySessions() {
  return ipcOrHttp(
    async () => getElectronApi().session.getTodaySessions(),
    async () =>
      requestJson<{ success: boolean; sessions?: any[]; error?: string }>(
        "/api/sessions/today",
      ),
  );
}

export async function getTodayAllSessions() {
  return ipcOrHttp(
    async () => getElectronApi().session.getTodayAllSessions(),
    async () =>
      requestJson<{ success: boolean; sessions?: any[]; error?: string }>(
        "/api/sessions/today-all",
      ),
  );
}

export async function getSessionsByCustomer(data: {
  customerName: string;
  customerPhone?: string;
}) {
  return ipcOrHttp(
    async () => getElectronApi().session.getByCustomer(data),
    async () => {
      const qs = new URLSearchParams({ name: data.customerName });
      if (data.customerPhone) qs.set("phone", data.customerPhone);
      return requestJson<{
        success: boolean;
        sessions?: any[];
        error?: string;
      }>(`/api/sessions/by-customer?${qs.toString()}`);
    },
  );
}

export async function deleteSession(sessionId: number) {
  return ipcOrHttp(
    async () => getElectronApi().session.delete(sessionId),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/sessions/${sessionId}`,
        { method: "DELETE" },
      ),
  );
}

export async function sessionCartGet(sessionId: number) {
  return ipcOrHttp(
    async () => getElectronApi().session.cartGet(sessionId),
    async () =>
      requestJson<{ success: boolean; items?: any[]; error?: string }>(
        `/api/sessions/${sessionId}/cart`,
      ),
  );
}

export async function sessionCartAdd(
  sessionId: number,
  item: SessionCartAddInput,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().session.cartAdd(sessionId, item),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/sessions/${sessionId}/cart`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: item },
      ),
  );
}

export async function sessionCartRemove(sessionId: number, itemId: string) {
  return ipcOrHttp(
    async () => getElectronApi().session.cartRemove(sessionId, itemId),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/sessions/${sessionId}/cart/${encodeURIComponent(itemId)}`,
        { method: "DELETE" },
      ),
  );
}

export async function sessionCartClear(sessionId: number) {
  return ipcOrHttp(
    async () => getElectronApi().session.cartClear(sessionId),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/sessions/${sessionId}/cart`,
        { method: "DELETE" },
      ),
  );
}

// Basket checkout — dual-mode. Both transports feed the same core
// SessionCheckoutService (WP4). REST route: POST /api/sessions/checkout.
export async function processSessionCheckout(
  data: SessionCheckoutPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().session.checkout(data),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        "/api/sessions/checkout",
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

// ── LIRA-326: Mobile Recharge basket checkout (dual-mode) ──
// A basket of 2+ providers paid once; the server records it as an automatic
// walk-in customer session. Writes return the envelope.
export async function rechargeBasketCheckout(
  data: RechargeBasketCheckoutPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().rechargeBasket.checkout(data),
    async () =>
      requestJson<{
        success: boolean;
        sessionId?: number;
        checkoutTotalUsd?: number;
        checkoutTotalLbp?: number;
        itemCount?: number;
        error?: string;
      }>("/api/recharge-basket/checkout", {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

// ── LIRA-327: basket-wide For Partner submit (dual-mode) ──
// Every provider's partner sales in one all-or-nothing write; the envelope.
export async function rechargePartnerOrder(
  data: RechargePartnerOrderPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().rechargeBasket.partnerOrder(data),
    async () =>
      requestJson<{
        success: boolean;
        ids?: number[];
        error?: string;
      }>("/api/recharge-basket/partner-order", {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

// ── Hold money (dual-mode) — cash held in / collected out of the General drawer ──

export async function holdMoneyList(filter?: {
  status?: "held" | "collected";
}) {
  return ipcOrHttp(
    async () => getElectronApi().holdMoney.list(filter),
    async () => {
      const qs = filter?.status ? `?status=${filter.status}` : "";
      return requestJson<{ success: boolean; data?: any[]; error?: string }>(
        `/api/hold-money${qs}`,
      );
    },
  );
}

export async function holdMoneyActive() {
  return ipcOrHttp(
    async () => getElectronApi().holdMoney.active(),
    async () =>
      requestJson<{ success: boolean; data?: any[]; error?: string }>(
        "/api/hold-money/active",
      ),
  );
}

export async function holdMoneyCreate(
  data: HoldMoneyCreateInput,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().holdMoney.create(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/hold-money",
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

/** Every pickup event (voided or not) for one hold — detail view + void
 *  action source list. */
export async function holdMoneyPickups(holdMoneyId: number) {
  return ipcOrHttp(
    async () => getElectronApi().holdMoney.pickups(holdMoneyId),
    async () =>
      requestJson<{ success: boolean; data?: any[]; error?: string }>(
        `/api/hold-money/${holdMoneyId}/pickups`,
      ),
  );
}

/** LIRA-214 (migration v183) — collect part or all of a hold. Omitting
 *  usd_amount/lbp_amount defaults each to the hold's full remaining
 *  balance in that currency. */
export async function holdMoneyCollect(
  data: HoldMoneyCollectPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().holdMoney.collect(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/hold-money/${data.id}/collect`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

/** Void (reverse) one pickup event — the rule-20 reversal owner. */
export async function holdMoneyVoidPickup(
  pickupId: number,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().holdMoney.voidPickup(pickupId),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/hold-money/pickups/${pickupId}/void`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey },
      ),
  );
}

// ── Service presets (dual-mode) — config CRUD for custom-service templates ──

export async function servicePresetsList(filter?: {
  category?: string;
  includeInactive?: boolean;
}) {
  return ipcOrHttp(
    async () => getElectronApi().servicePresets.list(filter),
    async () => {
      const qs = new URLSearchParams();
      if (filter?.category) qs.set("category", filter.category);
      if (filter?.includeInactive) qs.set("includeInactive", "true");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return requestJson<{ success: boolean; data?: any[]; error?: string }>(
        `/api/service-presets${suffix}`,
      );
    },
  );
}

export async function servicePresetsCreate(data: ServicePresetCreatePayload) {
  return ipcOrHttp(
    async () => getElectronApi().servicePresets.create(data),
    async () =>
      requestJson<{ success: boolean; data?: any; error?: string }>(
        "/api/service-presets",
        { method: "POST", body: data },
      ),
  );
}

export async function servicePresetsUpdate(
  id: number,
  data: ServicePresetUpdatePayload,
) {
  return ipcOrHttp(
    async () => getElectronApi().servicePresets.update(id, data),
    async () =>
      requestJson<{ success: boolean; data?: any; error?: string }>(
        `/api/service-presets/${id}`,
        { method: "PUT", body: data },
      ),
  );
}

export async function servicePresetsDelete(id: number) {
  return ipcOrHttp(
    async () => getElectronApi().servicePresets.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/service-presets/${id}`,
        { method: "DELETE" },
      ),
  );
}

// ── Audit log (dual-mode, read-only) — user-action audit trail ──

export async function auditSearch(
  filters: {
    userId?: number;
    action?: string;
    entityType?: string;
    entityId?: string;
    from?: string;
    to?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } & AuditPageFiltersInput, // LIRA-348 — paging keys from the core schema
) {
  return ipcOrHttp(
    async () => getElectronApi().audit.search(filters),
    async () =>
      requestJson<{
        success: boolean;
        rows?: any[];
        total?: number;
        error?: string;
      }>("/api/audit/search", { method: "POST", body: filters ?? {} }),
  );
}

export async function auditGetRecent(limit?: number) {
  return ipcOrHttp(
    async () => getElectronApi().audit.getRecent(limit),
    async () => {
      const qs = limit ? `?limit=${limit}` : "";
      return requestJson<{ success: boolean; rows?: any[]; error?: string }>(
        `/api/audit/recent${qs}`,
      );
    },
  );
}

export async function auditGetByEntity(entityType: string, entityId: string) {
  return ipcOrHttp(
    async () => getElectronApi().audit.getByEntity(entityType, entityId),
    async () => {
      const qs = new URLSearchParams({ entityType, entityId });
      return requestJson<{ success: boolean; rows?: any[]; error?: string }>(
        `/api/audit/by-entity?${qs.toString()}`,
      );
    },
  );
}

// ── Drawer top-ups (dual-mode) — cash into a drawer / transfer between drawers ──

export async function drawerTopUpSourceDrawers() {
  return ipcOrHttp(
    async () => getElectronApi().drawerTopUp.getSourceDrawers(),
    async () =>
      requestJson<{ success: boolean; data?: any[]; error?: string }>(
        "/api/drawer-topup/source-drawers",
      ),
  );
}

export async function drawerTopUpHistory(limit?: number) {
  return ipcOrHttp(
    async () => getElectronApi().drawerTopUp.getHistory(limit),
    async () => {
      const qs = limit ? `?limit=${limit}` : "";
      return requestJson<{ success: boolean; data?: any[]; error?: string }>(
        `/api/drawer-topup/history${qs}`,
      );
    },
  );
}

export async function drawerTopUpCreate(
  data: DrawerTopUpCreatePayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().drawerTopUp.create(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/drawer-topup",
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

export async function drawerTopUpCreateFromDrawer(
  data: DrawerTopUpFromDrawerPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().drawerTopUp.createFromDrawer(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/drawer-topup/from-drawer",
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

/** Generic, reversible cash transfer between any two of the shop's own
 *  drawers (Primary Cash Drawer plan §8.6) — General <-> the primary cash
 *  drawer (OMT_System/Whish_System) is the pair the UI exposes. Replaces the
 *  retired `drawerTopUpFundSystem` (one-directional float-funding, now-
 *  superseded 2026-07-29 model). Both transports return the envelope
 *  verbatim (rule 19c) — including `code`/`details` for any thrown
 *  `AppError`. This transfer itself is never blocked on insufficient
 *  funds: `InsufficientDrawerFundsError` was deleted when the owner
 *  reversed the no-overdraw rule 2026-08-01 (a source drawer may go
 *  negative; negatives are surfaced in the transfer UI instead of
 *  pre-checked). */
export async function transferBetweenDrawers(
  data: CreateDrawerTransferPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().drawerTopUp.transfer(data),
    async () =>
      requestJson<{
        success: boolean;
        id?: number;
        error?: string;
        code?: string;
        details?: unknown;
      }>("/api/drawer-topup/transfer", {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

// ── Drawer cash-out (dual-mode) — pull physical cash OUT of the General drawer ──

export async function drawerCashoutCreate(
  data: CreateDrawerCashoutPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().drawerCashout.create(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/drawer-cashout",
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

export async function drawerCashoutHistory(limit?: number) {
  return ipcOrHttp(
    async () => getElectronApi().drawerCashout.getHistory(limit),
    async () => {
      const qs = limit ? `?limit=${limit}` : "";
      return requestJson<{ success: boolean; data?: any[]; error?: string }>(
        `/api/drawer-cashout/history${qs}`,
      );
    },
  );
}

// ── Wallet exchange (dual-mode) — convert a provider wallet's OWN USD balance
// to LBP or vice versa (OMT App / Whish App only, never General) ──

export async function walletExchangeCreate(
  data: CreateWalletExchangePayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().walletExchange.create(data),
    async () =>
      requestJson<{
        success: boolean;
        id?: number;
        amountOut?: number;
        error?: string;
      }>("/api/wallet-exchange", {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

export async function walletExchangeHistory(
  drawerName?: "OMT_App" | "Whish_App",
  limit?: number,
) {
  return ipcOrHttp(
    async () => getElectronApi().walletExchange.getHistory(drawerName, limit),
    async () => {
      const params = new URLSearchParams();
      if (drawerName) params.set("drawerName", drawerName);
      if (limit) params.set("limit", String(limit));
      const qs = params.toString() ? `?${params.toString()}` : "";
      return requestJson<{ success: boolean; data?: any[]; error?: string }>(
        `/api/wallet-exchange/history${qs}`,
      );
    },
  );
}

// ── Exchange lots (dual-mode) — cost-basis lot tracking read/admin API for
// exotic-currency exchange positions (EXCHANGE_LOT_SETTLEMENT.md Phase 4a).
// Reads (preview/positions/breakdown) return the RAW data shape — the
// envelope's `success`/`error` are unwrapped here (throwing on failure, same
// convention as `unwrapIpc`); `adjustLotPosition` is a write and returns the
// envelope untouched. ──

interface LotSettlementResultDto {
  id: number | null;
  lot_id: number | null;
  basis_source: "LOT" | "MARKET";
  qty: number;
  unit_cost_usd: number;
  unit_proceeds_usd: number;
  profit_usd: number;
}

type PreviewLotSettlementResponse =
  | { success: true; lotTracked: false; reason?: "NO_RATE_ANCHOR" }
  | {
      success: true;
      lotTracked: true;
      marketUnitCostUsd: number;
      settlements: LotSettlementResultDto[];
      realizedProfitUsd: number;
      coveredQty: number;
      marketQty: number;
    }
  | { success: false; error: string };

export type LotSettlementPreview =
  | { lotTracked: false; reason?: "NO_RATE_ANCHOR" }
  | {
      lotTracked: true;
      marketUnitCostUsd: number;
      settlements: LotSettlementResultDto[];
      realizedProfitUsd: number;
      coveredQty: number;
      marketQty: number;
    };

export async function previewLotSettlement(
  data: PreviewLotSettlementPayload,
): Promise<LotSettlementPreview> {
  const res = await ipcOrHttp<PreviewLotSettlementResponse>(
    async () => getElectronApi().exchangeLots.preview(data),
    async () =>
      requestJson<PreviewLotSettlementResponse>("/api/exchange-lots/preview", {
        method: "POST",
        body: data,
      }),
  );
  if (!res.success) {
    throw new Error(
      "error" in res ? res.error : "Failed to preview exchange lot settlement",
    );
  }
  return res.lotTracked
    ? {
        lotTracked: true,
        marketUnitCostUsd: res.marketUnitCostUsd,
        settlements: res.settlements,
        realizedProfitUsd: res.realizedProfitUsd,
        coveredQty: res.coveredQty,
        marketQty: res.marketQty,
      }
    : { lotTracked: false, ...(res.reason ? { reason: res.reason } : {}) };
}

export interface LotPositionDto {
  currency_code: string;
  open_qty: number;
  avg_unit_cost_usd: number;
  lot_count: number;
  current_market_unit_usd: number | null;
  unrealized_profit_usd: number | null;
}

export async function getLotPositions(): Promise<LotPositionDto[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().exchangeLots.getPositions();
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load exchange lot positions");
      }
      return res.data ?? [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: LotPositionDto[];
        error?: string;
      }>("/api/exchange-lots/positions");
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load exchange lot positions");
      }
      return res.data ?? [];
    },
  );
}

export interface LotSettlementEntityDto extends LotSettlementResultDto {
  tenant_id: number | null;
  settled_by_table: string;
  settled_by_id: number;
  is_refunded: number;
  refunded_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LotSettlementWithLotDto extends LotSettlementEntityDto {
  lot_acquired_at: string | null;
  lot_source_table: string | null;
  lot_source_id: number | null;
}

export interface LotBreakdownDto {
  asSettler: LotSettlementWithLotDto[];
  againstSource: LotSettlementEntityDto[];
}

export async function getLotBreakdown(
  exchangeId: number,
): Promise<LotBreakdownDto> {
  const empty: LotBreakdownDto = { asSettler: [], againstSource: [] };
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().exchangeLots.getBreakdown(exchangeId);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load exchange lot breakdown");
      }
      return res.data ?? empty;
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: LotBreakdownDto;
        error?: string;
      }>(`/api/exchange-lots/breakdown/${exchangeId}`);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load exchange lot breakdown");
      }
      return res.data ?? empty;
    },
  );
}

export async function adjustLotPosition(
  data: AdjustLotPositionPayload,
  opts?: WriteOptions,
) {
  return ipcOrHttp(
    async () => getElectronApi().exchangeLots.adjust(data),
    async () =>
      requestJson<{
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
            settlements: LotSettlementResultDto[];
            realizedProfitUsd: number;
            coveredQty: number;
            marketQty: number;
          };
        };
        error?: string;
      }>("/api/exchange-lots/adjust", {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

// ── Product Units (LIRA-143 Phase 5 — phone IMEI units & warranty). Reads
// return the RAW data shape (throwing on failure, same convention as the
// exchange-lot reads above); `registerProductUnits`/`deleteProductUnit` are
// writes and return the envelope untouched. ──

export interface ProductUnitDto {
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

export interface ProductUnitSummaryDto {
  in_stock: number;
  sold: number;
  defective: number;
}

export interface ProductUnitStoryDto extends ProductUnitDto {
  product_name: string | null;
  /** `products.is_deleted` off the same join as `product_name` — `null` when
   *  the product row is missing, `1` when soft-deleted, `0` when live. Only a
   *  truthy `1` means deleted (LIRA-152). */
  product_deleted: number | null;
  /** The owning MODEL's warranty term — display-only (decision #4 starts the
   *  warranty clock at the sale), never a coverage claim. */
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

export interface RegisterProductUnitsResultDto {
  units: ProductUnitDto[];
  drift: { inStockUnits: number; stockQuantity: number; matches: boolean };
}

export async function registerProductUnits(
  data: RegisterProductUnitsPayload,
): Promise<{
  success: boolean;
  data?: RegisterProductUnitsResultDto;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().productUnits.register(data),
    async () =>
      requestJson("/api/product-units/register", {
        method: "POST",
        body: data,
      }),
  );
}

export async function getProductUnitsForProduct(
  productId: number,
  status?: "IN_STOCK" | "SOLD",
): Promise<ProductUnitDto[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().productUnits.getForProduct(
        productId,
        status,
      );
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load product units");
      }
      return res.data ?? [];
    },
    async () => {
      const qs = status ? `?status=${status}` : "";
      const res = await requestJson<{
        success: boolean;
        data?: ProductUnitDto[];
        error?: string;
      }>(`/api/product-units/for-product/${productId}${qs}`);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load product units");
      }
      return res.data ?? [];
    },
  );
}

/** One row of the Phone Units management view — the unit joined with its
 *  product name, its last sale's provenance, and the computed warranty
 *  verdict. Every sale-side field is `null` for a never-sold unit;
 *  `sale_refunded` is `null` there too (vs `0` = sold, not refunded). */
export interface ProductUnitListRowDto {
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
  /** The owning MODEL's warranty term — display-only, so unsold stock reads
   *  "Not sold (N mo from sale)" rather than "No warranty". */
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

/** `total` is the UNPAGED count over the same filters — the pager's
 *  denominator, not `rows.length`. */
export interface ProductUnitListResultDto {
  rows: ProductUnitListRowDto[];
  total: number;
}

/** Filter/page payload. `limit`/`offset` may be omitted — the shared Zod
 *  schema (`listProductUnitsSchema`) applies 50/0 on BOTH transports. */
export interface ProductUnitListFiltersDto {
  status?: "IN_STOCK" | "SOLD";
  defectiveOnly?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

/** The Phone Units management view read. RAW shape (throws on failure),
 *  same read convention as the fns around it — the caller gets
 *  `{ rows, total }` directly, never the envelope. */
export async function listProductUnits(
  filters: ProductUnitListFiltersDto,
): Promise<ProductUnitListResultDto> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().productUnits.list(filters);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load product units");
      }
      return res.data ?? { rows: [], total: 0 };
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: ProductUnitListResultDto;
        error?: string;
      }>("/api/product-units/list", { method: "POST", body: filters });
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load product units");
      }
      return res.data ?? { rows: [], total: 0 };
    },
  );
}

export async function getProductUnitsSummary(
  productIds: number[],
): Promise<Record<number, ProductUnitSummaryDto>> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().productUnits.getSummary(productIds);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load product unit summary");
      }
      return res.data ?? {};
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: Record<number, ProductUnitSummaryDto>;
        error?: string;
      }>("/api/product-units/summary", {
        method: "POST",
        body: { product_ids: productIds },
      });
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load product unit summary");
      }
      return res.data ?? {};
    },
  );
}

export async function deleteProductUnit(
  unitId: number,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().productUnits.delete(unitId),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/product-units/${unitId}`,
        { method: "DELETE" },
      ),
  );
}

export async function getUnitStory(
  imei: string,
): Promise<ProductUnitStoryDto[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().productUnits.getStory(imei);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load unit story");
      }
      return res.data ?? [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: ProductUnitStoryDto[];
        error?: string;
      }>(`/api/product-units/story?imei=${encodeURIComponent(imei)}`);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load unit story");
      }
      return res.data ?? [];
    },
  );
}

/** Phase 6 refund UI — the units linked to a sale being refunded (imei +
 *  defective checkbox + warranty-override date per unit). */
export async function getProductUnitsForSaleItems(
  saleItemIds: number[],
): Promise<ProductUnitDto[]> {
  return ipcOrHttp(
    async () => {
      const res =
        await getElectronApi().productUnits.getForSaleItems(saleItemIds);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load units for sale items");
      }
      return res.data ?? [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: ProductUnitDto[];
        error?: string;
      }>("/api/product-units/for-sale-items", {
        method: "POST",
        body: { sale_item_ids: saleItemIds },
      });
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load units for sale items");
      }
      return res.data ?? [];
    },
  );
}

/** LIRA-143 Phase 3 (owner decision #2): barcode first, then an active
 *  (IN_STOCK) unit IMEI. `matched_unit` is null on a barcode hit. */
export async function resolveScanCode(code: string): Promise<{
  success: boolean;
  data?: { product: any; matched_unit: ProductUnitDto | null } | null;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.resolveScanCode(code),
    async () =>
      requestJson(
        `/api/inventory/resolve-scan?code=${encodeURIComponent(code)}`,
      ),
  );
}

// ── Categories (LIRA-143 Phase 5 — Settings manager; decision #9's
// tracks_imei_units toggle). Reads return the RAW data shape; writes return
// the envelope untouched — same convention as the fns above. ──

export interface CategoryDto {
  id: number;
  name: string;
  sort_order: number;
  is_active: number;
  tracks_imei_units: number;
  /** LIRA-296 v205: the category's default warranty in months; null = none. */
  warranty_months: number | null;
  /** LIRA-296 P3 (v207): the serial name and the sale-without-unit rule. */
  serial_label?: "IMEI" | "Serial";
  serial_required?: "BLOCK" | "WARN";
}

export async function getCategoriesFull(): Promise<CategoryDto[]> {
  return ipcOrHttp(
    async () => {
      const data = await getElectronApi().inventory.getCategoriesFull();
      return data ?? [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: CategoryDto[];
        error?: string;
      }>("/api/inventory/categories-full");
      if (!res.success) {
        throw new Error(res.error ?? "Failed to load categories");
      }
      return res.data ?? [];
    },
  );
}

/** Plain category NAMES — distinct from `getCategoriesFull` above (which
 *  carries id/sort_order/tracks_imei_units). Was a raw, optional-chained
 *  `window.api?.inventory?.getCategories?.()` call with no REST twin (rule
 *  19a) — the ProductForm silently fell back to its hardcoded default list
 *  in a real browser instead of the tenant's real categories. Read: returns
 *  the RAW array. */
export async function getCategories(): Promise<string[]> {
  return ipcOrHttp(
    async () => {
      const data = await getElectronApi().inventory.getCategories();
      return Array.isArray(data) ? data : [];
    },
    async () => {
      const res = await requestJson<{ success: boolean; data?: string[] }>(
        "/api/inventory/categories",
      );
      return Array.isArray(res?.data) ? res.data : [];
    },
  );
}

export async function createCategory(
  name: string,
): Promise<{ success: boolean; id?: number; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.createCategory(name),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        "/api/inventory/categories",
        { method: "POST", body: { name } },
      ),
  );
}

export async function updateCategory(
  id: number,
  // Rule 21: derived from core's updateCategorySchema (carries the
  // LIRA-296 default warranty_months too).
  data: UpdateCategoryPayload,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.updateCategory(id, data),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/inventory/categories/${id}`,
        { method: "PUT", body: data },
      ),
  );
}

export async function deleteCategory(
  id: number,
): Promise<{ success: boolean; deleted?: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().inventory.deleteCategory(id),
    async () =>
      requestJson<{ success: boolean; deleted?: boolean; error?: string }>(
        `/api/inventory/categories/${id}`,
        { method: "DELETE" },
      ),
  );
}

// WhatsApp
export async function sendWhatsAppTestMessage(
  recipientPhone: string,
  shopName: string,
): Promise<{ success: boolean; messageId?: string; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().whatsapp.sendTest(recipientPhone, shopName),
    async () =>
      requestJson<{ success: boolean; messageId?: string; error?: string }>(
        "/api/whatsapp/send-test",
        {
          method: "POST",
          body: { recipientPhone, shopName },
        },
      ),
  );
}

export async function sendWhatsAppMessage(
  recipientPhone: string,
  message: string,
): Promise<{ success: boolean; messageId?: string; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().whatsapp.sendMessage(recipientPhone, message),
    async () =>
      requestJson<{ success: boolean; messageId?: string; error?: string }>(
        "/api/whatsapp/send-message",
        {
          method: "POST",
          body: { recipientPhone, message },
        },
      ),
  );
}

// =============================================================================
// Item Costs
// =============================================================================

export async function getItemCosts(): Promise<any[]> {
  return ipcOrHttp(
    async () => getElectronApi().itemCosts.getAll(),
    async () => {
      const res = await requestJson<{ success: boolean; costs: any[] }>(
        "/api/item-costs",
      );
      return res.costs ?? [];
    },
  );
}

// Rule 21: payload derived from core's setItemCostSchema (both transports
// validate against it).
export async function setItemCost(
  data: SetItemCostPayload,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().itemCosts.set(data),
    async () =>
      requestJson<{ success: boolean; error?: string }>("/api/item-costs", {
        method: "POST",
        body: data,
      }),
  );
}

// =============================================================================
// Voucher Images
// =============================================================================

export async function getVoucherImages(): Promise<any[]> {
  return ipcOrHttp(
    async () => getElectronApi().voucherImages.getAll(),
    async () => {
      const res = await requestJson<{ success: boolean; images: any[] }>(
        "/api/voucher-images",
      );
      return res.images ?? [];
    },
  );
}

export async function setVoucherImage(
  data: SetVoucherImageInput,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().voucherImages.set(data),
    async () =>
      requestJson<{ success: boolean; error?: string }>("/api/voucher-images", {
        method: "POST",
        body: data,
      }),
  );
}

export async function deleteVoucherImage(
  id: number,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().voucherImages.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/voucher-images/${id}`,
        {
          method: "DELETE",
        },
      ),
  );
}

// =============================================================================
// Custom Services
// =============================================================================

export async function getCustomServices(filter?: {
  date?: string;
  /** LIRA-083 — filter by work status. */
  workStatus?: "Received" | "In_Progress" | "Ready" | "Delivered";
}): Promise<any[]> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.list(filter),
    async () => {
      const qs = new URLSearchParams();
      if (filter?.date) qs.set("date", filter.date);
      if (filter?.workStatus) qs.set("workStatus", filter.workStatus);
      const res = await requestJson<{ success: boolean; services: any[] }>(
        `/api/custom-services?${qs.toString()}`,
      );
      return res.services ?? [];
    },
  );
}

export async function getCustomServicesSummary(): Promise<{
  count: number;
  totalCostUsd: number;
  totalCostLbp: number;
  totalPriceUsd: number;
  totalPriceLbp: number;
  totalProfitUsd: number;
  totalProfitLbp: number;
}> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.summary(),
    async () => {
      const res = await requestJson<{ success: boolean; summary: any }>(
        `/api/custom-services/summary`,
      );
      return res.summary;
    },
  );
}

export async function getCustomServiceById(id: number): Promise<any> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.get(id),
    async () => {
      const res = await requestJson<{ success: boolean; service: any }>(
        `/api/custom-services/${id}`,
      );
      return res.service ?? null;
    },
  );
}

// Rule 21: the payload type is the core schema's input type — never a
// hand-copied literal (the old one lacked payments / kept_change_* /
// voucher_code, which the page sends).
export async function addCustomService(
  data: CreateCustomServicePayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; id?: number; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.add(data),
    async () =>
      requestJson<{ success: boolean; id?: number; error?: string }>(
        `/api/custom-services`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function deleteCustomService(
  id: number,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/custom-services/${id}`,
        {
          method: "DELETE",
        },
      ),
  );
}

// LIRA-155 — advance an insurance-style custom service's fulfilment status
// (ORDERED -> ISSUED -> RECEIVED -> DELIVERED). Moves no money; a rejected
// transition (illegal step, not-found, non-tracked row) answers
// { success: false, error } from the server, not a thrown exception.
export async function advanceCustomServiceFulfillment(
  data: UpdateCustomServiceFulfillmentPayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.advanceFulfillment(data),
    async () =>
      requestJson<{ success: boolean; data?: unknown; error?: string }>(
        `/api/custom-services/fulfillment`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

// LIRA-083 — set a custom service's WORK status (Received/In_Progress/
// Ready/Delivered). Separate axis from fulfillment above and from the
// accounting `status`; no transition-legality check.
export async function setCustomServiceWorkStatus(
  data: UpdateCustomServiceWorkStatusPayload,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.setWorkStatus(data),
    async () =>
      requestJson<{ success: boolean; data?: unknown; error?: string }>(
        `/api/custom-services/work-status`,
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

// LIRA-360 — insurances to remind about (Dashboard card + bell). Reads
// return the raw IPC shape (the array); `client_day` is the shop's own day
// (rule 27), never the server's.
export async function getInsuranceRenewals(
  query: InsuranceRenewalsQueryPayload = { client_day: localDay() },
): Promise<InsuranceRenewal[]> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.insuranceRenewals(query),
    async () => {
      const qs = new URLSearchParams(
        query.client_day ? { client_day: query.client_day } : {},
      );
      const res = await requestJson<{
        success: boolean;
        renewals?: InsuranceRenewal[];
        error?: string;
      }>(`/api/custom-services/insurance-renewals?${qs.toString()}`);
      if (!res.success) throw new Error(res.error ?? "Failed to load");
      return res.renewals ?? [];
    },
  );
}

// LIRA-360 — "Won't renew": take an insurance off the reminders.
export async function dismissInsuranceRenewal(
  data: DismissInsuranceRenewalPayload,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.dismissInsuranceRenewal(data),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/custom-services/insurance-renewals/${encodeURIComponent(String(data.id))}/dismiss`,
        { method: "POST" },
      ),
  );
}

// Edit non-financial metadata (description/client name/phone/note) on a
// custom_services row (the History modal's inline edit). Was a raw,
// unguarded `window.api.customServices.updateMetadata()` call with no REST
// twin (rule 19a) — editing a history row's metadata silently failed in a
// real browser.
export async function updateCustomServiceMetadata(
  data: CustomServiceUpdateMetadataPayload,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().customServices.updateMetadata(data),
    async () =>
      requestJson<{ success: boolean; data?: unknown; error?: string }>(
        `/api/custom-services/update-metadata`,
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

// ==================== Loto API ====================

export async function lotoSell(
  data: LotoSellPayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; ticket?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.sell(data),
    async () =>
      requestJson<{ success: boolean; ticket?: any; error?: string }>(
        `/api/loto/sell`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function lotoGet(
  id: number,
): Promise<{ success: boolean; ticket?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.get(id),
    async () =>
      requestJson<{ success: boolean; ticket?: any; error?: string }>(
        `/api/loto/${id}`,
      ),
  );
}

export async function lotoGetByDateRange(
  from: string,
  to: string,
): Promise<{ success: boolean; tickets?: any[]; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.getByDateRange(from, to),
    async () =>
      requestJson<{ success: boolean; tickets?: any[]; error?: string }>(
        `/api/loto?from=${from}&to=${to}`,
      ),
  );
}

export async function lotoGetUncheckpointed(): Promise<{
  success: boolean;
  tickets?: any[];
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.getUncheckpointed(),
    async () =>
      requestJson<{ success: boolean; tickets?: any[]; error?: string }>(
        `/api/loto/uncheckpointed`,
      ),
  );
}

export async function lotoUpdate(
  id: number,
  data: LotoTicketUpdatePayload,
): Promise<{ success: boolean; ticket?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.update(id, data),
    async () =>
      requestJson<{ success: boolean; ticket?: any; error?: string }>(
        `/api/loto/${id}`,
        {
          method: "PUT",
          body: data,
        },
      ),
  );
}

// Edit a loto TICKET's note — resolves `id` against `loto_tickets`.
// NOT the Checkpoint History modal's inline edit: a checkpoint's note goes
// through `api.loto.checkpoint.update` (IPC `loto:checkpoint:update` / REST
// `PUT /api/loto/checkpoints/:id`) instead, because checkpoint ids come from
// `loto_checkpoints` and the two tables' autoincrement ids can collide.
// CheckpointHistory.tsx used to call this function by mistake, which
// silently rewrote an unrelated ticket's note on an id collision — it has
// since been fixed to call the checkpoint endpoint (see its handleSaveEdit).
// As of writing, this function has no UI caller.
// Was a raw, unguarded `window.api.loto.updateMetadata()` call with no REST
// twin (rule 19a) — editing a history row's note silently failed in a real
// browser.
export async function lotoUpdateMetadata(
  data: LotoUpdateMetadataPayload,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.updateMetadata(data),
    async () =>
      requestJson<{ success: boolean; data?: unknown; error?: string }>(
        `/api/loto/update-metadata`,
        {
          method: "POST",
          body: data,
        },
      ),
  );
}

export async function lotoReport(
  from: string,
  to: string,
): Promise<{
  success: boolean;
  reportData?: LotoReportData;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.report(from, to),
    async () =>
      requestJson<{
        success: boolean;
        reportData?: LotoReportData;
        error?: string;
      }>(`/api/loto/report?from=${from}&to=${to}`),
  );
}

export async function lotoSettlement(
  from: string,
  to: string,
): Promise<{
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
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.settlement(from, to),
    async () =>
      requestJson<{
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
      }>(`/api/loto/settlement?from=${from}&to=${to}`),
  );
}

export async function lotoFeesCreate(
  data: LotoFeePayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; fee?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.fees.create(data),
    async () =>
      requestJson<{ success: boolean; fee?: any; error?: string }>(
        `/api/loto/fees`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function lotoFeesGet(
  year: number,
): Promise<{ success: boolean; fees?: any[]; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.fees.get(year),
    async () =>
      requestJson<{ success: boolean; fees?: any[]; error?: string }>(
        `/api/loto/fees?year=${year}`,
      ),
  );
}

export async function lotoFeesPay(
  id: number,
  opts?: WriteOptions,
): Promise<{ success: boolean; fee?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.fees.pay(id),
    async () =>
      requestJson<{ success: boolean; fee?: any; error?: string }>(
        `/api/loto/fees/${id}/pay`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
        },
      ),
  );
}

export async function lotoSettingsGet(): Promise<{
  success: boolean;
  settings?: Record<string, string>;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.settings.get(),
    async () =>
      requestJson<{
        success: boolean;
        settings?: Record<string, string>;
        error?: string;
      }>(`/api/loto/settings`),
  );
}

export async function lotoSettingsUpdate(
  key: string,
  value: string,
): Promise<{ success: boolean; setting?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.settings.update(key, value),
    async () =>
      requestJson<{ success: boolean; setting?: any; error?: string }>(
        `/api/loto/settings/${key}`,
        {
          method: "PUT",
          body: { value },
        },
      ),
  );
}

// Loto Cash Prize functions

export async function lotoCashPrizeCreate(
  data: LotoCashPrizePayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; prize?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.cashPrize.create(data),
    async () =>
      requestJson<{ success: boolean; prize?: any; error?: string }>(
        `/api/loto/cash-prizes`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function lotoCashPrizeGetByDateRange(
  from: string,
  to: string,
): Promise<{ success: boolean; prizes?: any[]; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.cashPrize.getByDateRange(from, to),
    async () =>
      requestJson<{ success: boolean; prizes?: any[]; error?: string }>(
        `/api/loto/cash-prizes?from=${from}&to=${to}`,
      ),
  );
}

export async function lotoCashPrizeGetUnreimbursed(): Promise<{
  success: boolean;
  prizes?: any[];
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.cashPrize.getUnreimbursed(),
    async () =>
      requestJson<{ success: boolean; prizes?: any[]; error?: string }>(
        `/api/loto/cash-prizes/unreimbursed`,
      ),
  );
}

export async function lotoCashPrizeMarkReimbursed(
  id: number,
  reimbursedDate?: string,
  settlementId?: number,
  opts?: WriteOptions,
): Promise<{ success: boolean; prize?: any; error?: string }> {
  return ipcOrHttp(
    async () =>
      getElectronApi().loto.cashPrize.markReimbursed(
        id,
        reimbursedDate,
        settlementId,
      ),
    async () =>
      requestJson<{ success: boolean; prize?: any; error?: string }>(
        `/api/loto/cash-prizes/${id}/reimburse`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: { reimbursedDate, settlementId },
        },
      ),
  );
}

export async function lotoCashPrizeGetTotalUnreimbursed(): Promise<{
  success: boolean;
  total?: number;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.cashPrize.getTotalUnreimbursed(),
    async () =>
      requestJson<{ success: boolean; total?: number; error?: string }>(
        `/api/loto/cash-prizes/total-unreimbursed`,
      ),
  );
}

// Loto Checkpoint functions

export async function lotoCheckpointCreate(
  data: LotoCheckpointCreatePayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; checkpoint?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.create(data),
    async () =>
      requestJson<{ success: boolean; checkpoint?: any; error?: string }>(
        `/api/loto/checkpoints`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function lotoCheckpointGet(
  id: number,
): Promise<{ success: boolean; checkpoint?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.get(id),
    async () =>
      requestJson<{ success: boolean; checkpoint?: any; error?: string }>(
        `/api/loto/checkpoints/${id}`,
      ),
  );
}

export async function lotoCheckpointGetByDate(
  date: string,
): Promise<{ success: boolean; checkpoint?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.getByDate(date),
    async () =>
      requestJson<{ success: boolean; checkpoint?: any; error?: string }>(
        `/api/loto/checkpoints/date/${date}`,
      ),
  );
}

export async function lotoCheckpointGetByDateRange(
  from: string,
  to: string,
): Promise<{ success: boolean; checkpoints?: any[]; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.getByDateRange(from, to),
    async () =>
      requestJson<{ success: boolean; checkpoints?: any[]; error?: string }>(
        `/api/loto/checkpoints?from=${from}&to=${to}`,
      ),
  );
}

export async function lotoCheckpointGetUnsettled(): Promise<{
  success: boolean;
  checkpoints?: any[];
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.getUnsettled(),
    async () =>
      requestJson<{ success: boolean; checkpoints?: any[]; error?: string }>(
        `/api/loto/checkpoints/unssettled`,
      ),
  );
}

export async function lotoCheckpointUpdate(
  id: number,
  data: LotoCheckpointUpdatePayload,
): Promise<{ success: boolean; checkpoint?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.update(id, data),
    async () =>
      requestJson<{ success: boolean; checkpoint?: any; error?: string }>(
        `/api/loto/checkpoints/${id}`,
        {
          method: "PUT",
          body: data,
        },
      ),
  );
}

export async function lotoCheckpointMarkSettled(
  id: number,
  settledAt?: string,
  settlementId?: number,
  opts?: WriteOptions,
): Promise<{ success: boolean; checkpoint?: any; error?: string }> {
  return ipcOrHttp(
    async () =>
      getElectronApi().loto.checkpoint.markSettled(id, settledAt, settlementId),
    async () =>
      requestJson<{ success: boolean; checkpoint?: any; error?: string }>(
        `/api/loto/checkpoints/${id}/settle`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: { settledAt, settlementId },
        },
      ),
  );
}

export async function lotoCheckpointSettle(
  data: LotoCheckpointSettlePayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; checkpoint?: any; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.settle(data),
    async () =>
      requestJson<{ success: boolean; checkpoint?: any; error?: string }>(
        `/api/loto/checkpoints/${data.id}/settle`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function lotoCheckpointSettleBatch(
  data: LotoCheckpointsSettleBatchPayload,
  opts?: WriteOptions,
): Promise<{ success: boolean; checkpoints?: any[]; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.settleBatch(data),
    async () =>
      requestJson<{ success: boolean; checkpoints?: any[]; error?: string }>(
        `/api/loto/checkpoints/settle-batch`,
        {
          method: "POST",
          idempotencyKey: opts?.idempotencyKey,
          body: data,
        },
      ),
  );
}

export async function lotoCheckpointGetTotalSalesUnsettled(): Promise<{
  success: boolean;
  totalSales?: number;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.getTotalSalesUnsettled(),
    async () =>
      requestJson<{ success: boolean; totalSales?: number; error?: string }>(
        `/api/loto/checkpoints/total-sales-unssettled`,
      ),
  );
}

export async function lotoCheckpointGetTotalCommissionUnsettled(): Promise<{
  success: boolean;
  totalCommission?: number;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.getTotalCommissionUnsettled(),
    async () =>
      requestJson<{
        success: boolean;
        totalCommission?: number;
        error?: string;
      }>(`/api/loto/checkpoints/total-commission-unssettled`),
  );
}

export async function lotoCheckpointGetLast(): Promise<{
  success: boolean;
  checkpoint?: any;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.getLast(),
    async () =>
      requestJson<{ success: boolean; checkpoint?: any; error?: string }>(
        `/api/loto/checkpoints/last`,
      ),
  );
}

export async function lotoCheckpointCreateScheduled(
  checkpointDate?: string,
): Promise<{ success: boolean; checkpoint?: any; error?: string }> {
  return ipcOrHttp(
    async () =>
      getElectronApi().loto.checkpoint.createScheduled(checkpointDate),
    async () =>
      requestJson<{ success: boolean; checkpoint?: any; error?: string }>(
        `/api/loto/checkpoints/scheduled?date=${checkpointDate || ""}`,
      ),
  );
}

export async function lotoCheckpointDelete(
  id: number,
): Promise<{ success: boolean; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().loto.checkpoint.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/loto/checkpoints/${id}`,
        { method: "DELETE" },
      ),
  );
}

// =============================================================================
// Admin — super admin control plane (web-only, plan §5)
//
// There is no Electron equivalent: super admins don't exist in desktop mode
// (single-tenant, fixed tenant context at boot). Every function here throws
// if called from Electron rather than silently no-op'ing or falling back to
// IPC — a misplaced call into this realm is a programming error, not a
// runtime branch, and should fail loudly in development.
// =============================================================================

export type AdminTenantStatus = "active" | "suspended" | "archived";

export type AdminTenant = {
  id: number;
  name: string;
  slug: string;
  status: AdminTenantStatus;
  contact_name: string | null;
  contact_phone: string | null;
  notes: string | null;
  created_at: string;
  user_count: number;
  last_activity: string | null;
  /**
   * LIRA-411 — the shop's support key at a glance. Optional: a backend that
   * predates the support-key routes does not send it, and the row then reads
   * as "Off" rather than failing.
   */
  supportAccess?: SupportAccessSummary;
};

/** Derived from `createTenantSchema` (rule 21) — includes the optional
 * `contactEmail` (LIRA-267 FR-013b). */
export type AdminCreateTenantPayload = CreateTenantBodyInput;

export type AdminUpdateTenantPayload = UpdateTenantPayload;

export type AdminImpersonateResult = {
  tenantName: string;
  token: string;
  /**
   * NOT guaranteed by the documented API contract (plan §5 lists only
   * `{ tenantName, token }`) — the JWT itself has no username claim either.
   * If/when the backend (WP6) adds it to this response, "Connect as admin"
   * forwards it to the new tab the same way it already forwards
   * `tenantName`, and the impersonation banner shows the real username.
   * Until then the banner falls back to a generic label. See
   * ImpersonationBanner / getImpersonationInfo for the fallback chain —
   * flagging this loudly because it's a contract gap, not an oversight.
   */
  username?: string;
  /**
   * Absolute origin the impersonated session belongs on —
   * `https://<slug>.<APP_BASE_DOMAIN>`. null when host tenancy is not
   * configured, in which case the caller opens a relative URL and the
   * session stays on the current origin (the pre-2026-09-09 behaviour).
   */
  targetOrigin?: string | null;
};

function assertWebOnly(action: string): void {
  if (isElectron()) {
    throw new Error(
      `${action} is only available in web mode (super admin control plane)`,
    );
  }
}

/** One tenant's commercial standing, as the control plane reports it. */
export interface AdminSubscription {
  tenant_id: number;
  tenant_name: string;
  tenant_slug: string;
  plan: string;
  status: "active" | "grace" | "read_only";
  current_period_end: string | null;
  grace_ends_at: string | null;
  /** Whether a desktop key is issued. The KEY itself is never listed. */
  license_key: string | null;
  /** RAW JSON text, or null for "every module". */
  entitled_modules: string | null;
  notes: string | null;
  /** LIRA-332: derived on the server, the same as the shop's own status. */
  standing: SubscriptionStanding;
  trial: TrialView | null;
  /** When the shop itself was created. */
  tenant_created_at: string;
  /** LIRA-364: opt-in features super admin switched on; [] = none. */
  enabledFeatures: OptInFeature[];
}

export interface AdminSubscriptionsPayload {
  subscriptions: AdminSubscription[];
  /** Module keys that can be put on a plan, from the DB, not a hand-list. */
  sellableModules: string[];
}

/**
 * Every tenant's standing, plus the catalogue the plan editor needs.
 *
 * Both in one call on purpose: a checkbox list cannot render without the
 * catalogue, so splitting them would only add a way for the page to
 * half-load.
 */
/**
 * Permanently delete a tenant and everything it owns.
 *
 * `confirmSlug` is checked SERVER-side, so the dialog that collects it is
 * a courtesy rather than the protection. Tenant 1 is refused outright.
 */
export async function adminDeleteTenant(
  id: number,
  confirmSlug: string,
): Promise<void> {
  assertWebOnly("Deleting a tenant");
  const res = await requestJson<{ success: boolean; error?: string }>(
    `/api/admin/tenants/${id}`,
    { method: "DELETE", body: { confirmSlug } },
  );
  if (!res.success) throw new Error(res.error || "Failed to delete tenant");
}

/**
 * Change a tenant's public slug, moving its subdomain with it.
 *
 * Separate from adminUpdateTenant on purpose: a slug is where the
 * tenant's staff log in, not an attribute, so it should never ride along
 * with an edit to a contact name.
 */
export async function adminChangeTenantSlug(
  id: number,
  slug: string,
): Promise<void> {
  assertWebOnly("Renaming a tenant");
  const res = await requestJson<{ success: boolean; error?: string }>(
    `/api/admin/tenants/${id}/slug`,
    { method: "PATCH", body: { slug } },
  );
  if (!res.success) throw new Error(res.error || "Failed to change slug");
}

export async function adminListSubscriptions(): Promise<AdminSubscriptionsPayload> {
  assertWebOnly("Listing subscriptions");
  const res = await requestJson<{
    success: boolean;
    data?: AdminSubscriptionsPayload;
    error?: string;
  }>("/api/admin/subscriptions");
  if (!res.success) {
    throw new Error(res.error || "Failed to load subscriptions");
  }
  return res.data ?? { subscriptions: [], sellableModules: [] };
}

export interface AdminSubscriptionPatch {
  /** Present => record a payment and extend to this date (null = no expiry). */
  periodEnd?: string | null;
  /** Present => replace the allowlist. null restores every module. */
  entitledModules?: string[] | null;
  /** Present => set or clear the desktop licence key. */
  licenseKey?: string | null;
}

/**
 * Change one tenant's plan.
 *
 * Only the keys PRESENT are applied, all the way down to the SQL -- so
 * recording a payment cannot blank an allowlist, which (NULL meaning every
 * module) would silently hand a customer the whole app. Do not fill in the
 * other fields here to be helpful.
 */
export async function adminUpdateSubscription(
  tenantId: number,
  patch: AdminSubscriptionPatch,
): Promise<void> {
  assertWebOnly("Updating a subscription");
  const res = await requestJson<{ success: boolean; error?: string }>(
    `/api/admin/subscriptions/${tenantId}`,
    { method: "PATCH", body: patch },
  );
  if (!res.success) {
    throw new Error(res.error || "Failed to update the plan");
  }
}

/**
 * LIRA-332 — the owner's trial actions. Web-only, like every control-plane
 * call; payload types come from the core schemas (rule 21). The admin router
 * answers refusals with 4xx (`requestJson` throws a plain ApiError object),
 * so the server's own sentence ("Choose a date in the future") is lifted out
 * with `messageFrom` and thrown as an Error the modal can show.
 */
async function adminTrialAction(
  path: string,
  body: ActivateSubscriptionInput | ExtendTrialInput,
  fallback: string,
): Promise<void> {
  let res: { success: boolean; error?: unknown };
  try {
    res = await requestJson<{ success: boolean; error?: unknown }>(path, {
      method: "POST",
      body,
    });
  } catch (err) {
    const details = (err as { details?: { error?: unknown } } | null)?.details;
    throw new Error(messageFrom(details?.error ?? err, fallback));
  }
  if (!res.success) throw new Error(messageFrom(res.error, fallback));
}

/** LIRA-364 — Plan window → Features: replace one shop's opt-in features. */
export async function adminSetEnabledFeatures(
  tenantId: number,
  body: SetEnabledFeaturesInput,
): Promise<void> {
  assertWebOnly("Changing a shop's features");
  let res: { success: boolean; error?: unknown };
  try {
    res = await requestJson<{ success: boolean; error?: unknown }>(
      `/api/admin/subscriptions/${tenantId}/features`,
      { method: "PUT", body },
    );
  } catch (err) {
    const details = (err as { details?: { error?: unknown } } | null)?.details;
    throw new Error(
      messageFrom(details?.error ?? err, "Failed to save the features"),
    );
  }
  if (!res.success) {
    throw new Error(messageFrom(res.error, "Failed to save the features"));
  }
}

export async function adminActivateSubscription(
  tenantId: number,
  body: ActivateSubscriptionInput,
): Promise<void> {
  assertWebOnly("Activating a subscription");
  await adminTrialAction(
    `/api/admin/subscriptions/${tenantId}/activate`,
    body,
    "Failed to activate the subscription",
  );
}

export async function adminExtendTrial(
  tenantId: number,
  body: ExtendTrialInput,
): Promise<void> {
  assertWebOnly("Extending a trial");
  await adminTrialAction(
    `/api/admin/subscriptions/${tenantId}/extend-trial`,
    body,
    "Failed to extend the trial",
  );
}

export async function adminSubscriptionHistory(
  tenantId: number,
): Promise<SubscriptionHistoryEntry[]> {
  assertWebOnly("Reading subscription history");
  const res = await requestJson<{
    success: boolean;
    data?: { entries: SubscriptionHistoryEntry[] };
  }>(`/api/admin/subscriptions/${tenantId}/history`);
  return res.success && res.data ? res.data.entries : [];
}

/**
 * Issue a fresh desktop licence key, returned ONCE.
 *
 * Issuing REVOKES the previous key -- the column holds exactly one -- which
 * is the intended way to cut off an install whose machine was sold.
 */
export async function adminIssueLicenseKey(tenantId: number): Promise<string> {
  assertWebOnly("Issuing a licence key");
  const res = await requestJson<{
    success: boolean;
    data?: { licenseKey: string };
    error?: string;
  }>(`/api/admin/subscriptions/${tenantId}/license-key`, {
    method: "POST",
  });
  if (!res.success || !res.data?.licenseKey) {
    throw new Error(res.error || "Failed to issue a licence key");
  }
  return res.data.licenseKey;
}

export async function adminListTenants(): Promise<AdminTenant[]> {
  assertWebOnly("Listing tenants");
  const res = await requestJson<{
    success: boolean;
    data?: { tenants: AdminTenant[] };
    error?: string;
  }>("/api/admin/tenants");
  if (!res.success) throw new Error(res.error || "Failed to load tenants");
  return res.data?.tenants ?? [];
}

// ── LIRA-411 — a shop's read-only support key (contracts/admin-support-keys.md)
//
// Web-only like the rest of the control plane. Response types come from the
// core schemas (rule 21). The routes answer HTTP 200 envelopes
// (`{ success, data?, error?, code? }`), but a 4xx (role/auth, or a router
// that answers refusals with 4xx like the trial actions) makes `requestJson`
// throw a plain `{ status, message, details }` object — both are turned into
// a `SupportKeyActionError` carrying the server's `code`, so the panel can
// word SHOP_INACTIVE / NO_WEB_SHOP / NO_ACTIVE_KEY itself.

/** A refused or failed support-key call. `code` is the server's refusal code
 *  when it sent one (e.g. `NO_ACTIVE_KEY`). */
export class SupportKeyActionError extends Error {
  readonly code: string | null;
  constructor(message: string, code: string | null) {
    super(message);
    this.name = "SupportKeyActionError";
    this.code = code;
  }
}

type SupportKeyEnvelope<T> = {
  success: boolean;
  data?: T;
  error?: unknown;
  code?: string;
};

/**
 * One support-key call. Resolves with the envelope only when
 * `success: true`; every refusal — 200 envelope or thrown 4xx — becomes a
 * `SupportKeyActionError` with the server's code.
 */
async function supportKeyCall<T>(
  tenantId: number,
  suffix: "" | "/renew" | "/revoke",
  method: "GET" | "POST",
  fallback: string,
): Promise<SupportKeyEnvelope<T>> {
  const path = `/api/admin/tenants/${tenantId}/support-key${suffix}`;
  let res: SupportKeyEnvelope<T>;
  try {
    // The POST routes validate an empty `.strict()` body: send `{}` rather
    // than no body, so the validator never sees `undefined`.
    const body: SupportKeyEmptyBodyPayload = {};
    res = await requestJson<SupportKeyEnvelope<T>>(
      path,
      method === "POST" ? { method, body } : undefined,
    );
  } catch (err) {
    const details = (err as { details?: SupportKeyEnvelope<T> } | null)
      ?.details;
    throw new SupportKeyActionError(
      messageFrom(details?.error ?? err, fallback),
      typeof details?.code === "string" ? details.code : null,
    );
  }
  if (!res.success) {
    throw new SupportKeyActionError(
      messageFrom(res.error, fallback),
      typeof res.code === "string" ? res.code : null,
    );
  }
  return res;
}

/** As `supportKeyCall`, for routes whose `data` the caller needs. */
async function supportKeyData<T>(
  tenantId: number,
  suffix: "" | "/renew",
  method: "GET" | "POST",
  fallback: string,
): Promise<T> {
  const res = await supportKeyCall<T>(tenantId, suffix, method, fallback);
  if (res.data === undefined) throw new SupportKeyActionError(fallback, null);
  return res.data;
}

/** GET — status, dates and the 50 newest calls. Never contains the key. */
export async function adminGetSupportKey(
  tenantId: number,
): Promise<SupportKeyAdminStatus> {
  assertWebOnly("Reading support access");
  return supportKeyData<SupportKeyAdminStatus>(
    tenantId,
    "",
    "GET",
    "Failed to load support access",
  );
}

/** POST — turn on: mints a 30-day key, replacing any active one. The full
 *  key is in this response ONLY; the caller must not cache it. */
export async function adminCreateSupportKey(
  tenantId: number,
): Promise<SupportKeyCreated> {
  assertWebOnly("Turning on support access");
  return supportKeyData<SupportKeyCreated>(
    tenantId,
    "",
    "POST",
    "Failed to turn on support access",
  );
}

export async function adminRenewSupportKey(
  tenantId: number,
): Promise<SupportKeyRenewed> {
  assertWebOnly("Renewing support access");
  return supportKeyData<SupportKeyRenewed>(
    tenantId,
    "/renew",
    "POST",
    "Failed to renew support access",
  );
}

export async function adminRevokeSupportKey(tenantId: number): Promise<void> {
  assertWebOnly("Revoking support access");
  // Revoke answers `data: {}`; only `success` matters.
  await supportKeyCall<unknown>(
    tenantId,
    "/revoke",
    "POST",
    "Failed to revoke support access",
  );
}

// ── LIRA-412 — superadmin platform health (contracts/admin-health.md)
//
// Web-only, like the rest of the control plane (no IPC surface). Same error
// model as the support-key calls above: every refusal — 200 envelope or a
// thrown 4xx — becomes a `HealthActionError` with the server's `code`
// (`UNKNOWN_CHECK`, `TOO_SOON`, `CHECKS_OFF`, …) and, for `TOO_SOON`, the
// server's `retryAfterSeconds`, so the page can word them itself.

/** A refused or failed health call. */
export class HealthActionError extends Error {
  readonly code: string | null;
  /** Seconds until "Check now" may run again (`TOO_SOON` only). */
  readonly retryAfterSeconds: number | null;
  constructor(
    message: string,
    code: string | null,
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "HealthActionError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

type HealthEnvelope<T> = {
  success: boolean;
  data?: T;
  error?: unknown;
  code?: string;
  retryAfterSeconds?: number;
};

function healthError(
  env: HealthEnvelope<unknown> | undefined,
  raw: unknown,
  fallback: string,
): HealthActionError {
  return new HealthActionError(
    messageFrom(env?.error ?? raw, fallback),
    typeof env?.code === "string" ? env.code : null,
    typeof env?.retryAfterSeconds === "number" ? env.retryAfterSeconds : null,
  );
}

async function healthData<T>(
  path: string,
  init: Parameters<typeof requestJson>[1],
  fallback: string,
): Promise<T> {
  let res: HealthEnvelope<T>;
  try {
    res = await requestJson<HealthEnvelope<T>>(path, init);
  } catch (err) {
    const details = (err as { details?: HealthEnvelope<T> } | null)?.details;
    throw healthError(details, err, fallback);
  }
  if (!res.success) throw healthError(res, null, fallback);
  if (res.data === undefined) throw new HealthActionError(fallback, null);
  return res.data;
}

/** GET — the overall line and one card per check. */
export async function getPlatformHealth(): Promise<PlatformHealthSummary> {
  assertWebOnly("Reading platform health");
  return healthData<PlatformHealthSummary>(
    "/api/admin/health",
    undefined,
    "Failed to load platform health",
  );
}

/** GET — one check's results, newest first, at most 7 days. */
export async function getHealthHistory(
  checkId: HealthCheckId,
  days = 7,
): Promise<HealthHistoryEntry[]> {
  assertWebOnly("Reading health history");
  return healthData<HealthHistoryEntry[]>(
    `/api/admin/health/${encodeURIComponent(checkId)}/history?days=${days}`,
    undefined,
    "Failed to load health history",
  );
}

/** GET — every card's 7-day status strip, healthy share and 24-hour line. */
export async function getHealthTrends(): Promise<HealthCheckTrend[]> {
  assertWebOnly("Reading health trends");
  return healthData<HealthCheckTrend[]>(
    `/api/admin/health/trends`,
    undefined,
    "Failed to load health trends",
  );
}

/** GET — this month's Fly / Vercel / Cloudflare costs (cached an hour; `refresh` reads again). */
export async function getPlatformCosts(refresh = false): Promise<CostsSummary> {
  assertWebOnly("Reading platform costs");
  return healthData<CostsSummary>(
    `/api/admin/costs${refresh ? "?refresh=1" : ""}`,
    undefined,
    "Failed to load costs",
  );
}

/** GET — phone alerts: set up or not, and the last message's result. */
export async function getHealthAlertStatus(): Promise<HealthAlertStatus> {
  assertWebOnly("Reading phone alerts");
  return healthData<HealthAlertStatus>(
    "/api/admin/health/alerts",
    undefined,
    "Failed to load phone alerts",
  );
}

/** POST — "Send test alert" to the owner's WhatsApp. */
export async function sendHealthTestAlert(): Promise<{ messageId: string | null }> {
  assertWebOnly("Sending a test alert");
  const body: Record<string, never> = {};
  return healthData<{ messageId: string | null }>(
    "/api/admin/health/alerts/test",
    { method: "POST", body },
    "The test alert was not sent",
  );
}

/** POST — run one check now; answers the new card. */
export async function runHealthCheck(
  checkId: HealthCheckId,
): Promise<HealthCheckView> {
  assertWebOnly("Running a health check");
  const body: HealthRunBody = {};
  return healthData<HealthCheckView>(
    `/api/admin/health/${encodeURIComponent(checkId)}/run`,
    { method: "POST", body },
    "Failed to run the health check",
  );
}

export async function adminCreateTenant(
  payload: AdminCreateTenantPayload,
): Promise<AdminTenant> {
  assertWebOnly("Creating a tenant");
  const res = await requestJson<{
    success: boolean;
    data?: { tenant: AdminTenant };
    error?: string;
  }>("/api/admin/tenants", { method: "POST", body: payload });
  if (!res.success || !res.data?.tenant) {
    throw new Error(res.error || "Failed to create tenant");
  }
  return res.data.tenant;
}

// ==================== Sign-up invitations (LIRA-267) ====================
// Web only (super-admin control plane), same as the tenant functions above.

export type { SignupInvitationView };

export interface AdminSignupInvitationList {
  /** False when this deployment cannot email links (no transport or no base
   *  URL) — the page shows a banner and creating an invite would 409. */
  emailConfigured: boolean;
  invitations: SignupInvitationView[];
}

/** The newest invites; `source` (LIRA-278) narrows to admin- or
 * self-started ones. Absent = every source. */
export async function adminListSignupInvitations(
  source?: ListSignupInvitationsQuery["source"],
): Promise<AdminSignupInvitationList> {
  assertWebOnly("Listing sign-up invitations");
  const query = source ? `?${new URLSearchParams({ source }).toString()}` : "";
  const res = await requestJson<{
    success: boolean;
    data?: AdminSignupInvitationList;
    error?: PublicRouteError;
  }>(`/api/admin/signup-invitations${query}`);
  if (!res.success || !res.data) {
    throw new Error(messageFrom(res.error, "Failed to load invitations"));
  }
  return res.data;
}

/**
 * Email a single-use sign-up link. A 409 (`EMAIL_NOT_CONFIGURED`,
 * `EMAIL_ALREADY_HAS_SHOP`) is a non-2xx, so requestJson THROWS its plain
 * `{ status, message: { code, message, details } }` object — callers read it
 * with `messageFrom`, never `instanceof Error`.
 */
export async function adminCreateSignupInvitation(
  input: CreateSignupInvitationInput,
): Promise<SignupInvitationView> {
  assertWebOnly("Sending a sign-up invitation");
  const res = await requestJson<{
    success: boolean;
    data?: { invitation: SignupInvitationView };
    error?: PublicRouteError;
  }>("/api/admin/signup-invitations", { method: "POST", body: input });
  if (!res.success || !res.data?.invitation) {
    throw new Error(messageFrom(res.error, "Failed to send the invitation"));
  }
  return res.data.invitation;
}

export async function adminRevokeSignupInvitation(
  id: number,
): Promise<SignupInvitationView> {
  assertWebOnly("Revoking a sign-up invitation");
  const res = await requestJson<{
    success: boolean;
    data?: { invitation: SignupInvitationView };
    error?: PublicRouteError;
  }>(`/api/admin/signup-invitations/${id}/revoke`, { method: "POST" });
  if (!res.success || !res.data?.invitation) {
    throw new Error(messageFrom(res.error, "Failed to revoke the invitation"));
  }
  return res.data.invitation;
}

export async function adminUpdateTenant(
  id: number,
  patch: AdminUpdateTenantPayload,
): Promise<AdminTenant> {
  assertWebOnly("Updating a tenant");
  const res = await requestJson<{
    success: boolean;
    data?: { tenant: AdminTenant };
    error?: string;
  }>(`/api/admin/tenants/${id}`, { method: "PATCH", body: patch });
  if (!res.success || !res.data?.tenant) {
    throw new Error(res.error || "Failed to update tenant");
  }
  return res.data.tenant;
}

export async function adminImpersonate(
  id: number,
): Promise<AdminImpersonateResult> {
  assertWebOnly("Impersonating a tenant");
  const res = await requestJson<{
    success: boolean;
    data?: AdminImpersonateResult;
    error?: string;
  }>(`/api/admin/tenants/${id}/impersonate`, { method: "POST" });
  if (!res.success || !res.data) {
    throw new Error(res.error || "Failed to start impersonation");
  }
  return res.data;
}

// ==================== Carrier Line API (LIRA W6.a) ====================
// Shop-owned alfa/mtc SIM lines: remaining credits + validity expiry date.
// Informational only — no drawer legs, no checkout/closing involvement.

export type CarrierLineEntity = {
  id: number;
  carrier: "alfa" | "mtc";
  phone_number: string;
  label: string | null;
  credits: number;
  validity_expires_at: string | null;
  /** v184 (#28) — sold-ahead balance: days a DAYS sale promised the customer
   *  that the line's real remaining days couldn't cover at sale time. */
  days_owed: number;
  notes: string | null;
  is_active: number;
  /** LIRA-090 (v140): 1 if this is the primary line for its carrier.
   *  At most one primary per carrier per tenant. Set via setPrimaryCarrierLine. */
  is_primary: number;
  created_at: string;
  updated_at: string;
};

export type CarrierLineWriteResult = {
  success: boolean;
  data?: CarrierLineEntity;
  error?: string;
};

/** v184 (#28, LIRA-218) — one "days still to send" list entry. */
export type CarrierLineOwedDeliveryEntity = {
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
};

// =============================================================================
// Resale lines (LIRA-309 — phone lines the shop holds for sale)
// =============================================================================

/** The For sale list — raw rows (reads return the raw shape). Unsold lines
 *  only unless `include_sold`. */
export async function getResaleLines(
  query: ListResaleLinesQueryInput = {},
): Promise<ResaleLineRow[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().resaleLines.list(query);
      return res.success ? (res.data ?? []) : [];
    },
    async () => {
      const params = new URLSearchParams();
      if (query.carrier) params.set("carrier", query.carrier);
      if (query.include_sold !== undefined) {
        params.set("include_sold", String(query.include_sold));
      }
      const qs = params.toString();
      const res = await requestJson<{
        success: boolean;
        data?: ResaleLineRow[];
      }>(`/api/resale-lines${qs ? `?${qs}` : ""}`);
      return res.success ? (res.data ?? []) : [];
    },
  );
}

/** Admin: create or update a for-sale line's carrier, credit and expiry. */
export async function saveResaleLine(
  data: SaveResaleLineInput,
): Promise<{ success: boolean; data?: ResaleLineEntity; error?: string }> {
  return ipcOrHttp(
    async () => getElectronApi().resaleLines.save(data),
    async () =>
      requestJson<{
        success: boolean;
        data?: ResaleLineEntity;
        error?: string;
      }>(`/api/resale-lines/${data.product_id}`, { method: "PUT", body: data }),
  );
}

/** Admin: write off a LOST line held for sale (books its cost as a loss). */
export async function writeOffResaleLine(
  data: WriteOffResaleLineInput,
  opts?: WriteOptions,
): Promise<{
  success: boolean;
  data?: { expense_id: number };
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().resaleLines.writeOff(data),
    async () =>
      requestJson<{
        success: boolean;
        data?: { expense_id: number };
        error?: string;
      }>(`/api/resale-lines/${data.product_id}/write-off`, {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

/** Recharge a line held for sale (days / shop-line credit / iPick-Katsh
 *  card); its cost is added to the line's cost and price (LIRA-309). */
export async function rechargeResaleLine(
  data: RechargeResaleLineInput,
  opts?: WriteOptions,
): Promise<ResaleLineRechargeResult> {
  return ipcOrHttp(
    async () => getElectronApi().resaleLines.recharge(data),
    async () =>
      requestJson<ResaleLineRechargeResult>(
        `/api/resale-lines/${data.product_id}/recharge`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

/** Give part of a line held for sale's credit back to a shop line; its price
 *  and cost drop (LIRA-337). */
export async function giveBackResaleLineCredit(
  data: GiveBackResaleLineInput,
  opts?: WriteOptions,
): Promise<ResaleLineGiveBackResult> {
  return ipcOrHttp(
    async () => getElectronApi().resaleLines.giveBack(data),
    async () =>
      requestJson<ResaleLineGiveBackResult>(
        `/api/resale-lines/${data.product_id}/give-back`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

// =============================================================================
// Wrong-number cards (LIRA-312)
// =============================================================================

/** Wrong-number card records with their totals — raw rows (reads return the
 *  raw shape). Filter by sale / expense transaction or record id. */
export async function getWrongNumbers(
  query: ListWrongNumbersQueryInput = {},
): Promise<WrongNumberCardRow[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().wrongNumbers.list(query);
      return res.success ? (res.data ?? []) : [];
    },
    async () => {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) params.set(k, String(v));
      }
      const qs = params.toString();
      const res = await requestJson<{
        success: boolean;
        data?: WrongNumberCardRow[];
      }>(`/api/wrong-numbers${qs ? `?${qs}` : ""}`);
      return res.success ? (res.data ?? []) : [];
    },
  );
}

/** LIRA-325 — the MTC/Alfa card a sale sold, or null when it cannot be told
 *  (an older sale, a card removed from the catalog, a cart of several
 *  different cards) — the panel then lets the operator pick. Raw shape. */
export async function getWrongNumberSaleCard(
  saleTransactionId: number,
): Promise<WrongNumberCardItem | null> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().wrongNumbers.saleCard({
        sale_transaction_id: saleTransactionId,
      });
      return res.success ? (res.data ?? null) : null;
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: WrongNumberCardItem | null;
      }>(`/api/wrong-numbers/sale-card/${saleTransactionId}`);
      return res.success ? (res.data ?? null) : null;
    },
  );
}

/** Record a card recharged onto the wrong number: its cost becomes a loss
 *  (stock-use expense); the sale, if any, stays as it is. */
export async function recordWrongNumber(
  data: RecordWrongNumberInput,
  opts?: WriteOptions,
): Promise<WrongNumberResult<RecordWrongNumberResultData>> {
  return ipcOrHttp(
    async () => getElectronApi().wrongNumbers.record(data),
    async () =>
      requestJson<WrongNumberResult<RecordWrongNumberResultData>>(
        "/api/wrong-numbers",
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

/** Credits sent back for a wrong-number card, on a chosen shop line. */
export async function recordWrongNumberCredits(
  data: WrongNumberCreditsInput,
  opts?: WriteOptions,
): Promise<WrongNumberResult<WrongNumberCreditsResultData>> {
  return ipcOrHttp(
    async () => getElectronApi().wrongNumbers.credits(data),
    async () =>
      requestJson<WrongNumberResult<WrongNumberCreditsResultData>>(
        `/api/wrong-numbers/${data.wrong_number_card_id}/credits`,
        { method: "POST", idempotencyKey: opts?.idempotencyKey, body: data },
      ),
  );
}

export async function getActiveCarrierLines(
  carrier: "alfa" | "mtc",
): Promise<CarrierLineEntity[]> {
  return ipcOrHttp(
    async () => {
      const res =
        await getElectronApi().carrierLines.getActiveByCarrier(carrier);
      return res.success ? (res.data ?? []) : [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: CarrierLineEntity[];
      }>(`/api/carrier-lines/active/${carrier}`);
      return res.success ? (res.data ?? []) : [];
    },
  );
}

export async function getAllActiveCarrierLines(): Promise<CarrierLineEntity[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().carrierLines.getAllActive();
      return res.success ? (res.data ?? []) : [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: CarrierLineEntity[];
      }>(`/api/carrier-lines/active`);
      return res.success ? (res.data ?? []) : [];
    },
  );
}

export async function getAdminCarrierLines(): Promise<CarrierLineEntity[]> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().carrierLines.getAllAdmin();
      return res.success ? (res.data ?? []) : [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: CarrierLineEntity[];
      }>(`/api/carrier-lines`);
      return res.success ? (res.data ?? []) : [];
    },
  );
}

export async function createCarrierLine(
  data: CarrierLineCreatePayload,
  opts?: WriteOptions,
): Promise<CarrierLineWriteResult> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.create(data),
    async () =>
      requestJson<CarrierLineWriteResult>(`/api/carrier-lines`, {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

export async function updateCarrierLine(
  id: number,
  data: Omit<CarrierLineUpdatePayload, "id">,
): Promise<CarrierLineWriteResult> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.update(id, data),
    async () =>
      requestJson<CarrierLineWriteResult>(`/api/carrier-lines/${id}`, {
        method: "PUT",
        body: data,
      }),
  );
}

/** Recharge-tab inline quick-update: credits and/or a new expiry date. */
export async function updateCarrierLineBalance(
  id: number,
  data: Omit<CarrierLineUpdateBalancePayload, "id">,
): Promise<CarrierLineWriteResult> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.updateBalance(id, data),
    async () =>
      requestJson<CarrierLineWriteResult>(`/api/carrier-lines/${id}/balance`, {
        method: "PUT",
        body: data,
      }),
  );
}

export async function archiveCarrierLine(
  id: number,
): Promise<CarrierLineWriteResult> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.archive(id),
    async () =>
      requestJson<CarrierLineWriteResult>(`/api/carrier-lines/${id}/archive`, {
        method: "PUT",
      }),
  );
}

export async function toggleCarrierLineActive(
  id: number,
): Promise<CarrierLineWriteResult> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.toggleActive(id),
    async () =>
      requestJson<CarrierLineWriteResult>(
        `/api/carrier-lines/${id}/toggle-active`,
        { method: "PUT" },
      ),
  );
}

/** LIRA-145 — payload for {@link recordCarrierLineUsage}. Runtime twin of
 *  core's `recordCarrierLineUsageSchema` (validators/carrierLine.ts). */
export type CarrierLineUsagePayload = RecordCarrierLineUsagePayload;

/** LIRA-145 — envelope returned by {@link recordCarrierLineUsage}. */
export type CarrierLineUsageResult = {
  success: boolean;
  data?: {
    expenseId: number;
    /** The unified EXPENSE `transactions` row; the `carrier_line_movements`
     *  row hangs off it, which is what makes a void restore the line. */
    transactionId: number;
    /** BOOKED expense magnitude in USD (round2 of the raw delta). */
    creditsUsed: number;
    newCredits: number;
  };
  error?: string;
};

/** LIRA-145: book a shop line's consumed credits as a `Line_Usage` expense.
 *  Everything happens server-side in ONE db transaction — the expense row,
 *  the unified EXPENSE transaction, a single payment leg against the
 *  carrier's credit drawer (no cash drawer moves), and the linked
 *  `carrier_line_movements` row that decrements the line. Face value, USD
 *  only ($1 per credit). Rejections (line missing/inactive, stale
 *  `expectedCurrentCredits`, non-positive delta) come back as
 *  `{ success: false, error }`, never as a throw. */
export async function recordCarrierLineUsage(
  data: CarrierLineUsagePayload,
  opts?: WriteOptions,
): Promise<CarrierLineUsageResult> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.recordUsage(data),
    async () =>
      requestJson<CarrierLineUsageResult>(`/api/carrier-lines/record-usage`, {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

/** v184 (#28, LIRA-218) — envelope for {@link getPendingCarrierLineOwedDeliveries}. */
export type CarrierLineOwedDeliveryListResult = {
  success: boolean;
  data?: CarrierLineOwedDeliveryEntity[];
  error?: string;
};

/** v184 (#28) — envelope for {@link markCarrierLineOwedDeliverySent}. */
export type MarkCarrierLineOwedDeliverySentResult = {
  success: boolean;
  data?: CarrierLineOwedDeliveryEntity;
  error?: string;
};

/** v184 (#28, LIRA-218): the "days still to send" list — every PENDING
 *  delivery, across every line. Read-only, no role gate. */
export async function getPendingCarrierLineOwedDeliveries(): Promise<CarrierLineOwedDeliveryListResult> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.getOwedDeliveriesPending(),
    async () =>
      requestJson<CarrierLineOwedDeliveryListResult>(
        `/api/carrier-lines/owed-deliveries/pending`,
      ),
  );
}

/** v184 (#28): mark a pending delivery as physically sent to the customer.
 *  Pure checklist bookkeeping — no second sale, no second charge, no
 *  `carrier_lines.days_owed` write (see
 *  `CarrierLineOwedDeliveryRepository`'s module doc). */
export async function markCarrierLineOwedDeliverySent(
  deliveryId: number,
): Promise<MarkCarrierLineOwedDeliverySentResult> {
  return ipcOrHttp(
    async () =>
      getElectronApi().carrierLines.markOwedDeliverySent({ deliveryId }),
    async () =>
      requestJson<MarkCarrierLineOwedDeliverySentResult>(
        `/api/carrier-lines/owed-deliveries/${deliveryId}/mark-sent`,
        { method: "POST" },
      ),
  );
}

// ==================== Mobile Service Item API — admin (LIRA W6.b) ====================
// Scoped to the ops the Settings manager's validity-days/credits editing
// exercises. create/delete/toggle/seed/public-list stay desktop-IPC-only
// (pre-existing gap predating this ticket).

export type MobileServiceItemEntity = {
  id: number;
  provider: string;
  category: string;
  subcategory: string;
  label: string;
  cost_lbp: number;
  sell_lbp: number;
  sort_order: number;
  is_active: number;
  validity_days: number | null;
  credits: number | null;
  /** LIRA-090 (v140): LBP cost attributable to validity days alone (spec §2.3).
   *  Null until a shop admin fills in the split. */
  days_cost_lbp: number | null;
  /** LIRA-090 (v140): customer-facing price when only the days are sold. */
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
};

export async function getAdminMobileServiceItems(): Promise<
  MobileServiceItemEntity[]
> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().mobileServiceItems.getAllAdmin();
      return res.success ? (res.data ?? []) : [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: MobileServiceItemEntity[];
      }>(`/api/mobile-service-items/admin`);
      return res.success ? (res.data ?? []) : [];
    },
  );
}

export async function getActiveMobileServiceItems(): Promise<
  MobileServiceItemEntity[]
> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().mobileServiceItems.getAll();
      return res.success ? (res.data ?? []) : [];
    },
    async () => {
      const res = await requestJson<{
        success: boolean;
        data?: MobileServiceItemEntity[];
      }>(`/api/mobile-service-items`);
      return res.success ? (res.data ?? []) : [];
    },
  );
}

export async function createMobileServiceItem(
  data: MobileServiceItemCreatePayload,
): Promise<{
  success: boolean;
  data?: MobileServiceItemEntity;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().mobileServiceItems.create(data),
    async () =>
      requestJson<{
        success: boolean;
        data?: MobileServiceItemEntity;
        error?: string;
      }>(`/api/mobile-service-items`, { method: "POST", body: data }),
  );
}

/**
 * Total row count of the mobile service item catalog. Used by
 * `MobileServiceItemsContext` to decide whether the catalog is empty and
 * needs re-seeding (fresh install, or after the "Reset Data" wipe).
 *
 * Envelope-shaped (not unwrapped like `getActiveMobileServiceItems`) — the
 * caller distinguishes "count is genuinely 0" from "the count fetch failed"
 * via `.success`; collapsing a failure to a raw `0` would trigger an
 * unwanted re-seed on a transient network/auth error instead of skipping it.
 */
export async function countMobileServiceItems(): Promise<{
  success: boolean;
  data?: number;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().mobileServiceItems.count(),
    async () =>
      requestJson<{ success: boolean; data?: number; error?: string }>(
        `/api/mobile-service-items/count`,
      ),
  );
}

/**
 * Bulk-insert the fresh-install catalog (only when the table is empty —
 * enforced server-side by `seedFromCatalog`). Envelope-shaped, matching
 * `createMobileServiceItem`/`updateMobileServiceItem` above (a write).
 */
export async function seedMobileServiceItems(
  items: MobileServiceItemCreatePayload[],
): Promise<{
  success: boolean;
  count?: number;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().mobileServiceItems.seed(items),
    async () =>
      requestJson<{ success: boolean; count?: number; error?: string }>(
        `/api/mobile-service-items/seed`,
        { method: "POST", body: items },
      ),
  );
}

export async function updateMobileServiceItem(
  id: number,
  data: Omit<MobileServiceItemUpdatePayload, "id">,
): Promise<{
  success: boolean;
  data?: MobileServiceItemEntity;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().mobileServiceItems.update(id, data),
    async () =>
      requestJson<{
        success: boolean;
        data?: MobileServiceItemEntity;
        error?: string;
      }>(`/api/mobile-service-items/${id}`, { method: "PUT", body: data }),
  );
}

/**
 * Flip a catalog item's `is_active` flag. Mirrors the IPC
 * `mobile-service-items:toggle-active` handler (admin only).
 */
export async function toggleActiveMobileServiceItem(id: number): Promise<{
  success: boolean;
  data?: MobileServiceItemEntity;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().mobileServiceItems.toggleActive(id),
    async () =>
      requestJson<{
        success: boolean;
        data?: MobileServiceItemEntity;
        error?: string;
      }>(`/api/mobile-service-items/${id}/toggle-active`, { method: "PUT" }),
  );
}

/**
 * Hard-delete a catalog item. Mirrors the IPC `mobile-service-items:delete`
 * handler (admin only).
 */
export async function deleteMobileServiceItem(id: number): Promise<{
  success: boolean;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().mobileServiceItems.delete(id),
    async () =>
      requestJson<{ success: boolean; error?: string }>(
        `/api/mobile-service-items/${id}`,
        { method: "DELETE" },
      ),
  );
}

/** LIRA-090: get the current primary line for a carrier.
 *  Returns success:false (not an error) when no primary is configured.
 *  Read-only, no role gate. */
export async function getPrimaryCarrierLine(carrier: "alfa" | "mtc"): Promise<{
  success: boolean;
  data?: CarrierLineEntity | null;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.getPrimary(carrier),
    async () =>
      requestJson<{
        success: boolean;
        data?: CarrierLineEntity | null;
        error?: string;
      }>(`/api/carrier-lines/primary/${carrier}`),
  );
}

/** LIRA-090: designate a line as the primary for its carrier (admin only).
 *  Atomically clears the previous holder. */
export async function setPrimaryCarrierLine(
  id: number,
): Promise<CarrierLineWriteResult> {
  return ipcOrHttp(
    async () => getElectronApi().carrierLines.setPrimary(id),
    async () =>
      requestJson<CarrierLineWriteResult>(
        `/api/carrier-lines/${id}/set-primary`,
        { method: "PUT" },
      ),
  );
}

export type SelfChargeTelecomItemResult = {
  transactionId: number;
  carrierLineId: number;
  costLbp: number;
  creditsAdded: number;
  validityDaysAdded: number;
};

/** LIRA-090 §5.2: charge a telecom catalog item to the shop's own carrier line.
 *  No customer is debited; debits the iPick/Katsh LBP drawer. Admin or staff only.
 *  Send `client_day` (the shop's own `localDay()`): the server's day is not
 *  trustworthy on web and decides the validity-extension outcome (rule 27). */
export async function selfChargeTelecomItem(
  data: SelfChargeTelecomItemPayload,
  opts?: WriteOptions,
): Promise<{
  success: boolean;
  data?: SelfChargeTelecomItemResult;
  error?: string;
}> {
  return ipcOrHttp(
    async () => getElectronApi().financial.selfChargeTelecomItem(data),
    async () =>
      requestJson<{
        success: boolean;
        data?: SelfChargeTelecomItemResult;
        error?: string;
      }>(`/api/services/self-charge`, {
        method: "POST",
        idempotencyKey: opts?.idempotencyKey,
        body: data,
      }),
  );
}

// =============================================================================
// Account features (SELF_SERVE_SIGNUP_AND_GOOGLE_PLAN.md "Contracts").
// Web-only, PUBLIC or tenant-JWT routes; payload types are the core
// `*Input` types (rule 21). One section per feature, blank-line separated so
// parallel branches merge cleanly: add functions under YOUR anchor only.
// Feature A (self-serve sign-up) changes `requestSignupLink` above in place.
// =============================================================================

// [auth-B] user invitations + user email (LIRA-279/281)
// Payloads typed from the core `*Input` types (rule 21); views from the core
// services (type-only, rule 29). Imported here, not at the top of the file,
// so parallel feature branches never touch the shared import block.
import type {
  SetUserEmailInput,
  VerifyUserEmailInput,
  CreateUserInvitationInput,
  CheckUserInvitationInput,
  AcceptUserInvitationInput,
  JoinWithGoogleStartInput,
  UserEmailView,
  SetUserEmailResult,
  OwnEmailView,
  OwnEmailChangeResult,
  RequestOwnEmailChangeInput,
  UserInvitationView,
  UserInviteCheckResult,
} from "@liratek/core";
//
// Web-only: desktop keeps manual accounts (Settings -> Users -> Create) and
// has no email — recorded as a desktop exception like LIRA-267, and the
// Users tab hides these controls under isElectron(). Reads return the
// unwrapped data (and throw on failure); writes return the envelope so the
// page can read `error.code` (rule 19 adapter contract). Business refusals
// are HTTP 200 + success:false; a 401/403/429 THROWS requestJson's plain
// object — read it with `messageFrom`.

/** `{ success, data?, error? }` as the account routes answer. */
export interface AccountRouteResult<T> {
  success: boolean;
  data?: T;
  error?: PublicRouteError;
}

export type {
  UserEmailView,
  SetUserEmailResult,
  OwnEmailView,
  UserInvitationView,
  UserInviteCheckResult,
};

export interface UserInvitationList {
  /** False when this server cannot email links for the shop. */
  emailConfigured: boolean;
  invitations: UserInvitationView[];
}

export async function listUserEmails(): Promise<UserEmailView[]> {
  assertWebOnly("Listing user emails");
  const res =
    await requestJson<AccountRouteResult<{ users: UserEmailView[] }>>(
      "/api/user-email",
    );
  if (!res.success || !res.data) {
    throw new Error(messageFrom(res.error, "Failed to load user emails"));
  }
  return res.data.users;
}

/**
 * LIRA-292: the signed-in user's OWN email (My account → Profile). The
 * desktop app has no email at all, so there it answers `data: null` without
 * a call — never the throw `assertWebOnly` would give.
 */
export async function getMyEmail(): Promise<
  AccountRouteResult<OwnEmailView | null>
> {
  if (isElectron()) return { success: true, data: null };
  return requestJson<AccountRouteResult<OwnEmailView>>("/api/user-email/me");
}

/**
 * LIRA-293: the signed-in user asks to change their OWN email (web only —
 * the desktop app has no email). A confirmation link goes to the NEW
 * address; the account email changes only when it is opened. Refusal codes:
 * EMAIL_UNCHANGED, EMAIL_TAKEN_IN_SHOP, EMAIL_NOT_CONFIGURED, RATE_LIMITED.
 */
export async function requestEmailChange(
  input: RequestOwnEmailChangeInput,
): Promise<AccountRouteResult<OwnEmailChangeResult>> {
  assertWebOnly("Changing your email");
  return requestJson<AccountRouteResult<OwnEmailChangeResult>>(
    "/api/user-email/me/change",
    { method: "POST", body: input },
  );
}

export async function setUserEmail(
  userId: number,
  input: SetUserEmailInput,
): Promise<AccountRouteResult<SetUserEmailResult>> {
  assertWebOnly("Setting a user's email");
  return requestJson<AccountRouteResult<SetUserEmailResult>>(
    `/api/user-email/${userId}`,
    { method: "PUT", body: input },
  );
}

/** LIRA-291: when the member had no password, whether the "Set a password"
 * link was emailed (`passwordLinkCode` says why not). Absent otherwise. */
export interface AdminRemoveUserGoogleData {
  user: UserEmailView;
  passwordLink?: "sent" | "not_sent";
  passwordLinkCode?: string;
}

/** LIRA-288: an admin disconnects a member's Google sign-in (this shop
 * only). Repeating it is harmless. */
export async function adminRemoveUserGoogle(
  userId: number,
): Promise<AccountRouteResult<AdminRemoveUserGoogleData>> {
  assertWebOnly("Disconnecting a user's Google sign-in");
  return requestJson<AccountRouteResult<AdminRemoveUserGoogleData>>(
    `/api/user-email/${userId}/google`,
    { method: "DELETE" },
  );
}

export async function sendUserEmailVerification(
  userId: number,
): Promise<AccountRouteResult<{ sent: true }>> {
  assertWebOnly("Sending a verification email");
  return requestJson<AccountRouteResult<{ sent: true }>>(
    `/api/user-email/${userId}/send-verification`,
    { method: "POST" },
  );
}

/** PUBLIC: the /#/verify-email page. Token in the body, never the path. */
export async function verifyUserEmail(
  input: VerifyUserEmailInput,
): Promise<AccountRouteResult<{ verified: true }>> {
  assertWebOnly("Verifying an email");
  return requestJson<AccountRouteResult<{ verified: true }>>(
    "/api/user-email/verify",
    { method: "POST", body: input, auth: false },
  );
}

export async function listUserInvitations(): Promise<UserInvitationList> {
  assertWebOnly("Listing user invitations");
  const res = await requestJson<AccountRouteResult<UserInvitationList>>(
    "/api/user-invitations",
  );
  if (!res.success || !res.data) {
    throw new Error(messageFrom(res.error, "Failed to load invitations"));
  }
  return res.data;
}

export async function createUserInvitation(
  input: CreateUserInvitationInput,
): Promise<AccountRouteResult<{ invitation: UserInvitationView }>> {
  assertWebOnly("Inviting a user");
  return requestJson<AccountRouteResult<{ invitation: UserInvitationView }>>(
    "/api/user-invitations",
    { method: "POST", body: input },
  );
}

export async function revokeUserInvitation(
  id: number,
): Promise<AccountRouteResult<{ invitation: UserInvitationView }>> {
  assertWebOnly("Revoking a user invitation");
  return requestJson<AccountRouteResult<{ invitation: UserInvitationView }>>(
    `/api/user-invitations/${id}/revoke`,
    { method: "POST" },
  );
}

export async function resendUserInvitation(
  id: number,
): Promise<AccountRouteResult<{ invitation: UserInvitationView }>> {
  assertWebOnly("Resending a user invitation");
  return requestJson<AccountRouteResult<{ invitation: UserInvitationView }>>(
    `/api/user-invitations/${id}/resend`,
    { method: "POST" },
  );
}

/** PUBLIC: is this /#/join link usable? */
export async function checkUserInvitation(
  input: CheckUserInvitationInput,
): Promise<AccountRouteResult<UserInviteCheckResult>> {
  assertWebOnly("Checking an invitation");
  return requestJson<AccountRouteResult<UserInviteCheckResult>>(
    "/api/user-invitations/check",
    { method: "POST", body: input, auth: false },
  );
}

/** PUBLIC: the invitee chooses a username and password. `loginUrl` is the
 * shop's own address, or null when host tenancy is off. */
export async function acceptUserInvitation(
  input: AcceptUserInvitationInput,
): Promise<AccountRouteResult<{ loginUrl: string | null }>> {
  assertWebOnly("Accepting an invitation");
  return requestJson<AccountRouteResult<{ loginUrl: string | null }>>(
    "/api/user-invitations/accept",
    { method: "POST", body: input, auth: false },
  );
}

/**
 * PUBLIC (LIRA-288): "Join with Google" — checks the link and the chosen
 * username, and returns the www start URL plus a join ticket. The caller
 * POSTs `{ intent: "join", ticket }` to `data.url` as a form, never a URL.
 */
export async function startJoinWithGoogle(
  input: JoinWithGoogleStartInput,
): Promise<AccountRouteResult<{ url: string; ticket: string }>> {
  assertWebOnly("Joining with Google");
  return requestJson<AccountRouteResult<{ url: string; ticket: string }>>(
    "/api/user-invitations/google/start",
    { method: "POST", body: input, auth: false },
  );
}

// [auth-C] forgot / reset password (LIRA-275/276)
// Payload types are the core schemas' input types (rule 21); the import sits
// here, under this anchor, so parallel branches never touch the file's top.
import type {
  ForgotPasswordInput,
  CheckResetTokenInput,
  ResetPasswordInput,
  PasswordResetCheckResult,
  SetInitialPasswordInput,
  SetInitialPasswordResult,
  ChangeOwnPasswordInput,
  ChangeOwnPasswordResult,
} from "@liratek/core";

/**
 * What every /api/password-reset route answers. Refusals carry their code
 * both in `error.code` and at the top level (`code`); a zod refusal is a
 * plain string `error`. Pages compare `code` against PASSWORD_RESET_CODES,
 * never message text.
 */
export interface PasswordResetEnvelope<T> {
  success: boolean;
  data?: T;
  error?: PublicRouteError;
  code?: string;
}

/**
 * "Forgot password?" (PUBLIC, web only). The server answers the SAME message
 * whether or not it sent anything. `SHOP_REQUIRED` means the page is on an
 * address that names no shop and must ask for one. The per-IP limit is a
 * 429, which THROWS (requestJson).
 */
export async function forgotPassword(input: ForgotPasswordInput) {
  assertWebOnly("Password reset");
  return requestJson<PasswordResetEnvelope<{ message: string }>>(
    "/api/password-reset/forgot",
    { method: "POST", body: input, auth: false },
  );
}

/** Is this emailed reset link usable? (PUBLIC, web only). Every unusable
 * link gets one generic refusal. The token goes in the BODY. */
export async function checkResetToken(input: CheckResetTokenInput) {
  assertWebOnly("Password reset");
  return requestJson<PasswordResetEnvelope<PasswordResetCheckResult>>(
    "/api/password-reset/check",
    { method: "POST", body: input, auth: false },
  );
}

/** Choose the new password from an emailed link (PUBLIC, web only). On
 * success every session of that user is signed out; `loginUrl` is the
 * shop's own address, or null when host tenancy is off. */
export async function resetPassword(input: ResetPasswordInput) {
  assertWebOnly("Password reset");
  return requestJson<PasswordResetEnvelope<{ loginUrl: string | null }>>(
    "/api/password-reset/reset",
    { method: "POST", body: input, auth: false },
  );
}

/**
 * LIRA-291: a signed-in user with NO password (joined with Google) adds one
 * from Settings → Sign-in methods. The user comes from the session. Refusal
 * codes: PASSWORD_ALREADY_SET; a weak password is a zod refusal (string
 * `error`). Google stays connected and no session is signed out.
 */
export async function setInitialPassword(input: SetInitialPasswordInput) {
  assertWebOnly("Password reset");
  return requestJson<PasswordResetEnvelope<SetInitialPasswordResult>>(
    "/api/password-reset/set-initial",
    { method: "POST", body: input },
  );
}

/**
 * LIRA-293: a signed-in user who HAS a password changes it with the current
 * one — both transports (rule 19): IPC `auth:change-own-password` on desktop,
 * `POST /api/password-reset/change` on the web, ONE payload (rule 22, typed
 * from core's schema, rule 21). Other sessions are signed out, this one is
 * kept. Refusal codes: WRONG_PASSWORD, PASSWORD_NOT_SET; a weak password is
 * a zod refusal (string `error`). The web's per-user limit is a 429, which
 * becomes a refusal here (the message is the server's).
 */
export async function changeOwnPassword(
  input: ChangeOwnPasswordInput,
): Promise<PasswordResetEnvelope<ChangeOwnPasswordResult>> {
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().auth.changeOwnPassword(input);
      return {
        success: res.success,
        data: res.data,
        code: res.code,
        error: res.error,
      } as PasswordResetEnvelope<ChangeOwnPasswordResult>;
    },
    async () => {
      try {
        return await requestJson<
          PasswordResetEnvelope<ChangeOwnPasswordResult>
        >("/api/password-reset/change", { method: "POST", body: input });
      } catch (err) {
        return {
          success: false,
          error: messageFrom(err, "Could not change the password."),
        } as PasswordResetEnvelope<ChangeOwnPasswordResult>;
      }
    },
  );
}

/** A shop admin emails one of the shop's users a reset link (LIRA-276,
 * web only; the ONE copy — the Settings → Users button (feature B) calls it
 * through `runAccountAction`, which reads this envelope). Refusal
 * codes: NOT_FOUND, USER_HAS_NO_EMAIL, EMAIL_NOT_VERIFIED,
 * EMAIL_NOT_CONFIGURED, RATE_LIMITED. */
export async function sendPasswordReset(
  userId: number,
): Promise<PasswordResetEnvelope<{ sent: true }>> {
  assertWebOnly("Password reset");
  return requestJson<PasswordResetEnvelope<{ sent: true }>>(
    `/api/password-reset/send/${userId}`,
    { method: "POST" },
  );
}

// [auth-D] Google sign-in + hand-off (LIRA-280)
//
// Web only (assertWebOnly): the desktop app keeps username + password — the
// same recorded exception as LIRA-267 sign-up. Payload types are core's
// (rule 21). Google's own redirect (`startUrl?intent=…`) is a plain browser
// NAVIGATION, never a fetch, so it has no function here.

/** Contract envelope of the Google routes: a refusal carries a `code`. */
export interface GoogleRouteResult<T> {
  success: boolean;
  data?: T;
  error?: PublicRouteError;
  code?: string;
}

/** Is "Continue with Google" switched on, and where does it start? `shop` is
 * this host's shop slug (null on www). PUBLIC. */
export async function googleAuthStatus() {
  assertWebOnly("Google sign-in");
  return requestJson<
    GoogleRouteResult<{
      enabled: boolean;
      startUrl: string | null;
      shop?: string | null;
    }>
  >("/api/auth/google/status", { auth: false });
}

/** The signed-in user's own Google link (Settings). */
export async function googleLinkStatus() {
  assertWebOnly("Google sign-in");
  // LIRA-291 `hasPassword` (false = joined with Google and never set one);
  // LIRA-294 `pictureUrl`. The shape is core's GoogleLinkView (rule 21).
  return requestJson<GoogleRouteResult<GoogleLinkView & { enabled: boolean }>>(
    "/api/auth/google/link",
  );
}

/** Where to start linking Google to the SIGNED-IN user (Settings), plus the
 * signed ticket naming them. The caller POSTs `{ intent: "link", ticket }` to
 * `data.url` as a form — never a URL query, so the ticket stays out of logs. */
export async function googleLinkStart() {
  assertWebOnly("Google sign-in");
  return requestJson<GoogleRouteResult<{ url: string; ticket: string }>>(
    "/api/auth/google/link/start",
    { method: "POST" },
  );
}

/** Disconnect the signed-in user's Google account. LIRA-291: refused with
 * `code: "SET_PASSWORD_FIRST"` while the user has no password. */
export async function googleUnlink() {
  assertWebOnly("Google sign-in");
  return requestJson<GoogleRouteResult<{ unlinked: boolean }>>(
    "/api/auth/google/link",
    { method: "DELETE" },
  );
}

/** The www chooser's pick: returns the shop's hand-off URL. PUBLIC. */
export async function googleChooseShop(input: GoogleChooseInput) {
  assertWebOnly("Google sign-in");
  return requestJson<GoogleRouteResult<{ redirectUrl: string }>>(
    "/api/auth/google/choose",
    { method: "POST", body: input, auth: false },
  );
}

/**
 * Trade the `?sso=` hand-off for a normal session (on the shop's own host).
 * On success the session is stored exactly as `login()` stores one — and, as
 * there, it supersedes any impersonation session in this tab. PUBLIC.
 */
export async function ssoExchange(input: SsoExchangeInput) {
  assertWebOnly("Google sign-in");
  const res = await requestJson<
    GoogleRouteResult<{ user: ApiUser; token: string; sessionToken: string }>
  >("/api/auth/google/sso-exchange", {
    method: "POST",
    body: input,
    auth: false,
  });
  if (res.success && res.data?.token) {
    clearImpersonationSession();
    // Also ends this browser's PREVIOUS sign-in on the server (best effort).
    await storeNewLoginToken(res.data.token);
    localStorage.setItem("sessionToken", res.data.sessionToken);
  }
  return res;
}

/** Create a shop with Google as the proof (`?google=` ticket). Same reply
 * as `signup()`. PUBLIC. */
export async function googleSignup(input: GoogleSignupBodyInput) {
  assertWebOnly("Google sign-in");
  return requestJson<{
    success: boolean;
    error?: PublicRouteError;
    code?: string;
    data?: {
      tenant: { id: number; name: string; slug: string };
      loginUrl?: string | null;
    };
  }>("/api/auth/signup", { method: "POST", body: input, auth: false });
}

// LIRA-287 — www "email me a code" sign-in.
//
// Web only (assertWebOnly): the desktop app signs in with a username on its
// own machine and has no www — the same recorded exception as LIRA-267's
// sign-up. Payload types are the core schemas' input types (rule 21).
import type {
  RequestSigninCodeInput,
  VerifySigninCodeInput,
  SigninShop,
} from "@liratek/core";

/** What both sign-in-code routes answer. A refused code carries
 * `code: "SIGNIN_CODE_INVALID"` (top level and in `error`); a zod refusal is
 * a plain string `error`. A per-IP limit is a 429, which THROWS. */
export interface SigninCodeEnvelope<T> {
  success: boolean;
  data?: T;
  error?: PublicRouteError;
  code?: string;
}

/** "Email me a code" (PUBLIC). The server answers the SAME message whether
 * or not it sent one. */
export async function requestSigninCode(input: RequestSigninCodeInput) {
  assertWebOnly("Signing in with an emailed code");
  return requestJson<SigninCodeEnvelope<{ message: string }>>(
    "/api/auth/signin-code/request",
    { method: "POST", body: input, auth: false },
  );
}

/** Check the emailed code (PUBLIC). On success: every shop where this email
 * is a confirmed user. It does NOT sign anyone in. */
export async function verifySigninCode(input: VerifySigninCodeInput) {
  assertWebOnly("Signing in with an emailed code");
  return requestJson<SigninCodeEnvelope<{ shops: SigninShop[] }>>(
    "/api/auth/signin-code/verify",
    { method: "POST", body: input, auth: false },
  );
}

// =============================================================================
// Warranty (LIRA-296 — warranty for any item)
// =============================================================================

/** Find warranty lines by customer, phone, receipt number (`RCP-12`),
 *  product or serial/IMEI. `client_day` is the shop's own day (rule 27). The
 *  payload type is derived from the core schema (rule 21). Returns the rows
 *  plus — when nothing matched and the query is the serial of an in-stock
 *  unit — those units (`inStockUnits`, beside the envelope's `data`;
 *  LIRA-296 follow-up). Throws on a refusal. */
export async function searchWarranties(
  input: WarrantySearchInput,
): Promise<WarrantySearchResult> {
  const toResult = (res: {
    data?: WarrantySearchRow[];
    inStockUnits?: WarrantyInStockUnit[];
  }): WarrantySearchResult =>
    res.inStockUnits && res.inStockUnits.length > 0
      ? { rows: res.data ?? [], inStockUnits: res.inStockUnits }
      : { rows: res.data ?? [] };
  return ipcOrHttp(
    async () => {
      const res = await getElectronApi().warranty.search(input);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to search warranties");
      }
      return toResult(res);
    },
    async () => {
      const qs = new URLSearchParams();
      for (const [key, value] of Object.entries(input)) {
        if (value !== undefined && value !== null && value !== "") {
          qs.set(key, String(value));
        }
      }
      const res = await requestJson<{
        success: boolean;
        data?: WarrantySearchRow[];
        inStockUnits?: WarrantyInStockUnit[];
        error?: string;
      }>(`/api/warranty/search?${qs.toString()}`);
      if (!res.success) {
        throw new Error(res.error ?? "Failed to search warranties");
      }
      return toResult(res);
    },
  );
}

/** Query string from a flat input (undefined/null/"" skipped). */
function toQuery(input: object): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && value !== null && value !== "") {
      qs.set(key, String(value));
    }
  }
  const text = qs.toString();
  return text ? `?${text}` : "";
}

/** LIRA-296 P2 — start a warranty claim (repair / replace / refund). Write:
 *  answers the envelope; a refusal carries its `code`. */
export async function createWarrantyClaim(
  input: CreateWarrantyClaimInput,
): Promise<WarrantyEnvelope<WarrantyClaimResultData>> {
  return ipcOrHttp(
    async () => getElectronApi().warranty.claim(input),
    async () =>
      requestJson<WarrantyEnvelope<WarrantyClaimResultData>>(
        "/api/warranty/claims",
        { method: "POST", body: input },
      ),
  );
}

/** LIRA-296 P2 — claim history (newest first). Read: raw array; throws on a
 *  refusal. */
export async function getWarrantyClaims(
  input: WarrantyClaimsForInput,
): Promise<WarrantyClaimView[]> {
  const res = await ipcOrHttp(
    async () => getElectronApi().warranty.claimsFor(input),
    async () =>
      requestJson<WarrantyEnvelope<WarrantyClaimView[]>>(
        `/api/warranty/claims${toQuery(input)}`,
      ),
  );
  if (!res.success) throw new Error(res.error ?? "Failed to load claims");
  return res.data;
}

/** LIRA-296 P2 — void a claim (admin): reverses everything it moved. */
export async function voidWarrantyClaim(
  input: VoidWarrantyClaimInput,
): Promise<WarrantyEnvelope<WarrantyClaimView>> {
  return ipcOrHttp(
    async () => getElectronApi().warranty.voidClaim(input),
    async () =>
      requestJson<WarrantyEnvelope<WarrantyClaimView>>(
        `/api/warranty/claims/${encodeURIComponent(String(input.claim_id))}/void`,
        { method: "POST" },
      ),
  );
}

/** LIRA-296 P2 — the defective-items holding (admin). Read: raw array. */
export async function listDefectiveItems(
  input: ListDefectiveItemsInput = {},
): Promise<DefectiveItemView[]> {
  const res = await ipcOrHttp(
    async () => getElectronApi().warranty.listDefective(input),
    async () =>
      requestJson<WarrantyEnvelope<DefectiveItemView[]>>(
        `/api/warranty/defective${toQuery(input)}`,
      ),
  );
  if (!res.success)
    throw new Error(res.error ?? "Failed to load defective items");
  return res.data;
}

/** LIRA-296 P3 — send a HELD defective item back to its supplier (admin). */
export async function createSupplierReturn(
  input: CreateSupplierReturnInput,
): Promise<WarrantyEnvelope<SupplierReturnView>> {
  return ipcOrHttp(
    async () => getElectronApi().warranty.createSupplierReturn(input),
    async () =>
      requestJson<WarrantyEnvelope<SupplierReturnView>>(
        "/api/warranty/supplier-returns",
        { method: "POST", body: input },
      ),
  );
}

/** LIRA-296 P3 — record the supplier's answer (admin). The id travels in
 *  the path on REST; the rest of the payload is the body. */
export async function closeSupplierReturn(
  input: CloseSupplierReturnInput,
): Promise<WarrantyEnvelope<SupplierReturnView>> {
  const { supplier_return_id, ...body } = input;
  return ipcOrHttp(
    async () => getElectronApi().warranty.closeSupplierReturn(input),
    async () =>
      requestJson<WarrantyEnvelope<SupplierReturnView>>(
        `/api/warranty/supplier-returns/${encodeURIComponent(String(supplier_return_id))}/close`,
        { method: "POST", body },
      ),
  );
}

/** LIRA-296 P3 — supplier returns (admin). Read: raw array. */
export async function listSupplierReturns(
  input: ListSupplierReturnsInput = {},
): Promise<SupplierReturnView[]> {
  const res = await ipcOrHttp(
    async () => getElectronApi().warranty.listSupplierReturns(input),
    async () =>
      requestJson<WarrantyEnvelope<SupplierReturnView[]>>(
        `/api/warranty/supplier-returns${toQuery(input)}`,
      ),
  );
  if (!res.success)
    throw new Error(res.error ?? "Failed to load supplier returns");
  return res.data;
}

/** LIRA-296 P3 — the warranty report (admin). Read: throws on a refusal. */
export async function getWarrantyReport(
  input: WarrantyReportInput,
): Promise<WarrantyReport> {
  const res = await ipcOrHttp(
    async () => getElectronApi().warranty.report(input),
    async () =>
      requestJson<WarrantyEnvelope<WarrantyReport>>(
        `/api/warranty/report${toQuery(input)}`,
      ),
  );
  if (!res.success)
    throw new Error(res.error ?? "Failed to build the warranty report");
  return res.data;
}

/** LIRA-296 P2 — write off a defective item, or put it back in stock. */
export async function resolveDefectiveItem(
  input: ResolveDefectiveInput,
): Promise<WarrantyEnvelope<DefectiveItemView>> {
  return ipcOrHttp(
    async () => getElectronApi().warranty.resolveDefective(input),
    async () =>
      requestJson<WarrantyEnvelope<DefectiveItemView>>(
        `/api/warranty/defective/${encodeURIComponent(String(input.defective_item_id))}/resolve`,
        { method: "POST", body: { outcome: input.outcome } },
      ),
  );
}

// ---------------------------------------------------------------------------
// LIRA-331 — a user's own UI language (contracts/user-preferences-api.md).
// IPC `user-preferences:*` on desktop, `/api/user-preferences/me*` on the web,
// ONE payload typed from core's schema (rules 21/22). The user is always the
// signed-in one (session / JWT), never a payload field.
// ---------------------------------------------------------------------------
import type { MyPreferences, SetMyLanguageInput } from "@liratek/core";

type PreferencesEnvelope = {
  success: boolean;
  data?: MyPreferences;
  error?: string;
  code?: string;
};

/** Read: the raw preferences. Throws when the server refuses or is
 * unreachable, so the caller keeps its cached language. */
export async function getMyPreferences(): Promise<MyPreferences> {
  const res = await ipcOrHttp<PreferencesEnvelope>(
    async () => getElectronApi().userPreferences.get(),
    async () =>
      requestJson<PreferencesEnvelope>("/api/user-preferences/me", {
        method: "GET",
      }),
  );
  if (!res.success || !res.data) {
    throw new Error(res.error ?? "Could not load your preferences");
  }
  return res.data;
}

/** Write: the envelope (never throws on a refusal). */
export async function setMyLanguage(
  payload: SetMyLanguageInput,
): Promise<PreferencesEnvelope> {
  return ipcOrHttp<PreferencesEnvelope>(
    async () => getElectronApi().userPreferences.setLanguage(payload),
    async () => {
      try {
        return await requestJson<PreferencesEnvelope>(
          "/api/user-preferences/me/language",
          { method: "PUT", body: payload },
        );
      } catch (err) {
        return {
          success: false,
          error: messageFrom(err, "Could not save your language"),
        };
      }
    },
  );
}
