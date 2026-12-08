/**
 * LIRA-415 — LiraTek in ChatGPT: the connection lifecycle (spec 415,
 * research R2/R3, contracts/mcp-tools.md, data-model.md).
 *
 * This service holds every policy decision about a ChatGPT connection:
 * whether an access token still opens the shop (re-checking the connecting
 * user, the shop and the 90-day idle rule on EVERY call), how a call is
 * recorded, the retention sweep, and the OAuth grant flow (T027): client
 * registration, the sign-in decision (research R4/R8), code issue and
 * exchange, refresh rotation with reuse detection, and revocation.
 *
 * No SQL here (rule 13): data goes through `ChatGptConnectionRepository`
 * (platform-only) and the injected user / shop lookups.
 *
 * Instants are UTC ISO strings from the injected clock; expiry and idleness
 * are compared as instants, never as calendar days, so the answer is the
 * same on the desktop host and on Fly (rule 27).
 */
import { runWithTenant, runWithoutTenant } from "../db/tenantContext.js";
import { tenantHasOwnDatabase } from "../db/tenantDatabaseIds.js";
import { getChatGptAppConfig } from "../config/env.js";
import {
  getChatGptConnectionRepository,
  type ChatGptCallOutcome,
  type ChatGptCallRow,
  type ChatGptConnectionRepository,
  type ChatGptConnectionRow,
  type ChatGptEndedReason,
  type ChatGptLocale,
  type OAuthClientRow,
} from "../repositories/ChatGptConnectionRepository.js";
import { getUserRepository } from "../repositories/UserRepository.js";
import { getTenantRepository } from "../repositories/TenantRepository.js";
import { RESERVED_TENANT_SLUGS, TENANT_SLUG_REGEX } from "../utils/tenantSlug.js";
import { getAuthService } from "./AuthService.js";
import {
  hashToken,
  isAccessTokenFormat,
  isRefreshTokenFormat,
  isS256Challenge,
  newAccessToken,
  newAuthCode,
  newClientId,
  newRefreshToken,
  verifyPkceS256,
} from "./chatgptTokenFormat.js";
import { chatgptLogger } from "../utils/logger.js";
import {
  CHATGPT_CALLS_MAX,
  CHATGPT_ENDED_LIST_DAYS,
  type ChatGptCallSummary,
  type ChatGptCallsList,
  type ChatGptConnectionSummary,
  type ChatGptConnectionsList,
} from "../validators/chatgptConnections.js";

/** `disconnectByShop`'s answer: the LiraTek envelope. */
export type ChatGptDisconnectResult =
  | { success: true }
  | { success: false; code: "NOT_FOUND"; error: string };

export const CHATGPT_IDLE_DAYS = 90;
export const CHATGPT_CALL_RETENTION_DAYS = 90;
/** Spent codes are kept this long past their expiry, then pruned. */
export const CHATGPT_CODE_RETENTION_DAYS = 1;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Access tokens live one hour (research R2). */
export const CHATGPT_ACCESS_TOKEN_TTL_SECONDS = 3600;
/** Authorization codes live 60 seconds and are single-use. */
export const CHATGPT_AUTH_CODE_TTL_SECONDS = 60;
/** The one scope this app has. */
export const CHATGPT_SCOPE = "shop.read";
/** The only redirect URIs a ChatGPT client may register (contracts/oauth.md). */
export const CHATGPT_REDIRECT_URI_PREFIX = "https://chatgpt.com/connector/oauth/";
export const CHATGPT_STABLE_REDIRECT_URI =
  "https://chatgpt.com/connector_platform_oauth_redirect";
/** The suffix the sign-in page shows after the shop address. */
export const CHATGPT_SHOP_ADDRESS_SUFFIX = ".liratek.shop";

/**
 * THE redirect-URI rule (rule 14): starts with the connector prefix (and has
 * something after it), or equals the stable redirect, exactly. No fragment,
 * no whitespace, and it must parse to https://chatgpt.com.
 */
export function isAllowedChatGptRedirectUri(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 512) return false;
  if (/[\s#\\]/.test(uri)) return false;
  const prefixed =
    uri.startsWith(CHATGPT_REDIRECT_URI_PREFIX) &&
    uri.length > CHATGPT_REDIRECT_URI_PREFIX.length;
  if (!prefixed && uri !== CHATGPT_STABLE_REDIRECT_URI) return false;
  try {
    const u = new URL(uri);
    return u.protocol === "https:" && u.host === "chatgpt.com" && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * The shop address typed on the sign-in page → a slug: trimmed, lower-case,
 * with an optional `.liratek.shop` suffix removed. Null when it cannot be a
 * slug at all (the caller treats that like an unknown shop).
 */
export function normalizeChatGptShopAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let slug = raw.trim().toLowerCase();
  if (slug.endsWith(CHATGPT_SHOP_ADDRESS_SUFFIX)) {
    slug = slug.slice(0, -CHATGPT_SHOP_ADDRESS_SUFFIX.length);
  }
  return TENANT_SLUG_REGEX.test(slug) ? slug : null;
}

/**
 * Why a request or tool call was refused or failed — the values written to
 * `chatgpt_calls.reason` (contracts/mcp-tools.md).
 */
export type ChatGptCallReason =
  | "invalid_token"
  | "shop_inactive"
  | "not_admin"
  | "idle_expired"
  | "rate_limited"
  | "bad_input"
  | "failed_internal";

export type ChatGptVerifyRefusal = Extract<
  ChatGptCallReason,
  "invalid_token" | "shop_inactive" | "not_admin" | "idle_expired"
>;

/** What the service needs to know about the connecting user, in their shop. */
export interface ChatGptUserFacts {
  role: string;
  isActive: boolean;
  /** The username, snapshotted on the connection "as at connecting". */
  displayName?: string;
}

/** What the sign-in decision needs to know about a shop (platform row). */
export interface ChatGptShopFacts {
  id: number;
  slug: string;
  name: string;
  status: string;
}

/** The credential check's answer — who the user is, never a session. */
export type ChatGptCredentialCheck =
  | { ok: true; user: { id: number; username: string; role: string } }
  | { ok: false };

/** Why research R8 refuses a shop. */
export type ChatGptShopRefusal = "unknown" | "not_web";

export type ChatGptSignInRefusal = "bad_credentials" | "not_web_shop" | "not_admin";

export type ChatGptSignInResult =
  | {
      ok: true;
      shop: ChatGptShopFacts;
      user: { id: number; username: string };
    }
  | { ok: false; reason: ChatGptSignInRefusal };

export interface ChatGptRegisterInput {
  client_name?: unknown;
  redirect_uris?: unknown;
}

export interface ChatGptRegisteredClient {
  client_id: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: "none";
  grant_types: string[];
  response_types: string[];
}

export type ChatGptRegisterResult =
  | { ok: true; client: ChatGptRegisteredClient }
  | { ok: false; error: "invalid_redirect_uri" | "invalid_client_metadata" };

/** The query of `GET /oauth/authorize`, as received. */
export interface ChatGptAuthorizeParams {
  response_type?: unknown;
  client_id?: unknown;
  redirect_uri?: unknown;
  code_challenge?: unknown;
  code_challenge_method?: unknown;
  state?: unknown;
  resource?: unknown;
  scope?: unknown;
}

/** A checked authorization request, held in the signed cookie. */
export interface ChatGptAuthorizeRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  resource: string;
}

export type ChatGptAuthorizeCheck =
  /** Unknown client or unregistered redirect: an error PAGE, never a redirect. */
  | { kind: "fatal"; error: "invalid_client" | "invalid_redirect_uri" }
  /** Client and redirect are good: the error goes back to ChatGPT. */
  | {
      kind: "redirect_error";
      redirectUri: string;
      state: string | null;
      error: "invalid_request" | "unsupported_response_type" | "invalid_target" | "invalid_scope";
      description: string;
    }
  | { kind: "ok"; request: ChatGptAuthorizeRequest };

export interface ChatGptTokenSet {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export type ChatGptTokenError =
  | "invalid_request"
  | "invalid_grant"
  | "invalid_client"
  | "invalid_target";

export type ChatGptTokenResult =
  | { ok: true; tokens: ChatGptTokenSet }
  | { ok: false; error: ChatGptTokenError; description: string };

export interface ChatGptCodeExchangeInput {
  code: unknown;
  clientId: unknown;
  redirectUri: unknown;
  codeVerifier: unknown;
  resource: unknown;
}

export interface ChatGptRefreshInput {
  refreshToken: unknown;
  clientId: unknown;
  /** Optional on refresh; when sent it must equal the MCP URL. */
  resource?: unknown;
}

export interface ChatGptConnectionServiceDeps {
  repo?: ChatGptConnectionRepository;
  /** The user in that shop's own database, or null when gone. */
  userFacts?: (tenantId: number, userId: number) => ChatGptUserFacts | null;
  /**
   * The shop's status as `verifyAccessToken` sees it: "active" only when the
   * shop passes research R8 (active, not a platform slug, has its own DB
   * file). Defaults to exactly that check (`webShopRefusal`).
   */
  shopStatus?: (tenantId: number) => string | null;
  /** The platform `tenants` row for a slug / an id. */
  shopBySlug?: (slug: string) => ChatGptShopFacts | null;
  shopById?: (tenantId: number) => ChatGptShopFacts | null;
  /** Whether the shop has its own database file (research R8). */
  hasOwnDatabase?: (tenantId: number) => boolean;
  /** Username + password in that shop's realm; never creates a session. */
  checkCredentials?: (
    tenantId: number,
    username: string,
    password: string,
  ) => ChatGptCredentialCheck;
  now?: () => Date;
}

export type ChatGptVerifyResult =
  | {
      ok: true;
      connectionId: number;
      tenantId: number;
      userId: number;
      locale: ChatGptLocale;
    }
  | {
      ok: false;
      reason: ChatGptVerifyRefusal;
      /** The connection the attempt is recorded against; null when none matched. */
      connectionId: number | null;
      tenantId: number | null;
    };

export interface RecordChatGptCallInput {
  connectionId: number | null;
  tenantId: number | null;
  /** The tool name, or `-` for a request refused before any tool. */
  tool: string;
  /** The day or client id asked about. Never a name, never prompt text. */
  subject: string | null;
  outcome: ChatGptCallOutcome;
  reason: ChatGptCallReason | null;
  durationMs: number;
}

export interface ChatGptPruneResult {
  expiredTokens: number;
  oldCalls: number;
  oldCodes: number;
  idleConnections: number;
}

function defaultUserFacts(
  tenantId: number,
  userId: number,
): ChatGptUserFacts | null {
  const u = runWithTenant(tenantId, () =>
    getUserRepository().findByIdInShopAnyStatus(userId),
  );
  return u
    ? { role: u.role, isActive: u.is_active === 1, displayName: u.username }
    : null;
}

function toShopFacts(
  t: { id: number; slug: string; name: string; status: string } | null,
): ChatGptShopFacts | null {
  return t ? { id: t.id, slug: t.slug, name: t.name, status: t.status } : null;
}

/** Platform scope: the shop file's `tenants` row is only a mirror. */
function defaultShopBySlug(slug: string): ChatGptShopFacts | null {
  return toShopFacts(runWithoutTenant(() => getTenantRepository().getBySlug(slug)));
}

function defaultShopById(tenantId: number): ChatGptShopFacts | null {
  return toShopFacts(runWithoutTenant(() => getTenantRepository().getById(tenantId)));
}

/**
 * Research R8 "has its own DB file". With no lister installed (shared-mode
 * web, tests) every shop lives in the one web database, so there is nothing
 * to refuse on. The listing is cached for 60 s, and a miss re-reads once
 * (`tenantHasOwnDatabase`).
 */
function defaultHasOwnDatabase(tenantId: number): boolean {
  return tenantHasOwnDatabase(tenantId);
}

/** `AuthService.verifyCredentials` in the shop's own scope (per-tenant file). */
function defaultCheckCredentials(
  tenantId: number,
  username: string,
  password: string,
): ChatGptCredentialCheck {
  const r = runWithTenant(tenantId, () =>
    getAuthService().verifyCredentials(tenantId, username, password),
  );
  return r.ok
    ? { ok: true, user: { id: r.user.id, username: r.user.username, role: r.user.role } }
    : { ok: false };
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : null;

function parseRedirectUris(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Only these are kept; anything else is cut so a subject can never carry text. */
const SUBJECT_RE = /^(?:\d{4}-\d{2}-\d{2}|client:\d{1,12})$/;

export class ChatGptConnectionService {
  private readonly repo: ChatGptConnectionRepository;
  private readonly userFacts: (
    tenantId: number,
    userId: number,
  ) => ChatGptUserFacts | null;
  private readonly shopStatus: (tenantId: number) => string | null;
  private readonly shopBySlug: (slug: string) => ChatGptShopFacts | null;
  private readonly shopById: (tenantId: number) => ChatGptShopFacts | null;
  private readonly hasOwnDatabase: (tenantId: number) => boolean;
  private readonly checkCredentials: (
    tenantId: number,
    username: string,
    password: string,
  ) => ChatGptCredentialCheck;
  private readonly now: () => Date;

  constructor(deps: ChatGptConnectionServiceDeps = {}) {
    this.repo = deps.repo ?? getChatGptConnectionRepository();
    this.userFacts = deps.userFacts ?? defaultUserFacts;
    this.shopBySlug = deps.shopBySlug ?? defaultShopBySlug;
    this.shopById = deps.shopById ?? defaultShopById;
    this.hasOwnDatabase = deps.hasOwnDatabase ?? defaultHasOwnDatabase;
    this.checkCredentials = deps.checkCredentials ?? defaultCheckCredentials;
    this.shopStatus = deps.shopStatus ?? ((t) => this.webShopStatus(t));
    this.now = deps.now ?? (() => new Date());
  }

  // ---------------------------------------------------------------------------
  // Research R8: which shops may connect
  // ---------------------------------------------------------------------------

  /**
   * THE web-shop rule (research R8, rule 14), used by sign-in, the code
   * exchange, refresh and every `/mcp` request: refused when the shop does
   * not exist, is not `active` (suspended / archived), is a platform shop
   * (a reserved slug such as `www` or `admin`), or has no database file of
   * its own (a desktop-only shop).
   */
  webShopRefusal(shop: ChatGptShopFacts | null): ChatGptShopRefusal | null {
    if (!shop) return "unknown";
    if (shop.status !== "active") return "not_web";
    if (RESERVED_TENANT_SLUGS.has(shop.slug)) return "not_web";
    if (!this.hasOwnDatabase(shop.id)) return "not_web";
    return null;
  }

  /** The default `shopStatus`: "active" only for a shop R8 accepts. */
  private webShopStatus(tenantId: number): string | null {
    const shop = this.shopById(tenantId);
    if (!shop) return null;
    return this.webShopRefusal(shop) === null ? "active" : "not_web";
  }

  // ---------------------------------------------------------------------------
  // OAuth: registration and the authorization request
  // ---------------------------------------------------------------------------

  /**
   * RFC 7591 dynamic client registration, locked down to ChatGPT's redirect
   * URIs. Public client: no secret, PKCE protects the exchange.
   */
  registerClient(input: ChatGptRegisterInput): ChatGptRegisterResult {
    const uris = input.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) {
      return { ok: false, error: "invalid_redirect_uri" };
    }
    if (!uris.every((u) => isAllowedChatGptRedirectUri(u))) {
      return { ok: false, error: "invalid_redirect_uri" };
    }
    const redirectUris = [...new Set(uris as string[])];
    const rawName = input.client_name;
    if (rawName !== undefined && typeof rawName !== "string") {
      return { ok: false, error: "invalid_client_metadata" };
    }
    const clientName = (typeof rawName === "string" ? rawName.trim() : "").slice(0, 100) || "ChatGPT";
    const now = this.now();
    const row = this.repo.insertClient({
      clientId: newClientId(),
      clientName,
      redirectUris,
      now: now.toISOString(),
    });
    chatgptLogger.info({ clientId: row.client_id }, "ChatGPT OAuth client registered");
    return {
      ok: true,
      client: {
        client_id: row.client_id,
        client_id_issued_at: Math.floor(now.getTime() / 1000),
        client_name: row.client_name,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    };
  }

  /**
   * Check `GET /oauth/authorize`. The client and the redirect URI (an EXACT
   * match with a registered one) are checked first: until both are proven,
   * nothing may redirect anywhere (open redirect). After that, a bad
   * parameter goes back to ChatGPT as an error redirect.
   */
  checkAuthorizeRequest(p: ChatGptAuthorizeParams): ChatGptAuthorizeCheck {
    const clientId = str(p.client_id);
    const client: OAuthClientRow | null = clientId ? this.repo.findClient(clientId) : null;
    if (!client) return { kind: "fatal", error: "invalid_client" };
    const redirectUri = str(p.redirect_uri);
    if (!redirectUri || !parseRedirectUris(client.redirect_uris_json).includes(redirectUri)) {
      return { kind: "fatal", error: "invalid_redirect_uri" };
    }
    const state = str(p.state);
    const fail = (
      error: Extract<ChatGptAuthorizeCheck, { kind: "redirect_error" }>["error"],
      description: string,
    ): ChatGptAuthorizeCheck => ({ kind: "redirect_error", redirectUri, state, error, description });
    if (p.response_type !== "code") {
      return fail("unsupported_response_type", "response_type must be code");
    }
    if (!state || state.length > 512) return fail("invalid_request", "state is required");
    if (p.code_challenge_method !== "S256") {
      return fail("invalid_request", "code_challenge_method must be S256");
    }
    const challenge = p.code_challenge;
    if (!isS256Challenge(challenge)) {
      return fail("invalid_request", "code_challenge must be an S256 challenge");
    }
    if (p.resource !== getChatGptAppConfig().mcpPublicUrl) {
      return fail("invalid_target", "resource must be the LiraTek MCP URL");
    }
    if (p.scope !== undefined && p.scope !== "") {
      const scopes = typeof p.scope === "string" ? p.scope.split(" ").filter(Boolean) : null;
      if (!scopes || scopes.some((s) => s !== CHATGPT_SCOPE)) {
        return fail("invalid_scope", "the only scope is shop.read");
      }
    }
    return {
      kind: "ok",
      request: {
        clientId: client.client_id,
        redirectUri,
        codeChallenge: challenge,
        state,
        resource: p.resource,
      },
    };
  }

  /**
   * The sign-in decision (contracts/oauth.md order): (1) the shop exists and
   * is a web shop (R8); (2) the credentials, through
   * `AuthService.verifyCredentials` — no session is created; (3) the role is
   * `admin`. An unknown shop and a wrong password give the SAME refusal.
   */
  signIn(input: { shop: unknown; username: unknown; password: unknown }): ChatGptSignInResult {
    const slug = normalizeChatGptShopAddress(input.shop);
    const username = typeof input.username === "string" ? input.username.trim() : "";
    const password = typeof input.password === "string" ? input.password : "";
    const shop = slug ? this.shopBySlug(slug) : null;
    const refusal = this.webShopRefusal(shop);
    if (refusal === "unknown" || !shop) return { ok: false, reason: "bad_credentials" };
    if (refusal === "not_web") return { ok: false, reason: "not_web_shop" };
    if (!username || !password) return { ok: false, reason: "bad_credentials" };
    const checked = this.checkCredentials(shop.id, username, password);
    if (!checked.ok) return { ok: false, reason: "bad_credentials" };
    if (checked.user.role !== "admin") return { ok: false, reason: "not_admin" };
    return { ok: true, shop, user: { id: checked.user.id, username: checked.user.username } };
  }

  /** Allow on the consent page: a single-use code, 60 s. Only its hash is stored. */
  createCode(input: {
    request: ChatGptAuthorizeRequest;
    tenantId: number;
    userId: number;
    locale: ChatGptLocale;
  }): string {
    const code = newAuthCode();
    const now = this.now();
    this.repo.insertCode({
      codeHash: hashToken(code),
      clientId: input.request.clientId,
      targetTenantId: input.tenantId,
      userId: input.userId,
      redirectUri: input.request.redirectUri,
      codeChallenge: input.request.codeChallenge,
      resource: input.request.resource,
      consentLocale: input.locale,
      expiresAt: new Date(now.getTime() + CHATGPT_AUTH_CODE_TTL_SECONDS * 1000).toISOString(),
      now: now.toISOString(),
    });
    this.repo.touchClient(input.request.clientId, now.toISOString());
    return code;
  }

  // ---------------------------------------------------------------------------
  // OAuth: the token endpoint and revocation
  // ---------------------------------------------------------------------------

  /**
   * `grant_type=authorization_code`. Everything that can be wrong with the
   * request (client, redirect, expiry, resource, PKCE) is checked BEFORE the
   * code is claimed, so a wrong verifier does not burn it. A second use of
   * a used code is refused and ENDS the connection it produced
   * (`code_reused`, RFC 6749 §4.1.2). The shop and the user are re-checked.
   */
  exchangeCode(input: ChatGptCodeExchangeInput): ChatGptTokenResult {
    const code = str(input.code);
    const clientId = str(input.clientId);
    const redirectUri = str(input.redirectUri);
    const verifier = str(input.codeVerifier);
    if (!code || !clientId || !redirectUri || !verifier) {
      return this.tokenError("invalid_request", "code, client_id, redirect_uri and code_verifier are required");
    }
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const row = this.repo.findCodeByHash(hashToken(code));
    if (!row) return this.tokenError("invalid_grant", "unknown code");
    if (row.used_at !== null) {
      if (row.connection_id !== null) {
        const conn = this.repo.findConnection(row.connection_id);
        if (conn) this.end(conn, "ended", "code_reused", nowIso);
      }
      return this.tokenError("invalid_grant", "code already used");
    }
    if (row.client_id !== clientId) return this.tokenError("invalid_grant", "code was issued to another client");
    if (row.redirect_uri !== redirectUri) return this.tokenError("invalid_grant", "redirect_uri does not match");
    if (Date.parse(row.expires_at) <= nowDate.getTime()) {
      return this.tokenError("invalid_grant", "code expired");
    }
    const mcpUrl = getChatGptAppConfig().mcpPublicUrl;
    if (input.resource !== mcpUrl || row.resource !== mcpUrl) {
      return this.tokenError("invalid_target", "resource must be the LiraTek MCP URL");
    }
    if (!verifyPkceS256(verifier, row.code_challenge)) {
      return this.tokenError("invalid_grant", "code_verifier does not match");
    }
    if (this.webShopRefusal(this.shopById(row.target_tenant_id)) !== null) {
      return this.tokenError("invalid_grant", "the shop cannot connect");
    }
    const user = this.userFacts(row.target_tenant_id, row.user_id);
    if (!user || !user.isActive || user.role !== "admin") {
      return this.tokenError("invalid_grant", "the user cannot connect");
    }
    const access = newAccessToken();
    const refresh = newRefreshToken();
    const created = this.repo.claimCodeAndCreateConnection(
      row.id,
      {
        targetTenantId: row.target_tenant_id,
        userId: row.user_id,
        // Rule 31: a snapshot "as at connecting", never updated afterwards.
        userDisplayName: (user.displayName ?? "").slice(0, 100) || `#${row.user_id}`,
        clientId,
        consentLocale: row.consent_locale,
        refreshTokenHash: hashToken(refresh),
        now: nowIso,
      },
      { tokenHash: hashToken(access), expiresAt: this.accessExpiry(nowDate), now: nowIso },
    );
    if (!created) {
      // Lost a race with another exchange of the same code: that is a reuse.
      const again = this.repo.findCodeByHash(row.code_hash);
      if (again?.connection_id != null) {
        const conn = this.repo.findConnection(again.connection_id);
        if (conn) this.end(conn, "ended", "code_reused", nowIso);
      }
      return this.tokenError("invalid_grant", "code already used");
    }
    chatgptLogger.info(
      { connectionId: created.id, tenantId: created.target_tenant_id },
      "ChatGPT connection created",
    );
    return { ok: true, tokens: this.tokenSet(access, refresh) };
  }

  /**
   * `grant_type=refresh_token`: rotates — the presented token stops working
   * and a new pair is issued. Presenting the PREVIOUS refresh token again is
   * a theft signal and ENDS the connection (`code_reused`). The idle rule,
   * the shop and the user are re-checked like every /mcp request.
   */
  refresh(input: ChatGptRefreshInput): ChatGptTokenResult {
    const clientId = str(input.clientId);
    if (!isRefreshTokenFormat(input.refreshToken) || !clientId) {
      return this.tokenError("invalid_grant", "unknown refresh token");
    }
    if (input.resource !== undefined && input.resource !== getChatGptAppConfig().mcpPublicUrl) {
      return this.tokenError("invalid_target", "resource must be the LiraTek MCP URL");
    }
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const hash = hashToken(input.refreshToken);
    const conn = this.repo.findConnectionByRefreshHash(hash);
    if (!conn) {
      const reused = this.repo.findConnectionByPreviousRefreshHash(hash);
      if (reused && reused.status === "active") {
        this.end(reused, "ended", "code_reused", nowIso);
      }
      return this.tokenError("invalid_grant", "unknown refresh token");
    }
    if (conn.client_id !== clientId) return this.tokenError("invalid_grant", "refresh token of another client");
    if (conn.status !== "active") return this.tokenError("invalid_grant", "connection ended");
    if (this.isIdle(conn, nowDate)) {
      this.end(conn, "expired", "idle_90_days", nowIso);
      return this.tokenError("invalid_grant", "connection expired");
    }
    if (this.shopStatus(conn.target_tenant_id) !== "active") {
      this.end(conn, "ended", "shop_inactive", nowIso);
      return this.tokenError("invalid_grant", "connection ended");
    }
    const user = this.userFacts(conn.target_tenant_id, conn.user_id);
    if (!user || !user.isActive || user.role !== "admin") {
      this.end(conn, "ended", "admin_removed", nowIso);
      return this.tokenError("invalid_grant", "connection ended");
    }
    const access = newAccessToken();
    const refresh = newRefreshToken();
    const rotated = this.repo.rotateRefreshAndIssue(conn.id, hash, hashToken(refresh), {
      tokenHash: hashToken(access),
      expiresAt: this.accessExpiry(nowDate),
      now: nowIso,
    });
    if (!rotated) return this.tokenError("invalid_grant", "unknown refresh token");
    return { ok: true, tokens: this.tokenSet(access, refresh) };
  }

  /**
   * RFC 7009: an access or refresh token (current or previous) disconnects
   * its connection (`chatgpt_revoked`). Unknown tokens are ignored; never
   * throws (the endpoint always answers 200).
   */
  revokeByToken(token: unknown): void {
    try {
      let connectionId: number | null = null;
      if (isAccessTokenFormat(token)) {
        connectionId = this.repo.findAccessTokenByHash(hashToken(token))?.connection_id ?? null;
      } else if (isRefreshTokenFormat(token)) {
        const hash = hashToken(token);
        connectionId =
          this.repo.findConnectionByRefreshHash(hash)?.id ??
          this.repo.findConnectionByPreviousRefreshHash(hash)?.id ??
          null;
      }
      if (connectionId === null) return;
      const conn = this.repo.findConnection(connectionId);
      if (!conn || conn.status !== "active") return;
      this.repo.endConnection(conn.id, "disconnected", "chatgpt_revoked", null, this.now().toISOString());
      chatgptLogger.info(
        { connectionId: conn.id, tenantId: conn.target_tenant_id },
        "ChatGPT connection revoked by ChatGPT",
      );
    } catch (error) {
      chatgptLogger.error({ error }, "chatgpt revoke failed");
    }
  }

  // ---------------------------------------------------------------------------
  // Request path
  // ---------------------------------------------------------------------------

  /**
   * Check a presented access token. Only `ltc_` tokens are looked up, so a
   * LiraTek session JWT or a refresh token is refused without a database
   * read. Re-checks, on every call: token expiry, connection status, the
   * 90-day idle rule, the shop's status and that the connecting user is
   * still an active admin. A failed shop / user / idle check ENDS the
   * connection (its access tokens are deleted in the same transaction).
   * Never throws.
   */
  verifyAccessToken(token: unknown): ChatGptVerifyResult {
    if (!isAccessTokenFormat(token)) return this.refuse("invalid_token");
    try {
      const nowDate = this.now();
      const nowIso = nowDate.toISOString();
      const row = this.repo.findAccessTokenByHash(hashToken(token));
      if (!row) return this.refuse("invalid_token");
      if (Date.parse(row.expires_at) <= nowDate.getTime()) {
        return this.refuse("invalid_token", row.connection_id);
      }
      const conn = this.repo.findConnection(row.connection_id);
      if (!conn) return this.refuse("invalid_token", row.connection_id);
      const tenantId = conn.target_tenant_id;
      if (conn.status !== "active") {
        return this.refuse("invalid_token", conn.id, tenantId);
      }
      if (this.isIdle(conn, nowDate)) {
        this.end(conn, "expired", "idle_90_days", nowIso);
        return this.refuse("idle_expired", conn.id, tenantId);
      }
      if (this.shopStatus(tenantId) !== "active") {
        this.end(conn, "ended", "shop_inactive", nowIso);
        return this.refuse("shop_inactive", conn.id, tenantId);
      }
      const user = this.userFacts(tenantId, conn.user_id);
      if (!user || !user.isActive || user.role !== "admin") {
        this.end(conn, "ended", "admin_removed", nowIso);
        return this.refuse("not_admin", conn.id, tenantId);
      }
      this.repo.touchLastUsed(conn.id, nowIso);
      return {
        ok: true,
        connectionId: conn.id,
        tenantId,
        userId: conn.user_id,
        locale: conn.consent_locale,
      };
    } catch (error) {
      chatgptLogger.error({ error }, "chatgpt access token check failed");
      return this.refuse("invalid_token");
    }
  }

  /**
   * One `chatgpt_calls` row per request or tool call (FR-016). Never throws:
   * a failed record must not fail a read. The subject is kept only when it
   * is a day or a `client:<id>` reference.
   */
  recordCall(input: RecordChatGptCallInput): void {
    try {
      const subject =
        input.subject !== null && SUBJECT_RE.test(input.subject)
          ? input.subject
          : null;
      this.repo.insertCall({
        connectionId: input.connectionId,
        targetTenantId: input.tenantId,
        tool: input.tool.slice(0, 64),
        subject,
        outcome: input.outcome,
        reason: input.reason,
        durationMs: Math.max(0, Math.round(input.durationMs)),
        now: this.now().toISOString(),
      });
    } catch (error) {
      chatgptLogger.error(
        { error, tenantId: input.tenantId },
        "chatgpt call record failed",
      );
    }
  }

  /**
   * Hourly sweep: delete expired access tokens, spent codes past their
   * retention, call records older than 90 days, and expire connections idle
   * for more than 90 days.
   */
  prune(): ChatGptPruneResult {
    const now = this.now();
    const nowIso = now.toISOString();
    const daysAgo = (d: number): string =>
      new Date(now.getTime() - d * DAY_MS).toISOString();
    return {
      expiredTokens: this.repo.pruneExpiredTokens(nowIso),
      oldCalls: this.repo.pruneCallsOlderThan(
        daysAgo(CHATGPT_CALL_RETENTION_DAYS),
      ),
      oldCodes: this.repo.pruneCodesExpiredBefore(
        daysAgo(CHATGPT_CODE_RETENTION_DAYS),
      ),
      idleConnections: this.repo.expireIdleConnections(
        daysAgo(CHATGPT_IDLE_DAYS),
        nowIso,
      ),
    };
  }

  // ---------------------------------------------------------------------------
  // Shop Settings (US6) and account changes (T045)
  // ---------------------------------------------------------------------------

  /**
   * The shop's Settings list: active connections first (newest first), then
   * those that ended in the last 30 days. Only the fields the screen shows —
   * never tokens, hashes or the client id. `connected_by` is the snapshot
   * name "as at connecting" (rule 31). Compared as instants (rule 27).
   */
  listForShop(tenantId: number): ChatGptConnectionsList {
    const cutoff = this.now().getTime() - CHATGPT_ENDED_LIST_DAYS * DAY_MS;
    const rows = this.repo.listForTenant(tenantId);
    const keep = (c: ChatGptConnectionRow): boolean =>
      c.status === "active" ||
      (c.ended_at !== null && Date.parse(c.ended_at) >= cutoff);
    const toSummary = (c: ChatGptConnectionRow): ChatGptConnectionSummary => ({
      id: c.id,
      connected_by: c.user_display_name,
      consented_at: c.consented_at,
      last_used_at: c.last_used_at,
      status: c.status,
      ended_at: c.ended_at,
    });
    const kept = rows.filter(keep);
    return {
      connections: [
        ...kept.filter((c) => c.status === "active"),
        ...kept.filter((c) => c.status !== "active"),
      ].map(toSummary),
    };
  }

  /**
   * LIRA-415 US7 — the shop's "Recent questions": its newest calls, newest
   * first, refused ones included, at most 100. The stored subject is split
   * once here into a day or a client id (it never holds a name). Only the
   * fields the screen uses: no shop id or timing. The connection id is kept
   * so the screen can fold repeats from one connection (owner design
   * 2026-12-08) — admin-only, the shop's own ids, already on the same tab.
   */
  listCalls(tenantId: number, limit: number = CHATGPT_CALLS_MAX): ChatGptCallsList {
    const capped = Math.min(
      CHATGPT_CALLS_MAX,
      Math.max(1, Math.floor(Number.isFinite(limit) ? limit : CHATGPT_CALLS_MAX)),
    );
    const toSummary = (r: ChatGptCallRow): ChatGptCallSummary => {
      const subject = r.subject ?? "";
      const client = /^client:(\d{1,12})$/.exec(subject);
      const clientId = client ? Number(client[1]) : null;
      return {
        id: r.id,
        at: r.created_at,
        connection_id: r.connection_id,
        tool: r.tool,
        subject_day: /^\d{4}-\d{2}-\d{2}$/.test(subject) ? subject : null,
        subject_client_id: clientId !== null && clientId > 0 ? clientId : null,
        outcome: r.outcome,
        reason: r.reason,
      };
    };
    return { calls: this.repo.listCallsForTenant(tenantId, capped).map(toSummary) };
  }

  /**
   * A shop admin presses Disconnect. Another shop's connection gets exactly
   * the answer of an unknown id, so an id never confirms it exists. An
   * already-ended connection of this shop answers success (idempotent) and
   * is left as it is. Otherwise: `disconnected` / `shop_disconnected`, the
   * actor recorded, tokens deleted in the same transaction (SC-005).
   */
  disconnectByShop(
    tenantId: number,
    connectionId: number,
    userId: number,
  ): ChatGptDisconnectResult {
    const conn = this.repo.findConnection(connectionId);
    if (!conn || conn.target_tenant_id !== tenantId) {
      return { success: false, code: "NOT_FOUND", error: "Connection not found" };
    }
    if (conn.status !== "active") return { success: true };
    this.repo.endConnection(
      conn.id,
      "disconnected",
      "shop_disconnected",
      userId,
      this.now().toISOString(),
    );
    chatgptLogger.info(
      { connectionId: conn.id, tenantId, userId },
      "ChatGPT connection disconnected by the shop",
    );
    return { success: true };
  }

  /** T045: the connecting user lost admin rights (demoted / deactivated). */
  endForUser(tenantId: number, userId: number, reason: "admin_removed"): number {
    const n = this.repo.endActiveForTenant(tenantId, userId, reason, this.now().toISOString());
    if (n > 0) chatgptLogger.info({ tenantId, userId, reason, ended: n }, "ChatGPT connections ended");
    return n;
  }

  /** T045: the shop was suspended or archived. Reactivation revives nothing. */
  endForTenant(tenantId: number, reason: "shop_inactive"): number {
    const n = this.repo.endActiveForTenant(tenantId, null, reason, this.now().toISOString());
    if (n > 0) chatgptLogger.info({ tenantId, reason, ended: n }, "ChatGPT connections ended");
    return n;
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private accessExpiry(now: Date): string {
    return new Date(now.getTime() + CHATGPT_ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();
  }

  private tokenSet(access: string, refresh: string): ChatGptTokenSet {
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: CHATGPT_ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refresh,
      scope: CHATGPT_SCOPE,
    };
  }

  private tokenError(error: ChatGptTokenError, description: string): ChatGptTokenResult {
    return { ok: false, error, description };
  }

  private isIdle(conn: ChatGptConnectionRow, now: Date): boolean {
    const last = conn.last_used_at ?? conn.consented_at;
    return now.getTime() - Date.parse(last) > CHATGPT_IDLE_DAYS * DAY_MS;
  }

  private end(
    conn: ChatGptConnectionRow,
    status: "ended" | "expired",
    reason: ChatGptEndedReason,
    nowIso: string,
  ): void {
    this.repo.endConnection(conn.id, status, reason, null, nowIso);
    chatgptLogger.info(
      { connectionId: conn.id, tenantId: conn.target_tenant_id, reason },
      "ChatGPT connection ended",
    );
  }

  private refuse(
    reason: ChatGptVerifyRefusal,
    connectionId: number | null = null,
    tenantId: number | null = null,
  ): ChatGptVerifyResult {
    return { ok: false, reason, connectionId, tenantId };
  }
}

let instance: ChatGptConnectionService | null = null;

export function getChatGptConnectionService(): ChatGptConnectionService {
  if (!instance) instance = new ChatGptConnectionService();
  return instance;
}

export function resetChatGptConnectionService(): void {
  instance = null;
}
