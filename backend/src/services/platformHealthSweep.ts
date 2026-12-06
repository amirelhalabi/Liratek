/**
 * LIRA-412 — the superadmin health timer, web side. Fast checks every 5 min
 * and slow ones (domain, Google sign-in, shops) every 24 h, each round once
 * shortly after boot; the 30-day prune runs with the daily round (FR-009,
 * FR-011). Only the schedule lives here — probes in `health/`, grading and
 * storage in core's `PlatformHealthService` (rule 13) — shaped like
 * `authCleanupSweep.ts`: a delayed boot run, unref'd timers, idempotent
 * rounds. There is exactly one Fly machine, so the timer runs once.
 *
 * Old results are merged every hour (`PlatformHealthService.compact`:
 * results older than an hour become one row per 15 minutes, and after a day
 * one row per 4 hours, for runs of the same status only), so a healthy week
 * is a few hundred rows instead of thousands.
 *
 * After each round the phone alerts look at that round's checks
 * (`health/alerts.ts`).
 *
 * A round still running (probes are capped at 10 s each, but a stuck
 * database could hold one) is never started a second time.
 */
import {
  HEALTH_CHECKS,
  getPlatformHealthService,
  type HealthCheckId,
  type HealthCheckTrigger,
} from "@liratek/core";
import {
  healthChecksEnabledOnThisServer,
  runPlatformHealthChecks,
} from "../health/platformHealthRunner.js";
import { getHealthAlerter } from "../health/alerts.js";
import { logger } from "../server.js";

export const HEALTH_SWEEP_FAST_MS = 5 * 60 * 1000;
export const HEALTH_SWEEP_SLOW_MS = 24 * 60 * 60 * 1000;
export const HEALTH_SWEEP_COMPACT_MS = 60 * 60 * 1000;
/** Not urgent at boot; do not compete with startup. */
export const HEALTH_SWEEP_BOOT_DELAY_MS = 45 * 1000;

export interface HealthSweepDeps {
  run: (ids: readonly HealthCheckId[], trigger: HealthCheckTrigger) => Promise<unknown>;
  prune: () => number;
  /** Merges old results; returns the rows removed. */
  compact: () => number;
  /** Phone alerts for the round's checks (health/alerts.ts). */
  alert: (ids: readonly HealthCheckId[]) => Promise<void>;
}

const defaultDeps: HealthSweepDeps = {
  run: runPlatformHealthChecks,
  // Background job: the server clock is the right "now" (rule 27 concerns
  // values a client could supply).
  prune: () => getPlatformHealthService().prune(new Date().toISOString()),
  compact: () => getPlatformHealthService().compact(new Date().toISOString()),
  alert: (ids) => getHealthAlerter().afterRound(ids),
};

const FAST_IDS = HEALTH_CHECKS.filter((c) => c.interval === "fast").map((c) => c.id);
const SLOW_IDS = HEALTH_CHECKS.filter((c) => c.interval === "slow").map((c) => c.id);

let bootTimer: NodeJS.Timeout | null = null;
let fastTimer: NodeJS.Timeout | null = null;
let slowTimer: NodeJS.Timeout | null = null;
let compactTimer: NodeJS.Timeout | null = null;
const inFlight = { fast: false, slow: false };

async function runRound(lane: "fast" | "slow", deps: HealthSweepDeps): Promise<void> {
  if (inFlight[lane]) return;
  inFlight[lane] = true;
  const ids = lane === "fast" ? FAST_IDS : SLOW_IDS;
  try {
    await deps.run(ids, "schedule");
  } catch (error) {
    // A failed round must never take the server down; the next tick retries.
    logger.error({ error, lane }, "platform health round failed");
  } finally {
    inFlight[lane] = false;
  }
  try {
    await deps.alert(ids);
  } catch (error) {
    logger.error({ error, lane }, "platform health phone alert failed");
  }
  if (lane === "slow") {
    try {
      const deleted = deps.prune();
      if (deleted > 0) logger.info({ deleted }, "platform health results pruned");
    } catch (error) {
      logger.error({ error }, "platform health prune failed");
    }
  }
}

function runCompaction(deps: HealthSweepDeps): void {
  try {
    const removed = deps.compact();
    if (removed > 0) logger.info({ removed }, "platform health results merged");
  } catch (error) {
    // Merging is housekeeping; the checks keep running whatever happens here.
    logger.error({ error }, "platform health merge failed");
  }
}

/**
 * Starts the timer — only when health checks are on for this server
 * (`health/mode.ts`: per-tenant mode, i.e. production, unless
 * PLATFORM_HEALTH_CHECKS says otherwise). Off = no timer at all.
 */
export function startPlatformHealthSweep(
  deps: HealthSweepDeps = defaultDeps,
  enabled: boolean = healthChecksEnabledOnThisServer(),
): void {
  stopPlatformHealthSweep();
  if (!enabled) {
    logger.info("platform health checks are off on this server (PLATFORM_HEALTH_CHECKS / shared mode)");
    return;
  }

  bootTimer = setTimeout(() => {
    bootTimer = null;
    void runRound("fast", deps);
    void runRound("slow", deps);
    runCompaction(deps);
  }, HEALTH_SWEEP_BOOT_DELAY_MS);
  bootTimer.unref?.();

  fastTimer = setInterval(() => void runRound("fast", deps), HEALTH_SWEEP_FAST_MS);
  fastTimer.unref?.();
  slowTimer = setInterval(() => void runRound("slow", deps), HEALTH_SWEEP_SLOW_MS);
  slowTimer.unref?.();
  compactTimer = setInterval(() => runCompaction(deps), HEALTH_SWEEP_COMPACT_MS);
  compactTimer.unref?.();
}

export function stopPlatformHealthSweep(): void {
  if (bootTimer) clearTimeout(bootTimer);
  if (fastTimer) clearInterval(fastTimer);
  if (slowTimer) clearInterval(slowTimer);
  if (compactTimer) clearInterval(compactTimer);
  bootTimer = null;
  compactTimer = null;
  fastTimer = null;
  slowTimer = null;
  inFlight.fast = false;
  inFlight.slow = false;
}
