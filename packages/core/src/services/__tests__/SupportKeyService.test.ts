/**
 * SupportKeyService (LIRA-411, T011) — with an in-memory fake repository
 * (no database; the repository has its own test).
 *
 * Guards:
 * - mint: 30 days, full key returned once, only the hash stored, replaces
 *   an active key, refused for an inactive / unknown shop; re-enable after a
 *   shop switch-off mints a NEW row.
 * - renew / revoke / switchOff (shop_admin) and NO_ACTIVE_KEY.
 * - verify: every refusal code of contracts/support-key-header.md (malformed,
 *   unknown, wrong secret, wrong shop, expired, off, shop inactive, no
 *   admin) and the happy path acting as the lowest-id active admin.
 * - recordCall: query string dropped, last_used touched on allowed calls,
 *   SUPPORT_ACCESS_READ shop audit at most once per shop per UTC day.
 * - lifecycle audit rows land in the platform and shop logs.
 */
import type {
  SupportKeyRepository,
  SupportKeyRow,
  SupportKeyCallRow,
  InsertSupportKeyInput,
  EndSupportKeyInput,
  InsertSupportKeyCallInput,
} from "../../repositories/SupportKeyRepository.js";
import type { CreateAuditLogData } from "../../repositories/AuditRepository.js";
import {
  SupportKeyService,
  type SupportShopStatus,
  type SupportActingAdmin,
} from "../SupportKeyService.js";
import { parseSupportKey, hashSupportSecret } from "../supportKeyFormat.js";

class FakeRepo {
  keys: SupportKeyRow[] = [];
  calls: SupportKeyCallRow[] = [];
  insertReplacingActive(d: InsertSupportKeyInput): SupportKeyRow {
    for (const k of this.keys) {
      if (k.target_tenant_id === d.targetTenantId && k.status === "active") {
        Object.assign(k, { status: "revoked", ended_at: d.now, ended_by_kind: "replaced" });
      }
    }
    const row: SupportKeyRow = {
      id: this.keys.length + 1,
      target_tenant_id: d.targetTenantId,
      key_id: d.keyId,
      key_hash: d.keyHash,
      status: "active",
      expires_at: d.expiresAt,
      created_by: d.createdBy,
      renewed_at: null,
      ended_at: null,
      ended_by_kind: null,
      ended_by_user_id: null,
      last_used_at: null,
      created_at: d.now,
      updated_at: d.now,
    };
    this.keys.push(row);
    return { ...row };
  }
  findByKeyId(keyId: string) {
    return this.keys.find((k) => k.key_id === keyId) ?? null;
  }
  findActiveForTenant(t: number) {
    return this.keys.filter((k) => k.target_tenant_id === t && k.status === "active").pop() ?? null;
  }
  latestForTenant(t: number) {
    return this.keys.filter((k) => k.target_tenant_id === t).pop() ?? null;
  }
  latestPerTenant() {
    const m = new Map<number, SupportKeyRow>();
    for (const k of this.keys) m.set(k.target_tenant_id, k);
    return [...m.values()];
  }
  endActive(id: number, d: EndSupportKeyInput) {
    const k = this.keys.find((r) => r.id === id && r.status === "active");
    if (!k) return false;
    Object.assign(k, {
      status: d.status,
      ended_at: d.now,
      ended_by_kind: d.endedByKind,
      ended_by_user_id: d.endedByUserId,
    });
    return true;
  }
  renew(id: number, d: { expiresAt: string; now: string }) {
    const k = this.keys.find((r) => r.id === id && r.status === "active");
    if (!k) return false;
    Object.assign(k, { expires_at: d.expiresAt, renewed_at: d.now });
    return true;
  }
  touchLastUsed = jest.fn((id: number, now: string) => {
    const k = this.keys.find((r) => r.id === id);
    if (k) k.last_used_at = now;
    return true;
  });
  insertCall(d: InsertSupportKeyCallInput) {
    this.calls.push({
      id: this.calls.length + 1,
      support_key_id: d.supportKeyId,
      target_tenant_id: d.targetTenantId,
      method: d.method,
      path: d.path,
      allowed: d.allowed ? 1 : 0,
      refusal_code: d.refusalCode,
      created_at: d.now,
      updated_at: d.now,
    });
    return this.calls.length;
  }
  recentCalls(t: number, limit: number) {
    return this.calls
      .filter((c) => c.target_tenant_id === t)
      .slice()
      .reverse()
      .slice(0, limit);
  }
  countAllowedCallsSince(t: number, since: string) {
    return this.calls.filter((c) => c.target_tenant_id === t && c.allowed === 1 && c.created_at >= since).length;
  }
  pruneCallsBefore = jest.fn((iso: string) => {
    const before = this.calls.length;
    this.calls = this.calls.filter((c) => c.created_at >= iso);
    return before - this.calls.length;
  });
}

const NOW = new Date("2026-12-06T10:00:00.000Z");
const SUPER = { userId: 1, username: "owner", role: "super_admin" };

let repo: FakeRepo;
let clock: Date;
let shopStatus: Record<number, SupportShopStatus>;
let admins: Record<number, SupportActingAdmin | null>;
let platformAudit: CreateAuditLogData[];
let shopAudit: Array<{ tenantId: number; entry: CreateAuditLogData }>;
let svc: SupportKeyService;

beforeEach(() => {
  repo = new FakeRepo();
  clock = new Date(NOW);
  shopStatus = { 5: "active", 6: "active", 7: "suspended", 8: "archived" };
  admins = { 5: { id: 3, username: "boss" }, 6: { id: 9, username: "six" }, 7: null };
  platformAudit = [];
  shopAudit = [];
  svc = new SupportKeyService({
    repo: repo as unknown as SupportKeyRepository,
    shopStatus: (t) => shopStatus[t] ?? null,
    firstActiveAdmin: (t) => admins[t] ?? null,
    audit: {
      platform: (entry) => platformAudit.push(entry),
      shop: (tenantId, entry) => shopAudit.push({ tenantId, entry }),
    },
    now: () => clock,
  });
});

function mintFor(t = 5): string {
  const r = svc.mint(t, SUPER);
  if (!r.success) throw new Error(`mint refused: ${r.code}`);
  return r.data.key;
}

describe("mint", () => {
  it("creates a 30-day key, returns it once and stores only its hash", () => {
    const r = svc.mint(5, SUPER);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.expiresAt).toBe("2027-01-05T10:00:00.000Z");
    const parsed = parseSupportKey(r.data.key)!;
    expect(parsed.tenantId).toBe(5);
    const row = repo.keys[0];
    expect(row.key_id).toBe(parsed.keyId);
    expect(row.key_hash).toBe(hashSupportSecret(parsed.secret));
    expect(JSON.stringify(row)).not.toContain(parsed.secret);
    expect(row.created_by).toBe(1);
    expect(svc.adminStatus(5)).not.toHaveProperty("key");
  });

  it("replaces an active key so a shop has only one", () => {
    const first = mintFor();
    const second = mintFor();
    expect(svc.verify(first).ok).toBe(false);
    expect(svc.verify(second).ok).toBe(true);
    expect(repo.keys[0]).toMatchObject({ status: "revoked", ended_by_kind: "replaced" });
  });

  it.each([
    [7, "SHOP_INACTIVE"],
    [8, "SHOP_INACTIVE"],
    [99, "NO_WEB_SHOP"],
  ])("refuses shop %p with %p", (t, code) => {
    const r = svc.mint(t, SUPER);
    expect(r).toMatchObject({ success: false, code });
    expect(repo.keys).toHaveLength(0);
  });

  it("re-enabling after a shop switch-off mints a new row", () => {
    const first = mintFor();
    expect(svc.switchOff(5, { userId: 3, username: "boss", role: "admin" }).success).toBe(true);
    const second = mintFor();
    expect(repo.keys).toHaveLength(2);
    expect(repo.keys[0].status).toBe("switched_off");
    expect(svc.verify(first).ok).toBe(false);
    expect(svc.verify(second).ok).toBe(true);
    expect(svc.shopView(5).status).toBe("on");
  });

  it("audits create to the platform and the shop log", () => {
    mintFor();
    expect(platformAudit.map((e) => e.action)).toEqual(["SUPPORT_KEY_CREATED"]);
    expect(platformAudit[0].user_id).toBe(1);
    expect(platformAudit[0].metadata).toMatchObject({ targetTenantId: 5 });
    expect(shopAudit).toHaveLength(1);
    expect(shopAudit[0].tenantId).toBe(5);
    expect(shopAudit[0].entry.action).toBe("SUPPORT_KEY_CREATED");
    // Platform user ids never go in the shop row's user column.
    expect(shopAudit[0].entry.user_id).toBe(0);
    expect(shopAudit[0].entry.metadata).toMatchObject({ platformUserId: 1 });
    // The key never reaches an audit row.
    expect(JSON.stringify([platformAudit, shopAudit])).not.toContain("lts_");
  });
});

describe("renew / revoke / switchOff", () => {
  it("renew moves expiry to 30 days from now and the same key keeps working", () => {
    const key = mintFor();
    clock = new Date("2026-12-20T10:00:00.000Z");
    const r = svc.renew(5, SUPER);
    expect(r).toEqual({ success: true, data: { expiresAt: "2027-01-19T10:00:00.000Z" } });
    expect(svc.verify(key).ok).toBe(true);
    expect(shopAudit.at(-1)!.entry.action).toBe("SUPPORT_KEY_RENEWED");
  });

  it("an EXPIRED key can be renewed (same key works again) and revoked (coordinator decision)", () => {
    const key = mintFor();
    clock = new Date("2027-01-10T10:00:00.000Z");
    expect(svc.verify(key)).toMatchObject({ ok: false, code: "SUPPORT_EXPIRED" });
    expect(svc.renew(5, SUPER)).toEqual({ success: true, data: { expiresAt: "2027-02-09T10:00:00.000Z" } });
    expect(svc.verify(key).ok).toBe(true);
    clock = new Date("2027-03-01T10:00:00.000Z");
    expect(svc.revoke(5, SUPER)).toEqual({ success: true, data: {} });
    expect(svc.adminStatus(5).status).toBe("revoked");
  });

  it("revoke stops the key at once", () => {
    const key = mintFor();
    expect(svc.revoke(5, SUPER)).toEqual({ success: true, data: {} });
    expect(svc.verify(key)).toMatchObject({ ok: false, code: "SUPPORT_OFF" });
    expect(repo.keys[0]).toMatchObject({ status: "revoked", ended_by_kind: "superadmin" });
    expect(svc.adminStatus(5).status).toBe("revoked");
    expect(platformAudit.at(-1)!.action).toBe("SUPPORT_KEY_REVOKED");
  });

  it("switchOff is recorded as the shop's admin and shows as switched off", () => {
    const key = mintFor();
    const r = svc.switchOff(5, { userId: 3, username: "boss", role: "admin" });
    expect(r).toEqual({ success: true, data: {} });
    expect(svc.verify(key)).toMatchObject({ ok: false, code: "SUPPORT_OFF" });
    expect(repo.keys[0]).toMatchObject({
      status: "switched_off",
      ended_by_kind: "shop_admin",
      ended_by_user_id: 3,
    });
    const st = svc.adminStatus(5);
    expect(st.status).toBe("switched_off");
    expect(st.endedByKind).toBe("shop_admin");
    const shopRow = shopAudit.at(-1)!;
    expect(shopRow.entry).toMatchObject({ action: "SUPPORT_KEY_SWITCHED_OFF", user_id: 3 });
    expect(platformAudit.at(-1)!.action).toBe("SUPPORT_KEY_SWITCHED_OFF");
    expect(svc.shopView(5)).toEqual({ status: "off" });
  });

  it.each(["renew", "revoke"] as const)("%s without an active key → NO_ACTIVE_KEY", (m) => {
    expect(svc[m](5, SUPER)).toMatchObject({ success: false, code: "NO_ACTIVE_KEY" });
  });

  it("switchOff without an active key → NO_ACTIVE_KEY", () => {
    expect(svc.switchOff(5, { userId: 3, username: "boss", role: "admin" })).toMatchObject({
      success: false,
      code: "NO_ACTIVE_KEY",
    });
  });

  it("an expired key shows as expired to the panel and off to the shop", () => {
    mintFor();
    clock = new Date("2027-01-06T10:00:00.000Z");
    expect(svc.adminStatus(5).status).toBe("expired");
    expect(svc.shopView(5)).toEqual({ status: "off" });
    expect(svc.summaries()[5]).toEqual({ status: "expired", expiresAt: "2027-01-05T10:00:00.000Z" });
  });
});

describe("verify", () => {
  it("accepts a valid key and acts as the shop's first active admin", () => {
    const key = mintFor();
    const v = svc.verify(key, { expectedTenantId: 5 });
    expect(v).toEqual({
      ok: true,
      tenantId: 5,
      keyId: parseSupportKey(key)!.keyId,
      supportKeyId: 1,
      actingUserId: 3,
      actingUsername: "boss",
    });
  });

  it.each([
    ["malformed", "nope"],
    ["device key", `ltd_5_0123456789ab_${"f".repeat(64)}`],
    ["unknown key id", `lts_5_0123456789ab_${"f".repeat(64)}`],
  ])("%s → INVALID_SUPPORT_KEY with no key row", (_l, key) => {
    mintFor();
    expect(svc.verify(key)).toMatchObject({ ok: false, code: "INVALID_SUPPORT_KEY", supportKeyId: null });
  });

  it("wrong secret → INVALID_SUPPORT_KEY, recorded against the key row", () => {
    const key = mintFor();
    const p = parseSupportKey(key)!;
    const bad = `lts_5_${p.keyId}_${"0".repeat(64)}`;
    expect(svc.verify(bad)).toMatchObject({ ok: false, code: "INVALID_SUPPORT_KEY", supportKeyId: 1 });
  });

  it("a key whose tenant part was edited → INVALID_SUPPORT_KEY", () => {
    const key = mintFor();
    const p = parseSupportKey(key)!;
    expect(svc.verify(`lts_6_${p.keyId}_${p.secret}`)).toMatchObject({
      ok: false,
      code: "INVALID_SUPPORT_KEY",
    });
  });

  it("used on another shop's host → INVALID_SUPPORT_KEY", () => {
    const key = mintFor();
    expect(svc.verify(key, { expectedTenantId: 6 })).toMatchObject({
      ok: false,
      code: "INVALID_SUPPORT_KEY",
      supportKeyId: 1,
      tenantId: 5,
    });
  });

  it("expired → SUPPORT_EXPIRED", () => {
    const key = mintFor();
    clock = new Date("2027-01-05T10:00:00.000Z");
    expect(svc.verify(key)).toMatchObject({ ok: false, code: "SUPPORT_EXPIRED" });
  });

  it("shop suspended after minting → SUPPORT_SHOP_INACTIVE", () => {
    const key = mintFor();
    shopStatus[5] = "suspended";
    expect(svc.verify(key)).toMatchObject({ ok: false, code: "SUPPORT_SHOP_INACTIVE" });
  });

  it("shop status lookup throwing (shop restoring) → SUPPORT_SHOP_INACTIVE, never ok", () => {
    const key = mintFor();
    const s = new SupportKeyService({
      repo: repo as unknown as SupportKeyRepository,
      shopStatus: () => {
        throw new Error("ShopRestoringError");
      },
      firstActiveAdmin: () => ({ id: 3, username: "boss" }),
      audit: { platform: () => undefined, shop: () => undefined },
      now: () => clock,
    });
    expect(s.verify(key)).toMatchObject({ ok: false, code: "SUPPORT_SHOP_INACTIVE" });
  });

  it("no active admin → SUPPORT_NO_ADMIN", () => {
    const key = mintFor();
    admins[5] = null;
    expect(svc.verify(key)).toMatchObject({ ok: false, code: "SUPPORT_NO_ADMIN" });
  });
});

describe("recordCall", () => {
  it("stores the path without its query string and touches last_used on allowed calls", () => {
    mintFor();
    svc.recordCall({
      supportKeyId: 1,
      tenantId: 5,
      method: "GET",
      path: "/api/clients?search=Sami%20Haddad",
      allowed: true,
      refusalCode: null,
    });
    expect(repo.calls[0]).toMatchObject({ path: "/api/clients", allowed: 1 });
    expect(repo.touchLastUsed).toHaveBeenCalledWith(1, NOW.toISOString());
    svc.recordCall({
      supportKeyId: 1,
      tenantId: 5,
      method: "POST",
      path: "/api/sales",
      allowed: false,
      refusalCode: "SUPPORT_READ_ONLY",
    });
    expect(repo.touchLastUsed).toHaveBeenCalledTimes(1);
    const st = svc.adminStatus(5);
    expect(st.recentCalls[0]).toEqual({
      at: NOW.toISOString(),
      method: "POST",
      path: "/api/sales",
      allowed: false,
      refusalCode: "SUPPORT_READ_ONLY",
    });
    expect(st.lastUsedAt).toBe(NOW.toISOString());
  });

  it("writes one SUPPORT_ACCESS_READ shop entry per UTC day of use, not one per call", () => {
    mintFor();
    shopAudit = [];
    const read = () =>
      svc.recordCall({ supportKeyId: 1, tenantId: 5, method: "GET", path: "/api/x", allowed: true, refusalCode: null });
    read();
    read();
    read();
    expect(shopAudit.filter((a) => a.entry.action === "SUPPORT_ACCESS_READ")).toHaveLength(1);
    clock = new Date("2026-12-07T00:00:01.000Z");
    read();
    read();
    expect(shopAudit.filter((a) => a.entry.action === "SUPPORT_ACCESS_READ")).toHaveLength(2);
    // Refused calls never count as a day of reading.
    clock = new Date("2026-12-08T10:00:00.000Z");
    svc.recordCall({ supportKeyId: 1, tenantId: 5, method: "POST", path: "/api/x", allowed: false, refusalCode: "SUPPORT_READ_ONLY" });
    expect(shopAudit.filter((a) => a.entry.action === "SUPPORT_ACCESS_READ")).toHaveLength(2);
  });

  it("never throws, even when the store fails", () => {
    const s = new SupportKeyService({
      repo: {
        insertCall: () => {
          throw new Error("disk full");
        },
      } as unknown as SupportKeyRepository,
      now: () => clock,
    });
    expect(() =>
      s.recordCall({ supportKeyId: 1, tenantId: 5, method: "GET", path: "/", allowed: true, refusalCode: null }),
    ).not.toThrow();
  });
});

describe("views", () => {
  it("adminStatus with no key is 'none'", () => {
    expect(svc.adminStatus(5)).toEqual({
      status: "none",
      expiresAt: null,
      createdAt: null,
      lastUsedAt: null,
      endedByKind: null,
      recentCalls: [],
    });
  });

  it("shopView shows on with expiry and last used", () => {
    mintFor();
    expect(svc.shopView(5)).toEqual({
      status: "on",
      expiresAt: "2027-01-05T10:00:00.000Z",
      lastUsedAt: null,
    });
  });

  it("pruneCalls deletes calls older than 90 days", () => {
    svc.pruneCalls();
    expect(repo.pruneCallsBefore).toHaveBeenCalledWith("2026-09-07T10:00:00.000Z");
  });
});
