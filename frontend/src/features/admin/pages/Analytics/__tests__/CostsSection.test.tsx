/** @jest-environment jsdom */
/**
 * LIRA-412 phase 2 — "Costs this month" on the Analytics page: the total,
 * one card per service with its Billed / Estimate label, projection and
 * breakdown, a reason instead of a figure when a service is not connected,
 * and "Read again now" asking the server to bypass its cache.
 */
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { COST_SERVICES, type CostView, type CostsSummary } from "@liratek/core";
import { CostsSection } from "../CostsSection";

const mockGetCosts = jest.fn<Promise<CostsSummary>, [boolean?]>();
jest.mock("@/api/backendApi", () => ({
  getPlatformCosts: (refresh?: boolean) => mockGetCosts(refresh),
}));

function card(id: CostView["id"], over: Partial<CostView>): CostView {
  const def = COST_SERVICES.find((s) => s.id === id)!;
  return {
    id,
    label: def.label,
    source: def.source,
    link: def.link,
    status: "ok",
    monthToDateUsd: 0,
    projectedUsd: null,
    breakdown: [],
    note: null,
    error: null,
    checkedAt: "2026-12-06T12:00:00.000Z",
    ...over,
  };
}

const SUMMARY: CostsSummary = {
  month: "2026-12",
  totalMonthToDateUsd: 21.5,
  services: [
    card("fly", {
      monthToDateUsd: 1.5,
      projectedUsd: 8.4,
      breakdown: [{ label: "Machine m1 (shared-cpu-1x, 1 GB)", usd: 1.42 }],
      note: "Estimate from machine size",
    }),
    card("vercel", {
      monthToDateUsd: 20,
      breakdown: [{ label: "Pro Plan", usd: 20 }],
    }),
    card("cloudflare", {
      status: "not_connected",
      monthToDateUsd: null,
      error: "Not connected — set CLOUDFLARE_ANALYTICS_TOKEN",
    }),
  ],
};

function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CostsSection />
    </QueryClientProvider>,
  );
}

describe("CostsSection", () => {
  beforeEach(() => mockGetCosts.mockReset());

  it("shows the total, each service's figure, label and breakdown", async () => {
    mockGetCosts.mockResolvedValue(SUMMARY);
    renderSection();
    expect(await screen.findByTestId("costs-total")).toHaveTextContent(
      "$21.50",
    );

    const fly = screen.getByTestId("cost-card-fly");
    expect(within(fly).getByText("$1.50")).toBeInTheDocument();
    expect(within(fly).getByText("Estimate")).toBeInTheDocument();
    expect(
      within(fly).getByText(/Whole month at this rate: \$8\.40/),
    ).toBeInTheDocument();
    expect(
      within(fly).getByText("Machine m1 (shared-cpu-1x, 1 GB)"),
    ).toBeInTheDocument();

    const vercel = screen.getByTestId("cost-card-vercel");
    expect(within(vercel).getByText("Billed")).toBeInTheDocument();
    expect(within(vercel).queryByText(/Whole month/)).not.toBeInTheDocument();

    const cf = screen.getByTestId("cost-card-cloudflare");
    expect(cf).toHaveAttribute("data-status", "not_connected");
    expect(
      within(cf).getByText("Not connected — set CLOUDFLARE_ANALYTICS_TOKEN"),
    ).toBeInTheDocument();
    expect(within(cf).queryByText("$0.00")).not.toBeInTheDocument();

    expect(screen.getByTestId("costs-share-bar")).toBeInTheDocument();
    expect(screen.getByText("Vercel · 93%")).toBeInTheDocument();
  });

  it("'Read again now' asks the server to bypass its cache", async () => {
    mockGetCosts.mockResolvedValue(SUMMARY);
    renderSection();
    await screen.findByTestId("costs-total");
    expect(mockGetCosts).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(screen.getByRole("button", { name: /Read again now/ }));
    await waitFor(() => expect(mockGetCosts).toHaveBeenLastCalledWith(true));
  });

  it("a failed read says so", async () => {
    mockGetCosts.mockRejectedValue(new Error("boom"));
    renderSection();
    expect(
      await screen.findByText("Costs could not be loaded"),
    ).toBeInTheDocument();
  });
});
