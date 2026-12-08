-- Consolidated Database Schema for LiraTek
-- Includes Baseline, Recharges, Multi-Drawer, Suppliers, and Performance Indexes

-- =============================================================================
-- 0. Tenants (multi-tenancy foundation)
-- =============================================================================

-- contact_email (v195, LIRA-267): the email a shop signed up with, stored
-- lowercased; NULL for shops created before email invites or with the shared
-- code. Kept on the same line as updated_at with NO comment in between (the
-- text shape ALTER TABLE ADD COLUMN produces). Verified 2026-10-07: SQLite's
-- DROP COLUMN (v195 down()) cuts the stored CREATE text back to the last
-- comma before the column, so a "--" comment containing a comma just above
-- it makes the rewrite fail with "incomplete input".
-- google_signup_at (v197, LIRA-280): the UTC ISO instant the shop was created
-- with Google; NULL for every other shop. The public sign-up daily cap counts
-- it. Same single line as contact_email for the same reason.
CREATE TABLE IF NOT EXISTS tenants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    -- 'provisioning' (v187) is a transient platform-only status used by
    -- per-tenant-mode provisioning (PRODUCTION_DATABASE_AND_HOSTING_PLAN.md
    -- § 12.2) for the window between the registry row committing and the
    -- shop's own database file existing; login denies it exactly like
    -- 'suspended'/'archived' (backend/src/api/auth.ts, `status !== 'active'`).
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('provisioning', 'active', 'suspended', 'archived')),
    contact_name TEXT,
    contact_phone TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, contact_email TEXT DEFAULT NULL, google_signup_at TEXT DEFAULT NULL
);

-- One shop per email (v195). Partial, so every NULL row is unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_contact_email
    ON tenants(contact_email) WHERE contact_email IS NOT NULL;

-- Seed the Default tenant. Desktop (Electron) is single-tenant and always
-- runs as tenant 1. Web tenants are provisioned explicitly later (id >= 2)
-- via TenantProvisioningService — this seed only exists for the desktop
-- fresh-install path.
INSERT OR IGNORE INTO tenants (id, name, slug, status) VALUES (1, 'Default', 'default', 'active');

-- Commercial state per tenant (migration v173). ONE tier, so there is no
-- plan/module entitlement matrix: enforcement is only whether a shop is in
-- good standing. 'read_only' is the end of the lapse path and there is no
-- 'suspended' here on purpose -- never hard-locking is the decision, and
-- suspension for abuse is tenants.status, which gates login itself.
CREATE TABLE IF NOT EXISTS tenant_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    plan TEXT NOT NULL DEFAULT 'standard',
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'grace', 'read_only')),
    current_period_end DATETIME,
    grace_ends_at DATETIME,
    license_key TEXT,
    -- JSON array of module keys this tenant pays for; NULL means EVERY
    -- module. Absence of an allowlist is permission, not denial -- an empty
    -- array would mean nothing is allowed, so the two must not be conflated.
    entitled_modules TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    -- v220 (LIRA-332): free trial. UTC instants; NULL = not on a trial. The
    -- desktop is never on a trial (its seed row below leaves both NULL).
    trial_started_at DATETIME,
    trial_ends_at DATETIME,
    -- v228 (LIRA-364): JSON array of opt-in features super admin switches on
    -- for this shop (e.g. "kpi_snapshots"). NULL = none -- the OPPOSITE of
    -- entitled_modules: an opt-in feature must never switch itself on.
    -- No commas in this comment: SQLite's DROP COLUMN (the v228 down) finds
    -- the column's start by searching back for a comma and fails on one here.
    enabled_features TEXT DEFAULT NULL,
    -- v240: UTC time the desktop app last checked its licence key with the
    -- server (at start then every 4 hours). The only sign of life a
    -- standalone desktop gives; counted as shop activity. No commas here
    -- for the same DROP COLUMN reason as above.
    desktop_last_seen_at TEXT DEFAULT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_subscriptions_tenant
    ON tenant_subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_trial_ends
    ON tenant_subscriptions(trial_ends_at) WHERE trial_ends_at IS NOT NULL;
-- PARTIAL: license_key is the desktop identity, so two shops must never
-- share one, but most rows have none.
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_subscriptions_key
    ON tenant_subscriptions(license_key) WHERE license_key IS NOT NULL;

-- Desktop's own tenant starts in good standing with no expiry, matching the
-- v173 grandfathering. A fresh install must never boot read-only.
INSERT OR IGNORE INTO tenant_subscriptions (tenant_id, plan, status, current_period_end)
    VALUES (1, 'standard', 'active', NULL);

-- Platform-level transactional email outbox (v195, LIRA-267). No tenant_id:
-- the web API's single worker sends these; desktop never writes it.
-- Created before signup_invitations, which references it.
CREATE TABLE IF NOT EXISTS email_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL UNIQUE,
    template TEXT NOT NULL,
    to_email TEXT NOT NULL,
    data_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'accepted', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL,
    give_up_at TEXT NOT NULL,
    locked_at TEXT,
    last_error TEXT,
    provider_message_id TEXT,
    sent_at TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_email_outbox_status_next_attempt
    ON email_outbox(status, next_attempt_at);

-- Single-use sign-up invitations (v195, LIRA-267). Platform-level, no
-- tenant_id: used_by_tenant_id records which shop an invite created, it does
-- not scope the row. Only sha256(token) is stored. ON DELETE SET NULL so a
-- deleted shop does not block on (or take with it) the invite that created
-- it; used_at still marks the invite used.
CREATE TABLE IF NOT EXISTS signup_invitations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    shop_name_hint TEXT,
    token_hash TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL CHECK (source IN ('admin', 'self')),
    invited_by_user_id INTEGER,
    expires_at TEXT NOT NULL,
    claimed_at TEXT,
    used_at TEXT,
    used_by_tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
    revoked_at TEXT,
    email_outbox_id INTEGER REFERENCES email_outbox(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_signup_invitations_email_created
    ON signup_invitations(email, created_at);
CREATE INDEX IF NOT EXISTS idx_signup_invitations_source_created
    ON signup_invitations(source, created_at);

-- =============================================================================
-- 1. Core System Tables
-- =============================================================================

-- System Settings
CREATE TABLE IF NOT EXISTS system_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    key_name TEXT NOT NULL,
    value TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, key_name)
);

-- Seed default settings
INSERT OR IGNORE INTO system_settings (tenant_id, key_name, value) VALUES
  -- Empty on purpose: the first-run setup wizard collects the shop name.
  -- This used to seed one real customer's name into every fresh install.
  -- NOT backfilled for existing databases -- "Corner Tech" is a genuine
  -- tenant name here, so an UPDATE would erase real data.
  (1, 'shop_name', ''),
  (1, 'default_debt_term_days', '30'),
  (1, 'shop_base_system', 'OMT'),
  (1, 'allow_out_of_stock_sales', '0'),
  -- v140 (LIRA-090): default credit sell price (LBP per $1) backing the
  -- §2.4 resale decision-aid table on telecom catalog items.
  (1, 'telecom_credit_sell_price_lbp', '100000'),
  -- v144 (TELECOM_DAYS_COST_PLAN.md §6 step 7a): R, the shop's cost of $1 of
  -- credit (LBP), owner-confirmed 2026-08-04. A fresh install marks v144's
  -- migration "applied" (see schema_migrations below) BEFORE the frontend
  -- catalog seed ever runs, so this setting must be seeded here directly —
  -- the migration's own INSERT OR IGNORE never gets a chance to run against
  -- this table on a fresh DB.
  (1, 'telecom_credit_cost_rate_lbp', '85000');

-- Users
-- NOTE: username is unique PER TENANT, not globally (see migration v172 and
-- the column comment below). tenant_id is NULL for the platform/super_admin
-- realm, which has its own separate uniqueness (idx_users_platform_username).
-- email / email_verified_at (v196): optional, stored trimmed + lowercased by
-- the app, unique per shop (idx_users_tenant_email). Kept on the is_active
-- line with no comment in between: SQLite's DROP COLUMN (v196 down()) cuts
-- the stored CREATE text back to the last comma before the column, and the
-- comments inside this table contain commas.
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    -- NOT globally unique: uniqueness is per tenant, enforced by the two
    -- indexes below (see migration v172). Two shops can each have an admin.
    username TEXT,
    password_hash TEXT,
    role TEXT DEFAULT 'staff',
    is_active BOOLEAN DEFAULT 1, email TEXT DEFAULT NULL, email_verified_at TEXT DEFAULT NULL,
    -- v202 (LIRA-291): 1 = the user has a usable password. Only a user who
    -- joined with Google starts at 0; every password write sets it back to 1.
    has_password INTEGER NOT NULL DEFAULT 1,
    -- v221 (LIRA-331): the person's own UI language. NULL = follow the shop
    -- default in system_settings.ui_default_language ('en' when missing).
    -- No commas in this comment: SQLite's DROP COLUMN (v221 down) searches
    -- back from the last column for a comma and would cut inside a comment.
    language TEXT DEFAULT NULL CHECK (language IS NULL OR language IN ('en','ar'))
);

-- Seed admin user if not exists
INSERT OR IGNORE INTO users (id, tenant_id, username, password_hash, role, is_active) VALUES (1, 1, 'admin', '', 'admin', 1);

-- Usernames are unique WITHIN a tenant...
-- COLLATE NOCASE (migration v174): 'admin' and 'Admin' must be the SAME name.
-- Without it they were two accounts with two passwords, indistinguishable to
-- anyone reading a user list or an audit trail. UserRepository's USERNAME_MATCH
-- applies the same collation to every lookup — a case-insensitive index with
-- case-sensitive lookups would lock out anyone who typed their own name in the
-- wrong case.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tenant_username ON users(tenant_id, username COLLATE NOCASE);
-- ...and within the platform realm. This second index is not redundant:
-- SQLite treats NULLs as distinct in a unique index, so without it two
-- super_admins (tenant_id NULL) could share a username.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_platform_username ON users(username COLLATE NOCASE) WHERE tenant_id IS NULL;
-- One email per shop (v196). Partial, so every user with no email is
-- unaffected; the same address may belong to users in different shops.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tenant_email ON users(tenant_id, email) WHERE email IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Account email + sign-in tokens (v196; SELF_SERVE_SIGNUP_AND_GOOGLE_PLAN.md).
-- Every token table stores only sha256(token). email_outbox_id columns carry
-- NO foreign key on purpose: email_outbox is platform-only and the per-tenant
-- split deletes it from every tenants/<id>.db, so a FK would fail that file's
-- foreign_key_check. Times are UTC ISO strings written by the app.
-- ---------------------------------------------------------------------------

-- Invite a user into one shop by email (LIRA-281). Tenant-scoped.
CREATE TABLE IF NOT EXISTS user_invitations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
    token_hash TEXT NOT NULL UNIQUE,
    invited_by_user_id INTEGER,
    expires_at TEXT NOT NULL,
    claimed_at TEXT,
    used_at TEXT,
    used_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    revoked_at TEXT,
    email_outbox_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_user_invitations_tenant_email
    ON user_invitations(tenant_id, email);
CREATE INDEX IF NOT EXISTS idx_user_invitations_tenant_created
    ON user_invitations(tenant_id, created_at);

-- Forgot password (LIRA-275/276). Tenant-scoped.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    requested_ip_hash TEXT,
    email_outbox_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_created
    ON password_reset_tokens(user_id, created_at);

-- Verify a user's email (LIRA-279). Tenant-scoped. `email` is the address the
-- link was sent to; using the link verifies that address only.
CREATE TABLE IF NOT EXISTS email_verification_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    email_outbox_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    -- v203 (LIRA-293): 'verify' confirms the user's current address;
    -- 'change' applies the address this row carries (own email change).
    purpose TEXT NOT NULL DEFAULT 'verify' CHECK (purpose IN ('verify', 'change'))
);
CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_created
    ON email_verification_tokens(user_id, created_at);

-- Google sign-in links (LIRA-280). Tenant-scoped. One Google account may be
-- linked in several shops, but to one user per shop; one identity per
-- provider per user. The UNIQUE (provider, subject, tenant_id) also serves
-- the by-subject lookup.
CREATE TABLE IF NOT EXISTS user_identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (provider IN ('google')),
    subject TEXT NOT NULL,
    email TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    -- v204 (LIRA-294): the Google profile photo (https, *.googleusercontent.com
    -- only), refreshed on every link and sign-in; NULL otherwise.
    picture_url TEXT,
    UNIQUE (provider, subject, tenant_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_identities_user_provider
    ON user_identities(user_id, provider);

-- www -> shop subdomain sign-in hand-off (LIRA-280). PLATFORM-level, no
-- tenant_id: target_tenant_id names the shop, and neither it nor user_id has
-- a FK (in per-tenant mode the shop's users are not in the platform file).
CREATE TABLE IF NOT EXISTS sso_handoff_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL,
    target_tenant_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- "Email me a code" sign-in on www (LIRA-287). PLATFORM-level, no tenant_id:
-- a code belongs to an email, not a shop. Only sha256(email:code) is stored.
CREATE TABLE IF NOT EXISTS signin_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    used_at TEXT,
    requested_ip_hash TEXT,
    email_outbox_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_signin_codes_email_created
    ON signin_codes(email, created_at);

-- www sign-in directory (LIRA-288). PLATFORM-level, no tenant_id: one row per
-- sign-in method (a CONFIRMED email, or a Google sub) of an active,
-- non-super-admin shop user, naming the shop (target_tenant_id) and the user
-- (target_user_id, no FK: in per-tenant mode the user is in the shop's own
-- file). An index kept in step by SigninDirectoryService, never the source of
-- truth. Shop status is applied at read time.
CREATE TABLE IF NOT EXISTS signin_directory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('email', 'google')),
    value TEXT NOT NULL,
    target_tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    target_user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    display_email TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (kind, value, target_tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_signin_directory_target
    ON signin_directory(target_tenant_id, target_user_id);

-- Shop restores (LIRA-377, v231). PLATFORM-level like signin_directory: names
-- its shop with target_tenant_id (NOT tenant_id) because the shop file is the
-- thing a restore replaces. id is also the restore epoch the PCs compare.
-- requested_by_user_id has no FK (shop users live in the shop's own file);
-- requested_by_name is a snapshot as at restore time. At most one open
-- (prepared/running) restore per shop.
CREATE TABLE IF NOT EXISTS shop_restores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('time', 'file', 'undo')),
    status TEXT NOT NULL CHECK (status IN ('prepared', 'running', 'done', 'failed', 'expired')),
    restored_to TEXT,
    client_tz_offset_min INTEGER,
    requested_by_user_id INTEGER,
    requested_by_name TEXT,
    candidate_path TEXT,
    before_copy_path TEXT,
    preview_json TEXT,
    id_floor_json TEXT,
    error TEXT,
    prepared_at TEXT,
    started_at TEXT,
    finished_at TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_shop_restores_target
    ON shop_restores(target_tenant_id, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_restores_one_open
    ON shop_restores(target_tenant_id) WHERE status IN ('prepared', 'running');

-- v237 (LIRA-411): read-only support keys + the record of every call made
-- with one. PLATFORM-level like shop_restores (target_tenant_id, not
-- tenant_id); only sha256 of the secret is stored.
CREATE TABLE IF NOT EXISTS support_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    key_id TEXT NOT NULL UNIQUE,
    key_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'switched_off')),
    expires_at TEXT NOT NULL,
    created_by INTEGER NOT NULL,
    renewed_at TEXT,
    ended_at TEXT,
    ended_by_kind TEXT CHECK (ended_by_kind IS NULL OR ended_by_kind IN ('superadmin', 'shop_admin', 'replaced')),
    ended_by_user_id INTEGER,
    last_used_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_support_keys_one_active
    ON support_keys(target_tenant_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_support_keys_target
    ON support_keys(target_tenant_id, id DESC);
CREATE TABLE IF NOT EXISTS support_key_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    support_key_id INTEGER NOT NULL REFERENCES support_keys(id) ON DELETE CASCADE,
    target_tenant_id INTEGER NOT NULL,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    allowed INTEGER NOT NULL CHECK (allowed IN (0, 1)),
    refusal_code TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_support_key_calls_target
    ON support_key_calls(target_tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_key_calls_key
    ON support_key_calls(support_key_id, created_at DESC);

-- v238 (LIRA-412): superadmin platform health — one row per run of a health
-- check. PLATFORM-only (no tenant_id); pruned after 30 days; never a secret.
-- v239 adds sample_count / first_checked_at / value_min: results older than
-- an hour are merged per 15 min (per 4 h after a day), same status only.
-- (No comments inside the table: SQLite's DROP COLUMN re-parses its text.)
CREATE TABLE IF NOT EXISTS health_check_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    check_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('green', 'amber', 'red', 'grey')),
    value REAL,
    summary TEXT NOT NULL,
    details_json TEXT,
    trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual')),
    duration_ms INTEGER NOT NULL,
    checked_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sample_count INTEGER NOT NULL DEFAULT 1,
    first_checked_at TEXT,
    value_min REAL
);
CREATE INDEX IF NOT EXISTS idx_health_check_results_check
    ON health_check_results(check_id, checked_at DESC);

-- v241 (LIRA-415): LiraTek in ChatGPT — OAuth clients, single-use codes,
-- approved connections, access tokens (sha256 only) and the tool-call record.
-- PLATFORM-level like support_keys (target_tenant_id, not tenant_id).
CREATE TABLE IF NOT EXISTS oauth_clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT NOT NULL UNIQUE,
    client_name TEXT NOT NULL DEFAULT '' CHECK (length(client_name) <= 100),
    redirect_uris_json TEXT NOT NULL,
    last_used_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS oauth_auth_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code_hash TEXT NOT NULL UNIQUE,
    client_id TEXT NOT NULL,
    target_tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    resource TEXT NOT NULL,
    consent_locale TEXT NOT NULL CHECK (consent_locale IN ('en', 'ar')),
    expires_at TEXT NOT NULL,
    used_at TEXT,
    connection_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS chatgpt_connections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    user_display_name TEXT NOT NULL,
    client_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'disconnected', 'ended', 'expired')),
    ended_reason TEXT CHECK (ended_reason IS NULL OR ended_reason IN ('shop_disconnected', 'chatgpt_revoked', 'admin_removed', 'shop_inactive', 'idle_90_days', 'code_reused')),
    ended_at TEXT,
    ended_by_user_id INTEGER,
    consent_locale TEXT NOT NULL CHECK (consent_locale IN ('en', 'ar')),
    consented_at TEXT NOT NULL,
    last_used_at TEXT,
    refresh_token_hash TEXT UNIQUE,
    refresh_previous_hash TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_chatgpt_connections_tenant_status
    ON chatgpt_connections(target_tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_chatgpt_connections_refresh_previous
    ON chatgpt_connections(refresh_previous_hash);
CREATE TABLE IF NOT EXISTS chatgpt_access_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id INTEGER NOT NULL REFERENCES chatgpt_connections(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_chatgpt_access_tokens_connection
    ON chatgpt_access_tokens(connection_id);
CREATE TABLE IF NOT EXISTS chatgpt_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id INTEGER,
    target_tenant_id INTEGER,
    tool TEXT NOT NULL,
    subject TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN ('answered', 'refused', 'failed')),
    reason TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_chatgpt_calls_tenant
    ON chatgpt_calls(target_tenant_id, created_at DESC);

-- Sessions (for unified session management across Electron and Web)
-- NOTE: token is random-unique already; tenant_id is just added (denormalized
-- from user) — not part of any constraint.
CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    user_id INTEGER NOT NULL,
    token TEXT UNIQUE NOT NULL,
    device_type TEXT DEFAULT 'unknown',
    device_info TEXT,
    ip_address TEXT,
    remember_me INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_activity_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_last_activity ON sessions(last_activity_at);

-- Unified Transaction Table (accounting journal)
CREATE TABLE IF NOT EXISTS transactions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id       INTEGER REFERENCES tenants(id),
    type            TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'ACTIVE',
    source_table    TEXT NOT NULL,
    source_id       INTEGER NOT NULL,
    user_id         INTEGER NOT NULL,
    amount_usd      REAL NOT NULL DEFAULT 0,
    amount_lbp      REAL NOT NULL DEFAULT 0,
    exchange_rate   REAL,
    client_id       INTEGER,
    client_name     TEXT,
    client_phone    TEXT,
    reverses_id     INTEGER,
    profit_usd      REAL NOT NULL DEFAULT 0,
    profit_lbp      REAL NOT NULL DEFAULT 0,
    -- v212 (LIRA-319): the extra the cashier added on top of the sale's
    -- total. Part of amount_*, never of profit_*; reported as "Extra charges".
    extra_usd       REAL NOT NULL DEFAULT 0,
    extra_lbp       REAL NOT NULL DEFAULT 0,
    summary         TEXT,
    metadata_json   TEXT,
    device_id       TEXT,
    created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id)      REFERENCES users(id),
    FOREIGN KEY (client_id)    REFERENCES clients(id),
    FOREIGN KEY (reverses_id)  REFERENCES transactions(id)
);

CREATE INDEX IF NOT EXISTS idx_transactions_type_created
  ON transactions(type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_created_at
  ON transactions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_user_id
  ON transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_transactions_client_id
  ON transactions(client_id);
CREATE INDEX IF NOT EXISTS idx_transactions_source
  ON transactions(source_table, source_id);
CREATE INDEX IF NOT EXISTS idx_transactions_reverses
  ON transactions(reverses_id);
CREATE INDEX IF NOT EXISTS idx_transactions_tenant_id
  ON transactions(tenant_id);

-- Currencies
CREATE TABLE IF NOT EXISTS currencies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    code TEXT NOT NULL, -- e.g., USD, LBP, EUR
    name TEXT NOT NULL,
    symbol TEXT NOT NULL DEFAULT '',        -- e.g., $, €, LBP
    decimal_places INTEGER NOT NULL DEFAULT 2,  -- 2 for USD/EUR, 0 for LBP
    is_active BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, code)
);

INSERT OR IGNORE INTO currencies (tenant_id, code, name, symbol, decimal_places, is_active) VALUES (1, 'USD', 'US Dollar', '$', 2, 1);
INSERT OR IGNORE INTO currencies (tenant_id, code, name, symbol, decimal_places, is_active) VALUES (1, 'LBP', 'Lebanese Pound', 'LBP', 0, 1);
INSERT OR IGNORE INTO currencies (tenant_id, code, name, symbol, decimal_places, is_active) VALUES (1, 'EUR', 'Euro', '€', 2, 1);
INSERT OR IGNORE INTO currencies (tenant_id, code, name, symbol, decimal_places, is_active) VALUES (1, 'USDT', 'Tether USD', 'USDT', 2, 1);

-- Exchange Rates (v30 schema: one row per non-USD currency)
-- Universal formula: rate = market_rate + is_stronger × (action × delta)
--   action = GIVE_USD (+1): we give USD out (buying customer's currency)
--   action = TAKE_USD (-1): we receive USD (selling our currency to customer)
--
-- is_stronger = +1: USD is stronger (rate = units per 1 USD, e.g. LBP)
-- is_stronger = -1: currency is stronger (rate = USD per 1 unit, e.g. EUR)
CREATE TABLE IF NOT EXISTS exchange_rates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id   INTEGER REFERENCES tenants(id),
    to_code     TEXT    NOT NULL,
    market_rate REAL    NOT NULL,
    buy_rate    REAL    NOT NULL,
    sell_rate   REAL    NOT NULL,
    is_stronger INTEGER NOT NULL DEFAULT 1 CHECK(is_stronger IN (1, -1)),
    updated_at  TEXT    DEFAULT (datetime('now')),
    UNIQUE (tenant_id, to_code)
);

-- Seed default exchange rates
-- LBP: 1 USD = 89,500 LBP market, buy 89,000, sell 90,000
INSERT OR IGNORE INTO exchange_rates (tenant_id, to_code, market_rate, buy_rate, sell_rate, is_stronger)
VALUES (1, 'LBP', 89500, 89000, 90000, 1);

-- EUR has no row (v235, LIRA-404): its rate comes from the online feed, like
-- GBP/CAD. EUR stays a currency and a drawer currency.

-- =============================================================================
-- 2. Business Entity Tables
-- =============================================================================

-- Clients
CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    full_name TEXT NOT NULL,
    phone_number TEXT,
    notes TEXT,
    whatsapp_opt_in BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, phone_number)
);

CREATE INDEX IF NOT EXISTS idx_clients_tenant_id ON clients(tenant_id);

-- Suppliers
-- NOTE: module_key's FK is composite (tenant_id, module_key) because
-- modules' primary key became (tenant_id, key) — a plain module_key
-- reference would no longer resolve to a unique parent key.
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  name TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT,
  note TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  module_key TEXT DEFAULT NULL,
  provider TEXT DEFAULT NULL,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  -- v150 (COMMISSION_AT_SETTLEMENT_PLAN.md D8): per-supplier commission
  -- entry-mode preference, pre-selected at settlement time.
  commission_entry_mode TEXT CHECK(commission_entry_mode IN ('LUMP', 'RATE')) DEFAULT 'LUMP',
  commission_rate REAL,
  -- v151 (LIRA-112 / D12): does this supplier earn commission at all? The
  -- ONE data-driven gate FinancialServiceRepository's pending-settlement
  -- predicate reads for BILL rows — no provider name hardcoded in the
  -- repository. Every supplier defaults to eligible (unchanged v150
  -- behavior); iPick is the one seeded exception below.
  commission_eligible INTEGER NOT NULL DEFAULT 1 CHECK(commission_eligible IN (0, 1)),
  -- v151: the currency commission_rate is denominated in. commission_rate
  -- was specced in USD; Katsh's real rate is 20,000 LBP/bill, so this
  -- currency companion is required to interpret it correctly.
  commission_rate_currency TEXT CHECK(commission_rate_currency IN ('USD', 'LBP')) DEFAULT 'USD',
  -- v176 (LIRA-187, OMT open-credit account wave 1): nullable self-FK. OMT is
  -- ONE open-credit account; 'iPick' and 'OMT App' are CHILDREN of the 'OMT'
  -- parent supplier row, linked here. Ledger rows never move — each child
  -- keeps its own supplier_ledger rows; the account is a read-time rollup
  -- (LIRA-188). Katsh, Whish and Whish App stay NULL (D7, D9 — deferred).
  account_supplier_id INTEGER DEFAULT NULL REFERENCES suppliers(id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, module_key) REFERENCES modules(tenant_id, key) ON DELETE SET NULL
);

-- Products
CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    barcode TEXT,
    name TEXT NOT NULL,
    item_type TEXT NOT NULL,
    category TEXT DEFAULT 'General',
    category_id INTEGER DEFAULT NULL REFERENCES product_categories(id) ON DELETE SET NULL,
    description TEXT,
    supplier TEXT DEFAULT NULL,
    supplier_id INTEGER DEFAULT NULL,
    unit TEXT DEFAULT NULL,
    cost_price_usd DECIMAL(10, 2) DEFAULT 0,
    selling_price_usd DECIMAL(10, 2) DEFAULT 0,
    min_stock_level INTEGER DEFAULT 5,
    stock_quantity INTEGER DEFAULT 0,
    imei TEXT,
    color TEXT,
    image_url TEXT,
    warranty_expiry DATE,
    -- LIRA-143 v157: warranty duration on the MODEL; NULL = no warranty.
    -- The clock starts at sale time (sale_items.warranty_until), not here.
    warranty_months INTEGER,
    status TEXT DEFAULT 'Active',
    is_active BOOLEAN DEFAULT 1,
    is_deleted BOOLEAN DEFAULT 0,
    updated_at DATETIME DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, barcode)
);

CREATE TABLE IF NOT EXISTS product_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    name TEXT NOT NULL COLLATE NOCASE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    -- LIRA-143 v157 (decision #9): products in a category with this flag ON
    -- require per-unit IMEI tracking (product_units). Seeded ON for the
    -- seeded "Phones" row below; editable per-category in Settings.
    tracks_imei_units INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    -- v205 (LIRA-296): the category's default warranty in months (0–60);
    -- NULL = none. A product without its own warranty_months uses it.
    warranty_months INTEGER,
    -- v207 (LIRA-296 P3): what the unit's serial is called ('IMEI' for
    -- phones, 'Serial' for anything else) and whether a sale of a tracked
    -- item without its unit is refused (BLOCK) or allowed with a warning.
    serial_label TEXT NOT NULL DEFAULT 'Serial' CHECK (serial_label IN ('IMEI', 'Serial')),
    serial_required TEXT NOT NULL DEFAULT 'BLOCK' CHECK (serial_required IN ('BLOCK', 'WARN')),
    UNIQUE (tenant_id, name)
);

INSERT OR IGNORE INTO product_categories (tenant_id, name, sort_order, tracks_imei_units, serial_label) VALUES
    (1, 'Accessories', 0, 0, 'Serial'),
    (1, 'Phones', 1, 1, 'IMEI'),
    (1, 'Chargers', 2, 0, 'Serial'),
    (1, 'Audio', 3, 0, 'Serial'),
    (1, 'Parts', 4, 0, 'Serial'),
    (1, 'Services', 5, 0, 'Serial');

-- Product Suppliers (normalised inventory supplier names)
CREATE TABLE IF NOT EXISTS product_suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    name TEXT NOT NULL COLLATE NOCASE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    supplier_id INTEGER REFERENCES suppliers(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, name)
);

-- Product Units (LIRA-143 v157) — one row per physical IMEI-tracked unit of
-- a product MODEL (decision #1: ONE product row per model at stock N, not
-- one product row per phone). product_id/sale_item_id are bare
-- single-column FKs (not the v154/v155/v156 composite-tenant-FK shape)
-- because both target the PRIMARY KEY of their table — that composite
-- requirement only applies to FKs targeting a non-PK unique column such as
-- currencies(tenant_id, code). sale_item_id references sale_items, defined
-- later in section 3 below; SQLite does not require the referenced table to
-- exist yet at CREATE TABLE time, only by the time FK enforcement runs.
CREATE TABLE IF NOT EXISTS product_units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    imei TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'IN_STOCK' CHECK(status IN ('IN_STOCK', 'SOLD')),
    sale_item_id INTEGER REFERENCES sale_items(id) ON DELETE SET NULL,
    is_defective INTEGER NOT NULL DEFAULT 0,
    warranty_override_until TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    -- v206 (LIRA-296): set on a replacement unit given under a claim.
    warranty_claim_id INTEGER REFERENCES warranty_claims(id)
);

-- Partial unique index: duplicate IMEI blocked only among in-stock units
-- (decision #3). A SOLD unit's IMEI may be re-registered on a different
-- product row; a refund flips the SAME row back to IN_STOCK so no dup ever
-- arises on that path.
CREATE UNIQUE INDEX IF NOT EXISTS idx_product_units_active_imei ON product_units(tenant_id, imei) WHERE status = 'IN_STOCK';
CREATE INDEX IF NOT EXISTS idx_product_units_tenant_id ON product_units(tenant_id);
-- All statuses (not just IN_STOCK) — backs the sold-unit lookup (decision #7).
CREATE INDEX IF NOT EXISTS idx_product_units_imei ON product_units(tenant_id, imei);
CREATE INDEX IF NOT EXISTS idx_product_units_product ON product_units(tenant_id, product_id, status);
-- Refund-flip lookup: find the unit(s) sold on a given sale_items row.
CREATE INDEX IF NOT EXISTS idx_product_units_sale_item ON product_units(sale_item_id);
CREATE INDEX IF NOT EXISTS idx_product_units_warranty_claim ON product_units(tenant_id, warranty_claim_id);

-- LIRA-309 (v211): phone lines held for sale — details per product, kept
-- apart from carrier_lines (never in the MTC/Alfa drawer), and the record of
-- each internal recharge (reversal record for LINE_RECHARGE).
CREATE TABLE IF NOT EXISTS resale_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    carrier TEXT NOT NULL CHECK(carrier IN ('mtc', 'alfa')),
    credits REAL NOT NULL DEFAULT 0 CHECK(credits >= 0),
    validity_expires_at TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resale_lines_product ON resale_lines(tenant_id, product_id);

CREATE TABLE IF NOT EXISTS resale_line_recharges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
    resale_line_id INTEGER NOT NULL REFERENCES resale_lines(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    source TEXT NOT NULL CHECK(source IN ('CARD', 'SHOP_LINE_CREDIT', 'DAYS')),
    days_added INTEGER NOT NULL DEFAULT 0 CHECK(days_added >= 0),
    credits_added REAL NOT NULL DEFAULT 0 CHECK(credits_added >= 0),
    cost_usd REAL NOT NULL CHECK(cost_usd > 0),
    source_carrier_line_id INTEGER REFERENCES carrier_lines(id),
    mobile_service_item_id INTEGER REFERENCES mobile_service_items(id),
    prev_cost_usd REAL NOT NULL,
    prev_price_usd REAL NOT NULL,
    prev_validity_expires_at TEXT,
    prev_credits REAL NOT NULL,
    batch_id INTEGER REFERENCES product_stock_batches(id),
    is_reversed INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_resale_line_recharges_line ON resale_line_recharges(tenant_id, resale_line_id, is_reversed, id);

-- LIRA-337 (v223): part of a for-sale line's credit given back to a shop
-- line before the sale. Reversal record for LINE_CREDIT_GIVE_BACK.
CREATE TABLE IF NOT EXISTS resale_line_give_backs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
    resale_line_id INTEGER NOT NULL REFERENCES resale_lines(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    carrier_line_id INTEGER NOT NULL REFERENCES carrier_lines(id),
    credits_sent REAL NOT NULL CHECK(credits_sent > 0),
    sms_fee_usd REAL NOT NULL DEFAULT 0 CHECK(sms_fee_usd >= 0),
    credit_sell_price_lbp REAL NOT NULL CHECK(credit_sell_price_lbp > 0),
    credit_cost_rate_lbp REAL NOT NULL CHECK(credit_cost_rate_lbp > 0),
    exchange_rate REAL NOT NULL CHECK(exchange_rate > 0),
    price_drop_usd REAL NOT NULL CHECK(price_drop_usd >= 0),
    cost_drop_usd REAL NOT NULL CHECK(cost_drop_usd >= 0),
    prev_credits REAL NOT NULL,
    batch_id INTEGER REFERENCES product_stock_batches(id),
    is_reversed INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_resale_line_give_backs_line ON resale_line_give_backs(tenant_id, resale_line_id, is_reversed, id);

-- LIRA-312 (v214): a card recharged onto the wrong number. Links the
-- stock-use expense (the loss) and, from a saved sale, the sale; credits
-- sent back are WRONG_NUMBER_CREDITS transactions pointing here.
CREATE TABLE IF NOT EXISTS wrong_number_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    expense_id INTEGER NOT NULL REFERENCES expenses(id),
    expense_transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
    sale_transaction_id INTEGER REFERENCES transactions(id),
    provider TEXT NOT NULL CHECK(provider IN ('iPick', 'Katsh', 'WHISH_APP')),
    carrier TEXT NOT NULL CHECK(carrier IN ('mtc', 'alfa')),
    mobile_service_item_id INTEGER NOT NULL REFERENCES mobile_service_items(id),
    card_label TEXT NOT NULL,
    card_cost_lbp REAL NOT NULL CHECK(card_cost_lbp > 0),
    card_credit_usd REAL NOT NULL CHECK(card_credit_usd >= 0),
    wrong_number TEXT NOT NULL,
    right_number TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_wrong_number_cards_sale ON wrong_number_cards(tenant_id, sale_transaction_id);

-- =============================================================================
-- 3. Transactional Tables
-- =============================================================================

-- Sales
CREATE TABLE IF NOT EXISTS sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    client_id INTEGER,
    total_amount_usd DECIMAL(10, 2),
    discount_usd DECIMAL(10, 2) DEFAULT 0,
    final_amount_usd DECIMAL(10, 2),
    -- LIRA-319 (v213): the extra charge, kept here so a DRAFT restores it
    -- (a draft has no transactions row). final_amount_usd excludes it.
    extra_usd REAL NOT NULL DEFAULT 0,
    paid_usd DECIMAL(10, 2) DEFAULT 0,
    paid_lbp DECIMAL(15, 2) DEFAULT 0,
    change_given_usd DECIMAL(10, 2) DEFAULT 0,
    change_given_lbp DECIMAL(15, 2) DEFAULT 0,
    exchange_rate_snapshot DECIMAL(15, 2),
    drawer_name TEXT DEFAULT 'General',
    status TEXT DEFAULT 'completed',
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    edited_by TEXT DEFAULT NULL,
    edited_at TEXT DEFAULT NULL,
    FOREIGN KEY (client_id) REFERENCES clients(id)
);

-- Sale Items
CREATE TABLE IF NOT EXISTS sale_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    sale_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    quantity INTEGER DEFAULT 1,
    sold_price_usd DECIMAL(10, 2),
    cost_price_snapshot_usd DECIMAL(10, 2),
    is_refunded BOOLEAN DEFAULT 0,
    refunded_quantity INTEGER DEFAULT 0,
    imei TEXT,
    -- LIRA-143 v157 (decision #4): ISO date stamped at checkout as sale
    -- date + products.warranty_months. Per-line because the sale is the
    -- event that starts the warranty clock, not the product.
    warranty_until TEXT,
    -- v205 (LIRA-296): the warranty length actually used on this line
    -- (line edit ?? product ?? category; NULL = none), and who changed it at
    -- the till — set only when it differs from the resolved default.
    warranty_months INTEGER,
    warranty_set_by INTEGER REFERENCES users(id),
    FOREIGN KEY (sale_id) REFERENCES sales(id),
    FOREIGN KEY (product_id) REFERENCES products(id)
);

CREATE INDEX IF NOT EXISTS idx_sale_items_tenant_id ON sale_items(tenant_id);
-- v205 (LIRA-296): the warranty search.
CREATE INDEX IF NOT EXISTS idx_sale_items_warranty_until ON sale_items(tenant_id, warranty_until);

-- Debt Ledger (Clients)
CREATE TABLE IF NOT EXISTS debt_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    client_id INTEGER NOT NULL,
    transaction_type TEXT NOT NULL,
    amount_usd DECIMAL(10, 2),
    amount_lbp DECIMAL(15, 2),
    transaction_id INTEGER,
    due_date TEXT,
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_by INTEGER,
    edited_by TEXT DEFAULT NULL,
    edited_at TEXT DEFAULT NULL,
    is_refunded INTEGER DEFAULT 0,
    refunded_at TEXT DEFAULT NULL,
    session_id INTEGER,
    -- DBT-1: repayment FIFO coverage of module-debt charges (v129)
    covered_usd REAL NOT NULL DEFAULT 0,
    covered_lbp REAL NOT NULL DEFAULT 0,
    FOREIGN KEY (client_id) REFERENCES clients(id),
    FOREIGN KEY (created_by) REFERENCES users(id),
    FOREIGN KEY (transaction_id) REFERENCES transactions(id),
    FOREIGN KEY (session_id) REFERENCES customer_sessions(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_debt_ledger_tenant_id ON debt_ledger(tenant_id);

-- Customer Visit Sessions
CREATE TABLE IF NOT EXISTS customer_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  customer_name TEXT,
  customer_phone TEXT,
  customer_notes TEXT,
  user_id INTEGER REFERENCES users(id),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  started_by TEXT NOT NULL,
  closed_by TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  checkout_at TEXT,
  checkout_total REAL,
  checkout_currency TEXT DEFAULT 'USD',
  checkout_total_usd REAL NOT NULL DEFAULT 0,
  checkout_total_lbp REAL NOT NULL DEFAULT 0,
  checkout_profit_usd REAL NOT NULL DEFAULT 0,
  checkout_profit_lbp REAL NOT NULL DEFAULT 0,
  CHECK (is_active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS customer_session_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  session_id INTEGER NOT NULL,
  transaction_type TEXT NOT NULL, -- 'sale', 'recharge', 'expense', 'omt', 'whish', 'exchange', 'maintenance'
  transaction_id INTEGER NOT NULL,
  unified_transaction_id INTEGER,
  amount_usd REAL NOT NULL DEFAULT 0,
  amount_lbp REAL NOT NULL DEFAULT 0,
  profit_usd REAL NOT NULL DEFAULT 0,
  profit_lbp REAL NOT NULL DEFAULT 0,
  -- v186 (REFUND_EXCHANGE_RATE_PLAN.md / SESSION_ITEM_REFUND_PLAN.md round-3
  -- review, finding F3): the rate the BASKET was actually checked out/paid
  -- at, stamped on every member row by SessionPaymentService.recordBasketPayment
  -- — a session-item refund's default rate reads THIS, never the cart-time
  -- transactions.exchange_rate, which can legitimately differ.
  paid_exchange_rate REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- v209 (LIRA-304): a non-sale member's share of the basket's 'Session
  -- Debt' row (owed_*) and how much repayments have paid of it (covered_*),
  -- so a repayment can be aimed at one item. Σ members' (owed − covered −
  -- item-refund credit) = the row's outstanding amount, per currency.
  owed_usd REAL NOT NULL DEFAULT 0,
  owed_lbp REAL NOT NULL DEFAULT 0,
  covered_usd REAL NOT NULL DEFAULT 0,
  covered_lbp REAL NOT NULL DEFAULT 0,
  updated_at TEXT,
  FOREIGN KEY (session_id) REFERENCES customer_sessions(id) ON DELETE CASCADE,
  FOREIGN KEY (unified_transaction_id) REFERENCES transactions(id)
);

CREATE INDEX IF NOT EXISTS idx_customer_sessions_active ON customer_sessions(is_active, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_sessions_user ON customer_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_customer_sessions_tenant_id ON customer_sessions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_customer_session_transactions_session ON customer_session_transactions(session_id);
-- v192 (LIRA-258): the profit debt hold looks members up by unified txn id.
CREATE INDEX IF NOT EXISTS idx_customer_session_transactions_unified ON customer_session_transactions(unified_transaction_id);

CREATE TABLE IF NOT EXISTS session_cart_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  session_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  module TEXT NOT NULL,
  label TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  form_data TEXT NOT NULL DEFAULT '{}',
  ipc_channel TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (session_id) REFERENCES customer_sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_session_cart_items_session ON session_cart_items(session_id);
CREATE INDEX IF NOT EXISTS idx_session_cart_items_user ON session_cart_items(user_id);

-- Supplier Ledger
CREATE TABLE IF NOT EXISTS supplier_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  supplier_id INTEGER NOT NULL,
  -- 'STOCK_INTAKE' (v164): one row per supplier stock-intake event (+qty x unit cost) — see
  -- product_stock_batches below, the FIFO cost-batch table this entry_type is booked alongside.
  -- 'RECORDED_DEBT' (v189, LIRA-087): a debt recorded WITHOUT a product line yet — see
  -- attached_at below; a later stock intake can attach products to it instead of booking a
  -- second debt.
  entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE', 'SUPPLIER_PAYS_US', 'DISCOUNT', 'STOCK_INTAKE', 'RECORDED_DEBT')),
  amount_usd REAL NOT NULL DEFAULT 0,
  amount_lbp REAL NOT NULL DEFAULT 0,
  note TEXT,
  created_by INTEGER,
  transaction_id INTEGER,
  is_auto INTEGER NOT NULL DEFAULT 0,
  is_refunded INTEGER NOT NULL DEFAULT 0,
  refunded_at DATETIME,
  -- LIRA-091 (v136): back-link from an auto-generated sibling row to the
  -- PARENT transaction's own source row (mirrors source_ref_table/id to
  -- transactions.source_table/source_id, e.g. 'financial_services'/<fs id>).
  source_ref_table TEXT DEFAULT NULL,
  source_ref_id INTEGER DEFAULT NULL,
  -- v176 (LIRA-187): which account settlement batch cleared this row, if
  -- any. supplier_ledger has no per-row settled flag otherwise (unlike
  -- financial_services' is_settled/settled_at/settlement_id) — without this,
  -- LIRA-189's D8 selectable settlement queue cannot mark a single ledger
  -- row as settled. NULL = open/unsettled.
  settlement_id INTEGER DEFAULT NULL,
  -- v189 (LIRA-087): NULL = this 'RECORDED_DEBT' row is still open (no
  -- products attached yet); a timestamp once a later stock intake attaches
  -- products to it (ProductRepository.receiveStock's
  -- attach_to_recorded_debt_id). NULL for every other entry_type.
  attached_at DATETIME DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id),
  FOREIGN KEY (created_by) REFERENCES users(id)
);

-- Supplier Settlements (v150, COMMISSION_AT_SETTLEMENT_PLAN.md D5): real
-- commission storage per settlement batch, uniquely linked to the
-- settlement's own supplier_ledger SETTLEMENT row (never by time proximity).
CREATE TABLE IF NOT EXISTS supplier_settlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  ledger_entry_id INTEGER NOT NULL UNIQUE REFERENCES supplier_ledger(id) ON DELETE CASCADE,
  gross_usd REAL NOT NULL DEFAULT 0,
  gross_lbp REAL NOT NULL DEFAULT 0,
  commission_usd REAL NOT NULL DEFAULT 0,
  commission_lbp REAL NOT NULL DEFAULT 0,
  entry_mode TEXT NOT NULL DEFAULT 'LUMP' CHECK(entry_mode IN ('LUMP', 'RATE')),
  rate REAL,
  unit_count INTEGER,
  model INTEGER NOT NULL CHECK(model IN (0, 1)),
  created_by INTEGER REFERENCES users(id),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_supplier_settlements_supplier_id ON supplier_settlements(supplier_id);
CREATE INDEX IF NOT EXISTS idx_supplier_settlements_tenant_id ON supplier_settlements(tenant_id);

-- Settlement Commission Allocations (v150, D6): one row per settled
-- financial_services row, per-currency share of a settlement's entered
-- commission (largest-remainder rounding at write, so allocations sum
-- exactly to the entered amount).
CREATE TABLE IF NOT EXISTS settlement_commission_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  settlement_ledger_id INTEGER NOT NULL REFERENCES supplier_ledger(id) ON DELETE CASCADE,
  financial_service_id INTEGER NOT NULL REFERENCES financial_services(id) ON DELETE CASCADE,
  service_type TEXT NOT NULL,
  provider TEXT NOT NULL,
  commission_usd REAL NOT NULL DEFAULT 0,
  commission_lbp REAL NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sca_settlement_ledger_id ON settlement_commission_allocations(settlement_ledger_id);
CREATE INDEX IF NOT EXISTS idx_sca_financial_service_id ON settlement_commission_allocations(financial_service_id);
CREATE INDEX IF NOT EXISTS idx_sca_tenant_id ON settlement_commission_allocations(tenant_id);

-- LIRA-322 (v217): what one SUPPLIER_SETTLEMENT applied to one OMT-account
-- queue row (financial_services or supplier_ledger), in one currency, from
-- one source. 'Paid so far' on a row = SUM of its active coverage
-- (is_reversed = 0); a void sets is_reversed = 1, never deletes.
CREATE TABLE IF NOT EXISTS supplier_settlement_coverage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    transaction_id INTEGER NOT NULL REFERENCES transactions(id),
    anchor_ledger_id INTEGER NOT NULL REFERENCES supplier_ledger(id),
    row_kind TEXT NOT NULL CHECK(row_kind IN ('FINANCIAL_SERVICE', 'LEDGER')),
    row_id INTEGER NOT NULL,
    member_supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
    currency TEXT NOT NULL CHECK(currency IN ('USD', 'LBP')),
    amount REAL NOT NULL CHECK(amount > 0),
    source TEXT NOT NULL CHECK(source IN ('PAYMENT', 'NETTING', 'COMMISSION', 'WAIVE')),
    closes_row INTEGER NOT NULL DEFAULT 0,
    is_reversed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ssc_row ON supplier_settlement_coverage(tenant_id, row_kind, row_id, is_reversed);
CREATE INDEX IF NOT EXISTS idx_ssc_transaction ON supplier_settlement_coverage(tenant_id, transaction_id);

-- LIRA-370 (v229): shares OMT still owes us. A transfer of a commission type
-- the settling SMS did not include still closes; its commission waits here
-- (no profit) until a later settlement whose SMS includes the type clears it.
-- amount is a snapshot "as at settlement".
CREATE TABLE IF NOT EXISTS omt_owed_shares (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    financial_service_id INTEGER NOT NULL REFERENCES financial_services(id),
    omt_service_type TEXT NOT NULL,
    currency TEXT NOT NULL CHECK(currency IN ('USD', 'LBP')),
    amount REAL NOT NULL CHECK(amount > 0),
    created_settlement_txn_id INTEGER NOT NULL REFERENCES transactions(id),
    created_anchor_ledger_id INTEGER NOT NULL REFERENCES supplier_ledger(id),
    cleared_settlement_txn_id INTEGER REFERENCES transactions(id),
    cleared_anchor_ledger_id INTEGER REFERENCES supplier_ledger(id),
    is_reversed INTEGER NOT NULL DEFAULT 0 CHECK(is_reversed IN (0, 1)),
    relief_ledger_id INTEGER REFERENCES supplier_ledger(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_omt_owed_shares_live ON omt_owed_shares(tenant_id, is_reversed, cleared_settlement_txn_id);
CREATE INDEX IF NOT EXISTS idx_omt_owed_shares_fs ON omt_owed_shares(tenant_id, financial_service_id);

-- Supplier Purchases (delivery batches for FIFO payment coverage)
CREATE TABLE IF NOT EXISTS supplier_purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  total_usd REAL NOT NULL CHECK(total_usd > 0),
  paid_usd  REAL NOT NULL DEFAULT 0,
  note      TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_supplier_purchases_supplier_id ON supplier_purchases(supplier_id);
CREATE INDEX IF NOT EXISTS idx_supplier_purchases_created_at  ON supplier_purchases(created_at);

-- Maintenance / Repairs
CREATE TABLE IF NOT EXISTS maintenance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    client_id INTEGER,
    client_name TEXT,
    -- Migration v194: the normalised phone typed on the job (kept even when
    -- no client owns it); the jobs list falls back to the client's phone.
    client_phone TEXT DEFAULT NULL,
    device_name TEXT NOT NULL,
    issue_description TEXT,
    cost_usd DECIMAL(10, 2) DEFAULT 0,
    price_usd DECIMAL(10, 2) DEFAULT 0,
    cost_lbp DECIMAL(15, 2) DEFAULT 0,
    price_lbp DECIMAL(15, 2) DEFAULT 0,
    discount_usd DECIMAL(10, 2) DEFAULT 0,
    final_amount_usd DECIMAL(10, 2) DEFAULT 0,
    final_amount_lbp DECIMAL(15, 2) DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    paid_usd DECIMAL(10, 2) DEFAULT 0,
    paid_lbp DECIMAL(15, 2) DEFAULT 0,
    exchange_rate DECIMAL(15, 2),
    status TEXT DEFAULT 'Received',
    paid_by TEXT DEFAULT 'CASH',
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    edited_by TEXT DEFAULT NULL,
    edited_at TEXT DEFAULT NULL,
    is_refunded INTEGER DEFAULT 0,
    refunded_at TEXT DEFAULT NULL,
    -- Migration v170: denormalised sums over maintenance_parts, maintained by
    -- MaintenanceRepository. Parts are priced in USD only (products has no LBP
    -- cost/price columns) -- owner decision 2026-09-07 ('option 4'): an LBP-priced
    -- job bills labour in LBP and parts in USD, with no conversion.
    parts_cost_usd DECIMAL(10, 2) NOT NULL DEFAULT 0,
    parts_price_usd DECIMAL(10, 2) NOT NULL DEFAULT 0,
    -- v206 (LIRA-296): a repair's own warranty (months; end day stamped at
    -- Delivered_Paid from the shop's day) and the claim that opened this job.
    warranty_months INTEGER,
    warranty_until TEXT,
    warranty_claim_id INTEGER REFERENCES warranty_claims(id),
    -- v234 (LIRA-403): the partner switch, same meaning as Custom Services.
    -- NULL = customer; 'FOR' = done for the partner (FOR_MAINTENANCE DEBIT of
    -- the full price at checkout, no counter payment); 'VIA' = an outside
    -- technician does it (THROUGH_MAINTENANCE CREDIT of the labour cost).
    partner_mode TEXT DEFAULT NULL CHECK (partner_mode IS NULL OR partner_mode IN ('FOR', 'VIA')),
    partner_id INTEGER DEFAULT NULL REFERENCES partners(id),
    FOREIGN KEY (client_id) REFERENCES clients(id)
);
CREATE INDEX IF NOT EXISTS idx_maintenance_warranty_claim ON maintenance(tenant_id, warranty_claim_id);

-- Migration v170: parts attached to a maintenance job that decrement stock,
-- mirroring the custom_services/sale_items precedent (migration v152).
-- unit_cost_usd/unit_price_usd are snapshots taken when the part is attached,
-- so a later product price change never re-prices a historical job (same
-- reasoning as sale_items.cost_price_snapshot_usd). stock_restored is the
-- idempotency guard against a refunded-then-deleted job returning stock twice
-- (mirrors stock_batch_consumptions.is_restored).
CREATE TABLE IF NOT EXISTS maintenance_parts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  maintenance_id INTEGER NOT NULL REFERENCES maintenance(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  unit_cost_usd  DECIMAL(10,2) NOT NULL DEFAULT 0,
  unit_price_usd DECIMAL(10,2) NOT NULL DEFAULT 0,
  stock_restored INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_maintenance_parts_tenant_job
  ON maintenance_parts(tenant_id, maintenance_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_parts_tenant_product
  ON maintenance_parts(tenant_id, product_id);

-- Migration v171: status timeline for a maintenance job (Received ->
-- In_Progress -> Ready -> Delivered -> Delivered_Paid); from_status is NULL
-- on a job's first row.
CREATE TABLE IF NOT EXISTS maintenance_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  maintenance_id INTEGER NOT NULL REFERENCES maintenance(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_by INTEGER REFERENCES users(id),
  note TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_maintenance_status_history_tenant_job
  ON maintenance_status_history(tenant_id, maintenance_id, id);

-- Expenses
CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    description TEXT,
    category TEXT,
    expense_type TEXT,
    amount_usd DECIMAL(10, 2),
    amount_lbp DECIMAL(15, 2),
    paid_by_method TEXT DEFAULT 'CASH',
    status TEXT NOT NULL DEFAULT 'active',
    expense_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    note TEXT DEFAULT NULL,
    edited_by TEXT DEFAULT NULL,
    edited_at TEXT DEFAULT NULL,
    is_refunded INTEGER DEFAULT 0,
    refunded_at TEXT DEFAULT NULL,
    -- Migration v166: generic back-link to the PARENT unified transaction's
    -- own source row (mirrors supplier_ledger.source_ref_table/source_ref_id,
    -- migration v136) — lets TransactionRepository cascade-void an
    -- auto-generated expense (e.g. the SMS transfer fee expense) when the
    -- parent transaction (e.g. the recharge) is voided/refunded.
    source_ref_table TEXT DEFAULT NULL,
    source_ref_id INTEGER DEFAULT NULL,
    -- Migration v193 (LIRA-262): an expense recording that the shop USED one
    -- of its own items. item_source is INVENTORY / KATSH / IPICK / WHISH_APP,
    -- item_id is products.id or mobile_service_items.id, item_quantity how
    -- many (all NULL on an ordinary expense). stock_restored is the
    -- idempotency guard so a reversed inventory expense returns its units
    -- exactly once (same role as maintenance_parts.stock_restored).
    item_source TEXT DEFAULT NULL,
    item_id INTEGER DEFAULT NULL,
    item_quantity INTEGER DEFAULT NULL,
    stock_restored INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Mobile Recharges
CREATE TABLE IF NOT EXISTS recharges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    carrier TEXT NOT NULL,
    recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP', 'ALFA_GIFT', 'CREDIT_BUYBACK', 'SHOP_LINE_USE')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
    amount DECIMAL(10, 2) NOT NULL,
    cost DECIMAL(10, 2) NOT NULL DEFAULT 0,
    price DECIMAL(10, 2) NOT NULL DEFAULT 0,
    default_price_to_client REAL DEFAULT NULL,
    currency_code TEXT NOT NULL DEFAULT 'USD',
    paid_by TEXT DEFAULT 'CASH',
    phone_number TEXT,
    client_id INTEGER,
    client_name TEXT,
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_by INTEGER DEFAULT 1,
    edited_by TEXT DEFAULT NULL,
    edited_at TEXT DEFAULT NULL,
    is_refunded INTEGER DEFAULT 0,
    refunded_at TEXT DEFAULT NULL,
    FOREIGN KEY (client_id) REFERENCES clients(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- Exchange Transactions (v30: includes per-leg rate and profit tracking)
CREATE TABLE IF NOT EXISTS exchange_transactions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id        INTEGER REFERENCES tenants(id),
    type             TEXT CHECK(type IN ('BUY', 'SELL')) NOT NULL,
    from_currency    TEXT NOT NULL,
    to_currency      TEXT NOT NULL,
    amount_in        DECIMAL(15, 2) NOT NULL,
    amount_out       DECIMAL(15, 2) NOT NULL,
    rate             DECIMAL(15, 2) NOT NULL,       -- leg1 rate (backward compat)
    base_rate        DECIMAL(15, 2),                -- leg1 market rate (backward compat)
    profit_usd       DECIMAL(15, 2),                -- total profit in USD (backward compat)
    -- Leg tracking (v30+)
    leg1_rate        REAL,                           -- actual rate used for leg 1
    leg1_market_rate REAL,                           -- market rate for leg 1 (audit)
    leg1_profit_usd  REAL,                           -- profit on leg 1
    leg2_rate        REAL,                           -- actual rate for leg 2 (cross-currency only)
    leg2_market_rate REAL,                           -- market rate for leg 2
    leg2_profit_usd  REAL,                           -- profit on leg 2
    via_currency     TEXT,                           -- 'USD' for cross-currency, NULL for direct
    client_name      TEXT,
    note             TEXT,
    created_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_by       INTEGER,
    edited_by        TEXT DEFAULT NULL,
    edited_at        TEXT DEFAULT NULL,
    is_refunded INTEGER DEFAULT 0,
    refunded_at TEXT DEFAULT NULL,
    -- v215 (LIRA-321): the client picked on the Exchange screen (optional;
    -- required when part of the customer's payment goes on their account).
    client_id        INTEGER NULL REFERENCES clients(id)
);

CREATE INDEX IF NOT EXISTS idx_exchange_transactions_tenant_id ON exchange_transactions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_exchange_transactions_client_id ON exchange_transactions(tenant_id, client_id);

-- =============================================================================
-- Exchange Lot Settlement (v156, EXCHANGE_LOT_SETTLEMENT.md Phase 1 — schema only)
-- =============================================================================
-- Cost-basis lot tracking for exotic-currency (non-USD, non-LBP) exchange positions.
-- Nothing reads/writes these tables yet (the FIFO engine is a follow-up change); this
-- block alone is zero behaviour change. See migration v156's description for the full
-- rationale, including why currency_code uses the same composite FK shape as v154/v155
-- (currencies only carries UNIQUE(tenant_id, code), never a unique index on code alone).

-- One row per acquisition: an EXCHANGE_BUY leg, a foreign-currency drawer top-up, or an
-- admin ADJUSTMENT. source_table/source_id are real ownership columns pointing at the row
-- that created the lot (never a metadata_json id list).
CREATE TABLE IF NOT EXISTS exchange_lots (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id      INTEGER REFERENCES tenants(id),
    currency_code  TEXT NOT NULL,
    drawer_name    TEXT NOT NULL DEFAULT 'General',
    source_type    TEXT NOT NULL CHECK(source_type IN ('EXCHANGE_BUY', 'DRAWER_TOPUP', 'ADJUSTMENT')),
    source_table   TEXT,
    source_id      INTEGER,
    original_qty   REAL NOT NULL,
    remaining_qty  REAL NOT NULL,
    unit_cost_usd  REAL NOT NULL,
    acquired_at    DATETIME NOT NULL,
    is_voided      INTEGER NOT NULL DEFAULT 0,
    created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (tenant_id, currency_code) REFERENCES currencies(tenant_id, code)
);

CREATE INDEX IF NOT EXISTS idx_exchange_lots_tenant_id ON exchange_lots(tenant_id);
-- FIFO scan order (id is the tiebreak — acquired_at is only as precise as its stamped
-- datetime and two lots can share one).
CREATE INDEX IF NOT EXISTS idx_exchange_lots_fifo ON exchange_lots(tenant_id, currency_code, acquired_at, id);

-- One row per (lot x consuming SELL event). lot_id is nullable and basis_source='MARKET'
-- marks the uncovered-oversell slice (no lot backing it, basis = that day's stamped
-- market rate).
CREATE TABLE IF NOT EXISTS exchange_lot_settlements (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id          INTEGER REFERENCES tenants(id),
    lot_id             INTEGER REFERENCES exchange_lots(id) ON DELETE SET NULL,
    basis_source       TEXT NOT NULL CHECK(basis_source IN ('LOT', 'MARKET')),
    settled_by_table   TEXT NOT NULL,
    settled_by_id      INTEGER NOT NULL,
    qty                REAL NOT NULL,
    unit_cost_usd      REAL NOT NULL,
    unit_proceeds_usd  REAL NOT NULL,
    profit_usd         REAL NOT NULL,
    is_refunded        INTEGER NOT NULL DEFAULT 0,
    refunded_at        TEXT,
    created_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at         DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_exchange_lot_settlements_tenant_id ON exchange_lot_settlements(tenant_id);
CREATE INDEX IF NOT EXISTS idx_exchange_lot_settlements_lot ON exchange_lot_settlements(tenant_id, lot_id);
CREATE INDEX IF NOT EXISTS idx_exchange_lot_settlements_settled_by ON exchange_lot_settlements(tenant_id, settled_by_table, settled_by_id);

-- Admin-only manual position adjustment (drift correction): add at a stated basis, or
-- write off at zero profit. Moves no money and ties to no unified transaction.
CREATE TABLE IF NOT EXISTS exchange_position_adjustments (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id      INTEGER REFERENCES tenants(id),
    currency_code  TEXT NOT NULL,
    qty            REAL NOT NULL,
    unit_cost_usd  REAL,
    note           TEXT,
    created_by     TEXT,
    created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (tenant_id, currency_code) REFERENCES currencies(tenant_id, code)
);

CREATE INDEX IF NOT EXISTS idx_exchange_position_adjustments_tenant_id ON exchange_position_adjustments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_exchange_position_adjustments_currency ON exchange_position_adjustments(tenant_id, currency_code);

-- Financial Services (OMT, Whish, iPick, Katsh, Wish App, Binance, etc.)
-- v154 (FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 3): `provider` used to be
-- a closed 9-value CHECK; it is now a composite FK (tenant_id, provider) ->
-- service_providers(tenant_id, code) — NOT a bare `REFERENCES service_providers(code)`,
-- which would throw "foreign key mismatch" on every statement against this table (code
-- alone has no UNIQUE index — only (tenant_id, code) does, since multi-tenant seeds the
-- same 9 codes per tenant by design). See migration v154's description for the full
-- rationale and the empirical proof. Membership (does this code actually exist for this
-- tenant?) is validated at the service layer (FinancialService.addTransaction), not by
-- Zod (a pure schema can't check a live table) and not by this FK alone (a typo should
-- surface as a clear error, not a raw SQLITE_CONSTRAINT).
CREATE TABLE IF NOT EXISTS financial_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    provider TEXT NOT NULL,
    service_type TEXT CHECK(service_type IN ('SEND', 'RECEIVE', 'BILL')) NOT NULL,
    amount DECIMAL(10, 2) NOT NULL,
    currency TEXT DEFAULT 'USD' NOT NULL,
    commission DECIMAL(10, 2) DEFAULT 0,
    cost DECIMAL(10, 2) DEFAULT 0,
    price DECIMAL(10, 2) DEFAULT 0,
    paid_by TEXT DEFAULT 'CASH',
    paid_amount REAL DEFAULT NULL,
    paid_currency TEXT DEFAULT NULL,
    client_id INTEGER REFERENCES clients(id),
    client_name TEXT,
    reference_number TEXT,
    phone_number TEXT,
    omt_service_type TEXT CHECK(omt_service_type IN ('INTRA', 'WESTERN_UNION', 'CASH_TO_BUSINESS', 'CASH_TO_GOV', 'OMT_WALLET', 'OMT_CARD', 'OGERO_MECANIQUE', 'ONLINE_BROKERAGE')),
    omt_fee DECIMAL(10, 2) DEFAULT 0,
    whish_fee DECIMAL(10, 2) DEFAULT 0,
    profit_rate DECIMAL(6, 5) DEFAULT NULL,
    pay_fee INTEGER DEFAULT 0,
    payment_method_fee DECIMAL(10, 2) DEFAULT 0,
    payment_method_fee_rate DECIMAL(6, 5) DEFAULT NULL,
    item_key TEXT,
    note TEXT,
    sender_name TEXT,
    sender_phone TEXT,
    receiver_name TEXT,
    receiver_phone TEXT,
    sender_client_id INTEGER REFERENCES clients(id),
    receiver_client_id INTEGER REFERENCES clients(id),
    is_settled INTEGER NOT NULL DEFAULT 1,
    settled_at TEXT,
    settlement_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_by INTEGER,
    edited_by TEXT DEFAULT NULL,
    edited_at TEXT DEFAULT NULL,
    is_refunded INTEGER DEFAULT 0,
    refunded_at TEXT DEFAULT NULL,
    partner_id INTEGER REFERENCES partners(id),
    partner_mode TEXT CHECK(partner_mode IN ('THROUGH', 'FOR')),
    -- v115: 1 = legacy row that booked a per-sale SALE_COST supplier debt
    -- (individually settleable); 0 = prepaid-units model (debt booked at top-up)
    supplier_debt_booked INTEGER NOT NULL DEFAULT 0,
    -- v150 (COMMISSION_AT_SETTLEMENT_PLAN.md D3): per-row cutover flag.
    -- 0 = EMBEDDED (legacy), 1 = AT_SETTLEMENT. The repository's insert path
    -- (FinancialServiceRepository.createTransaction) explicitly stamps this
    -- on every row it writes, gated on `service_type === "BILL" ||
    -- isOmtWhishTransfer(provider, serviceType)` — that explicit stamp is
    -- the ONLY thing that ever writes 1. OMT/WHISH SEND/RECEIVE are born
    -- commission_model = 1 as of commit 43948a35 (2026-08-30 16:39,
    -- LIRA-095 Phase 2's gross-payable flip): their supplier_owed is now
    -- booked GROSS (principal + fee, commission no longer netted out at
    -- creation), so the commission is correctly deferred to settlement
    -- instead of being double-subtracted. Every OTHER service_type/provider
    -- (BINANCE, BOB, app wallets, OTHER) stays commission_model = 0 (legacy
    -- EMBEDDED) — their commission, if any, is realized immediately at
    -- transaction time. This column DEFAULT (used only if a row is ever
    -- inserted without specifying the column) mirrors the migration's own
    -- `ALTER ... DEFAULT 0` — 0 (legacy/safe) matches "no gate matched",
    -- never AT_SETTLEMENT by default.
    commission_model INTEGER NOT NULL DEFAULT 0,
    -- v180 (OWNER_NOTES_2026-09-21.md §2b, D1) — per-row cutover flag, same
    -- precedent as commission_model above: 0 = LEGACY (a RECEIVE's fee nets
    -- out of both the payout and what the shop owes the provider); 1 =
    -- CUTOVER (OMT never takes a fee at all; a Whish fee, if charged, is the
    -- shop's own profit, never a deduction from what Whish owes) — stamped
    -- ONLY by the repository's insert path for new OMT/WHISH RECEIVE rows.
    -- DEFAULT 0 here mirrors the migration's own `ALTER ... DEFAULT 0`.
    receive_fee_model INTEGER NOT NULL DEFAULT 0,
    -- v161 (LIRA-158_COMMISSION_REPORTING_PLAN.md Phase 0) is DATA-ONLY: it
    -- zeroes the stale commission-estimate term already sitting in
    -- transactions.profit_usd/profit_lbp for pre-existing commission_model=1
    -- rows. A fresh install has no pre-existing rows to correct — everything
    -- it inserts goes through the (post-Phase-1) write path directly — so
    -- there is intentionally no fresh-schema/DDL counterpart here.
    FOREIGN KEY (tenant_id, provider) REFERENCES service_providers(tenant_id, code)
);

CREATE INDEX IF NOT EXISTS idx_financial_services_is_settled
  ON financial_services(is_settled);
CREATE INDEX IF NOT EXISTS idx_financial_services_provider_settled
  ON financial_services(provider, is_settled);
CREATE INDEX IF NOT EXISTS idx_financial_services_tenant_id
  ON financial_services(tenant_id);

-- Partners (agents/counterparties for financial service transactions)
-- v155 (FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 4b): `system_association`
-- used to be unconstrained TEXT; it is now a composite FK (tenant_id, system_association)
-- -> service_providers(tenant_id, code) — NOT a bare `REFERENCES service_providers(code)`,
-- for the same "foreign key mismatch" reason documented on financial_services.provider
-- above (service_providers only carries UNIQUE(tenant_id, code)). Stays NULLABLE — a
-- partner legitimately has no system ("None" in the dropdown) — and SQLite's composite-FK
-- NULL semantics exempt any such row from the check entirely. Deleting a provider still
-- named in a partner's system_association is refused by ServiceProviderRepository
-- .deleteProvider with a clear error; this FK is the backstop for any path that skips it.
CREATE TABLE IF NOT EXISTS partners (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    name TEXT NOT NULL,
    phone TEXT,
    notes TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    system_association TEXT DEFAULT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, name),
    FOREIGN KEY (tenant_id, system_association) REFERENCES service_providers(tenant_id, code)
);

-- Partner Ledger (tracks debits/credits per partner)
CREATE TABLE IF NOT EXISTS partner_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    partner_id INTEGER NOT NULL REFERENCES partners(id),
    transaction_type TEXT NOT NULL,
    reference_table TEXT,
    reference_id INTEGER,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    direction TEXT NOT NULL CHECK(direction IN ('DEBIT', 'CREDIT')),
    notes TEXT,
    user_id INTEGER REFERENCES users(id),
    -- v219: SPLIT = paid with more than one method
    settlement_method TEXT CHECK(settlement_method IN ('CASH', 'OMT', 'WHISH', 'BINANCE', 'CLIENT_ACCOUNT', 'SPLIT')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    -- PFT-6: settlement coverage applied FIFO to FOR_% rows (v128)
    covered_amount REAL NOT NULL DEFAULT 0,
    -- v225 (LIRA-346): covered_amount as it stood before v225 (no coverage
    -- row explains it); covered_amount = legacy + active cash-like coverage.
    legacy_covered_amount REAL NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_partner_ledger_partner_id ON partner_ledger(partner_id);
CREATE INDEX IF NOT EXISTS idx_partner_ledger_created_at ON partner_ledger(created_at);
-- v230: the partner-obligation sub-queries (constants/partnerObligation.ts) look
-- partner_ledger up by these four columns on every profit row.
CREATE INDEX IF NOT EXISTS idx_partner_ledger_reference ON partner_ledger(reference_table, reference_id, transaction_type, currency);

-- v225 (LIRA-346): what each partner settlement paid on each partner row
-- (partner_ledger_id = the row group's head), per currency, with the side of
-- the row it consumes. 'Paid so far' = SUM of active (is_reversed = 0) rows;
-- an undo soft-reverses, never deletes.
CREATE TABLE IF NOT EXISTS partner_settlement_coverage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    transaction_id INTEGER REFERENCES transactions(id),
    settlement_ledger_id INTEGER NOT NULL REFERENCES partner_ledger(id),
    partner_ledger_id INTEGER NOT NULL REFERENCES partner_ledger(id),
    partner_id INTEGER NOT NULL REFERENCES partners(id),
    currency TEXT NOT NULL CHECK(currency IN ('USD', 'LBP')),
    side TEXT NOT NULL CHECK(side IN ('DEBIT', 'CREDIT')),
    amount REAL NOT NULL CHECK(amount > 0),
    source TEXT NOT NULL CHECK(source IN ('PAYMENT', 'NETTING', 'WAIVE', 'DISCOUNT', 'RELIEF')),
    closes_row INTEGER NOT NULL DEFAULT 0,
    is_reversed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_psc_head ON partner_settlement_coverage(tenant_id, partner_ledger_id, is_reversed);
CREATE INDEX IF NOT EXISTS idx_psc_settlement ON partner_settlement_coverage(tenant_id, settlement_ledger_id);
CREATE INDEX IF NOT EXISTS idx_psc_transaction ON partner_settlement_coverage(tenant_id, transaction_id);

-- Custom Services (standalone ad-hoc services with cost/price/profit tracking)
CREATE TABLE IF NOT EXISTS custom_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    description TEXT NOT NULL,
    cost_usd DECIMAL(10,2) NOT NULL DEFAULT 0,
    cost_lbp DECIMAL(15,2) NOT NULL DEFAULT 0,
    price_usd DECIMAL(10,2) NOT NULL DEFAULT 0,
    price_lbp DECIMAL(15,2) NOT NULL DEFAULT 0,
    profit_usd DECIMAL(10,2) GENERATED ALWAYS AS (price_usd - cost_usd) STORED,
    profit_lbp DECIMAL(15,2) GENERATED ALWAYS AS (price_lbp - cost_lbp) STORED,
    paid_by TEXT NOT NULL DEFAULT 'CASH',
    status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('pending','completed','voided')),
    client_id INTEGER,
    client_name TEXT,
    phone_number TEXT,
    note TEXT,
    category TEXT DEFAULT NULL,
    created_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    edited_by TEXT DEFAULT NULL,
    edited_at TEXT DEFAULT NULL,
    is_refunded INTEGER DEFAULT 0,
    refunded_at TEXT DEFAULT NULL,
    -- v152: nullable link to the inventory item this service consumed (NULL
    -- for preset/free-text paths). Exactly 1 unit is decremented/restored —
    -- no `quantity` column; the form never lets the operator choose one.
    product_id INTEGER DEFAULT NULL REFERENCES products(id),
    -- v158 (D4.1): 'FOR' = existing For-Partner flow (no payment collected,
    -- full price booked to partner_ledger as a debit); 'VIA' = new
    -- Via-Partner flow (customer pays us normally, we owe the partner the
    -- COST — booked to partner_ledger as transaction_type
    -- 'THROUGH_CUSTOM_SERVICE', a DIFFERENT string on purpose, see the v158
    -- migration description). NULL = neither (today's non-partner service).
    partner_mode TEXT DEFAULT NULL CHECK(partner_mode IN ('FOR', 'VIA')),
    -- v158: unused by this change — reserved for the LIRA-155 fulfillment-
    -- tracking follow-up. No 'CANCELLED' value: cancellation is derived from
    -- is_refunded below, already stamped by the generic refund path.
    fulfillment_status TEXT DEFAULT NULL CHECK(fulfillment_status IN ('ORDERED', 'ISSUED', 'RECEIVED', 'DELIVERED')),
    fulfilled_at TEXT DEFAULT NULL,
    -- v185 (OWNER_NOTES_REMAINING_BUILD.md #16, Route A) — 'IN' (default,
    -- every existing row): the ordinary flow — a walk-in customer pays the
    -- shop, and under partner_mode='VIA' the shop owes the partner the cost.
    -- 'OUT' (only valid with partner_mode='VIA'): a PAYOUT — cash leaves the
    -- General drawer to a local recipient (cost_usd/cost_lbp), and the
    -- partner is booked owing the shop (price_usd/price_lbp, the amount that
    -- "arrived" via the partner) on the SAME THROUGH_CUSTOM_SERVICE ledger,
    -- direction DEBIT instead of CREDIT. See CustomServiceRepository's
    -- isPayout branch. The CHECK constraint lives at the Zod validator layer
    -- (createCustomServiceSchema), not here — see the v185 migration
    -- description for why a table rebuild wasn't used for this column.
    direction TEXT NOT NULL DEFAULT 'IN',
    -- v190 (LIRA-083): work-in-progress lifecycle, separate from `status`
    -- (accounting). Same four-state vocabulary as maintenance.status
    -- ('Received' -> 'In_Progress' -> 'Ready' -> 'Delivered'). CHECK lives
    -- at the Zod validator layer (utils/customServiceWorkStatus.ts /
    -- validators/customService.ts), not here — see the v190 migration
    -- description for why a table rebuild wasn't used for this column. A
    -- fresh install has no pre-existing rows to backfill.
    work_status TEXT NOT NULL DEFAULT 'Received',
    -- v227 (LIRA-360): insurance renewal reminders. insurance_type is one of
    -- COMPULSORY / THIRD_PARTY / COMPULSORY_THIRD_PARTY / DOMESTIC_WORKER /
    -- ALL_RISK / LIFE (checked by createCustomServiceSchema, the list lives in
    -- utils/insuranceRenewal.ts), NULL for every other category.
    -- renewal_dismissed_* = the "Won't renew" mark.
    insurance_type TEXT DEFAULT NULL,
    renewal_dismissed_at TEXT DEFAULT NULL,
    renewal_dismissed_by TEXT DEFAULT NULL,
    FOREIGN KEY (client_id) REFERENCES clients(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_custom_services_tenant_id ON custom_services(tenant_id);

-- Service Presets (reusable templates for digital accounts, repairs, etc.)
CREATE TABLE IF NOT EXISTS service_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'digital_account',
    cost_usd DECIMAL(10,2) NOT NULL DEFAULT 0,
    cost_lbp DECIMAL(15,2) NOT NULL DEFAULT 0,
    price_usd DECIMAL(10,2) NOT NULL DEFAULT 0,
    price_lbp DECIMAL(15,2) NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_service_presets_category ON service_presets(category);
CREATE INDEX IF NOT EXISTS idx_service_presets_active ON service_presets(is_active, sort_order);

-- Default service presets
INSERT OR IGNORE INTO service_presets (tenant_id, name, category, cost_usd, price_usd, sort_order) VALUES
    (1, 'Netflix Premium 1 Month', 'digital_account', 7, 9, 0),
    (1, 'Netflix Standard 1 Month', 'digital_account', 5, 7, 1),
    (1, 'Spotify Premium 1 Month', 'digital_account', 3, 5, 2),
    (1, 'Shahid VIP 1 Month', 'digital_account', 4, 6, 3);

-- Item Costs (saved default costs for frequently-sold items)
CREATE TABLE IF NOT EXISTS item_costs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    provider TEXT NOT NULL,
    category TEXT NOT NULL,
    item_key TEXT NOT NULL,
    cost DECIMAL(10, 2) NOT NULL,
    currency TEXT DEFAULT 'USD' NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(tenant_id, provider, category, item_key, currency)
);

-- Voucher Images (per-item image associations for mobileServices.json items)
-- tenant_id added: each tenant maintains its own image catalog, so
-- (provider, category, item_key) alone could collide across tenants.
CREATE TABLE IF NOT EXISTS voucher_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    provider TEXT NOT NULL,
    category TEXT NOT NULL,
    item_key TEXT NOT NULL,
    image_path TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(tenant_id, provider, category, item_key)
);

-- Mobile Service Items (dynamic catalog — replaces hardcoded mobileServices.ts)
-- tenant_id added: each tenant maintains its own catalog, so
-- (provider, category, subcategory, label) alone could collide across tenants.
CREATE TABLE IF NOT EXISTS mobile_service_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    provider TEXT NOT NULL,
    category TEXT NOT NULL,
    subcategory TEXT NOT NULL,
    label TEXT NOT NULL,
    cost_lbp REAL NOT NULL DEFAULT 0,
    sell_lbp REAL NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    -- v135: structured validity/credits (nullable — most catalog items have
    -- neither; mtc Prepaid vouchers/cards carry one or the other).
    validity_days INTEGER,
    credits REAL,
    -- v140 (LIRA-090): Only Days credit-return split — nullable, an item
    -- without these keeps today's manual returnedCreditsUsd behaviour.
    -- days_cost_lbp: the item's own validity-only cost component (subtracted
    -- from cost_lbp to get the credit's cost). sell_days_lbp: customer price
    -- when only the days are sold. sell_credit_lbp: decision-aid price for
    -- resold recovered credit (§2.4 of TELECOM_DAYS_VALIDITY_PLAN.md).
    days_cost_lbp REAL,
    sell_days_lbp REAL,
    sell_credit_lbp REAL,
    -- v160: per-card override of the returnable credit maximum. NULL = use the
    -- computed maxReturnableCredits(credits), which is the default for every
    -- card. Set only where a customer's own line balance reliably buys one more
    -- half-dollar in the final SMS (the alfa 77.28 card returns 73.5, not 73).
    -- Upward-only and capped at one transfer step above computed; the bound is
    -- enforced by MobileServiceItemService, not by SQL.
    max_returned_credits_usd REAL,
    -- v218 (LIRA-324): USD price pair for Whish App USD mode. NULL = not sold
    -- in USD; a USD-only item has cost_lbp = sell_lbp = 0.
    cost_usd REAL,
    sell_usd REAL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(tenant_id, provider, category, subcategory, label)
);
CREATE INDEX IF NOT EXISTS idx_msi_provider ON mobile_service_items(provider);
CREATE INDEX IF NOT EXISTS idx_msi_provider_category ON mobile_service_items(provider, category);
CREATE INDEX IF NOT EXISTS idx_msi_active ON mobile_service_items(is_active);

-- Carrier Lines (v135 — LIRA W6.a): the shop's own alfa/mtc SIM numbers,
-- tracked for remaining credits + validity expiry. Informational only — no
-- drawer legs, no checkout/closing involvement. Stores the expiry DATE
-- (validity_expires_at); days-remaining is derived at render time so the
-- figure never goes stale.
CREATE TABLE IF NOT EXISTS carrier_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    carrier TEXT NOT NULL CHECK(carrier IN ('alfa', 'mtc')),
    phone_number TEXT NOT NULL,
    label TEXT,
    credits REAL NOT NULL DEFAULT 0,
    validity_expires_at TEXT,
    notes TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    -- v140 (LIRA-090): the line that receives automated Only Days returns
    -- and self-charges by default, per carrier. At most one per
    -- (tenant, carrier) — enforced by the partial unique index below.
    is_primary INTEGER NOT NULL DEFAULT 0,
    -- v184 (#28, LIRA-218): the line's sold-ahead balance. A DAYS sale that
    -- exceeds the line's real remaining days pins the real expiry at today
    -- and banks the shortfall here instead of pushing expiry further
    -- negative (which used to misclassify a sold-ahead line as BURNED). Paid
    -- off 1:1 by the NEXT charge, before any of that charge's days stack
    -- onto the real expiry — see carrierLineValidity.ts's projectValidityExpiry.
    days_owed INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_carrier_lines_carrier ON carrier_lines(carrier);
CREATE INDEX IF NOT EXISTS idx_carrier_lines_tenant_id ON carrier_lines(tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_carrier_lines_one_primary_per_carrier
    ON carrier_lines(tenant_id, carrier)
    WHERE is_primary = 1;

-- Carrier Line Movements (v140 — LIRA-090): the rule-20 reversal owner for
-- every automated carrier_lines credit/validity mutation (Only Days
-- credit-return, self-charge). The generic void/refund path reverses a
-- line's credits/validity by transaction_id instead of leaving it
-- permanently decremented after a void (carrier_lines has no is_refunded
-- column and is absent from TransactionRepository._markSourceRefunded's
-- whitelist).
CREATE TABLE IF NOT EXISTS carrier_line_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    carrier_line_id INTEGER NOT NULL,
    transaction_id INTEGER,
    credits_delta REAL NOT NULL DEFAULT 0,
    validity_days_delta INTEGER NOT NULL DEFAULT 0,
    -- v141 (LIRA-090 M2 fix): the line's validity_expires_at exactly as it
    -- stood immediately BEFORE this movement's mutation. reverseMovement
    -- restores this verbatim instead of re-deriving a date via day-math,
    -- which cannot correctly undo the "already-expired extends from today"
    -- extension rule on reversal.
    previous_validity_expires_at TEXT,
    -- v184 (#28, LIRA-218): the days_owed rule-20 snapshot pair, same shape
    -- as previous_validity_expires_at above. days_owed_delta is the exact
    -- (never lossy — days_owed has no grace/ceiling rule) change this
    -- movement applied; reverseMovement undoes it by pure arithmetic for
    -- BOTH a sell (banked owed) and a charge (paid-off owed). previous_days_owed
    -- is carried for symmetry/audit but is not what reversal keys off.
    days_owed_delta INTEGER NOT NULL DEFAULT 0,
    previous_days_owed INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL,
    is_reversed INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (carrier_line_id) REFERENCES carrier_lines(id) ON DELETE CASCADE,
    FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_carrier_line_movements_tenant_id ON carrier_line_movements(tenant_id);
CREATE INDEX IF NOT EXISTS idx_carrier_line_movements_carrier_line_id ON carrier_line_movements(carrier_line_id);
CREATE INDEX IF NOT EXISTS idx_carrier_line_movements_transaction_id ON carrier_line_movements(transaction_id);

-- Carrier Line Owed Deliveries (v184 — #28, LIRA-218): the "days still to
-- send" list. One row per DAYS sale that sold ahead of the line's real
-- remaining days (days_owed > 0 was banked for it) — the sale itself was
-- already recorded once (the DAYS recharge transaction, linked by
-- transaction_id); this row tracks ONLY that delivery is still owed to the
-- customer, until the operator marks it sent once the line is recharged.
-- `Mark sent` (CarrierLineOwedDeliveryRepository.markSent) flips status to
-- 'SENT' and stamps sent_at/sent_by — it never books a second sale, a second
-- charge, or touches carrier_lines.days_owed (that balance is settled purely
-- by the NEXT charge's owed-payoff, independently of this operational
-- checklist).
CREATE TABLE IF NOT EXISTS carrier_line_owed_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    carrier_line_id INTEGER NOT NULL,
    transaction_id INTEGER,
    client_id INTEGER,
    client_name TEXT,
    days_owed INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT')),
    sent_at DATETIME,
    sent_by INTEGER REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (carrier_line_id) REFERENCES carrier_lines(id) ON DELETE CASCADE,
    FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL,
    FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_carrier_line_owed_deliveries_tenant_id ON carrier_line_owed_deliveries(tenant_id);
CREATE INDEX IF NOT EXISTS idx_carrier_line_owed_deliveries_carrier_line_id ON carrier_line_owed_deliveries(carrier_line_id);
CREATE INDEX IF NOT EXISTS idx_carrier_line_owed_deliveries_status ON carrier_line_owed_deliveries(status);

-- =============================================================================
-- 4. Financial Management (Drawers & Closings)
-- =============================================================================

-- Payments (Multi-method tracking)
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  transaction_id INTEGER,
  session_id INTEGER,
  method TEXT NOT NULL,
  drawer_name TEXT NOT NULL,
  currency_code TEXT NOT NULL,
  amount REAL NOT NULL,
  -- LIRA-400 (v233): the payment-method fee inside `amount` (0 = none)
  fee_amount REAL NOT NULL DEFAULT 0,
  note TEXT,
  created_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id),
  FOREIGN KEY (transaction_id) REFERENCES transactions(id),
  FOREIGN KEY (session_id) REFERENCES customer_sessions(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_tenant_id ON payments(tenant_id);

-- Drawer Balances (Running totals)
CREATE TABLE IF NOT EXISTS drawer_balances (
  tenant_id INTEGER REFERENCES tenants(id),
  drawer_name TEXT NOT NULL,
  currency_code TEXT NOT NULL,
  balance REAL NOT NULL DEFAULT 0,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, drawer_name, currency_code)
);

-- Seed Initial Drawer Balances
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'General', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'General', 'LBP', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'OMT_System', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'OMT_System', 'LBP', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'OMT_App', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'OMT_App', 'LBP', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'Whish_App', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'Whish_App', 'LBP', 0);
-- Binance holds crypto (USDT), so its drawer is denominated in USDT, not USD.
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'Binance', 'USDT', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'MTC', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'Alfa', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'iPick', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'iPick', 'LBP', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'Katsh', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'Katsh', 'LBP', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'Whish_System', 'USD', 0);
INSERT OR IGNORE INTO drawer_balances (tenant_id, drawer_name, currency_code, balance) VALUES (1, 'Whish_System', 'LBP', 0);

-- Drawer Top-ups
CREATE TABLE IF NOT EXISTS drawer_topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  amount_usd REAL DEFAULT 0,
  amount_lbp REAL DEFAULT 0,
  notes TEXT,
  source_drawer TEXT DEFAULT NULL,
  created_by INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- Drawer Cash-Outs (v137): the owner pulls physical cash OUT of the General
-- drawer for a reason that is neither a business expense (no `expenses` row,
-- so net_profit never moves) nor a drawer-to-drawer transfer. Mirrors
-- drawer_topups with the sign flipped — see DrawerCashoutRepository.
CREATE TABLE IF NOT EXISTS drawer_cashouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  amount_usd REAL DEFAULT 0,
  amount_lbp REAL DEFAULT 0,
  notes TEXT NOT NULL,
  created_by INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_drawer_cashouts_tenant_id ON drawer_cashouts(tenant_id);
CREATE INDEX IF NOT EXISTS idx_drawer_cashouts_created_at ON drawer_cashouts(created_at);

-- Wallet Exchanges (v138): convert a provider wallet's OWN USD balance to LBP
-- or vice versa (OMT_App / Whish_App drawer only, never General) at an
-- operator-entered rate — see WalletExchangeRepository.
CREATE TABLE IF NOT EXISTS wallet_exchanges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  drawer_name TEXT NOT NULL CHECK (drawer_name IN ('OMT_App', 'Whish_App')),
  from_currency TEXT NOT NULL CHECK (from_currency IN ('USD', 'LBP')),
  to_currency TEXT NOT NULL CHECK (to_currency IN ('USD', 'LBP')),
  amount_in REAL NOT NULL,
  amount_out REAL NOT NULL,
  rate REAL NOT NULL,
  note TEXT,
  created_by INTEGER,
  is_refunded INTEGER DEFAULT 0,
  refunded_at TEXT DEFAULT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_wallet_exchanges_tenant_id ON wallet_exchanges(tenant_id);
CREATE INDEX IF NOT EXISTS idx_wallet_exchanges_created_at ON wallet_exchanges(created_at);

-- Drawer Transfers (v140, rebuilt from v139's system_float_topups): a
-- generic, reversible cash move between any two of the shop's own drawers —
-- General <-> the primary cash drawer (OMT_System / Whish_System, whichever
-- is primary per shop_base_system) is the pair the UI exposes, both
-- directions legal (Primary Cash Drawer plan §8.6). OMT_System/Whish_System
-- are no longer a spendable float held inside the provider's system — they
-- ARE the physical cash drawer at the counter, countable at closing like any
-- cash box (plan §1). No CHECK on from_drawer/to_drawer: SQLite cannot ALTER
-- a CHECK, and the old system_float_topups.target_drawer CHECK forbade the
-- PCD->General direction this feature adds. Own is_refunded/refunded_at,
-- reversible via the generic void/refund path — see
-- DrawerTopUpRepository.transferBetweenDrawers.
CREATE TABLE IF NOT EXISTS drawer_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  from_drawer TEXT NOT NULL,
  to_drawer TEXT NOT NULL,
  amount_usd REAL NOT NULL DEFAULT 0,
  amount_lbp REAL NOT NULL DEFAULT 0,
  notes TEXT,
  created_by INTEGER,
  is_refunded INTEGER DEFAULT 0,
  refunded_at TEXT DEFAULT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_drawer_transfers_tenant_id ON drawer_transfers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_drawer_transfers_created_at ON drawer_transfers(created_at);

-- Daily Closings
CREATE TABLE IF NOT EXISTS daily_closings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    closing_date DATE,
    drawer_name TEXT,
    opening_balance_usd DECIMAL(15, 2),
    opening_balance_lbp DECIMAL(15, 2),
    physical_usd DECIMAL(15, 2),
    physical_lbp DECIMAL(15, 2),
    physical_eur DECIMAL(15, 2),
    system_expected_usd DECIMAL(15, 2),
    system_expected_lbp DECIMAL(15, 2),
    variance_usd DECIMAL(15, 2),
    notes TEXT,
    report_path TEXT,
    created_by INTEGER,
    updated_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id),
    FOREIGN KEY (updated_by) REFERENCES users(id)
);

-- Daily Closing Amounts (Detailed Breakdown)
-- NOTE: no rebuild needed — UNIQUE already includes closing_id, which is
-- globally unique (daily_closings.id), so no cross-tenant collision is
-- possible. tenant_id is just an added column here.
CREATE TABLE IF NOT EXISTS daily_closing_amounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    closing_id INTEGER NOT NULL,
    drawer_name TEXT NOT NULL,
    currency_code TEXT NOT NULL,
    opening_amount REAL DEFAULT 0,
    physical_amount REAL DEFAULT 0,
    UNIQUE(closing_id, drawer_name, currency_code),
    FOREIGN KEY (closing_id) REFERENCES daily_closings(id)
);

-- Daily Closing Carrier Lines (v148 — carrier-lines-validity Phase 3, D2)
-- Per-line credits + validity-expiry snapshot for a checkpoint. The
-- daily_closing_amounts grain above has nowhere to store a DATE and nowhere
-- to store a per-line breakdown, so the SIM count lives here.
-- expected_* are read off carrier_lines server-side at count time (never
-- trusted from the client); counted_* are what the operator entered.
-- Credits are deliberately duplicated with daily_closing_amounts' provider
-- USD row — createCheckpoint writes both from ONE value (the post-count
-- getCarrierCreditsSum, §0.1) and a core test asserts they agree.
-- Both FKs CASCADE: a CHECKPOINT transaction is non-reversible by design
-- (rule 20), so these rows have a cascade owner rather than a reversal owner.
CREATE TABLE IF NOT EXISTS daily_closing_carrier_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    closing_id INTEGER NOT NULL REFERENCES daily_closings(id) ON DELETE CASCADE,
    carrier_line_id INTEGER NOT NULL REFERENCES carrier_lines(id) ON DELETE CASCADE,
    expected_credits REAL NOT NULL DEFAULT 0,
    counted_credits REAL NOT NULL DEFAULT 0,
    expected_expires_at TEXT,
    counted_expires_at TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(closing_id, carrier_line_id)
);
CREATE INDEX IF NOT EXISTS idx_dccl_tenant_id ON daily_closing_carrier_lines(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dccl_closing_id ON daily_closing_carrier_lines(closing_id);

-- Checkpoint open differences (v222, LIRA-335). One row per checkpoint,
-- drawer and currency the checkpoint corrected: amount is the posted delta
-- (> 0 Over, < 0 Short); closed_at / closed_by record the owner's Close.
-- A resolution row links the back-timed transaction carrying the
-- CHECKPOINT_RESOLUTION offset leg to the difference; it counts while that
-- transaction is not VOIDED. Neither table has a reversal owner of its own:
-- a difference belongs to its (non-reversible) checkpoint, and a resolution
-- goes inactive when its transaction is voided.
CREATE TABLE IF NOT EXISTS checkpoint_differences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    closing_id INTEGER NOT NULL REFERENCES daily_closings(id),
    drawer_name TEXT NOT NULL,
    currency_code TEXT NOT NULL,
    amount REAL NOT NULL,
    closed_at TEXT NULL,
    closed_by INTEGER NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cpd_closing_drawer_currency ON checkpoint_differences(tenant_id, closing_id, drawer_name, currency_code);
CREATE INDEX IF NOT EXISTS idx_cpd_drawer_currency ON checkpoint_differences(tenant_id, drawer_name, currency_code);
CREATE TABLE IF NOT EXISTS checkpoint_difference_resolutions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    difference_id INTEGER NOT NULL REFERENCES checkpoint_differences(id),
    transaction_id INTEGER NOT NULL REFERENCES transactions(id),
    amount REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cpdr_difference ON checkpoint_difference_resolutions(tenant_id, difference_id);
CREATE INDEX IF NOT EXISTS idx_cpdr_transaction ON checkpoint_difference_resolutions(tenant_id, transaction_id);

-- =============================================================================
-- 5. Sync & Infrastructure
-- =============================================================================

-- Sync Queue
CREATE TABLE IF NOT EXISTS sync_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT,
    record_id INTEGER,
    action_type TEXT,
    payload_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Sync Errors
CREATE TABLE IF NOT EXISTS sync_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint TEXT,
    payload_json TEXT,
    error TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 6. Performance Indexes
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_sales_status_created_at ON sales(status, created_at);
CREATE INDEX IF NOT EXISTS idx_sales_client_id_created_at ON sales(client_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_product_id ON sale_items(product_id);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
CREATE INDEX IF NOT EXISTS idx_products_is_active ON products(is_active);
CREATE INDEX IF NOT EXISTS idx_debt_ledger_client_id_created_at ON debt_ledger(client_id, created_at);
CREATE INDEX IF NOT EXISTS idx_debt_ledger_transaction_type_created_at ON debt_ledger(transaction_type, created_at);
CREATE INDEX IF NOT EXISTS idx_expenses_expense_date ON expenses(expense_date);
CREATE INDEX IF NOT EXISTS idx_maintenance_status_created_at ON maintenance(status, created_at);
CREATE INDEX IF NOT EXISTS idx_exchange_transactions_created_at ON exchange_transactions(created_at);
CREATE INDEX IF NOT EXISTS idx_financial_services_provider_type_created_at ON financial_services(provider, service_type, created_at);
CREATE INDEX IF NOT EXISTS idx_financial_services_created_at ON financial_services(created_at);
CREATE INDEX IF NOT EXISTS idx_financial_services_paid_by ON financial_services(paid_by);
CREATE INDEX IF NOT EXISTS idx_financial_services_client_id ON financial_services(client_id);
CREATE INDEX IF NOT EXISTS idx_custom_services_created_at ON custom_services(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_custom_services_client_id ON custom_services(client_id);
CREATE INDEX IF NOT EXISTS idx_daily_closings_date ON daily_closings(closing_date);
CREATE INDEX IF NOT EXISTS idx_daily_closings_drawer_id ON daily_closings(drawer_name, id DESC);
CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
CREATE INDEX IF NOT EXISTS idx_payments_drawer_currency ON payments(drawer_name, currency_code, created_at);
CREATE INDEX IF NOT EXISTS idx_payments_session_id ON payments(session_id);
-- v233 (LIRA-400): the Profits fee line reads only fee-carrying legs.
CREATE INDEX IF NOT EXISTS idx_payments_fee ON payments(tenant_id, transaction_id) WHERE fee_amount > 0;
CREATE INDEX IF NOT EXISTS idx_drawer_balances_drawer ON drawer_balances(drawer_name);
CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
CREATE INDEX IF NOT EXISTS idx_supplier_ledger_source_ref ON supplier_ledger(source_ref_table, source_ref_id);
-- v176 (LIRA-187): OMT open-credit account link + settlement-queue column.
CREATE INDEX IF NOT EXISTS idx_suppliers_account_supplier_id ON suppliers(account_supplier_id);
CREATE INDEX IF NOT EXISTS idx_supplier_ledger_settlement_id ON supplier_ledger(settlement_id);

-- Supplier Stock Intake (v164) — FIFO cost batches. A stock intake with a supplier writes ONE
-- supplier_ledger 'STOCK_INTAKE' row and the balance becomes the ledger sum ONLY (sales/refunds/
-- deletes/cost edits never touch it); the batch created here is the FIFO cost source a sale draws
-- from, stamping its weighted cost onto sale_items.cost_price_snapshot_usd. books_debt=0 marks the
-- owner's per-entry "old stock" checkbox (creates the batch, skips the ledger row) and the opening-
-- stock backfill (is_opening=1) that migration v164 ran once over pre-existing inventory.
CREATE TABLE IF NOT EXISTS product_stock_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  supplier_id INTEGER REFERENCES suppliers(id),      -- NULL = no supplier / opening stock
  quantity INTEGER NOT NULL CHECK(quantity > 0),     -- units received
  quantity_remaining INTEGER NOT NULL CHECK(quantity_remaining >= 0),
  unit_cost_usd DECIMAL(10,2) NOT NULL DEFAULT 0,
  books_debt INTEGER NOT NULL DEFAULT 0,             -- 1 = a supplier_ledger row was written
  ledger_entry_id INTEGER REFERENCES supplier_ledger(id),
  transaction_id INTEGER REFERENCES transactions(id),
  is_opening INTEGER NOT NULL DEFAULT 0,             -- 1 = backfilled pre-existing stock (D11)
  created_by INTEGER REFERENCES users(id),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_product_stock_batches_tenant_product_id ON product_stock_batches(tenant_id, product_id, id);
CREATE INDEX IF NOT EXISTS idx_product_stock_batches_tenant_supplier ON product_stock_batches(tenant_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_product_stock_batches_tenant_transaction ON product_stock_batches(tenant_id, transaction_id);

-- Per-sale FIFO draw-down audit trail for product_stock_batches; a refund gives units back
-- (NEWEST consumption first) via is_restored rather than deleting the row.
-- sale_item_id / custom_service_id are sibling owner columns, exactly one populated per row:
-- a custom service backed by inventory also draws down a batch, but its id cannot be stored
-- in sale_item_id without violating that column's own FK to sale_items — and voiding the
-- service needs a real way back to its consumption rows to restore the unit. A single
-- polymorphic owner_id + type column was rejected in favor of one real FK per source: only a
-- real FOREIGN KEY lets SQLite itself enforce (and ON DELETE SET NULL clean up) the link,
-- which a type-tagged owner_id cannot.
CREATE TABLE IF NOT EXISTS stock_batch_consumptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER REFERENCES tenants(id),
  batch_id INTEGER NOT NULL REFERENCES product_stock_batches(id),
  sale_item_id INTEGER REFERENCES sale_items(id) ON DELETE SET NULL,
  custom_service_id INTEGER REFERENCES custom_services(id) ON DELETE SET NULL,
  -- Migration v170: traces a part consumption back to the maintenance job that
  -- caused it, same shape as sale_item_id/custom_service_id above.
  maintenance_part_id INTEGER REFERENCES maintenance_parts(id) ON DELETE SET NULL,
  -- Migration v193 (LIRA-262): traces a consumption back to the "shop used
  -- its own stock" expense that caused it (reason stays 'ADJUSTMENT').
  expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  unit_cost_usd DECIMAL(10,2) NOT NULL,
  reason TEXT NOT NULL DEFAULT 'SALE' CHECK(reason IN ('SALE','ADJUSTMENT','SERVICE')),
  is_restored INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  -- v206 (LIRA-296): a replacement unit consumed under a warranty claim.
  warranty_claim_id INTEGER REFERENCES warranty_claims(id)
);
CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_warranty_claim ON stock_batch_consumptions(tenant_id, warranty_claim_id);
CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_sale_item ON stock_batch_consumptions(tenant_id, sale_item_id);
CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_custom_service ON stock_batch_consumptions(tenant_id, custom_service_id);
CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_maint_part ON stock_batch_consumptions(tenant_id, maintenance_part_id);
CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_expense ON stock_batch_consumptions(tenant_id, expense_id);
CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_batch ON stock_batch_consumptions(tenant_id, batch_id);

-- Multi-tenancy indexes (high-volume tables)
CREATE INDEX IF NOT EXISTS idx_sales_tenant_id ON sales(tenant_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_tenant_id ON maintenance(tenant_id);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant_id ON expenses(tenant_id);
CREATE INDEX IF NOT EXISTS idx_recharges_tenant_id ON recharges(tenant_id);

-- ============================================================================
-- ADDITIONAL INDEXES (Added 2026-02-14)
-- ============================================================================

-- Client indexes
CREATE INDEX IF NOT EXISTS idx_clients_full_name ON clients(full_name COLLATE NOCASE);

-- Product indexes
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_products_status ON products(status);
CREATE INDEX IF NOT EXISTS idx_products_active_category ON products(is_active, category);
CREATE INDEX IF NOT EXISTS idx_products_active_status ON products(is_active, status);

-- Expense indexes
CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category);
CREATE INDEX IF NOT EXISTS idx_expenses_type ON expenses(expense_type);
CREATE INDEX IF NOT EXISTS idx_expenses_date_category ON expenses(expense_date, category);
CREATE INDEX IF NOT EXISTS idx_expenses_type_date ON expenses(expense_type, expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_source_ref ON expenses(source_ref_table, source_ref_id);

-- Maintenance indexes
CREATE INDEX IF NOT EXISTS idx_maintenance_client_id ON maintenance(client_id);

-- Sales indexes
CREATE INDEX IF NOT EXISTS idx_sales_drawer_name ON sales(drawer_name);
CREATE INDEX IF NOT EXISTS idx_sales_status_drawer ON sales(status, drawer_name);

-- =============================================================================
-- 8. Modules System
-- =============================================================================

-- Modules (sidebar navigation items, toggleable features)
-- NOTE: key's primary key became (tenant_id, key) — every tenant seeds the
-- same module keys, so the key alone is no longer globally unique.
CREATE TABLE IF NOT EXISTS modules (
    tenant_id   INTEGER REFERENCES tenants(id),
    key         TEXT NOT NULL,                   -- e.g. 'pos', 'omt_whish'
    label       TEXT NOT NULL,                   -- Display name: 'Point of Sale'
    icon        TEXT NOT NULL DEFAULT '',         -- Lucide icon name: 'ShoppingCart'
    route       TEXT NOT NULL,                   -- React Router path: '/pos'
    sort_order  INTEGER NOT NULL DEFAULT 0,      -- Sidebar display order
    is_enabled  INTEGER NOT NULL DEFAULT 1,      -- 1 = visible in sidebar, 0 = hidden
    admin_only  INTEGER NOT NULL DEFAULT 0,      -- 1 = only admins see this module
    is_system   INTEGER NOT NULL DEFAULT 0,      -- 1 = cannot be disabled
    PRIMARY KEY (tenant_id, key)
);

-- System modules (always visible, not toggleable)
INSERT OR IGNORE INTO modules (tenant_id, key, label, icon, route, sort_order, is_enabled, admin_only, is_system) VALUES
  (1, 'dashboard',  'Dashboard',  'LayoutDashboard', '/',          0,  1, 0, 1),
  (1, 'closing',    'Closing',    'SquareActivity',  '',          99,  1, 1, 1),
  -- v178 (LIRA-198, owner note #2): admin_only flipped 1 -> 0 so staff see
  -- the Audit & Transactions nav entry. '/audit' is already a plain
  -- ProtectedRoute and has no other entry point in the frontend, so this row
  -- IS the way in. The per-channel role checks in auditHandlers.ts /
  -- backend/src/api/audit.ts are a separate, independent gate.
  (1, 'audit',      'Audit & Transactions', 'Shield', '/audit',   97,  1, 0, 1),
  (1, 'settings',   'Settings',   'Settings',        '/settings', 100, 1, 1, 1);

-- Toggleable modules (can be enabled/disabled from Settings > Modules)
INSERT OR IGNORE INTO modules (tenant_id, key, label, icon, route, sort_order, is_enabled, admin_only, is_system) VALUES
  (1, 'pos',         'Point of Sale','ShoppingCart',  '/pos',           1,  1, 0, 0),
  (1, 'debts',       'Accounts',     'BookOpen',      '/debts',         2,  1, 0, 0),
  (1, 'inventory',   'Inventory',    'Package',       '/products',      3,  1, 0, 0),
  (1, 'clients',     'Clients',      'Users',         '/clients',       4,  1, 0, 0),
  (1, 'exchange',    'Exchange',     'RefreshCw',     '/exchange',      5,  1, 0, 0),
  (1, 'omt_whish',   'OMT/Whish',   'Send',          '/omt-whish',     6,  1, 0, 0),
  (1, 'recharge',    'MTC/Alfa',     'Smartphone',    '/recharge',      7,  0, 0, 0),
  (1, 'expenses',    'Expenses',     'Banknote',      '/expenses',      8,  1, 0, 0),
  (1, 'maintenance', 'Maintenance',  'Wrench',        '/maintenance',   9,  1, 0, 0),
  (1, 'binance',     'Binance',      'Bitcoin',       '/recharge',     10,  0, 0, 0),
  (1, 'ipec_katch',  'iPick/Katsh',  'Zap',           '/recharge',     11,  0, 0, 0),
  (1, 'custom_services','Services', 'Briefcase',     '/custom-services',12, 1, 0, 0),
  -- v163 (PROFITS_GATE frozen contract): admin_only flipped 1 -> 0. The page
  -- is now visible to BOTH roles and gated by a per-page password
  -- (ProfitsAccessService) instead of by role — admin included, "everyone
  -- types it". See packages/core/src/constants/profitsAccess.ts.
  (1, 'profits',        'Profits',  'TrendingUp',    '/profits',        13, 1, 0, 0),
  (1, 'customer_sessions','Sessions','UserCheck',    '/customer-sessions',14, 1, 0, 0),
  (1, 'partners',       'Partners', 'Handshake',     '/partners',       15, 1, 0, 0),
  (1, 'loto',           'Loto',     'Ticket',        '/loto',           16, 1, 0, 0),
  (1, 'suppliers',      'Suppliers','Truck',         '/suppliers',      17, 1, 0, 0),
  (1, 'vouchers',       'Vouchers', 'Gift',          '/vouchers',       18, 1, 0, 0);

-- Currency–Module junction (which currencies are allowed in which modules)
-- NOTE: composite FKs — both currencies.code and modules.key lost their
-- standalone uniqueness (both became tenant-scoped), so the parent key for
-- each FK must include tenant_id too.
CREATE TABLE IF NOT EXISTS currency_modules (
    tenant_id     INTEGER REFERENCES tenants(id),
    currency_code TEXT NOT NULL,
    module_key    TEXT NOT NULL,
    PRIMARY KEY (tenant_id, currency_code, module_key),
    FOREIGN KEY (tenant_id, currency_code) REFERENCES currencies(tenant_id, code) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, module_key)    REFERENCES modules(tenant_id, key)     ON DELETE CASCADE
);

-- USD: enabled for all financial modules
INSERT OR IGNORE INTO currency_modules (tenant_id, currency_code, module_key) VALUES
  (1, 'USD', 'pos'), (1, 'USD', 'debts'), (1, 'USD', 'exchange'),
  (1, 'USD', 'omt_whish'), (1, 'USD', 'recharge'), (1, 'USD', 'expenses'),
  (1, 'USD', 'maintenance'), (1, 'USD', 'binance'), (1, 'USD', 'ipec_katch'),
  (1, 'USD', 'custom_services'), (1, 'USD', 'closing'), (1, 'USD', 'loto'),
  (1, 'USD', 'vouchers');

-- LBP: enabled for most modules except OMT/Whish, Binance
INSERT OR IGNORE INTO currency_modules (tenant_id, currency_code, module_key) VALUES
  (1, 'LBP', 'pos'), (1, 'LBP', 'debts'), (1, 'LBP', 'exchange'),
  (1, 'LBP', 'expenses'), (1, 'LBP', 'maintenance'), (1, 'LBP', 'ipec_katch'),
  (1, 'LBP', 'custom_services'), (1, 'LBP', 'recharge'), (1, 'LBP', 'closing'),
  (1, 'LBP', 'loto');

-- EUR: exchange only (by default)
INSERT OR IGNORE INTO currency_modules (tenant_id, currency_code, module_key) VALUES
  (1, 'EUR', 'exchange');

-- Currency–Drawer junction (which currencies are shown per drawer)
CREATE TABLE IF NOT EXISTS currency_drawers (
    tenant_id     INTEGER REFERENCES tenants(id),
    currency_code TEXT NOT NULL,
    drawer_name   TEXT NOT NULL,
    PRIMARY KEY (tenant_id, currency_code, drawer_name),
    FOREIGN KEY (tenant_id, currency_code) REFERENCES currencies(tenant_id, code) ON DELETE CASCADE
);

-- Seed drawer-currency mappings (matches drawer_balances seed data)
INSERT OR IGNORE INTO currency_drawers (tenant_id, currency_code, drawer_name) VALUES
  (1, 'USD', 'General'),    (1, 'LBP', 'General'),
  (1, 'USD', 'OMT_System'), (1, 'LBP', 'OMT_System'),
  (1, 'USD', 'OMT_App'),    (1, 'LBP', 'OMT_App'),
  (1, 'USD', 'Whish_App'),  (1, 'LBP', 'Whish_App'),
  (1, 'USDT', 'Binance'),
  (1, 'USD', 'MTC'),
  (1, 'USD', 'Alfa'),
  (1, 'USD', 'iPick'),       (1, 'LBP', 'iPick'),
  (1, 'USD', 'Katsh'),       (1, 'LBP', 'Katsh'),
  (1, 'USD', 'Whish_System'), (1, 'LBP', 'Whish_System');

-- Debt ledger indexes
CREATE INDEX IF NOT EXISTS idx_debt_ledger_client_type ON debt_ledger(client_id, transaction_type);
CREATE INDEX IF NOT EXISTS idx_debt_ledger_due_date ON debt_ledger(due_date);
CREATE INDEX IF NOT EXISTS idx_debt_ledger_session_id ON debt_ledger(session_id);

-- =============================================================================
-- 9. Payment Methods
-- =============================================================================

CREATE TABLE IF NOT EXISTS payment_methods (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id      INTEGER REFERENCES tenants(id),
    code           TEXT NOT NULL,                   -- e.g. 'CASH', 'OMT', 'WHISH'
    label          TEXT NOT NULL,                   -- Display name: 'Cash', 'OMT Wallet'
    drawer_name    TEXT NOT NULL,                   -- Which drawer this method affects
    affects_drawer INTEGER NOT NULL DEFAULT 1,      -- 0 = no drawer impact (e.g. CUSTOMER_ACCOUNT)
    sort_order     INTEGER NOT NULL DEFAULT 0,
    is_active      INTEGER NOT NULL DEFAULT 1,
    is_system      INTEGER NOT NULL DEFAULT 0,      -- 1 = cannot be deleted (CASH, CUSTOMER_ACCOUNT)
    created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, code)
);

-- Seed default payment methods
INSERT OR IGNORE INTO payment_methods (tenant_id, code, label, drawer_name, affects_drawer, sort_order, is_system, is_active) VALUES
  (1, 'CASH',             'Cash',                'General',   1, 0, 1, 1),
  (1, 'OMT',              'OMT Wallet',          'OMT_App',   1, 1, 0, 1),
  (1, 'WHISH',            'Whish Wallet',        'Whish_App', 1, 2, 0, 1),
  (1, 'BINANCE',          'Binance',             'Binance',   1, 3, 0, 1),
  (1, 'CUSTOMER_ACCOUNT', 'Customer Account',    'General',   0, 4, 1, 1),
  (1, 'GIFT_CARD',        'Gift Card / Voucher', 'General',   0, 5, 1, 1);

-- =============================================================================
-- 9b. Service Providers (FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 1)
-- =============================================================================
-- Provider-taxonomy config table, mirroring `payment_methods` above exactly.
-- Nothing reads this table yet (see migration v153 / ServiceProviderRepository)
-- — phase 2 points FinancialServiceRepository.mapDrawerName at it, keeping the
-- current hardcoded switch as the offline fallback.

CREATE TABLE IF NOT EXISTS service_providers (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id          INTEGER REFERENCES tenants(id),
    code               TEXT NOT NULL,                   -- e.g. 'OMT', 'WHISH', 'iPick'
    label              TEXT NOT NULL,                   -- Display name: 'OMT', 'iPick'
    drawer_name        TEXT NOT NULL,                   -- Which drawer this provider's cash lands in
    is_system_provider INTEGER NOT NULL DEFAULT 0,      -- 1 = OMT/WHISH (system-association eligible, PCD routing)
    is_active          INTEGER NOT NULL DEFAULT 1,
    is_system          INTEGER NOT NULL DEFAULT 0,      -- 1 = cannot be deleted (the 9 built-in codes)
    sort_order         INTEGER NOT NULL DEFAULT 0,
    created_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, code)
);

CREATE INDEX IF NOT EXISTS idx_service_providers_tenant_id ON service_providers(tenant_id);

-- Seed default service providers — drawer names match
-- FinancialServiceRepository.mapDrawerName's hardcoded switch byte-for-byte.
INSERT OR IGNORE INTO service_providers (tenant_id, code, label, drawer_name, is_system_provider, is_active, is_system, sort_order) VALUES
  (1, 'OMT',       'OMT',       'OMT_System',   1, 1, 1, 0),
  (1, 'WHISH',     'Whish',     'Whish_System', 1, 1, 1, 1),
  (1, 'BOB',       'BOB',       'General',      0, 1, 1, 2),
  (1, 'OTHER',     'Other',     'General',      0, 1, 1, 3),
  (1, 'iPick',     'iPick',     'iPick',        0, 1, 1, 4),
  (1, 'Katsh',     'Katsh',     'Katsh',        0, 1, 1, 5),
  (1, 'WHISH_APP', 'Whish App', 'Whish_App',    0, 1, 1, 6),
  (1, 'OMT_APP',   'OMT App',   'OMT_App',      0, 1, 1, 7),
  (1, 'BINANCE',   'Binance',   'Binance',      0, 1, 1, 8);

-- Seed system suppliers (linked to modules).
-- LIRA-112 (D12): iPick earns the shop no commission at all
-- (commission_eligible = 0); Katsh earns 20,000 LBP per bill, entered via
-- RATE mode at settlement. OMT/Whish/app wallets keep v150's default
-- (eligible, LUMP) — unaffected by this ticket.
INSERT OR IGNORE INTO suppliers (tenant_id, name, module_key, provider, is_system, commission_eligible, commission_entry_mode, commission_rate, commission_rate_currency) VALUES
  (1, 'iPick',         'ipec_katch', 'iPick',         1, 0, 'LUMP', NULL,  'USD'),
  (1, 'Katsh',        'ipec_katch', 'Katsh',        1, 1, 'RATE', 20000, 'LBP'),
  (1, 'OMT',          'omt_whish',  'OMT',          1, 1, 'LUMP', NULL,  'USD'),
  (1, 'Whish',        'omt_whish',  'WHISH',        0, 1, 'LUMP', NULL,  'USD'),
  (1, 'OMT App',      'ipec_katch', 'OMT_APP',      1, 1, 'LUMP', NULL,  'USD'),
  (1, 'Whish App',    'ipec_katch', 'WHISH_APP',    1, 1, 'LUMP', NULL,  'USD');

-- v78 (LIRA-045): OMT-base shops settle Whish through the partner ledger, so
-- every migrated shop has the Whish supplier deactivated. Match it here so a
-- fresh install, a migrated install and a web-provisioned tenant
-- (db/systemSuppliers.ts) agree.
UPDATE suppliers SET is_active = 0 WHERE tenant_id = 1 AND provider = 'WHISH';

-- v176 (LIRA-187): OMT is ONE open-credit account. Link 'iPick' and 'OMT App'
-- to 'OMT' as its children, per tenant. Correlated UPDATE, not a fixed id —
-- matches migration v176's runtime seed exactly so a fresh install and a
-- migrated install agree. Katsh, Whish and Whish App stay NULL (D7, D9).
UPDATE suppliers
   SET account_supplier_id = (
         SELECT p.id FROM suppliers p
          WHERE p.provider = 'OMT' AND p.tenant_id = suppliers.tenant_id
          LIMIT 1)
 WHERE provider IN ('iPick', 'OMT_APP')
   AND account_supplier_id IS NULL
   AND EXISTS (SELECT 1 FROM suppliers p
                WHERE p.provider = 'OMT' AND p.tenant_id = suppliers.tenant_id);

-- =============================================================================
-- 9a. Vouchers (Gift Cards)
-- =============================================================================

CREATE TABLE IF NOT EXISTS vouchers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    code TEXT NOT NULL,                       -- GIFT-A3F9-K2M1
    client_id INTEGER NOT NULL,              -- owner (required for partial-redemption credit)
    client_name TEXT NOT NULL,               -- snapshot at creation
    client_phone TEXT,                       -- snapshot
    amount DECIMAL(10, 2) NOT NULL,          -- face value (USD)
    currency_code TEXT NOT NULL DEFAULT 'USD',
    expiry_date TEXT,                        -- ISO date, NULL = no expiry
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'redeemed', 'expired', 'cancelled')),
    redeemed_at TEXT,
    redeemed_by INTEGER,
    redeemed_in_transaction TEXT,            -- 'sale' | 'custom_service' | 'recharge' | 'session'
    redeemed_transaction_id INTEGER,
    redeemed_session_id INTEGER,             -- LIRA-339 (v224): session checkout redemption
    cancelled_at TEXT,
    cancelled_by INTEGER,
    note TEXT,
    created_by INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE RESTRICT,
    FOREIGN KEY (redeemed_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS idx_vouchers_redeemed_session ON vouchers(tenant_id, redeemed_session_id);

CREATE INDEX IF NOT EXISTS idx_vouchers_code ON vouchers(code);
CREATE INDEX IF NOT EXISTS idx_vouchers_client_id ON vouchers(client_id);
CREATE INDEX IF NOT EXISTS idx_vouchers_status ON vouchers(status);
CREATE INDEX IF NOT EXISTS idx_vouchers_created_at ON vouchers(created_at);

-- =============================================================================
-- 9b. Loto Module
-- =============================================================================

-- Loto tickets (sold tickets tracking)
CREATE TABLE IF NOT EXISTS loto_tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    ticket_number TEXT,
    sale_amount REAL NOT NULL,
    commission_rate REAL DEFAULT 0.0445,
    commission_amount REAL NOT NULL,
    is_winner INTEGER DEFAULT 0,
    prize_amount REAL DEFAULT 0,
    prize_paid_date TEXT,
    sale_date TEXT NOT NULL,
    payment_method TEXT,
    currency TEXT DEFAULT 'LBP',
    note TEXT,
    checkpoint_id INTEGER REFERENCES loto_checkpoints(id),
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    client_name TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    edited_by TEXT DEFAULT NULL,
    edited_at TEXT DEFAULT NULL,
    is_refunded INTEGER DEFAULT 0,
    refunded_at TEXT DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_loto_tickets_sale_date ON loto_tickets(sale_date);
CREATE INDEX IF NOT EXISTS idx_loto_tickets_is_winner ON loto_tickets(is_winner);
CREATE INDEX IF NOT EXISTS idx_loto_tickets_checkpoint ON loto_tickets(checkpoint_id);
CREATE INDEX IF NOT EXISTS idx_loto_tickets_client_id ON loto_tickets(client_id);
CREATE INDEX IF NOT EXISTS idx_loto_tickets_tenant_id ON loto_tickets(tenant_id);

-- Loto settings (commission rate, monthly fee, etc.)
CREATE TABLE IF NOT EXISTS loto_settings (
    tenant_id INTEGER REFERENCES tenants(id),
    key_name TEXT NOT NULL,
    value TEXT NOT NULL,
    description TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tenant_id, key_name)
);

-- Seed default loto settings
INSERT OR IGNORE INTO loto_settings (tenant_id, key_name, value, description) VALUES
  (1, 'commission_rate', '0.0445', 'Commission rate (4.45%)'),
  (1, 'monthly_fee_amount', '1400000', 'Monthly machine fee in LBP'),
  (1, 'auto_record_monthly_fee', '1', 'Enable/disable auto-recording of monthly fee');

-- Loto monthly fees (machine rental fees)
CREATE TABLE IF NOT EXISTS loto_monthly_fees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    fee_amount REAL NOT NULL,
    fee_month TEXT NOT NULL,
    fee_year INTEGER NOT NULL,
    recorded_date TEXT NOT NULL,
    is_paid INTEGER DEFAULT 0,
    paid_date TEXT,
    note TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- Seed Loto supplier
INSERT OR IGNORE INTO suppliers (tenant_id, name, provider, is_active, is_system) VALUES (1, 'Loto Liban', 'LOTO', 1, 1);

-- Seed Loto module
INSERT OR IGNORE INTO modules (tenant_id, key, label, icon, route, sort_order, admin_only)
VALUES (1, 'loto', 'Loto', 'Ticket', '/loto', 16, 0);

-- Add currency-modules for Loto
INSERT OR IGNORE INTO currency_modules (tenant_id, currency_code, module_key)
VALUES (1, 'USD', 'loto'), (1, 'LBP', 'loto');

-- Add currency-drawers for Loto
INSERT OR IGNORE INTO currency_drawers (tenant_id, currency_code, drawer_name)
VALUES (1, 'USD', 'Loto'), (1, 'LBP', 'Loto');

-- Loto checkpoints (scheduled checkpoint tracking)
CREATE TABLE IF NOT EXISTS loto_checkpoints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    checkpoint_date TEXT NOT NULL,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    total_sales REAL NOT NULL DEFAULT 0,
    total_commission REAL NOT NULL DEFAULT 0,
    total_tickets INTEGER NOT NULL DEFAULT 0,
    total_prizes REAL NOT NULL DEFAULT 0,
    total_cash_prizes REAL NOT NULL DEFAULT 0,
    total_cash_prizes_count INTEGER NOT NULL DEFAULT 0,
    is_settled INTEGER NOT NULL DEFAULT 0,
    settled_at TEXT,
    settlement_id INTEGER,
    note TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_loto_checkpoints_date ON loto_checkpoints(checkpoint_date);
CREATE INDEX IF NOT EXISTS idx_loto_checkpoints_is_settled ON loto_checkpoints(is_settled);
CREATE INDEX IF NOT EXISTS idx_loto_checkpoints_period ON loto_checkpoints(period_start, period_end);

-- Cash prizes table for Loto module
CREATE TABLE IF NOT EXISTS loto_cash_prizes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    ticket_number TEXT,
    prize_amount REAL NOT NULL,
    customer_name TEXT,
    prize_date TEXT NOT NULL,
    is_reimbursed INTEGER NOT NULL DEFAULT 0,
    reimbursed_date TEXT,
    reimbursed_in_settlement_id INTEGER,
    checkpoint_id INTEGER REFERENCES loto_checkpoints(id),
    note TEXT,
    -- LIRA-201c (migration v181): soft-void marker for a prize reversed as
    -- part of a session-basket void/refund (TransactionRepository
    -- ._reverseLotoCashPrize). Default 0/NULL keeps every prize counted
    -- until explicitly voided.
    voided INTEGER NOT NULL DEFAULT 0,
    voided_at TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_loto_cash_prizes_date ON loto_cash_prizes(prize_date);
CREATE INDEX IF NOT EXISTS idx_loto_cash_prizes_reimbursed ON loto_cash_prizes(is_reimbursed);
CREATE INDEX IF NOT EXISTS idx_loto_cash_prizes_checkpoint ON loto_cash_prizes(checkpoint_id);

-- Loto settlements table
CREATE TABLE IF NOT EXISTS loto_settlements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    settlement_date TEXT NOT NULL,
    checkpoint_ids TEXT NOT NULL,
    total_sales REAL NOT NULL DEFAULT 0,
    total_commission REAL NOT NULL DEFAULT 0,
    total_cash_prizes REAL NOT NULL DEFAULT 0,
    net_settlement REAL NOT NULL,
    note TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
-- Created by migration v52 on every database old enough to have run it. A
-- fresh shop marks v52 applied, so without this line old desktop files carry
-- an index a fresh shop lacks and the web restore refuses them (LIRA-410).
CREATE INDEX IF NOT EXISTS idx_loto_settlements_date ON loto_settlements(settlement_date);

-- =============================================================================
-- 10. Audit Log
-- =============================================================================

CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    summary TEXT NOT NULL,
    old_values TEXT,
    new_values TEXT,
    metadata TEXT,
    -- Set only on rows written during an impersonated session: the real
    -- super_admin acting behind the tenant-admin identity in user_id.
    impersonator_id INTEGER REFERENCES users(id),
    -- AuditRepository.log() writes both columns explicitly in UTC
    -- (LIRA-243); this default is deliberately left matching the migrated
    -- schema (changing it needs a table rebuild), so any new writer must
    -- supply both columns itself.
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_audit_log_user_id ON audit_log(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_tenant_id ON audit_log(tenant_id);

-- =============================================================================
-- 11. Hold Money
-- =============================================================================

CREATE TABLE IF NOT EXISTS hold_money (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    client_name TEXT NOT NULL,
    phone_number TEXT,
    -- v183 (LIRA-214): the client autocomplete on the hold form resolves a
    -- real client, but only name+phone reached this table (rule 11) — a
    -- matched client's unified-transaction client_id read NULL. Nullable:
    -- a walk-in (name+phone only, no clients row) is still fully supported.
    client_id INTEGER REFERENCES clients(id),
    usd_amount REAL NOT NULL DEFAULT 0,
    lbp_amount REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'collected')),
    notes TEXT,
    created_by INTEGER REFERENCES users(id),
    collected_by INTEGER REFERENCES users(id),
    collected_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    voided_at DATETIME,
    voided_by INTEGER REFERENCES users(id)
);
-- v232 (LIRA-388): hold_money.voided_at / voided_by are set when the
-- drop-off is refunded from its Transactions row — the hold leaves the
-- active list and refuses a pickup. (Comment kept outside the CREATE TABLE:
-- SQLite's DROP COLUMN re-parses the stored table text.)

CREATE INDEX IF NOT EXISTS idx_hold_money_status ON hold_money(status);
CREATE INDEX IF NOT EXISTS idx_hold_money_created_at ON hold_money(created_at);

-- v183 (LIRA-214): partial-pickup balance model. One row per pickup EVENT
-- against a hold — usd_amount/lbp_amount is the portion returned THIS
-- pickup (its payment legs live in `payments`, keyed by transaction_id, like
-- every other money flow). A hold's REMAINING balance is always derived
-- live: hold_money.usd_amount/lbp_amount minus the SUM of this table's
-- non-voided rows for that hold_money_id — never cached on hold_money
-- itself. is_voided/voided_by/voided_at are this table's own rule-20
-- reversal owner (HoldMoneyRepository.voidPickup): voiding ONE pickup
-- re-credits whatever drawer(s) its legs debited and the derived remaining
-- balance goes back up. See migrations/index.ts v183 for the full rationale.
CREATE TABLE IF NOT EXISTS hold_money_pickups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    hold_money_id INTEGER NOT NULL REFERENCES hold_money(id),
    transaction_id INTEGER REFERENCES transactions(id),
    usd_amount REAL NOT NULL DEFAULT 0,
    lbp_amount REAL NOT NULL DEFAULT 0,
    is_voided INTEGER NOT NULL DEFAULT 0,
    voided_by INTEGER REFERENCES users(id),
    voided_at DATETIME,
    created_by INTEGER REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_hold_money_pickups_hold_id ON hold_money_pickups(hold_money_id);
CREATE INDEX IF NOT EXISTS idx_hold_money_pickups_transaction_id ON hold_money_pickups(transaction_id);
CREATE INDEX IF NOT EXISTS idx_hold_money_pickups_tenant_id ON hold_money_pickups(tenant_id);

-- =============================================================================
-- 13. Stock Adjustments (LIRA-077 audit trail)
-- =============================================================================

-- Audit trail for manual stock corrections (InventoryService.adjustStock /
-- adjustStockDelta). Written in the SAME transaction as the products
-- stock_quantity UPDATE — see ProductRepository.adjustStock/adjustStockDelta.
CREATE TABLE IF NOT EXISTS stock_adjustments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    delta INTEGER NOT NULL,
    old_quantity INTEGER NOT NULL,
    new_quantity INTEGER NOT NULL,
    reason TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    -- v165: nullable, NO backfill — historical adjustments never recorded a
    -- cost. Only receiveStock (a real delivery) writes it; plain
    -- increase/decrease/set-absolute corrections keep writing NULL.
    unit_cost_usd DECIMAL(10,2) DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_stock_adjustments_product_id ON stock_adjustments(product_id);
CREATE INDEX IF NOT EXISTS idx_stock_adjustments_created_at ON stock_adjustments(created_at);
CREATE INDEX IF NOT EXISTS idx_stock_adjustments_tenant_id ON stock_adjustments(tenant_id);

-- =============================================================================
-- 12. Migration Tracking
-- =============================================================================

-- =============================================================================
-- v206 (LIRA-296): warranty claims and the defective-items holding
-- =============================================================================
CREATE TABLE IF NOT EXISTS warranty_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    sale_item_id INTEGER REFERENCES sale_items(id),
    maintenance_id INTEGER REFERENCES maintenance(id),
    unit_id INTEGER REFERENCES product_units(id),
    quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity = 1),
    action TEXT NOT NULL CHECK (action IN ('REPAIR', 'REPLACE', 'REFUND')),
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE', 'VOIDED')),
    override_reason TEXT,
    notes TEXT,
    user_id INTEGER NOT NULL,
    repair_job_id INTEGER REFERENCES maintenance(id),
    replacement_unit_id INTEGER REFERENCES product_units(id),
    refund_transaction_id INTEGER REFERENCES transactions(id),
    voided_at TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    CHECK ((sale_item_id IS NULL) <> (maintenance_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_warranty_claims_sale_item ON warranty_claims(tenant_id, sale_item_id);
CREATE INDEX IF NOT EXISTS idx_warranty_claims_maintenance ON warranty_claims(tenant_id, maintenance_id);
CREATE INDEX IF NOT EXISTS idx_warranty_claims_unit ON warranty_claims(tenant_id, unit_id);
CREATE INDEX IF NOT EXISTS idx_warranty_claims_repair_job ON warranty_claims(tenant_id, repair_job_id);

CREATE TABLE IF NOT EXISTS defective_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    unit_id INTEGER REFERENCES product_units(id),
    quantity INTEGER NOT NULL,
    unit_cost_usd REAL NOT NULL,
    warranty_claim_id INTEGER NOT NULL REFERENCES warranty_claims(id),
    status TEXT NOT NULL DEFAULT 'HELD' CHECK (status IN ('HELD', 'SENT_TO_SUPPLIER', 'WRITTEN_OFF', 'RETURNED_TO_STOCK')),
    restock_batch_id INTEGER REFERENCES product_stock_batches(id),
    resolved_at TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_defective_items_claim ON defective_items(tenant_id, warranty_claim_id);
CREATE INDEX IF NOT EXISTS idx_defective_items_product ON defective_items(tenant_id, product_id);

-- v207 (LIRA-296 P3): a defective item sent back to its supplier. The links
-- record what the outcome wrote so a claim void can reverse it (rule 20).
CREATE TABLE IF NOT EXISTS supplier_returns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER REFERENCES tenants(id),
    defective_item_id INTEGER NOT NULL REFERENCES defective_items(id),
    warranty_claim_id INTEGER NOT NULL REFERENCES warranty_claims(id),
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
    status TEXT NOT NULL DEFAULT 'SENT' CHECK (status IN ('SENT', 'CREDITED', 'REPLACED', 'REJECTED')),
    credit_usd REAL NOT NULL DEFAULT 0,
    credit_lbp REAL NOT NULL DEFAULT 0,
    ledger_entry_id INTEGER REFERENCES supplier_ledger(id),
    cost_transaction_id INTEGER REFERENCES transactions(id),
    restock_batch_id INTEGER REFERENCES product_stock_batches(id),
    user_id INTEGER NOT NULL,
    closed_by INTEGER,
    sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    closed_at TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_supplier_returns_defective_item ON supplier_returns(tenant_id, defective_item_id);
CREATE INDEX IF NOT EXISTS idx_supplier_returns_claim ON supplier_returns(tenant_id, warranty_claim_id);
CREATE INDEX IF NOT EXISTS idx_supplier_returns_supplier ON supplier_returns(tenant_id, supplier_id);

-- v208 (LIRA-289): one row per money submission that carried an
-- Idempotency-Key (the phone app sends one per "Save" tap). A retry with the
-- same key, by the same user on the same route, replays the stored reply
-- instead of booking again. Only successful replies are stored; rows older
-- than 24 h are swept. created_at/updated_at are app-written UTC ISO strings.
CREATE TABLE IF NOT EXISTS idempotency_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    route TEXT NOT NULL,
    idem_key TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_idempotency_keys_scope ON idempotency_keys(tenant_id, user_id, route, idem_key);
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_created ON idempotency_keys(created_at);

-- LIRA-306 (v210): offline desktop fallback — server tables (devices, copies,
-- events, id map, review list) and PC tables (outbox, outbox_created, copy meta).
CREATE TABLE IF NOT EXISTS offline_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    device_no INTEGER NOT NULL CHECK (device_no BETWEEN 1 AND 9006),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    key_id TEXT NOT NULL UNIQUE,
    key_hash TEXT NOT NULL,
    paired_by INTEGER NOT NULL,
    paired_at TEXT NOT NULL,
    revoked_at TEXT,
    revoked_by INTEGER,
    last_seen_at TEXT,
    last_state TEXT CHECK (last_state IN ('standby', 'blocked', 'offline', 'finishing')),
    last_pending_count INTEGER NOT NULL DEFAULT 0 CHECK (last_pending_count >= 0),
    last_app_version TEXT,
    last_schema_version INTEGER,
    last_skew_ms INTEGER,
    last_online_skew_ms INTEGER,
    next_expected_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_expected_seq >= 1),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offline_devices_no ON offline_devices(tenant_id, device_no);

CREATE TABLE IF NOT EXISTS offline_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    copy_id TEXT NOT NULL UNIQUE,
    device_id INTEGER REFERENCES offline_devices(id),
    schema_version INTEGER NOT NULL,
    built_at TEXT NOT NULL,
    high_water_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offline_snapshots_built ON offline_snapshots(tenant_id, built_at);

CREATE TABLE IF NOT EXISTS offline_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    device_id INTEGER NOT NULL REFERENCES offline_devices(id),
    event_id TEXT NOT NULL,
    device_seq INTEGER NOT NULL CHECK (device_seq >= 1),
    channel TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    actor_user_id INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    corrected_at TEXT,
    client_day TEXT NOT NULL,
    client_tz_offset_minutes INTEGER NOT NULL CHECK (client_tz_offset_minutes BETWEEN -720 AND 840),
    copy_id TEXT NOT NULL,
    app_version TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    schema_shape_json TEXT NOT NULL,
    rates_json TEXT NOT NULL,
    created_json TEXT NOT NULL,
    depends_on_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('received', 'booked', 'skipped', 'held', 'refused', 'applied', 'dismissed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    result_json TEXT,
    error TEXT,
    processed_at TEXT,
    resolved_by INTEGER,
    resolved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offline_events_event ON offline_events(tenant_id, event_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offline_events_seq ON offline_events(tenant_id, device_id, device_seq);
CREATE INDEX IF NOT EXISTS idx_offline_events_status ON offline_events(tenant_id, status);

CREATE TABLE IF NOT EXISTS offline_id_map (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    offline_id INTEGER NOT NULL CHECK (offline_id >= 1000000000000),
    device_id INTEGER NOT NULL REFERENCES offline_devices(id),
    table_name TEXT NOT NULL,
    server_id INTEGER NOT NULL CHECK (server_id < 1000000000000),
    event_id TEXT NOT NULL,
    link_kind TEXT NOT NULL CHECK (link_kind IN ('created', 'linked_existing')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offline_id_map_offline ON offline_id_map(tenant_id, offline_id);
CREATE INDEX IF NOT EXISTS idx_offline_id_map_server ON offline_id_map(tenant_id, table_name, server_id);

CREATE TABLE IF NOT EXISTS offline_review_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    event_row_id INTEGER REFERENCES offline_events(id),
    device_id INTEGER NOT NULL REFERENCES offline_devices(id),
    kind TEXT NOT NULL CHECK (kind IN ('possible_duplicate', 'certain_duplicate', 'held_checkpoint', 'waiting', 'refused', 'stock_count_off', 'ticks_dropped', 'customer_linked', 'clock_corrected', 'closed_day_changed', 'came_out_differently', 'user_switched_off', 'pc_data_mismatch', 'rate_changed', 'restore_removed')),
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'applied', 'dismissed', 'reviewed')),
    details_json TEXT NOT NULL,
    resolved_by INTEGER,
    resolved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offline_review_items_state ON offline_review_items(tenant_id, state, kind);
CREATE INDEX IF NOT EXISTS idx_offline_review_items_event ON offline_review_items(tenant_id, event_row_id);

CREATE TABLE IF NOT EXISTS offline_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    device_seq INTEGER NOT NULL CHECK (device_seq >= 1),
    channel TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    actor_user_id INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    client_day TEXT NOT NULL,
    client_tz_offset_minutes INTEGER NOT NULL CHECK (client_tz_offset_minutes BETWEEN -720 AND 840),
    copy_id TEXT NOT NULL,
    app_version TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    schema_shape_json TEXT NOT NULL,
    rates_json TEXT NOT NULL,
    created_json TEXT NOT NULL,
    depends_on_json TEXT NOT NULL,
    delivery TEXT NOT NULL DEFAULT 'waiting' CHECK (delivery IN ('waiting', 'acked', 'done')),
    server_status TEXT CHECK (server_status IS NULL OR server_status IN ('received', 'booked', 'skipped', 'held', 'refused', 'applied', 'dismissed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offline_outbox_event ON offline_outbox(tenant_id, event_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offline_outbox_seq ON offline_outbox(tenant_id, device_seq);
CREATE INDEX IF NOT EXISTS idx_offline_outbox_delivery ON offline_outbox(tenant_id, delivery);

CREATE TABLE IF NOT EXISTS offline_outbox_created (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    offline_id INTEGER NOT NULL UNIQUE,
    table_name TEXT NOT NULL,
    event_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS offline_copy_meta (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    copy_id TEXT NOT NULL,
    built_at TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    high_water_json TEXT NOT NULL,
    device_no INTEGER,
    opened_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- v228 (LIRA-364): monthly KPI snapshot, one row per shop per Beirut month
-- plus one row per KPI.
CREATE TABLE IF NOT EXISTS kpi_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    month TEXT NOT NULL,
    taken_at TEXT NOT NULL,
    is_late INTEGER NOT NULL DEFAULT 0 CHECK(is_late IN (0, 1)),
    usd_lbp_buy_rate REAL,
    usd_lbp_sell_rate REAL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (tenant_id, month)
);
CREATE TABLE IF NOT EXISTS kpi_snapshot_values (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id),
    snapshot_id INTEGER NOT NULL REFERENCES kpi_snapshots(id) ON DELETE CASCADE,
    kpi_key TEXT NOT NULL,
    amount_usd REAL NOT NULL DEFAULT 0,
    amount_lbp REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (snapshot_id, kpi_key)
);

CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Mark all migrations as applied (schema is already at latest state for fresh installs)
INSERT OR IGNORE INTO schema_migrations (version, name) VALUES
    (9,  'add_payment_methods_table'),
    (10, 'seed_shop_name'),
    (11, 'supplier_module_linking'),
    (12, 'recharge_consolidation'),
    (13, 'add_whish_app_supplier'),
    (14, 'financial_services_cost_price_columns'),
    (15, 'add_custom_services_module'),
    (16, 'maintenance_paid_by_column'),
    (17, 'unified_transactions_table'),
    (18, 'debt_aging_support'),
    (19, 'schema_cleanup'),
    (20, 'soft_delete_support'),
    (21, 'add_profits_module'),
    (22, 'add_financial_service_phone_and_omt_type'),
    (23, 'rename_legacy_drawer_names'),
    (24, 'expand_recharges_table'),
    (25, 'merge_binance_into_financial_services'),
    (26, 'remove_bill_payment_add_western_union'),
    (27, 'update_omt_service_types'),
    (28, 'add_fee_calculation_fields'),
    (29, 'remove_analytics_commissions_module'),
    (30, 'exchange_rates_universal_formula_schema'),
    (31, 'add_settlement_tracking_to_financial_services'),
    (32, 'add_whish_fee_to_financial_services'),
    (33, 'add_payment_method_fee_columns'),
    (34, 'add_supplier_id_to_products'),
    (35, 'add_unit_to_products'),
    (36, 'replace_supplier_id_with_supplier_text'),
    (37, 'create_product_categories'),
    (38, 'add_category_id_fk_to_products'),
    (39, 'setup_wizard_feature_flags'),
    (40, 'create_product_suppliers'),
    (41, 'fix_category_cascade_to_set_null'),
    (42, 'add_reports_and_transactions_modules'),
    (43, 'add_soft_delete_to_products'),
    (44, 'add_refunded_quantity_to_sale_items'),
    (45, 'remove_reports_transactions_modules'),
    (46, 'add_sender_receiver_fields'),
    (47, 'add_loto_module'),
    (48, 'update_provider_drawer_names'),
    (49, 'reorder_modules_loto_services_profits_v49'),
    (50, 'add_loto_checkpoints_table'),
    (51, 'add_loto_cash_prizes_table'),
    (52, 'add_loto_settlements_table'),
    (53, 'create_mobile_service_items'),
    (54, 'create_audit_log'),
    (55, 'remove_login_transactions'),
    (56, 'add_cash_prize_entry_type'),
    (57, 'link_cash_prizes_to_checkpoints'),
    (58, 'add_checkpoint_id_to_loto_tickets'),
    (59, 'replace_delta_with_buy_sell_rates'),
    (60, 'add_client_name_phone_to_transactions'),
    (61, 'add_checkout_columns_to_customer_sessions'),
    (62, 'add_session_cart_items'),
    (63, 'add_user_id_to_sessions_and_cart'),
    (64, 'add_customer_sessions_module'),
    (65, 'session_checkout_currency_split_and_profit'),
    (66, 'add_drawer_topups_table'),
    (67, 'add_source_drawer_to_drawer_topups'),
    (68, 'add_is_refunded_to_source_tables'),
    (69, 'add_edited_by_edited_at_to_source_tables'),
    (70, 'add_note_to_expenses'),
    (71, 'add_profit_columns_to_transactions_and_session_transactions'),
    (72, 'add_default_price_to_client_to_recharges'),
    (73, 'add_category_to_custom_services'),
    (74, 'create_service_presets_table'),
    (75, 'seed_customer_account_payment_method'),
    (76, 'rename_debt_to_customer_account'),
    (77, 'create_partners_system'),
    (78, 'deactivate_whish_supplier'),
    (79, 'add_partner_system_association'),
    (80, 'add_shop_base_system_setting'),
    (81, 'add_expenses_created_at_updated_at'),
    (82, 'add_partners_and_audit_modules'),
    (83, 'add_partner_mode_and_transaction_types'),
    (84, 'add_suppliers_module'),
    (85, 'heal_expenses_note_column'),
    (86, 'consolidate_customer_account_code'),
    (87, 'add_paid_amount_currency_to_financial_services'),
    (88, 'fix_katsh_supplier_provider_name'),
    (89, 'add_vouchers_module'),
    (90, 'heal_unredeemed_gift_card_credit'),
    (91, 'per_drawer_checkpoint_index'),
    (92, 'maintenance_lbp_pricing'),
    (93, 'binance_drawer_usdt_currency'),
    (94, 'loto_tickets_add_client_fields'),
    (95, 'usdt_currency_activate'),
    (96, 'rename_supplier_katch_to_katsh'),
    (97, 'widen_recharges_carrier_constraint'),
    (98, 'add_whish_topup_partner_ledger_type'),
    (99, 'add_sale_cost_entry_type'),
    (100, 'add_session_id_to_payments'),
    (101, 'backfill_custom_maintenance_profit_into_transactions'),
    (102, 'remove_secondary_system_supplier_ledger_pollution'),
    (103, 'add_supplier_pays_us_entry_type'),
    (104, 'add_updated_at_to_sales'),
    (105, 'rename_wish_app_to_whish_app'),
    (106, 'add_bill_to_financial_service_type'),
    (107, 'fix_loto_liban_is_system'),
    (108, 'link_product_suppliers_to_suppliers'),
    (109, 'add_supplier_purchases'),
    (110, 'supplier_ledger_is_auto'),
    (111, 'add_hold_money'),
    (112, 'add_phone_to_hold_money'),
    (113, 'normalize_staff_role'),
    (114, 'allow_alfa_gift_recharge_type'),
    (115, 'prepaid_units_supplier_debt_booked'),
    (116, 'normalize_iso_created_at'),
    (117, 'rename_mtc_cards_to_face_value'),
    (118, 'rename_alfa_cards_to_face_value'),
    (119, 'flip_loto_supplier_ledger_sign'),
    (120, 'add_supplier_ledger_refund_flag'),
    (121, 'add_session_id_to_debt_ledger'),
    (122, 'rename_debts_module_to_accounts'),
    (123, 'add_multi_tenancy'),
    (124, 'name_home_tenant_from_shop'),
    (125, 'add_allow_out_of_stock_sales_setting'),
    (126, 'zero_sale_txn_amount_lbp_tender_dup'),
    (127, 'drop_partner_ledger_type_check'),
    (128, 'add_partner_ledger_covered_amount'),
    (129, 'add_debt_ledger_covered_amounts'),
    (130, 'backfill_supplier_payment_is_auto_metadata'),
    (131, 'add_discount_entry_type_supplier_ledger'),
    (132, 'add_stock_adjustments_table'),
    -- v133/v134 are data-only repairs (phantom wallet-provider ledger rows /
    -- C3-era under-booked OMT/WHISH SEND debt) — nothing to do on a fresh DB.
    (133, 'delete_wallet_provider_phantom_ledger'),
    (134, 'trueup_omt_whish_send_ledger_fee'),
    (135, 'add_carrier_lines_and_mobile_item_validity'),
    (136, 'add_supplier_ledger_source_ref'),
    (137, 'add_drawer_cashouts_table'),
    (138, 'add_wallet_exchanges_table'),
    (139, 'add_system_float_topups_table'),
    (140, 'rebuild_system_float_topups_as_drawer_transfers'),
    (141, 'add_telecom_days_credit_validity_schema'),
    (142, 'add_carrier_line_movement_previous_validity'),
    -- v143 is a data-only backfill (mobile_service_items.credits on existing
    -- installs) — nothing to do on a fresh DB, since the frontend catalog
    -- seed (parseCatalogToSeedData, which reads the already-patched
    -- mobileServices.ts) supplies credits directly the first time it runs.
    (143, 'backfill_credits_on_prepaid_cards'),
    (144, 'seed_telecom_credit_cost_rate_and_backfill_days_cost'),
    (145, 'backfill_alfa_prepaid_validity_days'),
    (146, 'reanchor_telecom_credit_cost_rate'),
    (147, 'seed_sell_days_lbp_from_validity_days'),
    (148, 'add_daily_closing_carrier_lines'),
    (149, 'allow_credit_buyback_recharge_type'),
    (150, 'commission_at_settlement_foundation'),
    (151, 'commission_at_settlement_provider_eligibility'),
    (152, 'custom_services_product_id_stock_link'),
    (153, 'add_service_providers_table'),
    (154, 'financial_services_provider_check_to_fk'),
    (155, 'partners_system_association_to_fk'),
    (156, 'add_exchange_lot_settlement_tables'),
    (157, 'add_product_imei_units_and_warranty'),
    (158, 'add_custom_services_partner_mode_and_fulfillment'),
    (159, 'reprice_annual_sell_days_lbp'),
    (160, 'add_max_returned_credits_override'),
    -- v161 is a data-only backfill (zeroes a stale commission-estimate stamp
    -- component on already-posted financial_services rows) — a fresh DB has
    -- no rows to backfill, same shape as v143's marker note above.
    (161, 'zero_commission_estimate_stamp_for_at_settlement_rows'),
    -- v162 repoints the 'omt_whish' module's route from '/services' to
    -- '/omt-whish'; the modules seed above already inserts the post-migration
    -- value directly, so a fresh DB needs no separate UPDATE — verified
    -- against the 'omt_whish' row's route column.
    (162, 'rename_omt_whish_route_to_omt_whish'),
    -- v163 flips the 'profits' module row to admin_only = 0. The modules seed
    -- above already inserts that post-migration value directly (see its own
    -- v163 note at the 'profits' row), so a fresh DB needs no separate
    -- UPDATE — same shape as v162's marker note above.
    (163, 'profits_module_visible_to_all_roles'),
    (164, 'add_product_stock_batches_and_intake_ledger_type'),
    -- v165 adds stock_adjustments.unit_cost_usd (nullable) — already declared
    -- on the table above, so a fresh DB needs no separate ALTER.
    (165, 'add_unit_cost_to_stock_adjustments'),
    -- v166 adds expenses.source_ref_table/source_ref_id + index — already
    -- declared on the expenses table above, so a fresh DB needs no separate
    -- ALTER, same shape as v165's marker note above.
    (166, 'add_expenses_source_ref'),
    (169, 'rebackfill_max_returned_credits_override'),
    -- LIRA-176: originally authored as v167/v168, renumbered to v170/v171 after
    -- a parallel-session commit (a83d99d8) took v169 while these two were
    -- still uncommitted -- see migrations/index.ts v170/v171 for the full
    -- recovery context.
    (170, 'maintenance_parts_and_stock_link'),
    (171, 'maintenance_status_history'),
    -- v172 drops users.username's GLOBAL UNIQUE and replaces it with
    -- UNIQUE(tenant_id, username) plus a PARTIAL UNIQUE(username) WHERE
    -- tenant_id IS NULL. The users table above is already declared WITHOUT
    -- the global constraint (see its note) and both indexes already exist,
    -- so a fresh DB needs no 12-step rebuild.
    (172, 'per_tenant_usernames'),
    -- v173 creates tenant_subscriptions + its two unique indexes and
    -- grandfathers existing tenants as active with no expiry — all three are
    -- already declared at the top of this file, tenant-1 seed row included.
    (173, 'tenant_subscriptions'),
    -- v174 re-creates those two username indexes with COLLATE NOCASE and
    -- renames pre-existing case-duplicate accounts. Both indexes above are
    -- already declared NOCASE, and a fresh DB has no duplicates to rename.
    (174, 'username_case_insensitive'),
    -- v175 is a data-only backfill (stamps metadata_json.is_auto on
    -- historical auto-generated EXPENSE transactions) — nothing to do on a
    -- fresh DB, and ExpenseRepository.createExpense derives the flag at
    -- write time from now on. Same shape as v143/v161's marker notes above.
    (175, 'backfill_expense_is_auto_metadata'),
    -- v176 adds suppliers.account_supplier_id + supplier_ledger.settlement_id,
    -- their two indexes, and the per-tenant OMT account-link seed UPDATE —
    -- all four already declared above (suppliers table, supplier_ledger
    -- table, the index block, and the UPDATE after the supplier seed
    -- INSERT).
    (176, 'add_supplier_account_link'),
    -- v177 is a data-only correction of v174's rename choices using
    -- audit_log login evidence — a fresh DB has no renamed accounts, nothing
    -- to do.
    (177, 'correct_v174_duplicate_rename'),
    -- v178 flips the 'audit' module row to admin_only = 0; the system-modules
    -- seed above already carries that post-migration value, so a fresh DB
    -- needs no separate UPDATE — same shape as v163's marker note above.
    (178, 'audit_module_visible_to_all_roles'),
    -- v179 is a production backfill for a per-tenant seeding bug
    -- (TenantRepository.seedModules() hardcoded 'profits' admin_only = 1,
    -- out of sync with v163): it re-flips any tenant's 'profits' row back to
    -- admin_only = 0. The 'profits' seed row above already carries that
    -- value (see its own v163 note), so a fresh DB needs no separate
    -- UPDATE — same shape as v163/v178's marker notes above.
    (179, 'profits_module_visible_to_all_roles_backfill'),
    -- v180 adds financial_services.receive_fee_model (DEFAULT 0); the fresh
    -- table declaration above already carries that column directly, so a
    -- fresh DB needs no separate ALTER — same shape as v150's commission_model
    -- marker note above.
    (180, 'financial_services_receive_fee_model'),
    -- v181 adds loto_cash_prizes.voided/voided_at; the fresh table
    -- declaration above already carries both columns directly, so a fresh DB
    -- needs no separate ALTER — same shape as v180's marker note above.
    (181, 'loto_cash_prizes_voided'),
    -- v182 adds 'SHOP_LINE_USE' to recharges.recharge_type CHECK; the fresh
    -- table declaration above already carries it directly, so a fresh DB
    -- needs no separate rebuild — same shape as v149's own marker note.
    (182, 'add_shop_line_use_recharge_type'),
    -- v183 adds hold_money.client_id + the hold_money_pickups table; both
    -- are already declared directly on the fresh table/definitions above
    -- (hold_money's client_id column, and hold_money_pickups itself), so a
    -- fresh DB needs no separate ALTER/CREATE — same shape as v180's marker
    -- note above.
    (183, 'hold_money_payment_form_and_partial_pickup'),
    -- v184 adds carrier_lines.days_owed, carrier_line_movements.days_owed_delta/
    -- previous_days_owed and the carrier_line_owed_deliveries table; all three
    -- are already declared directly above, so a fresh DB needs no separate
    -- ALTER/CREATE — same shape as v183's marker note above.
    (184, 'carrier_line_sold_ahead_days'),
    -- v185 adds custom_services.direction ('IN'/'OUT', DEFAULT 'IN'); the
    -- fresh table declaration above already carries that column directly,
    -- so a fresh DB needs no separate ALTER — same shape as v180's marker
    -- note above.
    -- v186 adds customer_session_transactions.paid_exchange_rate; the fresh
    -- table declaration above already carries that column directly, so a
    -- fresh DB needs no separate ALTER — same shape as v185's marker note above.
    (185, 'custom_services_payout_direction'),
    (186, 'session_member_paid_exchange_rate'),
    -- v187 widens tenants.status's CHECK to add 'provisioning'; the fresh
    -- table declaration above (near the top of this file) already carries
    -- the widened CHECK directly, so a fresh DB needs no separate rebuild —
    -- same shape as v185/v186's marker notes above.
    (187, 'tenants_status_provisioning'),
    -- v188 (LIRA-227) re-asserts sort_order for custom_services/profits/loto
    -- to the values v49 never re-set; the toggleable-modules seed above
    -- already inserts custom_services=12, profits=13, loto=16 directly, so a
    -- fresh DB needs no separate UPDATE — same shape as v162/v163/v178's
    -- marker notes above.
    (188, 'reorder_modules_loto_custom_services_profits_v188'),
    -- v189 (LIRA-087) widens supplier_ledger.entry_type with 'RECORDED_DEBT'
    -- and adds supplier_ledger.attached_at; the fresh table declaration
    -- above already carries both directly, so a fresh DB needs no separate
    -- rebuild — same shape as v185/v186/v187's marker notes above.
    (189, 'supplier_recorded_debt'),
    -- v190 (LIRA-083) adds custom_services.work_status DEFAULT 'Received';
    -- the fresh table declaration above already carries that column
    -- directly, so a fresh DB needs no separate ALTER/backfill — same shape
    -- as v185/v186/v187's marker notes above.
    (190, 'add_custom_services_work_status'),
    (191, 'backfill_system_suppliers'),
    -- v192 (LIRA-258) backfills existing 'Session Debt' rows'
    -- covered_usd/covered_lbp (a fresh DB has none) and adds
    -- idx_customer_session_transactions_unified, declared above.
    (192, 'session_debt_repayment_coverage'),
    -- v193 (LIRA-262) adds expenses.item_source/item_id/item_quantity/
    -- stock_restored and stock_batch_consumptions.expense_id (+ index),
    -- all declared above.
    (193, 'expense_stock_use'),
    -- v194 adds maintenance.client_phone, declared above.
    (194, 'maintenance_job_client_phone'),
    -- v195 (LIRA-267) adds tenants.contact_email (+ partial unique index),
    -- email_outbox and signup_invitations, all declared above.
    (195, 'email_invites'),
    -- v196 adds users.email/email_verified_at (+ idx_users_tenant_email),
    -- user_invitations, password_reset_tokens, email_verification_tokens,
    -- user_identities and sso_handoff_tokens, all declared above.
    (196, 'user_emails_and_auth_tokens'),
    -- v197 (LIRA-280) adds tenants.google_signup_at, declared above.
    (197, 'tenants_google_signup_at'),
    -- v198 (LIRA-287) backfills users.email from Google links: data only.
    (198, 'google_link_email_backfill'),
    -- v199 (LIRA-287) adds signin_codes, declared above.
    (199, 'signin_codes'),
    -- v200 (LIRA-288) adds signin_directory, declared above.
    (200, 'signin_directory'),
    -- v201 (LIRA-290) back-fills tenants.contact_email from each shop's
    -- first admin's confirmed email: data only (a fresh DB has none).
    (201, 'tenants_contact_email_from_first_admin'),
    -- v202 (LIRA-291) adds users.has_password, declared above (back-fill is
    -- data only: a fresh DB has no Google-joined users).
    (202, 'users_has_password'),
    -- v203 (LIRA-293) adds email_verification_tokens.purpose, declared above.
    (203, 'email_verification_token_purpose'),
    -- v204 (LIRA-294) adds user_identities.picture_url, declared above.
    (204, 'user_identities_picture_url'),
    -- v205 (LIRA-296) adds product_categories.warranty_months,
    -- sale_items.warranty_months/warranty_set_by and
    -- idx_sale_items_warranty_until, declared above.
    (205, 'warranty_category_default_and_line_audit'),
    -- v206 (LIRA-296 P2) adds warranty_claims, defective_items and the
    -- maintenance / stock_batch_consumptions / product_units warranty
    -- columns, declared above.
    (206, 'warranty_claims_defective_items_repair_warranty'),
    -- v207 (LIRA-296 P3) adds product_categories.serial_label/serial_required
    -- and supplier_returns, declared above.
    (207, 'serial_categories_supplier_returns'),
    -- v208 (LIRA-289) adds idempotency_keys, declared above.
    (208, 'idempotency_keys'),
    -- v209 (LIRA-304) adds customer_session_transactions.owed_usd/owed_lbp/
    -- covered_usd/covered_lbp/updated_at, declared above (back-fill is data
    -- only: a fresh DB has no baskets).
    (209, 'session_member_debt_share'),
    -- v210 (LIRA-306) adds the eight offline_* tables, declared above.
    (210, 'offline_events_model'),
    -- v211 (LIRA-309) adds resale_lines and resale_line_recharges, declared above.
    (211, 'resale_lines'),
    -- v212 (LIRA-319) adds transactions.extra_usd/extra_lbp, declared above.
    (212, 'transactions_extra_charges'),
    -- v213 (LIRA-319) adds sales.extra_usd (draft extra), declared above.
    (213, 'sales_extra_usd'),
    -- v214 (LIRA-312) adds wrong_number_cards, declared above.
    (214, 'wrong_number_cards'),
    -- v215 (LIRA-321) adds exchange_transactions.client_id + its index,
    -- declared above.
    (215, 'exchange_transactions_client_id'),
    -- v216 adds the Whish App catalog items to shops that already have a
    -- catalog (data only, no schema). A fresh install gets them from the
    -- starting catalog seed instead.
    (216, 'whish_app_catalog_additions'),
    -- v217 (LIRA-322) adds supplier_settlement_coverage + its two indexes,
    -- declared above.
    (217, 'supplier_settlement_coverage'),
    -- v218 (LIRA-324) adds mobile_service_items.cost_usd / sell_usd and fills
    -- Whish App USD prices for shops that already have a catalog.
    (218, 'whish_app_usd_prices'),
    -- v219 allows 'SPLIT' in partner_ledger.settlement_method (declared above).
    (219, 'partner_ledger_split_settlement_method'),
    -- v220 (LIRA-332) adds tenant_subscriptions.trial_started_at /
    -- trial_ends_at + idx_tenant_subscriptions_trial_ends, declared above.
    (220, 'tenant_subscriptions_trial'),
    -- v221 (LIRA-331) adds users.language (declared above).
    (221, 'users_language'),
    -- v222 (LIRA-335) adds checkpoint_differences +
    -- checkpoint_difference_resolutions and their indexes, declared above.
    (222, 'checkpoint_differences'),
    (223, 'resale_line_give_backs'),
    -- v224 (LIRA-339) adds vouchers.redeemed_session_id + its index, declared above.
    (224, 'vouchers_redeemed_session_id'),
    -- v225 (LIRA-346) adds partner_settlement_coverage + its three indexes and
    -- partner_ledger.legacy_covered_amount, declared above.
    (225, 'partner_settlement_coverage'),
    -- v226 (LIRA-351) is data only (stamps Loto rows of settled checkpoints);
    -- a fresh database has none, so nothing to declare.
    (226, 'loto_checkpoint_backfill'),
    -- v227 (LIRA-360) adds custom_services.insurance_type +
    -- renewal_dismissed_at / renewal_dismissed_by, declared above.
    (227, 'custom_services_insurance_renewal'),
    -- v228 (LIRA-364) adds kpi_snapshots + kpi_snapshot_values and
    -- tenant_subscriptions.enabled_features, declared above.
    (228, 'kpi_snapshots'),
    -- v229 (LIRA-370) adds omt_owed_shares, declared above.
    (229, 'omt_owed_shares'),
    (230, 'partner_ledger_reference_index'),
    -- v231 (LIRA-377) adds shop_restores + its two indexes (declared above) and
    -- 'restore_removed' to offline_review_items.kind.
    (231, 'shop_restores'),
    -- v232 (LIRA-388) adds hold_money.voided_at / voided_by, declared above.
    (232, 'hold_money_voided'),
    -- v233 (LIRA-400) adds payments.fee_amount, declared above.
    (233, 'payments_fee_amount'),
    -- v234 (LIRA-403) adds maintenance.partner_mode / partner_id, declared above.
    (234, 'maintenance_partner_mode'),
    -- v235 (LIRA-404): no EUR exchange_rates row (removed from the seed above).
    (235, 'eur_rate_from_feed'),
    -- v236 (LIRA-410): idx_loto_settlements_date, declared above with loto_settlements.
    (236, 'loto_settlements_date_index_everywhere'),
    -- v237 (LIRA-411) adds support_keys + support_key_calls, declared above.
    (237, 'support_keys'),
    -- v238 (LIRA-412) adds health_check_results, declared above.
    (238, 'health_check_results'),
    -- v239 (LIRA-412) adds health_check_results.sample_count / first_checked_at / value_min, declared above.
    (239, 'health_check_results_rollups'),
    -- v240 adds tenant_subscriptions.desktop_last_seen_at, declared above.
    (240, 'desktop_last_seen'),
    -- v241 (LIRA-415) adds oauth_clients, oauth_auth_codes, chatgpt_connections, chatgpt_access_tokens, chatgpt_calls, declared above.
    (241, 'chatgpt_app');
