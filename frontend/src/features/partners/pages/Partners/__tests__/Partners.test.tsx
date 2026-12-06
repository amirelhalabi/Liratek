/**
 * Partners — 4 per-ticket test files merged into one suite
 * (2026-11-11, owner decision: one module boot instead of 4).
 *
 * Each former file is one describe block below, named after it; its own
 * header comment (including its rule-17 failing-first history) is kept at the
 * top of its block, and its test bodies are unchanged. Every former file
 * declared exactly the same jest.mock set and shared mock setup, which is
 * kept once at the top. Each block starts with resetBetweenFiles(), which
 * puts the shared mocks back to how a fresh file would see them, so no block
 * depends on state left by the block above it.
 */

import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import {
  partnerSettleDaysSchema,
  partnerSettleSchema,
  type PartnerSettleDaysPayload,
  type PartnerSettleInput,
} from "@liratek/core";
import { PaymentPolicyProvider, type PaymentPolicy } from "@liratek/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Partners from "../index";

const mockSettle = jest.fn();

// Rule 25: ONE stable object, never a fresh literal per useApi() call.
const mockApi = {
  partners: {
    getAllBalances: jest.fn(),
    getLedger: jest.fn(),
    recordTransaction: jest.fn(),
    settle: mockSettle,
    writeOff: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    deactivate: jest.fn(),
    activate: jest.fn(),
    getBalance: jest.fn(),
    getSettleOpenRows: jest.fn(),
    getSettleMonthRows: jest.fn(),
    getSettleDayDetail: jest.fn(),
    settleDays: jest.fn(),
  },
};

jest.mock("@liratek/ui", () => {
  const actual = jest.requireActual("@liratek/ui");
  return { ...actual, useApi: () => mockApi };
});

// LIRA-346 — Settle opens the by-day sheet (TanStack queries); the old
// balance-based modal is reached through "Settle by amount (old way)".
jest.mock("@/shared/utils/localDay", () => {
  const actual = jest.requireActual("@/shared/utils/localDay");
  return { ...actual, localDay: () => "2026-10-26" };
});

jest.mock("@/features/auth/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, username: "admin", role: "admin" } }),
}));

jest.mock("@/shared/hooks/useModalFocusFix", () => ({
  useModalFocusFix: () => {},
}));

jest.mock("@/hooks/useSellRate", () => ({
  useSellRate: () => ({ sellRate: 89500, buyRate: 89000, isLoading: false }),
}));

function resetBetweenFiles() {
  jest.clearAllMocks();
  (mockSettle as unknown as jest.Mock).mockReset();
  (mockApi.partners.getAllBalances as unknown as jest.Mock).mockReset();
  (mockApi.partners.getLedger as unknown as jest.Mock).mockReset();
  (mockApi.partners.recordTransaction as unknown as jest.Mock).mockReset();
  (mockApi.partners.writeOff as unknown as jest.Mock).mockReset();
  (mockApi.partners.create as unknown as jest.Mock).mockReset();
  (mockApi.partners.update as unknown as jest.Mock).mockReset();
  (mockApi.partners.deactivate as unknown as jest.Mock).mockReset();
  (mockApi.partners.activate as unknown as jest.Mock).mockReset();
  (mockApi.partners.getBalance as unknown as jest.Mock).mockReset();
  (mockApi.partners.getSettleOpenRows as unknown as jest.Mock).mockReset();
  (mockApi.partners.getSettleMonthRows as unknown as jest.Mock).mockReset();
  (mockApi.partners.getSettleDayDetail as unknown as jest.Mock).mockReset();
  (mockApi.partners.settleDays as unknown as jest.Mock).mockReset();
  localStorage.clear();
  sessionStorage.clear();
  jest.useRealTimers();
}

describe("Partners.lira310Waive (LIRA-310)", () => {
  beforeAll(resetBetweenFiles);

  /**
   * LIRA-310 (T010) — Waive on the partner Settle modal, REWRITTEN for
   * LIRA-372 (owner 2026-11-05, rule 24): no settle screen shows Waive any
   * more; the cashier types the discount. These are now guards that the Waive
   * button is NOT offered (by amount and by day) when the payment is short,
   * and that a short payment stays a partial settlement (no discount is
   * invented for the gap).
   *
   * Renders the REAL page + real MultiPaymentInput. The payload is parsed
   * through the core schemas (rule 24).
   */
  /**
   * LIRA-310 (T010) — Waive on the partner Settle modal.
   *
   * Balance $100, $98 handed over → Remaining $2 → Waive puts the gap into the
   * "Forgive (no cash)" line in the payment box, Remaining clears, Confirm stays
   * enabled, and the settlement is sent with `discount.amount_usd = 2`.
   * The discount can never exceed the room after the settlement
   * (`capSettlementDiscount`): discount + gap = that room exactly.
   *
   * Renders the REAL page + real MultiPaymentInput. The payload is parsed
   * through the core `partnerSettleSchema` (rule 24).
   */

  /** One open partner row: For +$100 on 20 Oct (the partner owes the shop). */
  const OPEN_FOR_ROW = {
    kind: "LEDGER" as const,
    id: 11,
    partner_id: 1,
    currency: "USD" as const,
    transaction_type: "FOR_POS",
    direction: "DEBIT" as const,
    reference_table: null,
    reference_id: null,
    notes: null,
    source_txn_id: null,
    created_at: "2026-10-20 09:00:00",
    shop_day: "2026-10-20",
    amount_usd: 100,
    amount_lbp: 0,
    covered_usd: 0,
    covered_lbp: 0,
    remaining_usd: 100,
    remaining_lbp: 0,
    row_scope: "DAY" as const,
    unit_class: "DAY" as const,
    relief_origin: null,
    relief_ref: null,
  };

  function renderPage() {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    return render(
      <QueryClientProvider client={client}>
        <Partners />
      </QueryClientProvider>,
    );
  }

  const PARTNER = {
    id: 1,
    name: "Acme Partner",
    phone: null,
    notes: null,
    is_active: 1,
    system_association: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    usd: 100,
    lbp: 0,
    usdt: 0,
  };

  async function openSettle() {
    renderPage();
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    // LIRA-346: the old balance-based modal, through the sheet's link.
    fireEvent.click(await screen.findByTestId("partner-settle-by-amount"));
    // The payment box is up (USD only, so no "1 USD = … LBP" box — owner
    // 2026-11-01: that box shows only when USD and LBP meet).
    await screen.findByTestId("multi-payment-input");
  }

  function pay(amount: string) {
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid^="payment-amount-"]',
    );
    if (!input) throw new Error("no payment-amount input rendered");
    fireEvent.change(input, { target: { value: amount } });
  }

  // LIRA-318 — the forgive field now lives inside the payment box.
  const discountInput = () =>
    screen.getByTestId("settle-discount-usd") as HTMLInputElement;

  /** LIRA-346 — Settle opens the by-day sheet: 20 Oct For +$100 is picked. */
  async function openByDay() {
    renderPage();
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    expect(
      await screen.findByTestId("partner-settle-payer-usd"),
    ).toHaveTextContent("Acme Partner pays you");
    // The payment box is up (USD only, so no "1 USD = … LBP" box — owner
    // 2026-11-01: that box shows only when USD and LBP meet).
    await screen.findByTestId("multi-payment-input");
  }

  async function submitByDay() {
    const submit = screen.getByTestId("partner-settle-submit");
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mockApi.partners.settleDays).toHaveBeenCalledTimes(1),
    );
    return partnerSettleDaysSchema.parse(
      mockApi.partners.settleDays.mock.calls[0][0],
    );
  }

  // LIRA-413 (FR-007, owner 2026-12-06) — rule 24 rewrite: Waive is back,
  // INSIDE the Discount side of the payment box. What these guard now: the
  // button is offered on a short payment, but nothing is waived unless it
  // is clicked — the $2 stays owed and no discount is invented for the gap.
  // (Clicking it is covered in `Partners.lira412Adjust` below.)
  describe("Partners page — Waive only when clicked (LIRA-310 → LIRA-372 → LIRA-413)", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockApi.partners.getAllBalances.mockResolvedValue([PARTNER]);
      mockApi.partners.getLedger.mockResolvedValue({
        entries: [],
        balance: { usd: 100, lbp: 0, usdt: 0 },
        breakdown: null,
      });
      mockSettle.mockResolvedValue({ success: true, data: { id: 9 } });
      mockApi.partners.getSettleOpenRows.mockResolvedValue([OPEN_FOR_ROW]);
      mockApi.partners.getSettleMonthRows.mockResolvedValue([OPEN_FOR_ROW]);
      mockApi.partners.getSettleDayDetail.mockResolvedValue([]);
      mockApi.partners.settleDays.mockResolvedValue({ success: true, id: 9 });
    });

    it("balance 100, paid 98: Waive offered but not clicked — the $2 stays owed and no discount is sent", async () => {
      await openSettle();
      pay("98");
      expect(await screen.findByTestId("remaining-row")).toBeInTheDocument();
      expect(screen.getByTestId("waive-remaining")).toBeInTheDocument();
      expect(discountInput().value).toBe("");
      fireEvent.click(screen.getByText("Confirm Settlement"));
      await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
      const parsed = partnerSettleSchema.parse(mockSettle.mock.calls[0][0]);
      expect(parsed.amount).toBe(98);
      expect(parsed.discount).toBeUndefined();
    });

    it("by day: owed 100, paid 98 — Waive offered but not clicked, no forgive sent", async () => {
      await openByDay();
      pay("98");
      expect(await screen.findByTestId("remaining-row")).toBeInTheDocument();
      expect(screen.getByTestId("waive-remaining")).toBeInTheDocument();
      const parsed = await submitByDay();
      expect(parsed.per_currency.USD).toEqual({
        payer: "PARTNER",
        payments: [{ method: "CASH", currency_code: "USD", amount: 98 }],
      });
      expect(mockSettle).not.toHaveBeenCalled();
    });
  });
});

describe("Partners.lira318ForgiveLine (LIRA-318)", () => {
  beforeAll(resetBetweenFiles);

  /**
   * LIRA-318 — one discount line inside the payment box on Partners → Settle
   * (owner 2026-10-13). The separate "Discount / Forgive" block below the
   * payment form is gone.
   *
   * LIRA-372 (owner 2026-11-05) — rule 24 rewrite. The line is now the shared
   * "Discount" (`SettleDiscountLine`), capped at $5 / 450,000 LBP, and the
   * LIRA-318 rule "a forgive never moves the payment" is REVERSED: typing a
   * discount sets the payment to owed − discount, even a payment typed by
   * hand (option B). The payload's `discount` shape is unchanged — asserted
   * by parsing it through the core schemas (rule 24).
   *
   * Renders the REAL page + real MultiPaymentInput.
   */

  /** One open partner row: For +$100 on 20 Oct (the partner owes the shop). */
  const OPEN_FOR_ROW = {
    kind: "LEDGER" as const,
    id: 11,
    partner_id: 1,
    currency: "USD" as const,
    transaction_type: "FOR_POS",
    direction: "DEBIT" as const,
    reference_table: null,
    reference_id: null,
    notes: null,
    source_txn_id: null,
    created_at: "2026-10-20 09:00:00",
    shop_day: "2026-10-20",
    amount_usd: 100,
    amount_lbp: 0,
    covered_usd: 0,
    covered_lbp: 0,
    remaining_usd: 100,
    remaining_lbp: 0,
    row_scope: "DAY" as const,
    unit_class: "DAY" as const,
    relief_origin: null,
    relief_ref: null,
  };

  function renderPage() {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    return render(
      <QueryClientProvider client={client}>
        <Partners />
      </QueryClientProvider>,
    );
  }

  const PARTNER = {
    id: 1,
    name: "Acme Partner",
    phone: null,
    notes: null,
    is_active: 1,
    system_association: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    usd: 100,
    lbp: 0,
    usdt: 0,
  };

  async function openSettle() {
    renderPage();
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    // LIRA-346: the old balance-based modal, through the sheet's link.
    fireEvent.click(await screen.findByTestId("partner-settle-by-amount"));
    // The payment box is up (USD only, so no "1 USD = … LBP" box — owner
    // 2026-11-01: that box shows only when USD and LBP meet).
    await screen.findByTestId("multi-payment-input");
  }

  const paymentInput = () => {
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid^="payment-amount-"]',
    );
    if (!input) throw new Error("no payment-amount input rendered");
    return input;
  };

  const forgiveInput = () =>
    screen.getByTestId("settle-discount-usd") as HTMLInputElement;

  /** LIRA-346 — Settle opens the by-day sheet: 20 Oct For +$100 is picked. */
  async function openByDay() {
    renderPage();
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    expect(
      await screen.findByTestId("partner-settle-payer-usd"),
    ).toHaveTextContent("Acme Partner pays you");
    // The payment box is up (USD only, so no "1 USD = … LBP" box — owner
    // 2026-11-01: that box shows only when USD and LBP meet).
    await screen.findByTestId("multi-payment-input");
  }

  async function submitByDay() {
    const submit = screen.getByTestId("partner-settle-submit");
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mockApi.partners.settleDays).toHaveBeenCalledTimes(1),
    );
    return partnerSettleDaysSchema.parse(
      mockApi.partners.settleDays.mock.calls[0][0],
    );
  }

  describe("Partners settle — Discount line inside the payment box (LIRA-318 → LIRA-372)", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockApi.partners.getAllBalances.mockResolvedValue([PARTNER]);
      mockApi.partners.getLedger.mockResolvedValue({
        entries: [],
        balance: { usd: 100, lbp: 0, usdt: 0 },
        breakdown: null,
      });
      mockSettle.mockResolvedValue({ success: true, data: { id: 9 } });
      mockApi.partners.getSettleOpenRows.mockResolvedValue([OPEN_FOR_ROW]);
      mockApi.partners.getSettleMonthRows.mockResolvedValue([OPEN_FOR_ROW]);
      mockApi.partners.getSettleDayDetail.mockResolvedValue([]);
      mockApi.partners.settleDays.mockResolvedValue({ success: true, id: 9 });
    });

    it("renders the Discount line inside the payment summary, not as a separate block", async () => {
      await openSettle();
      const summary = screen.getByTestId("payment-summary");
      expect(
        within(summary).getByTestId("settle-discount-line"),
      ).toBeInTheDocument();
      expect(within(summary).getByText("Discount")).toBeInTheDocument();
      expect(screen.queryByText("Forgive (no cash)")).not.toBeInTheDocument();
      expect(
        screen.queryByText("Discount / Forgive (USD)"),
      ).not.toBeInTheDocument();
    });

    it("typed 80 then discount 5: the payment drops to 95 (owner option B), total 100 then After Discount 95", async () => {
      await openSettle();
      fireEvent.change(paymentInput(), { target: { value: "80" } });
      fireEvent.change(forgiveInput(), { target: { value: "5" } });

      await waitFor(() => expect(paymentInput().value).toBe("95"));
      const summary = screen.getByTestId("payment-summary");
      expect(within(summary).getByText("$100.00")).toBeInTheDocument();
      const after = within(summary).getByTestId("after-page-discount");
      expect(after).toHaveTextContent("After Discount");
      expect(after).toHaveTextContent("$95.00");

      fireEvent.click(screen.getByText("Confirm Settlement"));
      await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
      const parsed = partnerSettleSchema.parse(mockSettle.mock.calls[0][0]);
      expect(parsed.amount).toBe(95);
      expect(parsed.currency).toBe("USD");
      expect(parsed.discount).toEqual(
        expect.objectContaining({ amount_usd: 5, amount_lbp: 0 }),
      );
    });

    it("discount typed while the payment covers everything: the payment drops by it, the discount is sent", async () => {
      await openSettle();
      await waitFor(() => expect(paymentInput().value).toBe("100"));
      fireEvent.change(forgiveInput(), { target: { value: "4" } });
      await waitFor(() => expect(paymentInput().value).toBe("96"));

      fireEvent.click(screen.getByText("Confirm Settlement"));
      await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
      const parsed = partnerSettleSchema.parse(mockSettle.mock.calls[0][0]);
      expect(parsed.amount).toBe(96);
      expect(parsed.discount).toEqual(
        expect.objectContaining({ amount_usd: 4, amount_lbp: 0 }),
      );
    });

    it("payment edited AFTER the discount to the full 100: the extra $5 goes back as change, the settlement stays 95", async () => {
      await openSettle();
      fireEvent.change(forgiveInput(), { target: { value: "5" } });
      await waitFor(() => expect(paymentInput().value).toBe("95"));
      fireEvent.change(paymentInput(), { target: { value: "100" } });

      fireEvent.click(screen.getByText("Confirm Settlement"));
      await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
      const parsed = partnerSettleSchema.parse(mockSettle.mock.calls[0][0]);
      expect(parsed.amount).toBe(95);
      expect(parsed.discount).toEqual(
        expect.objectContaining({ amount_usd: 5 }),
      );
    });

    it("discount typed 20: capped to the $5 max", async () => {
      await openSettle();
      fireEvent.change(forgiveInput(), { target: { value: "20" } });
      expect(await screen.findByTestId("discount-cap-note")).toHaveTextContent(
        "Capped to max ($5.00)",
      );
      await waitFor(() => expect(paymentInput().value).toBe("95"));
    });

    // Regression guard (behaviour unchanged, not failing-first): a paper-only
    // settle has no payment box, so the same Discount line sits below the
    // plain amount and is still sent.
    it("paper-only settle: the Discount line still shows and is sent", async () => {
      await openSettle();
      fireEvent.click(
        within(
          screen.getByTestId("partner-settle-cash-moved-toggle"),
        ).getByRole("checkbox"),
      );
      expect(screen.queryByTestId("payment-summary")).not.toBeInTheDocument();
      const amount = screen.getByTestId(
        "partner-settle-paper-amount",
      ) as HTMLInputElement;
      fireEvent.change(amount, { target: { value: "95" } });
      fireEvent.change(forgiveInput(), { target: { value: "5" } });

      fireEvent.click(screen.getByText("Confirm Settlement"));
      await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
      const parsed = partnerSettleSchema.parse(mockSettle.mock.calls[0][0]);
      expect(parsed.amount).toBe(95);
      expect(parsed.settlementMethod).toBe("CLIENT_ACCOUNT");
      expect(parsed.discount).toEqual(
        expect.objectContaining({ amount_usd: 5, amount_lbp: 0 }),
      );
    });
    // LIRA-346 — the by-day sheet keeps the one Discount line inside the
    // payment box.
    it("by day: typed 80 + discount 5 — the line is in the payment box, the payment drops to 95, discount sent per currency", async () => {
      await openByDay();
      const summary = screen.getByTestId("payment-summary");
      expect(
        within(summary).getByTestId("settle-discount-line"),
      ).toBeInTheDocument();
      fireEvent.change(paymentInput(), { target: { value: "80" } });
      fireEvent.change(forgiveInput(), { target: { value: "5" } });
      await waitFor(() => expect(paymentInput().value).toBe("95"));
      const after = within(summary).getByTestId("after-page-discount");
      expect(after).toHaveTextContent("After Discount");
      expect(after).toHaveTextContent("$95.00");
      const parsed = await submitByDay();
      expect(parsed.per_currency.USD?.payments).toEqual([
        { method: "CASH", currency_code: "USD", amount: 95 },
      ]);
      expect(parsed.per_currency.USD?.forgive).toEqual({ amount: 5 });
    });
  });
});

describe("Partners.lira372 (LIRA-372)", () => {
  beforeAll(resetBetweenFiles);

  /**
   * LIRA-372 — Partners settle (by amount, and by day) shows the ONE shared
   * Discount line (`SettleDiscountLine`), capped at $5 / 450,000 LBP, with no
   * Waive. Owner 2026-11-05: typing a discount sets the payment to
   * owed − discount (option B: even a payment typed by hand), in both
   * directions. Payload keys are read back through the core schemas (rule 24).
   *
   * Renders the REAL page + real MultiPaymentInput.
   */

  /** One open partner row: For +$100 on 20 Oct (the partner owes the shop). */
  const OPEN_FOR_ROW = {
    kind: "LEDGER" as const,
    id: 11,
    partner_id: 1,
    currency: "USD" as const,
    transaction_type: "FOR_POS",
    direction: "DEBIT" as const,
    reference_table: null,
    reference_id: null,
    notes: null,
    source_txn_id: null,
    created_at: "2026-10-20 09:00:00",
    shop_day: "2026-10-20",
    amount_usd: 100,
    amount_lbp: 0,
    covered_usd: 0,
    covered_lbp: 0,
    remaining_usd: 100,
    remaining_lbp: 0,
    row_scope: "DAY" as const,
    unit_class: "DAY" as const,
    relief_origin: null,
    relief_ref: null,
  };

  function renderPage() {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    return render(
      <QueryClientProvider client={client}>
        <Partners />
      </QueryClientProvider>,
    );
  }

  const PARTNER = {
    id: 1,
    name: "Acme Partner",
    phone: null,
    notes: null,
    is_active: 1,
    system_association: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    usd: 100,
    lbp: 0,
    usdt: 0,
  };

  async function openSettle() {
    renderPage();
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    // LIRA-346: the old balance-based modal, through the sheet's link.
    fireEvent.click(await screen.findByTestId("partner-settle-by-amount"));
    // The payment box is up (USD only, so no "1 USD = … LBP" box — owner
    // 2026-11-01: that box shows only when USD and LBP meet).
    await screen.findByTestId("multi-payment-input");
  }

  const paymentInput = () => {
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid^="payment-amount-"]',
    );
    if (!input) throw new Error("no payment-amount input rendered");
    return input;
  };

  const discountInput = () =>
    screen.getByTestId("settle-discount-usd") as HTMLInputElement;

  /** LIRA-346 — Settle opens the by-day sheet: 20 Oct For +$100 is picked. */
  async function openByDay() {
    renderPage();
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    // The payment box is up (USD only, so no "1 USD = … LBP" box — owner
    // 2026-11-01: that box shows only when USD and LBP meet).
    await screen.findByTestId("multi-payment-input");
  }

  async function submitByDay() {
    const submit = screen.getByTestId("partner-settle-submit");
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mockApi.partners.settleDays).toHaveBeenCalledTimes(1),
    );
    return partnerSettleDaysSchema.parse(
      mockApi.partners.settleDays.mock.calls[0][0],
    );
  }

  /** The shop owes the partner $500 on 20 Oct (by-day SHOP payer). */
  const OPEN_SHOP_ROW = {
    ...OPEN_FOR_ROW,
    id: 12,
    direction: "CREDIT" as const,
    transaction_type: "PARTNER_PAYOUT",
    amount_usd: -500,
    remaining_usd: -500,
  };

  function setBalance(usd: number, rows: unknown[]) {
    mockApi.partners.getAllBalances.mockResolvedValue([{ ...PARTNER, usd }]);
    mockApi.partners.getLedger.mockResolvedValue({
      entries: [],
      balance: { usd, lbp: 0, usdt: 0 },
      breakdown: null,
    });
    mockApi.partners.getSettleOpenRows.mockResolvedValue(rows);
    mockApi.partners.getSettleMonthRows.mockResolvedValue(rows);
  }

  const PARTNER_OWES_500 = {
    ...OPEN_FOR_ROW,
    amount_usd: 500,
    remaining_usd: 500,
  };

  describe("Partners settle — one Discount line (LIRA-372)", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      setBalance(500, [PARTNER_OWES_500]);
      mockSettle.mockResolvedValue({ success: true, data: { id: 9 } });
      mockApi.partners.getSettleDayDetail.mockResolvedValue([]);
      mockApi.partners.settleDays.mockResolvedValue({ success: true, id: 9 });
    });

    describe("by amount", () => {
      it("partner owes $500, discount 5 → the pay line reads 495 and the payload carries it", async () => {
        await openSettle();
        await waitFor(() => expect(paymentInput().value).toBe("500"));
        const summary = screen.getByTestId("payment-summary");
        expect(
          within(summary).getByTestId("settle-discount-line"),
        ).toBeInTheDocument();
        expect(within(summary).getByText("Discount")).toBeInTheDocument();
        fireEvent.change(discountInput(), { target: { value: "5" } });
        await waitFor(() => expect(paymentInput().value).toBe("495"));

        fireEvent.click(screen.getByText("Confirm Settlement"));
        await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
        const parsed = partnerSettleSchema.parse(mockSettle.mock.calls[0][0]);
        expect(parsed.amount).toBe(495);
        expect(parsed.discount).toEqual(
          expect.objectContaining({ amount_usd: 5, amount_lbp: 0 }),
        );
      });

      it("the shop owes $500, discount 5 → the pay line reads 495", async () => {
        setBalance(-500, [OPEN_SHOP_ROW]);
        await openSettle();
        await waitFor(() => expect(paymentInput().value).toBe("500"));
        fireEvent.change(discountInput(), { target: { value: "5" } });
        await waitFor(() => expect(paymentInput().value).toBe("495"));
      });

      it("typed 6 → capped at $5 with the note, and 5 is sent", async () => {
        await openSettle();
        fireEvent.change(discountInput(), { target: { value: "6" } });
        expect(
          await screen.findByTestId("discount-cap-note"),
        ).toHaveTextContent("Capped to max ($5.00)");
        await waitFor(() => expect(paymentInput().value).toBe("495"));
        fireEvent.click(screen.getByText("Confirm Settlement"));
        await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
        const parsed = partnerSettleSchema.parse(mockSettle.mock.calls[0][0]);
        expect(parsed.discount).toEqual(
          expect.objectContaining({ amount_usd: 5 }),
        );
      });

      it("a payment typed by hand ($500) is lowered to $495 when 5 is typed (owner option B)", async () => {
        await openSettle();
        fireEvent.change(paymentInput(), { target: { value: "500" } });
        fireEvent.change(discountInput(), { target: { value: "5" } });
        await waitFor(() => expect(paymentInput().value).toBe("495"));
        expect(screen.getByText("Confirm Settlement")).not.toBeDisabled();
      });

      // LIRA-413 — Waive is offered inside the Discount only for a gap of
      // $5 / 450,000 LBP or less; a $100 gap gets none.
      it("no Waive button when the gap is above $5", async () => {
        await openSettle();
        fireEvent.change(paymentInput(), { target: { value: "400" } });
        expect(screen.queryByTestId("waive-remaining")).not.toBeInTheDocument();
      });
    });

    describe("by day", () => {
      it("partner owes $500 on picked days, discount 5 → pay line 495, forgive sent", async () => {
        await openByDay();
        await waitFor(() => expect(paymentInput().value).toBe("500"));
        fireEvent.change(discountInput(), { target: { value: "5" } });
        await waitFor(() => expect(paymentInput().value).toBe("495"));
        const parsed = await submitByDay();
        expect(parsed.per_currency.USD?.payments).toEqual([
          { method: "CASH", currency_code: "USD", amount: 495 },
        ]);
        expect(parsed.per_currency.USD?.forgive).toEqual({ amount: 5 });
      });

      it("the shop owes $500 (SHOP payer): the line shows, discount 3 → pay line 497", async () => {
        setBalance(-500, [OPEN_SHOP_ROW]);
        renderPage();
        fireEvent.click(await screen.findByText("Acme Partner"));
        fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
        await screen.findByTestId("multi-payment-input");
        await waitFor(() => expect(paymentInput().value).toBe("500"));
        fireEvent.change(discountInput(), { target: { value: "3" } });
        await waitFor(() => expect(paymentInput().value).toBe("497"));
        const parsed = await submitByDay();
        expect(parsed.per_currency.USD?.payer).toBe("SHOP");
        expect(parsed.per_currency.USD?.forgive).toEqual({ amount: 3 });
      });

      it("typed 6 is capped at 5; a typed $500 is lowered to $495; no Waive", async () => {
        await openByDay();
        fireEvent.change(paymentInput(), { target: { value: "500" } });
        fireEvent.change(discountInput(), { target: { value: "6" } });
        expect(
          await screen.findByTestId("discount-cap-note"),
        ).toHaveTextContent("Capped to max ($5.00)");
        await waitFor(() => expect(paymentInput().value).toBe("495"));
        expect(screen.queryByTestId("waive-remaining")).not.toBeInTheDocument();
      });
    });
  });
});

describe("Partners.settleRate", () => {
  beforeAll(resetBetweenFiles);

  /**
   * Owner decision 2026-10-07 — a rate the cashier types by hand is sent
   * everywhere, and the transaction row saves it. The partner Settle modal's
   * payment input has a rate box; it used to go nowhere. Now the rate shown
   * there (typed, or the buy rate it starts at) is sent as `exchange_rate` and
   * stamped on the PARTNER_SETTLEMENT row. Stamp-only: the legs are locked to
   * the settlement currency, so nothing converts at it.
   *
   * Renders the REAL page + real MultiPaymentInput and types into its rate
   * box. The payload is parsed through the core `partnerSettleSchema`
   * (rule 24 — field names come from the schema; rule 23 — a key the schema
   * would strip fails here).
   */

  /** One open partner row: For +$100 on 20 Oct (the partner owes the shop). */
  const OPEN_FOR_ROW = {
    kind: "LEDGER" as const,
    id: 11,
    partner_id: 1,
    currency: "USD" as const,
    transaction_type: "FOR_POS",
    direction: "DEBIT" as const,
    reference_table: null,
    reference_id: null,
    notes: null,
    source_txn_id: null,
    created_at: "2026-10-20 09:00:00",
    shop_day: "2026-10-20",
    amount_usd: 100,
    amount_lbp: 0,
    covered_usd: 0,
    covered_lbp: 0,
    remaining_usd: 100,
    remaining_lbp: 0,
    row_scope: "DAY" as const,
    unit_class: "DAY" as const,
    relief_origin: null,
    relief_ref: null,
  };

  function renderPage() {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    return render(
      <QueryClientProvider client={client}>
        <Partners />
      </QueryClientProvider>,
    );
  }

  const BUY_RATE = 89000;
  const TYPED_RATE = 87000;

  const PARTNER = {
    id: 1,
    name: "Acme Partner",
    phone: null,
    notes: null,
    is_active: 1,
    system_association: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    usd: 100,
    lbp: 0,
    usdt: 0,
  };

  async function openSettle() {
    renderPage();
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    // LIRA-346: the old balance-based modal, through the sheet's link.
    fireEvent.click(await screen.findByTestId("partner-settle-by-amount"));
    await screen.findByTestId("multi-payment-input");
  }

  /**
   * Owner 2026-11-01: the "1 USD = … LBP" box shows only when the payment
   * window mixes USD and LBP. A cashier who wants to type a rate first takes a
   * payment line in LBP against the USD owed — that is when the box appears.
   */
  async function payInLbp(): Promise<HTMLElement> {
    const cur = document.querySelector<HTMLSelectElement>(
      '[data-testid^="payment-currency-"]',
    );
    if (!cur) throw new Error("no payment-currency select rendered");
    fireEvent.change(cur, { target: { value: "LBP" } });
    return screen.findByTestId("payment-exchange-rate");
  }

  async function confirm(): Promise<Record<string, unknown>> {
    fireEvent.click(screen.getByText("Confirm Settlement"));
    await waitFor(() => expect(mockSettle).toHaveBeenCalled());
    return mockSettle.mock.calls[0][0] as Record<string, unknown>;
  }

  /** LIRA-346 — Settle opens the by-day sheet: 20 Oct For +$100 is picked. */
  async function openByDay() {
    renderPage();
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    expect(
      await screen.findByTestId("partner-settle-payer-usd"),
    ).toHaveTextContent("Acme Partner pays you");
    await screen.findByTestId("multi-payment-input");
  }

  async function submitByDay() {
    const submit = screen.getByTestId("partner-settle-submit");
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mockApi.partners.settleDays).toHaveBeenCalledTimes(1),
    );
    return partnerSettleDaysSchema.parse(
      mockApi.partners.settleDays.mock.calls[0][0],
    );
  }

  describe("Partners page — Settle sends the rate the cashier used", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockApi.partners.getAllBalances.mockResolvedValue([PARTNER]);
      mockApi.partners.getLedger.mockResolvedValue({
        entries: [],
        balance: { usd: 100, lbp: 0, usdt: 0 },
        breakdown: null,
      });
      mockSettle.mockResolvedValue({ success: true, data: { id: 9 } });
      mockApi.partners.getSettleOpenRows.mockResolvedValue([OPEN_FOR_ROW]);
      mockApi.partners.getSettleMonthRows.mockResolvedValue([OPEN_FOR_ROW]);
      mockApi.partners.getSettleDayDetail.mockResolvedValue([]);
      mockApi.partners.settleDays.mockResolvedValue({ success: true, id: 9 });
    });

    // Owner 2026-11-01: the old modal's legs are locked to the one settlement
    // currency, so USD and LBP never meet there — no rate box to type into.
    // Rewritten (rule 24) from "a hand-typed rate is sent" into a guard of
    // the new rule: the box stays hidden in a single-currency settle.
    it("a single-currency settle shows no rate box", async () => {
      await openSettle();
      expect(screen.queryByTestId("payment-exchange-rate")).toBeNull();
      const parsed = partnerSettleSchema.parse(await confirm());
      expect(parsed.exchange_rate).toBe(BUY_RATE);
    });

    it("a hidden (untouched) rate box still sends the buy rate", async () => {
      await openSettle();
      const parsed = partnerSettleSchema.parse(await confirm());
      expect(parsed.exchange_rate).toBe(BUY_RATE);
    });
    // LIRA-346 — the by-day sheet stamps the same rate (not failing-first:
    // written after the sheet; the old-modal cases above are unchanged).
    it("by day: a hand-typed rate is sent as exchange_rate", async () => {
      await openByDay();
      fireEvent.change(await payInLbp(), {
        target: { value: String(TYPED_RATE) },
      });
      const parsed = await submitByDay();
      expect(parsed.exchange_rate).toBe(TYPED_RATE);
      expect(mockSettle).not.toHaveBeenCalled();
    });

    it("by day: a USD-only box hides the rate and still sends the buy rate", async () => {
      await openByDay();
      expect(screen.queryByTestId("payment-exchange-rate")).toBeNull();
      const parsed = await submitByDay();
      expect(parsed.exchange_rate).toBe(BUY_RATE);
    });
  });
});

describe("Partners.lira412Adjust (LIRA-413)", () => {
  beforeAll(resetBetweenFiles);

  /**
   * LIRA-413 US2 (T032) — the settle Discount moves into the payment box:
   * one field per currency owed, labelled "Discount", Waive inside it
   * (FR-006 / FR-007). The by-day sheet also gets the Extra side (FR-011):
   * the payer pays more than owed, the days close exactly. The old "Settle
   * by amount" path has no `extra` in `partnerSettleSchema`, so it offers
   * the Discount only. The shop switches reach both screens: switched off,
   * nothing is offered and nothing is sent.
   *
   * Payload keys come from the core schemas' input types (rule 24).
   * Renders the REAL page + real MultiPaymentInput.
   *
   * Rule 17: written before the page change and run against it — see the
   * LIRA-413 report for the recorded failures.
   */
  type DaysSection = NonNullable<
    PartnerSettleDaysPayload["per_currency"]["USD"]
  >;
  const EXTRA: keyof DaysSection = "extra";
  const FORGIVE: keyof DaysSection = "forgive";
  const DISCOUNT: keyof PartnerSettleInput = "discount";

  const OPEN_FOR_ROW = {
    kind: "LEDGER" as const,
    id: 11,
    partner_id: 1,
    currency: "USD" as const,
    transaction_type: "FOR_POS",
    direction: "DEBIT" as const,
    reference_table: null,
    reference_id: null,
    notes: null,
    source_txn_id: null,
    created_at: "2026-10-20 09:00:00",
    shop_day: "2026-10-20",
    amount_usd: 100,
    amount_lbp: 0,
    covered_usd: 0,
    covered_lbp: 0,
    remaining_usd: 100,
    remaining_lbp: 0,
    row_scope: "DAY" as const,
    unit_class: "DAY" as const,
    relief_origin: null,
    relief_ref: null,
  };
  const OPEN_SHOP_ROW = {
    ...OPEN_FOR_ROW,
    id: 12,
    direction: "CREDIT" as const,
    transaction_type: "PARTNER_PAYOUT",
    amount_usd: -500,
    remaining_usd: -500,
  };

  const PARTNER = {
    id: 1,
    name: "Acme Partner",
    phone: null,
    notes: null,
    is_active: 1,
    system_association: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    usd: 100,
    lbp: 0,
    usdt: 0,
  };

  function setBalance(usd: number, rows: unknown[]) {
    mockApi.partners.getAllBalances.mockResolvedValue([{ ...PARTNER, usd }]);
    mockApi.partners.getLedger.mockResolvedValue({
      entries: [],
      balance: { usd, lbp: 0, usdt: 0 },
      breakdown: null,
    });
    mockApi.partners.getSettleOpenRows.mockResolvedValue(rows);
    mockApi.partners.getSettleMonthRows.mockResolvedValue(rows);
  }

  function renderPage(policy?: PaymentPolicy) {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const page = (
      <QueryClientProvider client={client}>
        <Partners />
      </QueryClientProvider>
    );
    return render(
      policy ? (
        <PaymentPolicyProvider value={policy}>{page}</PaymentPolicyProvider>
      ) : (
        page
      ),
    );
  }

  async function openByDay(policy?: PaymentPolicy) {
    renderPage(policy);
    fireEvent.click(await screen.findByText("Acme Partner"));
    fireEvent.click(await screen.findByRole("button", { name: "Settle" }));
    await screen.findByTestId("multi-payment-input");
  }

  async function openByAmount(policy?: PaymentPolicy) {
    await openByDay(policy);
    fireEvent.click(await screen.findByTestId("partner-settle-by-amount"));
    await screen.findByTestId("multi-payment-input");
  }

  const paymentInput = () => {
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid^="payment-amount-"]',
    );
    if (!input) throw new Error("no payment-amount input rendered");
    return input;
  };
  const adjustInput = () =>
    screen.getByTestId("settle-discount-usd") as HTMLInputElement;

  async function submitByDay() {
    const submit = screen.getByTestId("partner-settle-submit");
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mockApi.partners.settleDays).toHaveBeenCalledTimes(1),
    );
    return partnerSettleDaysSchema.parse(
      mockApi.partners.settleDays.mock.calls[0][0],
    );
  }

  async function submitByAmount() {
    fireEvent.click(screen.getByText("Confirm Settlement"));
    await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
    return partnerSettleSchema.parse(mockSettle.mock.calls[0][0]);
  }

  const OFF: PaymentPolicy = { allowDiscount: false, allowExtra: false };

  beforeEach(() => {
    jest.clearAllMocks();
    setBalance(100, [OPEN_FOR_ROW]);
    mockSettle.mockResolvedValue({ success: true, data: { id: 9 } });
    mockApi.partners.getSettleDayDetail.mockResolvedValue([]);
    mockApi.partners.settleDays.mockResolvedValue({ success: true, id: 9 });
  });

  describe("by amount (Discount only — the old settle has no extra)", () => {
    it("owes 100, paid 98: Waive sits inside the Discount and sends discount 2", async () => {
      await openByAmount();
      fireEvent.change(paymentInput(), { target: { value: "98" } });
      fireEvent.click(await screen.findByTestId("waive-remaining"));
      await waitFor(() => expect(adjustInput().value).toBe("2"));
      const parsed = await submitByAmount();
      expect(parsed.amount).toBe(98);
      expect(parsed[DISCOUNT]).toEqual(
        expect.objectContaining({ amount_usd: 2, amount_lbp: 0 }),
      );
    });

    it("no Extra side is offered", async () => {
      await openByAmount();
      expect(screen.getByTestId("settle-discount-line")).toBeInTheDocument();
      expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
    });

    it("Discount switched off: no line, no Waive, nothing sent", async () => {
      await openByAmount(OFF);
      expect(screen.queryByTestId("settle-discount-line")).toBeNull();
      fireEvent.change(paymentInput(), { target: { value: "98" } });
      expect(screen.queryByTestId("waive-remaining")).toBeNull();
      const parsed = await submitByAmount();
      expect(parsed[DISCOUNT]).toBeUndefined();
    });

    it("Discount switched off, paper-only settle: no line either", async () => {
      await openByAmount(OFF);
      fireEvent.click(
        within(
          screen.getByTestId("partner-settle-cash-moved-toggle"),
        ).getByRole("checkbox"),
      );
      expect(screen.queryByTestId("settle-discount-line")).toBeNull();
    });
  });

  describe("by day (Discount + Extra)", () => {
    it("the partner owes $100, Extra $5: the line fills $105, extra 5 sent, no forgive", async () => {
      await openByDay();
      await waitFor(() => expect(paymentInput().value).toBe("100"));
      fireEvent.click(screen.getByTestId("discount-mode-extra"));
      fireEvent.change(adjustInput(), { target: { value: "5" } });
      await waitFor(() => expect(paymentInput().value).toBe("105"));
      const parsed = await submitByDay();
      const usd = parsed.per_currency.USD as Record<string, unknown>;
      expect(parsed.per_currency.USD?.payments).toEqual([
        { method: "CASH", currency_code: "USD", amount: 105 },
      ]);
      expect(usd[EXTRA]).toBe(5);
      expect(usd[FORGIVE]).toBeUndefined();
    });

    it("the shop owes $500, Extra $2: the shop pays $502, extra 2 sent", async () => {
      setBalance(-500, [OPEN_SHOP_ROW]);
      await openByDay();
      await waitFor(() => expect(paymentInput().value).toBe("500"));
      fireEvent.click(screen.getByTestId("discount-mode-extra"));
      fireEvent.change(adjustInput(), { target: { value: "2" } });
      await waitFor(() => expect(paymentInput().value).toBe("502"));
      const parsed = await submitByDay();
      expect(parsed.per_currency.USD?.payer).toBe("SHOP");
      expect((parsed.per_currency.USD as Record<string, unknown>)[EXTRA]).toBe(
        2,
      );
    });

    it("Extra typed 9: capped at $5", async () => {
      await openByDay();
      fireEvent.click(screen.getByTestId("discount-mode-extra"));
      fireEvent.change(adjustInput(), { target: { value: "9" } });
      expect(await screen.findByTestId("discount-cap-note")).toHaveTextContent(
        "Capped to max ($5.00)",
      );
      await waitFor(() => expect(paymentInput().value).toBe("105"));
    });

    it("owes 100, paid 98: Waive inside the Discount sends forgive 2", async () => {
      await openByDay();
      fireEvent.change(paymentInput(), { target: { value: "98" } });
      fireEvent.click(await screen.findByTestId("waive-remaining"));
      await waitFor(() => expect(adjustInput().value).toBe("2"));
      const parsed = await submitByDay();
      expect(
        (parsed.per_currency.USD as Record<string, unknown>)[FORGIVE],
      ).toEqual({ amount: 2 });
    });

    it("both switches off: no Discount / Extra / Waive, nothing sent", async () => {
      await openByDay(OFF);
      expect(screen.queryByTestId("settle-discount-line")).toBeNull();
      expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
      fireEvent.change(paymentInput(), { target: { value: "98" } });
      expect(screen.queryByTestId("waive-remaining")).toBeNull();
      const parsed = await submitByDay();
      const usd = parsed.per_currency.USD as Record<string, unknown>;
      expect(usd[FORGIVE]).toBeUndefined();
      expect(usd[EXTRA]).toBeUndefined();
    });
  });
});
