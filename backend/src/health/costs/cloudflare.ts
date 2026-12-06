/**
 * LIRA-412 phase 2 — Cloudflare R2, ESTIMATED from the GraphQL Analytics API
 * (developers.cloudflare.com/r2/platform/metrics-analytics/). Cloudflare's
 * analytics are not its billing meter, so this is usage × published prices
 * (core's `estimateR2Month`), free tier applied.
 *
 * One POST reads both datasets for this month so far: storage (per time
 * bucket) and operations (per action type). Needs `CLOUDFLARE_ANALYTICS_TOKEN`
 * (Account › Account Analytics › Read) and `CLOUDFLARE_ACCOUNT_ID`.
 */
import {
  HealthProbeError,
  R2_CLASS_A_ACTIONS,
  R2_CLASS_B_ACTIONS,
  estimateR2Month,
  monthWindow,
} from "@liratek/core";
import {
  HEALTH_USER_AGENT,
  isRecord,
  requireEnv,
  rethrowIfAborted,
} from "../types.js";
import type { CostFetcher } from "./types.js";

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";

const QUERY = `query R2Usage($accountTag: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      r2StorageAdaptiveGroups(
        limit: 10000
        filter: { datetime_geq: $start, datetime_leq: $end }
        orderBy: [datetime_DESC]
      ) {
        max { payloadSize metadataSize objectCount }
        dimensions { datetime }
      }
      r2OperationsAdaptiveGroups(
        limit: 10000
        filter: { datetime_geq: $start, datetime_leq: $end }
      ) {
        sum { requests }
        dimensions { actionType }
      }
    }
  }
}`;

const NOTE =
  "Estimate from Cloudflare analytics (not the billing meter); free tier applied.";

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function rows(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

export function createCloudflareCostFetcher(): CostFetcher {
  return async (ctx) => {
    const token = requireEnv(ctx.env, "CLOUDFLARE_ANALYTICS_TOKEN");
    const accountTag = requireEnv(ctx.env, "CLOUDFLARE_ACCOUNT_ID");
    const nowIso = ctx.now().toISOString();
    const month = monthWindow(nowIso);

    let res: Response;
    try {
      res = await ctx.fetch(GRAPHQL_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": HEALTH_USER_AGENT,
        },
        body: JSON.stringify({
          query: QUERY,
          variables: { accountTag, start: month.start, end: nowIso },
        }),
        signal: ctx.signal,
      });
    } catch (error) {
      rethrowIfAborted(ctx, error);
      throw error;
    }
    if (!res.ok) throw new HealthProbeError("unexpected", `HTTP ${res.status}`);

    let body: unknown;
    try {
      body = JSON.parse(await res.text()) as unknown;
    } catch {
      throw new HealthProbeError("unexpected", "answer is not JSON");
    }
    if (!isRecord(body))
      throw new HealthProbeError(
        "unexpected",
        "Cloudflare answer is not an object",
      );

    // GraphQL reports failures (auth included) as HTTP 200 + `errors`.
    if (Array.isArray(body.errors) && body.errors.length > 0) {
      const first: unknown = body.errors[0];
      const message =
        isRecord(first) && typeof first.message === "string"
          ? first.message
          : "unknown error";
      throw new HealthProbeError("unexpected", `Cloudflare: ${message}`);
    }

    const data = isRecord(body.data) ? body.data : null;
    const viewer = data && isRecord(data.viewer) ? data.viewer : null;
    const accounts =
      viewer && Array.isArray(viewer.accounts) ? viewer.accounts : [];
    const account: unknown = accounts[0];
    if (!isRecord(account))
      throw new HealthProbeError(
        "unexpected",
        "Cloudflare answer has no account data",
      );

    // Storage: bytes = payload + metadata per time bucket. Assumed decimal GB
    // (1e9 bytes), which is how Cloudflare bills R2 storage.
    const dailyPeak = new Map<string, number>();
    let newest: { at: string; bytes: number } | null = null;
    for (const row of rows(account.r2StorageAdaptiveGroups)) {
      const max = isRecord(row.max) ? row.max : {};
      const dims = isRecord(row.dimensions) ? row.dimensions : {};
      const at = typeof dims.datetime === "string" ? dims.datetime : "";
      if (!at) continue;
      const bytes = num(max.payloadSize) + num(max.metadataSize);
      const day = at.slice(0, 10);
      dailyPeak.set(day, Math.max(dailyPeak.get(day) ?? 0, bytes));
      if (!newest || Date.parse(at) > Date.parse(newest.at))
        newest = { at, bytes };
    }

    // Operations: Class A / Class B by action type; anything else (deletes) is free.
    let classA = 0;
    let classB = 0;
    for (const row of rows(account.r2OperationsAdaptiveGroups)) {
      const dims = isRecord(row.dimensions) ? row.dimensions : {};
      const sum = isRecord(row.sum) ? row.sum : {};
      const action = typeof dims.actionType === "string" ? dims.actionType : "";
      if (R2_CLASS_A_ACTIONS.includes(action)) classA += num(sum.requests);
      else if (R2_CLASS_B_ACTIONS.includes(action)) classB += num(sum.requests);
    }

    const estimate = estimateR2Month(
      {
        dailyPeakGb: [...dailyPeak.values()].map((b) => b / 1e9),
        classA,
        classB,
        currentGb: (newest?.bytes ?? 0) / 1e9,
      },
      nowIso,
    );
    return {
      monthToDateUsd: estimate.monthToDateUsd,
      projectedUsd: estimate.projectedUsd,
      breakdown: estimate.breakdown,
      note: NOTE,
    };
  };
}
