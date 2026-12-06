/**
 * LIRA-412 phase 2 — Vercel cost fetcher on fixture answers. No network:
 * fetch is injected. Billed charges come back as FOCUS JSONL (not JSON).
 */
import { HealthProbeError } from "@liratek/core";
import { createVercelCostFetcher } from "../vercel";
import type { FetchFn, ProbeContext } from "../../types";

const NOW = "2026-12-06T10:00:00.000Z";
const TOKEN = "vercel-sentinel-token-abcdef";
const ENV = { VERCEL_TOKEN: TOKEN, VERCEL_TEAM_ID: "team_123" };
const CHARGES = "https://api.vercel.com/v1/billing/charges";

interface Call {
  url: string;
  headers: Record<string, string>;
  method: string;
}

/** Routes by URL prefix → [status, body]. Records every call. */
function fakeFetch(
  routes: Record<string, [number, string]>,
  calls: Call[] = [],
): FetchFn {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url, headers, method: init?.method ?? "GET" });
    const hit = Object.keys(routes).find((p) => url.startsWith(p));
    if (!hit) throw new TypeError("fetch failed");
    const [status, body] = routes[hit]!;
    return new Response(body, {
      status,
      headers: { "Content-Type": "application/jsonl" },
    });
  };
}

function ctx(fetch: FetchFn, env: Record<string, string> = ENV): ProbeContext {
  return {
    fetch,
    env,
    now: () => new Date(NOW),
    signal: new AbortController().signal,
  };
}

const JSONL = [
  JSON.stringify({
    BilledCost: 12.5,
    ChargeDescription: "Pro plan",
    BillingCurrency: "USD",
  }),
  JSON.stringify({
    BilledCost: "1.25",
    ChargeDescription: "Function invocations",
    BillingCurrency: "USD",
  }),
  JSON.stringify({
    BilledCost: 0.75,
    ChargeDescription: "Function invocations",
    BillingCurrency: "USD",
  }),
  "",
].join("\n");

describe("vercel cost fetcher", () => {
  it("GETs /v1/billing/charges for the team from the month start to now, with the token", async () => {
    const calls: Call[] = [];
    await createVercelCostFetcher()(
      ctx(fakeFetch({ [CHARGES]: [200, JSONL] }, calls)),
    );
    expect(calls).toHaveLength(1);
    const u = new URL(calls[0]!.url);
    expect(`${u.origin}${u.pathname}`).toBe(CHARGES);
    expect(u.searchParams.get("teamId")).toBe("team_123");
    expect(u.searchParams.get("from")).toBe("2026-12-01T00:00:00.000Z");
    expect(u.searchParams.get("to")).toBe(NOW);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]!.headers["user-agent"]).toMatch(/LiraTek-HealthCheck/);
  });

  it("sums the JSONL charges per product, largest first, with no projection", async () => {
    const r = await createVercelCostFetcher()(
      ctx(fakeFetch({ [CHARGES]: [200, JSONL] })),
    );
    expect(r.monthToDateUsd).toBe(14.5);
    expect(r.breakdown).toEqual([
      { label: "Pro plan", usd: 12.5 },
      { label: "Function invocations", usd: 2 },
    ]);
    expect(r.projectedUsd).toBeNull();
    expect(r.note).toBe(
      "Billed amounts from Vercel; today's usage may not be in yet.",
    );
  });

  it("an empty body is $0 billed", async () => {
    const r = await createVercelCostFetcher()(
      ctx(fakeFetch({ [CHARGES]: [200, ""] })),
    );
    expect(r.monthToDateUsd).toBe(0);
    expect(r.breakdown).toEqual([]);
  });

  it("403 is unexpected with the role hint and never the token", async () => {
    const err = await createVercelCostFetcher()(
      ctx(fakeFetch({ [CHARGES]: [403, `{"error":"${TOKEN}"}`] })),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HealthProbeError);
    expect((err as HealthProbeError).kind).toBe("unexpected");
    expect((err as HealthProbeError).message).toBe(
      "Vercel refused the billing read (HTTP 403) — the token's owner needs the Owner or Billing role",
    );
    expect((err as HealthProbeError).message).not.toContain(TOKEN);
  });

  it("429 / 5xx are unexpected with the status only", async () => {
    const err = await createVercelCostFetcher()(
      ctx(fakeFetch({ [CHARGES]: [500, TOKEN] })),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HealthProbeError);
    expect((err as HealthProbeError).kind).toBe("unexpected");
    expect((err as HealthProbeError).message).toBe("HTTP 500");
  });

  it("missing VERCEL_TOKEN is not_connected, with no request made", async () => {
    const calls: Call[] = [];
    const err = await createVercelCostFetcher()(
      ctx(fakeFetch({ [CHARGES]: [200, JSONL] }, calls), {
        VERCEL_TEAM_ID: "team_123",
      }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HealthProbeError);
    expect((err as HealthProbeError).kind).toBe("not_connected");
    expect(calls).toHaveLength(0);
  });

  it("no VERCEL_TEAM_ID reads the personal account (no teamId param), like the vercel probe", async () => {
    const calls: Call[] = [];
    await createVercelCostFetcher()(
      ctx(fakeFetch({ [CHARGES]: [200, JSONL] }, calls), {
        VERCEL_TOKEN: TOKEN,
      }),
    );
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]!.url).searchParams.has("teamId")).toBe(false);
  });
});
