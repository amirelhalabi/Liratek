/** @jest-environment jsdom */
/**
 * LIRA-412 T042 — refund Discount / Extra on the Transactions page's
 * whole-transaction refund. The refund window is opened with
 * `allowRefundDiscount` (only for `REFUND_KEPT_CHANGE_TYPES`, the server's
 * own list, on a refund that hands money out) and `allowRefundExtra` (any
 * refund that hands money out), and what it reports (onConfirm's 6th
 * argument, the core `RefundAdjustInput`) reaches `refundTransaction` as the
 * LAST argument, after the options. Without it the call is unchanged.
 *
 * RefundMethodModal is a thin stub (its UI is proven in
 * RefundMethodModal.test.tsx); this file proves the WIRING only. The adjust
 * object is built through the core schema (`refundAdjustSchema`, rule 24).
 *
 * Rule 17: written before TransactionsViewer was changed; failure text is in
 * the change report.
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { REFUND_KEPT_CHANGE_TYPES, refundAdjustSchema } from "@liratek/core";
import TransactionsViewer from "../TransactionsViewer";

jest.mock("@/features/auth/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, username: "tester", role: "staff" } }),
}));
import {
  getRecentTransactions,
  refundTransaction,
  getRefundBookedRate,
} from "@/api/backendApi";

jest.mock("@/api/backendApi", () => ({
  getRecentTransactions: jest.fn(),
  voidTransaction: jest.fn(),
  refundTransaction: jest.fn(),
  voidCheckoutGroup: jest.fn(),
  voidSessionBasket: jest.fn(),
  refundSessionBasket: jest.fn(),
  getSaleItems: jest.fn(),
  getProductUnitsForSaleItems: jest.fn().mockResolvedValue([]),
  getRefundBookedRate: jest.fn(),
}));

const mockUiApi = {
  getSessionItemRefundPreview: jest.fn(),
  refundSessionBasketItem: jest.fn(),
};

jest.mock("@liratek/ui", () => ({
  ...jest.requireActual("@liratek/ui"),
  useApi: () => mockUiApi,
}));

jest.mock("@/hooks/usePaymentMethods", () => ({
  usePaymentMethods: () => ({
    methods: [],
    drawerAffectingMethods: [{ code: "CASH", label: "Cash" }],
    allMethods: [],
    loading: false,
    refresh: jest.fn(),
  }),
}));

jest.mock("@/hooks/useShopName", () => ({
  useShopInfo: () => ({ name: "Test Shop", phone: "", location: "", logo: "" }),
}));

jest.mock("@/hooks/useSellRate", () => ({
  useSellRate: () => ({ sellRate: 89500, buyRate: 89000, isLoading: false }),
}));

const ADJUST = refundAdjustSchema.parse({ refundDiscount: { usd: 2, lbp: 0 } });
const LEGS = [{ method: "CASH", currencyCode: "USD", amount: 98 }];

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

const mockGetRecentTransactions = getRecentTransactions as jest.MockedFunction<
  typeof getRecentTransactions
>;
const mockRefundTransaction = refundTransaction as jest.MockedFunction<
  typeof refundTransaction
>;
const mockGetRefundBookedRate = getRefundBookedRate as jest.MockedFunction<
  typeof getRefundBookedRate
>;

function saleRow() {
  return {
    id: 3,
    type: "SALE",
    status: "ACTIVE",
    source_table: "sales",
    source_id: 1,
    user_id: 1,
    amount_usd: 100,
    amount_lbp: 0,
    exchange_rate: 90000,
    client_id: null,
    reverses_id: null,
    summary: "Sale #1",
    metadata_json: null,
    device_id: null,
    created_at: "2026-12-06 10:00:00",
    username: "cashier",
    client_name: null,
    session_id: null,
    reversed_by_id: null,
    payments: [
      {
        direction: "in",
        amount: 100,
        signed_amount: 100,
        currency_code: "USD",
        method: "CASH",
      },
    ],
  };
}

async function openRefund() {
  mockGetRecentTransactions.mockResolvedValue([saleRow()] as never);
  render(
    <TransactionsViewer
      limit="50"
      selectedFilters={[]}
      search=""
      from=""
      to=""
    />,
  );
  await waitFor(() => expect(mockGetRecentTransactions).toHaveBeenCalled());
  fireEvent.click(await screen.findByRole("button", { name: "Refund" }));
  await screen.findByTestId("refund-method-modal");
}

describe("TransactionsViewer — refund Discount / Extra (LIRA-412)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRefundBookedRate.mockResolvedValue({
      success: true,
      bookedRate: 90000,
      bookedRateSource: "sale",
    });
    mockRefundTransaction.mockResolvedValue({ success: true, refundId: 42 });
  });

  it("a SALE refund offers both Discount and Extra", async () => {
    // Precondition from core's own list, never hand-typed (rule 24).
    expect(REFUND_KEPT_CHANGE_TYPES).toContain("SALE");
    await openRefund();
    expect(screen.getByTestId("allow-discount")).toHaveTextContent("true");
    expect(screen.getByTestId("allow-extra")).toHaveTextContent("true");
  });

  it("forwards the refund discount to refundTransaction as the last argument", async () => {
    await openRefund();
    fireEvent.click(screen.getByText("Confirm With Discount (stub)"));
    await waitFor(() => expect(mockRefundTransaction).toHaveBeenCalledTimes(1));
    expect(mockRefundTransaction.mock.calls[0]).toEqual([
      3,
      LEGS,
      undefined,
      90000,
      undefined,
      undefined,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ADJUST,
    ]);
  });
});
