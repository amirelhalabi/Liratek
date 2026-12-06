/**
 * LIRA-412 follow-up — WhatsApp alerts (owner 2026-12-06: red AND amber,
 * plus "back to healthy"). The decision is pure and lives here; the sender
 * and the timer are the backend's.
 *
 * Rules pinned:
 *  - a fast (5-minute) check must hold a new status for 2 rounds; a daily
 *    check alerts on one result;
 *  - grey (no answer / not connected) and manual "Check now" never alert;
 *  - one message per change, never repeated, also across a restart;
 *  - a merged (compacted) row counts as confirmed on its own;
 *  - a failed send is retried on the next round;
 *  - after a message, a check is quiet for 30 minutes; a change that is
 *    still true afterwards is sent then, a flap that undid itself is not.
 */
import {
  HEALTH_ALERT_COOLDOWN_MINUTES,
  HealthAlertTracker,
  formatHealthAlert,
  type HealthAlertSample,
} from "../healthAlerts";

const MIN = 60_000;

/** Newest first, like the store returns them. */
const s = (
  status: HealthAlertSample["status"],
  over: Partial<HealthAlertSample> = {},
): HealthAlertSample => ({
  status,
  trigger: "schedule",
  sampleCount: 1,
  summary: `${status} summary`,
  ...over,
});

/**
 * Feeds rounds oldest -> newest into a tracker, 5 minutes apart, sending
 * (markSent) whatever it decides. Returns the changes per round.
 */
function play(
  statuses: Array<HealthAlertSample["status"]>,
  opts: { tracker?: HealthAlertTracker; interval?: "fast" | "slow"; history?: HealthAlertSample[]; startMs?: number } = {},
) {
  const tracker = opts.tracker ?? new HealthAlertTracker();
  const history: HealthAlertSample[] = opts.history ? [...opts.history] : [];
  const sent: Array<{ round: number; from: string; to: string }> = [];
  let now = opts.startMs ?? 0;
  statuses.forEach((st, round) => {
    history.unshift(s(st));
    now += 5 * MIN;
    const change = tracker.step("app", opts.interval ?? "fast", history, now);
    if (change) {
      tracker.markSent(change, now);
      sent.push({ round, from: change.from, to: change.to });
    }
  });
  return { sent, tracker, history, now };
}

describe("health alert decision", () => {
  it("a single bad result is not an alert", () => {
    expect(play(["green", "green", "red", "green", "green"]).sent).toEqual([]);
  });

  it("two bad rounds in a row send one message, never repeated", () => {
    const { sent } = play(["green", "green", "red", "red", "red", "red"]);
    expect(sent).toEqual([{ round: 3, from: "green", to: "red" }]);
  });

  it("amber counts too (owner choice)", () => {
    const { sent } = play(["green", "green", "amber", "amber", "amber"]);
    expect(sent).toEqual([{ round: 3, from: "green", to: "amber" }]);
  });

  it("recovers with one 'back to healthy' message", () => {
    const { sent } = play(
      ["green", "green", "red", "red", "red", "red", "red", "red", "red", "green", "green", "green"],
    );
    expect(sent).toEqual([
      { round: 3, from: "green", to: "red" },
      { round: 10, from: "red", to: "green" },
    ]);
  });

  it("a long problem merged into one stored row still gets its recovery message", () => {
    // After compaction a red run of an hour is one row standing for 12 checks.
    const history = [s("red", { sampleCount: 12 }), s("green", { sampleCount: 3 })];
    const tracker = new HealthAlertTracker();
    // The tracker was live during the outage and sent the red alert.
    tracker.markSent({ checkId: "app", from: "green", to: "red", summary: "" }, 0);
    const { sent } = play(["green", "green", "green"], { tracker, history, startMs: 2 * 60 * MIN });
    expect(sent).toEqual([{ round: 1, from: "red", to: "green" }]);
  });

  it("a restart in the middle of a problem sends nothing again", () => {
    const first = play(["green", "green", "red", "red", "red"]);
    expect(first.sent).toHaveLength(1);
    // New process, same stored history.
    const again = play(["red", "red"], { history: first.history, startMs: first.now });
    expect(again.sent).toEqual([]);
  });

  it("a restart with merged rows only (no fresh pair) sends nothing", () => {
    const history = [s("red", { sampleCount: 6 }), s("green", { sampleCount: 40 })];
    const { sent } = play(["red"], { history });
    expect(sent).toEqual([]);
  });

  it("grey and manual results are ignored", () => {
    const tracker = new HealthAlertTracker();
    const history = [
      s("red", { trigger: "manual" }),
      s("grey"),
      s("grey"),
      s("green"),
      s("green"),
    ];
    expect(tracker.step("app", "fast", history, 0)).toBeNull();
  });

  it("a daily check alerts on one result", () => {
    const { sent } = play(["green", "amber"], { interval: "slow" });
    expect(sent).toEqual([{ round: 1, from: "green", to: "amber" }]);
  });

  it("a failed send is tried again on the next round", () => {
    const tracker = new HealthAlertTracker();
    const history: HealthAlertSample[] = [];
    const decided: string[] = [];
    let now = 0;
    for (const st of ["green", "green", "red", "red", "red"] as const) {
      history.unshift(s(st));
      now += 5 * MIN;
      const change = tracker.step("app", "fast", history, now);
      if (change) decided.push(`${change.from}->${change.to}`); // never markSent: send failed
    }
    expect(decided).toEqual(["green->red", "green->red"]);
  });

  it("stays quiet for 30 minutes after a message; a flap that undid itself sends nothing", () => {
    expect(HEALTH_ALERT_COOLDOWN_MINUTES).toBe(30);
    // red confirmed at round 3, green confirmed at round 5 (10 min later),
    // red again at round 7: all inside the quiet time -> only the first.
    const { sent } = play(["green", "green", "red", "red", "green", "green", "red", "red", "red", "red", "red", "red", "red"]);
    expect(sent).toEqual([{ round: 3, from: "green", to: "red" }]);
  });

  it("a change still true after the quiet time is sent then", () => {
    const { sent } = play(["green", "green", "red", "red", "green", "green", "green", "green", "green", "green", "green"]);
    expect(sent).toEqual([
      { round: 3, from: "green", to: "red" },
      // 30 min after round 3's message (rounds are 5 min apart)
      { round: 9, from: "red", to: "green" },
    ]);
  });

  it("carries the newest result's text", () => {
    const tracker = new HealthAlertTracker();
    const history = [
      s("red", { summary: "Backups 95 min behind" }),
      s("red"),
      s("green"),
      s("green"),
    ];
    expect(tracker.step("backups", "fast", history, 0)).toEqual({
      checkId: "backups",
      from: "green",
      to: "red",
      summary: "Backups 95 min behind",
    });
  });
});

describe("formatHealthAlert", () => {
  const label = (id: string) => (id === "backups" ? "Backups" : "LiraTek app");

  it("one line per change, joined for a single message", () => {
    expect(
      formatHealthAlert(
        [
          { checkId: "backups", from: "green", to: "red", summary: "Backups 95 min behind" },
          { checkId: "app", from: "amber", to: "green", summary: "Up — 300 ms" },
        ],
        label,
      ),
    ).toBe("Backups: Healthy → Problem — Backups 95 min behind | LiraTek app: back to Healthy");
  });

  it("never carries a newline, a tab or long runs of spaces, and stays short", () => {
    const text = formatHealthAlert(
      [{ checkId: "backups", from: "green", to: "amber", summary: "a\nb\tc      d" + "x".repeat(2000) }],
      label,
    );
    expect(text).not.toMatch(/[\n\t]| {2,}/);
    expect(text.length).toBeLessThanOrEqual(900);
    expect(text.startsWith("Backups: Healthy → Warning — a b c d")).toBe(true);
  });
});
