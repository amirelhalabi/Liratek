/**
 * LIRA-412 probe `domain` — is liratek.shop far from expiring, and do the
 * records the platform needs still resolve?
 *
 *  - Expiry, when `SPACESHIP_API_KEY` + `SPACESHIP_API_SECRET` are set: the
 *    registrar's own API, `GET https://spaceship.dev/api/v1/domains/<domain>`
 *    (`domains:read`) → `expirationDate`. Needed because the .shop registry
 *    answers Fly 429 on RDAP and its WHOIS (port 43) does not answer at all
 *    (both seen 2026-12-06). Limit: 5 reads per domain per 300 s.
 *  - Otherwise RDAP `events[eventAction=expiration].eventDate`, asked of the
 *    TLD's own registry, whose address comes from IANA's RDAP bootstrap file
 *    (`https://data.iana.org/rdap/dns.json`). The shared rdap.org proxy
 *    answered 429 from Fly (2026-12-06), so it is only the fallback when the
 *    bootstrap cannot be read or has no entry.
 *  - A failed expiry read does not hide DNS: the value carries
 *    `daysLeft: null` and the reason, and DNS is still checked and graded.
 *  - DNS: the apex, `www`, `api` and one live shop's subdomain resolve
 *    through public DNS (`dns.promises.resolve`, which follows CNAMEs).
 *    ENOTFOUND / ENODATA / an empty answer = missing (graded red); any other
 *    DNS failure throws (grey), never guessed either way.
 */
import { HealthProbeError } from "@liratek/core";
import { getJson, isRecord, rethrowIfAborted, type Probe, type ProbeContext } from "../types.js";

export interface DomainProbeDeps {
  resolve: (host: string) => Promise<string[]>;
  /** One live shop's slug for the tenant-CNAME check, or null. */
  sampleTenantSlug: () => string | null;
}

const MISSING_CODES = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

const IANA_RDAP_BOOTSTRAP = "https://data.iana.org/rdap/dns.json";
const RDAP_FALLBACK = "https://rdap.org/";

/** The RDAP base URL for `domain`'s TLD from IANA's bootstrap, else rdap.org. */
async function rdapBaseFor(ctx: ProbeContext, domain: string): Promise<string> {
  const tld = domain.slice(domain.lastIndexOf(".") + 1).toLowerCase();
  try {
    const body = await getJson(ctx, IANA_RDAP_BOOTSTRAP);
    const services = isRecord(body) && Array.isArray(body.services) ? body.services : [];
    for (const entry of services) {
      if (!Array.isArray(entry) || !Array.isArray(entry[0]) || !Array.isArray(entry[1])) continue;
      const [tlds, urls] = entry as [unknown[], unknown[]];
      const https = urls.find((u): u is string => typeof u === "string" && u.startsWith("https://"));
      if (https && tlds.some((t) => typeof t === "string" && t.toLowerCase() === tld)) {
        return https.endsWith("/") ? https : `${https}/`;
      }
    }
  } catch (error) {
    rethrowIfAborted(ctx, error);
  }
  return RDAP_FALLBACK;
}

function expiration(body: unknown): number {
  const events = isRecord(body) && Array.isArray(body.events) ? body.events : [];
  for (const e of events) {
    if (isRecord(e) && e.eventAction === "expiration" && typeof e.eventDate === "string") {
      const ms = Date.parse(e.eventDate);
      if (Number.isFinite(ms)) return ms;
    }
  }
  throw new HealthProbeError("unexpected", "RDAP answer has no expiration date");
}

const SPACESHIP_API = "https://spaceship.dev/api/v1";

/** The domain's expiry from Spaceship when its key is set, else from RDAP. */
async function expiryMs(ctx: ProbeContext, domain: string): Promise<number> {
  const key = ctx.env.SPACESHIP_API_KEY;
  const secret = ctx.env.SPACESHIP_API_SECRET;
  if (key && secret) {
    let body: unknown;
    try {
      body = await getJson(ctx, `${SPACESHIP_API}/domains/${encodeURIComponent(domain)}`, {
        "X-API-Key": key,
        "X-API-Secret": secret,
      });
    } catch (error) {
      rethrowIfAborted(ctx, error);
      throw new HealthProbeError("unexpected", `Spaceship: ${error instanceof Error ? error.message : "no answer"}`);
    }
    const ms = isRecord(body) && typeof body.expirationDate === "string" ? Date.parse(body.expirationDate) : NaN;
    if (!Number.isFinite(ms)) throw new HealthProbeError("unexpected", "Spaceship answer has no expiration date");
    return ms;
  }
  const base = await rdapBaseFor(ctx, domain);
  const rdap = await getJson(ctx, `${base}domain/${encodeURIComponent(domain)}`, {
    Accept: "application/rdap+json",
  });
  return expiration(rdap);
}

export function createDomainProbe(deps: DomainProbeDeps): Probe<"domain"> {
  return async (ctx: ProbeContext) => {
    const domain = ctx.env.APP_BASE_DOMAIN || "liratek.shop";
    let expiresMs: number | null = null;
    let expiryError: string | undefined;
    try {
      expiresMs = await expiryMs(ctx, domain);
    } catch (error) {
      rethrowIfAborted(ctx, error);
      expiryError = error instanceof Error ? error.message : "Check failed";
    }
    const daysLeft =
      expiresMs === null ? null : Math.floor((expiresMs - ctx.now().getTime()) / 86_400_000);

    const slug = deps.sampleTenantSlug();
    const hosts = [domain, `www.${domain}`, `api.${domain}`, ...(slug ? [`${slug}.${domain}`] : [])];
    const answers = await Promise.all(
      hosts.map(async (host) => {
        try {
          const addrs = await deps.resolve(host);
          return { host, present: addrs.length > 0 };
        } catch (error) {
          const code = (error as { code?: unknown }).code;
          if (typeof code === "string" && MISSING_CODES.has(code)) return { host, present: false };
          throw new HealthProbeError("unexpected", `DNS lookup of ${host} failed${typeof code === "string" ? ` (${code})` : ""}`);
        }
      }),
    );
    const missingRecords = answers.filter((a) => !a.present).map((a) => a.host);
    return {
      value: expiryError === undefined ? { daysLeft, missingRecords } : { daysLeft, missingRecords, expiryError },
      details: {
        domain,
        expiresAt: expiresMs === null ? null : new Date(expiresMs).toISOString(),
        daysLeft,
        expiryError: expiryError ?? null,
        checkedHosts: hosts,
        missingRecords,
      },
    };
  };
}
