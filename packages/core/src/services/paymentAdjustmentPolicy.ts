/**
 * LIRA-413 (FR-004, research R3) — the owner's "Allow discount" / "Allow
 * extra" switches, enforced on the server so an old or stale screen cannot
 * bypass them. ONE helper every writer that accepts a discount (incl. a
 * Waive / Forgive) or an extra calls before writing anything.
 *
 * Storage (R1): `system_settings` keys `allow_payment_discount` /
 * `allow_payment_extra`, `"enabled"` | `"disabled"`; a missing key = enabled
 * (`SettingsService.getFeatureFlag`). No migration, no seed row.
 *
 * Server-only (rule 29): it imports the settings service and the replay
 * guard (`node:async_hooks`). Never re-export it from `browser.ts`.
 */
import { isOfflineReplay, isPcOfflineMode } from "../db/replayGuard.js";
import { getSettingsService } from "./SettingsService.js";

export const ALLOW_PAYMENT_DISCOUNT_KEY = "allow_payment_discount";
export const ALLOW_PAYMENT_EXTRA_KEY = "allow_payment_extra";

/** The two refusal sentences (rule 14: defined once). */
export const DISCOUNTS_OFF_MESSAGE = "Discounts are turned off in Settings.";
export const EXTRAS_OFF_MESSAGE = "Extras are turned off in Settings.";

export interface PaymentAdjustmentClaim {
  hasDiscount: boolean;
  hasExtra: boolean;
}

/** True when any of the given amounts is a positive number. The ONE
 *  "carries a discount / extra" predicate the writers use (rule 14). */
export function anyPositiveAmount(
  ...amounts: Array<number | null | undefined>
): boolean {
  return amounts.some((a) => typeof a === "number" && a > 0);
}

/**
 * The refusal sentence when the payment carries a side the owner turned off,
 * otherwise null. An offline replay or an offline PC is never refused: the
 * event was recorded under the switch value the till knew at the time
 * (spec edge case "Offline mode", same rule as `allow_out_of_stock_sales`).
 */
export function paymentAdjustmentRefusal(
  claim: PaymentAdjustmentClaim,
): string | null {
  if (!claim.hasDiscount && !claim.hasExtra) return null;
  if (isOfflineReplay() || isPcOfflineMode()) return null;
  const settings = getSettingsService();
  if (
    claim.hasDiscount &&
    settings.getFeatureFlag(ALLOW_PAYMENT_DISCOUNT_KEY) === "disabled"
  ) {
    return DISCOUNTS_OFF_MESSAGE;
  }
  if (
    claim.hasExtra &&
    settings.getFeatureFlag(ALLOW_PAYMENT_EXTRA_KEY) === "disabled"
  ) {
    return EXTRAS_OFF_MESSAGE;
  }
  return null;
}
