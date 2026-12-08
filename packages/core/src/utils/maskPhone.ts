/**
 * LIRA-415 T036 — the one way a client's phone number leaves LiraTek for
 * ChatGPT: its last 3 digits only, enough to tell two "Ali Hassan"s apart.
 *
 * Pure leaf (rule 29): no imports, so `browser.ts` may reach it.
 */

/**
 * The last 3 digits of a phone number, or `null` when it has fewer than 4
 * digits (3 digits of a 3-digit number would be the whole number).
 */
export function maskPhoneLast3(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-3) : null;
}
