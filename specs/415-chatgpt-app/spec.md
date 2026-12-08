# Feature Specification: LiraTek app in ChatGPT

**Feature Branch**: `415-chatgpt-app`

**Created**: 2026-12-07

**Status**: Draft

**Input**: User description: "LiraTek ChatGPT app (LIRA-415). A read-only LiraTek app that shop owners add from ChatGPT's Plugins directory. Each shop admin connects once with their own LiraTek sign-in and approves a consent screen. ChatGPT then holds access that works for that one shop only. The access is read-only and can be revoked from the shop's Settings and from ChatGPT. The first version answers a small set of read-only questions using the same figures as the web app: sales for today or a chosen day, who owes the shop money, what the shop owes OMT, Whish and suppliers, and low-stock items. No writes of any kind. Every question is logged per shop. English and Arabic. Web-hosted shops only. Must pass OpenAI's app review."

## Why

The owner wants LiraTek listed in ChatGPT's Plugins directory, next to apps like Gmail, GitHub and Stripe (owner request, 2026-12-07). There are two gains:

- **For shops:** an owner can ask "how much did I sell today?" or "who owes me money?" from their phone at night, without opening LiraTek.
- **For LiraTek:** the directory is a new place where shops discover the product.

OpenAI lists only apps that are built to its app standard and pass its review, so this is a real feature, not just a listing.

The steps and diagrams that explain this feature to the owner are in the "LiraTek in ChatGPT" artifact (2026-12-07).

## Relationship to existing features

- **LIRA-411 read-only support key.** That key is for the platform owner to investigate a shop. This feature is different: a shop connects itself to its own ChatGPT account. It reuses that feature's safety ideas:
  - a guard in front of everything that refuses any change;
  - a deny list for sensitive reads;
  - one record per call, visible to the shop.
- **Web app sign-in.** Shops connect with the same username and password, or Google sign-in, that they already use for the web app. No new account is created.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Shop admin connects LiraTek to ChatGPT (Priority: P1)

A shop admin finds LiraTek in ChatGPT's Plugins page and presses +. A LiraTek sign-in page opens. They sign in with their usual LiraTek account. A consent screen says what ChatGPT will be able to do: "It can read sales, debts and balances. It can't sell, pay or change anything." They press Allow and return to ChatGPT, connected to their shop.

**Why this priority**: Nothing else works until a shop can connect safely. This is also the first thing OpenAI's reviewers test.

**Independent Test**: In ChatGPT's developer mode, add the app and sign in as the Test shop's admin. Approve the consent screen. ChatGPT shows LiraTek as connected, and the shop's Settings shows "ChatGPT connected".

**Acceptance Scenarios**:

1. **Given** a web shop admin who is not connected, **When** they add LiraTek in ChatGPT and sign in, **Then** they see a consent screen naming their shop and stating that access is read-only, in their chosen language (English or Arabic).
2. **Given** the consent screen, **When** the admin presses Allow, **Then** ChatGPT is connected to that shop only, and the shop's Settings lists the connection with its date.
3. **Given** the consent screen, **When** the admin presses Cancel, **Then** no access is granted, and ChatGPT shows that the connection was not made.
4. **Given** a staff (non-admin) user, **When** they try to connect, **Then** they are refused with a plain message that only a shop admin can connect LiraTek to ChatGPT.
5. **Given** a user whose shop is suspended, archived, or desktop-only (the shop has no web data of its own), **When** they try to connect, **Then** they are refused with a plain reason. A deleted shop no longer exists, so its address is unknown.
6. **Given** a user who belongs to the platform team (super admin), **When** they try to connect, **Then** they are refused. This app is for shops only.

---

### User Story 2 - Shop owner asks about their sales (Priority: P1)

A connected owner asks ChatGPT "How much did I sell today?" or "What were my sales on 3 December?" ChatGPT answers with the shop's figures:

- total sales and number of sales;
- the split by currency (USD and LBP);
- the main kinds of sale (POS, recharges, services).

The figures match LiraTek's own screens for that day.

**Why this priority**: This is the most common question and the clearest demonstration for review and marketing.

**Independent Test**: On the Test shop, record known sales for one day. Ask for that day's sales in ChatGPT. Every figure matches the Transactions page's Summary view for the same day. No profit figures are given, because Profits is locked per user.

**Acceptance Scenarios**:

1. **Given** a connected shop with sales today, **When** the owner asks for today's sales, **Then** the answer gives total amount, sale count, USD and LBP split, and the top kinds of sale. All of them match the web app for the shop's own calendar day.
2. **Given** a day with no sales, **When** the owner asks about it, **Then** the answer says there were no sales that day. It does not say there was an error.
3. **Given** "today" asked late in the evening, **When** the server's clock is on a different day from the shop's, **Then** "today" means the shop's own day (Beirut time for current shops), never the server's day.
4. **Given** refunded sales on the day, **When** the owner asks for sales, **Then** refunds are shown the way the web app's own totals show them, never counted twice.

---

### User Story 3 - Shop owner asks who owes them money (Priority: P1)

A connected owner asks "Who owes me money?" or "How much does Ali owe?" ChatGPT answers with the clients who have an open debt, biggest first, in each currency. For a named client it gives that client's balance.

**Why this priority**: Debts are a daily worry for these shops and the second most likely question.

**Independent Test**: On the Test shop, compare the answer with the Debts page. The same clients appear, with the same balances per currency, in the same order.

**Acceptance Scenarios**:

1. **Given** clients with open debts, **When** the owner asks who owes them, **Then** they get the clients with a balance, biggest first, with USD and LBP shown separately, plus the total. The list is limited to the top 20, with a count of the rest.
2. **Given** a client name that matches more than one client, **When** the owner asks about that name, **Then** the answer lists the matches (with phone numbers partly hidden) and asks which one.
3. **Given** a client with no debt, **When** the owner asks about them, **Then** the answer says they owe nothing.

---

### User Story 4 - Shop owner asks what they owe OMT, Whish and suppliers (Priority: P2)

A connected owner asks "How much do I owe OMT?" or "What do I owe my suppliers?" ChatGPT answers with the open balance per provider and per supplier, in each currency. It also states whether the shop owes them or they owe the shop. The figures match LiraTek's supplier and OMT/Whish screens.

**Why this priority**: Valuable, but the figures are more complex (settlement by day, commission), so they come after sales and debts.

**Independent Test**: On the Test shop, compare the answer with the Suppliers page and the OMT/Whish settlement screen. Every balance matches, including which side owes.

**Acceptance Scenarios**:

1. **Given** open balances with OMT, Whish and suppliers, **When** the owner asks what they owe, **Then** each one is listed with its balance per currency and direction ("you owe" or "owes you").
2. **Given** a supplier that is archived with a $0 balance, **When** the owner asks, **Then** that supplier is not listed.

---

### User Story 5 - Shop owner asks what is running low (Priority: P3)

A connected owner asks "What's low in stock?" ChatGPT lists items at or below their low-stock level, with the quantity left.

**Why this priority**: Useful but less urgent. Shops already see low stock in the app.

**Independent Test**: On the Test shop, set two items below their low-stock level. Both appear in the answer, and items above their level do not.

**Acceptance Scenarios**:

1. **Given** items at or below their low-stock level, **When** the owner asks, **Then** those items are listed with the quantity left, lowest first, up to 30 items.
2. **Given** no items are low, **When** the owner asks, **Then** the answer says nothing is running low.

---

### User Story 6 - Shop sees and stops ChatGPT access (Priority: P1)

The shop admin opens Settings. They see that ChatGPT is connected, since when, by which admin, and when it was last used. They can disconnect with one click, which stops access at once. Disconnecting from ChatGPT's own settings has the same effect.

**Why this priority**: The shop must stay in control of its data. OpenAI's review also expects a clear way to disconnect.

**Independent Test**: With a connected Test shop, press Disconnect in Settings. The next question in ChatGPT is refused, and ChatGPT asks to sign in again.

**Acceptance Scenarios**:

1. **Given** a connected shop, **When** an admin opens Settings, **Then** they see "ChatGPT connected", with the date, the admin who connected, last used, and a Disconnect button.
2. **Given** a connected shop, **When** an admin presses Disconnect, **Then** ChatGPT's access stops immediately, and the next question is refused.
3. **Given** the admin who connected loses admin rights or is removed, **When** ChatGPT next asks a question, **Then** it is refused, and the connection shows as ended.
4. **Given** a staff user, **When** they open Settings, **Then** they see nothing about the ChatGPT connection.
5. **Given** a connection not used for 90 days, **When** it is next used, **Then** it is refused, and the shop must connect again.

---

### User Story 7 - Shop sees what ChatGPT asked (Priority: P2)

From the ChatGPT row in Settings, the admin can open a list of recent questions ChatGPT asked LiraTek. Each row shows when, which kind of question (sales, debts, balances, stock), and the day or client asked about.

**Why this priority**: Builds trust and helps support, but the app works without it.

**Independent Test**: Ask three questions in ChatGPT, then open the list in Settings. All three appear with the right times and kinds.

**Acceptance Scenarios**:

1. **Given** questions asked through ChatGPT, **When** the admin opens the list, **Then** they see the last 100 calls, newest first.
2. **Given** a refused call (for example after disconnecting), **When** the admin opens the list, **Then** the refusal is shown too.

---

### User Story 8 - LiraTek passes OpenAI's review (Priority: P1)

The platform owner submits the app to OpenAI with everything the submission form asks for. OpenAI's reviewers can sign in to the Test shop, ask the sample questions, and get the expected answers.

**Why this priority**: Without approval the app is never listed, which is the whole point.

**Independent Test**: A person who has never used LiraTek follows the reviewer notes and the test login, and gets every expected answer, using only the submission material.

**Acceptance Scenarios**:

1. **Given** the submission material, **When** a reviewer signs in with the test login, **Then** they land in the Test shop with realistic data. They never land in a real shop.
2. **Given** the privacy policy, **When** a reviewer reads it, **Then** it says what ChatGPT can read, that data passes to OpenAI only when the shop asks a question, and how to disconnect.
3. **Given** each sample question in the submission, **When** the reviewer asks it, **Then** the answer matches the expected answer written in the submission.

### Edge Cases

- **Any attempt to change data through the app is refused.** This holds even if a future tool, a crafted request or a prompt asks for it. No shop data changes.
- **No other shop's data.** A connection for shop A can never read shop B's data, whatever the request says.
- **Sensitive data stays out**, even if asked directly: users' passwords, sign-in sessions, licence keys, backups, exports, payment-provider secrets and Settings secrets.
- **Lost access.** The shop admin's password is changed, or the shop is suspended. The connection keeps the rules of the current account state: a suspended shop is refused at once.
- **Two connections.** Two admins of the same shop each connect from their own ChatGPT accounts. Both appear in Settings, and each can be disconnected separately.
- **Very large shops.** Lists are capped (debts 20, stock 30, call history 100) with "and N more", so an answer never floods the chat.
- **Odd day requests.** "Yesterday", "last Monday", "3/12": the answer always states the exact day it used. A day in the future gets "no data yet", never an error.
- **Partly hidden phone numbers.** Client phone numbers show only their last 3 digits in answers.
- **Rate limit.** If ChatGPT calls far more often than a person could ask (more than 60 calls a minute for one shop), extra calls are refused for a minute and logged.
- **LiraTek is down or busy.** ChatGPT gets a plain "LiraTek is not available right now" answer, never a raw error.
- **Wrong language.** An Arabic shop gets Arabic labels in figures and in the consent screen. Amounts always use the same number format as the web app.

## Requirements *(mandatory)*

### Functional Requirements

**Connecting**

- **FR-001**: The app MUST appear to ChatGPT as one LiraTek app with a short list of read-only questions it can answer: sales for a day, client debts, balances owed to providers and suppliers, and low stock.
- **FR-002**: Connecting MUST use the shop's existing LiraTek sign-in: username and password, or Google, plus any two-step check the account already uses. No new account is created.
- **FR-003**: Only an active shop admin of a web-hosted, active shop MUST be able to connect. Staff, super admins, and suspended, deleted or desktop-only shops MUST be refused with a plain reason.
- **FR-004**: Before access is granted, a consent screen MUST name the shop and state in plain words that access is read-only. It MUST be shown in the user's language (English or Arabic).
- **FR-005**: An approved connection MUST work for exactly one shop. It can never be widened to change data or reach another shop.

**Answering**

- **FR-006**: Every answer MUST come from the same business calculations the web app uses for the same figure, so ChatGPT and LiraTek never disagree.
- **FR-007**: "Today" and any named day MUST be the shop's own calendar day, never the server's. Every answer MUST state the exact day it covers.
- **FR-008**: Amounts MUST be given per currency (USD and LBP shown separately, never silently converted). Each amount says which side owes where that applies.
- **FR-009**: Lists MUST be capped (debts 20, stock 30) with a count of the rest.
- **FR-010**: Client phone numbers MUST show only their last 3 digits.
- **FR-011**: Answers MUST NOT include passwords, sign-in sessions, licence keys, backups, exports, secret settings or profit figures, even when asked directly. They MUST NOT include any trial, subscription or upgrade wording, which OpenAI's rules forbid.

**Read-only guarantee**

- **FR-012**: Any request through a ChatGPT connection that would create, change or delete data MUST be refused before it reaches any shop data. The refusal MUST be recorded. This holds for every request, not only the listed questions.
- **FR-013**: A refused or failed call MUST return a plain message to ChatGPT, never internal error details.

**Control and record**

- **FR-014**: Shop admins MUST see every ChatGPT connection in Settings: date, connecting admin, last used. Each one MUST have a Disconnect action that stops access at once. Staff MUST NOT see it.
- **FR-015**: A connection MUST stop working when:
  - the shop disconnects it, in LiraTek or in ChatGPT;
  - the connecting admin loses admin rights or is removed;
  - the shop is suspended or deleted;
  - it has not been used for 90 days.
- **FR-016**: Every call (answered or refused) MUST be recorded per shop with time, kind of question, the day or client asked about, and the outcome. Records MUST be kept for 90 days.
- **FR-017**: Shop admins MUST be able to see the last 100 recorded calls from Settings.
- **FR-018**: One shop MUST NOT be able to make more than 60 calls a minute. Extra calls are refused for a minute and recorded.

**Listing and review**

- **FR-019**: LiraTek's privacy policy (English and Arabic) MUST gain a section about ChatGPT:
  - what ChatGPT can read;
  - that data, including client names and amounts, is sent to OpenAI only when the shop asks a question;
  - that nothing can be changed;
  - how to disconnect.
- **FR-020**: There MUST be a reviewer login that opens only the Test shop, as an admin, with realistic sample data. It MUST sign in with a password only: no email or SMS codes, no magic link and no two-step check, as OpenAI requires. It MUST be possible to switch it off after review.
- **FR-021**: The submission material MUST include:
  - the app name, logo and short description;
  - the list of questions;
  - exactly 5 sample questions that should work and 3 that should not, each with the tools it triggers and the expected behaviour, taken from the Test shop;
  - a demo video of a real ChatGPT session;
  - website, support, privacy policy and terms-of-service links;
  - the domain check file OpenAI asks for;
  - English and Arabic as supported languages.

**Product rules**

- **FR-022**: The release note and a What's new card with a real screenshot MUST ship with the Settings changes. A shop-facing help line MUST explain how to connect.
- **FR-023**: The desktop app MUST show nothing new, because it has no web data to connect.

### Key Entities

- **ChatGPT connection**: one approved link between one ChatGPT account and one shop. Holds:
  - the shop;
  - the admin who approved it;
  - when it was created and last used;
  - its state (active, disconnected by shop, ended by account change, expired) and why it ended.
  One shop can have several.
- **ChatGPT call record**: one question asked through a connection. Holds:
  - the connection and the shop;
  - the time;
  - the kind of question;
  - the day or client asked about;
  - the outcome (answered, refused, failed) with a reason.
  Kept 90 days.
- **Consent**: the record that a named admin approved read-only access for their shop, on a given date, in a given language. Part of the connection.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A shop admin connects LiraTek to ChatGPT in under 2 minutes, from pressing + to the first answer.
- **SC-002**: For each of the 4 kinds of question, the answer matches the web app's own figure (Transactions Summary, Debts, Suppliers, Inventory) on the Test shop in 100% of the sample questions. That covers every currency, and refund days included.
- **SC-003**: The no-change guard is proven: a test that tries every change request through a ChatGPT connection changes nothing in the shop, 0 of all attempts succeeding, and every attempt is recorded.
- **SC-004**: A connection for one shop reads another shop's data in 0 of all cross-shop attempts.
- **SC-005**: Disconnecting stops access within 1 second. The very next question is refused.
- **SC-006**: Typical questions are answered within 3 seconds of ChatGPT asking.
- **SC-007**: OpenAI approves the app, at the first submission or after one round of changes.
- **SC-008**: Within 3 months of listing, at least 5 shops have connected. The platform admin can see that number.

## Assumptions

- Planning (2026-12-07) read OpenAI's current plugin guidelines and changed FR-011, FR-019, FR-020 and FR-021 to match (research.md R1). OpenAI's current app standard is used:
  - an MCP server reachable over HTTPS;
  - the OAuth sign-in that ChatGPT apps expect;
  - submission as a "plugin" in the OpenAI developer dashboard.
  The full review checklist has not been read yet (2026-12-07). Planning MUST read OpenAI's current guidelines first and adjust this spec if they differ.
- The app lives on the existing web backend (one Fly machine). No new server is needed.
- The questions answer from data already on the server. Desktop-only shops can connect only after they move to the web app (LIRA-410).
- Free for every web shop (owner decision 2026-12-07).
- ChatGPT, not LiraTek, writes the wording of answers. LiraTek supplies exact figures and labels. FR-006 to FR-011 are about those figures.
- English and Arabic only, matching the app.
- The platform owner holds or creates the OpenAI developer account and presses Submit. Claude never signs in to it or accepts its terms.
- Writing data from ChatGPT (sales, payments, settlements) is a later ticket with its own spec. It needs confirmations and duplicate protection (rule 20 and LIRA-401), and a fresh review.

## Owner decisions (2026-12-07)

- **Who can connect:** shop admins only. Staff cannot connect.
- **Version 1 questions:** all four: sales for a day, client debts, what the shop owes OMT, Whish and suppliers, and low stock.
- **Price:** free for every web shop.
- **Sales total** (2026-12-08): "How much did I sell?" counts every kind of transaction the Transactions Summary counts, as built. It is not narrowed to sales only.
- **Growth after version 1** (2026-12-08): submit the 4 questions first. A follow-up ticket then adds about 15–25 specific read tools, each built on the same code as one app page, so ChatGPT can answer almost any question with correct figures. There will be no open "run any query" tool: totals could come out wrong, secrets would need hiding by hand, and OpenAI's review would likely refuse it.
- **Suspended shop** (2026-12-08): a suspension ends every ChatGPT connection for good. After reactivation, the shop admin connects again.
