/**
 * LIRA-412 — scalar bridges for MultiPaymentInput's `adjust` group.
 *
 * A leaf module (no React, no component import) so pages can import it by
 * subpath (`@liratek/ui/payment/adjust`) — the ~480 frontend suites that
 * `jest.mock("@liratek/ui")` with a fixed export list keep rendering.
 */
import type { Money } from "../money";

/** The scalar a page books from a one-field `adjust` report: the sum of its
 *  amounts. The one-field line reports at most one entry, in
 *  `totalAmountCurrency`. A report in more than one currency (an
 *  `adjust.perCurrency` box) is refused: summing USD and LBP would book
 *  `5 + 100000` — read it with {@link adjustByCurrency} instead. */
export function adjustAmount(d: readonly Money[]): number {
  const currencies = new Set(d.map((m) => m.currency));
  if (currencies.size > 1) {
    throw new Error(
      `adjustAmount: report in ${[...currencies].join(" + ")} — use adjustByCurrency`,
    );
  }
  return d.reduce((sum, m) => sum + m.amount, 0);
}

/** An `adjust.perCurrency` report as one amount per currency (0 when the
 *  currency is absent), never converted. */
export function adjustByCurrency(
  d: readonly Money[],
  currency: string,
): number {
  return d
    .filter((m) => m.currency === currency)
    .reduce((sum, m) => sum + m.amount, 0);
}
