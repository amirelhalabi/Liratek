/** @jest-environment jsdom */
/**
 * CheckoutModal — the shop switches reach the checkout's own Discount line
 * (LIRA-413 FR-003). POS and Maintenance draw this line themselves, so
 * MultiPaymentInput's policy check never saw it: with "Allow discount" off
 * the field (and Waive) stayed, and a typed discount was still sent.
 *
 * Switch off ⇒ no field for that side, and the payload carries nothing for
 * it. Payload names from the shared sale schema (rule 24).
 *
 * Rule 17: written before the fix and run against the unfixed modal — see
 * the LIRA-413 report for the recorded failure.
 */
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { type ComponentProps } from "react";
import { saleProcessSchema, type SaleProcessPayload } from "@liratek/core";
import { PaymentPolicyProvider, type PaymentPolicy } from "@liratek/ui";
import CheckoutModal from "../CheckoutModal";

const mockApi = {
  getClients: jest.fn().mockResolvedValue([]),
  getAllSettings: jest.fn().mockResolvedValue([]),
  getRates: jest.fn().mockResolvedValue([]),
  partners: { getAll: jest.fn().mockResolvedValue([]) },
};

jest.mock("@liratek/ui", () => {
  const actual = jest.requireActual("@liratek/ui");
  return { ...actual, useApi: () => mockApi };
});

jest.mock("@/features/sessions/context/SessionContext", () => ({
  useSession: () => ({ activeSession: null }),
}));

jest.mock("@/hooks/usePaymentMethods", () => ({
  usePaymentMethods: () => ({
    methods: [],
    drawerAffectingMethods: [],
    allMethods: [{ id: 1, code: "CASH", label: "Cash", is_active: 1 }],
    loading: false,
    refresh: jest.fn(),
  }),
}));

jest.mock("@/hooks/useShopName", () => ({
  useShopInfo: () => ({ name: "Shop", phone: "", location: "", logo: "" }),
}));

type OnComplete = ComponentProps<typeof CheckoutModal>["onComplete"];
type PaymentData = Parameters<OnComplete>[0];

const DISCOUNT: keyof SaleProcessPayload = "discount";
const EXTRA_USD: keyof SaleProcessPayload = "extra_usd";

function renderModal(policy: PaymentPolicy) {
  const onComplete = jest.fn<ReturnType<OnComplete>, [PaymentData]>(() =>
    Promise.resolve(),
  );
  const ui = (p: PaymentPolicy) => (
    <PaymentPolicyProvider value={p}>
      <CheckoutModal
        totalAmount={100}
        currency="USD"
        allowExtraCharge={true}
        onComplete={onComplete}
        onSaveDraft={jest.fn().mockResolvedValue(undefined)}
      />
    </PaymentPolicyProvider>
  );
  const utils = render(ui(policy));
  return {
    onComplete,
    setPolicy: (p: PaymentPolicy) => utils.rerender(ui(p)),
  };
}

const line = () => screen.queryByTestId("checkout-discount-line");
const lineInput = () =>
  screen.getByTestId("checkout-discount-input") as HTMLInputElement;
const pay = (amount: string) => {
  const input = document.querySelector<HTMLInputElement>(
    '[data-testid^="payment-amount-"]',
  );
  if (!input) throw new Error("no payment-amount input rendered");
  fireEvent.change(input, { target: { value: amount } });
};

async function complete(onComplete: jest.Mock) {
  fireEvent.click(screen.getByText("Complete Sale"));
  await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
  const p = onComplete.mock.calls[0][0] as PaymentData;
  return saleProcessSchema.parse({
    ...p,
    items: [{ product_id: 1, quantity: 1, price: 100 }],
  });
}

describe("CheckoutModal — shop switches (LIRA-413)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("Allow discount off: the line is Extra only (no switch), no Waive", async () => {
    renderModal({ allowDiscount: false, allowExtra: true });
    await screen.findByTestId("checkout-discount-line");
    expect(screen.queryByTestId("discount-mode-discount")).toBeNull();
    expect(lineInput()).toHaveAttribute("aria-label", "Extra");
    pay("98");
    expect(screen.queryByTestId("waive-remaining")).toBeNull();
  });

  it("both off: no line at all, and the sale carries no discount or extra", async () => {
    const { onComplete } = renderModal({
      allowDiscount: false,
      allowExtra: false,
    });
    await screen.findByText("Complete Sale");
    expect(line()).toBeNull();
    const parsed = await complete(onComplete);
    expect(parsed[DISCOUNT]).toBe(0);
    expect(parsed[EXTRA_USD]).toBeUndefined();
  });

  it("a typed discount is dropped when Allow discount turns off", async () => {
    const { onComplete, setPolicy } = renderModal({
      allowDiscount: true,
      allowExtra: true,
    });
    await screen.findByTestId("checkout-discount-line");
    fireEvent.change(lineInput(), { target: { value: "3" } });
    setPolicy({ allowDiscount: false, allowExtra: false });
    expect(line()).toBeNull();
    const parsed = await complete(onComplete);
    expect(parsed[DISCOUNT]).toBe(0);
    expect(parsed.final_amount).toBe(100);
  });

  it("Allow extra off: Discount only, no switch, and a typed extra is dropped", async () => {
    const { onComplete, setPolicy } = renderModal({
      allowDiscount: true,
      allowExtra: true,
    });
    await screen.findByTestId("checkout-discount-line");
    fireEvent.click(screen.getByTestId("discount-mode-extra"));
    fireEvent.change(lineInput(), { target: { value: "2" } });
    setPolicy({ allowDiscount: true, allowExtra: false });
    const lineEl = line()!;
    expect(within(lineEl).queryByTestId("discount-mode-extra")).toBeNull();
    expect(lineInput()).not.toHaveAttribute("aria-label", "Extra");
    const parsed = await complete(onComplete);
    expect(parsed[EXTRA_USD]).toBeUndefined();
  });
});
