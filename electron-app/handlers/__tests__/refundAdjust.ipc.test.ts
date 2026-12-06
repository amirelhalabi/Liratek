/**
 * LIRA-412 US4 (T041) — refund Discount / Extra, IPC forwarding (rule 23).
 * Every refund channel validates `refundDiscount` / `refundExtra` with the
 * REAL core schema (`refundAdjustSchema` keys) and forwards them to the SAME
 * service the REST routes use:
 *   - `transactions:refund`, `sales:refund`: 7th / 8th positional arguments;
 *   - `sales:refund-item`: body keys;
 *   - `transactions:refund-session-basket-item`: flat body keys, spread.
 * Field names come from the schema (rule 24).
 *
 * Rule 17 disclosure: written AFTER the handler change — NOT proven
 * failing-first. The repository guard (packages/core refundAdjust.test.ts) was.
 */

import { ipcMain } from "electron";
import { registerTransactionHandlers } from "../transactionHandlers";
import { registerSalesHandlers } from "../salesHandlers";
import {
  getSalesService,
  getTransactionService,
  refundAdjustSchema,
  sessionItemRefundSchema,
} from "@liratek/core";
import { requireRole } from "../../session";

jest.mock("electron", () => ({
  ipcMain: { handle: jest.fn() },
}));

const mockSalesService = { refundSaleItem: jest.fn() };

jest.mock("@liratek/core", () => {
  const actual = jest.requireActual("@liratek/core");
  return {
    ...actual,
    getTransactionService: jest.fn(),
    getSalesService: jest.fn(),
    getReportingService: jest.fn(() => ({})),
    getUserRepository: jest.fn(),
  };
});

jest.mock("../../session", () => ({
  requireRole: jest.fn(),
}));

jest.mock("../auditHelper", () => ({
  audit: jest.fn(),
}));

describe("LIRA-412 refund Discount / Extra — IPC forwarding", () => {
  const mockTxnService = {
    refundTransaction: jest.fn(),
    refundSessionBasketItem: jest.fn(),
    refundBySaleId: jest.fn(),
  };
  let handlers: Map<string, (...args: unknown[]) => unknown>;
  const legs = [{ method: "CASH", currencyCode: "USD", amount: 95 }];
  const adjust = refundAdjustSchema.parse({
    refundDiscount: { usd: 5 },
    refundExtra: { lbp: 0 },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = new Map();
    (ipcMain.handle as jest.Mock).mockImplementation((channel, handler) => {
      handlers.set(channel, handler);
    });
    (getTransactionService as jest.Mock).mockReturnValue(mockTxnService);
    (getSalesService as jest.Mock).mockReturnValue(mockSalesService);
    (requireRole as jest.Mock).mockReturnValue({ ok: true, userId: 7 });
    registerTransactionHandlers();
    registerSalesHandlers();
  });

  it("transactions:refund forwards the 7th / 8th positional refundDiscount / refundExtra", async () => {
    mockTxnService.refundTransaction.mockReturnValue(801);
    await handlers.get("transactions:refund")!(
      { sender: { id: 1 } },
      42,
      legs,
      undefined,
      89000,
      undefined,
      undefined,
      adjust.refundDiscount,
      adjust.refundExtra,
    );
    expect(mockTxnService.refundTransaction).toHaveBeenCalledWith(
      42,
      7,
      expect.objectContaining({
        refundDiscount: { usd: 5 },
        refundExtra: { lbp: 0 },
      }),
    );
  });

  it("transactions:refund rejects a negative discount BEFORE the service is called", async () => {
    const result = (await handlers.get("transactions:refund")!(
      { sender: { id: 1 } },
      42,
      legs,
      undefined,
      89000,
      undefined,
      undefined,
      { usd: -5 },
    )) as { success: boolean };
    expect(result.success).toBe(false);
    expect(mockTxnService.refundTransaction).not.toHaveBeenCalled();
  });

  it("sales:refund forwards the 7th / 8th positional refundDiscount / refundExtra", async () => {
    mockTxnService.refundBySaleId.mockReturnValue(803);
    await handlers.get("sales:refund")!(
      { sender: { id: 1 } },
      9,
      legs,
      undefined,
      89000,
      undefined,
      undefined,
      adjust.refundDiscount,
      adjust.refundExtra,
    );
    expect(mockTxnService.refundBySaleId).toHaveBeenCalledWith(
      9,
      7,
      expect.objectContaining({
        refundDiscount: { usd: 5 },
        refundExtra: { lbp: 0 },
      }),
    );
  });

  it("sales:refund-item forwards refundDiscount / refundExtra body keys", async () => {
    mockSalesService.refundSaleItem.mockReturnValue({
      success: true,
      refundId: 805,
    });
    await handlers.get("sales:refund-item")!(
      { sender: { id: 1 } },
      {
        saleId: 9,
        saleItemId: 3,
        refundQuantity: 1,
        refundLegs: legs,
        ...adjust,
      },
    );
    expect(mockSalesService.refundSaleItem).toHaveBeenCalledWith(
      expect.objectContaining({
        refundDiscount: { usd: 5 },
        refundExtra: { lbp: 0 },
        userId: 7,
      }),
    );
  });

  it("transactions:refund-session-basket-item spreads the schema's refundDiscount / refundExtra", async () => {
    mockTxnService.refundSessionBasketItem.mockReturnValue({
      refundTransactionId: 900,
    });
    const body = sessionItemRefundSchema.parse({
      sessionId: 3,
      transactionId: 11,
      saleItemId: 5,
      quantity: 1,
      refundLegs: legs,
      refundExtra: { usd: 1 },
    });
    await handlers.get("transactions:refund-session-basket-item")!(
      { sender: { id: 1 } },
      body,
    );
    expect(mockTxnService.refundSessionBasketItem).toHaveBeenCalledWith(
      expect.objectContaining({ refundExtra: { usd: 1 }, userId: 7 }),
    );
  });
});
