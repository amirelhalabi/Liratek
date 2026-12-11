/**
 * LIRA-412 probe `backups` — are Litestream's backups of the platform
 * database still arriving in R2?
 *
 * Graded on LAG, not wall-clock age (deviation, PROGRESS.md): Litestream
 * uploads only when the database changes (plus a 24 h snapshot), so the
 * newest object's age measures write activity. Lag = newest local write
 * (mtime of the -wal, see `sqliteLocalWriteMs`) − newest object under
 * `platform/`, floored at 0. The wall-clock age is kept for information.
 */
import fs from "node:fs";
import { createR2Lister, requireR2Env } from "../r2.js";
import { minutesBetween, type Probe, type ProbeContext } from "../types.js";

export interface BackupsProbeDeps {
  platformPath: () => string;
  /** Newest local write of a SQLite file (ms), or null. */
  localWriteMs: (dbPath: string) => number | null;
}

export function statMtimeMs(p: string): number | null {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return null;
  }
}

export const PLATFORM_BACKUP_PREFIX = "platform/";

/** Lag and age in minutes from the two instants (null when no object). */
export function backupLag(
  newestRemoteMs: number | null,
  localWriteMs: number | null,
  nowMs: number,
): { lagMinutes: number | null; ageMinutes: number | null } {
  if (newestRemoteMs === null) return { lagMinutes: null, ageMinutes: null };
  const ageMinutes = minutesBetween(newestRemoteMs, nowMs);
  const lagMinutes =
    localWriteMs === null ? ageMinutes : Math.max(0, minutesBetween(newestRemoteMs, localWriteMs));
  return { lagMinutes, ageMinutes };
}

export function createBackupsProbe(deps: BackupsProbeDeps): Probe<"backups"> {
  return async (ctx: ProbeContext) => {
    const r2 = requireR2Env(ctx.env);
    const listing = await createR2Lister(ctx, r2).newestUnder(PLATFORM_BACKUP_PREFIX);
    const dbPath = deps.platformPath();
    const local = deps.localWriteMs(dbPath);
    const value = backupLag(listing.newestMs, local, ctx.now().getTime());
    return {
      value,
      details: {
        prefix: PLATFORM_BACKUP_PREFIX,
        objects: listing.objects,
        capped: listing.capped,
        newestObjectAt: listing.newestMs === null ? null : new Date(listing.newestMs).toISOString(),
        localWriteAt: local === null ? null : new Date(local).toISOString(),
        ...value,
      },
    };
  };
}
