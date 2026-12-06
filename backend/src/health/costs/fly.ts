/**
 * LIRA-412 phase 2 — Fly cost: an ESTIMATE for this month.
 *
 * Fly has no billing API, so this reads the app's machines and volumes with
 * the read-only `FLY_API_TOKEN_READONLY` (same token as the fly_machine
 * probe) and prices them with core's `estimateFlyMonth` (rule 14). A machine
 * whose size cannot be read is refused, never priced as $0.
 */
import {
  HealthProbeError,
  estimateFlyMonth,
  type FlyUsage,
} from "@liratek/core";
import { getJson, isRecord, requireEnv, type ProbeContext } from "../types.js";
import type { CostFetcher, CostResult } from "./types.js";

function machineOf(raw: unknown): FlyUsage["machines"][number] {
  if (!isRecord(raw))
    throw new HealthProbeError("unexpected", "machine is not an object");
  const config = isRecord(raw.config) ? raw.config : null;
  const guest = config && isRecord(config.guest) ? config.guest : null;
  const cpus = guest?.cpus;
  const memoryMb = guest?.memory_mb;
  if (typeof cpus !== "number" || typeof memoryMb !== "number") {
    throw new HealthProbeError("unexpected", "machine size is missing");
  }
  return {
    id: typeof raw.id === "string" ? raw.id : "?",
    state: typeof raw.state === "string" ? raw.state : "unknown",
    createdAt: typeof raw.created_at === "string" ? raw.created_at : "",
    guest: {
      cpuKind: typeof guest?.cpu_kind === "string" ? guest.cpu_kind : "shared",
      cpus,
      memoryMb,
      region: typeof raw.region === "string" ? raw.region : "",
    },
  };
}

function volumeOf(raw: unknown): FlyUsage["volumes"][number] {
  if (!isRecord(raw) || typeof raw.size_gb !== "number") {
    throw new HealthProbeError("unexpected", "volume size is missing");
  }
  return { id: typeof raw.id === "string" ? raw.id : "?", sizeGb: raw.size_gb };
}

export function createFlyCostFetcher(): CostFetcher {
  return async (ctx: ProbeContext): Promise<CostResult> => {
    const token = requireEnv(ctx.env, "FLY_API_TOKEN_READONLY");
    const app = encodeURIComponent(ctx.env.FLY_APP_NAME || "liratek-api");
    const auth = { Authorization: `Bearer ${token}` };
    const [machines, volumes] = await Promise.all([
      getJson(ctx, `https://api.machines.dev/v1/apps/${app}/machines`, auth),
      getJson(ctx, `https://api.machines.dev/v1/apps/${app}/volumes`, auth),
    ]);
    if (!Array.isArray(machines) || !Array.isArray(volumes)) {
      throw new HealthProbeError(
        "unexpected",
        "machine or volume list is not an array",
      );
    }
    const e = estimateFlyMonth(
      { machines: machines.map(machineOf), volumes: volumes.map(volumeOf) },
      ctx.now().toISOString(),
    );
    return {
      ...e,
      note: "Estimate from machine size and running time; bandwidth and IP addresses not included.",
    };
  };
}
