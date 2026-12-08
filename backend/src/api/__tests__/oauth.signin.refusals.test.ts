/**
 * LIRA-415 T024 (guard, written first) — who may NOT connect (spec US1
 * scenarios 4–6, research R4/R8, contracts/oauth.md sign-in order):
 *
 * - a staff user → "only a shop admin" message;
 * - a suspended shop, an archived shop, a shop with no own DB file, a
 *   platform (reserved-slug) shop → "does not use the LiraTek web app yet";
 * - an unknown slug and a wrong password → the SAME message;
 * - a super admin (no user in the shop's realm) → refused;
 * - a missing or wrong CSRF token, or no request cookie → refused;
 * - each refusal is counted by the shared login limiter (`authLimiter`):
 *   the 6th failed sign-in from one IP gets 429;
 * - sign-in goes through `AuthService.verifyCredentials`, never `login`,
 *   and creates no `sessions` row.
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
import { AuthService, SessionRepository } from "@liratek/core";
import { setChatGptConnectionServiceForTests } from "../../mcp/auth.js";
import { OAUTH_STRINGS } from "../oauthStrings.js";
import {
  ADMIN_PASSWORD,
  REDIRECT,
  authorizeQuery,
  cookiesOf,
  createHarness,
  csrfOf,
  pkcePair,
  type Harness,
} from "../../mcp/__testkit__/chatgptOAuthHarness.js";

const EN = OAUTH_STRINGS.en;

let h: Harness;
let ipSeq = 0;
const freshIp = (): string => `10.24.0.${++ipSeq}`;

beforeEach(() => {
  process.env.CHATGPT_APP_ENABLED = "true";
  h = createHarness();
  setChatGptConnectionServiceForTests(h.svc);
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(() => {
  delete process.env.CHATGPT_APP_ENABLED;
  setChatGptConnectionServiceForTests(null);
});

interface Page {
  ip: string;
  cookie: string;
  csrf: string;
}

async function openPage(ip = freshIp()): Promise<Page> {
  const reg = await request(h.app())
    .post("/oauth/register")
    .set("X-Forwarded-For", ip)
    .send({ client_name: "ChatGPT", redirect_uris: [REDIRECT] });
  const page = await request(h.app())
    .get("/oauth/authorize")
    .query(authorizeQuery(reg.body.client_id, pkcePair().challenge))
    .set("X-Forwarded-For", ip);
  expect(page.status).toBe(200);
  return { ip, cookie: cookiesOf(page.headers["set-cookie"]), csrf: csrfOf(page.text) };
}

function signIn(p: Page, form: Record<string, string>, opts: { cookie?: string } = {}) {
  return request(h.app())
    .post("/oauth/authorize/sign-in")
    .set("X-Forwarded-For", p.ip)
    .set("Cookie", opts.cookie ?? p.cookie)
    .type("form")
    .send({ csrf: p.csrf, ...form });
}

function expectRefusedWith(res: request.Response, message: string): void {
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
  expect(res.text).toContain(message);
  // Still the sign-in page: no consent buttons, no redirect.
  expect(res.headers.location).toBeUndefined();
  expect(res.text).not.toContain('name="decision"');
}

describe("sign-in refusals", () => {
  it("a staff user gets the 'only a shop admin' message", async () => {
    const res = await signIn(await openPage(), { shop: "cedar-mobile", username: "cashier", password: ADMIN_PASSWORD });
    expectRefusedWith(res, EN.signinNotAdmin);
  });

  it.each([
    ["suspended", "sleepy-shop"],
    ["archived", "old-shop"],
    ["no own DB file (desktop-only, R8)", "desk-only"],
    ["platform / reserved slug", "www"],
  ])("a %s shop is refused as not a web shop", async (_label, slug) => {
    const res = await signIn(await openPage(), { shop: slug, username: "owner", password: ADMIN_PASSWORD });
    expectRefusedWith(res, EN.signinNotWebShop);
  });

  it("an unknown slug and a wrong password show the SAME message", async () => {
    const unknown = await signIn(await openPage(), { shop: "no-such-shop", username: "owner", password: ADMIN_PASSWORD });
    const wrongPw = await signIn(await openPage(), { shop: "cedar-mobile", username: "owner", password: "wrong-one" });
    expectRefusedWith(unknown, EN.signinBadCredentials);
    expectRefusedWith(wrongPw, EN.signinBadCredentials);
    expect(unknown.status).toBe(wrongPw.status);
    expect(EN.signinBadCredentials).not.toBe(EN.signinNotWebShop);
  });

  it("a super admin (no account in the shop's realm) is refused", async () => {
    const res = await signIn(await openPage(), { shop: "cedar-mobile", username: "superadmin", password: ADMIN_PASSWORD });
    expectRefusedWith(res, EN.signinBadCredentials);
  });

  it("the shop address accepts the full host form and any case", async () => {
    const res = await signIn(await openPage(), {
      shop: "  Cedar-Mobile.liratek.shop ",
      username: "owner",
      password: ADMIN_PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(res.text).toContain('name="decision"');
  });

  it("the shop name is HTML-escaped on the consent page", async () => {
    const res = await signIn(await openPage(), { shop: "cedar-mobile", username: "owner", password: ADMIN_PASSWORD });
    expect(res.text).toContain("Cedar &lt;Mobile&gt; &amp; Co");
    expect(res.text).not.toContain("Cedar <Mobile>");
  });
});

describe("CSRF and the request cookie", () => {
  it("a missing CSRF token is refused", async () => {
    const p = await openPage();
    const res = await request(h.app())
      .post("/oauth/authorize/sign-in")
      .set("X-Forwarded-For", p.ip)
      .set("Cookie", p.cookie)
      .type("form")
      .send({ shop: "cedar-mobile", username: "owner", password: ADMIN_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.text).toContain(EN.signinExpired);
    expect(h.credentialChecks).toBe(0);
  });

  it("a wrong CSRF token is refused", async () => {
    const p = await openPage();
    const res = await signIn({ ...p, csrf: "x".repeat(43) }, { shop: "cedar-mobile", username: "owner", password: ADMIN_PASSWORD });
    expect(res.status).toBe(403);
    expect(h.credentialChecks).toBe(0);
  });

  it("no request cookie is refused", async () => {
    const p = await openPage();
    const res = await signIn(p, { shop: "cedar-mobile", username: "owner", password: ADMIN_PASSWORD }, { cookie: "" });
    expect(res.status).toBe(403);
  });

  it("consent without a signed-in cookie (only the authorize-page cookie) is refused", async () => {
    const p = await openPage();
    const res = await request(h.app())
      .post("/oauth/authorize/consent")
      .set("X-Forwarded-For", p.ip)
      .set("Cookie", p.cookie)
      .type("form")
      .send({ csrf: p.csrf, decision: "allow" });
    expect(res.status).toBe(403);
    expect(res.headers.location).toBeUndefined();
    expect(h.repo.codes).toHaveLength(0);
  });

  it("consent ignores any tenant/user fields posted in the form", async () => {
    const p = await openPage();
    const ok = await signIn(p, { shop: "cedar-mobile", username: "owner", password: ADMIN_PASSWORD });
    const res = await request(h.app())
      .post("/oauth/authorize/consent")
      .set("X-Forwarded-For", p.ip)
      .set("Cookie", cookiesOf(ok.headers["set-cookie"]))
      .type("form")
      .send({ csrf: csrfOf(ok.text), decision: "allow", tenantId: "6", userId: "21" });
    expect(res.status).toBe(302);
    expect(h.repo.codes[0]).toMatchObject({ target_tenant_id: 5, user_id: 11 });
  });
});

describe("rate limit and sessions", () => {
  it("the 6th failed sign-in from one IP gets 429 (shared login limiter)", async () => {
    const p = await openPage();
    for (let i = 0; i < 5; i += 1) {
      const res = await signIn(p, { shop: "cedar-mobile", username: "owner", password: `wrong-${i}` });
      expect(res.status).toBe(401);
    }
    const sixth = await signIn(p, { shop: "cedar-mobile", username: "owner", password: ADMIN_PASSWORD });
    expect(sixth.status).toBe(429);
    // The styled page in the ticket's language, never the limiter's raw JSON.
    expect(sixth.headers["content-type"]).toMatch(/text\/html/);
    expect(sixth.headers["content-security-policy"]).toContain("form-action");
    expect(sixth.text).toContain("Too many attempts, try again in a few minutes.");
    expect(sixth.text).not.toContain('"success"');
  });

  it("sign-in uses AuthService.verifyCredentials, never login, and creates no session", async () => {
    h = createHarness({ realCredentialPath: true });
    setChatGptConnectionServiceForTests(h.svc);
    const verify = jest
      .spyOn(AuthService.prototype, "verifyCredentials")
      .mockImplementation((realm, username) =>
        realm === 5 && username === "owner"
          ? { ok: true, user: { id: 11, username: "owner", role: "admin", tenant_id: 5, is_active: 1 } as never }
          : { ok: false, error: "Invalid username or password" },
      );
    const login = jest.spyOn(AuthService.prototype, "login");
    const createSession = jest.spyOn(SessionRepository.prototype, "createSession");
    const res = await signIn(await openPage(), { shop: "cedar-mobile", username: "owner", password: ADMIN_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.text).toContain('name="decision"');
    expect(verify).toHaveBeenCalledWith(5, "owner", ADMIN_PASSWORD);
    expect(login).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });
});
