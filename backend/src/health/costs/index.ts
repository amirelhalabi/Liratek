/**
 * LIRA-412 phase 2 — "Costs this month" for the superadmin Analytics page.
 *
 * Runs the Fly, Vercel and Cloudflare fetchers in parallel, each with its own
 * time limit, and returns one card per service in COST_SERVICES order. One
 * failing fetcher only marks its own card. Every secret value found in the
 * environment is redacted from messages; a plain Error (not a
 * HealthProbeError) never shows its text.
 *
 * Billing figures move slowly and the outside APIs have rate limits, so the
 * answer is cached in memory for an hour (one machine, see OPERATIONS.md);
 * `refresh` forces a new read.
 */
import {
  COST_SERVICES,
  HEALTH_PROBE_TIMEOUT_MS,
  HealthProbeError,
  type CostServiceId,
  type CostView,
  type CostsSummary,
} from "@liratek/core";
import { secretValuesFrom } from "../runProbes.js";
import type { FetchFn, HealthEnv, ProbeContext } from "../types.js";
import { createCloudflareCostFetcher } from "./cloudflare.js";
import { createFlyCostFetcher } from "./fly.js";
import type { CostFetcher, CostResult } from "./types.js";
import { createVercelCostFetcher } from "./vercel.js";

export const COSTS_CACHE_MS = 60 * 60_000;

export interface CostsReaderDeps {
  fetchers: Record<CostServiceId, CostFetcher>;
  fetch: FetchFn;
  env: HealthEnv;
  now: () => Date;
  timeoutMs?: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

async function runOne(
  fetcher: CostFetcher,
  deps: CostsReaderDeps,
): Promise<CostResult> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new HealthProbeError("timeout", "Timed out"));
    }, deps.timeoutMs ?? HEALTH_PROBE_TIMEOUT_MS);
    timer.unref?.();
  });
  try {
    const ctx: ProbeContext = {
      fetch: deps.fetch,
      env: deps.env,
      now: deps.now,
      signal: controller.signal,
    };
    return await Promise.race([fetcher(ctx), timedOut]);
  } catch (error) {
    throw controller.signal.aborted
      ? new HealthProbeError("timeout", "Timed out")
      : error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function redact(message: string, secrets: string[]): string {
  return secrets.reduce((m, s) => m.split(s).join("[redacted]"), message);
}

export function createCostsReader(deps: CostsReaderDeps) {
  let cached: { at: number; summary: CostsSummary } | null = null;

  async function load(): Promise<CostsSummary> {
    const now = deps.now();
    const checkedAt = now.toISOString();
    const secrets = secretValuesFrom(deps.env);
    const settled = await Promise.allSettled(
      COST_SERVICES.map((s) => runOne(deps.fetchers[s.id], deps)),
    );

    const services: CostView[] = COST_SERVICES.map((s, i) => {
      const base = {
        id: s.id,
        label: s.label,
        source: s.source,
        link: s.link,
        checkedAt,
      };
      const r = settled[i]!;
      if (r.status === "fulfilled") {
        return { ...base, status: "ok", ...r.value, error: null };
      }
      const e = r.reason;
      const known = e instanceof HealthProbeError;
      return {
        ...base,
        status: known && e.kind === "not_connected" ? "not_connected" : "error",
        monthToDateUsd: null,
        projectedUsd: null,
        breakdown: [],
        note: null,
        error: known ? redact(e.message, secrets) : "Could not be read",
      };
    });

    return {
      month: checkedAt.slice(0, 7),
      totalMonthToDateUsd: round2(
        services.reduce((sum, v) => sum + (v.monthToDateUsd ?? 0), 0),
      ),
      services,
    };
  }

  return {
    async read(opts: { refresh?: boolean } = {}): Promise<CostsSummary> {
      const nowMs = deps.now().getTime();
      if (!opts.refresh && cached && nowMs - cached.at < COSTS_CACHE_MS)
        return cached.summary;
      const summary = await load();
      cached = { at: nowMs, summary };
      return summary;
    },
  };
}

let reader: ReturnType<typeof createCostsReader> | null = null;

/** The server's reader: real fetchers, process env, global fetch. */
export function getCostsReader(): ReturnType<typeof createCostsReader> {
  reader ??= createCostsReader({
    fetchers: {
      fly: createFlyCostFetcher(),
      vercel: createVercelCostFetcher(),
      cloudflare: createCloudflareCostFetcher(),
    },
    fetch: (input, init) => fetch(input, init),
    env: process.env,
    now: () => new Date(),
  });
  return reader;
}
