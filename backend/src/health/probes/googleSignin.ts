/**
 * LIRA-412 probe `google_signin` — will "Sign in with Google" work?
 *
 * Configured = `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set (a
 * missing one is RED here, not grey: the sign-in is broken, not unknown).
 * Reachable = Google's OIDC discovery document answers 200 with Google as
 * issuer. Google exposes no expiry for an OAuth client secret, so there is
 * no amber (research R2).
 */
import { isRecord, rethrowIfAborted, type Probe, type ProbeContext } from "../types.js";

export const GOOGLE_OIDC_DISCOVERY = "https://accounts.google.com/.well-known/openid-configuration";

export function createGoogleSigninProbe(): Probe<"google_signin"> {
  return async (ctx: ProbeContext) => {
    const configured = Boolean(ctx.env.GOOGLE_CLIENT_ID) && Boolean(ctx.env.GOOGLE_CLIENT_SECRET);
    let reachable = false;
    let httpStatus: number | null = null;
    try {
      const res = await ctx.fetch(GOOGLE_OIDC_DISCOVERY, { method: "GET", signal: ctx.signal });
      httpStatus = res.status;
      if (res.ok) {
        const body = JSON.parse(await res.text()) as unknown;
        reachable = isRecord(body) && body.issuer === "https://accounts.google.com";
      }
    } catch (error) {
      rethrowIfAborted(ctx, error);
      reachable = false;
    }
    return {
      value: { configured, reachable },
      details: { configured, reachable, httpStatus },
    };
  };
}
