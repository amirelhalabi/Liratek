/**
 * LIRA-411 — the support key can only read (FR-008, FR-009, research R2/R3).
 *
 * Mounted app-wide in server.ts right after `apiLimiter` and BEFORE
 * `invalidateOnMutation`, `requireOpenTrial`, `requireWritableSubscription`
 * and every router, so it runs before any shop logic and covers routes that
 * forgot their own auth. When a request carries `X-LiraTek-Support-Key`:
 *
 *   1. any method other than GET/HEAD → SUPPORT_READ_ONLY — even when a
 *      Bearer token comes with it (FR-008: "every request with a key that
 *      would change data"; the shop's own app never sends the header);
 *   2. a deny-listed path (GET and HEAD alike: Express answers HEAD with the
 *      GET handler) → SUPPORT_DENIED_PATH;
 *   3. with a Bearer token the key is ignored from here on (spec edge case:
 *      the user login decides) and the request continues untouched;
 *   4. otherwise the key is verified; a refusal answers its code, a valid key
 *      continues to the router, whose `authenticateJWT` acts as the shop's
 *      first admin.
 *
 * Every outcome is recorded once against the key row, when one matched.
 * Refusals are HTTP 200 + `{ success:false, code, error }` (rule 19c).
 */
import type { NextFunction, Request, Response } from "express";
import { SUPPORT_REFUSAL_MESSAGES } from "@liratek/core";
import {
  hasBearer,
  hasSupportKeyHeader,
  recordSupportCallOnce,
  sendSupportRefusal,
  verifySupportRequest,
} from "./supportKey.js";

export interface SupportDeniedPath {
  /** `prefix`: the path itself and everything under it. `exact`: only it. */
  kind: "prefix" | "exact";
  /** Lower-case, no trailing slash. */
  path: string;
  reason: string;
}

/**
 * Reads a support key may never make — THE one list (research R3, T002/T003
 * inventory 2026-12-06). Add a path here when a new GET is sensitive or
 * writes as a side effect.
 */
export const SUPPORT_DENIED_PATHS: readonly SupportDeniedPath[] = [
  { kind: "prefix", path: "/api/admin", reason: "superadmin panel (platform-wide tenants, invites, subscriptions)" },
  { kind: "prefix", path: "/api/auth", reason: "sign-in, sessions and signed-in devices, Google sign-in (callback writes)" },
  { kind: "prefix", path: "/api/mobile", reason: "phone app sign-in" },
  { kind: "prefix", path: "/api/offline", reason: "paired PCs, offline review payloads, full-shop snapshot (writes)" },
  { kind: "prefix", path: "/api/password-reset", reason: "password reset" },
  { kind: "prefix", path: "/api/user-invitations", reason: "invite links, emails and roles" },
  { kind: "prefix", path: "/api/user-email", reason: "every user's email and verification state" },
  { kind: "prefix", path: "/api/backup", reason: "full shop backup download (VACUUM INTO + audit row)" },
  { kind: "prefix", path: "/api/restore", reason: "restore points and restore tooling" },
  { kind: "prefix", path: "/api/database", reason: "database reset tooling" },
  { kind: "prefix", path: "/api/subscription", reason: "licence key lookup and subscription" },
  { kind: "prefix", path: "/api/whatsapp", reason: "WhatsApp integration (API token)" },
  { kind: "prefix", path: "/api/settings", reason: "secret settings: the live WhatsApp API key is returned to admins" },
  { kind: "prefix", path: "/api/reports/backups", reason: "backup listing" },
  { kind: "prefix", path: "/api/reports/backup", reason: "backup tooling" },
  { kind: "prefix", path: "/api/reports/restore", reason: "restore tooling" },
  { kind: "prefix", path: "/api/support-access", reason: "the shop's own support-access switch" },
  { kind: "prefix", path: "/api/chatgpt-connections", reason: "LIRA-415: who connected ChatGPT, and the shop's ChatGPT call record" },
  { kind: "exact", path: "/api/loto/checkpoints/scheduled", reason: "GET that books a real loto checkpoint (createScheduledCheckpoint)" },
];

/**
 * The path as Express routes it: decoded, lower-case (routing is
 * case-insensitive), repeated slashes collapsed, no trailing slash. Null
 * when it cannot be decoded — treated as denied.
 */
export function normalizeSupportPath(rawPath: string): string | null {
  let p: string;
  try {
    p = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  p = p.toLowerCase().replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p;
}

export function isSupportDeniedPath(rawPath: string): boolean {
  const p = normalizeSupportPath(rawPath);
  if (p === null) return true;
  return SUPPORT_DENIED_PATHS.some((d) =>
    d.kind === "exact" ? p === d.path : p === d.path || p.startsWith(`${d.path}/`),
  );
}

const READ_METHODS = new Set(["GET", "HEAD"]);

/**
 * The method/path refusal for a support-key request, or null when the gate
 * would let it through. Shared with `authenticateJWT` (defence in depth for
 * an app that forgot to mount the gate).
 */
export function supportGateRefusal(
  req: Pick<Request, "method" | "originalUrl" | "url">,
): "SUPPORT_READ_ONLY" | "SUPPORT_DENIED_PATH" | null {
  if (!READ_METHODS.has(req.method.toUpperCase())) return "SUPPORT_READ_ONLY";
  const path = (req.originalUrl || req.url).split("?")[0] ?? "";
  return isSupportDeniedPath(path) ? "SUPPORT_DENIED_PATH" : null;
}

export function supportReadOnly(req: Request, res: Response, next: NextFunction): void {
  if (!hasSupportKeyHeader(req)) {
    next();
    return;
  }
  const refusal = supportGateRefusal(req);
  if (refusal) {
    recordSupportCallOnce(req, verifySupportRequest(req), false, refusal);
    sendSupportRefusal(res, refusal, SUPPORT_REFUSAL_MESSAGES[refusal]);
    return;
  }
  if (hasBearer(req)) {
    next();
    return;
  }
  const v = verifySupportRequest(req);
  if (!v.ok) {
    recordSupportCallOnce(req, v, false, v.code);
    sendSupportRefusal(res, v.code, v.error);
    return;
  }
  recordSupportCallOnce(req, v, true, null);
  next();
}
