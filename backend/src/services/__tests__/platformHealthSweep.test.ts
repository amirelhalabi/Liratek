/**
 * LIRA-412 T026 — the health timer: fast checks shortly after boot and
 * every 5 min, slow checks after boot and every 24 h, the 30-day prune with
 * the daily round; timers are unref'd, stop clears them, and a round still
 * running is never started twice.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../../health/platformHealthRunner.js", () => ({
  runPlatformHealthChecks: jest.fn(async () => []),
  // The default for `enabled`: off, so a test that forgets to pass `true`
  // starts nothing (the production default depends on the database mode).
  healthChecksEnabledOnThisServer: () => false,
}));

import {
  HEALTH_SWEEP_BOOT_DELAY_MS,
  HEALTH_SWEEP_COMPACT_MS,
  HEALTH_SWEEP_FAST_MS,
  HEALTH_SWEEP_SLOW_MS,
  startPlatformHealthSweep,
  stopPlatformHealthSweep,
  type HealthSweepDeps,
} from "../platformHealthSweep";

const FAST = ["app", "fly_machine", "fly_volume", "backups", "shop_backups", "vercel", "github_ci"];
const SLOW = ["domain", "google_signin", "shops"];

let calls: Array<{ ids: string[]; trigger: string }>;
let prunes: number;
let compacts: number;
let alerted: string[][];

function deps(run?: HealthSweepDeps["run"]): HealthSweepDeps {
  return {
    run:
      run ??
      (async (ids, trigger) => {
        calls.push({ ids: [...ids], trigger });
        return [];
      }),
    prune: () => {
      prunes++;
      return 0;
    },
    compact: () => {
      compacts++;
      return 0;
    },
    alert: async (ids) => {
      alerted.push([...ids]);
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  jest.useFakeTimers();
  calls = [];
  prunes = 0;
  compacts = 0;
  alerted = [];
});

afterEach(() => {
  stopPlatformHealthSweep();
  jest.useRealTimers();
});

it("uses a 5 min fast interval, a 24 h slow interval and a short boot delay", () => {
  expect(HEALTH_SWEEP_FAST_MS).toBe(5 * 60_000);
  expect(HEALTH_SWEEP_SLOW_MS).toBe(24 * 60 * 60_000);
  expect(HEALTH_SWEEP_BOOT_DELAY_MS).toBeGreaterThan(0);
  expect(HEALTH_SWEEP_BOOT_DELAY_MS).toBeLessThanOrEqual(60_000);
});

it("runs fast + slow + prune after the boot delay, then on their own intervals", async () => {
  startPlatformHealthSweep(deps(), true);
  expect(calls).toEqual([]);

  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_BOOT_DELAY_MS);
  await flush();
  expect(calls).toEqual([
    { ids: FAST, trigger: "schedule" },
    { ids: SLOW, trigger: "schedule" },
  ]);
  expect(prunes).toBe(1);

  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_FAST_MS);
  await flush();
  expect(calls.filter((c) => c.ids[0] === "app")).toHaveLength(2);
  expect(calls.filter((c) => c.ids[0] === "domain")).toHaveLength(1);

  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_SLOW_MS);
  await flush();
  expect(calls.filter((c) => c.ids[0] === "domain")).toHaveLength(2);
  expect(prunes).toBe(2);
});

it("unrefs every timer", () => {
  const made: Array<{ hasRef: () => boolean }> = [];
  const realSetTimeout = global.setTimeout;
  const realSetInterval = global.setInterval;
  const st = jest.spyOn(global, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
    const t = realSetTimeout(fn, ms);
    made.push(t as unknown as { hasRef: () => boolean });
    return t;
  }) as typeof setTimeout);
  const si = jest.spyOn(global, "setInterval").mockImplementation(((fn: () => void, ms?: number) => {
    const t = realSetInterval(fn, ms);
    made.push(t as unknown as { hasRef: () => boolean });
    return t;
  }) as typeof setInterval);
  startPlatformHealthSweep(deps(), true);
  expect(made.length).toBeGreaterThanOrEqual(3);
  for (const t of made) expect(t.hasRef()).toBe(false);
  st.mockRestore();
  si.mockRestore();
});

it("stop clears the timers", async () => {
  startPlatformHealthSweep(deps(), true);
  stopPlatformHealthSweep();
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_SLOW_MS * 2);
  await flush();
  expect(calls).toEqual([]);
  expect(prunes).toBe(0);
});

it("does nothing at all when health checks are off on this server", async () => {
  startPlatformHealthSweep(deps(), false);
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_BOOT_DELAY_MS + HEALTH_SWEEP_SLOW_MS);
  await flush();
  expect(calls).toEqual([]);
  expect(prunes).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
});

it("never starts a fast round while the previous one is still running", async () => {
  let started = 0;
  startPlatformHealthSweep(
    deps((ids) => {
      if (ids[0] === "app") started++;
      return new Promise(() => undefined);
    }),
    true,
  );
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_BOOT_DELAY_MS + HEALTH_SWEEP_FAST_MS * 3);
  await flush();
  expect(started).toBe(1);
});

it("merges old results after the boot delay and then every hour", async () => {
  expect(HEALTH_SWEEP_COMPACT_MS).toBe(60 * 60_000);
  startPlatformHealthSweep(deps(), true);
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_BOOT_DELAY_MS);
  await flush();
  expect(compacts).toBe(1);
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_COMPACT_MS);
  await flush();
  expect(compacts).toBe(2);
  stopPlatformHealthSweep();
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_COMPACT_MS * 3);
  expect(compacts).toBe(2);
});

it("a failed merge never stops the checks", async () => {
  const d = deps();
  d.compact = () => {
    throw new Error("db busy");
  };
  startPlatformHealthSweep(d, true);
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_BOOT_DELAY_MS + HEALTH_SWEEP_COMPACT_MS);
  await flush();
  expect(calls.filter((c) => c.ids[0] === "app").length).toBeGreaterThanOrEqual(2);
});

it("after every round, the round's checks go to the phone alerts", async () => {
  startPlatformHealthSweep(deps(), true);
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_BOOT_DELAY_MS);
  await flush();
  expect(alerted).toEqual([FAST, SLOW]);
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_FAST_MS);
  await flush();
  expect(alerted).toEqual([FAST, SLOW, FAST]);
});

it("a failing alert never stops the checks", async () => {
  const d = deps();
  d.alert = async () => {
    throw new Error("whatsapp down");
  };
  startPlatformHealthSweep(d, true);
  await jest.advanceTimersByTimeAsync(HEALTH_SWEEP_BOOT_DELAY_MS + HEALTH_SWEEP_FAST_MS);
  await flush();
  expect(calls.filter((c) => c.ids[0] === "app")).toHaveLength(2);
});
