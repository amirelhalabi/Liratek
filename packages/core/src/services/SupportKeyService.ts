/**
 * LIRA-411 — read-only support key per shop (spec 411, research R1–R7).
 *
 * The platform owner (super admin) turns support access on for one shop,
 * which mints a key `lts_<tenantId>_<keyId>_<secret>` valid 30 days. The
 * server keeps only sha256(secret). The web backend accepts the key in
 * `X-LiraTek-Support-Key` and reads as the shop's lowest-id active admin;
 * every write is refused before any shop logic (backend supportReadOnly).
 *
 * This service holds every policy decision: expiry, one active key per
 * shop, who may end a key, the refusal codes, the acting identity, call
 * recording and the "one SUPPORT_ACCESS_READ entry per shop per UTC day"
 * rule. No SQL here (rule 13): data goes through `SupportKeyRepository`
 * (platform-only) and the injected shop lookups / audit sink.
 *
 * Instants are UTC ISO strings from the injected clock; expiry is compared
 * as instants, never as calendar days, so the answer is the same on the
 * desktop host and on Fly (rule 27).
 */
import { runWithTenant, runWithoutTenant } from "../db/tenantContext.js";
import {
  getSupportKeyRepository,
  type SupportKeyRepository,
  type SupportKeyRow,
} from "../repositories/SupportKeyRepository.js";
import {
  getAuditRepository,
  type CreateAuditLogData,
} from "../repositories/AuditRepository.js";
import { getUserRepository } from "../repositories/UserRepository.js";
import {
  generateSupportKey,
  parseSupportKey,
  supportSecretMatches,
} from "./supportKeyFormat.js";
import { authLogger } from "../utils/logger.js";
import { SUPPORT_AUDIT_ACTIONS } from "../validators/supportKeys.js";
import type {
  ShopSupportAccess,
  SupportAccessSummary,
  SupportKeyAdminStatus,
  SupportKeyCreated,
  SupportKeyRefusalCode,
  SupportKeyRenewed,
  SupportKeyStatus,
} from "../validators/supportKeys.js";

export const SUPPORT_KEY_TTL_DAYS = 30;
export const SUPPORT_CALL_RETENTION_DAYS = 90;
export const SUPPORT_RECENT_CALLS_LIMIT = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Shop audit actions written by this feature (data-model.md). Defined in
 *  the browser-safe validators leaf so the shop's Audit Log can label them. */
export { SUPPORT_AUDIT_ACTIONS };

export type SupportShopStatus = "active" | "suspended" | "archived" | null;

export interface SupportActingAdmin {
  id: number;
  username: string;
}

export interface SupportActor {
  userId: number;
  username: string;
  role: string;
}

export interface SupportKeyAuditSink {
  /** The platform's own record (tenant_id NULL). Must not throw. */
  platform(entry: CreateAuditLogData): void;
  /** A row in the shop's own activity log. Must not throw. */
  shop(tenantId: number, entry: CreateAuditLogData): void;
}

export interface SupportKeyServiceDeps {
  repo?: SupportKeyRepository;
  shopStatus?: (tenantId: number) => SupportShopStatus;
  firstActiveAdmin?: (tenantId: number) => SupportActingAdmin | null;
  audit?: SupportKeyAuditSink;
  now?: () => Date;
}

export type SupportKeyResult<T> =
  | { success: true; data: T }
  | { success: false; code: string; error: string };

export type SupportVerifyResult =
  | {
      ok: true;
      tenantId: number;
      keyId: string;
      supportKeyId: number;
      actingUserId: number;
      actingUsername: string;
    }
  | {
      ok: false;
      code: SupportKeyRefusalCode;
      error: string;
      /** The key row the attempt is recorded against; null when no row matched. */
      supportKeyId: number | null;
      tenantId: number | null;
    };

export interface RecordSupportCallInput {
  supportKeyId: number;
  tenantId: number;
  method: string;
  path: string;
  allowed: boolean;
  refusalCode: string | null;
}

/** Plain-words messages for each refusal (contracts/support-key-header.md). */
export const SUPPORT_REFUSAL_MESSAGES: Record<SupportKeyRefusalCode, string> = {
  INVALID_SUPPORT_KEY: "This support key is not valid for this shop",
  SUPPORT_EXPIRED:
    "Support access for this shop has expired — renew it in the superadmin panel",
  SUPPORT_OFF:
    "Support access for this shop is off — turn it on again in the superadmin panel",
  SUPPORT_SHOP_INACTIVE: "This shop is not active",
  SUPPORT_READ_ONLY: "Support access is read-only: changes are not allowed",
  SUPPORT_DENIED_PATH: "Support access cannot read this",
  SUPPORT_NO_ADMIN: "This shop has no active admin to read as",
};

const DEFAULT_AUDIT: SupportKeyAuditSink = {
  platform(entry) {
    try {
      runWithoutTenant(() => getAuditRepository().log(entry));
    } catch (error) {
      authLogger.error(
        { error, action: entry.action },
        "support key platform audit failed",
      );
    }
  },
  shop(tenantId, entry) {
    try {
      runWithTenant(tenantId, () => getAuditRepository().log(entry));
    } catch (error) {
      authLogger.error(
        { error, tenantId, action: entry.action },
        "support key shop audit failed",
      );
    }
  },
};

function defaultFirstActiveAdmin(tenantId: number): SupportActingAdmin | null {
  const u = runWithTenant(tenantId, () =>
    getUserRepository().findFirstActiveAdminByTenant(tenantId),
  );
  return u ? { id: u.id, username: u.username } : null;
}

/** The path only — a query string can carry names and phone numbers. */
function pathOnly(path: string): string {
  const i = path.indexOf("?");
  return (i === -1 ? path : path.slice(0, i)).slice(0, 500);
}

export class SupportKeyService {
  private readonly repo: SupportKeyRepository;
  private readonly shopStatus: (tenantId: number) => SupportShopStatus;
  private readonly firstActiveAdmin: (
    tenantId: number,
  ) => SupportActingAdmin | null;
  private readonly audit: SupportKeyAuditSink;
  private readonly now: () => Date;

  constructor(deps: SupportKeyServiceDeps = {}) {
    this.repo = deps.repo ?? getSupportKeyRepository();
    this.shopStatus =
      deps.shopStatus ?? ((t) => getUserRepository().getTenantStatus(t));
    this.firstActiveAdmin = deps.firstActiveAdmin ?? defaultFirstActiveAdmin;
    this.audit = deps.audit ?? DEFAULT_AUDIT;
    this.now = deps.now ?? (() => new Date());
  }

  // ---------------------------------------------------------------------------
  // Superadmin lifecycle
  // ---------------------------------------------------------------------------

  /** Turn support access on: a new 30-day key, replacing any active one. */
  mint(
    tenantId: number,
    actor: SupportActor,
  ): SupportKeyResult<SupportKeyCreated> {
    const status = this.shopStatus(tenantId);
    if (status === null) {
      return {
        success: false,
        code: "NO_WEB_SHOP",
        error: "There is no web shop with this id",
      };
    }
    if (status !== "active") {
      return {
        success: false,
        code: "SHOP_INACTIVE",
        error: `This shop is ${status}; support access cannot be turned on`,
      };
    }
    const nowIso = this.now().toISOString();
    const expiresAt = this.expiryFrom(this.now());
    const gen = generateSupportKey(tenantId);
    const replaced = this.repo.findActiveForTenant(tenantId);
    const row = this.repo.insertReplacingActive({
      targetTenantId: tenantId,
      keyId: gen.keyId,
      keyHash: gen.keyHash,
      expiresAt,
      createdBy: actor.userId,
      now: nowIso,
    });
    this.auditSuperadmin(
      tenantId,
      actor,
      SUPPORT_AUDIT_ACTIONS.created,
      row,
      {
        expiresAt,
        replacedKeyId: replaced?.key_id ?? null,
      },
      `Support access turned on until ${expiresAt}`,
    );
    authLogger.info({ tenantId, keyId: row.key_id }, "Support key created");
    return { success: true, data: { key: gen.key, expiresAt } };
  }

  /** Same key, expiry = 30 days from now. */
  renew(
    tenantId: number,
    actor: SupportActor,
  ): SupportKeyResult<SupportKeyRenewed> {
    const row = this.repo.findActiveForTenant(tenantId);
    if (!row) return this.noActiveKey();
    const expiresAt = this.expiryFrom(this.now());
    if (
      !this.repo.renew(row.id, { expiresAt, now: this.now().toISOString() })
    ) {
      return this.noActiveKey();
    }
    this.auditSuperadmin(
      tenantId,
      actor,
      SUPPORT_AUDIT_ACTIONS.renewed,
      row,
      { expiresAt },
      `Support access renewed until ${expiresAt}`,
    );
    return { success: true, data: { expiresAt } };
  }

  revoke(
    tenantId: number,
    actor: SupportActor,
  ): SupportKeyResult<Record<string, never>> {
    const row = this.repo.findActiveForTenant(tenantId);
    if (!row) return this.noActiveKey();
    const ok = this.repo.endActive(row.id, {
      status: "revoked",
      endedByKind: "superadmin",
      endedByUserId: null,
      now: this.now().toISOString(),
    });
    if (!ok) return this.noActiveKey();
    this.auditSuperadmin(
      tenantId,
      actor,
      SUPPORT_AUDIT_ACTIONS.revoked,
      row,
      null,
      "Support access turned off by LiraTek",
    );
    return { success: true, data: {} };
  }

  // ---------------------------------------------------------------------------
  // Shop admin
  // ---------------------------------------------------------------------------

  /** The shop's own admin switches support access off (FR-013). */
  switchOff(
    tenantId: number,
    shopAdmin: SupportActor,
  ): SupportKeyResult<Record<string, never>> {
    const row = this.repo.findActiveForTenant(tenantId);
    if (!row) return this.noActiveKey();
    const ok = this.repo.endActive(row.id, {
      status: "switched_off",
      endedByKind: "shop_admin",
      endedByUserId: shopAdmin.userId,
      now: this.now().toISOString(),
    });
    if (!ok) return this.noActiveKey();
    const summary = `Support access switched off by ${shopAdmin.username}`;
    this.audit.shop(tenantId, {
      user_id: shopAdmin.userId,
      username: shopAdmin.username,
      role: shopAdmin.role,
      action: SUPPORT_AUDIT_ACTIONS.switchedOff,
      entity_type: "support_key",
      entity_id: String(row.id),
      summary,
    });
    this.audit.platform({
      user_id: 0,
      username: shopAdmin.username,
      role: shopAdmin.role,
      action: SUPPORT_AUDIT_ACTIONS.switchedOff,
      entity_type: "support_key",
      entity_id: String(row.id),
      summary,
      metadata: { targetTenantId: tenantId, shopUserId: shopAdmin.userId },
    });
    return { success: true, data: {} };
  }

  // ---------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------

  adminStatus(tenantId: number): SupportKeyAdminStatus {
    const row = this.repo.latestForTenant(tenantId);
    const recentCalls = this.repo
      .recentCalls(tenantId, SUPPORT_RECENT_CALLS_LIMIT)
      .map((c) => ({
        at: c.created_at,
        method: c.method,
        path: c.path,
        allowed: c.allowed === 1,
        refusalCode: c.refusal_code,
      }));
    if (!row) {
      return {
        status: "none",
        expiresAt: null,
        createdAt: null,
        lastUsedAt: null,
        endedByKind: null,
        recentCalls,
      };
    }
    return {
      status: this.statusOf(row),
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      endedByKind: row.ended_by_kind,
      recentCalls,
    };
  }

  /** Per-shop summary for the superadmin tenants list (shops with no key omitted). */
  summaries(): Record<number, SupportAccessSummary> {
    const out: Record<number, SupportAccessSummary> = {};
    for (const row of this.repo.latestPerTenant()) {
      out[row.target_tenant_id] = {
        status: this.statusOf(row),
        expiresAt: row.expires_at,
      };
    }
    return out;
  }

  /** What the shop's admin sees in Settings. */
  shopView(tenantId: number): ShopSupportAccess {
    const row = this.repo.findActiveForTenant(tenantId);
    if (!row || this.statusOf(row) !== "active") return { status: "off" };
    return {
      status: "on",
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
    };
  }

  // ---------------------------------------------------------------------------
  // Request path
  // ---------------------------------------------------------------------------

  /**
   * Check a presented key. `expectedTenantId` is the shop the request's host
   * names (when host tenancy is on); a key for another shop is refused.
   * Never throws for a bad key; the tenant always comes from the key's own
   * row, never from the request.
   */
  verify(
    key: unknown,
    opts: { expectedTenantId?: number | null } = {},
  ): SupportVerifyResult {
    const parsed = parseSupportKey(key);
    if (!parsed) return this.refuse("INVALID_SUPPORT_KEY", null, null);
    const row = this.repo.findByKeyId(parsed.keyId);
    if (!row || row.target_tenant_id !== parsed.tenantId) {
      return this.refuse("INVALID_SUPPORT_KEY", null, null);
    }
    const tenantId = row.target_tenant_id;
    if (!supportSecretMatches(parsed.secret, row.key_hash)) {
      return this.refuse("INVALID_SUPPORT_KEY", row.id, tenantId);
    }
    if (
      opts.expectedTenantId !== undefined &&
      opts.expectedTenantId !== null &&
      opts.expectedTenantId !== tenantId
    ) {
      return this.refuse("INVALID_SUPPORT_KEY", row.id, tenantId);
    }
    if (row.status !== "active")
      return this.refuse("SUPPORT_OFF", row.id, tenantId);
    if (this.isExpired(row))
      return this.refuse("SUPPORT_EXPIRED", row.id, tenantId);
    let status: SupportShopStatus;
    try {
      status = this.shopStatus(tenantId);
    } catch {
      return this.refuse("SUPPORT_SHOP_INACTIVE", row.id, tenantId);
    }
    if (status !== "active")
      return this.refuse("SUPPORT_SHOP_INACTIVE", row.id, tenantId);
    let admin: SupportActingAdmin | null;
    try {
      admin = this.firstActiveAdmin(tenantId);
    } catch {
      return this.refuse("SUPPORT_SHOP_INACTIVE", row.id, tenantId);
    }
    if (!admin) return this.refuse("SUPPORT_NO_ADMIN", row.id, tenantId);
    return {
      ok: true,
      tenantId,
      keyId: row.key_id,
      supportKeyId: row.id,
      actingUserId: admin.id,
      actingUsername: admin.username,
    };
  }

  /**
   * One row per request made with a key (FR-015). On an allowed call it
   * also touches last_used (at most once a minute, repository) and writes
   * the shop's SUPPORT_ACCESS_READ entry on the first allowed call of the
   * UTC day (FR-017). Never throws: a failed record must not fail a read.
   */
  recordCall(input: RecordSupportCallInput): void {
    try {
      const nowIso = this.now().toISOString();
      this.repo.insertCall({
        supportKeyId: input.supportKeyId,
        targetTenantId: input.tenantId,
        method: input.method.toUpperCase().slice(0, 10),
        path: pathOnly(input.path),
        allowed: input.allowed,
        refusalCode: input.refusalCode,
        now: nowIso,
      });
      if (!input.allowed) return;
      this.repo.touchLastUsed(input.supportKeyId, nowIso);
      const dayStart = `${nowIso.slice(0, 10)}T00:00:00.000Z`;
      if (this.repo.countAllowedCallsSince(input.tenantId, dayStart) === 1) {
        this.audit.shop(input.tenantId, {
          user_id: 0,
          username: "LiraTek support",
          role: "super_admin",
          action: SUPPORT_AUDIT_ACTIONS.read,
          entity_type: "support_key",
          entity_id: String(input.supportKeyId),
          summary: "LiraTek support access read data today",
          metadata: { support: true, day: nowIso.slice(0, 10) },
        });
      }
    } catch (error) {
      authLogger.error(
        { error, tenantId: input.tenantId },
        "support key call record failed",
      );
    }
  }

  /** Daily sweep: delete call records older than 90 days. */
  pruneCalls(): number {
    const cutoff = new Date(
      this.now().getTime() - SUPPORT_CALL_RETENTION_DAYS * DAY_MS,
    );
    return this.repo.pruneCallsBefore(cutoff.toISOString());
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private expiryFrom(d: Date): string {
    return new Date(d.getTime() + SUPPORT_KEY_TTL_DAYS * DAY_MS).toISOString();
  }

  private isExpired(row: SupportKeyRow): boolean {
    return Date.parse(row.expires_at) <= this.now().getTime();
  }

  private statusOf(row: SupportKeyRow): Exclude<SupportKeyStatus, "none"> {
    if (row.status === "active")
      return this.isExpired(row) ? "expired" : "active";
    return row.status;
  }

  private refuse(
    code: SupportKeyRefusalCode,
    supportKeyId: number | null,
    tenantId: number | null,
  ): SupportVerifyResult {
    return {
      ok: false,
      code,
      error: SUPPORT_REFUSAL_MESSAGES[code],
      supportKeyId,
      tenantId,
    };
  }

  private noActiveKey(): { success: false; code: string; error: string } {
    return {
      success: false,
      code: "NO_ACTIVE_KEY",
      error: "Support access is not on for this shop",
    };
  }

  private auditSuperadmin(
    tenantId: number,
    actor: SupportActor,
    action: string,
    row: SupportKeyRow,
    values: Record<string, unknown> | null,
    summary: string,
  ): void {
    this.audit.platform({
      user_id: actor.userId,
      username: actor.username,
      role: actor.role,
      action,
      entity_type: "support_key",
      entity_id: String(row.id),
      summary,
      new_values: values,
      metadata: { targetTenantId: tenantId },
    });
    this.audit.shop(tenantId, {
      user_id: 0,
      username: actor.username,
      role: "super_admin",
      action,
      entity_type: "support_key",
      entity_id: String(row.id),
      summary,
      new_values: values,
      metadata: { platformAction: true, platformUserId: actor.userId },
    });
  }
}

let instance: SupportKeyService | null = null;

export function getSupportKeyService(): SupportKeyService {
  if (!instance) instance = new SupportKeyService();
  return instance;
}

export function resetSupportKeyService(): void {
  instance = null;
}
