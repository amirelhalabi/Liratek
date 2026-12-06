/**
 * LIRA-412 probe `shops` — is any active shop silent?
 *
 * Reuses `TenantStatsService.listAllWithStats()` (the Dashboard's own "last
 * activity": newest of transactions, sessions and audit rows, read per shop
 * inside `runWithTenant` in per-tenant mode by `TenantRepository.
 * getShopStats`) instead of new SQL — one definition of "last activity"
 * (rules 13/14). Silence counts from the later of the last activity and the
 * shop's creation, so a shop created today is not "silent since forever".
 *
 * SQLite `datetime()` values have no zone ("2026-12-06 10:00:00") and are
 * UTC; `Date.parse` would read them as LOCAL time (Beirut on a Mac, UTC on
 * Fly — rule 27), so they are normalised to `…Z` first.
 */
import { getTenantStatsService, runWithoutTenant } from "@liratek/core";
import type { Probe, ProbeContext } from "../types.js";

export interface ShopRow {
  id: number;
  name: string;
  status: string;
  created_at: string;
  last_activity: string | null;
}

export interface ShopsProbeDeps {
  listShops: () => ShopRow[];
}

const defaultDeps: ShopsProbeDeps = {
  listShops: () => runWithoutTenant(() => getTenantStatsService().listAllWithStats()),
};

/** UTC ms of a SQLite/ISO timestamp; a zone-less value is UTC. */
export function sqliteUtcMs(value: string | null): number | null {
  if (!value) return null;
  let s = value.trim().replace(" ", "T");
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) s = `${s}Z`;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

export function createShopsProbe(deps: ShopsProbeDeps = defaultDeps): Probe<"shops"> {
  return async (ctx: ProbeContext) => {
    const nowMs = ctx.now().getTime();
    const shops = deps
      .listShops()
      .filter((s) => s.status === "active")
      .map((s) => {
        const since = Math.max(sqliteUtcMs(s.last_activity) ?? 0, sqliteUtcMs(s.created_at) ?? 0);
        const silentDays = since > 0 ? Math.max(0, Math.round(((nowMs - since) / 86_400_000) * 10) / 10) : 0;
        return { tenantId: s.id, name: s.name, silentDays };
      });
    return { value: { shops }, details: { shops } };
  };
}
