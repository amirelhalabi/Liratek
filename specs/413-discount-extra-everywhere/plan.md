# Implementation Plan: Discount and Extra on every payment form

**Branch**: `worktree-mpi-props-cleanup` (ticket LIRA-413) | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/413-discount-extra-everywhere/spec.md`

## Summary

One "− Discount | + Extra" line on every payment form except Expenses and the no-fee payouts, two admin switches in Shop Config (Allow discount / Allow extra, default on), enforced on screen and on the server. Technically: a `PaymentPolicyProvider` in `@liratek/ui` feeds `MultiPaymentInput`, whose 12 discount/extra/waive props become one per-currency `adjust` group (absorbing the settle screens' Forgive line); a server-only `paymentAdjustmentRefusal` guard runs in every service that accepts a discount or extra; new bookings reuse the existing mechanisms (price/profit stamp, "Discount given" books-only expense, `extra_*` columns, counterparty discount, kept change) with a named reversal owner for each (research R5).

## Technical Context

**Language/Version**: TypeScript (strict), React 19, Node (Electron 31 main + Fly backend)
**Primary Dependencies**: `@liratek/core` (services/repositories/validators, Zod), `@liratek/ui` (MultiPaymentInput), Express backend, Electron IPC
**Storage**: SQLite (SQLCipher on desktop), per-tenant DB files on web; `system_settings` for the switches; no migration
**Testing**: jest (core, frontend incl. packages/ui), Playwright web e2e; desktop e2e not run on this Mac
**Target Platform**: Electron desktop (Windows) + web app (Vercel → Fly)
**Project Type**: desktop + web app off one codebase (monorepo)
**Performance Goals**: no measurable change; the switch check is one settings read per money write
**Constraints**: dual transport (rule 19); browser entry stays Node-free (rule 29); offline replay must not be refused; caps $5 / 450,000 LBP for new adjustments
**Scale/Scope**: ~20 payment screens, ~10 core schemas/repositories, 1 shared component

## Constitution Check

| Principle                   | How this plan complies                                                                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. One core, two transports | Every new key is in a core schema shared by IPC + REST; switches use existing settings channels; web e2e proves it. Guard reads settings server-side on both transports.                      |
| II. Layer boundaries        | Guard is a service-level helper; SQL stays in repositories (settings via `SettingsRepository`).                                                                                               |
| III. Contracts once         | New fields added to existing core schemas; adapter types derived; rule-23 three-way diff before wiring each key. Discount/extra caps reuse `isWithinShortfallMax`, `discountAndExtraNotBoth`. |
| IV. Money integrity         | §13 checklist per screen; each new row has a reversal owner (R5) and a create + reverse = 0 test written failing-first; auto expenses get `is_auto` from their link.                          |
| V. Data and security        | No new SQL shape beyond existing repos (tenant-scoped); switches admin-only to change. Found desktop settings role-check hole (R7) — separate fix.                                            |
| VI. Testing                 | Failing-first guards; variant test per money form (rule 28d) in the web e2e.                                                                                                                  |
| VII. Code quality           | One `adjust` group; no duplicated payload builders.                                                                                                                                           |

Gate: PASS. Re-check after Phase 1: PASS (no violations; no Complexity Tracking entries).

## Phases (for /speckit-tasks)

1. **Switches** — FeatureFlagContext keys, Shop Config toggles, `PaymentPolicyProvider`, server guard wired into every EXISTING discount/extra service (POS, Maintenance, session, Loto, Custom Services, OMT/Whish, Recharge, Crypto/App, Vouchers, Exchange customer-pays, settle discounts). Delivers User Story 1 on today's screens.
2. **`adjust` group** — component change + migrate every caller (settle screens lose "Forgive", gain per-currency Discount with Waive inside). No booking change.
3. **Settle Extra** — Debts, Suppliers, Partners (income / shop-pays expense).
4. **Remaining sale pages** — Vouchers Extra. (Hold Money gets no line: owner 2026-12-06.)
5. **Fee payouts** — new line replaces the LIRA-382 line on OMT/Whish/Crypto receive and Exchange payout (owner check below).
6. **Refunds** — refund Discount (profit) and Extra (expense).
7. **Proof + notes** — web e2e variant spec, release note + What's new card with real screenshot, FEATURE_GUIDE update.

## Owner checks

1. **Fee payouts (confirmed by owner 2026-12-06):** the new line replaces the LIRA-382 "− Less | + Extra" line on fee payouts, because fee-view Discount = LIRA-382 "+ Extra" (hand out more) and fee-view Extra = LIRA-382 "− Less" (hand out less). Otherwise one screen shows two lines where "Extra" means opposite things. The LIRA-382 line stays unchanged on Hold pickup and the session payout. The Discount's expense is labelled "Discount given" instead of "Change rounding".
2. ~~Hold Money deposit Discount~~ — answered 2026-12-06: no Discount/Extra on Hold Money at all (held money is the customer's, not a sale).

## Project Structure

### Documentation (this feature)

```text
specs/413-discount-extra-everywhere/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── multi-payment-adjust.md
│   └── server-payloads.md
└── tasks.md            # /speckit-tasks
```

### Source Code (repository root)

```text
packages/ui/src/
├── components/ui/MultiPaymentInput.tsx        # adjust group, per-currency line, policy read
├── components/ui/SettleDiscountLine.tsx       # absorbed, then removed
└── payment/PaymentPolicyProvider.tsx          # NEW
packages/core/src/
├── services/paymentAdjustmentPolicy.ts        # NEW server-only guard
├── validators/{voucher,debt,supplier,partner,transaction}.ts
├── repositories/{Voucher,Debt,Supplier,PartnerSettlement,Transaction,FinancialService,Exchange}Repository.ts
└── services/* that accept discount/extra       # call the guard
electron-app/handlers/                          # forward new keys (rule 23 diff)
backend/src/api/                                # same schemas, same envelope
frontend/src/
├── contexts/FeatureFlagContext.tsx             # allowPaymentDiscount / allowPaymentExtra
├── features/settings/pages/Settings/ShopConfig.tsx
├── app/App.tsx                                 # mount PaymentPolicyProvider
└── features/**                                 # every MultiPaymentInput caller → adjust
frontend/tests/e2e-web/lira-web-0NN-discount-extra-everywhere.spec.ts
docs/release-notes/UNRELEASED.md, frontend/public/whats-new/<next>/…png, docs/FEATURE_GUIDE.md
```

**Structure Decision**: existing monorepo layout; one new provider file in `@liratek/ui`, one new server-only service helper in core.

## Complexity Tracking

None.
