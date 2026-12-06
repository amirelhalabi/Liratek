/**
 * Debts — LIRA-413 US2 (T030): the settle Discount moves into the payment
 * box (one field per currency owed, labelled "Discount", Waive inside) and
 * gains an Extra side. The shop switches reach it.
 *
 * Owes $100: Discount $2 → the line fills $98 and the repayment carries
 * `discount.amount_usd` 2; Extra $5 → the line fills $105, the repayment
 * reduces the debt by $100 and carries `extra_usd` 5 with no discount.
 * Payload keys from the schema's input type (rule 24).
 *
 * Rule 17: written before the page change and run against it — see the
 * LIRA-413 report for the recorded failure.
 */
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { type ReactNode } from "react";
import { addRepaymentSchema, type AddRepaymentInput } from "@liratek/core";
import { PaymentPolicyProvider, type PaymentPolicy } from "@liratek/ui";
import Debts from "../index";

const mockGetDebtors = jest.fn();

const mockGetClientDebtHistory = jest.fn();

const mockGetClientBalance = jest.fn();

const mockGetClientDebtTotal = jest.fn();

const mockAddRepayment = jest.fn();

const mockGetOpenDebtItems = jest.fn();

const mockApi = {
  getDebtors: (...a: unknown[]) => mockGetDebtors(...a),
  getClientDebtHistory: (...a: unknown[]) => mockGetClientDebtHistory(...a),
  getClientBalance: (...a: unknown[]) => mockGetClientBalance(...a),
  getClientDebtTotal: (...a: unknown[]) => mockGetClientDebtTotal(...a),
  addRepayment: (...a: unknown[]) => mockAddRepayment(...a),
  getOpenDebtItems: (...a: unknown[]) => mockGetOpenDebtItems(...a),
  cashOut: jest.fn(),
  addAccountEntry: jest.fn(),
  getTransactionById: jest.fn(),
  getSaleItems: jest.fn(),
  getCustomServiceById: jest.fn(),
  getSale: jest.fn(),
};

jest.mock("@liratek/ui", () => {
  const actual = jest.requireActual("@liratek/ui");
  return {
    ...actual,
    useApi: () => mockApi,
    appEvents: { emit: jest.fn() },
    PageHeader: ({
      title,
      actions,
    }: {
      title: string;
      actions?: ReactNode;
    }) => (
      <div>
        <h1>{title}</h1>
        {actions}
      </div>
    ),
    Select: () => null,
    ServiceTypeTabs: () => null,
  };
});

jest.mock("@/features/auth/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, username: "admin", role: "admin" } }),
}));

jest.mock("@/hooks/useSellRate", () => ({
  useSellRate: () => ({ sellRate: 90500, buyRate: 90000, isLoading: false }),
}));

const CASH = {
  code: "CASH",
  label: "Cash",
  affects_drawer: 1,
  drawer_name: "General",
};

const ACCOUNT = {
  code: "CUSTOMER_ACCOUNT",
  label: "Customer Account",
  affects_drawer: 0,
  drawer_name: "General",
};

jest.mock("@/hooks/usePaymentMethods", () => ({
  usePaymentMethods: () => ({
    methods: [CASH, ACCOUNT],
    drawerAffectingMethods: [CASH],
    allMethods: [CASH, ACCOUNT],
    loading: false,
    refresh: jest.fn(),
  }),
}));

jest.mock("@/shared/hooks/useModalFocusFix", () => ({
  useModalFocusFix: () => {},
}));

jest.mock("@/api/backendApi", () => ({
  getDebtAging: jest.fn().mockResolvedValue(null),
}));

jest.mock("@/utils/logger", () => ({
  __esModule: true,
  default: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

function resetBetweenFiles() {
  jest.clearAllMocks();
  (mockGetDebtors as unknown as jest.Mock).mockReset();
  (mockGetClientDebtHistory as unknown as jest.Mock).mockReset();
  (mockGetClientBalance as unknown as jest.Mock).mockReset();
  (mockGetClientDebtTotal as unknown as jest.Mock).mockReset();
  (mockAddRepayment as unknown as jest.Mock).mockReset();
  (mockGetOpenDebtItems as unknown as jest.Mock).mockReset();
  (mockApi.cashOut as unknown as jest.Mock).mockReset();
  (mockApi.addAccountEntry as unknown as jest.Mock).mockReset();
  (mockApi.getTransactionById as unknown as jest.Mock).mockReset();
  (mockApi.getSaleItems as unknown as jest.Mock).mockReset();
  (mockApi.getCustomServiceById as unknown as jest.Mock).mockReset();
  (mockApi.getSale as unknown as jest.Mock).mockReset();
  localStorage.clear();
  sessionStorage.clear();
  jest.useRealTimers();
}

const EXTRA_USD: keyof AddRepaymentInput = "extra_usd";
const DISCOUNT: keyof AddRepaymentInput = "discount";

describe("Debts — settle Discount / Extra in the payment box (LIRA-413)", () => {
  beforeAll(resetBetweenFiles);
  beforeEach(() => {
    jest.clearAllMocks();
    mockAddRepayment.mockResolvedValue({ success: true, id: 1 });
  });

  function setDebt(usd: number) {
    mockGetDebtors.mockResolvedValue([
      {
        id: 2,
        full_name: "Adjust Demo",
        phone_number: "03999222",
        total_debt: usd,
        total_debt_usd: usd,
        total_debt_lbp: 0,
      },
    ]);
    mockGetClientDebtHistory.mockResolvedValue([
      {
        id: 1,
        client_id: 2,
        transaction_id: null,
        transaction_type: "Loto Debt",
        amount_usd: usd,
        amount_lbp: 0,
        note: "debt",
        created_at: "2026-10-01 09:00:00",
        created_by: 1,
        session_id: null,
        is_refunded: 0,
      },
    ]);
    mockGetClientDebtTotal.mockResolvedValue(usd);
    mockGetClientBalance.mockResolvedValue({
      success: true,
      data: { balance_usd: usd, balance_lbp: 0 },
    });
    mockGetOpenDebtItems.mockResolvedValue([]);
  }

  const amountValue = () =>
    document
      .querySelector<HTMLInputElement>('[data-testid^="payment-amount-"]')
      ?.value.replace(/,/g, "");
  const sent = () =>
    addRepaymentSchema.parse(mockAddRepayment.mock.calls[0][0]);

  async function openSettle(usd: number, policy?: PaymentPolicy) {
    setDebt(usd);
    render(
      policy ? (
        <PaymentPolicyProvider value={policy}>
          <Debts />
        </PaymentPolicyProvider>
      ) : (
        <Debts />
      ),
    );
    fireEvent.click(await screen.findByText("Settle Debt"));
    await waitFor(() => expect(mockGetOpenDebtItems).toHaveBeenCalled());
    await waitFor(() => expect(amountValue()).toBe(String(usd)));
  }

  it("the line reads Discount (never Forgive), with a field only for the currency owed", async () => {
    await openSettle(100);
    expect(screen.queryByText(/Forgive/)).toBeNull();
    expect(screen.getByTestId("settle-discount-usd")).toBeInTheDocument();
    expect(screen.queryByTestId("settle-discount-lbp")).toBeNull();
    expect(screen.getByTestId("discount-mode-extra")).toBeInTheDocument();
  });

  it("Discount $2 on $100: the line fills $98 and the repayment carries the discount", async () => {
    await openSettle(100);
    fireEvent.change(screen.getByTestId("settle-discount-usd"), {
      target: { value: "2" },
    });
    await waitFor(() => expect(amountValue()).toBe("98"));
    fireEvent.click(screen.getByText("Confirm Payment"));
    await waitFor(() => expect(mockAddRepayment).toHaveBeenCalledTimes(1));
    const p = sent();
    expect(p.amountUSD).toBeCloseTo(98, 2);
    expect(p[DISCOUNT]).toEqual(expect.objectContaining({ amount_usd: 2 }));
    expect(p[EXTRA_USD]).toBeUndefined();
  });

  it("Extra $5 on $100: the line fills $105, the debt drops by $100 and extra_usd is 5, no discount", async () => {
    await openSettle(100);
    fireEvent.click(screen.getByTestId("discount-mode-extra"));
    fireEvent.change(screen.getByTestId("settle-discount-usd"), {
      target: { value: "5" },
    });
    await waitFor(() => expect(amountValue()).toBe("105"));
    fireEvent.click(screen.getByText("Confirm Payment"));
    await waitFor(() => expect(mockAddRepayment).toHaveBeenCalledTimes(1));
    const p = sent();
    expect(p.amountUSD).toBeCloseTo(100, 2);
    expect(p[EXTRA_USD]).toBe(5);
    expect(p[DISCOUNT]).toBeUndefined();
  });

  it("both switches off: no Discount/Extra fields, no Waive", async () => {
    await openSettle(100, { allowDiscount: false, allowExtra: false });
    expect(screen.queryByTestId("settle-discount-usd")).toBeNull();
    expect(screen.queryByTestId("settle-discount-line")).toBeNull();
    fireEvent.change(
      document.querySelector<HTMLInputElement>(
        '[data-testid^="payment-amount-"]',
      )!,
      { target: { value: "98" } },
    );
    expect(screen.queryByTestId("waive-remaining")).toBeNull();
  });
});
