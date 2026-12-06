/**
 * AccountSettleSheet — LIRA-412 US2 (T031): the settle Discount moves into
 * the payment box (one field per currency owed, labelled "Discount", Waive
 * inside) and gains an Extra side where core accepts one (per-currency
 * section `extra`: never with `waive`, never with `sms_amount`, only on an
 * exact close). The shop switches reach both.
 *
 * Payload keys come from the core schema's input type and the payload is
 * parsed through `supplierSettleAccountSchema` (rule 24).
 *
 * Rule 17: written before the sheet change and run against it — see the
 * LIRA-412 T031 report for the recorded failure.
 */
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { supplierSettleAccountSchema } from "@liratek/core";
import { PaymentPolicyProvider, type PaymentPolicy } from "@liratek/ui";
import { AccountSettleSheet } from "../AccountSettleSheet";
import {
  type AccountUnsettledRow,
  type SettleAccountRequest,
} from "../../hooks/useSuppliers";
import { OMT_ACCOUNT, queueRow } from "../../testing/accountSettleFixtures";
import { tickAllCoveredTypes } from "../../testing/coveredTypesPicker";

type Section = NonNullable<
  NonNullable<SettleAccountRequest["per_currency"]>["USD"]
>;
const EXTRA: keyof Section = "extra";
const WAIVE: keyof Section = "waive";

const mockSettleSupplierAccount = jest.fn();
const mockGetSupplierAccountUnsettled = jest.fn();

// Module-level and stable (rule 25).
const mockApi = {
  settleSupplierAccount: mockSettleSupplierAccount,
  getSupplierAccountUnsettled: mockGetSupplierAccountUnsettled,
  getSupplierAccountOwedShares: jest.fn(async () => []),
  getSupplierAccountMonthRows: jest.fn(async () => []),
  getSupplierAccountDayDetail: jest.fn(async () => []),
};

jest.mock("@liratek/ui", () => {
  const actual = jest.requireActual("@liratek/ui");
  return { ...actual, useApi: () => mockApi };
});

jest.mock("@/hooks/usePaymentMethods", () => ({
  usePaymentMethods: () => ({
    methods: [{ code: "CASH", label: "Cash" }],
    drawerAffectingMethods: [],
    allMethods: [],
    loading: false,
    refresh: jest.fn(),
  }),
}));

jest.mock("@/hooks/useSellRate", () => ({
  useSellRate: () => ({ sellRate: 89500, buyRate: 89000, isLoading: false }),
}));

const ledger = (
  id: number,
  amount: { usd?: number; lbp?: number },
  at: string,
): AccountUnsettledRow =>
  queueRow({
    id,
    kind: "LEDGER",
    created_at: at,
    amount_usd: amount.usd ?? 0,
    amount_lbp: amount.lbp ?? 0,
    service_type: null,
    entry_type: "TOP_UP",
    omt_service_type: null,
    commission_model: null,
    source_provider: "iPick",
  });

/** We owe OMT $412.50 (USD only). */
const USD_ROWS: AccountUnsettledRow[] = [
  ledger(901, { usd: 400 }, "2026-10-20 08:00:00"),
  ledger(902, { usd: 12.5 }, "2026-10-21 08:00:00"),
];
/** We owe OMT $412.50 and 900,000 LBP — one box, each currency on its own. */
const TWO_CCY_ROWS: AccountUnsettledRow[] = [
  ...USD_ROWS,
  ledger(903, { lbp: 900_000 }, "2026-10-22 08:00:00"),
];
/** OMT owes the shop $100 (COLLECT). */
const COLLECT_ROWS: AccountUnsettledRow[] = [
  queueRow({
    id: 61,
    created_at: "2026-10-23 09:00:00",
    service_type: "RECEIVE",
    amount_usd: -100,
  }),
];

async function renderSheet(
  rows: AccountUnsettledRow[],
  opts: { sms?: boolean; policy?: PaymentPolicy; converts?: boolean } = {},
) {
  mockGetSupplierAccountUnsettled.mockResolvedValue(rows);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const sheet = (
    <AccountSettleSheet
      account={OMT_ACCOUNT}
      settlesFromSms={opts.sms ?? false}
      convertsCurrency={opts.converts ?? false}
      onClose={jest.fn()}
      onSettled={jest.fn()}
    />
  );
  render(
    <QueryClientProvider client={queryClient}>
      {opts.policy ? (
        <PaymentPolicyProvider value={opts.policy}>{sheet}</PaymentPolicyProvider>
      ) : (
        sheet
      )}
    </QueryClientProvider>,
  );
  if (opts.sms) {
    await screen.findByTestId("supplier-account-settle-section-usd");
    await tickAllCoveredTypes("supplier-account-settle-covered");
  }
}

const num = (el: HTMLInputElement) => Number(el.value.replace(/,/g, ""));
const lines = (section: HTMLElement) =>
  within(section).getAllByTestId(/^payment-amount-/) as HTMLInputElement[];

async function submitAndParse() {
  const submit = screen.getByTestId("supplier-account-settle-submit");
  await waitFor(() => expect(submit).not.toBeDisabled());
  fireEvent.click(submit);
  await waitFor(() =>
    expect(mockSettleSupplierAccount).toHaveBeenCalledTimes(1),
  );
  const [accountSupplierId, payload] = mockSettleSupplierAccount.mock.calls[0];
  return supplierSettleAccountSchema.parse({
    account_supplier_id: accountSupplierId,
    ...payload,
  });
}

describe("AccountSettleSheet — Discount / Extra in the payment box (LIRA-412)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockSettleSupplierAccount.mockResolvedValue({ success: true, id: 900 });
  });

  it("the line reads Discount (never Forgive) and offers Extra", async () => {
    await renderSheet(USD_ROWS);
    const usd = await screen.findByTestId("supplier-account-settle-section-usd");
    await waitFor(() => expect(num(lines(usd)[0])).toBe(412.5));
    expect(screen.queryByText(/Forgive/)).toBeNull();
    expect(within(usd).getByTestId("settle-discount-usd")).toBeInTheDocument();
    expect(within(usd).getByTestId("discount-mode-extra")).toBeInTheDocument();
  });

  it("shop pays: Extra $5 on $412.50 → the line fills $417.50, the section carries extra 5 and no waive", async () => {
    await renderSheet(USD_ROWS);
    const usd = await screen.findByTestId("supplier-account-settle-section-usd");
    await waitFor(() => expect(num(lines(usd)[0])).toBe(412.5));
    fireEvent.click(within(usd).getByTestId("discount-mode-extra"));
    fireEvent.change(within(usd).getByTestId("settle-discount-usd"), {
      target: { value: "5" },
    });
    await waitFor(() => expect(num(lines(usd)[0])).toBe(417.5));
    const parsed = await submitAndParse();
    const sec = parsed.per_currency?.USD;
    expect(sec?.direction).toBe("PAY");
    expect(sec?.[EXTRA]).toBe(5);
    expect(sec?.[WAIVE]).toBeUndefined();
    expect(sec?.payments.reduce((s, l) => s + l.amount, 0)).toBe(417.5);
  });

  it("OMT pays the shop: Extra $3 on $100 → receive $103, the section carries extra 3", async () => {
    await renderSheet(COLLECT_ROWS);
    const usd = await screen.findByTestId("supplier-account-settle-section-usd");
    await waitFor(() => expect(num(lines(usd)[0])).toBe(100));
    fireEvent.click(within(usd).getByTestId("discount-mode-extra"));
    fireEvent.change(within(usd).getByTestId("settle-discount-usd"), {
      target: { value: "3" },
    });
    await waitFor(() => expect(num(lines(usd)[0])).toBe(103));
    const parsed = await submitAndParse();
    expect(parsed.per_currency?.USD).toMatchObject({
      direction: "COLLECT",
      [EXTRA]: 3,
    });
    expect(parsed.per_currency?.USD?.[WAIVE]).toBeUndefined();
  });

  // A supplier whose box converts across currencies (Loto and the other
  // non-OMT accounts, LIRA-359): the box has no `perCurrencyTotals`.
  it.each([
    ["shop pays", USD_ROWS, 412.5, "5", 417.5, "PAY"],
    ["the supplier pays the shop", COLLECT_ROWS, 100, "3", 103, "COLLECT"],
  ] as const)(
    "converting box, %s: Extra → the line fills owed + extra and the section carries it",
    async (_label, rows, owed, typed, filled, direction) => {
      await renderSheet(rows, { converts: true });
      const usd = await screen.findByTestId(
        "supplier-account-settle-section-usd",
      );
      await waitFor(() => expect(num(lines(usd)[0])).toBe(owed));
      fireEvent.click(within(usd).getByTestId("discount-mode-extra"));
      fireEvent.change(within(usd).getByTestId("settle-discount-usd"), {
        target: { value: typed },
      });
      await waitFor(() => expect(num(lines(usd)[0])).toBe(filled));
      expect(
        screen.queryByTestId("supplier-account-settle-extra-problem"),
      ).toBeNull();
      const parsed = await submitAndParse();
      const sec = parsed.per_currency?.USD;
      expect(sec?.direction).toBe(direction);
      expect(sec?.[EXTRA]).toBe(Number(typed));
      expect(sec?.[WAIVE]).toBeUndefined();
      expect(sec?.payments.reduce((s, l) => s + l.amount, 0)).toBe(filled);
    },
  );

  it("converting box: Discount $2.50 on $412.50 → pay $410, waive 2.5, nothing left to pay", async () => {
    await renderSheet(USD_ROWS, { converts: true });
    const usd = await screen.findByTestId("supplier-account-settle-section-usd");
    await waitFor(() => expect(num(lines(usd)[0])).toBe(412.5));
    fireEvent.change(within(usd).getByTestId("settle-discount-usd"), {
      target: { value: "2.5" },
    });
    await waitFor(() => expect(num(lines(usd)[0])).toBe(410));
    expect(within(usd).queryByTestId("waive-remaining")).toBeNull();
    const parsed = await submitAndParse();
    expect(parsed.per_currency?.USD?.[WAIVE]).toBe(2.5);
    expect(parsed.per_currency?.USD?.[EXTRA]).toBeUndefined();
  });

  it("an Extra with a hand-typed payment that does not close exactly blocks Confirm with the reason", async () => {
    await renderSheet(USD_ROWS, { converts: true });
    const usd = await screen.findByTestId("supplier-account-settle-section-usd");
    await waitFor(() => expect(num(lines(usd)[0])).toBe(412.5));
    fireEvent.click(within(usd).getByTestId("discount-mode-extra"));
    fireEvent.change(within(usd).getByTestId("settle-discount-usd"), {
      target: { value: "5" },
    });
    await waitFor(() => expect(num(lines(usd)[0])).toBe(417.5));
    fireEvent.change(lines(usd)[0], { target: { value: "300" } });
    expect(
      await screen.findByTestId("supplier-account-settle-extra-problem"),
    ).toHaveTextContent("$5.00");
    expect(screen.getByTestId("supplier-account-settle-submit")).toBeDisabled();
  });

  it("two currencies in one box: each Discount lands in its own section", async () => {
    await renderSheet(TWO_CCY_ROWS);
    const box = await screen.findByTestId(
      "supplier-account-settle-section-usd-lbp",
    );
    await waitFor(() => expect(lines(box).map(num)).toEqual([412.5, 900_000]));
    fireEvent.change(within(box).getByTestId("settle-discount-usd"), {
      target: { value: "2.5" },
    });
    fireEvent.change(within(box).getByTestId("settle-discount-lbp"), {
      target: { value: "100000" },
    });
    await waitFor(() => expect(lines(box).map(num)).toEqual([410, 800_000]));
    // The discounted amount is not shown as still to pay.
    expect(within(box).queryByTestId("remaining-row")).toBeNull();
    const parsed = await submitAndParse();
    expect(parsed.per_currency?.USD?.[WAIVE]).toBe(2.5);
    expect(parsed.per_currency?.LBP?.[WAIVE]).toBe(100_000);
    expect(parsed.per_currency?.USD?.[EXTRA]).toBeUndefined();
    expect(parsed.per_currency?.LBP?.[EXTRA]).toBeUndefined();
  });

  it("Waive sits inside the Discount: $410 typed on $412.50 → Waive fills the USD Discount with 2.50", async () => {
    await renderSheet(USD_ROWS);
    const usd = await screen.findByTestId("supplier-account-settle-section-usd");
    await waitFor(() => expect(num(lines(usd)[0])).toBe(412.5));
    fireEvent.change(lines(usd)[0], { target: { value: "410" } });
    fireEvent.click(await within(usd).findByTestId("waive-remaining"));
    await waitFor(() =>
      expect(
        (within(usd).getByTestId("settle-discount-usd") as HTMLInputElement)
          .value,
      ).toBe("2.5"),
    );
    const parsed = await submitAndParse();
    expect(parsed.per_currency?.USD?.[WAIVE]).toBe(2.5);
  });

  it("SMS mode: Discount only, no Extra side (core refuses extra with sms_amount)", async () => {
    await renderSheet(
      [
        queueRow({
          id: 505,
          created_at: "2026-10-16 09:00:00",
          amount_usd: 204,
          omt_service_type: "CASH_TO_BUSINESS",
          commission_model: 1,
          expected_commission_usd: 1,
          commission_accounted_usd: 0,
        }),
      ],
      { sms: true },
    );
    const usd = await screen.findByTestId("supplier-account-settle-section-usd");
    expect(within(usd).getByTestId("settle-discount-usd")).toBeInTheDocument();
    expect(within(usd).queryByTestId("discount-mode-extra")).toBeNull();
  });

  it("both switches off: no Discount / Extra fields, no Waive, and neither key is sent", async () => {
    await renderSheet(USD_ROWS, {
      policy: { allowDiscount: false, allowExtra: false },
    });
    const usd = await screen.findByTestId("supplier-account-settle-section-usd");
    await waitFor(() => expect(num(lines(usd)[0])).toBe(412.5));
    expect(within(usd).queryByTestId("settle-discount-usd")).toBeNull();
    expect(within(usd).queryByTestId("settle-discount-line")).toBeNull();
    fireEvent.change(lines(usd)[0], { target: { value: "410" } });
    expect(within(usd).queryByTestId("waive-remaining")).toBeNull();
    fireEvent.change(lines(usd)[0], { target: { value: "412.5" } });
    const parsed = await submitAndParse();
    expect(parsed.per_currency?.USD?.[WAIVE]).toBeUndefined();
    expect(parsed.per_currency?.USD?.[EXTRA]).toBeUndefined();
  });
});
