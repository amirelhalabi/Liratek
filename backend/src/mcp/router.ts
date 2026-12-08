/**
 * LIRA-415 T019 — everything ChatGPT reaches on `api.liratek.shop`:
 * `/mcp`, `/oauth/*` and the ChatGPT `/.well-known/*` documents.
 *
 * Mounted in server.ts BEFORE `apiLimiter`, `supportReadOnly`,
 * `invalidateOnMutation` and the trial / subscription gates: the shop comes
 * from the verified token's own connection row, never from the request
 * host, and none of those `/api` gates may run on a ChatGPT call (a lapsed
 * trial must not leak an "upgrade" message into a tool answer).
 *
 * Behind `CHATGPT_APP_ENABLED` (read per request): while it is off, every
 * route here answers 404.
 *
 * `/mcp`: gate → `mcpAuth` (ltc_ only) → `chatgptLimiter` (60/min per shop)
 * → the MCP handler. GET and DELETE answer 405 (stateless server, no SSE
 * stream, no sessions).
 *
 * The OAuth routes and discovery documents (`api/oauth.ts`, T029) are
 * mounted here too, after the gate, so with the switch on they answer
 * before any app-wide `/api` gate could see them.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { getChatGptAppConfig } from "@liratek/core";
import { mcpAuth } from "./auth.js";
import { mcpHandler } from "./server.js";
import { chatgptLimiter } from "../middleware/rateLimit.js";
import { oauthRouter } from "../api/oauth.js";

/** 404 unless CHATGPT_APP_ENABLED is on. */
export function chatgptAppGate(_req: Request, res: Response, next: NextFunction): void {
  if (!getChatGptAppConfig().enabled) {
    res.status(404).json({});
    return;
  }
  next();
}

export const CHATGPT_GATED_PATHS = [
  "/mcp",
  "/oauth",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-authorization-server",
  "/.well-known/openai-apps-challenge",
] as const;

export const chatgptRouter = Router();

chatgptRouter.use([...CHATGPT_GATED_PATHS], chatgptAppGate);

chatgptRouter.use(oauthRouter);

chatgptRouter.post("/mcp", mcpAuth, chatgptLimiter, mcpHandler);
chatgptRouter.all("/mcp", (_req, res) => {
  res.setHeader("Allow", "POST");
  res.status(405).json({});
});
