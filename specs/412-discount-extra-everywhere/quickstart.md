# Quickstart — validating LIRA-412

Prerequisites: worktree `mpi-props-cleanup`, `yarn install`, core built and synced (`yarn workspace @liratek/core build`). Never launch Electron on the Mac (owner rule): desktop is proven through core/handler tests; web through the web e2e suite.

## 1. Unit / integration (run only affected files, `--maxWorkers=2`)

- Core: create + reverse nets to 0 per ledger per currency for every new booking (research R5 table). Each written failing-first against the unfixed code (rule 17).
- Core: switch off → each service refuses a discount / extra; offline replay is not refused.
- UI: `MultiPaymentInput` adjust tests — sides follow the switches, per-currency fields, Waive inside Discount, payout mode signs, mutual exclusion.
- Frontend page tests: each newly covered page sends the box's values in its one payload builder.

## 2. Web e2e (`node scripts/run-e2e.mjs web -g "LIRA-412"`)

New spec `frontend/tests/e2e-web/lira-web-0NN-discount-extra-everywhere.spec.ts`, table-driven over every screen type (rule 28d):

1. Shop Config: both switches on → every listed form shows the line; Hold Money (deposit and pickup) / Voucher cancel / Top-up / session payout / Expenses show none.
2. Each form: $2 Discount, confirm, assert drawer/balance/profit deltas; refund, assert deltas back to 0.
3. Same with $2 Extra.
4. Turn "Allow discount" off → no Discount/Waive anywhere; a stale payload with a discount is refused.
5. Turn "Allow extra" off → no Extra anywhere.
6. Save the What's new screenshot from the POS line and a settle screen.

## 3. Checks before done

`yarn typecheck`, `yarn lint`, `yarn check:transport-parity`, `node scripts/build-release-notes.cjs --check`, full core suite (`--maxWorkers=2`) before push.
