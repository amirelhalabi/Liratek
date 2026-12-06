/**
 * LIRA-412 — the real wiring of the health probes: the registry with its
 * production dependencies (database paths, statfs, /proc/meminfo, DNS, the
 * tenant registry), the core service, `process.env` and global `fetch`.
 * The sweep and the "Check now" route call `runPlatformHealthChecks`; the
 * unit tests build their own registry and never import this file.
 */
import dns from "node:dns";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getMigrationStatus,
  getPlatformHealthService,
  getTenantRepository,
  runWithoutTenant,
  type HealthCheckId,
  type HealthCheckTrigger,
  type HealthCheckView,
} from "@liratek/core";
import { getDatabase, getDatabaseLocations } from "../database/connection.js";
import { logger } from "../server.js";
import { createAppProbe } from "./probes/app.js";
import { createBackupsProbe, statMtimeMs } from "./probes/backups.js";
import { createDomainProbe } from "./probes/domain.js";
import { createFlyMachineProbe } from "./probes/flyMachine.js";
import { createFlyVolumeProbe } from "./probes/flyVolume.js";
import { createGithubCiProbe } from "./probes/githubCi.js";
import { createGoogleSigninProbe } from "./probes/googleSignin.js";
import { createShopBackupsProbe } from "./probes/shopBackups.js";
import { createShopsProbe } from "./probes/shops.js";
import { createVercelProbe } from "./probes/vercel.js";
import { sqliteLocalWriteMs } from "./r2.js";
import { platformHealthChecksEnabled } from "./mode.js";
import { runHealthChecks } from "./runProbes.js";
import type { ProbeRegistry } from "./types.js";

const listTenantRows = () => runWithoutTenant(() => getTenantRepository().listAllRows());
const localWriteMs = (p: string) => sqliteLocalWriteMs(statMtimeMs, p);

export function createDefaultProbeRegistry(): ProbeRegistry {
  return {
    app: createAppProbe({
      migrationVersions: () => {
        const s = getMigrationStatus(getDatabase());
        return { currentVersion: s.currentVersion, latestVersion: s.latestVersion };
      },
    }),
    fly_machine: createFlyMachineProbe({
      readMeminfo: () => {
        try {
          return fs.readFileSync("/proc/meminfo", "utf8");
        } catch {
          return null;
        }
      },
      osMemory: () => ({ total: os.totalmem(), free: os.freemem() }),
    }),
    fly_volume: createFlyVolumeProbe({
      dataDir: () => path.dirname(getDatabaseLocations().platformPath),
      statfs: (dir) => {
        const s = fs.statfsSync(dir);
        return { blocks: Number(s.blocks), bfree: Number(s.bfree), bavail: Number(s.bavail), bsize: Number(s.bsize) };
      },
    }),
    backups: createBackupsProbe({
      platformPath: () => getDatabaseLocations().platformPath,
      localWriteMs,
    }),
    shop_backups: createShopBackupsProbe({
      perTenant: () => getDatabaseLocations().perTenant,
      listTenants: listTenantRows,
      tenantsDir: () => getDatabaseLocations().tenantsDir,
      localWriteMs,
    }),
    domain: createDomainProbe({
      resolve: (host) => dns.promises.resolve(host),
      sampleTenantSlug: () =>
        // The newest active shop: every shop created since automatic
        // subdomains went live has a CNAME; an early one may not.
        [...listTenantRows()].reverse().find((t) => t.status === "active")?.slug ?? null,
    }),
    vercel: createVercelProbe(),
    github_ci: createGithubCiProbe(),
    google_signin: createGoogleSigninProbe(),
    shops: createShopsProbe(),
  };
}

/** The timer and "Check now" both ask this (one definition, `mode.ts`). */
export function healthChecksEnabledOnThisServer(): boolean {
  return platformHealthChecksEnabled(process.env, getDatabaseLocations().perTenant);
}

let registry: ProbeRegistry | null = null;

/** Runs the given checks with the real probes and stores each result. */
export function runPlatformHealthChecks(
  ids: readonly HealthCheckId[],
  trigger: HealthCheckTrigger,
): Promise<HealthCheckView[]> {
  if (!registry) registry = createDefaultProbeRegistry();
  const service = getPlatformHealthService();
  return runHealthChecks(ids, trigger, {
    registry,
    record: service.record.bind(service),
    env: process.env,
    fetch: (input, init) => fetch(input, init),
    // A background job measuring the server itself: the server clock is the
    // right "now" here (rule 27 concerns values a client could supply).
    now: () => new Date(),
    onRecordError: (checkId, error) => logger.error({ error, checkId }, "health result could not be stored"),
  });
}
