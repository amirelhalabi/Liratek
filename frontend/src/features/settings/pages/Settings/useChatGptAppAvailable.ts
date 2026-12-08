import { useEffect, useRef, useState } from "react";
import { useApi } from "@liratek/ui";

/**
 * LIRA-415 — whether Settings should show the ChatGPT tab: only when the
 * server has the app switched on (`available` from GET
 * /api/chatgpt-connections). Hidden until the answer arrives and on any
 * failure (staff get 403), so shops never see "how to connect" for an app
 * ChatGPT cannot reach yet.
 *
 * `applies` is false where the tab can never show (desktop), so no request
 * is made there.
 */
export function useChatGptAppAvailable(applies: boolean): boolean {
  const api = useApi();
  // rule 25: read `api` through a ref, never as an effect dependency.
  const apiRef = useRef(api);
  useEffect(() => {
    apiRef.current = api;
  }, [api]);

  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (!applies) return;
    let cancelled = false;
    apiRef.current
      .getChatGptConnections()
      .then((view) => {
        if (!cancelled) setAvailable(view.available === true);
      })
      .catch(() => {
        // Hidden on failure: the safe direction for an off-by-default feature.
      });
    return () => {
      cancelled = true;
    };
  }, [applies]);

  return applies && available;
}
