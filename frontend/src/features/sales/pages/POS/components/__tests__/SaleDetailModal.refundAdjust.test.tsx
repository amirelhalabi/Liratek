/** @jest-environment jsdom */
/**
 * LIRA-412 T042 — refund Discount / Extra on the POS refunds. The refund
 * window is opened with `allowRefundDiscount` / `allowRefundExtra` (a POS
 * sale is a `REFUND_KEPT_CHANGE_TYPES` type, so both apply), and what it
 * reports (onConfirm's 6th argument, the core `RefundAdjustInput`) reaches
 * `api.refundSale` / `api.refundSaleItem` as the LAST argument, after the
 * options. Without it the calls are unchanged.
 *
 * RefundMethodModal is a thin stub here (its own UI is proven in
 * RefundMethodModal.test.tsx); this file proves the WIRING only. The adjust
 * object is built through the shared core schema (`refundAdjustSchema`,
 * rule 24). The `useApi` mock returns ONE stable object (rule 25).
 *
 * Rule 17: written before SaleDetailModal was changed; failure text is in
 * the change report.
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { refundAdjustSchema } from "@liratek/core";
import SaleDetailModal from "../SaleDetailModal";

const mockGetSale = jest.fn();
const mockGetSaleItems = jest.fn();
const mockGetSaleRefundPreview = jest.fn();
const mockRefundSale = jest.fn();
const mockRefundSaleItem = jest.fn();

const ADJUST = refundAdjustSchema.parse({ refundDiscount: { usd: 2, lbp: 0 } });
const LEGS = [{ method: "CASH", currencyCode: "USD", amount: 18 }];

const mockApi = {
  getSale: mockGetSale,
  getSaleItems: mockGetSaleItems,
  getSaleRefundPreview: mockGetSaleRefundPreview,
  refundSale: mockRefundSale,
  refundSaleItem: mockRefundSaleItem,
  updateSaleMetadata: jest.fn(),
  getAllSettings: jest.fn().mockResolvedValue([]),
  getSessionItemRefundPreview: jest.fn(),
  refundSessionBasketItem: jest.fn(),
};

jest.mock("@liratek/ui", () => ({
  ...jest.requireActual("@liratek/ui"),
  useApi: () => mockApi,
}));

jest.mock("@/api/backendApi", () => ({
  getProductUnitsForSaleItems: jest.fn().mockResolvedValue([]),
}));

jest.mock("@/hooks/usePaymentMethods", () => ({
  usePaymentMethods: () => ({
    drawerAffectingMethods: [{ code: "CASH", label: "Cash" }],
  }),
}));

jest.mock("@/hooks/useShopName", () => ({
  useShopInfo: () => ({ name: "Test Shop", phone: "", location: "", logo: "" }),
}));

jest.mock("@/shared/hooks/useModalFocusFix", () => ({
  useModalFocusFix: () => {},
}));

jest.mock("@/features/audit/components/RefundMethodModal", () => ({
  RefundMethodModal: ({
    allowRefundDiscount,
    allowRefundExtra,
    onConfirm,
  }: {
    allowRefundDiscount?: boolean;
    allowRefundExtra?: boolean;
    onConfirm: (
      legs?: unknown,
      unitExtras?: unknown,
      rate?: number,
      kept?: unknown,
      added?: unknown,
      adjust?: unknown,
    ) => void;
  }) => (
    <div data-testid="refund-method-modal">
      <span data-testid="allow-discount">{String(!!allowRefundDiscount)}</span>
      <span data-testid="allow-extra">{String(!!allowRefundExtra)}</span>
      <button
        onClick={() =>
          onConfirm(LEGS, undefined, 90000, undefined, undefined, ADJUST)
        }
      >
        Confirm With Discount (stub)
      </button>
    </div>
  ),
}));

const SALE = {
  id: 4,
  client_id: null,
  client_name: "Walk-in Customer",
  client_phone: null,
  total_amount_usd: 20,
  discount_usd: 0,
  final_amount_usd: 20,
  paid_usd: 20,
  paid_lbp: 0,
  change_given_usd: 0,
  change_given_lbp: 0,
  exchange_rate_snapshot: 90000,
  status: "completed",
  created_at: "2026-12-06 10:00:00",
};

const ITEM = {
  id: 9,
  sale_id: 4,
  product_id: 1,
  quantity: 1,
  sold_price_usd: 20,
  name: "Charger",
  barcode: "12345",
  refunded_quantity: 0,
};

async function openItemRefund() {
  render(<SaleDetailModal saleId={4} onClose={jest.fn()} />);
  await screen.findByText("Sale #4");
  fireEvent.click(await screen.findByTitle("Refund item"));
  fireEvent.click(await screen.findByText(/Refund 1x/));
  await screen.findByTestId("refund-method-modal");
}

describe("SaleDetailModal — refund Discount / Extra", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetSale.mockResolvedValue(SALE);
    mockGetSaleItems.mockResolvedValue([ITEM]);
    mockGetSaleRefundPreview.mockResolvedValue({
      success: true,
      legs: [],
      sessionLinked: false,
      bookedRate: 90000,
      bookedRateSource: "sale",
    });
    mockRefundSaleItem.mockResolvedValue({ success: true, refundId: 700 });
  });

  it('"Refund item" opens the refund window with Discount and Extra offered', async () => {
    await openItemRefund();
    expect(screen.getByTestId("allow-discount")).toHaveTextContent("true");
    expect(screen.getByTestId("allow-extra")).toHaveTextContent("true");
  });

  it("forwards the refund discount to api.refundSaleItem as the last argument", async () => {
    await openItemRefund();
    fireEvent.click(screen.getByText("Confirm With Discount (stub)"));
    await waitFor(() => expect(mockRefundSaleItem).toHaveBeenCalledTimes(1));
    expect(mockRefundSaleItem.mock.calls[0]).toEqual([
      4,
      9,
      1,
      LEGS,
      undefined,
      90000,
      undefined,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ADJUST,
    ]);
  });
});
