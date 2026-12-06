/**
 * LIRA-412 phase 2 — the Fly cost fetcher reads the machine and volume lists
 * with the read-only token and hands them to core's estimate.
 */
import { estimateFlyMonth, type HealthProbeError } from "@liratek/core";
import type { FetchFn, ProbeContext } from "../../types";
import { createFlyCostFetcher } from "../fly";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");

function fakeFetch(
  routes: Record<string, [number, unknown]>,
  calls: string[] = [],
): FetchFn {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(
      `${url} ${new Headers(init?.headers).get("authorization") ?? ""}`,
    );
    const hit = Object.keys(routes).find((p) => url.startsWith(p));
    if (!hit) throw new TypeError("fetch failed");
    const [status, body] = routes[hit]!;
    return new Response(JSON.stringify(body), { status });
  };
}

function ctx(
  fetch: FetchFn,
  env: Record<string, string> = { FLY_API_TOKEN_READONLY: "tok" },
): ProbeContext {
  return {
    fetch,
    env,
    now: () => new Date(NOW),
    signal: new AbortController().signal,
  };
}

const MACHINE = {
  id: "d8962dea53d438",
  state: "started",
  region: "fra",
  created_at: "2026-11-10T09:00:00Z",
  config: { guest: { cpu_kind: "shared", cpus: 1, memory_mb: 1024 } },
};

describe("Fly cost fetcher", () => {
  it("estimates from the machines and volumes of the app", async () => {
    const calls: string[] = [];
    const r = await createFlyCostFetcher()(
      ctx(
        fakeFetch(
          {
            "https://api.machines.dev/v1/apps/liratek-api/machines": [
              200,
              [MACHINE],
            ],
            "https://api.machines.dev/v1/apps/liratek-api/volumes": [
              200,
              [{ id: "vol_1", size_gb: 3, state: "created" }],
            ],
          },
          calls,
        ),
      ),
    );
    const expected = estimateFlyMonth(
      {
        machines: [
          {
            id: MACHINE.id,
            state: "started",
            createdAt: MACHINE.created_at,
            guest: {
              cpuKind: "shared",
              cpus: 1,
              memoryMb: 1024,
              region: "fra",
            },
          },
        ],
        volumes: [{ id: "vol_1", sizeGb: 3 }],
      },
      new Date(NOW).toISOString(),
    );
    expect(r.monthToDateUsd).toBe(expected.monthToDateUsd);
    expect(r.projectedUsd).toBe(expected.projectedUsd);
    // fra 1 GB ≈ 7.72/30 per day × 5.5 days = 1.415 + volume 0.45/30 × 5.5 = 0.0825 → 1.50
    expect(r.monthToDateUsd).toBeCloseTo(1.5, 1);
    expect(r.note).toMatch(/estimate/i);
    expect(calls.every((c) => c.endsWith("Bearer tok"))).toBe(true);
  });

  it("a machine without a readable size is unexpected, never a guessed $0", async () => {
    await expect(
      createFlyCostFetcher()(
        ctx(
          fakeFetch({
            "https://api.machines.dev/v1/apps/liratek-api/machines": [
              200,
              [{ ...MACHINE, config: null }],
            ],
            "https://api.machines.dev/v1/apps/liratek-api/volumes": [200, []],
          }),
        ),
      ),
    ).rejects.toMatchObject({
      kind: "unexpected",
    } satisfies Partial<HealthProbeError>);
  });

  it("no token is not_connected", async () => {
    await expect(
      createFlyCostFetcher()(ctx(fakeFetch({}), {})),
    ).rejects.toMatchObject({ kind: "not_connected" });
  });
});
