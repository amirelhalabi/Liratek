/**
 * LIRA-415 — the shape of one ChatGPT tool (split from server.ts so the
 * tools in `./tools/` and the registry in server.ts do not import each
 * other).
 */
import type { ChatGptLocale, ChatGptSchema } from "@liratek/core";

/** What a tool handler knows about the call (never the request itself). */
export interface ChatGptToolContext {
  connectionId: number;
  tenantId: number;
  userId: number;
  locale: ChatGptLocale;
  /** The resolved shop day, `YYYY-MM-DD`. */
  day: string;
  /** Today in the resolved zone, `YYYY-MM-DD` (a `day` after it has no data yet). */
  today: string;
  /** That zone's UTC offset in minutes, positive east (Beirut winter 120). */
  tzOffsetMinutes: number;
}

/**
 * One tool. Methods (not arrow properties) so a concrete tool is assignable
 * to the registry's `AnyChatGptTool` without `any`.
 */
export interface ChatGptToolDef<I, O> {
  /** Verb first, snake_case: `get_…` / `list_…`. */
  name: string;
  description: string;
  /** Always a schema from `packages/core/src/validators/chatgptTools.ts`. */
  input: ChatGptSchema<I>;
  output: ChatGptSchema<O>;
  /** Extra descriptor `_meta`, e.g. `{ "openai/profile": true }`. */
  meta?: Record<string, unknown>;
  /** The call row's subject: a day or `client:<id>`, never a name. */
  subject?(input: I, ctx: ChatGptToolContext): string | null;
  handler(input: I, ctx: ChatGptToolContext): O | Promise<O>;
  /** The short `content` text shown alongside `structuredContent`. */
  text(output: O, ctx: ChatGptToolContext): string;
}

export type AnyChatGptTool = ChatGptToolDef<unknown, unknown>;

/** Typed helper for writing a tool; returns it for the registry. */
export function defineChatGptTool<I, O>(
  def: ChatGptToolDef<I, O>,
): ChatGptToolDef<I, O> {
  return def;
}
