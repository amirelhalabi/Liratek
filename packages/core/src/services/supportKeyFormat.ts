/**
 * LIRA-411 — the read-only support key's format and secret handling.
 *
 * Key: `lts_<tenantId>_<keyId 12 hex>_<secret 64 hex>`. The prefix differs
 * from the paired-PC device key (`ltd_`, OfflineDeviceService) so neither
 * verifier ever accepts the other's key (research R7). The server stores
 * only sha256(secret) and compares in constant time.
 *
 * SERVER-ONLY (Node `crypto`): exported from `index.ts`, never reachable
 * from `browser.ts` (rule 29, `browserEntryIsNodeFree.guard.test.ts`).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const SUPPORT_KEY_RE = /^lts_([1-9]\d{0,8})_([0-9a-f]{12})_([0-9a-f]{64})$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface ParsedSupportKey {
  tenantId: number;
  keyId: string;
  secret: string;
}

/** The format check — no database read for a malformed key. */
export function parseSupportKey(key: unknown): ParsedSupportKey | null {
  if (typeof key !== "string") return null;
  const m = SUPPORT_KEY_RE.exec(key);
  if (!m) return null;
  return { tenantId: Number(m[1]), keyId: m[2], secret: m[3] };
}

/** sha256 hex of the secret — the only form ever stored. */
export function hashSupportSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** Constant-time compare of a presented secret against the stored hash. */
export function supportSecretMatches(
  secret: string,
  storedHash: string,
): boolean {
  if (!SHA256_HEX_RE.test(storedHash)) return false;
  const a = Buffer.from(hashSupportSecret(secret), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface GeneratedSupportKey {
  /** The full key — shown ONCE, never stored. */
  key: string;
  keyId: string;
  keyHash: string;
}

export function generateSupportKey(tenantId: number): GeneratedSupportKey {
  const keyId = randomBytes(6).toString("hex");
  const secret = randomBytes(32).toString("hex");
  return {
    key: `lts_${tenantId}_${keyId}_${secret}`,
    keyId,
    keyHash: hashSupportSecret(secret),
  };
}
