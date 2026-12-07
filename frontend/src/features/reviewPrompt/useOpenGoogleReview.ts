import { useCallback, useEffect, useRef } from "react";
import { GOOGLE_REVIEW_URL } from "@liratek/core";
import { appEvents, useApi } from "@liratek/ui";
import { useTranslation } from "react-i18next";
import logger from "@/utils/logger";

/**
 * LIRA-414 — opens LiraTek's Google review page outside the app (the
 * desktop app hands it to the browser; the web app opens a new tab). The one
 * opener for both the sidebar's "Rate LiraTek" link and the review card.
 *
 * Calls `openExternalUrl` synchronously inside the click, or the browser
 * blocks the new tab as a pop-up (see backendApi.ts).
 */
export function useOpenGoogleReview(): () => void {
  const api = useApi();
  const { t } = useTranslation("layout");
  // rule 25: read `api` through a ref, never as a dependency (refreshed in
  // an effect so render stays pure, as in useSendReceiptOnWhatsApp.ts).
  const apiRef = useRef(api);
  const tRef = useRef(t);
  useEffect(() => {
    apiRef.current = api;
    tRef.current = t;
  }, [api, t]);

  return useCallback(() => {
    void apiRef.current
      .openExternalUrl({ url: GOOGLE_REVIEW_URL })
      .then((res) => {
        if (!res.success) {
          logger.warn("Could not open the Google review page", {
            error: res.error,
          });
          appEvents.emit(
            "notification:show",
            tRef.current("reviewPrompt.openFailed"),
            "error",
          );
        }
      });
  }, []);
}
