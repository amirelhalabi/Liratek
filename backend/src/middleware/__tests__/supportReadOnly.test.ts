/**
 * LIRA-411 T014 — the support key can only read (FR-008, FR-009, SC-002).
 *
 * Walks the REAL route table of the web backend: every `/api` router that
 * `server.ts` mounts is imported and mounted at the same prefix, behind the
 * real `supportReadOnly` gate, exactly as server.ts orders them. (server.ts
 * itself is not imported: it listens and starts sweeps at import.)
 *
 * For every route that is not GET (POST/PUT/PATCH/DELETE/all), a request
 * carrying `X-LiraTek-Support-Key` must answer `SUPPORT_READ_ONLY` (HTTP 200
 * envelope) and must never reach the router — a sentinel mounted in front of
 * each router proves no handler (not even the router's own auth) ran. Every
 * deny-list path answers `SUPPORT_DENIED_PATH` for GET and HEAD, whatever the
 * case or trailing slash. Without the header nothing changes.
 *
 * It also pins the mount ORDER in server.ts: the gate comes before
 * invalidateOnMutation, requireOpenTrial, requireWritableSubscription and
 * the first router.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  app: {},
  io: { to: () => ({ emit: () => undefined }), emit: () => undefined },
}));

jest.mock("../../database/connection.js", () => ({
  getDatabase: () => ({}),
  getShopFilePort: () => null,
  getShopRestoreEnvironment: () => null,
}));
jest.mock("../../offline/processorTimer.js", () => ({
  scheduleOfflineRound: () => undefined,
  startOfflineProcessorTimer: () => undefined,
}));

jest.mock("@liratek/core", () => {
  const actual = jest.requireActual<typeof import("@liratek/core")>("@liratek/core");
  return { ...actual, JWT_SECRET: "test-secret-at-least-32-characters-long!", JWT_EXPIRES_IN: "7d" };
});

import fs from "node:fs";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response, type Router } from "express";
import request from "supertest";
import { SupportKeyService, type SupportKeyRepository } from "@liratek/core";
import { supportReadOnly, SUPPORT_DENIED_PATHS } from "../supportReadOnly.js";
import { setSupportKeyServiceForTests } from "../supportKey.js";

const SERVER_TS = fs.readFileSync(path.join(__dirname, "../../server.ts"), "utf8");
const KEY = `lts_5_0123456789ab_${"f".repeat(64)}`;

interface Mount {
  prefix: string;
  file: string;
}

/** `import fooRoutes from "./api/foo.js"` + `app.use("/api/foo", fooRoutes)`. */
function mountsFromServerTs(): Mount[] {
  const imports = new Map<string, string>();
  for (const m of SERVER_TS.matchAll(/^import (\w+) from "\.\/api\/([\w.-]+)\.js";/gm)) {
    imports.set(m[1], m[2]);
  }
  const mounts: Mount[] = [];
  for (const m of SERVER_TS.matchAll(/^app\.use\("(\/api\/[^"]+)", (\w+)\);/gm)) {
    const file = imports.get(m[2]);
    if (file) mounts.push({ prefix: m[1], file });
  }
  return mounts;
}

interface RouteLayer {
  route?: { path: string | string[]; methods: Record<string, boolean> };
}

interface WalkedRoute {
  method: string;
  url: string;
  mount: string;
}

function concrete(p: string): string {
  return p.replace(/:(\w+)(\([^)]*\))?\??/g, "1").replace(/\*/g, "x");
}

let reached: string[] = [];
let app: Express;
const writeRoutes: WalkedRoute[] = [];
const readRoutes: WalkedRoute[] = [];
let mounts: Mount[] = [];

beforeAll(() => {
  // A service whose repository knows no keys: verify() refuses, nothing is
  // recorded, nothing touches a database.
  const emptyRepo = {
    findByKeyId: () => null,
    insertCall: () => 0,
  } as unknown as SupportKeyRepository;
  setSupportKeyServiceForTests(new SupportKeyService({ repo: emptyRepo }));

  mounts = mountsFromServerTs();
  app = express();
  app.use(express.json());
  app.use(supportReadOnly);
  for (const m of mounts) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(`../../api/${m.file}.js`) as { default: Router };
    const router = mod.default;
    const sentinel = (req: Request, _res: Response, next: NextFunction) => {
      reached.push(`${req.method} ${req.originalUrl}`);
      next();
    };
    app.use(m.prefix, sentinel, router);
    const stack = (router as unknown as { stack: RouteLayer[] }).stack;
    for (const layer of stack) {
      if (!layer.route) continue;
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const p of paths) {
        for (const [method, on] of Object.entries(layer.route.methods)) {
          if (!on) continue;
          const url = `${m.prefix}${concrete(p) === "/" ? "" : concrete(p)}`;
          const entry = { method: method === "_all" ? "post" : method, url, mount: m.prefix };
          if (method === "get" || method === "head") readRoutes.push(entry);
          else writeRoutes.push(entry);
        }
      }
    }
  }
});

afterAll(() => setSupportKeyServiceForTests(null));
beforeEach(() => {
  reached = [];
});

describe("route table sanity", () => {
  it("found every router server.ts mounts and a real number of write routes", () => {
    expect(mounts.length).toBeGreaterThan(55);
    expect(writeRoutes.length).toBeGreaterThan(200);
    expect(readRoutes.length).toBeGreaterThan(200);
  });
});

describe("every non-GET route is refused with the support header", () => {
  it("answers SUPPORT_READ_ONLY and never reaches the router", async () => {
    const failures: string[] = [];
    for (const r of writeRoutes) {
      const agent = request(app);
      const res = await agent[r.method as "post" | "put" | "patch" | "delete"](r.url)
        .set("X-LiraTek-Support-Key", KEY)
        .send({ amount: 1 });
      if (res.status !== 200 || res.body?.code !== "SUPPORT_READ_ONLY" || res.body?.success !== false) {
        failures.push(`${r.method.toUpperCase()} ${r.url} → ${res.status} ${JSON.stringify(res.body)}`);
      }
    }
    expect(failures).toEqual([]);
    expect(reached).toEqual([]);
  });

  it("refuses a write even when a Bearer token comes with the key", async () => {
    const res = await request(app)
      .post("/api/sales/process")
      .set("X-LiraTek-Support-Key", KEY)
      .set("Authorization", "Bearer whatever");
    expect(res.body).toMatchObject({ success: false, code: "SUPPORT_READ_ONLY" });
    expect(reached).toEqual([]);
  });

  it("refuses an empty or malformed header value too", async () => {
    for (const value of ["", "nope"]) {
      const res = await request(app).delete("/api/clients/1").set("X-LiraTek-Support-Key", value);
      expect(res.body).toMatchObject({ success: false, code: "SUPPORT_READ_ONLY" });
    }
    expect(reached).toEqual([]);
  });
});

describe("deny list", () => {
  const samples = (): string[] =>
    SUPPORT_DENIED_PATHS.flatMap((d) =>
      d.kind === "exact" ? [d.path, d.path.toUpperCase(), `${d.path}/`] : [d.path, `${d.path}/x/1`, `${d.path.toUpperCase()}/x`],
    );

  it("lists the sensitive and side-effecting reads (research R3)", () => {
    const paths = SUPPORT_DENIED_PATHS.map((d) => d.path);
    for (const p of [
      "/api/admin",
      "/api/auth",
      "/api/settings",
      "/api/backup",
      "/api/restore",
      "/api/offline",
      "/api/support-access",
      "/api/loto/checkpoints/scheduled",
      // LIRA-415 T031: who connected ChatGPT, and the shop's call record.
      "/api/chatgpt-connections",
    ]) {
      expect(paths).toContain(p);
    }
  });

  it.each(["GET", "HEAD"])("refuses every deny-list path on %s, never reaching a router", async (method) => {
    const failures: string[] = [];
    for (const url of samples()) {
      const r = method === "GET" ? request(app).get(url) : request(app).head(url);
      const res = await r.set("X-LiraTek-Support-Key", KEY);
      // HEAD has no body: the refusal is proven by the router never running.
      if (method === "GET" && res.body?.code !== "SUPPORT_DENIED_PATH") {
        failures.push(`${url} → ${res.status} ${JSON.stringify(res.body)}`);
      }
    }
    expect(failures).toEqual([]);
    expect(reached).toEqual([]);
  });

  it("a support key cannot read the ChatGPT connections list or its calls (LIRA-415 T031)", async () => {
    for (const url of ["/api/chatgpt-connections", "/api/chatgpt-connections/calls", "/API/ChatGPT-Connections"]) {
      const res = await request(app).get(url).set("X-LiraTek-Support-Key", KEY);
      expect(res.body).toMatchObject({ success: false, code: "SUPPORT_DENIED_PATH" });
    }
    expect(reached).toEqual([]);
  });

  it("an encoded or doubled path cannot slip past the deny list", async () => {
    for (const url of ["/api/%61dmin/tenants", "//api/settings", "/api/settings//x", "/api/Loto/Checkpoints/Scheduled/"]) {
      const res = await request(app).get(url).set("X-LiraTek-Support-Key", KEY);
      expect(res.body).toMatchObject({ success: false, code: "SUPPORT_DENIED_PATH" });
    }
    expect(reached).toEqual([]);
  });
});

describe("allowed reads", () => {
  it("a GET outside the deny list passes the gate (then the key is checked)", async () => {
    const res = await request(app).get("/api/transactions/recent").set("X-LiraTek-Support-Key", KEY);
    // The key is unknown to the fake repo: verify refuses it, still before any router.
    expect(res.body).toMatchObject({ success: false, code: "INVALID_SUPPORT_KEY" });
    expect(reached).toEqual([]);
  });

  it("with a Bearer token the gate lets a read through to the router (the key is ignored)", async () => {
    await request(app).get("/api/transactions/recent").set("X-LiraTek-Support-Key", KEY).set("Authorization", "Bearer x");
    expect(reached).toEqual(["GET /api/transactions/recent"]);
  });
});

describe("without the header nothing changes", () => {
  it("a write reaches its router", async () => {
    await request(app).post("/api/sales/process").send({});
    expect(reached).toEqual(["POST /api/sales/process"]);
  });

  it("a deny-list read reaches its router", async () => {
    await request(app).get("/api/settings");
    expect(reached).toEqual(["GET /api/settings"]);
  });
});

describe("server.ts mount order", () => {
  it("mounts supportReadOnly after apiLimiter and before every gate and router", () => {
    const at = (needle: string) => {
      const i = SERVER_TS.indexOf(needle);
      if (i < 0) throw new Error(`not found in server.ts: ${needle}`);
      return i;
    };
    const gate = at("app.use(supportReadOnly);");
    expect(gate).toBeGreaterThan(at('app.use("/api/", apiLimiter);'));
    expect(gate).toBeLessThan(at("app.use(invalidateOnMutation);"));
    expect(gate).toBeLessThan(at("app.use(requireOpenTrial);"));
    expect(gate).toBeLessThan(at("app.use(requireWritableSubscription);"));
    expect(gate).toBeLessThan(at('app.use("/api/auth/google", googleAuthRoutes);'));
  });
});
