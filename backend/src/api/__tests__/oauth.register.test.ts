/**
 * LIRA-415 T022 (guard, written first) — `POST /oauth/register` (RFC 7591,
 * contracts/oauth.md): locked-down dynamic client registration.
 *
 * - a redirect URI outside `https://chatgpt.com/connector/oauth/` and not
 *   equal to `https://chatgpt.com/connector_platform_oauth_redirect` → 400
 *   `invalid_redirect_uri`;
 * - a valid one → 201 with `token_endpoint_auth_method: "none"`;
 * - the 11th call in an hour from one IP → 429.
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
import { createHarness, type Harness } from "../../mcp/__testkit__/chatgptOAuthHarness.js";

let h: Harness;
let ipSeq = 0;
const freshIp = (): string => `10.22.0.${++ipSeq}`;

beforeEach(() => {
  process.env.CHATGPT_APP_ENABLED = "true";
  h = createHarness();
  setChatGptConnectionServiceForTests(h.svc);
});

afterAll(() => {
  delete process.env.CHATGPT_APP_ENABLED;
  setChatGptConnectionServiceForTests(null);
});

const register = (ip: string, body: unknown) =>
  request(h.app()).post("/oauth/register").set("X-Forwarded-For", ip).send(body as object);

describe("POST /oauth/register", () => {
  it.each([
    "https://evil.example.com/cb",
    "https://chatgpt.com/other/oauth/x",
    "http://chatgpt.com/connector/oauth/x",
    "https://chatgpt.com.evil.com/connector/oauth/x",
    "https://chatgpt.com/connector_platform_oauth_redirect/extra",
  ])("refuses redirect URI %s with 400 invalid_redirect_uri", async (uri) => {
    const res = await register(freshIp(), { client_name: "ChatGPT", redirect_uris: [uri] });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_redirect_uri");
    expect(h.repo.clients).toHaveLength(0);
  });

  it("refuses when ANY of several redirect URIs is outside the allowed set", async () => {
    const res = await register(freshIp(), {
      client_name: "ChatGPT",
      redirect_uris: ["https://chatgpt.com/connector/oauth/ok", "https://evil.example.com/cb"],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_redirect_uri");
  });

  it("refuses a body with no redirect URIs", async () => {
    const res = await register(freshIp(), { client_name: "ChatGPT", redirect_uris: [] });
    expect(res.status).toBe(400);
  });

  it.each([
    "https://chatgpt.com/connector/oauth/abc123",
    "https://chatgpt.com/connector_platform_oauth_redirect",
  ])("registers %s: 201, public client, ltcc_ id", async (uri) => {
    const res = await register(freshIp(), { client_name: "ChatGPT", redirect_uris: [uri] });
    expect(res.status).toBe(201);
    expect(res.body.client_id).toMatch(/^ltcc_[0-9a-f]{32}$/);
    expect(res.body.token_endpoint_auth_method).toBe("none");
    expect(res.body.redirect_uris).toEqual([uri]);
    expect(typeof res.body.client_id_issued_at).toBe("number");
    expect(res.body).not.toHaveProperty("client_secret");
    expect(h.repo.clients).toHaveLength(1);
  });

  it("the 11th registration in an hour from one IP gets 429", async () => {
    const ip = freshIp();
    const body = { client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector/oauth/x"] };
    for (let i = 0; i < 10; i += 1) {
      const ok = await register(ip, body);
      expect(ok.status).toBe(201);
    }
    const res = await register(ip, body);
    expect(res.status).toBe(429);
  });
});
