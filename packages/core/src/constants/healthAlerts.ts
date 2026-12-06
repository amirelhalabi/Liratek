/**
 * LIRA-412 follow-up — phone alerts for the superadmin health checks (owner
 * 2026-12-06: WhatsApp, for red AND amber, plus "back to healthy").
 *
 * Pure decision only: which status change deserves a message. The sender
 * (WhatsApp Cloud API) and the timer live in the backend. Browser-safe: no
 * Node built-ins (rule 29).
 *
 * Rules:
 *  - grey (no answer / not connected / stale) and manual "Check now" results
 *    never alert; they are skipped as if they were not there;
 *  - a fast (5-minute) check must show a status twice in a row before it
 *    counts ("confirmed"), so one bad answer is not a message; a merged
 *    (compacted) row stands for several checks and is confirmed on its own;
 *    a daily check is confirmed by one result;
 *  - one message per change: the tracker remembers what it last told the
 *    owner, and after a restart it starts from the stored history's own
 *    confirmed status, so it never repeats a message it may have sent;
 *  - a send that failed is not marked sent, so the next round tries again;
 *  - after a message a check is quiet for 30 minutes; a change still true
 *    afterwards is sent then, a flap that undid itself is never sent.
 */
import type {
  HealthCheckInterval,
  HealthCheckTrigger,
  HealthStatus,
} from "./platformHealth.js";

/** Quiet time per check after a message. */
export const HEALTH_ALERT_COOLDOWN_MINUTES = 30;
/** Results read back per check to find the last confirmed status. */
export const HEALTH_ALERT_LOOKBACK = 50;
/** WhatsApp template parameters are capped; stay well under. */
export const HEALTH_ALERT_MAX_CHARS = 900;

export type HealthAlertLevel = Exclude<HealthStatus, "grey">;

/** One stored result, newest first. */
export interface HealthAlertSample {
  status: HealthStatus;
  trigger: HealthCheckTrigger;
  /** How many checks the stored row stands for (merged rows > 1). */
  sampleCount: number;
  summary: string;
}

export interface HealthAlertChange {
  checkId: string;
  from: HealthAlertLevel;
  to: HealthAlertLevel;
  /** The newest result's text. */
  summary: string;
}

const alertable = (s: HealthAlertSample): boolean =>
  s.trigger === "schedule" && s.status !== "grey";

/** Confirmed status at position i of the filtered list, or null. */
function confirmedAt(
  list: readonly HealthAlertSample[],
  i: number,
  interval: HealthCheckInterval,
): HealthAlertLevel | null {
  const row = list[i];
  if (!row) return null;
  const status = row.status as HealthAlertLevel;
  if (interval === "slow" || row.sampleCount >= 2) return status;
  return list[i + 1]?.status === status ? status : null;
}

export class HealthAlertTracker {
  /** What the owner was last told (or the baseline found at start). */
  private readonly known = new Map<string, { status: HealthAlertLevel; at: number }>();

  constructor(private readonly cooldownMs = HEALTH_ALERT_COOLDOWN_MINUTES * 60_000) {}

  /**
   * Decides on one check after a round. `newestFirst` is its stored results,
   * newest first (`HEALTH_ALERT_LOOKBACK` is plenty). Returns the change to
   * send, or null. Call `markSent` only once the message went out.
   */
  step(
    checkId: string,
    interval: HealthCheckInterval,
    newestFirst: readonly HealthAlertSample[],
    nowMs: number,
  ): HealthAlertChange | null {
    const list = newestFirst.filter(alertable);
    const current = confirmedAt(list, 0, interval);
    if (current === null) return null;

    let known = this.known.get(checkId);
    if (!known) {
      // First look since start: the stored history's own last confirmed
      // status before this one is what the owner was last told.
      let previous: HealthAlertLevel | null = null;
      for (let k = 1; k < list.length && previous === null; k++) {
        previous = confirmedAt(list, k, interval);
      }
      known = { status: previous ?? current, at: Number.NEGATIVE_INFINITY };
      this.known.set(checkId, known);
    }

    if (current === known.status) return null;
    if (nowMs - known.at < this.cooldownMs) return null;
    return { checkId, from: known.status, to: current, summary: list[0]!.summary };
  }

  markSent(change: HealthAlertChange, nowMs: number): void {
    this.known.set(change.checkId, { status: change.to, at: nowMs });
  }
}

const STATUS_WORD: Record<HealthAlertLevel, string> = {
  green: "Healthy",
  amber: "Warning",
  red: "Problem",
};

/** One line, safe as a WhatsApp template parameter (no newline/tab/long spaces). */
export function formatHealthAlert(
  changes: readonly HealthAlertChange[],
  labelOf: (checkId: string) => string,
): string {
  const text = changes
    .map((c) =>
      c.to === "green"
        ? `${labelOf(c.checkId)}: back to ${STATUS_WORD.green}`
        : `${labelOf(c.checkId)}: ${STATUS_WORD[c.from]} → ${STATUS_WORD[c.to]} — ${c.summary}`,
    )
    .join(" | ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length <= HEALTH_ALERT_MAX_CHARS
    ? text
    : `${text.slice(0, HEALTH_ALERT_MAX_CHARS - 1)}…`;
}

/** The last message the server tried to send (alert or test). */
export interface HealthAlertLastSend {
  kind: "alert" | "test";
  at: string;
  ok: boolean;
  error: string | null;
}

/**
 * What the Analytics page shows about phone alerts. Never the token; only
 * the number's last 4 digits. `missing` names the server settings not set.
 */
export interface HealthAlertStatus {
  state: "off" | "partial" | "on";
  missing: string[];
  toLast4: string | null;
  template: string | null;
  lastSend: HealthAlertLastSend | null;
}
