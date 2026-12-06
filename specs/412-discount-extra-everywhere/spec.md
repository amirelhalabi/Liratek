# Feature Specification: Discount and Extra on every payment form

**Feature Branch**: `worktree-mpi-props-cleanup` (ticket LIRA-412)
**Created**: 2026-12-06
**Status**: Draft
**Input**: User description: "Discount and Extra on every payment form, configurable in Settings (LIRA-412)." Owner decisions of 2026-12-06 are recorded in `docs/plans/ongoing_plans/MULTI_PAYMENT_INPUT_PROPS_CLEANUP.md` §4–§7.

## Background

Today the payment form shows "− Discount | + Extra" only on walk-in sale screens (POS, Maintenance, customer session checkout, Loto, Custom Services, OMT/Whish send, recharge, Crypto, App transfer). Settle screens show a separate "Forgive" line with one field per currency, and a "Waive" button closes a small gap. Payout screens, refunds and some sale screens show neither. The owner wants one Discount/Extra line on every payment form except Expenses, and a shop-wide switch for each side.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Owner turns Discount or Extra off for the whole shop (Priority: P1)

The owner opens Settings › Shop Config and finds two switches, "Allow discount" and "Allow extra", both on. Turning "Allow discount" off removes the Discount side of the line, and the Waive button, from every payment form, on desktop and on the web app. Turning "Allow extra" off removes the Extra side. With both off, the line is gone.

**Why this priority**: it is the control the owner asked for, and every later story depends on the line obeying it.

**Independent Test**: turn each switch off and open a sale, a settle, a payout and a refund form: the matching side is gone on all four, on desktop and on web. Turn it back on: it returns.

**Acceptance Scenarios**:

1. **Given** both switches on, **When** the cashier opens POS checkout, **Then** the line shows "− Discount | + Extra".
2. **Given** "Allow discount" off, **When** the cashier opens any payment form, **Then** there is no Discount field and no Waive button, and Extra is still offered where it applies.
3. **Given** "Allow extra" off, **When** the cashier opens any payment form, **Then** only Discount is offered.
4. **Given** a non-admin user, **When** they open Shop Config, **Then** they cannot change the switches.
5. **Given** the owner changes a switch on one PC, **When** another PC of the same shop opens a payment form after the change, **Then** it follows the new setting.

---

### User Story 2 - Cashier gives a discount or charges an extra on any sale or settle screen (Priority: P1)

On every sale screen (adding Vouchers Extra and Exchange main lines to those that have it today) and on the settle screens (Debts, Suppliers, Partners), the cashier can lower or raise what is paid with the same line. On settle screens the line replaces "Forgive", has one field per currency and is labelled "Discount".

**Why this priority**: it covers the money-in screens, where most discounts happen.

**Independent Test**: on each listed screen, type a $2 discount, then a $2 extra, and confirm: the amount paid, the drawer and the profit change by $2 in the right direction, and a refund of the same transaction brings every figure back.

**Acceptance Scenarios**:

1. **Given** a client owes $100 and 900,000 LBP, **When** the cashier types a $5 discount and 100,000 LBP discount on Debts, **Then** the payment fills to $95 and 800,000 LBP and the $5 / 100,000 LBP are written off the debt, as Forgive does today.
2. **Given** a $1.50 gap remains on a settle screen, **When** the cashier presses Waive, **Then** $1.50 is added to the Discount field (the Waive cap stays $5 / 450,000 LBP).
3. **Given** a voucher sale of $50, **When** the cashier types a $3 extra, **Then** the customer pays $53 and the shop's profit rises by $3.
4. **Given** a settle screen, **When** the cashier switches the line to Extra, **Then** the Discount fields clear (a payment never carries both).

---

### User Story 3 - Cashier uses Discount or Extra on a payout (Priority: P2)

On payout screens that carry a fee or margin (Exchange payout, OMT/Whish/Crypto receive) the line works in the "fee view", as OMT receive does today: a Discount means the shop gives up some of its margin, so the customer receives more; an Extra means the shop keeps more, so the customer receives less.

**Why this priority**: payouts are less frequent and need the booking decision in FR-012.

**Independent Test**: a customer is owed $100 on each payout screen. Discount $2 → $102 handed out, profit −$2. Extra $2 → $98 handed out, profit +$2. Refund brings drawer and profit back.

**Acceptance Scenarios**:

1. **Given** an OMT receive of $100, **When** the cashier types a $2 discount, **Then** the payout target is $102 and the shop's commission on that transaction is $2 lower.
2. **Given** an Exchange payout of $100, **When** the cashier types a $2 extra, **Then** the payout target is $98 and the shop's margin on the exchange is $2 higher.
3. **Given** a Hold Money pickup, Voucher cancel, Top-up or session payout, **When** the cashier opens the payment form, **Then** no Discount/Extra line is shown (no fee to adjust).
4. **Given** a payout, **When** the Discount would hand out more than the cap (FR-008), **Then** the field is capped and says so.

---

### User Story 4 - Cashier adjusts a refund (Priority: P3)

When refunding, the cashier can hand back less (Discount: the shop keeps part, e.g. a restocking fee) or more (Extra: goodwill).

**Why this priority**: refunds are rare and the meaning is new.

**Independent Test**: refund a $100 sale with Discount $5 → $95 handed back, +$5 profit; with Extra $5 → $105 handed back, a $5 expense.

**Acceptance Scenarios**:

1. **Given** a $100 refund, **When** the cashier types a $5 discount, **Then** $95 leaves the drawer and the shop's profit for that day shows +$5.
2. **Given** a $100 refund, **When** the cashier types a $5 extra, **Then** $105 leaves the drawer and a $5 expense is recorded and visible on the Expenses page.

---

### Edge Cases

- A switch is turned off while a form is open: the form keeps what was typed until it is closed; new forms follow the setting. (Assumption.)
- A transaction saved with a discount is refunded after the switch is turned off: the refund still reverses the discount; the switch only hides the line, it never changes past bookings.
- Multi-currency settle (USD + LBP): Discount and Extra are per currency, never converted between currencies.
- Inside a customer session, where items go to the basket: the existing rule stays (no Extra on basket items; the basket checkout carries the line).
- For Partner and "through partner" flows: no Extra, as today.
- Expenses: no line, whatever the switches say.
- Hold Money (deposit and pickup): no line. Held money is the customer's money kept for them, not a sale (owner 2026-12-06).
- Offline mode (web shop running offline): the switches use the last known values.

## Requirements _(mandatory)_

### Functional Requirements

**Settings**

- **FR-001**: Shop Config MUST offer two switches, "Allow discount" and "Allow extra", both ON for every existing and new shop.
- **FR-002**: Only admins MUST be able to change the switches; the change applies on desktop and on the web app.
- **FR-003**: When "Allow discount" is off, every payment form MUST hide the Discount side and the Waive button. When "Allow extra" is off, every payment form MUST hide the Extra side. A switch MUST NOT change any saved transaction.
- **FR-004**: The server MUST refuse a payment that carries a discount (or extra) while the matching switch is off, with a clear message, so an old or stale screen cannot bypass the setting.

**One line everywhere**

- **FR-005**: Every payment form except Expenses, Hold Money (deposit and pickup) and the no-fee payouts of FR-012 MUST offer the same "− Discount | + Extra" line, subject to FR-003 and to each screen's existing exclusions (sessions, For Partner).
- **FR-006**: The settle screens' "Forgive" line MUST be replaced by this line, labelled "Discount", with one field per currency owed; the amount MUST still be booked as a write-off of what is owed, exactly as Forgive is today.
- **FR-007**: Waive MUST be a button inside the Discount side that adds the remaining gap (up to $5 / 450,000 LBP) to the Discount; it MUST disappear with the Discount side.
- **FR-008**: Each screen MUST keep a cap on Discount and on Extra. Screens that have a cap today keep it; new screens use $5 / 450,000 LBP unless a fee or margin caps them lower. (Assumption: same shared cap as LIRA-365.)
- **FR-009**: A payment MUST carry a Discount or an Extra, never both.

**Booking (every new booking needs a named reversal, constitution IV)**

- **FR-010**: Sale screens newly given the line MUST book Discount and Extra the way the existing sale screens do (Discount lowers the price or is a "Discount given" expense where the price cannot be lowered; Extra is shop income on that transaction).
- **FR-011**: Settle screens: Discount MUST be booked as today's Forgive. Extra MUST close the amount owed and book the extra as shop income (owner 2026-12-06). Example: client owes $100, Extra $5 → $105 in, debt closed at $100, +$5 profit. When the SHOP pays (Suppliers / Partners pay side), an Extra means the shop pays more than it owes and the extra is booked as a shop expense.
- **FR-012**: Payout screens: the line is offered ONLY where the payout carries a fee or margin (OMT/Whish/Crypto receive, Exchange payout), owner 2026-12-06. Discount lowers and Extra raises the shop's profit on that fee/margin by the same amount, as OMT receive does today. Hold Money pickup, Voucher cancel, Top-up and the session payout get no line.
- **FR-013**: Refunds: Discount MUST be booked as shop profit on the refund; Extra MUST be booked as an expense linked to the refund.
- **FR-014**: Refunding or voiding a transaction that carried a Discount or Extra MUST reverse every row that Discount/Extra created, so the total effect is zero in every currency and every ledger.
- **FR-015**: The Transactions list MUST show the Discount or Extra on each transaction that carried one, and auto rows created by them MUST follow the existing "auto row" rule (hidden by default, shown by a type filter).

### Key Entities

- **Shop setting "Allow discount" / "Allow extra"**: two shop-wide on/off values, default on, admin-only.
- **Payment adjustment**: on one transaction, either a Discount or an Extra, per currency, with the screen's cap; its booking depends on the screen type (sale, settle, payout, refund).

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: With both switches on, 100% of payment forms except Expenses and the no-fee payouts offer the line (checked screen by screen against the list in User Stories 2–4).
- **SC-002**: With a switch off, 0 forms show that side, on desktop and on web.
- **SC-003**: For every screen type, a $2 Discount and a $2 Extra followed by a refund leave drawers, debts, supplier/partner balances and profit exactly where they started (difference 0 in every currency).
- **SC-004**: A cashier needs no more than one extra tap (the − / + switch) compared with today's POS line to apply a discount or extra on any screen.
- **SC-005**: No settle screen shows the word "Forgive" any more.

## Assumptions

- Existing walk-in sale behaviour (POS, Maintenance, session, Loto, Custom Services, OMT/Whish send, recharge, Crypto, App transfer) is unchanged apart from obeying the switches.
- Exchange's existing Discount in the "Customer pays" box stays; the main lines get the same line, booked like the existing Exchange discount.
- A refund's Discount/Extra cap is the shared $5 / 450,000 LBP cap (owner decision 2026-12-06; a larger restocking fee is refused).
- The switches are stored with the shop's other settings, so they reach every PC and the web app the same way feature switches do today.
- Release note and a What's new card with a real screenshot are part of the change (project rule 30).
- The payment form's internal props regrouping (LIRA-412 phase 1, commit 120d7a46) is in place.
