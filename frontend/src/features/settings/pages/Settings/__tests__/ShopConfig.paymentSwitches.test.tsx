/** @jest-environment jsdom */
/**
 * LIRA-413 (T017) — Shop Config's "Allow discount" / "Allow extra" switches.
 * Missing settings read as ON; saving writes "enabled" / "disabled".
 * The `useApi` mock returns ONE stable object (rule 25).
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mockApi = {
  getAllSettings: jest.fn(),
  updateSetting: jest.fn(),
};

jest.mock("@liratek/ui", () => ({
  ...jest.requireActual("@liratek/ui"),
  useApi: () => mockApi,
}));

jest.mock("@/contexts/FeatureFlagContext", () => ({
  useFeatureFlags: () => ({ refreshFlags: jest.fn() }),
}));

jest.mock("@/hooks/useShopName", () => ({
  invalidateShopInfo: jest.fn(),
}));

import ShopConfig from "../ShopConfig";

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.updateSetting.mockResolvedValue({ success: true });
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <ShopConfig />
    </MemoryRouter>,
  );

it("shows both switches ON when the settings are missing", async () => {
  mockApi.getAllSettings.mockResolvedValue([
    { key_name: "shop_name", value: "Corner Shop" },
  ]);
  renderPage();
  // The first render of the page is slow on a cold CI worker: the default
  // 1s wait expired while it still showed "Loading..." (CI, 2026-12-12).
  const discount = await screen.findByTestId(
    "shop-allow-discount",
    {},
    { timeout: 10_000 },
  );
  await waitFor(() => expect(mockApi.getAllSettings).toHaveBeenCalled());
  expect(discount).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("shop-allow-extra")).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

it("loads a disabled switch and saves the toggled values", async () => {
  mockApi.getAllSettings.mockResolvedValue([
    { key_name: "shop_name", value: "Corner Shop" },
    { key_name: "allow_payment_extra", value: "disabled" },
  ]);
  renderPage();
  const extra = await screen.findByTestId("shop-allow-extra");
  await waitFor(() => expect(extra).toHaveAttribute("aria-checked", "false"));

  fireEvent.click(screen.getByTestId("shop-allow-discount"));
  fireEvent.click(screen.getByRole("button", { name: /save/i }));

  await waitFor(() =>
    expect(mockApi.updateSetting).toHaveBeenCalledWith(
      "allow_payment_discount",
      "disabled",
    ),
  );
  expect(mockApi.updateSetting).toHaveBeenCalledWith(
    "allow_payment_extra",
    "disabled",
  );
});
