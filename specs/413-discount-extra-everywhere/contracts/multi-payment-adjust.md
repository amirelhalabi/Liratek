# Contract — `MultiPaymentInput` `adjust` group and `PaymentPolicyProvider`

## `PaymentPolicyProvider` (`@liratek/ui`)

```ts
interface PaymentPolicy {
  allowDiscount: boolean;
  allowExtra: boolean;
}
function PaymentPolicyProvider(props: {
  value: PaymentPolicy;
  children: ReactNode;
}): JSX.Element;
function usePaymentPolicy(): PaymentPolicy; // default { allowDiscount: true, allowExtra: true }
```

Mounted once in `frontend/src/app/App.tsx` inside `FeatureFlagProvider`, value from `useFeatureFlags()` (`allowPaymentDiscount`, `allowPaymentExtra`). The value object is memoised (rule 25: stable identity).

## `adjust` group — replaces 12 props

Removed: `showDiscount`, `maxDiscount`, `onDiscountChange`, `onExtraChange`, `maxExtra`, `discountRow`, `totalBeforeDiscount`, `onWaiveRemaining`, `waiveRemainingThreshold`, `waiveRemainingMax`, `waiveDisabled`, `waiveTotals`.

```ts
interface MultiPaymentAdjust {
  /** Present = the Discount side is offered (and the shop switch allows it). */
  discount?: {
    /** Cap per currency. Absent = no cap beyond the total. */
    max?: Money[];
    /** Called with the discount per currency (empty array = none). */
    onChange: (d: Money[]) => void;
    /** Controlled value for pages that seed or reset it (e.g. Debts tick change). */
    value?: Money[];
    /** Label override; default "Discount". */
    label?: string;
  };
  /** Present = the Extra side is offered (and the shop switch allows it). */
  extra?: {
    max?: Money[];
    onChange: (e: Money[]) => void;
    value?: Money[];
  };
  /** Waive button inside the Discount side. Absent = built-in default
   *  (gap up to SHORTFALL_MAX added to the discount, within discount.max).
   *  false = never. */
  waive?:
    | false
    | {
        threshold?: number;
        /** What the gap is measured against (Debts: ticked items). */
        totals?: Money[];
      };
  /** "lowers" (default): the adjustment changes what the customer pays.
   *  "payout": fee view — Discount raises and Extra lowers what is handed out. */
  mode?: "lowers" | "payout";
}
```

### Behaviour

- Shown sides = (`adjust.discount` present AND `allowDiscount`) and (`adjust.extra` present AND `allowExtra`). One side only → no − / + switch. None → no line.
- With more than one currency in `totals`, the Discount and Extra fields are one per currency (replaces `SettleDiscountLine`); one currency → one field.
- Discount and Extra are mutually exclusive: switching side clears the other and reports `[]` for it.
- When a switch turns off while a value is typed, the box reports `[]` for that side on the next render and hides it.
- Waive disappears with the Discount side.
- Payout mode: Discount = hand out more, Extra = hand out less; the page maps them to `rounding_given_*` / `kept_change_*` (or the wallet commission) as today.
- The payment lines follow the adjusted total (LIRA-372 behaviour), so `discountMovesPayment` stays gone.

### Page contract

- The page sends exactly what the box reported (one payload builder per operation, rule 22).
- Server re-checks caps and the shop switch; the box's cap is a convenience, never the guard.
