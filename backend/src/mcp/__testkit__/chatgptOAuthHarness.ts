/**
 * LIRA-415 — test harness for the ChatGPT OAuth routes (T022–T024).
 *
 * Backend jest maps better-sqlite3 to a mock, so the five platform tables
 * are held in memory here. Every state change copies the REAL repository's
 * WHERE guard (`used_at IS NULL`, `status = 'active' AND refresh_token_hash
 * = ?`, …): a loose fake would let "reuse ends the connection" pass
 * vacuously. The real SQL is proven in core's
 * `ChatGptConnectionService.oauth.test.ts`.
 *
 * Not a test file (no `.test.ts`), and excluded from the build.
 */
import { createHash, randomBytes } from "node:crypto";
import express, { type Express } from "express";
import {
  ChatGptConnectionService,
  type ChatGptAccessTokenRow,
  type ChatGptCallRow,
  type ChatGptConnectionRepository,
  type ChatGptConnectionRow,
  type ChatGptConnectionStatus,
  type ChatGptCredentialCheck,
  type ChatGptEndedReason,
  type ChatGptShopFacts,
  type InsertChatGptAccessTokenInput,
  type InsertChatGptCallInput,
  type InsertChatGptConnectionInput,
  type InsertOAuthClientInput,
  type InsertOAuthCodeInput,
  type OAuthAuthCodeRow,
  type OAuthClientRow,
} from "@liratek/core";
import { chatgptRouter } from "../router.js";

export class FakeChatGptRepo {
  clients: OAuthClientRow[] = [];
  codes: OAuthAuthCodeRow[] = [];
  connections: ChatGptConnectionRow[] = [];
  tokens: ChatGptAccessTokenRow[] = [];
  calls: InsertChatGptCallInput[] = [];
  private seq = 0;
  private id(): number {
    this.seq += 1;
    return this.seq;
  }

  insertClient(d: InsertOAuthClientInput): OAuthClientRow {
    const row: OAuthClientRow = {
      id: this.id(),
      client_id: d.clientId,
      client_name: d.clientName,
      redirect_uris_json: JSON.stringify(d.redirectUris),
      last_used_at: null,
      created_at: d.now,
      updated_at: d.now,
    };
    this.clients.push(row);
    return { ...row };
  }
  findClient(clientId: string): OAuthClientRow | null {
    const r = this.clients.find((c) => c.client_id === clientId);
    return r ? { ...r } : null;
  }
  touchClient(): boolean {
    return true;
  }

  insertCode(d: InsertOAuthCodeInput): OAuthAuthCodeRow {
    const row: OAuthAuthCodeRow = {
      id: this.id(),
      code_hash: d.codeHash,
      client_id: d.clientId,
      target_tenant_id: d.targetTenantId,
      user_id: d.userId,
      redirect_uri: d.redirectUri,
      code_challenge: d.codeChallenge,
      resource: d.resource,
      consent_locale: d.consentLocale,
      expires_at: d.expiresAt,
      used_at: null,
      connection_id: null,
      created_at: d.now,
      updated_at: d.now,
    };
    this.codes.push(row);
    return { ...row };
  }
  findCodeByHash(hash: string): OAuthAuthCodeRow | null {
    const r = this.codes.find((c) => c.code_hash === hash);
    return r ? { ...r } : null;
  }
  markCodeUsed(id: number, connectionId: number | null, now: string): boolean {
    const r = this.codes.find((c) => c.id === id && c.used_at === null);
    if (!r) return false;
    r.used_at = now;
    r.connection_id = connectionId;
    return true;
  }
  claimCodeAndCreateConnection(
    codeId: number,
    conn: InsertChatGptConnectionInput,
    access: Omit<InsertChatGptAccessTokenInput, "connectionId">,
  ): ChatGptConnectionRow | null {
    if (!this.markCodeUsed(codeId, null, conn.now)) return null;
    const created = this.insertConnection(conn);
    const code = this.codes.find((c) => c.id === codeId)!;
    code.connection_id = created.id;
    this.insertAccessToken({ ...access, connectionId: created.id });
    return created;
  }

  insertConnection(d: InsertChatGptConnectionInput): ChatGptConnectionRow {
    const row: ChatGptConnectionRow = {
      id: this.id(),
      target_tenant_id: d.targetTenantId,
      user_id: d.userId,
      user_display_name: d.userDisplayName,
      client_id: d.clientId,
      status: "active",
      ended_reason: null,
      ended_at: null,
      ended_by_user_id: null,
      consent_locale: d.consentLocale,
      consented_at: d.now,
      last_used_at: null,
      refresh_token_hash: d.refreshTokenHash,
      refresh_previous_hash: null,
      created_at: d.now,
      updated_at: d.now,
    };
    this.connections.push(row);
    return { ...row };
  }
  findConnection(id: number): ChatGptConnectionRow | null {
    const r = this.connections.find((c) => c.id === id);
    return r ? { ...r } : null;
  }
  findConnectionByRefreshHash(hash: string): ChatGptConnectionRow | null {
    const r = this.connections.find((c) => c.refresh_token_hash === hash);
    return r ? { ...r } : null;
  }
  findConnectionByPreviousRefreshHash(hash: string): ChatGptConnectionRow | null {
    const r = [...this.connections].reverse().find((c) => c.refresh_previous_hash === hash);
    return r ? { ...r } : null;
  }
  rotateRefreshAndIssue(
    id: number,
    expectedCurrentHash: string,
    newHash: string,
    access: Omit<InsertChatGptAccessTokenInput, "connectionId">,
  ): boolean {
    const r = this.connections.find(
      (c) => c.id === id && c.status === "active" && c.refresh_token_hash === expectedCurrentHash,
    );
    if (!r) return false;
    r.refresh_previous_hash = r.refresh_token_hash;
    r.refresh_token_hash = newHash;
    this.insertAccessToken({ ...access, connectionId: id });
    return true;
  }
  endConnection(
    id: number,
    status: Exclude<ChatGptConnectionStatus, "active">,
    reason: ChatGptEndedReason,
    byUserId: number | null,
    now: string,
  ): boolean {
    const r = this.connections.find((c) => c.id === id && c.status === "active");
    this.tokens = this.tokens.filter((t) => t.connection_id !== id);
    if (!r) return false;
    r.status = status;
    r.ended_reason = reason;
    r.ended_at = now;
    r.ended_by_user_id = byUserId;
    r.refresh_token_hash = null;
    return true;
  }
  touchLastUsed(id: number, now: string): boolean {
    const r = this.connections.find((c) => c.id === id);
    if (r) r.last_used_at = now;
    return !!r;
  }
  // US6 (T040/T045): same guards as the real SQL.
  listForTenant(tenantId: number): ChatGptConnectionRow[] {
    return this.connections
      .filter((c) => c.target_tenant_id === tenantId)
      .sort((a, b) => b.id - a.id)
      .map((c) => ({ ...c }));
  }
  endActiveForTenant(
    tenantId: number,
    userId: number | null,
    reason: ChatGptEndedReason,
    now: string,
  ): number {
    const ids = this.connections
      .filter(
        (c) =>
          c.target_tenant_id === tenantId &&
          c.status === "active" &&
          (userId === null || c.user_id === userId),
      )
      .map((c) => c.id);
    let n = 0;
    for (const id of ids) if (this.endConnection(id, "ended", reason, null, now)) n += 1;
    return n;
  }

  insertAccessToken(d: InsertChatGptAccessTokenInput): ChatGptAccessTokenRow {
    const row: ChatGptAccessTokenRow = {
      id: this.id(),
      connection_id: d.connectionId,
      token_hash: d.tokenHash,
      expires_at: d.expiresAt,
      created_at: d.now,
      updated_at: d.now,
    };
    this.tokens.push(row);
    return { ...row };
  }
  findAccessTokenByHash(hash: string): ChatGptAccessTokenRow | null {
    const r = this.tokens.find((t) => t.token_hash === hash);
    return r ? { ...r } : null;
  }

  insertCall(d: InsertChatGptCallInput): number {
    this.calls.push(d);
    return this.calls.length;
  }

  /** Mirrors the real SQL: this shop only, newest first (time, then id), LIMIT. */
  listCallsForTenant(tenantId: number, limit: number): ChatGptCallRow[] {
    return this.calls
      .map((d, i) => ({
        id: i + 1,
        connection_id: d.connectionId,
        target_tenant_id: d.targetTenantId,
        tool: d.tool,
        subject: d.subject,
        outcome: d.outcome,
        reason: d.reason,
        duration_ms: d.durationMs,
        created_at: d.now,
        updated_at: d.now,
      }))
      .filter((r) => r.target_tenant_id === tenantId)
      .sort((a, b) =>
        a.created_at === b.created_at
          ? b.id - a.id
          : a.created_at < b.created_at
            ? 1
            : -1,
      )
      .slice(0, limit);
  }
}

export interface HarnessShop extends ChatGptShopFacts {
  ownDb: boolean;
}

export interface HarnessUser {
  tenantId: number;
  id: number;
  username: string;
  password: string;
  role: string;
  isActive: boolean;
}

export const MCP_URL = "https://api.liratek.shop/mcp";
export const ISSUER = "https://api.liratek.shop";
export const REDIRECT = "https://chatgpt.com/connector/oauth/abc123";
export const ADMIN_PASSWORD = "Str0ng-Password!5";

export interface Harness {
  repo: FakeChatGptRepo;
  svc: ChatGptConnectionService;
  shops: HarnessShop[];
  users: HarnessUser[];
  credentialChecks: number;
  advance(ms: number): void;
  now(): Date;
  app(): Express;
}

export function createHarness(opts: { realCredentialPath?: boolean } = {}): Harness {
  const repo = new FakeChatGptRepo();
  let clock = new Date("2026-12-08T10:00:00.000Z");
  const shops: HarnessShop[] = [
    { id: 5, slug: "cedar-mobile", name: "Cedar <Mobile> & Co", status: "active", ownDb: true },
    { id: 6, slug: "sleepy-shop", name: "Sleepy", status: "suspended", ownDb: true },
    { id: 7, slug: "old-shop", name: "Old", status: "archived", ownDb: true },
    { id: 8, slug: "desk-only", name: "Desk Only", status: "active", ownDb: false },
    { id: 9, slug: "www", name: "Platform", status: "active", ownDb: true },
  ];
  const users: HarnessUser[] = [
    { tenantId: 5, id: 11, username: "owner", password: ADMIN_PASSWORD, role: "admin", isActive: true },
    { tenantId: 5, id: 12, username: "cashier", password: ADMIN_PASSWORD, role: "staff", isActive: true },
    { tenantId: 6, id: 21, username: "owner", password: ADMIN_PASSWORD, role: "admin", isActive: true },
    { tenantId: 7, id: 31, username: "owner", password: ADMIN_PASSWORD, role: "admin", isActive: true },
    { tenantId: 8, id: 41, username: "owner", password: ADMIN_PASSWORD, role: "admin", isActive: true },
    { tenantId: 9, id: 51, username: "owner", password: ADMIN_PASSWORD, role: "admin", isActive: true },
  ];
  const h: Harness = {
    repo,
    shops,
    users,
    credentialChecks: 0,
    advance: (ms) => {
      clock = new Date(clock.getTime() + ms);
    },
    now: () => clock,
    svc: null as unknown as ChatGptConnectionService,
    app: () => {
      const a = express();
      a.set("trust proxy", true);
      a.use(express.json());
      a.use(express.urlencoded({ extended: true }));
      a.use(chatgptRouter);
      return a;
    },
  };
  const credentials = (
    tenantId: number,
    username: string,
    password: string,
  ): ChatGptCredentialCheck => {
    h.credentialChecks += 1;
    const u = users.find(
      (x) => x.tenantId === tenantId && x.username === username && x.isActive,
    );
    if (!u || u.password !== password) return { ok: false };
    return { ok: true, user: { id: u.id, username: u.username, role: u.role } };
  };
  h.svc = new ChatGptConnectionService({
    repo: repo as unknown as ChatGptConnectionRepository,
    now: () => clock,
    shopBySlug: (slug) => {
      const s = shops.find((x) => x.slug === slug);
      return s ? { id: s.id, slug: s.slug, name: s.name, status: s.status } : null;
    },
    shopById: (id) => {
      const s = shops.find((x) => x.id === id);
      return s ? { id: s.id, slug: s.slug, name: s.name, status: s.status } : null;
    },
    hasOwnDatabase: (id) => shops.find((x) => x.id === id)?.ownDb === true,
    userFacts: (tenantId, userId) => {
      const u = users.find((x) => x.tenantId === tenantId && x.id === userId);
      return u ? { role: u.role, isActive: u.isActive, displayName: u.username } : null;
    },
    ...(opts.realCredentialPath ? {} : { checkCredentials: credentials }),
  });
  return h;
}

// ── PKCE + HTML helpers ─────────────────────────────────────────────────

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** The value of the hidden CSRF field on a rendered page. */
export function csrfOf(html: string): string {
  const m = /name="csrf" value="([^"]+)"/.exec(html);
  if (!m) throw new Error("no csrf field on the page");
  return m[1]!;
}

/** `name=value` of the cookies a response set (for the next request). */
export function cookiesOf(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return list.map((c) => c.split(";")[0]).join("; ");
}

export function authorizeQuery(
  clientId: string,
  challenge: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-123",
    resource: MCP_URL,
    scope: "shop.read",
    ...extra,
  };
}
