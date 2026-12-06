# Quickstart: validate LIRA-411

Prereqs: local web stack (`yarn test:e2e:web` setup) or the Test shop (tenant 5) once deployed. Never test on a live shop.

1. **Mint**: superadmin › Tenants › Test shop › Support access › Turn on. Expect key shown once, "on until <today+30>". Reopen: key hidden.
2. **Read**: `curl -H "X-LiraTek-Support-Key: $KEY" https://<test-shop-host>/api/transactions/recent?limit=5` → rows.
3. **Write refused**: same header, `-X POST /api/expenses -d '{}'` → `SUPPORT_READ_ONLY`; expense count unchanged.
4. **Denied read**: GET a backup download / users sessions path → `SUPPORT_DENIED_PATH`.
5. **Wrong shop**: send the key to another shop host → `INVALID_SUPPORT_KEY`.
6. **Shop switch-off**: shop admin › Settings › People › Support access › Switch off; step 2 → `SUPPORT_OFF`; panel shows "switched off by shop"; staff user sees no row.
7. **Re-enable**: superadmin turns on again → new key works, old one refused, shop sees "on" again.
8. **Records**: panel lists the calls above newest first; shop activity log has one "support access read data" for today plus lifecycle rows.
9. **MCP**: add the key to `~/.liratek-support/keys.json`, register the server in user-scope MCP config, ask for `omt_settlements` last 7 days → per-currency rows, no sign-in.

Automated: core jest (`SupportKeyService`, `SupportKeyRepository`), backend jest (`supportReadOnly` router walk: every non-GET route refused; deny list refused), web e2e `lira-web-0xx-support-access`. Write guard tests first (rule 17).
