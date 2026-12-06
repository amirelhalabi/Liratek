/**
 * LIRA-412 probe `fly_machine` — exactly one machine, with memory headroom.
 *
 *  - Machines API `GET https://api.machines.dev/v1/apps/<app>/machines` with
 *    the read-only `FLY_API_TOKEN_READONLY` (`fly tokens create readonly`):
 *    total count and how many are `started`.
 *  - Memory from `/proc/meminfo` (MemTotal − MemAvailable, so page cache is
 *    not counted as used — the false alarm the ops-dashboard README warns
 *    about), else `os.totalmem/freemem`.
 */
import fs from "node:fs";
import os from "node:os";
import { HealthProbeError } from "@liratek/core";
import { getJson, requireEnv, type Probe, type ProbeContext } from "../types.js";

export interface FlyMachineProbeDeps {
  /** `/proc/meminfo` text, or null when unreadable. */
  readMeminfo: () => string | null;
  osMemory: () => { total: number; free: number };
}

const defaultDeps: FlyMachineProbeDeps = {
  readMeminfo: () => {
    try {
      return fs.readFileSync("/proc/meminfo", "utf8");
    } catch {
      return null;
    }
  },
  osMemory: () => ({ total: os.totalmem(), free: os.freemem() }),
};

function meminfoKb(text: string, field: string): number | null {
  const m = new RegExp(`^${field}:\\s+(\\d+)\\s*kB`, "m").exec(text);
  return m ? Number(m[1]) : null;
}

export function memoryUsedPct(deps: FlyMachineProbeDeps): number | null {
  const text = deps.readMeminfo();
  if (text) {
    const total = meminfoKb(text, "MemTotal");
    const avail = meminfoKb(text, "MemAvailable");
    if (total && avail !== null) return Math.round((1 - avail / total) * 1000) / 10;
  }
  const { total, free } = deps.osMemory();
  if (total > 0) return Math.round((1 - free / total) * 1000) / 10;
  return null;
}

export function createFlyMachineProbe(deps: FlyMachineProbeDeps = defaultDeps): Probe<"fly_machine"> {
  return async (ctx: ProbeContext) => {
    const token = requireEnv(ctx.env, "FLY_API_TOKEN_READONLY");
    const app = ctx.env.FLY_APP_NAME || "liratek-api";
    const body = await getJson(
      ctx,
      `https://api.machines.dev/v1/apps/${encodeURIComponent(app)}/machines`,
      { Authorization: `Bearer ${token}` },
    );
    if (!Array.isArray(body)) throw new HealthProbeError("unexpected", "machine list is not an array");
    const machines = body.map((m: unknown) => {
      const r = (m ?? {}) as Record<string, unknown>;
      return {
        id: typeof r.id === "string" ? r.id : null,
        state: typeof r.state === "string" ? r.state : null,
        region: typeof r.region === "string" ? r.region : null,
      };
    });
    const runningMachines = machines.filter((m) => m.state === "started").length;
    const mem = memoryUsedPct(deps);
    return {
      value: { totalMachines: machines.length, runningMachines, memoryUsedPct: mem },
      details: { app, machines, memoryUsedPct: mem },
    };
  };
}
