/**
 * LIRA-412 — whether this server runs the platform health checks at all
 * (the timer AND "Check now"). The one definition, so the two cannot
 * disagree (rule 14).
 *
 *   PLATFORM_HEALTH_CHECKS=off  → never (CI, web e2e, a developer's laptop)
 *   PLATFORM_HEALTH_CHECKS=on   → always (e.g. trying the probes locally)
 *   unset                       → only in per-tenant database mode, i.e.
 *                                 production on Fly (T027). A shared-mode
 *                                 backend — local `yarn dev`, the web e2e
 *                                 suite — makes no outside call.
 */
export const PLATFORM_HEALTH_CHECKS_ENV = "PLATFORM_HEALTH_CHECKS";

export function platformHealthChecksEnabled(
  env: Readonly<Record<string, string | undefined>>,
  perTenant: boolean,
): boolean {
  const v = env[PLATFORM_HEALTH_CHECKS_ENV]?.trim().toLowerCase();
  if (v === "off") return false;
  if (v === "on") return true;
  return perTenant;
}
