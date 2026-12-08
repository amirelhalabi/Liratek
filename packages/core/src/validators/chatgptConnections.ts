import { z } from "zod";

/**
 * LIRA-415 US6 — the shop's Settings › ChatGPT routes
 * (specs/415-chatgpt-app/contracts/shop-settings-api.md):
 *
 *   GET  /api/chatgpt-connections                 → { connections: [...] }
 *   POST /api/chatgpt-connections/:id/disconnect  → { success, error? }
 *
 * A leaf: imports only zod, so `browser.ts` can re-export it (rule 29) and
 * the frontend adapter derives its types from it (rule 21).
 */

export const chatgptConnectionStatusSchema = z.enum([
  "active",
  "disconnected",
  "ended",
  "expired",
]);

/** One row of the Settings list. Never carries tokens, hashes or client ids. */
export const chatgptConnectionSummarySchema = z.object({
  id: z.number().int().positive(),
  /** The admin who approved, as at connecting (rule 31: a snapshot). */
  connected_by: z.string(),
  consented_at: z.string(),
  last_used_at: z.string().nullable(),
  status: chatgptConnectionStatusSchema,
  ended_at: z.string().nullable(),
});
export type ChatGptConnectionSummary = z.infer<
  typeof chatgptConnectionSummarySchema
>;

/** `data` of `GET /api/chatgpt-connections`: active first, then those ended in the last 30 days. */
export const chatgptConnectionsListSchema = z.object({
  connections: z.array(chatgptConnectionSummarySchema),
});
export type ChatGptConnectionsList = z.infer<
  typeof chatgptConnectionsListSchema
>;

/**
 * What the Settings tab receives: the list plus `available`, whether the
 * server has the app switched on (`CHATGPT_APP_ENABLED`). The tab hides
 * itself while it is off, so shops never see "how to connect" for an app
 * ChatGPT cannot reach yet.
 */
export const chatgptConnectionsViewSchema = chatgptConnectionsListSchema.extend({
  available: z.boolean(),
});
export type ChatGptConnectionsView = z.infer<
  typeof chatgptConnectionsViewSchema
>;

/** `:id` of `POST /api/chatgpt-connections/:id/disconnect`. */
export const chatgptConnectionIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});
export type ChatGptConnectionIdParams = z.infer<
  typeof chatgptConnectionIdParamsSchema
>;
export type ChatGptConnectionIdParamsPayload = z.input<
  typeof chatgptConnectionIdParamsSchema
>;

/** The disconnect body: empty. Send `{}`. */
export const disconnectChatGptConnectionSchema = z.object({}).strict();
export type DisconnectChatGptConnectionPayload = z.input<
  typeof disconnectChatGptConnectionSchema
>;

/** How long an ended connection stays in the Settings list. */
export const CHATGPT_ENDED_LIST_DAYS = 30;

// ---------------------------------------------------------------------------
// LIRA-415 US7 — Recent questions (GET /api/chatgpt-connections/calls)
// ---------------------------------------------------------------------------

/** The most calls the Settings list ever returns. */
export const CHATGPT_CALLS_MAX = 100;

/** `?limit=` of `GET /api/chatgpt-connections/calls`: 1–100, default 100. */
export const chatgptCallsQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CHATGPT_CALLS_MAX)
    .default(CHATGPT_CALLS_MAX),
});
export type ChatGptCallsQuery = z.infer<typeof chatgptCallsQuerySchema>;
export type ChatGptCallsQueryPayload = z.input<typeof chatgptCallsQuerySchema>;

export const chatgptCallOutcomeSchema = z.enum(["answered", "refused", "failed"]);

/**
 * One row of "Recent questions". `tool` is the raw tool name (`-` when the
 * call was refused before a tool was known); the screen translates it.
 * The stored subject (`YYYY-MM-DD` or `client:<id>`) is split here, once,
 * into `subject_day` / `subject_client_id` — never a name.
 */
export const chatgptCallSummarySchema = z.object({
  id: z.number().int().positive(),
  at: z.string(),
  /**
   * The connection that asked; null when the token was unknown. Recent
   * questions folds a burst of repeats from ONE connection into one row
   * (owner design 2026-12-08).
   */
  connection_id: z.number().int().positive().nullable(),
  tool: z.string(),
  subject_day: z.string().nullable(),
  subject_client_id: z.number().int().positive().nullable(),
  outcome: chatgptCallOutcomeSchema,
  /** Refusal or failure code (contracts/mcp-tools.md); null when answered. */
  reason: z.string().nullable(),
});
export type ChatGptCallSummary = z.infer<typeof chatgptCallSummarySchema>;

/** `data` of `GET /api/chatgpt-connections/calls`: newest first, this shop only. */
export const chatgptCallsListSchema = z.object({
  calls: z.array(chatgptCallSummarySchema),
});
export type ChatGptCallsList = z.infer<typeof chatgptCallsListSchema>;
