/**
 * LIRA-412 phase 2 — Cloudflare R2 cost fetcher on fixture answers. No
 * network: fetch is injected. Usage comes from the GraphQL Analytics API;
 * the money math is core's `estimateR2Month`.
 */
import { HealthProbeError, estimateR2Month } from "@liratek/core";
import { createCloudflareCostFetcher } from "../cloudflare";
import type { FetchFn, ProbeContext } from "../../types";

const NOW_ISO = "2026-12-06T10:00:00.000Z";
const NOW = Date.parse(NOW_ISO);
const GRAPHQL = "https://api.cloudflare.com/client/v4/graphql";
const ENV = {
  CLOUDFLARE_ANALYTICS_TOKEN: "cf-sentinel-token-abcdef",
  CLOUDFLARE_ACCOUNT_ID: "acct-123",
};

interface Call {
  url: string;
  headers: Record<string, string>;
  method: string;
  body: string;
}

function fakeFetch(status: number, body: unknown, calls: Call[] = []): FetchFn {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({
      url,
      headers,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response(
      typeof body === "string" ? body : JSON.stringify(body),
      { status },
    );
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

const GB = 1e9;

/** 2 days × 2 storage buckets (newest first), 3 action types. */
function answer() {
  return {
    data: {
      viewer: {
        accounts: [
          {
            r2StorageAdaptiveGroups: [
              {
                max: {
                  payloadSize: 30 * GB,
                  metadataSize: 0.5 * GB,
                  objectCount: 10,
                },
                dimensions: { datetime: "2026-12-02T12:00:00Z" },
              },
              {
                max: {
                  payloadSize: 31 * GB,
                  metadataSize: 1 * GB,
                  objectCount: 11,
                },
                dimensions: { datetime: "2026-12-02T06:00:00Z" },
              },
              {
                max: { payloadSize: 20 * GB, metadataSize: 0, objectCount: 8 },
                dimensions: { datetime: "2026-12-01T18:00:00Z" },
              },
              {
                max: { payloadSize: 18 * GB, metadataSize: 0, objectCount: 7 },
                dimensions: { datetime: "2026-12-01T00:00:00Z" },
              },
            ],
            r2OperationsAdaptiveGroups: [
              {
                sum: { requests: 1_500_000 },
                dimensions: { actionType: "PutObject" },
              },
              {
                sum: { requests: 600_000 },
                dimensions: { actionType: "ListObjects" },
              },
              {
                sum: { requests: 12_000_000 },
                dimensions: { actionType: "GetObject" },
              },
              {
                sum: { requests: 900_000 },
                dimensions: { actionType: "DeleteObject" },
              },
            ],
          },
        ],
      },
    },
    errors: null,
  };
}

describe("cloudflare cost fetcher", () => {
  it("POSTs one GraphQL request with the token, account tag and month window", async () => {
    const calls: Call[] = [];
    await createCloudflareCostFetcher()(ctx(fakeFetch(200, answer(), calls)));
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.url).toBe(GRAPHQL);
    expect(c.method).toBe("POST");
    expect(c.headers.authorization).toBe("Bearer cf-sentinel-token-abcdef");
    expect(c.headers["content-type"]).toBe("application/json");
    const body = JSON.parse(c.body) as {
      query: string;
      variables: Record<string, unknown>;
    };
    expect(body.query).toContain("r2StorageAdaptiveGroups");
    expect(body.query).toContain("r2OperationsAdaptiveGroups");
    expect(body.variables).toMatchObject({
      accountTag: "acct-123",
      start: "2026-12-01T00:00:00.000Z",
      end: NOW_ISO,
    });
  });

  it("turns daily peaks, the newest size and Class A/B sums into core's estimate", async () => {
    const r = await createCloudflareCostFetcher()(
      ctx(fakeFetch(200, answer())),
    );
    // Day 1 peak 20 GB, day 2 peak 32 GB; newest row 30.5 GB; deletes are free.
    const expected = estimateR2Month(
      {
        dailyPeakGb: [20, 32],
        currentGb: 30.5,
        classA: 2_100_000,
        classB: 12_000_000,
      },
      NOW_ISO,
    );
    expect(r.monthToDateUsd).toBe(expected.monthToDateUsd);
    expect(r.projectedUsd).toBe(expected.projectedUsd);
    expect(r.breakdown).toEqual(expected.breakdown);
    // By hand: Class A 2.1M − 1M free = 1.1M → 2 units × $4.50 = $9; Class B
    // 12M − 10M = 2M → 2 × $0.36 = $0.72; storage (20+32)/30 GB-month < 10 free = $0.
    expect(r.monthToDateUsd).toBe(9.72);
    expect(r.note).toBe(
      "Estimate from Cloudflare analytics (not the billing meter); free tier applied.",
    );
  });

  it("GraphQL errors (HTTP 200) are unexpected, with Cloudflare's message", async () => {
    const p = createCloudflareCostFetcher()(
      ctx(
        fakeFetch(200, {
          data: null,
          errors: [{ message: "not authorized for that account" }],
        }),
      ),
    );
    await expect(p).rejects.toBeInstanceOf(HealthProbeError);
    await expect(p).rejects.toMatchObject({
      kind: "unexpected",
      message: "Cloudflare: not authorized for that account",
    });
  });

  it("non-2xx is unexpected HTTP <status>", async () => {
    await expect(
      createCloudflareCostFetcher()(ctx(fakeFetch(403, "nope"))),
    ).rejects.toMatchObject({
      kind: "unexpected",
      message: "HTTP 403",
    });
  });

  it("an answer without account data is unexpected", async () => {
    await expect(
      createCloudflareCostFetcher()(
        ctx(fakeFetch(200, { data: { viewer: { accounts: [] } } })),
      ),
    ).rejects.toMatchObject({
      kind: "unexpected",
      message: "Cloudflare answer has no account data",
    });
  });

  it("a missing token is not_connected and makes no call", async () => {
    const calls: Call[] = [];
    await expect(
      createCloudflareCostFetcher()(
        ctx(fakeFetch(200, answer(), calls), {
          CLOUDFLARE_ACCOUNT_ID: "acct-123",
        }),
      ),
    ).rejects.toMatchObject({ kind: "not_connected" });
    expect(calls).toHaveLength(0);
  });
});
