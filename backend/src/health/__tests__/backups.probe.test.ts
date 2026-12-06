/**
 * LIRA-412 T017/T018 — the R2 lister (SigV4 ListObjectsV2 via aws4fetch,
 * paginated) and the `backups` / `shop_backups` probes, on fixture XML.
 * No network: every request goes to an injected fetch.
 *
 * The age that matters is LAG (newest local write − newest replicated
 * object), not wall-clock age: Litestream uploads only when the database
 * changes, so an idle shop overnight is not a failed backup.
 */
import { HealthProbeError } from "@liratek/core";
import { createR2Lister } from "../r2";
import { createBackupsProbe } from "../probes/backups";
import { createShopBackupsProbe } from "../probes/shopBackups";
import type { FetchFn, ProbeContext } from "../types";

const ENV = {
  LITESTREAM_BUCKET: "liratek-backups",
  LITESTREAM_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
  LITESTREAM_ACCESS_KEY_ID: "AKIDSENTINEL0001",
  LITESTREAM_SECRET_ACCESS_KEY: "sentinel-r2-secret-value-0123456789",
};
const NOW = Date.parse("2026-12-06T10:00:00.000Z");
const min = (m: number) => new Date(NOW + m * 60_000).toISOString();

function xml(objects: Array<[string, string]>, next?: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
<Name>liratek-backups</Name><IsTruncated>${next ? "true" : "false"}</IsTruncated>
${objects.map(([k, t]) => `<Contents><Key>${k}</Key><LastModified>${t}</LastModified><Size>10</Size></Contents>`).join("\n")}
${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}
</ListBucketResult>`;
}

interface Seen {
  url: string;
  authorization: string | null;
}

/** Serves pages by (prefix, continuation-token). */
function fakeR2(pages: Record<string, string>, seen: Seen[] = []): FetchFn {
  return async (input) => {
    const req = input instanceof Request ? input : new Request(input);
    const u = new URL(req.url);
    seen.push({ url: req.url, authorization: req.headers.get("authorization") });
    const k = `${u.searchParams.get("prefix")}|${u.searchParams.get("continuation-token") ?? ""}`;
    const body = pages[k];
    if (body === undefined) return new Response("no such page", { status: 404 });
    return new Response(body, { status: 200 });
  };
}

const ctx = (fetch: FetchFn, env: Record<string, string> = ENV): ProbeContext => ({
  fetch,
  env,
  now: () => new Date(NOW),
  signal: new AbortController().signal,
});

describe("createR2Lister", () => {
  it("signs a ListObjectsV2 request and follows continuation tokens to the newest object", async () => {
    const seen: Seen[] = [];
    const fetch = fakeR2(
      {
        "platform/|": xml([["platform/ltx/0/a.ltx", min(-30)]], "tok2"),
        "platform/|tok2": xml([["platform/ltx/1/b.ltx", min(-3)], ["platform/ltx/9/c.ltx", min(-600)]]),
      },
      seen,
    );
    const lister = createR2Lister(ctx(fetch), {
      bucket: ENV.LITESTREAM_BUCKET,
      endpoint: ENV.LITESTREAM_ENDPOINT,
      accessKeyId: ENV.LITESTREAM_ACCESS_KEY_ID,
      secretAccessKey: ENV.LITESTREAM_SECRET_ACCESS_KEY,
    });
    const r = await lister.newestUnder("platform/");
    expect(r).toEqual({ newestMs: NOW - 3 * 60_000, objects: 3, capped: false });
    expect(seen).toHaveLength(2);
    expect(seen[0]!.url).toContain("https://acct.r2.cloudflarestorage.com/liratek-backups?");
    expect(new URL(seen[0]!.url).searchParams.get("list-type")).toBe("2");
    expect(seen[0]!.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDSENTINEL0001\//);
    expect(seen.map((s) => s.url).join(" ")).not.toContain(ENV.LITESTREAM_SECRET_ACCESS_KEY);
  });

  it("an empty prefix has no newest object", async () => {
    const lister = createR2Lister(ctx(fakeR2({ "tenants/9.db/|": xml([]) })), {
      bucket: ENV.LITESTREAM_BUCKET,
      endpoint: ENV.LITESTREAM_ENDPOINT,
      accessKeyId: "a",
      secretAccessKey: "b",
    });
    expect(await lister.newestUnder("tenants/9.db/")).toEqual({ newestMs: null, objects: 0, capped: false });
  });

  it("a non-200 answer is 'unexpected'", async () => {
    const lister = createR2Lister(ctx(async () => new Response("denied", { status: 403 })), {
      bucket: "b",
      endpoint: ENV.LITESTREAM_ENDPOINT,
      accessKeyId: "a",
      secretAccessKey: "s",
    });
    await expect(lister.newestUnder("platform/")).rejects.toMatchObject({
      kind: "unexpected",
      message: "R2 HTTP 403",
    });
  });
});

describe("backups probe", () => {
  const deps = (localWriteMs: number | null) => ({
    platformPath: () => "/data/liratek.db",
    localWriteMs: (p: string) => (p === "/data/liratek.db" ? localWriteMs : null),
  });

  it("lag = newest local write − newest replicated object (an idle db is not late)", async () => {
    const fetch = fakeR2({ "platform/|": xml([["platform/ltx/0/a.ltx", min(-300)]]) });
    // Last local write 301 min ago, last upload 300 min ago → 0 lag, 300 min age.
    const r = await createBackupsProbe(deps(NOW - 301 * 60_000))(ctx(fetch));
    expect(r.value).toEqual({ lagMinutes: 0, ageMinutes: 300 });
  });

  it("writes not yet uploaded show as lag", async () => {
    const fetch = fakeR2({ "platform/|": xml([["platform/ltx/0/a.ltx", min(-90)]]) });
    const r = await createBackupsProbe(deps(NOW - 10 * 60_000))(ctx(fetch));
    expect(r.value).toEqual({ lagMinutes: 80, ageMinutes: 90 });
  });

  it("no object at all is a null lag (graded red)", async () => {
    const fetch = fakeR2({ "platform/|": xml([]) });
    const r = await createBackupsProbe(deps(NOW))(ctx(fetch));
    expect(r.value).toEqual({ lagMinutes: null, ageMinutes: null });
  });

  it("without the LITESTREAM_* secrets it is 'Not connected'", async () => {
    await expect(
      createBackupsProbe(deps(NOW))(ctx(fakeR2({}), { LITESTREAM_BUCKET: "x" })),
    ).rejects.toEqual(new HealthProbeError("not_connected", "Not connected — set LITESTREAM_* (bucket, endpoint, keys)"));
  });
});

describe("shop_backups probe", () => {
  const tenants = [
    { id: 2, status: "active" },
    { id: 3, status: "suspended" },
    { id: 4, status: "provisioning" },
    { id: 5, status: "archived" },
    { id: 12, status: "active" },
  ];
  const deps = {
    perTenant: () => true,
    listTenants: () => tenants,
    tenantsDir: () => "/data/tenants",
    localWriteMs: (p: string) =>
      p === "/data/tenants/2.db" ? NOW - 100 * 60_000 : p === "/data/tenants/3.db" ? NOW - 5 * 60_000 : null,
  };

  it("lists each live shop under tenants/<id>.db/ (trailing slash) and reports each lag", async () => {
    const seen: Seen[] = [];
    const fetch = fakeR2(
      {
        "tenants/2.db/|": xml([["tenants/2.db/ltx/0/a.ltx", min(-100)]]),
        "tenants/3.db/|": xml([["tenants/3.db/ltx/0/a.ltx", min(-70)]]),
        "tenants/12.db/|": xml([]),
      },
      seen,
    );
    const r = await createShopBackupsProbe(deps)(ctx(fetch));
    expect(r.value.shops).toEqual([
      { tenantId: 2, lagMinutes: 0 },
      { tenantId: 3, lagMinutes: 65 },
      { tenantId: 12, lagMinutes: null },
    ]);
    const prefixes = seen.map((s) => new URL(s.url).searchParams.get("prefix")).sort();
    expect(prefixes).toEqual(["tenants/12.db/", "tenants/2.db/", "tenants/3.db/"]);
  });

  it("is 'Not connected' in shared database mode (no per-shop files)", async () => {
    await expect(
      createShopBackupsProbe({ ...deps, perTenant: () => false })(ctx(fakeR2({}))),
    ).rejects.toMatchObject({ kind: "not_connected" });
  });
});
