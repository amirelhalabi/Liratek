/**
 * LIRA-415 T059 — LiraTek in ChatGPT, end to end on the web test server
 * (`CHATGPT_APP_ENABLED=true`, issuer + resource pinned to this backend in
 * playwright.web.config.ts).
 *
 *   1. Register a client with a chatgpt.com redirect URI (what ChatGPT does).
 *   2. In the BROWSER: the sign-in page (shop / username / password), then
 *      the consent page, Allow. The 302 to chatgpt.com is captured, never
 *      followed — the consent POST is answered by `route.fetch` with no
 *      redirects, and chatgpt.com itself is stubbed as a second fence.
 *   3. Exchange the code (PKCE S256) for a token, call `get_sales_summary`
 *      for today and the 4 days before it, then `list_debtors`, over `/mcp`;
 *      match the answer by identity (the day asked, no error), never by
 *      position (rule 15).
 *   4. Settings › People › ChatGPT as the admin: the new connection's row
 *      (by its id, then "Connected by admin" + "Last used"); in Recent
 *      questions the five sales questions fold into ONE row ("Sales ×5",
 *      found by its newest call's id) that expands to the five calls, and
 *      the debts call is its own row. Saves the What's new screenshot.
 *   5. Disconnect through the in-page confirm; the next `/mcp` call is 401
 *      with `WWW-Authenticate … error="invalid_token"`.
 *
 * Shared accumulating DB: connections left active by an earlier failed run
 * are disconnected first, so the picture shows ONE active connection; the
 * new connection and its calls are found by the ids that were not there
 * before.
 */
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { BACKEND_URL, expect, test } from "./fixtures";
import { getJson, openShopDay, postJson, type ShopDay } from "./shopDayHelpers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOT = path.join(
  __dirname,
  "../../public/whats-new/1.36.0/chatgpt-connection.png",
);

/** Pinned in playwright.web.config.ts (MCP_PUBLIC_URL). */
const MCP_RESOURCE = `${BACKEND_URL}/mcp`;
const REDIRECT_URI = "https://chatgpt.com/connector/oauth/e2e";
const SHOP_SLUG = "default"; // tenant 1 in create_db.sql

interface ConnectionRow {
  id: number;
  status: string;
  connected_by: string;
  last_used_at: string | null;
}
interface ConnectionsEnvelope {
  success: boolean;
  data?: { available: boolean; connections: ConnectionRow[] };
  error?: string;
}
interface CallsEnvelope {
  success: boolean;
  data?: {
    calls: {
      id: number;
      tool: string;
      outcome: string;
      connection_id: number | null;
    }[];
  };
}
interface McpToolResult {
  isError?: boolean;
  structuredContent?: { day?: string; count?: number };
  content?: { type: string; text: string }[];
}
interface McpResponse {
  jsonrpc: string;
  id: number;
  result?: McpToolResult;
  error?: { code: number; message: string };
}

/** Today in the shop's zone (Asia/Beirut) — never the host's day (rule 27). */
function beirutToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Beirut",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function listConnections(day: ShopDay): Promise<ConnectionRow[]> {
  const r = await getJson<ConnectionsEnvelope>(day, "/api/chatgpt-connections");
  expect(r.success, JSON.stringify(r)).toBe(true);
  expect(r.data?.available, "the web test server runs with the app on").toBe(
    true,
  );
  return r.data?.connections ?? [];
}

async function listCalls(
  day: ShopDay,
): Promise<NonNullable<CallsEnvelope["data"]>["calls"]> {
  const r = await getJson<CallsEnvelope>(day, "/api/chatgpt-connections/calls");
  expect(r.success, JSON.stringify(r)).toBe(true);
  return r.data?.calls ?? [];
}

async function listCallIds(day: ShopDay): Promise<Set<number>> {
  return new Set((await listCalls(day)).map((c) => c.id));
}

/** `day` minus `n` calendar days, as YYYY-MM-DD (pure date math, no zone). */
function daysBefore(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

function mcpCall(
  page: Page,
  accessToken: string,
  id: number,
  name: string,
  args: Record<string, unknown>,
) {
  return page.request.post(`${BACKEND_URL}/mcp`, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    data: {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    },
  });
}

test("ChatGPT connects through the sign-in pages, answers, and Disconnect cuts it off", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const day = await openShopDay(browser);
  const { page } = day;
  try {
    // ── 0. Leftovers from an earlier failed run: end them, note the ids ──
    for (const c of await listConnections(day)) {
      if (c.status !== "active") continue;
      const r = await postJson<{ success: boolean }>(
        day,
        `/api/chatgpt-connections/${c.id}/disconnect`,
      );
      expect(r.success, `leftover connection ${c.id}`).toBe(true);
    }
    const idsBefore = new Set((await listConnections(day)).map((c) => c.id));
    const callIdsBefore = await listCallIds(day);

    // ── 1. Register a client (as ChatGPT does) ───────────────────────────
    const reg = await page.request.post(`${BACKEND_URL}/oauth/register`, {
      data: { client_name: "ChatGPT e2e", redirect_uris: [REDIRECT_URI] },
    });
    expect(reg.status()).toBe(201);
    const client = (await reg.json()) as { client_id: string };
    expect(client.client_id).toBeTruthy();

    // ── 2. Sign in + consent IN THE BROWSER; capture the code ────────────
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = `e2e-${day.stamp}`;

    // Held in an object: TS does not see a closure assigning a `let`.
    const captured: { location: string | null; chatgptHit: boolean } = {
      location: null,
      chatgptHit: false,
    };
    await page.route(
      `${BACKEND_URL}/oauth/authorize/consent`,
      async (route) => {
        const resp = await route.fetch({ maxRedirects: 0 });
        captured.location = resp.headers()["location"] ?? null;
        await route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<p>Back to ChatGPT (stub)</p>",
        });
      },
    );
    // Second fence: never reach the real chatgpt.com with a live code.
    await page.route("https://chatgpt.com/**", async (route) => {
      captured.chatgptHit = true;
      await route.fulfill({ status: 200, body: "stub" });
    });

    const authorize = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      resource: MCP_RESOURCE,
      scope: "shop.read",
    });
    await page.goto(`${BACKEND_URL}/oauth/authorize?${authorize}`);
    await page.locator("#shop").fill(SHOP_SLUG);
    await page.locator("#username").fill("admin");
    await page.locator("#password").fill("admin123");
    await page
      .locator('form[action="/oauth/authorize/sign-in"] button[type="submit"]')
      .click();

    const allow = page.locator('button[name="decision"][value="allow"]');
    await expect(allow, "consent page after the admin signs in").toBeVisible({
      timeout: 15_000,
    });
    await allow.click();
    await expect(page.getByText("Back to ChatGPT (stub)")).toBeVisible();

    expect(
      captured.location,
      "the consent POST answered with a redirect",
    ).toBeTruthy();
    const loc = new URL(captured.location ?? "");
    expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT_URI);
    expect(loc.searchParams.get("state")).toBe(state);
    expect(loc.searchParams.get("iss")).toBe(BACKEND_URL);
    const code = loc.searchParams.get("code");
    expect(code, "authorization code in the redirect").toBeTruthy();
    expect(captured.chatgptHit, "the redirect was captured, not followed").toBe(
      false,
    );

    // ── 3. Token exchange, then two questions over /mcp ──────────────────
    const tokRes = await page.request.post(`${BACKEND_URL}/oauth/token`, {
      form: {
        grant_type: "authorization_code",
        code: code as string,
        redirect_uri: REDIRECT_URI,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: MCP_RESOURCE,
      },
    });
    expect(tokRes.status()).toBe(200);
    const tok = (await tokRes.json()) as { access_token: string };
    expect(tok.access_token.startsWith("ltc_")).toBe(true);

    // Today first (no day = today), then the 4 days before it, back to back:
    // a burst the Recent questions table folds into one row.
    const today = beirutToday();
    for (let n = 0; n < 5; n += 1) {
      const asked = daysBefore(today, n);
      const salesRes = await mcpCall(
        page,
        tok.access_token,
        1 + n,
        "get_sales_summary",
        n === 0 ? {} : { day: asked },
      );
      expect(salesRes.status()).toBe(200);
      const sales = (await salesRes.json()) as McpResponse;
      expect(sales.error, JSON.stringify(sales)).toBeUndefined();
      expect(sales.result?.isError ?? false, JSON.stringify(sales)).toBe(false);
      expect(sales.result?.structuredContent?.day).toBe(asked);
    }

    const debtorsRes = await mcpCall(
      page,
      tok.access_token,
      6,
      "list_debtors",
      {},
    );
    expect(debtorsRes.status()).toBe(200);
    const debtors = (await debtorsRes.json()) as McpResponse;
    expect(debtors.result?.isError ?? false, JSON.stringify(debtors)).toBe(
      false,
    );

    // The new connection = the id that was not there before (identity).
    const created = (await listConnections(day)).filter(
      (c) => !idsBefore.has(c.id),
    );
    expect(created, "exactly one new connection").toHaveLength(1);
    const conn = created[0];
    expect(conn.status).toBe("active");
    expect(conn.connected_by).toBe("admin");
    expect(conn.last_used_at, "the questions touched last used").toBeTruthy();

    const newCalls = (await listCalls(day)).filter(
      (c) => !callIdsBefore.has(c.id),
    );
    expect(newCalls, "one call row per question").toHaveLength(6);
    for (const c of newCalls) {
      expect(c.connection_id, "each call names its connection").toBe(conn.id);
    }
    const salesIds = newCalls
      .filter((c) => c.tool === "get_sales_summary")
      .map((c) => c.id);
    expect(salesIds).toHaveLength(5);
    const debtsCall = newCalls.find((c) => c.tool === "list_debtors");
    expect(debtsCall, "the debts call").toBeTruthy();

    // ── 4. Settings › People › ChatGPT ───────────────────────────────────
    await page.unroute(`${BACKEND_URL}/oauth/authorize/consent`);
    await page.goto("/#/settings");
    const menu = page.getByRole("navigation", { name: "Settings" });
    await expect(menu).toBeVisible({ timeout: 20_000 });
    const tab = menu.getByRole("button", { name: "ChatGPT" });
    await expect(
      tab,
      "tab shown once the server says the app is on",
    ).toBeVisible({
      timeout: 20_000,
    });
    await tab.click();

    const row = page.getByTestId(`chatgpt-connection-${conn.id}`);
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText("Connected by admin");
    await expect(row).toContainText("Last used");
    // The five sales questions: ONE folded row, by its newest call's id.
    const group = page.getByTestId(
      `chatgpt-call-group-${Math.max(...salesIds)}`,
    );
    await expect(group).toBeVisible();
    await expect(group).toContainText("Sales ×5");
    await expect(group).toContainText("Answered");
    const debtsRow = page.getByTestId(`chatgpt-call-${debtsCall!.id}`);
    await expect(debtsRow).toBeVisible();
    await expect(debtsRow).toContainText("Debts");
    await expect(debtsRow).toContainText("Answered");
    for (const id of salesIds) {
      await expect(page.getByTestId(`chatgpt-call-${id}`)).toHaveCount(0);
    }

    await group.scrollIntoViewIfNeeded();
    await page.mouse.move(5, 5); // no hover highlight in the picture
    await page.screenshot({ path: SCREENSHOT, animations: "disabled" });

    // Expand: the five calls show underneath, each answered.
    const toggle = group.getByRole("button", { name: /Show these 5 questions/ });
    await toggle.click();
    await expect(
      group.getByRole("button", { name: "Hide these questions" }),
    ).toHaveAttribute("aria-expanded", "true");
    for (const id of salesIds) {
      const callRow = page.getByTestId(`chatgpt-call-${id}`);
      await expect(callRow).toBeVisible();
      await expect(callRow).toContainText("Answered");
    }

    // ── 5. Disconnect through the in-page confirm ────────────────────────
    await row.getByRole("button", { name: "Disconnect" }).click();
    const dialog = page.getByRole("dialog", { name: "Disconnect ChatGPT?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Disconnect" }).click();
    await expect(row).toContainText("Disconnected", { timeout: 15_000 });
    await expect(row.getByRole("button", { name: "Disconnect" })).toHaveCount(
      0,
    );

    const after = (await listConnections(day)).find((c) => c.id === conn.id);
    expect(after?.status).toBe("disconnected");

    const refused = await mcpCall(
      page,
      tok.access_token,
      3,
      "get_sales_summary",
      {},
    );
    expect(refused.status()).toBe(401);
    expect(refused.headers()["www-authenticate"]).toContain(
      'error="invalid_token"',
    );
  } finally {
    await day.context.close();
  }
});
