# Operations — who serves what, and how to ship

One screen. For the reasoning behind any of it, `docs/DEPLOYMENT.md`; for the
architecture, `docs/plans/todo_plans/PRODUCTION_DATABASE_AND_HOSTING_PLAN.md`.

---

## The five services

```
             browser
                │
                ▼
        ┌───────────────┐   www.liratek.shop, <slug>.liratek.shop
        │    VERCEL     │   serves the SPA (frontend/)
        └───────┬───────┘   rewrites /api, /health, /socket.io  ──┐
                │                                                 │
        ┌───────▼───────┐   DNS for liratek.shop                  │
        │  CLOUDFLARE   │   per-tenant CNAMEs (auto-created)      │
        └───────────────┘   R2 bucket: liratek-backups            │
                                                                  │
        ┌─────────────────────────────────────────────────────────▼──┐
        │  FLY.IO   app `liratek-api`, region fra, ONE machine        │
        │    backend/ (Express) + /data/liratek.db on a 3 GB volume   │
        │    LITESTREAM sidecar → R2, 1 s sync interval               │
        └─────────────────────────────────────────────────────────────┘

        GITHUB  amirelhalabi/Liratek — PUBLIC. Vercel auto-deploys the SPA
                from main; the Deploy API workflow auto-deploys the backend.
```

**Pushing to `main` ships everything.** Vercel builds the SPA;
`.github/workflows/deploy-api.yml` builds and deploys the backend to Fly and
then runs the same verifier `yarn api:deploy` runs. The manual command still
works and is still the right tool for deploying uncommitted work or re-rolling
the machine — it is no longer something you must remember.
`.github/workflows/ci.yml` also runs on every push to `main` now (lint,
typecheck, core/backend/frontend tests, build) — a separate workflow that
does not gate `deploy-api.yml`, since both fire independently off the same
push.

| I changed…                     | To ship it                                               |
| ------------------------------ | -------------------------------------------------------- |
| `frontend/`                    | `git push` — Vercel builds from `main`                   |
| `backend/` or `packages/core/` | `git push` — the Deploy API workflow runs                |
| both                           | `git push` — both pipelines run independently            |
| a migration                    | it applies on the next backend boot, i.e. on that deploy |
| something uncommitted          | `yarn api:deploy` — deploys your working tree            |

The workflow only fires for paths that end up in the image (`backend/**`,
`packages/core/**`, `fly.toml`, `package.json`, `yarn.lock`), so a docs or
frontend commit does not roll the machine. It is serialised by a
`concurrency: deploy-api` group with `cancel-in-progress: false`: one machine
holding a single-writer SQLite file must never have two deploys racing for its
lease, and cancelling a deploy midway is worse than queueing behind it.

It needs a repository secret **`FLY_API_TOKEN`**, created once with:

```bash
fly tokens create deploy -a liratek-api
```

then added under _Settings → Secrets and variables → Actions_. Without it the
workflow stops on its first step and says so.

---

## Commands

```bash
yarn api:deploy      # build remotely, deploy, THEN verify it actually came up
yarn api:verify      # the checks alone, no deploy
yarn api:logs
yarn api:status
yarn api:ssh         # shell on the machine
yarn api:secrets     # names only, never values

yarn api <anything>             # raw flyctl passthrough
yarn api scale count 1
yarn api ssh sftp put <local> /data/x.db
```

**`flyctl` is deliberately never called directly.** The installer needs
elevation to create its shortcut, so on Windows the binary exists at
`%USERPROFILE%\.fly\bin\flyctl.exe` but `fly` is _not_ on PATH — in Git Bash it
is not on PATH either way. `scripts/fly.mjs` resolves it. An agent already lost
time concluding flyctl was missing.

**Logging in is the one manual step.** `fly auth login` refuses to run in a
non-interactive shell, so do it once in your own terminal:

```powershell
& "$env:USERPROFILE\.fly\bin\flyctl.exe" auth login
```

**Local frontend against a live tenant.** `yarn workspace @liratek/frontend
dev:tenant` serves your working tree at http://localhost:5176 and proxies
`/api` to the test tenant (`TENANT_URL=https://<tenant> …` for another). Good
for checking UI changes on real data before pushing. The data is live:
anything you confirm writes real rows. Deploys never read this config
(`frontend/vite.tenant.config.ts`).

---

## Why `api:deploy` verifies, and what it checks

`fly deploy` exiting 0 means the machine started, not that the app works. The
script therefore asserts:

1. `/health` responds
2. **`X-Forwarded-Host` still survives Vercel → Fly.** If it stops, _every_
   tenant login fails at once with a generic "invalid credentials" — a symptom
   pointing nowhere near the cause. Cheapest possible tripwire.
3. Migrations applied (boot marker)
4. Litestream is replicating — and hard-fails on `REPLICATION IS OFF`
5. **Exactly one machine.** SQLite has one writer; two machines on one volume is
   corruption, not capacity. Fly's defaults lean toward two.

Checks 3 and 4 read startup log lines, which scroll away within minutes because
the health check runs every 15 s. They are hard assertions right after a deploy
and informational in `api:verify`.

---

## Profits audit (LIRA-397)

Checks one shop's Profits page against itself over the web API: every
drill-down adds up to its By Module row, By Module / By Date / By User /
Summary show one total, price − cost = profit per row, reasons and details
are readable, no `ClientN` counterparts, every not-counted row says why.
Read-only. Exit 1 on any FAIL.

**When:** after every deploy that touches `ProfitRepository` / `ProfitService`,
and when a shop reports a wrong Profits figure.

```bash
LIRATEK_PASSWORD=… LIRATEK_PROFITS_PASSWORD=… \
  yarn profits:audit --host <slug>.liratek.shop --user admin --from 2026-09-01 --to 2026-11-16
# --json (machine-readable) · --module SALE (one module) · --strict-zero-rows
```

Passwords come only from those two env vars — never on the command line,
never printed. **Sequential only — never run two audits at once**: the server's
SQLite calls are synchronous and parallel Profits reads have caused outages.
The script itself waits ≥ 300 ms between calls.

## Email (live since 2026-10-07)

`mail@liratek.shop` on Spacemail; app sends over SMTP (`mail.spacemail.com:465`); MX/SPF/DKIM/DMARC records live in **Cloudflare** (not Spaceship — Spaceship's DNS page is inactive by design). New domain ⇒ early mail may land in Spam (reputation, not config). **Pending: LIRA-277** — around 2026-10-21, if invites reach the Inbox, change `_dmarc` from `p=none` to `p=quarantine` (`current_sprint.md` has the exact record).

## Sign-in directory (LIRA-288)

www's "your shops" answers (email code, Continue with Google, Forgot password)
come from one platform table, `signin_directory`: one row per **confirmed
email** or **linked Google account** of an active shop user, naming the shop.
It is an **index**, not the source of truth — each shop's own `users` /
`user_identities` are — and the app updates it after every email, Google,
activation and shop change. A shop's own address never reads it, so drift can
only hide a shop from the www lists, never lock anyone out.

```bash
yarn api ssh console -C "node dist/scripts/signinDirectoryCli.js"           # dry run: JSON diff, exit 1 on any difference
yarn api ssh console -C "node dist/scripts/signinDirectoryCli.js --write"   # rebuild from every shop's records
```

Judge it by the exit code (0 = clean / rebuilt, 1 = differences or an
unreadable shop): stdout also carries the dotenv and `[MIGRATIONS]` lines
ahead of the JSON. Run the dry run after the deploy that ships it (expect zero differences — the
v200 migration back-fills it) and whenever the boot log warns `Sign-in
directory differs from the shops' records`. After the per-tenant split, run
`--write` once (the migration back-fill only sees a shared file).

## Secrets

Runtime config lives in **Fly secrets**, never in the image, never in git.
`backend/.env` is the local mirror and is gitignored.

**`.env.fly` (repo root, gitignored) is the source copy of the production
secrets it lists** (email/SMTP so far). The running app cannot read a file on
your machine, so after any edit copy it to Fly — this restarts the API
(~10–30 s):

```bash
grep -v '^#' .env.fly | grep -v '^$' | yarn api secrets import
```

The `grep`s drop comment and blank lines. Never commit `.env.fly`; the repo is
public.

```bash
yarn api:secrets                                   # list names
yarn api secrets set KEY=value                     # triggers a machine update
yarn api secrets import < file                     # bulk, values off the CLI
```

On this repo's Yarn 4, write `yarn api <args>` — `yarn api -- <args>` passes a
literal `--` to flyctl and fails.

Groups: `JWT_SECRET`/`DATABASE_KEY` · `APP_BASE_DOMAIN`/`SUPER_ADMIN_*` ·
`EMAIL_*`/`SMTP_*`/`SIGNUP_INVITE_BASE_URL` (invite emails) · `TURNSTILE_*`
(self-serve sign-up) · `CLOUDFLARE_*`/`VERCEL_*` (tenant subdomains) ·
`LITESTREAM_*` (backups) · `CHATGPT_APP_ENABLED`/`MCP_PUBLIC_URL`/`OAUTH_ISSUER`/
`OPENAI_APPS_CHALLENGE` (LiraTek in ChatGPT, below).

`DATABASE_KEY` **encrypts nothing** — stock `better-sqlite3` ignores
`PRAGMA key`. It exists to satisfy `validateProductionEnv()`. At-rest cover is
Fly's encrypted volume. See `DEPLOYMENT.md` § 6.

---

## Health checks (LIRA-412, superadmin › Analytics)

The API checks 10 things on a timer (fast every 5 min, slow daily) and keeps
30 days of results; superadmin › Analytics only reads them. Every check is a
GET and changes nothing. Tokens stay in Fly secrets; the page and the
database never see them.

Two new **read-only** secrets. The owner creates and sets them:

1. **`FLY_API_TOKEN_READONLY`**: `flyctl tokens create readonly` (on
   Windows `%USERPROFILE%\.fly\bin\flyctl.exe tokens create readonly`). Not
   `yarn api …`: `scripts/fly.mjs` appends `--app`, which this command
   refuses ("unknown flag: --app"). It prints the token once. It lights the
   **Fly machine** card.
2. **`GITHUB_ACTIONS_READ_TOKEN`**: GitHub › Settings › Developer settings ›
   Fine-grained tokens. Repository access: **only this repo**. Permission:
   **Actions: Read-only**, nothing else. It lights the **GitHub** card.

3. **`SPACESHIP_API_KEY` + `SPACESHIP_API_SECRET`** (optional, recommended):
   Spaceship › API Manager (`https://www.spaceship.com/application/api-manager/`)
   › New API key, permission **`domains:read` only**. It gives the **Domain**
   card the expiry date from the registrar. Without it the card asks the .shop
   registry's RDAP, which refuses Fly with HTTP 429 (seen 2026-12-06), so the
   card shows "DNS records present; expiry date unknown". Spaceship allows 5
   reads per domain per 5 minutes; the check reads once a day.

4. **`CLOUDFLARE_ANALYTICS_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`** (optional): for
   the **Cloudflare R2** card under "Costs this month". Cloudflare › My Profile
   › API Tokens › Create Token › Custom, permission **Account › Account
   Analytics › Read** only, for the one account. The account ID is on the
   dashboard's account home page. The R2 figure is an estimate from usage
   analytics × R2 prices, free tier applied.

   The other two cost cards reuse tokens set above: **Fly** uses
   `FLY_API_TOKEN_READONLY` (an estimate: Fly has no billing API), and
   **Vercel** uses `VERCEL_TOKEN` (+ `VERCEL_TEAM_ID` if set) to read the
   billed amount, which needs the token owner to have the Owner, Member,
   Developer or Billing role on the team. Costs are cached one hour; "Read
   again now" on the page reads them at once.

Set them together, so the machine restarts once:

```bash
yarn api secrets set --stage FLY_API_TOKEN_READONLY=… GITHUB_ACTIONS_READ_TOKEN=…
yarn api secrets deploy        # applies staged secrets (one restart, ~10–30 s)
```

Until they are set, those two cards stay grey ("Not connected — set …"), never
green. The other cards reuse secrets already on Fly (`LITESTREAM_*`,
`VERCEL_*`, `GOOGLE_*`) or need none (app, volume, domain via public RDAP/DNS,
shops). `GITHUB_REPOSITORY` (default `amirelhalabi/Liratek`) and
`HEALTH_APP_URL` (default `https://www.liratek.shop/health`) are optional
overrides. The checks run only in per-tenant mode (production) unless
`PLATFORM_HEALTH_CHECKS=on|off` says otherwise. Local dev and e2e therefore
make no outside calls.

Note: `VERCEL_TOKEN` and the `LITESTREAM_*` keys can write, because they are
also used for tenant domains and backups. The health checks only read with
them.

### WhatsApp alerts (optional)

When a check turns red or amber, or is healthy again, the server sends one
WhatsApp message to the owner. A fast check must show the new status twice in
a row (~10 min; an app timeout ~20 min), a daily check once. Grey (no answer)
never alerts. After a message a check is quiet for 30 min. **It cannot report
the server itself being down**: the timer runs on the Fly machine.

The sender is the platform's own WhatsApp Business number, set in Meta's
WhatsApp Cloud API — never a shop's number. The owner does these steps:

1. **Meta app.** developers.facebook.com › My Apps › Create app › type
   Business › add the **WhatsApp** product. Meta gives a free **test number**
   to start; a real number can be added later.
2. **Recipient.** WhatsApp › API Setup › "To" › add your own phone number and
   confirm the code WhatsApp sends you. (The test number only sends to numbers
   added here.) Note the sender's **Phone number ID** on the same page.
3. **Token that does not expire.** The token on the API Setup page lasts
   about a day; alerts would stop silently. Instead: business.facebook.com ›
   Settings › Users › **System users** › Add (role Employee) › Add assets ›
   the app › then **Generate token** with only **`whatsapp_business_messaging`**
   and expiry **Never**.
4. **Template.** WhatsApp Manager › Message templates › Create › category
   **Utility**, name `health_alert`, language English, body
   `LiraTek health alert: {{1}}. Open Analytics for details.` (Meta refuses a
   body that ends with a variable). Wait for approval (minutes to hours). Until
   then `hello_world` (Meta's ready template, language `en_US`) proves delivery
   but carries no alert text.
5. **Secrets**, in your own terminal (values never in chat or git):

```bash
yarn api secrets set --stage HEALTH_ALERT_WHATSAPP_TOKEN=… HEALTH_ALERT_WHATSAPP_PHONE_NUMBER_ID=… HEALTH_ALERT_WHATSAPP_TO=… HEALTH_ALERT_WHATSAPP_TEMPLATE=health_alert HEALTH_ALERT_WHATSAPP_TEMPLATE_LANG=en
yarn api secrets deploy
```

All four required keys or none: a partial set stays off and logs an error.
Analytics shows "WhatsApp alerts: on — to …1234", the last send's result
(e.g. an expired token), and **Send test alert**.

---

## Backups

Litestream → R2 `liratek-backups`, 1 s sync, one prefix per file:

- `platform/` — `/data/liratek.db` (tenants, subscriptions, super admin).
- `tenants/<id>.db/` — `/data/tenants/<id>.db`, one per shop, picked up automatically.
- `web/liratek/` — frozen: the old shared file's history up to the split
  (2026-11-10 01:40 UTC). Nothing writes to it. Keep it until the per-tenant
  layout has run cleanly for a few weeks; deleting it cannot be undone.

Fly's volume also snapshots daily (5 retained).

**History kept: at least 7 days** (`snapshot: interval 24h, retention 192h` in
`backend/litestream.yml`, since 2026-11-10 15:00 UTC; before that, about 1
day). Any file can be restored to any moment in that window with
`litestream restore -timestamp <RFC3339 UTC> …`. The window is between
`retention − interval` (7 days) and `retention` (8 days), so do not lower 192h
to 168h. Full 7 days exist from 2026-11-17 onward.

**The bucket holds `.ltx` transaction segments, not a `.db` file.** There is
nothing to download and open; `litestream restore` reassembles them. The
`0000/`–`0009/` folders are compaction levels.

Restore drill — run it periodically, because a backup nobody has restored is a
hypothesis. **`yarn api:backup-check`** does the whole drill in ~15 s: restores
the platform file and every shop file from R2 on the machine, checks integrity
and fails if a copy is more than 5 minutes behind the live file. `yarn
api:verify` cannot see a replication stall that starts after boot; this can.
The manual steps:

```bash
yarn api:ssh
  cd /app/backend
  export TENANT_DATABASES_DIR=/data/tenants   # the entrypoint sets it; an ssh shell does not
  litestream restore -o /tmp/check.db /data/liratek.db
  node -e "const d=require('/app/node_modules/better-sqlite3');const b=new d('/tmp/check.db',{readonly:true});console.log(b.pragma('integrity_check')[0].integrity_check, b.prepare('SELECT COUNT(*) c FROM tenants').get().c)"
  # A shop file: restore by replica URL. `litestream restore /data/tenants/1.db`
  # fails with "database not found in config" — a path only matches a `path:` entry.
  AWS_ACCESS_KEY_ID=$LITESTREAM_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$LITESTREAM_SECRET_ACCESS_KEY \
    litestream restore -o /tmp/check-1.db "s3://$LITESTREAM_BUCKET/tenants/1.db?endpoint=$LITESTREAM_ENDPOINT&region=auto"
  node -e "const d=require('/app/node_modules/better-sqlite3');const b=new d('/tmp/check-1.db',{readonly:true});console.log(b.pragma('integrity_check')[0].integrity_check, b.prepare('SELECT COUNT(*) c FROM transactions').get().c)"
  rm /tmp/check.db /tmp/check-1.db
```

**Shop restore (Settings › Backup, web, admins; LIRA-377).** A restore builds a
candidate file in `/data/restore-work/` (time: `litestream restore -timestamp`;
file: the upload; undo: a before-copy), migrates and prepares it, then copies
it INTO `/data/tenants/<id>.db` with SQLite's online backup while that one shop
is paused for under a second. It never renames over the live file: a rename
silently stops Litestream for that shop. Just before the copy it saves
`/data/restore-points/<id>/before-<UTC stamp>.sqlite`, which is the "undo".
A sweep deletes unconfirmed candidates after 15 minutes and before-copies
after 7 days (the newest per shop is always kept). Every restore is a row in
the platform table `shop_restores`. If the web flow ever fails half-way, the
live file is unchanged. To put a before-copy back by hand, prefer the web
flow (it is listed first in Settings › Backup). Only if the web app is down:
in `yarn api:ssh` run
`node -e "const D=require('/app/node_modules/better-sqlite3');new D('<before-copy>',{readonly:true}).backup('/data/tenants/<id>.db').then(()=>console.log('ok'))"`
(copy INTO the file, never `mv`/`cp` over it), then restart the machine so
the app reopens the file, then run `yarn api:backup-check`. Sessions in that
copy are still valid; ask the shop to sign out and in.

R2 is **EU-jurisdiction**: it answers only on
`https://<account>.eu.r2.cloudflarestorage.com`. The default endpoint returns
`403 AccessDenied` for the same bucket and keys — indistinguishable from a bad
credential. Check the endpoint before the token.

---

## Per-tenant database mode (live since 2026-11-10)

`TENANT_DB_MODE=per-tenant` is a Fly secret. `/data/liratek.db` is the
platform file (tenants, subscriptions, super-admin users, sign-up and sign-in
tables). Each shop is `/data/tenants/<id>.db`; a new shop's file is created
at provisioning and replicated within seconds. Every boot migrates every shop
file and logs `"Tenant databases migrated"` with `failed`/`missing`; the
deploy verifier fails on either. On an empty volume the entrypoint restores
the platform file, reads its `tenants` table, and restores each shop file by
replica URL.

Pre-split files kept on the volume until the layout has run cleanly for a
while: `/data/liratek.db.pre-split` (+ `-wal`/`-shm`, the original shared
file — open all three together, never one alone) and
`/data/phase-d/source.db` (the consistent snapshot the split was made from).
How the split was run, and the runbook, is § 12.4 of
`docs/plans/ongoing_plans/PRODUCTION_DATABASE_AND_HOSTING_PLAN.md`.

**Two boot-time guards protect the flip itself** (§ 12.4), so setting the env
var without having run the split doesn't take every shop down silently:

- **Safety lock.** Before installing per-tenant routing, the backend checks
  whether the platform database still holds shop data (i.e. the split never
  ran). If it does, per-tenant mode is REFUSED — the app keeps running in
  `shared` mode in every respect, logs one ERROR line
  (`Per-tenant mode REFUSED: platform database still holds shop data — run
  the Phase D split first`), and the deploy verifier hard-fails on that line.
  It never crashes the process — a crash-loop on the one Fly machine would
  itself take every shop offline.
- **Completeness check.** Once per-tenant mode IS active, the boot-time
  `"Tenant databases migrated"` line now also carries `missing` /
  `missingIds` — active/suspended tenants with no `<id>.db` file found on
  disk. `scripts/deploy-api.mjs` fails the deploy on a non-zero `missing`
  count (and on an old boot log that doesn't report `missing` at all — that
  shape predates this check and can't be trusted). Tenants mid-provision
  (`provisioning`) and stray files with no matching tenant row (orphans) are
  logged as warnings only, never a failure.

## LiraTek in ChatGPT (LIRA-415)

`https://api.liratek.shop` serves a read-only MCP endpoint (`/mcp`) and a small OAuth server (`/oauth/*`,
`/.well-known/oauth-*`) for ChatGPT. It is **off by default**: while `CHATGPT_APP_ENABLED` is unset (or anything
but `true`/`1`), those routes answer 404. Nothing is added to the desktop build.

| Secret | Default | What it is |
|---|---|---|
| `CHATGPT_APP_ENABLED` | off | The switch. |
| `MCP_PUBLIC_URL` | `https://api.liratek.shop/mcp` | The URL ChatGPT connects to; every grant must name it. |
| `OAUTH_ISSUER` | `https://api.liratek.shop` | The issuer added to every authorization response. |
| `OPENAI_APPS_CHALLENGE` | unset | OpenAI's domain token, served at `/.well-known/openai-apps-challenge`; 404 while unset. |

**Owner steps (Claude cannot do these):**

1. Set the challenge token OpenAI shows at submission: `yarn api secrets set OPENAI_APPS_CHALLENGE=<token>`.
   Check it with `curl https://api.liratek.shop/.well-known/openai-apps-challenge`.
2. Turn the feature on: `yarn api secrets set CHATGPT_APP_ENABLED=true` (restarts the API). Turn it off the same
   way with `false`; every ChatGPT route then 404s on the next request.
3. Developer Mode test: in ChatGPT open Plugins → + → "Add custom MCP server", enter
   `https://api.liratek.shop/mcp`, choose OAuth, accept the warning, "Create as a plugin", then sign in to a
   **test** shop as its admin and press Allow. Start a new chat and pick the plugin with @. After any change to the
   tools or sign-in, press "Refresh" and start a new chat.

**Reviewer account (for OpenAI's review).** OpenAI's reviewers need a sign-in that works with a password alone
(no codes, no Google, no extra step).

1. On the **Test shop**, open Settings › Users and add one admin user only for the review, e.g. `chatgpt-review`.
   It must be an admin: only admins can connect ChatGPT.
2. The owner chooses the password and types it straight into the OpenAI submission form. It is never written in
   the repo, in a spec, or in a chat with Claude.
3. Keep the Test shop's sample data as it is while the review runs: the expected answers in
   `specs/415-chatgpt-app/contracts/review-cases.md` are read from it.
4. **Switching it off:** in Settings › Users, deactivate the user, or change its role to staff. Either one ends its
   ChatGPT connections at once (its tokens are deleted and the next ChatGPT call is refused). Do this once the app is
   approved, and turn the user back on only for a later review.

Tokens are stored only as sha256 in platform.db. Expired access tokens, call records older than 90 days and
connections idle for 90 days are cleared by the hourly auth-cleanup sweep.

## Phone app (LIRA-289)

The Expo app in `mobile/` is built **only on this Mac**. The owner decided: no EAS or online Expo services, and no
Klareo or Hetivo accounts. It talks to `https://api.liratek.shop` (`/api/mobile/auth/login`, then the normal
routes with the phone's bearer token).

- **Development:** `yarn workspace @liratek/mobile ios`, or `android`. `mobile/.env.development.local`
  (git-ignored) points the development app at a local backend. Release builds never read it.
- **Tests:** `yarn workspace @liratek/mobile test` (jest-expo, pure modules only; `yarn test` and CI run it). Screens
  are checked by hand on the simulator; Maestro (`/opt/homebrew/bin/maestro`) can drive it by tab label, e.g.
  `tapOn: "Sell, tab.*"`.
- **Release APK:**
  1. `cd mobile && NODE_ENV=production APP_VARIANT=preview npx expo prebuild --platform android --clean --no-install`
  2. `cd android && ./gradlew assembleRelease` (JDK 17: `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home`;
     SDK: `ANDROID_HOME=~/Library/Android/sdk`)

  The output is `mobile/android/app/build/outputs/apk/release/app-release.apk`.
- **Signing:** `mobile/plugins/withReleaseSigning.js` signs release builds with the upload key at
  `~/Documents/LiraTek/keys/liratek-release.keystore`. Its passwords are the `LIRATEK_UPLOAD_*` lines in
  `~/.gradle/gradle.properties`. **Back up the keystore and those four lines together.** Updates must be signed
  with the same key, or Android refuses to install them over the old app. Fingerprint (SHA-256) starts
  `3C:82:5A:0F`.
- **Before a store submission (not done yet):**
  - Android and iOS OAuth clients, only if Google sign-in is added.
  - A privacy-policy URL (`landing/privacy.html`).
  - A delete-account path. The app links to the web Settings.
  - Apple 4.8: username/password sign-in alongside any third-party sign-in. Confirm at the first review.
  - App versioning: `version` in `mobile/package.json`; bump the Android `versionCode` per release.

## Offline desktop fallback (LIRA-306)

**What runs where.** The web app and phones never pause. Each paired desktop PC keeps a copy of its shop
(`GET /api/offline/snapshot`, rebuilt at most every 5 min per shop) and checks in every 30 s. With the server
unreachable for 30 s the cashier can press "Work offline": every action is saved on the PC with an event. When the
server is back, the PC uploads its events (`POST /api/offline/events`); the Fly backend merges all PCs in time order
(`OfflineMergeProcessor`, a round 30 s after an upload plus a 60 s sweep) and books each one through the same core
service the web route uses, at the time it happened. "Back to the web app" sends a cross-check (`/manifest`) and
returns the PC to standby. Nothing here runs on the PC's Windows share or Google Drive.

**Pairing, re-keying, unpairing.** An admin pairs a PC on the desktop: Settings › This PC (shop, username,
password, PC name). Each PC gets a number that is never reused. Unpair from the web app: Settings › Paired PCs.
Events it already sent are still booked. A lost or unpaired PC is re-paired on the same PC: it keeps its number and
its unsent work. If Paired PCs shows "numbering is out of step" (the PC lost its saved state), press **Renumber
unsent work**. The PC renumbers its unsent events on its next check-in and sends again; nothing is booked twice.

**The review list.** Web app › Offline work (admins). What the server would not book by itself:
- possible duplicates (Apply / Dismiss);
- certain duplicates (Mark reviewed / Book anyway);
- drawer counts and checkpoints (Apply shows the PC's and the server's expected figures first);
- items waiting on another item;
- refusals;
- notes on booked work: stock count off, clock corrected, customer linked, day already closed, rate changed.

**Server knobs (env, defaults):**

| Variable | Default | What it sets |
| --- | --- | --- |
| `OFFLINE_MERGE_GATHER_MS` | `30000` | pause after an upload before merging |
| `OFFLINE_SNAPSHOT_TTL_MS` | `300000` | how long a shop copy is reused |
| `OFFLINE_SKEW_CORRECT_MS` | `120000` | PC clock error that gets corrected |
| `OFFLINE_MAX_ATTEMPTS` | `5` | technical retries before an item goes to the review list |

The web e2e run sets 0 / 1000 for the first two.

**Desktop knobs:**

| Variable | Default |
| --- | --- |
| `LIRATEK_OFFLINE_API_URL` | `https://api.liratek.shop` |
| `LIRATEK_WEB_APP_URL_TEMPLATE` | `<slug>.liratek.shop` |

**Release rule.** Every migration ships with a desktop release of the same data version: a PC whose version differs
from the server's gets no copy and cannot go offline. Do not deploy a change to an offline form while Paired PCs
shows unsent work. Work recorded with the old form that no longer fits goes to the review list.

**Owner runbook (US6, not done by an agent):**
1. Push `main` and confirm the `yarn api:deploy` verifier (migration v210 applied).
2. Publish the desktop release with the same data version.
3. Pair two PCs at the test shop (CornerTech) and confirm both show "Ready".
4. Two-PC drill:
   - Turn the network off on both PCs, then sell on both and on the phone.
   - Plant one OMT transfer with the same reference on both PCs, and one drawer count.
   - Reconnect PC 1, then PC 2.
   - Time from reconnect to booked (SC-008).
   - Check that Offline work shows exactly the planted items.

## Rollback

The cutover was one DNS record, so is the rollback: point `api.liratek.shop`
back at the Cloudflare tunnel (`DEPLOYMENT.md` § 4d). TTL is 60 s. This only
helps if something is actually listening there.

For a bad build, redeploy the previous commit — `fly releases` lists them.
