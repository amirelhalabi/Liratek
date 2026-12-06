# Feature Specification: Superadmin sidebar and platform health analytics

**Feature Branch**: `412-superadmin-analytics`

**Created**: 2026-12-06

**Status**: Draft

**Input**: User description: "Add a sidebar to the superadmin panel with two tabs for now: Dashboard (what we have today) and Analytics. Analytics shows everything we can gather from Google Cloud, Spaceship (DNS), Cloudflare (R2 and others), Fly.io, Vercel, GitHub, and page indexing from Search Console (Google, Bing)." Owner decision 2026-12-06: **health first**.

## Why

The platform runs on six outside services. Today the owner checks each one's own site to know whether LiraTek is fine. One page that says "everything is healthy" or "this one thing is not" cuts that to a glance, and catches slow failures early (disk filling, backups stopping, domain expiring, a failed deploy) before every shop goes down at once.

## Owner decisions (2026-12-06)

- Sidebar with two tabs: Dashboard (today's tenants page, unchanged) and Analytics.
- Analytics is built **health first**. Costs and growth (traffic, search indexing) come in later phases.
- Read-only tokens only, scoped as narrowly as each service allows (agreed with the recommendation).

## Phases

- **Phase 1 (this spec's MVP)**: sidebar; health of LiraTek itself, Fly, Cloudflare R2 backups, domain and DNS, Vercel, GitHub, Google sign-in.
- **Phase 2**: costs per service per month.
- **Phase 3**: growth: shops/users trends, Search Console and Bing indexing and clicks.

Phases 2–3 are listed so the page is laid out for them; their requirements are not part of this spec's MVP.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Sidebar with Dashboard and Analytics (Priority: P1)

The owner opens the superadmin panel and sees a sidebar with Dashboard and Analytics. Dashboard is today's page. Analytics opens the health page.

**Why this priority**: The frame every other story lives in; cheap and visible.

**Independent Test**: Sign in as superadmin; the sidebar shows both tabs; Dashboard shows today's tenants page exactly as before; Analytics opens; the selected tab is highlighted and survives a page reload.

**Acceptance Scenarios**:

1. **Given** a superadmin, **When** they open the panel, **Then** a sidebar shows Dashboard (selected) and Analytics.
2. **Given** the sidebar, **When** the owner clicks Analytics, **Then** the health page opens with its own address, so a reload or bookmark returns to it.
3. **Given** a narrow screen, **When** the panel opens, **Then** the sidebar collapses to a menu button and the page stays usable.
4. **Given** a non-superadmin, **When** they try the Analytics address, **Then** they are refused like the rest of the panel.

---

### User Story 2 - One-glance platform health (Priority: P1)

The Analytics page opens with one overall line ("All systems healthy" or "2 need attention") and one card per service, each green, amber, red or grey (unknown), with the one figure that matters, when it was last checked, and a link to that service's own page.

**Why this priority**: This is the owner's stated goal.

**Independent Test**: With all services healthy, the page shows all green and "All systems healthy". Make one check fail on purpose (e.g. a test threshold); that card turns red, the overall line says "1 needs attention", and the card says why.

**Acceptance Scenarios**:

1. **Given** every check passing, **When** the owner opens Analytics, **Then** all cards are green and the top line says all systems are healthy.
2. **Given** one check over its red threshold, **When** the page loads, **Then** that card is red with the reason in plain words and the top line counts it.
3. **Given** a service that could not be reached or whose token is missing, **When** the page loads, **Then** its card is grey "Unknown — <reason>", never green.
4. **Given** data older than twice its check interval, **When** the page loads, **Then** the card shows it as stale (grey) with the last good time.
5. **Given** any card, **When** the owner clicks it, **Then** it expands to show the details and history behind the status (last 7 days), and a link opens the service's own page.

---

### User Story 3 - The checks (Priority: P1)

Each card answers one health question:

| Card | Question | Green / Amber / Red (defaults) |
|---|---|---|
| LiraTek app | Is the web app up and on the expected version? | health endpoint OK + migrations at latest / slow (> 2 s) / down or behind |
| Fly machine | Is exactly one machine running, with headroom? | 1 running, memory < 80% / memory 80–90% / not running, more than one, or memory > 90% |
| Fly volume | Is the database disk filling up? | < 70% used / 70–85% / > 85% |
| Backups (Litestream → R2) | Are backups keeping up with the data? | backup < 15 min behind the last change / 15–60 min behind / > 60 min behind or none (owner decision 2026-12-06: measured against the last change, not the clock, because backups only upload when data changes) |
| Shop restore copies (R2) | Are the per-shop backup prefixes all present? | every live shop has a recent backup / one shop late / one shop missing |
| Domain | Is liratek.shop far from expiring and is DNS right? | > 60 days left and expected records present / 30–60 days / < 30 days or a record missing |
| Vercel | Is the latest production deploy live and healthy? | last production deploy ready / building > 15 min / failed or error rate high |
| GitHub | Is `main` green? | last CI and API-deploy runs passed / running > 30 min / failed |
| Google sign-in | Will "Sign in with Google" work? | sign-in configured and Google reachable / — (no amber: Google gives no expiry date for the credential; plan research R2) / not configured or unreachable |
| Shops | Is any shop in trouble? | all active shops had activity in the last 2 days / one active shop silent 2–7 days / one silent > 7 days or suspended by error |

**Why this priority**: The cards are the feature.

**Independent Test**: For each card, feed a fixture response at each threshold and check the colour and reason text.

**Acceptance Scenarios**:

1. **Given** each card's check, **When** it returns a value in each band, **Then** the card shows the matching colour and a plain reason ("Disk 88% used — over 85%").
2. **Given** more than one Fly machine running, **When** the check runs, **Then** the Fly card is red "2 machines running — SQLite needs exactly one" (single-writer rule).

---

### User Story 4 - Checks run by themselves (Priority: P2)

The server runs each check on a schedule and keeps the results, so the page opens instantly and shows history without calling outside services on every load. The owner can press "Check now" on a card.

**Why this priority**: Speed, rate limits and history; the page works without it but slowly.

**Independent Test**: Leave the server running 30 minutes; the page shows several results per card; "Check now" updates one card within a few seconds.

**Acceptance Scenarios**:

1. **Given** the server running, **When** time passes, **Then** fast checks run every 5 minutes and slow ones (domain, Google credential) once a day.
2. **Given** "Check now" pressed, **When** the check finishes, **Then** the card updates and the press is limited to once per minute per card.
3. **Given** results older than 30 days, **When** the daily cleanup runs, **Then** they are removed.

---

### User Story 5 - Red is noticed without opening the page (Priority: P3)

When any card turns red, the superadmin Dashboard shows a banner "1 service needs attention" linking to Analytics.

**Why this priority**: Useful, but the owner opens the panel daily anyway; push alerts (email, WhatsApp) wait until email sending is configured on the server.

**Acceptance Scenarios**:

1. **Given** a red card, **When** the owner opens Dashboard, **Then** a banner names how many services need attention and links to Analytics.
2. **Given** all cards green or amber, **When** Dashboard opens, **Then** no banner shows.

---

### Edge Cases

- A service's token is missing or revoked: card grey "Not connected" with what to set up; other cards unaffected.
- A service API is slow: each check has a time limit (10 s); a timeout is grey, not red, unless it repeats 3 times in a row.
- A service's API changes or returns something unexpected: grey "Unexpected answer", logged; never guessed as green.
- The Fly machine itself is down: the page cannot load at all; the owner learns from the site being down. Out of scope (an outside uptime monitor is a later idea).
- Tokens must never reach the browser; the page receives only results.
- A token with write rights is given by mistake: the setup guide names the narrowest read-only permission per service; the check does not need more.

## Requirements *(mandatory)*

### Functional Requirements

**Sidebar**

- **FR-001**: The superadmin panel MUST have a sidebar with Dashboard and Analytics; Dashboard MUST show today's tenants page unchanged.
- **FR-002**: Each tab MUST have its own address; superadmin-only access MUST apply to both.
- **FR-003**: The sidebar MUST collapse on narrow screens.

**Health page**

- **FR-004**: The page MUST show an overall status line and one card per check in User Story 3.
- **FR-005**: Each card MUST show colour, the key figure, a plain reason when not green, last checked time, and a link to the service's page.
- **FR-006**: A card MUST be grey (unknown) when its check failed, timed out, has no token, or its last result is older than twice its interval. A card MUST never show green without a fresh passing result.
- **FR-007**: Expanding a card MUST show its last 7 days of results.
- **FR-008**: Thresholds MUST be the defaults in User Story 3, defined once on the server.

**Checks**

- **FR-009**: Checks MUST run on the server on a schedule (fast: 5 min; slow: daily) and store results; the page MUST read stored results only.
- **FR-010**: "Check now" MUST run one card's check on demand, at most once per minute per card.
- **FR-011**: Results MUST be kept 30 days.
- **FR-012**: Each check MUST use a read-only credential kept only on the server, never sent to the browser or stored in the database.
- **FR-013**: The checks MUST NOT change anything in any service.

**Attention banner**

- **FR-014**: The Dashboard MUST show a banner when any card is red.

### Key Entities

- **Health check**: name, service, interval, thresholds, link.
- **Check result**: check, time, colour, key figure, reason, raw details (no secrets).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The owner can answer "is LiraTek healthy?" in under 10 seconds from opening the panel.
- **SC-002**: The Analytics page loads in under 1 second (stored results only).
- **SC-003**: A disk over 85%, a backup older than 60 minutes, a second Fly machine, a failed production deploy, or a domain under 30 days shows red within one check interval (≤ 5 min for fast checks, ≤ 1 day for slow).
- **SC-004**: 0 cards show green when their service could not be checked.

## Assumptions

- A local-only ops dashboard already exists (`tools/ops-dashboard`, `yarn ops`, read-only GETs against Fly, Vercel, Cloudflare and the live backend, endpoints verified 2026-09-10). Its checks are the starting point; this feature moves them server-side into the superadmin panel, and the plan decides whether the local tool is retired or kept.
- "Google Cloud" means the Google sign-in (OAuth) project already used for "Sign in with Google"; its health is whether that sign-in configuration is valid. Billing is phase 2.
- "Cloudflare (R2 and others)" in phase 1 means R2 backups (Litestream + per-shop prefixes); other Cloudflare products are added if they are in use.
- Spaceship holds the domain registration and DNS for liratek.shop; if its API cannot give the expiry date, the domain card falls back to a public registration lookup (RDAP).
- The owner will create one read-only token per service and set them as server secrets; the plan gives the exact steps.
- Email sending is not configured on the server today, so alerts stay in the panel (banner) for now.
- Superadmin is web-only; there is no desktop version of this page.
- Costs (phase 2) and growth/search (phase 3) get their own specs or a spec update when started.
