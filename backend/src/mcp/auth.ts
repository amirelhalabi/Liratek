/**
 * LIRA-415 T016 — who may call `/mcp` (contracts/mcp-tools.md, research R3).
 *
 * `Authorization: Bearer ltc_…` only. The token is checked by core's
 * `ChatGptConnectionService.verifyAccessToken`, which re-checks the
 * connection, the shop, the connecting admin and the 90-day idle rule on
 * EVERY request. Anything else — no header, a LiraTek session JWT, a refresh
 * token, a support key — is refused with 401 and a `WWW-Authenticate`
 * header that points ChatGPT at the protected-resource metadata and an empty
 * JSON body (no LiraTek error details).
 *
 * A `refused` call row is written ONLY when the token matched a connection
 * (orchestrator decision, LIRA-415 Phase 3): an unknown or malformed token
 * is logged as a warning (never the token text) and leaves no row, so
 * anonymous traffic cannot grow `chatgpt_calls`.
 *
 * The shop always comes from the token's own connection row, never from the
 * request host or body: `req.chatgpt.tenantId` is set here and nowhere else.
 */
import type { NextFunction, Request, Response } from "express";
import {
  ChatGptConnectionService,
  chatgptLogger,
  getChatGptAppConfig,
  getChatGptConnectionService,
  type ChatGptLocale,
} from "@liratek/core";

export interface ChatGptRequestContext {
  connectionId: number;
  tenantId: number;
  userId: number;
  locale: ChatGptLocale;
}

declare module "express-serve-static-core" {
  interface Request {
    /** Set only by `mcpAuth` after a verified `ltc_` access token. */
    chatgpt?: ChatGptRequestContext;
  }
}

let serviceOverride: ChatGptConnectionService | null = null;

/** The service the MCP layer uses (tests inject one with a fake repo). */
export function chatgptConnectionService(): ChatGptConnectionService {
  return serviceOverride ?? getChatGptConnectionService();
}

export function setChatGptConnectionServiceForTests(
  svc: ChatGptConnectionService | null,
): void {
  serviceOverride = svc;
}

/** The protected-resource metadata URL a 401 points at. */
export function resourceMetadataUrl(): string {
  return `${getChatGptAppConfig().oauthIssuer}/.well-known/oauth-protected-resource/mcp`;
}

/** The 401 every refused /mcp request gets. */
export function sendMcpUnauthorized(res: Response): void {
  res.setHeader(
    "WWW-Authenticate",
    `Bearer resource_metadata="${resourceMetadataUrl()}", error="invalid_token"`,
  );
  res.status(401).json({});
}

function bearerToken(req: Request): string | null {
  const h = req.headers.authorization;
  if (typeof h !== "string" || !h.startsWith("Bearer ")) return null;
  return h.slice(7).trim();
}

export function mcpAuth(req: Request, res: Response, next: NextFunction): void {
  const started = Date.now();
  const svc = chatgptConnectionService();
  // verifyAccessToken refuses anything without the `ltc_` prefix before any
  // lookup, so a session JWT never reaches the token table.
  const result = svc.verifyAccessToken(bearerToken(req));
  if (!result.ok) {
    if (result.connectionId === null) {
      chatgptLogger.warn(
        { reason: result.reason, hasBearer: bearerToken(req) !== null },
        "chatgpt /mcp refused an unknown token",
      );
      sendMcpUnauthorized(res);
      return;
    }
    svc.recordCall({
      connectionId: result.connectionId,
      tenantId: result.tenantId,
      tool: "-",
      subject: null,
      outcome: "refused",
      reason: result.reason,
      durationMs: Date.now() - started,
    });
    sendMcpUnauthorized(res);
    return;
  }
  req.chatgpt = {
    connectionId: result.connectionId,
    tenantId: result.tenantId,
    userId: result.userId,
    locale: result.locale,
  };
  next();
}
