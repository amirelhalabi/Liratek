/**
 * LIRA-414 — the "Rate LiraTek" link and the card's "Leave a review" open
 * LiraTek's own Google review page through the dual-transport adapter (rule
 * 19), never a raw window.open. Written after the hook (not proven
 * failing-first, rule 17).
 */
import { act, renderHook } from "@testing-library/react";
import { GOOGLE_REVIEW_URL } from "@liratek/core";
import { useOpenGoogleReview } from "../useOpenGoogleReview";

const mockOpenExternalUrl = jest.fn();
const mockEmit = jest.fn();
// rule 25: one stable adapter object for the whole file.
const mockApi = { openExternalUrl: mockOpenExternalUrl };

jest.mock("@liratek/ui", () => ({
  useApi: () => mockApi,
  appEvents: { emit: (...args: unknown[]) => mockEmit(...args) },
}));

describe("useOpenGoogleReview", () => {
  beforeEach(() => {
    mockOpenExternalUrl.mockReset();
    mockEmit.mockReset();
  });

  it("opens the review URL the allow-list accepts, inside the click", () => {
    mockOpenExternalUrl.mockResolvedValue({ success: true });
    const windowOpen = jest.spyOn(window, "open");
    const { result } = renderHook(() => useOpenGoogleReview());

    act(() => result.current());

    expect(mockOpenExternalUrl).toHaveBeenCalledTimes(1);
    expect(mockOpenExternalUrl).toHaveBeenCalledWith({
      url: GOOGLE_REVIEW_URL,
    });
    expect(windowOpen).not.toHaveBeenCalled();
    windowOpen.mockRestore();
  });

  it("tells the user when the page could not be opened", async () => {
    mockOpenExternalUrl.mockResolvedValue({ success: false, error: "blocked" });
    const { result } = renderHook(() => useOpenGoogleReview());

    await act(async () => {
      result.current();
    });

    expect(mockEmit).toHaveBeenCalledWith(
      "notification:show",
      expect.any(String),
      "error",
    );
  });
});
