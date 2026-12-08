/**
 * LIRA-415 T017 — `chatgptLimiter` (60/min per SHOP, 429 + a
 * `refused/rate_limited` call row) and `oauthRegisterLimiter` (10/hour per
 * IP). Not proven failing-first: written with the limiters.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import express, { type Express } from "express";
import request from "supertest";
import {
  ChatGptConnectionService,
  type ChatGptConnectionRepository,
  type InsertChatGptCallInput,
} from "@liratek/core";
import { chatgptLimiter, oauthRegisterLimiter } from "../rateLimit.js";
import { setChatGptConnectionServiceForTests } from "../../mcp/auth.js";

const calls: InsertChatGptCallInput[] = [];

beforeAll(() => {
  const repo = { insertCall: (c: InsertChatGptCallInput) => calls.push(c) };
  setChatGptConnectionServiceForTests(
    new ChatGptConnectionService({ repo: repo as unknown as ChatGptConnectionRepository }),
  );
});
afterAll(() => setChatGptConnectionServiceForTests(null));

function app(): Express {
  const a = express();
  a.post(
    "/mcp",
    (req, _res, next) => {
      const tenantId = Number(req.headers["x-test-tenant"]);
      req.chatgpt = { connectionId: tenantId * 10, tenantId, userId: 1, locale: "en" };
      next();
    },
    chatgptLimiter,
    (_req, res) => res.json({ ok: true }),
  );
  a.post("/oauth/register", oauthRegisterLimiter, (_req, res) => res.status(201).json({}));
  return a;
}

it("chatgptLimiter: the 61st request in a minute from one shop gets 429 and a rate_limited row; another shop is unaffected", async () => {
  const a = app();
  for (let i = 0; i < 60; i++) {
    const ok = await request(a).post("/mcp").set("x-test-tenant", "5");
    expect(ok.status).toBe(200);
  }
  const limited = await request(a).post("/mcp").set("x-test-tenant", "5");
  expect(limited.status).toBe(429);
  expect(limited.body).toEqual({});
  expect(calls).toEqual([
    expect.objectContaining({ connectionId: 50, targetTenantId: 5, tool: "-", outcome: "refused", reason: "rate_limited" }),
  ]);
  const other = await request(a).post("/mcp").set("x-test-tenant", "6");
  expect(other.status).toBe(200);
});

it("oauthRegisterLimiter: the 11th registration in an hour from one IP gets 429", async () => {
  const a = app();
  for (let i = 0; i < 10; i++) {
    expect((await request(a).post("/oauth/register")).status).toBe(201);
  }
  const limited = await request(a).post("/oauth/register");
  expect(limited.status).toBe(429);
  expect(limited.body.error).toBe("too_many_requests");
});
