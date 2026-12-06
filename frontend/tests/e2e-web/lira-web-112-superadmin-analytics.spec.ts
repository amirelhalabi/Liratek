/**
 * lira-web-112 — LIRA-412: superadmin › Analytics (platform health), end to
 * end in the browser.
 *
 *   1. One fresh result per check is seeded straight into the platform DB
 *      (one red, one amber, one stale, one never connected, the rest green).
 *      The web e2e backend runs with PLATFORM_HEALTH_CHECKS=off (pinned in
 *      playwright.web.config.ts), so it makes no outside call and stores
 *      nothing itself — the seeded rows are the only results it can show.
 *   2. Dashboard shows the red banner ("1 service needs attention"); its
 *      link opens Analytics.
 *   3. Analytics: the overall line counts red + amber, each card carries its
 *      status as text, the stale card is grey, the link opens a new tab.
 *   4. Expanding Backups shows its last 7 days.
 *   5. "Check now" answers "Checks are off on this server".
 *   6. The sidebar walks back to Dashboard.
 *
 * Shared accumulating DB (rule 15): every run seeds all 10 checks with
 * `checked_at` = now, so the newest row per check is always this run's, and
 * the history row is matched by a per-run marker, never by position alone.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
  HEALTH_CHECKS,
  hashPassword,
  type HealthCheckId,
  type HealthStatus,
} from "@liratek/core";
import { test, expect, loginAsUser } from "./fixtures";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(
  __dirname,
  "..",
  "..",
  "test-results",
  "e2e-web",
  "phone_shop.web.db",
);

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

interface SeedRow {
  checkId: HealthCheckId;
  status: HealthStatus;
  value: number | null;
  summary: string;
  trigger: "schedule" | "manual";
  /** Minutes before now. */
  ageMinutes: number;
  details?: Record<string, unknown>;
}

function seedHealthResults(rows: SeedRow[]): void {
  const db = new Database(DB_PATH);
  try {
    const insert = db.prepare(
      `INSERT INTO health_check_results
         (check_id, status, value, summary, details_json, trigger, duration_ms, checked_at)
       VALUES (?, ?, ?, ?, ?, ?, 120, ?)`,
    );
    const now = Date.now();
    for (const r of rows) {
      insert.run(
        r.checkId,
        r.status,
        r.value,
        r.summary,
        r.details ? JSON.stringify(r.details) : null,
        r.trigger,
        // UTC ISO with Z — the format the service writes and reads.
        new Date(now - r.ageMinutes * 60_000).toISOString(),
      );
    }
  } finally {
    db.close();
  }
}

const label = (id: HealthCheckId) =>
  HEALTH_CHECKS.find((c) => c.id === id)!.label;

test.describe("LIRA-412 — superadmin Analytics", () => {
  test("health cards, red banner on Dashboard, history and Check now", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1600, height: 1000 });
    const ts = Date.now();
    const su = `l412_root_${ts}`;
    const suPass = "L412RootPass!1";
    seedSuperAdmin(su, suPass);

    const redSummary = `Backups 95 min behind (run ${ts})`;
    const olderSummary = `Backups 3 min behind (run ${ts})`;
    const special: Partial<Record<HealthCheckId, Omit<SeedRow, "checkId">>> = {
      backups: { status: "red", value: 95, summary: redSummary, trigger: "schedule", ageMinutes: 0 },
      fly_volume: { status: "amber", value: 78.4, summary: "Disk 78% used — over 70%", trigger: "schedule", ageMinutes: 0 },
      // Fast check last seen 30 min ago (> 2 × 5 min) → shown grey, stale.
      vercel: { status: "green", value: null, summary: "Ready", trigger: "schedule", ageMinutes: 30 },
      github_ci: { status: "grey", value: null, summary: "Not connected — set GITHUB_ACTIONS_READ_TOKEN", trigger: "schedule", ageMinutes: 0 },
    };
    seedHealthResults([
      // An older Backups result for the history list.
      { checkId: "backups", status: "green", value: 3, summary: olderSummary, trigger: "manual", ageMinutes: 60 },
      ...HEALTH_CHECKS.map((c) => ({
        checkId: c.id,
        ...(special[c.id] ?? {
          status: "green" as const,
          value: null,
          summary: "OK",
          trigger: "schedule" as const,
          ageMinutes: 0,
        }),
      })),
    ]);

    // ── Dashboard: the red banner ──
    await loginAsUser(page, su, suPass);
    await expect(page).toHaveURL(/\/admin\/tenants/, { timeout: 15_000 });
    const banner = page.getByRole("alert").filter({ hasText: "needs attention" });
    await expect(banner).toHaveText(/1 service needs attention/, { timeout: 15_000 });

    // ── Banner link → Analytics ──
    await banner.getByRole("link", { name: "Open Analytics" }).click();
    await expect(page).toHaveURL(/\/admin\/analytics/);
    await expect(page.getByRole("heading", { name: "Analytics", level: 1 })).toBeVisible();
    await expect(page.getByTestId("health-overall")).toHaveText(/2 need attention/);
    await expect(page.getByRole("article")).toHaveCount(HEALTH_CHECKS.length);

    const card = (id: HealthCheckId) =>
      page.getByRole("article", { name: label(id), exact: true });

    const backups = card("backups");
    await expect(backups).toHaveAttribute("data-status", "red");
    await expect(backups.getByTestId("health-status")).toHaveText("Problem");
    await expect(backups).toContainText(redSummary);

    await expect(card("fly_volume")).toHaveAttribute("data-status", "amber");
    await expect(card("fly_volume").getByTestId("health-status")).toHaveText("Warning");

    const vercel = card("vercel");
    await expect(vercel).toHaveAttribute("data-status", "grey");
    await expect(vercel.getByTestId("health-status")).toHaveText("Unknown");
    await expect(vercel).toContainText("Stale since");

    await expect(card("github_ci")).toContainText("Not connected — set GITHUB_ACTIONS_READ_TOKEN");
    await expect(card("app").getByTestId("health-status")).toHaveText("Healthy");

    const link = backups.getByRole("link", { name: "Open Cloudflare R2" });
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");

    // ── Show history → the last 7 days, in a dialog ──
    await backups.getByRole("button", { name: "Show history" }).click();
    const dialog = page.getByRole("dialog", { name: /Backups/ });
    const history = dialog.getByRole("list", { name: "Last 7 days" });
    await expect(history.getByRole("listitem").first()).toContainText(redSummary);
    const older = history.getByRole("listitem").filter({ hasText: olderSummary });
    await expect(older).toContainText("Healthy");
    await expect(older).toContainText("Check now"); // trigger: manual
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // ── Check now → the server says checks are off ──
    const shops = card("shops");
    await shops.getByRole("button", { name: "Check now" }).click();
    await expect(shops.getByRole("alert")).toHaveText("Checks are off on this server");

    // ── Sidebar back to Dashboard ──
    const nav = page.getByRole("navigation", { name: "Admin sections" });
    await nav.getByRole("link", { name: "Dashboard" }).click();
    await expect(page).toHaveURL(/\/admin\/tenants/);
    await expect(page.getByRole("heading", { name: "Tenants" })).toBeVisible();
    await expect(banner).toBeVisible();
  });

  test("charts: 7-day strip on every card, 24-hour line on the charted ones", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1600, height: 1250 });
    const ts = Date.now();
    const su = `l412_charts_${ts}`;
    const suPass = "L412ChartsPass!1";
    seedSuperAdmin(su, suPass);

    // 24 h of results every 15 min for the four charted checks, a gentle
    // wave so the line has a shape, plus one amber and one red block days ago.
    const rows: SeedRow[] = [];
    for (let i = 95; i >= 0; i--) {
      const wave = Math.sin(i / 8);
      rows.push(
        { checkId: "app", status: "green", value: Math.round(360 + 90 * wave + (i % 7) * 6), summary: "Up", trigger: "schedule", ageMinutes: i * 15 },
        { checkId: "fly_machine", status: "green", value: 1, summary: "1 machine running", trigger: "schedule", ageMinutes: i * 15, details: { memoryUsedPct: Math.round((44 + 6 * wave) * 10) / 10 } },
        { checkId: "fly_volume", status: "green", value: Math.round((2.6 + (95 - i) * 0.004) * 100) / 100, summary: "Disk used", trigger: "schedule", ageMinutes: i * 15 },
        { checkId: "backups", status: "green", value: Math.round(Math.abs(wave) * 3 * 10) / 10, summary: "Backups up to date", trigger: "schedule", ageMinutes: i * 15 },
      );
    }
    rows.push(
      { checkId: "app", status: "amber", value: 2400, summary: "Slow", trigger: "schedule", ageMinutes: 3 * 24 * 60 },
      { checkId: "github_ci", status: "red", value: 1, summary: "CI failed", trigger: "schedule", ageMinutes: 2 * 24 * 60 },
      ...HEALTH_CHECKS.filter((c) => !["app", "fly_machine", "fly_volume", "backups"].includes(c.id)).map((c) => ({
        checkId: c.id,
        status: "green" as const,
        value: null,
        summary: "OK",
        trigger: "schedule" as const,
        ageMinutes: 0,
      })),
    );
    seedHealthResults(rows);

    await loginAsUser(page, su, suPass);
    await expect(page).toHaveURL(/\/admin\/tenants/, { timeout: 15_000 });
    await page
      .getByRole("navigation", { name: "Admin sections" })
      .getByRole("link", { name: "Analytics" })
      .click();
    await expect(page).toHaveURL(/\/admin\/analytics/);

    const card = (id: HealthCheckId) =>
      page.getByRole("article", { name: label(id), exact: true });

    for (const c of HEALTH_CHECKS) {
      await expect(card(c.id).getByTestId("health-trend-strip")).toBeVisible({ timeout: 15_000 });
    }
    for (const id of ["app", "fly_machine", "fly_volume", "backups"] as const) {
      const spark = card(id).getByTestId("health-sparkline");
      await expect(spark.locator("svg path.recharts-area-curve")).toBeVisible();
    }
    await expect(card("fly_machine").getByTestId("health-sparkline")).toContainText("Memory");
    await expect(card("github_ci").getByTestId("health-sparkline")).toHaveCount(0);
    await expect(card("github_ci").locator('[data-status="red"]')).not.toHaveCount(0);

    if (process.env.L412_SCREENSHOT) {
      await page.screenshot({ path: process.env.L412_SCREENSHOT, fullPage: true });
    }
  });
});
