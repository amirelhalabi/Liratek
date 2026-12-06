/**
 * LIRA-412 US4 (T041) — refund Discount / Extra, REST parity with the IPC
 * handlers (rule 23): every refund route validates `refundDiscount` /
 * `refundExtra` with the SAME core schema keys and forwards them to the
 * SAME service. Field names come from the schema (rule 24).
 *
 * Rule 17 disclosure: written AFTER the route change — NOT proven
 * failing-first (the repository guard, packages/core refundAdjust.test.ts,
 * was).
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
import {
  getSalesService,
  getTransactionService,
  refundAdjustSchema,
  sessionItemRefundSchema,
} from "@liratek/core";
import transactionsRouter from "../transactions.js";
import salesRouter from "../sales.js";

function app(): Express {
  const a = express();
  a.use(express.json());
  a.use("/api/transactions", transactionsRouter);
  a.use("/api/sales", salesRouter);
  return a;
}

describe("LIRA-412 refund Discount / Extra — REST forwarding", () => {
  const txnService = getTransactionService();
  const salesService = getSalesService();
  const legs = [{ method: "CASH", currencyCode: "USD", amount: 95 }];
  const adjust = refundAdjustSchema.parse({
    refundDiscount: { usd: 5 },
    refundExtra: { lbp: 0 },
  });

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it("POST /api/transactions/:id/refund forwards refundDiscount / refundExtra", async () => {
    const spy = jest
      .spyOn(txnService, "refundTransaction")
      .mockReturnValue(801);
    const res = await request(app())
      .post("/api/transactions/42/refund")
      .set("x-test-role", "admin")
      .send({ refundLegs: legs, ...adjust });
    expect(res.body).toEqual({ success: true, refundId: 801 });
    expect(spy).toHaveBeenCalledWith(
      42,
      42,
      expect.objectContaining({
        refundDiscount: { usd: 5 },
        refundExtra: { lbp: 0 },
      }),
    );
  });

  it("a negative discount is refused with the 200 envelope and never reaches the service", async () => {
    const spy = jest
      .spyOn(txnService, "refundTransaction")
      .mockReturnValue(801);
    const res = await request(app())
      .post("/api/transactions/42/refund")
      .set("x-test-role", "admin")
      .send({ refundLegs: legs, refundDiscount: { usd: -5 } });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("POST /api/sales/:id/refund forwards refundDiscount / refundExtra", async () => {
    const spy = jest.spyOn(txnService, "refundBySaleId").mockReturnValue(803);
    const res = await request(app())
      .post("/api/sales/9/refund")
      .set("x-test-role", "admin")
      .send({ refundLegs: legs, ...adjust });
    expect(res.body).toEqual({ success: true, refundId: 803 });
    expect(spy).toHaveBeenCalledWith(
      9,
      42,
      expect.objectContaining({ refundDiscount: { usd: 5 } }),
    );
  });

  it("POST /api/sales/:id/refund-item forwards refundDiscount / refundExtra", async () => {
    const spy = jest
      .spyOn(salesService, "refundSaleItem")
      .mockReturnValue({ success: true, refundId: 805 });
    await request(app())
      .post("/api/sales/9/refund-item")
      .set("x-test-role", "admin")
      .send({ saleItemId: 3, refundQuantity: 1, refundLegs: legs, ...adjust });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        refundDiscount: { usd: 5 },
        refundExtra: { lbp: 0 },
        userId: 42,
      }),
    );
  });

  it("POST session item refund forwards the schema's refundDiscount / refundExtra", async () => {
    const spy = jest
      .spyOn(txnService, "refundSessionBasketItem")
      .mockReturnValue({ refundTransactionId: 900 } as never);
    const body = sessionItemRefundSchema.parse({
      sessionId: 3,
      transactionId: 11,
      saleItemId: 5,
      quantity: 1,
      refundLegs: legs,
      refundExtra: { usd: 1 },
    });
    const { sessionId: _sessionId, ...rest } = body;
    await request(app())
      .post("/api/transactions/session-basket/3/items/refund")
      .set("x-test-role", "admin")
      .send(rest);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ refundExtra: { usd: 1 }, userId: 42 }),
    );
  });
});
