/** @jest-environment jsdom */
/**
 * LIRA-411 T030 — Settings › Support access (web app, shop admins).
 *
 * On: "Support access on until <date> · last used <relative> [Switch off]".
 * Off: "Support access off". Switch off is one click (FR-013) and calls the
 * adapter, then re-reads. Staff and the desktop app never see the row.
 * Stable `useApi` mock (rule 25).
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ShopSupportAccess } from "@liratek/core";
import SupportAccessRow from "../SupportAccessRow";

const mockGetSupportAccess = jest.fn<Promise<ShopSupportAccess>, []>();
const mockSwitchOff = jest.fn();
// module-level: one identity for the whole file (rule 25)
const mockApi = {
  getSupportAccess: mockGetSupportAccess,
  switchOffSupportAccess: mockSwitchOff,
};
jest.mock("@liratek/ui", () => ({ useApi: () => mockApi }));

let mockIsElectron = false;
jest.mock("@/api/backendApi", () => ({
  isElectron: () => mockIsElectron,
}));

const mockAuth: { user: { role: string } | null } = {
  user: { role: "admin" },
};
jest.mock("@/features/auth/context/AuthContext", () => ({
  useAuth: () => mockAuth,
}));

const TWO_HOURS = 2 * 60 * 60 * 1000;

beforeEach(() => {
  jest.clearAllMocks();
  mockIsElectron = false;
  mockAuth.user = { role: "admin" };
  mockGetSupportAccess.mockResolvedValue({
    status: "on",
    expiresAt: "2027-01-05T10:00:00.000Z",
    lastUsedAt: new Date(Date.now() - TWO_HOURS).toISOString(),
  });
  mockSwitchOff.mockResolvedValue({ success: true });
});

describe("SupportAccessRow", () => {
  it("shows on-until date, last used and a Switch off button", async () => {
    render(<SupportAccessRow />);
    const line = await screen.findByText(/Support access on until/);
    expect(line.textContent).toMatch(/Jan.*5.*2027|5.*Jan.*2027/);
    expect(line.textContent).toMatch(/last used 2 h ago/);
    expect(screen.getByRole("button", { name: "Switch off" })).toBeTruthy();
  });

  it("says 'not used yet' when the key was never used", async () => {
    mockGetSupportAccess.mockResolvedValue({
      status: "on",
      expiresAt: "2027-01-05T10:00:00.000Z",
      lastUsedAt: null,
    });
    render(<SupportAccessRow />);
    expect(
      (await screen.findByText(/Support access on until/)).textContent,
    ).toMatch(/not used yet/);
  });

  it("shows 'Support access off' with no button when off", async () => {
    mockGetSupportAccess.mockResolvedValue({ status: "off" });
    render(<SupportAccessRow />);
    expect(await screen.findByText("Support access off")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Switch off" })).toBeNull();
  });

  it("Switch off calls the adapter in one click, then re-reads", async () => {
    render(<SupportAccessRow />);
    mockGetSupportAccess.mockResolvedValueOnce({ status: "off" });
    fireEvent.click(await screen.findByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(mockSwitchOff).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Support access off")).toBeTruthy();
    expect(mockGetSupportAccess).toHaveBeenCalledTimes(2);
  });

  it("shows the server's reason when switching off is refused", async () => {
    mockSwitchOff.mockResolvedValue({
      success: false,
      error: "Support access is already off",
      code: "NO_ACTIVE_KEY",
    });
    render(<SupportAccessRow />);
    fireEvent.click(await screen.findByRole("button", { name: "Switch off" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /already off/,
    );
  });

  it("is hidden for staff and never reads", () => {
    mockAuth.user = { role: "staff" };
    const { container } = render(<SupportAccessRow />);
    expect(container.textContent).toBe("");
    expect(mockGetSupportAccess).not.toHaveBeenCalled();
  });

  it("is hidden on the desktop app and never reads", () => {
    mockIsElectron = true;
    const { container } = render(<SupportAccessRow />);
    expect(container.textContent).toBe("");
    expect(mockGetSupportAccess).not.toHaveBeenCalled();
  });
});
