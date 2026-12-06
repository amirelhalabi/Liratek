/**
 * LIRA-412 phase 2 — Vercel cost: this month's BILLED charges.
 *
 * `GET https://api.vercel.com/v1/billing/charges?teamId=…&from=…&to=…` with
 * `VERCEL_TOKEN` (vercel.com/docs/rest-api/billing/list-focus-billing-charges).
 * `from` is inclusive, `to` exclusive, both ISO UTC. The answer is FOCUS
 * JSONL (one charge per line), not JSON, so `getJson` does not fit; the
 * summing is core's `sumVercelCharges` (rule 14). Usage charges are not
 * linear through the month, so there is no projection.
 *
 * Only the Owner, Member, Developer, Security, Billing and Enterprise Viewer
 * roles may read billing; 401/403 says which role is needed. The token and
 * the response body are never put in an error message.
 */
import { HealthProbeError, monthWindow, sumVercelCharges } from "@liratek/core";
import { HEALTH_USER_AGENT, requireEnv, type ProbeContext } from "../types.js";
import type { CostFetcher, CostResult } from "./types.js";

const CHARGES_URL = "https://api.vercel.com/v1/billing/charges";

export function createVercelCostFetcher(): CostFetcher {
  return async (ctx: ProbeContext): Promise<CostResult> => {
    const token = requireEnv(ctx.env, "VERCEL_TOKEN");
    const now = ctx.now().toISOString();
    const qs = new URLSearchParams({ from: monthWindow(now).start, to: now });
    // No team id = the token owner's personal account (as in the vercel probe).
    if (ctx.env.VERCEL_TEAM_ID) qs.set("teamId", ctx.env.VERCEL_TEAM_ID);

    const res = await ctx.fetch(`${CHARGES_URL}?${qs.toString()}`, {
      method: "GET",
      headers: {
        "User-Agent": HEALTH_USER_AGENT,
        Authorization: `Bearer ${token}`,
      },
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new HealthProbeError(
        "unexpected",
        `Vercel refused the billing read (HTTP ${res.status}) — the token's owner needs the Owner or Billing role`,
      );
    }
    if (!res.ok) throw new HealthProbeError("unexpected", `HTTP ${res.status}`);

    const text = await res.text();
    let summed: ReturnType<typeof sumVercelCharges>;
    try {
      summed = sumVercelCharges(text);
    } catch (error) {
      // A non-JSON line or a non-USD charge: say so without echoing the body.
      const detail =
        error instanceof SyntaxError
          ? "answer is not JSONL"
          : "charges are not in USD";
      throw new HealthProbeError("unexpected", detail);
    }
    return {
      monthToDateUsd: summed.totalUsd,
      breakdown: summed.breakdown,
      projectedUsd: null,
      note: "Billed amounts from Vercel; today's usage may not be in yet.",
    };
  };
}
