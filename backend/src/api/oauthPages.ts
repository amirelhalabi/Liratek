/**
 * LIRA-415 T028 — the server-rendered pages of the ChatGPT connect flow
 * (contracts/oauth.md): sign-in, consent, and the error page for a request
 * that cannot be trusted with a redirect.
 *
 * - No script at all; plain HTML forms. The page CSP (`OAUTH_PAGE_CSP`)
 *   allows no script source and lets the consent form's redirect reach
 *   chatgpt.com (helmet's default `form-action 'self'` would block it).
 * - EVERY value that did not come from this file goes through `esc()`:
 *   the shop name, the username, the typed shop address, the CSRF token and
 *   the language-switch link.
 * - Words come from `oauthStrings.ts` (en/ar).
 */
import { CHATGPT_SHOP_ADDRESS_SUFFIX } from "@liratek/core";
import { OAUTH_LOGO_DATA_URI } from "./oauthLogo.js";
import { OAUTH_STRINGS, type OAuthLocale } from "./oauthStrings.js";

export const OAUTH_PAGE_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "form-action 'self' https://chatgpt.com",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ");

/** HTML-escape text or an attribute value. */
export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#0f172a;color:#e2e8f0;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;padding:16px}
main{width:100%;max-width:400px;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:20px;font-weight:700;font-size:18px;color:#fff}
.brand img{width:36px;height:36px;border-radius:8px}
h1{font-size:19px;margin:0 0 8px;color:#fff;line-height:1.35}
p{margin:0 0 16px;color:#cbd5e1;font-size:14px;line-height:1.5}
label{display:block;font-size:13px;margin:12px 0 6px;color:#cbd5e1}
input[type=text],input[type=password]{width:100%;padding:10px 12px;border-radius:10px;border:1px solid #475569;
background:#0f172a;color:#fff;font-size:15px}
.addr{display:flex;align-items:stretch;direction:ltr}
.addr input{border-radius:10px 0 0 10px}
.addr span{padding:10px 12px;border:1px solid #475569;border-left:0;border-radius:0 10px 10px 0;background:#334155;
color:#cbd5e1;font-size:15px;white-space:nowrap}
button{width:100%;margin-top:18px;padding:11px;border:0;border-radius:10px;font-size:15px;font-weight:600;cursor:pointer}
.primary{background:#f97316;color:#fff}
.secondary{background:#334155;color:#e2e8f0;margin-top:10px}
.error{background:#7f1d1d;border:1px solid #b91c1c;color:#fee2e2;border-radius:10px;padding:10px 12px;font-size:14px;margin-bottom:12px}
.lang{display:block;text-align:center;margin-top:18px;color:#fdba74;font-size:14px;text-decoration:none}
.muted{font-size:13px;color:#94a3b8}
`;

function layout(locale: OAuthLocale, body: string): string {
  const t = OAUTH_STRINGS[locale];
  return `<!DOCTYPE html>
<html lang="${locale}" dir="${t.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(t.pageTitle)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<div class="brand"><img src="${OAUTH_LOGO_DATA_URI}" alt="">LiraTek</div>
${body}
</main>
</body>
</html>`;
}

export interface SignInPageInput {
  locale: OAuthLocale;
  csrf: string;
  /** A refusal message from `oauthStrings.ts`, or none. */
  error?: string;
  /** Kept in the form after a refusal (never the password). */
  shop?: string;
  username?: string;
  /** The same authorize request in the other language. */
  switchHref: string;
}

export function renderSignInPage(p: SignInPageInput): string {
  const t = OAUTH_STRINGS[p.locale];
  return layout(
    p.locale,
    `<h1>${esc(t.signinHeading)}</h1>
<p>${esc(t.signinIntro)}</p>
${p.error ? `<div class="error" role="alert">${esc(p.error)}</div>` : ""}
<form method="post" action="/oauth/authorize/sign-in">
<input type="hidden" name="csrf" value="${esc(p.csrf)}">
<label for="shop">${esc(t.shopAddressLabel)}</label>
<div class="addr"><input id="shop" name="shop" type="text" required autocomplete="organization" autocapitalize="none" spellcheck="false" value="${esc(p.shop ?? "")}"><span>${esc(CHATGPT_SHOP_ADDRESS_SUFFIX)}</span></div>
<label for="username">${esc(t.usernameLabel)}</label>
<input id="username" name="username" type="text" required autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(p.username ?? "")}">
<label for="password">${esc(t.passwordLabel)}</label>
<input id="password" name="password" type="password" required autocomplete="current-password">
<button class="primary" type="submit">${esc(t.signInButton)}</button>
</form>
<a class="lang" href="${esc(p.switchHref)}">${esc(t.otherLanguage)}</a>`,
  );
}

export interface ConsentPageInput {
  locale: OAuthLocale;
  csrf: string;
  shopName: string;
  username: string;
}

export function renderConsentPage(p: ConsentPageInput): string {
  const t = OAUTH_STRINGS[p.locale];
  return layout(
    p.locale,
    `<h1>${esc(t.consentHeading).replace("{shop}", `<bdi>${esc(p.shopName)}</bdi>`)}</h1>
<p>${esc(t.consentBody)}</p>
<p class="muted">${esc(t.signedInAs).replace("{user}", `<bdi>${esc(p.username)}</bdi>`)}</p>
<form method="post" action="/oauth/authorize/consent">
<input type="hidden" name="csrf" value="${esc(p.csrf)}">
<button class="primary" type="submit" name="decision" value="allow">${esc(t.allow)}</button>
<button class="secondary" type="submit" name="decision" value="cancel">${esc(t.cancel)}</button>
</form>`,
  );
}

/** For a request that cannot be trusted with a redirect, or an expired page. */
export function renderErrorPage(locale: OAuthLocale, message?: string): string {
  const t = OAUTH_STRINGS[locale];
  return layout(
    locale,
    `<h1>${esc(t.errorHeading)}</h1>
${message ? `<div class="error" role="alert">${esc(message)}</div>` : ""}
<p>${esc(t.errorBody)}</p>`,
  );
}

/** The sign-in page's answer when the shared login limiter refuses (429). */
export function renderTooManyAttemptsPage(locale: OAuthLocale): string {
  const t = OAUTH_STRINGS[locale];
  return layout(locale, `<h1>${esc(t.tooManyAttempts)}</h1>`);
}
