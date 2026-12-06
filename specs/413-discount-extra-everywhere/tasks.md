---
description: "Task list for LIRA-413 Discount and Extra on every payment form"
---

# Tasks: Discount and Extra on every payment form (LIRA-413)

**Input**: `specs/413-discount-extra-everywhere/` (plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md)

**Tests**: REQUIRED. Project rule 17 — every guard test is written FIRST, run against the unfixed code, its real failure recorded, then the fix. Never re-break finished code to prove a test. Money tests assert create + reverse nets to 0 per ledger per currency (rule 20). Run only affected test files, `--maxWorkers=2`; full core suite before push.

**Format**: `- [ ] [ID] [P?] [Story] Description with file path`. `[P]` = different files, no dependency on an unfinished task.

**Scope reminders (owner 2026-12-06)**: no line on Expenses, Hold Money (deposit and pickup), Voucher cancel, Top-up, session payout. On fee payouts the new line replaces the LIRA-382 "− Less | + Extra" line. Settle Extra = shop income (customer/counterparty pays) or shop expense (shop pays).

---

## Phase 1: Setup

- [x] T001 Build and sync core in the worktree: `yarn workspace @liratek/core build` then `cp -r packages/core/dist/. node_modules/@liratek/core/dist/`; confirm `yarn typecheck` runs for real (elapsed time > 30s, rule 28a)
- [x] T002 Before touching any schema, write the rule-23 three-way key diff (schema / `electron-app/preload.ts` data type / handler-forwarded fields) for `voucherCreateSchema`, `addRepaymentSchema`, `settleAccountCurrencySectionSchema`, the partner per-currency settle section and the refund bodies into `specs/413-discount-extra-everywhere/research.md` as section R8

---

## Phase 2: Foundational (blocks all stories)

### Switch plumbing

- [x] T003 [P] Failing-first test `packages/core/src/services/__tests__/paymentAdjustmentPolicy.test.ts`: with `allow_payment_discount` = `"disabled"` a discount returns "Discounts are turned off in Settings."; with `allow_payment_extra` = `"disabled"` an extra returns "Extras are turned off in Settings."; missing keys = allowed; `isOfflineReplay()` / `isPcOfflineMode()` = never refused
- [x] T004 Create server-only `packages/core/src/services/paymentAdjustmentPolicy.ts` exporting `paymentAdjustmentRefusal({ hasDiscount, hasExtra }): string | null` via `getSettingsService().getFeatureFlag("allow_payment_discount" | "allow_payment_extra")`, skipping offline replay (precedent `SalesService.ts:109-117`). Export from `packages/core/src/index.ts` ONLY, never `browser.ts` (rule 29); run `packages/core/src/__tests__/browserEntryIsNodeFree.guard.test.ts`
- [x] T005 [P] Failing-first test `packages/ui/src/payment/__tests__/PaymentPolicyProvider.test.tsx`: `usePaymentPolicy()` without provider = `{ allowDiscount: true, allowExtra: true }`; with provider returns the value
- [x] T006 [P] Create `packages/ui/src/payment/PaymentPolicyProvider.tsx` (`PaymentPolicy`, `PaymentPolicyProvider`, `usePaymentPolicy`) per `contracts/multi-payment-adjust.md`; export from `packages/ui/src/index.ts`
- [x] T007 Add `allowPaymentDiscount` / `allowPaymentExtra` to `frontend/src/contexts/FeatureFlagContext.tsx` (keys `allow_payment_discount` / `allow_payment_extra`; anything but `"disabled"` = on); keys NOT in `ADMIN_ONLY_SETTING_KEYS` (cashiers must read them)
- [x] T008 Mount `PaymentPolicyProvider` in `frontend/src/app/App.tsx` inside `FeatureFlagProvider`, value memoised from `useFeatureFlags()` (rule 25: stable identity)

### `adjust` group in MultiPaymentInput (no booking change)

- [x] T009 Failing-first tests `packages/ui/src/components/ui/__tests__/MultiPaymentInput.adjust.test.tsx`: sides follow `adjust` presence AND policy; one side = no − / + switch; none = no line; multi-currency totals = one field per currency; switching side clears the other and reports `[]`; Waive inside Discount, gone with it, capped at `SHORTFALL_MAX` and `discount.max`; policy turning off reports `[]` and hides; `mode: "payout"` signs (Discount raises, Extra lowers the hand-out)
- [x] T010 Replace the 12 props (`showDiscount`, `maxDiscount`, `onDiscountChange`, `onExtraChange`, `maxExtra`, `discountRow`, `totalBeforeDiscount`, `onWaiveRemaining`, `waiveRemainingThreshold`, `waiveRemainingMax`, `waiveDisabled`, `waiveTotals`) with `adjust?: MultiPaymentAdjust` in `packages/ui/src/components/ui/MultiPaymentInput.tsx`; read `usePaymentPolicy()`; absorb `SettleDiscountLine` per-currency fields; export `MultiPaymentAdjust` from `packages/ui/src/components/ui/index.ts`
- [x] T011 [P] Migrate sale callers to `adjust` (same behaviour): `frontend/src/features/sales/pages/POS/components/CheckoutModal.tsx`, `frontend/src/features/sessions/components/SessionCheckoutModal.tsx`, `frontend/src/features/loto/pages/Loto/index.tsx`, `frontend/src/features/custom-services/pages/CustomServices/index.tsx`, `frontend/src/features/maintenance/pages/Maintenance/index.tsx`, `frontend/src/features/services/pages/Services/index.tsx`
- [x] T012 [P] Migrate recharge callers to `adjust`: `frontend/src/features/recharge/components/{FinancialForm,OmtWhishAppTransferForm,PaymentSheet,KatshForm,CardGridPayView,TelecomForm,CryptoForm}.tsx`, `frontend/src/features/recharge/pages/Recharge/index.tsx`
- [x] T013 [P] Migrate remaining callers: `frontend/src/features/exchange/pages/Exchange/index.tsx`, `frontend/src/features/vouchers/pages/Vouchers/index.tsx`, `frontend/src/features/audit/components/RefundMethodModal.tsx`; make sure `frontend/src/features/expenses/pages/Expenses/index.tsx`, `frontend/src/features/custom-services/components/HoldMoneySection.tsx`, `HoldMoneyPickupSheet.tsx` and `frontend/src/features/vouchers/components/VoucherCancelSheet.tsx` pass NO `adjust`
- [x] T014 Update every affected test file under `frontend/src/**/__tests__` and `packages/ui/src/**/__tests__` to the `adjust` shape (field names from the contract, rule 24); run affected suites + `yarn typecheck` + `yarn lint`

**Checkpoint**: same screens, same behaviour, line obeys the policy.

---

## Phase 3: User Story 1 — Owner turns Discount or Extra off (P1) 🎯 MVP

**Goal**: two Shop Config switches hide each side everywhere and the server refuses stale payloads.
**Independent test**: switch each off; a sale, a settle, a fee payout and a refund form lose that side on desktop and web; a stale payload is refused.

- [x] T015 [P] [US1] Failing-first core tests, one per existing writer, that a discount (resp. extra) payload is refused with the T004 message when the switch is off: POS (`SalesService`), Maintenance, Session checkout, Loto, Custom Services, OMT/Whish send (`FinancialService`), Recharge, Crypto/App, Vouchers, Exchange customer-pays, Debt/Supplier/Partner settle discount — in `packages/core/src/services/__tests__/paymentAdjustmentPolicy.writers.test.ts`
- [x] T016 [US1] Call `paymentAdjustmentRefusal` before any write in each service from T015 (`packages/core/src/services/{Sales,Maintenance,SessionCheckout,Loto,CustomService,FinancialService,Recharge,Voucher,Exchange,Debt,Supplier,Partner}Service.ts` — use the real file names; where no service exists, the repository's single entry point); return the envelope `{ success: false, error }`
- [x] T017 [US1] Add "Allow discount" / "Allow extra" toggles to `frontend/src/features/settings/pages/Settings/ShopConfig.tsx` (admin only, save through `updateSetting`, then fire `feature-flags-changed`); test in `frontend/src/features/settings/pages/Settings/__tests__/ShopConfig.paymentSwitches.test.tsx` (non-admin cannot change)
- [x] T018 [US1] Confirm both keys reach the offline snapshot (`packages/core/src/db/tenantSnapshot.ts`) and the web REST `GET /api/settings` for a cashier role; add a backend test in `backend/src/api/__tests__/settings.paymentSwitches.test.ts`

**Checkpoint**: MVP — owner control works on today's screens.

---

## Phase 4: User Story 2 — Discount / Extra on sale and settle screens (P1)

**Goal**: settle screens lose "Forgive" (per-currency Discount + Waive inside); settle Extra; Vouchers Extra; Exchange main lines.
**Independent test**: each screen, $2 Discount then $2 Extra, confirm, refund → every ledger back to 0 per currency.

### Tests first

- [x] T019 [P] [US2] Failing-first `packages/core/src/repositories/__tests__/voucherExtra.test.ts`: sale with `extra_usd` 3 on a $50 voucher → customer pays $53, `transactions.extra_usd` = 3, `extraChargeProfit` +3; `cancelWithRefund` hands back $53 and the extra stops counting; refused with `discount_amount`
- [x] T020 [P] [US2] Failing-first `packages/core/src/repositories/__tests__/debtRepaymentExtra.test.ts`: owes $100, Extra $5 → $105 in, debt closed at $100, +$5 profit; void → debt, drawer and profit back to 0; refused with `discount`; refused above `SHORTFALL_MAX` ($5 / 450,000 LBP)
- [x] T021 [P] [US2] Failing-first `packages/core/src/repositories/__tests__/supplierSettleExtra.test.ts`: (a) supplier pays shop, section `extra` → income on the settlement; (b) shop pays supplier, `extra` → books-only "Extra paid" expense linked to the settlement source with `is_auto`; both reversed by the settlement void (`_cascadeExpenseSiblingVoid` must run for this source); refused with `waive` in the same section
- [x] T022 [P] [US2] Failing-first `packages/core/src/repositories/__tests__/partnerSettleExtra.test.ts`: same two cases for `PartnerSettlementRepository.settleDays`, reversed by `_reversePartnerSettlementLedger`; refused with `forgive`
- [x] T023 [P] [US2] Failing-first `packages/core/src/repositories/__tests__/exchangeMainLineDiscount.test.ts`: main-line discount booked like the existing Exchange customer-pays discount, reversed by its void

### Implementation

- [x] T024 [US2] Add `extraChargeFields` to `voucherCreateSchema` in `packages/core/src/validators/voucher.ts`; `VoucherRepository` adds extra to `amount_*` and `extra_*`; `cancelWithRefund` hands it back (`packages/core/src/repositories/VoucherRepository.ts`)
- [x] T025 [US2] Add `extra_usd`, `extra_lbp` to `addRepaymentSchema` (`packages/core/src/validators/debt.ts`), not with `discount`, cap `SHORTFALL_MAX`; book in `packages/core/src/repositories/DebtRepository.ts` (coverage stays the amount owed)
- [x] T026 [US2] Add `extra` to `settleAccountCurrencySectionSchema` (`packages/core/src/validators/supplier.ts`), not with `waive`; book income / "Extra paid" expense in `packages/core/src/repositories/SupplierRepository.ts`; reversal per T021
- [x] T027 [US2] Add `extra` to the partner per-currency section (`packages/core/src/validators/partner.ts`), not with `forgive`; book in `packages/core/src/repositories/PartnerSettlementRepository.ts`; reversal per T022
- [x] T028 [US2] Exchange main-line discount in `packages/core/src/validators/exchange.ts` + `packages/core/src/repositories/ExchangeRepository.ts`
- [x] T029 [US2] Forward the new keys in IPC handlers (`electron-app/handlers/{voucher,debt,supplier,partner,exchange}Handlers.ts`), preload types (`electron-app/preload.ts`), schema re-exports (`electron-app/schemas/index.ts`), REST routes (`backend/src/api/{vouchers,debts,suppliers,partners,exchange}.ts`); adapter types derived from schemas (rule 21) in `frontend/src/api/backendApi.ts`, `frontend/src/api/ElectronApiAdapter.ts`, `packages/ui/src/api/types.ts`; every new key consumed by its service (rule 23)
- [x] T030 [P] [US2] Debts screen: replace Forgive with `adjust` (per-currency Discount label "Discount", Waive inside, Extra) in `frontend/src/features/debts/pages/Debts/index.tsx`; one payload builder
- [x] T031 [P] [US2] Suppliers: same in `frontend/src/features/suppliers/components/AccountSettleSheet.tsx` and `frontend/src/features/suppliers/pages/Suppliers/index.tsx`
- [x] T032 [P] [US2] Partners: same in `frontend/src/features/partners/components/PartnerSettleSheet.tsx` and `frontend/src/features/partners/pages/Partners/index.tsx`
- [x] T033 [P] [US2] Vouchers sale Extra in `frontend/src/features/vouchers/pages/Vouchers/index.tsx`; Exchange main lines in `frontend/src/features/exchange/pages/Exchange/index.tsx`
- [x] T034 [US2] Delete `packages/ui/src/components/ui/SettleDiscountLine.tsx` and its exports once unused; grep confirms no "Forgive" label on any settle screen (SC-005)

---

## Phase 5: User Story 3 — Discount / Extra on fee payouts (P2)

**Goal**: fee-view line on OMT/Whish/Crypto receive and Exchange payout, replacing the LIRA-382 line there.
**Independent test**: owed $100; Discount $2 → $102 out, profit −$2; Extra $2 → $98 out, profit +$2; refund → 0.

- [x] T035 [P] [US3] Failing-first `packages/core/src/repositories/__tests__/payoutAdjust.test.ts`: system RECEIVE and Exchange payout — Discount via `rounding_given_*` books a "Discount given" expense (not "Change rounding"); Extra via `kept_change_*` adds to the profit stamp; void nets to 0 per currency; cap `SHORTFALL_MAX`
- [x] T036 [US3] Add a category parameter to the payout rounding expense writer (`packages/core/src/repositories/changeRoundingExpense.ts`, `bookPayoutRoundingExpense`) so the line's Discount books "Discount given"; carry the flag in the RECEIVE / Exchange payload schemas (`packages/core/src/validators/financial.ts`, `exchange.ts`) and forward it on both transports
- [x] T037 [P] [US3] Replace the "− Less | + Extra" line with `adjust` `mode: "payout"` on fee payouts: `frontend/src/features/recharge/components/FinancialForm.tsx` (system receive), `frontend/src/features/recharge/components/CryptoForm.tsx` and `OmtWhishAppTransferForm.tsx` (wallet receive keeps LIRA-269 lower-commission booking), `frontend/src/features/exchange/pages/Exchange/index.tsx` (payout side)
- [x] T038 [US3] Leave the LIRA-382 line unchanged on `HoldMoneyPickupSheet.tsx` and the session payout; add a page test asserting no `adjust` there and on `VoucherCancelSheet.tsx` / Top-up

---

## Phase 6: User Story 4 — Refund Discount / Extra (P3)

**Goal**: hand back less (profit) or more (expense) on refunds.
**Independent test**: $100 refund; Discount $10 → $90 out, +$10 profit; Extra $5 → $105 out, $5 expense on the Expenses page; undo refund → 0.

- [x] T039 [P] [US4] Failing-first `packages/core/src/repositories/__tests__/refundAdjust.test.ts`: `refundDiscount` added to the REFUND row profit in `_createRefundRow` and stamped `refund_discount_usd/lbp` in metadata; `refundExtra` books "Refund extra" expense linked to `('transactions', refundId)` with `is_auto`; undo-refund paths (`undoItemRefund` and others) call `voidLinkedExpenses("transactions", refundId)`; both together refused; with kept/added change refused; cap `SHORTFALL_MAX`
- [x] T040 [US4] Add `refundDiscount {usd, lbp}` / `refundExtra {usd, lbp}` to the refund body and `sessionItemRefundSchema` (`packages/core/src/validators/transaction.ts`); implement in `packages/core/src/repositories/TransactionRepository.ts`; switch guard in the refund service
- [x] T041 [US4] Forward on both transports (refund IPC handler, `electron-app/preload.ts`, REST refund route in `backend/src/api/`), adapter types derived
- [x] T042 [US4] `adjust` on `frontend/src/features/audit/components/RefundMethodModal.tsx` (and refund entry points `TransactionsViewer.tsx`, `SaleDetailModal.tsx`, `HistoryModal.tsx` if they build their own payload — one builder)

---

## Phase 7: Polish & proof

- [x] T043 [P] FR-015: Transactions list shows the Discount / Extra on each row; auto rows hidden by default via `auditConstants.ts` helpers; test in `frontend/src/features/audit/__tests__/`
- [x] T044 Web e2e variant spec `frontend/tests/e2e-web/lira-web-0NN-discount-extra-everywhere.spec.ts`, table-driven over every screen type (rule 28d) per `quickstart.md` §2; run `node scripts/run-e2e.mjs web -g "LIRA-413"`; save What's new screenshots (POS line, a settle screen, Shop Config switches)
- [x] T045 [P] Release note lines + `### Discount and Extra everywhere` Highlights card with the landscape PNG in `docs/release-notes/UNRELEASED.md` and `frontend/public/whats-new/<next>/`; "What users will notice" line on LIRA-413 in `current_sprint.md`; run `node scripts/build-release-notes.cjs --check`
- [x] T046 [P] Update `docs/FEATURE_GUIDE.md` (new bookings + reversal owners) and `docs/plans/ongoing_plans/MULTI_PAYMENT_INPUT_PROPS_CLEANUP.md` (phase 2 done)
- [x] T047 `yarn typecheck`, `yarn lint`, `yarn check:transport-parity`, full core suite `--maxWorkers=2`; record results in the ticket

---

## Dependencies

- Setup → Foundational → stories. T004 blocks T016; T006–T008 + T010 block all screen work.
- US1 needs only Foundational. US2, US3, US4 each need Foundational; independent of each other except T033/T037 both edit `Exchange/index.tsx` (do sequentially).
- T029 after T024–T028. T034 after T030–T032. T044 after all stories.

## Parallel examples

- Foundational: T003 + T005 together; then T011 + T012 + T013 together after T010.
- US2: T019–T023 together; T030 + T031 + T032 together after T029.
- US3 and US4 can run in parallel agents after Foundational (different files except the Exchange page).

## Implementation strategy

1. MVP = Phase 1 + 2 + US1: the owner's switches work on today's screens.
2. US2 next (money-in screens, most discounts). Then US3, US4.
3. Each story ends with its own create + reverse = 0 proof before the next starts. Commit only on the owner's word.
