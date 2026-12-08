/**
 * LIRA-415 T049 / T054 — `get_amounts_owed` and `list_low_stock` through the
 * real call wrapper (`runChatGptTool`). Written with the tools (not proven
 * failing-first); the figures themselves are proven on real SQLite in core's
 * `ChatGptToolService.owed.test.ts` / `.lowStock.test.ts` (failing-first).
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  ChatGptToolService,
  getCurrentTenantId,
  resetChatGptToolService,
  type AmountsOwedSources,
  type LowStockProduct,
  type RecordChatGptCallInput,
} from "@liratek/core";
import { CHATGPT_TOOLS, runChatGptTool } from "../server.js";
import type { ChatGptRequestContext } from "../auth.js";

const CONN: ChatGptRequestContext = { connectionId: 3, tenantId: 5, userId: 11, locale: "en" };

const realOwed = ChatGptToolService.prototype.amountsOwed;
const realLowStock = ChatGptToolService.prototype.lowStock;
const tool = (name: string) => CHATGPT_TOOLS.find((t) => t.name === name)!;
const text = (res: { content?: unknown }) => (res.content as Array<{ text: string }>)[0]!.text;

afterEach(() => {
  jest.restoreAllMocks();
  resetChatGptToolService();
});

describe("get_amounts_owed", () => {
  const SOURCES: AmountsOwedSources = {
    suppliers: [
      { id: 3, name: "OMT", provider: "OMT", is_system: 1, is_active: 1 },
      { id: 5, name: "OMT App", provider: "OMT_APP", is_system: 1, is_active: 1 },
      { id: 9, name: "Acme", provider: null, is_system: 0, is_active: 1 },
    ],
    balances: [
      { supplier_id: 3, total_usd: 100, total_lbp: 0 },
      { supplier_id: 9, total_usd: -20, total_lbp: 0 },
    ],
    accounts: [
      {
        account_supplier_id: 3,
        account_name: "OMT",
        total_usd: 150,
        total_lbp: 0,
        children: [
          { supplier_id: 3, name: "OMT", provider: "OMT", drawer_name: null, total_usd: 100, total_lbp: 0, is_parent: true },
          { supplier_id: 5, name: "OMT App", provider: "OMT_APP", drawer_name: null, total_usd: 50, total_lbp: 0, is_parent: false },
        ],
      },
    ],
    partnerSystem: "WHISH",
  };

  it("answers in the shop's scope with the page's direction words; no subject on the call row", async () => {
    let seenTenant: number | null = null;
    const real = new ChatGptToolService({ amountsOwedSources: () => SOURCES });
    jest.spyOn(ChatGptToolService.prototype, "amountsOwed").mockImplementation(() => {
      seenTenant = getCurrentTenantId();
      return realOwed.call(real);
    });
    const rows: RecordChatGptCallInput[] = [];
    const res = await runChatGptTool(tool("get_amounts_owed"), {}, undefined, CONN, {
      record: (r) => void rows.push(r),
    });
    expect(seenTenant).toBe(5);
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toEqual({
      parties: [
        { name: "OMT", kind: "provider", balances: [{ currency: "USD", amount: 150, direction: "shop_owes" }] },
        { name: "Acme", kind: "supplier", balances: [{ currency: "USD", amount: 20, direction: "owes_shop" }] },
      ],
    });
    expect(text(res)).toBe("2 open balance(s). OMT: you owe $150.00; Acme: owes you $20.00.");
    expect(rows).toEqual([expect.objectContaining({ tool: "get_amounts_owed", outcome: "answered", subject: null })]);
  });

  it("nothing open → says so", async () => {
    const real = new ChatGptToolService({
      amountsOwedSources: () => ({ suppliers: [], balances: [], accounts: [], partnerSystem: "WHISH" }),
    });
    jest.spyOn(ChatGptToolService.prototype, "amountsOwed").mockImplementation(() => realOwed.call(real));
    const res = await runChatGptTool(tool("get_amounts_owed"), {}, undefined, CONN, { record: () => undefined });
    expect(res.structuredContent).toEqual({ parties: [] });
    expect(text(res)).toMatch(/no open balance/);
  });
});

describe("list_low_stock", () => {
  const ROWS: LowStockProduct[] = [
    { id: 1, name: "Cable", stock_quantity: 2, min_stock_level: 5 },
    { id: 2, name: "Case", stock_quantity: -1, min_stock_level: 3 },
  ];

  it("lowest first, default limit 30; no subject", async () => {
    const real = new ChatGptToolService({ lowStockProducts: () => ROWS });
    jest
      .spyOn(ChatGptToolService.prototype, "lowStock")
      .mockImplementation((input) => realLowStock.call(real, input));
    const rows: RecordChatGptCallInput[] = [];
    const res = await runChatGptTool(tool("list_low_stock"), {}, undefined, CONN, {
      record: (r) => void rows.push(r),
    });
    expect(res.structuredContent).toEqual({
      items: [
        { name: "Case", quantity_left: -1, low_stock_level: 3 },
        { name: "Cable", quantity_left: 2, low_stock_level: 5 },
      ],
      more_count: 0,
    });
    expect(text(res)).toMatch(/^2 product\(s\)/);
    expect(rows[0]).toMatchObject({ tool: "list_low_stock", outcome: "answered", subject: null });
  });

  it("nothing low → 'Nothing is running low.'", async () => {
    const real = new ChatGptToolService({ lowStockProducts: () => [] });
    jest
      .spyOn(ChatGptToolService.prototype, "lowStock")
      .mockImplementation((input) => realLowStock.call(real, input));
    const res = await runChatGptTool(tool("list_low_stock"), {}, undefined, CONN, { record: () => undefined });
    expect(res.structuredContent).toEqual({ items: [], more_count: 0 });
    expect(text(res)).toBe("Nothing is running low.");
  });

  it("a limit above 30 is refused as bad_input", async () => {
    const rows: RecordChatGptCallInput[] = [];
    const res = await runChatGptTool(tool("list_low_stock"), { limit: 31 }, undefined, CONN, {
      record: (r) => void rows.push(r),
    });
    expect(res.isError).toBe(true);
    expect(rows[0]).toMatchObject({ outcome: "refused", reason: "bad_input" });
  });
});
