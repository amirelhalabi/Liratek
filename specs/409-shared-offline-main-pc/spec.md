# Feature Specification: Shared offline work on a Main PC — the shop's PCs see each other while the internet is down

**Feature Branch**: `409-shared-offline-main-pc` (work happens on `main`; the directory name is the ticket)

**Created**: 2026-12-04

**Status**: Draft

**Ticket**: LIRA-409 — extends LIRA-306 (`specs/306-offline-desktop-fallback/`)

**Input**: User description: "Shared offline DB on a fixed Main PC for the shop network. Extends LIRA-306. Owner
decisions 2026-12-04: (1) an admin marks one paired PC as 'Main PC' in Settings › This PC; during an internet outage
the Main PC's working copy is the shared offline DB; the other paired PCs send every offline write to the Main PC over
the shop network and read from it, so all PCs see each other's sales, OMT, stock and drawers while offline (never a
database file opened over a Windows share). (2) If the Main PC is off or unreachable, each PC falls back to its own
working copy (the existing LIRA-306 behaviour) and never blocks the cashier. (3) When internet returns, any PC with
working internet sends the shared events automatically; the server already ignores a resent event. Web app never
locks. This partly revokes LIRA-306 N3."

## Clarifications

### Session 2026-12-04 (owner, in conversation — binding)

- **M1** One **fixed Main PC** per shop, chosen by an admin in Settings › This PC. During an outage it holds the shop's
  shared offline data. The other paired PCs ("cashier PCs") do every offline action and every read through the Main PC
  over the shop network, so a sale or OMT done on PC 1 shows on PC 2 at once.
- **M2** If the Main PC is off, or the shop network is down, a cashier PC **falls back to its own copy** (the LIRA-306
  behaviour). The cashier is never blocked. Work done alone still reaches the web later.
- **M3** When the internet returns, **any PC with working internet** sends the shared work. The server already skips an
  event it has received (LIRA-306 FR-024), so two PCs sending the same work is safe.
- **M4** A database file is never opened over a Windows share by several PCs (unsafe file locking; corruption).
  The network path is "cashier PC asks the Main PC", never "cashier PC opens the Main PC's file".

LIRA-306 decisions N1, N2, N4–N9 still hold unchanged. **N3 is partly revoked**: the shop network is now the preferred
offline path; each PC's own copy is the fallback, not the only path.

- **M5** Release order: the pending desktop release ships first with LIRA-306 as built; LIRA-306 is drilled on real
  Windows PCs; this feature is built afterwards on top of the proven base, for the next release.
- **M6** The first shop it is for (a desktop-only shop today, three PCs) moves to the web app first: its desktop data is
  imported into a new web shop and its PCs are paired. That import is a separate step, not part of this feature.

### Agent defaults (owner may overturn — listed for the morning review)

- **A1** A cashier PC that fell back to its own copy stays on it for the rest of that outage, even if the Main PC comes
  back. Switching mid-outage would show the cashier two different stock and drawer figures in one session. It shows
  "Working alone — Main PC is back; your work will merge when the internet returns".
- **A2** If a cashier PC presses "Work offline" before the Main PC has, the Main PC starts the shared offline session
  by itself (when it is on and reachable). Nobody has to walk to the Main PC first.
- **A3** Shared work is recorded under the Main PC's number, with the cashier PC's name and the real cashier kept on
  every event, so the review list and history still say "PC 2, Rami".
- **A4** No new on-screen setting beyond the Main PC switch. The shop network connection needs no typing of
  addresses: the PCs find the Main PC themselves.

## Verified facts this design rests on (checked against source 2026-12-04)

- Offline mode, the event recorder, the working copy and the automatic sender exist (`electron-app/offline/`:
  `recorder.ts`, `workingCopy.ts`, `sender.ts`, `syncClient.ts`, `bootDecision.ts`).
- A paired PC opens only files inside `<userData>/offline`, never a share (`bootDecision.ts`: "The working copy is not
  in this PC's own folder — it is never opened from a share"). This stays true for every PC, including the Main PC.
- The sender uploads waiting events every 30 seconds while the server answers, with no button (`sender.ts`).
- The server stores events by event id and returns the stored outcome for a resend (LIRA-306 FR-024).
- LIRA-306 has never run on real Windows PCs (`current_sprint.md` LIRA-306 "Unverified / blocked"). This feature
  inherits that: nothing here is proven until the owner's drill.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Two cashiers see each other's work during an outage (Priority: P1)

The internet goes down. PC 1 is the Main PC. On PC 2 the cashier records an OMT send of $200. On PC 1 a cashier
opens Transactions and sees the $200 OMT at once, and the shared drawer shows it. PC 2 then sells a phone case for $10;
PC 3 sees the case's stock drop by one.

**Why this priority**: This is the whole point of the feature — the owner asked for exactly this case.

**Independent Test**: Two PCs paired to one shop, PC 1 marked Main PC, internet cut, shop network up. Record on PC 2,
read on PC 1, and the other way round.

**Acceptance Scenarios**:

1. **Given** the internet is down and both PCs are in shared offline mode, **When** PC 2 records an OMT send of
   $200, **Then** PC 1's Transactions list shows it within 3 seconds and PC 1's drawer total includes it.
2. **Given** a product with stock 1, **When** PC 2 sells it, **Then** PC 1 and PC 3 show stock 0 and selling it again
   on PC 3 follows the usual out-of-stock rule (the same item is not sold twice unknowingly).
3. **Given** shared offline mode, **When** a cashier on PC 3 opens a customer's debt, **Then** it includes a repayment
   PC 2 recorded a minute earlier.
4. **Given** shared offline mode, **When** a cashier PC records an action, **Then** the action is done once on the Main
   PC even if the cashier PC's request is sent twice (a lost reply is retried safely).

---

### User Story 2 — Shared work reaches the web by itself once any PC has internet (Priority: P1)

The internet comes back on PC 3 first (its 4G dongle) while PC 1's line is still down. PC 3 sends the shared work. The
web shows the $200 OMT and the $10 case at the times they were done, once each.

**Why this priority**: Work that never reaches the web is lost money and wrong books.

**Independent Test**: After User Story 1, give only one cashier PC internet. Check the web; then give the Main PC
internet too and check nothing is booked twice.

**Acceptance Scenarios**:

1. **Given** shared offline work waiting on the Main PC, **When** any paired PC of the shop reaches the server and the
   Main PC, **Then** the waiting work is sent within 60 seconds without anyone pressing a button.
2. **Given** two PCs send the same shared work, **When** the server processes it, **Then** each action is booked once.
3. **Given** the work is booked, **When** the owner looks at the history on the web, **Then** each action names the
   cashier and the PC it was done on (e.g. "PC 2 · Rami").
4. **Given** the Main PC is off when the internet returns, **When** a cashier PC has internet, **Then** that PC's own
   fallback work (if any) is sent, and the shared work waits for the Main PC; the web's Paired PCs tab shows "shared
   work waiting on the Main PC".

---

### User Story 3 — Main PC off: cashiers keep working alone (Priority: P1)

The Main PC was switched off, or the router died with the internet. On PC 2 the cashier presses "Work offline" and
keeps selling on PC 2's own copy, exactly as LIRA-306 works today. The screen says "Working alone — the Main PC is not
reachable".

**Why this priority**: The owner's rule — the cashier is never blocked (M2).

**Independent Test**: Main PC off, internet off. Work offline on PC 2; reconnect; check the web.

**Acceptance Scenarios**:

1. **Given** the Main PC cannot be reached within 10 seconds, **When** a cashier presses "Work offline", **Then** the
   PC works on its own copy and shows "Working alone".
2. **Given** the Main PC stops answering in the middle of shared offline work, **When** the cashier's next action
   fails to reach it for 10 seconds, **Then** the PC tells the cashier the action was NOT saved, switches to its own
   copy, and the cashier can redo it there. An action is never half-saved on both.
3. **Given** a PC worked alone, **When** the Main PC comes back during the same outage, **Then** the PC stays alone
   (A1) and says so.
4. **Given** work done alone and shared work for the same outage, **When** both reach the server, **Then** they merge
   with the existing LIRA-306 rules (time order, duplicates caught, drawer counts held for review).

---

### User Story 4 — The admin chooses the Main PC (Priority: P2)

An admin opens Settings › This PC on the counter PC and switches on "Main PC for offline work". Every other paired PC of
the shop learns which PC it is at its next check-in. The Paired PCs tab on the web shows a "Main PC" badge.

**Why this priority**: Needed once per shop; nothing works without it, but it is a one-time step.

**Independent Test**: Pair two PCs; mark one Main PC; check the other PC's This PC screen and the web tab.

**Acceptance Scenarios**:

1. **Given** paired PCs online, **When** an admin marks PC 1 as Main PC, **Then** within 60 seconds every paired PC of
   that shop shows "Main PC: PC 1 (counter)".
2. **Given** PC 1 is Main PC, **When** an admin marks PC 3 as Main PC, **Then** PC 1 stops being Main PC (only one per
   shop).
3. **Given** no Main PC is chosen, **When** the internet goes down, **Then** every PC works alone, exactly as LIRA-306
   today.
4. **Given** an outage is in progress, **When** someone tries to change the Main PC, **Then** it is refused ("finish
   the offline work first") — changing it is online-only.
5. **Given** a non-admin user, **When** they open Settings › This PC, **Then** the switch is not available.

---

### User Story 5 — Main PC readiness is visible before an outage (Priority: P3)

On each cashier PC the standby screen shows whether the Main PC can be reached on the shop network right now, so the
owner finds a firewall or cable problem on a normal day, not during an outage.

**Why this priority**: Prevents a silent fallback to "alone" on the day it matters.

**Independent Test**: Block the Main PC on the network; check the cashier PC's standby screen.

**Acceptance Scenarios**:

1. **Given** the Main PC is on and reachable, **When** a cashier PC is in standby, **Then** it shows "Main PC
   reachable".
2. **Given** the Main PC is blocked (firewall, other network), **Then** the cashier PC shows "Main PC not reachable —
   offline work would be done alone" and the web Paired PCs tab shows the same.

### Edge Cases

- **Main PC's copy is older than a cashier PC's copy.** Shared mode uses the Main PC's copy; the cashier PC shows the
  Main PC's copy age. Accepted: the Main PC also refreshes every ~5 minutes.
- **Different app versions** on the Main PC and a cashier PC. The cashier PC must not join; it works alone and says
  "update this PC to join the Main PC".
- **Main PC's power cut during shared work.** On restart the Main PC reopens the same working copy (LIRA-306
  FR-008a); cashier PCs that fell back meanwhile stay alone (A1).
- **A cashier PC sends an action, the Main PC saves it, the reply is lost.** The retry carries the same event id; the
  Main PC returns the saved result and does not save it twice.
- **Two cashier PCs sell the last unit at the same moment.** The Main PC handles one write at a time; the second sale
  sees stock 0 and follows the out-of-stock rule.
- **An unknown device on the shop network contacts the Main PC.** Refused; only paired PCs of the same shop are
  accepted.
- **The Main PC's network address changed (new router, DHCP).** Cashier PCs still find it without anyone typing an
  address.
- **The Main PC is unpaired or its key revoked** while it holds unsent shared work. Unpairing is refused while shared
  work is waiting (same rule as LIRA-306 for a PC's own waiting events).
- **Shared offline work has drawer counts.** Still held for review on the web (N8), with the PC that took them.
- **Printing on a cashier PC.** The receipt prints on the cashier PC's own printer; the receipt number comes from the
  Main PC.

## Requirements *(mandatory)*

### Functional Requirements

**Choosing the Main PC**

- **FR-001**: An admin MUST be able to mark one paired PC as the shop's Main PC, and unmark it, from Settings › This PC
  on that PC, while online. At most one Main PC per shop; marking a new one unmarks the old one.
- **FR-002**: Every paired PC of the shop MUST learn the current Main PC (number and name) at its next check-in and
  show it on its This PC screen. The web Paired PCs tab MUST show a "Main PC" badge.
- **FR-003**: Changing or unmarking the Main PC MUST be refused while any PC of the shop is offline or has unsent shared
  work.

**Reaching the Main PC**

- **FR-004**: Cashier PCs MUST find the Main PC on the shop network without anyone typing an address, including after
  its network address changed.
- **FR-005**: The Main PC MUST accept requests only from PCs paired to the same shop; any other device is refused.
  Traffic MUST NOT be readable or alterable by another device on the shop network.
- **FR-006**: While online, every cashier PC MUST check every 60 seconds that the Main PC is reachable and that both run
  the same app and data version, show the result on its standby screen, and report it at check-in so the web Paired PCs
  tab shows it.

**Shared offline mode**

- **FR-007**: When a cashier PC goes offline and the Main PC is reachable with the same version, the cashier PC MUST
  work in shared mode: every offline-allowed and checkpoint action and every read goes to the Main PC and is done on
  the Main PC's working copy. The cashier PC MUST NOT write to its own copy in shared mode.
- **FR-008**: If the Main PC is reachable but not yet offline, a cashier PC going offline MUST start the Main PC's
  shared offline session (A2), subject to the same LIRA-306 conditions (server unreachable for 30 seconds from the Main
  PC, versions match, a verified copy exists).
- **FR-009**: The Main PC MUST do shared actions one at a time, through the same recorder and rules as its own offline
  actions (LIRA-306 FR-010 to FR-014), so each action writes the working copy and records its event in one step.
- **FR-010**: Each shared action MUST carry an id chosen by the cashier PC; a repeat with the same id MUST return the
  first result and change nothing.
- **FR-011**: Each event recorded for a shared action MUST keep the acting user, the cashier PC it came from, the time
  the cashier pressed the button, and that PC's day and time-zone offset. The Main PC's number and sequence order it.
- **FR-012**: Online-only actions MUST be refused on cashier PCs in shared mode with the same message as LIRA-306.

**Falling back to working alone**

- **FR-013**: A cashier PC MUST work alone on its own copy (LIRA-306 unchanged) when: no Main PC is chosen; the Main
  PC does not answer within 10 seconds; the versions differ; or the Main PC refuses the PC.
- **FR-014**: If the Main PC stops answering during shared work, the action in progress MUST be reported to the cashier
  as not saved (it may have been saved on the Main PC; the duplicate rules catch a redo), and the PC MUST switch to
  working alone.
- **FR-015**: A cashier PC that works alone MUST stay alone until that outage ends (A1), and its screen MUST say
  "Working alone" with the reason.
- **FR-016**: The Main PC itself MUST always work on its own copy, never on another PC.

**Sending shared work**

- **FR-017**: The Main PC MUST send shared work automatically whenever it reaches the server (LIRA-306 FR-015 rules).
- **FR-018**: A cashier PC that reaches the server while the Main PC has no internet MUST, when it can reach the Main
  PC, relay the Main PC's waiting shared events to the server, without changing them, within 60 seconds.
- **FR-019**: The server MUST accept shared events relayed by any paired PC of the same shop, check each against the
  Main PC's sequence and event ids as if the Main PC sent it, and book each event at most once whoever sends it.
- **FR-020**: The Main PC MUST learn what the server booked (from its own upload or the server's status for relayed
  events) and mark those events sent, so it never sends them again after reconnecting.

**Finishing**

- **FR-021**: "Back to the web app" on a cashier PC in shared mode MUST return that PC to standby without waiting for
  other PCs. The Main PC finishes its shared session (manifest, keep the working copy as finished — LIRA-306 FR-039)
  once all its shared events are booked and no cashier PC is still in shared mode, or when an admin on the Main PC
  presses "Back to the web app".
- **FR-022**: A cashier PC that worked alone MUST finish as in LIRA-306.

**Review and history**

- **FR-023**: The web history and review list MUST show for each offline event the PC it was done on (the cashier PC
  for shared work), not only the PC that sent it.

**Release**

- **FR-024**: The release note MUST tell shop owners: they can pick a Main PC; with it, all PCs see each other's work
  while the internet is down as long as the shop network and the Main PC are on; otherwise each PC works alone as
  before. A What's new card with a real screenshot of the This PC screen MUST ship with it (rule 30).

### Key Entities

- **Main PC choice**: per shop, at most one paired PC; who set it and when.
- **Shared offline session**: one per outage on the Main PC — its working copy, which cashier PCs joined, when it
  started and finished.
- **Shared action request**: from a cashier PC to the Main PC — the cashier PC's request id, the action and its
  payload, the acting user, the pressed-at time and day; result saved by request id.
- **Event origin**: added to each offline event — the PC it was done on (may differ from the PC whose sequence holds
  it) and the PC that relayed it to the server.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: During an outage with the shop network up, an action on one PC is visible on every other PC within 3
  seconds.
- **SC-002**: In the two-PC drill, 100% of actions done offline (shared and alone) are on the web within 2 minutes of
  the first PC getting internet back, each exactly once.
- **SC-003**: With the Main PC switched off, a cashier can start selling offline within 15 seconds of pressing "Work
  offline".
- **SC-004**: A cashier action during shared mode takes no more than 1 second longer than the same action offline
  alone, on a normal shop network.
- **SC-005**: Zero actions are saved twice because of a lost reply or two PCs sending the same work (pinned by tests).

## Assumptions

- The shop's PCs are on one local network (same router or switch) and Windows allows the LiraTek app to accept
  connections on the Main PC (the owner approves the Windows firewall prompt once on that PC).
- A shop has at most about 5 paired PCs.
- The Main PC is the PC that is usually on all day (counter PC); the owner picks it.
- No Main PC chosen = LIRA-306 behaviour exactly; shops that do nothing see no change.
- The phone app and the web app are not part of the shop network path; they keep working online (N1).
- Out of scope: syncing between PCs while online (the web is the shared data then); more than one Main PC; a cashier
  PC moving back from alone to shared during the same outage (A1).
- Depends on LIRA-306 shipping in the same desktop release and its drill (T149–T152); this feature's drill extends it.
