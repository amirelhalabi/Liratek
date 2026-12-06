/**
 * LIRA-412 phase 2 — superadmin "Costs this month", mounted at
 * `/api/admin/costs` INSIDE the admin router (after its authenticateJWT +
 * requireSuperAdmin); `requireSuperAdmin` is repeated here so the guard
 * survives a re-mount. Web-only, like the health routes.
 *
 *   GET /             the cached summary (one hour)
 *   GET /?refresh=1   read the services again now
 *
 * HTTP 200 + `{ success, data?, error?, code? }` (rule 19c).
 */
import express from "express";
import { requireSuperAdmin } from "../middleware/auth.js";
import { getCostsReader } from "../health/costs/index.js";
import { logger } from "../server.js";

const router = express.Router();
router.use(requireSuperAdmin);

router.get("/", async (req, res) => {
  try {
    const data = await getCostsReader().read({
      refresh: req.query.refresh === "1",
    });
    res.json({ success: true, data });
  } catch (error) {
    logger.error({ error }, "GET /api/admin/costs failed");
    res.json({
      success: false,
      code: "INTERNAL_ERROR",
      error: "Costs could not be read",
    });
  }
});

export default router;
