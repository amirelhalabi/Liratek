/**
 * LIRA-412 probe `fly_volume` — is the database disk filling up?
 * `fs.statfsSync` on the platform database's directory (the Fly volume,
 * `/data`), used % computed the way `df` does.
 */
import { HealthProbeError } from "@liratek/core";
import type { Probe } from "../types.js";

export interface StatfsLike {
  blocks: number;
  bfree: number;
  bavail: number;
  bsize: number;
}

export interface FlyVolumeProbeDeps {
  dataDir: () => string;
  statfs: (dir: string) => StatfsLike;
}

export function createFlyVolumeProbe(deps: FlyVolumeProbeDeps): Probe<"fly_volume"> {
  return async () => {
    const dir = deps.dataDir();
    const s = deps.statfs(dir);
    const used = s.blocks - s.bfree;
    const denominator = used + s.bavail;
    if (!(s.blocks > 0) || !(denominator > 0)) {
      throw new HealthProbeError("unexpected", "disk size is zero");
    }
    const usedPct = Math.round((used / denominator) * 1000) / 10;
    const gb = (blocks: number) => Math.round(((blocks * s.bsize) / 1024 ** 3) * 100) / 100;
    return {
      value: { usedPct },
      details: { dir, usedPct, sizeGb: gb(s.blocks), freeGb: gb(s.bavail) },
    };
  };
}
