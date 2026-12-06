/**
 * LIRA-412 T014–T016, T019–T023 — each probe on fixture answers. No network:
 * fetch, DNS, statfs, /proc/meminfo and the database are injected. Each
 * probe returns raw values only (grading is core's), throws "Not connected
 * — set X" without its secret, and "unexpected" on a non-200 or an unknown
 * shape.
 */
import { HealthProbeError } from "@liratek/core";
import { createAppProbe } from "../probes/app";
import { createFlyMachineProbe } from "../probes/flyMachine";
import { createFlyVolumeProbe } from "../probes/flyVolume";
import { createDomainProbe } from "../probes/domain";
import { createVercelProbe } from "../probes/vercel";
import { createGithubCiProbe } from "../probes/githubCi";
import { createGoogleSigninProbe } from "../probes/googleSignin";
import { createShopsProbe, sqliteUtcMs } from "../probes/shops";
import type { FetchFn, ProbeContext } from "../types";

const NOW = Date.parse("2026-12-06T10:00:00.000Z");

interface Call {
  url: string;
  headers: Record<string, string>;
  method: string;
}

/** Routes by URL prefix → [status, body]. Records every call. */
function fakeFetch(routes: Record<string, [number, unknown]>, calls: Call[] = []): FetchFn {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url, headers, method: init?.method ?? "GET" });
    const hit = Object.keys(routes).find((p) => url.startsWith(p));
    if (!hit) throw new TypeError("fetch failed");
    const [status, body] = routes[hit]!;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
}

function ctx(fetch: FetchFn, env: Record<string, string> = {}, clock: number[] = [NOW]): ProbeContext {
  let i = 0;
  return {
    fetch,
    env,
    now: () => new Date(clock[Math.min(i++, clock.length - 1)]!),
    signal: new AbortController().signal,
  };
}

describe("app (T014; written before its test — not proven failing-first)", () => {
  const deps = { migrationVersions: () => ({ currentVersion: 238, latestVersion: 238 }) };

  it("times GET https://www.liratek.shop/health and reads the migration versions", async () => {
    const calls: Call[] = [];
    const r = await createAppProbe(deps)(
      ctx(fakeFetch({ "https://www.liratek.shop/health": [200, { status: "ok" }] }, calls), {}, [NOW, NOW + 340]),
    );
    expect(r.value).toEqual({ dbOk: true, currentVersion: 238, latestVersion: 238, httpStatus: 200, latencyMs: 340 });
    expect(calls[0]!.url).toBe("https://www.liratek.shop/health");
  });

  it("an unreachable app is httpStatus null; a database error is dbOk false", async () => {
    const r = await createAppProbe({
      migrationVersions: () => {
        throw new Error("SQLITE_BUSY");
      },
    })(ctx(fakeFetch({})));
    expect(r.value).toMatchObject({ dbOk: false, httpStatus: null, latencyMs: null });
  });
});

describe("fly_machine (T015; written before its test — not proven failing-first)", () => {
  const meminfo = "MemTotal:  500000 kB\nMemFree:  10000 kB\nMemAvailable:  300000 kB\n";
  const deps = { readMeminfo: () => meminfo, osMemory: () => ({ total: 100, free: 1 }) };
  const ENV = { FLY_API_TOKEN_READONLY: "fly-sentinel-token-abcdef" };

  it("counts machines and started ones; memory from MemAvailable, not MemFree", async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch(
      {
        "https://api.machines.dev/v1/apps/liratek-api/machines": [
          200,
          [
            { id: "m1", state: "started", region: "fra" },
            { id: "m2", state: "stopped", region: "fra" },
          ],
        ],
      },
      calls,
    );
    const r = await createFlyMachineProbe(deps)(ctx(fetch, ENV));
    expect(r.value).toEqual({ totalMachines: 2, runningMachines: 1, memoryUsedPct: 40 });
    expect(calls[0]!.headers.authorization).toBe("Bearer fly-sentinel-token-abcdef");
  });

  it("falls back to os memory when /proc/meminfo is unreadable", async () => {
    const fetch = fakeFetch({ "https://api.machines.dev/": [200, [{ id: "m1", state: "started" }]] });
    const r = await createFlyMachineProbe({ ...deps, readMeminfo: () => null })(ctx(fetch, ENV));
    expect(r.value.memoryUsedPct).toBe(99);
  });

  it("without the token it is 'Not connected — set FLY_API_TOKEN_READONLY'", async () => {
    await expect(createFlyMachineProbe(deps)(ctx(fakeFetch({})))).rejects.toEqual(
      new HealthProbeError("not_connected", "Not connected — set FLY_API_TOKEN_READONLY"),
    );
  });

  it("a non-200 or a non-array is 'unexpected'", async () => {
    await expect(
      createFlyMachineProbe(deps)(ctx(fakeFetch({ "https://api.machines.dev/": [401, { error: "x" }] }), ENV)),
    ).rejects.toMatchObject({ kind: "unexpected", message: "HTTP 401" });
    await expect(
      createFlyMachineProbe(deps)(ctx(fakeFetch({ "https://api.machines.dev/": [200, { machines: [] }] }), ENV)),
    ).rejects.toMatchObject({ kind: "unexpected" });
  });
});

describe("fly_volume (T016; written before its test — not proven failing-first)", () => {
  it("used % the way df computes it, on the data directory", async () => {
    const dirs: string[] = [];
    const r = await createFlyVolumeProbe({
      dataDir: () => "/data",
      statfs: (d) => {
        dirs.push(d);
        return { blocks: 1000, bfree: 150, bavail: 100, bsize: 4096 };
      },
    })(ctx(fakeFetch({})));
    // used 850 / (850 + 100 available to non-root)
    expect(r.value).toEqual({ usedPct: 89.5 });
    expect(dirs).toEqual(["/data"]);
  });
});

describe("domain (T019)", () => {
  const rdap = {
    events: [
      { eventAction: "registration", eventDate: "2025-01-01T00:00:00Z" },
      { eventAction: "expiration", eventDate: "2027-02-04T10:00:00Z" },
    ],
  };
  const resolveAll = async () => ["76.76.21.21"];

  it("reads days left from RDAP and resolves the expected records", async () => {
    const asked: string[] = [];
    const r = await createDomainProbe({
      resolve: async (h) => {
        asked.push(h);
        return resolveAll();
      },
      sampleTenantSlug: () => "cedar",
    })(ctx(fakeFetch({ "https://rdap.org/domain/liratek.shop": [200, rdap] })));
    expect(r.value).toEqual({ daysLeft: 60, missingRecords: [] });
    expect(asked.sort()).toEqual(["api.liratek.shop", "cedar.liratek.shop", "liratek.shop", "www.liratek.shop"]);
  });

  it("a record that does not resolve is reported missing", async () => {
    const r = await createDomainProbe({
      resolve: async (h) => {
        if (h === "api.liratek.shop") throw Object.assign(new Error("queryA ENOTFOUND"), { code: "ENOTFOUND" });
        if (h === "www.liratek.shop") return [];
        return ["1.2.3.4"];
      },
      sampleTenantSlug: () => null,
    })(ctx(fakeFetch({ "https://rdap.org/": [200, rdap] })));
    expect(r.value.missingRecords).toEqual(["www.liratek.shop", "api.liratek.shop"]);
  });

  // rdap.org answers 403 to Node's default `User-Agent: node` (seen live
  // 2026-12-06), so the lookup must name itself.
  it("sends a named User-Agent to RDAP, not Node's default", async () => {
    const calls: Call[] = [];
    await createDomainProbe({ resolve: resolveAll, sampleTenantSlug: () => null })(
      ctx(fakeFetch({ "https://rdap.org/": [200, rdap] }, calls)),
    );
    const ua = calls.find((c) => c.url.startsWith("https://rdap.org/"))?.headers["user-agent"];
    expect(ua).toMatch(/^LiraTek-HealthCheck\//);
  });

  // rdap.org is a shared public proxy that answered 429 from Fly
  // (2026-12-06), so the probe asks the TLD's own registry, found through
  // IANA's RDAP bootstrap file, and keeps rdap.org only as the fallback.
  it("asks the registry named by IANA's bootstrap, not rdap.org", async () => {
    const calls: Call[] = [];
    const r = await createDomainProbe({ resolve: resolveAll, sampleTenantSlug: () => null })(
      ctx(
        fakeFetch(
          {
            "https://data.iana.org/rdap/dns.json": [200, { services: [[["com"], ["https://rdap.example/"]], [["store", "shop"], ["https://rdap.gmoregistry.net/rdap/"]]] }],
            "https://rdap.gmoregistry.net/rdap/domain/liratek.shop": [200, rdap],
            "https://rdap.org/": [429, {}],
          },
          calls,
        ),
      ),
    );
    expect(r.value.daysLeft).toBe(60);
    expect(calls.some((c) => c.url.startsWith("https://rdap.org/"))).toBe(false);
  });

  it("falls back to rdap.org when the bootstrap has no entry for the TLD", async () => {
    const calls: Call[] = [];
    await createDomainProbe({ resolve: resolveAll, sampleTenantSlug: () => null })(
      ctx(
        fakeFetch(
          {
            "https://data.iana.org/rdap/dns.json": [200, { services: [[["com"], ["https://rdap.example/"]]] }],
            "https://rdap.org/domain/liratek.shop": [200, rdap],
          },
          calls,
        ),
      ),
    );
    expect(calls.map((c) => c.url)).toContain("https://rdap.org/domain/liratek.shop");
  });

  it("an expiry lookup that fails still checks DNS; the expiry is unknown with the reason", async () => {
    const r = await createDomainProbe({ resolve: resolveAll, sampleTenantSlug: () => null })(
      ctx(
        fakeFetch({
          "https://data.iana.org/rdap/dns.json": [200, { services: [[["shop"], ["https://rdap.gmoregistry.net/rdap/"]]] }],
          "https://rdap.gmoregistry.net/": [429, {}],
        }),
      ),
    );
    expect(r.value).toEqual({ daysLeft: null, missingRecords: [], expiryError: "HTTP 429" });
  });

  it("RDAP without an expiration event leaves the expiry unknown", async () => {
    const r = await createDomainProbe({ resolve: resolveAll, sampleTenantSlug: () => null })(
      ctx(fakeFetch({ "https://rdap.org/": [200, { events: [] }] })),
    );
    expect(r.value.daysLeft).toBeNull();
    expect(r.value.expiryError).toBe("RDAP answer has no expiration date");
  });

  // The .shop registry refuses Fly (429) and its WHOIS does not answer, so
  // the registrar's own API is the source when its key is set (2026-12-06).
  it("with a Spaceship key, reads expirationDate from the registrar and never asks RDAP", async () => {
    const calls: Call[] = [];
    const r = await createDomainProbe({ resolve: resolveAll, sampleTenantSlug: () => null })(
      ctx(
        fakeFetch(
          {
            "https://spaceship.dev/api/v1/domains/liratek.shop": [200, { name: "liratek.shop", expirationDate: "2027-02-04T10:00:00.000Z" }],
            "https://data.iana.org/": [500, {}],
            "https://rdap.org/": [500, {}],
          },
          calls,
        ),
        { SPACESHIP_API_KEY: "k-123", SPACESHIP_API_SECRET: "s-456" },
      ),
    );
    expect(r.value).toEqual({ daysLeft: 60, missingRecords: [] });
    expect(calls.map((c) => c.url)).toEqual(["https://spaceship.dev/api/v1/domains/liratek.shop"]);
    expect(calls[0]!.headers).toMatchObject({ "x-api-key": "k-123", "x-api-secret": "s-456" });
  });

  it("a refused Spaceship read leaves the expiry unknown with its status", async () => {
    const r = await createDomainProbe({ resolve: resolveAll, sampleTenantSlug: () => null })(
      ctx(
        fakeFetch({ "https://spaceship.dev/": [403, { detail: "scope" }] }),
        { SPACESHIP_API_KEY: "k", SPACESHIP_API_SECRET: "s" },
      ),
    );
    expect(r.value).toEqual({ daysLeft: null, missingRecords: [], expiryError: "Spaceship: HTTP 403" });
  });
});

describe("vercel (T020)", () => {
  const ENV = { VERCEL_TOKEN: "vercel-sentinel-token-123456", VERCEL_PROJECT_ID: "prj_1", VERCEL_TEAM_ID: "team_1" };

  it("reads the latest production deployment's state and age", async () => {
    const calls: Call[] = [];
    const r = await createVercelProbe()(
      ctx(
        fakeFetch(
          {
            "https://api.vercel.com/v6/deployments": [
              200,
              { deployments: [{ uid: "dpl_1", readyState: "BUILDING", created: NOW - 20 * 60_000 }] },
            ],
          },
          calls,
        ),
        ENV,
      ),
    );
    expect(r.value).toEqual({ state: "BUILDING", ageMinutes: 20 });
    const u = new URL(calls[0]!.url);
    expect(u.searchParams.get("projectId")).toBe("prj_1");
    expect(u.searchParams.get("target")).toBe("production");
    expect(u.searchParams.get("limit")).toBe("1");
    expect(u.searchParams.get("teamId")).toBe("team_1");
    expect(calls[0]!.headers.authorization).toBe("Bearer vercel-sentinel-token-123456");
  });

  it("prefers `state` over `readyState`", async () => {
    const r = await createVercelProbe()(
      ctx(
        fakeFetch({
          "https://api.vercel.com/": [200, { deployments: [{ state: "READY", readyState: "BUILDING", created: NOW }] }],
        }),
        ENV,
      ),
    );
    expect(r.value.state).toBe("READY");
  });

  it("is 'Not connected' without VERCEL_TOKEN and 'unexpected' with no deployment", async () => {
    await expect(createVercelProbe()(ctx(fakeFetch({}), { VERCEL_PROJECT_ID: "p" }))).rejects.toMatchObject({
      kind: "not_connected",
      message: "Not connected — set VERCEL_TOKEN",
    });
    await expect(
      createVercelProbe()(ctx(fakeFetch({ "https://api.vercel.com/": [200, { deployments: [] }] }), ENV)),
    ).rejects.toMatchObject({ kind: "unexpected" });
  });
});

describe("github_ci (T021)", () => {
  const ENV = { GITHUB_ACTIONS_READ_TOKEN: "ghp-sentinel-token-7890" };
  const base = "https://api.github.com/repos/amirelhalabi/Liratek/actions/workflows";

  it("reads the latest main run of ci.yml and deploy-api.yml", async () => {
    const calls: Call[] = [];
    const r = await createGithubCiProbe()(
      ctx(
        fakeFetch(
          {
            [`${base}/ci.yml/runs`]: [
              200,
              { workflow_runs: [{ status: "completed", conclusion: "success", run_started_at: "2026-12-06T09:00:00Z" }] },
            ],
            [`${base}/deploy-api.yml/runs`]: [
              200,
              { workflow_runs: [{ status: "in_progress", conclusion: null, run_started_at: "2026-12-06T09:20:00Z" }] },
            ],
          },
          calls,
        ),
        ENV,
      ),
    );
    expect(r.value.runs).toEqual([
      { workflow: "ci.yml", status: "completed", conclusion: "success", runningMinutes: 60 },
      { workflow: "deploy-api.yml", status: "in_progress", conclusion: null, runningMinutes: 40 },
    ]);
    for (const c of calls) {
      expect(new URL(c.url).searchParams.get("branch")).toBe("main");
      expect(new URL(c.url).searchParams.get("per_page")).toBe("1");
      expect(c.headers.authorization).toBe("Bearer ghp-sentinel-token-7890");
      expect(c.headers.accept).toBe("application/vnd.github+json");
      expect(c.headers["user-agent"]).toBe("liratek-health-check");
    }
  });

  it("is 'Not connected — set GITHUB_ACTIONS_READ_TOKEN' without the token", async () => {
    await expect(createGithubCiProbe()(ctx(fakeFetch({})))).rejects.toEqual(
      new HealthProbeError("not_connected", "Not connected — set GITHUB_ACTIONS_READ_TOKEN"),
    );
  });

  it("a workflow with no runs on main is left out; a 404 is 'unexpected'", async () => {
    const r = await createGithubCiProbe()(
      ctx(
        fakeFetch({
          [`${base}/ci.yml/runs`]: [200, { workflow_runs: [] }],
          [`${base}/deploy-api.yml/runs`]: [200, { workflow_runs: [] }],
        }),
        ENV,
      ),
    );
    expect(r.value.runs).toEqual([]);
    await expect(
      createGithubCiProbe()(ctx(fakeFetch({ "https://api.github.com/": [404, { message: "Not Found" }] }), ENV)),
    ).rejects.toMatchObject({ kind: "unexpected", message: "HTTP 404" });
  });
});

describe("google_signin (T022)", () => {
  const OIDC = "https://accounts.google.com/.well-known/openid-configuration";
  const ENV = { GOOGLE_CLIENT_ID: "123.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "google-sentinel-secret" };

  it("configured and reachable", async () => {
    const r = await createGoogleSigninProbe()(
      ctx(fakeFetch({ [OIDC]: [200, { issuer: "https://accounts.google.com" }] }), ENV),
    );
    expect(r.value).toEqual({ configured: true, reachable: true });
  });

  it("not configured without the client id or secret (red, not grey)", async () => {
    const r = await createGoogleSigninProbe()(
      ctx(fakeFetch({ [OIDC]: [200, { issuer: "https://accounts.google.com" }] }), { GOOGLE_CLIENT_ID: "x" }),
    );
    expect(r.value).toEqual({ configured: false, reachable: true });
  });

  it("unreachable on a network error, a non-200 or a wrong document", async () => {
    for (const routes of [{}, { [OIDC]: [503, "x"] }, { [OIDC]: [200, { issuer: "https://evil" }] }] as Array<
      Record<string, [number, unknown]>
    >) {
      const r = await createGoogleSigninProbe()(ctx(fakeFetch(routes), ENV));
      expect(r.value).toEqual({ configured: true, reachable: false });
    }
  });
});

describe("shops (T023)", () => {
  it("measures each ACTIVE shop's silence from its last activity (or creation), in UTC", async () => {
    const r = await createShopsProbe({
      listShops: () => [
        { id: 2, name: "Cedar", status: "active", created_at: "2026-01-01 00:00:00", last_activity: "2026-12-03 10:00:00" },
        { id: 3, name: "New", status: "active", created_at: "2026-12-06T04:00:00.000Z", last_activity: null },
        { id: 4, name: "Off", status: "suspended", created_at: "2026-01-01 00:00:00", last_activity: null },
        { id: 5, name: "Busy", status: "active", created_at: "2026-01-01 00:00:00", last_activity: "2026-12-06 09:00:00" },
      ],
    })(ctx(fakeFetch({})));
    expect(r.value.shops).toEqual([
      { tenantId: 2, name: "Cedar", silentDays: 3 },
      { tenantId: 3, name: "New", silentDays: 0.3 },
      { tenantId: 5, name: "Busy", silentDays: 0 },
    ]);
  });

  it("reads SQLite 'YYYY-MM-DD HH:MM:SS' as UTC, never local time (rule 27)", () => {
    expect(sqliteUtcMs("2026-12-06 10:00:00")).toBe(NOW);
    expect(sqliteUtcMs("2026-12-06T10:00:00.000Z")).toBe(NOW);
    expect(sqliteUtcMs("2026-12-06T10:00:00")).toBe(NOW);
    expect(sqliteUtcMs(null)).toBeNull();
    expect(sqliteUtcMs("garbage")).toBeNull();
  });
});
