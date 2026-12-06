/**
 * LIRA-412 probe `app` — is the web app up and is its database at the code's
 * last migration?
 *
 *  - In-process: the platform database answers and its applied version vs
 *    the last migration in the code (`@liratek/core` `getMigrationStatus`).
 *  - Over the wire: a timed `GET https://www.liratek.shop/health` — the real
 *    Vercel → Fly path, the www realm (not api; tools/ops-dashboard README).
 *
 * "Expected version" can only mean migrations: `/health` reports a
 * hard-coded "1.0.0" (backend/src/api/health.ts).
 */
import { rethrowIfAborted, type Probe, type ProbeContext } from "../types.js";

export interface AppProbeDeps {
  /** Throws when the database does not answer. */
  migrationVersions: () => { currentVersion: number; latestVersion: number };
}

export const DEFAULT_APP_HEALTH_URL = "https://www.liratek.shop/health";

export function createAppProbe(deps: AppProbeDeps): Probe<"app"> {
  return async (ctx: ProbeContext) => {
    let dbOk = true;
    let currentVersion = 0;
    let latestVersion = 0;
    try {
      ({ currentVersion, latestVersion } = deps.migrationVersions());
    } catch {
      dbOk = false;
    }

    const url = ctx.env.HEALTH_APP_URL || DEFAULT_APP_HEALTH_URL;
    const start = ctx.now().getTime();
    let httpStatus: number | null = null;
    let latencyMs: number | null = null;
    try {
      const res = await ctx.fetch(url, { method: "GET", signal: ctx.signal });
      await res.text();
      httpStatus = res.status;
      latencyMs = ctx.now().getTime() - start;
    } catch (error) {
      rethrowIfAborted(ctx, error);
      httpStatus = null;
    }

    return {
      value: { dbOk, currentVersion, latestVersion, httpStatus, latencyMs },
      details: { url, dbOk, currentVersion, latestVersion, httpStatus, latencyMs },
    };
  };
}
