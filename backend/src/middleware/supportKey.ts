/**
 * LIRA-411 — the read-only support key on shop REST routes
 * (contracts/support-key-header.md, research R1/R2/R6).
 *
 * A request carries `X-LiraTek-Support-Key: lts_<tenantId>_<keyId>_<secret>`
 * instead of a Bearer token. Shared plumbing for the three places that look
 * at it, all in ONE request:
 *
 *   1. `apiLimiter` — its own rate-limit bucket `support:<tenant>:<keyId>`;
 *   2. `supportReadOnly` (app-wide, before every router) — refuses every
 *      write and every deny-listed read, verifies the key and RECORDS the
 *      call (the only place that records, so one request = one row);
 *   3. `authenticateJWT` — sets `req.user` to the shop's first active admin
 *      with a `support` marker and runs the rest in the shop's tenant scope.
 *
 * The key is verified once per request (memoised on the request object)
 * and recorded at most once. The tenant always comes from the key's own
 * row; when host tenancy is on, the request's host must name that same shop.
 */
import type { Request, Response } from "express";
import {
  SUPPORT_KEY_HEADER,
  SupportKeyService,
  getSupportKeyService,
  type SupportVerifyResult,
} from "@liratek/core";
// Deliberately imports nothing from auth.ts / rateLimit.ts: both import
// this module, and a cycle would leave one half-initialised at load.
import { isHostTenancyActive, resolveTenantHost } from "./tenantHost.js";

export { SUPPORT_KEY_HEADER };

let serviceOverride: SupportKeyService | null = null;

/** The service the middleware uses (tests inject one with a fake repo). */
export function supportKeyService(): SupportKeyService {
  return serviceOverride ?? getSupportKeyService();
}

export function setSupportKeyServiceForTests(svc: SupportKeyService | null): void {
  serviceOverride = svc;
}

/** True when the request carries the support header at all (any value). */
export function hasSupportKeyHeader(req: Pick<Request, "headers">): boolean {
  return req.headers[SUPPORT_KEY_HEADER] !== undefined;
}

function supportKeyHeader(req: Pick<Request, "headers">): string | undefined {
  const v = req.headers[SUPPORT_KEY_HEADER];
  return typeof v === "string" ? v : undefined;
}

export function hasBearer(req: Pick<Request, "headers">): boolean {
  const h = req.headers.authorization;
  return typeof h === "string" && h.startsWith("Bearer ");
}

/**
 * The shop the request's host names, for the "same shop" check: a tenant
 * id; -1 on the platform host or an unknown subdomain (never matches a
 * key); undefined when host tenancy is off (the key's own shop decides).
 */
function expectedTenantFromHost(req: Request): number | undefined {
  const host = resolveTenantHost(req);
  if (!isHostTenancyActive(host)) return undefined;
  return host.kind === "tenant" ? host.tenant.id : -1;
}

const verified = new WeakMap<Request, SupportVerifyResult>();
const recorded = new WeakSet<Request>();

/** Verify the request's support key — once per request. Never throws. */
export function verifySupportRequest(req: Request): SupportVerifyResult {
  const cached = verified.get(req);
  if (cached) return cached;
  let result: SupportVerifyResult;
  try {
    const expected = expectedTenantFromHost(req);
    result = supportKeyService().verify(
      supportKeyHeader(req),
      expected === undefined ? {} : { expectedTenantId: expected },
    );
  } catch {
    result = {
      ok: false,
      code: "INVALID_SUPPORT_KEY",
      error: "This support key is not valid for this shop",
      supportKeyId: null,
      tenantId: null,
    };
  }
  verified.set(req, result);
  return result;
}

/** Record the request against its key row — at most once per request. */
export function recordSupportCallOnce(
  req: Request,
  v: SupportVerifyResult,
  allowed: boolean,
  refusalCode: string | null,
): void {
  if (recorded.has(req)) return;
  const { supportKeyId, tenantId } = v;
  if (supportKeyId === null || tenantId === null) return;
  recorded.add(req);
  supportKeyService().recordCall({
    supportKeyId,
    tenantId,
    method: req.method,
    path: (req.originalUrl || req.url).split("?")[0] ?? "",
    allowed,
    refusalCode,
  });
}

/** The IPC-identical refusal envelope, HTTP 200 (rule 19c). */
export function sendSupportRefusal(res: Response, code: string, error: string): void {
  res.status(200).json({ success: false, code, error });
}

/** Rate-limit bucket for a VERIFIED support key with no Bearer, else null. */
export function supportRateLimitIdentity(req: Request): string | null {
  if (!hasSupportKeyHeader(req) || hasBearer(req)) return null;
  const v = verifySupportRequest(req);
  return v.ok ? `support:${v.tenantId}:${v.keyId}` : null;
}
