/**
 * LIRA-415 — ChatGPT connection tokens, codes and PKCE (research R2/R3).
 *
 * - Access token: `ltc_<64 hex>` (32 random bytes), lives 1 hour.
 * - Refresh token: `ltr_<64 hex>`, rotated on every use.
 * - Authorization code: 43 url-safe chars (32 random bytes, base64url).
 * - Client id: `ltcc_<32 hex>`.
 *
 * All are OPAQUE random strings, never JWTs: `authenticateJWT` can never
 * accept one (it fails signature verification), and `/mcp` accepts only the
 * `ltc_` prefix. The server stores only sha256 hex of a token or code.
 *
 * SERVER-ONLY (Node `crypto`): exported from `index.ts`, never reachable
 * from `browser.ts` (rule 29, `browserEntryIsNodeFree.guard.test.ts`).
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { hashToken } from "../utils/crypto.js";

/** sha256 hex — the only form of a token or code ever stored. The shared
 *  helper (also used for reset/verify links), re-exported, never copied. */
export { hashToken };

export const CHATGPT_ACCESS_TOKEN_PREFIX = "ltc_";
export const CHATGPT_REFRESH_TOKEN_PREFIX = "ltr_";
export const CHATGPT_CLIENT_ID_PREFIX = "ltcc_";

const ACCESS_RE = /^ltc_[0-9a-f]{64}$/;
const REFRESH_RE = /^ltr_[0-9a-f]{64}$/;
/** RFC 7636 §4.1: 43–128 chars of [A-Z a-z 0-9 - . _ ~]. */
const PKCE_VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
/** An S256 challenge is base64url(sha256) — exactly 43 chars, no padding. */
const PKCE_S256_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export function newAccessToken(): string {
  return CHATGPT_ACCESS_TOKEN_PREFIX + randomBytes(32).toString("hex");
}

export function newRefreshToken(): string {
  return CHATGPT_REFRESH_TOKEN_PREFIX + randomBytes(32).toString("hex");
}

export function newAuthCode(): string {
  return randomBytes(32).toString("base64url");
}

export function newClientId(): string {
  return CHATGPT_CLIENT_ID_PREFIX + randomBytes(16).toString("hex");
}

/** The format check for an access token — no database read for a bad one. */
export function isAccessTokenFormat(token: unknown): token is string {
  return typeof token === "string" && ACCESS_RE.test(token);
}

/** An S256 PKCE challenge's shape (base64url sha256, 43 chars). */
export function isS256Challenge(challenge: unknown): challenge is string {
  return typeof challenge === "string" && PKCE_S256_CHALLENGE_RE.test(challenge);
}

export function isRefreshTokenFormat(token: unknown): token is string {
  return typeof token === "string" && REFRESH_RE.test(token);
}

/**
 * PKCE S256 only (RFC 7636 §4.6): base64url(sha256(verifier)) must equal
 * the challenge, compared in constant time. `plain` is never accepted: a
 * verifier sent as its own challenge does not match its hash.
 */
export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (typeof verifier !== "string" || typeof challenge !== "string") {
    return false;
  }
  if (!PKCE_VERIFIER_RE.test(verifier)) return false;
  if (!PKCE_S256_CHALLENGE_RE.test(challenge)) return false;
  const computed = Buffer.from(
    createHash("sha256").update(verifier).digest("base64url"),
  );
  const given = Buffer.from(challenge);
  return computed.length === given.length && timingSafeEqual(computed, given);
}

/**
 * The opaque per-connection id `get_shop_profile` returns (T030): an HMAC
 * of the connection id under a key derived from the server secret, so it
 * is stable for one connection, differs between connections, and reveals
 * no internal id.
 */
export function chatgptProfileId(connectionId: number, secret: string): string {
  const key = createHmac("sha256", secret).update("liratek:chatgpt-profile-id:v1").digest();
  return "ltp_" + createHmac("sha256", key).update(String(connectionId)).digest("hex").slice(0, 32);
}
