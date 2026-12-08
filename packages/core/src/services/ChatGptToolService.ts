/**
 * LIRA-415 — LiraTek in ChatGPT: the answers of the MCP tools
 * (contracts/mcp-tools.md, research R6).
 *
 * Assembly only (rule 13): every fact comes from an existing repository or
 * service, injected so the tools can be tested with fakes. The backend's
 * tool wrapper (`backend/src/mcp/server.ts`) calls these INSIDE the
 * connection's own `runWithTenant` scope; anything that must come from the
 * platform file (the shop's name) is read in platform scope explicitly.
 *
 * SERVER-ONLY (the profile id uses Node `crypto` through
 * `chatgptTokenFormat.ts`): exported from `index.ts`, never `browser.ts`
 * (rule 29).
 */
import { runWithoutTenant } from "../db/tenantContext.js";
import { JWT_SECRET } from "../config/env.js";
import { getTenantRepository } from "../repositories/TenantRepository.js";
import { getUserRepository } from "../repositories/UserRepository.js";
import { chatgptProfileId } from "./chatgptTokenFormat.js";
import { getTransactionSummaryService } from "./TransactionSummaryService.js";
import { getDebtService } from "./DebtService.js";
import { getSupplierService } from "./SupplierService.js";
import { getSettingsService } from "./SettingsService.js";
import { getInventoryService } from "./InventoryService.js";
import type { LowStockProduct } from "../repositories/ProductRepository.js";
import type { DebtorSummary } from "../repositories/DebtRepository.js";
import type { ChatGptLocale } from "../repositories/ChatGptConnectionRepository.js";
import type {
  TransactionSummaryRequest,
  TransactionSummaryResult,
} from "../validators/transactionSummary.js";
import { transactionSummarySchema } from "../validators/transactionSummary.js";
import type {
  AmountsOwedOutput,
  ListDebtorsInput,
  ListDebtorsOutput,
  ListLowStockInput,
  ListLowStockOutput,
  SalesSummaryOutput,
  ShopProfileOutput,
} from "../validators/chatgptTools.js";
import { assembleSalesSummary, futureDaySalesSummary } from "./chatgptTools/sales.js";
import { assembleDebtors } from "./chatgptTools/debtors.js";
import { assembleAmountsOwed, type AmountsOwedSources } from "./chatgptTools/owed.js";
import { assembleLowStock } from "./chatgptTools/lowStock.js";

export * from "./chatgptTools/sales.js";
export * from "./chatgptTools/debtors.js";
export * from "./chatgptTools/owed.js";
export * from "./chatgptTools/lowStock.js";

/** Which connection a tool call is for (never the request itself). */
export interface ChatGptToolCaller {
  connectionId: number;
  tenantId: number;
  userId: number;
}

export interface ChatGptToolServiceDeps {
  /** The shop's name from the PLATFORM row (the shop file's is a mirror). */
  shopName?: (tenantId: number) => string | null;
  /** The connecting user's current username, from the shop's own file. */
  username?: (userId: number) => string | null;
  /** The opaque per-connection id. */
  profileId?: (connectionId: number) => string;
  /** The Transactions page's Summary (LIRA-389). */
  summarize?: (input: TransactionSummaryRequest) => TransactionSummaryResult;
  /** The Debts page's debtor list. */
  debtors?: () => DebtorSummary[];
  /** The Suppliers page's sources (balances, OMT account roll-up, names). */
  amountsOwedSources?: () => AmountsOwedSources;
  /** The app's low-stock list (`InventoryService.getLowStockProducts`). */
  lowStockProducts?: () => LowStockProduct[];
}

export interface SalesSummaryRequest {
  /** The day reported, `YYYY-MM-DD` (already resolved by the caller). */
  day: string;
  /** Today in the shop's zone, from the caller (never the host clock). */
  today: string;
  locale: ChatGptLocale;
}

function defaultShopName(tenantId: number): string | null {
  return runWithoutTenant(() => getTenantRepository().getById(tenantId))?.name ?? null;
}

/** Runs in the tool's own shop scope (the caller is inside runWithTenant). */
function defaultUsername(userId: number): string | null {
  return getUserRepository().findByIdInShopAnyStatus(userId)?.username ?? null;
}

/** The Suppliers page's own reads, in the tool's shop scope. */
function defaultAmountsOwedSources(): AmountsOwedSources {
  const suppliers = getSupplierService();
  return {
    suppliers: suppliers.listSuppliers(undefined, true),
    balances: suppliers.getSupplierBalances(),
    accounts: suppliers.getAccountBalances(),
    partnerSystem: getSettingsService().getPartnerSystem(),
  };
}

function defaultProfileId(connectionId: number): string {
  if (!JWT_SECRET) throw new Error("JWT_SECRET is required");
  return chatgptProfileId(connectionId, JWT_SECRET);
}

export class ChatGptToolService {
  private readonly shopName: (tenantId: number) => string | null;
  private readonly username: (userId: number) => string | null;
  private readonly profileId: (connectionId: number) => string;
  private readonly summarize: (input: TransactionSummaryRequest) => TransactionSummaryResult;
  private readonly listDebtors: () => DebtorSummary[];
  private readonly owedSources: () => AmountsOwedSources;
  private readonly lowStockProducts: () => LowStockProduct[];

  constructor(deps: ChatGptToolServiceDeps = {}) {
    this.shopName = deps.shopName ?? defaultShopName;
    this.username = deps.username ?? defaultUsername;
    this.profileId = deps.profileId ?? defaultProfileId;
    this.summarize =
      deps.summarize ?? ((input) => getTransactionSummaryService().summarize(input));
    this.listDebtors = deps.debtors ?? (() => getDebtService().getDebtors());
    this.owedSources = deps.amountsOwedSources ?? defaultAmountsOwedSources;
    this.lowStockProducts =
      deps.lowStockProducts ?? (() => getInventoryService().getLowStockProducts());
  }

  /**
   * `get_sales_summary`: one day exactly as the Transactions page's Summary
   * (Type rows) shows it. No profit figure. A day after `today` reads
   * nothing and answers `note: "no_data_yet"`.
   */
  salesSummary(req: SalesSummaryRequest): SalesSummaryOutput {
    if (req.day > req.today) return futureDaySalesSummary(req.day);
    const summary = this.summarize(
      transactionSummarySchema.parse({
        group_by: "type",
        day_from: req.day,
        day_to: req.day,
      }),
    );
    return assembleSalesSummary(req.day, summary, req.locale);
  }

  /**
   * `list_debtors`: the Debts page's clients who owe the shop, biggest
   * first, USD and LBP apart, phones masked to their last 3 digits.
   */
  debtors(input: ListDebtorsInput): ListDebtorsOutput {
    return assembleDebtors(this.listDebtors(), input);
  }

  /**
   * `get_amounts_owed`: what the shop owes, or is owed by, OMT, Whish and
   * its suppliers, per currency, as the Suppliers page shows it (the OMT
   * account rolled up, settled and archived ones left out).
   */
  amountsOwed(): AmountsOwedOutput {
    return assembleAmountsOwed(this.owedSources());
  }

  /**
   * `list_low_stock`: the app's low-stock products, lowest quantity first,
   * at most `limit`, the rest counted in `more_count`.
   */
  lowStock(input: ListLowStockInput): ListLowStockOutput {
    return assembleLowStock(this.lowStockProducts(), input);
  }

  /**
   * `get_shop_profile`: which shop and user this connection belongs to.
   * Opaque id, shop name, username — never an email or an internal id.
   */
  profile(caller: ChatGptToolCaller): ShopProfileOutput {
    const name = this.shopName(caller.tenantId);
    const nickname = this.username(caller.userId);
    if (name === null || nickname === null) {
      throw new Error("shop or user not found for this connection");
    }
    return { id: this.profileId(caller.connectionId), name, nickname };
  }
}

let instance: ChatGptToolService | null = null;

export function getChatGptToolService(): ChatGptToolService {
  if (!instance) instance = new ChatGptToolService();
  return instance;
}

export function resetChatGptToolService(): void {
  instance = null;
}
