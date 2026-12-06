# MultiPaymentInput — props cleanup + Discount/Extra everywhere

Status: phase 1 (props regrouping, no behaviour change) in progress 2026-12-06 on branch
`worktree-mpi-props-cleanup`. Phase 2 (one per-currency Discount + Extra everywhere, Settings switches) not started.

## 0. Phase 1 — what was actually done

61 top-level props → **33** (25 kept + 8 groups). The discount/extra/waive family (12 props) is left flat on
purpose: phase 2 replaces it with ONE `adjust` group, so regrouping it now would churn every call site twice.
After phase 2: about 22.

- Groups added: `rate`, `change`, `payout`, `fees` (`fees.pm` present = old `showPmFee`), `client`, `fill`,
  `prefill`, `labels`. The component unpacks them into its old local names, so the 4,800-line body is unchanged.
- Deleted: `rateTable`, `defaultReturnMethod`, `afterDiscountLabel`, `discountMovesPayment`, `direction`,
  `showPmFee`, `pmFeeRate`, `onPmFeesChange` (last three → `fees.pm`).
- `unreturnedChangeTo` stays top-level: it is both a change rule and a client rule, and the shared
  `clientPaymentProps` builder sets it. `mpiClientProps()` converts that builder's output to the grouped shape.
- **Correction to §1:** `onRateChange` and `onExchangeRateChange` are NOT the same fact. `onExchangeRateChange`
  also fires on mount and when the page's rate changes; `onRateChange` fires only when the cashier types. Both
  kept, as `rate.onChange` and `rate.onTyped`. Rule 5 still holds; this pair simply was not a violation.
- `PaymentSheet` keeps its own flat props for now (its callers are untouched); it maps them into the groups.
- One trap found and closed: with `fees.pm` absent the fee callback is absent too, so the OMT/Whish page
  would no longer hear `{}` when the multi-line fee stops applying and could send a stale fee. The component
  now reports the empty map to the last callback it was given (same as before the regrouping).
- Verified 2026-12-06: app + test typecheck clean, lint 0 errors, 224 test suites / 2,042 tests that touch the
  payment box pass. Not run: desktop/web e2e. No release note (no visible change).

## 1. What was measured

`MultiPaymentInputProps` (`packages/ui/src/components/ui/MultiPaymentInput.tsx:114`) has **61 top-level props**
(first count said 55; the script missed multi-line declarations)
(plus 16 inside `counterFlow`). The component is 4,837 lines. It is rendered from **29 call sites**
(direct `<MultiPaymentInput>`, through `PaymentSheet` and through `CounterpartySettleModal`).

Measured with a co-occurrence script over every call site (heuristic: spread objects counted, `PaymentSheet`
renames not fully mapped, so counts are approximate):

- **Never passed by any caller:** `rateTable`, `defaultReturnMethod`, `afterDiscountLabel`.
  `discountMovesPayment` appears only in a Debts comment (LIRA-372 says no screen passes `false` any more).
- **Deprecated alias still used:** `direction` (4 sites) duplicates `payer`.
- ~~Two callbacks for one fact: `onRateChange` and `onExchangeRateChange`~~ — wrong, see §0.
- **Always passed together (100% co-use):**
  - `discountRow` + `totalBeforeDiscount` (8/8)
  - `fillTotals` + `fillKey` (7/7)
  - `counterFlow` + `onAddedChange` (8/8)
  - `currency` + `paymentMethods` (27/27)
- **Feature clusters** (props that only mean something with each other): discount/extra (9 props),
  waive (5), change/return (9), payout round-up/added change (3), fees (5), client/debt/vouchers (5),
  labels (4), prefill (2), fill (3), rate (4).

## 2. Rules for a component with many props

1. **Group by feature.** When 3+ props serve one feature, they become one object prop named after the feature.
2. **Presence means on.** A feature is ON when its group is passed and OFF when it is absent.
   No `showX` boolean next to `onX`/`maxX` (today `showDiscount` + `maxDiscount` + `onDiscountChange`).
3. **Always-together props merge.** Two props passed together at every call site are one object.
4. **Delete what nobody passes.** A prop with 0 callers is removed, not kept "for callers".
   A deprecated alias is migrated and removed in the same change.
5. **One callback per fact.** Never two callbacks that report the same value.
6. **One amount concept per meaning.** If two props change the total the same way inside the component
   (built-in Discount, a page's Forgive line, Waive), they are one feature with options, not three.
7. **Global policy comes from context, not from 29 pages.** A shop-wide setting (Allow discount /
   Allow extra) is read inside the component from a provider. Pages never pass it.
8. **Groups are built by shared builders.** A group that several pages fill the same way
   (`clientPaymentProps` already does this for client rules) is produced by one function (rules 14/22).
9. **Small required core.** Required props stay primitive and few: what is owed, the methods, `onChange`.

## 3. Proposed shape (55 → 14 top-level)

```ts
interface MultiPaymentInputProps {
  payer?: "customer" | "shop" | "payout"; // replaces direction + payer
  amount: {
    // currency, totalAmountCurrency, totals, perCurrencyTotals
    currency: string;
    totalCurrency?: string;
    totals?: Money[];
    perCurrency?: boolean;
    fill?: {
      totals: Money[];
      key: string | number;
      followCurrencies?: boolean;
    };
  };
  methods: {
    // paymentMethods, currencies, initialMethod, initialLines
    payment: PaymentMethod[];
    currencies: Currency[];
    initialMethod?: string;
    initialLines?: InitialLine[];
  };
  onChange: (lines: PaymentLine[]) => void;
  rate?: { value?: number; onChange?: (r: number) => void; side?: RateSide };
  labels?: { header?: string; paid?: string; owed?: string; account?: string };
  adjust?: {
    // discount + extra + forgive + waive (rule 6)
    onDiscountChange: (d: Money[]) => void; // per currency (covers today's SettleDiscountLine)
    maxDiscount?: Money[];
    onExtraChange?: (e: Money[]) => void;
    maxExtra?: Money[];
    waive?: { threshold?: number; max?: number; totals?: Money[] } | false;
  };
  change?: {
    // onReturnChange, onKeptChange, unreturnedChangeTo, ...
    onReturn?: (legs: PaymentLine[]) => void;
    onKept?: (kept: KeptChange | null) => void;
    unreturnedTo?: "CUSTOMER_ACCOUNT" | "ACCOUNT_BALANCE";
    currencies?: string[];
    followsTender?: boolean;
    smartSplit?: boolean;
    cashOnly?: boolean;
  };
  payout?: {
    // payoutExcessToAccount, onRoundUpChange, onAddedChange
    excessToAccount?: boolean;
    onRoundUp?: (r: UsdLbp | null) => void;
    onAddedChange?: (a: UsdLbp | null) => void;
  };
  fees?: {
    // showPmFee, pmFeeRate, onPmFeesChange, lineFees, providerFee
    pmFeeRate?: number;
    onPmFeesChange?: (f: Record<string, number>) => void;
    lineFees?: boolean;
    providerFee?: number;
  };
  client?: {
    // clientId, hasClient, requiresClientForDebt, autoDebtRemainder, fetchClientVouchers
    id?: number | null;
    known: boolean;
    requiredForDebt?: boolean;
    autoDebtRemainder?: boolean;
    fetchVouchers?: (id: number) => Promise<VoucherOption[]>;
  };
  counterFlow?: CounterFlow; // unchanged
  accountRate?: AccountRateProp; // unchanged
  allowSplit?: boolean; // unchanged
}
```

Removed: `rateTable`, `defaultReturnMethod`, `afterDiscountLabel`, `discountMovesPayment`, `direction`,
`onRateChange` (merged into `rate.onChange`), `showDiscount`, `discountRow`, `totalBeforeDiscount`
(replaced by the per-currency `adjust` group), `onWaiveRemaining`, `waiveRemainingThreshold`,
`waiveRemainingMax`, `waiveDisabled`, `waiveTotals` (into `adjust.waive`).

## 4. Discount, Forgive and Waive inside the component

All three lower what is owed, the same way:

- **Built-in Discount** (`showDiscount`): the component subtracts it from `totals`. One field, normalised to
  `totalAmountCurrency`. Not supported with `perCurrencyTotals`.
- **Forgive / page Discount** (`discountRow` + `totalBeforeDiscount`): the page draws its own line
  (`SettleDiscountLine` = one field per currency, or POS's `DiscountLine`) and passes `totals` already net.
  The component only shows "Total Amount" and an "After …" row. It exists only because the built-in field is
  single-currency.
- **Waive**: not an amount of its own. It is a button that fills the discount with the small remaining gap
  (built-in: adds to the component's discount; external `onWaiveRemaining`: the page adds it to its own).

So rule 6 applies: one `adjust` group, per currency, with Waive as an option of it. What differs between
pages is how the SERVER books the amount (sale discount, debt write-off, expense), not what the form does.

## 5. Settings

Two switches in Settings → Shop Config, admin only, both ON by default: **Allow discount**, **Allow extra**.
Stored in `system_settings` like the existing feature flags (`FeatureFlagContext`). The app feeds them to a
provider in `@liratek/ui`; `MultiPaymentInput` hides the Discount (and Waive) or Extra side when the switch is
off. Works on desktop and web (rule 19).

## 6. Owner decisions so far (2026-12-06)

- Discount + Extra on: remaining sale pages (Vouchers extra, Exchange main lines, Hold Money deposit),
  settle screens (Debts, Suppliers, Partners), payout screens and refunds. **Not on Expenses** (the cashier
  types what was paid).
- Two switches (Allow discount, Allow extra), not one, not per page.
- Props cleanup first (no behaviour change), then the feature.
- Forgive and Waive merge into ONE per-currency Discount; Waive stays as a button inside it. Settle screens
  show the word **"Discount"**, not "Forgive". The server keeps booking a settle discount as a debt write-off.
- **Payout screens = fee view** (as OMT receive today). Owed $100: Discount $2 → hand out $102 (shop profit
  −$2); Extra $2 → hand out $98 (shop profit +$2).
- **Refunds:** Refund due $100: Discount $10 → hand back $90 (+$10 profit); Extra $5 → hand back $105
  (−$5 expense).

## 7. Phase 2 — done (LIRA-413, 2026-12-06)

- The 12 discount/extra/waive props became one `adjust` group (`discount`, `extra`, `waive`, `mode`, `perCurrency`, plus `pageLine` for the screens that still draw their own line). Switches come from `PaymentPolicyProvider`, never from pages.
- Bookings and reversal owners per screen: `docs/FEATURE_GUIDE.md` §4.2.3. Spec, plan and tasks: `specs/413-discount-extra-everywhere/`.
- `SettleDiscountLine` stays only for paper settles (cash not moved), where there is no payment box.
