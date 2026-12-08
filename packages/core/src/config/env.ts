/**
 * Environment Configuration
 *
 * Centralized environment variable management with Zod validation and defaults.
 * All environment variable access should go through this module.
 */

import { z } from "zod";
import dotenv from "dotenv";

// Load environment variables from root directory
// Use process.cwd() for better Jest and Node.js compatibility
import path from "path";

const envPath = path.join(process.cwd(), ".env");
dotenv.config({ path: envPath, quiet: true });
dotenv.config({ quiet: true });

// =============================================================================
// Environment Variables Schema (with Zod)
// =============================================================================

const envSchema = z
  .object({
    // Node environment
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),

    // Logging
    LOG_LEVEL: z
      .enum(["trace", "debug", "info", "warn", "error", "fatal"])
      .default("info"),
    LOG_DIR: z.string().optional(),

    // Database
    DATABASE_PATH: z.string().optional(),
    DATABASE_KEY: z.string().optional(),

    // Backend-specific (only needed when running backend)
    PORT: z.coerce.number().int().positive().max(65535).default(3000),
    HOST: z.string().default("0.0.0.0"),
    CORS_ORIGIN: z.string().url().default("http://localhost:5173"),
    JWT_SECRET: z.string().min(32).optional(),
    JWT_EXPIRES_IN: z.string().default("7d"),

    // Super admin bootstrap (web/backend only — desktop never sets these).
    // When BOTH are set and no active super_admin exists, backend startup
    // creates one (role 'super_admin', tenant_id NULL). Absent = no-op.
    SUPER_ADMIN_USERNAME: z.string().optional(),
    SUPER_ADMIN_PASSWORD: z.string().optional(),

    // Subdomain-scoped tenancy. When APP_BASE_DOMAIN is set (e.g.
    // "liratek.app"), the tenant is resolved from the request Host:
    // <slug>.liratek.app is that tenant's realm and the apex is the
    // platform (super_admin) realm. Login then REFUSES credentials that do
    // not belong to the host's tenant.
    //
    // Left UNSET, host-based tenancy is disabled and login behaves exactly
    // as it always has. That default is deliberate: the app is currently
    // served from liratek.vercel.app and a bare IP, neither of which is a
    // tenant subdomain, so enforcing host resolution before a domain exists
    // would lock every user out.
    APP_BASE_DOMAIN: z.string().optional(),

    // ── Automatic tenant subdomains ──────────────────────────────────
    //
    // When a tenant is provisioned, give it <slug>.<APP_BASE_DOMAIN>
    // without anyone touching a dashboard: a CNAME at Cloudflare plus the
    // hostname registered on the Vercel project. BOTH are needed —
    // Vercel routes by Host, so DNS alone yields a 404, and the Vercel
    // domain alone never resolves.
    //
    // Every one is OPTIONAL and the feature is OFF unless the full set is
    // present. A half-configured
    // deployment must not half-create subdomains, and a missing token
    // must never be able to fail a signup.
    CLOUDFLARE_API_TOKEN: z.string().optional(),
    CLOUDFLARE_ZONE_ID: z.string().optional(),
    VERCEL_TOKEN: z.string().optional(),
    VERCEL_PROJECT_ID: z.string().optional(),

    // What a tenant CNAME points at. Vercel's documented generic target
    // works for any project; the per-project alias Vercel shows in its UI
    // (<hash>.vercel-dns-NNN.com) also works and can be set here.
    VERCEL_DNS_TARGET: z.string().default("cname.vercel-dns.com"),

    // Vercel team/scope id. Required only when the project belongs to a
    // team rather than a personal account -- the API needs it as a query
    // parameter and silently 404s the project without it.
    VERCEL_TEAM_ID: z.string().optional(),

    // Resolve the tenant from an X-Tenant-Slug header instead of the Host.
    // DEVELOPMENT AND TESTS ONLY: a client can send any header it likes, so
    // with this enabled tenant scoping is advisory, not enforced. It exists
    // to exercise the feature before DNS does. Never enable in production.
    TENANT_HOST_HEADER_OVERRIDE: z.coerce.boolean().optional(),

    // ── Email (LIRA-267) ─────────────────────────────────────────────
    //
    // Every one is OPTIONAL. EMAIL_TRANSPORT defaults to "disabled", in
    // which case no email is ever sent and the invite-by-email features
    // report themselves unavailable. A misconfigured smtp/resend only
    // WARNS in validateProductionEnv — mail must never stop the API booting.
    EMAIL_TRANSPORT: z
      .enum(["disabled", "file", "smtp", "resend"])
      .default("disabled"),
    EMAIL_FROM: z.string().default("LiraTek <mail@liratek.shop>"),
    EMAIL_REPLY_TO: z.string().optional(),
    // Used by the "file" transport (dev, preview, web e2e).
    EMAIL_FILE_DIR: z.string().optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().max(65535).optional(),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
    // Base URL the emailed invite link points at. Unset = the caller falls
    // back to https://www.<APP_BASE_DOMAIN>.
    SIGNUP_INVITE_BASE_URL: z.string().optional(),
    // Cloudflare Turnstile for the public "email me a sign-up link" form.
    TURNSTILE_SITE_KEY: z.string().optional(),
    TURNSTILE_SECRET_KEY: z.string().optional(),
    // Platform-wide cap on self-serve sign-up link requests per 24 hours.
    // 20 for launch (owner decision 2026-10-07, LIRA-278).
    SIGNUP_SELF_SERVE_DAILY_CAP: z.coerce
      .number()
      .int()
      .positive()
      .default(20),

    // ── Self-serve sign-up, accounts and Google (v196 foundation) ─────
    // SELF_SERVE_SIGNUP_AND_GOOGLE_PLAN.md.
    //
    // The switch for the public "email me a sign-up link" form (LIRA-278).
    // A real boolean parsed in parseEnv ("true"/"1", case-insensitive) — NOT
    // z.coerce.boolean, which reads the string "false" as true. Email must
    // also be working; Turnstile becomes an optional extra layer.
    SIGNUP_SELF_SERVE_ENABLED: z.boolean().default(false),
    // The ONE request header that carries the visitor's real IP behind the
    // proxy chain (browser -> Vercel -> Fly), e.g. "fly-client-ip" or
    // "x-real-ip". Lowercased. Unset = use Express's req.ip as today.
    CLIENT_IP_HEADER: z.string().optional(),
    // Google sign-in (LIRA-280). The feature is dormant unless
    // GOOGLE_CLIENT_ID is set; the secret is needed for the code exchange.
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    // How long a "reset your password" link works (LIRA-275/276).
    PASSWORD_RESET_TTL_MINUTES: z.coerce
      .number()
      .int()
      .positive()
      .default(60),
    // How long an "invite a user to this shop" link works (LIRA-281).
    USER_INVITE_TTL_HOURS: z.coerce.number().int().positive().default(72),

    // ── Offline desktop fallback (LIRA-306) ──────────────────────────
    // Server-side processing of events uploaded by paired PCs.
    // Gathering pause after an upload before a merge round starts, so PCs
    // that reconnect together interleave (O-new-14). 0 in web e2e.
    OFFLINE_MERGE_GATHER_MS: z.coerce.number().int().min(0).default(30000),
    // How long a built shop copy is reused for every PC of the shop.
    OFFLINE_SNAPSHOT_TTL_MS: z.coerce.number().int().min(0).default(300000),
    // A PC clock error above this is corrected (O-new-15).
    OFFLINE_SKEW_CORRECT_MS: z.coerce.number().int().min(0).default(120000),
    // Technical retries of one event before it is refused to review.
    OFFLINE_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),

    // ── LiraTek in ChatGPT (LIRA-415) ─────────────────────────────────
    // All optional. The feature is OFF unless CHATGPT_APP_ENABLED is
    // "true"/"1": then /mcp, /oauth/* and the ChatGPT /.well-known routes
    // answer; otherwise they 404. Parsed like SIGNUP_SELF_SERVE_ENABLED
    // (a typo can never switch it on).
    // Plain strings, not .url(): a typo here must never stop the API from
    // booting. getChatGptAppConfig() checks each and falls back to the
    // default when it is not an http(s) URL.
    MCP_PUBLIC_URL: z.string().default("https://api.liratek.shop/mcp"),
    OAUTH_ISSUER: z.string().default("https://api.liratek.shop"),
    // The domain-verification token OpenAI gives at submission; served at
    // /.well-known/openai-apps-challenge. Unset = that route 404s.
    OPENAI_APPS_CHALLENGE: z.string().optional(),
    CHATGPT_APP_ENABLED: z.boolean().default(false),

    // Electron-specific (only needed when running electron app)
    ELECTRON_RENDERER_URL: z.string().url().optional(),

    // Voice Transcription (Qwen-ASR)
    DASHSCOPE_API_KEY: z.string().optional(),
    QWEN_ASR_MODEL: z.string().default("qwen3-asr-flash-realtime"),
    QWEN_ASR_REGION: z.string().default("singapore"),
    QWEN_ASR_LANGUAGE: z.string().default("en"),
  })
  .transform((data) => {
    // Auto-adjust log level based on environment if not explicitly set
    const hasLogLevel =
      typeof process !== "undefined" &&
      typeof process.env !== "undefined" &&
      !!process.env.LOG_LEVEL;
    if (!hasLogLevel) {
      if (data.NODE_ENV === "development") {
        data.LOG_LEVEL = "debug";
      } else if (data.NODE_ENV === "test") {
        data.LOG_LEVEL = "warn";
      }
    }
    return data;
  });

export type EnvConfig = z.infer<typeof envSchema>;

// =============================================================================
// Parse and Validate Environment
// =============================================================================

/**
 * Trims a raw env value and maps "" (or whitespace only) to undefined, so an
 * empty `SMTP_PORT=` line falls back to the default instead of coercing to 0
 * and failing validation — which would stop the whole process booting.
 */
function emptyToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * An on/off switch: true only for "true" or "1" (any case, trimmed).
 * Everything else — unset, "", "false", "0", a typo — is off, so a mistyped
 * value can never switch a public feature ON.
 */
function parseBooleanFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

/**
 * Parse and validate environment variables.
 * Browser-safe: returns defaults if process is not available (Vite/frontend context).
 */
function parseEnv(): EnvConfig {
  // In browser/Vite context, process is not defined — return safe defaults
  const isBrowser =
    typeof process === "undefined" || typeof process.env === "undefined";
  if (isBrowser) {
    return envSchema.parse({});
  }

  const result = envSchema.safeParse({
    NODE_ENV: process.env.NODE_ENV,
    LOG_LEVEL: process.env.LOG_LEVEL,
    LOG_DIR: process.env.LOG_DIR?.trim(),
    DATABASE_PATH: process.env.DATABASE_PATH?.trim(),
    DATABASE_KEY: process.env.DATABASE_KEY?.trim(),
    PORT: process.env.PORT,
    HOST: process.env.HOST,
    CORS_ORIGIN: process.env.CORS_ORIGIN,
    JWT_SECRET: process.env.JWT_SECRET,
    JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN,
    SUPER_ADMIN_USERNAME: process.env.SUPER_ADMIN_USERNAME?.trim(),
    SUPER_ADMIN_PASSWORD: process.env.SUPER_ADMIN_PASSWORD,
    APP_BASE_DOMAIN: process.env.APP_BASE_DOMAIN?.trim().toLowerCase(),
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ZONE_ID: process.env.CLOUDFLARE_ZONE_ID,
    VERCEL_TOKEN: process.env.VERCEL_TOKEN,
    VERCEL_PROJECT_ID: process.env.VERCEL_PROJECT_ID,
    VERCEL_DNS_TARGET: process.env.VERCEL_DNS_TARGET,
    VERCEL_TEAM_ID: process.env.VERCEL_TEAM_ID,
    TENANT_HOST_HEADER_OVERRIDE:
      process.env.TENANT_HOST_HEADER_OVERRIDE === "true" ||
      process.env.TENANT_HOST_HEADER_OVERRIDE === "1",
    EMAIL_TRANSPORT: emptyToUndefined(process.env.EMAIL_TRANSPORT),
    EMAIL_FROM: emptyToUndefined(process.env.EMAIL_FROM),
    EMAIL_REPLY_TO: emptyToUndefined(process.env.EMAIL_REPLY_TO),
    EMAIL_FILE_DIR: emptyToUndefined(process.env.EMAIL_FILE_DIR),
    SMTP_HOST: emptyToUndefined(process.env.SMTP_HOST),
    SMTP_PORT: emptyToUndefined(process.env.SMTP_PORT),
    SMTP_USER: emptyToUndefined(process.env.SMTP_USER),
    SMTP_PASS: emptyToUndefined(process.env.SMTP_PASS),
    RESEND_API_KEY: emptyToUndefined(process.env.RESEND_API_KEY),
    SIGNUP_INVITE_BASE_URL: emptyToUndefined(
      process.env.SIGNUP_INVITE_BASE_URL,
    ),
    TURNSTILE_SITE_KEY: emptyToUndefined(process.env.TURNSTILE_SITE_KEY),
    TURNSTILE_SECRET_KEY: emptyToUndefined(process.env.TURNSTILE_SECRET_KEY),
    SIGNUP_SELF_SERVE_DAILY_CAP: emptyToUndefined(
      process.env.SIGNUP_SELF_SERVE_DAILY_CAP,
    ),
    SIGNUP_SELF_SERVE_ENABLED: parseBooleanFlag(
      process.env.SIGNUP_SELF_SERVE_ENABLED,
    ),
    CLIENT_IP_HEADER: emptyToUndefined(
      process.env.CLIENT_IP_HEADER,
    )?.toLowerCase(),
    GOOGLE_CLIENT_ID: emptyToUndefined(process.env.GOOGLE_CLIENT_ID),
    GOOGLE_CLIENT_SECRET: emptyToUndefined(process.env.GOOGLE_CLIENT_SECRET),
    PASSWORD_RESET_TTL_MINUTES: emptyToUndefined(
      process.env.PASSWORD_RESET_TTL_MINUTES,
    ),
    USER_INVITE_TTL_HOURS: emptyToUndefined(process.env.USER_INVITE_TTL_HOURS),
    OFFLINE_MERGE_GATHER_MS: emptyToUndefined(
      process.env.OFFLINE_MERGE_GATHER_MS,
    ),
    OFFLINE_SNAPSHOT_TTL_MS: emptyToUndefined(
      process.env.OFFLINE_SNAPSHOT_TTL_MS,
    ),
    OFFLINE_SKEW_CORRECT_MS: emptyToUndefined(
      process.env.OFFLINE_SKEW_CORRECT_MS,
    ),
    OFFLINE_MAX_ATTEMPTS: emptyToUndefined(process.env.OFFLINE_MAX_ATTEMPTS),
    MCP_PUBLIC_URL: emptyToUndefined(process.env.MCP_PUBLIC_URL),
    OAUTH_ISSUER: emptyToUndefined(process.env.OAUTH_ISSUER),
    OPENAI_APPS_CHALLENGE: emptyToUndefined(process.env.OPENAI_APPS_CHALLENGE),
    CHATGPT_APP_ENABLED: parseBooleanFlag(process.env.CHATGPT_APP_ENABLED),
    ELECTRON_RENDERER_URL: process.env.ELECTRON_RENDERER_URL,
    DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
    QWEN_ASR_MODEL: process.env.QWEN_ASR_MODEL,
    QWEN_ASR_REGION: process.env.QWEN_ASR_REGION,
    QWEN_ASR_LANGUAGE: process.env.QWEN_ASR_LANGUAGE,
  });

  if (!result.success) {
    // Use stderr directly since logger isn't initialized yet
    process.stderr.write("❌ Environment variable validation failed:\n");
    process.stderr.write(JSON.stringify(result.error.format(), null, 2) + "\n");
    throw new Error("Invalid environment configuration");
  }

  return result.data;
}

// =============================================================================
// Exported Config
// =============================================================================

const env = parseEnv();

export default env;

// =============================================================================
// Convenience Exports
// =============================================================================

export const isDevelopment = env.NODE_ENV === "development";
export const isProduction = env.NODE_ENV === "production";
export const isTest = env.NODE_ENV === "test";

// Re-export for easy access
export const {
  NODE_ENV,
  LOG_LEVEL,
  LOG_DIR,
  DATABASE_PATH,
  DATABASE_KEY,
  PORT,
  HOST,
  CORS_ORIGIN,
  JWT_SECRET,
  JWT_EXPIRES_IN,
  SUPER_ADMIN_USERNAME,
  SUPER_ADMIN_PASSWORD,
  APP_BASE_DOMAIN,
  CLOUDFLARE_API_TOKEN,
  CLOUDFLARE_ZONE_ID,
  VERCEL_TOKEN,
  VERCEL_PROJECT_ID,
  VERCEL_DNS_TARGET,
  VERCEL_TEAM_ID,
  TENANT_HOST_HEADER_OVERRIDE,
  EMAIL_TRANSPORT,
  EMAIL_FROM,
  EMAIL_REPLY_TO,
  EMAIL_FILE_DIR,
  SMTP_HOST,
  SMTP_PORT,
  SMTP_USER,
  SMTP_PASS,
  RESEND_API_KEY,
  SIGNUP_INVITE_BASE_URL,
  TURNSTILE_SITE_KEY,
  TURNSTILE_SECRET_KEY,
  SIGNUP_SELF_SERVE_DAILY_CAP,
  SIGNUP_SELF_SERVE_ENABLED,
  CLIENT_IP_HEADER,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  PASSWORD_RESET_TTL_MINUTES,
  USER_INVITE_TTL_HOURS,
  ELECTRON_RENDERER_URL,
  DASHSCOPE_API_KEY,
  QWEN_ASR_MODEL,
  QWEN_ASR_REGION,
  QWEN_ASR_LANGUAGE,
} = env;

// =============================================================================
// Offline desktop fallback knobs (LIRA-306) — typed getters
// =============================================================================

/**
 * Read one offline knob. The parsed `env` value is the default; a value set
 * in `process.env` AFTER module load (tests, the e2e backend) still wins, so
 * a getter never needs a process restart to see it. A malformed value falls
 * back to the parsed one instead of throwing.
 */
function offlineKnob(
  name:
    | "OFFLINE_MERGE_GATHER_MS"
    | "OFFLINE_SNAPSHOT_TTL_MS"
    | "OFFLINE_SKEW_CORRECT_MS"
    | "OFFLINE_MAX_ATTEMPTS",
  min: number,
): number {
  const raw =
    typeof process !== "undefined" && process.env
      ? emptyToUndefined(process.env[name])
      : undefined;
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= min) return n;
  }
  return env[name];
}

/** Pause after an upload before a merge round (ms). Default 30 000. */
export function getOfflineMergeGatherMs(): number {
  return offlineKnob("OFFLINE_MERGE_GATHER_MS", 0);
}
/** How long one built shop copy is reused (ms). Default 300 000. */
export function getOfflineSnapshotTtlMs(): number {
  return offlineKnob("OFFLINE_SNAPSHOT_TTL_MS", 0);
}
/** PC clock error above which event times are corrected (ms). Default 120 000. */
export function getOfflineSkewCorrectMs(): number {
  return offlineKnob("OFFLINE_SKEW_CORRECT_MS", 0);
}
/** Technical attempts before an event is refused to review. Default 5. */
export function getOfflineMaxAttempts(): number {
  return offlineKnob("OFFLINE_MAX_ATTEMPTS", 1);
}

// =============================================================================
// LiraTek in ChatGPT (LIRA-415) — read at request time
// =============================================================================

export interface ChatGptAppConfig {
  /** CHATGPT_APP_ENABLED — false means /mcp, /oauth/* and the ChatGPT
   *  /.well-known routes answer 404. */
  enabled: boolean;
  /** The MCP resource URL (the `resource` every grant must name). */
  mcpPublicUrl: string;
  /** The authorization server's issuer (no trailing slash). */
  oauthIssuer: string;
  /** OpenAI's domain challenge token, or null when unset. */
  appsChallenge: string | null;
}

const DEFAULT_MCP_PUBLIC_URL = "https://api.liratek.shop/mcp";
const DEFAULT_OAUTH_ISSUER = "https://api.liratek.shop";

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * The ChatGPT app settings. Like the offline knobs, a value set in
 * `process.env` after module load (tests, the e2e backend) still wins, so
 * the on/off switch can be flipped without a restart; a malformed URL falls
 * back to the parsed one instead of throwing.
 */
export function getChatGptAppConfig(): ChatGptAppConfig {
  const live =
    typeof process !== "undefined" && process.env ? process.env : undefined;
  const raw = (name: string): string | undefined =>
    live ? emptyToUndefined(live[name]) : undefined;
  const enabledRaw = live ? live.CHATGPT_APP_ENABLED : undefined;
  const mcp = raw("MCP_PUBLIC_URL");
  const issuer = raw("OAUTH_ISSUER");
  return {
    enabled:
      enabledRaw !== undefined
        ? parseBooleanFlag(enabledRaw)
        : env.CHATGPT_APP_ENABLED,
    mcpPublicUrl:
      mcp && isHttpUrl(mcp)
        ? mcp
        : isHttpUrl(env.MCP_PUBLIC_URL)
          ? env.MCP_PUBLIC_URL
          : DEFAULT_MCP_PUBLIC_URL,
    oauthIssuer: (issuer && isHttpUrl(issuer)
      ? issuer
      : isHttpUrl(env.OAUTH_ISSUER)
        ? env.OAUTH_ISSUER
        : DEFAULT_OAUTH_ISSUER
    ).replace(/\/+$/, ""),
    appsChallenge: raw("OPENAI_APPS_CHALLENGE") ?? env.OPENAI_APPS_CHALLENGE ?? null,
  };
}

/**
 * Validate that required environment variables are set for production
 */
export function validateProductionEnv(): void {
  if (!isProduction) return;

  const requiredVars = {
    JWT_SECRET: env.JWT_SECRET,
    DATABASE_KEY: env.DATABASE_KEY,
  };

  const missing = Object.entries(requiredVars)
    .filter(([_, value]) => !value)
    .map(([key]) => key);

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables for production: ${missing.join(", ")}`,
    );
  }

  // Email misconfiguration only WARNS: a broken mail setup must never stop
  // the API from booting (sign-up by email just reports itself unavailable).
  const emailWarnings: string[] = [];
  if (env.EMAIL_TRANSPORT === "smtp") {
    const missingSmtp = (
      [
        ["SMTP_HOST", env.SMTP_HOST],
        ["SMTP_USER", env.SMTP_USER],
        ["SMTP_PASS", env.SMTP_PASS],
      ] as const
    )
      .filter(([, value]) => !value)
      .map(([key]) => key);
    if (missingSmtp.length > 0) {
      emailWarnings.push(
        `EMAIL_TRANSPORT=smtp but ${missingSmtp.join(", ")} not set`,
      );
    }
  }
  if (env.EMAIL_TRANSPORT === "resend" && !env.RESEND_API_KEY) {
    emailWarnings.push("EMAIL_TRANSPORT=resend but RESEND_API_KEY not set");
  }
  for (const warning of emailWarnings) {
    if (typeof process !== "undefined" && process.stderr) {
      process.stderr.write(`⚠️  WARNING: ${warning}\n`);
    }
  }

  // Warn if using default values in production
  if (env.CORS_ORIGIN === "http://localhost:5173") {
    if (typeof process !== "undefined" && process.stderr) {
      process.stderr.write(
        "⚠️  WARNING: Using default CORS_ORIGIN in production\n",
      );
    } else {
      console.warn("⚠️  WARNING: Using default CORS_ORIGIN in production");
    }
  }
}
