/**
 * LIRA-415 T030 — `get_shop_profile` (contracts/mcp-tools.md): which LiraTek
 * shop and user this connection belongs to. OpenAI's multi-account profile
 * tool (`_meta["openai/profile"]: true`).
 *
 * Returns an opaque per-connection id, the shop name and the username —
 * never an email, never an internal id. The answer is assembled by core's
 * `ChatGptToolService.profile()` (no SQL here or there, rule 13).
 */
import {
  emptyInput,
  getChatGptToolService,
  shopProfileOutput,
  type EmptyInput,
  type ShopProfileOutput,
} from "@liratek/core";
import { defineChatGptTool } from "../toolDef.js";

export const profileTool = defineChatGptTool<EmptyInput, ShopProfileOutput>({
  name: "get_shop_profile",
  description: "Which LiraTek shop and user this connection belongs to.",
  input: emptyInput,
  output: shopProfileOutput,
  meta: { "openai/profile": true },
  handler: (_input, ctx) =>
    getChatGptToolService().profile({
      connectionId: ctx.connectionId,
      tenantId: ctx.tenantId,
      userId: ctx.userId,
    }),
  text: (out) => `LiraTek shop "${out.name}", signed in as ${out.nickname}.`,
});
