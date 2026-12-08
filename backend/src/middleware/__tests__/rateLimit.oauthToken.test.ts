/**
 * LIRA-415 follow-ups — written with the code (not proven failing-first):
 *  (a) `oauthTokenLimiter` on POST /oauth/token and /oauth/revoke: 120 per
 *      minute per IP, the 121st gets 429 with an OAuth-style JSON error;
 *  (c) `rateLimitPage`: a route that mounts it before the SHARED
 *      `authLimiter` gets its own page on 429, while `/api/auth/login` on
 *      the very same limiter (same per-IP budget) still gets JSON.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import express, { type Express } from "express";
import request from "supertest";
import { authLimiter, oauthTokenLimiter, rateLimitPage } from "../rateLimit.js";

function app(): Express {
  const a = express();
  a.post("/oauth/token", oauthTokenLimiter, (_req, res) => res.json({ ok: true }));
  a.post("/oauth/revoke", oauthTokenLimiter, (_req, res) => res.status(200).end());
  a.post("/api/auth/login", authLimiter, (_req, res) => res.status(401).json({ success: false }));
  a.post(
    "/oauth/authorize/sign-in",
    rateLimitPage((_req, res) => res.status(429).type("html").send("<h1>Too many attempts</h1>")),
    authLimiter,
    (_req, res) => res.status(401).type("html").send("<p>wrong</p>"),
  );
  return a;
}

it("(a) token + revoke share one 120/min per-IP bucket; the 121st request gets 429 JSON", async () => {
  const a = app();
  for (let i = 0; i < 120; i += 1) {
    const res = await request(a).post(i % 2 ? "/oauth/revoke" : "/oauth/token");
    expect(res.status).toBe(200);
  }
  const limited = await request(a).post("/oauth/token");
  expect(limited.status).toBe(429);
  expect(limited.body).toEqual({
    error: "too_many_requests",
    error_description: expect.any(String),
  });
  expect(limited.headers["cache-control"]).toBe("no-store");
});

it("(c) one shared authLimiter budget: the sign-in page gets its page, /api/auth/login keeps JSON", async () => {
  const a = app();
  for (let i = 0; i < 5; i += 1) {
    const res = await request(a).post(i % 2 ? "/api/auth/login" : "/oauth/authorize/sign-in");
    expect(res.status).toBe(401);
  }
  const page = await request(a).post("/oauth/authorize/sign-in");
  expect(page.status).toBe(429);
  expect(page.headers["content-type"]).toMatch(/text\/html/);
  expect(page.text).toBe("<h1>Too many attempts</h1>");

  const json = await request(a).post("/api/auth/login");
  expect(json.status).toBe(429);
  expect(json.headers["content-type"]).toMatch(/application\/json/);
  expect(json.body).toMatchObject({ success: false, retryAfter: "15 minutes" });
});

it("(c) the sign-in page's 429 copy exists in English and Arabic", async () => {
  const { renderTooManyAttemptsPage } = await import("../../api/oauthPages.js");
  expect(renderTooManyAttemptsPage("en")).toContain("Too many attempts, try again in a few minutes.");
  const ar = renderTooManyAttemptsPage("ar");
  expect(ar).toContain("محاولات كثيرة، حاول مجددًا بعد بضع دقائق.");
  expect(ar).toMatch(/dir="rtl"/);
});
