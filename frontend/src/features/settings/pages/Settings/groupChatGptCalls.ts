/**
 * LIRA-415 follow-up (owner design 2026-12-08) — the ONE place that decides
 * which Recent questions rows fold together (rule 14). Pure: no clock, no
 * language; the screen formats what this returns.
 *
 * Consecutive calls (newest first) fold into one row when they have the same
 * tool, the same outcome and the same connection, and each is at most two
 * minutes from the one before it. Filters run BEFORE grouping, so a call
 * hidden by a filter never splits a burst.
 */
import type { ChatGptCallSummary } from "@liratek/core";
import { parseDbDate } from "@/shared/utils/parseDbDate";

/** The longest gap between two calls of one folded row. */
export const CHATGPT_GROUP_GAP_MS = 2 * 60 * 1000;

/** The question kinds the filter offers (the tools with a label). */
export const CHATGPT_TOOL_FILTERS = [
  "get_sales_summary",
  "list_debtors",
  "get_amounts_owed",
  "list_low_stock",
  "get_shop_profile",
] as const;

export type ChatGptToolFilter = "all" | (typeof CHATGPT_TOOL_FILTERS)[number];
export type ChatGptResultFilter = "all" | ChatGptCallSummary["outcome"];

export interface ChatGptCallFilters {
  result: ChatGptResultFilter;
  tool: ChatGptToolFilter;
}

export interface ChatGptCallGroup {
  /** Stable for the row: the newest call's id. */
  key: string;
  /** Newest first; one call for a single question. */
  calls: ChatGptCallSummary[];
  newest: ChatGptCallSummary;
  /** Earliest / latest day asked about (YYYY-MM-DD), null when none. */
  firstDay: string | null;
  lastDay: string | null;
  /** Distinct clients asked about, in first-seen order. */
  clientIds: number[];
}

export function filterChatGptCalls(
  calls: readonly ChatGptCallSummary[],
  filters: ChatGptCallFilters,
): ChatGptCallSummary[] {
  return calls.filter(
    (c) =>
      (filters.result === "all" || c.outcome === filters.result) &&
      (filters.tool === "all" || c.tool === filters.tool),
  );
}

function sameKind(a: ChatGptCallSummary, b: ChatGptCallSummary): boolean {
  return (
    a.tool === b.tool &&
    a.outcome === b.outcome &&
    a.connection_id === b.connection_id
  );
}

function toGroup(calls: ChatGptCallSummary[]): ChatGptCallGroup {
  const newest = calls[0]!;
  let firstDay: string | null = null;
  let lastDay: string | null = null;
  const clientIds: number[] = [];
  for (const c of calls) {
    if (c.subject_day) {
      // YYYY-MM-DD compares correctly as a string
      if (firstDay === null || c.subject_day < firstDay) firstDay = c.subject_day;
      if (lastDay === null || c.subject_day > lastDay) lastDay = c.subject_day;
    }
    if (c.subject_client_id !== null && !clientIds.includes(c.subject_client_id)) {
      clientIds.push(c.subject_client_id);
    }
  }
  return { key: `g-${newest.id}`, calls, newest, firstDay, lastDay, clientIds };
}

/** Folds a newest-first list into rows. */
export function groupChatGptCalls(
  calls: readonly ChatGptCallSummary[],
  parseAt: (at: string) => Date = parseDbDate,
): ChatGptCallGroup[] {
  const groups: ChatGptCallGroup[] = [];
  let current: ChatGptCallSummary[] = [];
  let prevTime = 0;
  for (const c of calls) {
    const time = parseAt(c.at).getTime();
    const prev = current[current.length - 1];
    if (
      prev &&
      sameKind(prev, c) &&
      Math.abs(prevTime - time) <= CHATGPT_GROUP_GAP_MS
    ) {
      current.push(c);
    } else {
      if (current.length > 0) groups.push(toGroup(current));
      current = [c];
    }
    prevTime = time;
  }
  if (current.length > 0) groups.push(toGroup(current));
  return groups;
}

/** Filters first, then groups — the rows the table shows. */
export function buildChatGptCallRows(
  calls: readonly ChatGptCallSummary[],
  filters: ChatGptCallFilters,
  parseAt?: (at: string) => Date,
): ChatGptCallGroup[] {
  return groupChatGptCalls(filterChatGptCalls(calls, filters), parseAt);
}

export type WhenKind = "today" | "yesterday" | "thisYear" | "older";

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** How compact "When" reads, on the viewer's own calendar. */
export function whenKind(at: Date, now: Date): WhenKind {
  if (sameLocalDay(at, now)) return "today";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameLocalDay(at, yesterday)) return "yesterday";
  return at.getFullYear() === now.getFullYear() ? "thisYear" : "older";
}
