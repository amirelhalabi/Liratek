import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  READ_METHOD,
  SUPPORT_HEADER,
  SupportClient,
  type FetchLike,
  type ReadOnlyRequestInit,
} from "../src/httpClient.js";
import { KeyStoreError, loadKeys, type ShopKey } from "../src/keyStore.js";
import {
  clientTransactions,
  listShops,
  omtOpenItems,
  omtSettlements,
  transaction,
  transactionsByDay,
  type ToolContext,
} from "../src/tools.js";

const KEY = "lts_7_0123456789ab_" + "f".repeat(64);
const SHOP: ShopKey = {
  name: "cornertech",
  baseUrl: "https://cornertech.liratek.shop",
  key: KEY,
};

interface Call {
  url: URL;
  init: ReadOnlyRequestInit;
}

/** Mocked fetch: answers by pathname, records every call. */
function mockFetch(
  routes: Record<string, unknown | ((url: URL) => unknown)>,
  status = 200,
): { fetchImpl: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u, init });
    const route = routes[u.pathname];
    if (route === undefined) {
      return new Response(JSON.stringify({ success: false, error: "nope" }), {
        status: 404,
      });
    }
    const body = typeof route === "function" ? route(u) : route;
    return new Response(
      typeof body === "string" ? body : JSON.stringify(body),
      {
        status,
      },
    );
  };
  return { fetchImpl, calls };
}

function ctxWith(fetchImpl: FetchLike): ToolContext {
  return { shops: [SHOP], fetchImpl };
}

function expectOnlyGetWithKey(calls: Call[]): void {
  expect(calls.length).toBeGreaterThan(0);
  for (const c of calls) {
    expect(c.init.method).toBe("GET");
    expect(c.init.headers[SUPPORT_HEADER]).toBe(KEY);
    expect(
      Object.keys(c.init.headers).map((h) => h.toLowerCase()),
    ).not.toContain("authorization");
    expect("body" in c.init).toBe(false);
    expect(c.url.origin).toBe(SHOP.baseUrl);
  }
}

describe("http client is read-only", () => {
  it("has no way to issue anything but GET", async () => {
    expect(READ_METHOD).toBe("GET");
    const { fetchImpl, calls } = mockFetch({
      "/api/transactions/recent": { success: true, transactions: [] },
    });
    const client = new SupportClient(SHOP, fetchImpl);
    // The public surface is `get` only — no post/put/patch/delete/request.
    const proto = Object.getOwnPropertyNames(SupportClient.prototype);
    expect(proto.sort()).toEqual(["constructor", "get", "shopName"].sort());
    // @ts-expect-error — `get` takes no method/init argument.
    await client.get("/api/transactions/recent", {}, { method: "POST" });
    expectOnlyGetWithKey(calls);
  });

  it("refuses non-API paths and traversal", async () => {
    const { fetchImpl, calls } = mockFetch({});
    const client = new SupportClient(SHOP, fetchImpl);
    await expect(client.get("/admin")).rejects.toThrow(/non-API/);
    await expect(client.get("/api/../admin")).rejects.toThrow(/non-API/);
    expect(calls).toHaveLength(0);
  });

  it("rejects ids that are not positive integers before building a path", async () => {
    const { fetchImpl, calls } = mockFetch({});
    await expect(
      transaction(ctxWith(fetchImpl), {
        id: "1/void" as unknown as number,
      }),
    ).rejects.toThrow(/positive whole number/);
    expect(calls).toHaveLength(0);
  });
});

describe("refusal codes become plain text", () => {
  it("SUPPORT_EXPIRED names the shop and says to renew", async () => {
    const { fetchImpl } = mockFetch({
      "/api/transactions/42": {
        success: false,
        code: "SUPPORT_EXPIRED",
        error: "expired",
      },
    });
    const r = await transaction(ctxWith(fetchImpl), { id: 42 });
    expect(r.isError).toBe(true);
    expect(r.text).toBe(
      "Support access for cornertech is off (SUPPORT_EXPIRED) — renew it in the superadmin panel.",
    );
    expect(r.text).not.toContain(KEY);
  });

  it.each([
    "INVALID_SUPPORT_KEY",
    "SUPPORT_OFF",
    "SUPPORT_SHOP_INACTIVE",
    "SUPPORT_READ_ONLY",
    "SUPPORT_DENIED_PATH",
    "SUPPORT_NO_ADMIN",
  ])("%s mentions shop and code", async (code) => {
    const { fetchImpl } = mockFetch({
      "/api/transactions/1": { success: false, code, error: "x" },
    });
    const r = await transaction(ctxWith(fetchImpl), { id: 1 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("cornertech");
    expect(r.text).toContain(code);
  });

  it("an HTML body (wrong baseUrl) is a plain message, not a crash", async () => {
    const { fetchImpl } = mockFetch({
      "/api/transactions/1": "<html>Vercel</html>",
    });
    const r = await transaction(ctxWith(fetchImpl), { id: 1 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/non-JSON.*baseUrl/);
  });

  it("404 {success:false,error} is passed through", async () => {
    const { fetchImpl } = mockFetch({});
    const r = await transaction(ctxWith(fetchImpl), { id: 9 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("HTTP 404");
  });
});

describe("each tool's request path and query", () => {
  it("list_shops makes no request and never shows the secret", () => {
    const r = listShops({ shops: [{ ...SHOP, expiresAt: "2026-12-13" }] });
    expect(JSON.parse(r.text)).toEqual([
      {
        name: "cornertech",
        baseUrl: SHOP.baseUrl,
        tenantId: "7",
        keyId: "0123456789ab",
        expiresAt: "2026-12-13",
      },
    ]);
    expect(r.text).not.toContain("f".repeat(64));
  });

  it("omt_open_items → GET /api/suppliers/3/account-unsettled, sums per day per currency", async () => {
    const { fetchImpl, calls } = mockFetch({
      "/api/suppliers/3/account-unsettled": {
        success: true,
        transactions: [
          {
            kind: "FINANCIAL_SERVICE",
            id: 1,
            shop_day: "2026-12-01",
            row_scope: "DAY",
            amount_usd: 100,
            amount_lbp: 0,
            covered_usd: 40,
            covered_lbp: 0,
            remaining_usd: 60,
            remaining_lbp: 0,
          },
          {
            kind: "LEDGER",
            id: 2,
            shop_day: "2026-12-01",
            row_scope: "DAY",
            amount_usd: 0.1,
            amount_lbp: 900000,
            covered_usd: 0,
            covered_lbp: 0,
            remaining_usd: 0.2,
            remaining_lbp: 900000,
          },
          {
            kind: "LEDGER",
            id: 3,
            shop_day: "2026-11-30",
            row_scope: "ACCOUNT",
            amount_usd: -5,
            amount_lbp: 0,
            covered_usd: 0,
            covered_lbp: 0,
            remaining_usd: -5,
            remaining_lbp: 0,
          },
        ],
      },
    });
    const r = await omtOpenItems(ctxWith(fetchImpl), {});
    expectOnlyGetWithKey(calls);
    expect(calls[0]?.url.pathname).toBe("/api/suppliers/3/account-unsettled");
    const body = JSON.parse(r.text);
    expect(body.total.USD.remaining).toBe(55.2);
    expect(body.total.LBP.remaining).toBe(900000);
    const days = Object.fromEntries(
      body.by_day.map((d: { day: string }) => [d.day, d]),
    );
    expect(days["2026-12-01"].USD.remaining).toBe(60.2);
    expect(days["2026-12-01"].rows).toBe(2);
    expect(days.ACCOUNT.USD.remaining).toBe(-5);
    expect(body.items).toHaveLength(3);
  });

  it("omt_open_items honours supplierId", async () => {
    const { fetchImpl, calls } = mockFetch({
      "/api/suppliers/12/account-unsettled": {
        success: true,
        transactions: [],
      },
    });
    await omtOpenItems(ctxWith(fetchImpl), { supplierId: 12 });
    expect(calls[0]?.url.pathname).toBe("/api/suppliers/12/account-unsettled");
  });

  it("omt_settlements → GET /api/transactions/recent type=SUPPLIER_SETTLEMENT with shop days; per-currency figures; legacy rows", async () => {
    const amountFirst = {
      id: 500,
      created_at: "2026-12-02 10:00:00",
      type: "SUPPLIER_SETTLEMENT",
      status: "ACTIVE",
      amount_usd: 300,
      amount_lbp: 0,
      reverses_id: null,
      reversed_by_id: null,
      metadata_json: JSON.stringify({
        account_supplier_id: 3,
        mode: "AMOUNT_FIRST",
        expected_owed: { usd: 310, lbp: 0 },
        per_currency: {
          USD: {
            direction: "PAY",
            paid: 300,
            commission: 10,
            waive: 0,
            extra: 0,
            account_credit_applied: 0,
            sms_amount: 300,
            difference: 0,
          },
        },
      }),
    };
    const legacy = {
      id: 400,
      status: "ACTIVE",
      amount_usd: 50,
      amount_lbp: 0,
      metadata_json: JSON.stringify({ account_supplier_id: 3 }),
    };
    const otherAccount = {
      id: 450,
      metadata_json: JSON.stringify({ account_supplier_id: 9 }),
    };
    const { fetchImpl, calls } = mockFetch({
      "/api/transactions/recent": {
        success: true,
        transactions: [amountFirst, legacy, otherAccount],
      },
    });
    const r = await omtSettlements(ctxWith(fetchImpl), {
      from: "2026-12-01",
      to: "2026-12-05",
    });
    expectOnlyGetWithKey(calls);
    expect(calls).toHaveLength(1);
    const q = calls[0]!.url.searchParams;
    expect(calls[0]!.url.pathname).toBe("/api/transactions/recent");
    expect(q.get("type")).toBe("SUPPLIER_SETTLEMENT");
    expect(q.get("day_from")).toBe("2026-12-01");
    expect(q.get("day_to")).toBe("2026-12-05");
    expect(q.get("limit")).toBe("200");
    expect(q.has("from")).toBe(false);

    const body = JSON.parse(r.text);
    expect(body.settlements).toHaveLength(2);
    const [s, l] = body.settlements;
    expect(s.expected_owed).toEqual({ usd: 310, lbp: 0 });
    expect(s.per_currency.USD).toEqual({
      direction: "PAY",
      paid: 300,
      commission: 10,
      waive: 0,
      extra: 0,
      account_credit_applied: 0,
      sms_amount: 300,
      difference: 0,
    });
    expect(l.per_currency).toBeNull();
    expect(l.legacy).toMatch(/amount_usd/);
    expect(body.skipped.other_account_settlement_ids).toEqual([450]);
    expect(body.warning).toBeUndefined();
  });

  it("omt_settlements falls back to GET /api/transactions/:id when a row has no metadata", async () => {
    const { fetchImpl, calls } = mockFetch({
      "/api/transactions/recent": {
        success: true,
        transactions: [{ id: 77, metadata_json: null }],
      },
      "/api/transactions/77": {
        success: true,
        transaction: {
          id: 77,
          status: "VOIDED",
          metadata_json: JSON.stringify({
            account_supplier_id: 3,
            mode: "AMOUNT_FIRST",
            per_currency: { LBP: { direction: "COLLECT", paid: 450000 } },
          }),
        },
      },
    });
    const r = await omtSettlements(ctxWith(fetchImpl), { limit: 1 });
    expect(calls.map((c) => c.url.pathname)).toEqual([
      "/api/transactions/recent",
      "/api/transactions/77",
    ]);
    const body = JSON.parse(r.text);
    expect(body.settlements[0].status).toBe("VOIDED");
    expect(body.settlements[0].per_currency.LBP.paid).toBe(450000);
    expect(body.warning).toMatch(/MAY BE TRUNCATED/);
  });

  it("transactions_by_day → GET /api/transactions/recent day_from/day_to/provider/limit", async () => {
    const { fetchImpl, calls } = mockFetch({
      "/api/transactions/recent": {
        success: true,
        transactions: [
          {
            id: 1,
            type: "FINANCIAL_SERVICE",
            amount_usd: 10,
            amount_lbp: 0,
            metadata_json: '{"provider":"OMT","service_type":"SEND"}',
          },
        ],
      },
    });
    const r = await transactionsByDay(ctxWith(fetchImpl), {
      day_from: "2026-12-03",
      provider: "OMT",
    });
    expectOnlyGetWithKey(calls);
    const q = calls[0]!.url.searchParams;
    expect(calls[0]!.url.pathname).toBe("/api/transactions/recent");
    expect(q.get("day_from")).toBe("2026-12-03");
    expect(q.get("day_to")).toBe("2026-12-03");
    expect(q.get("provider")).toBe("OMT");
    expect(q.get("limit")).toBe("200");
    expect(q.has("type")).toBe(false);
    const body = JSON.parse(r.text);
    expect(body.rows[0]).toMatchObject({
      id: 1,
      provider: "OMT",
      service_type: "SEND",
    });
  });

  it("transactions_by_day refuses a non-day", async () => {
    const { fetchImpl } = mockFetch({});
    await expect(
      transactionsByDay(ctxWith(fetchImpl), { day_from: "03/12/2026" }),
    ).rejects.toThrow(/YYYY-MM-DD/);
  });

  it("client_transactions by name → GET /api/clients?search= (data.clients) then /api/transactions/client/:id", async () => {
    const { fetchImpl, calls } = mockFetch({
      "/api/clients": {
        success: true,
        data: {
          clients: [{ id: 14, full_name: "Rami K", phone_number: "03" }],
        },
      },
      "/api/transactions/client/14": {
        success: true,
        transactions: [{ id: 9, amount_usd: 5 }],
      },
    });
    const r = await clientTransactions(ctxWith(fetchImpl), { name: "Rami" });
    expectOnlyGetWithKey(calls);
    expect(calls[0]!.url.pathname).toBe("/api/clients");
    expect(calls[0]!.url.searchParams.get("search")).toBe("Rami");
    expect(calls[0]!.url.searchParams.has("limit")).toBe(false);
    expect(calls[1]!.url.pathname).toBe("/api/transactions/client/14");
    expect(calls[1]!.url.searchParams.get("limit")).toBe("100");
    const body = JSON.parse(r.text);
    expect(body.clientId).toBe(14);
    expect(body.rows).toEqual([{ id: 9, amount_usd: 5 }]);
  });

  it("client_transactions lists several name matches instead of guessing", async () => {
    const { fetchImpl, calls } = mockFetch({
      "/api/clients": {
        success: true,
        data: {
          clients: [
            { id: 1, full_name: "Ali A" },
            { id: 2, full_name: "Ali B" },
          ],
        },
      },
    });
    const r = await clientTransactions(ctxWith(fetchImpl), { name: "Ali" });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(r.text).matches).toHaveLength(2);
  });

  it("client_transactions by id skips the lookup", async () => {
    const { fetchImpl, calls } = mockFetch({
      "/api/transactions/client/5": { success: true, transactions: [] },
    });
    await clientTransactions(ctxWith(fetchImpl), { clientId: 5, limit: 20 });
    expect(calls.map((c) => c.url.pathname)).toEqual([
      "/api/transactions/client/5",
    ]);
    expect(calls[0]!.url.searchParams.get("limit")).toBe("20");
  });

  it("transaction → GET /api/transactions/:id with parsed metadata; malformed metadata survives", async () => {
    const { fetchImpl, calls } = mockFetch({
      "/api/transactions/42": {
        success: true,
        transaction: { id: 42, amount_usd: 1, metadata_json: "{broken" },
      },
    });
    const r = await transaction(ctxWith(fetchImpl), { id: 42 });
    expectOnlyGetWithKey(calls);
    expect(calls[0]!.url.pathname).toBe("/api/transactions/42");
    const body = JSON.parse(r.text);
    expect(body.transaction).toEqual({ id: 42, amount_usd: 1 });
    expect(body.metadata).toEqual({ unparsed: "{broken" });
  });
});

describe("key store", () => {
  const dir = mkdtempSync(join(tmpdir(), "liratek-support-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, mode: number, body: unknown): string => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify(body));
    chmodSync(p, mode);
    return p;
  };
  const good = { shops: [SHOP] };

  it("refuses a file readable by others (0644)", () => {
    const p = write("wide.json", 0o644, good);
    expect(() => loadKeys(p)).toThrow(KeyStoreError);
    expect(() => loadKeys(p)).toThrow(/mode 644.*chmod 600/);
  });

  it("refuses group-readable (0640)", () => {
    const p = write("group.json", 0o640, good);
    expect(() => loadKeys(p)).toThrow(/chmod 600/);
  });

  it("accepts 0600 and 0400", () => {
    expect(loadKeys(write("ok.json", 0o600, good))).toEqual([SHOP]);
    expect(loadKeys(write("ro.json", 0o400, good))).toHaveLength(1);
  });

  it("missing file and bad JSON get their own messages", () => {
    expect(() => loadKeys(join(dir, "absent.json"))).toThrow(/not found/);
    const p = join(dir, "bad.json");
    writeFileSync(p, "{nope");
    chmodSync(p, 0o600);
    expect(() => loadKeys(p)).toThrow(/not valid JSON/);
  });

  it("refuses a plain-http remote baseUrl", () => {
    const p = write("http.json", 0o600, {
      shops: [{ ...SHOP, baseUrl: "http://cornertech.liratek.shop" }],
    });
    expect(() => loadKeys(p)).toThrow(/https/);
  });
});
