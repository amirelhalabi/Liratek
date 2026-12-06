/**
 * LIRA-412 probe `shop_backups` — does every live shop's own file have a
 * recent copy in R2 (the copies shop restore reads)?
 *
 * Per live shop (statuses other than `provisioning`/`archived`, the KPI
 * sweep's rule), the newest object under `tenants/<id>.db/` — WITH the
 * trailing slash, so shop 1 never matches shops 10–19 (litestreamSource.ts
 * uses the same prefix). Lag per shop as in `backups.ts`. Shared database
 * mode has no per-shop files: grey "Not connected".
 */
import path from "node:path";
import { HealthProbeError } from "@liratek/core";
import { createR2Lister, requireR2Env } from "../r2.js";
import type { Probe, ProbeContext } from "../types.js";
import { backupLag } from "./backups.js";

export interface ShopBackupsProbeDeps {
  perTenant: () => boolean;
  listTenants: () => Array<{ id: number; status: string }>;
  tenantsDir: () => string;
  localWriteMs: (dbPath: string) => number | null;
}

/** Shops without a live database: being created, or archived. */
export const SHOP_BACKUP_SKIPPED_STATUSES = new Set(["provisioning", "archived"]);
const CONCURRENCY = 5;

export function createShopBackupsProbe(deps: ShopBackupsProbeDeps): Probe<"shop_backups"> {
  return async (ctx: ProbeContext) => {
    const r2 = requireR2Env(ctx.env);
    if (!deps.perTenant()) {
      throw new HealthProbeError("not_connected", "Not connected — per-shop files are off (shared database mode)");
    }
    const lister = createR2Lister(ctx, r2);
    const live = deps.listTenants().filter((t) => !SHOP_BACKUP_SKIPPED_STATUSES.has(t.status));
    const nowMs = ctx.now().getTime();
    const dir = deps.tenantsDir();

    const rows: Array<{ tenantId: number; lagMinutes: number | null; ageMinutes: number | null; objects: number }> = [];
    for (let i = 0; i < live.length; i += CONCURRENCY) {
      const batch = live.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        batch.map(async (t) => {
          const listing = await lister.newestUnder(`tenants/${t.id}.db/`);
          const local = deps.localWriteMs(path.join(dir, `${t.id}.db`));
          return { tenantId: t.id, objects: listing.objects, ...backupLag(listing.newestMs, local, nowMs) };
        }),
      );
      rows.push(...results);
    }

    return {
      value: { shops: rows.map((r) => ({ tenantId: r.tenantId, lagMinutes: r.lagMinutes })) },
      details: { shops: rows },
    };
  };
}
