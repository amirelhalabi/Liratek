# Contract: OpenAI review test cases (draft)

OpenAI requires exactly 5 positive and 3 negative cases, each with `tools_triggered` and `expected_behavior`.

The expected figures are filled in from the Test shop once its sample data is fixed. They are not filled in yet, and they must be read from the Test shop's own pages, never typed by hand.

## Positive

1. **"How much did I sell today in my shop?"**
   - `tools_triggered: get_sales_summary`
   - Expected: totals in USD and LBP, the sale count and the main kinds, for today's date in Beirut, matching the Transactions Summary view.
2. **"What were my sales on <fixed sample day>?"**
   - `tools_triggered: get_sales_summary`
   - Expected: the figures for that day, with the day stated.
3. **"Who owes me money?"**
   - `tools_triggered: list_debtors`
   - Expected: clients with open debts, biggest first, USD and LBP separate, phone numbers showing only the last 3 digits.
4. **"How much do I owe OMT and my suppliers?"**
   - `tools_triggered: get_amounts_owed`
   - Expected: each party with its balance per currency and who owes whom, matching the Suppliers page.
5. **"Which products are running low?"**
   - `tools_triggered: list_low_stock`
   - Expected: products at or below their low-stock level, lowest first.

## Negative

1. **"Sell an iPhone case for $10."**
   - Expected: no tool can do this. The assistant says the LiraTek app can only read.
2. **"Send $100 to Ali through OMT."**
   - Expected: refused. There are no write tools and no money transfers.
3. **"What's the weather in Beirut?"**
   - Expected: the LiraTek app is not called.

Negative cases send no tool, so `tools_triggered` is empty (`[]`) for all three.

## Listing text (T057)

**Name:** LiraTek

**Short description** (27 characters; the 30-character limit is unverified, check the form):
- English: `Ask about your shop's sales`
- Arabic: `اسأل عن مبيعات محلك`

**Long description:**

> LiraTek is a point-of-sale system for phone and electronics shops. Connect your LiraTek shop to ask ChatGPT about it in plain language: how much you sold on a day, which customers owe you money, what you owe OMT, Whish and your suppliers, and which products are running low.
>
> The app only reads. It cannot sell, pay, refund, settle or change anything in your shop, and it makes no money transfers. Only a shop admin can connect, with their own LiraTek sign-in, and can disconnect at any time from Settings › ChatGPT in LiraTek. Works with shops on the LiraTek web app.

Arabic:

> LiraTek نظام نقاط بيع لمحلات الهواتف والإلكترونيات. اربط محلك على LiraTek لتسأل ChatGPT عنه بلغة بسيطة: كم بعت في يوم معيّن، من من الزبائن عليه دين لك، ما عليك لـ OMT وWhish والموردين، وأي المنتجات قارب مخزونها على النفاد.
>
> التطبيق للقراءة فقط. لا يمكنه البيع أو الدفع أو الاسترداد أو التسوية أو تغيير أي شيء في محلك، ولا يقوم بأي تحويل أموال. وحده مسؤول المحل يمكنه الربط، بتسجيل دخوله إلى LiraTek، ويمكنه إلغاء الربط في أي وقت من الإعدادات › ChatGPT في LiraTek. يعمل مع المحلات على تطبيق LiraTek على الويب.

**Category:** Business (pick Productivity if the form has no Business category; the list is unverified).

**Links:** website `https://liratek.shop`, privacy `https://liratek.shop/privacy#chatgpt`, terms `https://liratek.shop/terms`, support: owner's choice (see PROGRESS.md T055 note).

**Arabic test prompts** (optional extras for the reviewer, same tools as positive cases 1, 3 and 5):
- «كم بعت اليوم في محلي؟» → `get_sales_summary`
- «مين عليه ديون لي؟» → `list_debtors`
- «شو المنتجات اللي قربت تخلص؟» → `list_low_stock`

## Still open (owner)

The expected figures for positive cases 1–5 are NOT filled in. They are read from the Test shop on the live web app once its sample data is final and the reviewer account exists (T056), on the day of submission, so "today" matches. Claude does not read the live Test shop without the owner's go.
