/**
 * LIRA-414 — the "Enjoying LiraTek?" review card's saved state.
 *
 * Kept in its own module, with no React and no JSON import, so the
 * Playwright fixtures (which run under Node's native ESM loader) can import
 * the SAME key and "done" value the app reads (rule 14), the way
 * `whatsNew/storageKey.ts` does.
 *
 * One key per device/browser (owner decisions 2026-12-07):
 * - the card shows at the first good moment after the update (no wait);
 * - "Later" or X hides it for 7 days;
 * - "Don't ask again" and "Leave a review" hide it for good.
 */
export const REVIEW_PROMPT_STORAGE_KEY = "liratek.reviewPrompt";

/** Days "Later" (or X) hides the card for. */
export const REVIEW_PROMPT_SNOOZE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReviewPromptState {
  /** Never show again ("Don't ask again" or "Leave a review"). */
  done?: boolean;
  /** Epoch ms before which the card stays hidden ("Later"). */
  snoozedUntil?: number;
}

/** What the fixtures write so the card never covers a test's buttons. */
export const REVIEW_PROMPT_DONE_VALUE = JSON.stringify({
  done: true,
} satisfies ReviewPromptState);

/**
 * Blocked or private storage, or a malformed value, reads as "nothing saved"
 * — the card may then show once per session, never crash the app.
 */
export function readReviewPromptState(): ReviewPromptState {
  try {
    const raw = localStorage.getItem(REVIEW_PROMPT_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed == null || typeof parsed !== "object") return {};
    const { done, snoozedUntil } = parsed as Record<string, unknown>;
    return {
      ...(done === true ? { done: true } : {}),
      ...(typeof snoozedUntil === "number" ? { snoozedUntil } : {}),
    };
  } catch {
    return {};
  }
}

function writeReviewPromptState(state: ReviewPromptState): void {
  try {
    localStorage.setItem(REVIEW_PROMPT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Blocked storage: the in-memory "shown this session" guard still stops
    // the card from coming back before the next load.
  }
}

/** True when the card may show now. */
export function isReviewPromptDue(
  state: ReviewPromptState,
  now: number,
): boolean {
  if (state.done) return false;
  return state.snoozedUntil == null || now >= state.snoozedUntil;
}

/** "Later" or X: hide for REVIEW_PROMPT_SNOOZE_DAYS. */
export function snoozeReviewPrompt(now: number): void {
  writeReviewPromptState({
    snoozedUntil: now + REVIEW_PROMPT_SNOOZE_DAYS * DAY_MS,
  });
}

/** "Don't ask again" or "Leave a review": hide for good. */
export function finishReviewPrompt(): void {
  writeReviewPromptState({ done: true });
}
