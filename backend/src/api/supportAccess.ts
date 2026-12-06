/**
 * LIRA-411 — the shop admin's support-access switch
 * (contracts/shop-support-access.md). Web-only by nature (constitution
 * exception: the key authenticates REST; desktop shops have no server data).
 *
 *   GET  /api/support-access             { status: "on"|"off", expiresAt?, lastUsedAt? }
 *   POST /api/support-access/switch-off  {}  — NO_ACTIVE_KEY when already off
 *
 * authenticateJWT → refuseSupportCaller → requireRole(["admin"]): a support
 * key can never read or flip its own switch (the app-wide gate also
 * deny-lists this prefix). The shop and actor come from the JWT, never the
 * body. Envelope: HTTP 200 + `{ success, data?, error?, code? }`. The
 * switch-off is allowed for an ended trial (requireOpenTrial allowlist): it
 * only removes access.
 */
import express from "express";
import {
  getSupportKeyService,
  switchOffSupportAccessSchema,
} from "@liratek/core";
import { authenticateJWT, refuseSupportCaller, requireRole } from "../middleware/auth.js";
import { validateRequest } from "../middleware/validation.js";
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
    res.json({ success: true, data: getSupportKeyService().shopView(tenantId) });
  } catch (error) {
    logger.error({ error }, "GET /api/support-access failed");
    res.json({ success: false, code: "INTERNAL_ERROR", error: "Could not load support access" });
  }
});

router.post("/switch-off", validateRequest(switchOffSupportAccessSchema), (req, res) => {
  try {
    const user = req.user!;
    if (user.tenantId === null) {
      res.json({ success: false, code: "NO_WEB_SHOP", error: "Not a shop account" });
      return;
    }
    res.json(
      getSupportKeyService().switchOff(user.tenantId, {
        userId: user.userId,
        username: user.username,
        role: user.role,
      }),
    );
  } catch (error) {
    logger.error({ error }, "POST /api/support-access/switch-off failed");
    res.json({ success: false, code: "INTERNAL_ERROR", error: "Could not switch support access off" });
  }
});

export default router;
