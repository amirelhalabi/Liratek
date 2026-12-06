/** @jest-environment jsdom */
/**
 * LIRA-411 T024/T025 — the superadmin's Support access panel for one shop.
 *
 * Status badge (on / expired / revoked / switched off by shop / off),
 * expiry, created, last used; Turn on shows the full key ONCE with Copy;
 * Renew and Revoke ask first in the app's own confirm window; recent calls.
 *
 * The admin realm reaches the backend through `@/api/backendApi` functions
 * wrapped in TanStack hooks (not `useApi()`), so that module is mocked here
 * with module-level, stable functions (rule 25's intent).
 */
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SupportKeyAdminStatus, SupportKeyCreated } from "@liratek/core";
import { SupportAccessPanel } from "../SupportAccessPanel";

const mockGet = jest.fn<Promise<SupportKeyAdminStatus>, [number]>();
const mockCreate = jest.fn<Promise<SupportKeyCreated>, [number]>();
const mockRenew = jest.fn<Promise<{ expiresAt: string }>, [number]>();
const mockRevoke = jest.fn<Promise<void>, [number]>();
jest.mock("@/api/backendApi", () => ({
  adminGetSupportKey: (id: number) => mockGet(id),
  adminCreateSupportKey: (id: number) => mockCreate(id),
  adminRenewSupportKey: (id: number) => mockRenew(id),
  adminRevokeSupportKey: (id: number) => mockRevoke(id),
}));

const KEY = `lts_7_${"a".repeat(12)}_${"b".repeat(64)}`;
const TENANT = { id: 7, name: "Corner Tech" };

function status(over: Partial<SupportKeyAdminStatus>): SupportKeyAdminStatus {
  return {
    status: "none",
    expiresAt: null,
    createdAt: null,
    lastUsedAt: null,
    endedByKind: null,
    recentCalls: [],
    ...over,
  };
}

const ACTIVE = status({
  status: "active",
  expiresAt: "2027-01-05T10:00:00.000Z",
  createdAt: "2026-12-06 10:00:00",
  lastUsedAt: "2026-12-06 12:00:00",
  recentCalls: [
    {
      at: "2026-12-06 12:00:00",
      method: "GET",
      path: "/api/transactions/recent",
      allowed: true,
      refusalCode: null,
    },
    {
      at: "2026-12-06 11:59:00",
      method: "POST",
      path: "/api/sales",
      allowed: false,
      refusalCode: "SUPPORT_READ_ONLY",
    },
  ],
});

const mockWriteText = jest.fn<Promise<void>, [string]>();

function renderPanel(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const onClose = jest.fn();
  const utils = render(
    <QueryClientProvider client={client}>
      <SupportAccessPanel tenant={TENANT} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { ...utils, client, onClose };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWriteText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: mockWriteText },
    configurable: true,
  });
});

describe("SupportAccessPanel", () => {
  it("off: Turn on asks first, then shows the key once with Copy", async () => {
    mockGet.mockResolvedValue(status({}));
    mockCreate.mockResolvedValue({ key: KEY, expiresAt: "2027-01-05T10:00:00.000Z" });
    const { client, unmount } = renderPanel();

    expect(await screen.findByTestId("support-status")).toHaveTextContent("Off");
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(mockCreate).not.toHaveBeenCalled();
    const confirm = screen.getByTestId("confirm-modal");
    expect(confirm).toHaveTextContent("Turn on support access?");

    // After minting, the status read comes back active — without any key.
    mockGet.mockResolvedValue(ACTIVE);
    fireEvent.click(within(confirm).getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledWith(7));

    expect(await screen.findByText(KEY)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(mockWriteText).toHaveBeenCalledWith(KEY);

    // The refetch after minting does not wipe the key off the screen…
    await waitFor(() =>
      expect(screen.getByTestId("support-status")).toHaveTextContent("On"),
    );
    expect(screen.getByText(KEY)).toBeInTheDocument();
    // …and it is in no cached query.
    expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(KEY);

    // Close and reopen: the key is never shown again.
    unmount();
    renderPanel(client);
    expect(await screen.findByTestId("support-status")).toHaveTextContent("On");
    expect(screen.queryByText(KEY)).not.toBeInTheDocument();
  });

  it("'I have copied it' hides the key", async () => {
    mockGet.mockResolvedValue(status({}));
    mockCreate.mockResolvedValue({ key: KEY, expiresAt: "2027-01-05T10:00:00.000Z" });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    fireEvent.click(within(screen.getByTestId("confirm-modal")).getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "I have copied it" }));
    expect(screen.queryByText(KEY)).not.toBeInTheDocument();
  });

  it("active: shows expiry, created, last used, recent calls, Renew and Revoke", async () => {
    mockGet.mockResolvedValue(ACTIVE);
    renderPanel();
    expect(await screen.findByTestId("support-status")).toHaveTextContent("On");
    expect(screen.getByTestId("support-expires")).toHaveTextContent(/2027/);
    expect(screen.getByTestId("support-created")).toHaveTextContent(/2026/);
    expect(screen.getByTestId("support-last-used")).toHaveTextContent(/2026/);
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();

    const rows = screen.getAllByTestId("support-call");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("/api/transactions/recent");
    expect(rows[0]).toHaveTextContent("Allowed");
    expect(rows[1]).toHaveTextContent("SUPPORT_READ_ONLY");
  });

  it("Renew asks first, then renews this shop", async () => {
    mockGet.mockResolvedValue(ACTIVE);
    mockRenew.mockResolvedValue({ expiresAt: "2027-01-06T10:00:00.000Z" });
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Renew 30 days" }));
    expect(mockRenew).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId("confirm-modal")).getByRole("button", { name: "Renew 30 days" }));
    await waitFor(() => expect(mockRenew).toHaveBeenCalledWith(7));
  });

  it("Revoke asks first; Cancel revokes nothing, confirming revokes", async () => {
    mockGet.mockResolvedValue(ACTIVE);
    mockRevoke.mockResolvedValue(undefined);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    fireEvent.click(within(screen.getByTestId("confirm-modal")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("confirm-modal")).toBeNull();
    expect(mockRevoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    fireEvent.click(within(screen.getByTestId("confirm-modal")).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(mockRevoke).toHaveBeenCalledWith(7));
  });

  it("expired: says Expired and offers a new key (T025)", async () => {
    mockGet.mockResolvedValue(
      status({
        status: "expired",
        expiresAt: "2026-11-01T10:00:00.000Z",
        createdAt: "2026-10-02 10:00:00",
      }),
    );
    renderPanel();
    expect(await screen.findByTestId("support-status")).toHaveTextContent("Expired");
    expect(screen.getByRole("button", { name: "Turn on" })).toBeInTheDocument();
  });

  it("switched off by the shop: says so", async () => {
    mockGet.mockResolvedValue(
      status({
        status: "switched_off",
        expiresAt: "2027-01-05T10:00:00.000Z",
        createdAt: "2026-12-06 10:00:00",
        endedByKind: "shop_admin",
      }),
    );
    renderPanel();
    expect(await screen.findByTestId("support-status")).toHaveTextContent("Switched off by shop");
    expect(screen.getByText(/The shop switched support access off/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
  });

  it("words a refusal code from the server", async () => {
    mockGet.mockResolvedValue(status({}));
    mockCreate.mockRejectedValue(
      Object.assign(new Error("Shop is not active"), { code: "SHOP_INACTIVE" }),
    );
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    fireEvent.click(within(screen.getByTestId("confirm-modal")).getByRole("button", { name: "Turn on" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /suspended or archived/,
    );
  });
});
