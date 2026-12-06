/** @jest-environment jsdom */

/**
 * LIRA-413 T038 (FR-012, owner 2026-12-06) — no-fee payouts get NO
 * "− Discount | + Extra" line: Hold Money pickup and Voucher cancel pass no
 * `adjust` group (and no explicit `mode: "payout"`) to the payment box, so
 * the box keeps the LIRA-382 "− Less | + Extra" line there (guarded in
 * MultiPaymentInput.adjust.test.tsx: "without an explicit mode the payout
 * keeps the LIRA-382 line"). Top-up: TopUpModal.noAdjust.test.tsx; session
 * payout: SessionCheckoutModal.payoutForm.test.tsx.
 *
 * A regression guard on code that already behaves this way — not proven
 * failing-first (rule 17: nothing was re-broken to prove it).
 */

import { render } from "@testing-library/react";
import { HoldMoneyPickupSheet } from "../HoldMoneyPickupSheet";
import { VoucherCancelSheet } from "@/features/vouchers/components/VoucherCancelSheet";
import type { Voucher } from "@/types/electron";

const mockCaptured: { props: Record<string, unknown>[] } = { props: [] };

// Rule 25 — a STABLE useApi() reference.
const mockApi = {
  holdMoney: { collect: jest.fn() },
  vouchers: { cancel: jest.fn() },
};

jest.mock("@liratek/ui", () => ({
  appEvents: { emit: jest.fn(), on: jest.fn(() => () => {}) },
  useApi: () => mockApi,
  DecimalInput: () => <input />,
  MultiPaymentInput: (props: Record<string, unknown>) => {
    mockCaptured.props.push(props);
    return <div data-testid="multi-payment-input" />;
  },
}));

jest.mock("@/hooks/usePaymentMethods", () => ({
  usePaymentMethods: () => ({ methods: [{ code: "CASH", label: "Cash" }] }),
}));

jest.mock("@/hooks/useSellRate", () => ({
  useSellRate: () => ({ buyRate: 89_500, sellRate: 90_000 }),
}));

jest.mock("@/utils/logger", () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

function lastBox(): Record<string, unknown> {
  expect(mockCaptured.props.length).toBeGreaterThan(0);
  return mockCaptured.props[mockCaptured.props.length - 1];
}

beforeEach(() => {
  mockCaptured.props = [];
});

describe("no-fee payouts pass no adjust group (LIRA-413 T038)", () => {
  it("Hold Money pickup: a payout box with no `adjust`", () => {
    render(
      <HoldMoneyPickupSheet
        hold={{ id: 9, client_name: "Rami", remaining_usd: 50, remaining_lbp: 0 }}
        onClose={jest.fn()}
        onCollected={jest.fn()}
      />,
    );
    const box = lastBox();
    expect(box.payer).toBe("payout");
    expect(box.adjust).toBeUndefined();
  });

  it("Voucher cancel: a payout box with no `adjust`", () => {
    const voucher = {
      id: 3,
      code: "V-3",
      sale_usd: 20,
      sale_lbp: 0,
      sale_account_usd: 0,
      sale_account_lbp: 0,
    } as unknown as Voucher;
    render(
      <VoucherCancelSheet
        voucher={voucher}
        onClose={jest.fn()}
        onCancelled={jest.fn()}
      />,
    );
    const box = lastBox();
    expect(box.payer).toBe("payout");
    expect(box.adjust).toBeUndefined();
  });
});
