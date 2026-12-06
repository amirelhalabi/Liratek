/**
 * LIRA-412 probe `domain` — is liratek.shop far from expiring, and do the
 * records the platform needs still resolve?
 *
 *  - Expiry: public RDAP `https://rdap.org/domain/<domain>` (follows the
 *    registry redirect), `events[eventAction=expiration].eventDate`. No
 *    credential — the spec's fallback, since no Spaceship token exists.
 *  - DNS: the apex, `www`, `api` and one live shop's subdomain resolve
 *    through public DNS (`dns.promises.resolve`, which follows CNAMEs).
 *    ENOTFOUND / ENODATA / an empty answer = missing (graded red); any other
 *    DNS failure throws (grey), never guessed either way.
 */
import { HealthProbeError } from "@liratek/core";
import { getJson, isRecord, type Probe, type ProbeContext } from "../types.js";

export interface DomainProbeDeps {
  resolve: (host: string) => Promise<string[]>;
  /** One live shop's slug for the tenant-CNAME check, or null. */
  sampleTenantSlug: () => string | null;
}

const MISSING_CODES = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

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

export function createDomainProbe(deps: DomainProbeDeps): Probe<"domain"> {
  return async (ctx: ProbeContext) => {
    const domain = ctx.env.APP_BASE_DOMAIN || "liratek.shop";
    const rdap = await getJson(ctx, `https://rdap.org/domain/${encodeURIComponent(domain)}`, {
      Accept: "application/rdap+json",
    });
    const expiresMs = expiration(rdap);
    const daysLeft = Math.floor((expiresMs - ctx.now().getTime()) / 86_400_000);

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
      value: { daysLeft, missingRecords },
      details: { domain, expiresAt: new Date(expiresMs).toISOString(), daysLeft, checkedHosts: hosts, missingRecords },
    };
  };
}
