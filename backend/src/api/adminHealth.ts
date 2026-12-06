/**
 * LIRA-412 — superadmin platform health routes (contracts/admin-health.md),
 * mounted at `/api/admin/health` INSIDE the admin router, after its
 * `authenticateJWT + requireSuperAdmin`; `requireSuperAdmin` is repeated
 * here so the guard survives a future re-mount (it only reads `req.user`).
 * Web-only by design (plan: Constitution exception I, no desktop panel).
 * Already covered by the support-key deny prefix `/api/admin`.
 *
 *   GET  /                      every card + the overall line (stored only)
 *   GET  /trends                every card's 7-day strip + 24-hour line (charts)
 *   GET  /:checkId/history      ?days= (≤ 7), newest first
 *   POST /:checkId/run          "Check now": once a minute per check
 *   GET  /alerts                phone alerts: set up or not, last send
 *   POST /alerts/test           "Send test alert" to the owner's WhatsApp
 *
 * Every answer is HTTP 200 + `{ success, data?, error?, code? }` (rule 19c).
 * Grading, the stale rule and the cooldown live in core's
 * `PlatformHealthService` (rule 13); the page never triggers an outside call
 * except through "Check now".
 */
import express from "express";
import {
  getPlatformHealthService,
  healthCheckParamsSchema,
  healthHistoryQuerySchema,
  healthRunBodySchema,
  type HealthCheckId,
} from "@liratek/core";
import { getHealthAlerter } from "../health/alerts.js";
import { requireSuperAdmin } from "../middleware/auth.js";
import { validateRequest } from "../middleware/validation.js";
import { logger } from "../server.js";

const router = express.Router();
router.use(requireSuperAdmin);

/** `:checkId` as a known check id, or answer UNKNOWN_CHECK and return null. */
function checkIdOf(req: express.Request, res: express.Response): HealthCheckId | null {
  const parsed = healthCheckParamsSchema.safeParse(req.params);
  if (!parsed.success) {
    res.json({ success: false, code: "UNKNOWN_CHECK", error: "Unknown health check" });
    return null;
  }
  return parsed.data.checkId;
}

function failed(res: express.Response, route: string, error: unknown): void {
  logger.error({ error }, `${route} failed`);
  res.json({ success: false, code: "INTERNAL_ERROR", error: "Health could not be read" });
}

router.get("/", (_req, res) => {
  try {
    res.json({ success: true, data: getPlatformHealthService().summary(new Date().toISOString()) });
  } catch (error) {
    failed(res, "GET /api/admin/health", error);
  }
});

// Static path before the `/:checkId` routes.
router.get("/trends", (_req, res) => {
  try {
    res.json({ success: true, data: getPlatformHealthService().trends(new Date().toISOString()) });
  } catch (error) {
    failed(res, "GET /api/admin/health/trends", error);
  }
});

// Phone alerts (health/alerts.ts). Static paths before `/:checkId`.
router.get("/alerts", (_req, res) => {
  try {
    res.json({ success: true, data: getHealthAlerter().status() });
  } catch (error) {
    failed(res, "GET /api/admin/health/alerts", error);
  }
});

router.post("/alerts/test", async (_req, res) => {
  try {
    const result = await getHealthAlerter().sendTest();
    if (result.success) {
      res.json({ success: true, data: { messageId: result.messageId ?? null } });
    } else {
      res.json({ success: false, code: "ALERT_NOT_SENT", error: result.error ?? "The test alert was not sent" });
    }
  } catch (error) {
    failed(res, "POST /api/admin/health/alerts/test", error);
  }
});

router.get("/:checkId/history", (req, res) => {
  const checkId = checkIdOf(req, res);
  if (checkId === null) return;
  const query = healthHistoryQuerySchema.safeParse(req.query);
  if (!query.success) {
    res.json({ success: false, code: "VALIDATION_ERROR", error: "days must be a whole number of days" });
    return;
  }
  try {
    const now = new Date().toISOString();
    res.json({ success: true, data: getPlatformHealthService().history(checkId, query.data.days ?? 7, now) });
  } catch (error) {
    failed(res, "GET /api/admin/health/:checkId/history", error);
  }
});

router.post("/:checkId/run", validateRequest(healthRunBodySchema), async (req, res) => {
  const checkId = checkIdOf(req, res);
  if (checkId === null) return;
  try {
    // Loaded on first use: the runner wires the database file paths
    // (connection.ts), which every other importer of the admin router —
    // and its many tests — has no reason to load.
    const runner = await import("../health/platformHealthRunner.js");
    if (!runner.healthChecksEnabledOnThisServer()) {
      res.json({ success: false, code: "CHECKS_OFF", error: "Health checks are off on this server" });
      return;
    }
    const claim = getPlatformHealthService().claimManualRun(checkId, new Date().toISOString());
    if (!claim.ok) {
      res.json({
        success: false,
        code: "TOO_SOON",
        error: `Try again in ${claim.retryAfterSeconds} s`,
        retryAfterSeconds: claim.retryAfterSeconds,
      });
      return;
    }
    const [view] = await runner.runPlatformHealthChecks([checkId], "manual");
    if (!view) {
      res.json({ success: false, code: "INTERNAL_ERROR", error: "The result could not be stored" });
      return;
    }
    res.json({ success: true, data: view });
  } catch (error) {
    failed(res, "POST /api/admin/health/:checkId/run", error);
  }
});

export default router;
