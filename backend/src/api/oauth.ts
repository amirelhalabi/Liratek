/**
 * LIRA-415 T029 — the OAuth 2.1 authorization server ChatGPT connects
 * through (contracts/oauth.md, research R2/R4/R8).
 *
 * Mounted inside `chatgptRouter` (backend/src/mcp/router.ts), behind the
 * `CHATGPT_APP_ENABLED` gate and BEFORE the tenant-host middleware and the
 * `/api` gates: the shop always comes from the grant, never from the host.
 *
 * Documented exception to rule 6: these routes answer standard OAuth JSON
 * (RFC 6749 / 7591 / 7009 / 8414 / 9728), not the `{ success }` envelope,
 * because ChatGPT is the client. The sign-in and consent steps are HTML.
 *
 * Every decision lives in core's `ChatGptConnectionService` (rule 13); this
 * file only speaks HTTP: it parses, renders, sets the signed request cookie
 * and checks its CSRF token.
 *
 * The request cookie (`lt_chatgpt_oauth`, httpOnly, SameSite=Strict, path
 * `/oauth/authorize`) is a signed ticket (`signScopedTicket`, the same
 * helper Google sign-in's state cookie uses) holding the checked authorize
 * request, the page language and a CSRF token. After a good sign-in it is
 * re-signed with the shop and user — consent takes them ONLY from there,
 * never from the form — keeping the original absolute 10-minute expiry.
 */
import crypto from "node:crypto";
import express, { type Request, type Response } from "express";
import {
  CHATGPT_SCOPE,
  chatgptLogger,
  getChatGptAppConfig,
  type ChatGptAuthorizeRequest,
  type ChatGptSignInRefusal,
  type ChatGptTokenResult,
} from "@liratek/core";
import { chatgptConnectionService } from "../mcp/auth.js";
import {
  authLimiter,
  oauthRegisterLimiter,
  oauthTokenLimiter,
  rateLimitPage,
} from "../middleware/rateLimit.js";
import {
  readNamedCookie,
  signScopedTicket,
  verifyScopedTicket,
  type TicketScope,
} from "../security/googleOAuth.js";
import {
  OAUTH_PAGE_CSP,
  renderConsentPage,
  renderErrorPage,
  renderTooManyAttemptsPage,
  renderSignInPage,
} from "./oauthPages.js";
import { OAUTH_STRINGS, pickOAuthLocale, type OAuthLocale } from "./oauthStrings.js";

export const OAUTH_REQUEST_COOKIE = "lt_chatgpt_oauth";
const COOKIE_PATH = "/oauth/authorize";
const REQUEST_TTL_SECONDS = 10 * 60;

const requestScope = (ttlSeconds: number): TicketScope => ({
  keyLabel: "liratek:chatgpt-oauth-request:v1",
  audience: "chatgpt-authorize",
  issuer: "liratek-oauth",
  ttlSeconds,
});

// ── The signed request cookie ───────────────────────────────────────────

interface RequestTicket {
  req: ChatGptAuthorizeRequest;
  loc: OAuthLocale;
  csrf: string;
  /** Set after a good sign-in only. */
  signedIn?: { tenantId: number; userId: number; shopName: string; username: string };
  /** Absolute expiry (seconds since epoch), kept across the re-sign. */
  exp: number;
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

function readTicket(req: Request): RequestTicket | null {
  const claims = verifyScopedTicket(requestScope(REQUEST_TTL_SECONDS), readNamedCookie(req, OAUTH_REQUEST_COOKIE));
  if (!claims) return null;
  const r = claims.req as Record<string, unknown> | undefined;
  if (
    !r ||
    !isStr(r.clientId) ||
    !isStr(r.redirectUri) ||
    !isStr(r.codeChallenge) ||
    !isStr(r.state) ||
    !isStr(r.resource) ||
    (claims.loc !== "en" && claims.loc !== "ar") ||
    !isStr(claims.csrf) ||
    !isInt(claims.exp)
  ) {
    return null;
  }
  const s = claims.signedIn as Record<string, unknown> | undefined;
  const signedIn =
    s && isInt(s.tenantId) && isInt(s.userId) && isStr(s.shopName) && isStr(s.username)
      ? { tenantId: s.tenantId, userId: s.userId, shopName: s.shopName, username: s.username }
      : undefined;
  return {
    req: {
      clientId: r.clientId,
      redirectUri: r.redirectUri,
      codeChallenge: r.codeChallenge,
      state: r.state,
      resource: r.resource,
    },
    loc: claims.loc,
    csrf: claims.csrf,
    signedIn,
    exp: claims.exp,
  };
}

function cookieOptions(req: Request) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: req.secure || process.env.NODE_ENV === "production",
    path: COOKIE_PATH,
  };
}

/** Signs and sets the cookie; returns the fresh CSRF token for the page. */
function writeTicket(
  req: Request,
  res: Response,
  t: Omit<RequestTicket, "csrf" | "exp">,
  exp?: number,
): string {
  const csrf = crypto.randomBytes(32).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const ttl = Math.max(1, (exp ?? nowSec + REQUEST_TTL_SECONDS) - nowSec);
  const value = signScopedTicket(requestScope(ttl), {
    req: t.req,
    loc: t.loc,
    csrf,
    ...(t.signedIn ? { signedIn: t.signedIn } : {}),
  });
  res.cookie(OAUTH_REQUEST_COOKIE, value, { ...cookieOptions(req), maxAge: ttl * 1000 });
  return csrf;
}

function clearTicket(req: Request, res: Response): void {
  res.clearCookie(OAUTH_REQUEST_COOKIE, cookieOptions(req));
}

function csrfMatches(expected: string, given: unknown): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── HTML + redirect helpers ─────────────────────────────────────────────

function sendPage(res: Response, status: number, html: string): void {
  res.setHeader("Content-Security-Policy", OAUTH_PAGE_CSP);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.status(status).type("html").send(html);
}

/** A redirect back to ChatGPT, always with `iss` (RFC 9207). */
function redirectBack(res: Response, redirectUri: string, params: Record<string, string | null>): void {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null) url.searchParams.set(k, v);
  url.searchParams.set("iss", getChatGptAppConfig().oauthIssuer);
  res.setHeader("Cache-Control", "no-store");
  res.redirect(302, url.toString());
}

/** The same authorize request in another language (the page's switch). */
function authorizeHref(r: ChatGptAuthorizeRequest, loc: OAuthLocale): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: r.clientId,
    redirect_uri: r.redirectUri,
    code_challenge: r.codeChallenge,
    code_challenge_method: "S256",
    state: r.state,
    resource: r.resource,
    scope: CHATGPT_SCOPE,
    ui_locales: loc,
  });
  return `/oauth/authorize?${q.toString()}`;
}

const otherLocale = (l: OAuthLocale): OAuthLocale => (l === "en" ? "ar" : "en");

const REFUSAL_TEXT: Record<ChatGptSignInRefusal, (l: OAuthLocale) => string> = {
  bad_credentials: (l) => OAUTH_STRINGS[l].signinBadCredentials,
  not_web_shop: (l) => OAUTH_STRINGS[l].signinNotWebShop,
  not_admin: (l) => OAUTH_STRINGS[l].signinNotAdmin,
};

function oauthJsonError(res: Response, status: number, error: string, description: string): void {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json({ error, error_description: description });
}

// ── Routes ──────────────────────────────────────────────────────────────

export const oauthRouter = express.Router();

function protectedResourceMetadata(_req: Request, res: Response): void {
  const cfg = getChatGptAppConfig();
  res.json({
    resource: cfg.mcpPublicUrl,
    authorization_servers: [cfg.oauthIssuer],
    scopes_supported: [CHATGPT_SCOPE],
    bearer_methods_supported: ["header"],
  });
}

oauthRouter.get("/.well-known/oauth-protected-resource", protectedResourceMetadata);
oauthRouter.get("/.well-known/oauth-protected-resource/mcp", protectedResourceMetadata);

oauthRouter.get("/.well-known/oauth-authorization-server", (_req, res) => {
  const issuer = getChatGptAppConfig().oauthIssuer;
  res.json({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [CHATGPT_SCOPE],
    authorization_response_iss_parameter_supported: true,
  });
});

oauthRouter.get("/.well-known/openai-apps-challenge", (_req, res) => {
  const challenge = getChatGptAppConfig().appsChallenge;
  if (!challenge) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }
  res.type("text/plain").send(challenge);
});

// RFC 7591 — locked-down dynamic client registration.
oauthRouter.post("/oauth/register", oauthRegisterLimiter, (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = chatgptConnectionService().registerClient({
    client_name: body.client_name,
    redirect_uris: body.redirect_uris,
  });
  if (!result.ok) {
    oauthJsonError(
      res,
      400,
      result.error,
      result.error === "invalid_redirect_uri"
        ? "Every redirect URI must be a ChatGPT connector redirect URI."
        : "The client metadata is not valid.",
    );
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(201).json(result.client);
});

// The authorize page: check the request, then show sign-in.
oauthRouter.get("/oauth/authorize", (req, res) => {
  const q = req.query as Record<string, unknown>;
  const loc = pickOAuthLocale(q.ui_locales, req.headers["accept-language"]);
  const check = chatgptConnectionService().checkAuthorizeRequest(q);
  if (check.kind === "fatal") {
    // Never redirect to a URI we cannot vouch for (open redirect).
    chatgptLogger.warn({ error: check.error }, "chatgpt authorize: refused without redirect");
    sendPage(res, 400, renderErrorPage(loc));
    return;
  }
  if (check.kind === "redirect_error") {
    redirectBack(res, check.redirectUri, {
      error: check.error,
      error_description: check.description,
      state: check.state,
    });
    return;
  }
  const csrf = writeTicket(req, res, { req: check.request, loc });
  sendPage(
    res,
    200,
    renderSignInPage({ locale: loc, csrf, switchHref: authorizeHref(check.request, otherLocale(loc)) }),
  );
});

// Sign-in: the shop (R8), the credentials (no session), the admin role.
// `authLimiter` is the SAME limiter instance as POST /api/auth/login, so a
// failure here and a failure there share one per-IP budget; refusals are
// sent with a 4xx status so it counts them.
// Its 429 is the styled page in the ticket's language (never raw JSON).
const signInRateLimitPage = rateLimitPage((req, res) => {
  const loc = readTicket(req)?.loc ?? pickOAuthLocale(undefined, req.headers["accept-language"]);
  sendPage(res, 429, renderTooManyAttemptsPage(loc));
});

oauthRouter.post("/oauth/authorize/sign-in", signInRateLimitPage, authLimiter, (req, res) => {
  const ticket = readTicket(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!ticket || ticket.signedIn || !csrfMatches(ticket.csrf, body.csrf)) {
    const loc = ticket?.loc ?? pickOAuthLocale(undefined, req.headers["accept-language"]);
    sendPage(res, 403, renderErrorPage(loc, OAUTH_STRINGS[loc].signinExpired));
    return;
  }
  const loc = ticket.loc;
  const result = chatgptConnectionService().signIn({
    shop: body.shop,
    username: body.username,
    password: body.password,
  });
  if (!result.ok) {
    chatgptLogger.info({ reason: result.reason }, "chatgpt sign-in refused");
    const csrf = writeTicket(req, res, { req: ticket.req, loc }, ticket.exp);
    sendPage(
      res,
      401,
      renderSignInPage({
        locale: loc,
        csrf,
        error: REFUSAL_TEXT[result.reason](loc),
        shop: typeof body.shop === "string" ? body.shop.slice(0, 64) : "",
        username: typeof body.username === "string" ? body.username.slice(0, 100) : "",
        switchHref: authorizeHref(ticket.req, otherLocale(loc)),
      }),
    );
    return;
  }
  const csrf = writeTicket(
    req,
    res,
    {
      req: ticket.req,
      loc,
      signedIn: {
        tenantId: result.shop.id,
        userId: result.user.id,
        shopName: result.shop.name,
        username: result.user.username,
      },
    },
    ticket.exp,
  );
  sendPage(
    res,
    200,
    renderConsentPage({ locale: loc, csrf, shopName: result.shop.name, username: result.user.username }),
  );
});

// Consent: Allow → code; Cancel → access_denied. Shop and user come only
// from the signed cookie.
oauthRouter.post("/oauth/authorize/consent", (req, res) => {
  const ticket = readTicket(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!ticket || !ticket.signedIn || !csrfMatches(ticket.csrf, body.csrf)) {
    const loc = ticket?.loc ?? pickOAuthLocale(undefined, req.headers["accept-language"]);
    sendPage(res, 403, renderErrorPage(loc, OAUTH_STRINGS[loc].signinExpired));
    return;
  }
  clearTicket(req, res);
  if (body.decision !== "allow") {
    redirectBack(res, ticket.req.redirectUri, { error: "access_denied", state: ticket.req.state });
    return;
  }
  try {
    const code = chatgptConnectionService().createCode({
      request: ticket.req,
      tenantId: ticket.signedIn.tenantId,
      userId: ticket.signedIn.userId,
      locale: ticket.loc,
    });
    redirectBack(res, ticket.req.redirectUri, { code, state: ticket.req.state });
  } catch (error) {
    chatgptLogger.error(
      { error: error instanceof Error ? error.message : "unknown" },
      "chatgpt consent: code creation failed",
    );
    redirectBack(res, ticket.req.redirectUri, { error: "server_error", state: ticket.req.state });
  }
});

function sendTokenResult(res: Response, result: ChatGptTokenResult): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  if (result.ok) {
    res.status(200).json(result.tokens);
    return;
  }
  res
    .status(result.error === "invalid_client" ? 401 : 400)
    .json({ error: result.error, error_description: result.description });
}

// The token endpoint (form-encoded).
oauthRouter.post("/oauth/token", oauthTokenLimiter, (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const svc = chatgptConnectionService();
  try {
    if (body.grant_type === "authorization_code") {
      sendTokenResult(
        res,
        svc.exchangeCode({
          code: body.code,
          clientId: body.client_id,
          redirectUri: body.redirect_uri,
          codeVerifier: body.code_verifier,
          resource: body.resource,
        }),
      );
      return;
    }
    if (body.grant_type === "refresh_token") {
      sendTokenResult(
        res,
        svc.refresh({ refreshToken: body.refresh_token, clientId: body.client_id, resource: body.resource }),
      );
      return;
    }
    oauthJsonError(res, 400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
  } catch (error) {
    chatgptLogger.error(
      { error: error instanceof Error ? error.message : "unknown" },
      "chatgpt token endpoint failed",
    );
    oauthJsonError(res, 500, "server_error", "LiraTek is not available right now");
  }
});

// RFC 7009 — always 200.
oauthRouter.post("/oauth/revoke", oauthTokenLimiter, (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  chatgptConnectionService().revokeByToken(body.token);
  res.setHeader("Cache-Control", "no-store");
  res.status(200).end();
});
