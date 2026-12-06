# Quickstart: validate LIRA-412

Prereqs: LIRA-411 sidebar in place. Secrets `FLY_API_TOKEN_READONLY` and `GITHUB_ACTIONS_READ_TOKEN` are set on Fly (steps in docs/OPERATIONS.md). Superadmin login.

1. **Sidebar**: open the superadmin panel. Dashboard is selected and shows the tenants page as before. Click Analytics; the URL changes; reload and it stays.
2. **All green**: Analytics shows 10 cards, each with a last-checked time under 5 min (the daily ones under 24 h), and the top line "All systems healthy" (or a named count).
3. **Grey, not green**: unset one secret locally (e.g. run the backend without `GITHUB_ACTIONS_READ_TOKEN`). The GitHub card is grey "Not connected — set GITHUB_ACTIONS_READ_TOKEN".
4. **Red path**: in jest, feed the volume probe 88%. Expect red "Disk 88% used — over 85%". Feed the Fly probe 2 machines: expect red with the single-writer reason.
5. **Check now**: press it on one card. It updates within 10 s; a second press within 60 s shows "try again in Ns".
6. **History**: expand a card and see the last 7 days.
7. **Banner**: with a red card, Dashboard shows "1 service needs attention" linking to Analytics.
8. **No secrets leak**: the network tab on Analytics shows no token values in any response.

Automated: core jest (`platformHealth` grade table at each band edge, repository, service stale logic), backend jest (each probe with a fixture response, plus timeout → grey and missing env → grey; sweep; routes incl. `TOO_SOON`), frontend component tests, web e2e for the sidebar and Analytics.
