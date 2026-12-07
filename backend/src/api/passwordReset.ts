/**
 * Forgot / reset password, and the admin's "send reset link" (LIRA-275/276, feature C).
 *
 * Pre-mounted by the v196 foundation commit (server.ts mounts it at
 * `/api/password-reset`). The full contract — paths, auth, envelopes, error
 * codes, link formats — is in
 * docs/plans/todo_plans/SELF_SERVE_SIGNUP_AND_GOOGLE_PLAN.md,
 * "Contracts (foundation, 2026-10-07)", section C. All logic lives in core's
 * PasswordResetService; this file only resolves the shop from the host,
 * applies the limiters, maps outcomes to envelopes and audits.
 *
 *   POST /forgot          public   { email, shop? }    -> always the same message
 *   POST /check           public   { token }           -> { username, shopName }
 *   POST /reset           public   { token, password } -> { loginUrl }
 *   POST /send/:userId    JWT + admin                  -> { sent: true }
 *   POST /set-initial     JWT + admin|staff  { password } -> { hasPassword, noticeSent }
 *                         (LIRA-291: a user with NO password adds one)
 *   POST /change          JWT + admin|staff  { currentPassword, newPassword }
 *                         -> { sessionsRevoked, noticeSent }
 *                         (LIRA-293: change your own password)
 *
 * Envelopes: business refusals are HTTP 200 + `success:false`. Refusals
 * built with createErrorResponse carry `error: { code, message }` AND the
 * same `code` at the top level (the contract's `{ success:false, code }`
 * shape). Zod failures come from validateRequest (200 + string error).
 * Tokens travel in the BODY, never the path, so they stay out of access
 * logs. Web-only: the desktop app has no email reset (same exception as
 * LIRA-267's sign-up links). Authenticated routes: authenticateJWT, THEN
 * requireRole(...), per route (this router also serves public routes).
 */

import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import rateLimit from "express-rate-limit";
import {
  PASSWORD_RESET_TTL_MINUTES,
  PASSWORD_RESET_CODES,
  PASSWORD_RESET_EVERY_SHOP_MESSAGE,
  PASSWORD_RESET_INVALID_MESSAGE,
  PASSWORD_RESET_REQUEST_MESSAGE,
  changeOwnPasswordSchema,
  checkResetTokenSchema,
  createErrorResponse,
  createSuccessResponse,
  ErrorCodes,
  forgotPasswordSchema,
  getAuditService,
  getAuthService,
  getPasswordResetService,
  getTenantRepository,
  isAppError,
  resetPasswordSchema,
  setInitialPasswordSchema,
  runWithTenant,
  runWithoutTenant,
  type ChangeOwnPasswordResult,
  type PasswordResetMailOptions,
} from "@liratek/core";
import {
  authenticateJWT,
  requireRole,
  type AuthRequest,
} from "../middleware/auth.js";
import { validateRequest } from "../middleware/validation.js";
import {
  clientIpRateLimitKey,
  resolveClientIp,
} from "../middleware/clientIp.js";
import { auditRest } from "../middleware/audit.js";
import { resolveTenantHost } from "../middleware/tenantHost.js";
import { isEmailConfigured } from "../email/createTransport.js";
import {
  resolveShopLinkBaseUrl,
  resolveSupportEmail,
  resolveTenantBaseUrl,
} from "../email/emailConfig.js";
import { logger } from "../server.js";

const router = express.Router();

// =============================================================================
// Client IP + limiters
// =============================================================================

function envLimit(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function hourlyLimiter(label: string, envName: string, max: number) {
  return rateLimit({
    windowMs: 60 * 60 * 1000,
    max: envLimit(envName, max),
    standardHeaders: true,
    legacyHeaders: false,
    // The real client IP (proxy-secret-verified Vercel header, else req.ip), IPv6 grouped by
    // its /56 — the one helper every public limiter shares.
    keyGenerator: (req) => clientIpRateLimitKey(req),
    handler: (req, res) => {
      logger.warn(
        { ip: resolveClientIp(req), path: req.path },
        `Rate limit exceeded - ${label}`,
      );
      res.status(429).json({
        success: false,
        error: "Too many requests, please try again later",
      });
    },
  });
}

/** Contract C: 5 "forgot" requests per hour per client IP. Counts every
 * request: a success is exactly what it limits. */
const forgotLimiter = hourlyLimiter(
  "password reset request",
  "PASSWORD_RESET_FORGOT_RATE_LIMIT_MAX",
  5,
);

/** /check runs on every load of the reset page and /reset on every submit;
 * both reveal only "usable or not" for a 256-bit token. A roomier budget,
 * like the sign-up invite check (30/hour). */
const tokenLimiter = hourlyLimiter(
  "password reset link",
  "PASSWORD_RESET_TOKEN_RATE_LIMIT_MAX",
  30,
);

// =============================================================================
// Helpers
// =============================================================================

/** A refusal with its code both inside `error` and at the top level. */
function refusal(code: string, message: string) {
  return { ...createErrorResponse(code, message), code };
}

function invalidLink(res: Response): void {
  res.json(refusal(ErrorCodes.FORBIDDEN, PASSWORD_RESET_INVALID_MESSAGE));
}

/** Server-side mail settings, read per request. Exported for the admin
 * Google disconnect (LIRA-291), which sends the same link. */
export function mailOptions(now: string): PasswordResetMailOptions {
  return {
    now,
    linkBaseUrl: (slug) => resolveShopLinkBaseUrl(slug),
    emailConfigured: isEmailConfigured(),
    supportEmail: resolveSupportEmail(),
    ttlMinutes: PASSWORD_RESET_TTL_MINUTES,
  };
}

type HostShop = { ok: true; tenantId: number | null } | { ok: false };

/**
 * Which shop a public token route is on, from the host:
 *   - a shop's own address: that shop (the token must be that shop's);
 *   - a host that names no shop (www, or host tenancy off: dev, preview,
 *     e2e): null — no host check applies;
 *   - an unknown subdomain: not ok — always the generic refusal.
 */
function hostShop(req: Request): HostShop {
  const realm = resolveTenantHost(req);
  if (realm.kind === "unknown") return { ok: false };
  if (realm.kind === "tenant") return { ok: true, tenantId: realm.tenant.id };
  return { ok: true, tenantId: null };
}

/** Run under the host shop's scope when there is one (per-tenant DB mode
 * needs it before the cross-tenant token lookup), else with no tenant. */
function inHostScope<T>(tenantId: number | null, fn: () => T): T {
  return tenantId === null ? runWithoutTenant(fn) : runWithTenant(tenantId, fn);
}

/** Positive integer path id, strictly (mirrors users.ts). */
function validateUserIdParam(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!/^[1-9]\d*$/.test(req.params.userId ?? "")) {
    res.json(refusal(ErrorCodes.VALIDATION_ERROR, "Invalid user ID"));
    return;
  }
  next();
}

// =============================================================================
// POST /forgot — "Forgot password?" (PUBLIC)
// =============================================================================
//
// The shop is the host's shop. On a host that names none (www, or host
// tenancy off) it is the typed `shop` address. With neither: on www
// (LIRA-287) a link goes to every shop the email signs in to, with its own
// generic message; with host tenancy off (dev, previews, e2e), SHOP_REQUIRED.
// On a shop's address a typed `shop` is ignored: the host decides. An
// unknown shop, an unknown or unverified email, the per-user limit and a
// missing mail setup ALL get the same success message, so the form cannot
// be used to learn which emails have accounts. No audit row: no actor.
router.post(
  "/forgot",
  forgotLimiter,
  validateRequest(forgotPasswordSchema),
  (req, res): void => {
    const sent = (): void => {
      res.json(
        createSuccessResponse({ message: PASSWORD_RESET_REQUEST_MESSAGE }),
      );
    };
    try {
      const body = req.body as { email: string; shop?: string };
      const realm = resolveTenantHost(req);

      let tenantId: number;
      if (realm.kind === "tenant") {
        tenantId = realm.tenant.id;
      } else if (realm.kind === "unknown") {
        sent();
        return;
      } else {
        const slug = body.shop;
        if (!slug && realm.kind === "platform") {
          // LIRA-287: www no longer asks for the shop. One link per shop the
          // email signs in to; one generic reply either way.
          getPasswordResetService().requestByEmailEveryShop({
            ...mailOptions(new Date().toISOString()),
            email: body.email,
            requesterIp: resolveClientIp(req) || null,
          });
          res.json(
            createSuccessResponse({
              message: PASSWORD_RESET_EVERY_SHOP_MESSAGE,
            }),
          );
          return;
        }
        if (!slug) {
          res.json(
            refusal(
              PASSWORD_RESET_CODES.SHOP_REQUIRED,
              "Enter your shop's address.",
            ),
          );
          return;
        }
        const tenant = runWithoutTenant(() =>
          getTenantRepository().getBySlug(slug),
        );
        if (!tenant || tenant.status !== "active") {
          sent();
          return;
        }
        tenantId = tenant.id;
      }

      runWithTenant(tenantId, () =>
        getPasswordResetService().requestByEmail({
          ...mailOptions(new Date().toISOString()),
          tenantId,
          email: body.email,
          requesterIp: resolveClientIp(req) || null,
        }),
      );
      sent();
    } catch (error) {
      // Still the generic answer: an error must not reveal that the email
      // matched an account (only that path does real work).
      logger.error({ error }, "Password reset request failed");
      sent();
    }
  },
);

// =============================================================================
// POST /check — is this reset link usable? (PUBLIC)
// =============================================================================
router.post(
  "/check",
  tokenLimiter,
  validateRequest(checkResetTokenSchema),
  (req, res): void => {
    try {
      const host = hostShop(req);
      if (!host.ok) {
        invalidLink(res);
        return;
      }
      const { token } = req.body as { token: string };
      const result = inHostScope(host.tenantId, () =>
        getPasswordResetService().check(
          token,
          new Date().toISOString(),
          host.tenantId,
        ),
      );
      if (!result) {
        invalidLink(res);
        return;
      }
      res.json(createSuccessResponse(result));
    } catch (error) {
      logger.error({ error }, "Password reset link check failed");
      invalidLink(res);
    }
  },
);

// =============================================================================
// POST /reset — choose the new password (PUBLIC)
// =============================================================================
//
// The schema checks the password policy BEFORE anything else, so a weak
// password never uses up the link. The service then consumes the link,
// writes the password, burns the user's other links and deletes ALL of the
// user's sessions in one transaction. Audited in the user's own shop with
// the user as the actor (auditRest needs a JWT this request does not have).
router.post(
  "/reset",
  tokenLimiter,
  validateRequest(resetPasswordSchema),
  (req, res): void => {
    try {
      const host = hostShop(req);
      if (!host.ok) {
        invalidLink(res);
        return;
      }
      const { token, password } = req.body as {
        token: string;
        password: string;
      };
      const done = inHostScope(host.tenantId, () =>
        getPasswordResetService().reset(
          token,
          password,
          new Date().toISOString(),
          host.tenantId,
        ),
      );
      if (!done) {
        invalidLink(res);
        return;
      }

      runWithTenant(done.tenantId, () => {
        // AuditService.log never throws (it logs its own failure).
        getAuditService().log({
          user_id: done.userId,
          username: done.username,
          role: done.role,
          action: "update",
          entity_type: "user",
          entity_id: String(done.userId),
          summary: "Password reset by emailed link",
          metadata: {
            via: "password_reset_link",
            sessions_revoked: done.sessionsRevoked,
          },
        });
      });

      res.json(
        createSuccessResponse({
          loginUrl: resolveTenantBaseUrl(done.tenantSlug),
        }),
      );
    } catch (error) {
      if (isAppError(error) && error.code === ErrorCodes.VALIDATION_ERROR) {
        res.json(refusal(ErrorCodes.VALIDATION_ERROR, error.message));
        return;
      }
      logger.error({ error }, "Password reset failed");
      invalidLink(res);
    }
  },
);

// =============================================================================
// POST /set-initial — a signed-in user with NO password adds one (LIRA-291)
// =============================================================================
//
// For users who joined with Google: they have no password, so there is no
// current password to ask for. The user comes from the JWT, never the body.
// Refused (PASSWORD_ALREADY_SET) for anyone who already has a password — this
// never replaces one. Google stays connected and no session is revoked. A
// "password added" notice goes to a confirmed email when email is on.
// Not subscription-gated: adding a way to sign in is account safety, not
// shop administration.
const SET_INITIAL_ROLES = ["admin", "staff"];

router.post(
  "/set-initial",
  authenticateJWT,
  requireRole(SET_INITIAL_ROLES),
  validateRequest(setInitialPasswordSchema),
  (req: AuthRequest, res): void => {
    // Self-service only, like the Google link routes: an impersonated
    // session (a super admin acting as this user) must never add a password
    // to someone else's account.
    if (req.user?.impersonatorId !== undefined) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
    const tenantId = req.user?.tenantId;
    const userId = req.user?.userId;
    try {
      if (tenantId === null || tenantId === undefined || !userId) {
        res.json(refusal(PASSWORD_RESET_CODES.NOT_FOUND, "User not found"));
        return;
      }
      const { password } = req.body as { password: string };
      const now = new Date().toISOString();
      const result = getPasswordResetService().setInitialPassword({
        tenantId,
        userId,
        password,
        now,
        emailConfigured: isEmailConfigured(),
        supportEmail: resolveSupportEmail(),
      });
      auditRest(req, {
        action: "update",
        entity_type: "user",
        entity_id: String(userId),
        summary: "Added a password for sign-in",
        metadata: { via: "set_initial" },
      });
      res.json(createSuccessResponse(result));
    } catch (error) {
      if (isAppError(error) && error.isOperational) {
        res.json(refusal(error.code, error.message));
        return;
      }
      logger.error({ error, userId }, "Set initial password failed");
      res
        .status(500)
        .json(refusal(ErrorCodes.INTERNAL_ERROR, "Failed to set the password"));
    }
  },
);

// =============================================================================
// POST /change — a signed-in user changes their OWN password (LIRA-293)
// =============================================================================
//
// Needs the current password. The user and the session to KEEP come from
// the JWT, never the body. On success every OTHER session of the user is
// signed out (AuthService.revokeOtherSessions — the same logic as "sign out
// everywhere else"), a "password changed" notice goes to a confirmed email
// when email is on, and an audit row is written. Impersonated sessions are
// refused, like /set-initial. Not subscription-gated (account safety).
//
// Per-user limit: 5 failed attempts per 15 minutes (a wrong current password,
// or any other refusal), keyed on shop + user from the verified session —
// mounted AFTER authenticateJWT so `req.user` exists. Refusals are HTTP 200
// (envelope parity), so success is marked on `res.locals` and only requests
// WITHOUT that mark are counted. A blocked request is a 429 and never
// reaches the password check.
const CHANGE_PASSWORD_OK = "changePasswordOk";

const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: envLimit("PASSWORD_CHANGE_RATE_LIMIT_MAX", 5),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const user = (req as AuthRequest).user;
    return `tenant:${user?.tenantId ?? "none"}:user:${user?.userId ?? "none"}`;
  },
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.locals[CHANGE_PASSWORD_OK] === true,
  handler: (req, res) => {
    logger.warn(
      { userId: (req as AuthRequest).user?.userId, path: req.path },
      "Rate limit exceeded - change password",
    );
    res.status(429).json({
      success: false,
      error: "Too many attempts. Please wait 15 minutes and try again.",
    });
  },
});

// The super admin changes their own password here too (2026-12-07): same
// rules, but on the platform row, with no shop and no notice email.
const CHANGE_OWN_ROLES = [...SET_INITIAL_ROLES, "super_admin"];

router.post(
  "/change",
  authenticateJWT,
  requireRole(CHANGE_OWN_ROLES),
  (req: AuthRequest, res, next): void => {
    // Self-service only: a super admin acting as this user must never
    // change their password. Checked before the limiter and the body.
    if (req.user?.impersonatorId !== undefined) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
    next();
  },
  changePasswordLimiter,
  validateRequest(changeOwnPasswordSchema),
  async (req: AuthRequest, res): Promise<void> => {
    const tenantId = req.user?.tenantId;
    const userId = req.user?.userId;
    try {
      if (req.user?.role === "super_admin" && tenantId === null && userId) {
        const { currentPassword, newPassword } = req.body as {
          currentPassword: string;
          newPassword: string;
        };
        const changed = await runWithoutTenant(() =>
          getAuthService().changePlatformPassword(
            userId,
            currentPassword,
            newPassword,
            { keepSessionToken: req.user?.sessionToken ?? null },
          ),
        );
        const sessionsRevoked = changed.sessionsRevoked ?? 0;
        getAuditService().logAdminAction({
          actorUserId: userId,
          actorUsername: req.user.username,
          actorRole: req.user.role,
          targetTenantId: null,
          action: "update",
          entityType: "user",
          entityId: String(userId),
          summary: "Changed own password",
          metadata: { via: "change_own", sessions_revoked: sessionsRevoked },
        });
        res.locals[CHANGE_PASSWORD_OK] = true;
        const result: ChangeOwnPasswordResult = {
          sessionsRevoked,
          noticeSent: false,
        };
        res.json(createSuccessResponse(result));
        return;
      }
      if (tenantId === null || tenantId === undefined || !userId) {
        res.json(refusal(PASSWORD_RESET_CODES.NOT_FOUND, "User not found"));
        return;
      }
      const { currentPassword, newPassword } = req.body as {
        currentPassword: string;
        newPassword: string;
      };
      const changed = await getAuthService().changePassword(
        userId,
        currentPassword,
        newPassword,
        { keepSessionToken: req.user?.sessionToken ?? null },
      );
      const now = new Date().toISOString();
      const noticeSent = getPasswordResetService().notifyPasswordChanged({
        tenantId,
        userId,
        now,
        emailConfigured: isEmailConfigured(),
        supportEmail: resolveSupportEmail(),
      });
      const sessionsRevoked = changed.sessionsRevoked ?? 0;
      auditRest(req, {
        action: "update",
        entity_type: "user",
        entity_id: String(userId),
        summary: "Changed own password",
        metadata: { via: "change_own", sessions_revoked: sessionsRevoked },
      });
      res.locals[CHANGE_PASSWORD_OK] = true;
      const result: ChangeOwnPasswordResult = { sessionsRevoked, noticeSent };
      res.json(createSuccessResponse(result));
    } catch (error) {
      if (isAppError(error) && error.isOperational) {
        res.json(refusal(error.code, error.message));
        return;
      }
      logger.error({ error, userId }, "Change own password failed");
      res
        .status(500)
        .json(
          refusal(ErrorCodes.INTERNAL_ERROR, "Failed to change the password"),
        );
    }
  },
);

// =============================================================================
// POST /send/:userId — the shop admin emails a user a reset link (LIRA-276)
// =============================================================================
//
// The shop and the actor come from the JWT, never the body. The target must
// be an ACTIVE user of the admin's own shop with a VERIFIED email.
router.post(
  "/send/:userId",
  authenticateJWT,
  requireRole(["admin"]),
  validateUserIdParam,
  (req: AuthRequest, res): void => {
    const userId = Number(req.params.userId);
    const tenantId = req.user?.tenantId;
    try {
      if (tenantId === null || tenantId === undefined) {
        res.json(refusal(PASSWORD_RESET_CODES.NOT_FOUND, "User not found"));
        return;
      }
      const result = getPasswordResetService().sendForUser({
        ...mailOptions(new Date().toISOString()),
        tenantId,
        userId,
      });
      auditRest(req, {
        action: "update",
        entity_type: "user",
        entity_id: String(userId),
        summary: "Sent a password reset link",
        metadata: { via: "password_reset_link" },
      });
      res.json(createSuccessResponse(result));
    } catch (error) {
      if (isAppError(error) && error.isOperational) {
        res.json(refusal(error.code, error.message));
        return;
      }
      logger.error({ error, userId }, "Send password reset link failed");
      res
        .status(500)
        .json(
          refusal(ErrorCodes.INTERNAL_ERROR, "Failed to send the reset link"),
        );
    }
  },
);

export default router;
