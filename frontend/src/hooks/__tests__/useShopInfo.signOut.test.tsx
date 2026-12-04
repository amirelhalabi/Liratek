/** @jest-environment jsdom */
/**
 * LIRA-410 follow-up — the cached shop name must not outlive the sign-in.
 *
 * Found in the 2026-12-04 rehearsal: after a shop restore swapped the Test
 * shop's data and signed everyone out, signing back in (no page reload) kept
 * showing the previous shop's name ("FROUFROU toys&gifts") until a refresh,
 * because the module-level cache survived the sign-out. Signing out must
 * clear it, so the next sign-in reads the name again.
 * The `useApi` mock returns ONE stable object (rule 25).
 */
import { renderHook, waitFor } from "@testing-library/react";

const mockApi = { getAllSettings: jest.fn() };
let mockAuthenticated = true;

jest.mock("@liratek/ui", () => ({
  ...jest.requireActual("@liratek/ui"),
  useApi: () => mockApi,
}));

jest.mock("@/features/auth/context/AuthContext", () => ({
  useOptionalAuth: () => ({ isAuthenticated: mockAuthenticated }),
}));

import { useShopInfo, invalidateShopInfo } from "../useShopName";

beforeEach(() => {
  invalidateShopInfo();
  mockAuthenticated = true;
});

it("signing out and back in reads the shop name again", async () => {
  mockApi.getAllSettings.mockResolvedValue([{ key_name: "shop_name", value: "FROUFROU toys&gifts" }]);
  const { result, rerender } = renderHook(() => useShopInfo());
  await waitFor(() => expect(result.current.name).toBe("FROUFROU toys&gifts"));

  // The restore signs everyone out; the shop's data is now another shop's.
  mockAuthenticated = false;
  rerender();
  await waitFor(() => expect(result.current.name).toBe(""));

  mockApi.getAllSettings.mockResolvedValue([{ key_name: "shop_name", value: "Test" }]);
  mockAuthenticated = true;
  rerender();
  await waitFor(() => expect(result.current.name).toBe("Test"));
});

it("a component mounted after sign-out does not get the old name from the cache", async () => {
  mockApi.getAllSettings.mockResolvedValue([{ key_name: "shop_name", value: "FROUFROU toys&gifts" }]);
  const first = renderHook(() => useShopInfo());
  await waitFor(() => expect(first.result.current.name).toBe("FROUFROU toys&gifts"));

  mockAuthenticated = false;
  first.rerender();
  first.unmount();

  const later = renderHook(() => useShopInfo());
  expect(later.result.current.name).toBe("");
});
