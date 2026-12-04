# Desktop shop → web shop import (LIRA-410)

**Status:** BUILT 2026-12-04 (not committed) — see LIRA-410 in `current_sprint.md`. Section A is done (A1 became migration v236 + `create_db.sql`, because the schema-equivalence check showed create_db-built shops never had the index). Section B (rehearsal, cut-over) is the owner's.
**Why:** the first shop for offline mode (LIRA-306 / LIRA-409) is a desktop-only shop (3 PCs, one database file, at
migration v161). Offline mode only works for a shop that lives on the web, so its desktop data must move into a new web
shop first (owner decision 2026-12-04).

## Verdict

Most of this already exists. The web's **Restore from a backup file** (LIRA-377, Settings › Backup › Restore) already
takes an uploaded shop file, checks it, migrates it to the server's version, carries the web shop's secrets / offline
set / Google links, raises id sequences, shows a preview, needs the shop name typed, swaps it in, keeps a "before
restore" copy for undo, and resyncs the sign-in directory. It refuses a desktop file today for **two** reasons only,
both found by a dry run on the client's real file:

1. **`OTHER_SHOP`** — the desktop file belongs to shop id 1; the new web shop has another id.
2. **`UNEXPECTED_SCHEMA_OBJECT`** — old desktop files carry index `idx_loto_settlements_date` (created by migration
   v52), which a fresh shop never gets, because `create_db.sql` lacks it and marks v52 as applied.

So the import is a small operator step that fixes those two things, then the existing restore does the rest.

## Dry run on the client's file (2026-12-04, copy only, scratchpad)

| Check                                          | Result                                                      |
| ---------------------------------------------- | ----------------------------------------------------------- |
| Integrity before / after                       | ok / ok                                                     |
| Migrations v161 → v235                         | 72 applied, no error; row counts and money totals unchanged |
| Tables / columns vs a fresh shop               | identical                                                   |
| Schema objects vs a fresh shop                 | one extra: `index idx_loto_settlements_date`                |
| Tables with `tenant_id`                        | 97 of 107; every row is shop 1                              |
| Re-key shop 1 → 999 (all 97 tables + `tenants`) | 0 rows left on 1, foreign-key check 0, integrity ok         |
| Users                                          | 2: `admin` (admin), `Hiba` (admin); no email on either      |
| Size                                           | 7.2 MB (restore upload limit 64 MB)                         |

## Steps

### A. Code (one change set)

1. **`create_db.sql`**: add `CREATE INDEX IF NOT EXISTS idx_loto_settlements_date ON loto_settlements(settlement_date);`
   so a fresh shop and an old desktop shop have the same objects. No migration needed: existing web shops simply lack
   the index, and a missing object is never refused. Rule 10 says migrations AND `create_db.sql` move together — this
   is the one-sided catch-up, the schema-equivalence check confirms it.
2. **Core `DesktopImportService` + repository** (rule 13): given a COPY of a desktop file and a target shop id:
   - refuse unless: SQLite header, integrity ok, exactly one shop (id 1), no rows for any other shop, version not newer
     than the server;
   - migrate it (`runMigrations`, same as restore);
   - in one transaction with foreign keys off: set `tenant_id` 1 → target in every table that has it (discovered the
     same way `tenantSplit.ts` does — reuse that helper, rule 14) and the `tenants` row id; foreign-key check must
     return 0 rows; integrity ok;
   - empty desktop-only tables that mean nothing on the web: `sync_queue`, `sync_errors`, `sessions`;
   - apply the user decision (U below);
   - write the result next to the input as `<name>.web-<target>.db`. Never touches the live database.
3. **CLI** `yarn shop:import-desktop <file> --shop <id>` (backend script, like `listTenantIds`): runs the service on
   the operator's machine and prints the report (row counts per key table, money totals per currency, users).
4. **Tests** (core jest, failing-first per rule 17): a fixture desktop file at an old version → result passes the
   restore's own `checkShopFile` + `unexpectedObjects` for the target shop; row counts and money totals equal before
   and after; a file with two shops, a damaged file and a newer file are refused.

No new screen, no REST route: the upload goes through the existing restore page.

### B. Cut-over day (owner + operator)

1. **Before:** create the web shop (normal sign-up with the owner's email). Note its shop id. Run the CLI on a recent
   copy as a rehearsal; restore it on the **Test shop** first if wanted, and check the totals.
2. **Evening, shop closed:** the client closes LiraTek on all 3 PCs (normal close, so nothing is left in the side
   file). Copy `liratek.db` from the PC that holds it.
3. Run `yarn shop:import-desktop liratek.db --shop <id>`; compare the report with the desktop's own Closing screen.
4. Sign in to the new web shop as its admin → Settings › Backup › Restore → upload the `.web-<id>.db` file → check the
   preview → type the shop name → confirm.
5. Check on the web: last sale of the day, drawer totals, client debts, stock of 3 products picked by the client.
6. **Next morning:** the 3 PCs install the new desktop release, sign in to the web shop, and an admin pairs each one
   (Settings › This PC). The old desktop file is kept untouched as the fallback.

**Way back:** the restore keeps a "before restore" copy for undo, and the desktop file is untouched, so the client can
reopen the desktop as before until the web is confirmed.

## Owner decisions (2026-12-04)

- **U1** chosen: keep the desktop users; desktop `admin` gets the owner's sign-up email (confirmed). **Revised 2026-12-04:** the email is optional (`--email`); the web sign-in takes the username, so FROUFROU's import gives no email and changes no user.
- **R** chosen: rehearse on the Test shop first with the copy we have. Note: a restore REPLACES the Test shop's data
  (undo available from its "before restore" copy) — take that undo or a backup after the rehearsal.
- **C** chosen: one evening after closing; install, sign-in and pairing the next morning.

## Options that were considered

- **U — Users.** The desktop users (`admin`, `Hiba`) own every past sale (`user_id`). A restore replaces the web shop's
  users with the file's users, so the admin who signed up on the web disappears unless handled. Options:
  - **U1 (recommended):** keep the desktop users; the import sets the desktop `admin`'s email to the owner's sign-up
    email (confirmed), so the owner signs in with it; Hiba keeps her username/password on the shop's own address and
    can add an email later.
  - U2: keep the web sign-up admin and add the desktop users beside it (ids re-numbered; more code).
- **C — Cut-over moment.** Recommended: one evening after closing, then pairing the next morning.
- **R — Rehearsal on the Test shop first.** Recommended: yes, with the copy we already have.

## Risks / unverified

- **Times.** Likely, based on the data: the desktop stores UTC like the web. Sales cluster 07:00–17:59 in the file,
  i.e. about 09:00–19:59 Beirut, which fits shop hours, and `sales.created_at` defaults to `CURRENT_TIMESTAMP` (UTC).
  Confirm with one sale against its printed receipt before the cut-over; a 2–3 hour gap would need its own decision.
- **Desktop licence vs web subscription:** the web shop needs an active subscription; the desktop licence does not
  carry over.
- **The `-wal` side file:** if the desktop is not closed normally, the last minutes may be missing from the copied
  file. Hence step B2.
- Restore's own checks were not run against the re-keyed file; only the same checks were reproduced by hand. The CLI
  test (A4) runs the real ones.
