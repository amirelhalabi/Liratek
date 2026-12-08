/**
 * LIRA-415 — the words on the server-rendered ChatGPT sign-in and consent
 * pages, in English and Arabic (contracts/oauth.md "Sign-in page copy").
 *
 * Deviation from tasks.md T028, which asked for
 * `packages/ui/src/i18n/locales/{en,ar}/oauth.json`: the API cannot read
 * that folder. `backend/Dockerfile` copies only `packages/core` and
 * `backend` into the runtime image, and backend's `tsconfig.json` has
 * `rootDir: ./src`, so a JSON import from `packages/ui` neither compiles nor
 * ships. The frontend never shows these pages, so they live with the only
 * code that renders them. `{shop}` / `{user}` are filled AFTER HTML-escaping.
 */

export type OAuthLocale = "en" | "ar";

export interface OAuthStrings {
  dir: "ltr" | "rtl";
  pageTitle: string;
  signinHeading: string;
  signinIntro: string;
  shopAddressLabel: string;
  usernameLabel: string;
  passwordLabel: string;
  signInButton: string;
  /** Contains `{shop}`. */
  consentHeading: string;
  consentBody: string;
  /** Contains `{user}`. */
  signedInAs: string;
  allow: string;
  cancel: string;
  signinBadCredentials: string;
  signinNotAdmin: string;
  signinNotWebShop: string;
  signinExpired: string;
  errorHeading: string;
  errorBody: string;
  /** The sign-in page's 429 (the shared login limiter). */
  tooManyAttempts: string;
  /** The link to the OTHER language, written in that language. */
  otherLanguage: string;
}

export const OAUTH_STRINGS: Readonly<Record<OAuthLocale, OAuthStrings>> = Object.freeze({
  en: {
    dir: "ltr",
    pageTitle: "Connect LiraTek to ChatGPT",
    signinHeading: "Sign in to your LiraTek shop",
    signinIntro: "Use the same shop address, username and password you use for the LiraTek web app.",
    shopAddressLabel: "Shop address",
    usernameLabel: "Username",
    passwordLabel: "Password",
    signInButton: "Sign in",
    consentHeading: "ChatGPT wants to use your LiraTek shop {shop}",
    consentBody:
      "It can read sales, debts, balances and low stock. It can't sell, pay or change anything. You can disconnect it in Settings at any time.",
    signedInAs: "Signed in as {user}",
    allow: "Allow",
    cancel: "Cancel",
    signinBadCredentials: "The shop address, username or password is not right.",
    signinNotAdmin: "Only a shop admin can connect LiraTek to ChatGPT.",
    signinNotWebShop: "This shop does not use the LiraTek web app yet.",
    signinExpired: "This sign-in page has expired. Go back to ChatGPT and connect again.",
    errorHeading: "This connection link is not valid",
    errorBody: "Go back to ChatGPT and try connecting LiraTek again.",
    tooManyAttempts: "Too many attempts, try again in a few minutes.",
    otherLanguage: "العربية",
  },
  ar: {
    dir: "rtl",
    pageTitle: "ربط LiraTek بـ ChatGPT",
    signinHeading: "سجّل الدخول إلى متجرك على LiraTek",
    signinIntro: "استخدم عنوان المتجر واسم المستخدم وكلمة المرور نفسها التي تستخدمها في تطبيق LiraTek على الويب.",
    shopAddressLabel: "عنوان المتجر",
    usernameLabel: "اسم المستخدم",
    passwordLabel: "كلمة المرور",
    signInButton: "تسجيل الدخول",
    consentHeading: "يريد ChatGPT استخدام متجرك على LiraTek: {shop}",
    consentBody:
      "يمكنه قراءة المبيعات والديون والأرصدة والمخزون المنخفض. لا يمكنه البيع أو الدفع أو تغيير أي شيء. يمكنك فصله من الإعدادات في أي وقت.",
    signedInAs: "تم تسجيل الدخول باسم {user}",
    allow: "سماح",
    cancel: "إلغاء",
    signinBadCredentials: "عنوان المتجر أو اسم المستخدم أو كلمة المرور غير صحيح.",
    signinNotAdmin: "فقط مدير المتجر يمكنه ربط LiraTek بـ ChatGPT.",
    signinNotWebShop: "هذا المتجر لا يستخدم تطبيق LiraTek على الويب بعد.",
    signinExpired: "انتهت صلاحية صفحة تسجيل الدخول. ارجع إلى ChatGPT وحاول الربط مجددًا.",
    errorHeading: "رابط الربط هذا غير صالح",
    errorBody: "ارجع إلى ChatGPT وحاول ربط LiraTek مجددًا.",
    tooManyAttempts: "محاولات كثيرة، حاول مجددًا بعد بضع دقائق.",
    otherLanguage: "English",
  },
});

/**
 * The page language: `ui_locales` (space-separated, first supported wins),
 * else `Accept-Language`, else English.
 */
export function pickOAuthLocale(uiLocales: unknown, acceptLanguage: unknown): OAuthLocale {
  const fromList = (raw: unknown, sep: RegExp): OAuthLocale | null => {
    if (typeof raw !== "string") return null;
    for (const part of raw.split(sep)) {
      const tag = part.trim().split(";")[0]!.toLowerCase();
      if (tag === "ar" || tag.startsWith("ar-")) return "ar";
      if (tag === "en" || tag.startsWith("en-")) return "en";
    }
    return null;
  };
  return fromList(uiLocales, /\s+/) ?? fromList(acceptLanguage, /,/) ?? "en";
}
