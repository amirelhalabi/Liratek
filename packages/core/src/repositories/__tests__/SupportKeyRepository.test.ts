/**
 * SupportKeyRepository (LIRA-411, T008) — rows of the PLATFORM-only
 * `support_keys` / `support_key_calls` tables (v237).
 *
 * Two real in-memory files wired through the same `setDatabaseResolver()` +
 * `runWithTenant` seam the web backend installs in per-tenant mode: calls are
 * made from INSIDE shop 5's tenant scope (the support-key middleware and the
 * shop's switch-off route run there) and every row must still land in — and
 * be read from — the platform file.
 *
 * Guards: insert-with-replace keeps one active key per shop (old row ended
 * as `replaced`); find by key id; the active key per shop; end (revoke /
 * switch off) only from active; renew only while active; last_used touched
 * at most once per minute; calls inserted, listed newest first and counted
 * since an instant; prune before an instant; the partial unique index.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setDatabaseResolver, closeDatabase } from "../../db/connection.js";
import {
  runWithTenant,
  getCurrentTenantId,
  resetTenantContext,
} from "../../db/tenantContext.js";
import {
  getSupportKeyRepository,
  resetSupportKeyRepository,
} from "../SupportKeyRepository.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);

const T0 = "2026-12-06T08:00:00.000Z";
const T0_30S = "2026-12-06T08:00:30.000Z";
const T0_61S = "2026-12-06T08:01:01.000Z";
const T1 = "2026-12-07T08:00:00.000Z";
const EXP = "2027-01-05T08:00:00.000Z";
const HASH = "a".repeat(64);

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(CREATE_DB_SQL);
  return db;
}

let platformDb: Database.Database;
let shopDb: Database.Database;

beforeEach(() => {
  resetSupportKeyRepository();
  platformDb = freshDb();
  platformDb.exec(`
    INSERT INTO tenants (id, name, slug, status) VALUES
      (5, 'Shop Five', 'shop-five', 'active'),
      (6, 'Shop Six', 'shop-six', 'active');
  `);
  shopDb = freshDb();
  setDatabaseResolver(() => {
    try {
      return getCurrentTenantId() === 5 ? shopDb : platformDb;
    } catch {
      return platformDb;
    }
  });
});

afterEach(() => {
  setDatabaseResolver(null);
  closeDatabase();
  resetTenantContext();
  platformDb.close();
  shopDb.close();
});

const inShop = <T>(fn: () => T): T => runWithTenant(5, fn);
const repo = () => getSupportKeyRepository();

const mint = (keyId: string, tenant = 5, now = T0) =>
  repo().insertReplacingActive({
    targetTenantId: tenant,
    keyId,
    keyHash: HASH,
    expiresAt: EXP,
    createdBy: 1,
    now,
  });

describe("SupportKeyRepository", () => {
  it("writes to the platform file even when called inside a shop scope", () => {
    const row = inShop(() => mint("aaaaaaaaaaaa"));
    expect(row.status).toBe("active");
    expect(row.target_tenant_id).toBe(5);
    expect(row.key_hash).toBe(HASH);
    expect(
      platformDb.prepare(`SELECT COUNT(*) AS n FROM support_keys`).get(),
    ).toEqual({ n: 1 });
    expect(
      shopDb.prepare(`SELECT COUNT(*) AS n FROM support_keys`).get(),
    ).toEqual({ n: 0 });
    expect(inShop(() => repo().findByKeyId("aaaaaaaaaaaa"))?.id).toBe(row.id);
  });

  it("keeps one active key per shop: a new key ends the old one as replaced", () => {
    const first = mint("aaaaaaaaaaaa");
    const second = mint("bbbbbbbbbbbb", 5, T1);
    const old = repo().findByKeyId("aaaaaaaaaaaa")!;
    expect(old.status).toBe("revoked");
    expect(old.ended_by_kind).toBe("replaced");
    expect(old.ended_at).toBe(T1);
    expect(repo().findActiveForTenant(5)?.id).toBe(second.id);
    expect(first.id).not.toBe(second.id);
    // Another shop is untouched.
    mint("cccccccccccc", 6);
    expect(repo().findActiveForTenant(5)?.id).toBe(second.id);
    expect(repo().findActiveForTenant(6)?.key_id).toBe("cccccccccccc");
  });

  it("the partial unique index refuses a second active row for one shop", () => {
    mint("aaaaaaaaaaaa");
    expect(() =>
      platformDb
        .prepare(
          `INSERT INTO support_keys (target_tenant_id, key_id, key_hash, status, expires_at, created_by)
           VALUES (5, 'dddddddddddd', ?, 'active', ?, 1)`,
        )
        .run(HASH, EXP),
    ).toThrow(/UNIQUE/);
  });

  it("ends a key only while active (revoke / switch off)", () => {
    const row = mint("aaaaaaaaaaaa");
    expect(
      inShop(() =>
        repo().endActive(row.id, {
          status: "switched_off",
          endedByKind: "shop_admin",
          endedByUserId: 7,
          now: T1,
        }),
      ),
    ).toBe(true);
    const ended = repo().findByKeyId("aaaaaaaaaaaa")!;
    expect(ended.status).toBe("switched_off");
    expect(ended.ended_by_kind).toBe("shop_admin");
    expect(ended.ended_by_user_id).toBe(7);
    expect(repo().findActiveForTenant(5)).toBeNull();
    // Ended rows never come back.
    expect(
      repo().endActive(row.id, {
        status: "revoked",
        endedByKind: "superadmin",
        endedByUserId: null,
        now: T1,
      }),
    ).toBe(false);
    expect(repo().renew(row.id, { expiresAt: EXP, now: T1 })).toBe(false);
  });

  it("renews an active key", () => {
    const row = mint("aaaaaaaaaaaa");
    const later = "2027-01-06T08:00:00.000Z";
    expect(repo().renew(row.id, { expiresAt: later, now: T1 })).toBe(true);
    const r = repo().findByKeyId("aaaaaaaaaaaa")!;
    expect(r.expires_at).toBe(later);
    expect(r.renewed_at).toBe(T1);
  });

  it("touches last_used_at at most once per minute", () => {
    const row = mint("aaaaaaaaaaaa");
    expect(repo().touchLastUsed(row.id, T0)).toBe(true);
    expect(repo().touchLastUsed(row.id, T0_30S)).toBe(false);
    expect(repo().findByKeyId("aaaaaaaaaaaa")!.last_used_at).toBe(T0);
    expect(repo().touchLastUsed(row.id, T0_61S)).toBe(true);
    expect(repo().findByKeyId("aaaaaaaaaaaa")!.last_used_at).toBe(T0_61S);
  });

  it("records calls, lists them newest first, counts and prunes them", () => {
    const row = mint("aaaaaaaaaaaa");
    const call = (allowed: boolean, now: string, code: string | null = null) =>
      inShop(() =>
        repo().insertCall({
          supportKeyId: row.id,
          targetTenantId: 5,
          method: "GET",
          path: "/api/transactions/recent",
          allowed,
          refusalCode: code,
          now,
        }),
      );
    call(true, T0);
    call(false, T0_30S, "SUPPORT_READ_ONLY");
    call(true, T1);

    const recent = repo().recentCalls(5, 2);
    expect(recent.map((c) => c.created_at)).toEqual([T1, T0_30S]);
    expect(recent[1]).toMatchObject({
      method: "GET",
      path: "/api/transactions/recent",
      allowed: 0,
      refusal_code: "SUPPORT_READ_ONLY",
    });
    expect(repo().recentCalls(6, 50)).toEqual([]);

    expect(repo().countAllowedCallsSince(5, "2026-12-06T00:00:00.000Z")).toBe(2);
    expect(repo().countAllowedCallsSince(5, "2026-12-07T00:00:00.000Z")).toBe(1);

    expect(repo().pruneCallsBefore("2026-12-07T00:00:00.000Z")).toBe(2);
    expect(repo().recentCalls(5, 50).map((c) => c.created_at)).toEqual([T1]);
    expect(
      shopDb.prepare(`SELECT COUNT(*) AS n FROM support_key_calls`).get(),
    ).toEqual({ n: 0 });
  });

  it("returns the newest key of each shop for the tenants list", () => {
    mint("aaaaaaaaaaaa");
    mint("bbbbbbbbbbbb", 5, T1);
    mint("cccccccccccc", 6);
    const latest = repo().latestPerTenant();
    expect(latest.map((r) => [r.target_tenant_id, r.key_id]).sort()).toEqual([
      [5, "bbbbbbbbbbbb"],
      [6, "cccccccccccc"],
    ]);
    expect(repo().latestForTenant(5)?.key_id).toBe("bbbbbbbbbbbb");
    expect(repo().latestForTenant(99)).toBeNull();
  });
});
