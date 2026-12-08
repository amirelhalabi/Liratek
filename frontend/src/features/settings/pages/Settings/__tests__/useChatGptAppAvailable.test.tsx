/** @jest-environment jsdom */
/**
 * LIRA-415 — the Settings › ChatGPT tab shows only while the server has the
 * app switched on (`available` from GET /api/chatgpt-connections). Until the
 * answer arrives, and on any failure, the tab stays hidden.
 */
import { renderHook, waitFor } from "@testing-library/react";

const mockGetChatGptConnections = jest.fn();
const mockApi = { getChatGptConnections: mockGetChatGptConnections };
jest.mock("@liratek/ui", () => ({ useApi: () => mockApi }));

import { useChatGptAppAvailable } from "../useChatGptAppAvailable";

describe("useChatGptAppAvailable", () => {
  beforeEach(() => mockGetChatGptConnections.mockReset());

  it("is true when the server says the app is on", async () => {
    mockGetChatGptConnections.mockResolvedValue({ connections: [], available: true });
    const { result } = renderHook(() => useChatGptAppAvailable(true));
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("stays false when the server says the app is off", async () => {
    mockGetChatGptConnections.mockResolvedValue({ connections: [], available: false });
    const { result } = renderHook(() => useChatGptAppAvailable(true));
    await waitFor(() => expect(mockGetChatGptConnections).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("stays false when the request fails", async () => {
    mockGetChatGptConnections.mockRejectedValue(new Error("403"));
    const { result } = renderHook(() => useChatGptAppAvailable(true));
    await waitFor(() => expect(mockGetChatGptConnections).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("does not ask the server when the tab cannot apply (desktop)", () => {
    const { result } = renderHook(() => useChatGptAppAvailable(false));
    expect(result.current).toBe(false);
    expect(mockGetChatGptConnections).not.toHaveBeenCalled();
  });
});
