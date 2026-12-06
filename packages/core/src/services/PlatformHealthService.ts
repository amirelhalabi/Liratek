/**
 * LIRA-412 — superadmin platform health: grade, store, summarise.
 *
 * Probes (backend/src/health/probes) fetch raw values and throw on failure;
 * `record()` turns an outcome into a stored row:
 *   - a value → `gradeHealthCheck` (the one grading table, rule 14);
 *   - a failure (timeout, missing secret, unexpected answer, any error) →
 *     grey with a plain reason, never green (FR-006, SC-004). Three app
 *     timeouts in a row become red (research R3).
 *
 * Secrets never reach the database (FR-012): details are scrubbed by KEY
 * (anything named like token / secret / key / authorization / password) and
 * by VALUE (every known secret value the caller passes is replaced with
 * `[redacted]` in the details, the summary and any error text), then capped
 * at 8 KB.
 *
 * `summary()` walks the check definitions, not the stored rows, so a check
 * with no result yet is a grey card, and applies the stale rule. No SQL here
 * (rule 13); every instant is passed in (rule 27).
 */

import {
  HEALTH_APP_TIMEOUTS_FOR_RED,
  HEALTH_COMPACT_AFTER_MINUTES,
  HEALTH_COMPACT_COARSE_AFTER_HOURS,
  HEALTH_COMPACT_COARSE_MINUTES,
  HEALTH_COMPACT_FINE_MINUTES,
  HEALTH_CHECKS,
  HEALTH_HISTORY_MAX_DAYS,
  HEALTH_INTERVAL_MINUTES,
  HEALTH_MANUAL_RUN_COOLDOWN_SECONDS,
  HEALTH_PROBE_TIMEOUT_MS,
  HEALTH_RETENTION_DAYS,
  HEALTH_TREND_DAYS,
  buildHealthTrends,
  getHealthCheckDefinition,
  gradeHealthCheck,
  isHealthResultStale,
  overallHealthStatus,
  type GradeResult,
  type HealthCheckId,
  type HealthCheckTrend,
  type HealthCheckTrigger,
  type HealthCheckView,
  type HealthHistoryEntry,
  type HealthProbeValueMap,
  type HealthStatus,
  type PlatformHealthSummary,
} from "../constants/platformHealth.js";
import { HEALTH_ALERT_LOOKBACK, type HealthAlertSample } from "../constants/healthAlerts.js";
import {
  getHealthCheckResultRepository,
  type HealthCheckResultRepository,
  type HealthCheckResultRow,
  type HealthResultMerge,
} from "../repositories/HealthCheckResultRepository.js";
import { createChildLogger } from "../utils/logger.js";

const healthLogger = createChildLogger({ module: "platform-health" });

/** The repository surface this service uses (a fake in tests). */
export type HealthResultStore = Pick<
  HealthCheckResultRepository,
  "insert" | "history" | "recent" | "pruneBefore" | "trendRowsSince" | "rowsBetween" | "applyMerges"
>;

export type HealthProbeErrorKind = "not_connected" | "timeout" | "unexpected";

/**
 * Thrown by a probe for a known failure. `not_connected`: its secret is not
 * set (message names it). `unexpected`: non-200 or a shape it does not know.
 * `timeout`: cut by the runner. Any other thrown value is "Check failed".
 */
export class HealthProbeError extends Error {
  constructor(
    public readonly kind: HealthProbeErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "HealthProbeError";
  }
}

export type HealthProbeOutcome<K extends HealthCheckId> =
  | { ok: true; value: HealthProbeValueMap[K]; details?: Record<string, unknown> }
  | { ok: false; error: unknown };

export interface RecordOptions {
  trigger: HealthCheckTrigger;
  durationMs: number;
  /** UTC ISO. */
  now: string;
  /** Every secret value on the server; each is redacted wherever it appears. */
  secretValues: readonly string[];
}

export type ManualRunClaim = { ok: true } | { ok: false; retryAfterSeconds: number };

const DETAILS_MAX_BYTES = 8192;
const SECRET_KEY_PATTERN = /token|secret|key|authorization|password|cookie/i;
const REDACTED = "[redacted]";
/** Shorter values are too likely to collide with ordinary text. */
const MIN_SECRET_LENGTH = 6;

function redact(text: string, secretValues: readonly string[]): string {
  let out = text;
  for (const s of secretValues) {
    if (s.length >= MIN_SECRET_LENGTH && out.includes(s)) out = out.split(s).join(REDACTED);
  }
  return out;
}

/**
 * Drops secret-named keys at any depth and redacts secret values inside
 * every string. Pure; exported for the backend's own guard tests.
 */
export function scrubHealthDetails(input: unknown, secretValues: readonly string[]): unknown {
  if (typeof input === "string") return redact(input, secretValues);
  if (Array.isArray(input)) return input.map((v) => scrubHealthDetails(v, secretValues));
  if (input !== null && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(k)) continue;
      out[k] = scrubHealthDetails(v, secretValues);
    }
    return out;
  }
  return input;
}

function detailsJson(details: unknown, secretValues: readonly string[]): string | null {
  if (details === undefined) return null;
  const json = JSON.stringify(scrubHealthDetails(details, secretValues));
  if (Buffer.byteLength(json, "utf8") <= DETAILS_MAX_BYTES) return json;
  // Keep a preview that, with its wrapper, still fits in the cap.
  let preview = json.slice(0, DETAILS_MAX_BYTES - 200);
  while (Buffer.byteLength(JSON.stringify({ truncated: true, preview }), "utf8") > DETAILS_MAX_BYTES) {
    preview = preview.slice(0, preview.length - 256);
  }
  return JSON.stringify({ truncated: true, preview });
}

function failureKind(error: unknown): HealthProbeErrorKind | "error" {
  return error instanceof HealthProbeError ? error.kind : "error";
}

function failureSummary(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  switch (failureKind(error)) {
    case "not_connected":
      return message;
    case "timeout":
      return `Timed out after ${HEALTH_PROBE_TIMEOUT_MS / 1000} s`;
    case "unexpected":
      return `Unexpected answer — ${message}`;
    default:
      return `Check failed — ${message}`;
  }
}

function rowFailure(row: HealthCheckResultRow): string | null {
  if (!row.details_json) return null;
  try {
    const parsed = JSON.parse(row.details_json) as { failure?: unknown };
    return typeof parsed.failure === "string" ? parsed.failure : null;
  } catch {
    return null;
  }
}

/**
 * The charted figure of one stored row. The Fly machine card grades on the
 * machine count, but its line shows memory %, kept in the row's details.
 */
function trendMetric(checkId: string, value: number | null, details: string | null): number | null {
  if (checkId !== "fly_machine") return value;
  if (!details) return null;
  try {
    const mem = (JSON.parse(details) as { memoryUsedPct?: unknown }).memoryUsedPct;
    return typeof mem === "number" && Number.isFinite(mem) ? mem : null;
  } catch {
    return null;
  }
}

/** `details_json` carrying `metric` as the charted figure (see trendMetric). */
function withTrendMetric(checkId: string, details: string | null, metric: number | null): string | null {
  if (checkId !== "fly_machine" || metric === null) return details;
  let parsed: Record<string, unknown> = {};
  try {
    const p = details ? (JSON.parse(details) as unknown) : {};
    if (p && typeof p === "object" && !Array.isArray(p)) parsed = p as Record<string, unknown>;
  } catch {
    // Unreadable details: keep only the figure.
  }
  return JSON.stringify({ ...parsed, memoryUsedPct: metric });
}

const maxOf = (xs: Array<number | null>): number | null =>
  xs.reduce<number | null>((m, x) => (x === null ? m : m === null ? x : Math.max(m, x)), null);
const minOf = (xs: Array<number | null>): number | null =>
  xs.reduce<number | null>((m, x) => (x === null ? m : m === null ? x : Math.min(m, x)), null);

/**
 * The merges for one check's rows (oldest first): neighbours with the same
 * status and failure kind in the same block (15 minutes up to a day old,
 * 4 hours after) become one row. Manual runs are never merged. Pure.
 */
export function planHealthMerges(
  checkId: string,
  rows: readonly HealthCheckResultRow[],
  now: string,
): HealthResultMerge[] {
  const coarseBefore = Date.parse(now) - HEALTH_COMPACT_COARSE_AFTER_HOURS * 3_600_000;
  const keyOf = (r: HealthCheckResultRow): string | null => {
    if (r.trigger !== "schedule") return null;
    const ms = Date.parse(r.checked_at);
    const size = (ms < coarseBefore ? HEALTH_COMPACT_COARSE_MINUTES : HEALTH_COMPACT_FINE_MINUTES) * 60_000;
    const start = Date.parse(r.first_checked_at ?? r.checked_at);
    return `${size}:${Math.floor(start / size)}:${r.status}:${rowFailure(r) ?? ""}`;
  };

  const merges: HealthResultMerge[] = [];
  let run: HealthCheckResultRow[] = [];
  let runKey: string | null = null;
  const flush = () => {
    if (run.length > 1) {
      const last = run[run.length - 1]!;
      const metrics = run.map((r) => trendMetric(checkId, r.value, r.details_json));
      merges.push({
        ids: run.map((r) => r.id),
        status: last.status,
        value: maxOf(run.map((r) => r.value)),
        valueMin: minOf(run.map((r) => r.value_min ?? r.value)),
        summary: last.summary,
        detailsJson: withTrendMetric(checkId, last.details_json, maxOf(metrics)),
        durationMs: Math.max(...run.map((r) => r.duration_ms)),
        sampleCount: run.reduce((n, r) => n + r.sample_count, 0),
        firstCheckedAt: run[0]!.first_checked_at ?? run[0]!.checked_at,
        checkedAt: last.checked_at,
      });
    }
    run = [];
    runKey = null;
  };
  for (const r of rows) {
    const key = keyOf(r);
    if (key === null || key !== runKey) flush();
    if (key === null) continue;
    run.push(r);
    runKey = key;
  }
  flush();
  return merges;
}

export class PlatformHealthService {
  /** Last manual run per check (ms). One machine, so memory is enough. */
  private readonly lastManualRun = new Map<HealthCheckId, number>();

  constructor(private readonly store: HealthResultStore) {}

  /** Grades (or greys) one probe outcome, stores it, returns the card. */
  record<K extends HealthCheckId>(
    checkId: K,
    outcome: HealthProbeOutcome<K>,
    opts: RecordOptions,
  ): HealthCheckView {
    let graded: GradeResult;
    let details: unknown;
    if (outcome.ok) {
      try {
        graded = gradeHealthCheck(checkId, outcome.value);
      } catch (error) {
        // A probe value of the wrong shape — never guessed as green.
        healthLogger.warn({ checkId, error }, "health grade failed");
        graded = { status: "grey", value: null, summary: "Unexpected answer — could not be graded" };
      }
      details = outcome.details;
    } else {
      const kind = failureKind(outcome.error);
      graded = { status: "grey", value: null, summary: failureSummary(outcome.error) };
      details = { failure: kind };
      if (checkId === "app" && kind === "timeout") {
        const previous = this.store.recent(checkId, HEALTH_APP_TIMEOUTS_FOR_RED - 1);
        if (
          previous.length === HEALTH_APP_TIMEOUTS_FOR_RED - 1 &&
          previous.every((r) => rowFailure(r) === "timeout")
        ) {
          graded = {
            status: "red",
            value: null,
            summary: `Timed out ${HEALTH_APP_TIMEOUTS_FOR_RED} times in a row`,
          };
        }
      }
      if (kind === "error" || kind === "unexpected") {
        healthLogger.warn(
          { checkId, reason: redact(graded.summary, opts.secretValues) },
          "health check failed",
        );
      }
    }

    const summary = redact(graded.summary, opts.secretValues);
    this.store.insert({
      checkId,
      status: graded.status,
      value: graded.value,
      summary,
      detailsJson: detailsJson(details, opts.secretValues),
      trigger: opts.trigger,
      durationMs: Math.max(0, Math.round(opts.durationMs)),
      checkedAt: opts.now,
    });
    return this.view(checkId, { status: graded.status, value: graded.value, summary, checkedAt: opts.now }, opts.now);
  }

  /** Every check's card (definitions order) and the overall line. */
  summary(now: string): PlatformHealthSummary {
    // One indexed lookup per check (10 in all). A single "latest per
    // check" query had to scan the whole table: ~25 ms at 30 days of rows,
    // against ~0.1 ms this way (measured 2026-12-06, PROGRESS.md).
    const checks = HEALTH_CHECKS.map((def) => {
      const row = this.store.recent(def.id, 1)[0];
      return this.view(
        def.id,
        row
          ? { status: row.status, value: row.value, summary: row.summary, checkedAt: row.checked_at }
          : null,
        now,
      );
    });
    const shown = checks.map((c) => c.shownStatus);
    return {
      overall: {
        status: overallHealthStatus(shown),
        attention: shown.filter((s) => s === "red" || s === "amber").length,
      },
      checks,
    };
  }

  /** One check's results, newest first, over at most 7 days. */
  history(checkId: HealthCheckId, days: number, now: string): HealthHistoryEntry[] {
    const d = Number.isFinite(days)
      ? Math.min(HEALTH_HISTORY_MAX_DAYS, Math.max(1, Math.floor(days)))
      : HEALTH_HISTORY_MAX_DAYS;
    const since = new Date(Date.parse(now) - d * 86_400_000).toISOString();
    return this.store.history(checkId, since).map((r) => ({
      checkedAt: r.checked_at,
      status: r.status,
      value: r.value,
      summary: r.summary,
      trigger: r.trigger,
      sampleCount: r.sample_count,
      firstCheckedAt: r.first_checked_at,
      valueMin: r.value_min,
    }));
  }

  /** The Analytics charts: every card's 7-day strip, healthy share and 24-hour line. */
  trends(now: string): HealthCheckTrend[] {
    const since = new Date(Date.parse(now) - HEALTH_TREND_DAYS * 86_400_000).toISOString();
    const rows = this.store.trendRowsSince(since).map((r) => ({
      checkId: r.check_id,
      status: r.status,
      metric: trendMetric(r.check_id, r.value, r.details_json),
      checkedAt: r.checked_at,
      sampleCount: r.sample_count,
      firstCheckedAt: r.first_checked_at,
    }));
    return buildHealthTrends(rows, now);
  }

  /** One check's latest stored results, newest first, for the phone alerts. */
  alertSamples(checkId: HealthCheckId): HealthAlertSample[] {
    return this.store.recent(checkId, HEALTH_ALERT_LOOKBACK).map((r) => ({
      status: r.status,
      trigger: r.trigger,
      sampleCount: r.sample_count,
      summary: r.summary,
    }));
  }

  /**
   * Merges the fast checks' results older than an hour (see
   * planHealthMerges); returns how many rows it removed. Running it again
   * at once changes nothing.
   */
  compact(now: string): number {
    const nowMs = Date.parse(now);
    const since = new Date(nowMs - HEALTH_RETENTION_DAYS * 86_400_000).toISOString();
    const before = new Date(nowMs - HEALTH_COMPACT_AFTER_MINUTES * 60_000).toISOString();
    let removed = 0;
    for (const def of HEALTH_CHECKS) {
      if (def.interval !== "fast") continue;
      const merges = planHealthMerges(def.id, this.store.rowsBetween(def.id, since, before), now);
      this.store.applyMerges(merges);
      removed += merges.reduce((n, m) => n + m.ids.length - 1, 0);
    }
    return removed;
  }

  /** Deletes results older than 30 days; returns how many. */
  prune(now: string): number {
    const before = new Date(Date.parse(now) - HEALTH_RETENTION_DAYS * 86_400_000).toISOString();
    return this.store.pruneBefore(before);
  }

  /**
   * "Check now" at most once per minute per check (FR-010). Claims the slot
   * when allowed; otherwise says how many seconds remain.
   */
  claimManualRun(checkId: HealthCheckId, now: string): ManualRunClaim {
    const nowMs = Date.parse(now);
    const last = this.lastManualRun.get(checkId);
    const cooldownMs = HEALTH_MANUAL_RUN_COOLDOWN_SECONDS * 1000;
    if (last !== undefined && nowMs - last < cooldownMs) {
      return { ok: false, retryAfterSeconds: Math.ceil((cooldownMs - (nowMs - last)) / 1000) };
    }
    this.lastManualRun.set(checkId, nowMs);
    return { ok: true };
  }

  private view(
    checkId: HealthCheckId,
    result: { status: HealthStatus; value: number | null; summary: string; checkedAt: string } | null,
    now: string,
  ): HealthCheckView {
    const def = getHealthCheckDefinition(checkId);
    const base = {
      id: def.id,
      label: def.label,
      service: def.service,
      intervalMinutes: HEALTH_INTERVAL_MINUTES[def.interval],
      link: def.link,
    };
    if (!result) {
      return {
        ...base,
        status: "grey",
        shownStatus: "grey",
        stale: false,
        value: null,
        summary: "No result yet",
        checkedAt: null,
      };
    }
    const stale = isHealthResultStale(result.checkedAt, def.interval, now);
    return {
      ...base,
      status: result.status,
      shownStatus: stale ? "grey" : result.status,
      stale,
      value: result.value,
      summary: result.summary,
      checkedAt: result.checkedAt,
    };
  }
}

let instance: PlatformHealthService | null = null;

export function getPlatformHealthService(): PlatformHealthService {
  if (!instance) instance = new PlatformHealthService(getHealthCheckResultRepository());
  return instance;
}

export function resetPlatformHealthService(): void {
  instance = null;
}
