/**
 * LIRA-411 T018 — a read-only support key has its OWN rate-limit bucket
 * (`support:<tenant>:<keyId>`, API_SUPPORT_RATE_LIMIT_MAX per minute,
 * default 120) and never spends the shop users' budgets (FR-011, SC-005):
 * not the per-user bucket, not the per-IP flood cap.
 *
 * Driven through the real `apiLimiter` with small env limits and fresh
 * limiter stores per test (jest.isolateModules). The key's verification is
 * stood in for by a registered identity function — the real one lives in
 * supportKey.ts and is covered by supportKeyAuth.test.ts.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const SECRET = "test-secret-at-least-32-characters-long!";

jest.mock("@liratek/core", () => {
  const actual = jest.requireActual<typeof import("@liratek/core")>("@liratek/core");
  return { ...actual, JWT_SECRET: SECRET, JWT_EXPIRES_IN: "7d" };
});

import express, { type Express, type Request } from "express";
import request from "supertest";
import jwt from "jsonwebtoken";

type RateLimitModule = typeof import("../rateLimit.js");

const SUPPORT_MAX = 4;
const USER_MAX = 6;
const FLOOD_MAX = 8;
const HEADER = "X-LiraTek-Support-Key";

function load(): RateLimitModule {
  let mod: RateLimitModule | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require("../rateLimit.js") as RateLimitModule;
  });
  if (!mod) throw new Error("rateLimit module failed to load");
  // Stand-in for supportKey.ts: any request with the header is a verified key.
  mod.registerSupportRateLimitIdentity((req: Request) =>
    req.headers["x-liratek-support-key"] ? `support:5:${String(req.headers["x-liratek-support-key"])}` : null,
  );
  return mod;
}

function appWith(mod: RateLimitModule): Express {
  const app = express();
  app.use("/api/", mod.apiLimiter);
  app.get("/api/thing", (_req, res) => res.status(200).json({ ok: true }));
  return app;
}

const token = (userId: number) =>
  jwt.sign({ userId, role: "admin", sessionToken: `s-${userId}`, tenantId: 5 }, SECRET, { expiresIn: "1h" });

async function hit(app: Express, n: number, set: Record<string, string>): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = request(app).get("/api/thing");
    for (const [k, v] of Object.entries(set)) r.set(k, v);
    out.push((await r).status);
  }
  return out;
}

const ENV = ["API_RATE_LIMIT_MAX", "API_USER_RATE_LIMIT_MAX", "API_IP_FLOOD_RATE_LIMIT_MAX", "API_SUPPORT_RATE_LIMIT_MAX"] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.API_RATE_LIMIT_MAX = "3";
  process.env.API_USER_RATE_LIMIT_MAX = String(USER_MAX);
  process.env.API_IP_FLOOD_RATE_LIMIT_MAX = String(FLOOD_MAX);
  process.env.API_SUPPORT_RATE_LIMIT_MAX = String(SUPPORT_MAX);
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("apiLimiter — support key bucket (LIRA-411)", () => {
  it("limits a support key at its own maximum", async () => {
    const app = appWith(load());
    expect(await hit(app, SUPPORT_MAX + 1, { [HEADER]: "k1" })).toEqual([
      ...Array(SUPPORT_MAX).fill(200),
      429,
    ]);
  });

  it("a busy support key never spends the shop user's bucket or the IP flood cap", async () => {
    const app = appWith(load());
    // Twice the flood cap of support traffic from the same IP...
    await hit(app, FLOOD_MAX * 2, { [HEADER]: "k1" });
    // ...and the shop's user still has their whole budget.
    expect(await hit(app, USER_MAX, { Authorization: `Bearer ${token(3)}` })).toEqual(
      Array(USER_MAX).fill(200),
    );
  });

  it("forged keys get no bucket of their own: each one counts against the IP limit", async () => {
    // Real wiring this time: rateLimit.ts asks supportKey.ts, which asks the
    // service. The service refuses every key, as it would for random ones.
    let mod: RateLimitModule | undefined;
    let verifyCalls = 0;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const sk = require("../supportKey.js") as typeof import("../supportKey.js");
      const refusing = {
        verify: () => {
          verifyCalls++;
          return {
            ok: false as const,
            code: "INVALID_SUPPORT_KEY" as const,
            error: "This support key is not valid for this shop",
            supportKeyId: null,
            tenantId: null,
          };
        },
      };
      sk.setSupportKeyServiceForTests(
        refusing as unknown as import("@liratek/core").SupportKeyService,
      );
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      mod = require("../rateLimit.js") as RateLimitModule;
    });
    if (!mod) throw new Error("rateLimit module failed to load");
    const app = appWith(mod);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const forged = `lts_5_${i.toString(16).padStart(12, "0")}_${"a".repeat(64)}`;
      statuses.push((await request(app).get("/api/thing").set(HEADER, forged)).status);
    }
    // API_RATE_LIMIT_MAX is 3 in this file: the anonymous per-IP bucket.
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(verifyCalls).toBeGreaterThan(0);
  });

  it("a Bearer token in the same request wins: the user's bucket is used", async () => {
    const app = appWith(load());
    expect(
      await hit(app, SUPPORT_MAX + 1, { [HEADER]: "k1", Authorization: `Bearer ${token(3)}` }),
    ).toEqual(Array(SUPPORT_MAX + 1).fill(200));
  });
});
