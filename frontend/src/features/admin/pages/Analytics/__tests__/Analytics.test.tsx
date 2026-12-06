/** @jest-environment jsdom */
/**
 * LIRA-412 T031 — the superadmin Analytics page (US2).
 *
 * One overall line, one card per check (status icon + text label, summary,
 * value, last checked, link to the service in a new tab), a grey stale card,
 * "No result yet", expand → 7-day history, and "Check now" with its
 * refusals (TOO_SOON → "Try again in N s", CHECKS_OFF).
 *
 * The admin realm reaches the backend through `@/api/backendApi` functions
 * wrapped in TanStack hooks, so that module is mocked with module-level,
 * stable functions (rule 25's intent).
 */
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  HEALTH_CHECKS,
  type HealthCheckId,
  type HealthAlertStatus,
  type HealthCheckTrend,
  type HealthCheckView,
  type HealthHistoryEntry,
  type PlatformHealthSummary,
} from "@liratek/core";
import { AnalyticsPage } from "../index";

const mockGetHealth = jest.fn<Promise<PlatformHealthSummary>, []>();
const mockGetHistory = jest.fn<Promise<HealthHistoryEntry[]>, [HealthCheckId]>();
const mockRun = jest.fn<Promise<HealthCheckView>, [HealthCheckId]>();
const mockGetTrends = jest.fn<Promise<HealthCheckTrend[]>, []>();
const mockGetAlerts = jest.fn<Promise<HealthAlertStatus>, []>();
const mockSendTestAlert = jest.fn<Promise<{ messageId: string | null }>, []>();
jest.mock("@/api/backendApi", () => ({
  getPlatformHealth: () => mockGetHealth(),
  getHealthHistory: (id: HealthCheckId) => mockGetHistory(id),
  runHealthCheck: (id: HealthCheckId) => mockRun(id),
  getHealthTrends: () => mockGetTrends(),
  getHealthAlertStatus: () => mockGetAlerts(),
  sendHealthTestAlert: () => mockSendTestAlert(),
  // Costs have their own spec (CostsSection.test.tsx); here they never answer.
  getPlatformCosts: () => new Promise(() => {}),
}));

const NOW = Date.now();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

function view(id: HealthCheckId, over: Partial<HealthCheckView> = {}): HealthCheckView {
  const def = HEALTH_CHECKS.find((c) => c.id === id)!;
  return {
    id,
    label: def.label,
    service: def.service,
    status: "green",
    shownStatus: "green",
    stale: false,
    value: null,
    summary: "OK",
    checkedAt: minutesAgo(2),
    intervalMinutes: 5,
    link: def.link,
    ...over,
  };
}

function summary(
  overrides: Partial<Record<HealthCheckId, Partial<HealthCheckView>>>,
  overall: PlatformHealthSummary["overall"],
): PlatformHealthSummary {
  return {
    overall,
    checks: HEALTH_CHECKS.map((c) => view(c.id, overrides[c.id] ?? {})),
  };
}

const ALL_GREEN = summary({}, { status: "green", attention: 0 });

const MIXED = summary(
  {
    fly_volume: {
      status: "amber",
      shownStatus: "amber",
      value: 78.4,
      summary: "Disk 78% used — over 70%",
    },
    backups: {
      status: "red",
      shownStatus: "red",
      value: 95,
      summary: "Backups 95 min behind",
    },
    vercel: {
      status: "green",
      shownStatus: "grey",
      stale: true,
      summary: "Ready",
      checkedAt: minutesAgo(45),
    },
    github_ci: {
      status: "grey",
      shownStatus: "grey",
      summary: "Not connected — set GITHUB_ACTIONS_READ_TOKEN",
      checkedAt: null,
    },
  },
  { status: "red", attention: 2 },
);

function card(label: string): HTMLElement {
  return screen.getByRole("article", { name: label });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AnalyticsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetTrends.mockResolvedValue([]);
  mockGetAlerts.mockResolvedValue({ state: "off", missing: [], toLast4: null, template: null, lastSend: null });
});

function trend(id: HealthCheckId, over: Partial<HealthCheckTrend> = {}): HealthCheckTrend {
  return {
    id,
    buckets: [
      { start: minutesAgo(12 * 60), status: null },
      { start: minutesAgo(8 * 60), status: "red" },
      { start: minutesAgo(4 * 60), status: "green" },
    ],
    healthyPct: 97.5,
    series: null,
    ...over,
  };
}

describe("AnalyticsPage", () => {
  it("all green: says all systems are healthy, one card per check", async () => {
    mockGetHealth.mockResolvedValue(ALL_GREEN);
    renderPage();
    expect(await screen.findByTestId("health-overall")).toHaveTextContent(
      "All systems healthy",
    );
    expect(screen.getAllByRole("article")).toHaveLength(HEALTH_CHECKS.length);
    for (const c of HEALTH_CHECKS) {
      expect(within(card(c.label)).getByTestId("health-status")).toHaveTextContent(
        "Healthy",
      );
    }
  });

  it("mixed: counts what needs attention; each card has a text label, summary, value and last checked", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    renderPage();
    expect(await screen.findByTestId("health-overall")).toHaveTextContent(
      "2 need attention",
    );

    const backups = card("Backups");
    expect(backups).toHaveAttribute("data-status", "red");
    expect(within(backups).getByTestId("health-status")).toHaveTextContent("Problem");
    expect(backups).toHaveTextContent("Backups 95 min behind");
    expect(backups).toHaveTextContent("95");
    expect(backups).toHaveTextContent("Checked 2 min ago");

    const volume = card("Fly volume");
    expect(volume).toHaveAttribute("data-status", "amber");
    expect(within(volume).getByTestId("health-status")).toHaveTextContent("Warning");
    expect(volume).toHaveTextContent("Disk 78% used — over 70%");
    expect(volume).toHaveTextContent("78.4");
  });

  it("a stale card is grey and says since when; a never-checked card says No result yet", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    renderPage();
    await screen.findByTestId("health-overall");

    const vercel = card("Vercel");
    expect(vercel).toHaveAttribute("data-status", "grey");
    expect(within(vercel).getByTestId("health-status")).toHaveTextContent("Unknown");
    expect(vercel).toHaveTextContent("Stale since");

    const github = card("GitHub");
    expect(github).toHaveAttribute("data-status", "grey");
    expect(github).toHaveTextContent("No result yet");
    expect(github).toHaveTextContent("Not connected — set GITHUB_ACTIONS_READ_TOKEN");
  });

  it("links each card to its service in a new tab", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    renderPage();
    await screen.findByTestId("health-overall");
    const link = within(card("Fly volume")).getByRole("link", {
      name: "Open Fly.io",
    });
    expect(link).toHaveAttribute(
      "href",
      HEALTH_CHECKS.find((c) => c.id === "fly_volume")!.link,
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("Show history opens the last 7 days in a dialog; Escape and Close shut it", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    mockGetHistory.mockResolvedValue([
      {
        checkedAt: minutesAgo(5),
        status: "red",
        value: 95,
        summary: "Backups 95 min behind",
        trigger: "schedule",
        sampleCount: 1,
        firstCheckedAt: null,
        valueMin: null,
      },
      {
        checkedAt: minutesAgo(65),
        status: "green",
        value: 3,
        summary: "Backups 3 min behind",
        trigger: "manual",
        sampleCount: 1,
        firstCheckedAt: null,
        valueMin: null,
      },
    ]);
    renderPage();
    await screen.findByTestId("health-overall");
    const backups = card("Backups");
    expect(mockGetHistory).not.toHaveBeenCalled();

    fireEvent.click(within(backups).getByRole("button", { name: "Show history" }));
    const dialog = await screen.findByRole("dialog", { name: /Backups/ });
    // A dialog, not an inline section inside the card.
    expect(within(backups).queryByRole("list", { name: "Last 7 days" })).not.toBeInTheDocument();
    await waitFor(() => expect(mockGetHistory).toHaveBeenCalledWith("backups"));
    const list = await within(dialog).findByRole("list", { name: "Last 7 days" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Backups 95 min behind");
    expect(rows[0]).toHaveTextContent("Problem");
    expect(rows[1]).toHaveTextContent("Backups 3 min behind");
    expect(rows[1]).toHaveTextContent("Healthy");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(within(backups).getByRole("button", { name: "Show history" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("folds a run of healthy results into one line with its count and range", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    const green = (m: number, value: number, over: Partial<HealthHistoryEntry> = {}): HealthHistoryEntry => ({
      checkedAt: minutesAgo(m),
      status: "green",
      value,
      summary: `Up — ${value} ms`,
      trigger: "schedule",
      sampleCount: 1,
      firstCheckedAt: null,
      valueMin: null,
      ...over,
    });
    mockGetHistory.mockResolvedValue([
      green(5, 310),
      green(10, 290),
      // A stored 15-minute row standing for 3 checks.
      green(20, 350, { sampleCount: 3, firstCheckedAt: minutesAgo(30), valueMin: 280 }),
      {
        checkedAt: minutesAgo(35),
        status: "red",
        value: null,
        summary: "Down — HTTP 502",
        trigger: "schedule",
        sampleCount: 2,
        firstCheckedAt: minutesAgo(40),
        valueMin: null,
      },
      green(45, 300),
    ]);
    renderPage();
    await screen.findByTestId("health-overall");
    fireEvent.click(within(card("Backups")).getByRole("button", { name: "Show history" }));
    const dialog = await screen.findByRole("dialog", { name: /Backups/ });
    const list = await within(dialog).findByRole("list", { name: "Last 7 days" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("Healthy");
    expect(rows[0]).toHaveTextContent("5 checks");
    expect(rows[0]).toHaveTextContent("280–350");
    // One check's own text is not shown for a group of many.
    expect(rows[0]).not.toHaveTextContent("Up — 310 ms");
    expect(rows[1]).toHaveTextContent("Down — HTTP 502");
    expect(rows[1]).toHaveTextContent("2 checks");
    expect(rows[2]).toHaveTextContent("Up — 300 ms");
    expect(rows[2]).not.toHaveTextContent("checks");
  });

  it("Check now runs the check and refreshes the cards", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    let resolveRun: (v: HealthCheckView) => void = () => {};
    mockRun.mockImplementation(
      () => new Promise<HealthCheckView>((r) => (resolveRun = r)),
    );
    renderPage();
    await screen.findByTestId("health-overall");
    expect(mockGetHealth).toHaveBeenCalledTimes(1);

    fireEvent.click(within(card("Backups")).getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(mockRun).toHaveBeenCalledWith("backups"));
    // Pending: the button says so and cannot be pressed twice.
    const pending = within(card("Backups")).getByRole("button", { name: "Checking..." });
    expect(pending).toBeDisabled();

    resolveRun(view("backups", { summary: "Backups 2 min behind" }));
    await waitFor(() => expect(mockGetHealth).toHaveBeenCalledTimes(2));
  });

  it("Check now refused as TOO_SOON says when to try again", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    mockRun.mockRejectedValue(
      Object.assign(new Error("Try again in 42 s"), {
        code: "TOO_SOON",
        retryAfterSeconds: 42,
      }),
    );
    renderPage();
    await screen.findByTestId("health-overall");
    fireEvent.click(within(card("Backups")).getByRole("button", { name: "Check now" }));
    expect(await within(card("Backups")).findByRole("alert")).toHaveTextContent(
      "Try again in 42 s",
    );
  });

  it("Check now refused as CHECKS_OFF says the checks are off", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    mockRun.mockRejectedValue(
      Object.assign(new Error("Health checks are off on this server"), {
        code: "CHECKS_OFF",
        retryAfterSeconds: null,
      }),
    );
    renderPage();
    await screen.findByTestId("health-overall");
    fireEvent.click(within(card("Shops")).getByRole("button", { name: "Check now" }));
    expect(await within(card("Shops")).findByRole("alert")).toHaveTextContent(
      "Checks are off on this server",
    );
  });

  it("a failed read says so, with a way to retry", async () => {
    mockGetHealth.mockRejectedValueOnce(new Error("boom"));
    renderPage();
    expect(await screen.findByText("Could not load the health checks")).toBeInTheDocument();
    mockGetHealth.mockResolvedValue(ALL_GREEN);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("health-overall")).toHaveTextContent(
      "All systems healthy",
    );
  });

  it("charts: each card shows its 7-day strip and healthy share; charted cards show the figure with its unit", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    mockGetTrends.mockResolvedValue(
      HEALTH_CHECKS.map((c) =>
        trend(c.id, c.id === "fly_volume" ? { series: [{ t: minutesAgo(30), v: 70 }, { t: minutesAgo(15), v: 78.4 }] } : {}),
      ),
    );
    renderPage();
    const volume = await screen.findByRole("article", { name: "Fly volume" });
    const strip = await within(volume).findByTestId("health-trend-strip");
    expect(within(strip).getByRole("img")).toHaveAccessibleName("Last 7 days: 97.5% healthy");
    expect(strip.querySelectorAll('[data-status="red"]')).toHaveLength(1);
    expect(within(volume).getByTestId("health-sparkline")).toHaveTextContent("Disk used");
    expect(within(volume).getByTestId("health-sparkline")).toHaveTextContent("78.4%");
    // A check with no line gets the strip only, and no raw "Value" line.
    const github = card("GitHub");
    expect(within(github).queryByTestId("health-sparkline")).toBeNull();
    expect(within(github).getByTestId("health-trend-strip")).toBeInTheDocument();
    expect(screen.queryByText(/^Value:/)).toBeNull();
  });

  it("charts that fail to load leave the cards working", async () => {
    mockGetHealth.mockResolvedValue(ALL_GREEN);
    mockGetTrends.mockRejectedValue(new Error("boom"));
    renderPage();
    expect(await screen.findByTestId("health-overall")).toHaveTextContent("All systems healthy");
    expect(screen.queryByTestId("health-trend-strip")).toBeNull();
  });

  it("groups the cards into sections, each with the worst status of its cards", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    renderPage();
    const backupsGroup = await screen.findByRole("region", { name: /Backups · Cloudflare R2/ });
    expect(within(backupsGroup).getAllByRole("article").map((a) => a.getAttribute("data-testid"))).toEqual([
      "health-card-backups",
      "health-card-shop_backups",
    ]);
    expect(within(backupsGroup).getAllByText("Problem")[0]).toBeInTheDocument();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["LiraTek", "Server · Fly.io", "Backups · Cloudflare R2", "Deploys · Vercel & GitHub", "Domain & sign-in", "Costs this month"]);
  });
});

describe("phone alerts line", () => {
  const OFF: HealthAlertStatus = { state: "off", missing: [], toLast4: null, template: null, lastSend: null };

  it("says alerts are off and how to set them up; no test button", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    mockGetAlerts.mockResolvedValue(OFF);
    renderPage();
    const line = await screen.findByTestId("health-alerts");
    await waitFor(() => expect(line).toHaveTextContent("WhatsApp alerts: off"));
    expect(within(line).queryByRole("button", { name: "Send test alert" })).not.toBeInTheDocument();
  });

  it("names the missing settings when half set up", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    mockGetAlerts.mockResolvedValue({ ...OFF, state: "partial", missing: ["HEALTH_ALERT_WHATSAPP_TEMPLATE"] });
    renderPage();
    const line = await screen.findByTestId("health-alerts");
    await waitFor(() => expect(line).toHaveTextContent("HEALTH_ALERT_WHATSAPP_TEMPLATE"));
  });

  it("on: shows the number's last digits and the last send; Send test alert sends", async () => {
    mockGetHealth.mockResolvedValue(MIXED);
    mockGetAlerts.mockResolvedValue({
      state: "on",
      missing: [],
      toLast4: "7357",
      template: "health_alert",
      lastSend: { kind: "alert", at: minutesAgo(10), ok: false, error: "Template not approved" },
    });
    mockSendTestAlert.mockResolvedValue({ messageId: "wamid.1" });
    renderPage();
    const line = await screen.findByTestId("health-alerts");
    await waitFor(() => expect(line).toHaveTextContent("WhatsApp alerts: on — to …7357"));
    expect(line).toHaveTextContent("Template not approved");
    fireEvent.click(within(line).getByRole("button", { name: "Send test alert" }));
    await waitFor(() => expect(mockSendTestAlert).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockGetAlerts.mock.calls.length).toBeGreaterThanOrEqual(2));
  });
});

