import { z } from "zod";
import { HEALTH_CHECK_IDS } from "../constants/platformHealth.js";

/**
 * LIRA-412 superadmin health routes (`backend/src/api/adminHealth.ts`,
 * contracts/admin-health.md). A leaf (zod + the pure check list), so the
 * frontend adapter can derive its types from it (rule 21).
 */

export const healthCheckParamsSchema = z.object({
  checkId: z.enum(HEALTH_CHECK_IDS),
});
export type HealthCheckParams = z.infer<typeof healthCheckParamsSchema>;

/** `?days=` — the service caps it at 7 (FR-007); default 7. */
export const healthHistoryQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).optional(),
});
export type HealthHistoryQuery = z.input<typeof healthHistoryQuerySchema>;

/** "Check now" takes no body: absent reads as `{}`, anything else is refused. */
export const healthRunBodySchema = z.object({}).strict().default({});
/** The "Check now" body as the frontend sends it (`{}`), derived from the
 *  schema (rule 21). */
export type HealthRunBody = z.input<typeof healthRunBodySchema>;
