/**
 * LIRA-413 — reading and driving MultiPaymentInput's `adjust` group from a
 * test that stubs the payment box (or PaymentSheet) and keeps its props.
 *
 * Every key is reached through the exported `MultiPaymentAdjust` type
 * (rule 24): a renamed key fails to compile here, not silently in a test.
 */
import type { Money, MultiPaymentAdjust } from "@liratek/ui";

/** The `adjust` group a stubbed box received (undefined = no line). */
export function adjustOf(
  props: Record<string, unknown>,
): MultiPaymentAdjust | undefined {
  return props.adjust as MultiPaymentAdjust | undefined;
}

/** The discount cap as the box reads it: the sum of `discount.max`. */
export function discountCapOf(
  props: Record<string, unknown>,
): number | undefined {
  const max = adjustOf(props)?.discount?.max;
  return max ? max.reduce((s, m) => s + m.amount, 0) : undefined;
}

/** The extra cap as the box reads it: the sum of `extra.max`. */
export function extraCapOf(props: Record<string, unknown>): number | undefined {
  const max = adjustOf(props)?.extra?.max;
  return max ? max.reduce((s, m) => s + m.amount, 0) : undefined;
}

const asMoney = (amount: number, currency: string): Money[] =>
  amount > 0 ? [{ amount, currency }] : [];

/** Report a discount the way the box does (`[]` for 0). */
export function reportDiscount(
  props: Record<string, unknown>,
  amount: number,
  currency: string,
): void {
  adjustOf(props)?.discount?.onChange(asMoney(amount, currency));
}

/** The page's own Waive handler (`adjust.waive.onWaive`), if any. */
export function onWaiveOf(
  props: Record<string, unknown>,
): ((amount: number, remainingByCurrency: Money[]) => void) | undefined {
  const waive = adjustOf(props)?.waive;
  return waive ? waive.onWaive : undefined;
}

/** Report an extra the way the box does (`[]` for 0). */
export function reportExtra(
  props: Record<string, unknown>,
  amount: number,
  currency: string,
): void {
  adjustOf(props)?.extra?.onChange(asMoney(amount, currency));
}
