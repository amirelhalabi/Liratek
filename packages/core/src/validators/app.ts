/**
 * LIRA-333 (contracts/open-external.md) — the ONE allow-list for links that
 * LiraTek may open outside itself: the desktop `app:open-external` channel
 * (Electron `shell.openExternal`) and the web arm of `openExternalUrl`
 * (`window.open`) both validate with this schema.
 *
 * Only `https:` links whose host is exactly one of WhatsApp's click-to-chat
 * hosts pass, plus a short list of exact LiraTek links (LIRA-414: the
 * Google review page behind "Rate LiraTek"). Exact links match the whole
 * URL, never the host, so no other page on that host can leave LiraTek. `shell.openExternal` on an arbitrary URL (file:, javascript:,
 * a look-alike host) is the risk this closes. Imports only `zod`, so it is
 * safe for `browser.ts` (rule 29).
 */
import { z } from "zod";

export const WHATSAPP_HOSTS = ["wa.me", "api.whatsapp.com"] as const;

export const OPEN_EXTERNAL_URL_NOT_ALLOWED = "URL not allowed";

/** LIRA-414 — LiraTek's own Google review page ("Rate LiraTek"). */
export const GOOGLE_REVIEW_URL = "https://g.page/r/CXV4Kqt_mZXuEBM/review";

/** Whole URLs (not hosts) that may also be opened outside LiraTek. */
export const ALLOWED_EXACT_EXTERNAL_URLS: readonly string[] = [
  GOOGLE_REVIEW_URL,
];

/**
 * True only for `https://wa.me/…`, `https://api.whatsapp.com/…`, or one of
 * the exact links in `ALLOWED_EXACT_EXTERNAL_URLS`.
 */
export function isAllowedExternalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (ALLOWED_EXACT_EXTERNAL_URLS.includes(url)) return true;
  return (
    parsed.protocol === "https:" &&
    (WHATSAPP_HOSTS as readonly string[]).includes(parsed.hostname) &&
    parsed.username === "" &&
    parsed.password === ""
  );
}

export const openExternalUrlSchema = z.object({
  url: z
    .string()
    .max(16_000)
    .refine(isAllowedExternalUrl, OPEN_EXTERNAL_URL_NOT_ALLOWED),
});

export type OpenExternalUrlInput = z.input<typeof openExternalUrlSchema>;
