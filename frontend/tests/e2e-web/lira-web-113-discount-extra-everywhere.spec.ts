/**
 * lira-web-111 — LIRA-413: Discount + Extra on every payment form, and the
 * two Shop Config switches that turn each side off, over the web transport
 * (rule 19). Table-driven (rule 28d).
 *
 *  1. Shop Config: the "Allow discount" / "Allow extra" switches save through
 *     the real page (What's new screenshot). Then a table over the four
 *     switch states × {POS checkout, Vouchers}: each screen offers exactly
 *     the sides that are on. With a side off, a stale payload that still
 *     carries it is refused by the server and moves no money.
 *  2. POS sale: $2 Discount and $2 Extra (table) — payload, SALE row and the
 *     General USD drawer delta. The Discount case saves the POS screenshot.
 *  3. Vouchers: a $50 voucher with a $2 Extra, paid $52 (screenshot).
 *  4. POS sale details → Refund Sale with a $2 Discount: the shop hands back
 *     $2 less, and the drawer moves by exactly that (screenshot).
 *  5. Settle screens (table: Debts / Suppliers / Partners × Discount via
 *     Waive / Extra): payload keys, drawer + balance + Extra income/expense
 *     deltas, then void → all back to 0 (saves the settle screenshot).
 *  6. Payout screens (table: OMT receive on Services / Exchange payout ×
 *     Discount / Extra): a $2 Discount hands out $102 (rounding_given_usd +
 *     payout_adjustment, one "Discount given" expense), a $2 Extra hands out
 *     $98 (kept_change_usd + marker); drawer deltas, then void → 0.
 *
 * Rule 15: the web DB accumulates — rows are matched by identity (sale id,
 * voucher id, refund id), every money check is a delta around its own action.
 * Both switches are put back ON in afterAll, whatever happened, so later
 * specs see the default.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import {
  test,
  expect,
  loginAsAdmin,
  gotoAndSettle,
  unlockProfitsOverRest,
  BACKEND_URL,
} from "./fixtures";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.join(__dirname, "../../public/whats-new/1.36.0");
const SHOT_SWITCHES = path.join(SHOT_DIR, "discount-extra-switches.png");
const SHOT_POS = path.join(SHOT_DIR, "pos-discount-line.png");
const SHOT_VOUCHER = path.join(SHOT_DIR, "voucher-extra.png");
const SHOT_REFUND = path.join(SHOT_DIR, "refund-discount.png");
const SHOT_SETTLE = path.join(SHOT_DIR, "settle-discount.png");
const SHOT_PAYOUT = path.join(SHOT_DIR, "payout-discount-extra.png");

const DISCOUNT_KEY = "allow_payment_discount";
const EXTRA_KEY = "allow_payment_extra";
const DISCOUNTS_OFF = "Discounts are turned off in Settings.";
const EXTRAS_OFF = "Extras are turned off in Settings.";

type Auth = { Authorization: string };

/** The admin's token, kept so afterAll can restore the switches. */
let adminToken: string | null = null;
/** Shop Config refuses to save without a shop name, and the fresh web test
 *  DB has none: the spec types one, and afterAll puts the original back. */
let originalShopName: string | null = null;

async function authOf(page: Page): Promise<Auth> {
  await loginAsAdmin(page);
  const token = await page.evaluate(() => localStorage.getItem("liratek.jwt"));
  expect(token, "no JWT after login").toBeTruthy();
  adminToken = token;
  return { Authorization: `Bearer ${token}` };
}

async function getJson<T>(page: Page, auth: Auth, p: string): Promise<T> {
  return (await (
    await page.request.get(`${BACKEND_URL}${p}`, { headers: auth })
  ).json()) as T;
}
async function postJson<T>(
  page: Page,
  auth: Auth,
  p: string,
  data?: unknown,
): Promise<T> {
  return (await (
    await page.request.post(`${BACKEND_URL}${p}`, { headers: auth, data })
  ).json()) as T;
}

async function readSwitches(
  page: Page,
  auth: Auth,
): Promise<{ discount: boolean; extra: boolean }> {
  const r = await getJson<
    | Array<{ key_name: string; value: string }>
    | {
        success?: boolean;
        settings?: Array<{ key_name: string; value: string }>;
      }
  >(page, auth, "/api/settings");
  const rows = Array.isArray(r) ? r : (r.settings ?? []);
  const map = new Map(rows.map((s) => [s.key_name, s.value]));
  return {
    discount: map.get(DISCOUNT_KEY) !== "disabled",
    extra: map.get(EXTRA_KEY) !== "disabled",
  };
}

/** Set both switches over REST, then reload so the page reads them again
 *  (FeatureFlagContext loads on sign-in / "feature-flags-changed" only). */
async function setSwitches(
  page: Page,
  auth: Auth,
  discount: boolean,
  extra: boolean,
): Promise<void> {
  for (const [key, on] of [
    [DISCOUNT_KEY, discount],
    [EXTRA_KEY, extra],
  ] as const) {
    const r = await (
      await page.request.put(`${BACKEND_URL}/api/settings/${key}`, {
        headers: auth,
        data: { value: on ? "enabled" : "disabled" },
      })
    ).json();
    expect(r.success, JSON.stringify(r)).toBeTruthy();
  }
  expect(await readSwitches(page, auth)).toEqual({ discount, extra });
  await page.reload();
}

async function generalUsd(page: Page, auth: Auth): Promise<number> {
  const r = await getJson<{
    success: boolean;
    balances: { generalDrawer: { usd: number } };
  }>(page, auth, "/api/dashboard/drawer-balances");
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  return r.balances.generalDrawer.usd;
}

async function createProduct(
  page: Page,
  auth: Auth,
  name: string,
  price: number,
): Promise<number> {
  const r = await postJson<{ success: boolean; data: { id: number } }>(
    page,
    auth,
    "/api/inventory/products",
    {
      name,
      category: "General",
      cost_price_usd: Math.round(price * 50) / 100,
      retail_price_usd: price,
      stock: 20,
      min_stock_threshold: 0,
    },
  );
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  return r.data.id;
}

async function createClient(
  page: Page,
  auth: Auth,
  name: string,
  phone: string,
): Promise<number> {
  const r = await postJson<{ data?: { id: number }; id?: number }>(
    page,
    auth,
    "/api/clients",
    { full_name: name, phone_number: phone },
  );
  const id = (r.data?.id ?? r.id) as number;
  expect(id, JSON.stringify(r)).toBeTruthy();
  return id;
}

/** An active session turns POS checkout into "add to basket", where the
 *  Extra is not offered — close every one first (as lira-web-058 does). */
async function closeActiveSessions(page: Page, auth: Auth): Promise<void> {
  const r = await getJson<{
    success: boolean;
    sessions?: Array<{ id: number }>;
  }>(page, auth, "/api/sessions/active-list");
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  for (const s of r.sessions ?? []) {
    const closed = await postJson<{ success: boolean }>(
      page,
      auth,
      `/api/sessions/${s.id}/close`,
    );
    expect(closed.success, JSON.stringify(closed)).toBeTruthy();
  }
}

type TxnRow = {
  id: number;
  type: string;
  source_id: number | null;
  amount_usd: number;
  extra_usd: number | null;
};
async function saleTxn(
  page: Page,
  auth: Auth,
  saleId: number,
): Promise<TxnRow> {
  const r = await getJson<{ success: boolean; transaction: TxnRow }>(
    page,
    auth,
    `/api/transactions/by-source/sales/${saleId}`,
  );
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  expect(r.transaction.type).toBe("SALE");
  return r.transaction;
}

// ── What each screen offers ─────────────────────────────────────────────────
// The adjust line is either a Discount|Extra switch (both sides on) or a
// single field labelled "Discount" or "Extra". POS's own Discount field has
// no aria-label (only its Extra field has one), so it is matched by testid
// minus the Extra label.
async function offered(
  scope: Locator,
): Promise<{ discount: boolean; extra: boolean }> {
  const sw = await scope.getByTestId("discount-mode-extra").count();
  const discountLabel = await scope
    .getByLabel("Discount", { exact: true })
    .count();
  const posDiscount = await scope
    .locator(
      '[data-testid="checkout-discount-input"]:not([aria-label="Extra"])',
    )
    .count();
  const extraLabel = await scope.getByLabel("Extra", { exact: true }).count();
  return {
    discount:
      (await scope.getByTestId("discount-mode-discount").count()) > 0 ||
      discountLabel > 0 ||
      posDiscount > 0,
    extra: sw > 0 || extraLabel > 0,
  };
}

async function openPosCheckout(
  page: Page,
  productName: string,
): Promise<Locator> {
  await page.goto("/#/pos");
  await expect(page.locator("#root")).not.toContainText("Something went wrong");
  const search = page.getByPlaceholder("Search products by name or barcode...");
  await expect(search).toBeVisible({ timeout: 15_000 });
  await search.fill(productName);
  await page.locator(`text=${productName}`).first().click();
  await page.getByRole("button", { name: /Proceed to Checkout/i }).click();
  const modal = page.getByTestId("checkout-modal");
  await expect(modal).toBeVisible({ timeout: 10_000 });
  await expect(modal.getByTestId("multi-payment-input")).toBeVisible();
  return modal;
}

async function openVoucherForm(
  page: Page,
  clientName: string,
  amount: string,
): Promise<Locator> {
  await page.goto("/#/vouchers");
  await expect(page.locator("#root")).not.toContainText("Something went wrong");
  await page.getByPlaceholder("Search or enter client name").fill(clientName);
  await page
    .getByRole("button", { name: new RegExp(`^${clientName}`) })
    .first()
    .click();
  await page.getByTestId("voucher-amount").fill(amount);
  // LIRA-387: picking a client switches the payment to their account; these
  // sales are paid in cash.
  await page
    .locator('select[data-testid^="payment-method-"]')
    .first()
    .selectOption("CASH");
  const mpi = page.getByTestId("multi-payment-input");
  await expect(mpi).toBeVisible({ timeout: 10_000 });
  return mpi;
}

const SWITCH_STATES = [
  { discount: false, extra: false, how: "ui" as const },
  { discount: false, extra: true, how: "rest" as const },
  { discount: true, extra: false, how: "rest" as const },
  { discount: true, extra: true, how: "ui" as const },
];

// ── Settle screens (LIRA-413 US2) ───────────────────────────────────────────
type SettleCtx = { id: number; name: string };
type SettleBody = { success: boolean; id?: number; error?: string };
type Payload = Record<string, unknown>;
type PerCurrency = { per_currency?: { USD?: Record<string, unknown> } };

interface SettleScreen {
  name: string;
  /** The shop hands the money out (supplier) vs takes it in. */
  shopPays: boolean;
  /** Saves the What's new picture of the Discount + Waive line. */
  screenshot?: boolean;
  /** Something owed $100 on a fresh counterparty. */
  seed: (page: Page, auth: Auth) => Promise<SettleCtx>;
  open: (page: Page, ctx: SettleCtx) => Promise<Locator>;
  /** What is still owed (either direction), in USD. */
  balance: (page: Page, auth: Auth, ctx: SettleCtx) => Promise<number>;
  submit: (
    page: Page,
    ctx: SettleCtx,
  ) => Promise<{ payload: Payload; body: SettleBody }>;
  checkPayload: (side: "discount" | "extra", payload: Payload) => void;
  settlementTxnId: (
    page: Page,
    auth: Auth,
    ctx: SettleCtx,
    body: SettleBody,
  ) => Promise<number>;
}

const payAmount = (scope: Locator) =>
  scope.locator('input[data-testid^="payment-amount-"]').first();
const amountOf = async (scope: Locator) =>
  Number((await payAmount(scope).inputValue()).replace(/,/g, ""));

async function browserToday(page: Page): Promise<string> {
  return page.evaluate(() => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  });
}

/** Today is never picked by default on the day calendar: pick it. */
async function pickToday(page: Page, scope: Locator): Promise<void> {
  const today = await browserToday(page);
  const btn = scope.locator(`[data-day="${today}"] button`);
  await expect(btn).toBeVisible({ timeout: 15_000 });
  if ((await btn.getAttribute("aria-pressed")) !== "true") await btn.click();
  await expect(btn).toHaveAttribute("aria-pressed", "true");
}

async function submitAndCapture(
  page: Page,
  pathRe: RegExp,
  click: () => Promise<void>,
): Promise<{ payload: Payload; body: SettleBody }> {
  const [resp] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        pathRe.test(new URL(r.url()).pathname),
    ),
    click(),
  ]);
  return {
    payload: resp.request().postDataJSON() as Payload,
    body: (await resp.json()) as SettleBody,
  };
}

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Profits → "Extra charges" (USD) over yesterday..tomorrow (rule 27). */
async function extraChargesUsd(page: Page, auth: Auth): Promise<number> {
  const r = await getJson<{
    success: boolean;
    data: Array<{ module: string; profit_usd: number }>;
  }>(page, auth, `/api/profits/by-module?from=${isoDay(-1)}&to=${isoDay(1)}`);
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  return r.data.find((m) => m.module === "EXTRA_CHARGE")?.profit_usd ?? 0;
}

/** "Extra paid" expenses naming this counterparty that still count: a row
 *  whose parent was voided stays listed but is marked refunded. */
async function extraPaidUsd(
  page: Page,
  auth: Auth,
  name: string,
): Promise<number> {
  const r = await getJson<{
    success: boolean;
    expenses: Array<{
      category: string;
      description: string;
      amount_usd: number;
      is_refunded?: number | null;
    }>;
  }>(page, auth, "/api/expenses/history");
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  return r.expenses
    .filter(
      (e) =>
        e.category === "Extra paid" &&
        e.description.includes(name) &&
        !e.is_refunded,
    )
    .reduce((t, e) => t + e.amount_usd, 0);
}

async function settleSnapshot(
  page: Page,
  auth: Auth,
  sc: SettleScreen,
  ctx: SettleCtx,
): Promise<{
  drawer: number;
  balance: number;
  extraIncome: number;
  extraExpense: number;
}> {
  return {
    drawer: await generalUsd(page, auth),
    balance: await sc.balance(page, auth, ctx),
    extraIncome: await extraChargesUsd(page, auth),
    extraExpense: await extraPaidUsd(page, auth, ctx.name),
  };
}

const SETTLE_SCREENS: SettleScreen[] = [
  {
    name: "Debts",
    shopPays: false,
    screenshot: true,
    seed: async (page, auth) => {
      const stamp = String(Date.now()).slice(-6);
      const name = `L412 Debt ${stamp}`;
      const id = await createClient(page, auth, name, `0381${stamp}`);
      const r = await postJson<{ success: boolean }>(
        page,
        auth,
        "/api/debts/account-entry",
        {
          direction: "debt",
          clientId: id,
          amountUSD: 100,
          amountLBP: 0,
          moveCash: false,
        },
      );
      expect(r.success, JSON.stringify(r)).toBeTruthy();
      return { id, name };
    },
    open: async (page, ctx) => {
      await gotoAndSettle(page, "/#/debts");
      await page.getByPlaceholder(/Search client/i).fill(ctx.name);
      await page
        .locator("button")
        .filter({ hasText: ctx.name })
        .first()
        .click();
      await page
        .locator("button")
        .filter({ hasText: /Settle Debt/i })
        .first()
        .click();
      const box = page.getByTestId("multi-payment-input");
      await expect(box).toBeVisible({ timeout: 15_000 });
      return box;
    },
    balance: async (page, auth, ctx) =>
      (
        await getJson<{ data: { balance_usd: number } }>(
          page,
          auth,
          `/api/debts/clients/${ctx.id}/balance`,
        )
      ).data.balance_usd,
    submit: (page) =>
      submitAndCapture(page, /\/api\/debts\/repayments$/, () =>
        page.getByRole("button", { name: /^Confirm Payment$/ }).click(),
      ),
    checkPayload: (side, p) => {
      if (side === "discount") {
        expect(p.amountUSD).toBeCloseTo(98, 2);
        expect(p.discount).toEqual(expect.objectContaining({ amount_usd: 2 }));
        expect(p.extra_usd).toBeUndefined();
      } else {
        expect(p.amountUSD).toBeCloseTo(100, 2);
        expect(p.extra_usd).toBe(2);
        expect(p.discount).toBeUndefined();
      }
    },
    settlementTxnId: async (page, auth, ctx, body) => {
      const r = await getJson<{
        success: boolean;
        transactions: Array<{
          id: number;
          type: string;
          source_id: number | null;
          amount_usd: number;
        }>;
      }>(page, auth, `/api/transactions/client/${ctx.id}?limit=50`);
      const rows = r.transactions.filter(
        (t) => t.amount_usd > 0 && t.type !== "DEBT",
      );
      const row =
        rows.find((t) => t.source_id === body.id) ??
        (rows.length === 1 ? rows[0] : undefined);
      expect(row, JSON.stringify({ body, rows: r.transactions })).toBeTruthy();
      return row!.id;
    },
  },
  {
    name: "Suppliers",
    shopPays: true,
    seed: async (page, auth) => {
      const name = `L412 Sup ${String(Date.now()).slice(-6)}`;
      const sup = await postJson<{ success: boolean; id: number }>(
        page,
        auth,
        "/api/suppliers",
        { name },
      );
      expect(sup.success, JSON.stringify(sup)).toBeTruthy();
      const led = await postJson<{ success: boolean }>(
        page,
        auth,
        `/api/suppliers/${sup.id}/ledger`,
        {
          entry_type: "TOP_UP",
          amount_usd: 100,
          amount_lbp: 0,
          note: "L412 owed",
        },
      );
      expect(led.success, JSON.stringify(led)).toBeTruthy();
      return { id: sup.id, name };
    },
    open: async (page, ctx) => {
      await gotoAndSettle(page, "/#/suppliers");
      // A supplier with no module is listed under "Products".
      const tile = page.getByTestId(`supplier-tile-${ctx.id}`);
      if (!(await tile.isVisible())) {
        await page.getByTestId("supplier-category-products").click();
      }
      await tile.click();
      await page.getByTestId("supplier-settle-by-day-button").click();
      const sheet = page.getByTestId("supplier-account-settle-sheet");
      await expect(sheet).toBeVisible({ timeout: 15_000 });
      await pickToday(page, sheet);
      const usd = sheet.getByTestId("supplier-account-settle-section-usd");
      await expect(usd).toBeVisible({ timeout: 15_000 });
      return usd;
    },
    balance: async (page, auth, ctx) => {
      const r = await getJson<{
        success: boolean;
        balances: Array<{ supplier_id: number; total_usd: number }>;
      }>(page, auth, "/api/suppliers/balances");
      return r.balances.find((b) => b.supplier_id === ctx.id)?.total_usd ?? 0;
    },
    submit: (page, ctx) =>
      submitAndCapture(
        page,
        new RegExp(`/api/suppliers/${ctx.id}/settle-account$`),
        () => page.getByTestId("supplier-account-settle-submit").click(),
      ),
    checkPayload: (side, p) => {
      const usd = (p as PerCurrency).per_currency?.USD ?? {};
      if (side === "discount") {
        expect(usd.waive).toBe(2);
        expect(usd.extra).toBeUndefined();
      } else {
        expect(usd.extra).toBe(2);
        expect(usd.waive).toBeUndefined();
      }
    },
    settlementTxnId: async (page, auth, _ctx, body) => {
      // The response id is the settlement's own supplier_ledger row (not a
      // transaction id); the transaction is found by that source.
      const r = await getJson<{
        success: boolean;
        transaction: { id: number; type: string } | null;
      }>(page, auth, `/api/transactions/by-source/supplier_ledger/${body.id}`);
      expect(r.transaction?.type, JSON.stringify({ body, r })).toBe(
        "SUPPLIER_SETTLEMENT",
      );
      return r.transaction!.id;
    },
  },
  {
    name: "Partners",
    shopPays: false,
    seed: async (page, auth) => {
      const name = `L412 Par ${String(Date.now()).slice(-6)}`;
      const p = await postJson<{ success: boolean; data: { id: number } }>(
        page,
        auth,
        "/api/partners",
        { name },
      );
      expect(p.success, JSON.stringify(p)).toBeTruthy();
      const t = await postJson<{ success: boolean }>(
        page,
        auth,
        "/api/partners/transactions",
        {
          partnerId: p.data.id,
          transactionType: "ADJUSTMENT",
          amount: 100,
          currency: "USD",
          direction: "DEBIT",
        },
      );
      expect(t.success, JSON.stringify(t)).toBeTruthy();
      return { id: p.data.id, name };
    },
    open: async (page, ctx) => {
      await gotoAndSettle(page, "/#/partners");
      await page.getByText(ctx.name, { exact: true }).first().click();
      await page
        .getByRole("button", { name: "Settle", exact: true })
        .first()
        .click();
      // The by-day sheet shows its payment box once a day is picked.
      await pickToday(page, page.locator("body"));
      const box = page.getByTestId("multi-payment-input");
      await expect(box).toBeVisible({ timeout: 15_000 });
      return box;
    },
    balance: async (page, auth, ctx) =>
      (
        await getJson<{ balance: { usd: number } }>(
          page,
          auth,
          `/api/partners/${ctx.id}/balance`,
        )
      ).balance.usd,
    submit: (page) =>
      submitAndCapture(page, /\/api\/partners\/settle-days$/, () =>
        page.getByTestId("partner-settle-submit").click(),
      ),
    checkPayload: (side, p) => {
      const usd = (p as PerCurrency).per_currency?.USD ?? {};
      if (side === "discount") {
        expect(usd.forgive).toEqual(expect.objectContaining({ amount: 2 }));
        expect(usd.extra).toBeUndefined();
      } else {
        expect(usd.extra).toBe(2);
        expect(usd.forgive).toBeUndefined();
      }
    },
    settlementTxnId: async (page, auth, _ctx, body) => {
      // settle-days answers with the settlement's transaction id.
      const r = await getJson<{
        success: boolean;
        transaction: { id: number; type: string };
      }>(page, auth, `/api/transactions/${body.id}`);
      expect(r.transaction?.type, JSON.stringify({ body, r })).toBe(
        "PARTNER_SETTLEMENT",
      );
      return r.transaction.id;
    },
  },
];

// ── Payout screens (LIRA-413 T037) ──────────────────────────────────────────
// The shop pays the customer $100. Discount $2 → hands out $102 (booked
// "Discount given"); Extra $2 → hands out $98 (the shop keeps $2).
interface PayoutScreen {
  name: string;
  /** Saves the What's new picture of the payout line. */
  screenshot?: boolean;
  /** Opens the screen with a $100 cash payout ready; returns the box. */
  open: (page: Page, stamp: string) => Promise<Locator>;
  submit: (page: Page) => Promise<{ payload: Payload; body: SettleBody }>;
  /** Customer money taken in per currency (Exchange: the LBP side). */
  takenIn: { usd: number; lbp: number };
  /** The unified transaction of the saved payout. */
  txnId: (page: Page, auth: Auth, body: SettleBody) => Promise<number>;
}

/** Every drawer's USD and LBP added up: the payout's money, whichever
 *  drawer it left. */
async function allDrawers(
  page: Page,
  auth: Auth,
): Promise<{ usd: number; lbp: number }> {
  const r = await getJson<{
    success: boolean;
    balances: Record<string, Record<string, number>>;
  }>(page, auth, "/api/closing/system-expected-balances-dynamic");
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  let usd = 0;
  let lbp = 0;
  for (const cur of Object.values(r.balances)) {
    usd += cur.USD ?? 0;
    lbp += cur.LBP ?? 0;
  }
  return { usd, lbp };
}

type ExpenseRow = {
  id: number;
  category: string;
  amount_usd: number;
  is_refunded?: number | null;
};
async function discountGivenExpenses(
  page: Page,
  auth: Auth,
): Promise<ExpenseRow[]> {
  const r = await getJson<{ success: boolean; expenses: ExpenseRow[] }>(
    page,
    auth,
    "/api/expenses/history",
  );
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  return r.expenses.filter((e) => e.category === "Discount given");
}

async function txnBySource(
  page: Page,
  auth: Auth,
  table: string,
  id: number | undefined,
): Promise<number> {
  const r = await getJson<{
    success: boolean;
    transaction: { id: number } | null;
  }>(page, auth, `/api/transactions/by-source/${table}/${id}`);
  expect(r.transaction, JSON.stringify({ table, id, r })).toBeTruthy();
  return r.transaction!.id;
}

const EXCHANGE_RATE = 89_500;
const PAYOUT_SCREENS: PayoutScreen[] = [
  {
    name: "OMT receive (Services)",
    screenshot: true,
    open: async (page, stamp) => {
      await gotoAndSettle(page, "/#/omt-whish");
      const receive = page.getByRole("button", { name: /OMT\s*↓/ });
      await expect(receive).toBeVisible({ timeout: 20_000 });
      await receive.click();
      await page.getByPlaceholder("0.00").nth(0).fill("100");
      await page.locator("#service-receiver-name").fill(`L412 Payout ${stamp}`);
      await page.getByPlaceholder("Receiver phone").fill(`79${stamp}`);
      await page
        .locator('[data-testid^="payment-method-"]')
        .first()
        .selectOption("CASH");
      const box = page.getByTestId("multi-payment-input").first();
      await expect(box).toBeVisible();
      return box;
    },
    submit: (page) =>
      submitAndCapture(page, /\/api\/services\/transactions$/, () =>
        page.getByRole("button", { name: "Record Receive" }).click(),
      ),
    takenIn: { usd: 0, lbp: 0 },
    txnId: (page, auth, body) =>
      txnBySource(page, auth, "financial_services", body.id),
  },
  {
    name: "Exchange payout",
    open: async (page) => {
      await gotoAndSettle(page, "/#/exchange");
      await page
        .getByText("From", { exact: true })
        .locator("xpath=following-sibling::div[1]")
        .getByRole("button", { name: "LBP", exact: true })
        .click();
      await page
        .getByText("To", { exact: true })
        .locator("xpath=following-sibling::div[1]")
        .getByRole("button", { name: "USD", exact: true })
        .click();
      await page
        .locator("label", { hasText: "You Receive" })
        .locator("xpath=following-sibling::div[1]//input")
        .fill(String(100 * EXCHANGE_RATE));
      await page
        .getByTestId("exchange-direct-rate-input")
        .fill(String(EXCHANGE_RATE));
      await page.getByRole("button", { name: /Proceed to Payout/i }).click();
      const box = page.getByTestId("multi-payment-input").first();
      await expect(box).toBeVisible({ timeout: 10_000 });
      return box;
    },
    submit: (page) =>
      submitAndCapture(page, /\/api\/exchange\/transactions$/, () =>
        page.getByRole("button", { name: /^Pay\s/i }).click(),
      ),
    takenIn: { usd: 0, lbp: 100 * EXCHANGE_RATE },
    txnId: (page, auth, body) =>
      txnBySource(page, auth, "exchange_transactions", body.id),
  },
];

test.describe.serial("LIRA-413 discount and extra everywhere (web)", () => {
  test.afterAll(async ({ playwright }) => {
    // Always leave both switches ON for the specs that run after this one.
    if (!adminToken) return;
    const rc = await playwright.request.newContext();
    try {
      const headers = { Authorization: `Bearer ${adminToken}` };
      for (const key of [DISCOUNT_KEY, EXTRA_KEY]) {
        await rc.put(`${BACKEND_URL}/api/settings/${key}`, {
          headers,
          data: { value: "enabled" },
        });
      }
      if (originalShopName !== null) {
        await rc.put(`${BACKEND_URL}/api/settings/shop_name`, {
          headers,
          data: { value: originalShopName },
        });
      }
    } finally {
      await rc.dispose();
    }
  });

  test("LIRA-413: Shop Config switches decide what POS checkout and Vouchers offer; the server refuses a side that is off", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const auth = await authOf(page);
    await setSwitches(page, auth, true, true);
    await closeActiveSessions(page, auth);

    const stamp = String(Date.now()).slice(-6);
    const productName = `L412 Probe ${stamp}`;
    const productId = await createProduct(page, auth, productName, 20);
    const clientName = `L412 Probe ${stamp}`;
    const clientId = await createClient(page, auth, clientName, `71${stamp}`);

    /** Flip the switches through the real Shop Config page and save. */
    const setThroughUi = async (discount: boolean, extra: boolean) => {
      await page.goto("/#/settings");
      const menu = page.getByRole("navigation", { name: "Settings" });
      await expect(menu).toBeVisible({ timeout: 20_000 });
      await menu.getByRole("button", { name: "Shop Config" }).click();
      const sDiscount = page.getByTestId("shop-allow-discount");
      const sExtra = page.getByTestId("shop-allow-extra");
      await expect(sDiscount).toBeVisible({ timeout: 15_000 });
      const shopName = page.getByRole("textbox", { name: "Shop Name" });
      if ((await shopName.inputValue()).trim() === "") {
        if (originalShopName === null) originalShopName = "";
        await shopName.fill("Cedar Mobile");
      }
      for (const [sw, want] of [
        [sDiscount, discount],
        [sExtra, extra],
      ] as const) {
        if ((await sw.getAttribute("aria-checked")) !== String(want)) {
          await sw.click();
        }
        await expect(sw).toHaveAttribute("aria-checked", String(want));
      }
      const saved = Promise.all(
        [DISCOUNT_KEY, EXTRA_KEY].map((key) =>
          page.waitForResponse(
            (r) =>
              r.request().method() === "PUT" &&
              r.url().endsWith(`/api/settings/${key}`),
            { timeout: 15_000 },
          ),
        ),
      );
      await page.getByTestId("shop-config-save").click();
      for (const r of await saved) {
        expect((await r.json()).success).toBeTruthy();
      }
      expect(await readSwitches(page, auth)).toEqual({ discount, extra });
      if (discount && extra) {
        await sDiscount.scrollIntoViewIfNeeded();
        await page.mouse.move(5, 5);
        await page.screenshot({ path: SHOT_SWITCHES, animations: "disabled" });
      }
      await page.reload();
    };

    for (const state of SWITCH_STATES) {
      const label = `discount ${state.discount ? "on" : "off"}, extra ${state.extra ? "on" : "off"}`;
      await test.step(label, async () => {
        if (state.how === "ui") await setThroughUi(state.discount, state.extra);
        else await setSwitches(page, auth, state.discount, state.extra);

        // Screens (table, rule 28d): each offers exactly the sides that are on.
        const screens: Array<{ name: string; open: () => Promise<Locator> }> = [
          {
            name: "POS checkout",
            open: () => openPosCheckout(page, productName),
          },
          {
            name: "Vouchers",
            open: () => openVoucherForm(page, clientName, "50"),
          },
        ];
        for (const screen of screens) {
          const scope = await screen.open();
          await expect
            .poll(() => offered(scope), {
              message: `${screen.name} with ${label}`,
              timeout: 10_000,
            })
            .toEqual({ discount: state.discount, extra: state.extra });
          await page.reload();
        }

        // A stale payload still carrying a side that is off is refused, and
        // moves no money.
        if (!state.discount) {
          const before = await generalUsd(page, auth);
          const r = await postJson<{ success: boolean; error?: string }>(
            page,
            auth,
            "/api/sales/process",
            {
              client_id: null,
              items: [{ product_id: productId, quantity: 1, price: 20 }],
              total_amount: 20,
              discount: 2,
              final_amount: 18,
              payment_usd: 18,
              payment_lbp: 0,
              payments: [{ method: "CASH", currency_code: "USD", amount: 18 }],
              change_given_usd: 0,
              change_given_lbp: 0,
              exchange_rate: 89500,
              status: "completed",
            },
          );
          expect(r.success, JSON.stringify(r)).toBeFalsy();
          expect(r.error).toBe(DISCOUNTS_OFF);
          expect((await generalUsd(page, auth)) - before).toBeCloseTo(0, 2);
        }
        if (!state.extra) {
          const before = await generalUsd(page, auth);
          const r = await postJson<{ success: boolean; error?: string }>(
            page,
            auth,
            "/api/vouchers",
            {
              clientId,
              amount: 50,
              currency: "USD",
              payments: [{ method: "CASH", currency_code: "USD", amount: 52 }],
              extra_usd: 2,
            },
          );
          expect(r.success, JSON.stringify(r)).toBeFalsy();
          expect(r.error).toBe(EXTRAS_OFF);
          expect((await generalUsd(page, auth)) - before).toBeCloseTo(0, 2);
        }
      });
    }
  });

  const POS_CASES = [
    { side: "discount" as const, amount: 2, pay: 18 },
    { side: "extra" as const, amount: 2, pay: 22 },
  ];
  for (const c of POS_CASES) {
    test(`LIRA-413: POS sale of a $20 item with a $${c.amount} ${c.side === "discount" ? "Discount" : "Extra"}, paid $${c.pay} — drawer +${c.pay}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const auth = await authOf(page);
      await setSwitches(page, auth, true, true);
      await closeActiveSessions(page, auth);
      const name = `L412 POS ${c.side} ${Date.now()}`;
      await createProduct(page, auth, name, 20);

      const modal = await openPosCheckout(page, name);
      await modal.getByTestId(`discount-mode-${c.side}`).click();
      const field =
        c.side === "extra"
          ? modal.getByLabel("Extra", { exact: true })
          : modal.locator(
              '[data-testid="checkout-discount-input"]:not([aria-label="Extra"])',
            );
      await expect(field).toBeVisible();
      await field.fill(String(c.amount));
      const mpi = modal.getByTestId("multi-payment-input");
      await mpi
        .locator('[data-testid^="payment-amount-"]')
        .first()
        .fill(String(c.pay));
      await expect(
        mpi
          .getByTestId(
            c.side === "extra" ? "after-page-extra" : "after-page-discount",
          )
          .first(),
      ).toContainText(c.pay.toFixed(2));
      if (c.side === "discount") {
        await page.mouse.move(5, 5);
        await page.screenshot({ path: SHOT_POS, animations: "disabled" });
      }

      const before = await generalUsd(page, auth);
      const [resp] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            /\/api\/sales\/process$/.test(new URL(r.url()).pathname),
        ),
        modal.getByTestId("checkout-complete-btn").click(),
      ]);
      const sale = (await resp.json()) as { success: boolean; id: number };
      expect(sale.success, JSON.stringify(sale)).toBeTruthy();
      const sent = resp.request().postDataJSON() as {
        discount?: number;
        extra_usd?: number;
        final_amount: number;
      };
      if (c.side === "discount") {
        expect(sent.discount).toBe(c.amount);
        expect(sent.extra_usd ?? 0).toBe(0);
        expect(sent.final_amount).toBeCloseTo(c.pay, 2);
      } else {
        expect(sent.discount ?? 0).toBe(0);
        expect(sent.extra_usd).toBe(c.amount);
        expect(sent.final_amount).toBeCloseTo(20, 2);
      }
      const txn = await saleTxn(page, auth, sale.id);
      expect(txn.source_id).toBe(sale.id);
      expect(txn.amount_usd).toBeCloseTo(c.pay, 2);
      if (c.side === "extra")
        expect(txn.extra_usd ?? 0).toBeCloseTo(c.amount, 2);
      expect((await generalUsd(page, auth)) - before).toBeCloseTo(c.pay, 2);
    });
  }

  test("LIRA-413: Vouchers — a $50 voucher with a $2 Extra, paid $52; the voucher keeps $50, drawer +52", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const auth = await authOf(page);
    await setSwitches(page, auth, true, true);
    const stamp = String(Date.now()).slice(-6);
    const clientName = `L412 Voucher ${stamp}`;
    await createClient(page, auth, clientName, `76${stamp}`);

    const mpi = await openVoucherForm(page, clientName, "50");
    await mpi.getByTestId("discount-mode-extra").click();
    await mpi.getByLabel("Extra", { exact: true }).fill("2");
    const amount = mpi.locator('input[data-testid^="payment-amount-"]').first();
    await expect(amount).toHaveValue("52", { timeout: 10_000 });
    await expect(mpi.getByTestId("after-page-extra").first()).toContainText(
      "52",
    );
    const submit = page.getByTestId("voucher-create-submit");
    await expect(submit).toBeEnabled({ timeout: 10_000 });
    await page.mouse.move(5, 5);
    await page.screenshot({ path: SHOT_VOUCHER, animations: "disabled" });

    const before = await generalUsd(page, auth);
    const createResp = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/vouchers") && r.request().method() === "POST",
    );
    await submit.click();
    const resp = await createResp;
    const sold = (await resp.json()) as {
      success: boolean;
      voucher: { id: number; amount: number };
    };
    expect(sold.success, JSON.stringify(sold)).toBeTruthy();
    expect(sold.voucher.amount).toBe(50);
    const sent = resp.request().postDataJSON() as {
      extra_usd?: number;
      discount_amount?: number;
    };
    expect(sent.extra_usd).toBe(2);
    expect(sent.discount_amount ?? 0).toBe(0);
    expect((await generalUsd(page, auth)) - before).toBeCloseTo(52, 2);

    const r = await getJson<{
      success: boolean;
      transaction: {
        type: string;
        amount_usd: number;
        extra_usd: number | null;
      };
    }>(page, auth, `/api/transactions/by-source/vouchers/${sold.voucher.id}`);
    expect(r.success, JSON.stringify(r)).toBeTruthy();
    expect(r.transaction.type).toBe("VOUCHER_SALE");
    expect(r.transaction.amount_usd).toBeCloseTo(52, 2);
    expect(r.transaction.extra_usd ?? 0).toBeCloseTo(2, 2);
  });

  test("LIRA-413: POS sale details → Refund Sale with a $2 Discount hands back $2 less; drawer moves by exactly that", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const auth = await authOf(page);
    await setSwitches(page, auth, true, true);
    await closeActiveSessions(page, auth);

    // A run-unique price, so the sale is found by its amount in today's list.
    const stamp = Date.now();
    const price = 30 + (stamp % 6000) / 100; // 30.00 .. 89.99
    const priceText = price.toFixed(2);
    const price2 = Number(priceText);
    const productId = await createProduct(
      page,
      auth,
      `L412 Refund ${stamp}`,
      price2,
    );

    const sale = await postJson<{ success: boolean; id: number }>(
      page,
      auth,
      "/api/sales/process",
      {
        client_id: null,
        items: [{ product_id: productId, quantity: 1, price: price2 }],
        total_amount: price2,
        discount: 0,
        final_amount: price2,
        payment_usd: price2,
        payment_lbp: 0,
        payments: [{ method: "CASH", currency_code: "USD", amount: price2 }],
        change_given_usd: 0,
        change_given_lbp: 0,
        exchange_rate: 89500,
        status: "completed",
      },
    );
    expect(sale.success, JSON.stringify(sale)).toBeTruthy();

    await page.goto("/#/pos");
    await expect(page.locator("#root")).not.toContainText(
      "Something went wrong",
    );
    await page.getByText(`$${priceText}`, { exact: true }).first().click();
    await page.getByRole("button", { name: "Refund Sale" }).click();

    const refundModal = page.getByTestId("counterparty-settle-modal");
    await expect(refundModal).toBeVisible({ timeout: 10_000 });
    await refundModal
      .getByTestId("payment-summary")
      .getByLabel("Discount", { exact: true })
      .fill("2");
    const handBack = (price2 - 2).toFixed(2);
    // The hand-back line and "After Discount" both show it to the cent.
    await expect(refundModal.getByTestId("payment-summary")).toContainText(
      `$${handBack}`,
    );
    // The "Returning:" line prints the amount without a trailing zero
    // ($73.2, not $73.20), so it is matched by value.
    await expect(
      refundModal.getByTestId("refund-return-summary"),
    ).toContainText(`$${String(Number(handBack))} via`);
    await page.mouse.move(5, 5);
    await page.screenshot({ path: SHOT_REFUND, animations: "disabled" });

    const before = await generalUsd(page, auth);
    const [resp] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === `/api/sales/${sale.id}/refund`,
      ),
      refundModal.getByRole("button", { name: "Confirm Refund" }).click(),
    ]);
    const refund = (await resp.json()) as { success: boolean; error?: string };
    expect(refund.success, JSON.stringify(refund)).toBeTruthy();
    const sent = resp.request().postDataJSON() as {
      refundDiscount?: { usd: number; lbp: number };
      refundLegs?: Array<{ amount: number; currencyCode: string }>;
    };
    expect(sent.refundDiscount).toEqual({ usd: 2, lbp: 0 });
    expect((await generalUsd(page, auth)) - before).toBeCloseTo(
      -(price2 - 2),
      2,
    );
  });

  // ── Settle screens (table, rule 28d) ──────────────────────────────────────
  // Each screen settles exactly $100 owed, once with a $2 Discount reached
  // through Waive (pay $98, Waive fills the Discount) and once with a $2
  // Extra. Payload keys, drawer / balance / income-expense deltas by
  // identity, then the settlement is voided and every delta is back to 0.
  for (const sc of SETTLE_SCREENS) {
    for (const side of ["discount", "extra"] as const) {
      test(`LIRA-413: ${sc.name} settle with a $2 ${side === "discount" ? "Discount (via Waive)" : "Extra"} — payload, deltas, void back to 0`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width: 1440, height: 900 });
        const auth = await authOf(page);
        await setSwitches(page, auth, true, true);
        await unlockProfitsOverRest(page, auth);
        const ctx = await sc.seed(page, auth);

        const before = await settleSnapshot(page, auth, sc, ctx);
        const box = await sc.open(page, ctx);
        await expect.poll(() => amountOf(box)).toBe(100);

        if (side === "discount") {
          await payAmount(box).fill("98");
          const waive = box.getByTestId("waive-remaining");
          await expect(waive).toBeVisible({ timeout: 10_000 });
          if (sc.screenshot) {
            await page.mouse.move(5, 5);
            await page.screenshot({
              path: SHOT_SETTLE,
              animations: "disabled",
            });
          }
          await waive.click();
          await expect(box.getByTestId("settle-discount-usd")).toHaveValue("2");
          await expect.poll(() => amountOf(box)).toBe(98);
        } else {
          await box.getByTestId("discount-mode-extra").click();
          await box.getByTestId("settle-discount-usd").fill("2");
          await expect.poll(() => amountOf(box)).toBe(102);
        }

        const { payload, body } = await sc.submit(page, ctx);
        expect(body.success, JSON.stringify(body)).toBeTruthy();
        sc.checkPayload(side, payload);

        const after = await settleSnapshot(page, auth, sc, ctx);
        const cashIn = side === "discount" ? 98 : 102;
        expect(after.drawer - before.drawer).toBeCloseTo(
          sc.shopPays ? -cashIn : cashIn,
          2,
        );
        expect(after.balance - before.balance).toBeCloseTo(-100, 2);
        // The Extra is shop profit when the shop is paid (Profits → Extra
        // charges), and an "Extra paid" expense when the shop pays.
        expect(after.extraIncome - before.extraIncome).toBeCloseTo(
          side === "extra" && !sc.shopPays ? 2 : 0,
          2,
        );
        expect(after.extraExpense - before.extraExpense).toBeCloseTo(
          side === "extra" && sc.shopPays ? 2 : 0,
          2,
        );

        // Void the settlement → every delta back to 0.
        const txnId = await sc.settlementTxnId(page, auth, ctx, body);
        const voided = await postJson<{ success: boolean; error?: string }>(
          page,
          auth,
          `/api/transactions/${txnId}/void`,
          {},
        );
        expect(voided.success, JSON.stringify(voided)).toBeTruthy();
        const back = await settleSnapshot(page, auth, sc, ctx);
        expect(back.drawer - before.drawer).toBeCloseTo(0, 2);
        expect(back.balance - before.balance).toBeCloseTo(0, 2);
        expect(back.extraIncome - before.extraIncome).toBeCloseTo(0, 2);
        expect(back.extraExpense - before.extraExpense).toBeCloseTo(0, 2);
      });
    }
  }

  // ── Payout screens (table, rule 28d) ──────────────────────────────────────
  for (const ps of PAYOUT_SCREENS) {
    for (const side of ["discount", "extra"] as const) {
      const out = side === "discount" ? 102 : 98;
      test(`LIRA-413: ${ps.name} with a $2 ${side === "discount" ? "Discount" : "Extra"} hands out $${out} — payload, drawers, void back to 0`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width: 1440, height: 900 });
        const auth = await authOf(page);
        await setSwitches(page, auth, true, true);
        await closeActiveSessions(page, auth);
        const stamp = String(Date.now()).slice(-6);

        const box = await ps.open(page, stamp);
        await expect.poll(() => amountOf(box)).toBe(100);
        const line = page.getByTestId("payout-adjust-line");
        await expect(line).toBeVisible();
        const mode = line.getByTestId(`discount-mode-${side}`);
        if (
          (await mode.count()) > 0 &&
          (await mode.getAttribute("aria-pressed")) !== "true"
        ) {
          await mode.click();
        }
        await line.locator('input[inputmode="decimal"]').fill("2");
        await expect.poll(() => amountOf(box)).toBe(out);
        if (ps.screenshot && side === "discount") {
          await line.evaluate((el) => el.scrollIntoView({ block: "center" }));
          await page.mouse.move(5, 5);
          await page.screenshot({ path: SHOT_PAYOUT, animations: "disabled" });
        }

        const d0 = await allDrawers(page, auth);
        const exp0 = new Set(
          (await discountGivenExpenses(page, auth)).map((e) => e.id),
        );
        const { payload, body } = await ps.submit(page);
        expect(body.success, JSON.stringify(body)).toBeTruthy();
        expect(payload.payout_adjustment).toBe(true);
        if (side === "discount") {
          expect(payload.rounding_given_usd).toBe(2);
          expect(payload.kept_change_usd).toBeUndefined();
        } else {
          expect(payload.kept_change_usd).toBe(2);
          expect(payload.rounding_given_usd).toBeUndefined();
        }

        const d1 = await allDrawers(page, auth);
        expect(d1.usd - d0.usd).toBeCloseTo(ps.takenIn.usd - out, 2);
        expect(d1.lbp - d0.lbp).toBeCloseTo(ps.takenIn.lbp, 0);
        const added = (await discountGivenExpenses(page, auth)).filter(
          (e) => !exp0.has(e.id) && !e.is_refunded,
        );
        if (side === "discount") {
          expect(added, JSON.stringify(added)).toHaveLength(1);
          expect(added[0].amount_usd).toBeCloseTo(2, 2);
        } else {
          expect(added, JSON.stringify(added)).toHaveLength(0);
        }

        // Void → the drawers are back, the Discount given expense is undone.
        const txnId = await ps.txnId(page, auth, body);
        const voided = await postJson<{ success: boolean; error?: string }>(
          page,
          auth,
          `/api/transactions/${txnId}/void`,
          {},
        );
        expect(voided.success, JSON.stringify(voided)).toBeTruthy();
        const d2 = await allDrawers(page, auth);
        expect(d2.usd - d0.usd).toBeCloseTo(0, 2);
        expect(d2.lbp - d0.lbp).toBeCloseTo(0, 0);
        const still = (await discountGivenExpenses(page, auth)).filter(
          (e) => !exp0.has(e.id) && !e.is_refunded,
        );
        expect(still, JSON.stringify(still)).toHaveLength(0);
      });
    }
  }
});
