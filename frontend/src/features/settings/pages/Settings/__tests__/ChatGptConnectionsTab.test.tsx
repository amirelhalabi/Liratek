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
import {
  chatgptCallsListSchema,
  type ChatGptCallSummary,
  type ChatGptCallsList,
  type ChatGptConnectionsList,
} from "@liratek/core";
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
// The real DataTable renders the questions table; only useApi is replaced.
jest.mock("@liratek/ui", () => ({
  ...jest.requireActual("@liratek/ui"),
  useApi: () => mockApi,
}));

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
const CALLS: ChatGptCallsList = chatgptCallsListSchema.parse({
  calls: [
    {
      id: 5,
      connection_id: 7,
      at: "2026-12-08T09:15:00.000Z",
      tool: "-",
      subject_day: null,
      subject_client_id: null,
      outcome: "refused",
      reason: "invalid_token",
    },
    {
      id: 4,
      connection_id: 7,
      at: "2026-12-08T09:10:00.000Z",
      tool: "list_low_stock",
      subject_day: null,
      subject_client_id: null,
      outcome: "failed",
      reason: "failed_internal",
    },
    {
      id: 3,
      connection_id: 7,
      at: "2026-12-08T09:05:00.000Z",
      tool: "list_debtors",
      subject_day: null,
      subject_client_id: 42,
      outcome: "answered",
      reason: null,
    },
    {
      id: 2,
      connection_id: 7,
      at: "2026-12-08T09:00:00.000Z",
      tool: "get_sales_summary",
      subject_day: "2026-12-08",
      subject_client_id: null,
      outcome: "answered",
      reason: null,
    },
  ],
});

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

/**
 * LIRA-415 follow-up (owner design 2026-12-08) — Recent questions as a
 * table: column headers, a compact "When", repeats folded into one row that
 * expands, Result / Question filters applied before grouping, 20 rows a
 * page. Written before the table existed and seen failing (PROGRESS.md).
 */
const MINUTE = 60 * 1000;
let seq = 5000;
function mkCall(msAgo: number, over: Partial<ChatGptCallSummary> = {}): ChatGptCallSummary {
  seq += 1;
  return {
    id: seq,
    at: new Date(Date.now() - msAgo).toISOString(),
    connection_id: 7,
    tool: "get_sales_summary",
    subject_day: "2026-12-08",
    subject_client_id: null,
    outcome: "answered",
    reason: null,
    ...over,
  };
}
/** Newest first, through the schema (rule 24). */
function list(calls: ChatGptCallSummary[]): ChatGptCallsList {
  return chatgptCallsListSchema.parse({ calls });
}

describe("ChatGptConnectionsTab — Recent questions table", () => {
  it("has the When · Question · About · Result headers", async () => {
    mockGetCalls.mockResolvedValue(list([mkCall(MINUTE)]));
    renderTab();
    const table = await screen.findByTestId("data-table");
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent?.trim());
    expect(headers).toEqual(["When", "Question", "About", "Result"]);
  });

  it("shows a compact When with the full date and time in a tooltip", async () => {
    const today = new Date();
    today.setHours(0, 30, 0, 0); // early today, never "yesterday"
    const c = mkCall(Date.now() - today.getTime());
    const old = mkCall(0, { at: "2025-03-04T10:00:00.000Z" });
    mockGetCalls.mockResolvedValue(list([c, old]));
    renderTab();
    const when = within(await screen.findByTestId(`chatgpt-call-${c.id}`)).getByTestId(
      "chatgpt-when",
    );
    expect(when.textContent).toMatch(/^Today \d{1,2}:30\s?(AM|PM)$/);
    expect(when.getAttribute("title")).toMatch(/\d{4}/);
    const oldWhen = within(screen.getByTestId(`chatgpt-call-${old.id}`)).getByTestId(
      "chatgpt-when",
    );
    expect(oldWhen.textContent).toMatch(/Mar 4, 2025/);
  });

  it("folds a burst of repeats into one row that expands and collapses", async () => {
    const days = ["2026-12-08", "2026-12-07", "2026-11-19", "2026-12-01", "2026-12-05"];
    const burst = days.map((d, i) => mkCall(MINUTE + i * 20_000, { subject_day: d }));
    const debts = mkCall(20 * MINUTE, { tool: "list_debtors", subject_day: null });
    mockGetCalls.mockResolvedValue(list([...burst, debts]));
    renderTab();
    const newest = burst[0]!;
    const group = await screen.findByTestId(`chatgpt-call-group-${newest.id}`);
    expect(group.textContent).toMatch(/Sales ×5/);
    expect(group.textContent).toMatch(/Nov 19 – Dec 8/);
    expect(group.textContent).toMatch(/Answered/);
    // the single debts call is a normal row
    expect(screen.getByTestId(`chatgpt-call-${debts.id}`)).toBeTruthy();
    for (const c of burst) expect(screen.queryByTestId(`chatgpt-call-${c.id}`)).toBeNull();

    const toggle = within(group).getByRole("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    for (const c of burst) expect(screen.getByTestId(`chatgpt-call-${c.id}`)).toBeTruthy();
    expect(screen.getByTestId(`chatgpt-call-${burst[2]!.id}`).textContent).toMatch(/Nov.*19/);

    fireEvent.click(group); // clicking the row toggles too
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    for (const c of burst) expect(screen.queryByTestId(`chatgpt-call-${c.id}`)).toBeNull();

    fireEvent.keyDown(group, { key: "Enter" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("filters by result and question kind, with the count, before grouping", async () => {
    const calls = [
      mkCall(MINUTE),
      mkCall(MINUTE + 10_000, { tool: "list_debtors", subject_day: null }),
      mkCall(MINUTE + 20_000),
      mkCall(MINUTE + 30_000, { outcome: "failed", reason: "failed_internal" }),
    ];
    mockGetCalls.mockResolvedValue(list(calls));
    renderTab();
    await screen.findByTestId(`chatgpt-call-${calls[0]!.id}`);
    expect(screen.getByTestId("chatgpt-calls-count").textContent).toBe("4 questions");

    fireEvent.change(screen.getByLabelText("Result"), { target: { value: "failed" } });
    expect(screen.getByTestId("chatgpt-calls-count").textContent).toBe("1 question");
    expect(screen.getByTestId(`chatgpt-call-${calls[3]!.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`chatgpt-call-${calls[0]!.id}`)).toBeNull();

    fireEvent.change(screen.getByLabelText("Result"), { target: { value: "answered" } });
    fireEvent.change(screen.getByLabelText("Question"), {
      target: { value: "get_sales_summary" },
    });
    // the debts call between them is filtered out → the two sales calls fold
    expect(screen.getByTestId("chatgpt-calls-count").textContent).toBe("2 questions");
    expect(screen.getByTestId(`chatgpt-call-group-${calls[0]!.id}`).textContent).toMatch(
      /Sales ×2/,
    );

    fireEvent.change(screen.getByLabelText("Question"), {
      target: { value: "list_low_stock" },
    });
    expect(screen.getByText("No questions match these filters")).toBeTruthy();
    expect(screen.queryByText("No questions yet")).toBeNull();
  });

  it("shows 20 rows a page (a group is one row) with previous / next", async () => {
    // 24 singles 5 minutes apart, then a burst of 3 → 25 rows
    const singles = Array.from({ length: 24 }, (_, i) =>
      mkCall((i + 1) * 5 * MINUTE, {
        tool: i % 2 === 0 ? "get_sales_summary" : "list_low_stock",
        subject_day: i % 2 === 0 ? "2026-12-08" : null,
      }),
    );
    const burst = [0, 1, 2].map((i) =>
      mkCall(200 * MINUTE + i * 10_000, { tool: "get_amounts_owed", subject_day: null }),
    );
    mockGetCalls.mockResolvedValue(list([...singles, ...burst]));
    renderTab();
    await screen.findByTestId(`chatgpt-call-${singles[0]!.id}`);
    const rowsOnPage = () =>
      screen.getAllByTestId(/^chatgpt-call-(group-)?\d+$/).length;
    expect(rowsOnPage()).toBe(20);
    expect(screen.getByText(/1–20 of 25/)).toBeTruthy();

    fireEvent.click(screen.getByTestId("pagination-next"));
    expect(rowsOnPage()).toBe(5);
    const group = screen.getByTestId(`chatgpt-call-group-${burst[0]!.id}`);

    // expanding a group on page 2 stays on page 2
    fireEvent.click(within(group).getByRole("button"));
    expect(screen.getByText(/21–25 of 25/)).toBeTruthy();
    for (const c of burst) expect(screen.getByTestId(`chatgpt-call-${c.id}`)).toBeTruthy();

    fireEvent.click(screen.getByTestId("pagination-prev"));
    expect(screen.getByText(/1–20 of 25/)).toBeTruthy();
  });
});
