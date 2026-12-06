/**
 * LIRA-412 — runs health probes and records each outcome.
 *
 * Every probe gets its own AbortController and a hard time limit (10 s by
 * default): at the limit the signal is aborted (so its fetch really stops)
 * and the outcome is a "timeout" — grey, never red, except the app check's
 * third in a row (core's rule). Probes run in parallel and settle
 * independently: one throwing never stops the others. Outcomes go to
 * `PlatformHealthService.record`, which grades, scrubs and stores them,
 * with every secret value found in the environment so it is redacted
 * wherever a probe might echo it.
 *
 * Everything outside is injected (`deps`) — `platformHealthRunner.ts` wires
 * the real registry, service, env and fetch.
 */
import {
  HEALTH_PROBE_TIMEOUT_MS,
  HealthProbeError,
  type HealthCheckId,
  type HealthCheckTrigger,
  type HealthCheckView,
  type HealthProbeOutcome,
  type PlatformHealthService,
} from "@liratek/core";
import type { FetchFn, HealthEnv, ProbeContext, ProbeRegistry, ProbeResult } from "./types.js";

export interface RunHealthChecksDeps {
  registry: Partial<ProbeRegistry>;
  record: PlatformHealthService["record"];
  env: HealthEnv;
  fetch: FetchFn;
  now: () => Date;
  /** Per-probe limit; default 10 s (tests pass a short one). */
  timeoutMs?: number;
  /** Called when storing one result failed; the others still return. */
  onRecordError?: (checkId: HealthCheckId, error: unknown) => void;
}

/** Env names that hold secrets: their VALUES are redacted everywhere. */
const SECRET_NAME_PATTERN = /TOKEN|SECRET|KEY|PASS|PASSWORD|CREDENTIAL/i;

export function secretValuesFrom(env: HealthEnv): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value && SECRET_NAME_PATTERN.test(name)) out.push(value);
  }
  return out;
}

async function runOne<K extends HealthCheckId>(
  checkId: K,
  deps: RunHealthChecksDeps,
  timeoutMs: number,
): Promise<HealthProbeOutcome<K>> {
  const probe = deps.registry[checkId] as ((ctx: ProbeContext) => Promise<ProbeResult<K>>) | undefined;
  if (!probe) return { ok: false, error: new Error("no probe registered") };

  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new HealthProbeError("timeout", "Timed out"));
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    const ctx: ProbeContext = { fetch: deps.fetch, env: deps.env, now: deps.now, signal: controller.signal };
    const result = await Promise.race([probe(ctx), timedOut]);
    return { ok: true, value: result.value, details: result.details };
  } catch (error) {
    return { ok: false, error: controller.signal.aborted ? new HealthProbeError("timeout", "Timed out") : error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Runs the given checks in parallel; returns the stored card of each. */
export async function runHealthChecks(
  ids: readonly HealthCheckId[],
  trigger: HealthCheckTrigger,
  deps: RunHealthChecksDeps,
): Promise<HealthCheckView[]> {
  const timeoutMs = deps.timeoutMs ?? HEALTH_PROBE_TIMEOUT_MS;
  const secretValues = secretValuesFrom(deps.env);
  const settled = await Promise.allSettled(
    ids.map(async (checkId) => {
      const startMs = deps.now().getTime();
      const outcome = await runOne(checkId, deps, timeoutMs);
      const endMs = deps.now().getTime();
      return deps.record(checkId, outcome, {
        trigger,
        durationMs: endMs - startMs,
        now: new Date(endMs).toISOString(),
        secretValues,
      });
    }),
  );
  const views: HealthCheckView[] = [];
  settled.forEach((s, i) => {
    // record() itself failing (e.g. the database) only loses that one row.
    if (s.status === "fulfilled") views.push(s.value);
    else deps.onRecordError?.(ids[i]!, s.reason);
  });
  return views;
}
