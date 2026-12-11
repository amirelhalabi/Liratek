/**
 * LIRA-412 — list Litestream's objects in R2 to find the newest one under a
 * prefix. S3 `ListObjectsV2` signed with SigV4 by `aws4fetch`, using the
 * `LITESTREAM_*` credentials already on the server (research R2/R4). GET
 * only; the signed request is passed to the INJECTED fetch, so tests never
 * touch the network.
 *
 * Results come back in key order, up to 1000 per page, so the newest object
 * is not necessarily on page 1: every page is read (up to a cap) and the
 * newest `LastModified` wins. The XML is read with a regex — no XML
 * dependency (T017).
 */
import { AwsClient } from "aws4fetch";
import { HealthProbeError } from "@liratek/core";
import type { ProbeContext } from "./types.js";

export interface R2Env {
  bucket: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface R2Newest {
  /** null = no object under the prefix. */
  newestMs: number | null;
  objects: number;
  /** True when the page cap stopped the listing early. */
  capped: boolean;
}

export interface R2Lister {
  newestUnder: (prefix: string) => Promise<R2Newest>;
}

/** 20 pages × 1000 keys. Litestream compacts, so a prefix holds far fewer. */
export const R2_MAX_PAGES = 20;

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function parseListObjectsV2(xml: string): {
  lastModifiedMs: number[];
  isTruncated: boolean;
  nextToken: string | null;
} {
  if (!xml.includes("<ListBucketResult")) {
    throw new HealthProbeError("unexpected", "R2 answer is not a bucket listing");
  }
  const lastModifiedMs: number[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const t = /<LastModified>([^<]+)<\/LastModified>/.exec(m[1]!);
    const ms = t ? Date.parse(t[1]!) : NaN;
    if (!Number.isFinite(ms)) throw new HealthProbeError("unexpected", "R2 object without a valid LastModified");
    lastModifiedMs.push(ms);
  }
  const isTruncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const tok = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml);
  return { lastModifiedMs, isTruncated, nextToken: tok ? decodeXml(tok[1]!) : null };
}

export function createR2Lister(ctx: ProbeContext, env: R2Env, maxPages = R2_MAX_PAGES): R2Lister {
  const client = new AwsClient({
    accessKeyId: env.accessKeyId,
    secretAccessKey: env.secretAccessKey,
    service: "s3",
    region: "auto",
  });
  const base = `${env.endpoint.replace(/\/+$/, "")}/${encodeURIComponent(env.bucket)}`;

  return {
    async newestUnder(prefix: string): Promise<R2Newest> {
      let newestMs: number | null = null;
      let objects = 0;
      let token: string | null = null;
      for (let page = 0; page < maxPages; page++) {
        const qs = new URLSearchParams({ "list-type": "2", prefix });
        if (token) qs.set("continuation-token", token);
        const signed = await client.sign(`${base}?${qs.toString()}`, { method: "GET" });
        const res = await ctx.fetch(signed, { signal: ctx.signal });
        if (!res.ok) throw new HealthProbeError("unexpected", `R2 HTTP ${res.status}`);
        const parsed = parseListObjectsV2(await res.text());
        objects += parsed.lastModifiedMs.length;
        for (const ms of parsed.lastModifiedMs) {
          if (newestMs === null || ms > newestMs) newestMs = ms;
        }
        if (!parsed.isTruncated || !parsed.nextToken) return { newestMs, objects, capped: false };
        token = parsed.nextToken;
      }
      return { newestMs, objects, capped: true };
    },
  };
}

/** The four `LITESTREAM_*` values, or throw grey "Not connected". */
export function requireR2Env(env: Readonly<Record<string, string | undefined>>): R2Env {
  const bucket = env.LITESTREAM_BUCKET;
  const endpoint = env.LITESTREAM_ENDPOINT;
  const accessKeyId = env.LITESTREAM_ACCESS_KEY_ID;
  const secretAccessKey = env.LITESTREAM_SECRET_ACCESS_KEY;
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new HealthProbeError("not_connected", "Not connected — set LITESTREAM_* (bucket, endpoint, keys)");
  }
  return { bucket, endpoint, accessKeyId, secretAccessKey };
}

/**
 * When a SQLite file last really changed: the mtime of its `-wal`, since in
 * WAL mode every write lands there first. The main file's mtime is NOT a
 * write: a checkpoint (every shutdown runs one) copies pages into it and
 * touches it without adding anything to back up, which made quiet shops read
 * as days behind after each deploy (2026-12-11). The main file is used only
 * when there is no -wal. null = no such file.
 */
export function sqliteLocalWriteMs(statMtimeMs: (p: string) => number | null, dbPath: string): number | null {
  return statMtimeMs(`${dbPath}-wal`) ?? statMtimeMs(dbPath);
}
