/**
 * REQUEST-path calendar day. **Server-only — never import this from a module
 * reachable by the browser bundle.**
 *
 * This lives apart from `utils/localDate.ts` for one hard reason: it reaches
 * into `db/tenantContext.ts`, which imports `node:async_hooks`. `localDate.ts`
 * is re-exported through `browser.ts` (transitively, via
 * `utils/carrierLineValidity.ts`), so putting `clientDay()` there drags a Node
 * built-in into Vite's graph and the Vercel build dies at bundle time —
 * `tsc --noEmit` passes happily, because typechecking does not care about
 * bundling. That regression shipped once (`5f323027`); this split is the fix.
 * Same class of problem as the `formatMoney.ts` extraction: a browser-facing
 * module must stay a leaf.
 */

import {
  getContextClientDay,
  getContextClientTzOffsetMinutes,
} from "../db/tenantContext.js";
import {
  dayOfUtcTimestampAtOffset,
  localDay,
  localDayOfUtcTimestamp,
} from "./localDate.js";

/**
 * The CLIENT's own local calendar day (`YYYY-MM-DD`) for a REQUEST-path
 * caller: the value set in the current tenant-context scope (see
 * `runWithTenant()`'s `clientDay` option in `db/tenantContext.ts`) if one is
 * present, else this machine's own `localDay()`.
 *
 * Use this instead of `localDay()` in any repository/service method reached
 * from an HTTP request or IPC call whose answer depends on "what day is it
 * for the shop" — voucher expiry, carrier-line validity, login balance
 * checks, checkpoints, and anything else CLAUDE.md rule 27 calls a
 * dual-transport hazard. On desktop there is never an active
 * `runWithTenant()` scope (the fixed-tenant fallback carries no day), so
 * `clientDay()` reduces to `localDay()` there automatically — no behavior
 * change for desktop, CLI tools, or migrations, which should keep calling
 * `localDay()` directly (they don't run inside a request context anyway).
 *
 * An explicit parameter a caller already threads through (`closing_date`,
 * `client_day`, `day`, …) still wins over this — those are checked BEFORE
 * falling back to `clientDay()`, exactly as they fell back to `localDay()`
 * before this existed. This function only removes the need to add a NEW
 * explicit parameter for every future caller.
 */
export function clientDay(): string {
  return getContextClientDay() ?? localDay();
}

/**
 * LIRA-237 — the CLIENT browser's own UTC offset in minutes (the JS
 * convention `-date.getTimezoneOffset()`; Beirut/UTC+3 is `180`), for a
 * REQUEST-path caller that needs to convert a stored UTC timestamp to the
 * client's wall-clock DAY inside SQL (a numeric shift, unlike `clientDay()`'s
 * day-label string). `undefined` — never a machine fallback — when no
 * request supplied one: `ProfitRepository.localtimeModifier()` is the only
 * caller today, and it falls back to SQLite's own `'localtime'` modifier
 * itself in that case (desktop/CLI/migrations — unchanged behavior, since
 * `'localtime'` already reads the machine's OS zone correctly there).
 */
export function clientTzOffsetMinutes(): number | undefined {
  return getContextClientTzOffsetMinutes();
}

/**
 * The SHOP's calendar day (`YYYY-MM-DD`) of a stored/ISO UTC timestamp for a
 * REQUEST-path caller — e.g. a backdated sale's `transaction_time`, whose
 * UTC day is a day early for 00:00–03:00 Beirut (rule 27). Uses the request's
 * client tz offset when one was supplied (web), else this machine's own zone
 * (desktop: the shop's PC) — the same split as `localtimeModifier()`.
 */
export function clientDayOfUtcTimestamp(ts: string): string {
  const minutes = clientTzOffsetMinutes();
  return minutes === undefined
    ? localDayOfUtcTimestamp(ts)
    : dayOfUtcTimestampAtOffset(ts, minutes);
}

// =============================================================================
// LIRA-415 — "today" in an explicit shop zone (no client clock)
// =============================================================================

/**
 * The zone a ChatGPT call's "today" is resolved in when neither the tool's
 * `day` input nor a valid `openai/userLocation` zone is supplied. Every shop
 * is in Lebanon today; this constant is the single place to change once a
 * shop elsewhere signs up (research R5). Never the host zone: on Fly the
 * host is UTC, which puts 00:00–02:00/03:00 Beirut on the wrong day.
 */
export const DEFAULT_SHOP_TIME_ZONE = "Asia/Beirut";

const zoneValidity = new Map<string, boolean>();

/** True for a time-zone name `Intl` accepts (an IANA name such as `Asia/Beirut`). */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || zone.length === 0 || zone.length > 64) {
    return false;
  }
  const cached = zoneValidity.get(zone);
  if (cached !== undefined) return cached;
  let ok: boolean;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    ok = true;
  } catch {
    ok = false;
  }
  if (zoneValidity.size < 500) zoneValidity.set(zone, ok);
  return ok;
}

export interface ZonedDay {
  /** The calendar day in that zone, `YYYY-MM-DD`. */
  day: string;
  /** The zone's UTC offset at `now`, in minutes, positive east of UTC
   *  (Beirut winter = 120) — the `clientTzOffsetMinutes` convention. */
  tzOffsetMinutes: number;
}

/**
 * The calendar day and UTC offset at `now` in an explicit IANA zone, via
 * `Intl.DateTimeFormat` with that `timeZone` — never the host's zone. An
 * invalid zone falls back to `DEFAULT_SHOP_TIME_ZONE`.
 */
export function dayInZone(zone: string, now: Date = new Date()): ZonedDay {
  const tz = isValidTimeZone(zone) ? zone : DEFAULT_SHOP_TIME_ZONE;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const year = get("year");
  const month = get("month");
  const dayOfMonth = get("day");
  // Wall-clock fields read as if they were UTC, minus the real instant,
  // is the zone's offset (whole seconds; sub-second part dropped).
  const wallAsUtc = Date.UTC(
    year,
    month - 1,
    dayOfMonth,
    get("hour"),
    get("minute"),
    get("second"),
  );
  const instant = Math.floor(now.getTime() / 1000) * 1000;
  const tzOffsetMinutes = Math.round((wallAsUtc - instant) / 60000);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return {
    day: `${String(year).padStart(4, "0")}-${pad(month)}-${pad(dayOfMonth)}`,
    tzOffsetMinutes,
  };
}
