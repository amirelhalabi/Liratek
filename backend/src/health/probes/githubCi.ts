/**
 * LIRA-412 probe `github_ci` — is `main` green?
 *
 * The latest `main` run of `ci.yml` and `deploy-api.yml`:
 * `GET /repos/<owner>/<repo>/actions/workflows/<file>/runs?branch=main
 * &per_page=1` with a fine-grained `GITHUB_ACTIONS_READ_TOKEN` (one repo,
 * Actions: read). The repository comes from `GITHUB_REPOSITORY`, else this
 * repo. A generic User-Agent is sent (GitHub refuses requests without one).
 */
import { HealthProbeError, type GithubCiRun } from "@liratek/core";
import { getJson, isRecord, minutesBetween, requireEnv, type Probe, type ProbeContext } from "../types.js";

export const GITHUB_WORKFLOWS = ["ci.yml", "deploy-api.yml"] as const;
export const DEFAULT_GITHUB_REPOSITORY = "amirelhalabi/Liratek";

export function createGithubCiProbe(): Probe<"github_ci"> {
  return async (ctx: ProbeContext) => {
    const token = requireEnv(ctx.env, "GITHUB_ACTIONS_READ_TOKEN");
    const repo = ctx.env.GITHUB_REPOSITORY || DEFAULT_GITHUB_REPOSITORY;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "liratek-health-check",
    };
    const nowMs = ctx.now().getTime();
    const runs: GithubCiRun[] = [];
    for (const workflow of GITHUB_WORKFLOWS) {
      const body = await getJson(
        ctx,
        `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?branch=main&per_page=1`,
        headers,
      );
      if (!isRecord(body) || !Array.isArray(body.workflow_runs)) {
        throw new HealthProbeError("unexpected", `${workflow}: no workflow_runs list`);
      }
      const r = body.workflow_runs[0];
      if (r === undefined) continue;
      if (!isRecord(r) || typeof r.status !== "string") {
        throw new HealthProbeError("unexpected", `${workflow}: run without a status`);
      }
      const startedAt =
        typeof r.run_started_at === "string" ? r.run_started_at : typeof r.created_at === "string" ? r.created_at : null;
      const startedMs = startedAt ? Date.parse(startedAt) : NaN;
      runs.push({
        workflow,
        status: r.status,
        conclusion: typeof r.conclusion === "string" ? r.conclusion : null,
        runningMinutes: Number.isFinite(startedMs) ? minutesBetween(startedMs, nowMs) : 0,
      });
    }
    return { value: { runs }, details: { repository: repo, runs } };
  };
}
