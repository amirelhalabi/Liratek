/** @jest-environment jsdom */
/**
 * LIRA-412 T033 (US5) — the Dashboard's red banner. Shows only when a card
 * is shown red, counts the red cards (not amber), links to Analytics, and
 * never blocks the Dashboard: nothing while loading or when the read fails.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import {
  HEALTH_CHECKS,
  type HealthCheckView,
  type HealthStatus,
  type PlatformHealthSummary,
} from "@liratek/core";
import { HealthAttentionBanner } from "../HealthAttentionBanner";

const mockGetHealth = jest.fn<Promise<PlatformHealthSummary>, []>();
jest.mock("@/api/backendApi", () => ({
  getPlatformHealth: () => mockGetHealth(),
  getHealthHistory: jest.fn(),
  runHealthCheck: jest.fn(),
}));

function summary(shown: HealthStatus[]): PlatformHealthSummary {
  const checks: HealthCheckView[] = HEALTH_CHECKS.map((c, i) => ({
    id: c.id,
    label: c.label,
    service: c.service,
    status: shown[i] ?? "green",
    shownStatus: shown[i] ?? "green",
    stale: false,
    value: null,
    summary: "x",
    checkedAt: new Date().toISOString(),
    intervalMinutes: 5,
    link: c.link,
  }));
  const attention = checks.filter(
    (c) => c.shownStatus === "red" || c.shownStatus === "amber",
  ).length;
  return { overall: { status: "green", attention }, checks };
}

function renderBanner() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <HealthAttentionBanner />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => jest.clearAllMocks());

describe("HealthAttentionBanner", () => {
  it("one red card: names the count and links to Analytics", async () => {
    mockGetHealth.mockResolvedValue(summary(["red", "amber"]));
    renderBanner();
    const banner = await screen.findByRole("alert");
    // Counts red only — the amber card does not inflate it.
    expect(banner).toHaveTextContent("1 service needs attention");
    expect(screen.getByRole("link", { name: "Open Analytics" })).toHaveAttribute(
      "href",
      "/admin/analytics",
    );
  });

  it("two red cards: plural", async () => {
    mockGetHealth.mockResolvedValue(summary(["red", "green", "red"]));
    renderBanner();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "2 services need attention",
    );
  });

  it("green and amber only: no banner", async () => {
    mockGetHealth.mockResolvedValue(summary(["amber", "grey"]));
    const { container } = renderBanner();
    await waitFor(() => expect(mockGetHealth).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it("the read fails: renders nothing", async () => {
    mockGetHealth.mockRejectedValue(new Error("down"));
    const { container } = renderBanner();
    await waitFor(() => expect(mockGetHealth).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });
});
