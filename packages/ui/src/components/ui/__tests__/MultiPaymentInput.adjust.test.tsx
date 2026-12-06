/**
 * LIRA-413 T009 — the `adjust` group of MultiPaymentInput
 * (specs/413-discount-extra-everywhere/contracts/multi-payment-adjust.md).
 *
 * One Discount / Extra line, whose sides follow BOTH what the page offers
 * (`adjust.discount` / `adjust.extra` present) AND the shop switches
 * (`PaymentPolicyProvider`). Field names come from the exported
 * `MultiPaymentAdjust` type (rule 24): every `adjust` literal below is typed
 * with it, so a renamed key fails to compile here.
 *
 * Rule 17: written before the component took `adjust`. Recorded run on the
 * unchanged component (2026-12-06; ts-jest here does not type-check, so the
 * unknown prop was ignored and the old defaults applied): "Tests: 13 failed,
 * 2 todo, 6 passed, 21 total". Failing included "no adjust: no line" (the old
 * default showed a Discount line), "extra only", both policy-off cases, the
 * Money[] reports, side switching, "closes a small gap into the discount"
 * (no waive-remaining button) and the payout report. The 6 that passed are
 * absence checks the old component also met (no Waive, no switch).
 */

import {
  render,
  fireEvent,
  screen,
  act,
  cleanup,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { i18n, loadLanguage } from "@/i18n/setup";
import MultiPaymentInput, {
  type MultiPaymentAdjust,
  type PaymentLine,
} from "../MultiPaymentInput";
import {
  PaymentPolicyProvider,
  type PaymentPolicy,
} from "../../../payment/PaymentPolicyProvider";
import type { Money } from "../../../money";

const CURRENCIES = [
  { code: "USD", symbol: "$" },
  { code: "LBP", symbol: "LBP" },
];
const METHODS = [{ code: "CASH", label: "Cash" }];
const RATE = 90_000;

const BOTH_ON: PaymentPolicy = { allowDiscount: true, allowExtra: true };

beforeAll(async () => {
  await loadLanguage("en");
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

/** The line's amount field — the only decimal input in the summary before
 *  anything is overpaid. Null when no line is drawn. */
const lineInput = (): HTMLInputElement | null =>
  screen
    .getByTestId("payment-summary")
    .querySelector<HTMLInputElement>('input[inputmode="decimal"]');
const amountInput = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>('[data-testid^="payment-amount-"]')!;
const type = (el: Element, value: string) =>
  fireEvent.change(el, { target: { value } });
const last = <T,>(fn: jest.Mock): T | undefined =>
  fn.mock.calls.length > 0
    ? (fn.mock.calls[fn.mock.calls.length - 1][0] as T)
    : undefined;

interface RenderOpts {
  adjust?: MultiPaymentAdjust;
  policy?: PaymentPolicy;
  totals?: Money[];
  payer?: "customer" | "payout" | "shop";
  onChange?: (p: PaymentLine[]) => void;
}

function box({ adjust, totals, payer, onChange }: RenderOpts): ReactNode {
  return (
    <MultiPaymentInput
      totals={totals ?? [{ amount: 50, currency: "USD" }]}
      currency="USD"
      totalAmountCurrency="USD"
      paymentMethods={METHODS}
      currencies={CURRENCIES}
      rate={{ value: RATE }}
      onChange={onChange ?? (() => {})}
      {...(payer ? { payer } : {})}
      {...(adjust ? { adjust } : {})}
    />
  );
}

function renderBox(opts: RenderOpts) {
  const utils = render(
    opts.policy ? (
      <PaymentPolicyProvider value={opts.policy}>
        {box(opts)}
      </PaymentPolicyProvider>
    ) : (
      box(opts)
    ),
  );
  return {
    ...utils,
    rerenderWith: (next: RenderOpts) =>
      utils.rerender(
        next.policy ? (
          <PaymentPolicyProvider value={next.policy}>
            {box(next)}
          </PaymentPolicyProvider>
        ) : (
          box(next)
        ),
      ),
  };
}

describe("sides follow adjust presence AND the shop switches", () => {
  it("both offered, both allowed: one line with the − / + switch", () => {
    renderBox({
      adjust: {
        discount: { onChange: jest.fn() },
        extra: { onChange: jest.fn() },
      },
      policy: BOTH_ON,
    });
    expect(lineInput()).not.toBeNull();
    expect(screen.getByTestId("discount-mode-discount")).toBeTruthy();
    expect(screen.getByTestId("discount-mode-extra")).toBeTruthy();
  });

  it("discount only: a line, no switch", () => {
    renderBox({ adjust: { discount: { onChange: jest.fn() } } });
    expect(lineInput()).not.toBeNull();
    expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
  });

  it("extra only: a line that adds, no switch", () => {
    const onExtra = jest.fn();
    renderBox({ adjust: { extra: { onChange: onExtra } } });
    expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
    type(lineInput()!, "3");
    expect(last<Money[]>(onExtra)).toEqual([{ amount: 3, currency: "USD" }]);
  });

  it("no adjust: no line", () => {
    renderBox({});
    expect(lineInput()).toBeNull();
  });

  it("Allow extra off: only the Discount side, no switch", () => {
    renderBox({
      adjust: {
        discount: { onChange: jest.fn() },
        extra: { onChange: jest.fn() },
      },
      policy: { allowDiscount: true, allowExtra: false },
    });
    expect(lineInput()).not.toBeNull();
    expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
  });

  it("Allow discount off: only the Extra side, no switch", () => {
    const onDiscount = jest.fn();
    const onExtra = jest.fn();
    renderBox({
      adjust: {
        discount: { onChange: onDiscount },
        extra: { onChange: onExtra },
      },
      policy: { allowDiscount: false, allowExtra: true },
    });
    expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
    type(lineInput()!, "2");
    expect(last<Money[]>(onExtra)).toEqual([{ amount: 2, currency: "USD" }]);
    expect(last<Money[]>(onDiscount) ?? []).toEqual([]);
  });

  it("both switches off: no line even when the page offers both", () => {
    renderBox({
      adjust: {
        discount: { onChange: jest.fn() },
        extra: { onChange: jest.fn() },
      },
      policy: { allowDiscount: false, allowExtra: false },
    });
    expect(lineInput()).toBeNull();
  });
});

describe("reporting", () => {
  it("reports the discount per currency and lowers what the line fills to", () => {
    const onDiscount = jest.fn();
    const onLines = jest.fn();
    renderBox({
      adjust: { discount: { onChange: onDiscount } },
      onChange: onLines,
    });
    expect(last<Money[]>(onDiscount)).toEqual([]);
    type(lineInput()!, "4");
    expect(last<Money[]>(onDiscount)).toEqual([{ amount: 4, currency: "USD" }]);
    expect(last<PaymentLine[]>(onLines)?.[0]?.amount).toBe(46);
  });

  it("caps the discount at discount.max", () => {
    const onDiscount = jest.fn();
    renderBox({
      adjust: {
        discount: {
          onChange: onDiscount,
          max: [{ amount: 3, currency: "USD" }],
        },
      },
    });
    type(lineInput()!, "10");
    expect(last<Money[]>(onDiscount)).toEqual([{ amount: 3, currency: "USD" }]);
  });

  it("switching side clears the other and reports [] for it", () => {
    const onDiscount = jest.fn();
    const onExtra = jest.fn();
    renderBox({
      adjust: {
        discount: { onChange: onDiscount },
        extra: { onChange: onExtra },
      },
    });
    type(lineInput()!, "5");
    expect(last<Money[]>(onDiscount)).toEqual([{ amount: 5, currency: "USD" }]);
    fireEvent.click(screen.getByTestId("discount-mode-extra"));
    expect(last<Money[]>(onDiscount)).toEqual([]);
    expect(lineInput()!.value).toBe("");
    type(lineInput()!, "3");
    expect(last<Money[]>(onExtra)).toEqual([{ amount: 3, currency: "USD" }]);
    fireEvent.click(screen.getByTestId("discount-mode-discount"));
    expect(last<Money[]>(onExtra)).toEqual([]);
  });

  it("a switch turned off while a value is typed reports [] and hides the line", () => {
    const onDiscount = jest.fn();
    const adjust: MultiPaymentAdjust = { discount: { onChange: onDiscount } };
    const { rerenderWith } = renderBox({ adjust, policy: BOTH_ON });
    type(lineInput()!, "4");
    expect(last<Money[]>(onDiscount)).toEqual([{ amount: 4, currency: "USD" }]);
    act(() => {
      rerenderWith({
        adjust,
        policy: { allowDiscount: false, allowExtra: true },
      });
    });
    expect(last<Money[]>(onDiscount)).toEqual([]);
    expect(lineInput()).toBeNull();
    // Coming back, the line starts empty — it does not re-apply the old value.
    act(() => {
      rerenderWith({ adjust, policy: BOTH_ON });
    });
    expect(lineInput()!.value).toBe("");
    expect(last<Money[]>(onDiscount)).toEqual([]);
  });

  it("the page dropping the side reports [] to the callback it last gave", () => {
    const onDiscount = jest.fn();
    const { rerenderWith } = renderBox({
      adjust: { discount: { onChange: onDiscount } },
    });
    type(lineInput()!, "4");
    act(() => {
      rerenderWith({});
    });
    expect(last<Money[]>(onDiscount)).toEqual([]);
    expect(lineInput()).toBeNull();
  });

  it("discount.label renames the line", () => {
    renderBox({ adjust: { discount: { onChange: jest.fn(), label: "Off" } } });
    expect(screen.getByTestId("payment-summary").textContent).toContain("Off");
  });
});

describe("Waive lives inside the Discount side", () => {
  it("closes a small gap into the discount", () => {
    const onDiscount = jest.fn();
    renderBox({ adjust: { discount: { onChange: onDiscount } } });
    type(amountInput(), "48");
    fireEvent.click(screen.getByTestId("waive-remaining"));
    expect(last<Money[]>(onDiscount)).toEqual([{ amount: 2, currency: "USD" }]);
  });

  it("is hidden above SHORTFALL_MAX ($5)", () => {
    renderBox({ adjust: { discount: { onChange: jest.fn() } } });
    type(amountInput(), "44");
    expect(screen.queryByTestId("waive-remaining")).toBeNull();
  });

  it("is hidden when the gap does not fit discount.max", () => {
    renderBox({
      adjust: {
        discount: {
          onChange: jest.fn(),
          max: [{ amount: 1, currency: "USD" }],
        },
      },
    });
    type(amountInput(), "48");
    expect(screen.queryByTestId("waive-remaining")).toBeNull();
  });

  it("waive: false never shows it", () => {
    renderBox({ adjust: { discount: { onChange: jest.fn() }, waive: false } });
    type(amountInput(), "48");
    expect(screen.queryByTestId("waive-remaining")).toBeNull();
  });

  it("goes with the Discount side: extra only, or Allow discount off", () => {
    renderBox({ adjust: { extra: { onChange: jest.fn() } } });
    type(amountInput(), "48");
    expect(screen.queryByTestId("waive-remaining")).toBeNull();
    cleanup();
    renderBox({
      adjust: { discount: { onChange: jest.fn() } },
      policy: { allowDiscount: false, allowExtra: true },
    });
    type(amountInput(), "48");
    expect(screen.queryByTestId("waive-remaining")).toBeNull();
  });
});

describe('mode "payout" (fee view)', () => {
  it("Discount is reported and never lowers what is handed out", () => {
    const onDiscount = jest.fn();
    const onLines = jest.fn();
    renderBox({
      payer: "payout",
      totals: [{ amount: 100, currency: "USD" }],
      adjust: { discount: { onChange: onDiscount } },
      onChange: onLines,
    });
    type(lineInput()!, "2");
    expect(last<Money[]>(onDiscount)).toEqual([{ amount: 2, currency: "USD" }]);
    // The page folds the discount into the total it passes (hand out MORE);
    // the box itself never subtracts it.
    expect(last<PaymentLine[]>(onLines)?.[0]?.amount).toBe(100);
  });

  // Contract: on a payout Extra LOWERS the hand-out (the shop keeps more).
  // Opt-in by an explicit `mode: "payout"`, so a payout page that already
  // passes `adjust.extra` without it keeps today's behaviour.
  it('mode "payout": Extra lowers what is handed out and is reported', () => {
    const onExtra = jest.fn();
    const onLines = jest.fn();
    renderBox({
      payer: "payout",
      totals: [{ amount: 100, currency: "USD" }],
      adjust: {
        mode: "payout",
        discount: { onChange: jest.fn() },
        extra: { onChange: onExtra },
      },
      onChange: onLines,
    });
    fireEvent.click(screen.getByTestId("discount-mode-extra"));
    type(lineInput()!, "2");
    expect(last<Money[]>(onExtra)).toEqual([{ amount: 2, currency: "USD" }]);
    expect(last<PaymentLine[]>(onLines)?.[0]?.amount).toBe(98);
  });

  it("payout without an explicit mode never offers Extra (existing callers)", () => {
    renderBox({
      payer: "payout",
      totals: [{ amount: 100, currency: "USD" }],
      adjust: {
        discount: { onChange: jest.fn() },
        extra: { onChange: jest.fn() },
      },
    });
    expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
  });

  it('mode "payout" Extra follows the Allow extra switch', () => {
    renderBox({
      payer: "payout",
      policy: { allowDiscount: true, allowExtra: false },
      adjust: {
        mode: "payout",
        discount: { onChange: jest.fn() },
        extra: { onChange: jest.fn() },
      },
    });
    expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
  });
});

// LIRA-413 T037 (owner 2026-12-06) — on a fee payout the page passes an
// explicit `mode: "payout"` and the line REPLACES the LIRA-382
// "− Less | + Extra" line. Owed $100: Discount $2 → $102 handed out (the
// shop gives up margin); Extra $2 → $98. Round-up / kept change are measured
// against that adjusted target, so the line is never counted twice.
describe('explicit mode "payout" (fee payouts) — replaces the LIRA-382 line', () => {
  function payoutBox(opts: {
    adjust?: MultiPaymentAdjust;
    policy?: PaymentPolicy;
    onLines?: (p: PaymentLine[]) => void;
    onRoundUp?: (r: { usd: number; lbp: number } | null) => void;
    onKept?: (k: { usd: number; lbp: number } | null) => void;
  }) {
    const node = (
      <MultiPaymentInput
        totals={[{ amount: 100, currency: "USD" }]}
        currency="USD"
        totalAmountCurrency="USD"
        paymentMethods={METHODS}
        currencies={CURRENCIES}
        rate={{ value: RATE }}
        onChange={opts.onLines ?? (() => {})}
        payer="payout"
        payout={{ onRoundUp: opts.onRoundUp ?? (() => {}) }}
        change={{ onKept: opts.onKept ?? (() => {}) }}
        {...(opts.adjust ? { adjust: opts.adjust } : {})}
      />
    );
    return render(
      opts.policy ? (
        <PaymentPolicyProvider value={opts.policy}>{node}</PaymentPolicyProvider>
      ) : (
        node
      ),
    );
  }
  const FEE_ADJUST = (
    onDiscount: (d: Money[]) => void = () => {},
    onExtra: (e: Money[]) => void = () => {},
  ): MultiPaymentAdjust => ({
    mode: "payout",
    discount: { onChange: onDiscount },
    extra: { onChange: onExtra },
    waive: false,
  });

  it("Discount $2 on $100 RAISES the hand-out to $102 and is reported", () => {
    const onDiscount = jest.fn();
    const onLines = jest.fn();
    const onRoundUp = jest.fn();
    payoutBox({ adjust: FEE_ADJUST(onDiscount), onLines, onRoundUp });
    const input = screen
      .getByTestId("payout-adjust-line")
      .querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    type(input, "2");
    expect(last<Money[]>(onDiscount)).toEqual([{ amount: 2, currency: "USD" }]);
    expect(last<PaymentLine[]>(onLines)?.[0]?.amount).toBe(102);
    // Lines at exactly the adjusted target: no round-up on top of it.
    expect(last(onRoundUp) ?? null).toBeNull();
  });

  it("Extra $2 on $100 LOWERS the hand-out to $98, with no kept change on top", () => {
    const onExtra = jest.fn();
    const onLines = jest.fn();
    const onKept = jest.fn();
    payoutBox({ adjust: FEE_ADJUST(undefined, onExtra), onLines, onKept });
    fireEvent.click(screen.getByTestId("discount-mode-extra"));
    const input = screen
      .getByTestId("payout-adjust-line")
      .querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    type(input, "2");
    expect(last<Money[]>(onExtra)).toEqual([{ amount: 2, currency: "USD" }]);
    expect(last<PaymentLine[]>(onLines)?.[0]?.amount).toBe(98);
    expect(last(onKept) ?? null).toBeNull();
  });

  it("the LIRA-382 line is gone (even with only the Discount side offered)", () => {
    payoutBox({
      adjust: { mode: "payout", discount: { onChange: jest.fn() } },
    });
    expect(screen.getByTestId("payout-adjust-line")).toBeTruthy();
    expect(screen.queryByTestId("payout-extra-less")).toBeNull();
  });

  it("both shop switches off: no line at all — neither the new one nor LIRA-382", () => {
    payoutBox({
      adjust: FEE_ADJUST(),
      policy: { allowDiscount: false, allowExtra: false },
    });
    expect(screen.queryByTestId("payout-adjust-line")).toBeNull();
    expect(screen.queryByTestId("payout-extra-less")).toBeNull();
    expect(screen.queryByTestId("discount-mode-extra")).toBeNull();
  });

  it("without an explicit mode the payout keeps the LIRA-382 line (no-fee payouts)", () => {
    payoutBox({});
    expect(screen.getByTestId("payout-extra-less")).toBeTruthy();
    expect(screen.queryByTestId("payout-adjust-line")).toBeNull();
  });
});

// Contract: with more than one currency in `totals`, one field per currency
// (absorbing SettleDiscountLine), reports one entry per currency, never
// converted. Opt-in by `adjust.perCurrency` (the settle screens), so every
// caller that books a scalar keeps its single-field report.
describe("adjust.perCurrency — one field per currency owed", () => {
  const MIXED: Money[] = [
    { amount: 100, currency: "USD" },
    { amount: 900_000, currency: "LBP" },
  ];
  const usdField = () => screen.getByTestId("settle-discount-usd");
  const lbpField = () => screen.getByTestId("settle-discount-lbp");

  it("draws a USD and an LBP field and reports each in its own currency", () => {
    const onDiscount = jest.fn();
    renderBox({
      totals: MIXED,
      adjust: { perCurrency: true, discount: { onChange: onDiscount } },
    });
    type(usdField(), "2");
    type(lbpField(), "50000");
    expect(last<Money[]>(onDiscount)).toEqual([
      { amount: 2, currency: "USD" },
      { amount: 50_000, currency: "LBP" },
    ]);
  });

  it("caps each currency by its own max, with no conversion", () => {
    const onDiscount = jest.fn();
    renderBox({
      totals: MIXED,
      adjust: {
        perCurrency: true,
        discount: {
          onChange: onDiscount,
          max: [
            { amount: 5, currency: "USD" },
            { amount: 450_000, currency: "LBP" },
          ],
        },
      },
    });
    type(usdField(), "9");
    type(lbpField(), "500000");
    expect(last<Money[]>(onDiscount)).toEqual([
      { amount: 5, currency: "USD" },
      { amount: 450_000, currency: "LBP" },
    ]);
    expect(screen.getByTestId("discount-cap-note")).toBeTruthy();
  });

  it("only the currencies owed get a field", () => {
    renderBox({
      totals: [{ amount: 100, currency: "USD" }],
      adjust: { perCurrency: true, discount: { onChange: jest.fn() } },
    });
    expect(usdField()).toBeTruthy();
    expect(screen.queryByTestId("settle-discount-lbp")).toBeNull();
  });

  it("switching to Extra clears every currency's discount and reports [] for it", () => {
    const onDiscount = jest.fn();
    const onExtra = jest.fn();
    renderBox({
      totals: MIXED,
      adjust: {
        perCurrency: true,
        discount: { onChange: onDiscount },
        extra: { onChange: onExtra },
      },
    });
    type(usdField(), "2");
    type(lbpField(), "50000");
    fireEvent.click(screen.getByTestId("discount-mode-extra"));
    expect(last<Money[]>(onDiscount)).toEqual([]);
    expect((usdField() as HTMLInputElement).value).toBe("");
    type(lbpField(), "10000");
    expect(last<Money[]>(onExtra)).toEqual([
      { amount: 10_000, currency: "LBP" },
    ]);
  });

  it("Waive fills each currency's own gap into its field", () => {
    const onDiscount = jest.fn();
    renderBox({
      totals: [{ amount: 50, currency: "USD" }],
      adjust: {
        perCurrency: true,
        discount: {
          onChange: onDiscount,
          max: [{ amount: 5, currency: "USD" }],
        },
      },
    });
    type(amountInput(), "48");
    fireEvent.click(screen.getByTestId("waive-remaining"));
    expect(last<Money[]>(onDiscount)).toEqual([{ amount: 2, currency: "USD" }]);
  });

  it("shows the page's reason field and hint on the Discount side", () => {
    const onReason = jest.fn();
    renderBox({
      totals: MIXED,
      adjust: {
        perCurrency: true,
        discount: {
          onChange: jest.fn(),
          reason: {
            value: "",
            onChange: onReason,
            testId: "settle-discount-reason",
          },
          hint: <span data-testid="page-hint">hint</span>,
        },
      },
    });
    type(screen.getByTestId("settle-discount-reason"), "rounded");
    expect(onReason).toHaveBeenCalledWith("rounded");
    expect(screen.getByTestId("page-hint")).toBeTruthy();
  });
});

describe("page-owned line follows Allow discount (Waive)", () => {
  it("no external Waive beside a page line when Allow discount is off", () => {
    renderBox({
      policy: { allowDiscount: false, allowExtra: true },
      adjust: {
        pageLine: { node: <span />, grossTotals: [] },
        waive: { onWaive: jest.fn() },
      },
    });
    type(amountInput(), "48");
    expect(screen.queryByTestId("waive-remaining")).toBeNull();
  });
});
