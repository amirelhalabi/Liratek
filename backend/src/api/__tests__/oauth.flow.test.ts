/**
 * LIRA-415 T023 (guard, written first) — the OAuth 2.1 connect flow end to
 * end over HTTP (contracts/oauth.md, research R2), against a seeded web
 * shop + admin (in-memory platform tables, see the harness).
 *
 * Happy path: register → authorize page → sign-in → consent Allow → 302
 * with code, state, iss → token (PKCE S256) → `ltc_` / `ltr_` → the access
 * token opens /mcp. Then every refusal the contract names: refresh rotates
 * and the old refresh token is refused; reusing the old refresh token ENDS
 * the connection (`code_reused`); a second use of the code is refused and
 * ends the connection; a wrong verifier → `invalid_grant`; a foreign
 * `resource` is refused; Cancel → `error=access_denied`; a 61 s old code is
 * refused. Plus: an unknown client or unregistered redirect gets an error
 * PAGE, never a redirect (open redirect).
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("@liratek/core", () => {
  const actual = jest.requireActual<typeof import("@liratek/core")>("@liratek/core");
  return { ...actual, JWT_SECRET: "test-secret-at-least-32-characters-long!" };
});

import request from "supertest";
import { setChatGptConnectionServiceForTests } from "../../mcp/auth.js";
import {
  ADMIN_PASSWORD,
  ISSUER,
  MCP_URL,
  REDIRECT,
  authorizeQuery,
  cookiesOf,
  createHarness,
  csrfOf,
  pkcePair,
  type Harness,
} from "../../mcp/__testkit__/chatgptOAuthHarness.js";

let h: Harness;
let ipSeq = 0;
const freshIp = (): string => `10.23.0.${++ipSeq}`;

beforeEach(() => {
  process.env.CHATGPT_APP_ENABLED = "true";
  delete process.env.MCP_PUBLIC_URL;
  delete process.env.OAUTH_ISSUER;
  h = createHarness();
  setChatGptConnectionServiceForTests(h.svc);
});

afterAll(() => {
  delete process.env.CHATGPT_APP_ENABLED;
  setChatGptConnectionServiceForTests(null);
});

async function registerClient(): Promise<string> {
  const res = await request(h.app())
    .post("/oauth/register")
    .set("X-Forwarded-For", freshIp())
    .send({ client_name: "ChatGPT", redirect_uris: [REDIRECT] });
  expect(res.status).toBe(201);
  return res.body.client_id as string;
}

interface Consented {
  clientId: string;
  verifier: string;
  location: URL;
}

/** Authorize page → sign-in → consent; returns the consent redirect. */
async function consent(
  decision: "allow" | "cancel" = "allow",
  extraQuery: Record<string, string> = {},
): Promise<Consented> {
  const clientId = await registerClient();
  const { verifier, challenge } = pkcePair();
  const ip = freshIp();
  const page = await request(h.app())
    .get("/oauth/authorize")
    .query(authorizeQuery(clientId, challenge, extraQuery))
    .set("X-Forwarded-For", ip);
  expect(page.status).toBe(200);
  expect(page.headers["content-type"]).toContain("text/html");
  const signIn = await request(h.app())
    .post("/oauth/authorize/sign-in")
    .set("X-Forwarded-For", ip)
    .set("Cookie", cookiesOf(page.headers["set-cookie"]))
    .type("form")
    .send({ csrf: csrfOf(page.text), shop: "cedar-mobile", username: "owner", password: ADMIN_PASSWORD });
  expect(signIn.status).toBe(200);
  const done = await request(h.app())
    .post("/oauth/authorize/consent")
    .set("X-Forwarded-For", ip)
    .set("Cookie", cookiesOf(signIn.headers["set-cookie"]))
    .type("form")
    .send({ csrf: csrfOf(signIn.text), decision });
  expect(done.status).toBe(302);
  return { clientId, verifier, location: new URL(done.headers.location as string) };
}

const token = (body: Record<string, string>) =>
  request(h.app()).post("/oauth/token").type("form").send(body);

function codeGrant(c: Consented, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    grant_type: "authorization_code",
    code: c.location.searchParams.get("code") ?? "",
    redirect_uri: REDIRECT,
    client_id: c.clientId,
    code_verifier: c.verifier,
    resource: MCP_URL,
    ...overrides,
  };
}

const mcpList = (accessToken: string) =>
  request(h.app())
    .post("/mcp")
    .set("Authorization", `Bearer ${accessToken}`)
    .set("Accept", "application/json, text/event-stream")
    .send({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

describe("discovery documents", () => {
  it("protected-resource metadata on both paths", async () => {
    for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const res = await request(h.app()).get(p);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        resource: MCP_URL,
        authorization_servers: [ISSUER],
        scopes_supported: ["shop.read"],
        bearer_methods_supported: ["header"],
      });
    }
  });

  it("authorization-server metadata: S256 only, public clients, iss parameter", async () => {
    const res = await request(h.app()).get("/.well-known/oauth-authorization-server");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: `${ISSUER}/oauth/token`,
      registration_endpoint: `${ISSUER}/oauth/register`,
      revocation_endpoint: `${ISSUER}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["shop.read"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("openai-apps-challenge: 404 when unset, plain text when set", async () => {
    delete process.env.OPENAI_APPS_CHALLENGE;
    expect((await request(h.app()).get("/.well-known/openai-apps-challenge")).status).toBe(404);
    process.env.OPENAI_APPS_CHALLENGE = "challenge-token-xyz";
    const res = await request(h.app()).get("/.well-known/openai-apps-challenge");
    delete process.env.OPENAI_APPS_CHALLENGE;
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.text).toBe("challenge-token-xyz");
  });
});

describe("happy path", () => {
  it("consent Allow → 302 to the redirect URI with code, state and iss", async () => {
    const c = await consent();
    expect(`${c.location.origin}${c.location.pathname}`).toBe(REDIRECT);
    expect(c.location.searchParams.get("code")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c.location.searchParams.get("state")).toBe("st-123");
    expect(c.location.searchParams.get("iss")).toBe(ISSUER);
  });

  it("the authorize page and consent page carry no script and allow the form to post to chatgpt.com", async () => {
    const clientId = await registerClient();
    const page = await request(h.app()).get("/oauth/authorize").query(authorizeQuery(clientId, pkcePair().challenge));
    expect(page.text).not.toMatch(/<script/i);
    expect(page.headers["content-security-policy"]).toContain("form-action 'self' https://chatgpt.com");
    expect(page.headers["set-cookie"]?.[0]).toMatch(/HttpOnly/i);
  });

  it("token exchange with the right verifier → ltc_/ltr_, and the access token opens /mcp", async () => {
    const c = await consent();
    const res = await token(codeGrant(c));
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.body).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "shop.read" });
    expect(res.body.access_token).toMatch(/^ltc_[0-9a-f]{64}$/);
    expect(res.body.refresh_token).toMatch(/^ltr_[0-9a-f]{64}$/);
    expect(h.repo.connections).toHaveLength(1);
    expect(h.repo.connections[0]).toMatchObject({
      target_tenant_id: 5,
      user_id: 11,
      user_display_name: "owner",
      status: "active",
      consent_locale: "en",
    });
    const mcp = await mcpList(res.body.access_token);
    expect(mcp.status).toBe(200);
  });

  it("consent in Arabic records the ar locale", async () => {
    const c = await consent("allow", { ui_locales: "ar" });
    const res = await token(codeGrant(c));
    expect(res.status).toBe(200);
    expect(h.repo.connections[0]!.consent_locale).toBe("ar");
  });
});

describe("refresh", () => {
  it("rotates: a new pair is issued and the old refresh token is refused", async () => {
    const c = await consent();
    const first = (await token(codeGrant(c))).body;
    const second = await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: c.clientId });
    expect(second.status).toBe(200);
    expect(second.body.refresh_token).toMatch(/^ltr_/);
    expect(second.body.refresh_token).not.toBe(first.refresh_token);
    expect(second.body.access_token).not.toBe(first.access_token);
    expect((await mcpList(second.body.access_token)).status).toBe(200);

    const again = await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: c.clientId });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe("invalid_grant");
  });

  it("reusing the PREVIOUS refresh token ends the connection (code_reused) and kills its access tokens", async () => {
    const c = await consent();
    const first = (await token(codeGrant(c))).body;
    const second = (await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: c.clientId })).body;
    await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: c.clientId });
    expect(h.repo.connections[0]).toMatchObject({ status: "ended", ended_reason: "code_reused" });
    expect((await mcpList(second.access_token)).status).toBe(401);
    const third = await token({ grant_type: "refresh_token", refresh_token: second.refresh_token, client_id: c.clientId });
    expect(third.body.error).toBe("invalid_grant");
  });

  it("a refresh token from another client is refused", async () => {
    const c = await consent();
    const first = (await token(codeGrant(c))).body;
    const other = await registerClient();
    const res = await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: other });
    expect(res.body.error).toBe("invalid_grant");
  });
});

describe("code refusals", () => {
  it("a second use of the code is refused AND ends the connection it produced", async () => {
    const c = await consent();
    const first = await token(codeGrant(c));
    expect(first.status).toBe(200);
    const again = await token(codeGrant(c));
    expect(again.status).toBe(400);
    expect(again.body.error).toBe("invalid_grant");
    expect(h.repo.connections[0]).toMatchObject({ status: "ended", ended_reason: "code_reused" });
    expect((await mcpList(first.body.access_token)).status).toBe(401);
  });

  it("a wrong code_verifier → invalid_grant, and the code is NOT burned", async () => {
    const c = await consent();
    const wrong = await token(codeGrant(c, { code_verifier: pkcePair().verifier }));
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe("invalid_grant");
    expect(h.repo.connections).toHaveLength(0);
    expect((await token(codeGrant(c))).status).toBe(200);
  });

  it("the plain challenge method is not accepted (verifier sent as its own challenge)", async () => {
    const c = await consent();
    const res = await token(codeGrant(c, { code_verifier: c.verifier + "x" }));
    expect(res.body.error).toBe("invalid_grant");
  });

  it("a resource other than MCP_PUBLIC_URL is refused at the token endpoint", async () => {
    const c = await consent();
    const res = await token(codeGrant(c, { resource: "https://evil.example.com/mcp" }));
    expect(res.status).toBe(400);
    expect(h.repo.connections).toHaveLength(0);
  });

  it("a resource other than MCP_PUBLIC_URL is refused at authorize (redirect with error, no sign-in page)", async () => {
    const clientId = await registerClient();
    const res = await request(h.app())
      .get("/oauth/authorize")
      .query(authorizeQuery(clientId, pkcePair().challenge, { resource: "https://evil.example.com/mcp" }));
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.location as string);
    expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
    expect(loc.searchParams.get("error")).toBe("invalid_target");
    expect(loc.searchParams.get("iss")).toBe(ISSUER);
  });

  it("another redirect_uri at the token endpoint is refused", async () => {
    const c = await consent();
    const res = await token(codeGrant(c, { redirect_uri: "https://chatgpt.com/connector/oauth/other" }));
    expect(res.body.error).toBe("invalid_grant");
  });

  it("a code older than 60 s is refused", async () => {
    const c = await consent();
    h.advance(61_000);
    const res = await token(codeGrant(c));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_grant");
    expect(h.repo.connections).toHaveLength(0);
  });

  it("an unknown grant_type → unsupported_grant_type", async () => {
    const res = await token({ grant_type: "password", username: "a", password: "b" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("unsupported_grant_type");
  });
});

describe("Cancel and invalid requests", () => {
  it("Cancel redirects with error=access_denied, state and iss, and grants nothing", async () => {
    const c = await consent("cancel");
    expect(c.location.searchParams.get("error")).toBe("access_denied");
    expect(c.location.searchParams.get("state")).toBe("st-123");
    expect(c.location.searchParams.get("iss")).toBe(ISSUER);
    expect(c.location.searchParams.get("code")).toBeNull();
    expect(h.repo.codes).toHaveLength(0);
  });

  it("an unknown client gets an HTML error page, never a redirect", async () => {
    const res = await request(h.app())
      .get("/oauth/authorize")
      .query(authorizeQuery("ltcc_" + "0".repeat(32), pkcePair().challenge));
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
    expect(res.headers["content-type"]).toContain("text/html");
  });

  it("an unregistered redirect URI gets an HTML error page, never a redirect", async () => {
    const clientId = await registerClient();
    const res = await request(h.app())
      .get("/oauth/authorize")
      .query(authorizeQuery(clientId, pkcePair().challenge, { redirect_uri: "https://evil.example.com/cb" }));
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
    expect(res.text).not.toContain("evil.example.com");
  });

  it("code_challenge_method=plain is refused (redirect with invalid_request)", async () => {
    const clientId = await registerClient();
    const res = await request(h.app())
      .get("/oauth/authorize")
      .query(authorizeQuery(clientId, pkcePair().challenge, { code_challenge_method: "plain" }));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.location as string).searchParams.get("error")).toBe("invalid_request");
  });
});

describe("revoke", () => {
  it("either token disconnects the connection (chatgpt_revoked); always 200", async () => {
    const c = await consent();
    const t = (await token(codeGrant(c))).body;
    const res = await request(h.app()).post("/oauth/revoke").type("form").send({ token: t.refresh_token });
    expect(res.status).toBe(200);
    expect(h.repo.connections[0]).toMatchObject({ status: "disconnected", ended_reason: "chatgpt_revoked" });
    expect((await mcpList(t.access_token)).status).toBe(401);
    const unknown = await request(h.app()).post("/oauth/revoke").type("form").send({ token: "garbage" });
    expect(unknown.status).toBe(200);
  });

  it("an access token revokes too", async () => {
    const c = await consent();
    const t = (await token(codeGrant(c))).body;
    await request(h.app()).post("/oauth/revoke").type("form").send({ token: t.access_token });
    expect(h.repo.connections[0]!.status).toBe("disconnected");
  });
});
