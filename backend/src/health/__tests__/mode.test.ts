/**
 * LIRA-412 T027 — whether this server runs health checks (timer and
 * "Check now"). Written after `mode.ts` — not proven failing-first.
 */
import { platformHealthChecksEnabled } from "../mode";

describe("platformHealthChecksEnabled", () => {
  it("defaults to the database mode: on in per-tenant (production), off in shared (dev, e2e)", () => {
    expect(platformHealthChecksEnabled({}, true)).toBe(true);
    expect(platformHealthChecksEnabled({}, false)).toBe(false);
  });

  it("PLATFORM_HEALTH_CHECKS=off always wins; =on forces it on", () => {
    expect(platformHealthChecksEnabled({ PLATFORM_HEALTH_CHECKS: "off" }, true)).toBe(false);
    expect(platformHealthChecksEnabled({ PLATFORM_HEALTH_CHECKS: " OFF " }, true)).toBe(false);
    expect(platformHealthChecksEnabled({ PLATFORM_HEALTH_CHECKS: "on" }, false)).toBe(true);
    expect(platformHealthChecksEnabled({ PLATFORM_HEALTH_CHECKS: "maybe" }, false)).toBe(false);
  });
});
