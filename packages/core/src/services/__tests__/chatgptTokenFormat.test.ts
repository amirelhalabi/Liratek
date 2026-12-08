/**
 * LIRA-415 T004 (guard, written first) — ChatGPT token format and PKCE.
 *
 * - access tokens `ltc_<64 hex>`, refresh tokens `ltr_<64 hex>`, never a
 *   JWT; codes are 43+ url-safe chars; client ids `ltcc_…`;
 * - `hashToken` is sha256 hex and deterministic;
 * - `verifyPkceS256` passes RFC 7636 appendix B and refuses `plain`
 *   (verifier sent as its own challenge).
 */
import { createHash } from "node:crypto";
import {
  hashToken,
  newAccessToken,
  newAuthCode,
  newClientId,
  newRefreshToken,
  verifyPkceS256,
} from "../chatgptTokenFormat.js";

describe("chatgptTokenFormat", () => {
  it("access tokens are ltc_ + 64 hex, unique, and not JWT-shaped", () => {
    const a = newAccessToken();
    const b = newAccessToken();
    expect(a).toMatch(/^ltc_[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(a.split(".").length).toBe(1);
  });

  it("refresh tokens are ltr_ + 64 hex", () => {
    expect(newRefreshToken()).toMatch(/^ltr_[0-9a-f]{64}$/);
  });

  it("codes are at least 43 url-safe characters", () => {
    const code = newAuthCode();
    expect(code).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(newAuthCode()).not.toBe(code);
  });

  it("client ids carry the ltcc_ prefix", () => {
    expect(newClientId()).toMatch(/^ltcc_[0-9a-f]{32}$/);
  });

  it("hashToken is sha256 hex and deterministic", () => {
    const t = "ltc_" + "a".repeat(64);
    expect(hashToken(t)).toBe(createHash("sha256").update(t).digest("hex"));
    expect(hashToken(t)).toBe(hashToken(t));
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("verifyPkceS256 passes the RFC 7636 appendix B vector", () => {
    expect(
      verifyPkceS256(
        "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      ),
    ).toBe(true);
  });

  it("verifyPkceS256 refuses plain (the verifier as its own challenge)", () => {
    const v = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    expect(verifyPkceS256(v, v)).toBe(false);
  });

  it("verifyPkceS256 refuses a wrong verifier and malformed input", () => {
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    expect(verifyPkceS256("x".repeat(43), challenge)).toBe(false);
    expect(verifyPkceS256("short", challenge)).toBe(false);
    expect(verifyPkceS256("", "")).toBe(false);
    expect(verifyPkceS256("a".repeat(129), challenge)).toBe(false);
  });
});
