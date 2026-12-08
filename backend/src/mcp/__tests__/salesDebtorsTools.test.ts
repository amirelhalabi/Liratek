/**
 * LIRA-415 T034 / T037 — `get_sales_summary` and `list_debtors` through the
 * real call wrapper (`runChatGptTool`). Written with the tools (not proven
 * failing-first); the figures themselves are proven on real SQLite in core's
 * `ChatGptToolService.sales.test.ts` / `.debtors.test.ts` (failing-first).
 *
 * - at 22:30 UTC on 7 December with no `day`, the service is asked for
 *   8 December (Beirut), inside the connection's own shop scope (rule 27);
 * - a future `day` answers `no_data_yet`, an ar connection gets ar labels;
 * - list_debtors: the whole CallToolResult (text included) never holds a
 *   full phone number, and the call row's subject never holds the name.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  ChatGptToolService,
  DebtService,
  getCurrentTenantId,
  resetChatGptToolService,
  type DebtorSummary,
  type RecordChatGptCallInput,
  type TransactionSummaryResult,
} from "@liratek/core";
import { CHATGPT_TOOLS, runChatGptTool } from "../server.js";
import type { ChatGptRequestContext } from "../auth.js";

const CONN: ChatGptRequestContext = { connectionId: 3, tenantId: 5, userId: 11, locale: "en" };
const AT_2230 = () => new Date("2026-12-07T22:30:00Z");

afterEach(() => {
  jest.restoreAllMocks();
  resetChatGptToolService();
});

/** The real method, captured before any spy replaces it on the prototype. */
const realSales = ChatGptToolService.prototype.salesSummary;

const tool = (name: string) => CHATGPT_TOOLS.find((t) => t.name === name)!;

describe("get_sales_summary", () => {
  it("no day at 22:30 UTC → the service receives Beirut's 2026-12-08, in the shop's scope", async () => {
    let seenTenant: number | null = null;
    const spy = jest.spyOn(ChatGptToolService.prototype, "salesSummary").mockImplementation((req) => {
      seenTenant = getCurrentTenantId();
      return { day: req.day, count: 0, currencies: [], by_kind: [], refunds: [] };
    });
    const rows: RecordChatGptCallInput[] = [];
    const res = await runChatGptTool(tool("get_sales_summary"), {}, undefined, CONN, {
      record: (r) => void rows.push(r),
      now: AT_2230,
    });
    expect(spy).toHaveBeenCalledWith({ day: "2026-12-08", today: "2026-12-08", locale: "en" });
    expect(seenTenant).toBe(5);
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toMatchObject({ day: "2026-12-08" });
    expect(rows).toEqual([
      expect.objectContaining({ tool: "get_sales_summary", outcome: "answered", subject: "2026-12-08" }),
    ]);
  });

  it("a named future day answers no_data_yet without reading the summary", async () => {
    const summarize = jest.fn<() => TransactionSummaryResult>();
    const real = new ChatGptToolService({ summarize });
    jest.spyOn(ChatGptToolService.prototype, "salesSummary").mockImplementation((req) => realSales.call(real, req));
    const res = await runChatGptTool(tool("get_sales_summary"), { day: "2026-12-09" }, undefined, CONN, {
      record: () => undefined,
      now: AT_2230,
    });
    expect(summarize).not.toHaveBeenCalled();
    expect(res.structuredContent).toEqual({
      day: "2026-12-09",
      count: 0,
      currencies: [],
      by_kind: [],
      refunds: [],
      note: "no_data_yet",
    });
  });

  it("an ar connection gets the Summary's Arabic kind names; no profit anywhere", async () => {
    const page: TransactionSummaryResult = {
      group_by: "type",
      rows: [{ key: "sales", label: "Sales", count: 2, units: null, volume_usd: 150, volume_lbp: 0 }],
      total: { count: 2, units: null, volume_usd: 150, volume_lbp: 0 },
      truncated: false,
      refunded: { count: 0, volume_usd: 0, volume_lbp: 0 },
    };
    const real = new ChatGptToolService({ summarize: () => page });
    jest.spyOn(ChatGptToolService.prototype, "salesSummary").mockImplementation((req) => realSales.call(real, req));
    const res = await runChatGptTool(tool("get_sales_summary"), { day: "2026-12-01" }, undefined, { ...CONN, locale: "ar" }, {
      record: () => undefined,
      now: AT_2230,
    });
    expect(res.structuredContent).toEqual({
      day: "2026-12-01",
      count: 2,
      currencies: [{ currency: "USD", total: 150, count: 2 }],
      by_kind: [{ kind_label: "المبيعات", currency: "USD", total: 150, count: 2 }],
      refunds: [],
    });
    expect(JSON.stringify(res)).not.toMatch(/profit/i);
  });
});

describe("list_debtors", () => {
  const ROWS: DebtorSummary[] = [
    { id: 2, full_name: "ali hassan", phone_number: "71 987 654", total_debt: 100, total_debt_usd: 0, total_debt_lbp: 8_900_000 },
    { id: 1, full_name: "Ali Hassan", phone_number: "+961 3 123 456", total_debt: 50, total_debt_usd: 50, total_debt_lbp: 0 },
  ];

  it("answers through the real assembly; no full phone anywhere in the result; name never in the call row", async () => {
    jest.spyOn(DebtService.prototype, "getDebtors").mockReturnValue(ROWS);
    const rows: RecordChatGptCallInput[] = [];
    const res = await runChatGptTool(tool("list_debtors"), { name: "Ali" }, undefined, CONN, {
      record: (r) => void rows.push(r),
      now: AT_2230,
    });
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toEqual({
      total: [
        { currency: "USD", amount: 50 },
        { currency: "LBP", amount: 8_900_000 },
      ],
      clients: [
        { client_id: 2, name: "ali hassan", phone_last3: "654", owes: [{ currency: "LBP", amount: 8_900_000 }] },
        { client_id: 1, name: "Ali Hassan", phone_last3: "456", owes: [{ currency: "USD", amount: 50 }] },
      ],
      more_count: 0,
    });
    const json = JSON.stringify(res);
    for (const phone of ["71 987 654", "+961 3 123 456"]) {
      const digits = phone.replace(/\D/g, "");
      expect(json).not.toContain(phone);
      expect(json).not.toContain(digits);
      expect(json).not.toContain(digits.slice(-4));
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]!.subject).toBeNull();
    expect(JSON.stringify(rows)).not.toMatch(/ali/i);
  });

  it("a limit above 20 is refused as bad_input", async () => {
    const rows: RecordChatGptCallInput[] = [];
    const res = await runChatGptTool(tool("list_debtors"), { limit: 21 }, undefined, CONN, {
      record: (r) => void rows.push(r),
    });
    expect(res.isError).toBe(true);
    expect(rows[0]).toMatchObject({ outcome: "refused", reason: "bad_input" });
  });

  it("nobody matching → empty answer that says they owe nothing", async () => {
    jest.spyOn(DebtService.prototype, "getDebtors").mockReturnValue(ROWS);
    const res = await runChatGptTool(tool("list_debtors"), { name: "Zed" }, undefined, CONN, {
      record: () => undefined,
    });
    expect(res.structuredContent).toEqual({ total: [], clients: [], more_count: 0 });
    expect((res.content as Array<{ text: string }>)[0]!.text).toMatch(/owes the shop anything/);
  });
});
