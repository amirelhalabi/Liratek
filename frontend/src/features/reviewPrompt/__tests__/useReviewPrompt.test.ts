/**
 * LIRA-414 — "Enjoying LiraTek?" card: when it shows and how its answers
 * stick. Written after the hook (not proven failing-first, rule 17).
 */
import { act, renderHook } from "@testing-library/react";
import { appEvents } from "@liratek/ui";
import { REVIEW_PROMPT_DELAY_MS, useReviewPrompt } from "../useReviewPrompt";
import {
  REVIEW_PROMPT_DONE_VALUE,
  REVIEW_PROMPT_SNOOZE_DAYS,
  REVIEW_PROMPT_STORAGE_KEY,
  readReviewPromptState,
} from "../reviewPromptState";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-07T12:00:00Z").getTime();

function fireSale(payload: unknown = { success: true }) {
  act(() => {
    appEvents.emit("sale:completed", payload);
    jest.advanceTimersByTime(REVIEW_PROMPT_DELAY_MS);
  });
}

describe("useReviewPrompt", () => {
  beforeEach(() => {
    localStorage.clear();
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("stays hidden until a good moment happens", () => {
    const { result } = renderHook(() => useReviewPrompt(true));
    act(() => jest.advanceTimersByTime(60_000));
    expect(result.current.isOpen).toBe(false);
  });

  it("shows to an admin shortly after a POS sale", () => {
    const { result } = renderHook(() => useReviewPrompt(true));
    act(() => {
      appEvents.emit("sale:completed", { success: true });
    });
    expect(result.current.isOpen).toBe(false);
    act(() => jest.advanceTimersByTime(REVIEW_PROMPT_DELAY_MS));
    expect(result.current.isOpen).toBe(true);
  });

  it("shows to an admin after a Checkpoint is saved", () => {
    const { result } = renderHook(() => useReviewPrompt(true));
    act(() => {
      appEvents.emit("closing:completed", { id: 1 });
      jest.advanceTimersByTime(REVIEW_PROMPT_DELAY_MS);
    });
    expect(result.current.isOpen).toBe(true);
  });

  it("never shows after a refund", () => {
    const { result } = renderHook(() => useReviewPrompt(true));
    fireSale({ refunded: true, saleId: 5 });
    expect(result.current.isOpen).toBe(false);
  });

  it("never shows to staff", () => {
    const { result } = renderHook(() => useReviewPrompt(false));
    fireSale();
    expect(result.current.isOpen).toBe(false);
  });

  it("'Later' hides it for exactly 7 days", () => {
    const { result, unmount } = renderHook(() => useReviewPrompt(true));
    fireSale();
    const clickedAt = Date.now();
    act(() => result.current.later());
    expect(result.current.isOpen).toBe(false);
    expect(readReviewPromptState().snoozedUntil).toBe(
      clickedAt + REVIEW_PROMPT_SNOOZE_DAYS * DAY_MS,
    );
    unmount();

    // Next session, one day before the snooze ends: still hidden.
    jest.setSystemTime(clickedAt + (REVIEW_PROMPT_SNOOZE_DAYS - 1) * DAY_MS);
    const second = renderHook(() => useReviewPrompt(true));
    fireSale();
    expect(second.result.current.isOpen).toBe(false);
    second.unmount();

    // Seven days later: back at the next good moment.
    jest.setSystemTime(clickedAt + REVIEW_PROMPT_SNOOZE_DAYS * DAY_MS);
    const third = renderHook(() => useReviewPrompt(true));
    fireSale();
    expect(third.result.current.isOpen).toBe(true);
  });

  it("shows at most once per session", () => {
    const { result } = renderHook(() => useReviewPrompt(true));
    fireSale();
    act(() => result.current.later());
    // Even if the snooze could not be saved, a second sale keeps it closed.
    localStorage.clear();
    fireSale();
    expect(result.current.isOpen).toBe(false);
  });

  it.each([
    ["Don't ask again", "neverAgain"],
    ["Leave a review", "reviewed"],
  ] as const)("'%s' hides it for good", (_label, action) => {
    const { result, unmount } = renderHook(() => useReviewPrompt(true));
    fireSale();
    act(() => result.current[action]());
    expect(result.current.isOpen).toBe(false);
    expect(localStorage.getItem(REVIEW_PROMPT_STORAGE_KEY)).toBe(
      REVIEW_PROMPT_DONE_VALUE,
    );
    unmount();

    jest.setSystemTime(NOW + 365 * DAY_MS);
    const later = renderHook(() => useReviewPrompt(true));
    fireSale();
    expect(later.result.current.isOpen).toBe(false);
  });

  it("a malformed saved value reads as nothing saved", () => {
    localStorage.setItem(REVIEW_PROMPT_STORAGE_KEY, "{not json");
    const { result } = renderHook(() => useReviewPrompt(true));
    fireSale();
    expect(result.current.isOpen).toBe(true);
  });
});
