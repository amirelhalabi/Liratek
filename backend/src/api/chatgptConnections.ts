/**
 * LIRA-415 US6 — the shop's Settings › ChatGPT routes
 * (specs/415-chatgpt-app/contracts/shop-settings-api.md). Web-only by
 * nature: desktop shops have no ChatGPT connection, so there is no IPC
 * handler (same exception as LIRA-411's support access).
 *
 *   GET  /api/chatgpt-connections                 { success, data: { connections, available } }
 *   GET  /api/chatgpt-connections/calls?limit=100 { success, data: { calls } }  (US7)
 *   POST /api/chatgpt-connections/:id/disconnect  { success } | { success:false, code, error }
 *
 * authenticateJWT → refuseSupportCaller → requireRole(["admin"]). The shop
 * and the actor come from the JWT, never the body. Envelope with HTTP 200
 * even on failure (rule 19c). Disconnect takes an `Idempotency-Key` like
 * other web writes (LIRA-401). The service comes from the MCP layer's
 * accessor, so /mcp and these routes always share one instance.
 */
import express from "express";
import {
  chatgptCallsQuerySchema,
  chatgptConnectionIdParamsSchema,
  disconnectChatGptConnectionSchema,
  getChatGptAppConfig,
  type ChatGptCallsList,
  type ChatGptConnectionsView,
} from "@liratek/core";
import { authenticateJWT, refuseSupportCaller, requireRole } from "../middleware/auth.js";
import { validateRequest } from "../middleware/validation.js";
import { sendIdempotent } from "../middleware/idempotency.js";
import { chatgptConnectionService } from "../mcp/auth.js";
import { logger } from "../server.js";

const router = express.Router();

router.use(authenticateJWT, refuseSupportCaller, requireRole(["admin"]));

router.get("/", (req, res) => {
  try {
    const tenantId = req.user!.tenantId;
    if (tenantId === null) {
      res.json({ success: false, code: "NO_WEB_SHOP", error: "Not a shop account" });
      return;
    }
    const data: ChatGptConnectionsView = {
      ...chatgptConnectionService().listForShop(tenantId),
      available: getChatGptAppConfig().enabled,
    };
    res.json({ success: true, data });
  } catch (error) {
    logger.error({ error }, "GET /api/chatgpt-connections failed");
    res.json({ success: false, code: "INTERNAL_ERROR", error: "Could not load ChatGPT connections" });
  }
});

// US7 — Recent questions. A static path, so it sits before the `/:id` routes.
router.get("/calls", (req, res) => {
  try {
    const tenantId = req.user!.tenantId;
    if (tenantId === null) {
      res.json({ success: false, code: "NO_WEB_SHOP", error: "Not a shop account" });
      return;
    }
    const query = chatgptCallsQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.json({ success: false, code: "VALIDATION_ERROR", error: "limit must be 1 to 100" });
      return;
    }
    const data: ChatGptCallsList = chatgptConnectionService().listCalls(tenantId, query.data.limit);
    res.json({ success: true, data });
  } catch (error) {
    logger.error({ error }, "GET /api/chatgpt-connections/calls failed");
    res.json({ success: false, code: "INTERNAL_ERROR", error: "Could not load recent questions" });
  }
});

router.post("/:id/disconnect", validateRequest(disconnectChatGptConnectionSchema), (req, res) => {
  try {
    const user = req.user!;
    if (user.tenantId === null) {
      res.json({ success: false, code: "NO_WEB_SHOP", error: "Not a shop account" });
      return;
    }
    const params = chatgptConnectionIdParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.json({ success: false, code: "NOT_FOUND", error: "Connection not found" });
      return;
    }
    const tenantId = user.tenantId;
    sendIdempotent(req, res, () =>
      chatgptConnectionService().disconnectByShop(tenantId, params.data.id, user.userId),
    );
  } catch (error) {
    logger.error({ error }, "POST /api/chatgpt-connections/:id/disconnect failed");
    res.json({ success: false, code: "INTERNAL_ERROR", error: "Could not disconnect ChatGPT" });
  }
});

export default router;
