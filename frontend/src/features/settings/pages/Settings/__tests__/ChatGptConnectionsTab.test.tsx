/** @jest-environment jsdom */
/**
 * LIRA-415 T043 (guard, written first) — Settings › People › ChatGPT
 * (web app, shop admins), contracts/shop-settings-api.md.
 *
 * - lists each connection with who connected it ("connected by", a snapshot
 *   as at connecting), the date and when ChatGPT last used it;
 * - Disconnect asks for confirmation in the page, then calls the adapter
 *   once (with a one-time Idempotency-Key) and re-reads;
 * - with no active connection: "ChatGPT is not connected" + how to connect;
 * - staff and the desktop app never see it (and never read).
 * Stable module-level `useApi` mock (rule 25).
 */
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatGptCallsList, ChatGptConnectionsList } from "@liratek/core";
import ChatGptConnectionsTab from "../ChatGptConnectionsTab";

const mockGetConnections = jest.fn<Promise<ChatGptConnectionsList>, []>();
const mockDisconnect = jest.fn();
const mockGetCalls = jest.fn<Promise<ChatGptCallsList>, [number?]>();
const mockGetClients = jest.fn<Promise<Array<{ id: number; full_name: string }>>, [string?]>();
// module-level: one identity for the whole file (rule 25)
const mockApi = {
  getChatGptConnections: mockGetConnections,
  disconnectChatGptConnection: mockDisconnect,
  getChatGptCalls: mockGetCalls,
  getClients: mockGetClients,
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

const ACTIVE: ChatGptConnectionsList = {
  connections: [
    {
      id: 7,
      connected_by: "owner",
      consented_at: "2026-12-01T09:30:00.000Z",
      last_used_at: new Date(Date.now() - TWO_HOURS).toISOString(),
      status: "active",
      ended_at: null,
    },
  ],
};

function renderTab() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ChatGptConnectionsTab />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockIsElectron = false;
  mockAuth.user = { role: "admin" };
  mockGetConnections.mockResolvedValue(ACTIVE);
  mockDisconnect.mockResolvedValue({ success: true });
  mockGetCalls.mockResolvedValue({ calls: [] });
  mockGetClients.mockResolvedValue([]);
});

describe("ChatGptConnectionsTab", () => {
  it("lists a connection with who connected it, the date and last used", async () => {
    renderTab();
    const row = await screen.findByTestId("chatgpt-connection-7");
    expect(row.textContent).toMatch(/Connected by owner/);
    expect(row.textContent).toMatch(/Dec.*1.*2026|1.*Dec.*2026/);
    expect(row.textContent).toMatch(/Last used 2 h ago/);
    expect(within(row).getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("says 'not used yet' when ChatGPT never used the connection", async () => {
    mockGetConnections.mockResolvedValue({
      connections: [{ ...ACTIVE.connections[0]!, last_used_at: null }],
    });
    renderTab();
    expect((await screen.findByTestId("chatgpt-connection-7")).textContent).toMatch(/Not used yet/);
  });

  it("Disconnect asks first; Cancel changes nothing", async () => {
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/Disconnect ChatGPT\?/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it("confirming calls the adapter once with the id and a one-time key, then re-reads", async () => {
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    mockGetConnections.mockResolvedValue({ connections: [] });
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(mockDisconnect).toHaveBeenCalledTimes(1));
    const [id, opts] = mockDisconnect.mock.calls[0] as [number, { idempotencyKey?: string }];
    expect(id).toBe(7);
    expect(typeof opts?.idempotencyKey).toBe("string");
    expect(await screen.findByText("ChatGPT is not connected")).toBeTruthy();
    expect(mockGetConnections).toHaveBeenCalledTimes(2);
  });

  it("shows the server's reason when Disconnect is refused, and keeps the row", async () => {
    mockDisconnect.mockResolvedValue({ success: false, error: "Connection not found" });
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Disconnect" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Connection not found/);
    expect(screen.getByTestId("chatgpt-connection-7")).toBeTruthy();
  });

  it("with no connection: 'ChatGPT is not connected' and one line on how to connect", async () => {
    mockGetConnections.mockResolvedValue({ connections: [] });
    renderTab();
    expect(await screen.findByText("ChatGPT is not connected")).toBeTruthy();
    expect(screen.getByText(/search for LiraTek.*press \+.*sign in as a shop admin/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });

  it("an ended connection is listed without a Disconnect button, and the empty state still shows", async () => {
    mockGetConnections.mockResolvedValue({
      connections: [
        { ...ACTIVE.connections[0]!, status: "disconnected", ended_at: "2026-12-05T08:00:00.000Z" },
      ],
    });
    renderTab();
    const row = await screen.findByTestId("chatgpt-connection-7");
    expect(row.textContent).toMatch(/Disconnected/);
    expect(within(row).queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(screen.getByText("ChatGPT is not connected")).toBeTruthy();
  });

  it("shows an error when the list cannot be loaded", async () => {
    mockGetConnections.mockRejectedValue(new Error("boom"));
    renderTab();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load ChatGPT connections/);
  });

  it("is hidden for staff and never reads", () => {
    mockAuth.user = { role: "staff" };
    const { container } = renderTab();
    expect(container.textContent).toBe("");
    expect(mockGetConnections).not.toHaveBeenCalled();
    expect(mockGetCalls).not.toHaveBeenCalled();
  });

  it("is hidden on the desktop app and never reads", () => {
    mockIsElectron = true;
    const { container } = renderTab();
    expect(container.textContent).toBe("");
    expect(mockGetConnections).not.toHaveBeenCalled();
    expect(mockGetCalls).not.toHaveBeenCalled();
  });
});

/**
 * LIRA-415 T052 (US7) — "Recent questions": when, the kind of question in
 * the user's language, the day or the client's name (looked up for
 * display), and the outcome as text plus an icon. Written before the
 * section existed and seen failing (PROGRESS.md).
 */
const CALLS: ChatGptCallsList = {
  calls: [
    {
      id: 5,
      at: "2026-12-08T09:15:00.000Z",
      tool: "-",
      subject_day: null,
      subject_client_id: null,
      outcome: "refused",
      reason: "invalid_token",
    },
    {
      id: 4,
      at: "2026-12-08T09:10:00.000Z",
      tool: "list_low_stock",
      subject_day: null,
      subject_client_id: null,
      outcome: "failed",
      reason: "failed_internal",
    },
    {
      id: 3,
      at: "2026-12-08T09:05:00.000Z",
      tool: "list_debtors",
      subject_day: null,
      subject_client_id: 42,
      outcome: "answered",
      reason: null,
    },
    {
      id: 2,
      at: "2026-12-08T09:00:00.000Z",
      tool: "get_sales_summary",
      subject_day: "2026-12-08",
      subject_client_id: null,
      outcome: "answered",
      reason: null,
    },
  ],
};

describe("ChatGptConnectionsTab — Recent questions", () => {
  it("lists each call with the kind, the subject and the outcome, newest first", async () => {
    mockGetCalls.mockResolvedValue(CALLS);
    mockGetClients.mockResolvedValue([{ id: 42, full_name: "Ahmad Khalil" }]);
    renderTab();
    expect(await screen.findByText("Recent questions")).toBeTruthy();
    const rows = await screen.findAllByTestId(/^chatgpt-call-/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "chatgpt-call-5",
      "chatgpt-call-4",
      "chatgpt-call-3",
      "chatgpt-call-2",
    ]);
    const sales = screen.getByTestId("chatgpt-call-2");
    expect(sales.textContent).toMatch(/Sales/);
    expect(sales.textContent).toMatch(/Dec.*8.*2026|8.*Dec.*2026/);
    expect(sales.textContent).toMatch(/Answered/);
    await waitFor(() =>
      expect(screen.getByTestId("chatgpt-call-3").textContent).toMatch(/Ahmad Khalil/),
    );
    expect(screen.getByTestId("chatgpt-call-3").textContent).toMatch(/Debts/);
    const low = screen.getByTestId("chatgpt-call-4");
    expect(low.textContent).toMatch(/Low stock/);
    expect(low.textContent).toMatch(/Failed/);
    expect(low.textContent).toMatch(/LiraTek was not available/);
    const refused = screen.getByTestId("chatgpt-call-5");
    expect(refused.textContent).toMatch(/—/);
    expect(refused.textContent).toMatch(/Refused/);
    expect(refused.textContent).toMatch(/connection was no longer valid/i);
    expect(mockGetCalls).toHaveBeenCalledWith(100);
    expect(mockGetClients).toHaveBeenCalledTimes(1);
  });

  it("each outcome has an icon next to its text", async () => {
    mockGetCalls.mockResolvedValue(CALLS);
    renderTab();
    const row = await screen.findByTestId("chatgpt-call-2");
    expect(row.querySelector("svg")).not.toBeNull();
  });

  it("shows 'client #id' when the client cannot be found", async () => {
    mockGetCalls.mockResolvedValue({ calls: [CALLS.calls[2]!] });
    mockGetClients.mockResolvedValue([]);
    renderTab();
    const row = await screen.findByTestId("chatgpt-call-3");
    await waitFor(() => expect(mockGetClients).toHaveBeenCalled());
    await waitFor(() => expect(row.textContent).toMatch(/client #42/i));
  });

  it("does not read clients when no call is about a client", async () => {
    mockGetCalls.mockResolvedValue({ calls: [CALLS.calls[3]!] });
    renderTab();
    await screen.findByTestId("chatgpt-call-2");
    expect(mockGetClients).not.toHaveBeenCalled();
  });

  it("says 'No questions yet' when ChatGPT never asked anything", async () => {
    renderTab();
    expect(await screen.findByText("No questions yet")).toBeTruthy();
  });

  it("shows its own error when the questions cannot be loaded, and the connections still show", async () => {
    mockGetCalls.mockRejectedValue(new Error("boom"));
    renderTab();
    expect(await screen.findByText("Could not load recent questions")).toBeTruthy();
    expect(screen.getByTestId("chatgpt-connection-7")).toBeTruthy();
  });
});
