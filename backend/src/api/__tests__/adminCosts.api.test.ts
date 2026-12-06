/**
 * LIRA-412 phase 2 — `GET /api/admin/costs` (superadmin only).
 * The reader is replaced; this checks the guard, the envelope and `?refresh=1`.
 */
import { jest } from "@jest/globals";
import express from "express";
import request from "supertest";

jest.mock("../../server.js", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const read = jest.fn<(opts?: { refresh?: boolean }) => Promise<unknown>>();
jest.mock("../../health/costs/index.js", () => ({
  getCostsReader: () => ({ read }),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const routes = require("../adminCosts").default as express.Router;

function app(user: Record<string, unknown> | undefined) {
  const a = express();
  a.use((req, _res, next) => {
    (req as unknown as { user?: unknown }).user = user;
    next();
  });
  a.use("/api/admin/costs", routes);
  return a;
}

const SUPER = { role: "super_admin", tenantId: null };

describe("GET /api/admin/costs", () => {
  beforeEach(() => read.mockReset());

  it("returns the summary in the envelope", async () => {
    read.mockResolvedValue({
      month: "2026-12",
      totalMonthToDateUsd: 1,
      services: [],
    });
    const res = await request(app(SUPER)).get("/api/admin/costs");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { month: "2026-12", totalMonthToDateUsd: 1, services: [] },
    });
    expect(read).toHaveBeenCalledWith({ refresh: false });
  });

  it("?refresh=1 forces a new read", async () => {
    read.mockResolvedValue({
      month: "2026-12",
      totalMonthToDateUsd: 0,
      services: [],
    });
    await request(app(SUPER)).get("/api/admin/costs?refresh=1");
    expect(read).toHaveBeenCalledWith({ refresh: true });
  });

  it("a shop admin is refused", async () => {
    const res = await request(app({ role: "admin", tenantId: 3 })).get(
      "/api/admin/costs",
    );
    expect(res.status).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });

  it("a reader failure is success:false, HTTP 200", async () => {
    read.mockRejectedValue(new Error("boom"));
    const res = await request(app(SUPER)).get("/api/admin/costs");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: false,
      code: "INTERNAL_ERROR",
      error: "Costs could not be read",
    });
  });
});
