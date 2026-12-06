/**
 * LIRA-412 — the shape every health probe shares.
 *
 * A probe fetches RAW values only (no grading: that is core's
 * `gradeHealthCheck`, rule 14) and either returns `{ value, details }` or
 * throws — `HealthProbeError("not_connected", "Not connected — set X")` for a
 * missing secret, `HealthProbeError("unexpected", …)` for a non-200 or an
 * answer it does not recognise. Every outside dependency (fetch, env, clock,
 * filesystem, DNS, database) is injected so tests use fixtures and make no
 * network call. Probes are GET-only and change nothing anywhere (FR-013).
 */
import {
  HealthProbeError,
  type HealthCheckId,
  type HealthProbeValueMap,
} from "@liratek/core";

export type HealthEnv = Readonly<Record<string, string | undefined>>;
export type FetchFn = (input: Request | string, init?: RequestInit) => Promise<Response>;

export interface ProbeContext {
  fetch: FetchFn;
  env: HealthEnv;
  now: () => Date;
  /** Aborted when the runner's 10 s limit is reached. */
  signal: AbortSignal;
}

export interface ProbeResult<K extends HealthCheckId> {
  value: HealthProbeValueMap[K];
  details: Record<string, unknown>;
}

export type Probe<K extends HealthCheckId> = (ctx: ProbeContext) => Promise<ProbeResult<K>>;

export type ProbeRegistry = { [K in HealthCheckId]: Probe<K> };

/** The env var's value, or throw grey "Not connected — set NAME". */
export function requireEnv(env: HealthEnv, name: string): string {
  const v = env[name];
  if (!v) throw new HealthProbeError("not_connected", `Not connected — set ${name}`);
  return v;
}

export const HEALTH_USER_AGENT = "LiraTek-HealthCheck/1.0 (+https://www.liratek.shop)";

/**
 * GET a JSON document. Non-2xx and non-JSON throw "unexpected". The body is
 * never echoed into the error (it could carry anything); only the status.
 */
export async function getJson(
  ctx: ProbeContext,
  url: string,
  headers: Record<string, string> = {},
): Promise<unknown> {
  // Name ourselves: some public services (rdap.org) refuse Node's default
  // `User-Agent: node` with 403. A caller's own User-Agent wins.
  const res = await ctx.fetch(url, {
    method: "GET",
    headers: { "User-Agent": HEALTH_USER_AGENT, ...headers },
    signal: ctx.signal,
  });
  if (!res.ok) throw new HealthProbeError("unexpected", `HTTP ${res.status}`);
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HealthProbeError("unexpected", "answer is not JSON");
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function minutesBetween(fromMs: number, toMs: number): number {
  return Math.round(((toMs - fromMs) / 60_000) * 10) / 10;
}

/** Re-throws when the runner aborted us, so the result is "Timed out". */
export function rethrowIfAborted(ctx: ProbeContext, error: unknown): void {
  if (ctx.signal.aborted) throw error;
}
