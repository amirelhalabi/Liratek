/**
 * LIRA-412 probe `vercel` — is the latest production deploy live?
 *
 * `GET https://api.vercel.com/v6/deployments?projectId=…&target=production
 * &limit=1[&teamId=…]` with `VERCEL_TOKEN` (the same endpoint and fields the
 * ops-dashboard verified: `state ?? readyState`, `created` in ms). The
 * spec's "error rate high" has no data source on this API and is dropped
 * (PROGRESS.md).
 */
import { HealthProbeError } from "@liratek/core";
import { getJson, isRecord, minutesBetween, requireEnv, type Probe, type ProbeContext } from "../types.js";

export function createVercelProbe(): Probe<"vercel"> {
  return async (ctx: ProbeContext) => {
    const token = requireEnv(ctx.env, "VERCEL_TOKEN");
    const projectId = requireEnv(ctx.env, "VERCEL_PROJECT_ID");
    const qs = new URLSearchParams({ projectId, target: "production", limit: "1" });
    if (ctx.env.VERCEL_TEAM_ID) qs.set("teamId", ctx.env.VERCEL_TEAM_ID);
    const body = await getJson(ctx, `https://api.vercel.com/v6/deployments?${qs.toString()}`, {
      Authorization: `Bearer ${token}`,
    });
    const list = isRecord(body) && Array.isArray(body.deployments) ? body.deployments : null;
    const d = list && list.length > 0 && isRecord(list[0]) ? list[0] : null;
    if (!d) throw new HealthProbeError("unexpected", "no production deployment found");
    const state = typeof d.state === "string" ? d.state : typeof d.readyState === "string" ? d.readyState : null;
    const created = typeof d.created === "number" ? d.created : typeof d.createdAt === "number" ? d.createdAt : null;
    if (!state || created === null) throw new HealthProbeError("unexpected", "deployment without state or time");
    const ageMinutes = minutesBetween(created, ctx.now().getTime());
    return {
      value: { state, ageMinutes },
      details: {
        uid: typeof d.uid === "string" ? d.uid : null,
        state,
        createdAt: new Date(created).toISOString(),
        ageMinutes,
      },
    };
  };
}
