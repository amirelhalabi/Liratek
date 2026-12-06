# Feature Specification: Read-only support key and local support MCP

**Feature Branch**: `411-support-read-only-key`

**Created**: 2026-12-06

**Status**: Draft

**Input**: User description: "Read-only support access key per shop, plus a local MCP server that uses it. The platform owner (super_admin) creates, renews and revokes a read-only support key for one shop from the superadmin panel. Key is valid 30 days, renewable with one click. The key only allows reading; every write is refused by the server. Every call made with the key is logged, and the superadmin panel shows the key's status, expiry and recent calls. The shop admin sees a line in Settings ("Support access on until <date>") and can switch it off at any time. A small local MCP server on the owner's Mac holds keys per shop and offers read tools for investigations. Writes are never possible through the MCP."

## Why

Investigating a shop's numbers (for example the CornerTech OMT settlement gaps, Nov–Dec 2026) meant the platform owner had to sign in to the shop in a browser every time, and the session kept expiring mid-investigation. Impersonation exists, but it gives full admin rights (read and write) for 2 hours, which is far more than an investigation needs and is risky on a live shop. The owner wants a narrow, revocable, read-only way in that a local assistant can use, with the shop able to see and stop it.

## Owner decisions (2026-12-06)

- After the shop switches support access off, the owner may turn it on again from the panel; the shop sees it and it is logged.
- Keys are created, renewed and revoked by the platform owner in the superadmin panel.
- The shop admin sees that support access is on, until which date, and can switch it off.
- A key lasts 30 days and is renewed with one click.
- Writes stay manual in the app, with the owner watching. Nothing in this feature can change shop data.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Owner turns on read-only support access for a shop (Priority: P1)

The platform owner opens the superadmin panel, picks a shop, and turns on support access. The panel shows the new key once, to copy into the local support tool, and from then on shows only its status (on/off), its expiry date and when it was last used.

**Why this priority**: Without a key nothing else works; this is the core of the feature.

**Independent Test**: In the superadmin panel, create a key for the test shop, then use it to read the shop's transactions for one day. The read succeeds; the key is shown only once.

**Acceptance Scenarios**:

1. **Given** a shop with no support key, **When** the owner turns on support access, **Then** a key is created that expires 30 days later, the full key is shown once with a copy button, and the shop's row shows "Support access on until <date>".
2. **Given** a shop with an active key, **When** the owner reopens the panel, **Then** the full key is never shown again; only status, expiry, created date and last used are shown.
3. **Given** a shop that is suspended or deleted, **When** the owner tries to turn on support access, **Then** it is refused with a clear reason.

---

### User Story 2 - The key can only read (Priority: P1)

Anything presented with the key can read the shop's data but can never change it, whatever the request.

**Why this priority**: This is the safety promise the whole feature rests on. A key that could write would be worse than today's impersonation.

**Independent Test**: With a valid key, read a list (succeeds), then attempt each kind of change (create, edit, delete, refund, settle) on the same shop. Every change is refused and nothing in the shop changes.

**Acceptance Scenarios**:

1. **Given** a valid key, **When** it is used to read the shop's transactions, settlements, suppliers or clients, **Then** the data is returned as an admin of that shop would see it.
2. **Given** a valid key, **When** it is used for any request that would change data, **Then** the request is refused, no data changes, and the refusal is logged.
3. **Given** a valid key for shop A, **When** it is used against shop B, **Then** it is refused.
4. **Given** a valid key, **When** it is used to read sensitive material (other users' sessions or passwords, backup or export downloads, secret settings, licence keys), **Then** it is refused.

---

### User Story 3 - The shop sees support access and can switch it off (Priority: P1)

The shop admin opens Settings and sees whether support access is on and until when. They can switch it off with one click, which stops the key at once.

**Why this priority**: The owner chose transparency to the shop as part of the deal; the shop must stay in control of its own data.

**Independent Test**: With an active key, the shop admin sees "Support access on until <date>" in Settings, switches it off, and the next read with the key is refused.

**Acceptance Scenarios**:

1. **Given** an active key, **When** the shop admin opens Settings, **Then** they see "Support access on until <date>" with a "Switch off" button and when it was last used.
2. **Given** an active key, **When** the shop admin switches it off, **Then** the key stops working immediately, the superadmin panel shows it as switched off by the shop, and the event is logged in both places.
3. **Given** no active key, **When** the shop admin opens Settings, **Then** they see "Support access off".
4. **Given** a staff (non-admin) user, **When** they open Settings, **Then** they see nothing about support access and cannot change it.

---

### User Story 4 - Owner renews or revokes a key (Priority: P2)

The owner can renew a key for another 30 days with one click, or revoke it at any time. A key that is not renewed stops working on its expiry date.

**Why this priority**: Needed for ongoing use, but a first version could live with creating a new key each month.

**Independent Test**: Renew a key and see the new expiry; revoke it and see the next read refused; let a test key pass its expiry and see it refused.

**Acceptance Scenarios**:

1. **Given** an active key, **When** the owner renews it, **Then** its expiry moves to 30 days from now and the same key keeps working.
2. **Given** an active key, **When** the owner revokes it, **Then** it stops working immediately.
3. **Given** a key past its expiry date, **When** it is used, **Then** it is refused with "expired", and the panel and Settings show support access as off.
4. **Given** a shop with an active key, **When** the owner turns on support access again, **Then** the old key is revoked and replaced, so a shop never has more than one active key.

---

### User Story 5 - Every use is recorded and visible (Priority: P2)

Every request made with the key is recorded. The owner sees the recent calls for each shop in the superadmin panel; the shop admin sees when support access was last used, and the shop's own activity log records each support session.

**Why this priority**: Accountability for reads on a shop's money data; also lets the shop trust the feature.

**Independent Test**: Make three reads with a key; the panel lists the three calls with time and what was read, and the shop's activity log shows support access was used.

**Acceptance Scenarios**:

1. **Given** a key, **When** it is used, **Then** the call is recorded with time, what was read, and whether it was allowed or refused.
2. **Given** recorded calls, **When** the owner opens the shop's support access in the panel, **Then** they see the most recent calls, newest first.
3. **Given** a day with key use, **When** the shop admin opens the activity log, **Then** they see one entry per day of support use (not one per call) saying support access read data, plus entries for key created, renewed, revoked and switched off.

---

### User Story 6 - Local support tool for investigations (Priority: P2)

On the owner's own computer, a local support tool holds the keys for the shops the owner supports and offers ready-made read questions to the assistant: open OMT/supplier items per day, OMT settlements with the SMS figure vs what LiraTek expected and the gap, transactions for a day and provider, one client's transactions, and one transaction's full details.

**Why this priority**: This is what removes the "please sign in again" step from investigations. It depends on Stories 1–2.

**Independent Test**: With a key for the test shop loaded, ask the tool for the OMT settlements of last week; it returns each settlement with SMS amount, expected amount and gap per currency, with no sign-in.

**Acceptance Scenarios**:

1. **Given** a key for a shop in the local tool, **When** the assistant asks for that shop's OMT settlements in a date range, **Then** it gets each settlement with paid amount, SMS amount, expected amount, gap, credit used and extra, per currency.
2. **Given** a key, **When** the assistant asks for open OMT items, **Then** it gets the open amount per day and currency, with the items behind each day.
3. **Given** a key, **When** the assistant asks for transactions for a day (optionally one provider), a client's transactions, or one transaction by number, **Then** it gets them.
4. **Given** the local tool, **When** anything asks it to change data, **Then** it has no way to do so: it offers read questions only.
5. **Given** an expired, revoked or switched-off key, **When** the tool uses it, **Then** it reports plainly that support access for that shop is off and must be renewed in the superadmin panel.

---

### Edge Cases

- A shop is suspended or deleted while a key is active: the key stops working; if the shop is reactivated, the key stays off until the owner renews it.
- The shop admin switches support access off, then the owner wants it again: the owner may turn it on again from the panel (owner decision 2026-12-06). A new key is made; the shop sees "Support access on until <date>" again in Settings, and the activity log records it.
- The key leaks: it can only read one shop, for at most 30 days, and the owner or the shop can stop it at once. The full key is never stored in readable form on the server and is never shown again after creation.
- A shop that only uses the desktop app (no web account) has no web data to read; support access is not offered for it.
- Heavy use by the local tool must not slow the shop: the key has its own usage limit, separate from the shop's users.
- A request made with an expired key and a valid user login at the same time: the user login decides, the key is ignored.
- A read endpoint that, as a side effect, creates rows (a known case: an old loto read that creates missing rows) must not run for a support key; such endpoints are refused for the key until they no longer write.

## Requirements *(mandatory)*

### Functional Requirements

**Keys**

- **FR-001**: The platform owner MUST be able to turn on support access for one shop from the superadmin panel, which creates a read-only key for that shop only.
- **FR-002**: A key MUST expire 30 days after it is created or last renewed.
- **FR-003**: The full key MUST be shown once at creation, with a copy action, and never again; the server MUST keep only a form from which the key cannot be recovered.
- **FR-004**: A shop MUST have at most one active key; turning on access again MUST replace the old key.
- **FR-005**: The owner MUST be able to renew (expiry becomes 30 days from now, same key) and revoke (stops at once) a key.
- **FR-006**: Support access MUST NOT be offered for a shop that is suspended, deleted, or has no web account; an active key MUST stop working when its shop is suspended or deleted.

**Read-only enforcement**

- **FR-007**: A request with a valid key MUST be able to read the same data an admin of that shop can read, except the sensitive reads in FR-009.
- **FR-008**: The server MUST refuse every request with a key that would change data, whatever the screen or tool sending it. The refusal MUST happen on the server, before any shop logic runs.
- **FR-009**: The server MUST refuse key requests for: users' passwords, sign-in codes and sessions; backup, restore and export downloads; secret settings (as already hidden from non-admins); licence and payment keys; anything in the superadmin panel; and any read that writes as a side effect.
- **FR-010**: A key MUST only work for the shop it was made for.
- **FR-011**: Key usage MUST have its own usage limit, separate from the shop's own users, so the shop's staff are never slowed or blocked by support reads.

**Shop visibility and control**

- **FR-012**: Shop admins MUST see in Settings whether support access is on, its expiry date and when it was last used.
- **FR-013**: Shop admins MUST be able to switch support access off in one click; this MUST stop the key immediately and show as "switched off by the shop" in the superadmin panel.
- **FR-014**: Staff users MUST NOT see or change support access.

**Records**

- **FR-015**: Every key request MUST be recorded with time, shop, what was read, and allowed/refused.
- **FR-016**: The superadmin panel MUST show, per shop, the key status (on / off / expired / switched off by shop), expiry, created, last used, and the most recent calls.
- **FR-017**: The shop's activity log MUST show key created, renewed, revoked, switched off by the shop, and one "support access read data" entry per day of use.

**Local support tool**

- **FR-018**: A local support tool MUST let the owner store keys for several shops on the owner's own computer, outside the project's files.
- **FR-019**: The tool MUST offer only read questions: open OMT/supplier items per day; OMT settlements with paid, SMS, expected, gap, credit used and extra per currency; transactions for a day (optionally one provider); a client's transactions; one transaction's details.
- **FR-020**: The tool MUST report expired, revoked or switched-off access in plain words, naming the shop and what to do.
- **FR-021**: The tool is for the platform owner only and MUST NOT ship in the shop apps.

### Key Entities

- **Support key**: one per shop at most when active. Shop, status (active, revoked, expired, switched off by shop), created at/by, expires at, last used at, the non-recoverable form of the secret, revoked at/by.
- **Support call record**: key, shop, time, what was read, allowed or refused, reason when refused.
- **Local key store**: on the owner's computer only; shop name, shop address, key.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The owner can go from "I need to look at shop X" to the first answer in under 1 minute, with no sign-in, for any shop with active support access.
- **SC-002**: 100% of change attempts made with a key are refused, across every change route of the shop's web app (proven by a test that walks every change route).
- **SC-003**: After a shop admin switches support access off, the next request with the key is refused (0 successful reads after switch-off).
- **SC-004**: 100% of key requests appear in the call records; the shop sees at most one activity entry per day of support use.
- **SC-005**: Support reads never cause a shop user to hit a usage limit.

## Assumptions

- Only web shops are covered; desktop-only shops have no server data to read.
- The existing offline device key (one key per paired PC, checked on the server, revocable) is the model for how the key is checked; support keys are a separate kind and cannot be used as device keys or the other way round.
- "Read like an admin" uses the shop's first active admin as the acting identity for permission checks, the way impersonation does today, but marked as support in records.
- Call records are kept 90 days.
- The local support tool runs on the owner's Mac and is started by the owner's assistant; it is not a shop-facing product and needs no release note card, but the Settings line and panel controls do (rule 30).
- Settings is admin-only today, so the support access line sits in the "People" group next to Signed-in devices.
