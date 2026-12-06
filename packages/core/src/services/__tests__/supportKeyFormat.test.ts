/**
 * LIRA-411 T006 — support key format: `lts_<tenantId>_<keyId12hex>_<secret64hex>`.
 *
 * Guards: a well-formed key parses; a device key (`ltd_`) and every
 * malformed / wrong-length shape is refused before any database read; the
 * stored hash is sha256 of the secret and is checked in constant time;
 * a generated key round-trips through the parser and its hash.
 */
import { createHash } from "node:crypto";
import {
  generateSupportKey,
  parseSupportKey,
  supportSecretMatches,
  hashSupportSecret,
} from "../supportKeyFormat.js";

const KEY_ID = "0123456789ab";
const SECRET = "f".repeat(64);
const GOOD = `lts_5_${KEY_ID}_${SECRET}`;

describe("parseSupportKey", () => {
  it("parses a well-formed support key", () => {
    expect(parseSupportKey(GOOD)).toEqual({
      tenantId: 5,
      keyId: KEY_ID,
      secret: SECRET,
    });
  });

  it.each([
    ["a device key (ltd_)", `ltd_5_${KEY_ID}_${SECRET}`],
    ["no prefix", `5_${KEY_ID}_${SECRET}`],
    ["short key id", `lts_5_0123456789a_${SECRET}`],
    ["long key id", `lts_5_0123456789abc_${SECRET}`],
    ["short secret", `lts_5_${KEY_ID}_${"f".repeat(63)}`],
    ["long secret", `lts_5_${KEY_ID}_${"f".repeat(65)}`],
    ["upper-case hex", `lts_5_${KEY_ID.toUpperCase()}_${SECRET}`],
    ["non-numeric tenant", `lts_x_${KEY_ID}_${SECRET}`],
    ["tenant 0", `lts_0_${KEY_ID}_${SECRET}`],
    ["trailing junk", `${GOOD} `],
    ["empty", ""],
  ])("refuses %s", (_label, key) => {
    expect(parseSupportKey(key)).toBeNull();
  });

  it.each([undefined, null, 5, {}, ["lts_"]])("refuses non-string %p", (v) => {
    expect(parseSupportKey(v)).toBeNull();
  });
});

describe("hash + constant-time compare", () => {
  it("hashes the secret with sha256 hex", () => {
    expect(hashSupportSecret(SECRET)).toBe(
      createHash("sha256").update(SECRET).digest("hex"),
    );
  });

  it("matches the right secret and refuses a wrong one", () => {
    const stored = hashSupportSecret(SECRET);
    expect(supportSecretMatches(SECRET, stored)).toBe(true);
    expect(supportSecretMatches("e".repeat(64), stored)).toBe(false);
  });

  it("refuses a malformed stored hash without throwing", () => {
    expect(supportSecretMatches(SECRET, "")).toBe(false);
    expect(supportSecretMatches(SECRET, "abc")).toBe(false);
  });
});

describe("generateSupportKey", () => {
  it("produces a key that parses back to its own tenant, key id and hash", () => {
    const g = generateSupportKey(42);
    const parsed = parseSupportKey(g.key);
    expect(parsed).not.toBeNull();
    expect(parsed!.tenantId).toBe(42);
    expect(parsed!.keyId).toBe(g.keyId);
    expect(g.keyHash).toBe(hashSupportSecret(parsed!.secret));
    // The secret never appears in what gets stored.
    expect(g.keyHash).not.toContain(parsed!.secret);
  });

  it("never repeats a key id or secret", () => {
    const a = generateSupportKey(1);
    const b = generateSupportKey(1);
    expect(a.keyId).not.toBe(b.keyId);
    expect(a.key).not.toBe(b.key);
  });
});
