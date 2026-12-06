/**
 * LIRA-412 phase 2 — one cost fetcher per service. A fetcher reads the
 * service's own API with a server-side credential and returns this month's
 * figures; the money math lives in core (`constants/platformCosts.ts`).
 *
 * Same context and helpers as the health probes (`../types.ts`): injected
 * `fetch`, `env`, `now` and an abort `signal`. A missing credential throws
 * `HealthProbeError("not_connected", "Not connected — set X")`; anything
 * else unexpected throws `HealthProbeError("unexpected", …)` (or any error),
 * and the caller turns it into a card that says so — never a guessed $0.
 */
import type { CostLine } from "@liratek/core";
import type { ProbeContext } from "../types.js";

export interface CostResult {
  monthToDateUsd: number;
  /** The whole month at the current rate; null when not known. */
  projectedUsd: number | null;
  /** Largest first. */
  breakdown: CostLine[];
  /** What the figure leaves out, in plain words; null = nothing. */
  note: string | null;
}

export type CostFetcher = (ctx: ProbeContext) => Promise<CostResult>;
