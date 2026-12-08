<!--
  LiraTek release notes — UNRELEASED (CLAUDE.md rule 30)

  Add ONE line per user-visible change, in the same change that makes it.
  - Group under "## <emoji> Area" headings (POS, Transactions, Profits, Suppliers / OMT, MTC / Alfa, …).
  - Write for shop owners and cashiers: what they now see or can do, and where. No ticket ids,
    no code terms. Say "web app" / "desktop app" when only one is affected.
  - Only what was really built; a fix for new entries says "from now on".
  - Tests, docs, CI and refactors with no behaviour change get no line.

  Highlights (owner decisions 2026-10-03; since 2026-10-18 REQUIRED for every new or visibly
  changed UI — page, panel, window, button or field — with a screenshot, CLAUDE.md rule 30):
  put ONE "## ✨ Highlights" section at the very TOP of the file, above the grouped headings,
  one item per UI change, each written as:

    ### <Title>
    <One short paragraph.>
    ![<alt text>](whats-new/<version>/<file>.png)

  The image line is optional, but when present the file must already exist at
  frontend/public/whats-new/<version>/<file>.png — `node scripts/build-release-notes.cjs --check`
  FAILS the build if it's missing, or if the path isn't a plain relative whats-new/... path (no
  http(s)/data: URL, no ".." escape). Everything after the Highlights section is the normal
  grouped bullet list, unaffected by it. Highlight images must be .png (only PNG is supported) and
  ALWAYS LANDSCAPE (height smaller than width) — the card shows the whole image at card width, and
  the same --check FAILS, naming the file, on a portrait or square image. The in-app "What's new" renders Highlights as cards up
  top (with a "See all changes" toggle for the grouped list below); the WhatsApp copy
  (`yarn release-notes:whatsapp ...`) drops the images and turns each item into
  "• *Title*: sentence". A release with no Highlights section needs none of this — it renders
  exactly as before.

  `yarn release` moves everything below this comment into docs/release-notes/vX.Y.Z.md. That file
  becomes the GitHub release body (shown by the desktop updater) and the in-app "What's new".
  WhatsApp copy: `yarn release-notes:whatsapp unreleased` (or a version).
-->

## ✨ Highlights

### Turn discounts and extras on or off

Settings → Shop Config has two new switches, **Allow discount** and **Allow extra**, both on by default. Turn **Allow discount** off and the payment forms (for example POS checkout and Vouchers) no longer offer a Discount or the Waive button; turn **Allow extra** off and they no longer offer an Extra. The shop also refuses a payment that still carries a side you turned off.
![Settings, Shop Config: the Features list with the new Allow discount and Allow extra switches, both on, under Allow out-of-stock sales](whats-new/1.36.0/discount-extra-switches.png)

### Extra on voucher sales

On the Vouchers page you can now switch the payment box's line to **+ Extra** and add up to $5 or 450,000 LBP. The customer pays the voucher's value plus the extra, the voucher keeps its full value, and the extra counts as shop profit.
![Vouchers page: a $50 voucher with a $2 Extra; After Extra $52.00, paid $52 in cash](whats-new/1.36.0/voucher-extra.png)

### Hand back less (or more) on a refund

When you refund from the POS sale details or from the Transactions page, the refund window now has a **Discount / Extra** line (up to $5 or 450,000 LBP). A Discount hands back less and the shop keeps the difference as profit; an Extra hands back more and is recorded as an expense.
![Refund window: a cash sale refunded with a $2 Discount; the hand back in cash is $2 less than the sale](whats-new/1.36.0/refund-discount.png)

### One Discount line on settle screens

Settle Debt on the Debts page, Settle Account on the Suppliers page (Loto included) and the Partners settle-by-day sheet now share one **Discount** line inside the payment box, in place of Forgive. It has one field for each currency owed, and the **Waive** button in the Remaining row moves a small leftover (up to $5 or 450,000 LBP) into the Discount. The same line can switch to **+ Extra** when the payer pays a little more than owed: the balance closes at what was owed, and the extra counts as profit when you are paid, or as an expense when you pay.
![Process Repayment window: $100 owed, $98 typed, the Discount line in the payment box and the Waive button on the "Client will owe $2.00" row](whats-new/1.36.0/settle-discount.png)

### Discount or extra on payouts

When you pay a customer out, on an OMT or Whish receive or an Exchange payout, the payment box has a **− Discount | + Extra** line (up to $5 or 450,000 LBP). A Discount hands out more, booked as "Discount given"; an Extra hands out less and the shop keeps the difference.
![OMT receive of $100: the Cashout box with a $2 Discount, paid out $102.00 in cash](whats-new/1.36.0/payout-discount-extra.png)

### Support access

On the web app, **Settings → Support Access** shows whether LiraTek support can look at your shop's data to help you, and until which date. Support can only look, never change anything. Click **Switch off** to end it at once; LiraTek has to turn it on again before support can look another time.
![Settings, Support Access: "Support access on until Jan 5, 2027 · last used just now" with a red Switch off button](whats-new/1.36.0/support-access.png)

### Rate LiraTek

The bottom of the sidebar now has **★ Rate LiraTek** next to the version number: click it to leave LiraTek a Google review. Admins also see a small **Enjoying LiraTek?** card in the bottom corner once, a few seconds after a POS sale or a saved Checkpoint. **Leave a review** opens the review page, **Later** asks again in a week, and **Don't ask again** hides it for good.
![Point of Sale after a sale: the "Enjoying LiraTek?" card in the bottom corner with Don't ask again, Later and Leave a review, and "Rate LiraTek" next to the version at the bottom of the sidebar](whats-new/1.36.0/review-prompt.png)

### LiraTek in ChatGPT

On the web app, a shop admin can now connect the shop to ChatGPT and ask about it in a chat: a day's sales, who owes the shop money, what the shop owes OMT, Whish and suppliers, and which products are running low. ChatGPT can only read, never sell, pay or change anything. **Settings → ChatGPT** shows who connected and when it was last used, lists the recent questions ChatGPT asked in a table you can filter by result and kind of question, with repeated questions folded into one row you can open and 20 rows a page, and has a **Disconnect** button that ends it at once (once LiraTek is listed in ChatGPT).
![Settings, ChatGPT: one connection "Connected by admin · Last used just now" with a red Disconnect button, and a Recent questions table with a "Sales ×5" row and a Debts row, both Answered](whats-new/1.36.0/chatgpt-connection.png)

## ⚙️ Settings

- Shop Config has two new switches, "Allow discount" and "Allow extra", both on by default. Turning one off removes that side (and the Waive button, for discounts) from every payment form, and the shop refuses a payment that still carries it.
- Web app: Settings → Support Access shows whether LiraTek support can read your shop's data and until when, and admins can switch it off at any time.
- Web app: new Settings → ChatGPT tab for admins. Connect LiraTek to ChatGPT to ask about sales, debts, amounts owed and low stock (read only), see the recent questions, and disconnect at any time (once LiraTek is listed in ChatGPT).

## 💳 Debts

- On the Debts page, "Settle Debt" now has its Discount inside the payment box, with one field for each currency the client owes, so a USD + LBP debt gets one Discount box per currency. A new Waive button in the Remaining row moves the small amount still owed (up to $5 or 450,000 LBP) into the Discount.
- "Settle Debt" can now take an Extra instead of a Discount (up to $5 or 450,000 LBP per currency). The client pays what they owe plus the extra, the debt is closed at what was owed, and the extra counts as shop profit.

## 🤝 Partners

- On the Partners page, settling a partner now has its Discount inside the payment box, one field per currency, for both "Settle" by day and "Settle by amount". A Waive button in the Remaining row moves a small amount still owed (up to $5 or 450,000 LBP) into the Discount. A settle with "Cash moved" unticked keeps its own Discount field under the amount.
- When settling a partner by day you can now add an Extra instead of a Discount (up to $5 or 450,000 LBP per currency). The picked days close at what was owed: when the partner pays, the extra counts as shop profit; when you pay the partner, it is recorded as a shop expense. "Settle by amount" offers the Discount only.

## 🏭 Suppliers

- On the Suppliers page, the Discount on "Settle Account" (including Loto's Settle Account), the batch "Settle" and "Pay / Receive" is now inside the payment box, one field per currency. A Waive button in the Remaining row moves a small amount still owed (up to $5 or 450,000 LBP) into the Discount.
- "Settle Account" can now take an Extra instead of a Discount (up to $5 or 450,000 LBP per currency, not when settling from OMT's SMS amount). The picked days close at what was owed: when you pay the supplier, the extra is recorded as a shop expense; when the supplier pays you, it counts as shop profit. The batch "Settle" and "Pay / Receive" offer the Discount only.

## 🎁 Vouchers

- When selling a voucher you can now add an Extra (up to $5 or 450,000 LBP): the customer pays the voucher's value plus the extra, the voucher keeps its value, and the extra counts as shop profit.

## 💸 OMT / Whish

- When you pay out an OMT or Whish receive in cash, the "− Less | + Extra" line is now "− Discount | + Extra" (up to $5 or 450,000 LBP). A Discount hands the customer more and is recorded as "Discount given"; an Extra hands out less and counts as shop profit. Rounding the notes by hand without the line works as before. Each side follows the shop's discount and extra switches.
- On a Whish App, OMT App or Binance cash-out, the Discount in the "Customer pays" box now follows the shop's "Allow discount" switch: when the switch is off, the box offers no Discount.

## 💱 Exchange

- The Discount in the exchange payment window's "Customer pays" box now follows the shop's "Allow discount" switch: when the switch is off, the box offers no Discount.
- The exchange payment window's "− Less | + Extra" line on what you hand the customer is now "− Discount | + Extra" (USD and LBP payouts, up to $5 or 450,000 LBP). A Discount hands out more and is recorded as "Discount given"; an Extra hands out less and counts as shop profit. Rounding the notes by hand without the line works as before. Each side follows the shop's discount and extra switches.

## 🧾 Transactions

- Each transaction that carried a Discount or an Extra now shows it as a small tag in its Summary (for example "Discount $2" or "Extra 50,000 LBP"). The tag shows on the original transaction only, never on its refund. The automatic "Discount given", "Extra paid" and "Refund extra" expense rows stay hidden by default, as before.
- When you refund from the POS sale details or from the Transactions page, the refund window now has a Discount / Extra line (up to $5 or 450,000 LBP). A Discount hands back less and the shop keeps the difference as profit; an Extra hands back more and is recorded as an expense. A refund with a Discount shows it on its line, for example "handed back $18.00 · discount $2.00".
- Web app: the Audit Log on Audit & Transactions lists support access in plain words — when it was turned on, extended, ended or switched off, and each day LiraTek support looked at your data. You can also pick these in the Action filter.

## 🧮 Checkpoint

- The Checkpoint window no longer crashes for shops with a Loto drawer.

## 🧩 General

- The sidebar's bottom row has a new "Rate LiraTek" link that opens LiraTek's Google review page. Admins see an "Enjoying LiraTek?" card once, after a POS sale or a saved Checkpoint, with Leave a review, Later (asks again in a week) and Don't ask again.
