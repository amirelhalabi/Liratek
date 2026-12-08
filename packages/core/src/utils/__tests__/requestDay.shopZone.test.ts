/**
 * LIRA-415 T005 (guard, written first, rule 27) — "today" for a ChatGPT
 * call is resolved in an explicit zone, never the host's.
 *
 * At 2026-12-07T22:30:00Z it is already 8 December in Beirut (UTC+2 in
 * winter).
 *
 * Host independence: assigning `process.env.TZ` inside a jest worker does
 * not reach the real process (jest sandboxes `process.env`), and this Mac
 * runs in a Beirut-equivalent zone anyway, so a host-zone helper would get
 * the right answer by luck. Instead every HOST-ZONE read is made to throw:
 * the local Date getters, `getTimezoneOffset`, `toLocale*`, and an
 * `Intl.DateTimeFormat` built without an explicit `timeZone`.
 */
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_SHOP_TIME_ZONE,
  dayInZone,
  isValidTimeZone,
} from "../requestDay.js";

const HOST_ZONE_GETTERS = [
  "getDate",
  "getDay",
  "getMonth",
  "getFullYear",
  "getHours",
  "getMinutes",
  "getTimezoneOffset",
  "toLocaleString",
  "toLocaleDateString",
  "toLocaleTimeString",
] as const;

const RealDateTimeFormat = Intl.DateTimeFormat;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-07T22:30:00Z"));
  for (const m of HOST_ZONE_GETTERS) {
    jest.spyOn(Date.prototype, m).mockImplementation(() => {
      throw new Error(`host-zone read: Date.prototype.${m}`);
    });
  }
  const guarded = function (
    locales?: string | string[],
    options?: Intl.DateTimeFormatOptions,
  ): Intl.DateTimeFormat {
    if (!options?.timeZone) {
      throw new Error("host-zone read: Intl.DateTimeFormat without timeZone");
    }
    return new RealDateTimeFormat(locales, options);
  } as unknown as typeof Intl.DateTimeFormat;
  Object.defineProperty(Intl, "DateTimeFormat", {
    value: guarded,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  Object.defineProperty(Intl, "DateTimeFormat", {
    value: RealDateTimeFormat,
    configurable: true,
    writable: true,
  });
});

describe("dayInZone", () => {
  it("DEFAULT_SHOP_TIME_ZONE is Asia/Beirut", () => {
    expect(DEFAULT_SHOP_TIME_ZONE).toBe("Asia/Beirut");
  });

  it("at 22:30 UTC on 7 Dec, Beirut is already 8 Dec at +120", () => {
    // Sanity: the guard is live — a host-zone read throws.
    expect(() => new Date().getDate()).toThrow("host-zone read");
    expect(dayInZone("Asia/Beirut")).toEqual({
      day: "2026-12-08",
      tzOffsetMinutes: 120,
    });
  });

  it("uses an explicit `now` when given", () => {
    expect(
      dayInZone("Asia/Beirut", new Date("2026-07-01T21:30:00Z")),
    ).toEqual({ day: "2026-07-02", tzOffsetMinutes: 180 });
    expect(
      dayInZone("America/New_York", new Date("2026-12-08T03:00:00Z")),
    ).toEqual({ day: "2026-12-07", tzOffsetMinutes: -300 });
  });

  it("an invalid IANA name falls back to DEFAULT_SHOP_TIME_ZONE", () => {
    expect(dayInZone("Not/AZone")).toEqual(dayInZone(DEFAULT_SHOP_TIME_ZONE));
    expect(dayInZone("")).toEqual(dayInZone(DEFAULT_SHOP_TIME_ZONE));
  });

  it("isValidTimeZone accepts IANA names only", () => {
    expect(isValidTimeZone("Asia/Beirut")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });

  it("requestDay.ts never reads process.env.TZ", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "requestDay.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/process\.env\.TZ|process\.env\[["']TZ["']\]/);
  });
});
