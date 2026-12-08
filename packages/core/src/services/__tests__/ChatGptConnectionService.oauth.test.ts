/**
 * LIRA-415 T027 — the OAuth grant flow of `ChatGptConnectionService` on REAL
 * SQLite, with the service's DEFAULT lookups, in the per-tenant two-file
 * layout (users in the shop file, tenants + the five ChatGPT tables in the
 * platform file). Not proven failing-first: written with the code. The
 * HTTP-level guards are backend T022–T024.
 *
 * Proves the parts the backend harness can only imitate: the real WHERE
 * guards and transactions (`claimCodeAndCreateConnection`,
 * `rotateRefreshAndIssue`, `endConnection`), the R8 web-shop rule over
 * `listTenantDatabaseIds()` and reserved slugs, and that R8 is wired into
 * `verifyAccessToken`'s default shop check.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { setDatabaseResolver, closeDatabase } from "../../db/connection.js";
import { getCurrentTenantId, resetTenantContext } from "../../db/tenantContext.js";
import { setTenantDatabaseIdLister } from "../../db/tenantDatabaseIds.js";
import { resetChatGptConnectionRepository } from "../../repositories/ChatGptConnectionRepository.js";
import { resetUserRepository } from "../../repositories/UserRepository.js";
import { resetTenantRepository } from "../../repositories/TenantRepository.js";
import { resetSessionRepository } from "../../repositories/SessionRepository.js";
import { resetAuthService } from "../AuthService.js";
import { ChatGptConnectionService, type ChatGptAuthorizeRequest } from "../ChatGptConnectionService.js";
import { hashPassword } from "../../utils/crypto.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);
const MCP_URL = "https://api.liratek.shop/mcp";
const REDIRECT = "https://chatgpt.com/connector/oauth/abc";
const PASSWORD = "Str0ng-Password!5";

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(CREATE_DB_SQL);
  return db;
}

let platformDb: Database.Database;
let shopDb: Database.Database;
let clock: Date;

beforeEach(() => {
  delete process.env.MCP_PUBLIC_URL;
  resetChatGptConnectionRepository();
  resetUserRepository();
  resetTenantRepository();
  resetSessionRepository();
  resetAuthService();
  clock = new Date("2026-12-08T10:00:00.000Z");
  platformDb = freshDb();
  shopDb = freshDb();
  platformDb.exec(`
    INSERT INTO tenants (id, name, slug, status) VALUES
      (5, 'Cedar Mobile', 'cedar-mobile', 'active'),
      (6, 'Sleepy', 'sleepy-shop', 'suspended');
  `);
  // The shop file's mirror row, with a STALE name: the platform row wins.
  shopDb.exec(`INSERT INTO tenants (id, name, slug, status) VALUES (5, 'Old Name', 'cedar-mobile', 'active')`);
  const u = shopDb.prepare(
    `INSERT INTO users (id, tenant_id, username, password_hash, role, is_active) VALUES (?, 5, ?, ?, ?, 1)`,
  );
  u.run(11, "owner", hashPassword(PASSWORD), "admin");
  u.run(12, "cashier", hashPassword(PASSWORD), "staff");
  setDatabaseResolver(() => {
    try {
      return getCurrentTenantId() === 5 ? shopDb : platformDb;
    } catch {
      return platformDb;
    }
  });
});

afterEach(() => {
  setTenantDatabaseIdLister(null);
  setDatabaseResolver(null);
  closeDatabase();
  resetTenantContext();
  platformDb.close();
  shopDb.close();
});

const svc = () => new ChatGptConnectionService({ now: () => clock });
const count = (table: string): number =>
  (platformDb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const conn = (id: number) =>
  platformDb.prepare(`SELECT * FROM chatgpt_connections WHERE id = ?`).get(id) as Record<string, unknown>;

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function registered(s: ChatGptConnectionService): string {
  const r = s.registerClient({ client_name: "ChatGPT", redirect_uris: [REDIRECT] });
  if (!r.ok) throw new Error("register failed");
  return r.client.client_id;
}

function request(clientId: string, challenge: string): ChatGptAuthorizeRequest {
  return { clientId, redirectUri: REDIRECT, codeChallenge: challenge, state: "st", resource: MCP_URL };
}

function connected(s: ChatGptConnectionService) {
  const clientId = registered(s);
  const { verifier, challenge } = pkce();
  const code = s.createCode({ request: request(clientId, challenge), tenantId: 5, userId: 11, locale: "ar" });
  const ex = s.exchangeCode({ code, clientId, redirectUri: REDIRECT, codeVerifier: verifier, resource: MCP_URL });
  if (!ex.ok) throw new Error(`exchange failed: ${ex.error}`);
  return { clientId, code, verifier, tokens: ex.tokens };
}

describe("registration and the authorize request", () => {
  it("registers only ChatGPT redirect URIs", () => {
    const s = svc();
    expect(s.registerClient({ redirect_uris: ["https://evil.example.com/cb"] })).toEqual({
      ok: false,
      error: "invalid_redirect_uri",
    });
    expect(count("oauth_clients")).toBe(0);
    expect(registered(s)).toMatch(/^ltcc_/);
    expect(count("oauth_clients")).toBe(1);
  });

  it("unknown client / unregistered redirect are fatal; a foreign resource is a redirect error", () => {
    const s = svc();
    const clientId = registered(s);
    const base = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
      state: "st",
      resource: MCP_URL,
    };
    expect(s.checkAuthorizeRequest({ ...base, client_id: "ltcc_nope" })).toEqual({ kind: "fatal", error: "invalid_client" });
    expect(s.checkAuthorizeRequest({ ...base, redirect_uri: "https://chatgpt.com/connector/oauth/other" })).toEqual({
      kind: "fatal",
      error: "invalid_redirect_uri",
    });
    expect(s.checkAuthorizeRequest({ ...base, resource: "https://x.example/mcp" })).toMatchObject({
      kind: "redirect_error",
      error: "invalid_target",
    });
    expect(s.checkAuthorizeRequest(base)).toMatchObject({ kind: "ok" });
  });
});

describe("signIn (default lookups: platform tenants, shop-file users, real verifyCredentials)", () => {
  it("an admin of a web shop signs in, with no sessions row in either file", () => {
    const r = svc().signIn({ shop: "Cedar-Mobile.liratek.shop", username: "owner", password: PASSWORD });
    expect(r).toEqual({
      ok: true,
      shop: { id: 5, slug: "cedar-mobile", name: "Cedar Mobile", status: "active" },
      user: { id: 11, username: "owner" },
    });
    const sessions = (db: Database.Database) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number }).n;
    expect(sessions(shopDb) + sessions(platformDb)).toBe(0);
  });

  it("staff → not_admin; unknown slug and wrong password → the same bad_credentials", () => {
    const s = svc();
    expect(s.signIn({ shop: "cedar-mobile", username: "cashier", password: PASSWORD })).toEqual({ ok: false, reason: "not_admin" });
    expect(s.signIn({ shop: "nope-shop", username: "owner", password: PASSWORD })).toEqual({ ok: false, reason: "bad_credentials" });
    expect(s.signIn({ shop: "cedar-mobile", username: "owner", password: "bad" })).toEqual({ ok: false, reason: "bad_credentials" });
  });

  it("R8: suspended, no own DB file, or a reserved slug → not_web_shop", () => {
    const s = svc();
    expect(s.signIn({ shop: "sleepy-shop", username: "owner", password: PASSWORD })).toEqual({ ok: false, reason: "not_web_shop" });
    setTenantDatabaseIdLister(() => [6]);
    expect(s.signIn({ shop: "cedar-mobile", username: "owner", password: PASSWORD })).toEqual({ ok: false, reason: "not_web_shop" });
    setTenantDatabaseIdLister(() => [5]);
    expect(s.signIn({ shop: "cedar-mobile", username: "owner", password: PASSWORD }).ok).toBe(true);
    platformDb.exec(`INSERT INTO tenants (id, name, slug, status) VALUES (9, 'Platform', 'www', 'active')`);
    expect(s.webShopRefusal({ id: 9, slug: "www", name: "Platform", status: "active" })).toBe("not_web");
  });
});

describe("code exchange (real transaction and guards)", () => {
  it("creates the connection with a username snapshot and the consent locale, and one access token", () => {
    const { tokens } = connected(svc());
    expect(tokens.access_token).toMatch(/^ltc_/);
    expect(tokens.refresh_token).toMatch(/^ltr_/);
    expect(conn(1)).toMatchObject({ target_tenant_id: 5, user_id: 11, user_display_name: "owner", consent_locale: "ar", status: "active" });
    expect(count("chatgpt_access_tokens")).toBe(1);
    const code = platformDb.prepare(`SELECT used_at, connection_id FROM oauth_auth_codes`).get() as Record<string, unknown>;
    expect(code.connection_id).toBe(1);
    expect(code.used_at).not.toBeNull();
    expect(svc().verifyAccessToken(tokens.access_token)).toMatchObject({ ok: true, tenantId: 5, userId: 11, locale: "ar" });
  });

  it("a second use of the code is refused and ends the connection, deleting its tokens", () => {
    const s = svc();
    const { clientId, code, verifier } = connected(s);
    const again = s.exchangeCode({ code, clientId, redirectUri: REDIRECT, codeVerifier: verifier, resource: MCP_URL });
    expect(again).toMatchObject({ ok: false, error: "invalid_grant" });
    expect(conn(1)).toMatchObject({ status: "ended", ended_reason: "code_reused" });
    expect(count("chatgpt_access_tokens")).toBe(0);
  });

  it("a wrong verifier does not burn the code; an expired code is refused", () => {
    const s = svc();
    const clientId = registered(s);
    const { verifier, challenge } = pkce();
    const code = s.createCode({ request: request(clientId, challenge), tenantId: 5, userId: 11, locale: "en" });
    expect(s.exchangeCode({ code, clientId, redirectUri: REDIRECT, codeVerifier: pkce().verifier, resource: MCP_URL })).toMatchObject({
      ok: false,
      error: "invalid_grant",
    });
    expect(count("chatgpt_connections")).toBe(0);
    clock = new Date(clock.getTime() + 61_000);
    expect(s.exchangeCode({ code, clientId, redirectUri: REDIRECT, codeVerifier: verifier, resource: MCP_URL })).toMatchObject({
      ok: false,
      error: "invalid_grant",
    });
    expect(count("chatgpt_connections")).toBe(0);
  });
});

describe("refresh and revoke", () => {
  it("rotates; the previous token is refused, and reusing it ends the connection", () => {
    const s = svc();
    const { clientId, tokens } = connected(s);
    const second = s.refresh({ refreshToken: tokens.refresh_token, clientId });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(count("chatgpt_access_tokens")).toBe(2);
    const reuse = s.refresh({ refreshToken: tokens.refresh_token, clientId });
    expect(reuse).toMatchObject({ ok: false, error: "invalid_grant" });
    expect(conn(1)).toMatchObject({ status: "ended", ended_reason: "code_reused", refresh_token_hash: null });
    expect(count("chatgpt_access_tokens")).toBe(0);
    expect(s.refresh({ refreshToken: second.tokens.refresh_token, clientId }).ok).toBe(false);
  });

  it("revoke with the refresh token disconnects (chatgpt_revoked) and kills access", () => {
    const s = svc();
    const { tokens } = connected(s);
    s.revokeByToken(tokens.refresh_token);
    expect(conn(1)).toMatchObject({ status: "disconnected", ended_reason: "chatgpt_revoked" });
    expect(s.verifyAccessToken(tokens.access_token).ok).toBe(false);
    expect(() => s.revokeByToken("garbage")).not.toThrow();
  });
});

describe("R8 is wired into verifyAccessToken's default shop check", () => {
  it("a shop whose own DB file is gone ends the connection as shop_inactive", () => {
    const s = svc();
    const { tokens } = connected(s);
    setTenantDatabaseIdLister(() => []);
    expect(s.verifyAccessToken(tokens.access_token)).toMatchObject({ ok: false, reason: "shop_inactive" });
    expect(conn(1)).toMatchObject({ status: "ended", ended_reason: "shop_inactive" });
  });
});
