/**
 * lira-web-111 — LIRA-411: read-only support key, end to end in the browser.
 *
 *   1. The platform owner (super admin) opens /admin/tenants, clicks the
 *      shop's Support button, Turn on → the key is shown once.
 *   2. A shop read with `X-LiraTek-Support-Key` (no Bearer) is answered.
 *   3. A write with the key is refused with SUPPORT_READ_ONLY and nothing
 *      is created (delta of the shop's client list, rule 15).
 *   4. The shop admin sees Settings › Support Access "on until …" and clicks
 *      Switch off → the same read is refused with SUPPORT_OFF. The shop's
 *      Audit Log shows the entries in plain words.
 *   5. The super admin turns it on again → the new key reads, the old key
 *      stays refused.
 *   Also: the super admin sidebar moves Dashboard ↔ Analytics.
 *
 * A fresh shop per run (the super admin creates it over REST, as
 * lira-web-073 does), so the shared accumulating DB never leaves this spec a
 * key from a previous run. The super admin is seeded directly in the DB (no
 * sign-up path exists for the platform realm — see lira-web-038).
 *
 * Saves two landscape What's new screenshots: the shop's Settings row
 * (used by the release-notes card) and the super admin's Support window.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { SUPPORT_KEY_HEADER, hashPassword } from "@liratek/core";
import {
  test,
  expect,
  loginAsUser,
  closeAutoCheckpoint,
  BACKEND_URL,
} from "./fixtures";
import { WHATS_NEW_STORAGE_KEY } from "../../src/features/whatsNew/storageKey";
import type { ReleaseNoteEntry } from "../../src/features/whatsNew/types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(
  __dirname,
  "..",
  "..",
  "test-results",
  "e2e-web",
  "phone_shop.web.db",
);
const WHATS_NEW_DIR = path.join(__dirname, "../../public/whats-new/1.36.0");
const SHOP_SCREENSHOT = path.join(WHATS_NEW_DIR, "support-access.png");
const ADMIN_SCREENSHOT = path.join(WHATS_NEW_DIR, "support-access-admin.png");

function latestWhatsNewVersion(): string | null {
  try {
    const raw = fs.readFileSync(
      path.join(
        __dirname,
        "../../src/features/whatsNew/releaseNotes.generated.json",
      ),
      "utf8",
    );
    const entries = JSON.parse(raw) as ReleaseNoteEntry[];
    return entries[0]?.version ?? null;
  } catch {
    return null;
  }
}

function seedSuperAdmin(username: string, password: string): void {
  const db = new Database(DB_PATH);
  try {
    db.prepare(
      `INSERT INTO users (tenant_id, username, password_hash, role, is_active)
       VALUES (NULL, ?, ?, 'super_admin', 1)`,
    ).run(username, hashPassword(password));
  } finally {
    db.close();
  }
}

type Envelope = {
  success?: boolean;
  code?: string;
  error?: string;
  [k: string]: unknown;
};

/** A request carrying ONLY the support key (never a Bearer token). */
async function withKey(
  page: Page,
  method: "GET" | "POST",
  url: string,
  key: string,
  body?: unknown,
): Promise<{ status: number; json: Envelope }> {
  const res = await page.request.fetch(`${BACKEND_URL}${url}`, {
    method,
    headers: { [SUPPORT_KEY_HEADER]: key, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
  });
  return { status: res.status(), json: (await res.json()) as Envelope };
}

/** The shop's client names, read with the shop admin's own token. */
async function clientNames(page: Page, token: string): Promise<string[]> {
  const res = await page.request.get(`${BACKEND_URL}/api/clients`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as {
    success?: boolean;
    data?: { clients?: Array<{ full_name: string }> };
    clients?: Array<{ full_name: string }>;
  };
  expect(json.success, JSON.stringify(json)).toBe(true);
  const rows = json.data?.clients ?? json.clients ?? [];
  return rows.map((c) => c.full_name);
}

/** A second, independent browser session for the shop admin. */
async function shopAdminSession(
  browser: Browser,
  username: string,
  password: string,
): Promise<{ context: BrowserContext; page: Page; token: string }> {
  const context = await browser.newContext({
    baseURL: "http://localhost:5174",
    viewport: { width: 1600, height: 1000 },
  });
  await context.addInitScript((url: string) => {
    (globalThis as { __LIRATEK_BACKEND_URL?: string }).__LIRATEK_BACKEND_URL =
      url;
  }, BACKEND_URL);
  // Mark the newest What's new as seen, as the suite's fixture does, so
  // its window never covers the page on this fresh context.
  const version = latestWhatsNewVersion();
  if (version) {
    await context.addInitScript(
      ({ k, v }: { k: string; v: string }) => {
        try {
          localStorage.setItem(k, v);
        } catch {
          // blocked storage — the window may open, as for a real user
        }
      },
      { k: WHATS_NEW_STORAGE_KEY, v: version },
    );
  }
  const page = await context.newPage();
  page.on("dialog", (d) => void d.accept());
  await loginAsUser(page, username, password);
  await closeAutoCheckpoint(page);
  const token = (await page.evaluate(() =>
    localStorage.getItem("liratek.jwt"),
  )) as string;
  expect(token, "shop admin signed in").toBeTruthy();
  return { context, page, token };
}

/** Super admin: open the shop's Support window and Turn on; return the key. */
async function turnOn(page: Page, shopName: string): Promise<string> {
  const row = page.locator("tbody tr").filter({ hasText: shopName });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.getByRole("button", { name: "Support", exact: true }).click();
  const panel = page.getByRole("heading", {
    name: `Support access — ${shopName}`,
  });
  await expect(panel).toBeVisible();
  await page.getByRole("button", { name: "Turn on", exact: true }).click();
  await page.getByTestId("confirm-modal-confirm-btn").click();
  await expect(page.getByText("Copy this key now")).toBeVisible({
    timeout: 15_000,
  });
  const key = (await page.locator("code").first().textContent())?.trim() ?? "";
  expect(key).toMatch(/^lts_\d+_[0-9a-f]{12}_[0-9a-f]{64}$/);
  await expect(page.getByTestId("support-status")).toHaveText("On");
  return key;
}

test.describe("LIRA-411 — read-only support key", () => {
  test("support key reads, never writes; the shop switches it off; a new key replaces the old", async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1600, height: 1000 });
    const ts = Date.now();
    const su = `l411_root_${ts}`;
    const suPass = "L411RootPass!1";
    seedSuperAdmin(su, suPass);
    const shopName = `L411 Shop ${ts}`;
    const adminUser = `l411_admin_${ts}`;
    const adminPass = "L411AdminPass!1";

    // ── 0. Super admin signs in; the shop is created over REST ──
    await loginAsUser(page, su, suPass);
    await expect(page).toHaveURL(/\/admin\/tenants/, { timeout: 15_000 });
    const suToken = (await page.evaluate(() =>
      localStorage.getItem("liratek.jwt"),
    )) as string;
    const created = await page.request.post(
      `${BACKEND_URL}/api/admin/tenants`,
      {
        headers: { Authorization: `Bearer ${suToken}` },
        data: {
          name: shopName,
          slug: `l411-${ts}`,
          adminUsername: adminUser,
          adminPassword: adminPass,
        },
      },
    );
    expect(created.status(), await created.text()).toBe(201);

    // ── Sidebar: Dashboard ↔ Analytics ──
    const nav = page.getByRole("navigation", { name: "Admin sections" });
    await nav.getByRole("link", { name: "Analytics" }).click();
    await expect(page).toHaveURL(/\/admin\/analytics/);
    await expect(
      page.getByRole("heading", { name: "Analytics", level: 1 }),
    ).toBeVisible();
    await nav.getByRole("link", { name: "Dashboard" }).click();
    await expect(page).toHaveURL(/\/admin\/tenants/);
    await expect(page.getByRole("heading", { name: "Tenants" })).toBeVisible();
    await page.reload();

    // ── 1. Turn on → the key is shown once ──
    const firstKey = await turnOn(page, shopName);
    await page.getByRole("button", { name: "Close", exact: true }).click();

    // ── 2. A read with the key is answered ──
    const read = await withKey(
      page,
      "GET",
      "/api/transactions/recent?limit=5",
      firstKey,
    );
    expect(read.status).toBe(200);
    expect(read.json.success, JSON.stringify(read.json)).toBe(true);
    expect(Array.isArray(read.json.transactions)).toBe(true);

    // ── 3. A write with the key is refused and changes nothing ──
    const shop = await shopAdminSession(browser, adminUser, adminPass);
    try {
      const clientName = `L411 Client ${ts}`;
      const before = await clientNames(shop.page, shop.token);
      const write = await withKey(page, "POST", "/api/clients", firstKey, {
        full_name: clientName,
        phone_number: `70${String(ts).slice(-6)}`,
      });
      expect(write.status).toBe(200);
      expect(write.json.success).toBe(false);
      expect(write.json.code).toBe("SUPPORT_READ_ONLY");
      const after = await clientNames(shop.page, shop.token);
      expect(after.length - before.length).toBe(0);
      expect(after).not.toContain(clientName);

      // ── 4. The shop admin sees "on until …" and switches it off ──
      await shop.page.goto("/#/settings");
      const menu = shop.page.getByRole("navigation", { name: "Settings" });
      await expect(menu).toBeVisible({ timeout: 20_000 });
      await menu.getByRole("button", { name: "Support Access" }).click();
      const onLine = shop.page.getByText(/^Support access on until /);
      await expect(onLine).toBeVisible({ timeout: 15_000 });
      await expect(shop.page.getByText(/last used/)).toBeVisible();
      const switchOff = shop.page.getByRole("button", { name: "Switch off" });
      await expect(switchOff).toBeVisible();
      await shop.page.mouse.move(5, 5);
      // The Settings title and side menu with the row — not the header,
      // which carries this run's generated shop and user names.
      await shop.page.screenshot({
        path: SHOP_SCREENSHOT,
        animations: "disabled",
        clip: { x: 270, y: 60, width: 1320, height: 730 },
      });
      await switchOff.click();
      await expect(shop.page.getByText("Support access off")).toBeVisible({
        timeout: 15_000,
      });
      await expect(switchOff).toBeHidden();

      const refused = await withKey(
        page,
        "GET",
        "/api/transactions/recent?limit=5",
        firstKey,
      );
      expect(refused.status).toBe(200);
      expect(refused.json.success).toBe(false);
      expect(refused.json.code).toBe("SUPPORT_OFF");

      // The shop's Audit Log names the entries in plain words.
      await shop.page.goto("/#/audit");
      await shop.page.getByRole("button", { name: "Audit Log" }).click();
      const auditTable = shop.page.locator("tbody");
      await expect(
        auditTable.getByText("LiraTek support viewed data").first(),
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        auditTable.getByText("Support access switched off").first(),
      ).toBeVisible();
    } finally {
      await shop.context.close();
    }

    // ── 5. Turn on again → the new key reads, the old one stays refused ──
    await page.reload();
    const row = page.locator("tbody tr").filter({ hasText: shopName });
    await row.getByRole("button", { name: "Support", exact: true }).click();
    await expect(page.getByTestId("support-status")).toHaveText(
      "Switched off by shop",
      { timeout: 15_000 },
    );
    await page.getByRole("button", { name: "Close", exact: true }).click();
    const secondKey = await turnOn(page, shopName);
    expect(secondKey).not.toBe(firstKey);

    const newRead = await withKey(
      page,
      "GET",
      "/api/transactions/recent?limit=5",
      secondKey,
    );
    expect(newRead.json.success, JSON.stringify(newRead.json)).toBe(true);
    const oldRead = await withKey(
      page,
      "GET",
      "/api/transactions/recent?limit=5",
      firstKey,
    );
    expect(oldRead.json.success).toBe(false);
    expect(oldRead.json.code).toBe("SUPPORT_OFF");

    // The super admin's window with the key on: hide the one-time key, then
    // reload and reopen so the status and recent calls are read fresh (the
    // window keeps its last read for a short while). Owner-only; never on
    // the shop-facing card.
    await page.getByRole("button", { name: "I have copied it" }).click();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.reload();
    await row.getByRole("button", { name: "Support", exact: true }).click();
    await expect(page.getByTestId("support-status")).toHaveText("On", {
      timeout: 15_000,
    });
    await expect(page.getByTestId("support-last-used")).not.toHaveText("Never");
    await expect(page.getByTestId("support-call").first()).toBeVisible({
      timeout: 15_000,
    });
    await page.mouse.move(5, 5);
    await page.screenshot({ path: ADMIN_SCREENSHOT, animations: "disabled" });
  });
});
