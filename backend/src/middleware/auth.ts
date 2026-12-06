import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { logger } from "../server.js";
import {
  getAuthService,
  runWithTenant,
  runWithoutTenant,
  JWT_SECRET,
  JWT_EXPIRES_IN,
  SUPPORT_REFUSAL_MESSAGES,
} from "@liratek/core";
import type { SafeUser } from "@liratek/core";
import {
  hasSupportKeyHeader,
  recordSupportCallOnce,
  sendSupportRefusal,
  verifySupportRequest,
} from "./supportKey.js";
import { supportGateRefusal } from "./supportReadOnly.js";

/**
 * JWT payload v2 (multi-tenant — plan §3).
 *
 * `userId` is always the EFFECTIVE identity (whose data/permissions apply);
 * `impersonatorId` is always the real super admin behind it, present ONLY on
 * impersonation tokens (minted in WP6). Legacy v1 tokens ({userId, role}
 * signed without a sessionToken, or without a tenantId claim) are REJECTED —
 * every accepted token maps to a revocable DB session row.
 */
export interface LiratekJwtPayload {
  userId: number;
  role: "super_admin" | "admin" | "staff";
  /** Mandatory — links the JWT to a DB session row. Signature-only tokens are rejected. */
  sessionToken: string;
  /** null ONLY for super_admin (platform realm). */
  tenantId: number | null;
  /** Present ONLY on impersonation tokens — the real super admin's user id. */
  impersonatorId?: number;
  /** Unix seconds. Read from the verified token so the renewal check below can
   * tell how much life is left; never trusted for anything else. */
  exp?: number;
}

/** Shape attached to `req.user` after successful authentication. */
export interface AuthenticatedUser {
  userId: number;
  username: string;
  role: "super_admin" | "admin" | "staff";
  tenantId: number | null;
  sessionToken: string;
  impersonatorId?: number;
  /**
   * LIRA-411: present ONLY when the request was authenticated with a
   * read-only support key (no session). `userId` is then the shop's first
   * active admin; `sessionToken` is `support:<keyId>`, which never matches a
   * session row.
   */
  support?: { keyId: string; supportKeyId: number };
}

// Extend Express Request to include user from JWT auth
declare module "express-serve-static-core" {
  interface Request {
    user?: AuthenticatedUser;
  }
}

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
}

/**
 * Validate the decoded JWT into the strict v2 payload shape.
 * Returns null for anything malformed — including the two legacy holes:
 *   - tokens without a `sessionToken` (signature-only, no revocable session)
 *   - tokens without a `tenantId` claim (pre-multi-tenant; force re-login
 *     rather than guessing a tenant)
 * Also enforces realm consistency: `tenantId === null` ⟺ `role === 'super_admin'`.
 */
function parseJwtPayload(decoded: unknown): LiratekJwtPayload | null {
  if (typeof decoded !== "object" || decoded === null) return null;
  const d = decoded as Record<string, unknown>;

  if (typeof d.userId !== "number") return null;
  if (d.role !== "super_admin" && d.role !== "admin" && d.role !== "staff") {
    return null;
  }
  // Legacy hole closed: a JWT without a sessionToken is rejected — every
  // request must validate against a revocable DB session.
  if (typeof d.sessionToken !== "string" || d.sessionToken.length === 0) {
    return null;
  }
  const tenantId = d.tenantId;
  if (tenantId !== null && typeof tenantId !== "number") return null;
  // Realm consistency: platform tokens (tenantId null) are exactly the
  // super_admin ones; every tenant role carries a concrete tenant id.
  if ((tenantId === null) !== (d.role === "super_admin")) return null;

  const impersonatorId =
    typeof d.impersonatorId === "number" ? d.impersonatorId : undefined;

  return {
    userId: d.userId,
    role: d.role,
    sessionToken: d.sessionToken,
    tenantId,
    ...(impersonatorId !== undefined ? { impersonatorId } : {}),
    ...(typeof d.exp === "number" ? { exp: d.exp } : {}),
  };
}

/**
 * Verify a raw JWT string against `JWT_SECRET` and parse it into the strict
 * v2 payload shape (see `parseJwtPayload`). Returns `null` for ANY failure —
 * bad/expired signature, or a payload that doesn't match the v2 shape
 * (missing `sessionToken`, missing/mismatched `tenantId`, legacy v1 token).
 *
 * Shared by `authenticateJWT` (HTTP, below) and the Socket.IO handshake
 * middleware (`backend/src/websocket/io.ts`) so both paths decode the same
 * way with the same secret — one place to fix if the payload shape changes.
 *
 * Callers that need the revocable-session guarantee (any HTTP route) MUST
 * additionally call `authService.validateSession(payload.sessionToken)` —
 * this function only proves the token is signed and well-shaped, not that
 * the session behind it is still active.
 *
 * Does not check `JWT_SECRET` presence — callers should handle that config
 * error themselves (see `authenticateJWT`'s explicit check, which returns a
 * distinct 500 rather than folding into this function's generic `null`).
 */
/**
 * Response header carrying a freshly minted JWT. The client swaps its stored
 * token for this whenever it appears.
 */
export const RENEWED_TOKEN_HEADER = "X-Renewed-Token";

/**
 * Re-issue the token when it is within this much of expiring.
 *
 * Why re-issue at all: the DB session already SLIDES — `touchActivity` pushes
 * `expires_at` forward on every request (SessionRepository) — but the JWT's own
 * `exp` is fixed at mint time. So an active user was logged out on day 7
 * despite a perfectly healthy session. This closes that gap without a
 * refresh-token subsystem: revocation is already instant because every request
 * validates the session row, which is the thing refresh tokens usually buy.
 */
const RENEW_WITHIN_SECONDS = 2 * 24 * 60 * 60; // 2 days of a 7-day token

/**
 * Mint a replacement token when the current one is close to expiring, and
 * expose it on the response. Never throws: a failed renewal must not fail the
 * request, it just means the client keeps the token it has.
 */
function maybeRenewToken(res: Response, payload: LiratekJwtPayload): void {
  try {
    if (!JWT_SECRET || typeof payload.exp !== "number") return;

    // Impersonation tokens are NEVER renewed. They are minted short-lived and
    // no-refresh on purpose (IMPERSONATION_TOKEN_TTL, plan §5 risk #6): a
    // super admin's "connect as" session is meant to die on its own within
    // hours. This check was missing, and because a 2-hour token is always
    // inside the 2-day renewal window, EVERY impersonated request re-signed it
    // with the ordinary 7-day lifetime — a 7-day impersonation token, which the
    // owner then found sitting in a browser and shadowing a real login. A
    // token that must expire quickly cannot also be one that slides.
    if (payload.impersonatorId !== undefined) return;
    const secondsLeft = payload.exp - Math.floor(Date.now() / 1000);
    if (secondsLeft > RENEW_WITHIN_SECONDS) return;

    // Same claims, new lifetime. sessionToken is unchanged on purpose — the DB
    // session is the source of truth and stays revocable by the same token.
    const renewed = jwt.sign(
      {
        userId: payload.userId,
        role: payload.role,
        sessionToken: payload.sessionToken,
        tenantId: payload.tenantId,
        ...(payload.impersonatorId !== undefined
          ? { impersonatorId: payload.impersonatorId }
          : {}),
      },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"] },
    );
    res.setHeader(RENEWED_TOKEN_HEADER, renewed);
    // Or a browser cannot read it cross-origin. ADD to the list CORS already
    // set (server.ts exposes Content-Disposition for the backup download) —
    // replacing it hid the file name on every renewed request.
    const exposed = String(res.getHeader("Access-Control-Expose-Headers") ?? "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean);
    if (!exposed.includes(RENEWED_TOKEN_HEADER)) exposed.push(RENEWED_TOKEN_HEADER);
    res.setHeader("Access-Control-Expose-Headers", exposed.join(", "));
  } catch {
    // Deliberately silent — see the doc comment.
  }
}

/**
 * Validate the DB session a verified token points at, scoped by the token's
 * OWN signed tenant claim (see the long comment in `authenticateJWT`): the
 * shop's database for a tenant token, the platform database for `null`.
 */
export function validateSessionScoped(
  payload: LiratekJwtPayload,
): Promise<SafeUser | null> {
  const authService = getAuthService();
  return payload.tenantId === null
    ? runWithoutTenant(() => authService.validateSession(payload.sessionToken))
    : runWithTenant(payload.tenantId, () =>
        authService.validateSession(payload.sessionToken),
      );
}

/**
 * True only when the token's session is still live: not logged out, revoked
 * or expired, the user is active, the shop is active, and the session belongs
 * to the token's own tenant. For transports that cannot run
 * `authenticateJWT` (websocket handshakes) but must refuse exactly what it
 * refuses. A lookup failure counts as not live (fail closed).
 */
export async function isLiveSession(payload: LiratekJwtPayload): Promise<boolean> {
  try {
    const user = await validateSessionScoped(payload);
    return user !== null && user.tenant_id === payload.tenantId;
  } catch {
    return false;
  }
}

export function verifyJwt(token: string): LiratekJwtPayload | null {
  if (!JWT_SECRET) return null;
  try {
    // Pin the accepted signing algorithm: every LiraTek JWT is signed HS256
    // (jwt.sign() call sites in api/auth.ts and api/admin.ts never pass an
    // `algorithm` option, so they default to HS256). Without this pin,
    // jsonwebtoken accepts any HMAC algorithm it considers compatible with a
    // string secret (HS256/384/512) — harmless today since the secret is
    // shared across all of them, but hardening against alg-confusion in any
    // future refactor that changes the key material or signing call.
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
    return parseJwtPayload(decoded);
  } catch {
    return null;
  }
}

/**
 * LIRA-411 — authenticate a request by its read-only support key
 * (contracts/support-key-header.md). Reached only with no Bearer token.
 *
 * The app-wide `supportReadOnly` gate has already refused writes and
 * deny-listed reads and recorded the call; both are re-checked here (defence
 * in depth for an app that forgot the gate) and the verification is the
 * same memoised one, so a request is verified and recorded once however
 * many `authenticateJWT` layers it passes. No session is looked up, created
 * or extended: the key is the whole credential.
 */
function authenticateSupportKey(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void {
  const gate = supportGateRefusal(req);
  if (gate) {
    recordSupportCallOnce(req, verifySupportRequest(req), false, gate);
    sendSupportRefusal(res, gate, SUPPORT_REFUSAL_MESSAGES[gate]);
    return;
  }
  const v = verifySupportRequest(req);
  if (!v.ok) {
    recordSupportCallOnce(req, v, false, v.code);
    sendSupportRefusal(res, v.code, v.error);
    return;
  }
  recordSupportCallOnce(req, v, true, null);
  req.user = {
    userId: v.actingUserId,
    username: v.actingUsername,
    role: "admin",
    tenantId: v.tenantId,
    sessionToken: `support:${v.keyId}`,
    support: { keyId: v.keyId, supportKeyId: v.supportKeyId },
  };
  const clientDayHeader = req.headers["x-client-day"];
  const clientTzOffsetHeader = req.headers["x-client-tz-offset"];
  runWithTenant(v.tenantId, () => next(), {
    clientDay: typeof clientDayHeader === "string" ? clientDayHeader : undefined,
    clientTzOffsetMinutes:
      typeof clientTzOffsetHeader === "string" ? clientTzOffsetHeader : undefined,
  });
}

/**
 * Refuse a read-only support caller on a route that must be a real user's
 * own action (the shop's support-access switch, session management). Mount
 * AFTER authenticateJWT.
 */
export function refuseSupportCaller(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void {
  if (req.user?.support) {
    sendSupportRefusal(
      res,
      "SUPPORT_DENIED_PATH",
      SUPPORT_REFUSAL_MESSAGES.SUPPORT_DENIED_PATH,
    );
    return;
  }
  next();
}

export function authenticateJWT(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    // LIRA-411: no Bearer, but a read-only support key. A Bearer token
    // always wins (the branch below), so the key only decides on its own.
    if (hasSupportKeyHeader(req)) {
      authenticateSupportKey(req, res, next);
      return;
    }
    res.status(401).json({ error: "No token provided" });
    return;
  }

  const token = authHeader.substring(7);

  try {
    if (!JWT_SECRET) {
      logger.error("JWT_SECRET not configured");
      res.status(500).json({ error: "Server configuration error" });
      return;
    }

    const payload = verifyJwt(token);
    if (!payload) {
      logger.warn("Rejected JWT with invalid or legacy payload shape");
      res.status(401).json({ error: "Invalid token" });
      return;
    }

    // Every request validates the DB session — no signature-only fast path.
    //
    // Scoped by the JWT's OWN signed `tenantId` claim (plan § 12.1 B-D1): a
    // shop's sessions live in that shop's own database file once per-tenant
    // routing is live, so the lookup must be routed there BEFORE it runs, not
    // after — routing it afterward (from whatever `user.tenant_id` comes
    // back) would search the wrong file in the first place, since
    // `validateSession`'s internal calls (token lookup, activity touch, the
    // global user fetch) are exactly the calls `getDatabase()` resolves per
    // request. `null` (super_admin/platform token, enforced by
    // `parseJwtPayload`) resolves to the platform database via
    // `runWithoutTenant()` — never the ambient ("no scope") ALS state, which
    // in `per-tenant` mode is what THIS very check exists to stop meaning "the
    // platform file by accident".
    validateSessionScoped(payload)
      .then((user: SafeUser | null) => {
        if (!user) {
          logger.warn({ userId: payload.userId }, "Session expired or invalid");
          res.status(401).json({ error: "Session expired" });
          return;
        }

        // Belt-and-suspenders (plan §4): `sessions`/`users` carry `tenant_id`,
        // denormalized together at session-mint time, so the JWT's tenantId
        // claim and the validated session's own tenant should never disagree.
        // `user` here is `SafeUser` (UserEntity minus password_hash) resolved
        // via `findByIdGlobal(session.user_id)` — it exposes `tenant_id`
        // (WP2 added it to `sessions`/`users`; verified present on SafeUser).
        // A mismatch means some mint path decoupled the two — reject rather
        // than trust whichever side is wrong.
        if (payload.tenantId !== user.tenant_id) {
          logger.warn(
            {
              userId: payload.userId,
              jwtTenantId: payload.tenantId,
              sessionTenantId: user.tenant_id,
            },
            "JWT tenantId does not match session tenant_id — rejecting",
          );
          res.status(401).json({ error: "Session expired" });
          return;
        }

        // The session validated, so this token is genuinely still in use:
        // slide it forward if it is nearly expired.
        maybeRenewToken(res, payload);

        req.user = {
          userId: payload.userId,
          username: user.username,
          role: payload.role,
          tenantId: payload.tenantId,
          sessionToken: payload.sessionToken,
          ...(payload.impersonatorId !== undefined
            ? { impersonatorId: payload.impersonatorId }
            : {}),
        };

        const { tenantId } = payload;
        if (tenantId === null) {
          // Platform realm (super_admin only — enforced by parseJwtPayload):
          // run WITHOUT tenant context. Tenant data routes are protected
          // fail-closed — any repository call throws TenantContextError
          // (surfacing as the route's 500) instead of reading anyone's data.
          // Control-plane routes (/api/admin/*, WP5+) opt into
          // runWithoutTenant() explicitly.
          next();
          return;
        }

        // Tenant realm: bind the tenant to the whole downstream chain.
        // AsyncLocalStorage keeps this context across await points inside
        // route handlers, so every repository call in this request resolves
        // getCurrentTenantId() to the JWT's tenant.
        const clientDayHeader = req.headers["x-client-day"];
        const clientDay =
          typeof clientDayHeader === "string" ? clientDayHeader : undefined;
        // LIRA-237: the browser's own UTC offset (minutes to ADD to UTC to
        // reach its local wall clock), so `ProfitRepository.localtimeModifier()`
        // can bucket a stored UTC row into the CLIENT's day on a web host
        // whose own zone (Fly, UTC) is not the shop's — see that function's
        // doc comment. `runWithTenant` range-validates and silently drops an
        // out-of-range/non-numeric value (rule 27 — a malformed header never
        // fails the request).
        const clientTzOffsetHeader = req.headers["x-client-tz-offset"];
        const clientTzOffsetMinutes =
          typeof clientTzOffsetHeader === "string"
            ? clientTzOffsetHeader
            : undefined;
        runWithTenant(tenantId, () => next(), {
          clientDay,
          clientTzOffsetMinutes,
        });
      })
      .catch((error: unknown) => {
        // A THROWN error means validateSession could not answer the question
        // at all (SQLITE_BUSY from touchActivity's write, which runs on every
        // authenticated request; a disk/I-O fault; any DatabaseError out of
        // the repository chain) — it is not a verdict that the session is
        // invalid. That is a different fact than the `!user` branch above,
        // and it must produce a different status code: a 401 tells the
        // client "this session is over," and requestJson acts on that by
        // clearing the stored token and signing the user out. Answering 401
        // here would sign out whoever is mid-sale because of a transient
        // infra blip, with no way for them to tell it apart from a real
        // expiry. 503 is the honest code — "I could not check, try again" —
        // and requestJson only ends a session on 401, so a 503 fails this one
        // request and leaves the token and session intact for the retry.
        // Logged at error (not warn, like the 401 branch above) because this
        // is a server fault to investigate, not routine session-expiry noise.
        logger.error(
          { error },
          "Session validation threw — could not verify session",
        );
        res
          .status(503)
          .json({ error: "Could not validate session, please retry" });
      });
  } catch (error) {
    logger.error({ error }, "JWT verification failed");
    res.status(401).json({ error: "Invalid token" });
  }
}

// Alias for consistency
export const requireAuth = authenticateJWT;

export function requireRole(roles: string[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    // `success: false` keeps the IPC envelope shape (IPC requireRole
    // answers { success: false, error }) so callers that branch on
    // `result.success` read a refusal, not an undefined field.
    if (!req.user) {
      res.status(401).json({ success: false, error: "Not authenticated" });
      return;
    }

    if (!roles.includes(req.user.role)) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }

    next();
  };
}

/**
 * Control-plane guard (plan §5): platform super admins ONLY.
 *
 * Requires role 'super_admin' AND tenantId null AND no impersonatorId — an
 * impersonation token is a tenant session and must never re-escalate back
 * into the control plane, even if it somehow carries the super_admin role.
 * Mount AFTER authenticateJWT.
 */
export function requireSuperAdmin(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  if (
    req.user.role !== "super_admin" ||
    req.user.tenantId !== null ||
    req.user.impersonatorId !== undefined
  ) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  next();
}
