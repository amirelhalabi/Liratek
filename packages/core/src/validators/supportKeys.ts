import { z } from "zod";

/**
 * LIRA-411 read-only support key — the request/response contracts of
 * `backend/src/api/admin.ts` (superadmin `/tenants/:id/support-key*`) and
 * `backend/src/api/supportAccess.ts` (shop admin `/support-access*`).
 * See `specs/411-support-read-only-key/contracts/`.
 *
 * A leaf: imports only zod, so `browser.ts` can re-export it (rule 29) and
 * the frontend adapter derives its payload types from it (rule 21). Key
 * parsing and hashing (Node `crypto`) live in the server-only
 * `services/supportKeyFormat.ts`, never here.
 */

/** The header a support-key request carries (contracts/support-key-header.md). */
export const SUPPORT_KEY_HEADER = "x-liratek-support-key";

/** Shop audit actions written by the support-key feature (data-model.md).
 *  Here, not in the server-only service, so the frontend Audit Log labels
 *  them from the same names (rule 14). */
export const SUPPORT_AUDIT_ACTIONS = {
  created: "SUPPORT_KEY_CREATED",
  renewed: "SUPPORT_KEY_RENEWED",
  revoked: "SUPPORT_KEY_REVOKED",
  switchedOff: "SUPPORT_KEY_SWITCHED_OFF",
  read: "SUPPORT_ACCESS_READ",
} as const;

/** Refusal codes a support-key request can get back. */
export const SUPPORT_KEY_REFUSAL_CODES = [
  "INVALID_SUPPORT_KEY",
  "SUPPORT_EXPIRED",
  "SUPPORT_OFF",
  "SUPPORT_SHOP_INACTIVE",
  "SUPPORT_READ_ONLY",
  "SUPPORT_DENIED_PATH",
  "SUPPORT_NO_ADMIN",
] as const;
export type SupportKeyRefusalCode = (typeof SUPPORT_KEY_REFUSAL_CODES)[number];

/** Stored status of a key row. `expired` is derived (`expires_at <= now`). */
export const supportKeyStoredStatusSchema = z.enum([
  "active",
  "revoked",
  "switched_off",
]);
export type SupportKeyStoredStatus = z.infer<
  typeof supportKeyStoredStatusSchema
>;

/** Status as the superadmin panel shows it. */
export const supportKeyStatusSchema = z.enum([
  "active",
  "expired",
  "revoked",
  "switched_off",
  "none",
]);
export type SupportKeyStatus = z.infer<typeof supportKeyStatusSchema>;

export const supportKeyEndedByKindSchema = z.enum([
  "superadmin",
  "shop_admin",
  "replaced",
]);
export type SupportKeyEndedByKind = z.infer<typeof supportKeyEndedByKindSchema>;

// =============================================================================
// Superadmin routes — /api/admin/tenants/:id/support-key[/renew|/revoke]
// =============================================================================

/** `:id` path param of every superadmin support-key route. */
export const supportKeyTenantParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});
export type SupportKeyTenantParams = z.infer<
  typeof supportKeyTenantParamsSchema
>;
export type SupportKeyTenantParamsPayload = z.input<
  typeof supportKeyTenantParamsSchema
>;

/**
 * POST create / renew / revoke take no body: an absent body reads as `{}`,
 * any field sent is refused (HTTP 200 envelope via validateRequest).
 */
export const supportKeyEmptyBodySchema = z.object({}).strict().default({});
export type SupportKeyEmptyBodyPayload = z.input<
  typeof supportKeyEmptyBodySchema
>;

export const supportKeyCallSchema = z.object({
  at: z.string(),
  method: z.string(),
  path: z.string(),
  allowed: z.boolean(),
  refusalCode: z.string().nullable(),
});
export type SupportKeyCall = z.infer<typeof supportKeyCallSchema>;

/** GET /api/admin/tenants/:id/support-key — `data`. */
export const supportKeyAdminStatusSchema = z.object({
  status: supportKeyStatusSchema,
  expiresAt: z.string().nullable(),
  createdAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  endedByKind: supportKeyEndedByKindSchema.nullable(),
  recentCalls: z.array(supportKeyCallSchema),
});
export type SupportKeyAdminStatus = z.infer<typeof supportKeyAdminStatusSchema>;

/** POST /api/admin/tenants/:id/support-key — `data` (full key, ONCE). */
export const supportKeyCreatedSchema = z.object({
  key: z.string(),
  expiresAt: z.string(),
});
export type SupportKeyCreated = z.infer<typeof supportKeyCreatedSchema>;

/** POST …/renew — `data`. */
export const supportKeyRenewedSchema = z.object({
  expiresAt: z.string(),
});
export type SupportKeyRenewed = z.infer<typeof supportKeyRenewedSchema>;

/** Per-row summary on the superadmin tenants list. */
export const supportAccessSummarySchema = z.object({
  status: supportKeyStatusSchema,
  expiresAt: z.string().nullable(),
});
export type SupportAccessSummary = z.infer<typeof supportAccessSummarySchema>;

// =============================================================================
// Shop admin routes — /api/support-access[/switch-off]
// =============================================================================

/** GET /api/support-access — raw read shape. */
export const shopSupportAccessSchema = z.object({
  status: z.enum(["on", "off"]),
  expiresAt: z.string().nullable().optional(),
  lastUsedAt: z.string().nullable().optional(),
});
export type ShopSupportAccess = z.infer<typeof shopSupportAccessSchema>;

/** POST /api/support-access/switch-off — no body (absent reads as `{}`). */
export const switchOffSupportAccessSchema = z.object({}).strict().default({});
export type SwitchOffSupportAccessInput = z.infer<
  typeof switchOffSupportAccessSchema
>;
export type SwitchOffSupportAccessPayload = z.input<
  typeof switchOffSupportAccessSchema
>;
