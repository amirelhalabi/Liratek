/**
 * LIRA-412 T003 (FR-004, research R3) — the owner's "Allow discount" /
 * "Allow extra" switches, enforced on the server. `"disabled"` turns a side
 * off; a missing key (every existing shop) or any other value = allowed.
 * An offline event recorded while the switch was on must still replay, so
 * replay and an offline PC are never refused.
 */
import {
  paymentAdjustmentRefusal,
  DISCOUNTS_OFF_MESSAGE,
  EXTRAS_OFF_MESSAGE,
} from "../paymentAdjustmentPolicy.js";
import { runReplayWindow, setPcOfflineMode } from "../../db/replayGuard.js";

const flags: Record<string, string | undefined> = {};

jest.mock("../SettingsService.js", () => ({
  getSettingsService: () => ({
    getFeatureFlag: (key: string) =>
      flags[key] === "disabled" ? "disabled" : "enabled",
  }),
}));

afterEach(() => {
  delete flags.allow_payment_discount;
  delete flags.allow_payment_extra;
  setPcOfflineMode(false);
});

describe("LIRA-412 paymentAdjustmentRefusal", () => {
  it("uses the exact refusal sentences", () => {
    expect(DISCOUNTS_OFF_MESSAGE).toBe("Discounts are turned off in Settings.");
    expect(EXTRAS_OFF_MESSAGE).toBe("Extras are turned off in Settings.");
  });

  it("refuses a discount when allow_payment_discount is disabled", () => {
    flags.allow_payment_discount = "disabled";
    expect(paymentAdjustmentRefusal({ hasDiscount: true, hasExtra: false })).toBe(
      "Discounts are turned off in Settings.",
    );
    // the other side is unaffected
    expect(paymentAdjustmentRefusal({ hasDiscount: false, hasExtra: true })).toBeNull();
  });

  it("refuses an extra when allow_payment_extra is disabled", () => {
    flags.allow_payment_extra = "disabled";
    expect(paymentAdjustmentRefusal({ hasDiscount: false, hasExtra: true })).toBe(
      "Extras are turned off in Settings.",
    );
    expect(paymentAdjustmentRefusal({ hasDiscount: true, hasExtra: false })).toBeNull();
  });

  it("allows both when the keys are missing (every existing shop)", () => {
    expect(paymentAdjustmentRefusal({ hasDiscount: true, hasExtra: true })).toBeNull();
  });

  it("allows both when the keys say enabled", () => {
    flags.allow_payment_discount = "enabled";
    flags.allow_payment_extra = "enabled";
    expect(paymentAdjustmentRefusal({ hasDiscount: true, hasExtra: true })).toBeNull();
  });

  it("never refuses a payment with no discount and no extra", () => {
    flags.allow_payment_discount = "disabled";
    flags.allow_payment_extra = "disabled";
    expect(paymentAdjustmentRefusal({ hasDiscount: false, hasExtra: false })).toBeNull();
  });

  it("never refuses on an offline PC", () => {
    flags.allow_payment_discount = "disabled";
    flags.allow_payment_extra = "disabled";
    setPcOfflineMode(true);
    expect(paymentAdjustmentRefusal({ hasDiscount: true, hasExtra: true })).toBeNull();
  });

  it("never refuses inside an offline replay", async () => {
    flags.allow_payment_discount = "disabled";
    flags.allow_payment_extra = "disabled";
    const inReplay = await runReplayWindow(async () =>
      paymentAdjustmentRefusal({ hasDiscount: true, hasExtra: true }),
    );
    expect(inReplay).toBeNull();
    // and refuses again once the window closed
    expect(paymentAdjustmentRefusal({ hasDiscount: true, hasExtra: false })).toBe(
      "Discounts are turned off in Settings.",
    );
  });
});
