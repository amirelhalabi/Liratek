/**
 * LIRA-412 T018 — the owner's "Allow discount" / "Allow extra" switches
 * (`allow_payment_discount` / `allow_payment_extra`) must be readable by a
 * cashier: every payment form reads them to hide the Discount / Extra side.
 * They are NOT admin-only (ADMIN_ONLY_SETTING_KEYS) and NOT redacted, and an
 * offline copy keeps them (they are not snapshot secrets), so an offline PC
 * uses the last known values.
 *
 * Harness follows settingsWhatsappTokenStaff.api.test.ts: REAL router and
 * REAL SettingsService; only the repository underneath is stubbed, so the
 * service's own role filtering runs.
 */

import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../../middleware/audit.js", () => ({
  auditRest: jest.fn(),
}));

jest.mock("../../middleware/auth.js", () => {
  const authenticateJWT = (req: any, res: any, next: any) => {
    const role = req.headers["x-test-role"];
    if (!role) {
      res.status(401).json({ success: false, error: "No token provided" });
      return;
    }
    req.user = {
      userId: 42,
      username: "tester",
      role,
      tenantId: 1,
      sessionToken: "test-session",
    };
    next();
  };
  const requireRole = (roles: string[]) => (req: any, res: any, next: any) => {
    if (!req.user) {
      res.status(401).json({ success: false, error: "Not authenticated" });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
    next();
  };
  return { authenticateJWT, requireAuth: authenticateJWT, requireRole };
});

import express, { type Express } from "express";
import request from "supertest";
import { getSettingsService, isSnapshotSecretSettingKey } from "@liratek/core";
import settingsRouter from "../settings.js";

const KEYS = ["allow_payment_discount", "allow_payment_extra"] as const;

function buildApp(): Express {
  const app = express();
  app.use(express.json());
  app.use("/api/settings", settingsRouter);
  return app;
}

const rows = [
  { id: 1, key_name: "shop_name", value: "Test Shop" },
  { id: 2, key_name: "allow_payment_discount", value: "disabled" },
  { id: 3, key_name: "allow_payment_extra", value: "disabled" },
];

describe("LIRA-412 payment switches reach a cashier", () => {
  const service = getSettingsService();
  const repo = (service as unknown as { repo: Record<string, unknown> }).repo;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(repo as any, "getAllSettings").mockReturnValue(rows as never);
    jest
      .spyOn(repo as any, "getSetting")
      .mockImplementation(((key: string) =>
        rows.find((r) => r.key_name === key)) as never);
    jest
      .spyOn(repo as any, "getSettingValue")
      .mockImplementation(((key: string) =>
        rows.find((r) => r.key_name === key)?.value) as never);
  });

  it("GET /api/settings as staff returns both switches with their values", async () => {
    const res = await request(buildApp())
      .get("/api/settings")
      .set("x-test-role", "staff");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const settings = res.body.settings as Array<{
      key_name: string;
      value: string;
    }>;
    for (const key of KEYS) {
      expect(settings.find((s) => s.key_name === key)?.value).toBe("disabled");
    }
  });

  it.each(KEYS)("GET /api/settings/%s as staff returns the value", async (key) => {
    const res = await request(buildApp())
      .get(`/api/settings/${key}`)
      .set("x-test-role", "staff");

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain("disabled");
  });

  it.each(KEYS)("%s is kept in the offline copy (not a snapshot secret)", (key) => {
    expect(isSnapshotSecretSettingKey(key)).toBe(false);
  });
});
