import type { ShopKey } from "./keyStore.js";

export const SUPPORT_HEADER = "X-LiraTek-Support-Key";

/** The ONLY method this client can issue. There is no parameter to change it. */
export const READ_METHOD = "GET" as const;
export type ReadMethod = typeof READ_METHOD;

/**
 * The narrow request shape handed to fetch. `method` is the literal type
 * "GET", so a POST/PUT/DELETE cannot be expressed without a type error, and
 * there is no `body` field at all.
 */
export interface ReadOnlyRequestInit {
  readonly method: ReadMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly redirect: "error";
}

export type FetchLike = (
  url: string,
  init: ReadOnlyRequestInit,
) => Promise<Response>;

export type QueryValue = string | number | boolean | undefined;

export type JsonObject = Record<string, unknown>;

export type GetResult =
  | { ok: true; body: JsonObject }
  | { ok: false; message: string };

/** Plain-text explanations of the server's support refusal codes. */
export function refusalMessage(
  shop: string,
  code: string,
  serverError?: string,
): string {
  switch (code) {
    case "INVALID_SUPPORT_KEY":
      return `The support key for ${shop} was refused (INVALID_SUPPORT_KEY) — it is malformed, unknown, or belongs to another shop. Issue a new key in the superadmin panel and update ~/.liratek-support/keys.json.`;
    case "SUPPORT_EXPIRED":
      return `Support access for ${shop} is off (SUPPORT_EXPIRED) — renew it in the superadmin panel.`;
    case "SUPPORT_OFF":
      return `Support access for ${shop} is switched off (SUPPORT_OFF) — the key was revoked or the shop admin turned support off. Ask the shop to turn it on, or re-enable it in the superadmin panel.`;
    case "SUPPORT_SHOP_INACTIVE":
      return `${shop} is suspended or deleted (SUPPORT_SHOP_INACTIVE) — support reads are refused until the shop is active again.`;
    case "SUPPORT_READ_ONLY":
      return `${shop} refused the request (SUPPORT_READ_ONLY) — the support key only allows reading.`;
    case "SUPPORT_DENIED_PATH":
      return `${shop} refused the request (SUPPORT_DENIED_PATH) — this page is not readable with a support key.`;
    case "SUPPORT_NO_ADMIN":
      return `${shop} has no active admin user to read as (SUPPORT_NO_ADMIN) — ask the shop to re-activate an admin account.`;
    default:
      return `${shop} refused the request (${code})${serverError ? `: ${serverError}` : ""}.`;
  }
}

function isRecord(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A path segment that must be a positive integer id (never "1/void"). */
export function idSegment(value: number | string, label: string): string {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n) || n <= 0 || String(n) !== String(value)) {
    throw new Error(`${label} must be a positive whole number`);
  }
  return encodeURIComponent(String(n));
}

/**
 * Read-only HTTP client for one shop. Sends the support key header and never
 * an Authorization header (a Bearer token would win over the key server-side).
 */
export class SupportClient {
  private readonly shop: ShopKey;
  private readonly fetchImpl: FetchLike;

  constructor(shop: ShopKey, fetchImpl: FetchLike = defaultFetch) {
    this.shop = shop;
    this.fetchImpl = fetchImpl;
  }

  get shopName(): string {
    return this.shop.name;
  }

  async get(
    path: string,
    query: Record<string, QueryValue> = {},
  ): Promise<GetResult> {
    if (!path.startsWith("/api/") || path.includes("..")) {
      throw new Error(`Refusing to request non-API path ${path}`);
    }
    const url = new URL(path, this.shop.baseUrl);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
    const init: ReadOnlyRequestInit = {
      method: READ_METHOD,
      headers: {
        [SUPPORT_HEADER]: this.shop.key,
        Accept: "application/json",
      },
      redirect: "error",
    };
    // Runtime guard as well as the type: nothing but GET leaves this client.
    if (init.method !== "GET") {
      throw new Error("support-mcp only issues GET requests");
    }

    const name = this.shop.name;
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), init);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        message: `Could not reach ${name} at ${this.shop.baseUrl}: ${reason}`,
      };
    }

    const text = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return {
        ok: false,
        message: `${name} (${this.shop.baseUrl}) answered HTTP ${res.status} with a non-JSON body for ${url.pathname} — check the baseUrl in the key file.`,
      };
    }
    if (!isRecord(body)) {
      return {
        ok: false,
        message: `${name} answered HTTP ${res.status} with unexpected JSON for ${url.pathname}.`,
      };
    }
    if (body.success === false) {
      // Two envelopes exist: `{ success:false, code, error: "text" }` (support
      // refusals, most routes) and createErrorResponse's
      // `{ success:false, error: { code, message } }`.
      const nested = isRecord(body.error) ? body.error : undefined;
      const error =
        typeof body.error === "string"
          ? body.error
          : typeof nested?.message === "string"
            ? nested.message
            : undefined;
      const code =
        typeof body.code === "string" && body.code !== ""
          ? body.code
          : typeof nested?.code === "string" && nested.code !== ""
            ? nested.code
            : undefined;
      if (code !== undefined) {
        return { ok: false, message: refusalMessage(name, code, error) };
      }
      return {
        ok: false,
        message: `${name} answered HTTP ${res.status} for ${url.pathname}: ${error ?? "request failed"}`,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        message: `${name} answered HTTP ${res.status} for ${url.pathname}.`,
      };
    }
    return { ok: true, body };
  }
}

const defaultFetch: FetchLike = (url, init) =>
  fetch(url, {
    method: init.method,
    headers: { ...init.headers },
    redirect: init.redirect,
  });
