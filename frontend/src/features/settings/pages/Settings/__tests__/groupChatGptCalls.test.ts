/**
 * LIRA-415 follow-up (owner design 2026-12-08) — Recent questions folds a
 * burst of repeats into one row. Written before `groupChatGptCalls.ts`
 * existed and seen failing (PROGRESS.md). Fixtures go through the core
 * schema, so field names come from the contract (rule 24).
 */
import { chatgptCallSummarySchema, type ChatGptCallSummary } from "@liratek/core";
import {
  CHATGPT_GROUP_GAP_MS,
  buildChatGptCallRows,
  filterChatGptCalls,
  groupChatGptCalls,
  whenKind,
} from "../groupChatGptCalls";

const BASE = Date.parse("2026-12-08T10:00:00.000Z");
let nextId = 1000;

/** `secondsBefore` BASE; newest-first lists are built by the caller. */
function call(
  secondsBefore: number,
  over: Partial<ChatGptCallSummary> = {},
): ChatGptCallSummary {
  nextId -= 1;
  return chatgptCallSummarySchema.parse({
    id: nextId,
    at: new Date(BASE - secondsBefore * 1000).toISOString(),
    connection_id: 7,
    tool: "get_sales_summary",
    subject_day: "2026-12-08",
    subject_client_id: null,
    outcome: "answered",
    reason: null,
    ...over,
  });
}

const ids = (calls: ChatGptCallSummary[]) => calls.map((c) => c.id);

describe("groupChatGptCalls", () => {
  it("folds a same-tool burst into one group, newest call first", () => {
    const calls = [0, 30, 60, 90, 120].map((s) => call(s));
    const groups = groupChatGptCalls(calls);
    expect(groups).toHaveLength(1);
    expect(ids(groups[0]!.calls)).toEqual(ids(calls));
    expect(groups[0]!.newest.id).toBe(calls[0]!.id);
    expect(groups[0]!.key).toBe(`g-${calls[0]!.id}`);
  });

  it("splits when the gap to the previous call is more than 2 minutes", () => {
    const gapS = CHATGPT_GROUP_GAP_MS / 1000;
    expect(gapS).toBe(120);
    // 0 → 120 is exactly 2 min (kept); 120 → 241 is over (split)
    const calls = [call(0), call(120), call(241), call(260)];
    const groups = groupChatGptCalls(calls);
    expect(groups.map((g) => ids(g.calls))).toEqual([
      ids(calls.slice(0, 2)),
      ids(calls.slice(2)),
    ]);
  });

  it("measures each gap from the previous call, not from the newest", () => {
    // 10 calls 60s apart span 9 minutes, and still fold into one row
    const calls = Array.from({ length: 10 }, (_, i) => call(i * 60));
    expect(groupChatGptCalls(calls)).toHaveLength(1);
  });

  it("splits when the outcome changes", () => {
    const calls = [
      call(0),
      call(10, { outcome: "refused", reason: "rate_limited" }),
      call(20),
    ];
    expect(groupChatGptCalls(calls).map((g) => g.calls.length)).toEqual([1, 1, 1]);
  });

  it("splits when the tool changes", () => {
    const calls = [call(0), call(10, { tool: "list_debtors", subject_day: null }), call(20)];
    expect(groupChatGptCalls(calls)).toHaveLength(3);
  });

  it("splits when the connection changes", () => {
    const calls = [call(0), call(10), call(20, { connection_id: 8 }), call(30, { connection_id: 8 })];
    expect(groupChatGptCalls(calls).map((g) => g.calls.length)).toEqual([2, 2]);
  });

  it("gives the day span as the earliest and latest day asked about", () => {
    const calls = [
      call(0, { subject_day: "2026-12-03" }),
      call(10, { subject_day: "2026-11-19" }),
      call(20, { subject_day: "2026-12-08" }),
      call(30, { subject_day: "2026-11-30" }),
    ];
    const [g] = groupChatGptCalls(calls);
    expect(g!.firstDay).toBe("2026-11-19");
    expect(g!.lastDay).toBe("2026-12-08");
    expect(g!.clientIds).toEqual([]);
  });

  it("counts distinct clients, and has no span for no-subject tools", () => {
    const debts = [
      call(0, { tool: "list_debtors", subject_day: null, subject_client_id: 3 }),
      call(5, { tool: "list_debtors", subject_day: null, subject_client_id: 4 }),
      call(9, { tool: "list_debtors", subject_day: null, subject_client_id: 3 }),
    ];
    const [d] = groupChatGptCalls(debts);
    expect(d!.clientIds).toEqual([3, 4]);
    expect(d!.firstDay).toBeNull();
    const stock = [0, 5].map((s) =>
      call(s, { tool: "list_low_stock", subject_day: null }),
    );
    const [s] = groupChatGptCalls(stock);
    expect(s!.firstDay).toBeNull();
    expect(s!.lastDay).toBeNull();
    expect(s!.clientIds).toEqual([]);
  });

  it("keeps a single call as a group of one", () => {
    const [g] = groupChatGptCalls([call(0)]);
    expect(g!.calls).toHaveLength(1);
  });

  it("returns nothing for no calls", () => {
    expect(groupChatGptCalls([])).toEqual([]);
  });
});

describe("filterChatGptCalls / buildChatGptCallRows", () => {
  const mixed = () => [
    call(0),
    call(10, { tool: "list_debtors", subject_day: null }),
    call(20),
    call(30, { outcome: "failed", reason: "failed_internal" }),
  ];

  it("filters by result and by question kind", () => {
    const calls = mixed();
    expect(ids(filterChatGptCalls(calls, { result: "failed", tool: "all" }))).toEqual([
      calls[3]!.id,
    ]);
    expect(ids(filterChatGptCalls(calls, { result: "all", tool: "list_debtors" }))).toEqual([
      calls[1]!.id,
    ]);
    expect(filterChatGptCalls(calls, { result: "all", tool: "all" })).toHaveLength(4);
  });

  it("applies the filters BEFORE grouping", () => {
    const calls = mixed();
    // unfiltered: Sales · Debts · Sales · Sales(failed) → 4 rows
    expect(buildChatGptCallRows(calls, { result: "all", tool: "all" })).toHaveLength(4);
    // only Sales answered: the Debts call in between is gone, so the two
    // answered Sales calls are now neighbours and fold into one row
    const rows = buildChatGptCallRows(calls, {
      result: "answered",
      tool: "get_sales_summary",
    });
    expect(rows.map((g) => ids(g.calls))).toEqual([[calls[0]!.id, calls[2]!.id]]);
  });
});

describe("whenKind", () => {
  // local-time dates: "today" is the viewer's calendar day
  const now = new Date(2026, 11, 8, 15, 0);
  it("today, yesterday, this year, older", () => {
    expect(whenKind(new Date(2026, 11, 8, 2, 40), now)).toBe("today");
    expect(whenKind(new Date(2026, 11, 7, 23, 59), now)).toBe("yesterday");
    expect(whenKind(new Date(2026, 0, 2, 9, 0), now)).toBe("thisYear");
    expect(whenKind(new Date(2025, 11, 31, 9, 0), now)).toBe("older");
  });
  it("yesterday across a month and year boundary", () => {
    expect(whenKind(new Date(2025, 11, 31, 22, 0), new Date(2026, 0, 1, 8, 0))).toBe(
      "yesterday",
    );
  });
});
