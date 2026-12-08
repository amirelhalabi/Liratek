/**
 * ChatGptConnectionRepository (LIRA-415, T013) — rows of the five
 * PLATFORM-only ChatGPT tables (v241). Not proven failing-first: written
 * with the repository.
 *
 * Two real in-memory files wired through the same `setDatabaseResolver()` +
 * `runWithTenant` seam the web backend installs in per-tenant mode: calls are
 * made from INSIDE shop 5's tenant scope (the /mcp tool wrapper runs there)
 * and every row must still land in — and be read from — the platform file.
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
  getChatGptConnectionRepository,
  resetChatGptConnectionRepository,
} from "../ChatGptConnectionRepository.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);

const T0 = "2026-12-08T08:00:00.000Z";
const T0_30S = "2026-12-08T08:00:30.000Z";
const T0_61S = "2026-12-08T08:01:01.000Z";
const T1H = "2026-12-08T09:00:00.000Z";
const H = (c: string) => c.repeat(64);

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(CREATE_DB_SQL);
  return db;
}

let platformDb: Database.Database;
let shopDb: Database.Database;

beforeEach(() => {
  resetChatGptConnectionRepository();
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
const repo = () => getChatGptConnectionRepository();
const count = (db: Database.Database, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

function connect(tenant = 5, refresh = H("r"), now = T0) {
  return repo().insertConnection({
    targetTenantId: tenant,
    userId: 11,
    userDisplayName: "owner",
    clientId: "ltcc_x",
    consentLocale: "en",
    refreshTokenHash: refresh,
    now,
  });
}

describe("ChatGptConnectionRepository", () => {
  it("clients: insert and find, redirect URIs stored as JSON", () => {
    const c = inShop(() =>
      repo().insertClient({
        clientId: "ltcc_a",
        clientName: "ChatGPT",
        redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
        now: T0,
      }),
    );
    expect(c.client_id).toBe("ltcc_a");
    expect(JSON.parse(c.redirect_uris_json)).toEqual([
      "https://chatgpt.com/connector_platform_oauth_redirect",
    ]);
    expect(repo().findClient("ltcc_a")?.id).toBe(c.id);
    expect(repo().findClient("nope")).toBeNull();
    expect(count(platformDb, "oauth_clients")).toBe(1);
    expect(count(shopDb, "oauth_clients")).toBe(0);
  });

  it("codes: insert, find by hash, mark used exactly once with its connection", () => {
    const code = inShop(() =>
      repo().insertCode({
        codeHash: H("c"),
        clientId: "ltcc_a",
        targetTenantId: 5,
        userId: 11,
        redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
        codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        resource: "https://api.liratek.shop/mcp",
        consentLocale: "ar",
        expiresAt: "2026-12-08T08:01:00.000Z",
        now: T0,
      }),
    );
    expect(code.used_at).toBeNull();
    expect(repo().findCodeByHash(H("c"))?.id).toBe(code.id);
    const conn = connect();
    expect(repo().markCodeUsed(code.id, conn.id, T0_30S)).toBe(true);
    expect(repo().markCodeUsed(code.id, conn.id, T0_61S)).toBe(false);
    const used = repo().findCodeByHash(H("c"))!;
    expect(used.used_at).toBe(T0_30S);
    expect(used.connection_id).toBe(conn.id);
    expect(count(shopDb, "oauth_auth_codes")).toBe(0);
  });

  it("connections: insert active, find by refresh hash, rotate only from the current hash", () => {
    const c = inShop(() => connect());
    expect(c.status).toBe("active");
    expect(c.consented_at).toBe(T0);
    expect(repo().findConnectionByRefreshHash(H("r"))?.id).toBe(c.id);
    expect(repo().rotateRefresh(c.id, H("r"), H("s"), T0_30S)).toBe(true);
    // A second rotation with the old hash loses.
    expect(repo().rotateRefresh(c.id, H("r"), H("t"), T0_30S)).toBe(false);
    expect(repo().findConnectionByRefreshHash(H("s"))?.id).toBe(c.id);
    expect(repo().findConnectionByRefreshHash(H("r"))).toBeNull();
    expect(repo().findConnectionByPreviousRefreshHash(H("r"))?.id).toBe(c.id);
    expect(count(shopDb, "chatgpt_connections")).toBe(0);
  });

  it("endConnection: only from active, and deletes the connection's access tokens in the same transaction", () => {
    const a = connect();
    const b = connect(5, H("q"));
    repo().insertAccessToken({ connectionId: a.id, tokenHash: H("1"), expiresAt: T1H, now: T0 });
    repo().insertAccessToken({ connectionId: a.id, tokenHash: H("2"), expiresAt: T1H, now: T0 });
    repo().insertAccessToken({ connectionId: b.id, tokenHash: H("3"), expiresAt: T1H, now: T0 });
    expect(repo().findAccessTokenByHash(H("1"))?.connection_id).toBe(a.id);

    expect(inShop(() => repo().endConnection(a.id, "disconnected", "shop_disconnected", 11, T0_30S))).toBe(true);
    expect(repo().endConnection(a.id, "ended", "code_reused", null, T0_61S)).toBe(false);
    const ended = repo().findConnection(a.id)!;
    expect(ended).toMatchObject({
      status: "disconnected",
      ended_reason: "shop_disconnected",
      ended_by_user_id: 11,
      ended_at: T0_30S,
      refresh_token_hash: null,
    });
    expect(repo().findAccessTokenByHash(H("1"))).toBeNull();
    expect(repo().findAccessTokenByHash(H("2"))).toBeNull();
    expect(repo().findAccessTokenByHash(H("3"))?.connection_id).toBe(b.id);
  });

  it("the CHECK constraints refuse an unknown status or reason", () => {
    const c = connect();
    expect(() =>
      platformDb.prepare(`UPDATE chatgpt_connections SET status = 'paused' WHERE id = ?`).run(c.id),
    ).toThrow(/CHECK/);
    expect(() =>
      platformDb.prepare(`UPDATE chatgpt_connections SET ended_reason = 'whatever' WHERE id = ?`).run(c.id),
    ).toThrow(/CHECK/);
    expect(() =>
      repo().insertCall({
        connectionId: null,
        targetTenantId: null,
        tool: "-",
        subject: null,
        outcome: "maybe" as "answered",
        reason: null,
        durationMs: 0,
        now: T0,
      }),
    ).toThrow(/CHECK/);
  });

  it("touchLastUsed writes at most once a minute", () => {
    const c = connect();
    expect(repo().touchLastUsed(c.id, T0)).toBe(true);
    expect(repo().touchLastUsed(c.id, T0_30S)).toBe(false);
    expect(repo().touchLastUsed(c.id, T0_61S)).toBe(true);
    expect(repo().findConnection(c.id)?.last_used_at).toBe(T0_61S);
  });

  it("lists a shop's connections and calls, newest first, never another shop's", () => {
    const a = connect(5);
    const b = connect(6, H("z"));
    connect(5, H("y"), T0_30S);
    expect(repo().listForTenant(5).map((r) => r.target_tenant_id)).toEqual([5, 5]);
    expect(repo().listForTenant(5)[0]!.id).toBeGreaterThan(a.id);
    inShop(() =>
      repo().insertCall({ connectionId: a.id, targetTenantId: 5, tool: "get_sales_summary", subject: "2026-12-08", outcome: "answered", reason: null, durationMs: 12, now: T0 }),
    );
    repo().insertCall({ connectionId: a.id, targetTenantId: 5, tool: "list_debtors", subject: null, outcome: "refused", reason: "rate_limited", durationMs: 1, now: T0_30S });
    repo().insertCall({ connectionId: b.id, targetTenantId: 6, tool: "list_debtors", subject: null, outcome: "answered", reason: null, durationMs: 3, now: T0_30S });
    const calls = repo().listCallsForTenant(5, 10);
    expect(calls.map((c) => c.tool)).toEqual(["list_debtors", "get_sales_summary"]);
    expect(repo().listCallsForTenant(5, 1)).toHaveLength(1);
    expect(count(shopDb, "chatgpt_calls")).toBe(0);
  });

  it("prunes expired tokens, old calls and old codes; expires idle connections with their tokens", () => {
    const idle = connect(5, H("i"), "2026-08-01T00:00:00.000Z");
    const used = connect(5, H("u"), "2026-08-01T00:00:00.000Z");
    repo().touchLastUsed(used.id, "2026-12-01T00:00:00.000Z");
    repo().insertAccessToken({ connectionId: idle.id, tokenHash: H("4"), expiresAt: T1H, now: T0 });
    repo().insertAccessToken({ connectionId: used.id, tokenHash: H("5"), expiresAt: T0, now: T0 });
    repo().insertCall({ connectionId: null, targetTenantId: null, tool: "-", subject: null, outcome: "refused", reason: "invalid_token", durationMs: 0, now: "2026-09-01T00:00:00.000Z" });
    repo().insertCall({ connectionId: null, targetTenantId: null, tool: "-", subject: null, outcome: "refused", reason: "invalid_token", durationMs: 0, now: T0 });
    repo().insertCode({
      codeHash: H("d"), clientId: "c", targetTenantId: 5, userId: 1, redirectUri: "r", codeChallenge: "x",
      resource: "m", consentLocale: "en", expiresAt: "2026-12-01T00:00:00.000Z", now: "2026-12-01T00:00:00.000Z",
    });

    expect(inShop(() => repo().pruneExpiredTokens(T0))).toBe(1); // token 5 expires exactly at T0
    expect(repo().pruneCallsOlderThan("2026-09-09T08:00:00.000Z")).toBe(1);
    expect(repo().pruneCodesExpiredBefore("2026-12-07T08:00:00.000Z")).toBe(1);
    expect(repo().expireIdleConnections("2026-09-09T08:00:00.000Z", T0)).toBe(1);
    expect(repo().findConnection(idle.id)).toMatchObject({ status: "expired", ended_reason: "idle_90_days" });
    expect(repo().findConnection(used.id)?.status).toBe("active");
    expect(repo().findAccessTokenByHash(H("4"))).toBeNull();
  });

  it("deleting a shop cascades its connections, tokens and codes", () => {
    const c = connect(6);
    repo().insertAccessToken({ connectionId: c.id, tokenHash: H("6"), expiresAt: T1H, now: T0 });
    platformDb.prepare(`DELETE FROM tenants WHERE id = 6`).run();
    expect(repo().findConnection(c.id)).toBeNull();
    expect(repo().findAccessTokenByHash(H("6"))).toBeNull();
  });
});
