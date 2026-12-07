import { useCallback, useEffect, useRef, useState } from "react";
import { appEvents } from "@liratek/ui";
import {
  finishReviewPrompt,
  isReviewPromptDue,
  readReviewPromptState,
  snoozeReviewPrompt,
} from "./reviewPromptState";

/**
 * Pause after the good moment. Longer than a toast's 5 s life
 * (NotificationCenter), because the "Sale completed" toast sits in the same
 * bottom corner and covered the card's buttons with a shorter wait.
 */
export const REVIEW_PROMPT_DELAY_MS = 6_000;

export interface UseReviewPromptResult {
  isOpen: boolean;
  /** "Later" or X. */
  later: () => void;
  /** "Don't ask again". */
  neverAgain: () => void;
  /** "Leave a review" — the caller opens the link; this only closes for good. */
  reviewed: () => void;
}

/**
 * LIRA-414 — shows the "Enjoying LiraTek?" card to admins at a good moment:
 * right after a Checkpoint is saved or a POS sale goes through (never after
 * a refund). At most once per session; "Later" brings it back after 7 days.
 * Same card for every admin, whatever they think of the app (Google's rule
 * against asking only happy customers).
 */
export function useReviewPrompt(isAdmin: boolean): UseReviewPromptResult {
  const [isOpen, setIsOpen] = useState(false);
  const shownThisSession = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!isAdmin) return;

    const onGoodMoment = () => {
      if (shownThisSession.current || timer.current) return;
      if (!isReviewPromptDue(readReviewPromptState(), Date.now())) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        shownThisSession.current = true;
        setIsOpen(true);
      }, REVIEW_PROMPT_DELAY_MS);
    };

    const offClosing = appEvents.on("closing:completed", onGoodMoment);
    const offSale = appEvents.on("sale:completed", (...args: unknown[]) => {
      const payload = args[0] as { refunded?: boolean } | undefined;
      if (payload?.refunded) return;
      onGoodMoment();
    });

    return () => {
      offClosing();
      offSale();
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [isAdmin]);

  const later = useCallback(() => {
    snoozeReviewPrompt(Date.now());
    setIsOpen(false);
  }, []);

  const neverAgain = useCallback(() => {
    finishReviewPrompt();
    setIsOpen(false);
  }, []);

  const reviewed = useCallback(() => {
    finishReviewPrompt();
    setIsOpen(false);
  }, []);

  return { isOpen: isAdmin && isOpen, later, neverAgain, reviewed };
}
