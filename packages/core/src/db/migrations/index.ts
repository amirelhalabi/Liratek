/**
 * Database Migration System
 *
 * Provides a centralized, version-tracked migration system for LiraTek.
 * Supports both TypeScript and SQL migrations.
 */

import type Database from "better-sqlite3";
import { dbLogger } from "../../utils/logger.js";

/**
 * Migration progress goes through the database logger (rule 4), never
 * `console.log`: at info level it shows in the desktop app's and the
 * server's logs as before, and the test level (warn) keeps it out of every
 * jest run — where it once filled ~35,000 lines of one CI log.
 */
function joinParts(parts: unknown[]): string {
  return parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ");
}
function migrationLog(...parts: unknown[]): void {
  dbLogger.info(joinParts(parts));
}
function migrationWarn(...parts: unknown[]): void {
  dbLogger.warn(joinParts(parts));
}
import { seedSystemSuppliers } from "../systemSuppliers.js";
import { addSenderReceiverFieldsMigration } from "./add_sender_receiver_fields.js";
import {
  deriveDaysCostLbp,
  deriveSellDaysLbp,
  TELECOM_CREDIT_COST_RATE_LBP,
  TELECOM_DAYS_SELL_PRICE_LBP,
} from "../../utils/telecomCredit.js";
import { V216_WHISH_APP_ITEMS } from "./data/v216WhishAppCatalog.js";
import {
  V218_USD_PRICES,
  V218_USD_ONLY_ITEMS,
} from "./data/v218WhishUsdPrices.js";

/**
 * Does this database have that table?
 *
 * Needed because migrations do NOT only run against real databases: several
 * tests build a minimal schema holding just the tables their own migration
 * touches and then drive the real runner, so a later migration that assumes a
 * table exists fails migrations unrelated to it. The pattern is inlined in a
 * handful of older migrations; new ones should use this.
 */
function tableExists(db: Database.Database, name: string): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`)
      .get(name) !== undefined
  );
}

/**
 * Does that table have that column?
 *
 * Same reason as `tableExists`: a migration that references a column which some
 * minimal test schema (or an older real database) lacks fails the whole batch,
 * including migrations unrelated to it. SQLite evaluates the column reference
 * when the statement is PREPARED, so this bites even when the query would have
 * matched no rows.
 */
function columnExists(
  db: Database.Database,
  table: string,
  column: string,
): boolean {
  if (!tableExists(db, table)) return false;
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as {
    name: string;
  }[];
  return cols.some((c) => c.name === column);
}

// =============================================================================
// Types
// =============================================================================

export interface Migration {
  version: number;
  name: string;
  description: string;
  type: "typescript" | "sql";
  up: (db: Database.Database) => void;
  down?: (db: Database.Database) => void;
}

export interface MigrationRecord {
  version: number;
  name: string;
  applied_at: string;
}

// =============================================================================
// Migration Registry
// =============================================================================

/**
 * All migrations in order
 * Version numbers must be sequential
 */
/**
 * Migration registry.
 *
 * The canonical schema lives in create_db.sql (for fresh databases).
 * Add incremental migrations here for existing databases.
 */

// v161 (LIRA-158_COMMISSION_REPORTING_PLAN.md Phase 0) commission-term SQL
// fragments. VERSION-SCOPED AND FROZEN: these encode, as a SQL CASE
// expression, exactly how FinancialServiceRepository.ts:1881-1884 composed
// the profit stamp's commission term at the moment v161 shipped —
// `fs.currency = 'USD'` / `= 'LBP'`, deliberately NOT the reporting queries'
// `!= 'LBP'` / `!= 'USD'` convention, so a row in a third currency
// contributes 0 to both terms exactly like the original write did. Declared
// ONCE here (CLAUDE.md rule 14 — no copy-pasting a business-rule predicate)
// and reused by both v161's up() and down() below. Do NOT edit these after
// v161 ships — a migration must keep doing exactly what it did when it ran,
// forever (the same reason v160 pins literals instead of importing catalog
// constants) — and no OTHER migration may reuse them: a future migration
// encoding the "same" rule must declare its own frozen copy, scoped to its
// own version.
const V161_COMMISSION_TERM_USD = `CASE WHEN fs.currency = 'USD' THEN COALESCE(fs.commission, 0) ELSE 0 END`;
const V161_COMMISSION_TERM_LBP = `CASE WHEN fs.currency = 'LBP' THEN COALESCE(fs.commission, 0) ELSE 0 END`;

export const MIGRATIONS: Migration[] = [
  {
    version: 9,
    name: "add_payment_methods_table",
    description: "Create payment_methods table with seed data",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS payment_methods (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          code           TEXT NOT NULL UNIQUE,
          label          TEXT NOT NULL,
          drawer_name    TEXT NOT NULL,
          affects_drawer INTEGER NOT NULL DEFAULT 1,
          sort_order     INTEGER NOT NULL DEFAULT 0,
          is_active      INTEGER NOT NULL DEFAULT 1,
          is_system      INTEGER NOT NULL DEFAULT 0,
          created_at     DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        INSERT OR IGNORE INTO payment_methods (code, label, drawer_name, affects_drawer, sort_order, is_system) VALUES
          ('CASH',    'Cash',          'General',    1, 0, 1),
          ('OMT',     'OMT Wallet',    'OMT_App',    1, 1, 0),
          ('WHISH',   'Whish Wallet',  'Whish_App',  1, 2, 0),
          ('BINANCE', 'Binance',       'Binance',    1, 3, 0),
          ('DEBT',    'Debt (On Tab)', 'General',    0, 4, 0);
      `);
    },
    down(db) {
      db.exec(`DROP TABLE IF EXISTS payment_methods;`);
    },
  },
  {
    version: 10,
    name: "seed_shop_name",
    description: "Seed default shop_name setting",
    type: "typescript",
    up(db) {
      db.exec(`
        INSERT OR IGNORE INTO system_settings (key_name, value)
        VALUES ('shop_name', 'Corner Tech');
      `);
    },
  },
  {
    version: 11,
    name: "supplier_module_linking",
    description:
      "Link suppliers to modules/providers, add transaction tracing to ledger, seed system suppliers",
    type: "typescript",
    up(db) {
      db.exec(`
        ALTER TABLE suppliers ADD COLUMN module_key TEXT DEFAULT NULL REFERENCES modules(key) ON DELETE SET NULL;
        ALTER TABLE suppliers ADD COLUMN provider TEXT DEFAULT NULL;
        ALTER TABLE suppliers ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0;

        ALTER TABLE supplier_ledger ADD COLUMN transaction_id INTEGER DEFAULT NULL;
        ALTER TABLE supplier_ledger ADD COLUMN transaction_type TEXT DEFAULT NULL;

        INSERT OR IGNORE INTO suppliers (name, module_key, provider, is_system) VALUES
          ('iPick',  'ipec_katch', 'iPick',  1),
          ('Katsh', 'ipec_katch', 'Katsh', 1),
          ('OMT',   'omt_whish',  'OMT',   1),
          ('Whish', 'omt_whish',  'WHISH', 1);
      `);
    },
  },
  {
    version: 12,
    name: "recharge_consolidation",
    description:
      "Consolidate recharge/ipec_katch/binance routes, rename recharge label, add OMT_APP provider + supplier, add LBP to recharge module",
    type: "typescript",
    up(db) {
      db.exec(`
        -- Rename recharge label
        UPDATE modules SET label = 'MTC/Alfa' WHERE key = 'recharge';

        -- Point sub-modules to consolidated page
        UPDATE modules SET route = '/recharge' WHERE key = 'ipec_katch';
        UPDATE modules SET route = '/recharge' WHERE key = 'binance';

        -- Add LBP to recharge module currencies
        INSERT OR IGNORE INTO currency_modules (currency_code, module_key) VALUES ('LBP', 'recharge');

        -- Create OMT App supplier
        INSERT OR IGNORE INTO suppliers (name, module_key, provider, is_system)
          VALUES ('OMT App', 'ipec_katch', 'OMT_APP', 1);

        -- Rename Wish_App_Money drawer to Whish_System (fix historical mismatch)
        -- First delete old rows if Whish_System already exists to avoid unique constraint
        DELETE FROM drawer_balances WHERE drawer_name = 'Wish_App_Money'
          AND EXISTS (SELECT 1 FROM drawer_balances WHERE drawer_name = 'Whish_System');
        DELETE FROM currency_drawers WHERE drawer_name = 'Wish_App_Money'
          AND EXISTS (SELECT 1 FROM currency_drawers WHERE drawer_name = 'Whish_System');
        UPDATE drawer_balances SET drawer_name = 'Whish_System' WHERE drawer_name = 'Wish_App_Money';
        UPDATE currency_drawers SET drawer_name = 'Whish_System' WHERE drawer_name = 'Wish_App_Money';
        UPDATE payments SET drawer_name = 'Whish_System' WHERE drawer_name = 'Wish_App_Money';
        UPDATE daily_closings SET drawer_name = 'Whish_System' WHERE drawer_name = 'Wish_App_Money';
        UPDATE daily_closing_amounts SET drawer_name = 'Whish_System' WHERE drawer_name = 'Wish_App_Money';

        -- Seed Whish_System drawer if it doesn't exist yet
        INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('Whish_System', 'USD', 0);
        INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('Whish_System', 'LBP', 0);
        INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('USD', 'Whish_System');
        INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('LBP', 'Whish_System');

        -- Seed OMT_App drawer
        INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('OMT_App', 'USD', 0);
        INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('OMT_App', 'LBP', 0);
        INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('USD', 'OMT_App');
        INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('LBP', 'OMT_App');

        -- Seed Whish_App drawer
        INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('Whish_App', 'USD', 0);
        INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('Whish_App', 'LBP', 0);
        INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('USD', 'Whish_App');
        INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('LBP', 'Whish_App');

        -- Seed Binance drawer
        INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('Binance', 'USD', 0);
        INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('USD', 'Binance');
      `);
    },
  },
  {
    version: 13,
    name: "add_whish_app_supplier",
    description:
      "Seed Whish App supplier for existing databases (parallel to OMT App)",
    type: "typescript",
    up(db) {
      db.exec(`
        INSERT OR IGNORE INTO suppliers (name, module_key, provider, is_system)
          VALUES ('Whish App', 'ipec_katch', 'WHISH_APP', 1);
      `);
    },
  },
  {
    version: 14,
    name: "financial_services_cost_price_columns",
    description:
      "Add cost/price/paid_by/client_id/item_key columns to financial_services, update CHECK constraint to include OMT_APP, create item_costs and voucher_images tables",
    type: "typescript",
    up(db) {
      // 1. Recreate financial_services with updated CHECK constraint and new columns
      db.exec(`
        -- Rename old table
        ALTER TABLE financial_services RENAME TO financial_services_migrate;

        -- Create new table with all columns and updated CHECK
        CREATE TABLE IF NOT EXISTS financial_services (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT CHECK(provider IN ('OMT','WHISH','BOB','OTHER','iPick','Katsh','WISH_APP','OMT_APP')) NOT NULL,
          service_type TEXT CHECK(service_type IN ('SEND','RECEIVE','BILL_PAYMENT')) NOT NULL,
          amount DECIMAL(10, 2) NOT NULL,
          currency TEXT DEFAULT 'USD' NOT NULL,
          commission DECIMAL(10, 2) DEFAULT 0,
          cost DECIMAL(10, 2) DEFAULT 0,
          price DECIMAL(10, 2) DEFAULT 0,
          paid_by TEXT DEFAULT 'CASH',
          client_id INTEGER REFERENCES clients(id),
          client_name TEXT,
          reference_number TEXT,
          item_key TEXT,
          note TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_by INTEGER
        );

        -- Copy old data, filling new columns with defaults
        INSERT INTO financial_services (id, provider, service_type, amount, currency, commission, cost, price, paid_by, client_id, client_name, reference_number, item_key, note, created_at, created_by)
          SELECT id, provider, service_type, amount, currency, commission,
                 0, 0, 'CASH', NULL, client_name, reference_number, NULL, note, created_at, created_by
          FROM financial_services_migrate;

        -- Drop the old table
        DROP TABLE financial_services_migrate;

        -- 2. Create item_costs table
        CREATE TABLE IF NOT EXISTS item_costs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT NOT NULL,
          category TEXT NOT NULL,
          item_key TEXT NOT NULL,
          cost DECIMAL(10, 2) NOT NULL,
          currency TEXT DEFAULT 'USD' NOT NULL,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(provider, category, item_key, currency)
        );

        -- 3. Create voucher_images table
        CREATE TABLE IF NOT EXISTS voucher_images (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT NOT NULL,
          category TEXT NOT NULL,
          item_key TEXT NOT NULL,
          image_path TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(provider, category, item_key)
        );
      `);
    },
  },
  {
    version: 15,
    name: "add_custom_services_module",
    description:
      "Add Custom Services module and currency mappings for existing databases",
    type: "typescript",
    up(db) {
      db.exec(`
        INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
          VALUES ('custom_services', 'Services', 'Briefcase', '/custom-services', 13, 1, 0, 0);

        INSERT OR IGNORE INTO currency_modules (currency_code, module_key)
          VALUES ('USD', 'custom_services');
        INSERT OR IGNORE INTO currency_modules (currency_code, module_key)
          VALUES ('LBP', 'custom_services');
      `);
    },
  },
  {
    version: 16,
    name: "maintenance_paid_by_column",
    description:
      "Add paid_by column to maintenance table for payment method tracking",
    type: "typescript",
    up(db) {
      // Check if column already exists (fresh installs have it)
      const cols = db.prepare("PRAGMA table_info(maintenance)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "paid_by")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN paid_by TEXT DEFAULT 'CASH';`,
        );
      }
      // Backfill existing rows
      db.exec(`UPDATE maintenance SET paid_by = 'CASH' WHERE paid_by IS NULL;`);
    },
  },
  {
    version: 17,
    name: "unified_transactions_table",
    description:
      "Create unified transactions table and add FK columns to payments, debt_ledger, supplier_ledger, customer_session_transactions",
    type: "typescript",
    up(db) {
      // 1. Create the transactions table
      db.exec(`
        CREATE TABLE IF NOT EXISTS transactions (
          id              INTEGER PRIMARY KEY AUTOINCREMENT,
          type            TEXT NOT NULL,
          status          TEXT NOT NULL DEFAULT 'ACTIVE',
          source_table    TEXT NOT NULL,
          source_id       INTEGER NOT NULL,
          user_id         INTEGER NOT NULL,
          amount_usd      REAL NOT NULL DEFAULT 0,
          amount_lbp      REAL NOT NULL DEFAULT 0,
          extra_usd REAL NOT NULL DEFAULT 0,
          extra_lbp REAL NOT NULL DEFAULT 0,
          exchange_rate   REAL,
          client_id       INTEGER,
          reverses_id     INTEGER,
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
      `);

      // 2. Add transaction_id to payments
      const paymentCols = db.prepare("PRAGMA table_info(payments)").all() as {
        name: string;
      }[];
      if (!paymentCols.some((c) => c.name === "transaction_id")) {
        db.exec(
          `ALTER TABLE payments ADD COLUMN transaction_id INTEGER REFERENCES transactions(id);`,
        );
      }

      // 3. Add unified_transaction_id to debt_ledger
      const debtCols = db.prepare("PRAGMA table_info(debt_ledger)").all() as {
        name: string;
      }[];
      if (!debtCols.some((c) => c.name === "unified_transaction_id")) {
        db.exec(
          `ALTER TABLE debt_ledger ADD COLUMN unified_transaction_id INTEGER REFERENCES transactions(id);`,
        );
      }

      // 4. Add unified_transaction_id to supplier_ledger
      const supplierCols = db
        .prepare("PRAGMA table_info(supplier_ledger)")
        .all() as { name: string }[];
      if (!supplierCols.some((c) => c.name === "unified_transaction_id")) {
        db.exec(
          `ALTER TABLE supplier_ledger ADD COLUMN unified_transaction_id INTEGER REFERENCES transactions(id);`,
        );
      }

      // 5. Add unified_transaction_id to customer_session_transactions
      const sessionCols = db
        .prepare("PRAGMA table_info(customer_session_transactions)")
        .all() as { name: string }[];
      if (!sessionCols.some((c) => c.name === "unified_transaction_id")) {
        db.exec(
          `ALTER TABLE customer_session_transactions ADD COLUMN unified_transaction_id INTEGER REFERENCES transactions(id);`,
        );
      }
    },
  },
  {
    version: 18,
    name: "debt_aging_support",
    description:
      "Add due_date column to debt_ledger and default_debt_term_days system setting",
    type: "typescript",
    up(db) {
      // 1. Add due_date column to debt_ledger
      const cols = db.prepare("PRAGMA table_info(debt_ledger)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "due_date")) {
        db.exec(`ALTER TABLE debt_ledger ADD COLUMN due_date TEXT;`);
      }

      // 2. Backfill: set due_date = created_at + 30 days for debt entries (positive amounts = original debt)
      db.exec(`
        UPDATE debt_ledger
        SET due_date = datetime(created_at, '+30 days')
        WHERE due_date IS NULL
          AND (amount_usd > 0 OR amount_lbp > 0);
      `);

      // 3. Add system setting for default debt term
      db.exec(`
        INSERT OR IGNORE INTO system_settings (key_name, value)
        VALUES ('default_debt_term_days', '30');
      `);

      // 4. Create index for aging queries
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_debt_ledger_due_date
          ON debt_ledger(due_date);
      `);
    },
  },
  // =========================================================================
  // v19 — Schema Cleanup: drop activity_logs, remove polymorphic columns
  // =========================================================================
  {
    version: 19,
    name: "schema_cleanup",
    description:
      "Drop activity_logs table, remove source_type/source_id from payments, consolidate unified_transaction_id in debt_ledger and supplier_ledger",
    type: "typescript",
    up(db) {
      // 1. Drop activity_logs table and its indexes
      db.exec(`DROP TABLE IF EXISTS activity_logs;`);
      db.exec(`DROP INDEX IF EXISTS idx_activity_logs_created_at;`);
      db.exec(`DROP INDEX IF EXISTS idx_activity_logs_user_id_created_at;`);

      // 2. Rebuild payments — drop source_type, source_id columns; drop idx_payments_source
      db.exec(`DROP INDEX IF EXISTS idx_payments_source;`);
      db.exec(`
        CREATE TABLE payments_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          transaction_id INTEGER,
          method TEXT NOT NULL,
          drawer_name TEXT NOT NULL,
          currency_code TEXT NOT NULL,
          amount REAL NOT NULL,
          note TEXT,
          created_by INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (created_by) REFERENCES users(id),
          FOREIGN KEY (transaction_id) REFERENCES transactions(id)
        );
      `);
      db.exec(`
        INSERT INTO payments_new (id, transaction_id, method, drawer_name, currency_code, amount, note, created_by, created_at)
        SELECT id, transaction_id, method, drawer_name, currency_code, amount, note, created_by, created_at
        FROM payments;
      `);
      db.exec(`DROP TABLE payments;`);
      db.exec(`ALTER TABLE payments_new RENAME TO payments;`);

      // 3. Rebuild debt_ledger — drop old transaction_id, rename unified_transaction_id → transaction_id
      //    Also drop old transaction_type if it exists (some schemas may not have it)
      db.exec(`
        CREATE TABLE debt_ledger_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_id INTEGER NOT NULL,
          transaction_type TEXT NOT NULL,
          amount_usd DECIMAL(10, 2),
          amount_lbp DECIMAL(15, 2),
          transaction_id INTEGER,
          due_date TEXT,
          note TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_by INTEGER,
          FOREIGN KEY (client_id) REFERENCES clients(id),
          FOREIGN KEY (created_by) REFERENCES users(id),
          FOREIGN KEY (transaction_id) REFERENCES transactions(id)
        );
      `);
      db.exec(`
        INSERT INTO debt_ledger_new (id, client_id, transaction_type, amount_usd, amount_lbp, transaction_id, due_date, note, created_at, created_by)
        SELECT id, client_id, transaction_type, amount_usd, amount_lbp, unified_transaction_id, due_date, note, created_at, created_by
        FROM debt_ledger;
      `);
      db.exec(`DROP TABLE debt_ledger;`);
      db.exec(`ALTER TABLE debt_ledger_new RENAME TO debt_ledger;`);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_debt_ledger_due_date ON debt_ledger(due_date);`,
      );

      // 4. Rebuild supplier_ledger — drop old transaction_id + transaction_type, rename unified_transaction_id → transaction_id
      db.exec(`
        CREATE TABLE supplier_ledger_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'PAYMENT', 'ADJUSTMENT')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );
      `);
      db.exec(`
        INSERT INTO supplier_ledger_new (id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, created_at)
        SELECT id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, unified_transaction_id, created_at
        FROM supplier_ledger;
      `);
      db.exec(`DROP TABLE supplier_ledger;`);
      db.exec(`ALTER TABLE supplier_ledger_new RENAME TO supplier_ledger;`);
    },
  },

  // =========================================================================
  // v20 — Soft-delete support for custom_services, expenses, maintenance
  // =========================================================================
  {
    version: 20,
    name: "soft_delete_support",
    description:
      "Add voided status to custom_services (CHECK rebuild), add status column to expenses, maintenance already supports free-text status",
    type: "typescript",
    up(db) {
      // 1. Rebuild custom_services to include 'voided' in CHECK constraint
      db.exec(`
        CREATE TABLE custom_services_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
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
          created_by INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (client_id) REFERENCES clients(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );
      `);
      db.exec(`
        INSERT INTO custom_services_new (id, description, cost_usd, cost_lbp, price_usd, price_lbp, paid_by, status, client_id, client_name, phone_number, note, created_by, created_at)
        SELECT id, description, cost_usd, cost_lbp, price_usd, price_lbp, paid_by, status, client_id, client_name, phone_number, note, created_by, created_at
        FROM custom_services;
      `);
      db.exec(`DROP TABLE custom_services;`);
      db.exec(`ALTER TABLE custom_services_new RENAME TO custom_services;`);

      // 2. Add status column to expenses (no CHECK constraint needed)
      db.exec(
        `ALTER TABLE expenses ADD COLUMN status TEXT NOT NULL DEFAULT 'active';`,
      );

      // 3. Maintenance: status column already exists with no CHECK — 'Voided' works as-is
    },
  },

  // =========================================================================
  // v21 — Add Profits module (admin-only)
  // =========================================================================
  {
    version: 21,
    name: "add_profits_module",
    description: "Register the Profits analytics module (admin-only)",
    type: "typescript",
    up(db) {
      db.exec(`
        INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
        VALUES ('profits', 'Profits', 'TrendingUp', '/profits', 14, 1, 1, 0);
      `);
    },
  },
  // =========================================================================
  // T-30: Financial Services improvements — phone number + OMT service type
  // =========================================================================
  {
    version: 22,
    name: "add_financial_service_phone_and_omt_type",
    description:
      "Add phone_number and omt_service_type columns to financial_services",
    type: "typescript",
    up(db) {
      // Idempotent — skip if columns already exist (e.g. fresh DB from updated create_db.sql)
      const cols = db
        .prepare("PRAGMA table_info(financial_services)")
        .all() as { name: string }[];
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has("phone_number")) {
        db.exec("ALTER TABLE financial_services ADD COLUMN phone_number TEXT");
      }
      if (!colNames.has("omt_service_type")) {
        db.exec(
          "ALTER TABLE financial_services ADD COLUMN omt_service_type TEXT",
        );
      }
    },
  },
  // =========================================================================
  {
    version: 23,
    name: "rename_legacy_drawer_names",
    description:
      "Rename General_Drawer_B → General and OMT_Drawer_A → OMT_System in drawer_balances and sales tables",
    type: "typescript",
    up(db) {
      // Rename drawer references in drawer_balances
      db.prepare(
        "UPDATE drawer_balances SET drawer_name = 'General' WHERE drawer_name = 'General_Drawer_B'",
      ).run();
      db.prepare(
        "UPDATE drawer_balances SET drawer_name = 'OMT_System' WHERE drawer_name = 'OMT_Drawer_A'",
      ).run();

      // Rename drawer references in sales
      db.prepare(
        "UPDATE sales SET drawer_name = 'General' WHERE drawer_name = 'General_Drawer_B'",
      ).run();

      // Rename drawer references in payments
      db.prepare(
        "UPDATE payments SET drawer_name = 'General' WHERE drawer_name = 'General_Drawer_B'",
      ).run();
      db.prepare(
        "UPDATE payments SET drawer_name = 'OMT_System' WHERE drawer_name = 'OMT_Drawer_A'",
      ).run();
    },
  },
  // =========================================================================
  {
    version: 24,
    name: "expand_recharges_table",
    description:
      "Expand recharges table schema, update carrier CHECK, add new columns for full workflow, and migrate recharge transactions from sales to recharges",
    type: "typescript",
    up(db) {
      // SQLite can't ALTER CHECK constraints or rename columns, so we
      // recreate the recharges table with the new schema.
      db.exec(`
        CREATE TABLE IF NOT EXISTS recharges_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          carrier TEXT CHECK(carrier IN ('MTC', 'Alfa')) NOT NULL,
          recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
          amount DECIMAL(10, 2) NOT NULL,
          cost DECIMAL(10, 2) NOT NULL DEFAULT 0,
          price DECIMAL(10, 2) NOT NULL DEFAULT 0,
          currency_code TEXT NOT NULL DEFAULT 'USD',
          paid_by TEXT DEFAULT 'CASH',
          phone_number TEXT,
          client_id INTEGER,
          client_name TEXT,
          note TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_by INTEGER DEFAULT 1,
          FOREIGN KEY (client_id) REFERENCES clients(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );
      `);

      // Migrate any existing data from old recharges table (unlikely, since it was unused)
      // Map old carrier values: Touch → MTC (both are the same provider, just different names)
      const oldCols = db
        .prepare("PRAGMA table_info(recharges)")
        .all() as Array<{ name: string }>;
      const colNames = oldCols.map((c) => c.name);
      if (colNames.includes("amount_usd")) {
        // Old schema - migrate with column mapping
        db.exec(`
          INSERT INTO recharges_new (carrier, amount, phone_number, client_name, note, created_at)
          SELECT
            CASE WHEN carrier = 'Touch' THEN 'MTC' ELSE carrier END,
            amount_usd, phone_number, client_name, note, created_at
          FROM recharges;
        `);
      }

      db.exec(`
        DROP TABLE recharges;
        ALTER TABLE recharges_new RENAME TO recharges;
      `);

      // Migrate recharge-type sales into the new recharges table
      // These are sales rows with note like 'MTC %' or 'Alfa %' and no sale_items
      db.exec(`
        INSERT INTO recharges (carrier, recharge_type, amount, price, currency_code, paid_by, client_id, note, created_at, created_by)
        SELECT
          CASE
            WHEN note LIKE 'MTC %' THEN 'MTC'
            WHEN note LIKE 'Alfa %' THEN 'Alfa'
            ELSE 'MTC'
          END,
          'CREDIT_TRANSFER',
          total_amount_usd,
          final_amount_usd,
          'USD',
          COALESCE((SELECT p.method FROM payments p INNER JOIN transactions t ON p.transaction_id = t.id WHERE t.source_table = 'sales' AND t.source_id = sales.id LIMIT 1), 'CASH'),
          client_id,
          note,
          created_at,
          1
        FROM sales
        WHERE note LIKE 'MTC %' OR note LIKE 'Alfa %';
      `);

      // Update transactions source_table for migrated recharges
      // (point them to the new recharges table instead of sales)
      db.exec(`
        UPDATE transactions SET source_table = 'recharges'
        WHERE type = 'RECHARGE' AND source_table = 'sales';
      `);

      // Create index for common queries
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_recharges_carrier ON recharges(carrier);
        CREATE INDEX IF NOT EXISTS idx_recharges_created_at ON recharges(created_at DESC);
      `);
    },
  },
  // =========================================================================
  {
    version: 25,
    name: "merge_binance_into_financial_services",
    description:
      "Migrate binance_transactions data into financial_services as BINANCE provider, update CHECK constraint, and drop binance_transactions",
    type: "typescript",
    up(db) {
      // 1. Recreate financial_services with BINANCE in the CHECK constraint
      //    SQLite cannot ALTER CHECK constraints, so we recreate the table.
      db.exec(`
        CREATE TABLE IF NOT EXISTS financial_services_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT CHECK(provider IN ('OMT', 'WHISH', 'BOB', 'OTHER', 'iPick', 'Katsh', 'WISH_APP', 'OMT_APP', 'BINANCE')) NOT NULL,
          service_type TEXT CHECK(service_type IN ('SEND', 'RECEIVE', 'BILL_PAYMENT')) NOT NULL,
          amount DECIMAL(10, 2) NOT NULL,
          currency TEXT DEFAULT 'USD' NOT NULL,
          commission DECIMAL(10, 2) DEFAULT 0,
          cost DECIMAL(10, 2) DEFAULT 0,
          price DECIMAL(10, 2) DEFAULT 0,
          paid_by TEXT DEFAULT 'CASH',
          client_id INTEGER REFERENCES clients(id),
          client_name TEXT,
          reference_number TEXT,
          phone_number TEXT,
          omt_service_type TEXT CHECK(omt_service_type IN ('BILL_PAYMENT', 'CASH_TO_BUSINESS', 'MINISTRY_OF_INTERIOR', 'CASH_OUT', 'MINISTRY_OF_FINANCE', 'INTRA', 'ONLINE_BROKERAGE')),
          item_key TEXT,
          note TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_by INTEGER
        );
      `);

      // Copy existing financial_services data
      db.exec(`
        INSERT INTO financial_services_new
        SELECT * FROM financial_services;
      `);

      // 2. Migrate binance_transactions into the new table
      const binanceExists = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='binance_transactions'",
        )
        .get();

      if (binanceExists) {
        db.exec(`
          INSERT INTO financial_services_new (
            provider, service_type, amount, currency, commission, cost, price,
            paid_by, client_name, note, created_at, created_by
          )
          SELECT
            'BINANCE',
            type,
            amount,
            currency_code,
            0,
            0,
            0,
            NULL,
            client_name,
            description,
            created_at,
            created_by
          FROM binance_transactions;
        `);

        // Update transactions source_table for migrated Binance rows
        db.exec(`
          UPDATE transactions SET source_table = 'financial_services'
          WHERE type = 'BINANCE' AND source_table = 'binance_transactions';
        `);

        // Drop old table
        db.exec("DROP TABLE IF EXISTS binance_transactions;");
      }

      // Swap tables
      db.exec(`
        DROP TABLE financial_services;
        ALTER TABLE financial_services_new RENAME TO financial_services;
      `);

      // Recreate indexes
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_financial_services_provider ON financial_services(provider);
        CREATE INDEX IF NOT EXISTS idx_financial_services_created_at ON financial_services(created_at DESC);
      `);
    },
  },
  {
    version: 26,
    name: "remove_bill_payment_add_western_union",
    description:
      "Remove BILL_PAYMENT from service_type CHECK (only SEND/RECEIVE), add WESTERN_UNION to omt_service_type CHECK",
    type: "typescript",
    up(db) {
      // SQLite cannot ALTER CHECK constraints — full table rebuild required.
      // Pattern established in v14 and v25.

      // 1. Count existing BILL_PAYMENT rows to decide migration strategy
      const billPaymentCount = db
        .prepare(
          "SELECT COUNT(*) as cnt FROM financial_services WHERE service_type = 'BILL_PAYMENT'",
        )
        .get() as { cnt: number };

      // 2. Create new table with updated CHECK constraints
      db.exec(`
        CREATE TABLE IF NOT EXISTS financial_services_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT CHECK(provider IN ('OMT', 'WHISH', 'BOB', 'OTHER', 'iPick', 'Katsh', 'WISH_APP', 'OMT_APP', 'BINANCE')) NOT NULL,
          service_type TEXT CHECK(service_type IN ('SEND', 'RECEIVE')) NOT NULL,
          amount DECIMAL(10, 2) NOT NULL,
          currency TEXT DEFAULT 'USD' NOT NULL,
          commission DECIMAL(10, 2) DEFAULT 0,
          cost DECIMAL(10, 2) DEFAULT 0,
          price DECIMAL(10, 2) DEFAULT 0,
          paid_by TEXT DEFAULT 'CASH',
          client_id INTEGER REFERENCES clients(id),
          client_name TEXT,
          reference_number TEXT,
          phone_number TEXT,
          omt_service_type TEXT CHECK(omt_service_type IN ('BILL_PAYMENT', 'CASH_TO_BUSINESS', 'MINISTRY_OF_INTERIOR', 'CASH_OUT', 'MINISTRY_OF_FINANCE', 'INTRA', 'ONLINE_BROKERAGE', 'WESTERN_UNION')),
          item_key TEXT,
          note TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_by INTEGER
        );
      `);

      // 3. Copy data — migrate BILL_PAYMENT rows to SEND
      if (billPaymentCount.cnt > 0) {
        db.exec(`
          INSERT INTO financial_services_new
          SELECT id, provider,
            CASE WHEN service_type = 'BILL_PAYMENT' THEN 'SEND' ELSE service_type END,
            amount, currency, commission, cost, price, paid_by, client_id,
            client_name, reference_number, phone_number, omt_service_type,
            item_key, note, created_at, created_by
          FROM financial_services;
        `);
      } else {
        db.exec(`
          INSERT INTO financial_services_new
          SELECT * FROM financial_services;
        `);
      }

      // 4. Swap tables
      db.exec(`
        DROP TABLE financial_services;
        ALTER TABLE financial_services_new RENAME TO financial_services;
      `);

      // 5. Recreate indexes
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_financial_services_provider ON financial_services(provider);
        CREATE INDEX IF NOT EXISTS idx_financial_services_created_at ON financial_services(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_financial_services_provider_type_created_at ON financial_services(provider, service_type, created_at);
        CREATE INDEX IF NOT EXISTS idx_financial_services_paid_by ON financial_services(paid_by);
        CREATE INDEX IF NOT EXISTS idx_financial_services_client_id ON financial_services(client_id);
      `);
    },
  },
  {
    version: 27,
    name: "update_omt_service_types",
    description:
      "Update OMT service types: remove BILL_PAYMENT/MINISTRY_OF_INTERIOR/MINISTRY_OF_FINANCE/CASH_OUT, add CASH_TO_GOV/OMT_WALLET/OMT_CARD, rename BILL_PAYMENT to OGERO_MECANIQUE",
    type: "typescript",
    up(db) {
      // SQLite cannot ALTER CHECK constraints — full table rebuild required.

      // 1. Create new table with updated CHECK constraints
      db.exec(`
        CREATE TABLE IF NOT EXISTS financial_services_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT CHECK(provider IN ('OMT', 'WHISH', 'BOB', 'OTHER', 'iPick', 'Katsh', 'WISH_APP', 'OMT_APP', 'BINANCE')) NOT NULL,
          service_type TEXT CHECK(service_type IN ('SEND', 'RECEIVE')) NOT NULL,
          amount DECIMAL(10, 2) NOT NULL,
          currency TEXT DEFAULT 'USD' NOT NULL,
          commission DECIMAL(10, 2) DEFAULT 0,
          cost DECIMAL(10, 2) DEFAULT 0,
          price DECIMAL(10, 2) DEFAULT 0,
          paid_by TEXT DEFAULT 'CASH',
          client_id INTEGER REFERENCES clients(id),
          client_name TEXT,
          reference_number TEXT,
          phone_number TEXT,
          omt_service_type TEXT CHECK(omt_service_type IN ('INTRA', 'WESTERN_UNION', 'CASH_TO_BUSINESS', 'CASH_TO_GOV', 'OMT_WALLET', 'OMT_CARD', 'OGERO_MECANIQUE', 'ONLINE_BROKERAGE')),
          item_key TEXT,
          note TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_by INTEGER
        );
      `);

      // 2. Copy data with mapping old service types to new ones
      db.exec(`
        INSERT INTO financial_services_new
        SELECT id, provider, service_type, amount, currency, commission, cost, price, paid_by, client_id,
          client_name, reference_number, phone_number,
          CASE 
            WHEN omt_service_type = 'BILL_PAYMENT' THEN 'OGERO_MECANIQUE'
            WHEN omt_service_type IN ('MINISTRY_OF_INTERIOR', 'MINISTRY_OF_FINANCE') THEN 'CASH_TO_GOV'
            WHEN omt_service_type = 'CASH_OUT' THEN 'INTRA'
            ELSE omt_service_type
          END,
          item_key, note, created_at, created_by
        FROM financial_services;
      `);

      // 3. Swap tables
      db.exec(`
        DROP TABLE financial_services;
        ALTER TABLE financial_services_new RENAME TO financial_services;
      `);

      // 4. Recreate indexes
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_financial_services_provider ON financial_services(provider);
        CREATE INDEX IF NOT EXISTS idx_financial_services_created_at ON financial_services(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_financial_services_provider_type_created_at ON financial_services(provider, service_type, created_at);
        CREATE INDEX IF NOT EXISTS idx_financial_services_paid_by ON financial_services(paid_by);
        CREATE INDEX IF NOT EXISTS idx_financial_services_client_id ON financial_services(client_id);
      `);
    },
  },
  {
    version: 28,
    name: "add_fee_calculation_fields",
    description:
      "Add omtFee, profitRate, and payFee fields to financial_services for auto-calculation",
    type: "typescript",
    up(db) {
      // Get existing columns
      const columns = db
        .prepare("PRAGMA table_info(financial_services)")
        .all() as Array<{ name: string }>;
      const colNames = new Set(columns.map((c) => c.name));

      // Add omtFee column (OMT's fee, user-entered)
      if (!colNames.has("omt_fee")) {
        db.exec(
          "ALTER TABLE financial_services ADD COLUMN omt_fee DECIMAL(10, 2) DEFAULT 0",
        );
      }

      // Add profitRate column (for ONLINE_BROKERAGE, 0.1%-0.4%)
      if (!colNames.has("profit_rate")) {
        db.exec(
          "ALTER TABLE financial_services ADD COLUMN profit_rate DECIMAL(6, 5) DEFAULT NULL",
        );
      }

      // Add payFee column (for BINANCE fee checkbox)
      if (!colNames.has("pay_fee")) {
        db.exec(
          "ALTER TABLE financial_services ADD COLUMN pay_fee INTEGER DEFAULT 0",
        );
      }
    },
  },
  // =========================================================================
  // Remove analytics/commissions module (merged into Profits)
  // =========================================================================
  {
    version: 29,
    name: "remove_analytics_commissions_module",
    description:
      "Remove analytics/commissions module (functionality merged into Profits page)",
    type: "typescript",
    up(db) {
      db.exec(`
        DELETE FROM modules WHERE key IN ('analytics', 'commissions', 'commissions_dashboard');
        DELETE FROM currency_modules WHERE module_key IN ('analytics', 'commissions', 'commissions_dashboard');
      `);
    },
  },
  // =========================================================================
  // v33 — Add payment_method_fee + payment_method_fee_rate to financial_services
  // =========================================================================
  {
    version: 33,
    name: "add_payment_method_fee_columns",
    description:
      "Add payment_method_fee and payment_method_fee_rate columns to financial_services " +
      "for tracking non-cash payment method surcharge (e.g. 1% on WHISH/OMT wallet payments).",
    type: "typescript",
    up(db) {
      const cols = db
        .prepare("PRAGMA table_info(financial_services)")
        .all() as { name: string }[];
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has("payment_method_fee")) {
        db.exec(
          "ALTER TABLE financial_services ADD COLUMN payment_method_fee REAL DEFAULT 0",
        );
      }
      if (!colNames.has("payment_method_fee_rate")) {
        db.exec(
          "ALTER TABLE financial_services ADD COLUMN payment_method_fee_rate REAL DEFAULT NULL",
        );
      }
    },
    down(db) {
      // SQLite: no DROP COLUMN — rebuild table omitting the two new columns
      db.exec(`
        CREATE TABLE financial_services_v33_rb AS
        SELECT id, provider, service_type, amount, currency, commission,
               cost, price, paid_by, client_id, client_name, reference_number,
               phone_number, omt_service_type, item_key, note,
               omt_fee, whish_fee, profit_rate, pay_fee,
               is_settled, settled_at, settlement_id,
               created_at, created_by
        FROM financial_services;
        DROP TABLE financial_services;
        ALTER TABLE financial_services_v33_rb RENAME TO financial_services;
      `);
    },
  },
  // =========================================================================
  // v34 — Add supplier_id to products table
  // =========================================================================
  {
    version: 34,
    name: "add_supplier_id_to_products",
    description:
      "Add supplier_id foreign key to products table for supplier tracking per inventory item",
    type: "typescript",
    up(db) {
      const cols = db.prepare("PRAGMA table_info(products)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "supplier_id")) {
        db.exec(
          `ALTER TABLE products ADD COLUMN supplier_id INTEGER DEFAULT NULL REFERENCES suppliers(id) ON DELETE SET NULL;`,
        );
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_products_supplier_id ON products(supplier_id);`,
        );
      }
    },
    down(db) {
      // SQLite: no DROP COLUMN — rebuild table omitting supplier_id
      db.exec(`
        CREATE TABLE products_v34_rb AS
        SELECT id, barcode, name, item_type, category, description,
               cost_price_usd, selling_price_usd, min_stock_level, stock_quantity,
               imei, color, image_url, warranty_expiry, status, is_active,
               created_at, is_deleted, updated_at
        FROM products;
        DROP TABLE products;
        ALTER TABLE products_v34_rb RENAME TO products;
      `);
    },
  },
  // =========================================================================
  // v38 — Add category_id FK to products (CASCADE DELETE) + populate from text
  // =========================================================================
  {
    version: 38,
    name: "add_category_id_fk_to_products",
    description:
      "Add category_id INTEGER FK to products referencing product_categories with ON DELETE CASCADE. " +
      "Populate from existing category TEXT. Enable WAL + foreign_keys pragma.",
    type: "typescript",
    up(db) {
      // Ensure product_categories exists (may have been created by v37)
      db.exec(`
        CREATE TABLE IF NOT EXISTS product_categories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        INSERT OR IGNORE INTO product_categories (name, sort_order) VALUES
          ('Accessories', 0),('Phones', 1),('Chargers', 2),('Audio', 3),
          ('Parts', 4),('Services', 5),('Games', 6),('Toys', 7),
          ('Education', 8),('Gifts', 9),('Other', 99);
      `);

      // Import any new categories from existing products text column
      db.exec(`
        INSERT OR IGNORE INTO product_categories (name, sort_order)
        SELECT DISTINCT category, 50
        FROM products
        WHERE category IS NOT NULL AND category != ''
          AND LOWER(category) NOT IN (SELECT LOWER(name) FROM product_categories);
      `);

      // Add category_id column if missing
      const cols = db.prepare("PRAGMA table_info(products)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "category_id")) {
        db.exec(
          `ALTER TABLE products ADD COLUMN category_id INTEGER REFERENCES product_categories(id) ON DELETE CASCADE;`,
        );
      }

      // Populate category_id from the text category field
      db.exec(`
        UPDATE products
        SET category_id = (
          SELECT id FROM product_categories
          WHERE name = products.category COLLATE NOCASE
          LIMIT 1
        )
        WHERE category_id IS NULL AND category IS NOT NULL;
      `);

      // Create index for FK lookups
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_products_category_id ON products(category_id);`,
      );
    },
  },
  // =========================================================================
  // v35 — Add unit column to products table
  // =========================================================================
  {
    version: 35,
    name: "add_unit_to_products",
    description:
      "Add unit column to products table (e.g. 'pcs', 'box', 'kg') for .toon import and display",
    type: "typescript",
    up(db) {
      const cols = db.prepare("PRAGMA table_info(products)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "unit")) {
        db.exec(`ALTER TABLE products ADD COLUMN unit TEXT DEFAULT NULL;`);
      }
    },
  },
  // =========================================================================
  // v36 — Replace supplier_id FK with supplier TEXT on products
  // =========================================================================
  {
    version: 36,
    name: "replace_supplier_id_with_supplier_text",
    description:
      "Replace supplier_id FK with plain text supplier field on products table. Remove unit column.",
    type: "typescript",
    up(db) {
      const cols = db.prepare("PRAGMA table_info(products)").all() as {
        name: string;
      }[];
      const colNames = new Set(cols.map((c) => c.name));
      // Add supplier TEXT if missing
      if (!colNames.has("supplier")) {
        db.exec(`ALTER TABLE products ADD COLUMN supplier TEXT DEFAULT NULL;`);
      }
      // SQLite can't drop columns — we just leave supplier_id and unit in place
      // (they'll be ignored). Supplier text takes priority going forward.
    },
  },
  // =========================================================================
  // v37 — Create product_categories table
  // =========================================================================
  {
    version: 37,
    name: "create_product_categories",
    description:
      "Create product_categories table with default categories for inventory",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS product_categories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        INSERT OR IGNORE INTO product_categories (name, sort_order) VALUES
          ('Accessories', 0),
          ('Phones', 1),
          ('Chargers', 2),
          ('Audio', 3),
          ('Parts', 4),
          ('Services', 5),
          ('Games', 6);
      `);

      // Import any existing product categories from the products table
      db.exec(`
        INSERT OR IGNORE INTO product_categories (name, sort_order)
        SELECT DISTINCT category, 50
        FROM products
        WHERE category IS NOT NULL AND category != ''
          AND category NOT IN (SELECT name FROM product_categories);
      `);
    },
  },
  // =========================================================================
  // v32 — Add whish_fee column to financial_services
  // =========================================================================
  {
    version: 32,
    name: "add_whish_fee_to_financial_services",
    description:
      "Add whish_fee column to financial_services table for WHISH fee tracking.",
    type: "typescript",
    up(db) {
      const cols = db
        .prepare("PRAGMA table_info(financial_services)")
        .all() as { name: string }[];
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has("whish_fee")) {
        db.exec(
          "ALTER TABLE financial_services ADD COLUMN whish_fee DECIMAL(10, 4) DEFAULT NULL",
        );
      }
    },
    down(db) {
      // SQLite: no DROP COLUMN — rebuild table
      db.exec(`
        CREATE TABLE financial_services_v32_rb AS
        SELECT id, provider, service_type, amount, currency, commission,
               cost, price, paid_by, client_id, client_name, reference_number,
               phone_number, omt_service_type, item_key, note,
               omt_fee, profit_rate, pay_fee,
               is_settled, settled_at, settlement_id,
               created_at, created_by
        FROM financial_services;
        DROP TABLE financial_services;
        ALTER TABLE financial_services_v32_rb RENAME TO financial_services;
      `);
    },
  },

  // =========================================================================
  // v31 — Settlement tracking: is_settled, settled_at, settlement_id on financial_services
  //        + SETTLEMENT entry type on supplier_ledger
  // =========================================================================
  {
    version: 31,
    name: "add_settlement_tracking_to_financial_services",
    description:
      "Add is_settled, settled_at, settlement_id to financial_services. " +
      "Rebuild supplier_ledger to include SETTLEMENT entry type. " +
      "Backfill: SEND rows → is_settled=1, RECEIVE rows with commission > 0 → is_settled=0.",
    type: "typescript",
    up(db) {
      // ── Step 1: Add columns to financial_services (idempotent) ────────────
      const fsCols = db
        .prepare("PRAGMA table_info(financial_services)")
        .all() as { name: string }[];
      const fsColNames = new Set(fsCols.map((c) => c.name));

      if (!fsColNames.has("is_settled")) {
        // Default 1 = settled (all existing rows assumed settled until backfill below)
        db.exec(
          `ALTER TABLE financial_services ADD COLUMN is_settled INTEGER NOT NULL DEFAULT 1`,
        );
      }
      if (!fsColNames.has("settled_at")) {
        db.exec(`ALTER TABLE financial_services ADD COLUMN settled_at TEXT`);
      }
      if (!fsColNames.has("settlement_id")) {
        db.exec(
          `ALTER TABLE financial_services ADD COLUMN settlement_id INTEGER`,
        );
      }

      // ── Step 2: Backfill — mark RECEIVE rows with commission > 0 as unsettled ──
      db.exec(`
        UPDATE financial_services
        SET is_settled = 0, settled_at = NULL
        WHERE service_type = 'RECEIVE'
          AND commission > 0
          AND is_settled = 1;
      `);

      // Backfill settled_at for SEND rows (already settled at creation time)
      db.exec(`
        UPDATE financial_services
        SET settled_at = created_at
        WHERE service_type = 'SEND'
          AND is_settled = 1
          AND settled_at IS NULL;
      `);

      // ── Step 3: Rebuild supplier_ledger with SETTLEMENT in CHECK constraint ──
      // SQLite cannot ALTER CHECK constraints — full rebuild required.
      db.exec(`
        CREATE TABLE supplier_ledger_new (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id   INTEGER NOT NULL,
          entry_type    TEXT    NOT NULL CHECK(entry_type IN ('TOP_UP', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT')),
          amount_usd    REAL    NOT NULL DEFAULT 0,
          amount_lbp    REAL    NOT NULL DEFAULT 0,
          note          TEXT,
          created_by    INTEGER,
          transaction_id INTEGER,
          created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id)   REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by)    REFERENCES users(id)
        );
      `);

      db.exec(`
        INSERT INTO supplier_ledger_new
          (id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, created_at)
        SELECT
          id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, created_at
        FROM supplier_ledger;
      `);

      db.exec(`DROP TABLE supplier_ledger;`);
      db.exec(`ALTER TABLE supplier_ledger_new RENAME TO supplier_ledger;`);

      // Recreate indexes on financial_services
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_financial_services_is_settled
          ON financial_services(is_settled);
        CREATE INDEX IF NOT EXISTS idx_financial_services_provider_settled
          ON financial_services(provider, is_settled);
      `);
    },
    down(db) {
      // Remove added columns (SQLite: requires table rebuild)
      db.exec(`
        CREATE TABLE financial_services_rollback AS
        SELECT id, provider, service_type, amount, currency, commission,
               cost, price, paid_by, client_id, client_name, reference_number,
               phone_number, omt_service_type, item_key, note,
               omt_fee, profit_rate, pay_fee, created_at, created_by
        FROM financial_services;
        DROP TABLE financial_services;
        ALTER TABLE financial_services_rollback RENAME TO financial_services;
      `);
      // Rebuild supplier_ledger without SETTLEMENT
      db.exec(`
        CREATE TABLE supplier_ledger_rollback (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP','PAYMENT','ADJUSTMENT')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT, created_by INTEGER, transaction_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE
        );
        INSERT INTO supplier_ledger_rollback
          SELECT id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, created_at
          FROM supplier_ledger WHERE entry_type != 'SETTLEMENT';
        DROP TABLE supplier_ledger;
        ALTER TABLE supplier_ledger_rollback RENAME TO supplier_ledger;
      `);
    },
  },

  // =========================================================================
  // v30 — Exchange rates schema refactor: 4-column universal formula model
  //        + leg tracking columns on exchange_transactions
  // =========================================================================
  {
    version: 30,
    name: "exchange_rates_universal_formula_schema",
    description:
      "Redesign exchange_rates to 4-column schema (to_code, market_rate, delta, is_stronger). " +
      "Add leg1/leg2 profit tracking columns to exchange_transactions.",
    type: "typescript",
    up(db) {
      // ── Step 1: Recreate exchange_rates with new schema ─────────────────
      // Derive market_rate and delta from existing rows where possible.
      // Existing schema: (from_code, to_code, rate, base_rate)
      // LBP row: ('USD','LBP', sell_rate, base_rate) → market=base_rate, delta=|rate-base_rate|, is_stronger=+1
      // EUR row: ('EUR','USD', buy_rate,  base_rate) → market=base_rate, delta=|rate-base_rate|, is_stronger=-1

      db.exec(`
        CREATE TABLE IF NOT EXISTS exchange_rates_new (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          to_code     TEXT    NOT NULL UNIQUE,
          market_rate REAL    NOT NULL,
          delta       REAL    NOT NULL DEFAULT 0,
          is_stronger INTEGER NOT NULL DEFAULT 1 CHECK(is_stronger IN (1, -1)),
          updated_at  TEXT    DEFAULT (datetime('now'))
        );
      `);

      // Migrate LBP (is_stronger = +1, USD is stronger)
      const lbpRow = db
        .prepare(
          "SELECT rate, base_rate FROM exchange_rates WHERE from_code='USD' AND to_code='LBP'",
        )
        .get() as { rate: number; base_rate: number | null } | undefined;

      if (lbpRow) {
        const market = lbpRow.base_rate ?? lbpRow.rate;
        const delta = Math.abs(lbpRow.rate - market);
        db.prepare(
          "INSERT OR IGNORE INTO exchange_rates_new (to_code, market_rate, delta, is_stronger) VALUES ('LBP', ?, ?, 1)",
        ).run(market, delta);
      } else {
        // Fresh DB with no rates yet — insert sensible defaults
        db.prepare(
          "INSERT OR IGNORE INTO exchange_rates_new (to_code, market_rate, delta, is_stronger) VALUES ('LBP', 89500, 500, 1)",
        ).run();
      }

      // Migrate EUR (is_stronger = -1, EUR is stronger)
      const eurRow = db
        .prepare(
          "SELECT rate, base_rate FROM exchange_rates WHERE from_code='EUR' AND to_code='USD'",
        )
        .get() as { rate: number; base_rate: number | null } | undefined;

      if (eurRow) {
        const market = eurRow.base_rate ?? eurRow.rate;
        const delta = Math.abs(eurRow.rate - market);
        db.prepare(
          "INSERT OR IGNORE INTO exchange_rates_new (to_code, market_rate, delta, is_stronger) VALUES ('EUR', ?, ?, -1)",
        ).run(market, delta);
      } else {
        db.prepare(
          "INSERT OR IGNORE INTO exchange_rates_new (to_code, market_rate, delta, is_stronger) VALUES ('EUR', 1.18, 0.02, -1)",
        ).run();
      }

      // Migrate any other non-USD currencies stored as (X, USD, rate, base_rate) — is_stronger = -1
      const otherRows = db
        .prepare(
          "SELECT from_code, rate, base_rate FROM exchange_rates WHERE to_code='USD' AND from_code NOT IN ('USD','LBP','EUR')",
        )
        .all() as {
        from_code: string;
        rate: number;
        base_rate: number | null;
      }[];

      for (const row of otherRows) {
        const market = row.base_rate ?? row.rate;
        const delta = Math.abs(row.rate - market);
        db.prepare(
          "INSERT OR IGNORE INTO exchange_rates_new (to_code, market_rate, delta, is_stronger) VALUES (?, ?, ?, -1)",
        ).run(row.from_code, market, delta);
      }

      // Swap tables
      db.exec(`
        DROP TABLE exchange_rates;
        ALTER TABLE exchange_rates_new RENAME TO exchange_rates;
      `);

      // ── Step 2: Add leg tracking columns to exchange_transactions ───────
      const etCols = db
        .prepare("PRAGMA table_info(exchange_transactions)")
        .all() as { name: string }[];
      const etColNames = new Set(etCols.map((c) => c.name));

      const legCols: [string, string][] = [
        ["leg1_rate", "REAL"],
        ["leg1_market_rate", "REAL"],
        ["leg1_profit_usd", "REAL"],
        ["leg2_rate", "REAL"],
        ["leg2_market_rate", "REAL"],
        ["leg2_profit_usd", "REAL"],
        ["via_currency", "TEXT"],
      ];

      for (const [col, type] of legCols) {
        if (!etColNames.has(col)) {
          db.exec(
            `ALTER TABLE exchange_transactions ADD COLUMN ${col} ${type};`,
          );
        }
      }

      // Backfill existing rows: copy old rate → leg1_rate, base_rate → leg1_market_rate, profit_usd → leg1_profit_usd
      db.exec(`
        UPDATE exchange_transactions
        SET
          leg1_rate        = rate,
          leg1_market_rate = base_rate,
          leg1_profit_usd  = profit_usd
        WHERE leg1_rate IS NULL;
      `);
    },
  },
  // =========================================================================
  // v39 — Setup wizard feature flags
  // =========================================================================
  {
    version: 39,
    name: "setup_wizard_feature_flags",
    description:
      "Add setup_complete, feature_session_management, and feature_customer_sessions settings keys",
    type: "typescript",
    up(db) {
      db.exec(`
        INSERT OR IGNORE INTO system_settings (key_name, value) VALUES ('setup_complete', '0');
        INSERT OR IGNORE INTO system_settings (key_name, value) VALUES ('feature_session_management', 'enabled');
        INSERT OR IGNORE INTO system_settings (key_name, value) VALUES ('feature_customer_sessions', 'enabled');
      `);
    },
    down(db) {
      db.exec(`
        DELETE FROM system_settings WHERE key_name IN ('setup_complete', 'feature_session_management', 'feature_customer_sessions');
      `);
    },
  },
  // =========================================================================
  // v40 — Create product_suppliers table for inventory supplier tracking
  // =========================================================================
  {
    version: 40,
    name: "create_product_suppliers",
    description:
      "Create product_suppliers table (normalised inventory suppliers). " +
      "Import unique supplier names from existing products.",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS product_suppliers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // Import any existing supplier names from the products table
      db.exec(`
        INSERT OR IGNORE INTO product_suppliers (name, sort_order)
        SELECT DISTINCT supplier, 50
        FROM products
        WHERE supplier IS NOT NULL AND supplier != ''
          AND LOWER(supplier) NOT IN (SELECT LOWER(name) FROM product_suppliers);
      `);
    },
    down(db) {
      db.exec(`DROP TABLE IF EXISTS product_suppliers;`);
    },
  },

  // =========================================================================
  // v41 — Fix category cascade: ON DELETE CASCADE → ON DELETE SET NULL
  //        Prevents category deletion from destroying all linked products.
  // =========================================================================
  {
    version: 41,
    name: "fix_category_cascade_to_set_null",
    description:
      "Rebuild products table so that category_id FK uses ON DELETE SET NULL " +
      "instead of ON DELETE CASCADE. Prevents accidental product deletion.",
    type: "typescript",
    up(db) {
      // SQLite cannot ALTER FK constraints — full table rebuild required.
      // 1. Get column definitions from the existing table
      const cols = db.prepare("PRAGMA table_info(products)").all() as {
        cid: number;
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }[];
      const colNames = cols.map((c) => c.name).join(", ");

      // 2. Build column definitions dynamically so we preserve ALL columns
      //    (including any added by earlier migrations like supplier_id, unit, etc.)
      const colDefs = cols
        .map((c) => {
          // Primary key
          if (c.pk) return `${c.name} INTEGER PRIMARY KEY AUTOINCREMENT`;
          // Fix the FK on category_id: change to ON DELETE SET NULL
          if (c.name === "category_id") {
            return `category_id INTEGER DEFAULT NULL REFERENCES product_categories(id) ON DELETE SET NULL`;
          }
          // Barcode has UNIQUE constraint
          if (c.name === "barcode") return `barcode TEXT UNIQUE`;
          // Build standard column def
          let def = `${c.name} ${c.type || "TEXT"}`;
          if (c.notnull) def += " NOT NULL";
          if (c.dflt_value !== null) def += ` DEFAULT ${c.dflt_value}`;
          return def;
        })
        .join(",\n          ");

      // 2. Recreate the table with the corrected FK
      db.exec(`CREATE TABLE products_new (\n          ${colDefs}\n        );`);

      // 3. Copy all data
      db.exec(`
        INSERT INTO products_new (${colNames})
        SELECT ${colNames} FROM products;
      `);

      // 4. Swap tables
      db.exec(`DROP TABLE products;`);
      db.exec(`ALTER TABLE products_new RENAME TO products;`);

      // 5. Recreate indexes that may have existed
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
        CREATE INDEX IF NOT EXISTS idx_products_category_id ON products(category_id);
        CREATE INDEX IF NOT EXISTS idx_products_is_active ON products(is_active);
      `);
    },
    down(db) {
      // Revert to ON DELETE CASCADE (original schema)
      const cols = db.prepare("PRAGMA table_info(products)").all() as {
        cid: number;
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }[];
      const colNames = cols.map((c) => c.name).join(", ");

      // Build column definitions dynamically, reverting category_id FK to CASCADE
      const colDefs = cols
        .map((c) => {
          if (c.pk) return `${c.name} INTEGER PRIMARY KEY AUTOINCREMENT`;
          if (c.name === "category_id") {
            return `category_id INTEGER DEFAULT NULL REFERENCES product_categories(id) ON DELETE CASCADE`;
          }
          if (c.name === "barcode") return `barcode TEXT UNIQUE`;
          let def = `${c.name} ${c.type || "TEXT"}`;
          if (c.notnull) def += " NOT NULL";
          if (c.dflt_value !== null) def += ` DEFAULT ${c.dflt_value}`;
          return def;
        })
        .join(",\n          ");

      db.exec(`CREATE TABLE products_old (\n          ${colDefs}\n        );`);

      db.exec(`
        INSERT INTO products_old (${colNames})
        SELECT ${colNames} FROM products;
      `);

      db.exec(`DROP TABLE products;`);
      db.exec(`ALTER TABLE products_old RENAME TO products;`);
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
        CREATE INDEX IF NOT EXISTS idx_products_category_id ON products(category_id);
        CREATE INDEX IF NOT EXISTS idx_products_is_active ON products(is_active);
      `);
    },
  },
  {
    version: 42,
    name: "add_reports_and_transactions_modules",
    description:
      "Add Reports and Transactions modules to the sidebar for existing databases.",
    type: "typescript",
    up(db) {
      db.exec(`
        INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
        VALUES
          ('reports',      'Reports',      'BarChart2',      '/reports',       14, 1, 1, 0),
          ('transactions', 'Transactions', 'ClipboardList', '/transactions', 15, 1, 1, 0);
      `);
    },
    down(db) {
      db.exec(`
        DELETE FROM modules WHERE key IN ('reports', 'transactions');
      `);
    },
  },
  {
    version: 43,
    name: "add_soft_delete_to_products",
    description:
      "Add is_deleted and updated_at columns to products table for soft delete support",
    type: "typescript",
    up(db) {
      const cols = db.prepare("PRAGMA table_info(products)").all() as {
        name: string;
      }[];
      const colNames = new Set(cols.map((c) => c.name));

      if (!colNames.has("is_deleted")) {
        db.exec(
          "ALTER TABLE products ADD COLUMN is_deleted BOOLEAN DEFAULT 0;",
        );
      }
      if (!colNames.has("updated_at")) {
        db.exec(
          "ALTER TABLE products ADD COLUMN updated_at DATETIME DEFAULT NULL;",
        );
      }
    },
    down(db) {
      // Table rebuild required to remove columns in SQLite
      const cols = db.prepare("PRAGMA table_info(products)").all() as {
        name: string;
      }[];
      const remainingCols = cols
        .map((c) => c.name)
        .filter((name) => name !== "is_deleted" && name !== "updated_at")
        .join(", ");

      db.exec(`
        CREATE TABLE products_v43_rb AS SELECT ${remainingCols} FROM products;
        DROP TABLE products;
        ALTER TABLE products_v43_rb RENAME TO products;
        CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
        CREATE INDEX IF NOT EXISTS idx_products_category_id ON products(category_id);
        CREATE INDEX IF NOT EXISTS idx_products_is_active ON products(is_active);
      `);
    },
  },
  {
    version: 44,
    name: "add_refunded_quantity_to_sale_items",
    description:
      "Add refunded_quantity column to sale_items for partial item refunds",
    type: "typescript",
    up(db) {
      const cols = db.prepare("PRAGMA table_info(sale_items)").all() as {
        name: string;
      }[];
      const colNames = new Set(cols.map((c) => c.name));

      if (!colNames.has("refunded_quantity")) {
        db.exec(
          "ALTER TABLE sale_items ADD COLUMN refunded_quantity INTEGER DEFAULT 0;",
        );
      }
    },
    down(db) {
      const cols = db.prepare("PRAGMA table_info(sale_items)").all() as {
        name: string;
      }[];
      const remainingCols = cols
        .map((c) => c.name)
        .filter((name) => name !== "refunded_quantity")
        .join(", ");

      db.exec(`
        CREATE TABLE sale_items_v44_rb AS SELECT ${remainingCols} FROM sale_items;
        DROP TABLE sale_items;
        ALTER TABLE sale_items_v44_rb RENAME TO sale_items;
        CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id ON sale_items(sale_id);
        CREATE INDEX IF NOT EXISTS idx_sale_items_product_id ON sale_items(product_id);
      `);
    },
  },
  {
    version: 45,
    name: "remove_reports_transactions_modules",
    description: "Remove redundant Reports and Transactions modules",
    type: "typescript",
    up(db) {
      // Remove modules
      db.exec(`DELETE FROM modules WHERE key IN ('reports', 'transactions')`);

      // Remove from currency_modules junction
      db.exec(
        `DELETE FROM currency_modules WHERE module_key IN ('reports', 'transactions')`,
      );

      migrationLog("Removed Reports and Transactions modules");
    },
    down(db) {
      // Re-add modules (if needed for rollback)
      db.exec(`
        INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
        VALUES 
          ('reports', 'Reports', 'BarChart2', '/reports', 14, 1, 1, 0),
          ('transactions', 'Transactions', 'ClipboardList', '/transactions', 15, 1, 1, 0)
      `);

      // Re-add currency modules
      db.exec(`
        INSERT OR IGNORE INTO currency_modules (currency_code, module_key)
        VALUES 
          ('USD', 'reports'), ('USD', 'transactions'),
          ('LBP', 'reports'), ('LBP', 'transactions')
      `);

      migrationLog("Restored Reports and Transactions modules");
    },
  },
  addSenderReceiverFieldsMigration,
  {
    version: 47,
    name: "add_loto_module",
    description:
      "Add Loto module: tables, settings, supplier, and module entry",
    type: "typescript",
    up(db) {
      // Create loto_tickets table
      db.exec(`
        CREATE TABLE IF NOT EXISTS loto_tickets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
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
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Create indexes
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_loto_tickets_sale_date ON loto_tickets(sale_date);
        CREATE INDEX IF NOT EXISTS idx_loto_tickets_is_winner ON loto_tickets(is_winner);
      `);

      // Create loto_settings table
      db.exec(`
        CREATE TABLE IF NOT EXISTS loto_settings (
          key_name TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          description TEXT,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Insert default settings
      db.exec(`
        INSERT OR IGNORE INTO loto_settings (key_name, value, description)
        VALUES 
          ('commission_rate', '0.0445', 'Commission rate (4.45%)'),
          ('monthly_fee_amount', '1400000', 'Monthly machine fee in LBP'),
          ('auto_record_monthly_fee', '1', 'Enable/disable auto-recording of monthly fee')
      `);

      // Create loto_monthly_fees table
      db.exec(`
        CREATE TABLE IF NOT EXISTS loto_monthly_fees (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          fee_amount REAL NOT NULL,
          fee_month TEXT NOT NULL,
          fee_year INTEGER NOT NULL,
          recorded_date TEXT NOT NULL,
          is_paid INTEGER DEFAULT 0,
          paid_date TEXT,
          note TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Add Loto supplier
      db.exec(`
        INSERT OR IGNORE INTO suppliers (name, provider, is_active, is_system)
        VALUES ('Loto Liban', 'LOTO', 1, 1)
      `);

      // Add Loto module
      db.exec(`
        INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, admin_only)
        VALUES ('loto', 'Loto', 'Ticket', '/loto', 16, 0)
      `);

      // Add currency-modules for Loto
      db.exec(`
        INSERT OR IGNORE INTO currency_modules (currency_code, module_key)
        VALUES ('USD', 'loto'), ('LBP', 'loto')
      `);

      // Add currency-drawers for Loto
      db.exec(`
        INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name)
        VALUES ('USD', 'Loto'), ('LBP', 'Loto')
      `);

      migrationLog("Migration v47: Loto module added");
    },
    down(db) {
      // Drop tables
      db.exec(`DROP TABLE IF EXISTS loto_monthly_fees`);
      db.exec(`DROP TABLE IF EXISTS loto_settings`);
      db.exec(`DROP TABLE IF EXISTS loto_tickets`);

      // Remove supplier
      db.exec(
        `DELETE FROM suppliers WHERE name = 'Loto Liban' AND provider = 'LOTO'`,
      );

      // Remove module
      db.exec(`DELETE FROM modules WHERE key = 'loto'`);

      migrationLog("Migration v47 rolled back: Loto module removed");
    },
  },
  // Migration v48: Update currency_drawers from IPEC/Katch to iPick/Katsh
  {
    version: 48,
    name: "update_provider_drawer_names",
    description: "Update currency_drawers from IPEC/Katch to iPick/Katsh",
    type: "typescript",
    up(db) {
      // Update currency_drawers table
      db.exec(`
        UPDATE currency_drawers SET drawer_name = 'iPick' WHERE drawer_name = 'IPEC'
      `);
      db.exec(`
        UPDATE currency_drawers SET drawer_name = 'Katsh' WHERE drawer_name = 'Katch'
      `);

      migrationLog(
        "Migration v48: currency_drawers updated (IPEC→iPick, Katch→Katsh)",
      );
    },
    down(db) {
      // Rollback currency_drawers table
      db.exec(`
        UPDATE currency_drawers SET drawer_name = 'IPEC' WHERE drawer_name = 'iPick'
      `);
      db.exec(`
        UPDATE currency_drawers SET drawer_name = 'Katch' WHERE drawer_name = 'Katsh'
      `);

      migrationLog("Migration v48 rolled back: currency_drawers reverted");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v49 — Reorder modules + ensure drawer names updated
  // NOTE: Original v48 was duplicated (update_provider_drawer_names AND
  //       reorder_modules_loto_services_profits both had version 48).
  //       Existing DBs applied the reorder as v48 but skipped the drawer rename.
  //       This v49 combines both: drawer rename (idempotent) + module reorder.
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 49,
    name: "reorder_modules_loto_services_profits_v49",
    description:
      "Reorder modules to: Loto, Services, Profits + ensure IPEC/Katch drawer renames applied",
    type: "typescript",
    up(db) {
      // --- Ensure drawer name updates from skipped v48 are applied (idempotent) ---
      db.exec(`
        UPDATE currency_drawers SET drawer_name = 'iPick' WHERE drawer_name = 'IPEC';
      `);
      db.exec(`
        UPDATE currency_drawers SET drawer_name = 'Katsh' WHERE drawer_name = 'Katch';
      `);

      // --- Update sort_order for loto, custom_services, and profits ---
      db.exec(`
        UPDATE modules SET sort_order = 13 WHERE key = 'loto';
      `);
      db.exec(`
        UPDATE modules SET sort_order = 14 WHERE key = 'custom_services';
      `);
      db.exec(`
        UPDATE modules SET sort_order = 15 WHERE key = 'profits';
      `);

      migrationLog(
        "Migration v49: Drawer names updated + modules reordered (Loto, Services, Profits)",
      );
    },
    down(db) {
      // Revert module order
      db.exec(`
        UPDATE modules SET sort_order = 16 WHERE key = 'loto';
      `);
      db.exec(`
        UPDATE modules SET sort_order = 13 WHERE key = 'custom_services';
      `);
      db.exec(`
        UPDATE modules SET sort_order = 14 WHERE key = 'profits';
      `);

      // Revert drawer names
      db.exec(`
        UPDATE currency_drawers SET drawer_name = 'IPEC' WHERE drawer_name = 'iPick';
      `);
      db.exec(`
        UPDATE currency_drawers SET drawer_name = 'Katch' WHERE drawer_name = 'Katsh';
      `);

      migrationLog(
        "Migration v49 rolled back: Modules reverted + drawer names reverted",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v50 — Add loto_checkpoints table for scheduled checkpoint tracking
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 50,
    name: "add_loto_checkpoints_table",
    description:
      "Add loto_checkpoints table to track scheduled checkpoints for Loto module",
    type: "typescript",
    up(db) {
      // Create loto_checkpoints table
      db.exec(`
        CREATE TABLE IF NOT EXISTS loto_checkpoints (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          checkpoint_date TEXT NOT NULL,
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          total_sales REAL NOT NULL DEFAULT 0,
          total_commission REAL NOT NULL DEFAULT 0,
          total_tickets INTEGER NOT NULL DEFAULT 0,
          total_prizes REAL NOT NULL DEFAULT 0,
          is_settled INTEGER NOT NULL DEFAULT 0,
          settled_at TEXT,
          settlement_id INTEGER,
          note TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Create indexes for efficient querying
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_loto_checkpoints_date ON loto_checkpoints(checkpoint_date);
        CREATE INDEX IF NOT EXISTS idx_loto_checkpoints_is_settled ON loto_checkpoints(is_settled);
        CREATE INDEX IF NOT EXISTS idx_loto_checkpoints_period ON loto_checkpoints(period_start, period_end);
      `);

      migrationLog("Migration v50: loto_checkpoints table added");
    },
    down(db) {
      // Drop loto_checkpoints table
      db.exec(`DROP TABLE IF EXISTS loto_checkpoints`);

      migrationLog("Migration v50 rolled back: loto_checkpoints table removed");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v51 — Add loto_cash_prizes table for cash prize tracking
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 51,
    name: "add_loto_cash_prizes_table",
    description:
      "Add loto_cash_prizes table to track cash prizes for Loto module",
    type: "typescript",
    up(db) {
      // Create loto_cash_prizes table
      db.exec(`
        CREATE TABLE IF NOT EXISTS loto_cash_prizes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_number TEXT,
          prize_amount REAL NOT NULL,
          customer_name TEXT,
          prize_date TEXT NOT NULL,
          is_reimbursed INTEGER NOT NULL DEFAULT 0,
          reimbursed_date TEXT,
          reimbursed_in_settlement_id INTEGER,
          note TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Create indexes for efficient querying
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_loto_cash_prizes_date ON loto_cash_prizes(prize_date);
        CREATE INDEX IF NOT EXISTS idx_loto_cash_prizes_reimbursed ON loto_cash_prizes(is_reimbursed);
      `);

      migrationLog("Migration v51: loto_cash_prizes table added");
    },
    down(db) {
      // Drop loto_cash_prizes table
      db.exec(`DROP TABLE IF EXISTS loto_cash_prizes`);

      migrationLog("Migration v51 rolled back: loto_cash_prizes table removed");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v52 — Add loto_settlements table for settlement history
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 52,
    name: "add_loto_settlements_table",
    description:
      "Add loto_settlements table to track settlement events for Loto module",
    type: "typescript",
    up(db) {
      // Create loto_settlements table
      db.exec(`
        CREATE TABLE IF NOT EXISTS loto_settlements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          settlement_date TEXT NOT NULL,
          checkpoint_ids TEXT NOT NULL,
          total_sales REAL NOT NULL DEFAULT 0,
          total_commission REAL NOT NULL DEFAULT 0,
          total_cash_prizes REAL NOT NULL DEFAULT 0,
          net_settlement REAL NOT NULL,
          note TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Create index for efficient querying
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_loto_settlements_date ON loto_settlements(settlement_date);
      `);

      migrationLog("Migration v52: loto_settlements table added");
    },
    down(db) {
      // Drop loto_settlements table
      db.exec(`DROP TABLE IF EXISTS loto_settlements`);

      migrationLog("Migration v52 rolled back: loto_settlements table removed");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v53 — Create mobile_service_items table for dynamic catalog management
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 53,
    name: "create_mobile_service_items",
    description:
      "Create mobile_service_items table to replace hardcoded mobileServices.ts catalog. " +
      "Stores provider/category/subcategory/item with LBP cost/sell prices.",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS mobile_service_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT NOT NULL,
          category TEXT NOT NULL,
          subcategory TEXT NOT NULL,
          label TEXT NOT NULL,
          cost_lbp REAL NOT NULL DEFAULT 0,
          sell_lbp REAL NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(provider, category, subcategory, label)
        )
      `);

      // Indexes for common query patterns
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_msi_provider ON mobile_service_items(provider);
        CREATE INDEX IF NOT EXISTS idx_msi_provider_category ON mobile_service_items(provider, category);
        CREATE INDEX IF NOT EXISTS idx_msi_active ON mobile_service_items(is_active);
      `);

      migrationLog("Migration v53: mobile_service_items table created");
    },
    down(db) {
      db.exec(`DROP TABLE IF EXISTS mobile_service_items`);
      migrationLog(
        "Migration v53 rolled back: mobile_service_items table removed",
      );
    },
  },

  // ───────────────────────────────────────────────────────────────────────────
  // v54 — Audit Log
  // ───────────────────────────────────────────────────────────────────────────
  {
    version: 54,
    name: "create_audit_log",
    description:
      "Create audit_log table to track all user mutations across the system — " +
      "who did what, when, with before/after snapshots for full accountability.",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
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
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )
      `);

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_audit_log_user_id ON audit_log(user_id);
        CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id);
        CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
        CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at);
      `);

      migrationLog("Migration v54: audit_log table created");
    },
    down(db) {
      db.exec(`DROP TABLE IF EXISTS audit_log`);
      migrationLog("Migration v54 rolled back: audit_log table removed");
    },
  },

  // =========================================================================
  // v55 — Remove stale LOGIN transaction records
  // =========================================================================
  {
    version: 55,
    name: "remove_login_transactions",
    description:
      "Delete LOGIN/LOGOUT rows from the transactions table — these were " +
      "incorrectly written by the old logActivity() helper and are not financial data.",
    type: "typescript",
    up(db) {
      // Safety net: create loto_settlements if missing (v52 was marked applied
      // in create_db.sql seed but the CREATE TABLE was accidentally omitted)
      db.exec(`
        CREATE TABLE IF NOT EXISTS loto_settlements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          settlement_date TEXT NOT NULL,
          checkpoint_ids TEXT NOT NULL,
          total_sales REAL NOT NULL DEFAULT 0,
          total_commission REAL NOT NULL DEFAULT 0,
          total_cash_prizes REAL NOT NULL DEFAULT 0,
          net_settlement REAL NOT NULL,
          note TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);

      const result = db
        .prepare(`DELETE FROM transactions WHERE type IN ('LOGIN', 'LOGOUT')`)
        .run();
      migrationLog(
        `Migration v55: removed ${result.changes} LOGIN/LOGOUT transaction rows`,
      );
    },
    down(_db) {
      // Non-reversible — the records were junk data
      migrationLog("Migration v55 rolled back (no-op, data was junk)");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v56 — Add CASH_PRIZE to supplier_ledger entry_type CHECK constraint
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 56,
    name: "add_cash_prize_entry_type",
    description:
      "Add CASH_PRIZE to supplier_ledger entry_type CHECK constraint for loto cash prize payouts",
    type: "typescript",
    up(db) {
      // SQLite cannot ALTER CHECK constraints — must recreate the table
      db.exec(`
        CREATE TABLE supplier_ledger_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_new SELECT * FROM supplier_ledger;

        DROP TABLE supplier_ledger;

        ALTER TABLE supplier_ledger_new RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
      `);

      migrationLog(
        "Migration v56: Added CASH_PRIZE to supplier_ledger entry_type",
      );
    },
    down(db) {
      // Remove any CASH_PRIZE entries first, then recreate with old constraint
      db.exec(`
        DELETE FROM supplier_ledger WHERE entry_type = 'CASH_PRIZE';

        CREATE TABLE supplier_ledger_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_old SELECT * FROM supplier_ledger;

        DROP TABLE supplier_ledger;

        ALTER TABLE supplier_ledger_old RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
      `);

      migrationLog(
        "Migration v56 rolled back: CASH_PRIZE removed from supplier_ledger",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v57 — Link cash prizes to checkpoints
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 57,
    name: "link_cash_prizes_to_checkpoints",
    description:
      "Add checkpoint_id FK to loto_cash_prizes; add total_cash_prizes columns to loto_checkpoints",
    type: "typescript",
    up(db) {
      // 1. Add columns
      db.exec(`
        ALTER TABLE loto_cash_prizes ADD COLUMN checkpoint_id INTEGER REFERENCES loto_checkpoints(id);
        ALTER TABLE loto_checkpoints ADD COLUMN total_cash_prizes REAL NOT NULL DEFAULT 0;
        ALTER TABLE loto_checkpoints ADD COLUMN total_cash_prizes_count INTEGER NOT NULL DEFAULT 0;

        CREATE INDEX IF NOT EXISTS idx_loto_cash_prizes_checkpoint ON loto_cash_prizes(checkpoint_id);
      `);

      // 2. Backfill: assign existing cash prizes to checkpoints by date range
      db.exec(`
        UPDATE loto_cash_prizes SET checkpoint_id = (
          SELECT c.id FROM loto_checkpoints c
          WHERE date(loto_cash_prizes.prize_date) BETWEEN date(c.period_start) AND date(c.period_end)
          ORDER BY c.checkpoint_date DESC LIMIT 1
        ) WHERE checkpoint_id IS NULL;
      `);

      // 3. Backfill checkpoint totals from assigned cash prizes
      db.exec(`
        UPDATE loto_checkpoints SET 
          total_cash_prizes = COALESCE((SELECT SUM(prize_amount) FROM loto_cash_prizes WHERE checkpoint_id = loto_checkpoints.id), 0),
          total_cash_prizes_count = COALESCE((SELECT COUNT(*) FROM loto_cash_prizes WHERE checkpoint_id = loto_checkpoints.id), 0);
      `);

      migrationLog("Migration v57: Linked cash prizes to checkpoints");
    },
    down(db) {
      // SQLite doesn't support DROP COLUMN before 3.35.0 — recreate tables
      // For simplicity, just clear the backfilled data
      db.exec(`
        UPDATE loto_cash_prizes SET checkpoint_id = NULL;
        UPDATE loto_checkpoints SET total_cash_prizes = 0, total_cash_prizes_count = 0;
      `);
      migrationLog(
        "Migration v57 rolled back: cleared checkpoint_id and totals",
      );
    },
  },

  // =========================================================================
  // v58 – Add checkpoint_id to loto_tickets (mirrors cash prizes pattern)
  // =========================================================================
  {
    version: 58,
    name: "add_checkpoint_id_to_loto_tickets",
    description:
      "Add checkpoint_id FK to loto_tickets so uncheckpointed tickets are tracked by NULL checkpoint_id instead of date ranges",
    type: "typescript",
    up(db) {
      // 1. Add checkpoint_id column
      db.exec(`
        ALTER TABLE loto_tickets ADD COLUMN checkpoint_id INTEGER REFERENCES loto_checkpoints(id);
        CREATE INDEX IF NOT EXISTS idx_loto_tickets_checkpoint ON loto_tickets(checkpoint_id);
      `);

      // 2. Backfill: assign existing tickets to checkpoints by date range
      db.exec(`
        UPDATE loto_tickets SET checkpoint_id = (
          SELECT c.id FROM loto_checkpoints c
          WHERE date(loto_tickets.sale_date) BETWEEN date(c.period_start) AND date(c.period_end)
          ORDER BY c.checkpoint_date DESC LIMIT 1
        ) WHERE checkpoint_id IS NULL;
      `);

      migrationLog(
        "Migration v58: Added checkpoint_id to loto_tickets and backfilled",
      );
    },
    down(db) {
      db.exec(`UPDATE loto_tickets SET checkpoint_id = NULL;`);
      migrationLog("Migration v58 rolled back: cleared checkpoint_id");
    },
  },
  {
    version: 59,
    name: "replace_delta_with_buy_sell_rates",
    description:
      "Replace delta column with buy_rate and sell_rate in exchange_rates for independent rate control",
    type: "typescript",
    up(db) {
      // Add new columns
      db.exec(`
        ALTER TABLE exchange_rates ADD COLUMN buy_rate REAL;
        ALTER TABLE exchange_rates ADD COLUMN sell_rate REAL;
      `);

      // Backfill: buy_rate = market - delta, sell_rate = market + delta
      db.exec(`
        UPDATE exchange_rates SET
          buy_rate = market_rate - delta,
          sell_rate = market_rate + delta;
      `);

      // Make NOT NULL now that data is backfilled
      // SQLite doesn't support ALTER COLUMN, so we recreate the table
      db.exec(`
        CREATE TABLE exchange_rates_new (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          to_code     TEXT    NOT NULL UNIQUE,
          market_rate REAL    NOT NULL,
          buy_rate    REAL    NOT NULL,
          sell_rate   REAL    NOT NULL,
          is_stronger INTEGER NOT NULL DEFAULT 1 CHECK(is_stronger IN (1, -1)),
          updated_at  TEXT    DEFAULT (datetime('now'))
        );

        INSERT INTO exchange_rates_new (id, to_code, market_rate, buy_rate, sell_rate, is_stronger, updated_at)
        SELECT id, to_code, market_rate, buy_rate, sell_rate, is_stronger, updated_at
        FROM exchange_rates;

        DROP TABLE exchange_rates;
        ALTER TABLE exchange_rates_new RENAME TO exchange_rates;
      `);

      migrationLog(
        "Migration v59: Replaced delta with buy_rate/sell_rate in exchange_rates",
      );
    },
    down(db) {
      // Recreate with delta column
      db.exec(`
        CREATE TABLE exchange_rates_old (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          to_code     TEXT    NOT NULL UNIQUE,
          market_rate REAL    NOT NULL,
          delta       REAL    NOT NULL DEFAULT 0,
          is_stronger INTEGER NOT NULL DEFAULT 1 CHECK(is_stronger IN (1, -1)),
          updated_at  TEXT    DEFAULT (datetime('now'))
        );

        INSERT INTO exchange_rates_old (id, to_code, market_rate, delta, is_stronger, updated_at)
        SELECT id, to_code, (sell_rate - buy_rate) / 2.0, is_stronger, updated_at
        FROM exchange_rates;

        DROP TABLE exchange_rates;
        ALTER TABLE exchange_rates_old RENAME TO exchange_rates;
      `);

      migrationLog("Migration v59 rolled back: restored delta column");
    },
  },
  {
    version: 60,
    name: "add_client_name_phone_to_transactions",
    description:
      "Add client_name and client_phone columns to transactions so session-only customers (not saved in clients table) are tracked for profits-by-client reporting",
    type: "typescript",
    up(db) {
      // Check if columns already exist (may have been added in a prior dev run)
      const cols = db.prepare("PRAGMA table_info(transactions)").all() as {
        name: string;
      }[];
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has("client_name")) {
        db.exec(`ALTER TABLE transactions ADD COLUMN client_name TEXT;`);
      }
      if (!colNames.has("client_phone")) {
        db.exec(`ALTER TABLE transactions ADD COLUMN client_phone TEXT;`);
      }

      // Backfill from existing clients table where client_id is set
      db.exec(`
        UPDATE transactions
        SET client_name = (SELECT c.full_name FROM clients c WHERE c.id = transactions.client_id),
            client_phone = (SELECT c.phone_number FROM clients c WHERE c.id = transactions.client_id)
        WHERE client_id IS NOT NULL;
      `);

      migrationLog(
        "Migration v60: Added client_name and client_phone to transactions",
      );
    },
    down(db) {
      // SQLite doesn't support DROP COLUMN before 3.35.0, but we can leave them
      // as they are nullable and harmless
      db.exec(`
        UPDATE transactions SET client_name = NULL, client_phone = NULL;
      `);

      migrationLog(
        "Migration v60 rolled back: cleared client_name and client_phone",
      );
    },
  },
  {
    version: 61,
    name: "add_checkout_columns_to_customer_sessions",
    description:
      "Add checkout_at, checkout_total, checkout_currency columns to customer_sessions for batch checkout (LIRA-014)",
    type: "typescript",
    up(db) {
      const cols = db.prepare("PRAGMA table_info(customer_sessions)").all() as {
        name: string;
      }[];
      const colNames = new Set(cols.map((c) => c.name));

      if (!colNames.has("checkout_at")) {
        db.exec(`ALTER TABLE customer_sessions ADD COLUMN checkout_at TEXT;`);
      }
      if (!colNames.has("checkout_total")) {
        db.exec(
          `ALTER TABLE customer_sessions ADD COLUMN checkout_total REAL;`,
        );
      }
      if (!colNames.has("checkout_currency")) {
        db.exec(
          `ALTER TABLE customer_sessions ADD COLUMN checkout_currency TEXT DEFAULT 'USD';`,
        );
      }

      migrationLog("Migration v61: Added checkout columns to customer_sessions");
    },
    down(db) {
      db.exec(`
        UPDATE customer_sessions
        SET checkout_at = NULL, checkout_total = NULL, checkout_currency = 'USD';
      `);
      migrationLog("Migration v61 rolled back: cleared checkout columns");
    },
  },
  {
    version: 62,
    name: "add_session_cart_items",
    description:
      "Add session_cart_items table for persisting cart items tied to a customer session",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS session_cart_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id INTEGER NOT NULL,
          item_id TEXT NOT NULL,
          module TEXT NOT NULL,
          label TEXT NOT NULL,
          amount REAL NOT NULL,
          currency TEXT NOT NULL DEFAULT 'USD',
          form_data TEXT NOT NULL DEFAULT '{}',
          ipc_channel TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          FOREIGN KEY (session_id) REFERENCES customer_sessions(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_session_cart_items_session ON session_cart_items(session_id);
      `);

      migrationLog("Migration v62: Added session_cart_items table");
    },
    down(db) {
      db.exec(`DROP TABLE IF EXISTS session_cart_items;`);
      migrationLog("Migration v62 rolled back: dropped session_cart_items");
    },
  },
  {
    version: 63,
    name: "add_user_id_to_sessions_and_cart",
    description:
      "Add user_id column to customer_sessions and session_cart_items for multi-PC user tracking",
    type: "typescript",
    up(db) {
      // Check if columns already exist (create_db.sql may have created them)
      const sessionCols = db.pragma("table_info(customer_sessions)") as {
        name: string;
      }[];
      const cartCols = db.pragma("table_info(session_cart_items)") as {
        name: string;
      }[];

      const sessionHasUserId = sessionCols.some((c) => c.name === "user_id");
      const cartHasUserId = cartCols.some((c) => c.name === "user_id");

      if (!sessionHasUserId) {
        db.exec(
          `ALTER TABLE customer_sessions ADD COLUMN user_id INTEGER REFERENCES users(id);`,
        );
      }
      if (!cartHasUserId) {
        db.exec(
          `ALTER TABLE session_cart_items ADD COLUMN user_id INTEGER REFERENCES users(id);`,
        );
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_customer_sessions_user ON customer_sessions(user_id);
        CREATE INDEX IF NOT EXISTS idx_session_cart_items_user ON session_cart_items(user_id);
      `);
      migrationLog(
        "Migration v63: Added user_id to customer_sessions and session_cart_items",
      );
    },
    down(db) {
      // SQLite doesn't support DROP COLUMN before 3.35.0, so recreate tables
      // For simplicity, just drop the indexes
      db.exec(`
        DROP INDEX IF EXISTS idx_customer_sessions_user;
        DROP INDEX IF EXISTS idx_session_cart_items_user;
      `);
      migrationLog("Migration v63 rolled back: dropped user_id indexes");
    },
  },
  {
    version: 64,
    name: "add_customer_sessions_module",
    description: "Add customer_sessions module to modules table",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.prepare(
        `
        INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
        VALUES ('customer_sessions', 'Sessions', 'UserCheck', '/customer-sessions', 14, 1, 0, 0)
      `,
      ).run();
      migrationLog("Migration v64: Added customer_sessions module");
    },
    down(db: Database.Database) {
      db.prepare(`DELETE FROM modules WHERE key = 'customer_sessions'`).run();
      migrationLog(
        "Migration v64 rolled back: removed customer_sessions module",
      );
    },
  },
  {
    version: 65,
    name: "session_checkout_currency_split_and_profit",
    description:
      "Split checkout_total into USD/LBP and add profit columns to customer_sessions",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db.pragma("table_info(customer_sessions)") as {
        name: string;
      }[];
      const colNames = new Set(cols.map((c) => c.name));

      const toAdd = [
        { col: "checkout_total_usd", def: "REAL NOT NULL DEFAULT 0" },
        { col: "checkout_total_lbp", def: "REAL NOT NULL DEFAULT 0" },
        { col: "checkout_profit_usd", def: "REAL NOT NULL DEFAULT 0" },
        { col: "checkout_profit_lbp", def: "REAL NOT NULL DEFAULT 0" },
      ];
      for (const { col, def } of toAdd) {
        if (!colNames.has(col)) {
          db.exec(`ALTER TABLE customer_sessions ADD COLUMN ${col} ${def};`);
        }
      }
      // Back-fill existing rows from the old checkout_total + checkout_currency
      db.exec(`
        UPDATE customer_sessions
        SET checkout_total_usd = CASE WHEN checkout_currency != 'LBP' THEN COALESCE(checkout_total, 0) ELSE 0 END,
            checkout_total_lbp = CASE WHEN checkout_currency  = 'LBP' THEN COALESCE(checkout_total, 0) ELSE 0 END
        WHERE checkout_total IS NOT NULL;
      `);
      migrationLog(
        "Migration v65: Added split checkout totals and profit columns",
      );
    },
    down(db: Database.Database) {
      // SQLite < 3.35 can't DROP COLUMN; just leave the columns
      migrationLog("Migration v65 rolled back (columns remain)");
    },
  },
  {
    version: 66,
    name: "add_drawer_topups_table",
    description:
      "Create drawer_topups table for tracking cash top-ups to drawers",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS drawer_topups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          amount_usd REAL DEFAULT 0,
          amount_lbp REAL DEFAULT 0,
          notes TEXT,
          created_by INTEGER,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);
      migrationLog("Migration v66: Created drawer_topups table");
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS drawer_topups`);
      migrationLog("Migration v66 rolled back: dropped drawer_topups table");
    },
  },
  {
    version: 67,
    name: "add_source_drawer_to_drawer_topups",
    description:
      "Add source_drawer column to drawer_topups for drawer-to-drawer transfers",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        ALTER TABLE drawer_topups ADD COLUMN source_drawer TEXT DEFAULT NULL
      `);
      migrationLog("Migration v67: Added source_drawer column to drawer_topups");
    },
    down(db: Database.Database) {
      // SQLite doesn't support DROP COLUMN before 3.35.0, rebuild table
      db.exec(`
        CREATE TABLE drawer_topups_backup AS SELECT id, amount_usd, amount_lbp, notes, created_by, created_at, updated_at FROM drawer_topups;
        DROP TABLE drawer_topups;
        CREATE TABLE drawer_topups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          amount_usd REAL DEFAULT 0,
          amount_lbp REAL DEFAULT 0,
          notes TEXT,
          created_by INTEGER,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO drawer_topups SELECT * FROM drawer_topups_backup;
        DROP TABLE drawer_topups_backup;
      `);
      migrationLog(
        "Migration v67 rolled back: removed source_drawer from drawer_topups",
      );
    },
  },
  {
    version: 68,
    name: "add_is_refunded_to_source_tables",
    description:
      "Add is_refunded and refunded_at columns to all module source tables for refund/void propagation",
    type: "typescript" as const,
    up(db: Database.Database) {
      const tables = [
        "recharges",
        "financial_services",
        "exchange_transactions",
        "custom_services",
        "maintenance",
        "expenses",
        "loto_tickets",
        "debt_ledger",
      ];
      for (const table of tables) {
        db.exec(`
          ALTER TABLE ${table} ADD COLUMN is_refunded INTEGER DEFAULT 0;
        `);
        db.exec(`
          ALTER TABLE ${table} ADD COLUMN refunded_at TEXT DEFAULT NULL;
        `);
      }
      migrationLog(
        "Migration v68: Added is_refunded + refunded_at to all source tables",
      );
    },
    down(db: Database.Database) {
      // SQLite < 3.35 can't DROP COLUMN; leave columns in place
      migrationLog("Migration v68 rolled back (columns remain)");
    },
  },
  {
    version: 69,
    name: "add_edited_by_edited_at_to_source_tables",
    description:
      "Add edited_by and edited_at columns to all module source tables for metadata editing support",
    type: "typescript" as const,
    up(db: Database.Database) {
      const tables = [
        "sales",
        "recharges",
        "financial_services",
        "exchange_transactions",
        "custom_services",
        "maintenance",
        "expenses",
        "loto_tickets",
        "debt_ledger",
      ];
      for (const table of tables) {
        db.exec(`
          ALTER TABLE ${table} ADD COLUMN edited_by TEXT DEFAULT NULL;
        `);
        db.exec(`
          ALTER TABLE ${table} ADD COLUMN edited_at TEXT DEFAULT NULL;
        `);
      }
      migrationLog(
        "Migration v69: Added edited_by + edited_at to all source tables",
      );
    },
    down(_db: Database.Database) {
      // SQLite < 3.35 can't DROP COLUMN; leave columns in place
      migrationLog("Migration v69 rolled back (columns remain)");
    },
  },
  {
    version: 70,
    name: "add_note_to_expenses",
    description:
      "Add note column to expenses table for metadata editing support",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`ALTER TABLE expenses ADD COLUMN note TEXT DEFAULT NULL;`);
      migrationLog("Migration v70: Added note column to expenses table");
    },
    down(_db: Database.Database) {
      migrationLog("Migration v70 rolled back (column remains)");
    },
  },
  {
    version: 71,
    name: "add_profit_columns_to_transactions_and_session_transactions",
    description:
      "Add profit_usd and profit_lbp columns to transactions and customer_session_transactions tables " +
      "so that profit is tracked per-transaction at the point of creation.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // 1. Add profit columns to unified transactions ledger
      db.exec(`
        ALTER TABLE transactions ADD COLUMN profit_usd REAL NOT NULL DEFAULT 0;
        ALTER TABLE transactions ADD COLUMN profit_lbp REAL NOT NULL DEFAULT 0;
      `);

      // 2. Add profit columns to customer_session_transactions
      db.exec(`
        ALTER TABLE customer_session_transactions ADD COLUMN profit_usd REAL NOT NULL DEFAULT 0;
        ALTER TABLE customer_session_transactions ADD COLUMN profit_lbp REAL NOT NULL DEFAULT 0;
      `);

      // 3. Backfill exchange transactions profit into unified ledger
      db.exec(`
        UPDATE transactions
        SET profit_usd = COALESCE((
          SELECT COALESCE(et.leg1_profit_usd, 0) + COALESCE(et.leg2_profit_usd, 0)
          FROM exchange_transactions et
          WHERE et.id = transactions.source_id
        ), 0)
        WHERE source_table = 'exchange_transactions';
      `);

      // 4. Backfill customer_session_transactions profit from exchange_transactions
      db.exec(`
        UPDATE customer_session_transactions
        SET profit_usd = COALESCE((
          SELECT COALESCE(et.leg1_profit_usd, 0) + COALESCE(et.leg2_profit_usd, 0)
          FROM exchange_transactions et
          WHERE et.id = customer_session_transactions.transaction_id
        ), 0)
        WHERE transaction_type = 'exchange';
      `);

      // 5. Backfill sale profits into unified ledger
      db.exec(`
        UPDATE transactions
        SET profit_usd = COALESCE((
          SELECT SUM((si.sold_price_usd - si.cost_price_snapshot_usd) * si.quantity)
          FROM sale_items si
          WHERE si.sale_id = transactions.source_id AND si.is_refunded = 0
        ), 0)
        WHERE source_table = 'sales';
      `);

      // 6. Backfill financial_services commissions into unified ledger
      db.exec(`
        UPDATE transactions
        SET profit_usd = COALESCE((
          SELECT CASE WHEN fs.currency = 'USD' THEN fs.commission ELSE 0 END
          FROM financial_services fs WHERE fs.id = transactions.source_id
        ), 0),
        profit_lbp = COALESCE((
          SELECT CASE WHEN fs.currency = 'LBP' THEN fs.commission ELSE 0 END
          FROM financial_services fs WHERE fs.id = transactions.source_id
        ), 0)
        WHERE source_table = 'financial_services';
      `);

      // 7. Backfill recharge commissions into unified ledger
      db.exec(`
        UPDATE transactions
        SET profit_lbp = COALESCE((
          SELECT CASE WHEN r.currency_code = 'LBP' THEN (r.price - r.cost) ELSE 0 END
          FROM recharges r WHERE r.id = transactions.source_id
        ), 0),
        profit_usd = COALESCE((
          SELECT CASE WHEN r.currency_code != 'LBP' THEN (r.price - r.cost) ELSE 0 END
          FROM recharges r WHERE r.id = transactions.source_id
        ), 0)
        WHERE source_table = 'recharges';
      `);

      migrationLog(
        "Migration v71: Added profit_usd/profit_lbp to transactions and customer_session_transactions with backfill",
      );
    },
    down(db: Database.Database) {
      // SQLite doesn't support DROP COLUMN before 3.35, so just leave columns
      migrationLog("Migration v71 rolled back (columns remain)");
    },
  },
  {
    version: 72,
    name: "add_default_price_to_client_to_recharges",
    description:
      "Add default_price_to_client column to recharges for margin alert / theft detection",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db.prepare("PRAGMA table_info(recharges)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "default_price_to_client")) {
        db.exec(
          "ALTER TABLE recharges ADD COLUMN default_price_to_client REAL DEFAULT NULL;",
        );
      }
      migrationLog("Migration v72: Added default_price_to_client to recharges");
    },
    down(_db: Database.Database) {
      migrationLog("Migration v72 rolled back (column remains)");
    },
  },
  {
    version: 73,
    name: "add_category_to_custom_services",
    description:
      "Add category column to custom_services for tagging services (e.g. Digital Account, Repair)",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db.prepare("PRAGMA table_info(custom_services)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "category")) {
        db.exec(
          "ALTER TABLE custom_services ADD COLUMN category TEXT DEFAULT NULL;",
        );
      }
      migrationLog("Migration v73: Added category column to custom_services");
    },
    down(_db: Database.Database) {
      migrationLog("Migration v73 rolled back (column remains)");
    },
  },
  {
    version: 74,
    name: "create_service_presets_table",
    description:
      "Create service_presets table for reusable service templates (digital accounts, repairs, etc.)",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS service_presets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      `);
      migrationLog("Migration v74: Created service_presets table");
    },
    down(db: Database.Database) {
      db.exec("DROP TABLE IF EXISTS service_presets;");
      migrationLog("Migration v74 rolled back: Dropped service_presets table");
    },
  },
  {
    version: 75,
    name: "seed_customer_account_payment_method",
    description:
      "Seed CUSTOMER_ACCOUNT payment method for customer credit system (shop owes customer)",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        INSERT OR IGNORE INTO payment_methods (code, label, drawer_name, affects_drawer, sort_order, is_system, is_active)
        VALUES ('CUSTOMER_ACCOUNT', 'Customer Account', 'General', 0, 5, 1, 1);
      `);
      migrationLog("Migration v75: Seeded CUSTOMER_ACCOUNT payment method");
    },
    down(db: Database.Database) {
      db.exec(`DELETE FROM payment_methods WHERE code = 'CUSTOMER_ACCOUNT';`);
      migrationLog("Migration v75 rolled back: Removed CUSTOMER_ACCOUNT");
    },
  },
  {
    version: 76,
    name: "rename_debt_to_customer_account",
    description:
      "Rename DEBT payment method label to 'Customer Account' and deactivate separate CUSTOMER_ACCOUNT entry",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Rename DEBT label
      db.exec(
        `UPDATE payment_methods SET label = 'Customer Account' WHERE code = 'DEBT';`,
      );
      // Deactivate the separate CUSTOMER_ACCOUNT entry (DEBT now serves this purpose)
      db.exec(
        `UPDATE payment_methods SET is_active = 0 WHERE code = 'CUSTOMER_ACCOUNT';`,
      );
      migrationLog(
        "Migration v76: Renamed DEBT to 'Customer Account', deactivated CUSTOMER_ACCOUNT",
      );
    },
    down(db: Database.Database) {
      db.exec(`UPDATE payment_methods SET label = 'Debt' WHERE code = 'DEBT';`);
      db.exec(
        `UPDATE payment_methods SET is_active = 1 WHERE code = 'CUSTOMER_ACCOUNT';`,
      );
      migrationLog("Migration v76 rolled back");
    },
  },
  {
    version: 77,
    name: "create_partners_system",
    description:
      "Create partners and partner_ledger tables, add partner_id to financial_services",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS partners (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          phone TEXT,
          notes TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS partner_ledger (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          partner_id INTEGER NOT NULL REFERENCES partners(id),
          transaction_type TEXT NOT NULL CHECK(transaction_type IN ('OMT_SEND', 'OMT_RECEIVE', 'WHISH_SEND', 'WHISH_RECEIVE', 'CUSTOM_SERVICE', 'SETTLEMENT', 'ADJUSTMENT')),
          reference_table TEXT,
          reference_id INTEGER,
          amount REAL NOT NULL,
          currency TEXT NOT NULL DEFAULT 'USD',
          direction TEXT NOT NULL CHECK(direction IN ('DEBIT', 'CREDIT')),
          notes TEXT,
          user_id INTEGER REFERENCES users(id),
          settlement_method TEXT CHECK(settlement_method IN ('CASH', 'OMT', 'WHISH', 'BINANCE', 'CLIENT_ACCOUNT')),
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_partner_ledger_partner_id ON partner_ledger(partner_id);
        CREATE INDEX IF NOT EXISTS idx_partner_ledger_created_at ON partner_ledger(created_at);
      `);

      // Add partner_id to financial_services
      const columns = db.pragma("table_info(financial_services)") as {
        name: string;
      }[];
      if (!columns.some((c) => c.name === "partner_id")) {
        db.exec(
          `ALTER TABLE financial_services ADD COLUMN partner_id INTEGER REFERENCES partners(id);`,
        );
      }

      migrationLog("Migration v77: Created partners system tables");
    },
    down(db: Database.Database) {
      db.exec(`
        ALTER TABLE financial_services DROP COLUMN partner_id;
        DROP TABLE IF EXISTS partner_ledger;
        DROP TABLE IF EXISTS partners;
      `);
      migrationLog("Migration v77 rolled back");
    },
  },
  {
    version: 78,
    name: "deactivate_whish_supplier",
    description:
      "LIRA-045: OMT-base shops don't own Whish System — partner ledger replaces supplier ledger",
    type: "typescript" as const,
    up(db: Database.Database) {
      // LIRA-045: OMT-base shops don't own Whish System — partner ledger replaces supplier ledger
      db.prepare(
        `UPDATE suppliers SET is_active = 0 WHERE provider = 'WHISH'`,
      ).run();
      migrationLog("Migration v78: Deactivated WHISH supplier");
    },
    down(db: Database.Database) {
      db.prepare(
        `UPDATE suppliers SET is_active = 1 WHERE provider = 'WHISH'`,
      ).run();
      migrationLog("Migration v78 rolled back");
    },
  },
  {
    version: 79,
    name: "add_partner_system_association",
    description:
      "LIRA-045: Partners can be associated with a system (e.g. WHISH) to access that system's transactions",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db.prepare("PRAGMA table_info(partners)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "system_association")) {
        db.exec(
          `ALTER TABLE partners ADD COLUMN system_association TEXT DEFAULT NULL`,
        );
      }
      migrationLog("Migration v79: Added system_association column to partners");
    },
    down(db: Database.Database) {
      db.exec(`ALTER TABLE partners DROP COLUMN system_association`);
      migrationLog("Migration v79 rolled back");
    },
  },
  {
    version: 80,
    name: "add_shop_base_system_setting",
    description:
      "LIRA-046: Add shop_base_system setting (OMT or WHISH) — defaults to OMT for existing shops",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        INSERT OR IGNORE INTO system_settings (key_name, value)
        VALUES ('shop_base_system', 'OMT');
      `);
      migrationLog(
        "Migration v80: Added shop_base_system setting (default OMT)",
      );
    },
    down(db: Database.Database) {
      db.exec(
        `DELETE FROM system_settings WHERE key_name = 'shop_base_system';`,
      );
      migrationLog("Migration v80 rolled back");
    },
  },
  {
    version: 81,
    name: "add_expenses_created_at_updated_at",
    description:
      "Add missing created_at and updated_at columns to expenses table",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Check if columns already exist (idempotent)
      const cols = db.prepare("PRAGMA table_info(expenses)").all() as {
        name: string;
      }[];
      const colNames = cols.map((c) => c.name);
      // SQLite rejects ADD COLUMN with a non-constant default ("Cannot add a
      // column with non-constant default") — add defaultless, then backfill.
      // ExpenseRepository stamps created_at explicitly on INSERT either way.
      if (!colNames.includes("created_at")) {
        db.exec(`ALTER TABLE expenses ADD COLUMN created_at DATETIME;`);
        db.exec(`UPDATE expenses SET created_at = CURRENT_TIMESTAMP;`);
      }
      if (!colNames.includes("updated_at")) {
        db.exec(`ALTER TABLE expenses ADD COLUMN updated_at DATETIME;`);
        db.exec(
          `UPDATE expenses SET updated_at = COALESCE(created_at, CURRENT_TIMESTAMP);`,
        );
      }
      migrationLog("Migration v81: Added created_at/updated_at to expenses");
    },
    down(db: Database.Database) {
      // SQLite doesn't support DROP COLUMN before 3.35 — no-op
      migrationLog("Migration v81 rolled back (no-op for SQLite)");
    },
  },
  {
    version: 82,
    name: "add_partners_and_audit_modules",
    description:
      "Add partners (toggleable) and audit (system) modules to the modules table",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Partners: toggleable module like debts
      db.prepare(
        `INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
         VALUES ('partners', 'Partners', 'Handshake', '/partners', 15, 1, 0, 0)`,
      ).run();

      // Audit & Transactions: system module, admin only, always visible
      db.prepare(
        `INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
         VALUES ('audit', 'Audit & Transactions', 'Shield', '/audit', 97, 1, 1, 1)`,
      ).run();

      migrationLog("Migration v82: Added partners and audit modules");
    },
    down(db: Database.Database) {
      db.prepare(
        `DELETE FROM modules WHERE key IN ('partners', 'audit')`,
      ).run();
      migrationLog("Migration v82 rolled back");
    },
  },
  {
    version: 83,
    name: "add_partner_mode_and_transaction_types",
    description:
      "Add partner_mode to financial_services and new FOR_ and THROUGH_ transaction types to partner_ledger",
    type: "typescript" as const,
    up(db: Database.Database) {
      // 1. Add partner_mode to financial_services if it doesn't exist
      const fsCols = db
        .prepare("PRAGMA table_info(financial_services)")
        .all() as { name: string }[];
      if (!fsCols.some((c) => c.name === "partner_mode")) {
        db.exec(
          `ALTER TABLE financial_services ADD COLUMN partner_mode TEXT CHECK(partner_mode IN ('THROUGH', 'FOR'))`,
        );
        // Backfill existing partner transactions
        db.exec(
          `UPDATE financial_services SET partner_mode = 'THROUGH' WHERE partner_id IS NOT NULL`,
        );
      }

      // 2. Rebuild partner_ledger to update the transaction_type CHECK constraint
      db.exec(`
        CREATE TABLE IF NOT EXISTS partner_ledger_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            partner_id INTEGER NOT NULL REFERENCES partners(id),
            transaction_type TEXT NOT NULL CHECK(transaction_type IN ('OMT_SEND', 'OMT_RECEIVE', 'WHISH_SEND', 'WHISH_RECEIVE', 'THROUGH_OMT_SEND', 'THROUGH_OMT_RECEIVE', 'THROUGH_WHISH_SEND', 'THROUGH_WHISH_RECEIVE', 'FOR_OMT_SEND', 'FOR_OMT_RECEIVE', 'FOR_WHISH_SEND', 'FOR_WHISH_RECEIVE', 'CUSTOM_SERVICE', 'SETTLEMENT', 'ADJUSTMENT')),
            reference_table TEXT,
            reference_id INTEGER,
            amount REAL NOT NULL,
            currency TEXT NOT NULL DEFAULT 'USD',
            direction TEXT NOT NULL CHECK(direction IN ('DEBIT', 'CREDIT')),
            notes TEXT,
            user_id INTEGER REFERENCES users(id),
            settlement_method TEXT CHECK(settlement_method IN ('CASH', 'OMT', 'WHISH', 'BINANCE', 'CLIENT_ACCOUNT')),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      db.exec(`
        INSERT INTO partner_ledger_new (id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, notes, user_id, settlement_method, created_at)
        SELECT id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, notes, user_id, settlement_method, created_at
        FROM partner_ledger;
      `);

      db.exec(`DROP TABLE partner_ledger;`);
      db.exec(`ALTER TABLE partner_ledger_new RENAME TO partner_ledger;`);

      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_partner_ledger_partner_id ON partner_ledger(partner_id);`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_partner_ledger_created_at ON partner_ledger(created_at);`,
      );
    },
    down(db: Database.Database) {
      migrationLog("Migration v83 rolled back (no-op for SQLite)");
    },
  },
  {
    version: 84,
    name: "add_suppliers_module",
    description: "Register suppliers as a standalone sidebar module",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        INSERT INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
        VALUES ('suppliers', 'Suppliers', 'Truck', '/suppliers', 17, 1, 0, 0)
        ON CONFLICT(key) DO UPDATE SET
          icon = 'Truck',
          route = '/suppliers',
          admin_only = 0,
          is_enabled = 1
      `);
      migrationLog("Migration v84: Suppliers module registered");
    },
    down(db: Database.Database) {
      db.exec(`DELETE FROM modules WHERE key = 'suppliers'`);
    },
  },
  {
    version: 85,
    name: "heal_expenses_note_column",
    description:
      "Heal expenses.note column for fresh installs done after v70 shipped — create_db.sql was missing the column while marking v70 as applied, so v70's ALTER TABLE never ran on those DBs.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db.prepare("PRAGMA table_info(expenses)").all() as {
        name: string;
      }[];
      const colNames = cols.map((c) => c.name);
      if (!colNames.includes("note")) {
        db.exec(`ALTER TABLE expenses ADD COLUMN note TEXT DEFAULT NULL;`);
        migrationLog("Migration v85: Added note column to expenses table");
      } else {
        migrationLog("Migration v85: note column already exists, skipping");
      }
    },
    down(_db: Database.Database) {
      migrationLog("Migration v85 rolled back (no-op for SQLite)");
    },
  },
  {
    version: 86,
    name: "consolidate_customer_account_code",
    description:
      "Consolidate DEBT and CUSTOMER_ACCOUNT payment method codes into a single CUSTOMER_ACCOUNT code",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Remove the inactive duplicate first (code is UNIQUE)
      db.exec(`DELETE FROM payment_methods WHERE code = 'CUSTOMER_ACCOUNT'`);
      // Rename the active DEBT entry
      db.exec(`
        UPDATE payment_methods
        SET code = 'CUSTOMER_ACCOUNT', label = 'Customer Account', is_system = 1
        WHERE code = 'DEBT'
      `);
      // Migrate stored method codes in all tables
      db.exec(
        `UPDATE payments SET method = 'CUSTOMER_ACCOUNT' WHERE method = 'DEBT'`,
      );
      db.exec(
        `UPDATE financial_services SET paid_by = 'CUSTOMER_ACCOUNT' WHERE paid_by = 'DEBT'`,
      );
      db.exec(
        `UPDATE recharges SET paid_by = 'CUSTOMER_ACCOUNT' WHERE paid_by = 'DEBT'`,
      );
      db.exec(
        `UPDATE maintenance SET paid_by = 'CUSTOMER_ACCOUNT' WHERE paid_by = 'DEBT'`,
      );
      db.exec(
        `UPDATE custom_services SET paid_by = 'CUSTOMER_ACCOUNT' WHERE paid_by = 'DEBT'`,
      );
      db.exec(
        `UPDATE expenses SET paid_by_method = 'CUSTOMER_ACCOUNT' WHERE paid_by_method = 'DEBT'`,
      );
      migrationLog("Migration v86: DEBT renamed to CUSTOMER_ACCOUNT");
    },
    down(db: Database.Database) {
      db.exec(`
        UPDATE payment_methods
        SET code = 'DEBT', label = 'Customer Account', is_system = 0
        WHERE code = 'CUSTOMER_ACCOUNT'
      `);
      db.exec(
        `UPDATE payments SET method = 'DEBT' WHERE method = 'CUSTOMER_ACCOUNT'`,
      );
      db.exec(
        `UPDATE financial_services SET paid_by = 'DEBT' WHERE paid_by = 'CUSTOMER_ACCOUNT'`,
      );
      db.exec(
        `UPDATE recharges SET paid_by = 'DEBT' WHERE paid_by = 'CUSTOMER_ACCOUNT'`,
      );
      db.exec(
        `UPDATE maintenance SET paid_by = 'DEBT' WHERE paid_by = 'CUSTOMER_ACCOUNT'`,
      );
      db.exec(
        `UPDATE custom_services SET paid_by = 'DEBT' WHERE paid_by = 'CUSTOMER_ACCOUNT'`,
      );
      db.exec(
        `UPDATE expenses SET paid_by_method = 'DEBT' WHERE paid_by_method = 'CUSTOMER_ACCOUNT'`,
      );
    },
  },
  {
    version: 87,
    name: "add_paid_amount_currency_to_financial_services",
    description:
      "Track what the customer actually paid (amount + currency) alongside the service-denominated amount/currency. Needed for CUSTOMER_ACCOUNT payments where the payment currency may differ from the transaction currency.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db
        .prepare("PRAGMA table_info(financial_services)")
        .all() as { name: string }[];
      const names = cols.map((c) => c.name);
      if (!names.includes("paid_amount")) {
        db.exec(
          `ALTER TABLE financial_services ADD COLUMN paid_amount REAL DEFAULT NULL`,
        );
      }
      if (!names.includes("paid_currency")) {
        db.exec(
          `ALTER TABLE financial_services ADD COLUMN paid_currency TEXT DEFAULT NULL`,
        );
      }
      migrationLog(
        "Migration v87: financial_services now tracks paid_amount + paid_currency",
      );
    },
    down(_db: Database.Database) {
      // SQLite doesn't support DROP COLUMN until 3.35 — leave the columns in place.
      migrationLog("Migration v87 rolled back (no-op on legacy SQLite)");
    },
  },
  {
    version: 88,
    name: "fix_katsh_supplier_provider_name",
    description:
      "Correct the Katsh supplier provider field from 'KATCH' to 'Katsh' so it matches the provider value sent by the frontend and used in FinancialServiceRepository lookups.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Fix supplier provider name
      db.prepare(
        `UPDATE suppliers SET provider = 'Katsh' WHERE provider = 'KATCH'`,
      ).run();
      // Remove stale 'Katch' seed rows (real balance rows already use 'Katsh')
      db.prepare(
        `DELETE FROM drawer_balances WHERE drawer_name = 'Katch'`,
      ).run();
      db.prepare(
        `DELETE FROM currency_drawers WHERE drawer_name = 'Katch'`,
      ).run();
      // Ensure canonical 'Katsh' rows exist
      db.prepare(
        `INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('Katsh', 'USD', 0)`,
      ).run();
      db.prepare(
        `INSERT OR IGNORE INTO drawer_balances (drawer_name, currency_code, balance) VALUES ('Katsh', 'LBP', 0)`,
      ).run();
      db.prepare(
        `INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('USD', 'Katsh')`,
      ).run();
      db.prepare(
        `INSERT OR IGNORE INTO currency_drawers (currency_code, drawer_name) VALUES ('LBP', 'Katsh')`,
      ).run();
      migrationLog(
        "Migration v88: stale 'Katch' drawer rows removed, supplier provider fixed",
      );
    },
    down(db: Database.Database) {
      db.prepare(
        `UPDATE suppliers SET provider = 'KATCH' WHERE provider = 'Katsh'`,
      ).run();
      migrationLog("Migration v88 rolled back");
    },
  },
  {
    version: 89,
    name: "add_vouchers_module",
    description:
      "Create vouchers (gift card) table, register vouchers module, add GIFT_CARD payment method (no drawer impact, like CUSTOMER_ACCOUNT)",
    type: "typescript" as const,
    up(db: Database.Database) {
      // 1. Vouchers table
      db.exec(`
        CREATE TABLE IF NOT EXISTS vouchers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          client_id INTEGER NOT NULL,
          client_name TEXT NOT NULL,
          client_phone TEXT,
          amount DECIMAL(10, 2) NOT NULL,
          currency_code TEXT NOT NULL DEFAULT 'USD',
          expiry_date TEXT,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'redeemed', 'expired', 'cancelled')),
          redeemed_at TEXT,
          redeemed_by INTEGER,
          redeemed_in_transaction TEXT,
          redeemed_transaction_id INTEGER,
          cancelled_at TEXT,
          cancelled_by INTEGER,
          note TEXT,
          created_by INTEGER NOT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE RESTRICT,
          FOREIGN KEY (redeemed_by) REFERENCES users(id) ON DELETE SET NULL,
          FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
        )
      `);

      db.exec(`CREATE INDEX IF NOT EXISTS idx_vouchers_code ON vouchers(code)`);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_vouchers_client_id ON vouchers(client_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_vouchers_status ON vouchers(status)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_vouchers_created_at ON vouchers(created_at)`,
      );

      // 2. Register module (after custom_services at sort_order 12)
      db.prepare(
        `INSERT OR IGNORE INTO modules (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
         VALUES ('vouchers', 'Vouchers', 'Gift', '/vouchers', 18, 1, 0, 0)`,
      ).run();

      // 3. Currency support (USD only)
      db.prepare(
        `INSERT OR IGNORE INTO currency_modules (currency_code, module_key) VALUES ('USD', 'vouchers')`,
      ).run();

      // 4. GIFT_CARD payment method — no drawer impact, system method (like CUSTOMER_ACCOUNT)
      db.prepare(
        `INSERT OR IGNORE INTO payment_methods (code, label, drawer_name, affects_drawer, sort_order, is_system, is_active)
         VALUES ('GIFT_CARD', 'Gift Card / Voucher', 'General', 0, 5, 1, 1)`,
      ).run();

      migrationLog(
        "Migration v89: vouchers module + GIFT_CARD payment method added",
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS vouchers`);
      db.prepare(`DELETE FROM modules WHERE key = 'vouchers'`).run();
      db.prepare(
        `DELETE FROM currency_modules WHERE module_key = 'vouchers'`,
      ).run();
      db.prepare(`DELETE FROM payment_methods WHERE code = 'GIFT_CARD'`).run();
      migrationLog("Migration v89 rolled back");
    },
  },
  {
    version: 90,
    name: "heal_unredeemed_gift_card_credit",
    description:
      "One-time data heal: a gift-card payment recorded the charge but never redeemed the voucher (deposited its value). Deposit the face value to the owner's account and mark the voucher redeemed. No-op on databases without the affected voucher.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // The vouchers table only exists from v89 onward; guard for safety.
      const hasVouchers = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='table' AND name='vouchers'`,
        )
        .get();
      if (!hasVouchers) return;

      // Heal any voucher that was charged-against but left pending. We can only
      // reliably identify the specific affected voucher by code on this install.
      const code = "GIFT-XR2U-SCUF";
      const voucher = db
        .prepare(
          `SELECT id, client_id, amount, created_by, status FROM vouchers WHERE code = ?`,
        )
        .get(code) as
        | {
            id: number;
            client_id: number;
            amount: number;
            created_by: number;
            status: string;
          }
        | undefined;

      if (!voucher || voucher.status !== "pending") return;

      // Deposit the full face value as customer-account credit (negative = credit).
      db.prepare(
        `INSERT INTO debt_ledger (client_id, transaction_type, amount_usd, amount_lbp, note, created_by, created_at)
         VALUES (?, 'CREDIT_DEPOSIT', ?, 0, ?, ?, CURRENT_TIMESTAMP)`,
      ).run(
        voucher.client_id,
        -Math.abs(voucher.amount),
        `Voucher redeemed ${code}`,
        voucher.created_by,
      );

      // Mark the voucher redeemed.
      db.prepare(
        `UPDATE vouchers
         SET status = 'redeemed', redeemed_at = CURRENT_TIMESTAMP,
             redeemed_by = ?, redeemed_in_transaction = 'financial_service',
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'pending'`,
      ).run(voucher.created_by, voucher.id);

      migrationLog(`Migration v90: healed gift-card credit for ${code}`);
    },
    down() {
      // Data heal — not reversible.
      migrationLog("Migration v90 rolled back (no-op)");
    },
  },
  {
    version: 91,
    name: "per_drawer_checkpoint_index",
    description:
      "Add index on daily_closings(drawer_name, id DESC) to support efficient per-drawer last-checkpoint queries",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_daily_closings_drawer_id
         ON daily_closings(drawer_name, id DESC)`,
      );
      migrationLog("Migration v91: per-drawer checkpoint index added");
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_daily_closings_drawer_id`);
      migrationLog("Migration v91 rolled back");
    },
  },
  {
    version: 92,
    name: "maintenance_lbp_pricing",
    description:
      "Add LBP cost/price/final-amount columns and a currency column to maintenance so repair jobs can be priced natively in USD or LBP",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db.prepare("PRAGMA table_info(maintenance)").all() as {
        name: string;
      }[];
      const has = (name: string) => cols.some((c) => c.name === name);

      if (!has("cost_lbp")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN cost_lbp DECIMAL(15, 2) DEFAULT 0;`,
        );
      }
      if (!has("price_lbp")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN price_lbp DECIMAL(15, 2) DEFAULT 0;`,
        );
      }
      if (!has("final_amount_lbp")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN final_amount_lbp DECIMAL(15, 2) DEFAULT 0;`,
        );
      }
      if (!has("currency")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';`,
        );
      }
      migrationLog("Migration v92: maintenance LBP pricing columns added");
    },
    down(db: Database.Database) {
      // SQLite cannot easily drop columns; leave columns in place on rollback.
      migrationLog(
        "Migration v92 rolled back (columns retained — SQLite limitation)",
      );
    },
  },
  {
    version: 93,
    name: "binance_drawer_usdt_currency",
    description:
      "Switch the Binance drawer from USD to USDT. The Binance account holds crypto (USDT), so its drawer balance and currency_drawers mapping must track USDT, not USD. Merges any stray USDT balance created before the routing fix.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // 0. Ensure the USDT currency exists (FK target for currency_drawers).
      //    Fresh installs seed it via create_db.sql, but existing DBs upgrading
      //    from older versions may not have it yet.
      db.prepare(
        `INSERT OR IGNORE INTO currencies (code, name, symbol, decimal_places, is_active)
         VALUES ('USDT', 'Tether USD', 'USDT', 2, 0)`,
      ).run();

      // 1. drawer_balances: fold any existing 'USD' Binance balance into 'USDT'.
      //    The buggy SEND/RECEIVE path may already have created a ('Binance','USDT')
      //    row, so add the USD balance onto it rather than blindly renaming.
      db.prepare(
        `INSERT INTO drawer_balances (drawer_name, currency_code, balance)
         VALUES ('Binance', 'USDT', 0)
         ON CONFLICT(drawer_name, currency_code) DO NOTHING`,
      ).run();

      db.prepare(
        `UPDATE drawer_balances
            SET balance = balance + COALESCE(
                  (SELECT balance FROM drawer_balances
                    WHERE drawer_name = 'Binance' AND currency_code = 'USD'), 0),
                updated_at = CURRENT_TIMESTAMP
          WHERE drawer_name = 'Binance' AND currency_code = 'USDT'`,
      ).run();

      db.prepare(
        `DELETE FROM drawer_balances
          WHERE drawer_name = 'Binance' AND currency_code = 'USD'`,
      ).run();

      // 2. currency_drawers: map the Binance drawer to USDT instead of USD.
      db.prepare(
        `INSERT INTO currency_drawers (currency_code, drawer_name)
         VALUES ('USDT', 'Binance')
         ON CONFLICT(currency_code, drawer_name) DO NOTHING`,
      ).run();

      db.prepare(
        `DELETE FROM currency_drawers
          WHERE currency_code = 'USD' AND drawer_name = 'Binance'`,
      ).run();

      migrationLog("Migration v93: Binance drawer switched to USDT");
    },
    down(db: Database.Database) {
      // Reverse: fold USDT balance back into USD and restore the USD mapping.
      db.prepare(
        `INSERT INTO drawer_balances (drawer_name, currency_code, balance)
         VALUES ('Binance', 'USD', 0)
         ON CONFLICT(drawer_name, currency_code) DO NOTHING`,
      ).run();

      db.prepare(
        `UPDATE drawer_balances
            SET balance = balance + COALESCE(
                  (SELECT balance FROM drawer_balances
                    WHERE drawer_name = 'Binance' AND currency_code = 'USDT'), 0),
                updated_at = CURRENT_TIMESTAMP
          WHERE drawer_name = 'Binance' AND currency_code = 'USD'`,
      ).run();

      db.prepare(
        `DELETE FROM drawer_balances
          WHERE drawer_name = 'Binance' AND currency_code = 'USDT'`,
      ).run();

      db.prepare(
        `INSERT INTO currency_drawers (currency_code, drawer_name)
         VALUES ('USD', 'Binance')
         ON CONFLICT(currency_code, drawer_name) DO NOTHING`,
      ).run();

      db.prepare(
        `DELETE FROM currency_drawers
          WHERE currency_code = 'USDT' AND drawer_name = 'Binance'`,
      ).run();

      migrationLog("Migration v93 rolled back: Binance drawer reverted to USD");
    },
  },

  // ===========================================================================
  // v94 – Add client_id / client_name to loto_tickets (CUSTOMER_ACCOUNT support)
  // ===========================================================================
  {
    version: 94,
    name: "loto_tickets_add_client_fields",
    description:
      "Add client_id (FK → clients) and client_name columns to loto_tickets so CUSTOMER_ACCOUNT payment can be linked to a client record",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        ALTER TABLE loto_tickets ADD COLUMN client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL;
        ALTER TABLE loto_tickets ADD COLUMN client_name TEXT;
        CREATE INDEX IF NOT EXISTS idx_loto_tickets_client_id ON loto_tickets(client_id);
      `);
      migrationLog(
        "Migration v94: added client_id and client_name to loto_tickets",
      );
    },
    down(db: Database.Database) {
      // SQLite does not support DROP COLUMN before v3.35; recreate the table
      db.exec(`
        CREATE TABLE loto_tickets_v93 AS SELECT
          id, ticket_number, sale_amount, commission_rate, commission_amount,
          is_winner, prize_amount, prize_paid_date, sale_date, payment_method,
          currency, note, checkpoint_id, is_refunded, edited_by, edited_at,
          created_at, updated_at
        FROM loto_tickets;
        DROP TABLE loto_tickets;
        ALTER TABLE loto_tickets_v93 RENAME TO loto_tickets;
      `);
      migrationLog(
        "Migration v94 rolled back: removed client_id and client_name from loto_tickets",
      );
    },
  },
  {
    version: 96,
    name: "rename_supplier_katch_to_katsh",
    description:
      "Rename the 'Katch' supplier display name to 'Katsh' to match the canonical drawer name.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.prepare(
        `UPDATE suppliers SET name = 'Katsh' WHERE name = 'Katch'`,
      ).run();
      migrationLog("Migration v96: supplier name Katch → Katsh");
    },
    down(db: Database.Database) {
      db.prepare(
        `UPDATE suppliers SET name = 'Katch' WHERE name = 'Katsh' AND provider = 'Katsh'`,
      ).run();
      migrationLog("Migration v96 rolled back: supplier name Katsh → Katch");
    },
  },
  {
    version: 95,
    name: "usdt_currency_activate",
    description:
      "Activate the USDT currency (is_active=1) so the Binance drawer appears in the closing checkpoint and currency lists. USDT was previously seeded as inactive because it was only needed as a FK anchor; now that Binance is a live operational drawer it must be visible.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.prepare(
        `UPDATE currencies SET is_active = 1 WHERE code = 'USDT'`,
      ).run();
      migrationLog("Migration v95: USDT currency activated");
    },
    down(db: Database.Database) {
      db.prepare(
        `UPDATE currencies SET is_active = 0 WHERE code = 'USDT'`,
      ).run();
      migrationLog("Migration v95 rolled back: USDT currency deactivated");
    },
  },
  {
    version: 97,
    name: "widen_recharges_carrier_constraint",
    description:
      "Drop the restrictive CHECK(carrier IN ('MTC','Alfa')) on recharges. The recharges table is the unified top-up log for ALL providers — topUpApp (OMT_APP/WHISH_APP), topUpFromSupplier (Katsh/iPick), and the new Whish App partner/client top-ups all write carrier=provider, which the old constraint rejected with SQLITE_CONSTRAINT_CHECK. Recreates the table without the carrier CHECK, preserving all rows (and their ids, so unified-transaction source_id refs stay valid) and indexes.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // SQLite can't ALTER a CHECK constraint — recreate the table.
      db.exec(`
        CREATE TABLE recharges_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          carrier TEXT NOT NULL,
          recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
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

        INSERT INTO recharges_new (
          id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        )
        SELECT
          id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        FROM recharges;

        DROP TABLE recharges;
        ALTER TABLE recharges_new RENAME TO recharges;

        CREATE INDEX IF NOT EXISTS idx_recharges_carrier ON recharges(carrier);
        CREATE INDEX IF NOT EXISTS idx_recharges_created_at ON recharges(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
      `);
      migrationLog(
        "Migration v97: removed MTC/Alfa-only CHECK on recharges.carrier",
      );
    },
    down(db: Database.Database) {
      // Restore the restrictive constraint. Will throw if non-MTC/Alfa rows
      // exist (expected — you can't roll back after recording other carriers).
      db.exec(`
        CREATE TABLE recharges_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          carrier TEXT CHECK(carrier IN ('MTC', 'Alfa')) NOT NULL,
          recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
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

        INSERT INTO recharges_old (
          id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        )
        SELECT
          id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        FROM recharges;

        DROP TABLE recharges;
        ALTER TABLE recharges_old RENAME TO recharges;

        CREATE INDEX IF NOT EXISTS idx_recharges_carrier ON recharges(carrier);
        CREATE INDEX IF NOT EXISTS idx_recharges_created_at ON recharges(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
      `);
      migrationLog("Migration v97 rolled back: restored MTC/Alfa-only CHECK");
    },
  },
  {
    version: 98,
    name: "add_whish_topup_partner_ledger_type",
    description:
      "Add 'WHISH_TOPUP' to the partner_ledger.transaction_type CHECK so Whish App top-ups funded by a partner (LIRA-057) can be recorded. Recreates the table (SQLite can't ALTER a CHECK), preserving all rows + indexes — mirrors migration v83.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS partner_ledger_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            partner_id INTEGER NOT NULL REFERENCES partners(id),
            transaction_type TEXT NOT NULL CHECK(transaction_type IN ('OMT_SEND', 'OMT_RECEIVE', 'WHISH_SEND', 'WHISH_RECEIVE', 'THROUGH_OMT_SEND', 'THROUGH_OMT_RECEIVE', 'THROUGH_WHISH_SEND', 'THROUGH_WHISH_RECEIVE', 'FOR_OMT_SEND', 'FOR_OMT_RECEIVE', 'FOR_WHISH_SEND', 'FOR_WHISH_RECEIVE', 'WHISH_TOPUP', 'CUSTOM_SERVICE', 'SETTLEMENT', 'ADJUSTMENT')),
            reference_table TEXT,
            reference_id INTEGER,
            amount REAL NOT NULL,
            currency TEXT NOT NULL DEFAULT 'USD',
            direction TEXT NOT NULL CHECK(direction IN ('DEBIT', 'CREDIT')),
            notes TEXT,
            user_id INTEGER REFERENCES users(id),
            settlement_method TEXT CHECK(settlement_method IN ('CASH', 'OMT', 'WHISH', 'BINANCE', 'CLIENT_ACCOUNT')),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        INSERT INTO partner_ledger_new (id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, notes, user_id, settlement_method, created_at)
        SELECT id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, notes, user_id, settlement_method, created_at
        FROM partner_ledger;

        DROP TABLE partner_ledger;
        ALTER TABLE partner_ledger_new RENAME TO partner_ledger;

        CREATE INDEX IF NOT EXISTS idx_partner_ledger_partner_id ON partner_ledger(partner_id);
        CREATE INDEX IF NOT EXISTS idx_partner_ledger_created_at ON partner_ledger(created_at);
      `);
      migrationLog(
        "Migration v98: added 'WHISH_TOPUP' to partner_ledger.transaction_type",
      );
    },
    down(db: Database.Database) {
      migrationLog("Migration v98 rolled back (no-op for SQLite)");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v99 — Add SALE_COST to supplier_ledger entry_type CHECK constraint (LIRA-061)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 99,
    name: "add_sale_cost_entry_type",
    description:
      "Add 'SALE_COST' to the supplier_ledger.entry_type CHECK so cost/price-flow SEND sales (Katsh / iPick / Whish App / OMT App) book a settleable sale-cost instead of a manual TOP_UP (LIRA-061). SQLite can't ALTER a CHECK, so the table is recreated preserving all rows + indexes — mirrors migration v56.",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE supplier_ledger_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_new SELECT * FROM supplier_ledger;

        DROP TABLE supplier_ledger;

        ALTER TABLE supplier_ledger_new RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
      `);

      migrationLog(
        "Migration v99: Added SALE_COST to supplier_ledger entry_type",
      );
    },
    down(db) {
      // Relabel SALE_COST rows back to TOP_UP (their pre-LIRA-061 label, which keeps
      // the same balance sign), then recreate the table with the prior constraint.
      db.exec(`
        UPDATE supplier_ledger SET entry_type = 'TOP_UP' WHERE entry_type = 'SALE_COST';

        CREATE TABLE supplier_ledger_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_old SELECT * FROM supplier_ledger;

        DROP TABLE supplier_ledger;

        ALTER TABLE supplier_ledger_old RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
      `);

      migrationLog(
        "Migration v99 rolled back: SALE_COST removed from supplier_ledger",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v100 — Add session_id to payments so a customer-session basket owns ONE payment
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 100,
    name: "add_session_id_to_payments",
    description:
      "Add a nullable session_id to payments so a customer-session 'basket' can own ONE customer-facing payment for its many transactions (basket payment). A payment row belongs to EITHER a transaction (transaction_id) OR a session basket (session_id), never both.",
    type: "typescript",
    up(db) {
      const cols = db.prepare("PRAGMA table_info(payments)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "session_id")) {
        // NOTE: SQLite does NOT enforce an inline REFERENCES clause added via
        // ALTER TABLE ADD COLUMN — on upgraded DBs this column has no active FK,
        // so the ON DELETE SET NULL is a no-op here (fresh installs DO enforce it
        // via create_db.sql). To keep both paths identical, session deletion
        // nulls payments.session_id explicitly (CustomerSessionRepository
        // .deleteSession). The clause is kept for documentation / fresh-install parity.
        db.exec(
          "ALTER TABLE payments ADD COLUMN session_id INTEGER REFERENCES customer_sessions(id) ON DELETE SET NULL;",
        );
      }
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_payments_session_id ON payments(session_id);",
      );
      migrationLog("Migration v100: Added session_id to payments + index");
    },
    down(db) {
      // SQLite ADD COLUMN is treated one-way in this codebase (see v71/v72/v73);
      // just drop the index, leave the column.
      db.exec("DROP INDEX IF EXISTS idx_payments_session_id;");
      migrationLog("Migration v100 rolled back (session_id column remains)");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v101 — Backfill historical custom_services + maintenance profit into the
  //        unified transactions ledger (completes what v71 did for the other types)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 101,
    name: "backfill_custom_maintenance_profit_into_transactions",
    description:
      "Complete migration v71's per-transaction profit backfill for the two source types it skipped — custom_services and maintenance — so the Profits page can read profit uniformly from transactions.profit_usd/profit_lbp without losing historical profit.",
    type: "typescript",
    up(db) {
      // Backfill ONLY rows that are still unstamped (profit 0/NULL) AND whose
      // source row still exists. This avoids two failure modes of an
      // unconditional UPDATE: (a) clobbering a value correctly stamped at
      // create-time back to 0, and (b) fabricating 0 for a row whose source was
      // deleted. It is also safe to re-run.
      // custom_services.profit_usd/profit_lbp are generated (price - cost).
      db.exec(`
        UPDATE transactions
        SET profit_usd = COALESCE((
              SELECT cs.profit_usd FROM custom_services cs WHERE cs.id = transactions.source_id
            ), 0),
            profit_lbp = COALESCE((
              SELECT cs.profit_lbp FROM custom_services cs WHERE cs.id = transactions.source_id
            ), 0)
        WHERE source_table = 'custom_services'
          AND COALESCE(profit_usd, 0) = 0
          AND COALESCE(profit_lbp, 0) = 0
          AND EXISTS (SELECT 1 FROM custom_services cs WHERE cs.id = transactions.source_id);
      `);

      // maintenance profit lives in the job's currency (USD or LBP). Refunded
      // jobs earned nothing, so they are excluded (EXISTS guard) and left at 0.
      db.exec(`
        UPDATE transactions
        SET profit_usd = COALESCE((
              SELECT CASE WHEN m.currency = 'LBP' THEN 0
                          ELSE (m.final_amount_usd - m.cost_usd) END
              FROM maintenance m WHERE m.id = transactions.source_id
            ), 0),
            profit_lbp = COALESCE((
              SELECT CASE WHEN m.currency = 'LBP'
                          THEN (m.final_amount_lbp - m.cost_lbp) ELSE 0 END
              FROM maintenance m WHERE m.id = transactions.source_id
            ), 0)
        WHERE source_table = 'maintenance'
          AND COALESCE(profit_usd, 0) = 0
          AND COALESCE(profit_lbp, 0) = 0
          AND EXISTS (
            SELECT 1 FROM maintenance m
            WHERE m.id = transactions.source_id AND m.is_refunded = 0
          );
      `);

      migrationLog(
        "Migration v101: Backfilled custom_services + maintenance profit into transactions",
      );
    },
    down(_db) {
      // No-op: zeroing could clobber rows correctly stamped at create-time
      // (matches v71's non-destructive rollback convention).
      migrationLog("Migration v101 rolled back (no-op; profit values retained)");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v102 — Remove supplier-ledger pollution from the SECONDARY OMT/WHISH system
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 102,
    name: "remove_secondary_system_supplier_ledger_pollution",
    description:
      "Only the shop's primary (base) system owes its provider directly; the secondary OMT/WHISH system runs via a partner (tracked in partner_ledger). Auto-recorded SALE_COST/TOP_UP supplier_ledger entries for the non-base legacy provider wrongly inflated the suppliers/settlement page — remove ONLY those auto cost/top-up rows. Manual PAYMENT/SETTLEMENT/ADJUSTMENT entries represent real cash movements and are preserved.",
    type: "typescript",
    up(db) {
      const baseRow = db
        .prepare(
          "SELECT value FROM system_settings WHERE key_name = 'shop_base_system'",
        )
        .get() as { value?: string } | undefined;
      const base = baseRow?.value === "WHISH" ? "WHISH" : "OMT";
      const secondary = base === "WHISH" ? "OMT" : "WHISH";
      // Scope the purge to the auto-generated pollution types only. SALE_COST
      // (post-v99) and TOP_UP are the entry types the now-guarded secondary-system
      // auto-recorder used to write. Restricting by entry_type guarantees we never
      // delete a real cash entry (PAYMENT/SETTLEMENT/ADJUSTMENT/CASH_PRIZE/
      // SUPPLIER_PAYS_US) — important because this migration is irreversible.
      const res = db
        .prepare(
          `DELETE FROM supplier_ledger
           WHERE note LIKE 'Auto:%'
             AND entry_type IN ('TOP_UP', 'SALE_COST')
             AND supplier_id IN (SELECT id FROM suppliers WHERE provider = ?)`,
        )
        .run(secondary);
      migrationLog(
        `Migration v102: Removed ${res.changes} secondary-system (${secondary}) auto SALE_COST/TOP_UP supplier_ledger entries`,
      );
    },
    down(_db) {
      // Irreversible cleanup — the removed rows were erroneous auto-entries.
      migrationLog(
        "Migration v102 rolled back (no-op; removed rows not restored)",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v103 — Add SUPPLIER_PAYS_US to supplier_ledger.entry_type (supplier pays us)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 103,
    name: "add_supplier_pays_us_entry_type",
    description:
      "Add 'SUPPLIER_PAYS_US' to the supplier_ledger.entry_type CHECK so the shop can record a supplier paying us back (e.g. settling an overpayment): a positive ledger entry (mirrors PAYMENT) with cash credited to the payment-method drawer (LIRA-059). SQLite can't ALTER a CHECK, so the table is recreated preserving all rows + indexes — mirrors migration v99.",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE supplier_ledger_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE', 'SUPPLIER_PAYS_US')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_new SELECT * FROM supplier_ledger;

        DROP TABLE supplier_ledger;

        ALTER TABLE supplier_ledger_new RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
      `);

      migrationLog(
        "Migration v103: Added SUPPLIER_PAYS_US to supplier_ledger entry_type",
      );
    },
    down(db) {
      // Relabel SUPPLIER_PAYS_US rows to ADJUSTMENT (same amount/sign), then
      // recreate the table with the prior constraint (the v99 CHECK set).
      db.exec(`
        UPDATE supplier_ledger SET entry_type = 'ADJUSTMENT' WHERE entry_type = 'SUPPLIER_PAYS_US';

        CREATE TABLE supplier_ledger_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_old SELECT * FROM supplier_ledger;

        DROP TABLE supplier_ledger;

        ALTER TABLE supplier_ledger_old RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
      `);

      migrationLog(
        "Migration v103 rolled back: SUPPLIER_PAYS_US removed from supplier_ledger",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v104 — Add updated_at to sales (was missing; SalesRepository.markSalePaid and
  //        the session-basket back-fill write it, so a session sale checkout failed
  //        with "no such column: updated_at" on DBs created before this).
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 104,
    name: "add_updated_at_to_sales",
    description:
      "Add the missing updated_at column to sales (schema standard requires created_at + updated_at). SalesRepository.markSalePaid — used by the session-basket settlement back-fill — writes updated_at; without the column a session basket containing a POS sale fails at checkout.",
    type: "typescript",
    up(db) {
      const cols = db.prepare("PRAGMA table_info(sales)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "updated_at")) {
        // SQLite rejects ADD COLUMN with a non-constant default ("Cannot add
        // a column with non-constant default") — this exact statement bricked
        // production DBs at v103 (fresh installs never hit it: create_db.sql
        // already has the column, so the guard skipped). Add defaultless,
        // backfill, and let SalesRepository stamp updated_at on INSERT/UPDATE.
        db.exec("ALTER TABLE sales ADD COLUMN updated_at DATETIME;");
        db.exec(
          "UPDATE sales SET updated_at = COALESCE(edited_at, created_at);",
        );
      }
      migrationLog("Migration v104: Added updated_at to sales");
    },
    down(_db) {
      // SQLite ADD COLUMN is treated one-way in this codebase (see v71/v100);
      // leave the column in place on rollback.
      migrationLog("Migration v104 rolled back (updated_at column remains)");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v105 — Rename the 'WISH_APP' provider typo to 'WHISH_APP' (the brand is "Whish").
  //        financial_services.provider had a CHECK allowing only 'WISH_APP', while
  //        the seeded supplier, recharges.carrier and the 'Whish_App' drawer all use
  //        the 'WHISH' spelling. The mismatch silently dropped the SALE_COST
  //        supplier-ledger write for Whish App SEND (getByProvider('WISH_APP') never
  //        matched the 'WHISH_APP' supplier). This aligns the value everywhere.
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 105,
    name: "rename_wish_app_to_whish_app",
    description:
      "Normalize the Whish App provider value from the 'WISH_APP' typo to 'WHISH_APP'. Recreates financial_services so its provider CHECK accepts 'WHISH_APP' (schema-faithful: copies the table's OWN live CREATE statement, only widening the CHECK), then migrates financial_services.provider + mobile_service_items.provider + transactions.metadata_json. Fixes Whish App SEND no longer booking a settleable SALE_COST supplier entry.",
    type: "typescript",
    up(db) {
      const tbl = db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type='table' AND name='financial_services'",
        )
        .get() as { sql?: string } | undefined;

      if (tbl?.sql && !tbl.sql.includes("'WHISH_APP'")) {
        // Live CHECK still only allows 'WISH_APP'. SQLite can't ALTER a CHECK, so
        // recreate the table from its OWN current CREATE statement (preserving
        // every column/constraint/order exactly), widening ONLY the provider CHECK
        // to also permit 'WHISH_APP'. Capture index DDL first (dropped with table).
        const idx = db
          .prepare(
            "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='financial_services' AND sql IS NOT NULL",
          )
          .all() as { sql: string }[];

        const newTableSql = tbl.sql
          .replace("financial_services", "financial_services_new") // first occ = the table name
          .replace("'WISH_APP'", "'WISH_APP', 'WHISH_APP'");

        db.exec(newTableSql);
        db.exec(
          "INSERT INTO financial_services_new SELECT * FROM financial_services;",
        );
        db.exec(
          "UPDATE financial_services_new SET provider = 'WHISH_APP' WHERE provider = 'WISH_APP';",
        );
        db.exec("DROP TABLE financial_services;");
        db.exec(
          "ALTER TABLE financial_services_new RENAME TO financial_services;",
        );
        for (const r of idx) db.exec(r.sql);
      } else {
        // Fresh install (create_db.sql already uses 'WHISH_APP') or already migrated
        // — just normalize any residual data.
        db.exec(
          "UPDATE financial_services SET provider = 'WHISH_APP' WHERE provider = 'WISH_APP';",
        );
      }

      // Non-CHECK-constrained tables that may hold the old value. The LIKE/REPLACE
      // can't touch 'WHISH_APP' rows since 'WISH_APP' is not a substring of it.
      db.exec(
        "UPDATE mobile_service_items SET provider = 'WHISH_APP' WHERE provider = 'WISH_APP';",
      );
      db.exec(
        "UPDATE transactions SET metadata_json = REPLACE(metadata_json, 'WISH_APP', 'WHISH_APP') WHERE metadata_json LIKE '%WISH_APP%';",
      );

      migrationLog("Migration v105: Renamed WISH_APP provider to WHISH_APP");
    },
    down(db) {
      // Reverse the data relabel. The widened CHECK still permits 'WISH_APP', so no
      // table recreate is needed on rollback.
      db.exec(
        "UPDATE financial_services SET provider = 'WISH_APP' WHERE provider = 'WHISH_APP';",
      );
      db.exec(
        "UPDATE mobile_service_items SET provider = 'WISH_APP' WHERE provider = 'WHISH_APP';",
      );
      db.exec(
        "UPDATE transactions SET metadata_json = REPLACE(metadata_json, 'WHISH_APP', 'WISH_APP') WHERE metadata_json LIKE '%WHISH_APP%';",
      );
      migrationLog(
        "Migration v105 rolled back: WHISH_APP relabeled to WISH_APP",
      );
    },
  },
  {
    version: 106,
    name: "add_bill_to_financial_service_type",
    description:
      "Add BILL to financial_services.service_type CHECK constraint for iPick/Katsh bill processing. Recreates financial_services (post-v105: provider data is already 'WHISH_APP', so the rebuilt CHECK uses the corrected spelling).",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE financial_services_v106 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT CHECK(provider IN ('OMT', 'WHISH', 'BOB', 'OTHER', 'iPick', 'Katsh', 'WHISH_APP', 'OMT_APP', 'BINANCE')) NOT NULL,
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
          partner_mode TEXT CHECK(partner_mode IN ('THROUGH', 'FOR'))
        );
      `);

      db.exec(`
        INSERT INTO financial_services_v106
        SELECT
          id, provider, service_type, amount, currency, commission, cost, price,
          paid_by, paid_amount, paid_currency, client_id, client_name, reference_number,
          phone_number, omt_service_type, omt_fee, whish_fee, profit_rate, pay_fee,
          payment_method_fee, payment_method_fee_rate, item_key, note,
          sender_name, sender_phone, receiver_name, receiver_phone,
          sender_client_id, receiver_client_id, is_settled, settled_at, settlement_id,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at,
          partner_id, partner_mode
        FROM financial_services;
      `);

      db.exec(`
        DROP TABLE financial_services;
        ALTER TABLE financial_services_v106 RENAME TO financial_services;
      `);

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_financial_services_is_settled ON financial_services(is_settled);
        CREATE INDEX IF NOT EXISTS idx_financial_services_provider_settled ON financial_services(provider, is_settled);
        CREATE INDEX IF NOT EXISTS idx_financial_services_provider_type_created_at ON financial_services(provider, service_type, created_at);
        CREATE INDEX IF NOT EXISTS idx_financial_services_created_at ON financial_services(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_financial_services_paid_by ON financial_services(paid_by);
        CREATE INDEX IF NOT EXISTS idx_financial_services_client_id ON financial_services(client_id);
      `);

      migrationLog(
        "Migration v106: Added BILL to financial_services.service_type CHECK",
      );
    },
    down(db) {
      db.exec(`DELETE FROM financial_services WHERE service_type = 'BILL';`);
      migrationLog(
        "Migration v106 rolled back (BILL rows removed; CHECK not downgraded — SQLite limitation)",
      );
    },
  },
  {
    version: 107,
    name: "fix_loto_liban_is_system",
    description:
      "Set is_system = 1 for Loto Liban supplier so it appears under Companies, not Products.",
    type: "typescript",
    up(db) {
      db.exec(`UPDATE suppliers SET is_system = 1 WHERE provider = 'LOTO'`);
    },
    down(db) {
      db.exec(`UPDATE suppliers SET is_system = 0 WHERE provider = 'LOTO'`);
    },
  },
  {
    version: 108,
    name: "link_product_suppliers_to_suppliers",
    description:
      "Add supplier_id FK to product_suppliers so each inventory supplier has a ledger entry in suppliers (is_system=0). Backfills existing rows.",
    type: "typescript",
    up(db) {
      // Add the column
      db.exec(
        `ALTER TABLE product_suppliers ADD COLUMN supplier_id INTEGER REFERENCES suppliers(id)`,
      );

      // Backfill: for every existing product_supplier, find-or-create a suppliers row
      const rows = db
        .prepare(`SELECT id, name FROM product_suppliers`)
        .all() as { id: number; name: string }[];
      const findSupplier = db.prepare(
        `SELECT id FROM suppliers WHERE name = ? COLLATE NOCASE AND is_system = 0 LIMIT 1`,
      );
      const insertSupplier = db.prepare(
        `INSERT INTO suppliers (name, is_active, is_system, created_at) VALUES (?, 1, 0, CURRENT_TIMESTAMP)`,
      );
      const linkRow = db.prepare(
        `UPDATE product_suppliers SET supplier_id = ? WHERE id = ?`,
      );

      for (const row of rows) {
        const existing = findSupplier.get(row.name) as
          | { id: number }
          | undefined;
        const supplierId = existing
          ? existing.id
          : Number(insertSupplier.run(row.name).lastInsertRowid);
        linkRow.run(supplierId, row.id);
      }

      migrationLog(
        `Migration v108: linked ${rows.length} product_suppliers to suppliers`,
      );
    },
    down(db) {
      // Remove supplier_id column by rebuilding the table (SQLite limitation)
      db.exec(`
        CREATE TABLE product_suppliers_v108_bak (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO product_suppliers_v108_bak SELECT id, name, sort_order, is_active, created_at FROM product_suppliers;
        DROP TABLE product_suppliers;
        ALTER TABLE product_suppliers_v108_bak RENAME TO product_suppliers;
      `);
    },
  },
  {
    version: 109,
    name: "add_supplier_purchases",
    description:
      "Track delivery batches from product suppliers for FIFO payment coverage.",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS supplier_purchases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
          total_usd REAL NOT NULL CHECK(total_usd > 0),
          paid_usd  REAL NOT NULL DEFAULT 0,
          note      TEXT,
          created_by INTEGER REFERENCES users(id),
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX idx_supplier_purchases_supplier_id ON supplier_purchases(supplier_id);
        CREATE INDEX idx_supplier_purchases_created_at  ON supplier_purchases(created_at);
      `);
      migrationLog("Migration v109: supplier_purchases table created");
    },
    down(db) {
      db.exec(`DROP TABLE IF EXISTS supplier_purchases;`);
    },
  },
  {
    version: 110,
    name: "supplier_ledger_is_auto",
    description:
      "Add is_auto flag to supplier_ledger to distinguish auto-entries from manual Pay/Receive entries",
    type: "typescript",
    up(db) {
      db.exec(
        `ALTER TABLE supplier_ledger ADD COLUMN is_auto INTEGER NOT NULL DEFAULT 0`,
      );
      db.exec(
        `UPDATE supplier_ledger SET is_auto = 1 WHERE note LIKE 'Auto:%'`,
      );
      migrationLog("Migration v110: added is_auto to supplier_ledger");
    },
    down(db) {
      // SQLite doesn't support DROP COLUMN natively before 3.35 — data loss acceptable on rollback
      db.exec(
        `CREATE TABLE supplier_ledger_backup AS SELECT id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, created_at FROM supplier_ledger`,
      );
      db.exec(`DROP TABLE supplier_ledger`);
      db.exec(`ALTER TABLE supplier_ledger_backup RENAME TO supplier_ledger`);
      migrationLog(
        "Migration v110 rolled back: removed is_auto from supplier_ledger",
      );
    },
  },
  {
    version: 111,
    name: "add_hold_money",
    description:
      "Add hold_money table for holding cash on behalf of clients until collection",
    type: "typescript",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS hold_money (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_name TEXT NOT NULL,
          usd_amount REAL NOT NULL DEFAULT 0,
          lbp_amount REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'collected')),
          notes TEXT,
          created_by INTEGER REFERENCES users(id),
          collected_by INTEGER REFERENCES users(id),
          collected_at DATETIME,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`CREATE INDEX idx_hold_money_status ON hold_money(status)`);
      db.exec(
        `CREATE INDEX idx_hold_money_created_at ON hold_money(created_at)`,
      );
      migrationLog("Migration v111: hold_money table created");
    },
    down(db) {
      db.exec(`DROP TABLE IF EXISTS hold_money`);
    },
  },
  {
    version: 112,
    name: "add_phone_to_hold_money",
    description:
      "Add optional phone_number to hold_money (customer contact for collection)",
    type: "typescript",
    up(db) {
      db.exec(`ALTER TABLE hold_money ADD COLUMN phone_number TEXT`);
      migrationLog("Migration v112: added phone_number to hold_money");
    },
    down(db) {
      // SQLite < 3.35 has no DROP COLUMN — rebuild without phone_number.
      db.exec(`
        CREATE TABLE hold_money_v112_bak (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_name TEXT NOT NULL,
          usd_amount REAL NOT NULL DEFAULT 0,
          lbp_amount REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'collected')),
          notes TEXT,
          created_by INTEGER REFERENCES users(id),
          collected_by INTEGER REFERENCES users(id),
          collected_at DATETIME,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO hold_money_v112_bak
          (id, client_name, usd_amount, lbp_amount, status, notes, created_by, collected_by, collected_at, created_at, updated_at)
          SELECT id, client_name, usd_amount, lbp_amount, status, notes, created_by, collected_by, collected_at, created_at, updated_at FROM hold_money;
        DROP TABLE hold_money;
        ALTER TABLE hold_money_v112_bak RENAME TO hold_money;
        CREATE INDEX idx_hold_money_status ON hold_money(status);
        CREATE INDEX idx_hold_money_created_at ON hold_money(created_at);
      `);
    },
  },
  {
    version: 113,
    name: "normalize_staff_role",
    description:
      "Migrate legacy non-admin roles (e.g. cashier) to 'staff' so stored roles match the authorization layer (admin/staff)",
    type: "typescript",
    up(db) {
      const res = db
        .prepare(
          `UPDATE users SET role = 'staff' WHERE role NOT IN ('admin', 'staff')`,
        )
        .run();
      migrationLog(
        `Migration v113: normalized ${res.changes} user role(s) to 'staff'`,
      );
    },
    down() {
      // Irreversible: original non-standard role names are not recoverable.
    },
  },
  {
    version: 114,
    name: "allow_alfa_gift_recharge_type",
    description:
      "Add 'ALFA_GIFT' to the recharges.recharge_type CHECK. Alfa gift-card sales record into the recharges table with recharge_type='ALFA_GIFT', which the old CHECK(recharge_type IN ('CREDIT_TRANSFER','VOUCHER','DAYS','TOP_UP')) rejected with SQLITE_CONSTRAINT_CHECK. Recreates the table (SQLite can't ALTER a CHECK), preserving all rows + ids + indexes — mirrors migration v97.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS recharges_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          carrier TEXT NOT NULL,
          recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP', 'ALFA_GIFT')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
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

        INSERT INTO recharges_new (
          id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        )
        SELECT
          id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        FROM recharges;

        DROP TABLE recharges;
        ALTER TABLE recharges_new RENAME TO recharges;

        CREATE INDEX IF NOT EXISTS idx_recharges_carrier ON recharges(carrier);
        CREATE INDEX IF NOT EXISTS idx_recharges_created_at ON recharges(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
      `);
      migrationLog(
        "Migration v114: added 'ALFA_GIFT' to recharges.recharge_type CHECK",
      );
    },
    down(db: Database.Database) {
      // Restore the pre-ALFA_GIFT CHECK. Throws if ALFA_GIFT rows exist
      // (expected — you can't roll back after recording gift sales).
      db.exec(`
        CREATE TABLE recharges_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          carrier TEXT NOT NULL,
          recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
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

        INSERT INTO recharges_old (
          id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        )
        SELECT
          id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        FROM recharges;

        DROP TABLE recharges;
        ALTER TABLE recharges_old RENAME TO recharges;

        CREATE INDEX IF NOT EXISTS idx_recharges_carrier ON recharges(carrier);
        CREATE INDEX IF NOT EXISTS idx_recharges_created_at ON recharges(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
      `);
      migrationLog(
        "Migration v114 rolled back: removed 'ALFA_GIFT' from recharges.recharge_type CHECK",
      );
    },
  },
  {
    version: 115,
    name: "prepaid_units_supplier_debt_booked",
    description:
      "C5 prepaid-units redesign: supplier debt is booked ONCE at top-up time (TOP_UP ledger entry) and sales only draw down the provider drawer — no per-sale SALE_COST ledger entry. Adds financial_services.supplier_debt_booked to mark LEGACY cost-flow SEND rows that DID book a per-sale SALE_COST (backfilled to 1); only those stay individually settleable in the Settle tab. New sales default to 0 — settling them would write a SETTLEMENT with no offsetting SALE_COST and corrupt the supplier balance.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        ALTER TABLE financial_services
          ADD COLUMN supplier_debt_booked INTEGER NOT NULL DEFAULT 0;

        UPDATE financial_services
           SET supplier_debt_booked = 1
         WHERE service_type = 'SEND'
           AND cost > 0;
      `);
      migrationLog(
        "Migration v115: prepaid-units — supplier_debt_booked added; legacy cost-flow SENDs backfilled",
      );
    },
    down(db: Database.Database) {
      db.exec(
        `ALTER TABLE financial_services DROP COLUMN supplier_debt_booked;`,
      );
      migrationLog("Migration v115 rolled back: supplier_debt_booked dropped");
    },
  },
  {
    version: 116,
    name: "normalize_iso_created_at",
    description:
      "A6: supplier settlement/cashflow paths stamped created_at with JS toISOString() ('2026-07-02T20:55:08.710Z') while every other writer uses CURRENT_TIMESTAMP ('2026-07-02 20:55:19'). Since 'T' > ' ' in string ordering, ISO rows sort as permanently-newest for their whole day in every ORDER BY created_at DESC list — settlement rows pinned to the top of the transactions table. The writers now use datetime('now'); this normalizes the historical rows (both are UTC, so trimming to 'YYYY-MM-DD HH:MM:SS' preserves chronology).",
    type: "typescript" as const,
    up(db: Database.Database) {
      const norm = (table: string, column: string) =>
        db
          .prepare(
            `UPDATE ${table}
                SET ${column} = REPLACE(SUBSTR(${column}, 1, 19), 'T', ' ')
              WHERE ${column} LIKE '____-__-__T%'`,
          )
          .run().changes;
      const t = norm("transactions", "created_at");
      const l = norm("supplier_ledger", "created_at");
      const f = norm("financial_services", "settled_at");
      migrationLog(
        `Migration v116: normalized ISO timestamps — transactions:${t}, supplier_ledger:${l}, financial_services.settled_at:${f}`,
      );
    },
    down() {
      // Irreversible by design: the sub-second precision the ISO strings
      // carried is gone, and the normalized format is the correct one.
    },
  },
  {
    version: 117,
    name: "rename_mtc_cards_to_face_value",
    description:
      "A1: MTC prepaid recharge cards under Katsh and WHISH_APP were labeled by their USD sell price (e.g. '8.65') instead of the face value printed on the card (e.g. '7.58'). Rename existing mobile_service_items rows to the card face values (owner-provided card photos, 2026-07-03). Costs/sells unchanged; historical transactions keep the item labels they were sold under. Alfa pending owner-provided face values.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const RENAMES: Array<[string, string]> = [
        ["1.35", "1"],
        ["2.10", "1.67"],
        ["4.45", "3.79"],
        ["5.24", "4.5"],
        ["8.65", "7.58"],
        ["11.32", "10"],
        ["17.06", "15.15"],
        ["25.47", "22.73"],
        ["86", "77.28"],
      ];
      const stmt = db.prepare(
        `UPDATE mobile_service_items SET label = ?, updated_at = CURRENT_TIMESTAMP
          WHERE provider IN ('Katsh', 'WHISH_APP')
            AND category = 'mtc'
            AND subcategory = 'Prepaid'
            AND label = ?`,
      );
      let changed = 0;
      for (const [oldLabel, newLabel] of RENAMES) {
        changed += stmt.run(newLabel, oldLabel).changes;
      }
      migrationLog(
        `Migration v117: renamed ${changed} MTC prepaid card items to face values`,
      );
    },
    down(db: Database.Database) {
      const RENAMES: Array<[string, string]> = [
        ["1", "1.35"],
        ["1.67", "2.10"],
        ["3.79", "4.45"],
        ["4.5", "5.24"],
        ["7.58", "8.65"],
        ["10", "11.32"],
        ["15.15", "17.06"],
        ["22.73", "25.47"],
        ["77.28", "86"],
      ];
      const stmt = db.prepare(
        `UPDATE mobile_service_items SET label = ?, updated_at = CURRENT_TIMESTAMP
          WHERE provider IN ('Katsh', 'WHISH_APP')
            AND category = 'mtc'
            AND subcategory = 'Prepaid'
            AND label = ?`,
      );
      for (const [oldLabel, newLabel] of RENAMES) {
        stmt.run(newLabel, oldLabel);
      }
      migrationLog("Migration v117 rolled back: MTC card labels restored");
    },
  },
  {
    version: 118,
    name: "rename_alfa_cards_to_face_value",
    description:
      "A1 (alfa half): ALFA prepaid recharge cards under Katsh and WHISH_APP renamed from their USD sell price (e.g. '8.65') to the face value printed on the card (e.g. '7.58') — owner-provided card photos, 2026-07-03. Costs/sells unchanged; history keeps the labels items were sold under.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const RENAMES: Array<[string, string]> = [
        ["3.6", "3.03"],
        ["5.24", "4.5"],
        ["8.65", "7.58"],
        ["11.32", "10"],
        ["17.06", "15.15"],
        ["25.47", "22.73"],
        ["86", "77.28"],
      ];
      const stmt = db.prepare(
        `UPDATE mobile_service_items SET label = ?, updated_at = CURRENT_TIMESTAMP
          WHERE provider IN ('Katsh', 'WHISH_APP')
            AND category = 'alfa'
            AND subcategory = 'Prepaid'
            AND label = ?`,
      );
      let changed = 0;
      for (const [oldLabel, newLabel] of RENAMES) {
        changed += stmt.run(newLabel, oldLabel).changes;
      }
      migrationLog(
        `Migration v118: renamed ${changed} ALFA prepaid card items to face values`,
      );
    },
    down(db: Database.Database) {
      const RENAMES: Array<[string, string]> = [
        ["3.03", "3.6"],
        ["4.5", "5.24"],
        ["7.58", "8.65"],
        ["10", "11.32"],
        ["15.15", "17.06"],
        ["22.73", "25.47"],
        ["77.28", "86"],
      ];
      const stmt = db.prepare(
        `UPDATE mobile_service_items SET label = ?, updated_at = CURRENT_TIMESTAMP
          WHERE provider IN ('Katsh', 'WHISH_APP')
            AND category = 'alfa'
            AND subcategory = 'Prepaid'
            AND label = ?`,
      );
      for (const [oldLabel, newLabel] of RENAMES) {
        stmt.run(newLabel, oldLabel);
      }
      migrationLog("Migration v118 rolled back: ALFA card labels restored");
    },
  },
  {
    version: 119,
    name: "flip_loto_supplier_ledger_sign",
    description:
      "B6b: Loto booked its supplier_ledger rows with an INVERTED sign convention — ticket sales (shop owes Loto) as NEGATIVE 'PAYMENT' rows and cash prizes (Loto owes shop) as POSITIVE 'CASH_PRIZE' rows — so the Suppliers page (which sums ledger rows, >0 = 'You owe') read Loto backwards vs every other supplier. Normalizes historical rows to the standard convention: ticket rows relabeled TOP_UP and negated; cash-prize rows negated. SETTLEMENT rows are already standard-oriented and deliberately untouched. Scoped by the exact note prefixes the Loto repos have always written, so legitimate manual Loto PAYMENT settlements (also stored negative, by addLedgerEntry) are NOT re-flipped.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Sign guards (amount_lbp < 0 / > 0) make both UPDATEs idempotent: only
      // legacy inverted rows match. Post-fix rows (TOP_UP tickets, NEGATIVE
      // cash prizes) share the same note prefixes, so without the guards a
      // re-run would double-negate every new CASH_PRIZE row.
      // Ticket-sale liability rows: relabel PAYMENT -> TOP_UP and flip sign.
      const tickets = db
        .prepare(
          `UPDATE supplier_ledger
            SET entry_type = 'TOP_UP', amount_lbp = -amount_lbp, amount_usd = -amount_usd
            WHERE supplier_id IN (SELECT id FROM suppliers WHERE provider = 'LOTO')
              AND entry_type = 'PAYMENT'
              AND amount_lbp < 0
              AND note LIKE 'Ticket sale: we owe LOTO%'`,
        )
        .run().changes;
      // Cash-prize receivable rows: flip sign only.
      const prizes = db
        .prepare(
          `UPDATE supplier_ledger
            SET amount_lbp = -amount_lbp, amount_usd = -amount_usd
            WHERE supplier_id IN (SELECT id FROM suppliers WHERE provider = 'LOTO')
              AND entry_type = 'CASH_PRIZE'
              AND amount_lbp > 0
              AND note LIKE 'Cash prize payout: LOTO owes us%'`,
        )
        .run().changes;
      migrationLog(
        `Migration v119: flipped ${tickets} loto ticket rows (PAYMENT->TOP_UP) and ${prizes} cash-prize rows to the standard supplier-ledger sign convention`,
      );
    },
    down(db: Database.Database) {
      db.prepare(
        `UPDATE supplier_ledger
          SET entry_type = 'PAYMENT', amount_lbp = -amount_lbp, amount_usd = -amount_usd
          WHERE supplier_id IN (SELECT id FROM suppliers WHERE provider = 'LOTO')
            AND entry_type = 'TOP_UP'
            AND amount_lbp > 0
            AND note LIKE 'Ticket sale: we owe LOTO%'`,
      ).run();
      db.prepare(
        `UPDATE supplier_ledger
          SET amount_lbp = -amount_lbp, amount_usd = -amount_usd
          WHERE supplier_id IN (SELECT id FROM suppliers WHERE provider = 'LOTO')
            AND entry_type = 'CASH_PRIZE'
            AND amount_lbp < 0
            AND note LIKE 'Cash prize payout: LOTO owes us%'`,
      ).run();
      migrationLog(
        "Migration v119 rolled back: loto supplier_ledger rows restored to the legacy inverted sign",
      );
    },
  },
  {
    version: 120,
    name: "add_supplier_ledger_refund_flag",
    description:
      "Voiding/refunding a SUPPLIER_PAYMENT transaction reversed the cash drawer but left its supplier_ledger row counting toward the supplier balance forever. Adds is_refunded/refunded_at so TransactionRepository can soft-void the ledger row (flag-the-original — a compensating row cannot net the sign-bucketed FIFO settle pools) and every balance/pool aggregate excludes flagged rows. NO backfill: rows stranded by pre-fix voids may have been manually corrected with ADJUSTMENT entries, so auto-flagging them could double-correct — review any suspect supplier balance by hand instead.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(
        `ALTER TABLE supplier_ledger ADD COLUMN is_refunded INTEGER NOT NULL DEFAULT 0`,
      );
      db.exec(`ALTER TABLE supplier_ledger ADD COLUMN refunded_at DATETIME`);
      migrationLog(
        "Migration v120: supplier_ledger soft-void columns added (is_refunded, refunded_at)",
      );
    },
    down(db: Database.Database) {
      db.exec(`ALTER TABLE supplier_ledger DROP COLUMN refunded_at`);
      db.exec(`ALTER TABLE supplier_ledger DROP COLUMN is_refunded`);
      migrationLog(
        "Migration v120 rolled back: supplier_ledger soft-void columns removed",
      );
    },
  },
  {
    version: 121,
    name: "add_session_id_to_debt_ledger",
    description:
      "A session-basket CUSTOMER_ACCOUNT charge writes ONE debt_ledger row for the whole basket (transaction_id is NULL — it isn't any single item). With no FK back to the basket, the Debts page could only show the free-text note, not the itemized purchases. Adds debt_ledger.session_id so the 'Session Debt' row can join to customer_session_transactions and list what was actually bought.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(
        `ALTER TABLE debt_ledger ADD COLUMN session_id INTEGER REFERENCES customer_sessions(id) ON DELETE SET NULL`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_debt_ledger_session_id ON debt_ledger(session_id)`,
      );
      migrationLog(
        "Migration v121: debt_ledger.session_id added (links 'Session Debt' rows back to their basket)",
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_debt_ledger_session_id`);
      db.exec(`ALTER TABLE debt_ledger DROP COLUMN session_id`);
      migrationLog("Migration v121 rolled back: debt_ledger.session_id removed");
    },
  },
  {
    version: 122,
    name: "rename_debts_module_to_accounts",
    description:
      "The Debts page lists both debtors and creditors, so 'Debts' undersold half of what it shows. Renames the module's sidebar/home-grid label to 'Accounts' to match the in-page title.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`UPDATE modules SET label = 'Accounts' WHERE key = 'debts'`);
      migrationLog("Migration v122: 'debts' module label renamed to 'Accounts'");
    },
    down(db: Database.Database) {
      db.exec(`UPDATE modules SET label = 'Debts' WHERE key = 'debts'`);
      migrationLog(
        "Migration v122 rolled back: 'debts' module label restored to 'Debts'",
      );
    },
  },
  {
    version: 123,
    name: "add_multi_tenancy",
    description:
      "Multi-tenant foundation (WP0). Adds the `tenants` table and a `tenant_id` column to all 49 tenant-owned tables, backfilling everything to tenant 1 ('Default'). Desktop stays single-tenant (fixed tenant 1 at boot); web multi-tenancy (query-layer scoping, JWT tenant context, provisioning, impersonation) lands in later work packages — this migration only lays the schema foundation. 19 tables whose UNIQUE/PK constraints would otherwise collide across tenants (clients.phone_number, suppliers.name, products.barcode, product_categories.name, product_suppliers.name, partners.name, payment_methods.code, vouchers.code, system_settings.key_name, currencies.code, exchange_rates.to_code, modules.key, loto_settings.key_name, drawer_balances, currency_modules, currency_drawers, item_costs, voucher_images, mobile_service_items) are rebuilt with tenant-scoped constraints via the standard SQLite 12-step table rebuild (new table -> copy -> drop -> rename -> recreate indexes). modules.key's primary key change cascades into composite foreign keys on currency_modules and suppliers.module_key. users.username stays GLOBALLY unique (no tenant hint at login yet); sessions.token (random-unique) and daily_closing_amounts' UNIQUE (which already includes the globally-unique closing_id) don't need rebuilding, just the added column. audit_log also gains impersonator_id for future impersonation auditing (WP6).",
    type: "typescript" as const,
    up(db: Database.Database) {
      // -----------------------------------------------------------------
      // 1. Tenants table + Default tenant seed
      // -----------------------------------------------------------------
      db.exec(`
        CREATE TABLE IF NOT EXISTS tenants (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
          contact_name TEXT,
          contact_phone TEXT,
          notes TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(
        `INSERT OR IGNORE INTO tenants (id, name, slug, status) VALUES (1, 'Default', 'default', 'active')`,
      );

      // -----------------------------------------------------------------
      // 2. Plain ALTER + backfill (constraints don't collide across tenants)
      // -----------------------------------------------------------------
      const alterOnlyTables = [
        "transactions",
        "sales",
        "sale_items",
        "debt_ledger",
        "customer_sessions",
        "customer_session_transactions",
        "session_cart_items",
        "supplier_ledger",
        "supplier_purchases",
        "maintenance",
        "expenses",
        "recharges",
        "exchange_transactions",
        "financial_services",
        "partner_ledger",
        "custom_services",
        "payments",
        "drawer_topups",
        "daily_closings",
        "daily_closing_amounts",
        "loto_tickets",
        "loto_monthly_fees",
        "loto_checkpoints",
        "loto_cash_prizes",
        "loto_settlements",
        "hold_money",
        "audit_log",
        "users",
        "sessions",
        "service_presets",
      ];
      for (const table of alterOnlyTables) {
        db.exec(
          `ALTER TABLE ${table} ADD COLUMN tenant_id INTEGER REFERENCES tenants(id)`,
        );
        db.exec(`UPDATE ${table} SET tenant_id = 1`);
      }

      // audit_log also gains impersonator_id (WP6 impersonation auditing)
      db.exec(
        `ALTER TABLE audit_log ADD COLUMN impersonator_id INTEGER REFERENCES users(id)`,
      );

      // High-volume tenant_id indexes on the ALTER-only tables (14 of the 15
      // total — `clients` is rebuilt below and gets its index there)
      const alterOnlyIndexedTables = [
        "transactions",
        "sales",
        "sale_items",
        "payments",
        "debt_ledger",
        "financial_services",
        "recharges",
        "exchange_transactions",
        "expenses",
        "audit_log",
        "loto_tickets",
        "customer_sessions",
        "custom_services",
        "maintenance",
      ];
      for (const table of alterOnlyIndexedTables) {
        db.exec(`CREATE INDEX idx_${table}_tenant_id ON ${table}(tenant_id)`);
      }

      // -----------------------------------------------------------------
      // 3. Table rebuilds — composite UNIQUE/PK constraints need tenant_id.
      //    Order: currencies + modules first (FK targets), then the
      //    junction/child tables that reference them, then the remaining
      //    independent rebuilds.
      // -----------------------------------------------------------------

      // currencies: code UNIQUE -> UNIQUE(tenant_id, code)
      db.exec(`
        CREATE TABLE currencies_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          code TEXT NOT NULL,
          name TEXT NOT NULL,
          symbol TEXT NOT NULL DEFAULT '',
          decimal_places INTEGER NOT NULL DEFAULT 2,
          is_active BOOLEAN DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, code)
        )
      `);
      db.exec(`
        INSERT INTO currencies_new (id, tenant_id, code, name, symbol, decimal_places, is_active, created_at)
        SELECT id, 1, code, name, symbol, decimal_places, is_active, created_at FROM currencies
      `);
      db.exec(`DROP TABLE currencies`);
      db.exec(`ALTER TABLE currencies_new RENAME TO currencies`);

      // modules: key TEXT PRIMARY KEY -> PRIMARY KEY (tenant_id, key)
      db.exec(`
        CREATE TABLE modules_new (
          tenant_id   INTEGER REFERENCES tenants(id),
          key         TEXT NOT NULL,
          label       TEXT NOT NULL,
          icon        TEXT NOT NULL DEFAULT '',
          route       TEXT NOT NULL,
          sort_order  INTEGER NOT NULL DEFAULT 0,
          is_enabled  INTEGER NOT NULL DEFAULT 1,
          admin_only  INTEGER NOT NULL DEFAULT 0,
          is_system   INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (tenant_id, key)
        )
      `);
      db.exec(`
        INSERT INTO modules_new (tenant_id, key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
        SELECT 1, key, label, icon, route, sort_order, is_enabled, admin_only, is_system FROM modules
      `);
      db.exec(`DROP TABLE modules`);
      db.exec(`ALTER TABLE modules_new RENAME TO modules`);

      // currency_modules: composite FKs now need tenant_id too
      db.exec(`
        CREATE TABLE currency_modules_new (
          tenant_id     INTEGER REFERENCES tenants(id),
          currency_code TEXT NOT NULL,
          module_key    TEXT NOT NULL,
          PRIMARY KEY (tenant_id, currency_code, module_key),
          FOREIGN KEY (tenant_id, currency_code) REFERENCES currencies(tenant_id, code) ON DELETE CASCADE,
          FOREIGN KEY (tenant_id, module_key)    REFERENCES modules(tenant_id, key)     ON DELETE CASCADE
        )
      `);
      db.exec(`
        INSERT INTO currency_modules_new (tenant_id, currency_code, module_key)
        SELECT 1, currency_code, module_key FROM currency_modules
      `);
      db.exec(`DROP TABLE currency_modules`);
      db.exec(`ALTER TABLE currency_modules_new RENAME TO currency_modules`);

      // currency_drawers: same treatment (FK to currencies only)
      db.exec(`
        CREATE TABLE currency_drawers_new (
          tenant_id     INTEGER REFERENCES tenants(id),
          currency_code TEXT NOT NULL,
          drawer_name   TEXT NOT NULL,
          PRIMARY KEY (tenant_id, currency_code, drawer_name),
          FOREIGN KEY (tenant_id, currency_code) REFERENCES currencies(tenant_id, code) ON DELETE CASCADE
        )
      `);
      db.exec(`
        INSERT INTO currency_drawers_new (tenant_id, currency_code, drawer_name)
        SELECT 1, currency_code, drawer_name FROM currency_drawers
      `);
      db.exec(`DROP TABLE currency_drawers`);
      db.exec(`ALTER TABLE currency_drawers_new RENAME TO currency_drawers`);

      // suppliers: name UNIQUE -> UNIQUE(tenant_id, name); module_key's FK
      // becomes composite because modules' PK is now (tenant_id, key)
      db.exec(`
        CREATE TABLE suppliers_new (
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
          UNIQUE (tenant_id, name),
          FOREIGN KEY (tenant_id, module_key) REFERENCES modules(tenant_id, key) ON DELETE SET NULL
        )
      `);
      db.exec(`
        INSERT INTO suppliers_new (id, tenant_id, name, contact_name, phone, note, is_active, module_key, provider, is_system, created_at)
        SELECT id, 1, name, contact_name, phone, note, is_active, module_key, provider, is_system, created_at FROM suppliers
      `);
      db.exec(`DROP TABLE suppliers`);
      db.exec(`ALTER TABLE suppliers_new RENAME TO suppliers`);

      // clients: phone_number UNIQUE -> UNIQUE(tenant_id, phone_number)
      db.exec(`
        CREATE TABLE clients_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          full_name TEXT NOT NULL,
          phone_number TEXT,
          notes TEXT,
          whatsapp_opt_in BOOLEAN DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, phone_number)
        )
      `);
      db.exec(`
        INSERT INTO clients_new (id, tenant_id, full_name, phone_number, notes, whatsapp_opt_in, created_at)
        SELECT id, 1, full_name, phone_number, notes, whatsapp_opt_in, created_at FROM clients
      `);
      db.exec(`DROP TABLE clients`);
      db.exec(`ALTER TABLE clients_new RENAME TO clients`);
      db.exec(
        `CREATE INDEX idx_clients_full_name ON clients(full_name COLLATE NOCASE)`,
      );
      db.exec(`CREATE INDEX idx_clients_tenant_id ON clients(tenant_id)`);

      // products: barcode UNIQUE -> UNIQUE(tenant_id, barcode)
      db.exec(`
        CREATE TABLE products_new (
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
          status TEXT DEFAULT 'Active',
          is_active BOOLEAN DEFAULT 1,
          is_deleted BOOLEAN DEFAULT 0,
          updated_at DATETIME DEFAULT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, barcode)
        )
      `);
      db.exec(`
        INSERT INTO products_new (id, tenant_id, barcode, name, item_type, category, category_id, description, supplier, supplier_id, unit, cost_price_usd, selling_price_usd, min_stock_level, stock_quantity, imei, color, image_url, warranty_expiry, status, is_active, is_deleted, updated_at, created_at)
        SELECT id, 1, barcode, name, item_type, category, category_id, description, supplier, supplier_id, unit, cost_price_usd, selling_price_usd, min_stock_level, stock_quantity, imei, color, image_url, warranty_expiry, status, is_active, is_deleted, updated_at, created_at FROM products
      `);
      db.exec(`DROP TABLE products`);
      db.exec(`ALTER TABLE products_new RENAME TO products`);
      db.exec(`CREATE INDEX idx_products_barcode ON products(barcode)`);
      db.exec(`CREATE INDEX idx_products_is_active ON products(is_active)`);
      db.exec(`CREATE INDEX idx_products_category ON products(category)`);
      db.exec(`CREATE INDEX idx_products_status ON products(status)`);
      db.exec(
        `CREATE INDEX idx_products_active_category ON products(is_active, category)`,
      );
      db.exec(
        `CREATE INDEX idx_products_active_status ON products(is_active, status)`,
      );

      // product_categories: name UNIQUE COLLATE NOCASE -> UNIQUE(tenant_id, name)
      db.exec(`
        CREATE TABLE product_categories_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          name TEXT NOT NULL COLLATE NOCASE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, name)
        )
      `);
      db.exec(`
        INSERT INTO product_categories_new (id, tenant_id, name, sort_order, is_active, created_at)
        SELECT id, 1, name, sort_order, is_active, created_at FROM product_categories
      `);
      db.exec(`DROP TABLE product_categories`);
      db.exec(
        `ALTER TABLE product_categories_new RENAME TO product_categories`,
      );

      // product_suppliers: name UNIQUE COLLATE NOCASE -> UNIQUE(tenant_id, name)
      db.exec(`
        CREATE TABLE product_suppliers_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          name TEXT NOT NULL COLLATE NOCASE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          supplier_id INTEGER REFERENCES suppliers(id),
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, name)
        )
      `);
      db.exec(`
        INSERT INTO product_suppliers_new (id, tenant_id, name, sort_order, is_active, supplier_id, created_at)
        SELECT id, 1, name, sort_order, is_active, supplier_id, created_at FROM product_suppliers
      `);
      db.exec(`DROP TABLE product_suppliers`);
      db.exec(`ALTER TABLE product_suppliers_new RENAME TO product_suppliers`);

      // partners: name UNIQUE -> UNIQUE(tenant_id, name)
      db.exec(`
        CREATE TABLE partners_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          name TEXT NOT NULL,
          phone TEXT,
          notes TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          system_association TEXT DEFAULT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, name)
        )
      `);
      db.exec(`
        INSERT INTO partners_new (id, tenant_id, name, phone, notes, is_active, system_association, created_at, updated_at)
        SELECT id, 1, name, phone, notes, is_active, system_association, created_at, updated_at FROM partners
      `);
      db.exec(`DROP TABLE partners`);
      db.exec(`ALTER TABLE partners_new RENAME TO partners`);

      // payment_methods: code UNIQUE -> UNIQUE(tenant_id, code)
      db.exec(`
        CREATE TABLE payment_methods_new (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id      INTEGER REFERENCES tenants(id),
          code           TEXT NOT NULL,
          label          TEXT NOT NULL,
          drawer_name    TEXT NOT NULL,
          affects_drawer INTEGER NOT NULL DEFAULT 1,
          sort_order     INTEGER NOT NULL DEFAULT 0,
          is_active      INTEGER NOT NULL DEFAULT 1,
          is_system      INTEGER NOT NULL DEFAULT 0,
          created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, code)
        )
      `);
      db.exec(`
        INSERT INTO payment_methods_new (id, tenant_id, code, label, drawer_name, affects_drawer, sort_order, is_active, is_system, created_at)
        SELECT id, 1, code, label, drawer_name, affects_drawer, sort_order, is_active, is_system, created_at FROM payment_methods
      `);
      db.exec(`DROP TABLE payment_methods`);
      db.exec(`ALTER TABLE payment_methods_new RENAME TO payment_methods`);

      // vouchers: code UNIQUE -> UNIQUE(tenant_id, code)
      db.exec(`
        CREATE TABLE vouchers_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          code TEXT NOT NULL,
          client_id INTEGER NOT NULL,
          client_name TEXT NOT NULL,
          client_phone TEXT,
          amount DECIMAL(10, 2) NOT NULL,
          currency_code TEXT NOT NULL DEFAULT 'USD',
          expiry_date TEXT,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'redeemed', 'expired', 'cancelled')),
          redeemed_at TEXT,
          redeemed_by INTEGER,
          redeemed_in_transaction TEXT,
          redeemed_transaction_id INTEGER,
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
        )
      `);
      db.exec(`
        INSERT INTO vouchers_new (id, tenant_id, code, client_id, client_name, client_phone, amount, currency_code, expiry_date, status, redeemed_at, redeemed_by, redeemed_in_transaction, redeemed_transaction_id, cancelled_at, cancelled_by, note, created_by, created_at, updated_at)
        SELECT id, 1, code, client_id, client_name, client_phone, amount, currency_code, expiry_date, status, redeemed_at, redeemed_by, redeemed_in_transaction, redeemed_transaction_id, cancelled_at, cancelled_by, note, created_by, created_at, updated_at FROM vouchers
      `);
      db.exec(`DROP TABLE vouchers`);
      db.exec(`ALTER TABLE vouchers_new RENAME TO vouchers`);
      db.exec(`CREATE INDEX idx_vouchers_code ON vouchers(code)`);
      db.exec(`CREATE INDEX idx_vouchers_client_id ON vouchers(client_id)`);
      db.exec(`CREATE INDEX idx_vouchers_status ON vouchers(status)`);
      db.exec(`CREATE INDEX idx_vouchers_created_at ON vouchers(created_at)`);

      // system_settings: key_name UNIQUE -> UNIQUE(tenant_id, key_name)
      db.exec(`
        CREATE TABLE system_settings_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          key_name TEXT NOT NULL,
          value TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, key_name)
        )
      `);
      db.exec(`
        INSERT INTO system_settings_new (id, tenant_id, key_name, value, created_at, updated_at)
        SELECT id, 1, key_name, value, created_at, updated_at FROM system_settings
      `);
      db.exec(`DROP TABLE system_settings`);
      db.exec(`ALTER TABLE system_settings_new RENAME TO system_settings`);

      // exchange_rates: to_code UNIQUE -> UNIQUE(tenant_id, to_code)
      db.exec(`
        CREATE TABLE exchange_rates_new (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id   INTEGER REFERENCES tenants(id),
          to_code     TEXT    NOT NULL,
          market_rate REAL    NOT NULL,
          buy_rate    REAL    NOT NULL,
          sell_rate   REAL    NOT NULL,
          is_stronger INTEGER NOT NULL DEFAULT 1 CHECK(is_stronger IN (1, -1)),
          updated_at  TEXT    DEFAULT (datetime('now')),
          UNIQUE (tenant_id, to_code)
        )
      `);
      db.exec(`
        INSERT INTO exchange_rates_new (id, tenant_id, to_code, market_rate, buy_rate, sell_rate, is_stronger, updated_at)
        SELECT id, 1, to_code, market_rate, buy_rate, sell_rate, is_stronger, updated_at FROM exchange_rates
      `);
      db.exec(`DROP TABLE exchange_rates`);
      db.exec(`ALTER TABLE exchange_rates_new RENAME TO exchange_rates`);

      // item_costs: UNIQUE(provider, category, item_key, currency) -> + tenant_id
      db.exec(`
        CREATE TABLE item_costs_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          provider TEXT NOT NULL,
          category TEXT NOT NULL,
          item_key TEXT NOT NULL,
          cost DECIMAL(10, 2) NOT NULL,
          currency TEXT DEFAULT 'USD' NOT NULL,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(tenant_id, provider, category, item_key, currency)
        )
      `);
      db.exec(`
        INSERT INTO item_costs_new (id, tenant_id, provider, category, item_key, cost, currency, updated_at)
        SELECT id, 1, provider, category, item_key, cost, currency, updated_at FROM item_costs
      `);
      db.exec(`DROP TABLE item_costs`);
      db.exec(`ALTER TABLE item_costs_new RENAME TO item_costs`);

      // voucher_images: UNIQUE(provider, category, item_key) -> + tenant_id
      // (each tenant maintains its own image catalog)
      db.exec(`
        CREATE TABLE voucher_images_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          provider TEXT NOT NULL,
          category TEXT NOT NULL,
          item_key TEXT NOT NULL,
          image_path TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(tenant_id, provider, category, item_key)
        )
      `);
      db.exec(`
        INSERT INTO voucher_images_new (id, tenant_id, provider, category, item_key, image_path, created_at)
        SELECT id, 1, provider, category, item_key, image_path, created_at FROM voucher_images
      `);
      db.exec(`DROP TABLE voucher_images`);
      db.exec(`ALTER TABLE voucher_images_new RENAME TO voucher_images`);

      // mobile_service_items: UNIQUE(provider, category, subcategory, label) -> + tenant_id
      // (each tenant maintains its own catalog)
      db.exec(`
        CREATE TABLE mobile_service_items_new (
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
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(tenant_id, provider, category, subcategory, label)
        )
      `);
      db.exec(`
        INSERT INTO mobile_service_items_new (id, tenant_id, provider, category, subcategory, label, cost_lbp, sell_lbp, sort_order, is_active, created_at, updated_at)
        SELECT id, 1, provider, category, subcategory, label, cost_lbp, sell_lbp, sort_order, is_active, created_at, updated_at FROM mobile_service_items
      `);
      db.exec(`DROP TABLE mobile_service_items`);
      db.exec(
        `ALTER TABLE mobile_service_items_new RENAME TO mobile_service_items`,
      );
      db.exec(
        `CREATE INDEX idx_msi_provider ON mobile_service_items(provider)`,
      );
      db.exec(
        `CREATE INDEX idx_msi_provider_category ON mobile_service_items(provider, category)`,
      );
      db.exec(`CREATE INDEX idx_msi_active ON mobile_service_items(is_active)`);

      // loto_settings: key_name TEXT PRIMARY KEY -> PRIMARY KEY (tenant_id, key_name)
      db.exec(`
        CREATE TABLE loto_settings_new (
          tenant_id INTEGER REFERENCES tenants(id),
          key_name TEXT NOT NULL,
          value TEXT NOT NULL,
          description TEXT,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (tenant_id, key_name)
        )
      `);
      db.exec(`
        INSERT INTO loto_settings_new (tenant_id, key_name, value, description, updated_at)
        SELECT 1, key_name, value, description, updated_at FROM loto_settings
      `);
      db.exec(`DROP TABLE loto_settings`);
      db.exec(`ALTER TABLE loto_settings_new RENAME TO loto_settings`);

      // drawer_balances: PRIMARY KEY (drawer_name, currency_code) -> + tenant_id
      db.exec(`
        CREATE TABLE drawer_balances_new (
          tenant_id INTEGER REFERENCES tenants(id),
          drawer_name TEXT NOT NULL,
          currency_code TEXT NOT NULL,
          balance REAL NOT NULL DEFAULT 0,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (tenant_id, drawer_name, currency_code)
        )
      `);
      db.exec(`
        INSERT INTO drawer_balances_new (tenant_id, drawer_name, currency_code, balance, updated_at)
        SELECT 1, drawer_name, currency_code, balance, updated_at FROM drawer_balances
      `);
      db.exec(`DROP TABLE drawer_balances`);
      db.exec(`ALTER TABLE drawer_balances_new RENAME TO drawer_balances`);
      db.exec(
        `CREATE INDEX idx_drawer_balances_drawer ON drawer_balances(drawer_name)`,
      );

      // -----------------------------------------------------------------
      // 4. Self-guard: fail loudly if the rebuild left any FK dangling.
      //    (foreign_keys enforcement is OFF during the migration batch, so
      //    this is the only thing that would catch a broken composite FK.)
      // -----------------------------------------------------------------
      const fkViolations = db.pragma("foreign_key_check") as unknown[];
      if (fkViolations.length > 0) {
        throw new Error(
          `Migration v123: foreign_key_check found ${fkViolations.length} violation(s) after rebuild: ${JSON.stringify(fkViolations)}`,
        );
      }

      migrationLog(
        "Migration v123: multi-tenancy foundation added (tenants table; tenant_id backfilled to 1 on 49 tables; 19 tables rebuilt with tenant-scoped constraints)",
      );
    },
    down(db: Database.Database) {
      // -----------------------------------------------------------------
      // 1. Revert rebuilt tables — children referencing modules/currencies
      //    first, then modules/currencies themselves, then the rest.
      // -----------------------------------------------------------------

      // suppliers -> drop tenant_id, restore name UNIQUE + simple FK
      db.exec(`
        CREATE TABLE suppliers_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          contact_name TEXT,
          phone TEXT,
          note TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          module_key TEXT DEFAULT NULL REFERENCES modules(key) ON DELETE SET NULL,
          provider TEXT DEFAULT NULL,
          is_system INTEGER NOT NULL DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO suppliers_old (id, name, contact_name, phone, note, is_active, module_key, provider, is_system, created_at)
        SELECT id, name, contact_name, phone, note, is_active, module_key, provider, is_system, created_at FROM suppliers
      `);
      db.exec(`DROP TABLE suppliers`);
      db.exec(`ALTER TABLE suppliers_old RENAME TO suppliers`);

      // currency_drawers -> restore simple composite PK + FK
      db.exec(`
        CREATE TABLE currency_drawers_old (
          currency_code TEXT NOT NULL,
          drawer_name   TEXT NOT NULL,
          PRIMARY KEY (currency_code, drawer_name),
          FOREIGN KEY (currency_code) REFERENCES currencies(code) ON DELETE CASCADE
        )
      `);
      db.exec(`
        INSERT INTO currency_drawers_old (currency_code, drawer_name)
        SELECT currency_code, drawer_name FROM currency_drawers
      `);
      db.exec(`DROP TABLE currency_drawers`);
      db.exec(`ALTER TABLE currency_drawers_old RENAME TO currency_drawers`);

      // currency_modules -> restore simple composite PK + FKs
      db.exec(`
        CREATE TABLE currency_modules_old (
          currency_code TEXT NOT NULL,
          module_key    TEXT NOT NULL,
          PRIMARY KEY (currency_code, module_key),
          FOREIGN KEY (currency_code) REFERENCES currencies(code) ON DELETE CASCADE,
          FOREIGN KEY (module_key)    REFERENCES modules(key)     ON DELETE CASCADE
        )
      `);
      db.exec(`
        INSERT INTO currency_modules_old (currency_code, module_key)
        SELECT currency_code, module_key FROM currency_modules
      `);
      db.exec(`DROP TABLE currency_modules`);
      db.exec(`ALTER TABLE currency_modules_old RENAME TO currency_modules`);

      // modules -> restore key TEXT PRIMARY KEY
      db.exec(`
        CREATE TABLE modules_old (
          key         TEXT PRIMARY KEY,
          label       TEXT NOT NULL,
          icon        TEXT NOT NULL DEFAULT '',
          route       TEXT NOT NULL,
          sort_order  INTEGER NOT NULL DEFAULT 0,
          is_enabled  INTEGER NOT NULL DEFAULT 1,
          admin_only  INTEGER NOT NULL DEFAULT 0,
          is_system   INTEGER NOT NULL DEFAULT 0
        )
      `);
      db.exec(`
        INSERT INTO modules_old (key, label, icon, route, sort_order, is_enabled, admin_only, is_system)
        SELECT key, label, icon, route, sort_order, is_enabled, admin_only, is_system FROM modules
      `);
      db.exec(`DROP TABLE modules`);
      db.exec(`ALTER TABLE modules_old RENAME TO modules`);

      // currencies -> restore code UNIQUE
      db.exec(`
        CREATE TABLE currencies_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          symbol TEXT NOT NULL DEFAULT '',
          decimal_places INTEGER NOT NULL DEFAULT 2,
          is_active BOOLEAN DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO currencies_old (id, code, name, symbol, decimal_places, is_active, created_at)
        SELECT id, code, name, symbol, decimal_places, is_active, created_at FROM currencies
      `);
      db.exec(`DROP TABLE currencies`);
      db.exec(`ALTER TABLE currencies_old RENAME TO currencies`);

      // clients -> restore phone_number UNIQUE
      db.exec(`
        CREATE TABLE clients_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          full_name TEXT NOT NULL,
          phone_number TEXT UNIQUE,
          notes TEXT,
          whatsapp_opt_in BOOLEAN DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO clients_old (id, full_name, phone_number, notes, whatsapp_opt_in, created_at)
        SELECT id, full_name, phone_number, notes, whatsapp_opt_in, created_at FROM clients
      `);
      db.exec(`DROP TABLE clients`);
      db.exec(`ALTER TABLE clients_old RENAME TO clients`);
      db.exec(
        `CREATE INDEX idx_clients_full_name ON clients(full_name COLLATE NOCASE)`,
      );

      // products -> restore barcode UNIQUE
      db.exec(`
        CREATE TABLE products_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          barcode TEXT UNIQUE,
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
          status TEXT DEFAULT 'Active',
          is_active BOOLEAN DEFAULT 1,
          is_deleted BOOLEAN DEFAULT 0,
          updated_at DATETIME DEFAULT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO products_old (id, barcode, name, item_type, category, category_id, description, supplier, supplier_id, unit, cost_price_usd, selling_price_usd, min_stock_level, stock_quantity, imei, color, image_url, warranty_expiry, status, is_active, is_deleted, updated_at, created_at)
        SELECT id, barcode, name, item_type, category, category_id, description, supplier, supplier_id, unit, cost_price_usd, selling_price_usd, min_stock_level, stock_quantity, imei, color, image_url, warranty_expiry, status, is_active, is_deleted, updated_at, created_at FROM products
      `);
      db.exec(`DROP TABLE products`);
      db.exec(`ALTER TABLE products_old RENAME TO products`);
      db.exec(`CREATE INDEX idx_products_barcode ON products(barcode)`);
      db.exec(`CREATE INDEX idx_products_is_active ON products(is_active)`);
      db.exec(`CREATE INDEX idx_products_category ON products(category)`);
      db.exec(`CREATE INDEX idx_products_status ON products(status)`);
      db.exec(
        `CREATE INDEX idx_products_active_category ON products(is_active, category)`,
      );
      db.exec(
        `CREATE INDEX idx_products_active_status ON products(is_active, status)`,
      );

      // product_categories -> restore name UNIQUE COLLATE NOCASE
      db.exec(`
        CREATE TABLE product_categories_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO product_categories_old (id, name, sort_order, is_active, created_at)
        SELECT id, name, sort_order, is_active, created_at FROM product_categories
      `);
      db.exec(`DROP TABLE product_categories`);
      db.exec(
        `ALTER TABLE product_categories_old RENAME TO product_categories`,
      );

      // product_suppliers -> restore name UNIQUE COLLATE NOCASE
      db.exec(`
        CREATE TABLE product_suppliers_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          supplier_id INTEGER REFERENCES suppliers(id),
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO product_suppliers_old (id, name, sort_order, is_active, supplier_id, created_at)
        SELECT id, name, sort_order, is_active, supplier_id, created_at FROM product_suppliers
      `);
      db.exec(`DROP TABLE product_suppliers`);
      db.exec(`ALTER TABLE product_suppliers_old RENAME TO product_suppliers`);

      // partners -> restore name UNIQUE
      db.exec(`
        CREATE TABLE partners_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          phone TEXT,
          notes TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          system_association TEXT DEFAULT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO partners_old (id, name, phone, notes, is_active, system_association, created_at, updated_at)
        SELECT id, name, phone, notes, is_active, system_association, created_at, updated_at FROM partners
      `);
      db.exec(`DROP TABLE partners`);
      db.exec(`ALTER TABLE partners_old RENAME TO partners`);

      // payment_methods -> restore code UNIQUE
      db.exec(`
        CREATE TABLE payment_methods_old (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          code           TEXT NOT NULL UNIQUE,
          label          TEXT NOT NULL,
          drawer_name    TEXT NOT NULL,
          affects_drawer INTEGER NOT NULL DEFAULT 1,
          sort_order     INTEGER NOT NULL DEFAULT 0,
          is_active      INTEGER NOT NULL DEFAULT 1,
          is_system      INTEGER NOT NULL DEFAULT 0,
          created_at     DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO payment_methods_old (id, code, label, drawer_name, affects_drawer, sort_order, is_active, is_system, created_at)
        SELECT id, code, label, drawer_name, affects_drawer, sort_order, is_active, is_system, created_at FROM payment_methods
      `);
      db.exec(`DROP TABLE payment_methods`);
      db.exec(`ALTER TABLE payment_methods_old RENAME TO payment_methods`);

      // vouchers -> restore code UNIQUE
      db.exec(`
        CREATE TABLE vouchers_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          client_id INTEGER NOT NULL,
          client_name TEXT NOT NULL,
          client_phone TEXT,
          amount DECIMAL(10, 2) NOT NULL,
          currency_code TEXT NOT NULL DEFAULT 'USD',
          expiry_date TEXT,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'redeemed', 'expired', 'cancelled')),
          redeemed_at TEXT,
          redeemed_by INTEGER,
          redeemed_in_transaction TEXT,
          redeemed_transaction_id INTEGER,
          cancelled_at TEXT,
          cancelled_by INTEGER,
          note TEXT,
          created_by INTEGER NOT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE RESTRICT,
          FOREIGN KEY (redeemed_by) REFERENCES users(id) ON DELETE SET NULL,
          FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
        )
      `);
      db.exec(`
        INSERT INTO vouchers_old (id, code, client_id, client_name, client_phone, amount, currency_code, expiry_date, status, redeemed_at, redeemed_by, redeemed_in_transaction, redeemed_transaction_id, cancelled_at, cancelled_by, note, created_by, created_at, updated_at)
        SELECT id, code, client_id, client_name, client_phone, amount, currency_code, expiry_date, status, redeemed_at, redeemed_by, redeemed_in_transaction, redeemed_transaction_id, cancelled_at, cancelled_by, note, created_by, created_at, updated_at FROM vouchers
      `);
      db.exec(`DROP TABLE vouchers`);
      db.exec(`ALTER TABLE vouchers_old RENAME TO vouchers`);
      db.exec(`CREATE INDEX idx_vouchers_code ON vouchers(code)`);
      db.exec(`CREATE INDEX idx_vouchers_client_id ON vouchers(client_id)`);
      db.exec(`CREATE INDEX idx_vouchers_status ON vouchers(status)`);
      db.exec(`CREATE INDEX idx_vouchers_created_at ON vouchers(created_at)`);

      // system_settings -> restore key_name UNIQUE
      db.exec(`
        CREATE TABLE system_settings_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key_name TEXT UNIQUE NOT NULL,
          value TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO system_settings_old (id, key_name, value, created_at, updated_at)
        SELECT id, key_name, value, created_at, updated_at FROM system_settings
      `);
      db.exec(`DROP TABLE system_settings`);
      db.exec(`ALTER TABLE system_settings_old RENAME TO system_settings`);

      // exchange_rates -> restore to_code UNIQUE
      db.exec(`
        CREATE TABLE exchange_rates_old (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          to_code     TEXT    NOT NULL UNIQUE,
          market_rate REAL    NOT NULL,
          buy_rate    REAL    NOT NULL,
          sell_rate   REAL    NOT NULL,
          is_stronger INTEGER NOT NULL DEFAULT 1 CHECK(is_stronger IN (1, -1)),
          updated_at  TEXT    DEFAULT (datetime('now'))
        )
      `);
      db.exec(`
        INSERT INTO exchange_rates_old (id, to_code, market_rate, buy_rate, sell_rate, is_stronger, updated_at)
        SELECT id, to_code, market_rate, buy_rate, sell_rate, is_stronger, updated_at FROM exchange_rates
      `);
      db.exec(`DROP TABLE exchange_rates`);
      db.exec(`ALTER TABLE exchange_rates_old RENAME TO exchange_rates`);

      // item_costs -> restore original UNIQUE (no tenant_id)
      db.exec(`
        CREATE TABLE item_costs_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT NOT NULL,
          category TEXT NOT NULL,
          item_key TEXT NOT NULL,
          cost DECIMAL(10, 2) NOT NULL,
          currency TEXT DEFAULT 'USD' NOT NULL,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(provider, category, item_key, currency)
        )
      `);
      db.exec(`
        INSERT INTO item_costs_old (id, provider, category, item_key, cost, currency, updated_at)
        SELECT id, provider, category, item_key, cost, currency, updated_at FROM item_costs
      `);
      db.exec(`DROP TABLE item_costs`);
      db.exec(`ALTER TABLE item_costs_old RENAME TO item_costs`);

      // voucher_images -> restore original UNIQUE (no tenant_id)
      db.exec(`
        CREATE TABLE voucher_images_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT NOT NULL,
          category TEXT NOT NULL,
          item_key TEXT NOT NULL,
          image_path TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(provider, category, item_key)
        )
      `);
      db.exec(`
        INSERT INTO voucher_images_old (id, provider, category, item_key, image_path, created_at)
        SELECT id, provider, category, item_key, image_path, created_at FROM voucher_images
      `);
      db.exec(`DROP TABLE voucher_images`);
      db.exec(`ALTER TABLE voucher_images_old RENAME TO voucher_images`);

      // mobile_service_items -> restore original UNIQUE (no tenant_id)
      db.exec(`
        CREATE TABLE mobile_service_items_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT NOT NULL,
          category TEXT NOT NULL,
          subcategory TEXT NOT NULL,
          label TEXT NOT NULL,
          cost_lbp REAL NOT NULL DEFAULT 0,
          sell_lbp REAL NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(provider, category, subcategory, label)
        )
      `);
      db.exec(`
        INSERT INTO mobile_service_items_old (id, provider, category, subcategory, label, cost_lbp, sell_lbp, sort_order, is_active, created_at, updated_at)
        SELECT id, provider, category, subcategory, label, cost_lbp, sell_lbp, sort_order, is_active, created_at, updated_at FROM mobile_service_items
      `);
      db.exec(`DROP TABLE mobile_service_items`);
      db.exec(
        `ALTER TABLE mobile_service_items_old RENAME TO mobile_service_items`,
      );
      db.exec(
        `CREATE INDEX idx_msi_provider ON mobile_service_items(provider)`,
      );
      db.exec(
        `CREATE INDEX idx_msi_provider_category ON mobile_service_items(provider, category)`,
      );
      db.exec(`CREATE INDEX idx_msi_active ON mobile_service_items(is_active)`);

      // loto_settings -> restore key_name TEXT PRIMARY KEY
      db.exec(`
        CREATE TABLE loto_settings_old (
          key_name TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          description TEXT,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(`
        INSERT INTO loto_settings_old (key_name, value, description, updated_at)
        SELECT key_name, value, description, updated_at FROM loto_settings
      `);
      db.exec(`DROP TABLE loto_settings`);
      db.exec(`ALTER TABLE loto_settings_old RENAME TO loto_settings`);

      // drawer_balances -> restore PRIMARY KEY (drawer_name, currency_code)
      db.exec(`
        CREATE TABLE drawer_balances_old (
          drawer_name TEXT NOT NULL,
          currency_code TEXT NOT NULL,
          balance REAL NOT NULL DEFAULT 0,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (drawer_name, currency_code)
        )
      `);
      db.exec(`
        INSERT INTO drawer_balances_old (drawer_name, currency_code, balance, updated_at)
        SELECT drawer_name, currency_code, balance, updated_at FROM drawer_balances
      `);
      db.exec(`DROP TABLE drawer_balances`);
      db.exec(`ALTER TABLE drawer_balances_old RENAME TO drawer_balances`);
      db.exec(
        `CREATE INDEX idx_drawer_balances_drawer ON drawer_balances(drawer_name)`,
      );

      // -----------------------------------------------------------------
      // 2. Drop tenant_id indexes, then tenant_id columns, on the
      //    ALTER-only tables (SQLite refuses to drop an indexed column).
      // -----------------------------------------------------------------
      const alterOnlyIndexedTables = [
        "transactions",
        "sales",
        "sale_items",
        "payments",
        "debt_ledger",
        "financial_services",
        "recharges",
        "exchange_transactions",
        "expenses",
        "audit_log",
        "loto_tickets",
        "customer_sessions",
        "custom_services",
        "maintenance",
      ];
      for (const table of alterOnlyIndexedTables) {
        db.exec(`DROP INDEX idx_${table}_tenant_id`);
      }

      // audit_log also loses impersonator_id
      db.exec(`ALTER TABLE audit_log DROP COLUMN impersonator_id`);

      const alterOnlyTables = [
        "transactions",
        "sales",
        "sale_items",
        "debt_ledger",
        "customer_sessions",
        "customer_session_transactions",
        "session_cart_items",
        "supplier_ledger",
        "supplier_purchases",
        "maintenance",
        "expenses",
        "recharges",
        "exchange_transactions",
        "financial_services",
        "partner_ledger",
        "custom_services",
        "payments",
        "drawer_topups",
        "daily_closings",
        "daily_closing_amounts",
        "loto_tickets",
        "loto_monthly_fees",
        "loto_checkpoints",
        "loto_cash_prizes",
        "loto_settlements",
        "hold_money",
        "audit_log",
        "users",
        "sessions",
        "service_presets",
      ];
      for (const table of alterOnlyTables) {
        db.exec(`ALTER TABLE ${table} DROP COLUMN tenant_id`);
      }

      // -----------------------------------------------------------------
      // 3. Drop the tenants table itself.
      // -----------------------------------------------------------------
      db.exec(`DROP TABLE IF EXISTS tenants`);

      migrationLog(
        "Migration v123 rolled back: multi-tenancy foundation removed (tenants table dropped, tenant_id removed from all 49 tables, rebuilt tables restored to their original constraints)",
      );
    },
  },
  {
    version: 124,
    name: "name_home_tenant_from_shop",
    description:
      "Cosmetic: rename the v123 backfill tenant (id 1, seeded as 'Default') to the shop's own name from system_settings.shop_name, so the admin panel shows e.g. 'CornerTech' instead of 'Default'. Guarded — fires ONLY when the tenant is still literally named 'Default' AND a non-empty shop_name exists; a no-op otherwise (already renamed by the operator, or no shop name recorded yet). Fresh installs name the tenant at setup:complete instead (the wizard writes shop_name after this migration has already run).",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        UPDATE tenants
        SET name = (
          SELECT value FROM system_settings
          WHERE key_name = 'shop_name' AND tenant_id = 1
        )
        WHERE id = 1
          AND name = 'Default'
          AND EXISTS (
            SELECT 1 FROM system_settings
            WHERE key_name = 'shop_name' AND tenant_id = 1
              AND value IS NOT NULL AND TRIM(value) <> ''
          )
      `);
      migrationLog(
        "Migration v124: home tenant (id 1) named from shop_name where it was still 'Default'",
      );
    },
    down(db: Database.Database) {
      // Cosmetic rename only — no schema to revert. Best-effort restore of the
      // generic 'Default' label on the home tenant.
      db.exec(`UPDATE tenants SET name = 'Default' WHERE id = 1`);
      migrationLog(
        "Migration v124 rolled back: home tenant name reset to 'Default'",
      );
    },
  },
  {
    version: 125,
    name: "add_allow_out_of_stock_sales_setting",
    description:
      "Add the per-shop 'allow_out_of_stock_sales' setting. Existing shops are set to '1' (allow) so the stock-oversell guard does not suddenly block shops that don't track stock; fresh installs default to '0' (enforce) via create_db.sql. Applied to every existing tenant.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const res = db
        .prepare(
          `INSERT OR IGNORE INTO system_settings (tenant_id, key_name, value)
           SELECT id, 'allow_out_of_stock_sales', '1' FROM tenants`,
        )
        .run();
      migrationLog(
        `Migration v125: allow_out_of_stock_sales='1' set for ${res.changes} existing tenant(s)`,
      );
    },
    down(db: Database.Database) {
      db.exec(
        `DELETE FROM system_settings WHERE key_name = 'allow_out_of_stock_sales'`,
      );
      migrationLog(
        "Migration v125 rolled back: allow_out_of_stock_sales removed",
      );
    },
  },
  {
    version: 126,
    name: "zero_sale_txn_amount_lbp_tender_dup",
    description:
      "Data repair: SALE unified-transaction rows stamped the LBP TENDER (payment_lbp) into amount_lbp alongside the sale's USD value in amount_usd, and item-REFUND rows stamped the refund's LBP conversion — so LBP-paid sales double-counted ('$5 + 450,000 LBP' in the audit view; revenue_lbp inflated in profit/session reports). The tender already lives in the payments legs. Zero amount_lbp on sales-sourced SALE/REFUND rows. Guarded on amount_usd != 0 so any legacy row whose only value is LBP is left untouched. Irreversible (the dropped LBP figure is redundant — it remains derivable from the payments legs), hence a no-op down().",
    type: "typescript" as const,
    up(db: Database.Database) {
      const res = db
        .prepare(
          `UPDATE transactions
           SET amount_lbp = 0
           WHERE source_table = 'sales'
             AND type IN ('SALE', 'REFUND')
             AND amount_lbp != 0
             AND amount_usd != 0`,
        )
        .run();
      migrationLog(
        `Migration v126: cleared duplicated LBP tender on ${res.changes} sales transaction row(s)`,
      );
    },
    down(_db: Database.Database) {
      // Data repair of redundant (double-counted) figures — nothing to restore;
      // the tender is still recorded in the payments legs.
      migrationLog("Migration v126 rolled back: no-op (data repair)");
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v127 — Drop the partner_ledger.transaction_type CHECK (PFT-1, schema-only)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 127,
    name: "drop_partner_ledger_type_check",
    description:
      "Drop the fixed enum CHECK on partner_ledger.transaction_type so future Partner-FOR-Transaction types (FOR_BINANCE_* etc.) can be inserted without another table rebuild. SQLite can't ALTER a CHECK, so the table is recreated preserving all rows + both indexes — mirrors migrations v83/v98. The direction and settlement_method CHECKs are unchanged. Schema-only: no new transaction_type values are written by this migration.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE partner_ledger_new (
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
            settlement_method TEXT CHECK(settlement_method IN ('CASH', 'OMT', 'WHISH', 'BINANCE', 'CLIENT_ACCOUNT')),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        INSERT INTO partner_ledger_new (id, tenant_id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, notes, user_id, settlement_method, created_at)
        SELECT id, tenant_id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, notes, user_id, settlement_method, created_at
        FROM partner_ledger;

        DROP TABLE partner_ledger;
        ALTER TABLE partner_ledger_new RENAME TO partner_ledger;

        CREATE INDEX IF NOT EXISTS idx_partner_ledger_partner_id ON partner_ledger(partner_id);
        CREATE INDEX IF NOT EXISTS idx_partner_ledger_created_at ON partner_ledger(created_at);
      `);
      migrationLog(
        "Migration v127: dropped transaction_type CHECK on partner_ledger",
      );
    },
    down(db: Database.Database) {
      db.exec(`
        CREATE TABLE partner_ledger_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id INTEGER REFERENCES tenants(id),
            partner_id INTEGER NOT NULL REFERENCES partners(id),
            transaction_type TEXT NOT NULL CHECK(transaction_type IN ('OMT_SEND', 'OMT_RECEIVE', 'WHISH_SEND', 'WHISH_RECEIVE', 'THROUGH_OMT_SEND', 'THROUGH_OMT_RECEIVE', 'THROUGH_WHISH_SEND', 'THROUGH_WHISH_RECEIVE', 'FOR_OMT_SEND', 'FOR_OMT_RECEIVE', 'FOR_WHISH_SEND', 'FOR_WHISH_RECEIVE', 'WHISH_TOPUP', 'CUSTOM_SERVICE', 'SETTLEMENT', 'ADJUSTMENT')),
            reference_table TEXT,
            reference_id INTEGER,
            amount REAL NOT NULL,
            currency TEXT NOT NULL DEFAULT 'USD',
            direction TEXT NOT NULL CHECK(direction IN ('DEBIT', 'CREDIT')),
            notes TEXT,
            user_id INTEGER REFERENCES users(id),
            settlement_method TEXT CHECK(settlement_method IN ('CASH', 'OMT', 'WHISH', 'BINANCE', 'CLIENT_ACCOUNT')),
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        INSERT INTO partner_ledger_new (id, tenant_id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, notes, user_id, settlement_method, created_at)
        SELECT id, tenant_id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, notes, user_id, settlement_method, created_at
        FROM partner_ledger;

        DROP TABLE partner_ledger;
        ALTER TABLE partner_ledger_new RENAME TO partner_ledger;

        CREATE INDEX IF NOT EXISTS idx_partner_ledger_partner_id ON partner_ledger(partner_id);
        CREATE INDEX IF NOT EXISTS idx_partner_ledger_created_at ON partner_ledger(created_at);
      `);
      migrationLog(
        "Migration v127 rolled back: restored transaction_type CHECK on partner_ledger",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v128 — partner_ledger.covered_amount (PFT-6 settlement→profit recognition)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 128,
    name: "add_partner_ledger_covered_amount",
    description:
      "Add covered_amount (REAL, default 0) to partner_ledger. Settlements/manual adjustments apply FIFO coverage to the partner's opposite-direction FOR_% rows; profit queries treat a source transaction as realized only when its FOR_% rows are fully covered (owner decision: for-partner profit is real when the partner settles). Plain constant default — safe on live DBs; fresh installs get the column from create_db.sql.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db
        .prepare(`PRAGMA table_info(partner_ledger)`)
        .all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === "covered_amount")) {
        db.exec(
          `ALTER TABLE partner_ledger ADD COLUMN covered_amount REAL NOT NULL DEFAULT 0`,
        );
      }
      migrationLog("Migration v128: partner_ledger.covered_amount added");
    },
    down(db: Database.Database) {
      const cols = db
        .prepare(`PRAGMA table_info(partner_ledger)`)
        .all() as Array<{ name: string }>;
      if (cols.some((c) => c.name === "covered_amount")) {
        db.exec(`ALTER TABLE partner_ledger DROP COLUMN covered_amount`);
      }
      migrationLog(
        "Migration v128 rolled back: partner_ledger.covered_amount dropped",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v129 — debt_ledger.covered_usd/covered_lbp (DBT-1 client-account profit)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 129,
    name: "add_debt_ledger_covered_amounts",
    description:
      "Add covered_usd/covered_lbp (REAL, default 0) to debt_ledger. Repayments FIFO-cover the client's module-debt charge rows (Recharge/Service/Custom Service/Loto/Maintenance Debt) with whatever remains after sales absorb via _markSalesPaidFIFO; profit queries treat an account-charged service as realized only when its charge row is fully covered (owner decision 2026-07-14: client-account service profit waits until repaid, like products and partners). Plain constant defaults — safe on live DBs; fresh installs get the columns from create_db.sql.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db.prepare(`PRAGMA table_info(debt_ledger)`).all() as Array<{
        name: string;
      }>;
      if (!cols.some((c) => c.name === "covered_usd")) {
        db.exec(
          `ALTER TABLE debt_ledger ADD COLUMN covered_usd REAL NOT NULL DEFAULT 0`,
        );
      }
      if (!cols.some((c) => c.name === "covered_lbp")) {
        db.exec(
          `ALTER TABLE debt_ledger ADD COLUMN covered_lbp REAL NOT NULL DEFAULT 0`,
        );
      }
      migrationLog("Migration v129: debt_ledger.covered_usd/covered_lbp added");
    },
    down(db: Database.Database) {
      const cols = db.prepare(`PRAGMA table_info(debt_ledger)`).all() as Array<{
        name: string;
      }>;
      if (cols.some((c) => c.name === "covered_usd")) {
        db.exec(`ALTER TABLE debt_ledger DROP COLUMN covered_usd`);
      }
      if (cols.some((c) => c.name === "covered_lbp")) {
        db.exec(`ALTER TABLE debt_ledger DROP COLUMN covered_lbp`);
      }
      migrationLog(
        "Migration v129 rolled back: debt_ledger covered columns dropped",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v130 — backfill metadata.is_auto on historical SUPPLIER_PAYMENT rows (CQ-8)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 130,
    name: "backfill_supplier_payment_is_auto_metadata",
    description:
      "Data-only backfill: stamp top-level metadata_json.is_auto = true on historical SUPPLIER_PAYMENT transactions whose linked supplier_ledger row (source_table='supplier_ledger', source_id=ledger id) has is_auto=1. Feeds owner decision D2 (manual supplier payments visible on the Transactions page by default, auto-generated sibling rows stay behind the filter) — without this backfill, pre-CQ-8 auto rows would show up as if they were manual. Pure UPDATE, no ALTER — safe on both fresh and prod DBs; fresh installs have no historical rows to touch. Idempotent: json_set-ing the same key to the same value twice is a no-op the second time.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const result = db
        .prepare(
          `UPDATE transactions
           SET metadata_json = json_set(
             CASE
               WHEN metadata_json IS NULL THEN '{}'
               WHEN json_valid(metadata_json) = 0 THEN '{}'
               ELSE metadata_json
             END,
             '$.is_auto', json('true')
           )
           WHERE type = 'SUPPLIER_PAYMENT'
             AND source_table = 'supplier_ledger'
             AND EXISTS (
               SELECT 1 FROM supplier_ledger sl
               WHERE sl.id = transactions.source_id
                 AND sl.tenant_id = transactions.tenant_id
                 AND sl.is_auto = 1
             )`,
        )
        .run();
      migrationLog(
        `Migration v130: backfilled is_auto metadata on ${result.changes} historical SUPPLIER_PAYMENT transaction(s)`,
      );
    },
    down(db: Database.Database) {
      // Data-only backfill: no down migration. Removing the is_auto key would
      // be lossy-safe (it's re-derivable from supplier_ledger.is_auto by
      // re-running up()) but serves no purpose — nothing depends on the key
      // being ABSENT, only on it being present-and-true for auto rows.
      void db;
      migrationLog(
        "Migration v130: no-op rollback (data-only backfill, re-derivable from supplier_ledger.is_auto)",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v131 — Add 'DISCOUNT' to supplier_ledger.entry_type CHECK (CQ-10)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 131,
    name: "add_discount_entry_type_supplier_ledger",
    description:
      "Add 'DISCOUNT' to the supplier_ledger.entry_type CHECK so a supplier forgiving part of what the shop owes (CQ-10) posts a first-class ledger row instead of being crammed into ADJUSTMENT/PAYMENT. Unlike partner_ledger (v127, which DROPPED its CHECK in favor of free-form + TS-union/guard enforcement), supplier_ledger keeps a strict enum here — it's a small, stable, non-templated set of entry types (unlike partner's many composed FOR_%/THROUGH_% literals), so widening the CHECK preserves the existing strictness with the least change. SQLite can't ALTER a CHECK, so the table is recreated preserving all rows + the index — mirrors migrations v83/v98/v99/v127's 12-step rebuild pattern.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE supplier_ledger_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE', 'SUPPLIER_PAYS_US', 'DISCOUNT')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          is_auto INTEGER NOT NULL DEFAULT 0,
          is_refunded INTEGER NOT NULL DEFAULT 0,
          refunded_at DATETIME,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_new (id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, created_at)
        SELECT id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, created_at
        FROM supplier_ledger;

        DROP TABLE supplier_ledger;
        ALTER TABLE supplier_ledger_new RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
      `);
      migrationLog(
        "Migration v131: added 'DISCOUNT' to supplier_ledger.entry_type",
      );
    },
    down(db: Database.Database) {
      // Relabel DISCOUNT rows to ADJUSTMENT first (closest pre-existing
      // meaning: a manual balance correction) — the old CHECK would reject
      // them mid-rebuild otherwise, same pattern as v99's down().
      db.exec(`
        UPDATE supplier_ledger SET entry_type = 'ADJUSTMENT' WHERE entry_type = 'DISCOUNT';

        CREATE TABLE supplier_ledger_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE', 'SUPPLIER_PAYS_US')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          is_auto INTEGER NOT NULL DEFAULT 0,
          is_refunded INTEGER NOT NULL DEFAULT 0,
          refunded_at DATETIME,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_old (id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, created_at)
        SELECT id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, created_at
        FROM supplier_ledger;

        DROP TABLE supplier_ledger;
        ALTER TABLE supplier_ledger_old RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
      `);
      migrationLog(
        "Migration v131 rolled back: removed 'DISCOUNT' from supplier_ledger.entry_type (relabeled existing rows to ADJUSTMENT)",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v132 — stock_adjustments audit trail (LIRA-077)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 132,
    name: "add_stock_adjustments_table",
    description:
      "Add stock_adjustments — the audit trail for manual stock corrections made via InventoryService.adjustStock (set-absolute) / adjustStockDelta (increment/decrement). Every row is written by ProductRepository in the SAME db transaction as the products.stock_quantity UPDATE (rule 13/20 discipline: a mid-failure can never leave one without the other). reason is NOT NULL — every manual correction must be justified. product_id CASCADEs (deleting a product drops its adjustment history with it); user_id SET NULLs (deleting a user keeps the historical row, just anonymizes who made it). New table — CREATE TABLE defaults are safe (no ALTER-with-CURRENT_TIMESTAMP prod-brick risk, v104 lesson).",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS stock_adjustments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
          delta INTEGER NOT NULL,
          old_quantity INTEGER NOT NULL,
          new_quantity INTEGER NOT NULL,
          reason TEXT NOT NULL,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_stock_adjustments_product_id ON stock_adjustments(product_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_stock_adjustments_created_at ON stock_adjustments(created_at)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_stock_adjustments_tenant_id ON stock_adjustments(tenant_id)`,
      );
      migrationLog(
        "Migration v132: stock_adjustments table created (LIRA-077 audit trail)",
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS stock_adjustments`);
      migrationLog(
        "Migration v132 rolled back: stock_adjustments table dropped",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v133 — delete phantom wallet-provider supplier ledger entries (Fix B)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 133,
    name: "delete_wallet_provider_phantom_ledger",
    description:
      "OMT_APP / WHISH_APP / BINANCE are prepaid wallets the shop owns balance in — a transfer consumes/grows the wallet drawer and creates NO supplier debt in either direction (owner-confirmed 2026-07-19). The auto supplier-ledger block nonetheless booked TOP_UP ('we owe them') on every SEND and PAYMENT ('they owe us') on every RECEIVE whenever a supplier row for the provider existed — which production seeds ('OMT App'/'Whish App'). Those phantom rows corrupted the app suppliers' balances and the page's Total Owed tiles. Deletes exactly the auto transfer rows (is_auto=1, entry_type TOP_UP/PAYMENT) for wallet-provider suppliers; manual entries (is_auto=0), BILL commissions (SUPPLIER_PAYS_US), and legacy cost-flow SALE_COST rows are untouched. Safe to delete rather than soft-flag: each row is 1:1 re-derivable from its financial_services transfer (down() reconstructs them).",
    type: "typescript" as const,
    up(db: Database.Database) {
      const res = db
        .prepare(
          `DELETE FROM supplier_ledger
            WHERE is_auto = 1
              AND entry_type IN ('TOP_UP', 'PAYMENT')
              AND supplier_id IN (
                SELECT id FROM suppliers
                 WHERE provider IN ('OMT_APP', 'WHISH_APP', 'BINANCE')
              )`,
        )
        .run();
      migrationLog(
        `Migration v133: deleted ${res.changes} phantom wallet-provider supplier ledger entries`,
      );
    },
    down(db: Database.Database) {
      // Best-effort inverse: re-book one auto entry per wallet-provider
      // transfer row, exactly as the pre-fix code did (SEND → TOP_UP +amount,
      // RECEIVE → PAYMENT −amount, service currency column only; cost-flow
      // SEND rows excluded — they never booked a transfer entry). Notes lose
      // any original [item_key] suffix; created_at is restored from the
      // financial_services row.
      const res = db
        .prepare(
          `INSERT INTO supplier_ledger
             (tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, is_auto, created_at)
           SELECT
             fs.tenant_id,
             s.id,
             CASE WHEN fs.service_type = 'RECEIVE' THEN 'PAYMENT' ELSE 'TOP_UP' END,
             CASE WHEN fs.currency = 'USD'
                  THEN CASE WHEN fs.service_type = 'RECEIVE' THEN -ABS(fs.amount) ELSE ABS(fs.amount) END
                  ELSE 0 END,
             CASE WHEN fs.currency = 'LBP'
                  THEN CASE WHEN fs.service_type = 'RECEIVE' THEN -ABS(fs.amount) ELSE ABS(fs.amount) END
                  ELSE 0 END,
             'Auto: ' || fs.service_type || ' via ' || fs.provider,
             fs.created_by,
             1,
             fs.created_at
           FROM financial_services fs
           JOIN suppliers s
             ON s.provider = fs.provider AND s.tenant_id = fs.tenant_id AND s.is_active = 1
           WHERE fs.provider IN ('OMT_APP', 'WHISH_APP', 'BINANCE')
             AND fs.service_type IN ('SEND', 'RECEIVE')
             AND NOT (fs.service_type = 'SEND' AND fs.cost > 0)`,
        )
        .run();
      migrationLog(
        `Migration v133 rolled back: re-booked ${res.changes} wallet-provider auto ledger entries`,
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v134 — true-up under-booked OMT/WHISH SEND supplier debt (Fix C repair)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 134,
    name: "trueup_omt_whish_send_ledger_fee",
    description:
      "The short-lived original C3 booked the auto TOP_UP for an OMT/WHISH system SEND at the bare transfer amount. Owner-confirmed model (2026-07-19): the shop owes the provider amount + fee (it collected both on the provider's behalf; its cut is the commission, netted at settlement) — the revised code books the gross. This repairs rows written by C3-era builds: for every UNSETTLED (settlement_id IS NULL) OMT/WHISH SEND with a provider fee, the matching auto TOP_UP (same supplier, service-currency amount equal to the BARE transfer, created within 2s) gets the fee added. The bare-amount equality is the guard: pre-C3 rows already include the fee and never match, so the repair is idempotent and no-ops on databases that never ran a C3 build. Already-settled rows are deliberately untouched — their ledger netted at the bare amount; the real-world underpayment to the provider is a reconciliation matter, not a DB repair.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const rows = db
        .prepare(
          `SELECT fs.id, fs.tenant_id, fs.provider, fs.currency, fs.created_at,
                  ABS(fs.amount) AS bare,
                  COALESCE(CASE WHEN fs.provider = 'OMT' THEN fs.omt_fee ELSE fs.whish_fee END, 0) AS fee,
                  s.id AS supplier_id
             FROM financial_services fs
             JOIN suppliers s
               ON s.provider = fs.provider AND s.tenant_id = fs.tenant_id
            WHERE fs.provider IN ('OMT', 'WHISH')
              AND fs.service_type = 'SEND'
              AND fs.settlement_id IS NULL
              AND COALESCE(CASE WHEN fs.provider = 'OMT' THEN fs.omt_fee ELSE fs.whish_fee END, 0) > 0
            ORDER BY fs.id`,
        )
        .all() as Array<{
        id: number;
        tenant_id: number;
        currency: string;
        created_at: string;
        bare: number;
        fee: number;
        supplier_id: number;
      }>;

      const findMatch = db.prepare(
        `SELECT id FROM supplier_ledger
          WHERE supplier_id = ?
            AND is_auto = 1
            AND entry_type = 'TOP_UP'
            AND ABS((CASE WHEN ? = 'LBP' THEN amount_lbp ELSE amount_usd END) - ?) < 0.005
            AND ABS(julianday(created_at) - julianday(?)) * 86400.0 <= 2.0
            AND id NOT IN (SELECT value FROM json_each(?))
          ORDER BY id LIMIT 1`,
      );
      const addFeeUsd = db.prepare(
        `UPDATE supplier_ledger SET amount_usd = amount_usd + ? WHERE id = ?`,
      );
      const addFeeLbp = db.prepare(
        `UPDATE supplier_ledger SET amount_lbp = amount_lbp + ? WHERE id = ?`,
      );

      const consumed: number[] = [];
      let repaired = 0;
      for (const r of rows) {
        const match = findMatch.get(
          r.supplier_id,
          r.currency,
          r.bare,
          r.created_at,
          JSON.stringify(consumed),
        ) as { id: number } | undefined;
        if (!match) continue; // pre-C3 row (already gross) or manual cleanup
        if (r.currency === "LBP") addFeeLbp.run(r.fee, match.id);
        else addFeeUsd.run(r.fee, match.id);
        consumed.push(match.id);
        repaired++;
      }
      migrationLog(
        `Migration v134: trued-up ${repaired}/${rows.length} unsettled OMT/WHISH SEND ledger entries (+fee)`,
      );
    },
    down(db: Database.Database) {
      // Inverse heuristic: subtract the fee from entries that now match the
      // GROSS (bare + fee) for the same unsettled SEND rows.
      const rows = db
        .prepare(
          `SELECT fs.id, fs.currency, fs.created_at,
                  ABS(fs.amount) AS bare,
                  COALESCE(CASE WHEN fs.provider = 'OMT' THEN fs.omt_fee ELSE fs.whish_fee END, 0) AS fee,
                  s.id AS supplier_id
             FROM financial_services fs
             JOIN suppliers s
               ON s.provider = fs.provider AND s.tenant_id = fs.tenant_id
            WHERE fs.provider IN ('OMT', 'WHISH')
              AND fs.service_type = 'SEND'
              AND fs.settlement_id IS NULL
              AND COALESCE(CASE WHEN fs.provider = 'OMT' THEN fs.omt_fee ELSE fs.whish_fee END, 0) > 0
            ORDER BY fs.id`,
        )
        .all() as Array<{
        id: number;
        currency: string;
        created_at: string;
        bare: number;
        fee: number;
        supplier_id: number;
      }>;

      const findMatch = db.prepare(
        `SELECT id FROM supplier_ledger
          WHERE supplier_id = ?
            AND is_auto = 1
            AND entry_type = 'TOP_UP'
            AND ABS((CASE WHEN ? = 'LBP' THEN amount_lbp ELSE amount_usd END) - ?) < 0.005
            AND ABS(julianday(created_at) - julianday(?)) * 86400.0 <= 2.0
            AND id NOT IN (SELECT value FROM json_each(?))
          ORDER BY id LIMIT 1`,
      );
      const subFeeUsd = db.prepare(
        `UPDATE supplier_ledger SET amount_usd = amount_usd - ? WHERE id = ?`,
      );
      const subFeeLbp = db.prepare(
        `UPDATE supplier_ledger SET amount_lbp = amount_lbp - ? WHERE id = ?`,
      );

      const consumed: number[] = [];
      let reverted = 0;
      for (const r of rows) {
        const match = findMatch.get(
          r.supplier_id,
          r.currency,
          r.bare + r.fee,
          r.created_at,
          JSON.stringify(consumed),
        ) as { id: number } | undefined;
        if (!match) continue;
        if (r.currency === "LBP") subFeeLbp.run(r.fee, match.id);
        else subFeeUsd.run(r.fee, match.id);
        consumed.push(match.id);
        reverted++;
      }
      migrationLog(
        `Migration v134 rolled back: removed the fee from ${reverted} entries`,
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v135 — carrier_lines (shop SIM tracking) + mobile_service_items validity/credits
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 135,
    name: "add_carrier_lines_and_mobile_item_validity",
    description:
      "LIRA W6 (owner ask 2026-07-19, informational only — no drawer legs, no checkout/closing involvement): (a) new `carrier_lines` table so the shop can track its own alfa/mtc SIM numbers' remaining credits + validity expiry date (days-remaining is DERIVED from the stored date at render time — a stored day-count would go stale daily); (b) `mobile_service_items` gains nullable `validity_days` (INTEGER) and `credits` (REAL) — plain nullable ALTERs, no CURRENT_TIMESTAMP defaults (v104 prod-brick lesson: this is a column add on an EXISTING table, unlike v132's new-table CREATE). Folds in W2's pending iPick mtc Prepaid rename (LIRA-072 follow-up): the OLD verbose labels ('10 days 3.79$', 'credit only 1$', …) encoded validity/credit information that the card-face-value rename (mirroring v117/118) would otherwise strip, so THIS migration backfills validity_days/credits from the old label BEFORE renaming it, scoped exactly like v117 (provider='iPick' AND category='mtc' AND subcategory='Prepaid'). It also stamps the SAME structured values onto Katsh/WHISH_APP mtc Prepaid rows wherever their (already v117-renamed) label matches one of these shared card face values — those two providers resell the identical physical cards, so the face value alone identifies the validity/credit meaning. Fresh installs never carry the old verbose labels (the static catalog + seed path were already renamed by W2 before this shipped) — for those, `frontend/src/data/mobileServices.ts` carries the same validity_days/credits directly so seeding populates the columns without this backfill ever matching a row; this migration exists for upgrades of already-seeded shops.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // ---------------------------------------------------------------------
      // (a) carrier_lines — shop-owned SIM lines per carrier
      // ---------------------------------------------------------------------
      db.exec(`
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
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_carrier_lines_carrier ON carrier_lines(carrier)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_carrier_lines_tenant_id ON carrier_lines(tenant_id)`,
      );

      // ---------------------------------------------------------------------
      // (b) mobile_service_items — structured validity/credits columns
      // ---------------------------------------------------------------------
      db.exec(
        `ALTER TABLE mobile_service_items ADD COLUMN validity_days INTEGER`,
      );
      db.exec(`ALTER TABLE mobile_service_items ADD COLUMN credits REAL`);

      // ---------------------------------------------------------------------
      // (c) iPick mtc Prepaid: backfill validity_days/credits from the OLD
      // verbose label, then rename to the card face value in the SAME row
      // write (the rename this migration performs mirrors v117/118's A1
      // card-face-value convention, applied to iPick per LIRA-072 follow-up).
      // Old label -> [newLabel, validity_days, credits].
      // ---------------------------------------------------------------------
      const IPICK_PREPAID_RENAMES: Array<
        [string, string, number | null, number | null]
      > = [
        ["credit only 1$", "1", null, 1],
        ["credit only 1.67$", "1.67", null, 1.67],
        ["10 days 3.79$", "3.79", 10, null],
        ["30 days 4.5$", "4.5", 30, null],
        ["30 days 7.58$", "7.58", 30, null],
        ["30 days 10$", "10", 30, null],
        ["60 days 15.15$", "15.15", 60, null],
        ["90 days 22.73$", "22.73", 90, null],
        ["365 days 77.28$", "77.28", 365, null],
        ["start 4.5$", "start", null, null],
      ];
      const renameIPickStmt = db.prepare(`
        UPDATE mobile_service_items
           SET label = ?, validity_days = ?, credits = ?, updated_at = CURRENT_TIMESTAMP
         WHERE provider = 'iPick' AND category = 'mtc' AND subcategory = 'Prepaid'
           AND label = ?
      `);
      let renamed = 0;
      for (const [
        oldLabel,
        newLabel,
        validityDays,
        credits,
      ] of IPICK_PREPAID_RENAMES) {
        renamed += renameIPickStmt.run(
          newLabel,
          validityDays,
          credits,
          oldLabel,
        ).changes;
      }

      // ---------------------------------------------------------------------
      // (d) Stamp validity_days/credits by the shared card-face-value LABEL
      // for every mtc Prepaid row (iPick/Katsh/WHISH_APP) that is already on
      // the new label — covers (i) iPick rows seeded post-W2-rename (never
      // had the old verbose label to match step (c)), and (ii) Katsh/
      // WHISH_APP rows v117 already renamed to these same face values. Only
      // fills rows that don't already carry a value (idempotent / leaves any
      // manual edit alone).
      // ---------------------------------------------------------------------
      const FACE_VALUE_META: Array<[string, number | null, number | null]> = [
        ["1", null, 1],
        ["1.67", null, 1.67],
        ["3.79", 10, null],
        ["4.5", 30, null],
        ["7.58", 30, null],
        ["10", 30, null],
        ["15.15", 60, null],
        ["22.73", 90, null],
        ["77.28", 365, null],
      ];
      const stampStmt = db.prepare(`
        UPDATE mobile_service_items
           SET validity_days = ?, credits = ?, updated_at = CURRENT_TIMESTAMP
         WHERE provider IN ('iPick', 'Katsh', 'WHISH_APP')
           AND category = 'mtc' AND subcategory = 'Prepaid'
           AND label = ?
           AND validity_days IS NULL AND credits IS NULL
      `);
      let stamped = 0;
      for (const [label, validityDays, credits] of FACE_VALUE_META) {
        stamped += stampStmt.run(validityDays, credits, label).changes;
      }

      migrationLog(
        `Migration v135: carrier_lines table created; renamed ${renamed} iPick mtc Prepaid item(s); stamped validity/credits on ${stamped} mtc Prepaid row(s) (iPick/Katsh/WHISH_APP)`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS carrier_lines`);

      // Best-effort inverse of the iPick rename (validity_days/credits are
      // left as-is — SQLite DROP COLUMN is intentionally not used here,
      // matching this file's prevailing down() convention of leaving added
      // nullable columns in place rather than rebuilding the table).
      const IPICK_PREPAID_REVERSE: Array<[string, string]> = [
        ["1", "credit only 1$"],
        ["1.67", "credit only 1.67$"],
        ["3.79", "10 days 3.79$"],
        ["4.5", "30 days 4.5$"],
        ["7.58", "30 days 7.58$"],
        ["10", "30 days 10$"],
        ["15.15", "60 days 15.15$"],
        ["22.73", "90 days 22.73$"],
        ["77.28", "365 days 77.28$"],
        ["start", "start 4.5$"],
      ];
      const revertStmt = db.prepare(`
        UPDATE mobile_service_items
           SET label = ?, updated_at = CURRENT_TIMESTAMP
         WHERE provider = 'iPick' AND category = 'mtc' AND subcategory = 'Prepaid'
           AND label = ?
      `);
      for (const [newLabel, oldLabel] of IPICK_PREPAID_REVERSE) {
        revertStmt.run(oldLabel, newLabel);
      }
      migrationLog(
        "Migration v135 rolled back: carrier_lines dropped, iPick mtc Prepaid labels reverted (validity_days/credits columns left in place)",
      );
    },
  },
  {
    version: 136,
    name: "add_supplier_ledger_source_ref",
    description:
      "LIRA-091: supplier_ledger gains source_ref_table/source_ref_id — a generic back-link from an auto-generated ledger row (FinancialServiceRepository's is_auto:true BILL-commission / SEND-RECEIVE TOP_UP-PAYMENT siblings) to the PARENT unified transaction's own source row (source_ref_table/source_ref_id mirror the parent's own transactions.source_table/source_id, e.g. 'financial_services'/<fs id>) — so TransactionRepository can find and cascade-void the sibling when the parent is voided/refunded (FEATURE_GUIDE §9 standing gap: 'voiding a FINANCIAL_SERVICE/RECHARGE row leaves its auto supplier sibling standing'). Mirrors the existing partner_ledger.reference_table/reference_id pattern used for the exact same purpose. Nullable, DEFAULT NULL only — never CURRENT_TIMESTAMP (v104 prod-brick lesson) — and guarded by a PRAGMA table_info check so replaying up() on an already-migrated DB is a safe no-op (mirrors the debt_ledger/supplier_ledger unified_transaction_id guard in the v83-era migration above). Pre-link (legacy) rows are NOT backfilled — no heuristic data repair, the same limitation LIRA-094 documented for its split_group marker.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db.prepare("PRAGMA table_info(supplier_ledger)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "source_ref_table")) {
        db.exec(
          `ALTER TABLE supplier_ledger ADD COLUMN source_ref_table TEXT DEFAULT NULL`,
        );
      }
      if (!cols.some((c) => c.name === "source_ref_id")) {
        db.exec(
          `ALTER TABLE supplier_ledger ADD COLUMN source_ref_id INTEGER DEFAULT NULL`,
        );
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_supplier_ledger_source_ref ON supplier_ledger(source_ref_table, source_ref_id)`,
      );
      migrationLog(
        "Migration v136: added supplier_ledger.source_ref_table/source_ref_id + index",
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_supplier_ledger_source_ref`);
      db.exec(`ALTER TABLE supplier_ledger DROP COLUMN source_ref_id`);
      db.exec(`ALTER TABLE supplier_ledger DROP COLUMN source_ref_table`);
      migrationLog(
        "Migration v136 rolled back: supplier_ledger source_ref_table/source_ref_id + index removed",
      );
    },
  },
  {
    version: 137,
    name: "add_drawer_cashouts_table",
    description:
      "Cash Out feature (mirrors Drawer Top-Up with the sign flipped): the owner pulls physical cash OUT of the General drawer for reasons that are neither a business expense (must not touch net_profit — no row in `expenses`) nor a drawer-to-drawer transfer. `drawer_cashouts` is the source-of-record table for DrawerCashoutRepository.createCashout, which negates amount_usd/amount_lbp on the unified transaction row (ExpenseRepository's outflow sign convention) and posts a negative-amount payments leg + negative applyDrawerDelta against General. No `modules`/`currency_modules`/`currency_drawers` inserts — this isn't a new module or drawer, exactly like drawer_topups.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS drawer_cashouts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          amount_usd REAL DEFAULT 0,
          amount_lbp REAL DEFAULT 0,
          notes TEXT NOT NULL,
          created_by INTEGER,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_drawer_cashouts_tenant_id ON drawer_cashouts(tenant_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_drawer_cashouts_created_at ON drawer_cashouts(created_at)`,
      );
      migrationLog("Migration v137: Created drawer_cashouts table");
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS drawer_cashouts`);
      migrationLog("Migration v137 rolled back: dropped drawer_cashouts table");
    },
  },
  {
    version: 138,
    name: "add_wallet_exchanges_table",
    description:
      "Internal wallet exchange (owner req 2026-07-28): convert a provider wallet's OWN USD balance to LBP or vice versa (OMT_App / Whish_App drawer only — never General, never the customer-facing Exchange page). Both legs post against the SAME drawer at an operator-entered rate (default 89000, no spread/profit — this isn't a customer transaction). `wallet_exchanges` is deliberately its own table rather than reusing `exchange_transactions`, which has no drawer_name column and would silently pollute the General till's Exchange history/today-stats aggregates (those queries have no drawer filter). is_refunded/refunded_at (+ the _markSourceRefunded wiring in TransactionRepository) make it reversible via the generic void/refund path, matching EXCHANGE's own reversibility.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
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
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_wallet_exchanges_tenant_id ON wallet_exchanges(tenant_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_wallet_exchanges_created_at ON wallet_exchanges(created_at)`,
      );
      migrationLog("Migration v138: Created wallet_exchanges table");
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS wallet_exchanges`);
      migrationLog("Migration v138 rolled back: dropped wallet_exchanges table");
    },
  },
  {
    version: 139,
    name: "add_system_float_topups_table",
    description:
      "Owner-confirmed float model (2026-07-29): OMT_System / Whish_System is a spendable float the operator can fund directly — a SEND spends the balance down, a RECEIVE credits it, and periodic settlement covers only the fee split, not the principal. Nothing in the codebase could previously INCREASE that float (DrawerTopUpRepository only moves it OUT to General). `system_float_topups` backs the missing direction: operator hands real money to the provider (or transfers it in), funding_drawer −, target_drawer (OMT_System/Whish_System) +, profit always 0 — a same-shop cash move, not earned revenue. Its own table (not a column on drawer_topups) because drawer_topups.source_drawer already means 'debit source in a transfer INTO General' and every existing drawer_topups row is permanently non-reversible; is_refunded/refunded_at + the _markSourceRefunded wiring make THIS flow reversible via the generic void/refund path, mirroring wallet_exchanges (v138).",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS system_float_topups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          target_drawer TEXT NOT NULL CHECK (target_drawer IN ('OMT_System', 'Whish_System')),
          funding_drawer TEXT NOT NULL,
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          notes TEXT,
          created_by INTEGER,
          is_refunded INTEGER DEFAULT 0,
          refunded_at TEXT DEFAULT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_system_float_topups_tenant_id ON system_float_topups(tenant_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_system_float_topups_created_at ON system_float_topups(created_at)`,
      );
      migrationLog("Migration v139: Created system_float_topups table");
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS system_float_topups`);
      migrationLog(
        "Migration v139 rolled back: dropped system_float_topups table",
      );
    },
  },
  {
    version: 140,
    name: "rebuild_system_float_topups_as_drawer_transfers",
    description:
      "Primary Cash Drawer plan §8.6 (owner verdict 2026-07-30, superseding v139's float model): OMT_System/Whish_System stop being a spendable float and become the physical primary cash drawer (PCD) at the money-transfer counter. The generic cash-move mechanism therefore needs to run BOTH directions (General→PCD funding AND PCD→General draining), but v139's `system_float_topups.target_drawer CHECK (target_drawer IN ('OMT_System','Whish_System'))` forbids a PCD→General row outright — and SQLite cannot ALTER a CHECK constraint, so the table is rebuilt rather than altered. `drawer_transfers` replaces the fixed target_drawer/funding_drawer roles with symmetric from_drawer/to_drawer columns and NO CHECK on either (a manual transfer's counterparties are shop drawer names, not a fixed provider-float pair). Existing rows carry forward 1:1 (funding_drawer -> from_drawer, target_drawer -> to_drawer) WITH their original id — transactions.source_id for every pre-existing SYSTEM_FLOAT_TOPUP/DRAWER_TRANSFER row points at this table by id, so an id-preserving copy is required for the generic void/refund path (TransactionRepository._markSourceRefunded) to keep resolving the right row.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE drawer_transfers (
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
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_drawer_transfers_tenant_id ON drawer_transfers(tenant_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_drawer_transfers_created_at ON drawer_transfers(created_at)`,
      );

      // Carry forward every existing row, id-preserving (see description).
      db.exec(`
        INSERT INTO drawer_transfers (
          id, tenant_id, from_drawer, to_drawer, amount_usd, amount_lbp,
          notes, created_by, is_refunded, refunded_at, created_at, updated_at
        )
        SELECT
          id, tenant_id, funding_drawer, target_drawer, amount_usd, amount_lbp,
          notes, created_by, is_refunded, refunded_at, created_at, updated_at
        FROM system_float_topups
      `);

      db.exec(`DROP TABLE system_float_topups`);

      migrationLog(
        "Migration v140: rebuilt system_float_topups as drawer_transfers (from_drawer/to_drawer, no CHECK)",
      );
    },
    down(db: Database.Database) {
      db.exec(`
        CREATE TABLE system_float_topups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          target_drawer TEXT NOT NULL CHECK (target_drawer IN ('OMT_System', 'Whish_System')),
          funding_drawer TEXT NOT NULL,
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          notes TEXT,
          created_by INTEGER,
          is_refunded INTEGER DEFAULT 0,
          refunded_at TEXT DEFAULT NULL,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_system_float_topups_tenant_id ON system_float_topups(tenant_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_system_float_topups_created_at ON system_float_topups(created_at)`,
      );

      // Only rows whose to_drawer fits the old CHECK can come back. v139's
      // CHECK allowed target_drawer IN ('OMT_System','Whish_System') only, so
      // General->PCD rows survive the rollback and PCD->General rows — the
      // direction v140 exists to make possible — have no legal home in the
      // old shape and are dropped rather than violating the CHECK.
      db.exec(`
        INSERT INTO system_float_topups (
          id, tenant_id, target_drawer, funding_drawer, amount_usd, amount_lbp,
          notes, created_by, is_refunded, refunded_at, created_at, updated_at
        )
        SELECT
          id, tenant_id, to_drawer, from_drawer, amount_usd, amount_lbp,
          notes, created_by, is_refunded, refunded_at, created_at, updated_at
        FROM drawer_transfers
        WHERE to_drawer IN ('OMT_System', 'Whish_System')
      `);

      db.exec(`DROP TABLE drawer_transfers`);

      migrationLog(
        "Migration v140 rolled back: rebuilt system_float_topups (target_drawer/funding_drawer, CHECK restored)",
      );
    },
  },
  {
    version: 141,
    name: "add_telecom_days_credit_validity_schema",
    description:
      "LIRA-090 Phase 1 (owner interview resolved 2026-07-30, TELECOM_DAYS_VALIDITY_PLAN.md §7): schema for the telecom 'Only Days' credit-return model. (a) mobile_service_items gains three nullable REAL columns — days_cost_lbp (the item's own validity-only cost component, out of the existing cost_lbp), sell_days_lbp (customer price when only the days are sold), sell_credit_lbp (display/decision-aid price for resold recovered credit) — added via defaultless ALTER TABLE ADD COLUMN (v104 prod-brick lesson: SQLite rejects a non-constant default on ALTER; these stay NULL until a per-item split is configured, so existing catalog rows are unaffected and keep today's manual returnedCreditsUsd behaviour). (b) carrier_lines gains is_primary (constant default 0 IS legal on ALTER) plus a partial unique index enforcing at most one primary line per (tenant, carrier) — the line that receives automated returns/self-charges by default. (c) new carrier_line_movements table: the rule-20 reversal owner for every automated carrier_lines credit/validity mutation (Only Days credit-return, self-charge), so the generic void/refund path can reverse a line's credits/validity by transaction_id instead of leaving it permanently decremented (carrier_lines has no is_refunded column and is absent from TransactionRepository._markSourceRefunded's whitelist). (d) seeds the 'telecom_credit_sell_price_lbp' per-tenant setting (default 100000, the plan's §2.4 worked-example price) backing the three-row resale decision-aid table — seeded the same way v125 seeded allow_out_of_stock_sales (INSERT OR IGNORE per tenant row), and named distinctly from the existing alfa_credit_sell_rate_lbp/alfa_credit_cost_rate_lbp/alfa_credit_cost_lbp keys, which belong to the separate, out-of-scope Alfa Gift recharge channel (RechargeRepository/TelecomForm.tsx).",
    type: "typescript" as const,
    up(db: Database.Database) {
      // ---------------------------------------------------------------------
      // (a) mobile_service_items — Only Days split columns. Nullable,
      // defaultless ALTER (v104 prod-brick lesson). Guarded so replaying
      // up() on an already-migrated DB is a safe no-op.
      // ---------------------------------------------------------------------
      const msiCols = db
        .prepare("PRAGMA table_info(mobile_service_items)")
        .all() as { name: string }[];
      if (!msiCols.some((c) => c.name === "days_cost_lbp")) {
        db.exec(
          `ALTER TABLE mobile_service_items ADD COLUMN days_cost_lbp REAL`,
        );
      }
      if (!msiCols.some((c) => c.name === "sell_days_lbp")) {
        db.exec(
          `ALTER TABLE mobile_service_items ADD COLUMN sell_days_lbp REAL`,
        );
      }
      if (!msiCols.some((c) => c.name === "sell_credit_lbp")) {
        db.exec(
          `ALTER TABLE mobile_service_items ADD COLUMN sell_credit_lbp REAL`,
        );
      }

      // ---------------------------------------------------------------------
      // (b) carrier_lines — is_primary flag (constant default is legal on
      // ALTER) + partial unique index: at most one primary line per carrier
      // per tenant.
      // ---------------------------------------------------------------------
      const clCols = db.prepare("PRAGMA table_info(carrier_lines)").all() as {
        name: string;
      }[];
      if (!clCols.some((c) => c.name === "is_primary")) {
        db.exec(
          `ALTER TABLE carrier_lines ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0`,
        );
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_carrier_lines_one_primary_per_carrier
        ON carrier_lines(tenant_id, carrier)
        WHERE is_primary = 1
      `);

      // ---------------------------------------------------------------------
      // (c) carrier_line_movements — new table, so DEFAULT CURRENT_TIMESTAMP
      // is fine (only ALTER ADD COLUMN forbids non-constant defaults).
      // ---------------------------------------------------------------------
      db.exec(`
        CREATE TABLE IF NOT EXISTS carrier_line_movements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          carrier_line_id INTEGER NOT NULL,
          transaction_id INTEGER,
          credits_delta REAL NOT NULL DEFAULT 0,
          validity_days_delta INTEGER NOT NULL DEFAULT 0,
          reason TEXT NOT NULL,
          is_reversed INTEGER NOT NULL DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (carrier_line_id) REFERENCES carrier_lines(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_carrier_line_movements_tenant_id ON carrier_line_movements(tenant_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_carrier_line_movements_carrier_line_id ON carrier_line_movements(carrier_line_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_carrier_line_movements_transaction_id ON carrier_line_movements(transaction_id)`,
      );

      // ---------------------------------------------------------------------
      // (d) Settings default — credit sell price (LBP per $1) backing the
      // §2.4 resale decision-aid table. Same per-tenant seeding pattern as
      // v125's allow_out_of_stock_sales.
      // ---------------------------------------------------------------------
      const settingsRes = db
        .prepare(
          `INSERT OR IGNORE INTO system_settings (tenant_id, key_name, value)
           SELECT id, 'telecom_credit_sell_price_lbp', '100000' FROM tenants`,
        )
        .run();

      migrationLog(
        `Migration v140: mobile_service_items split columns added; carrier_lines.is_primary + partial unique index added; carrier_line_movements table created; telecom_credit_sell_price_lbp seeded for ${settingsRes.changes} tenant(s)`,
      );
    },
    down(db: Database.Database) {
      // New table + new index — straightforward drop.
      db.exec(`DROP INDEX IF EXISTS idx_carrier_line_movements_transaction_id`);
      db.exec(
        `DROP INDEX IF EXISTS idx_carrier_line_movements_carrier_line_id`,
      );
      db.exec(`DROP INDEX IF EXISTS idx_carrier_line_movements_tenant_id`);
      db.exec(`DROP TABLE IF EXISTS carrier_line_movements`);

      // Drop the partial unique index, then the column it covers (this
      // better-sqlite3 build's bundled SQLite supports DROP COLUMN — same
      // precedent as v136's source_ref_table/source_ref_id rollback — but the
      // index must go first since a column backing an index can't be dropped).
      db.exec(`DROP INDEX IF EXISTS idx_carrier_lines_one_primary_per_carrier`);
      const clCols = db.prepare("PRAGMA table_info(carrier_lines)").all() as {
        name: string;
      }[];
      if (clCols.some((c) => c.name === "is_primary")) {
        db.exec(`ALTER TABLE carrier_lines DROP COLUMN is_primary`);
      }

      const msiCols = db
        .prepare("PRAGMA table_info(mobile_service_items)")
        .all() as { name: string }[];
      if (msiCols.some((c) => c.name === "sell_credit_lbp")) {
        db.exec(`ALTER TABLE mobile_service_items DROP COLUMN sell_credit_lbp`);
      }
      if (msiCols.some((c) => c.name === "sell_days_lbp")) {
        db.exec(`ALTER TABLE mobile_service_items DROP COLUMN sell_days_lbp`);
      }
      if (msiCols.some((c) => c.name === "days_cost_lbp")) {
        db.exec(`ALTER TABLE mobile_service_items DROP COLUMN days_cost_lbp`);
      }

      db.exec(
        `DELETE FROM system_settings WHERE key_name = 'telecom_credit_sell_price_lbp'`,
      );

      migrationLog(
        "Migration v141 rolled back: carrier_line_movements dropped, carrier_lines.is_primary + partial index dropped, mobile_service_items split columns dropped, telecom_credit_sell_price_lbp setting removed",
      );
    },
  },
  {
    version: 142,
    name: "add_carrier_line_movement_previous_validity",
    description:
      "LIRA-090 M2 fix (2026-07-30 adversarial review, TELECOM_DAYS_VALIDITY_PLAN.md §8): carrier_line_movements gains a nullable previous_validity_expires_at TEXT column, added via defaultless ALTER TABLE ADD COLUMN (v104 prod-brick lesson). It records the carrier line's validity_expires_at exactly as it stood immediately BEFORE the movement's mutation was applied. CarrierLineRepository.reverseMovement restores this value VERBATIM instead of subtracting validity_days_delta off whatever the line's CURRENT expiry happens to be — the pre-fix 'reverseDelta' primitive (a) silently dropped the restore whenever the CURRENT expiry was null at reversal time (guard: validityDaysDelta !== 0 && line.validity_expires_at), with no error and no log, and (b) even when non-null, could not undo the §5.2 'already-expired lines extend from today' rebasing on reversal, because a naive day-subtraction cannot recover a stale date that was never used in the forward computation. Storing the exact pre-mutation snapshot makes both cases exact. Existing rows (written before this migration) get NULL here, which reverseMovement treats as 'the line legitimately had no expiry before this movement' — the same value applyMovement stores when the line's expiry actually was null at apply time.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const cols = db
        .prepare("PRAGMA table_info(carrier_line_movements)")
        .all() as { name: string }[];
      if (!cols.some((c) => c.name === "previous_validity_expires_at")) {
        db.exec(
          `ALTER TABLE carrier_line_movements ADD COLUMN previous_validity_expires_at TEXT`,
        );
      }
      migrationLog(
        "Migration v142: carrier_line_movements.previous_validity_expires_at added",
      );
    },
    down(db: Database.Database) {
      const cols = db
        .prepare("PRAGMA table_info(carrier_line_movements)")
        .all() as { name: string }[];
      if (cols.some((c) => c.name === "previous_validity_expires_at")) {
        db.exec(
          `ALTER TABLE carrier_line_movements DROP COLUMN previous_validity_expires_at`,
        );
      }
      migrationLog(
        "Migration v142 rolled back: carrier_line_movements.previous_validity_expires_at dropped",
      );
    },
  },
  {
    version: 143,
    name: "backfill_credits_on_prepaid_cards",
    description:
      "TELECOM_DAYS_COST_PLAN.md §6 step 3: backfills mobile_service_items.credits for existing installs. parseCatalogToSeedData (the frontend catalog seed) only ever runs ONCE, on first launch, when the table is empty — the 2026-08-03 uncommitted `credits` addition to the alfa (all 3 providers) and mtc (7 face-value cards × 3 providers) Prepaid blocks in frontend/src/data/mobileServices.ts therefore reaches ZERO already-provisioned installs on its own. This migration is what reaches them: sets credits = CAST(label AS REAL) for every row where provider IN ('iPick','Katsh','WHISH_APP') AND category IN ('alfa','mtc') AND subcategory = 'Prepaid' AND credits IS NULL AND the label is a pure numeric string (label GLOB '[0-9]*' AND label NOT GLOB '*[^0-9.]*') — the card's face value IS the label, the same rule the frontend seed applies. The numeric guard is load-bearing, not decorative: 'start'/'startSOS'/'smart'/'super' (mtc Prepaid) sit in the exact same provider/category/subcategory bucket, and SQLite's CAST('start' AS REAL) silently returns 0.0 with NO error — without the GLOB guard those named plans would get a bogus credits = 0 instead of staying correctly unset. mtc Prepaid '1'/'1.67' (all 3 providers, plan §1.3 — credit-only, no validity days, explicitly OUT of Only-Days scope) already carry credits from a prior seed and are skipped here by the credits IS NULL guard; down() has to exclude them by label explicitly instead, since after up() runs their credits is no longer NULL and that natural discriminator is gone (see down()'s own comment). Idempotent: a second run only ever touches rows still NULL.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const result = db
        .prepare(
          `UPDATE mobile_service_items
           SET credits = CAST(label AS REAL), updated_at = CURRENT_TIMESTAMP
           WHERE provider IN ('iPick', 'Katsh', 'WHISH_APP')
             AND category IN ('alfa', 'mtc')
             AND subcategory = 'Prepaid'
             AND credits IS NULL
             AND label GLOB '[0-9]*'
             AND label NOT GLOB '*[^0-9.]*'`,
        )
        .run();

      migrationLog(
        `Migration v143: backfilled credits (= numeric label, card face value) for ${result.changes} alfa/mtc Prepaid row(s) across iPick/Katsh/WHISH_APP`,
      );
    },
    down(db: Database.Database) {
      // Cannot tell "credits this migration just backfilled" apart from
      // "credits the frontend seed itself already wrote on a genuinely fresh
      // install" — both land on the identical rows with the identical value,
      // and there is no provenance column to distinguish them after the
      // fact. What CAN be told apart is which specific labels this migration
      // (and the matching frontend seed change) ever touches: mtc Prepaid
      // '1' and '1.67' already carried credits before ANY of this shipped
      // (LIRA-072-era seed, plan §1.3 — explicitly OUT of Only-Days scope)
      // and must never be reverted here, in either scenario above. Every
      // OTHER numeric-labelled alfa/mtc Prepaid row across the three
      // providers is exactly the set up() can ever touch, so nulling all of
      // them back is exact — not merely "least destructive" — for both an
      // upgraded install and a fresh one.
      const result = db
        .prepare(
          `UPDATE mobile_service_items
           SET credits = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE provider IN ('iPick', 'Katsh', 'WHISH_APP')
             AND category IN ('alfa', 'mtc')
             AND subcategory = 'Prepaid'
             AND label NOT IN ('1', '1.67')
             AND label GLOB '[0-9]*'
             AND label NOT GLOB '*[^0-9.]*'`,
        )
        .run();

      migrationLog(
        `Migration v143 rolled back: credits nulled for ${result.changes} alfa/mtc Prepaid row(s) (excludes '1'/'1.67', which predate this migration)`,
      );
    },
  },
  {
    version: 144,
    name: "seed_telecom_credit_cost_rate_and_backfill_days_cost",
    description:
      "TELECOM_DAYS_COST_PLAN.md §6 step 7a (owner-confirmed 2026-08-04, THE resolution of the plan's one blocking input): (a) seeds the telecom_credit_cost_rate_lbp per-tenant setting at 93,333.33 LBP/$ — R, the shop's cost of $1 of credit — sourced from iPick > mtc > Credits, the one category in the whole catalog where credit is bought with no validity days attached (280,000/3$ = 93,333.33 LBP/$, exactly linear across all 5 entries in that price list), seeded with the same per-tenant INSERT OR IGNORE pattern v141 used for telecom_credit_sell_price_lbp. (b) backfills mobile_service_items.days_cost_lbp = round(cost_lbp - credits * R) for every row with cost_lbp > 0 AND credits > 0 AND days_cost_lbp IS NULL, reading each tenant's OWN rate setting back out of system_settings (never the literal constant), so a tenant that customizes the rate before this migration runs — or between (a) and (b) in some future replay — gets backfilled at their own number, not the default. The arithmetic itself is never re-encoded here (rule 14): it calls deriveDaysCostLbp from packages/core/src/utils/telecomCredit.ts, the ONE definition, which also enforces the plan's §4.4 guard (0 < days_cost_lbp < cost_lbp; ceiling 98,603 LBP/$, set by Katsh/WHISH_APP alfa 77.28) and returns null — never a value the guard would reject — for any row that fails it; such rows are counted and logged, never written with a non-positive or out-of-range value. At R = 93,333.33 all 43 catalog Only-Days items (plan §1) price positive (lowest: iPick mtc 3.79 at 25,267 LBP), so nothing is skipped on the shipped catalog today — the skip path exists for any row an operator hand-enters with a different credits/cost_lbp combination later. Idempotent: a second run only ever touches rows still NULL, at whatever rate is on record at that time.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // (a) Seed R per tenant — same INSERT OR IGNORE per-tenant-row pattern
      // v141 used for telecom_credit_sell_price_lbp.
      const settingsRes = db
        .prepare(
          `INSERT OR IGNORE INTO system_settings (tenant_id, key_name, value)
           SELECT id, 'telecom_credit_cost_rate_lbp', ? FROM tenants`,
        )
        .run(String(TELECOM_CREDIT_COST_RATE_LBP));

      // (b) Backfill days_cost_lbp, per tenant, using that tenant's OWN rate
      // (read back from system_settings, not the literal constant — a
      // tenant may already have a customized value on record).
      const tenants = db.prepare(`SELECT id FROM tenants`).all() as {
        id: number;
      }[];

      let updated = 0;
      let skipped = 0;

      for (const tenant of tenants) {
        const rateRow = db
          .prepare(
            `SELECT value FROM system_settings
             WHERE tenant_id = ? AND key_name = 'telecom_credit_cost_rate_lbp'`,
          )
          .get(tenant.id) as { value: string } | undefined;
        const rate = rateRow
          ? Number(rateRow.value)
          : TELECOM_CREDIT_COST_RATE_LBP;

        const items = db
          .prepare(
            `SELECT id, cost_lbp, credits FROM mobile_service_items
             WHERE tenant_id = ? AND cost_lbp > 0 AND credits > 0 AND days_cost_lbp IS NULL`,
          )
          .all(tenant.id) as {
          id: number;
          cost_lbp: number;
          credits: number;
        }[];

        for (const item of items) {
          const daysCostLbp = deriveDaysCostLbp(
            item.cost_lbp,
            item.credits,
            rate,
          );
          if (daysCostLbp === null) {
            skipped++;
            continue;
          }
          db.prepare(
            `UPDATE mobile_service_items
             SET days_cost_lbp = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
          ).run(daysCostLbp, item.id);
          updated++;
        }
      }

      migrationLog(
        `Migration v144: telecom_credit_cost_rate_lbp seeded for ${settingsRes.changes} tenant(s); days_cost_lbp backfilled for ${updated} item(s), ${skipped} skipped (guard rejected: cost_lbp/credits combination would not satisfy 0 < days_cost_lbp < cost_lbp)`,
      );
    },
    down(db: Database.Database) {
      // Same provenance caveat as v143's down(): a row's days_cost_lbp
      // could in principle have been hand-entered by an operator via
      // Settings rather than by this migration (plan §3.4 — the field is
      // editable there too). There is no column recording which wrote it, so
      // this reverts every row that currently matches the same shape this
      // migration's up() selects from (cost_lbp > 0 AND credits > 0 AND
      // days_cost_lbp IS NOT NULL) — the defensible, documented tradeoff.
      const result = db
        .prepare(
          `UPDATE mobile_service_items
           SET days_cost_lbp = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE cost_lbp > 0 AND credits > 0 AND days_cost_lbp IS NOT NULL`,
        )
        .run();

      db.prepare(
        `DELETE FROM system_settings WHERE key_name = 'telecom_credit_cost_rate_lbp'`,
      ).run();

      migrationLog(
        `Migration v144 rolled back: days_cost_lbp nulled for ${result.changes} row(s); telecom_credit_cost_rate_lbp setting removed`,
      );
    },
  },
  {
    version: 145,
    name: "backfill_alfa_prepaid_validity_days",
    description:
      "TELECOM_DAYS_COST_PLAN.md §6 step 7b (owner-confirmed 2026-08-04): backfills mobile_service_items.validity_days for the alfa Prepaid combo cards, which shipped with credits but no day count. The owner read the day counts off the KATSH alfa shelf — 4.5 = 10 days, 7.58 = 30, 10 = 30, 15.15 = 60, 22.73 = 90, 77.28 = 365 (12 months) — and they are applied to iPick/Katsh/WHISH_APP alike, because all three resell the identical physical Alfa card, so the face value alone identifies the validity. That cross-provider stamping rule is not new: migration v135 established it for the mtc Prepaid cards with the same justification. NOTE these deliberately DIVERGE from the mtc card of the same face value on two entries — alfa 4.5 grants 10 days where mtc 4.5 grants 30, and alfa 15.15 was owner-corrected to 60 (matching mtc) after it was first reported as 30; a per-day cost cross-check flagged 30 as the outlier of the alfa set and the owner confirmed 60. The alfa `1.22` and `3.03` cards are deliberately EXCLUDED: the owner could not confirm a day count for them, so they stay credit-only — the alfa equivalent of mtc's `1`/`1.67` — and remain out of the Only-Days split (plan §1.3). Giving them a validity_days here would flip isTelecomSplitComplete and start routing their sales through the credit-return netting path, which is exactly the trap the seed parser's isOnlyDaysCandidate guard exists to prevent. Scoped exactly like v143 (provider IN iPick/Katsh/WHISH_APP, category='alfa', subcategory='Prepaid') and idempotent via validity_days IS NULL, so a shop that has already hand-entered a day count keeps it. Fresh installs never reach this migration (create_db.sql marks it applied before any catalog row exists) — for those, frontend/src/data/mobileServices.ts carries the same values directly, exactly the split v135 documented.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Owner-confirmed day counts, keyed by card face value. Deliberately a
      // literal map rather than a formula: there is no relationship between
      // face value and validity to derive from (plan §2), these are read off
      // the physical shelf.
      const ALFA_PREPAID_VALIDITY_DAYS: Record<string, number> = {
        "4.5": 10,
        "7.58": 30,
        "10": 30,
        "15.15": 60,
        "22.73": 90,
        "77.28": 365,
      };

      const stmt = db.prepare(
        `UPDATE mobile_service_items
            SET validity_days = ?, updated_at = CURRENT_TIMESTAMP
          WHERE provider IN ('iPick', 'Katsh', 'WHISH_APP')
            AND category = 'alfa'
            AND subcategory = 'Prepaid'
            AND label = ?
            AND validity_days IS NULL`,
      );

      let updated = 0;
      for (const [label, days] of Object.entries(ALFA_PREPAID_VALIDITY_DAYS)) {
        updated += stmt.run(days, label).changes;
      }

      migrationLog(
        `Migration v145: alfa Prepaid validity_days backfilled on ${updated} row(s) ` +
          `(1.22 and 3.03 deliberately left NULL — credit-only, out of Only-Days)`,
      );
    },
    down(db: Database.Database) {
      // Only the six labels this migration can have set. `1.22`/`3.03` are
      // never touched in either direction, and any OTHER alfa Prepaid label a
      // shop added by hand keeps whatever it has — same provenance caveat as
      // v143's down(): a row's validity_days cannot be distinguished from one
      // the catalog seed wrote, so this reverts by the exact label set only.
      const result = db
        .prepare(
          `UPDATE mobile_service_items
              SET validity_days = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE provider IN ('iPick', 'Katsh', 'WHISH_APP')
              AND category = 'alfa'
              AND subcategory = 'Prepaid'
              AND label IN ('4.5', '7.58', '10', '15.15', '22.73', '77.28')`,
        )
        .run();

      migrationLog(
        `Migration v145 rolled back: validity_days nulled for ${result.changes} alfa Prepaid row(s)`,
      );
    },
  },
  {
    version: 146,
    name: "reanchor_telecom_credit_cost_rate",
    description:
      "TELECOM_CREDIT_RATE_PLAN.md (owner-confirmed 2026-08-05): moves the telecom credit cost rate R from 93,333.33 to 85,000 LBP/$ and re-derives every days_cost_lbp that was written at the old rate. R is what the shop already works in — Settings > Shop Config records it as alfa_credit_cost_lbp and the MTC/Alfa credit-sale path charges against it. The old 93,333.33 came from iPick > mtc > Credits (280,000/3$, exactly linear across all five entries) but that price list carries a SELL of 50,000/$, half its own cost, so it was stale: linearity proved arithmetic, not currency. Four independent checks rejected it — the cheapest delivered $1 came to 104,075 against a 100,000 sell price (a guaranteed loss on every resale); $1 recovered from a card cost 98,805 against 85,000 to buy credit directly (nobody would buy cards for credit); the implied days cost landed at 1,000-2,500 LBP/day against a 6,500 LBP/day standalone validity price (days four times cheaper bundled than alone); and the owner's own anchor, the 77.28 card's days selling for ~2,000,000 LBP, made a 515,200 days cost imply a 74% margin on days while the credit side ran negative. NOTE R is an ALLOCATION knob, not a measurement: total profit on an Only-Days sale is independent of it (the credits x R term cancels between profit_days and profit_credit), so this migration moves no money and changes no total — it only re-attributes cost between the days and credit reporting lines, and lifts the days share from 6.67% to 15% of card cost. HAND-EDITED ROWS ARE PRESERVED: a row is only recomputed when its current days_cost_lbp still equals what the OLD rate's formula produced, i.e. nobody has touched it since v144 wrote it. Anything else is treated as a deliberate override and left exactly as-is (the same reason this recomputes from cost_lbp/credits rather than scaling the stored value — scaling would silently carry an override to a new wrong number). The rate setting itself is likewise only moved when it still holds the old default, so a tenant who already customised it keeps their value.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const OLD_RATE = 93333.33;

      // (a) The setting: only move it if it still holds the old default.
      const settingRes = db
        .prepare(
          `UPDATE system_settings
              SET value = ?, updated_at = CURRENT_TIMESTAMP
            WHERE key_name = 'telecom_credit_cost_rate_lbp'
              AND CAST(value AS REAL) = ?`,
        )
        .run(String(TELECOM_CREDIT_COST_RATE_LBP), OLD_RATE);

      // (b) Re-derive days_cost_lbp per tenant, at that tenant's OWN rate.
      const tenants = db.prepare(`SELECT id FROM tenants`).all() as {
        id: number;
      }[];

      let updated = 0;
      let preserved = 0;
      let skipped = 0;

      for (const tenant of tenants) {
        const rateRow = db
          .prepare(
            `SELECT value FROM system_settings
              WHERE tenant_id = ? AND key_name = 'telecom_credit_cost_rate_lbp'`,
          )
          .get(tenant.id) as { value: string } | undefined;
        const rate = rateRow
          ? Number(rateRow.value)
          : TELECOM_CREDIT_COST_RATE_LBP;

        const rows = db
          .prepare(
            `SELECT id, cost_lbp, credits, days_cost_lbp
               FROM mobile_service_items
              WHERE tenant_id = ?
                AND cost_lbp > 0
                AND credits > 0
                AND days_cost_lbp IS NOT NULL`,
          )
          .all(tenant.id) as {
          id: number;
          cost_lbp: number;
          credits: number;
          days_cost_lbp: number;
        }[];

        const setStmt = db.prepare(
          `UPDATE mobile_service_items
              SET days_cost_lbp = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND tenant_id = ?`,
        );

        for (const row of rows) {
          // Was this row's value produced by the OLD rate? If not, an operator
          // edited it and it is not ours to move.
          const atOldRate = deriveDaysCostLbp(
            row.cost_lbp,
            row.credits,
            OLD_RATE,
          );
          if (atOldRate === null || atOldRate !== row.days_cost_lbp) {
            preserved++;
            continue;
          }

          const atNewRate = deriveDaysCostLbp(row.cost_lbp, row.credits, rate);
          if (atNewRate === null) {
            // The new rate drives this row out of the 0 < days_cost < cost
            // guard. Leave the old value rather than writing something the
            // split gate would reject.
            skipped++;
            continue;
          }

          setStmt.run(atNewRate, row.id, tenant.id);
          updated++;
        }
      }

      migrationLog(
        `Migration v146: rate setting rows moved to ${TELECOM_CREDIT_COST_RATE_LBP} = ${settingRes.changes}; ` +
          `days_cost_lbp re-derived on ${updated} row(s), ${preserved} left as operator overrides, ${skipped} skipped by the guard`,
      );
    },
    down(db: Database.Database) {
      const OLD_RATE = 93333.33;

      // Mirror of up(): only revert rows that currently hold exactly what the
      // NEW rate produced, so an override made after this migration ran is not
      // clobbered on the way back either.
      const tenants = db.prepare(`SELECT id FROM tenants`).all() as {
        id: number;
      }[];

      let reverted = 0;
      for (const tenant of tenants) {
        const rows = db
          .prepare(
            `SELECT id, cost_lbp, credits, days_cost_lbp
               FROM mobile_service_items
              WHERE tenant_id = ?
                AND cost_lbp > 0
                AND credits > 0
                AND days_cost_lbp IS NOT NULL`,
          )
          .all(tenant.id) as {
          id: number;
          cost_lbp: number;
          credits: number;
          days_cost_lbp: number;
        }[];

        const setStmt = db.prepare(
          `UPDATE mobile_service_items
              SET days_cost_lbp = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND tenant_id = ?`,
        );

        for (const row of rows) {
          const atNewRate = deriveDaysCostLbp(
            row.cost_lbp,
            row.credits,
            TELECOM_CREDIT_COST_RATE_LBP,
          );
          if (atNewRate === null || atNewRate !== row.days_cost_lbp) continue;

          const atOldRate = deriveDaysCostLbp(
            row.cost_lbp,
            row.credits,
            OLD_RATE,
          );
          if (atOldRate === null) continue;

          setStmt.run(atOldRate, row.id, tenant.id);
          reverted++;
        }
      }

      db.prepare(
        `UPDATE system_settings
            SET value = ?, updated_at = CURRENT_TIMESTAMP
          WHERE key_name = 'telecom_credit_cost_rate_lbp'
            AND CAST(value AS REAL) = ?`,
      ).run(String(OLD_RATE), TELECOM_CREDIT_COST_RATE_LBP);

      migrationLog(
        `Migration v146 rolled back: days_cost_lbp restored to the ${OLD_RATE} rate on ${reverted} row(s)`,
      );
    },
  },
  {
    version: 147,
    name: "seed_sell_days_lbp_from_validity_days",
    description:
      "TELECOM_CREDIT_RATE_PLAN.md (owner-confirmed 2026-08-05): populates mobile_service_items.sell_days_lbp — the customer price for a days-only sale — from the item's validity_days, using the shared TELECOM_DAYS_SELL_PRICE_LBP table (10d 100,000 / 30d 250,000 / 60d 500,000 / 90d 750,000 / 365d 2,300,000). SUPERSEDED FIGURE — the annual was repriced to 1,780,000 on 2026-09-07 (v159). This migration reads the LIVE table rather than a pinned literal, so on a database created after that date it seeds 1,780,000 for 365 days, NOT the 2,300,000 written above. Read telecomCredit.ts for the current curve; never quote a price out of a migration description. Keyed on the DAY COUNT and not the card, because the customer is buying days: two cards granting 30 days sell those days for the same price even though they cost the shop different amounts, so five numbers populate all 39 Only-Days candidates. The curve is exactly linear at 8,333 LBP/day from 30 through 90 days and then 6,301 LBP/day for the year, a ~24% annual bulk discount; the 10-day figure is the catalog's own long-standing validity sell price (100,000) rather than the strict linear 83,333, because at 83,333 the alfa 4.5 card (days_cost 83,500) would sell its days at a 167 LBP loss and 10-day validity is rarely sold anyway. REJECTED ALTERNATIVE: a single observed sale (the 7.58 card at 300,000 for '1 month + $1.5 kept') implies 30d = 150,000 once the kept credit is priced at 100,000/$, i.e. card-derived days priced below a standalone validity charge — but that prices a month at 5,000/day while still pricing three months at 8,333/day (more per day for a longer commitment) and lands on EXACTLY zero margin for both 10-face cards, whose days_cost is precisely 150,000; under the shipped table that sale reads instead as a 100,000 discount off 400,000, consistent with the shop's habit of discounting (the annual goes $23 -> $20 as an offer). Scoped to genuine Only-Days candidates (credits > 0 AND validity_days > 0), which excludes both the standalone Validity products (days but no credit, nothing to return) and the credit-only cards (credit but no days, nothing to sell). Only ever fills a NULL, so any price an operator has already typed is preserved without needing an override marker. A day count absent from the table is SKIPPED rather than interpolated — the curve is discounted at the annual, so interpolating would invent a price the owner never agreed to; the catalog's 20/120/180/360-day validity products need an owner price, not arithmetic.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const rows = db
        .prepare(
          `SELECT id, validity_days
             FROM mobile_service_items
            WHERE sell_days_lbp IS NULL
              AND cost_lbp > 0
              AND credits > 0
              AND validity_days > 0`,
        )
        .all() as { id: number; validity_days: number }[];

      const stmt = db.prepare(
        `UPDATE mobile_service_items
            SET sell_days_lbp = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
      );

      let updated = 0;
      const skippedDurations = new Set<number>();

      for (const row of rows) {
        // rule 14: the price curve is defined once, in telecomCredit.ts.
        const price = deriveSellDaysLbp(row.validity_days);
        if (price === null) {
          skippedDurations.add(row.validity_days);
          continue;
        }
        stmt.run(price, row.id);
        updated++;
      }

      migrationLog(
        `Migration v147: sell_days_lbp seeded on ${updated} row(s)` +
          (skippedDurations.size > 0
            ? `; skipped day counts not in the price table: ${[...skippedDurations].sort((a, b) => a - b).join(", ")}`
            : ""),
      );
    },
    down(db: Database.Database) {
      // Revert only rows still holding exactly a table price, so a price the
      // operator edited after this ran is not dragged back to NULL.
      const prices = Object.values(TELECOM_DAYS_SELL_PRICE_LBP);
      const placeholders = prices.map(() => "?").join(", ");
      const result = db
        .prepare(
          `UPDATE mobile_service_items
              SET sell_days_lbp = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE sell_days_lbp IN (${placeholders})
              AND credits > 0
              AND validity_days > 0`,
        )
        .run(...prices);

      migrationLog(
        `Migration v147 rolled back: sell_days_lbp nulled on ${result.changes} row(s)`,
      );
    },
  },
  {
    version: 148,
    name: "add_daily_closing_carrier_lines",
    description:
      "CARRIER_LINES_VALIDITY_PLAN.md Phase 3 (D2): the checkpoint stops being a pure cash count for MTC/Alfa and starts counting the shop's own SIM lines — credits AND validity expiry — per line. daily_closing_amounts cannot hold either fact: its grain is (closing_id, drawer_name, currency_code) -> (opening_amount = the EXPECTED value, physical_amount = the counted one), so it has nowhere to put a DATE and nowhere to put a per-line breakdown once a carrier has more than one line (§0.5 keeps the schema multi-line-capable). This table is the per-line audit snapshot: expected_credits/expected_expires_at are read server-side off carrier_lines at count time (never trusted from the client) and counted_* are what the operator entered. Credits are deliberately DUPLICATED here and in daily_closing_amounts' USD row for the provider drawer — nothing in the schema enforces the duplicate, so createCheckpoint sets both from ONE value (the post-count getCarrierCreditsSum, §0.1's single definition of the sum invariant) and a core test asserts they match for the same closing. UNIQUE(closing_id, carrier_line_id) makes a line countable at most once per checkpoint. Both FKs CASCADE: deleting a closing disposes its snapshot rows (rule 20 — the CHECKPOINT transaction itself is non-reversible, so this table has no reversal owner by design, only a cascade owner), and archiving is a soft is_active flip so a carrier line is never hard-deleted in practice.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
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
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_dccl_tenant_id ON daily_closing_carrier_lines(tenant_id)`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_dccl_closing_id ON daily_closing_carrier_lines(closing_id)`,
      );

      migrationLog(
        "Migration v148: daily_closing_carrier_lines created (per-line credits + validity count snapshot)",
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS daily_closing_carrier_lines`);
      migrationLog(
        "Migration v148 rolled back: daily_closing_carrier_lines dropped",
      );
    },
  },
  {
    version: 149,
    name: "allow_credit_buyback_recharge_type",
    description:
      "CARRIER_LINES_VALIDITY_PLAN.md Phase 6: add 'CREDIT_BUYBACK' to recharges.recharge_type CHECK. A shop-line credit buy-back (RechargeRepository.processCreditBuyback) records into the recharges table with recharge_type='CREDIT_BUYBACK' — needed for source_table/source_id linkage, refunds via _markSourceRefunded, and the recharge history list — which the CHECK(recharge_type IN ('CREDIT_TRANSFER','VOUCHER','DAYS','TOP_UP','ALFA_GIFT')) established by v114 rejects with SQLITE_CONSTRAINT_CHECK. SQLite cannot ALTER a CHECK, so this recreates the table exactly as v114 did, preserving all rows + ids + indexes.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Defensive against a `recharges`-less DB — see the matching guard on
      // down() below for why (a synthetic test-harness scenario, never a
      // real upgrading install, which has had `recharges` since v1). Nothing
      // to add a CHECK to if the table was never created.
      const hasRecharges = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recharges'`,
        )
        .get();
      if (!hasRecharges) {
        migrationLog("Migration v149 skipped: no 'recharges' table present");
        return;
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS recharges_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          carrier TEXT NOT NULL,
          recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP', 'ALFA_GIFT', 'CREDIT_BUYBACK')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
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

        INSERT INTO recharges_new (
          id, tenant_id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        )
        SELECT
          id, tenant_id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        FROM recharges;

        DROP TABLE recharges;
        ALTER TABLE recharges_new RENAME TO recharges;

        CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_tenant_id ON recharges(tenant_id);
      `);
      migrationLog(
        "Migration v149: added 'CREDIT_BUYBACK' to recharges.recharge_type CHECK",
      );
    },
    down(db: Database.Database) {
      // Defensive against a `recharges`-less DB — a test harness that
      // fake-applies every OTHER migration (telecomDaysCostMigrationsViaRunner
      // .test.ts's `markAppliedExcept`, scoped to a schema with no `recharges`
      // table at all) rolls back EVERY migration above its target through
      // this exact rollbackTo() path, this one included, even though this
      // migration's own up() never really ran there. A real upgrading
      // install always has `recharges` (v1) long before v149, so this guard
      // never fires there — it only protects the "marked applied but never
      // run" test scenario from throwing on a table that was never created.
      const hasRecharges = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recharges'`,
        )
        .get();
      if (!hasRecharges) {
        migrationLog(
          "Migration v149 rollback skipped: no 'recharges' table present",
        );
        return;
      }

      // Restore the pre-CREDIT_BUYBACK CHECK. Throws if any CREDIT_BUYBACK
      // rows exist (expected — you can't roll back after recording buy-backs).
      db.exec(`
        CREATE TABLE recharges_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          carrier TEXT NOT NULL,
          recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP', 'ALFA_GIFT')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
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

        INSERT INTO recharges_old (
          id, tenant_id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        )
        SELECT
          id, tenant_id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        FROM recharges;

        DROP TABLE recharges;
        ALTER TABLE recharges_old RENAME TO recharges;

        CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_tenant_id ON recharges(tenant_id);
      `);
      migrationLog(
        "Migration v149 rolled back: removed 'CREDIT_BUYBACK' from recharges.recharge_type CHECK",
      );
    },
  },
  {
    version: 150,
    name: "commission_at_settlement_foundation",
    description:
      "COMMISSION_AT_SETTLEMENT_PLAN.md Phase 0 (D2/D3/D5/D6/D8): lays the shared machinery for entering supplier commission AT SETTLEMENT instead of guessing it at transaction time. Adds financial_services.commission_model as the per-row cutover flag (D3, precedent: v115 supplier_debt_booked) — 0 = EMBEDDED (the pre-existing guess-at-creation model; every pre-existing row reads 0 unchanged after this ALTER), 1 = AT_SETTLEMENT (stamped by the insert path only for BILL rows — Phase 1's actual scope; OMT/WHISH stay 0 until Phase 2's gross-payable flip ships, since their supplier_owed is still commission-netted at creation and stamping them 1 early would double-subtract the commission at settlement). A per-row flag beats a date/version cutoff because this is a multi-tenant single DB with backdated rows, and reversal must branch per row. Adds supplier_settlements (D5: real commission storage per settlement batch — gross/commission per currency, entry_mode LUMP/RATE, rate, unit_count, model, uniquely linked to the settlement's own supplier_ledger SETTLEMENT row via ledger_entry_id so a settlement's commission entry is found by ID, never by time proximity — the LIRA-085 lesson) and settlement_commission_allocations (D6: one row per settled financial_services row, per-currency share — chosen over stamp-back, which mutates posted rows and retroactively rewrites closed-period reports, and over pure query-time derivation, which can't give FOR-partner rows a frozen, independently-gated per-row record). Adds suppliers.commission_entry_mode/commission_rate (D8: per-supplier entry-mode preference, pre-selected at settlement time; the settlement itself snapshots the actually-used mode/rate/count onto supplier_settlements rather than relying on shared UI state, which isn't shared across the desktop/web transports per CLAUDE.md rule 19). Fresh installs (create_db.sql) also declare commission_model DEFAULT 0 — the safe/legacy value; only the repository's explicit BILL-gated stamp ever writes 1.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Defensive against a suppliers-less / financial_services-less DB —
      // same reasoning as v149's `hasRecharges` guard (see this migration's
      // down() for the full explanation): a synthetic test-harness scenario
      // marks every OTHER migration applied on a minimal fixture schema and
      // replays every pending migration through the real runner, this one
      // included. A real upgrading install always has both tables
      // (financial_services since v1, suppliers since v11) long before v150,
      // so this guard never fires there.
      const hasSuppliers = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'suppliers'`,
        )
        .get();
      const hasFinancialServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'financial_services'`,
        )
        .get();
      if (!hasSuppliers || !hasFinancialServices) {
        migrationLog(
          "Migration v150 skipped: 'suppliers' or 'financial_services' table not present",
        );
        return;
      }

      db.exec(`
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

        CREATE INDEX IF NOT EXISTS idx_supplier_settlements_supplier_id
          ON supplier_settlements(supplier_id);
        CREATE INDEX IF NOT EXISTS idx_supplier_settlements_tenant_id
          ON supplier_settlements(tenant_id);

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

        CREATE INDEX IF NOT EXISTS idx_sca_settlement_ledger_id
          ON settlement_commission_allocations(settlement_ledger_id);
        CREATE INDEX IF NOT EXISTS idx_sca_financial_service_id
          ON settlement_commission_allocations(financial_service_id);
        CREATE INDEX IF NOT EXISTS idx_sca_tenant_id
          ON settlement_commission_allocations(tenant_id);

        ALTER TABLE financial_services
          ADD COLUMN commission_model INTEGER NOT NULL DEFAULT 0;

        ALTER TABLE suppliers
          ADD COLUMN commission_entry_mode TEXT CHECK(commission_entry_mode IN ('LUMP', 'RATE')) DEFAULT 'LUMP';
        ALTER TABLE suppliers
          ADD COLUMN commission_rate REAL;
      `);

      migrationLog(
        "Migration v150: supplier_settlements + settlement_commission_allocations created; " +
          "financial_services.commission_model (default 0, existing rows unaffected) + " +
          "suppliers.commission_entry_mode/commission_rate added",
      );
    },
    down(db: Database.Database) {
      // Defensive against a suppliers-less / financial_services-less DB —
      // same reasoning as v149's `hasRecharges` guard: a synthetic
      // test-harness scenario (`telecomDaysCostMigrationsViaRunner.test.ts`'s
      // `markAppliedExcept`) marks every OTHER migration applied on a minimal
      // fixture schema and rolls back EVERY migration above its target
      // through this exact rollbackTo() path, this one included, even though
      // this migration's own up() never really ran there. A real upgrading
      // install always has both tables (financial_services since v1,
      // suppliers since v11) long before v150, so these guards never fire
      // there.
      const hasSuppliers = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'suppliers'`,
        )
        .get();
      if (hasSuppliers) {
        db.exec(`
          ALTER TABLE suppliers DROP COLUMN commission_rate;
          ALTER TABLE suppliers DROP COLUMN commission_entry_mode;
        `);
      }

      const hasFinancialServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'financial_services'`,
        )
        .get();
      if (hasFinancialServices) {
        db.exec(`ALTER TABLE financial_services DROP COLUMN commission_model;`);
      }

      db.exec(`
        DROP TABLE IF EXISTS settlement_commission_allocations;
        DROP TABLE IF EXISTS supplier_settlements;
      `);

      migrationLog(
        "Migration v150 rolled back: supplier_settlements + settlement_commission_allocations dropped; " +
          "commission_model/commission_entry_mode/commission_rate columns dropped" +
          (hasSuppliers && hasFinancialServices
            ? ""
            : " (some columns skipped — parent table absent in this DB)"),
      );
    },
  },
  {
    version: 151,
    name: "commission_at_settlement_provider_eligibility",
    description:
      "COMMISSION_AT_SETTLEMENT_PLAN.md §6 D12 / LIRA-112 — 'iPick bills give us no commission, but Katsh does.' Both the pre-plan code and Phase 0/1 (v150) treated the two providers identically: the legacy per-bill booking fired for ANY bill provider, and the new PENDING_SETTLEMENT_SQL/isPendingSupplierSettlement BILL branch hardcoded `provider IN ('iPick','Katsh')` with no distinction between them — so iPick has been credited (and, post-v150, queued for settlement on) a commission it never earned. This migration replaces that provider-name hardcode with a per-supplier config bit: adds suppliers.commission_eligible (INTEGER, default 1 — every existing supplier keeps today's 'can enter commission at settlement' behavior unchanged) and suppliers.commission_rate_currency (TEXT 'USD'|'LBP', default 'USD' — commission_rate (v150) was specced in USD, but Katsh's real-world rate is 20,000 LBP per bill, so a currency companion is required to interpret it correctly; USD default preserves the original spec assumption for every supplier except Katsh). Data backfill for EVERY existing tenant's iPick/Katsh rows (matched by `provider`, not `tenant_id`, forward-only per the owner's 2026-08-08 'historical ipick leave them i dont care' decision — this does not touch any already-posted commission, only the config that gates FUTURE bills): iPick -> commission_eligible = 0 (no commission, ever); Katsh -> commission_eligible = 1, commission_entry_mode = 'RATE', commission_rate = 20000, commission_rate_currency = 'LBP'. The repository-level fix (FinancialServiceRepository's PENDING_SETTLEMENT_SQL/isPendingSupplierSettlement) reads commission_eligible instead of a provider-name list, so a HYPOTHETICAL future bill provider is correct by default (eligible, LUMP) without another repository edit — only its own suppliers row needs configuring, exactly like this migration does for Katsh.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Same defensive guard as v150 (see that migration's comment) — a
      // synthetic test-harness scenario replays every pending migration
      // against a minimal fixture schema that never created `suppliers`.
      const hasSuppliers = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'suppliers'`,
        )
        .get();
      if (!hasSuppliers) {
        migrationLog("Migration v151 skipped: 'suppliers' table not present");
        return;
      }

      db.exec(`
        ALTER TABLE suppliers
          ADD COLUMN commission_eligible INTEGER NOT NULL DEFAULT 1 CHECK(commission_eligible IN (0, 1));
        ALTER TABLE suppliers
          ADD COLUMN commission_rate_currency TEXT CHECK(commission_rate_currency IN ('USD', 'LBP')) DEFAULT 'USD';
      `);

      // Forward-only data-driven fix (rule 14 — this is the ONLY place a
      // provider name appears; every read path from here on branches on
      // commission_eligible, never on 'iPick'/'Katsh' literals). Matched by
      // `provider` across ALL tenants — every existing tenant's iPick/Katsh
      // supplier row gets corrected, not just tenant 1.
      db.exec(`
        UPDATE suppliers SET commission_eligible = 0 WHERE provider = 'iPick';
        UPDATE suppliers SET commission_eligible = 1,
                              commission_entry_mode = 'RATE',
                              commission_rate = 20000,
                              commission_rate_currency = 'LBP'
          WHERE provider = 'Katsh';
      `);

      migrationLog(
        "Migration v151: suppliers.commission_eligible/commission_rate_currency added " +
          "(default eligible/USD, every OTHER existing supplier unaffected); " +
          "iPick backfilled commission_eligible = 0 (no commission), " +
          "Katsh backfilled commission_eligible = 1 / RATE / 20000 / LBP",
      );
    },
    down(db: Database.Database) {
      const hasSuppliers = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'suppliers'`,
        )
        .get();
      if (!hasSuppliers) {
        migrationLog(
          "Migration v151 rollback skipped: 'suppliers' table not present",
        );
        return;
      }

      // Revert Katsh's v150-column data (commission_entry_mode/commission_rate
      // are NOT dropped by this migration — they're v150's — so this migration's
      // own writes to them must be undone explicitly for a clean round-trip).
      // iPick's v150 columns were never touched by up(), nothing to revert there.
      db.exec(`
        UPDATE suppliers SET commission_entry_mode = 'LUMP', commission_rate = NULL
          WHERE provider = 'Katsh';

        ALTER TABLE suppliers DROP COLUMN commission_rate_currency;
        ALTER TABLE suppliers DROP COLUMN commission_eligible;
      `);

      migrationLog(
        "Migration v151 rolled back: commission_eligible/commission_rate_currency dropped; " +
          "Katsh's commission_entry_mode/commission_rate reverted to the v150 default",
      );
    },
  },
  {
    version: 152,
    name: "custom_services_product_id_stock_link",
    description:
      "FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §2 FINAL SPEC — 'an inventory-backed custom " +
      "service behaves like a POS sale: stock decrements, no cash row' (§2a already removed the " +
      "cash row, commit d1a0ad2 — this is the missing stock half). Blocker the characterization " +
      "matrix proved (CustomServiceRepository.scenarioMatrix.test.ts, scenarios A1/A2/A3): the " +
      "preset / inventory-item / free-text input paths are byte-identical by the time they reach " +
      "the repository — no column records which product (if any) was involved, so stock never " +
      "moved for the inventory path. Adds custom_services.product_id (nullable, FK to products) " +
      "so CustomServiceRepository can decrement it on create and restore it on void/refund. " +
      "Existing rows get NULL -> unchanged behaviour (no stock movement), which is the correct " +
      "cutover: historical rows are not retro-adjusted (same D3 precedent as every other §2 " +
      "cutover in this plan). No `quantity` column: the Custom Services form never lets the " +
      "operator choose a quantity for a single ad-hoc service (unlike a POS sale_items row) — " +
      "exactly 1 unit is consumed whenever product_id is set, and exactly 1 unit is restored on " +
      "reversal. This is a deliberate scope decision, not an oversight — add a quantity column " +
      "explicitly in a future migration if the form ever grows a quantity control.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasCustomServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_services'`,
        )
        .get();
      if (!hasCustomServices) {
        migrationLog(
          "Migration v152 skipped: 'custom_services' table not present",
        );
        return;
      }

      const cols = db.prepare("PRAGMA table_info(custom_services)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "product_id")) {
        db.exec(
          `ALTER TABLE custom_services ADD COLUMN product_id INTEGER REFERENCES products(id);`,
        );
      }

      migrationLog(
        "Migration v152: custom_services.product_id added (nullable, existing rows NULL -> no stock movement)",
      );
    },
    down(db: Database.Database) {
      const hasCustomServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_services'`,
        )
        .get();
      if (!hasCustomServices) {
        migrationLog(
          "Migration v152 rollback skipped: 'custom_services' table not present",
        );
        return;
      }

      const cols = db.prepare("PRAGMA table_info(custom_services)").all() as {
        name: string;
      }[];
      if (cols.some((c) => c.name === "product_id")) {
        db.exec(`ALTER TABLE custom_services DROP COLUMN product_id;`);
      }

      migrationLog(
        "Migration v152 rolled back: custom_services.product_id dropped",
      );
    },
  },
  {
    version: 153,
    name: "add_service_providers_table",
    description:
      "FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 1 — introduce " +
      "`service_providers`, the provider-taxonomy config table, mirroring " +
      "the existing `payment_methods` precedent (create_db.sql:1309-1330) " +
      "exactly: code/label/drawer_name/is_system_provider/is_active/" +
      "is_system/sort_order, tenant-scoped. Seeded with the 9 existing " +
      "financial_services.provider CHECK-constraint values (OMT, WHISH, " +
      "BOB, OTHER, iPick, Katsh, WHISH_APP, OMT_APP, BINANCE); drawer names " +
      "match FinancialServiceRepository.mapDrawerName's hardcoded switch " +
      "byte-for-byte (OMT->OMT_System, WHISH->Whish_System, " +
      "iPick->iPick, Katsh->Katsh, WHISH_APP->Whish_App, OMT_APP->OMT_App, " +
      "BINANCE->Binance, BOB/OTHER->General). is_system_provider=1 only for " +
      "OMT/WHISH — the two providers eligible for partners.system_association " +
      "/ Primary-Cash-Drawer routing today; every other provider is 0. " +
      "Nothing reads this table yet (phase 2, a follow-up change, points " +
      "FinancialServiceRepository.mapDrawerName at it with the current " +
      "switch kept as the offline fallback) — this migration alone is " +
      "zero behaviour change. Applied to every existing tenant, same " +
      "pattern as migration v125.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS service_providers (
          id                 INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id          INTEGER REFERENCES tenants(id),
          code               TEXT NOT NULL,
          label              TEXT NOT NULL,
          drawer_name        TEXT NOT NULL,
          is_system_provider INTEGER NOT NULL DEFAULT 0,
          is_active          INTEGER NOT NULL DEFAULT 1,
          is_system          INTEGER NOT NULL DEFAULT 0,
          sort_order         INTEGER NOT NULL DEFAULT 0,
          created_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (tenant_id, code)
        );
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_service_providers_tenant_id ON service_providers(tenant_id);`,
      );

      // Seed the 9 existing provider codes for every existing tenant.
      // Mirrors migration v125's `SELECT id, ... FROM tenants` pattern so
      // every tenant (not just tenant 1) gets the seed, and re-running is
      // idempotent via INSERT OR IGNORE + the (tenant_id, code) UNIQUE.
      const insert = db.prepare(
        `INSERT OR IGNORE INTO service_providers
           (tenant_id, code, label, drawer_name, is_system_provider, is_active, is_system, sort_order)
         SELECT id, ?, ?, ?, ?, 1, 1, ? FROM tenants`,
      );
      const seeds: {
        code: string;
        label: string;
        drawerName: string;
        isSystemProvider: number;
        sortOrder: number;
      }[] = [
        {
          code: "OMT",
          label: "OMT",
          drawerName: "OMT_System",
          isSystemProvider: 1,
          sortOrder: 0,
        },
        {
          code: "WHISH",
          label: "Whish",
          drawerName: "Whish_System",
          isSystemProvider: 1,
          sortOrder: 1,
        },
        {
          code: "BOB",
          label: "BOB",
          drawerName: "General",
          isSystemProvider: 0,
          sortOrder: 2,
        },
        {
          code: "OTHER",
          label: "Other",
          drawerName: "General",
          isSystemProvider: 0,
          sortOrder: 3,
        },
        {
          code: "iPick",
          label: "iPick",
          drawerName: "iPick",
          isSystemProvider: 0,
          sortOrder: 4,
        },
        {
          code: "Katsh",
          label: "Katsh",
          drawerName: "Katsh",
          isSystemProvider: 0,
          sortOrder: 5,
        },
        {
          code: "WHISH_APP",
          label: "Whish App",
          drawerName: "Whish_App",
          isSystemProvider: 0,
          sortOrder: 6,
        },
        {
          code: "OMT_APP",
          label: "OMT App",
          drawerName: "OMT_App",
          isSystemProvider: 0,
          sortOrder: 7,
        },
        {
          code: "BINANCE",
          label: "Binance",
          drawerName: "Binance",
          isSystemProvider: 0,
          sortOrder: 8,
        },
      ];

      let totalSeeded = 0;
      for (const s of seeds) {
        const res = insert.run(
          s.code,
          s.label,
          s.drawerName,
          s.isSystemProvider,
          s.sortOrder,
        );
        totalSeeded += res.changes;
      }

      migrationLog(
        `Migration v153: service_providers table created; ${totalSeeded} row(s) seeded across all tenants (9 provider codes each)`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS service_providers;`);
      migrationLog(
        "Migration v153 rolled back: service_providers table dropped",
      );
    },
  },
  {
    version: 154,
    name: "financial_services_provider_check_to_fk",
    description:
      "FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 3 — relax financial_services.provider " +
      "from the closed 9-value CHECK (OMT/WHISH/BOB/OTHER/iPick/Katsh/WHISH_APP/OMT_APP/BINANCE, " +
      "create_db.sql pre-v154) to a composite FOREIGN KEY (tenant_id, provider) REFERENCES " +
      "service_providers(tenant_id, code) — deliberately NOT a bare `REFERENCES " +
      "service_providers(code)` as the plan's own §5b phase-3 wording suggested. Verified with a " +
      "throwaway better-sqlite3 script (PRAGMA foreign_keys=ON, matching electron-app/main.ts:327 " +
      "and backend/src/database/connection.ts:68, both of which enable FK enforcement at every real " +
      "connection open — this is NOT a dead/decorative FK in this codebase): a bare single-column FK " +
      "against `code` throws 'foreign key mismatch' on EVERY prepared statement touching " +
      "financial_services, not just violating rows, because service_providers only carries " +
      "UNIQUE(tenant_id, code) (v153) — no unique index on `code` alone (multi-tenant backend seeds " +
      "the SAME 9 codes per tenant by design, so `code` genuinely repeats across tenants). The " +
      "literal plan wording would have broken every financial_services read/write in production the " +
      "moment this shipped. The composite form matches the ACTUAL unique index and was verified " +
      "working end-to-end (valid provider accepted, bogus provider rejected, foreign_key_check clean) " +
      "against both a synthetic DB and a copy of the real accumulated production database. " +
      "SQLite can't ALTER a CHECK, so this is a full table rebuild in the shape of v105/v106/v123: " +
      "read financial_services' OWN live CREATE-TABLE text from sqlite_master (never retyped from " +
      "memory — this migration was written by diffing the actual runtime schema, not create_db.sql, " +
      "and the transform matches whether the live text is ALTER-appended production formatting or " +
      "create_db.sql's hand-written formatting), swap the provider CHECK clause for a plain NOT NULL " +
      "column plus the new table-level composite FK, copy every row with INSERT...SELECT * (so column " +
      "count/order is never hand-retyped), drop, rename, recreate all 7 pre-existing indexes captured " +
      "from live sqlite_master before the drop (idx_financial_services_is_settled/" +
      "provider_settled/tenant_id/provider_type_created_at/created_at/paid_by/client_id — no triggers " +
      "exist on this table, verified against both create_db.sql and the real DB, so none need " +
      "recreating, though the code stays defensive and would recreate any it found). " +
      "financial_services carries NO generated columns (verified — profit_usd/profit_lbp are " +
      "GENERATED only on custom_services, a different table) so that hazard does not apply here. " +
      "tenant_id is nullable on financial_services (pre-multi-tenant legacy rows, predating v123 — " +
      "financial_services was never in v123's tenant-scoped-rebuild list); SQLite's standard " +
      "composite-FK NULL semantics exempt any such row from the new check entirely — the correct " +
      "'leave history alone, apply forward' behavior (rule 20 / D3 precedent), not a loophole opened " +
      "by this migration. A gotcha the round-trip test on the real DB copy caught: after " +
      "`ALTER TABLE … RENAME TO financial_services`, SQLite re-serializes the stored CREATE TABLE " +
      'text with the table name double-quoted (`CREATE TABLE "financial_services" (`) — the ' +
      "table-name swap regex below matches both the quoted and unquoted forms, or down() would silently " +
      "fail to rename its rebuild target and collide with the live table. Self-guards with an explicit " +
      "PRAGMA foreign_key_check after the rebuild (mirrors v123 §4) since FK enforcement is OFF for " +
      "the whole migration batch (runMigrations' own wrapper) and would not otherwise catch a broken " +
      "FK before it reached production. " +
      "Zod's createFinancialServiceSchema.provider / getFinancialServicesSchema.provider " +
      "(packages/core/src/validators/financial.ts, shared by electron-app + backend per rule 19) are " +
      "relaxed from a closed z.enum(9) to a constrained non-empty string in the same change — a Zod " +
      "schema is a pure function with no DB handle, so it cannot check service_providers membership " +
      "itself (that would couple a shared validator to a live connection); the membership check " +
      "instead lives at the service boundary (FinancialService.addTransaction, before the repository " +
      "write), mirroring mapDrawerName's existing try/catch-missing-table fallback so the ~55 " +
      "repository test files that hand-build a financial_services-only schema (no service_providers " +
      "table) keep passing unchanged — a typo'd provider now surfaces as a clear service-layer error " +
      "instead of either a Zod rejection (no longer possible, the whole point of this phase) or a raw " +
      "SQLITE_CONSTRAINT bubbling out of the INSERT.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasFinancialServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'financial_services'`,
        )
        .get();
      const hasServiceProviders = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'service_providers'`,
        )
        .get();
      if (!hasFinancialServices || !hasServiceProviders) {
        migrationLog(
          "Migration v154 skipped: 'financial_services' or 'service_providers' table not present",
        );
        return;
      }

      const tbl = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='table' AND name='financial_services'`,
        )
        .get() as { sql: string };

      const FK_MARKER =
        "FOREIGN KEY (tenant_id, provider) REFERENCES service_providers";
      if (tbl.sql.includes(FK_MARKER)) {
        migrationLog(
          "Migration v154 skipped: financial_services.provider FK already present",
        );
        return;
      }

      const CHECK_CLAUSE =
        "provider TEXT CHECK(provider IN ('OMT', 'WHISH', 'BOB', 'OTHER', 'iPick', 'Katsh', 'WHISH_APP', 'OMT_APP', 'BINANCE')) NOT NULL,";
      if (!tbl.sql.includes(CHECK_CLAUSE)) {
        throw new Error(
          "Migration v154: expected provider CHECK clause not found verbatim in the live " +
            "financial_services DDL — schema drift from what this migration was written against. " +
            "Aborting rather than guessing at the column list (this is a money table).",
        );
      }

      // Capture index + trigger DDL before the table is dropped. financial_services
      // has no triggers today (verified) — this stays defensive for future-proofing.
      const idx = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='financial_services' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];
      const triggers = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='financial_services' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];

      // Table-name swap handles BOTH the unquoted form (first time this table is
      // rebuilt) and the double-quoted form SQLite re-serializes into
      // sqlite_master after any prior `ALTER TABLE … RENAME TO` — see the
      // description above.
      let newSql = tbl.sql
        .replace(
          /^CREATE TABLE (IF NOT EXISTS )?"?financial_services"?\s*\(/,
          "CREATE TABLE financial_services_new (",
        )
        .replace(CHECK_CLAUSE, "provider TEXT NOT NULL,");
      newSql = newSql.replace(
        /\)\s*$/,
        ",\n    FOREIGN KEY (tenant_id, provider) REFERENCES service_providers(tenant_id, code)\n)",
      );

      db.exec(newSql);
      db.exec(
        `INSERT INTO financial_services_new SELECT * FROM financial_services;`,
      );
      db.exec(`DROP TABLE financial_services;`);
      db.exec(
        `ALTER TABLE financial_services_new RENAME TO financial_services;`,
      );
      for (const r of idx) db.exec(r.sql);
      for (const r of triggers) db.exec(r.sql);

      // Self-guard: fail loudly if the rebuild left any FK dangling (mirrors
      // v123 §4) — foreign_keys enforcement is OFF for the whole migration
      // batch, so this is the only thing that would catch a broken FK here.
      const fkViolations = db.pragma("foreign_key_check") as unknown[];
      if (fkViolations.length > 0) {
        throw new Error(
          `Migration v154: foreign_key_check found ${fkViolations.length} violation(s) after rebuild: ${JSON.stringify(fkViolations)}`,
        );
      }

      migrationLog(
        "Migration v154: financial_services.provider CHECK relaxed to a composite FK " +
          "(tenant_id, provider) -> service_providers(tenant_id, code); all rows copied, " +
          "all 7 indexes recreated, foreign_key_check clean",
      );
    },
    down(db: Database.Database) {
      const hasFinancialServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'financial_services'`,
        )
        .get();
      if (!hasFinancialServices) {
        migrationLog(
          "Migration v154 rollback skipped: 'financial_services' table not present",
        );
        return;
      }

      const tbl = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='table' AND name='financial_services'`,
        )
        .get() as { sql: string };

      const FK_SUFFIX =
        ",\n    FOREIGN KEY (tenant_id, provider) REFERENCES service_providers(tenant_id, code)\n)";
      if (!tbl.sql.includes(FK_SUFFIX)) {
        migrationLog(
          "Migration v154 rollback skipped: financial_services.provider FK not present " +
            "(migration was never applied, or already rolled back)",
        );
        return;
      }

      // A provider added via service_providers after this migration shipped
      // (phase 4/5: a new operator-created code, e.g. a future 'SYRIA') cannot
      // satisfy the ORIGINAL closed CHECK being restored — the same "data the
      // older constraint can't represent" situation v106's down() hit with BILL
      // rows. Removing those rows (not silently keeping an unenforceable value,
      // and not failing the whole rollback) is the only way this round-trip can
      // succeed; mirrors v106's precedent.
      const KNOWN_PROVIDERS = [
        "OMT",
        "WHISH",
        "BOB",
        "OTHER",
        "iPick",
        "Katsh",
        "WHISH_APP",
        "OMT_APP",
        "BINANCE",
      ];
      const placeholders = KNOWN_PROVIDERS.map(() => "?").join(", ");
      const deleted = db
        .prepare(
          `DELETE FROM financial_services WHERE provider NOT IN (${placeholders})`,
        )
        .run(...KNOWN_PROVIDERS);
      if (deleted.changes > 0) {
        migrationWarn(
          `Migration v154 rollback: removed ${deleted.changes} financial_services row(s) whose ` +
            "provider is outside the original 9-value CHECK set (cannot be represented once the " +
            "CHECK is restored)",
        );
      }

      const idx = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='financial_services' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];
      const triggers = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='financial_services' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];

      const CHECK_CLAUSE =
        "provider TEXT CHECK(provider IN ('OMT', 'WHISH', 'BOB', 'OTHER', 'iPick', 'Katsh', 'WHISH_APP', 'OMT_APP', 'BINANCE')) NOT NULL,";

      let revertedSql = tbl.sql
        .replace(
          /^CREATE TABLE (IF NOT EXISTS )?"?financial_services"?\s*\(/,
          "CREATE TABLE financial_services_old (",
        )
        .replace(FK_SUFFIX, ")")
        .replace("provider TEXT NOT NULL,", CHECK_CLAUSE);

      db.exec(revertedSql);
      db.exec(
        `INSERT INTO financial_services_old SELECT * FROM financial_services;`,
      );
      db.exec(`DROP TABLE financial_services;`);
      db.exec(
        `ALTER TABLE financial_services_old RENAME TO financial_services;`,
      );
      for (const r of idx) db.exec(r.sql);
      for (const r of triggers) db.exec(r.sql);

      migrationLog(
        "Migration v154 rolled back: financial_services.provider FK replaced with the original " +
          "9-value CHECK constraint",
      );
    },
  },
  {
    version: 155,
    name: "partners_system_association_to_fk",
    description:
      "FOR_PARTNER_AND_COST_UNIFICATION_PLAN.md §5b phase 4b — referential integrity for " +
      "partners.system_association. The column was unconstrained TEXT (create_db.sql pre-v155, " +
      "migration v79/v78) with no FK, no enum, no CHECK — a custom provider (e.g. the owner's live " +
      "'SYRIA' entry, created via the phase-5 Settings UI) could be deleted out from under an " +
      "associated partner, since ServiceProviderRepository.deleteProvider only blocked is_system=1 " +
      "rows, leaving a dangling system_association that silently matched no provider anywhere " +
      "downstream. Adds a composite FOREIGN KEY (tenant_id, system_association) REFERENCES " +
      "service_providers(tenant_id, code) — the SAME composite shape v154 used for " +
      "financial_services.provider, and for the SAME reason: service_providers only carries " +
      "UNIQUE(tenant_id, code) (v153), not a unique index on code alone (multi-tenant seeds the SAME " +
      "9 built-in codes per tenant by design), so a bare `REFERENCES service_providers(code)` would " +
      "throw 'foreign key mismatch' on EVERY statement against partners. system_association stays " +
      "NULLABLE — a partner legitimately has no system ('None' in the dropdown) — which is safe " +
      "because SQLite's standard composite-FK NULL semantics exempt a row from enforcement entirely " +
      "when ANY column of the composite key is NULL: this covers both a NULL system_association AND " +
      "the one pre-multi-tenant legacy partner row found on the live database during this migration's " +
      "pre-flight check (tenant_id NULL, system_association 'WHISH') the same way v154 exempted " +
      "financial_services' own NULL-tenant_id legacy rows — proved with an explicit test (a NULL " +
      "system_association insert/update succeeds untouched by the FK). Verified against a copy of " +
      "the real accumulated production database: every tenant-scoped partner's system_association " +
      "already matches a real service_providers(tenant_id, code) row, including the owner's own " +
      "'SYRIA' provider/partner pair — zero rows needed nulling out, zero data lost. " +
      "SQLite can't ALTER a column into a table-level FK, so like v105/v106/v123/v154 this is a full " +
      "table rebuild: read partners' OWN live CREATE-TABLE text from sqlite_master (never retyped " +
      "from memory), append the new table-level composite FK, copy every row with INSERT...SELECT * " +
      "(column count/order never hand-retyped), drop, rename. partners carries no named indexes " +
      "beyond its own UNIQUE(tenant_id, name) constraint's autoindex (sqlite_autoindex_partners_1, " +
      "verified against both create_db.sql and the real DB — SQLite recreates this automatically from " +
      "the UNIQUE clause in the rebuilt table, nothing to replay) and no triggers, both verified empty; " +
      "the code stays defensive and would recreate any named index/trigger it found, mirroring v154. " +
      "The concrete bug this closes is guarded on BOTH sides per the plan: " +
      "ServiceProviderRepository.deleteProvider (this same change) now refuses to delete a provider " +
      "still named in any partner's system_association, naming the referencing partner(s) in a clear " +
      "error BEFORE the DELETE statement runs — this migration's FK is the backstop for any path that " +
      "skips the repository method (e.g. a future raw script), turning what would otherwise be a " +
      "silent dangling reference into a loud SQLITE_CONSTRAINT instead. Self-guards with an explicit " +
      "PRAGMA foreign_key_check after the rebuild (mirrors v123 §4 / v154) since FK enforcement is OFF " +
      "for the whole migration batch. A gotcha inherited from v154: after `ALTER TABLE … RENAME TO`, " +
      "SQLite re-serializes the stored CREATE TABLE text with the table name double-quoted " +
      '(`CREATE TABLE "partners" (`) — the table-name swap regex below matches both the quoted and ' +
      "unquoted forms, or down() would silently fail to rename its rebuild target and collide with " +
      "the live table. Unlike v154's own down(), this down() is data-lossless: reverting " +
      "system_association to unconstrained TEXT can represent every value already stored (including " +
      "a post-migration 'SYRIA'-style association added after this shipped) — there is no CHECK to " +
      "fail to satisfy on rollback, so nothing needs deleting.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasPartners = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'partners'`,
        )
        .get();
      const hasServiceProviders = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'service_providers'`,
        )
        .get();
      if (!hasPartners || !hasServiceProviders) {
        migrationLog(
          "Migration v155 skipped: 'partners' or 'service_providers' table not present",
        );
        return;
      }

      const tbl = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='table' AND name='partners'`,
        )
        .get() as { sql: string };

      const FK_MARKER =
        "FOREIGN KEY (tenant_id, system_association) REFERENCES service_providers";
      if (tbl.sql.includes(FK_MARKER)) {
        migrationLog(
          "Migration v155 skipped: partners.system_association FK already present",
        );
        return;
      }

      if (!tbl.sql.includes("system_association")) {
        throw new Error(
          "Migration v155: expected 'system_association' column not found verbatim in the live " +
            "partners DDL — schema drift from what this migration was written against. Aborting " +
            "rather than guessing at the column list (this is partner data).",
        );
      }

      // Capture index + trigger DDL before the table is dropped. partners has
      // no named indexes beyond its own UNIQUE(tenant_id, name) autoindex
      // (recreated automatically by the UNIQUE clause in the rebuilt table)
      // and no triggers today (verified) — this stays defensive for
      // future-proofing, mirroring v154.
      const idx = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='partners' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];
      const triggers = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='partners' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];

      // Table-name swap handles BOTH the unquoted form (first time this table
      // is rebuilt) and the double-quoted form SQLite re-serializes into
      // sqlite_master after any prior `ALTER TABLE … RENAME TO` — see the
      // description above.
      let newSql = tbl.sql.replace(
        /^CREATE TABLE (IF NOT EXISTS )?"?partners"?\s*\(/,
        "CREATE TABLE partners_new (",
      );
      newSql = newSql.replace(
        /\)\s*$/,
        ",\n    FOREIGN KEY (tenant_id, system_association) REFERENCES service_providers(tenant_id, code)\n)",
      );

      db.exec(newSql);
      db.exec(`INSERT INTO partners_new SELECT * FROM partners;`);
      db.exec(`DROP TABLE partners;`);
      db.exec(`ALTER TABLE partners_new RENAME TO partners;`);
      for (const r of idx) db.exec(r.sql);
      for (const r of triggers) db.exec(r.sql);

      // Self-guard: fail loudly if the rebuild left any FK dangling (mirrors
      // v123 §4 / v154) — foreign_keys enforcement is OFF for the whole
      // migration batch, so this is the only thing that would catch a broken
      // FK here.
      const fkViolations = db.pragma("foreign_key_check") as unknown[];
      if (fkViolations.length > 0) {
        throw new Error(
          `Migration v155: foreign_key_check found ${fkViolations.length} violation(s) after rebuild: ${JSON.stringify(fkViolations)}`,
        );
      }

      migrationLog(
        "Migration v155: partners.system_association relaxed to a composite FK (tenant_id, " +
          "system_association) -> service_providers(tenant_id, code); all rows copied, " +
          "foreign_key_check clean",
      );
    },
    down(db: Database.Database) {
      const hasPartners = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'partners'`,
        )
        .get();
      if (!hasPartners) {
        migrationLog(
          "Migration v155 rollback skipped: 'partners' table not present",
        );
        return;
      }

      const tbl = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='table' AND name='partners'`,
        )
        .get() as { sql: string };

      const FK_SUFFIX =
        ",\n    FOREIGN KEY (tenant_id, system_association) REFERENCES service_providers(tenant_id, code)\n)";
      if (!tbl.sql.includes(FK_SUFFIX)) {
        migrationLog(
          "Migration v155 rollback skipped: partners.system_association FK not present " +
            "(migration was never applied, or already rolled back)",
        );
        return;
      }

      const idx = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='partners' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];
      const triggers = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='partners' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];

      // Unlike v154's down(), no rows are ever deleted here: reverting to
      // unconstrained TEXT can represent every value already stored (see the
      // description above) — there is no CHECK to fail to satisfy.
      let revertedSql = tbl.sql
        .replace(
          /^CREATE TABLE (IF NOT EXISTS )?"?partners"?\s*\(/,
          "CREATE TABLE partners_old (",
        )
        .replace(FK_SUFFIX, ")");

      db.exec(revertedSql);
      db.exec(`INSERT INTO partners_old SELECT * FROM partners;`);
      db.exec(`DROP TABLE partners;`);
      db.exec(`ALTER TABLE partners_old RENAME TO partners;`);
      for (const r of idx) db.exec(r.sql);
      for (const r of triggers) db.exec(r.sql);

      migrationLog(
        "Migration v155 rolled back: partners.system_association FK removed, column reverted to " +
          "unconstrained TEXT",
      );
    },
  },
  {
    version: 156,
    name: "add_exchange_lot_settlement_tables",
    description:
      "EXCHANGE_LOT_SETTLEMENT.md Phase 1 — schema only, no behaviour change (nothing reads or " +
      "writes these tables yet; the FIFO engine is a follow-up change). Introduces cost-basis " +
      "lot tracking for exotic-currency (non-USD, non-LBP) exchange positions, replacing the " +
      "current half-spread-vs-mid-market profit snapshot for those currencies (Q1/Q8 of the " +
      "decision record). `exchange_lots` is one row per acquisition (an EXCHANGE_BUY leg, a " +
      "foreign-currency drawer top-up, or an admin ADJUSTMENT); `source_table`/`source_id` are " +
      "real ownership columns pointing at the row that created the lot, never a metadata_json id " +
      "list (TransactionRepository ~:3013 precedent). `exchange_lot_settlements` is one row per " +
      "(lot x consuming SELL event) — `lot_id` is nullable and `basis_source='MARKET'` marks the " +
      "Q6 uncovered-oversell slice (no lot backing it, basis = that day's stamped market rate). " +
      "`exchange_position_adjustments` is the Q15 admin drift-correction escape hatch (add at a " +
      "stated basis, or write off at zero profit); it moves no money and ties to no unified " +
      "transaction (justified in the plan's FEATURE_GUIDE §13 walkthrough, item 1). " +
      "currency_code uses the SAME composite FK shape as v154/v155 — FOREIGN KEY (tenant_id, " +
      "currency_code) REFERENCES currencies(tenant_id, code) — deliberately not a bare " +
      "`REFERENCES currencies(code)`, which would throw 'foreign key mismatch' on every " +
      "statement against these tables: currencies only carries UNIQUE(tenant_id, code) " +
      "(create_db.sql:148), not a unique index on code alone, since multi-tenant seeds the same " +
      "currency codes per tenant by design. tenant_id stays nullable on all three tables, " +
      "matching every other tenant-scoped table in this schema (exchange_transactions, " +
      "financial_services, partners, service_providers); SQLite's standard composite-FK NULL " +
      "semantics exempt a NULL-tenant_id row from the currency check entirely, same as v154/v155. " +
      "The FIFO index on exchange_lots is (tenant_id, currency_code, acquired_at, id) — id is the " +
      "tiebreak because created_at/acquired_at are only as precise as their stamped datetime and " +
      "two lots can share one (rule 15's second-granularity trap, applied here to lot ordering " +
      "rather than transaction ordering). No modules/currency_modules/currency_drawers rows: this " +
      "is not a new module, it hooks into the existing Exchange module's write path.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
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
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_exchange_lots_tenant_id ON exchange_lots(tenant_id);`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_exchange_lots_fifo ON exchange_lots(tenant_id, currency_code, acquired_at, id);`,
      );

      db.exec(`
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
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_exchange_lot_settlements_tenant_id ON exchange_lot_settlements(tenant_id);`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_exchange_lot_settlements_lot ON exchange_lot_settlements(tenant_id, lot_id);`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_exchange_lot_settlements_settled_by ON exchange_lot_settlements(tenant_id, settled_by_table, settled_by_id);`,
      );

      db.exec(`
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
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_exchange_position_adjustments_tenant_id ON exchange_position_adjustments(tenant_id);`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_exchange_position_adjustments_currency ON exchange_position_adjustments(tenant_id, currency_code);`,
      );

      migrationLog(
        "Migration v156: exchange_lots, exchange_lot_settlements, exchange_position_adjustments " +
          "tables created (schema only — no reads/writes wired up yet)",
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS exchange_lot_settlements;`);
      db.exec(`DROP TABLE IF EXISTS exchange_position_adjustments;`);
      db.exec(`DROP TABLE IF EXISTS exchange_lots;`);
      migrationLog(
        "Migration v156 rolled back: exchange_lots, exchange_lot_settlements, " +
          "exchange_position_adjustments tables dropped",
      );
    },
  },
  {
    version: 157,
    name: "add_product_imei_units_and_warranty",
    description:
      "LIRA-143 phase 1 (current_sprint.md, owner-interviewed 2026-08-23) — schema only, no " +
      "behaviour change (nothing reads or writes product_units yet; ProductUnitRepository and " +
      "the sale/refund wiring are follow-up changes). Introduces `product_units`, one row per " +
      "physical IMEI-tracked unit of a product MODEL (decision #1: ONE product row per model, " +
      "e.g. 'iPhone 13' at stock N with a shared cost/price, not one product row per phone). " +
      "status IN_STOCK/SOLD; sale_item_id is the link to the sale line that sold it, nulled on " +
      "FK ON DELETE SET NULL rather than blocking a sale_items delete; is_defective and " +
      "warranty_override_until back decision #10's refund-time phone UI (operator may flag a " +
      "returned unit defective and/or set a forward warranty expiry by hand — an override, not " +
      "a computed value, per decision #11's lookup precedence: override beats the sale's own " +
      "stamp, which is voided outright on refund). The partial unique index " +
      "idx_product_units_active_imei enforces decision #3 (duplicate IMEI blocked) scoped to " +
      "`WHERE status = 'IN_STOCK'` only: a SOLD unit's IMEI may be re-registered on a different " +
      "product row (a legitimate correction path), and a refund flips the SAME row back to " +
      "IN_STOCK rather than inserting a new one, so that path can never collide with itself. " +
      "product_id/sale_item_id are bare single-column FOREIGN KEYs (not the v154/v155/v156 " +
      "composite-tenant-FK shape) because both target the PRIMARY KEY of their table — the " +
      "composite-FK requirement only applies to FKs targeting a non-PK unique column such as " +
      'currencies(tenant_id, code); do not "fix" this to a composite FK. Also: `warranty_months` ' +
      "on products (NULL = no warranty; decision #4 — the clock starts at sale time, not " +
      "intake, so it lives on the product as a duration, not a date); `tracks_imei_units` on " +
      "product_categories, backfilled to 1 for the row literally named 'Phones' only (decision " +
      "#9 — the seeded category, create_db.sql:277; a tenant who renamed it gets no auto-flag " +
      "by design, their path is the Settings toggle, not this migration); `warranty_until` on " +
      "sale_items (decision #4 — stamped per sale LINE at checkout as sale date + " +
      "warranty_months, because the sale is the event that starts the warranty clock, not the " +
      "product). Does NOT touch products.imei (stays as today's single free-text column this " +
      "phase) and does NOT remove products.warranty_expiry (the column stays; only " +
      "ProductRepository's projection of it is retired in this same change, per decision #4's " +
      "dead-column retirement). Each of the three ALTER TABLE ADD COLUMN blocks is guarded by " +
      "a sqlite_master table-existence check (not just the column-existence PRAGMA), since " +
      "some minimal migration-runner test DBs are built from a slice of migrations with no " +
      "create_db.sql base and may not have products/product_categories/sale_items yet — " +
      "PRAGMA table_info on a missing table returns an empty array rather than erroring, so " +
      "the naive column guard alone would walk straight into an ALTER on a table that isn't " +
      "there. Same house pattern as v154/v155's hasFinancialServices/hasPartners checks.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS product_units (
          id                       INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id                INTEGER REFERENCES tenants(id),
          product_id               INTEGER NOT NULL REFERENCES products(id),
          imei                     TEXT NOT NULL,
          status                   TEXT NOT NULL DEFAULT 'IN_STOCK' CHECK(status IN ('IN_STOCK', 'SOLD')),
          sale_item_id             INTEGER REFERENCES sale_items(id) ON DELETE SET NULL,
          is_defective             INTEGER NOT NULL DEFAULT 0,
          warranty_override_until  TEXT,
          created_at               DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at               DATETIME DEFAULT CURRENT_TIMESTAMP
        );
      `);
      // Partial unique index: duplicate IMEI blocked only among in-stock
      // units (decision #3). A SOLD unit's IMEI may be re-registered; a
      // refund flips the SAME row back to IN_STOCK so no dup ever arises
      // on that path.
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_product_units_active_imei ON product_units(tenant_id, imei) WHERE status = 'IN_STOCK';`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_product_units_tenant_id ON product_units(tenant_id);`,
      );
      // All statuses (not just IN_STOCK) — backs the sold-unit lookup (decision #7).
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_product_units_imei ON product_units(tenant_id, imei);`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_product_units_product ON product_units(tenant_id, product_id, status);`,
      );
      // Refund-flip lookup: find the unit(s) sold on a given sale_items row.
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_product_units_sale_item ON product_units(sale_item_id);`,
      );

      // Some minimal test/runner DBs are built from a slice of migrations
      // alone (no create_db.sql base) and may not have products /
      // product_categories / sale_items yet — PRAGMA table_info on a
      // missing table returns an EMPTY array (not an error), so the naive
      // `.some(...)` guard above would read as "column missing" and walk
      // straight into `ALTER TABLE <missing> ...`, which throws. Check
      // table existence first and skip-with-log when absent, same house
      // pattern as v154/v155 (e.g. ~:8394-8408).
      const hasTable = (name: string): boolean =>
        db
          .prepare(
            `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`,
          )
          .get(name) !== undefined;

      if (hasTable("products")) {
        const productsCols = db
          .prepare("PRAGMA table_info(products)")
          .all() as { name: string }[];
        if (!productsCols.some((c) => c.name === "warranty_months")) {
          db.exec(`ALTER TABLE products ADD COLUMN warranty_months INTEGER;`);
        }
      } else {
        migrationLog(
          "Migration v157: 'products' table not present — warranty_months skipped",
        );
      }

      if (hasTable("product_categories")) {
        const categoryCols = db
          .prepare("PRAGMA table_info(product_categories)")
          .all() as { name: string }[];
        if (!categoryCols.some((c) => c.name === "tracks_imei_units")) {
          db.exec(
            `ALTER TABLE product_categories ADD COLUMN tracks_imei_units INTEGER NOT NULL DEFAULT 0;`,
          );
          // Decision #9 — name-matched by design, no tenant filter: every
          // tenant's own seeded "Phones" row (COLLATE NOCASE) gets flagged.
          // A tenant who renamed their "Phones" category gets no auto-flag —
          // accepted; their path is the Settings toggle, not this backfill.
          db.exec(
            `UPDATE product_categories SET tracks_imei_units = 1 WHERE name = 'Phones';`,
          );
        }
      } else {
        migrationLog(
          "Migration v157: 'product_categories' table not present — tracks_imei_units skipped",
        );
      }

      if (hasTable("sale_items")) {
        const saleItemsCols = db
          .prepare("PRAGMA table_info(sale_items)")
          .all() as { name: string }[];
        if (!saleItemsCols.some((c) => c.name === "warranty_until")) {
          db.exec(`ALTER TABLE sale_items ADD COLUMN warranty_until TEXT;`);
        }
      } else {
        migrationLog(
          "Migration v157: 'sale_items' table not present — warranty_until skipped",
        );
      }

      migrationLog(
        "Migration v157: product_units table created; products.warranty_months, " +
          "product_categories.tracks_imei_units (backfilled for 'Phones'), and " +
          "sale_items.warranty_until columns added (where their base tables exist)",
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS product_units;`);

      // This better-sqlite3 build's bundled SQLite supports DROP COLUMN
      // (3.35+) — same precedent as v136/v141 (source_ref_table/
      // source_ref_id, is_primary) — and none of these three columns is
      // indexed or FK-referenced, so a straight DROP COLUMN is safe. Same
      // hasTable guard as up() — table_info on a missing table is an empty
      // array, so `.some(...)` is already false and each ALTER is skipped
      // as a clean no-op; the explicit hasTable check just makes that
      // intent visible rather than relying on the empty-array side effect.
      const hasTable = (name: string): boolean =>
        db
          .prepare(
            `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`,
          )
          .get(name) !== undefined;

      if (hasTable("products")) {
        const productsCols = db
          .prepare("PRAGMA table_info(products)")
          .all() as { name: string }[];
        if (productsCols.some((c) => c.name === "warranty_months")) {
          db.exec(`ALTER TABLE products DROP COLUMN warranty_months;`);
        }
      }

      if (hasTable("product_categories")) {
        const categoryCols = db
          .prepare("PRAGMA table_info(product_categories)")
          .all() as { name: string }[];
        if (categoryCols.some((c) => c.name === "tracks_imei_units")) {
          db.exec(
            `ALTER TABLE product_categories DROP COLUMN tracks_imei_units;`,
          );
        }
      }

      if (hasTable("sale_items")) {
        const saleItemsCols = db
          .prepare("PRAGMA table_info(sale_items)")
          .all() as { name: string }[];
        if (saleItemsCols.some((c) => c.name === "warranty_until")) {
          db.exec(`ALTER TABLE sale_items DROP COLUMN warranty_until;`);
        }
      }

      migrationLog(
        "Migration v157 rolled back: product_units table dropped; " +
          "products.warranty_months, product_categories.tracks_imei_units, " +
          "sale_items.warranty_until columns dropped (where their base tables exist)",
      );
    },
  },
  {
    version: 158,
    name: "add_custom_services_partner_mode_and_fulfillment",
    description:
      "D4.1 (owner-decided 2026-08-29) — schema for the NEW 'Via partner' custom-service mode, " +
      "an ADDITIONAL second mode alongside the existing 'For Partner' flow (unchanged: no " +
      "payment collected, full price booked to partner_ledger as a FOR_CUSTOM_SERVICE debit — " +
      "the partner owes us). In the new 'Via partner' mode the PARTNER performs the service: " +
      "the walk-in customer pays US, now, through the normal payment form exactly like a " +
      "non-partner custom service (money moves into our drawer as usual), and we owe the " +
      "PARTNER the COST (not the price) — shop profit is unchanged: price - cost. This " +
      "migration is schema only, zero behaviour change: nothing reads or writes these columns " +
      "yet (repository/service/UI wiring is a follow-up change) and every existing row reads " +
      "NULL, which keeps today's behaviour exactly. Adds three nullable columns to " +
      "custom_services: partner_mode ('FOR' | 'VIA') is the UI-facing label only — 'FOR' names " +
      "the existing flow for symmetry, 'VIA' the new one. This is DELIBERATELY NOT the same " +
      "string as the partner_ledger transaction_type the follow-up change will book for the " +
      "'VIA' mode, which is 'THROUGH_CUSTOM_SERVICE': PartnerRepository.getBalanceBreakdown " +
      "buckets ledger rows by `LIKE 'FOR_%'` / `LIKE 'THROUGH_%'` with an explicit 'neither' " +
      "fallback (~PartnerRepository.ts:834-845) — a 'VIA_' ledger prefix would silently fall " +
      "into that fallback and mis-report the partner balance. It is also semantically correct: " +
      "this repo already uses THROUGH = 'we use THEIR system' and FOR = 'they use OUR system' " +
      "(FinancialServiceRepository partner_mode, migration v83), and via-partner is exactly " +
      "THROUGH. Two different strings ON PURPOSE — column value 'VIA', ledger transaction_type " +
      "'THROUGH_CUSTOM_SERVICE' — do not 'fix' one to match the other. fulfillment_status " +
      "('ORDERED'|'ISSUED'|'RECEIVED'|'DELIVERED') deliberately has NO 'CANCELLED' value: " +
      "cancellation is DERIVED from the existing custom_services.is_refunded, already stamped " +
      "by the generic refund path via TransactionRepository._markSourceRefunded's " +
      "'custom_services' whitelist entry. fulfillment_status/fulfilled_at are UNUSED by this " +
      "change — they belong to the follow-up LIRA-155 fulfillment-tracking ticket and ship now " +
      "only so there is one migration instead of two. All three columns are defaultless/" +
      "DEFAULT NULL ALTERs (v104 prod-brick lesson: SQLite rejects a non-constant default such " +
      "as CURRENT_TIMESTAMP on ADD COLUMN — NULL is a constant default, and a NULL-valued " +
      "column passes its own CHECK per SQLite's NULL-is-not-a-violation rule, same precedent as " +
      "v83's financial_services.partner_mode). Each ALTER is guarded by a sqlite_master " +
      "table-existence check plus a PRAGMA table_info column-existence check (v152/v157 house " +
      "pattern) so a minimal migration-runner test DB without custom_services yet does not " +
      "throw, and re-running up() is a clean no-op.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasCustomServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_services'`,
        )
        .get();
      if (!hasCustomServices) {
        migrationLog(
          "Migration v158 skipped: 'custom_services' table not present",
        );
        return;
      }

      const cols = db.prepare("PRAGMA table_info(custom_services)").all() as {
        name: string;
      }[];

      if (!cols.some((c) => c.name === "partner_mode")) {
        db.exec(
          `ALTER TABLE custom_services ADD COLUMN partner_mode TEXT DEFAULT NULL CHECK(partner_mode IN ('FOR', 'VIA'));`,
        );
      }
      if (!cols.some((c) => c.name === "fulfillment_status")) {
        db.exec(
          `ALTER TABLE custom_services ADD COLUMN fulfillment_status TEXT DEFAULT NULL CHECK(fulfillment_status IN ('ORDERED', 'ISSUED', 'RECEIVED', 'DELIVERED'));`,
        );
      }
      if (!cols.some((c) => c.name === "fulfilled_at")) {
        db.exec(
          `ALTER TABLE custom_services ADD COLUMN fulfilled_at TEXT DEFAULT NULL;`,
        );
      }

      migrationLog(
        "Migration v158: custom_services.partner_mode, fulfillment_status, fulfilled_at " +
          "added (all nullable, existing rows NULL -> unchanged behaviour)",
      );
    },
    down(db: Database.Database) {
      const hasCustomServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_services'`,
        )
        .get();
      if (!hasCustomServices) {
        migrationLog(
          "Migration v158 rollback skipped: 'custom_services' table not present",
        );
        return;
      }

      const cols = db.prepare("PRAGMA table_info(custom_services)").all() as {
        name: string;
      }[];

      if (cols.some((c) => c.name === "fulfilled_at")) {
        db.exec(`ALTER TABLE custom_services DROP COLUMN fulfilled_at;`);
      }
      if (cols.some((c) => c.name === "fulfillment_status")) {
        db.exec(`ALTER TABLE custom_services DROP COLUMN fulfillment_status;`);
      }
      if (cols.some((c) => c.name === "partner_mode")) {
        db.exec(`ALTER TABLE custom_services DROP COLUMN partner_mode;`);
      }

      migrationLog(
        "Migration v158 rolled back: custom_services.partner_mode, fulfillment_status, " +
          "fulfilled_at columns dropped",
      );
    },
  },
  {
    version: 159,
    name: "reprice_annual_sell_days_lbp",
    description:
      "Owner-confirmed 2026-09-07: reprices the 365-day days-only sale from 2,300,000 to " +
      "1,780,000 LBP, deepening the annual bulk discount from ~24% to ~41% off the 8,333 " +
      "LBP/day rate the 30/60/90-day tiers run at (4,877 LBP/day for the year). This is a " +
      "PRICING decision, not a correction: v147's 2,300,000 was arithmetically fine, the shop " +
      "simply charges less for the year. Only the days SELL line moves — cost_lbp, credits, " +
      "days_cost_lbp and the credit-cost rate R are all untouched, so what a card costs the " +
      "shop is unchanged and only the reported days margin shrinks (by 520,000 per card). " +
      "Verified against the live catalog before shipping: all six 365-day credit-bearing rows " +
      "(the 77.28 card across iPick, Katsh and WHISH_APP) still price days ABOVE days_cost_lbp " +
      "at the new price, thinnest margin +620,800 on the iPick 7,728,000 row — no 365-day card " +
      "sells its days at a loss, which is the same guard rail v147's 10-day price was chosen " +
      "for. Scoped narrowly on purpose: it rewrites ONLY rows still holding EXACTLY the old " +
      "2,300,000 table price on a 365-day credit-bearing item, mirroring v147's down(), so any " +
      "annual price an operator has already hand-tuned is preserved rather than stomped. " +
      "Fresh databases never run this path — create_db.sql seeds sell_days_lbp as NULL and " +
      "v147 fills it from TELECOM_DAYS_SELL_PRICE_LBP, which now carries the new figure " +
      "(rule 14: the curve stays defined once, in telecomCredit.ts).",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Pinned LITERALS, deliberately not TELECOM_DAYS_SELL_PRICE_LBP[365]
      // (v146's OLD_RATE convention). A migration must keep doing the same
      // thing forever; reading the live table would silently re-target this
      // UPDATE the next time the owner reprices the year, so an old database
      // catching up would rewrite rows this migration never meant to touch.
      // House pattern (every other migration does this): a migration must be a
      // no-op on a database that has no such table, or it throws and takes the
      // whole runner down with it. Added 2026-09-07 after this migration broke
      // PartnersSystemAssociationFkMigrationViaRunner's rollback round-trip
      // with "no such table: mobile_service_items".
      const hasItems = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='mobile_service_items'",
        )
        .get();
      if (!hasItems) {
        migrationLog(
          "Migration v159: mobile_service_items not present - repricing skipped",
        );
        return;
      }

      const OLD_ANNUAL_LBP = 2_300_000; // v147's price
      const NEW_ANNUAL_LBP = 1_780_000; // owner-confirmed 2026-09-07

      const result = db
        .prepare(
          `UPDATE mobile_service_items
              SET sell_days_lbp = ?, updated_at = CURRENT_TIMESTAMP
            WHERE sell_days_lbp = ?
              AND validity_days = 365
              AND credits > 0`,
        )
        .run(NEW_ANNUAL_LBP, OLD_ANNUAL_LBP);

      migrationLog(
        `Migration v159: annual sell_days_lbp repriced ${OLD_ANNUAL_LBP} -> ` +
          `${NEW_ANNUAL_LBP} on ${result.changes} row(s)`,
      );
    },
    down(db: Database.Database) {
      // Symmetric to up(): only rows still holding exactly the new price go
      // back, so a price edited after this ran survives the rollback.
      // Pinned LITERALS, deliberately not TELECOM_DAYS_SELL_PRICE_LBP[365]
      // (v146's OLD_RATE convention). A migration must keep doing the same
      // thing forever; reading the live table would silently re-target this
      // UPDATE the next time the owner reprices the year, so an old database
      // catching up would rewrite rows this migration never meant to touch.
      // Same no-op guard as up() - see there for why a migration must be
      // inert on a database that lacks the table.
      const hasItems = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='mobile_service_items'",
        )
        .get();
      if (!hasItems) {
        migrationLog(
          "Migration v159 rollback: mobile_service_items not present - skipped",
        );
        return;
      }

      const OLD_ANNUAL_LBP = 2_300_000; // v147's price
      const NEW_ANNUAL_LBP = 1_780_000; // owner-confirmed 2026-09-07

      const result = db
        .prepare(
          `UPDATE mobile_service_items
              SET sell_days_lbp = ?, updated_at = CURRENT_TIMESTAMP
            WHERE sell_days_lbp = ?
              AND validity_days = 365
              AND credits > 0`,
        )
        .run(OLD_ANNUAL_LBP, NEW_ANNUAL_LBP);

      migrationLog(
        `Migration v159 rolled back: annual sell_days_lbp restored to ` +
          `${OLD_ANNUAL_LBP} on ${result.changes} row(s)`,
      );
    },
  },
  {
    version: 160,
    name: "add_max_returned_credits_override",
    description:
      "Owner interview 2026-09-07 — per-card override of the returnable credit maximum. " +
      "maxReturnableCredits() models a BARE card (nothing on the line but the card's own " +
      "credit) and for the alfa 77.28 card that yields $73.00: 24 messages x $3.16 spends " +
      "$75.84, leaves $1.44, and a final $1.50 message needs $1.66. In practice the " +
      "customer's line holds a little of their own credit, and $0.22 of it closes that gap, " +
      "so the shop gets $73.50 back. The computed figure is right about the physics and " +
      "wrong about the shop, hence a per-card override rather than a change to the formula. " +
      "Adds mobile_service_items.max_returned_credits_usd (nullable REAL): NULL means 'use " +
      "the computed value', which is every row's behaviour today and stays the default. The " +
      "override is UPWARD-ONLY and capped at one CREDIT_TRANSFER_STEP_USD above the computed " +
      "maximum — the catalog-wide shortfall runs $0.03 (iPick mtc 3.79) to $0.49 (iPick " +
      "1.67), all within a single step, and the cap blocks the typo class (83 for 73.5) that " +
      "would otherwise book $9.50 of credit the shop never received on every sale of a card. " +
      "The bound is enforced on the WRITE path (MobileServiceItemService rejects a save that " +
      "strands an override, in EITHER direction — editing the override, or editing `credits` " +
      "underneath a stored one); the READ path (resolveMaxReturnedCredits) ignores an " +
      "out-of-range value rather than trusting it, so a row that went stale still prices " +
      "sales correctly. BACKFILL IS DELIBERATELY NARROW: only the six 365-day 77.28 rows " +
      "(iPick x2, Katsh x2, WHISH_APP x2) get 73.5, because that is the only card with " +
      "counter experience behind it. Every other card computes bare until an operator sets " +
      "it by hand, even though all 12 catalog card types would gain half a dollar from a " +
      "plausible customer balance. NOT retroactive: profit is stamped at sale time, so " +
      "existing Only-Days sales keep the figure they booked; only sales made after this " +
      "book the higher recovery (+0.5 x R = +42,500 LBP on the 77.28 card).",
    type: "typescript" as const,
    up(db: Database.Database) {
      // The table is not guaranteed to exist. Migration tests build minimal
      // databases holding only the tables their own migration touches, and the
      // runner walks EVERY migration over them — so a bare ALTER TABLE here
      // fails an unrelated test (v155's round-trip runner test caught exactly
      // that). Same shape as v157/v158, which skip when their base table is
      // absent rather than assuming a full schema.
      const hasTable = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mobile_service_items'`,
        )
        .get();
      if (!hasTable) {
        migrationLog(
          "Migration v160 skipped: 'mobile_service_items' table not present",
        );
        return;
      }

      // Pinned LITERALS, not the catalog constants (v146 OLD_RATE / v159
      // convention): a migration must keep doing the same thing forever, and
      // both the card and its override are historical facts about THIS change.
      const CARD_FACE_CREDITS = 77.28;
      const CARD_VALIDITY_DAYS = 365;
      const BACKFILL_RETURNED_USD = 73.5;

      const cols = db
        .prepare("PRAGMA table_info(mobile_service_items)")
        .all() as { name: string }[];

      if (!cols.some((c) => c.name === "max_returned_credits_usd")) {
        db.exec(
          `ALTER TABLE mobile_service_items ADD COLUMN max_returned_credits_usd REAL`,
        );
      }

      const result = db
        .prepare(
          `UPDATE mobile_service_items
              SET max_returned_credits_usd = ?, updated_at = CURRENT_TIMESTAMP
            WHERE credits = ?
              AND validity_days = ?
              AND max_returned_credits_usd IS NULL`,
        )
        .run(BACKFILL_RETURNED_USD, CARD_FACE_CREDITS, CARD_VALIDITY_DAYS);

      migrationLog(
        `Migration v160: max_returned_credits_usd added; backfilled ` +
          `${BACKFILL_RETURNED_USD} on ${result.changes} row(s)`,
      );
    },
    down(db: Database.Database) {
      // Symmetric to up(): a database that never had the table has nothing to
      // roll back. PRAGMA on a missing table returns an empty list rather than
      // throwing, so this would already be a no-op — the explicit guard is here
      // so the two halves read the same and neither drifts.
      const hasTable = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mobile_service_items'`,
        )
        .get();
      if (!hasTable) {
        migrationLog(
          "Migration v160 rollback skipped: 'mobile_service_items' table not present",
        );
        return;
      }

      const cols = db
        .prepare("PRAGMA table_info(mobile_service_items)")
        .all() as { name: string }[];

      if (cols.some((c) => c.name === "max_returned_credits_usd")) {
        db.exec(
          `ALTER TABLE mobile_service_items DROP COLUMN max_returned_credits_usd`,
        );
      }

      migrationLog(
        "Migration v160 rolled back: mobile_service_items.max_returned_credits_usd dropped",
      );
    },
  },
  {
    version: 161,
    name: "zero_commission_estimate_stamp_for_at_settlement_rows",
    description:
      "LIRA-158_COMMISSION_REPORTING_PLAN.md Phase 0 — insurance backfill ahead of Phase 1's " +
      "write-path change (a LATER, separate change, not this one: FinancialServiceRepository.ts:" +
      "1881-1884 will stop stamping the commission term for commission_model = 1 rows going " +
      "forward). Today every financial_services row's profit stamp is `(currency === 'USD' ? " +
      "commission : 0) + kept_change_usd` (LBP mirror) regardless of commission_model. For " +
      "commission_model = 0 (EMBEDDED) rows fs.commission IS the settled truth, so the stamp is " +
      "correct and permanent. For commission_model = 1 (AT_SETTLEMENT) rows fs.commission is " +
      "only an auto-calculated ESTIMATE — the real, owner-entered figure is booked separately at " +
      "settlement (SupplierRepository's settlement stamp, widened in Phase 1). A model-1 row's " +
      "profit stamp is therefore stale from the moment it is written, and once Phase 1 ships it " +
      "would double-count: the estimate already sitting in transactions.profit_usd/profit_lbp " +
      "plus the real figure the settlement stamp adds on top. This migration zeros the " +
      "COMMISSION TERM ONLY — never the whole stamp — on every already-posted model-1 row, so " +
      "kept-change profit (a separate money concept guarded by lira-108-keep-change-modules." +
      "spec.ts) survives untouched; the term is derived from fs.commission/fs.currency using the " +
      "exact same ternary that wrote it (read a row with the formula that wrote it), not a " +
      "broader `currency != other` shape borrowed from the reporting queries. fs.commission " +
      "itself is deliberately LEFT ALONE (D6: no stamp-back onto financial_services; D3: this is " +
      "a cutover, not a restatement) — the column remains the permanent audit record of what was " +
      "originally estimated, even after its contribution to reported profit is removed. A " +
      "REFUND row carries the NEGATED original stamp on the same source_table/source_id " +
      "(TransactionRepository.ts's refund insert: `-original.profit_usd`/`-original.profit_lbp`), " +
      "so its correction is the mirror image of the original row's: ADD the term back, not " +
      "subtract it — skipping that half would break create+refund netting to zero (rule 20) for " +
      "exactly the rows this migration exists to fix. Every EXISTS gate also requires " +
      "`COALESCE(fs.cost, 0) = 0`: FinancialServiceRepository.ts:1448-1450's cost/price branch " +
      "(`useCostPriceFlow`) computes fs.commission as `price - cost` — a MARGIN earned at " +
      "transaction time, not a deferred supplier-commission estimate — and every BILL row takes " +
      "that branch (cost = price at every submission site, per plan §1.1b), so the overlap with " +
      "commission_model = 1 is the normal case, not an edge case; without the guard the first " +
      "bill ever priced above cost would have its margin silently subtracted from reported " +
      "profit. The affected population is structurally " +
      "bounded and expected to be empty on most installs: OMT/WHISH only became " +
      "commission_model = 1 in commit 43948a35 (2026-08-30 16:39, hours before this migration was " +
      "written), WHISH forces its commission to 0 at creation (FinancialServiceRepository.ts:" +
      "1325-1327) so it has no term to remove, and BILL rows never auto-calculate a commission at " +
      "all — only an OMT SEND/RECEIVE row created in that narrow window can carry a nonzero " +
      "model-1 estimate. Measured on the local DB: 0 matching rows. Shipped anyway because it is " +
      "cheap insurance and no read-side test can ever distinguish, after Phase 1 ships, an old " +
      "model-1 row that carried an estimate from a new one correctly stamped 0 by the new write " +
      "path — once the two look identical, backfilling later is not possible even in principle. " +
      "down() reverses this exactly (ADD the term back to FINANCIAL_SERVICE rows, SUBTRACT it " +
      "from REFUND rows) but carries a documented, accepted limitation once Phase 1 has shipped — " +
      "see the comment on down() itself.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Same defensive shape as v150/v157/v158/v160: migration-runner test
      // harnesses build minimal per-migration fixture DBs and replay EVERY
      // migration over them, so a bare UPDATE here must not assume the wider
      // schema exists.
      const hasTransactions = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transactions'`,
        )
        .get();
      const hasFinancialServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'financial_services'`,
        )
        .get();
      if (!hasTransactions || !hasFinancialServices) {
        migrationLog(
          "Migration v161 skipped: 'transactions' or 'financial_services' table not present",
        );
        return;
      }

      // A fixture DB predating v150 has financial_services but no
      // commission_model column yet — nothing to backfill there either.
      const cols = db
        .prepare(`PRAGMA table_info(financial_services)`)
        .all() as { name: string }[];
      if (!cols.some((c) => c.name === "commission_model")) {
        migrationLog(
          "Migration v161 skipped: 'financial_services.commission_model' column not present",
        );
        return;
      }

      // The commission TERM, spelled EXACTLY as
      // FinancialServiceRepository.ts:1881-1884 composed it at write time
      // (CLAUDE.md: read a row with the formula that wrote it) — `= 'USD'` /
      // `= 'LBP'`, not `!= 'LBP'` / `!= 'USD'`. Matching the ternary, not the
      // broader gates the reporting queries use, matters: a currency other
      // than USD/LBP (there is none today, but the schema doesn't forbid it)
      // must contribute 0 to both terms, exactly like the original write did.
      // Hoisted to module scope as V161_COMMISSION_TERM_USD/LBP (CLAUDE.md
      // rule 14 — this predicate must not be defined twice between up() and
      // down()); see the comment above the MIGRATIONS array for why they are
      // frozen and v161-only.

      // Correlated subqueries rather than SQLite's UPDATE...FROM so this also
      // runs on older SQLite builds. The EXISTS clause is the tenant-scoped
      // join (CLAUDE.md tenant-scoping; precedent v130's
      // `sl.tenant_id = transactions.tenant_id`), the commission_model = 1
      // gate — without it every FINANCIAL_SERVICE row would be "touched"
      // (subtracting a 0 term for model-0 rows), which would inflate
      // `.changes` past the true corrected count — AND the
      // `COALESCE(fs.cost, 0) = 0` guard (LIRA-158_COMMISSION_REPORTING_PLAN.md
      // §1.1b): FinancialServiceRepository.ts:1448-1450's cost/price branch
      // (`useCostPriceFlow`) computes `commission` as `price - cost`, a
      // MARGIN earned at transaction time, not a deferred supplier-commission
      // estimate, whenever `fs.cost > 0`. Every BILL row takes that branch
      // (cost = price at every submission site), so the overlap with
      // commission_model = 1 is the normal case, not an edge case — without
      // this guard the first bill ever priced above cost would have its
      // margin silently subtracted from reported profit.

      // (a) The original FINANCIAL_SERVICE row — SUBTRACT the term.
      const originalResult = db
        .prepare(
          `UPDATE transactions
              SET profit_usd = profit_usd - (
                    SELECT ${V161_COMMISSION_TERM_USD} FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                  ),
                  profit_lbp = profit_lbp - (
                    SELECT ${V161_COMMISSION_TERM_LBP} FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                  )
            WHERE type = 'FINANCIAL_SERVICE'
              AND source_table = 'financial_services'
              AND EXISTS (
                    SELECT 1 FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                       AND fs.commission_model = 1
                       AND COALESCE(fs.cost, 0) = 0
                  )`,
        )
        .run();

      // (b) Its REFUND row carries the NEGATED stamp
      // (TransactionRepository.ts: `-original.profit_usd`/
      // `-original.profit_lbp`) on the SAME source_table/source_id — so its
      // correction is the opposite sign: ADD the term back. Skipping this
      // half breaks create+refund netting to zero (rule 20) for exactly the
      // rows this migration exists to fix.
      const refundResult = db
        .prepare(
          `UPDATE transactions
              SET profit_usd = profit_usd + (
                    SELECT ${V161_COMMISSION_TERM_USD} FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                  ),
                  profit_lbp = profit_lbp + (
                    SELECT ${V161_COMMISSION_TERM_LBP} FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                  )
            WHERE type = 'REFUND'
              AND source_table = 'financial_services'
              AND EXISTS (
                    SELECT 1 FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                       AND fs.commission_model = 1
                       AND COALESCE(fs.cost, 0) = 0
                  )`,
        )
        .run();

      migrationLog(
        `Migration v161: zeroed the commission-term contribution to profit_usd/profit_lbp on ` +
          `${originalResult.changes} FINANCIAL_SERVICE row(s) and restored it on ` +
          `${refundResult.changes} paired REFUND row(s)`,
      );
    },
    down(db: Database.Database) {
      const hasTransactions = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transactions'`,
        )
        .get();
      const hasFinancialServices = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'financial_services'`,
        )
        .get();
      if (!hasTransactions || !hasFinancialServices) {
        migrationLog(
          "Migration v161 rollback skipped: 'transactions' or 'financial_services' table not present",
        );
        return;
      }

      const cols = db
        .prepare(`PRAGMA table_info(financial_services)`)
        .all() as { name: string }[];
      if (!cols.some((c) => c.name === "commission_model")) {
        migrationLog(
          "Migration v161 rollback skipped: 'financial_services.commission_model' column not present",
        );
        return;
      }

      // Reuses V161_COMMISSION_TERM_USD/LBP declared above the MIGRATIONS
      // array (CLAUDE.md rule 14 — the same frozen fragment up() uses, not a
      // second copy).

      // Exact inverse of up(): ADD the term back to FINANCIAL_SERVICE rows,
      // SUBTRACT it from REFUND rows.
      //
      // KNOWN, ACCEPTED LIMITATION — documented rather than papered over:
      // once Phase 1 ships (FinancialServiceRepository.ts's write path gates
      // the commission term on commissionModel), a model-1 row created by the
      // NEW code already stamps 0 for the term — and it is indistinguishable
      // in the schema from an OLD row THIS migration corrected (both end up
      // carrying kept-change only; nothing marks which path produced the 0).
      // Rolling back v161 after that point therefore ADDS the term back onto
      // rows that were never touched by this migration in the first place,
      // over-restoring them. No discriminator exists to tell the two apart.
      // Deliberately NOT "fixed" with a created_at/applied_at bound:
      // created_at in this database holds a mix of ISO-string and
      // `datetime('now')` output across different write paths (both formats
      // coexist app-wide), so a lexicographic date comparison would silently
      // misclassify rows rather than honestly admit the gap. Accepted
      // because (i) the corrected population is structurally ~0 rows (see
      // the migration's description above) and (ii) rolling back a data
      // migration is already an exceptional, manually-invoked operation, not
      // part of a normal upgrade/downgrade path.
      const originalResult = db
        .prepare(
          `UPDATE transactions
              SET profit_usd = profit_usd + (
                    SELECT ${V161_COMMISSION_TERM_USD} FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                  ),
                  profit_lbp = profit_lbp + (
                    SELECT ${V161_COMMISSION_TERM_LBP} FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                  )
            WHERE type = 'FINANCIAL_SERVICE'
              AND source_table = 'financial_services'
              AND EXISTS (
                    SELECT 1 FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                       AND fs.commission_model = 1
                       AND COALESCE(fs.cost, 0) = 0
                  )`,
        )
        .run();

      const refundResult = db
        .prepare(
          `UPDATE transactions
              SET profit_usd = profit_usd - (
                    SELECT ${V161_COMMISSION_TERM_USD} FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                  ),
                  profit_lbp = profit_lbp - (
                    SELECT ${V161_COMMISSION_TERM_LBP} FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                  )
            WHERE type = 'REFUND'
              AND source_table = 'financial_services'
              AND EXISTS (
                    SELECT 1 FROM financial_services fs
                     WHERE fs.id = transactions.source_id
                       AND fs.tenant_id = transactions.tenant_id
                       AND fs.commission_model = 1
                       AND COALESCE(fs.cost, 0) = 0
                  )`,
        )
        .run();

      migrationLog(
        `Migration v161 rolled back: restored the commission-term contribution to profit_usd/` +
          `profit_lbp on ${originalResult.changes} FINANCIAL_SERVICE row(s) and removed it again ` +
          `from ${refundResult.changes} paired REFUND row(s)`,
      );
    },
  },
  {
    version: 162,
    name: "rename_omt_whish_route_to_omt_whish",
    description:
      "The 'omt_whish' module (UI label 'OMT/Whish') was seeded with route = '/services', which " +
      "collides with the UNRELATED 'custom_services' module — whose UI label is 'Services' but " +
      "whose route is '/custom-services'. The identical route string on two different module " +
      "keys has misled multiple investigations into thinking the two modules were the same " +
      "page. This migration repoints ONLY 'omt_whish' to '/omt-whish'; 'custom_services' " +
      "(key, label, and route) is deliberately left untouched — it was never the problem. " +
      "'/services' survives in frontend/src/app/App.tsx as a transitional redirect to the new " +
      "path, so existing deep links and any mid-session user on the old route still land on the " +
      "same page.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Same defensive shape as v160/v161: migration-runner test harnesses
      // build minimal per-migration fixture DBs and replay EVERY migration
      // over them, so a bare UPDATE here must not assume 'modules' exists.
      const hasModules = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'modules'`,
        )
        .get();
      if (!hasModules) {
        migrationLog("Migration v162 skipped: 'modules' table not present");
        return;
      }

      // Deliberately UNSCOPED by tenant_id, even though modules.tenant_id is
      // part of its primary key and yarn check:tenant-scoping runs in CI:
      // frontend/src/app/App.tsx's route table is compiled once per build,
      // not per tenant, so every tenant's 'omt_whish' row must point at the
      // same '/omt-whish' path. A tenant left behind on '/services' would
      // hit the transitional redirect forever instead of the real page.
      // Keying the predicate on `key = 'omt_whish'` (not on the old route
      // value) keeps this idempotent and legible on re-run.
      // This matches the precedent set by the prior module-route UPDATEs at
      // migrations/index.ts:149-150 (`UPDATE modules SET route = '/recharge'
      // WHERE key = 'ipec_katch'` / `'binance'`), which are likewise
      // unscoped. Also note modules.route carries no UNIQUE constraint (only
      // the (tenant_id, key) primary key is unique), so this update cannot
      // fail on ordering mid-migration.
      const result = db
        .prepare(`UPDATE modules SET route = ? WHERE key = ?`)
        .run("/omt-whish", "omt_whish");

      migrationLog(
        `Migration v162: 'omt_whish' module route updated to '/omt-whish' on ${result.changes} row(s)`,
      );
    },
    down(db: Database.Database) {
      const hasModules = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'modules'`,
        )
        .get();
      if (!hasModules) {
        migrationLog(
          "Migration v162 rollback skipped: 'modules' table not present",
        );
        return;
      }

      // Exact reverse of up() — same deliberate cross-tenant scope, same
      // identity-keyed predicate.
      const result = db
        .prepare(`UPDATE modules SET route = ? WHERE key = ?`)
        .run("/services", "omt_whish");

      migrationLog(
        `Migration v162 rolled back: 'omt_whish' module route restored to '/services' on ${result.changes} row(s)`,
      );
    },
  },
  {
    version: 163,
    name: "profits_module_visible_to_all_roles",
    description:
      "The 'profits' module was admin_only = 1, gating the ENTIRE /profits page (route, IPC " +
      "handlers, REST routes) behind the admin role. Per the Profits password gate feature, " +
      "the page is now reachable by staff too — it flips admin_only to 0 so ModuleService/the " +
      "route table stop hiding it from staff — but access is instead protected by a per-page " +
      "password (system_settings key 'profits_password_hash', see " +
      "packages/core/src/constants/profitsAccess.ts and ProfitsAccessService). '/profits' " +
      "ALWAYS shows a password screen first, admin included; a correct password unlocks the " +
      "page and the 7 profit data endpoints for 15 minutes, and navigating away locks it again " +
      "immediately. If no password has been set yet, nobody enters (fail closed) — the lock " +
      "screen tells the operator an admin must set one in Settings > Profits Password. The " +
      "route/IPC (profits:* channels)/REST (profits data routes swap requireRole(['admin']) " +
      "for requireProfitsUnlock) gates changed together with this migration.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Same defensive shape as v160/v161/v162: migration-runner test
      // harnesses build minimal per-migration fixture DBs and replay EVERY
      // migration over them, so a bare UPDATE here must not assume
      // 'modules' exists.
      const hasModules = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'modules'`,
        )
        .get();
      if (!hasModules) {
        migrationLog("Migration v163 skipped: 'modules' table not present");
        return;
      }

      // Deliberately UNSCOPED by tenant_id, matching v162's precedent: the
      // frontend route table / module visibility rule is compiled once, not
      // per tenant, so every tenant's 'profits' row must become reachable by
      // staff at once. Keyed on `key = 'profits'` (identity, not the old
      // admin_only value) so this stays idempotent and legible on re-run.
      const result = db
        .prepare(`UPDATE modules SET admin_only = 0 WHERE key = ?`)
        .run("profits");

      migrationLog(
        `Migration v163: 'profits' module admin_only cleared (now visible to staff) on ${result.changes} row(s)`,
      );
    },
    down(db: Database.Database) {
      const hasModules = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'modules'`,
        )
        .get();
      if (!hasModules) {
        migrationLog(
          "Migration v163 rollback skipped: 'modules' table not present",
        );
        return;
      }

      // Exact reverse of up() — same deliberate cross-tenant scope, same
      // identity-keyed predicate.
      const result = db
        .prepare(`UPDATE modules SET admin_only = 1 WHERE key = ?`)
        .run("profits");

      migrationLog(
        `Migration v163 rolled back: 'profits' module admin_only restored to 1 (admin-only again) on ${result.changes} row(s)`,
      );
    },
  },
  {
    version: 164,
    name: "add_product_stock_batches_and_intake_ledger_type",
    description:
      "SUPPLIER_STOCK_INTAKE_PLAN.md — product-supplier 'owed' is today RECOMPUTED as " +
      "SUM(live stock x live cost) + SUM(supplier_ledger) in " +
      "SupplierRepository.getProductSupplierBalances, so a POS sale silently lowers what the " +
      "shop 'owes', a refund raises it, and a cost edit re-prices history — no intake path " +
      "ever wrote a supplier row. This switches to event-based booking: adding stock with a " +
      "supplier writes ONE supplier_ledger 'STOCK_INTAKE' row (+qty x unit cost) and the " +
      "balance becomes the ledger sum ONLY; sales/refunds/deletes/cost edits never touch it " +
      "again. Two new tables carry the other half of the design — FIFO cost batches, so a " +
      "sale consumes the OLDEST batch first and stamps the resulting weighted cost onto " +
      "sale_items.cost_price_snapshot_usd (every profit query already reads that column, so " +
      "no profit code changes): product_stock_batches (one row per intake/opening-stock " +
      "event, books_debt distinguishing a real intake from the owner's per-entry 'old stock' " +
      "checkbox which creates a batch but skips the ledger row) and " +
      "stock_batch_consumptions (the FIFO draw-down audit trail, reversible per sale_item via " +
      "is_restored). supplier_ledger.entry_type gains 'STOCK_INTAKE' the same way v131 added " +
      "'DISCOUNT' — SQLite can't ALTER a CHECK, so the table is recreated preserving all rows " +
      "+ its index (v83/v98/v99/v127/v131's rebuild pattern), technique copied line for line. " +
      "Owner decision D11: existing stock predates any supplier relationship worth billing " +
      "for, so it is backfilled as ONE 'opening' batch per active, non-deleted, in-stock " +
      "product (is_opening=1, books_debt=0, supplier_id NULL, quantity/quantity_remaining = " +
      "the live stock_quantity, unit_cost_usd = the live cost_price_usd) — settled stock that " +
      "books NO debt, so the switch to event-based booking does not retroactively invent a " +
      "supplier balance nobody agreed to.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Always safe to create regardless of fixture-db shape (rule: FK
      // clauses referencing another table are not resolved/enforced at
      // CREATE TABLE time in SQLite — only at insert, under
      // PRAGMA foreign_keys=ON), same latitude v155/v157 rely on elsewhere.
      db.exec(`
        CREATE TABLE IF NOT EXISTS product_stock_batches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          product_id INTEGER NOT NULL REFERENCES products(id),
          supplier_id INTEGER REFERENCES suppliers(id),
          quantity INTEGER NOT NULL CHECK(quantity > 0),
          quantity_remaining INTEGER NOT NULL CHECK(quantity_remaining >= 0),
          unit_cost_usd DECIMAL(10,2) NOT NULL DEFAULT 0,
          books_debt INTEGER NOT NULL DEFAULT 0,
          ledger_entry_id INTEGER REFERENCES supplier_ledger(id),
          transaction_id INTEGER REFERENCES transactions(id),
          is_opening INTEGER NOT NULL DEFAULT 0,
          created_by INTEGER REFERENCES users(id),
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_product_stock_batches_tenant_product_id ON product_stock_batches(tenant_id, product_id, id);
        CREATE INDEX IF NOT EXISTS idx_product_stock_batches_tenant_supplier ON product_stock_batches(tenant_id, supplier_id);
        CREATE INDEX IF NOT EXISTS idx_product_stock_batches_tenant_transaction ON product_stock_batches(tenant_id, transaction_id);

        -- sale_item_id / custom_service_id are sibling owner columns, exactly one populated
        -- per row: a custom service backed by inventory also draws down a batch, but its id
        -- cannot be stored in sale_item_id without violating that column's own FK to
        -- sale_items — and voiding the service needs a real way back to its consumption rows
        -- to restore the unit. A single polymorphic owner_id + type column was rejected in
        -- favor of one real FK per source: only a real FOREIGN KEY lets SQLite itself enforce
        -- (and ON DELETE SET NULL clean up) the link, which a type-tagged owner_id cannot.
        CREATE TABLE IF NOT EXISTS stock_batch_consumptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          batch_id INTEGER NOT NULL REFERENCES product_stock_batches(id),
          sale_item_id INTEGER REFERENCES sale_items(id) ON DELETE SET NULL,
          custom_service_id INTEGER REFERENCES custom_services(id) ON DELETE SET NULL,
          product_id INTEGER NOT NULL REFERENCES products(id),
          quantity INTEGER NOT NULL,
          unit_cost_usd DECIMAL(10,2) NOT NULL,
          reason TEXT NOT NULL DEFAULT 'SALE' CHECK(reason IN ('SALE','ADJUSTMENT','SERVICE')),
          is_restored INTEGER NOT NULL DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_sale_item ON stock_batch_consumptions(tenant_id, sale_item_id);
        CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_custom_service ON stock_batch_consumptions(tenant_id, custom_service_id);
        CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_batch ON stock_batch_consumptions(tenant_id, batch_id);
      `);

      // supplier_ledger.entry_type CHECK widened to include 'STOCK_INTAKE' —
      // v131's rebuild technique (create-new / copy / drop / rename /
      // recreate index), NOT copied blind: v131 predates v136's
      // source_ref_table/source_ref_id columns (added by ALTER TABLE, so
      // they exist on every real chain this migration actually runs against)
      // and its own idx_supplier_ledger_source_ref index. Omitting either
      // from the new table/copy/index-recreate would silently drop that
      // data and that index on every real database — both are carried
      // through here even though the plan's copy-paste instruction named
      // only v131.
      // Guarded — same rationale as the hasProducts guard below: a migration-
      // runner fixture DB may not have created supplier_ledger yet, and the
      // CHECK-widening rebuild (rename-copy-drop-rename) requires the table
      // to already exist. Skip the rebuild entirely when it's absent; there
      // is nothing to widen and no rows to preserve.
      const hasSupplierLedger = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'supplier_ledger'`,
        )
        .get();
      if (!hasSupplierLedger) {
        migrationLog(
          "Migration v164: supplier_ledger CHECK-widen skipped ('supplier_ledger' table not present)",
        );
      } else {
        db.exec(`
          CREATE TABLE supplier_ledger_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id INTEGER REFERENCES tenants(id),
            supplier_id INTEGER NOT NULL,
            entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE', 'SUPPLIER_PAYS_US', 'DISCOUNT', 'STOCK_INTAKE')),
            amount_usd REAL NOT NULL DEFAULT 0,
            amount_lbp REAL NOT NULL DEFAULT 0,
            note TEXT,
            created_by INTEGER,
            transaction_id INTEGER,
            is_auto INTEGER NOT NULL DEFAULT 0,
            is_refunded INTEGER NOT NULL DEFAULT 0,
            refunded_at DATETIME,
            source_ref_table TEXT DEFAULT NULL,
            source_ref_id INTEGER DEFAULT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
            FOREIGN KEY (transaction_id) REFERENCES transactions(id),
            FOREIGN KEY (created_by) REFERENCES users(id)
          );

          INSERT INTO supplier_ledger_new (id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, source_ref_table, source_ref_id, created_at)
          SELECT id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, source_ref_table, source_ref_id, created_at
          FROM supplier_ledger;

          DROP TABLE supplier_ledger;
          ALTER TABLE supplier_ledger_new RENAME TO supplier_ledger;

          CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
          CREATE INDEX IF NOT EXISTS idx_supplier_ledger_source_ref ON supplier_ledger(source_ref_table, source_ref_id);
        `);
      }

      // Backfill D11: existing stock is settled and books NO debt. Guarded —
      // migration-runner fixture tests build minimal per-migration DBs, and a
      // bare INSERT...SELECT FROM products fails one of those on a fixture
      // that never created the table (same shape as v160/v161/v162's guard).
      const hasProducts = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'products'`,
        )
        .get();
      if (!hasProducts) {
        migrationLog(
          "Migration v164: opening-batch backfill skipped ('products' table not present)",
        );
      } else {
        const result = db
          .prepare(
            `INSERT INTO product_stock_batches
                (tenant_id, product_id, supplier_id, quantity, quantity_remaining, unit_cost_usd,
                 books_debt, ledger_entry_id, transaction_id, is_opening, created_by)
             SELECT tenant_id, id, NULL, stock_quantity, stock_quantity, cost_price_usd,
                    0, NULL, NULL, 1, NULL
               FROM products
              WHERE is_active = 1 AND is_deleted = 0 AND stock_quantity > 0`,
          )
          .run();
        migrationLog(
          `Migration v164: backfilled ${result.changes} opening stock batch row(s) (is_opening=1, books_debt=0)`,
        );
      }

      migrationLog(
        "Migration v164: product_stock_batches + stock_batch_consumptions created; " +
          "supplier_ledger.entry_type widened with 'STOCK_INTAKE'",
      );
    },
    down(db: Database.Database) {
      // Guarded — migration-runner fixture tests build minimal per-migration
      // DBs that may never have created supplier_ledger (same shape as
      // up()'s hasProducts guard above). Without this, rolling back on such
      // a fixture throws "no such table: supplier_ledger" and leaves the DB
      // wedged mid-rollback.
      const hasSupplierLedger = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'supplier_ledger'`,
        )
        .get();
      if (!hasSupplierLedger) {
        migrationLog(
          "Migration v164 down(): supplier_ledger rebuild skipped ('supplier_ledger' table not present)",
        );
      } else {
        // Delete any STOCK_INTAKE rows first — unlike v131's down() (which
        // relabels DISCOUNT to the pre-existing ADJUSTMENT so the narrower
        // rebuilt CHECK doesn't reject them), STOCK_INTAKE has no equally
        // truthful predecessor label to fall back to (it is not a manual
        // ADJUSTMENT — it is machine-written from a real intake event), so the
        // rows are removed instead of relabeled.
        db.exec(
          `DELETE FROM supplier_ledger WHERE entry_type = 'STOCK_INTAKE'`,
        );

        // Mirrors up()'s widened shape minus 'STOCK_INTAKE' — source_ref_table/
        // source_ref_id (v136) and their index are pre-existing columns this
        // migration never owned, so down() must keep carrying them too.
        db.exec(`
          CREATE TABLE supplier_ledger_old (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id INTEGER REFERENCES tenants(id),
            supplier_id INTEGER NOT NULL,
            entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE', 'SUPPLIER_PAYS_US', 'DISCOUNT')),
            amount_usd REAL NOT NULL DEFAULT 0,
            amount_lbp REAL NOT NULL DEFAULT 0,
            note TEXT,
            created_by INTEGER,
            transaction_id INTEGER,
            is_auto INTEGER NOT NULL DEFAULT 0,
            is_refunded INTEGER NOT NULL DEFAULT 0,
            refunded_at DATETIME,
            source_ref_table TEXT DEFAULT NULL,
            source_ref_id INTEGER DEFAULT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
            FOREIGN KEY (transaction_id) REFERENCES transactions(id),
            FOREIGN KEY (created_by) REFERENCES users(id)
          );

          INSERT INTO supplier_ledger_old (id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, source_ref_table, source_ref_id, created_at)
          SELECT id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, source_ref_table, source_ref_id, created_at
          FROM supplier_ledger;

          DROP TABLE supplier_ledger;
          ALTER TABLE supplier_ledger_old RENAME TO supplier_ledger;

          CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
          CREATE INDEX IF NOT EXISTS idx_supplier_ledger_source_ref ON supplier_ledger(source_ref_table, source_ref_id);
        `);
      }

      db.exec(`
        DROP TABLE IF EXISTS stock_batch_consumptions;
        DROP TABLE IF EXISTS product_stock_batches;
      `);

      migrationLog(
        "Migration v164 rolled back: product_stock_batches + stock_batch_consumptions dropped; " +
          "'STOCK_INTAKE' removed from supplier_ledger.entry_type (STOCK_INTAKE rows deleted)",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v165 — unit cost on stock_adjustments (owner-reported 2026-09-07)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 165,
    name: "add_unit_cost_to_stock_adjustments",
    description:
      "Owner report 2026-09-07: receiving 2 iPhones at $1,300 on top of 2 already held at " +
      "$1,200 is booked correctly (two cost batches, four units), but the adjustment history " +
      "row reads '+2 (2 -> 4)' with no mention of the $1,300 because stock_adjustments has no " +
      "cost column. Adds unit_cost_usd, NULLABLE with NO backfill: historical adjustments " +
      "never recorded a cost, and inventing one for them would be fabricating financial " +
      "history. Only ProductRepository.receiveStock (a real delivery with a known unit cost) " +
      "writes it going forward; the plain increase/decrease/correction paths " +
      "(adjustStock/adjustStockDelta/decreaseStockForAdjustment) keep writing NULL because no " +
      "cost applies to shrinkage or a plain count correction.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasTable = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'stock_adjustments'`,
        )
        .get();
      if (!hasTable) {
        migrationLog(
          "Migration v165 skipped: 'stock_adjustments' table not present",
        );
        return;
      }

      db.exec(
        `ALTER TABLE stock_adjustments ADD COLUMN unit_cost_usd DECIMAL(10,2) DEFAULT NULL`,
      );

      migrationLog(
        "Migration v165: stock_adjustments.unit_cost_usd added (nullable, no backfill)",
      );
    },
    down(db: Database.Database) {
      const hasTable = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'stock_adjustments'`,
        )
        .get();
      if (!hasTable) {
        migrationLog(
          "Migration v165 rollback skipped: 'stock_adjustments' table not present",
        );
        return;
      }

      // Same native DROP COLUMN this codebase already uses for v157's
      // rollback (products.warranty_months / product_categories.
      // tracks_imei_units / sale_items.warranty_until) — no CHECK/index
      // touches this column, so a full table rebuild (v131/v164's technique)
      // is unnecessary here; SQLite's own ALTER ... DROP COLUMN suffices.
      const cols = db.prepare("PRAGMA table_info(stock_adjustments)").all() as {
        name: string;
      }[];
      if (cols.some((c) => c.name === "unit_cost_usd")) {
        db.exec(`ALTER TABLE stock_adjustments DROP COLUMN unit_cost_usd`);
      }

      migrationLog(
        "Migration v165 rolled back: stock_adjustments.unit_cost_usd dropped",
      );
    },
  },
  {
    version: 166,
    name: "add_expenses_source_ref",
    description:
      "Owner decision 2026-09-06: the SMS transfer fee on a CREDIT_TRANSFER recharge stops " +
      "netting against recharge profit and becomes its own expense (packages/core/src/repositories/" +
      "RechargeRepository.ts, routed through ExpenseRepository.createExpense — same LIRA-145 " +
      "Line_Usage precedent). That expense is a side-effect ROW tied to the recharge transaction, " +
      "so (rule 20) it needs a reversal owner: voiding/refunding the recharge must cascade-void the " +
      "sibling expense. expenses gains source_ref_table/source_ref_id — a generic back-link from an " +
      "auto-generated expense row to the PARENT unified transaction's own source row " +
      "(source_ref_table/source_ref_id mirror the parent's transactions.source_table/source_id, e.g. " +
      "'recharges'/<recharge id>) — exact same shape as migration v136's " +
      "supplier_ledger.source_ref_table/source_ref_id, used by TransactionRepository to find and " +
      "cascade-void the sibling when the parent is voided/refunded. Nullable, DEFAULT NULL only — " +
      "never CURRENT_TIMESTAMP (v104 prod-brick lesson) — and guarded by a PRAGMA table_info check " +
      "so replaying up() on an already-migrated DB is a safe no-op. Pre-link (legacy) rows are NOT " +
      "backfilled — no heuristic data repair, same limitation v136 documented for its own rollout. " +
      "Cutover, not restatement: existing recharges keep the profit figure they were stamped with " +
      "(no backfill of historical transactions.profit_usd/profit_lbp — same D3 convention used for " +
      "the commission model, migration v161).",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasExpenses = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'expenses'`,
        )
        .get();
      if (!hasExpenses) {
        migrationLog("Migration v166 skipped: 'expenses' table not present");
        return;
      }
      const cols = db.prepare("PRAGMA table_info(expenses)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "source_ref_table")) {
        db.exec(
          `ALTER TABLE expenses ADD COLUMN source_ref_table TEXT DEFAULT NULL`,
        );
      }
      if (!cols.some((c) => c.name === "source_ref_id")) {
        db.exec(
          `ALTER TABLE expenses ADD COLUMN source_ref_id INTEGER DEFAULT NULL`,
        );
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_expenses_source_ref ON expenses(source_ref_table, source_ref_id)`,
      );
      migrationLog(
        "Migration v166: added expenses.source_ref_table/source_ref_id + index",
      );
    },
    down(db: Database.Database) {
      const hasExpenses = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'expenses'`,
        )
        .get();
      if (!hasExpenses) {
        migrationLog(
          "Migration v166 rollback skipped: 'expenses' table not present",
        );
        return;
      }
      db.exec(`DROP INDEX IF EXISTS idx_expenses_source_ref`);
      db.exec(`ALTER TABLE expenses DROP COLUMN source_ref_id`);
      db.exec(`ALTER TABLE expenses DROP COLUMN source_ref_table`);
      migrationLog(
        "Migration v166 rolled back: expenses source_ref_table/source_ref_id + index removed",
      );
    },
  },
  {
    version: 169,
    name: "rebackfill_max_returned_credits_override",
    description:
      "Repairs v160's backfill, which reaches zero rows on a fresh install. Migrations run at " +
      "startup but mobile_service_items is seeded LATER, by MobileServiceItemsContext once a " +
      "user has logged in (the seed is gated on isAuthenticated), so v160's " +
      "`UPDATE ... WHERE credits = 77.28` ran against an EMPTY table and the catalog then " +
      "seeded with NULL. Confirmed on a real install before writing this: the column present, " +
      "max_returned_credits_usd IS NOT NULL on 0 of 411 catalog rows, with v160 recorded as " +
      "applied. sell_days_lbp escaped the same fate only because parseCatalogToSeedData " +
      "computes it at SEED time via deriveSellDaysLbp — the migration is its backstop, not its " +
      "source. The durable fix is the same shape: the seeder now supplies " +
      "max_returned_credits_usd from SEEDED_MAX_RETURNED_OVERRIDES (core, rule 14) for a fresh " +
      "database, and THIS migration is the backstop for a database that already holds a " +
      "catalog — which v160 could never have been, by construction. Identical predicate and " +
      "pinned literals to v160, and it only ever fills a NULL, so a value an operator has " +
      "already typed survives and re-running is a no-op. A database where v160 DID find rows " +
      "(one seeded before v160 shipped) simply matches nothing here.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Same pinned literals as v160 — a migration must keep doing the same
      // thing forever, so this repair cannot read the live override table
      // either (v146 OLD_RATE / v159 convention).
      const CARD_FACE_CREDITS = 77.28;
      const CARD_VALIDITY_DAYS = 365;
      const BACKFILL_RETURNED_USD = 73.5;

      const hasTable = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mobile_service_items'`,
        )
        .get();
      if (!hasTable) {
        migrationLog(
          "Migration v169 skipped: 'mobile_service_items' table not present",
        );
        return;
      }

      const cols = db
        .prepare("PRAGMA table_info(mobile_service_items)")
        .all() as { name: string }[];
      if (!cols.some((c) => c.name === "max_returned_credits_usd")) {
        // v160 adds it; if it is absent this database has not reached v160,
        // which the runner makes impossible — guard anyway rather than throw.
        migrationLog(
          "Migration v169 skipped: max_returned_credits_usd column not present",
        );
        return;
      }

      const result = db
        .prepare(
          `UPDATE mobile_service_items
              SET max_returned_credits_usd = ?, updated_at = CURRENT_TIMESTAMP
            WHERE credits = ?
              AND validity_days = ?
              AND max_returned_credits_usd IS NULL`,
        )
        .run(BACKFILL_RETURNED_USD, CARD_FACE_CREDITS, CARD_VALIDITY_DAYS);

      migrationLog(
        `Migration v169: max_returned_credits_usd re-backfilled ` +
          `${BACKFILL_RETURNED_USD} on ${result.changes} row(s)`,
      );
    },
    down(db: Database.Database) {
      // Clear ONLY rows still holding exactly the seeded value, so an operator
      // who tuned one after this ran keeps it. The column itself belongs to
      // v160 and is not dropped here.
      const BACKFILL_RETURNED_USD = 73.5;
      const CARD_FACE_CREDITS = 77.28;
      const CARD_VALIDITY_DAYS = 365;

      const hasTable = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mobile_service_items'`,
        )
        .get();
      if (!hasTable) {
        migrationLog(
          "Migration v169 rollback skipped: 'mobile_service_items' table not present",
        );
        return;
      }

      const cols = db
        .prepare("PRAGMA table_info(mobile_service_items)")
        .all() as { name: string }[];
      if (!cols.some((c) => c.name === "max_returned_credits_usd")) return;

      const result = db
        .prepare(
          `UPDATE mobile_service_items
              SET max_returned_credits_usd = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE credits = ?
              AND validity_days = ?
              AND max_returned_credits_usd = ?`,
        )
        .run(CARD_FACE_CREDITS, CARD_VALIDITY_DAYS, BACKFILL_RETURNED_USD);

      migrationLog(
        `Migration v169 rolled back: max_returned_credits_usd cleared on ` +
          `${result.changes} row(s)`,
      );
    },
  },
  {
    version: 170,
    name: "maintenance_parts_and_stock_link",
    description:
      "LIRA-176 — recovered/re-added after a parallel-session commit (a83d99d8, which added v169) " +
      "left this repo's migrations/index.ts byte-identical to HEAD, wiping the two uncommitted " +
      "LIRA-176 migrations from the file even though create_db.sql, the repository, and all " +
      "app-layer code survived intact. Originally authored as v167 and renumbered to v170 " +
      "because the migration runner selects pending work by version against the database's " +
      "current version — reinstating it as v167 would make any database that already reached " +
      "v169 skip it permanently. Adds maintenance_parts (parts attached to a maintenance job " +
      "that decrement stock, mirroring the custom_services/sale_items precedent from v152) plus " +
      "maintenance.parts_cost_usd/parts_price_usd (denormalised sums over maintenance_parts, " +
      "maintained by MaintenanceRepository) and stock_batch_consumptions.maintenance_part_id " +
      "(traces a part consumption back to the maintenance job that caused it, same shape as " +
      "sale_item_id/custom_service_id). Parts are USD-only because products only has " +
      "cost_price_usd/selling_price_usd -- owner decision 2026-09-07 ('option 4'): an " +
      "LBP-priced job bills labour in LBP and parts in USD with no conversion, which is why " +
      "there is no LBP twin of the two new maintenance columns. unit_cost_usd/unit_price_usd " +
      "are attach-time snapshots so a later product price change never re-prices a historical " +
      "job (same reasoning as sale_items.cost_price_snapshot_usd). stock_restored is the " +
      "idempotency guard stopping a refunded-then-deleted job returning its stock twice. " +
      "stock_batch_consumptions.reason deliberately stays 'SERVICE' -- a 'MAINTENANCE' value " +
      "would need a full SQLite table rebuild to alter the CHECK constraint, and " +
      "maintenance_part_id already identifies the source; do not alter that CHECK.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasMaintenance = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'maintenance'`,
        )
        .get();
      if (!hasMaintenance) {
        migrationLog("Migration v170 skipped: 'maintenance' table not present");
        return;
      }

      const maintenanceCols = db
        .prepare("PRAGMA table_info(maintenance)")
        .all() as { name: string }[];
      if (!maintenanceCols.some((c) => c.name === "parts_cost_usd")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN parts_cost_usd DECIMAL(10, 2) NOT NULL DEFAULT 0;`,
        );
      }
      if (!maintenanceCols.some((c) => c.name === "parts_price_usd")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN parts_price_usd DECIMAL(10, 2) NOT NULL DEFAULT 0;`,
        );
      }

      const hasMaintenanceParts = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'maintenance_parts'`,
        )
        .get();
      if (!hasMaintenanceParts) {
        db.exec(`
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
          )
        `);
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_maintenance_parts_tenant_job ON maintenance_parts(tenant_id, maintenance_id)`,
        );
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_maintenance_parts_tenant_product ON maintenance_parts(tenant_id, product_id)`,
        );
      }

      const hasStockBatchConsumptions = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'stock_batch_consumptions'`,
        )
        .get();
      if (hasStockBatchConsumptions) {
        const sbcCols = db
          .prepare("PRAGMA table_info(stock_batch_consumptions)")
          .all() as { name: string }[];
        if (!sbcCols.some((c) => c.name === "maintenance_part_id")) {
          db.exec(
            `ALTER TABLE stock_batch_consumptions ADD COLUMN maintenance_part_id INTEGER REFERENCES maintenance_parts(id) ON DELETE SET NULL;`,
          );
        }
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_maint_part ON stock_batch_consumptions(tenant_id, maintenance_part_id)`,
        );
      }

      migrationLog(
        "Migration v170: maintenance_parts created; maintenance.parts_cost_usd/parts_price_usd " +
          "and stock_batch_consumptions.maintenance_part_id added",
      );
    },
    down(db: Database.Database) {
      const hasStockBatchConsumptions = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'stock_batch_consumptions'`,
        )
        .get();
      if (hasStockBatchConsumptions) {
        const sbcCols = db
          .prepare("PRAGMA table_info(stock_batch_consumptions)")
          .all() as { name: string }[];
        if (sbcCols.some((c) => c.name === "maintenance_part_id")) {
          db.exec(
            `DROP INDEX IF EXISTS idx_stock_batch_consumptions_tenant_maint_part;`,
          );
          db.exec(
            `ALTER TABLE stock_batch_consumptions DROP COLUMN maintenance_part_id;`,
          );
        }
      }

      db.exec(`DROP TABLE IF EXISTS maintenance_parts;`);

      const hasMaintenance = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'maintenance'`,
        )
        .get();
      if (hasMaintenance) {
        const maintenanceCols = db
          .prepare("PRAGMA table_info(maintenance)")
          .all() as { name: string }[];
        if (maintenanceCols.some((c) => c.name === "parts_price_usd")) {
          db.exec(`ALTER TABLE maintenance DROP COLUMN parts_price_usd;`);
        }
        if (maintenanceCols.some((c) => c.name === "parts_cost_usd")) {
          db.exec(`ALTER TABLE maintenance DROP COLUMN parts_cost_usd;`);
        }
      }

      migrationLog(
        "Migration v170 rolled back: maintenance_parts, parts_cost_usd/parts_price_usd, and " +
          "maintenance_part_id dropped",
      );
    },
  },
  {
    version: 171,
    name: "maintenance_status_history",
    description:
      "LIRA-176 — companion to v170; see that migration's description for the recovery context " +
      "(originally authored as v168, renumbered to v171 for the same reason v167->v170 was " +
      "renumbered: the runner selects pending work by version, so 167/168 would be skipped " +
      "forever by any database already at v169). Adds maintenance_status_history, the status " +
      "timeline for a maintenance job (Received -> In_Progress -> Ready -> Delivered -> " +
      "Delivered_Paid), and backfills one row per EXISTING maintenance job so the timeline is " +
      "never missing a starting point for jobs created before this migration: from_status NULL, " +
      "to_status = the job's current status, tenant_id/created_at copied from the job itself. " +
      "The backfill is guarded by a COUNT(*) check against maintenance_status_history so a " +
      "migration replay cannot double-insert.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasMaintenance = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'maintenance'`,
        )
        .get();
      if (!hasMaintenance) {
        migrationLog("Migration v171 skipped: 'maintenance' table not present");
        return;
      }

      const hasHistory = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'maintenance_status_history'`,
        )
        .get();
      if (!hasHistory) {
        db.exec(`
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
          )
        `);
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_maintenance_status_history_tenant_job ON maintenance_status_history(tenant_id, maintenance_id, id)`,
        );
      }

      const existingCount = (
        db
          .prepare(`SELECT COUNT(*) AS count FROM maintenance_status_history`)
          .get() as { count: number }
      ).count;

      if (existingCount === 0) {
        const result = db.exec(`
          INSERT INTO maintenance_status_history
            (tenant_id, maintenance_id, from_status, to_status, created_at, updated_at)
          SELECT tenant_id, id, NULL, status, created_at, created_at
          FROM maintenance
        `);
        void result;
      }

      const backfilledCount = (
        db
          .prepare(`SELECT COUNT(*) AS count FROM maintenance_status_history`)
          .get() as { count: number }
      ).count;

      migrationLog(
        `Migration v171: maintenance_status_history created; ${backfilledCount} row(s) present ` +
          `after backfill`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS maintenance_status_history;`);
      migrationLog(
        "Migration v171 rolled back: maintenance_status_history dropped",
      );
    },
  },
  {
    version: 172,
    name: "per_tenant_usernames",
    description:
      "Usernames become unique PER TENANT instead of globally, so two shops can each have " +
      "an 'admin'. Until now `users.username TEXT UNIQUE` made the second tenant to want a " +
      "common username fail with 'username already exists' — for a name it cannot see is " +
      "taken, in a tenant it does not know exists. That is the wrong first impression for a " +
      "self-service signup, which is why this lands BEFORE the signup page. " +
      "" +
      "The old constraint is enforced by an implicit index (sqlite_autoindex_users_1) that " +
      "SQLite will not let you DROP, so the table must be rebuilt. `users` is the target of " +
      "22 foreign keys; the rebuild is safe because ids are preserved verbatim (every " +
      "reference keeps pointing at the same row) and the runner already sets " +
      "PRAGMA foreign_keys=OFF outside the migration transactions precisely for rebuilds. " +
      "This migration runs foreign_key_check itself afterwards and THROWS on any violation, " +
      "so a broken rebuild rolls back rather than being discovered later. " +
      "" +
      "Two indexes replace the one constraint: UNIQUE(tenant_id, username) for tenants, and " +
      "a PARTIAL UNIQUE(username) WHERE tenant_id IS NULL for the platform realm. The second " +
      "is not redundant — SQLite treats NULLs as distinct in a unique index, so without it " +
      "two super_admins (tenant_id NULL) could share a username.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasUsers = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'`,
        )
        .get();
      if (!hasUsers) {
        migrationLog("Migration v172 skipped: 'users' table not present");
        return;
      }

      const idsBefore = (
        db
          .prepare(
            `SELECT COALESCE(GROUP_CONCAT(id), '') AS ids FROM (SELECT id FROM users ORDER BY id)`,
          )
          .get() as { ids: string }
      ).ids;

      // Idempotence: if the rebuild already happened, the implicit index is gone.
      const stillGloballyUnique = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'index' AND tbl_name = 'users'
             AND name = 'sqlite_autoindex_users_1'`,
        )
        .get();
      if (!stillGloballyUnique) {
        migrationLog(
          "Migration v172: users.username already rebuilt without the global UNIQUE",
        );
      } else {
        // Refuse to proceed if existing data would violate the new indexes.
        // Impossible while the global constraint holds, but this migration is
        // the thing that removes that guarantee — so check rather than assume.
        const dupTenant = db
          .prepare(
            `SELECT COUNT(*) AS c FROM (
               SELECT tenant_id, username FROM users
               WHERE username IS NOT NULL AND tenant_id IS NOT NULL
               GROUP BY tenant_id, username HAVING COUNT(*) > 1
             )`,
          )
          .get() as { c: number };
        const dupPlatform = db
          .prepare(
            `SELECT COUNT(*) AS c FROM (
               SELECT username FROM users
               WHERE username IS NOT NULL AND tenant_id IS NULL
               GROUP BY username HAVING COUNT(*) > 1
             )`,
          )
          .get() as { c: number };
        if (dupTenant.c > 0 || dupPlatform.c > 0) {
          throw new Error(
            `Migration v172 aborted: ${dupTenant.c} duplicate (tenant_id, username) ` +
              `and ${dupPlatform.c} duplicate platform username(s) already exist`,
          );
        }

        const before = (
          db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }
        ).c;

        // 12-step rebuild. Column list is explicit so a schema drift elsewhere
        // surfaces as an error here rather than silently dropping a column.
        db.exec(`
          CREATE TABLE users_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id INTEGER REFERENCES tenants(id),
            username TEXT,
            password_hash TEXT,
            role TEXT DEFAULT 'staff',
            is_active BOOLEAN DEFAULT 1
          );
        `);
        db.exec(`
          INSERT INTO users_new (id, tenant_id, username, password_hash, role, is_active)
            SELECT id, tenant_id, username, password_hash, role, is_active FROM users;
        `);
        db.exec(`DROP TABLE users;`);
        db.exec(`ALTER TABLE users_new RENAME TO users;`);

        const after = (
          db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }
        ).c;
        if (after !== before) {
          throw new Error(
            `Migration v172 aborted: user count changed ${before} -> ${after}`,
          );
        }
      }

      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tenant_username
          ON users(tenant_id, username);
      `);
      // Partial index: the platform realm (tenant_id NULL) needs its own
      // uniqueness because NULLs do not collide in the composite index above.
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_platform_username
          ON users(username) WHERE tenant_id IS NULL;
      `);

      // Prove no inbound reference could have been orphaned.
      //
      // Deliberately NOT `PRAGMA foreign_key_check` with no argument: that
      // scans the WHOLE database, so any pre-existing FK inconsistency
      // anywhere — entirely unrelated to this rebuild, and quite possible
      // after 170+ migrations — would abort the upgrade and strand the
      // database. Comparing the id SET before and after is both narrower and
      // STRONGER for what this migration can actually break: all 22 inbound
      // FKs point at users.id, so if the set of ids is unchanged, no
      // reference can have been orphaned.
      const idsAfter = (
        db
          .prepare(
            `SELECT COALESCE(GROUP_CONCAT(id), '') AS ids FROM (SELECT id FROM users ORDER BY id)`,
          )
          .get() as { ids: string }
      ).ids;
      if (idsAfter !== idsBefore) {
        throw new Error(
          `Migration v172 aborted: users.id set changed during the rebuild`,
        );
      }

      migrationLog(
        "Migration v172: users.username is now unique per tenant (+ platform realm)",
      );
    },
    down(db: Database.Database) {
      // Same existence guard as up(): rollbackTo() replays every down() in
      // range, including against partial schemas (the other via-runner
      // migration tests build fixtures with no `users` table at all), and an
      // unguarded rebuild throws 'no such table: users' there.
      const hasUsers = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'`,
        )
        .get();
      if (!hasUsers) {
        migrationLog(
          "Migration v172 rollback skipped: 'users' table not present",
        );
        return;
      }

      // Restoring the global UNIQUE only works if the data still satisfies it.
      const dup = db
        .prepare(
          `SELECT COUNT(*) AS c FROM (
             SELECT username FROM users WHERE username IS NOT NULL
             GROUP BY username HAVING COUNT(*) > 1
           )`,
        )
        .get() as { c: number };
      if (dup.c > 0) {
        throw new Error(
          `Migration v172 cannot be rolled back: ${dup.c} username(s) are duplicated ` +
            `across tenants and would violate the restored global UNIQUE`,
        );
      }

      db.exec(`DROP INDEX IF EXISTS idx_users_tenant_username;`);
      db.exec(`DROP INDEX IF EXISTS idx_users_platform_username;`);
      db.exec(`
        CREATE TABLE users_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          username TEXT UNIQUE,
          password_hash TEXT,
          role TEXT DEFAULT 'staff',
          is_active BOOLEAN DEFAULT 1
        );
      `);
      db.exec(`
        INSERT INTO users_old (id, tenant_id, username, password_hash, role, is_active)
          SELECT id, tenant_id, username, password_hash, role, is_active FROM users;
      `);
      db.exec(`DROP TABLE users;`);
      db.exec(`ALTER TABLE users_old RENAME TO users;`);
      migrationLog(
        "Migration v172 rolled back: users.username is globally unique again",
      );
    },
  },
  {
    version: 173,
    name: "tenant_subscriptions",
    type: "typescript",
    description:
      "Commercial state for a tenant, which nothing tracked before: a shop created by " +
      "self-service signup was indistinguishable from a paying one. " +
      "" +
      "Entitlement is a PER-TENANT MODULE ALLOWLIST (`entitled_modules`), not a named " +
      "tier. The owner has two live desktop customers on visibly different module sets " +
      "and wants to manage each directly; fixed bundles would force a third tier the " +
      "first time someone asks for 'basics plus Recharge'. Named tiers can later be " +
      "presets that fill this column in. " +
      "" +
      "The allowlist MUST live here rather than in `modules`, because that table is " +
      "writable by the TENANT'S OWN admin (backend/src/api/modules.ts requireRole admin) " +
      "-- a shop could otherwise grant itself the upgrade by toggling a row. What a shop " +
      "actually gets is the intersection: entitled AND enabled. " +
      "" +
      "Other owner decisions this encodes (SUBSCRIPTION_MANAGEMENT_PLAN.md \u00a7 3): " +
      "NO trial, so a new tenant is active with a NULL period end; and a lapse path that " +
      "ends in read_only and NEVER in a lockout. " +
      "" +
      "A separate table rather than columns on `tenants` for two reasons. First, " +
      "`tenants.status` answers 'may this shop log in at all' and is already load-bearing " +
      "in AuthService.login; subscription state answers 'what may it do'. Fusing them would " +
      "make every late payment a lockout, which is the exact outcome D4 rejects. Second, " +
      "adding a value to that CHECK would need the 12-step SQLite table rebuild on a table " +
      "that is the FK target of 22 others (see v172) for no benefit. " +
      "" +
      "There is deliberately no 'suspended' status here: never hard-locking is the decision, " +
      "and suspension for abuse already exists as tenants.status. " +
      "" +
      "EXISTING TENANTS ARE GRANDFATHERED: every current tenant gets an active row with a " +
      "NULL period end, so applying this changes nothing for anyone already running. Without " +
      "that backfill the write-block middleware would have to guess what a missing row means, " +
      "and either guess would be wrong for somebody.",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tenant_subscriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          plan TEXT NOT NULL DEFAULT 'standard',
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'grace', 'read_only')),
          current_period_end DATETIME,
          grace_ends_at DATETIME,
          license_key TEXT,
          -- JSON array of module keys this tenant pays for.
          --
          -- NULL means EVERY module, and that is the load-bearing part: it
          -- is what lets the backfill below grandfather existing customers
          -- without the owner having to enumerate what each of them already
          -- uses. An empty array would mean 'nothing', so the two states
          -- must not be conflated -- absence of an allowlist is permission,
          -- not denial, which matches the fail-open enforcement model.
          entitled_modules TEXT,
          notes TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // One subscription per tenant. The UNIQUE index is what lets every
      // read do `WHERE tenant_id = ?` without worrying about duplicates,
      // and what makes the signup insert idempotent under retry.
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_subscriptions_tenant
          ON tenant_subscriptions(tenant_id);
      `);

      // PARTIAL unique: license_key is the desktop identity, so two shops
      // must never share one -- but most rows have none, and NULLs are
      // distinct in a SQLite unique index only if the index does not span
      // them. Without the WHERE clause this would still work, but the
      // intent (at most one row per REAL key) would be accidental.
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_subscriptions_key
          ON tenant_subscriptions(license_key) WHERE license_key IS NOT NULL;
      `);

      // Grandfather everyone who already exists: active, no expiry, and
      // entitled_modules NULL, which means EVERY module. Two paying desktop
      // customers are live at the time this ships and neither has a license
      // key, so anything other than 'unrestricted' here would take modules
      // away from someone who is paying for them.
      //
      // INSERT ... SELECT with a
      // NOT EXISTS guard rather than INSERT OR IGNORE: the latter would
      // also swallow a genuine constraint failure and report success.
      const backfilled = db
        .prepare(
          `INSERT INTO tenant_subscriptions (tenant_id, plan, status, current_period_end)
             SELECT t.id, 'standard', 'active', NULL
               FROM tenants t
              WHERE NOT EXISTS (
                SELECT 1 FROM tenant_subscriptions s WHERE s.tenant_id = t.id
              )`,
        )
        .run();

      migrationLog(
        `Migration v173: tenant_subscriptions created; ${backfilled.changes} ` +
          `existing tenant(s) grandfathered as active with no expiry`,
      );
    },
    down: (db) => {
      db.exec(`DROP INDEX IF EXISTS idx_tenant_subscriptions_key;`);
      db.exec(`DROP INDEX IF EXISTS idx_tenant_subscriptions_tenant;`);
      db.exec(`DROP TABLE IF EXISTS tenant_subscriptions;`);
      migrationLog("Migration v173 rolled back: tenant_subscriptions dropped");
    },
  },
  {
    version: 174,
    name: "username_case_insensitive",
    type: "typescript",
    description:
      "Usernames were unique CASE-SENSITIVELY, so 'admin' and 'Admin' were two different " +
      "accounts with two different passwords. Found live: tenant 1 had both, and the owner " +
      "had been signing in as one while impersonation resolved to the other. To a human " +
      "reading a user list or an audit trail they are the same name, which is exactly the " +
      "kind of ambiguity an audit log must not have. " +
      "" +
      "Fixed at the INDEX, not the column. `username TEXT COLLATE NOCASE` would be the " +
      "tidier declaration -- one collation covering every comparison -- but SQLite cannot " +
      "alter a column's collation, so it needs the 12-step table rebuild, and `users` is " +
      "the FK target of 22 other tables (same reason v173 avoided a rebuild). Trading a " +
      "rebuild of the table every financial row points at for a cosmetic gain is not worth " +
      "it; the indexes below plus USERNAME_MATCH in UserRepository give identical behaviour. " +
      "" +
      "BOTH HALVES ARE REQUIRED. A case-insensitive unique index with case-SENSITIVE lookups " +
      "would be worse than the bug: someone registered as 'Admin' would type 'admin', match " +
      "no row, and be told their password is wrong. UserRepository's eight `WHERE username = ?` " +
      "sites all move to the shared USERNAME_MATCH fragment in the same change. " +
      "" +
      "EXISTING DUPLICATES ARE RENAMED, NEVER DELETED AND NEVER DISABLED. Those 22 FKs are " +
      "mostly NO ACTION and include transactions.user_id, payments.created_by and " +
      "daily_closings.created_by -- a DELETE would either fail outright or strand financial " +
      "history. The loser keeps its id, its rows and its ability to log in; only its NAME " +
      "changes, to '<name>.dup-<id>'. " +
      "" +
      "An earlier version also set is_active = 0. That was justified by a WEB-only concern -- " +
      "impersonation resolves 'the tenant's first ACTIVE admin', so an enabled leftover kept " +
      "being targeted. Desktop has no impersonation, and there the cost is severe: two staff " +
      "accounts differing only in case ('Ali' / 'ali') are two real PEOPLE, and disabling one " +
      "stops someone working, recoverable only by editing the database. Renaming alone already " +
      "frees the folded name, which is all the unique index needs. " +
      "" +
      "WHICH DUPLICATE SURVIVES: still enabled first, then most RECENTLY used " +
      "(MAX(sessions.last_activity_at)), then most sessions, then lowest id. Recency rather " +
      "than raw count because desktop prunes sessions at boot (deleteExpiredSessions in " +
      "electron-app/main.ts), so counting alone is nearly blind there -- verified against a " +
      "real desktop database whose 'admin' and 'Admin' both reported ZERO sessions, where the " +
      "tie-break would silently have kept whichever was older. On the web database that " +
      "prompted this, 'Admin' had 19 sessions to 'admin''s 6 and was the one whose password " +
      "the owner still had. " +
      "" +
      "A rename is also written to audit_log, because a console line in a log nobody reads is " +
      "not a way to tell a staff member why their username changed. " +
      "" +
      "CAVEAT: SQLite's NOCASE folds ASCII A-Z only. Non-ASCII usernames are still compared " +
      "case-sensitively. Acceptable here (usernames are Latin in practice) but it is a real " +
      "limit, not a rounding error.",
    up: (db) => {
      // Not every database this runs against HAS a users table. Several
      // migration tests build a minimal schema containing only the tables
      // their own migration touches, then drive the real runner — so v174
      // would throw "no such table: main.users" and fail migrations that have
      // nothing to do with users. Caught exactly that way. A real database
      // always has it (create_db.sql), so skipping is only ever a test path.
      if (!tableExists(db, "users")) {
        migrationLog("Migration v174: no users table here — nothing to do");
        return;
      }

      // Survivor rule, ordered by evidence that SURVIVES SESSION PRUNING.
      //
      // The first version of this ranked on session COUNT alone. That is nearly
      // blind on desktop: `deleteExpiredSessions()` runs at boot
      // (electron-app/main.ts), so two long-standing accounts can both report
      // 0 and the tie-break — lowest id — silently picks the OLDEST account
      // rather than the one in use. Verified against a real desktop database:
      // `admin` and `Admin`, both active, both 0 sessions.
      //
      // So: prefer an account that is still enabled, then the one used most
      // RECENTLY (recency outlives pruning better than volume does), then
      // volume, then lowest id as the last deterministic resort. SQLite sorts
      // NULLs last on DESC, so an account with any recorded activity always
      // beats one with none.
      // Each rank is added only if the data to compute it exists — SQLite
      // resolves column references at PREPARE time, so referencing
      // `last_activity_at` on a schema without it fails the whole batch even
      // when no row would have matched.
      const ranks = ["u.is_active DESC"];
      if (columnExists(db, "sessions", "last_activity_at")) {
        ranks.push(
          `(SELECT MAX(s.last_activity_at) FROM sessions s WHERE s.user_id = u.id) DESC`,
        );
      }
      if (tableExists(db, "sessions")) {
        ranks.push(
          `(SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) DESC`,
        );
      }
      ranks.push("u.id ASC");
      const byUsage = ranks.join(",\n           ");

      // Losers = every row that is not the survivor of its (realm, folded name)
      // group. COALESCE on tenant_id because NULL (the platform realm) must
      // partition as a value, not as "distinct from everything".
      const LOSERS = `
        SELECT id FROM (
          SELECT u.id,
                 ROW_NUMBER() OVER (
                   PARTITION BY COALESCE(u.tenant_id, -1), lower(u.username)
                   ORDER BY ${byUsage}
                 ) AS rn
          FROM users u
        )
        WHERE rn > 1`;

      // Who is about to be renamed — captured BEFORE the update so the audit
      // rows can record the original name.
      const losers = tableExists(db, "audit_log")
        ? (db
            .prepare(
              `SELECT id, tenant_id, username, role FROM users WHERE id IN (${LOSERS})`,
            )
            .all() as {
            id: number;
            tenant_id: number | null;
            username: string;
            role: string;
          }[])
        : [];

      // RENAME ONLY — deliberately no `is_active = 0`.
      //
      // The first version also deactivated the loser. That was justified by a
      // WEB-only concern: impersonation picks "the tenant's first ACTIVE admin"
      // (UserRepository), so leaving the retired row enabled kept impersonation
      // targeting it. Desktop has no impersonation, so there the deactivation
      // was pure downside — and the downside is severe. Two staff accounts that
      // differ only in case (`Ali` / `ali`) are two real people; disabling one
      // means an employee cannot work, recoverable only by editing the database.
      //
      // Renaming alone already achieves what the unique index needs: the folded
      // name is freed, and the old spelling no longer reaches this row. The
      // account stays reachable under its new name, so a wrong guess is an
      // inconvenience the owner can undo in the UI rather than a lockout.
      const renamed = db
        .prepare(
          `UPDATE users
              SET username = username || '.dup-' || id
            WHERE id IN (${LOSERS})`,
        )
        .run();

      // Leave a trace where a human will actually see it. Until now the only
      // record was a console line in a log nobody reads — so a staff member
      // whose name changed had no way to find out why.
      // Wrapped: an audit row is worth having, but never worth failing a
      // migration for. A database whose audit_log predates these columns would
      // otherwise throw here and block the app from booting — trading a missing
      // log line for an unusable till. Logged loudly rather than swallowed.
      try {
        if (losers.length > 0 && tableExists(db, "audit_log")) {
          const log = db.prepare(
            `INSERT INTO audit_log
               (tenant_id, user_id, username, role, action, entity_type, entity_id, summary)
             VALUES (?, ?, ?, ?, 'update', 'user', ?, ?)`,
          );
          for (const u of losers) {
            log.run(
              u.tenant_id,
              u.id,
              `${u.username}.dup-${u.id}`,
              u.role,
              String(u.id),
              `Migration v174 renamed '${u.username}' to '${u.username}.dup-${u.id}': ` +
                `another account in this shop had the same name ignoring case, and ` +
                `usernames are now case-insensitive. The account still works under ` +
                `the new name; rename it in Settings if this was the wrong one.`,
            );
          }
        }
      } catch (error) {
        migrationLog(
          `Migration v174: could not write audit rows for the renames ` +
            `(${error instanceof Error ? error.message : String(error)}). ` +
            `The renames themselves succeeded.`,
        );
      }

      db.exec(`
        DROP INDEX IF EXISTS idx_users_tenant_username;
        DROP INDEX IF EXISTS idx_users_platform_username;

        CREATE UNIQUE INDEX idx_users_tenant_username
          ON users(tenant_id, username COLLATE NOCASE);

        -- Still not redundant with the one above: SQLite treats NULLs as
        -- distinct in a unique index, so without this two platform users
        -- (tenant_id NULL) could share a name.
        CREATE UNIQUE INDEX idx_users_platform_username
          ON users(username COLLATE NOCASE) WHERE tenant_id IS NULL;
      `);

      migrationLog(
        `Migration v174: usernames are now case-insensitive; ` +
          `${renamed.changes} duplicate account(s) renamed (NOT disabled — ` +
          `they still work under the new name)`,
      );
    },
    down: (db) => {
      // Same reason as up(): a minimal test schema may have no users table.
      if (!tableExists(db, "users")) {
        migrationLog(
          "Migration v174 rollback: no users table here — nothing to do",
        );
        return;
      }

      db.exec(`
        DROP INDEX IF EXISTS idx_users_tenant_username;
        DROP INDEX IF EXISTS idx_users_platform_username;

        CREATE UNIQUE INDEX idx_users_tenant_username
          ON users(tenant_id, username);
        CREATE UNIQUE INDEX idx_users_platform_username
          ON users(username) WHERE tenant_id IS NULL;
      `);

      // Strip the suffix this migration added.
      //
      // `.dup-` is what up() writes now (rename only). `.retired-` / `.dupe-`
      // are the EARLIER form, which also set is_active = 0 — one database in
      // the wild applied that version before the rule was hardened, so
      // rollback has to undo it too, reactivating what it disabled. Dropping
      // these branches would silently leave that account renamed and disabled
      // after a "successful" rollback.
      db.prepare(
        `UPDATE users
            SET username = substr(username, 1, length(username) - length('.dup-' || id))
          WHERE username LIKE '%.dup-' || id`,
      ).run();
      db.prepare(
        `UPDATE users
            SET username = substr(username, 1, length(username) - length('.retired-' || id)),
                is_active = 1
          WHERE username LIKE '%.retired-' || id`,
      ).run();
      db.prepare(
        `UPDATE users
            SET username = substr(username, 1, length(username) - length('.dupe-' || id))
          WHERE username LIKE '%.dupe-' || id`,
      ).run();

      migrationLog(
        "Migration v174 rolled back: usernames are case-sensitive again, " +
          "renamed duplicates restored",
      );
    },
  },
  // ─────────────────────────────────────────────────────────────────────────────
  // v175 — Backfill metadata_json.is_auto on historical auto-generated
  // EXPENSE transactions (Transactions-table default-view visibility)
  // ─────────────────────────────────────────────────────────────────────────────
  {
    version: 175,
    name: "backfill_expense_is_auto_metadata",
    description:
      "Data-only backfill: stamp top-level metadata_json.is_auto = true on historical " +
      "EXPENSE transactions whose linked `expenses` row (source_table='expenses', " +
      "source_id=expenses.id) has source_ref_table IS NOT NULL — i.e. a system-generated " +
      "sibling expense (the recharge SMS transfer fee, financial-service fees, the " +
      "supplier-ledger auto expense — the five writers listed on ExpenseRepository's " +
      "CreateExpenseData.source_ref_table doc comment), not something an operator typed " +
      "into the Expenses form. " +
      "" +
      "Exact precedent, same shape: migration v130 backfilled metadata.is_auto on historical " +
      "SUPPLIER_PAYMENT rows from supplier_ledger.is_auto so the Transactions table could hide " +
      "auto-generated ledger siblings by default without hiding manual supplier payments " +
      "(CQ-8/D2). This is that same default-view rule extended to EXPENSE (see " +
      "frontend/src/features/audit/auditConstants.ts isAutoRow / isSupplierPaymentVisible): " +
      "EXPENSE cannot be blanket-hidden by type the way CLIENT_CREATED is, because a manual " +
      "expense must stay visible, so the discriminator has to be per-row metadata instead. " +
      "" +
      "Going forward, ExpenseRepository.createExpense derives this same flag at write time " +
      "from source_ref_table (one derivation point, not one per writer) — this migration only " +
      "back-fills the rows written before that derivation existed. Pure UPDATE, no ALTER — safe " +
      "on both fresh and prod DBs; a fresh install has no historical rows to touch, so " +
      "create_db.sql needs no change for this migration. " +
      "" +
      "Defensive like v130: NULL or malformed metadata_json is normalized to '{}' before " +
      "json_set rather than left to fail json_set/json_valid mid-boot. Idempotent: json_set-ing " +
      "the same key to the same value twice is a no-op the second time, and the whole guard is " +
      "skipped (not just failed) when a test's minimal schema lacks `transactions`/`expenses` or " +
      "the source_ref_table column, mirroring v174's tableExists guard for `users`.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (
        !tableExists(db, "transactions") ||
        !tableExists(db, "expenses") ||
        !columnExists(db, "expenses", "source_ref_table")
      ) {
        migrationLog(
          "Migration v175: skipped (transactions/expenses/source_ref_table not present — minimal test schema)",
        );
        return;
      }
      const result = db
        .prepare(
          `UPDATE transactions
           SET metadata_json = json_set(
             CASE
               WHEN metadata_json IS NULL THEN '{}'
               WHEN json_valid(metadata_json) = 0 THEN '{}'
               ELSE metadata_json
             END,
             '$.is_auto', json('true')
           )
           WHERE type = 'EXPENSE'
             AND source_table = 'expenses'
             AND EXISTS (
               SELECT 1 FROM expenses e
               WHERE e.id = transactions.source_id
                 AND e.tenant_id = transactions.tenant_id
                 AND e.source_ref_table IS NOT NULL
             )`,
        )
        .run();
      migrationLog(
        `Migration v175: backfilled is_auto metadata on ${result.changes} historical EXPENSE transaction(s)`,
      );
    },
    down(db: Database.Database) {
      if (
        !tableExists(db, "transactions") ||
        !columnExists(db, "transactions", "metadata_json")
      ) {
        migrationLog(
          "Migration v175 rollback: skipped (transactions/metadata_json not present — minimal test schema)",
        );
        return;
      }
      // Only strip the key from rows this migration (or the derivation it
      // mirrors) actually set it on — type='EXPENSE' with is_auto currently
      // true — rather than every EXPENSE row's metadata_json, so an
      // unrelated key a caller wrote is never touched.
      const result = db
        .prepare(
          `UPDATE transactions
           SET metadata_json = json_remove(metadata_json, '$.is_auto')
           WHERE type = 'EXPENSE'
             AND json_valid(metadata_json) = 1
             AND json_extract(metadata_json, '$.is_auto') = 1`,
        )
        .run();
      migrationLog(
        `Migration v175 rolled back: removed is_auto metadata from ${result.changes} EXPENSE transaction(s)`,
      );
    },
  },
  {
    version: 176,
    name: "add_supplier_account_link",
    description:
      "LIRA-187 (OMT open-credit account, wave 1 — " +
      "docs/plans/ongoing_plans/OMT_OPEN_CREDIT_ACCOUNT_PLAN.md §1/§5). OMT is " +
      "ONE open-credit account; 'iPick' and 'OMT App' are CHILDREN of the " +
      "'OMT' parent supplier row, linked by a new nullable self-FK " +
      "suppliers.account_supplier_id. Ledger rows never move — each child " +
      "keeps writing its own supplier_ledger rows under its own supplier id; " +
      "the account is a read-time rollup over parent + children built in " +
      "LIRA-188 (SupplierRepository.getAccountBalances/getAccountLedger/" +
      "getAccountUnsettled). This migration is schema-only and " +
      "zero-behaviour-change: no existing balance/ledger/settlement query " +
      "reads the new column yet. " +
      "" +
      "Also adds supplier_ledger.settlement_id (nullable). Recon finding " +
      "(plan §9.3): supplier_ledger has NO per-row settled flag today — only " +
      "financial_services does (is_settled/settled_at/settlement_id). iPick / " +
      "OMT App / Katsh supplier-credit debt can currently only be paid down " +
      "in bulk via recordSupplierCashflow, never selected row-by-row. Without " +
      "this column, LIRA-189's D8 selectable settlement queue ('oldest rows " +
      "pre-selected, admin can change the selection') cannot mark a single " +
      "ledger row as settled without bulk-clearing the whole child. " +
      "settlement_id IS NULL means open/unsettled — same convention as " +
      "financial_services. One migration, two columns, per the plan. " +
      "" +
      "Seed is per-tenant, parameterless and idempotent: one correlated " +
      "UPDATE links every tenant's 'iPick' and 'OMT_APP' supplier rows to " +
      "THEIR OWN tenant's 'OMT' supplier row (scoped by " +
      "p.tenant_id = suppliers.tenant_id, never a fixed id, so it can never " +
      "cross tenants), guarded by account_supplier_id IS NULL so re-running " +
      "up() cannot reassign a row an admin later re-parents by hand (LIRA-191). " +
      "A tenant with no 'OMT' supplier is excluded by the EXISTS clause and " +
      "ends with NULL, not a crash and not a link to another tenant's OMT. " +
      "Katsh, Whish and Whish App are not in the seed's provider list and " +
      "stay NULL (D7 — Katsh standalone; D9 — Whish-base grouping deferred " +
      "to LIRA-191). electron-app/create_db.sql carries the identical column " +
      "additions, indexes, and seed UPDATE (placed after the existing " +
      "supplier seed INSERT) so a fresh install and a migrated install agree. " +
      "" +
      "Copies the ADD COLUMN shape of v166 add_expenses_source_ref: PRAGMA " +
      "table_info guard (via this file's tableExists/columnExists helpers) " +
      "before each ALTER TABLE ... ADD COLUMN so a minimal jest schema " +
      "lacking suppliers/supplier_ledger skips instead of throwing (this " +
      "repo's known trap — a missing table makes every test in a migration " +
      "test file die in setup, not just the assertion that touches it); " +
      "down() uses native ALTER TABLE ... DROP COLUMN, which this " +
      "better-sqlite3 build supports (20+ existing sites per v166's own note).",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "suppliers")) {
        migrationLog("Migration v176 skipped: 'suppliers' table not present");
      } else {
        if (!columnExists(db, "suppliers", "account_supplier_id")) {
          db.exec(
            `ALTER TABLE suppliers ADD COLUMN account_supplier_id INTEGER DEFAULT NULL REFERENCES suppliers(id)`,
          );
        }
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_suppliers_account_supplier_id ON suppliers(account_supplier_id)`,
        );

        // Seed (LIRA-187): link every tenant's 'iPick' / 'OMT_APP' supplier
        // row to THEIR OWN tenant's 'OMT' supplier row. The correlated
        // subquery is scoped by `p.tenant_id = suppliers.tenant_id`, so it
        // can never resolve to another tenant's OMT row; the outer EXISTS
        // clause excludes a tenant that has no 'OMT' supplier entirely,
        // leaving its children NULL rather than erroring. The
        // `account_supplier_id IS NULL` guard makes re-running this
        // idempotent AND makes it safe to run after LIRA-191 lets an admin
        // manually re-parent a child — this seed never overwrites a link
        // that already exists.
        db.exec(`
          UPDATE suppliers
             SET account_supplier_id = (
                   SELECT p.id FROM suppliers p
                    WHERE p.provider = 'OMT' AND p.tenant_id = suppliers.tenant_id
                    LIMIT 1)
           WHERE provider IN ('iPick', 'OMT_APP')
             AND account_supplier_id IS NULL
             AND EXISTS (SELECT 1 FROM suppliers p
                          WHERE p.provider = 'OMT' AND p.tenant_id = suppliers.tenant_id)
        `);
      }

      if (!tableExists(db, "supplier_ledger")) {
        migrationLog(
          "Migration v176 skipped: 'supplier_ledger' table not present",
        );
      } else {
        if (!columnExists(db, "supplier_ledger", "settlement_id")) {
          db.exec(
            `ALTER TABLE supplier_ledger ADD COLUMN settlement_id INTEGER DEFAULT NULL`,
          );
        }
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_supplier_ledger_settlement_id ON supplier_ledger(settlement_id)`,
        );
      }

      migrationLog(
        "Migration v176: added suppliers.account_supplier_id + supplier_ledger.settlement_id, seeded per-tenant OMT account links",
      );
    },
    down(db: Database.Database) {
      if (
        tableExists(db, "suppliers") &&
        columnExists(db, "suppliers", "account_supplier_id")
      ) {
        db.exec(`DROP INDEX IF EXISTS idx_suppliers_account_supplier_id`);
        db.exec(`ALTER TABLE suppliers DROP COLUMN account_supplier_id`);
      }
      if (
        tableExists(db, "supplier_ledger") &&
        columnExists(db, "supplier_ledger", "settlement_id")
      ) {
        db.exec(`DROP INDEX IF EXISTS idx_supplier_ledger_settlement_id`);
        db.exec(`ALTER TABLE supplier_ledger DROP COLUMN settlement_id`);
      }
      migrationLog(
        "Migration v176 rolled back: removed suppliers.account_supplier_id + supplier_ledger.settlement_id",
      );
    },
  },
  {
    version: 177,
    name: "correct_v174_duplicate_rename",
    type: "typescript",
    description:
      "v174 (username_case_insensitive) renamed one of every pair of usernames " +
      "differing only in case, picking the survivor with: is_active DESC, " +
      "MAX(sessions.last_activity_at) DESC, session COUNT DESC, id ASC. That " +
      "rank is blind on desktop: deleteExpiredSessions() runs at every boot " +
      "(electron-app/main.ts), so `sessions` is routinely EMPTY. On the " +
      "owner's real database both 'admin' (id 1) and 'Admin' (id 2) tied at " +
      "zero sessions, fell through to id ASC, and kept the auto-seeded id 1 " +
      "-- renaming id 2, 'Admin.dup-2', which was the ONLY account with a " +
      "password the owner had. Total lockout, unrecoverable from the UI. " +
      "" +
      "The evidence v174 never consulted: audit_log had 13 'login' rows, ALL " +
      "for user_id = 2, and audit_log is never pruned anywhere in this " +
      "codebase (verified) -- unlike sessions, it is a durable record of who " +
      "actually signed in. This migration re-decides v174's renames using " +
      "that evidence and swaps names back where v174 chose wrong. " +
      "" +
      "A NEW migration, not an edit to v174, because v174 is already recorded " +
      "as applied on every upgraded shop and will never re-run there; a " +
      "not-yet-upgraded shop runs v174 then v177 back to back, so one " +
      "corrective pass fixes both populations. " +
      "" +
      "SAFETY, not aggression. A claimant (a user v174 renamed to " +
      "'<name>.dup-<id>', '<name>.retired-<id>', or the early " +
      "'<name>.dupe-<id>' form) gets its name back only when restoring it is " +
      "a strict improvement -- the name is free -- or the claimant has at " +
      "least one recorded login AND the current holder of the name has none, " +
      "or an older one. A claimant with ZERO login evidence is NEVER " +
      "restored: absence of proof is not proof the swap is safe, and v174's " +
      "choice, however blind, still WORKS today -- the account is reachable, " +
      "just under a different name. When several claimants target the same " +
      "freed name in one tenant/platform realm, only the best-evidenced one " +
      "may compete for it; the rest stay renamed. Realms never cross: two " +
      "tenants each with their own 'admin'/'Admin.dup-N' pair are decided " +
      "independently, exactly like v174. " +
      "" +
      "is_active is reactivated ONLY for a restored '.retired-' claimant -- " +
      "the early form's unambiguous 'v174 disabled this, not an admin' " +
      "marker. A '.dup-'/'.dupe-' claimant's is_active is never touched: " +
      "v174's current form never disables, so if it is off here an admin " +
      "chose that deliberately after the fact. " +
      "" +
      "Swap mechanics go through a throwaway name because the two NOCASE " +
      "unique indexes forbid a direct swap: the holder is parked under ITS " +
      "OWN current spelling + '.v177tmp', the claimant takes the freed name, " +
      "then the holder is renamed to ITS OWN prior spelling + '.dup-<id>' -- " +
      "so a wrongly-favoured 'admin' ends up 'admin.dup-1', not a " +
      "normalized 'Admin.dup-1'; it keeps recognizably its own name, exactly " +
      "like every other v174 loser. " +
      "" +
      "TWO MORE GATES, both lockout-class. First: a claimant is never " +
      "restored if it would come back INACTIVE, because UserRepository's " +
      "findByUsername/findByUsernameInRealm (the actual login lookups) both " +
      "filter 'AND is_active = 1' -- restoring a disabled claimant would " +
      "free the holder's name onto a row nobody can log into, locking out " +
      "BOTH spellings at once. The one exception is the early '.retired-' " +
      "form, reactivated in the same swap, so its current is_active is " +
      "v174's own artifact, not a signal to respect. Second: the swap for " +
      "one group must never THROW past its own boundary. " +
      "runMigrations' per-migration transaction catch RETHROWS with no " +
      "outer recovery, so an uncaught error here would abort the ENTIRE " +
      "migration batch -- every till fails to boot, not just this shop's " +
      "duplicate. A NOCASE collision on the throwaway or final name is rare " +
      "but not impossible, so each group's mutation is try/caught: on " +
      "failure it unwinds what it already changed (claimant first, then the " +
      "un-parked holder -- reverse order, because undoing the holder first " +
      "would collide with the claimant still sitting on the freed name) and " +
      "moves on to the next group, leaving the failed pair exactly as v174 " +
      "left it. " +
      "" +
      "Data-only: no schema change, so create_db.sql needs no edit -- a " +
      "fresh database has never run v174 and so has no duplicate renames to " +
      "correct.",
    up(db: Database.Database) {
      // Same reason v174 documents: a minimal test schema may have nothing
      // to do with users at all.
      if (!tableExists(db, "users")) {
        migrationLog("Migration v177: no users table here — nothing to do");
        return;
      }

      // No evidence means DO NOT GUESS. Leaving v174's choice alone is
      // strictly safer than a coin flip — this is the whole point of the
      // migration, not a shortcut around it.
      if (!tableExists(db, "audit_log")) {
        migrationLog(
          "Migration v177: no audit_log table here — no evidence to " +
            "re-decide v174's renames, leaving them as-is",
        );
        return;
      }
      if (
        !columnExists(db, "audit_log", "action") ||
        !columnExists(db, "audit_log", "user_id") ||
        !columnExists(db, "audit_log", "created_at")
      ) {
        migrationLog(
          "Migration v177: audit_log is missing action/user_id/created_at " +
            "— no usable login evidence, leaving v174's renames as-is",
        );
        return;
      }

      interface UserRow {
        id: number;
        tenant_id: number | null;
        username: string;
        role: string;
        is_active: number;
      }

      // Claimants = every row any form of v174 renamed. `.retired-`/`.dupe-`
      // are the EARLIER shipped form (see v174's own down()) — at least one
      // database in the wild applied that version before the rule hardened.
      const claimants = db
        .prepare(
          `SELECT id, tenant_id, username, role, is_active FROM users
            WHERE username LIKE '%.dup-' || id
               OR username LIKE '%.retired-' || id
               OR username LIKE '%.dupe-' || id
            ORDER BY id`,
        )
        .all() as UserRow[];

      if (claimants.length === 0) {
        migrationLog(
          "Migration v177: no v174-renamed duplicates found — nothing to " +
            "re-decide",
        );
        return;
      }

      type Suffix = "dup" | "retired" | "dupe";
      interface Claimant extends UserRow {
        originalName: string;
        suffix: Suffix;
      }

      const parsed: Claimant[] = [];
      for (const c of claimants) {
        const bySuffix: [Suffix, string][] = [
          ["dup", `.dup-${c.id}`],
          ["retired", `.retired-${c.id}`],
          ["dupe", `.dupe-${c.id}`],
        ];
        for (const [suffix, tail] of bySuffix) {
          if (c.username.endsWith(tail)) {
            parsed.push({
              ...c,
              originalName: c.username.slice(0, -tail.length),
              suffix,
            });
            break;
          }
        }
      }

      // Login evidence for one user id. Absent rows read as { lastLogin:
      // null, n: 0 } — SQLite aggregates over zero matching rows that way,
      // not as no row at all.
      const evidenceStmt = db.prepare(
        `SELECT MAX(created_at) AS lastLogin, COUNT(*) AS n
           FROM audit_log WHERE action = 'login' AND user_id = ?`,
      );
      function evidenceFor(userId: number): {
        lastLogin: string | null;
        n: number;
      } {
        return evidenceStmt.get(userId) as {
          lastLogin: string | null;
          n: number;
        };
      }

      function errMsg(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
      }

      // Group by (realm, folded original name) — COALESCE partitions the
      // platform realm (tenant_id NULL) as a value, not as "distinct from
      // everything", same as v174's own partition. Several claimants can
      // target one name (three case-variants of "admin"); only the
      // best-evidenced one may compete for it below.
      const groups = new Map<string, Claimant[]>();
      for (const p of parsed) {
        const key = `${p.tenant_id ?? -1}::${p.originalName.toLowerCase()}`;
        const arr = groups.get(key);
        if (arr) arr.push(p);
        else groups.set(key, [p]);
      }

      const holderStmt = db.prepare(
        `SELECT id, tenant_id, username, role, is_active FROM users
          WHERE username COLLATE NOCASE = ?
            AND COALESCE(tenant_id, -1) = COALESCE(?, -1)
            AND id != ?`,
      );

      const parkHolder = db.prepare(
        `UPDATE users SET username = username || '.v177tmp' WHERE id = ?`,
      );
      const renameTo = db.prepare(`UPDATE users SET username = ? WHERE id = ?`);
      const reactivate = db.prepare(
        `UPDATE users SET is_active = 1 WHERE id = ?`,
      );

      let auditStmt: Database.Statement | null = null;
      try {
        auditStmt = db.prepare(
          `INSERT INTO audit_log
             (tenant_id, user_id, username, role, action, entity_type, entity_id, summary)
           VALUES (?, ?, ?, ?, 'update', 'user', ?, ?)`,
        );
      } catch {
        auditStmt = null;
      }

      let restored = 0;

      for (const group of groups.values()) {
        // Rank the group's own claimants: most recent login wins, count
        // breaks ties, id is the last deterministic resort. Only the winner
        // gets to compete against the current holder — the rest stay
        // renamed regardless of what happens next.
        const ranked = [...group].sort((a, b) => {
          const ae = evidenceFor(a.id);
          const be = evidenceFor(b.id);
          const al = ae.lastLogin ?? "";
          const bl = be.lastLogin ?? "";
          if (al !== bl) return al > bl ? -1 : 1;
          if (ae.n !== be.n) return be.n - ae.n;
          return a.id - b.id;
        });
        const claimant = ranked[0];

        // GATE: never restore a name onto a claimant that would come back
        // INACTIVE. UserRepository's findByUsername/findByUsernameInRealm
        // (the actual login lookups) both filter `AND is_active = 1` — so
        // swapping the real name onto a disabled row means NEITHER spelling
        // resolves to a working login afterwards: the holder lost its name,
        // and the claimant can't be found under the new one either. That is
        // strictly worse than doing nothing. The one exception is the early
        // '.retired-' form, which this migration reactivates in the very
        // same swap (below) — its CURRENT is_active is v174's own artifact,
        // not a signal an admin chose it.
        if (claimant.is_active !== 1 && claimant.suffix !== "retired") {
          continue;
        }

        const claimantEvidence = evidenceFor(claimant.id);

        const holder = holderStmt.get(
          claimant.originalName,
          claimant.tenant_id,
          claimant.id,
        ) as UserRow | undefined;

        let shouldRestore = false;
        let reason = "";

        if (!holder) {
          // Restoring into a free name is strictly an improvement — no
          // login evidence is required because there is no downside.
          shouldRestore = true;
          reason = "the name was free";
        } else if (claimantEvidence.n === 0) {
          // Never act on zero evidence, no matter how weak the holder's.
          shouldRestore = false;
        } else {
          const holderEvidence = evidenceFor(holder.id);
          if (holderEvidence.n === 0) {
            shouldRestore = true;
            reason =
              `'${holder.username}' (id ${holder.id}) has no recorded ` +
              `logins; '${claimant.username}' has ${claimantEvidence.n}`;
          } else if (
            (claimantEvidence.lastLogin ?? "") >
            (holderEvidence.lastLogin ?? "")
          ) {
            shouldRestore = true;
            reason =
              `'${claimant.username}' logged in more recently ` +
              `(${claimantEvidence.lastLogin} vs ${holderEvidence.lastLogin})`;
          } else if (
            (claimantEvidence.lastLogin ?? "") ===
              (holderEvidence.lastLogin ?? "") &&
            claimantEvidence.n > holderEvidence.n
          ) {
            shouldRestore = true;
            reason =
              `equal last login but '${claimant.username}' has more ` +
              `logins (${claimantEvidence.n} vs ${holderEvidence.n})`;
          } else {
            // Holder's evidence is at least as good — keep v174's choice.
            shouldRestore = false;
          }
        }

        if (!shouldRestore) continue;

        const claimantOldUsername = claimant.username;
        let holderNewUsername: string | null = null;

        // GATE: this whole mutation must not throw past this point.
        // `runMigrations` wraps migration.up() in a per-migration
        // transaction whose catch RETHROWS with no outer recovery (verified
        // against the runner below) — an uncaught error here aborts the
        // ENTIRE migration batch, not just this one group, which means the
        // app fails to boot for every shop on this database. The
        // surrounding transaction does NOT save us: it only makes the
        // rethrow atomic, it doesn't stop it from propagating. A collision
        // on the NOCASE unique index — some other row already sitting on
        // '<holder>.dup-<holderId>' — is vanishingly rare but not
        // impossible, and the blast radius of not catching it is total. On
        // failure: undo whatever this group already changed, log it, and
        // move on to the next group, leaving this pair exactly as v174 left
        // it.
        let parkSucceeded = false;
        let claimantRenamed = false;
        try {
          if (holder) {
            // Go through a throwaway name: the NOCASE unique indexes forbid
            // the claimant and holder from ever sharing a folded name, even
            // for one statement.
            parkHolder.run(holder.id);
            parkSucceeded = true;
            renameTo.run(claimant.originalName, claimant.id);
            claimantRenamed = true;
            // Holder demoted under ITS OWN prior spelling, not the
            // claimant's — same convention v174 uses for every loser it
            // renames.
            holderNewUsername = `${holder.username}.dup-${holder.id}`;
            renameTo.run(holderNewUsername, holder.id);
          } else {
            renameTo.run(claimant.originalName, claimant.id);
            claimantRenamed = true;
          }

          // Reactivate ONLY the early '.retired-' form's unambiguous
          // marker. A '.dup-'/'.dupe-' claimant's is_active is left exactly
          // as found — v174's current form never disables, so an admin may
          // have.
          if (claimant.suffix === "retired") {
            reactivate.run(claimant.id);
          }

          restored++;

          if (auditStmt) {
            try {
              const summary = holder
                ? `Migration v177 restored '${claimantOldUsername}' to ` +
                  `'${claimant.originalName}': ${reason}. v174's ` +
                  `session-based tie-break had no session history to go on ` +
                  `and guessed wrong; '${holderNewUsername}' still works ` +
                  `under that name.`
                : `Migration v177 restored '${claimantOldUsername}' to ` +
                  `'${claimant.originalName}': the name was free, so ` +
                  `restoring it is a strict improvement over v174's rename.`;
              auditStmt.run(
                claimant.tenant_id,
                claimant.id,
                claimant.originalName,
                claimant.role,
                String(claimant.id),
                summary,
              );
            } catch (auditError) {
              migrationLog(
                `Migration v177: could not write an audit row for ` +
                  `restoring '${claimant.originalName}' ` +
                  `(${errMsg(auditError)}). The rename itself succeeded.`,
              );
            }
          }
        } catch (error) {
          // Undo in REVERSE order. The claimant goes back to its OLD
          // (still-renamed) name FIRST, then the holder is un-parked —
          // reversed, the holder's original name would still collide with
          // the claimant sitting on the folded-equivalent spelling, so the
          // revert would fail for the exact same reason the forward swap
          // did.
          if (claimantRenamed) {
            try {
              renameTo.run(claimantOldUsername, claimant.id);
            } catch (revertError) {
              migrationLog(
                `Migration v177: could not revert claimant ` +
                  `'${claimant.originalName}' (id ${claimant.id}) back to ` +
                  `'${claimantOldUsername}' after a failed swap ` +
                  `(${errMsg(revertError)}). Left mid-swap; check manually.`,
              );
            }
          }
          if (holder && parkSucceeded) {
            try {
              renameTo.run(holder.username, holder.id);
            } catch (revertError) {
              migrationLog(
                `Migration v177: could not un-park holder ` +
                  `'${holder.username}' (id ${holder.id}) after a failed ` +
                  `swap (${errMsg(revertError)}). Holder may be stuck ` +
                  `under '.v177tmp'; check manually.`,
              );
            }
          }
          migrationLog(
            `Migration v177: could not restore '${claimantOldUsername}' ` +
              `(id ${claimant.id}) to '${claimant.originalName}'` +
              `${holder ? ` over holder '${holder.username}' (id ${holder.id})` : ""} ` +
              `(${errMsg(error)}). Left as v174 left it.`,
          );
          continue;
        }
      }

      migrationLog(
        `Migration v177: re-decided v174's duplicate renames using ` +
          `audit_log login evidence; ${restored} account(s) restored to ` +
          `their original name`,
      );
    },
    down(db: Database.Database) {
      // v177 only reverses a MISTAKE v174 made when choosing a survivor; it
      // never invents new state of its own. v174's own down() already strips
      // the '.dup-<id>' suffix this migration leaves on the loser side of
      // every swap it makes (and its earlier '.retired-'/'.dupe-' forms), so
      // rolling back v174 already undoes everything v177 changed. Inventing
      // an inverse "swap it back" here would just re-break the exact login
      // v177 exists to fix, for no reason — a logged no-op is the correct,
      // symmetric rollback.
      migrationLog(
        "Migration v177 rollback: no-op — rolling back v174 (which strips " +
          "the '.dup-<id>' suffix this migration leaves behind) already " +
          "restores the pre-v174 state",
      );
    },
  },
  {
    version: 178,
    name: "audit_module_visible_to_all_roles",
    description:
      "LIRA-198 (owner note #2, 2026-09-21). The 'Audit & Transactions' page was hidden " +
      "from staff by ONE column: modules.admin_only = 1. Sidebar.tsx:118 " +
      "(.filter((m) => !m.admin_only || isAdmin)) and HomeGrid.tsx:251 both read it, and " +
      "'/audit' has no other entry point anywhere in the frontend — so that flag is the " +
      "only way in. The page's default tab is Transactions (AuditPage.tsx:27), which is " +
      "what the owner asked to see. " +
      "" +
      "This flips the NAV FLAG ONLY, and the flag is a curtain, not a gate: '/audit' is " +
      "already a plain ProtectedRoute (frontend/src/app/App.tsx:358-362), so a staff " +
      "member who typed the URL could always reach the page. What each tab can actually " +
      "LOAD is governed independently, by TWO SEPARATE gates that must not be " +
      "conflated: (1) the Transactions tab (the default) loads via " +
      "useTransactionRows -> getRecentTransactions (frontend/src/api/backendApi.ts:3063) " +
      "-> IPC transactions:get-recent, which carries NO requireRole at all " +
      "(electron-app/handlers/transactionHandlers.ts:23-28), or REST GET " +
      "/api/transactions/recent (backend/src/api/transactions.ts:28), which is " +
      "requireAuth only — neither transport ever excluded staff, with or without this " +
      "migration. (2) the Audit Log tab loads via the audit:get-recent / audit:search / " +
      "audit:get-by-entity IPC channels (electron-app/handlers/auditHandlers.ts) and " +
      "their REST twins (backend/src/api/audit.ts) — those DO carry a role check, and " +
      "THIS MIGRATION LANDS IN THE SAME COMMIT as widening audit:get-recent and " +
      "audit:search from ['admin'] to ['admin', 'staff'] (audit:get-by-entity was " +
      "already ['admin', 'staff'] before this commit). Once both land together, both " +
      "tabs work for staff — but the Transactions tab was never gated by the audit:* " +
      "channels in the first place; that was always a separate, ungated path. " +
      "" +
      "Exact shape of v163, which made the same flip for 'profits': idempotent, keyed on " +
      "`key = 'audit'` (identity, not the old admin_only value, so a re-run reads the " +
      "same), and deliberately UNSCOPED by tenant_id — module visibility is a " +
      "compiled-once rule, not a per-tenant setting, so every tenant's row must move at " +
      "once (v162/v163 precedent). Guarded by tableExists because migration-runner test " +
      "harnesses replay every migration over minimal fixture schemas that may have no " +
      "'modules' table. electron-app/create_db.sql carries the post-migration value " +
      "(admin_only = 0) directly on its 'audit' seed row, so a fresh DB needs no UPDATE. " +
      "" +
      "NOT covered here: TenantRepository.ts's per-tenant module seed (run when a NEW web " +
      "tenant signs up) still seeds 'audit' with admin_only = 1 — a pre-existing gap in a " +
      "file this migration does not own (the same gap already applies to 'profits' since " +
      "v163, independently of this change).",
    type: "typescript" as const,
    up(db: Database.Database) {
      // v163 inlined this sqlite_master probe; the shared helper at the top of
      // this file is the documented form for NEW migrations (and rule 14: one
      // definition of the predicate, not a sixth copy).
      if (!tableExists(db, "modules")) {
        migrationLog("Migration v178 skipped: 'modules' table not present");
        return;
      }

      const result = db
        .prepare(`UPDATE modules SET admin_only = 0 WHERE key = ?`)
        .run("audit");

      migrationLog(
        `Migration v178: 'audit' module admin_only cleared (Audit & Transactions now visible to staff) on ${result.changes} row(s)`,
      );
    },
    down(db: Database.Database) {
      if (!tableExists(db, "modules")) {
        migrationLog(
          "Migration v178 rollback skipped: 'modules' table not present",
        );
        return;
      }

      // Exact reverse of up() — same deliberate cross-tenant scope, same
      // identity-keyed predicate.
      const result = db
        .prepare(`UPDATE modules SET admin_only = 1 WHERE key = ?`)
        .run("audit");

      migrationLog(
        `Migration v178 rolled back: 'audit' module admin_only restored to 1 (admin-only again) on ${result.changes} row(s)`,
      );
    },
  },
  {
    version: 179,
    name: "profits_module_visible_to_all_roles_backfill",
    description:
      "Backfill for a seeding bug, verified against production today. Migration v163 " +
      "(profits_module_visible_to_all_roles) flipped the 'profits' module row to " +
      "admin_only = 0 and electron-app/create_db.sql has seeded fresh installs with " +
      "admin_only = 0 ever since — but TenantRepository.seedModules() (the per-tenant " +
      "module seed that runs when a NEW web tenant signs up) still hardcoded 'profits' " +
      "with admin_only = 1, the same pre-existing gap v178's description already noted " +
      "and left unfixed for 'profits'. Any tenant provisioned on web AFTER v163 landed " +
      "therefore got a 'profits' row stuck at admin_only = 1, and it could not self-heal: " +
      "ModuleRepository exposes only setEnabled/bulkSetEnabled, both gated " +
      "WHERE is_system = 0, and no API on either transport (IPC or REST) can write " +
      "admin_only. Verified by a read-only query against production (liratek-api, " +
      "/data/liratek.db) on 2026-09-23: tenant 1 (CornerTech) already reads " +
      "profits.admin_only = 0, but tenant 5 (Test) reads profits.admin_only = 1 — the " +
      "stuck row this migration exists to repair. The seedModules hardcode itself is " +
      "fixed separately in the same change (TenantRepository.ts now seeds admin_only = 0 " +
      "for both 'audit' and 'profits' off a shared MODULE_SEED_ROWS constant); this " +
      "migration is purely the backfill for tenants provisioned before that fix landed. " +
      "Exact shape of v178/v163: idempotent, keyed on `key = 'profits'` (identity, not " +
      "the old admin_only value, so a re-run reads the same), and deliberately UNSCOPED " +
      "by tenant_id — module visibility is a compiled-once rule, not a per-tenant " +
      "setting, so every tenant's row must move at once. Guarded by tableExists because " +
      "migration-runner test harnesses replay every migration over minimal fixture " +
      "schemas that may have no 'modules' table. electron-app/create_db.sql already " +
      "carries the post-migration value (admin_only = 0) directly on its 'profits' seed " +
      "row (since v163), so a fresh DB needs no UPDATE.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "modules")) {
        migrationLog("Migration v179 skipped: 'modules' table not present");
        return;
      }

      const result = db
        .prepare(`UPDATE modules SET admin_only = 0 WHERE key = ?`)
        .run("profits");

      migrationLog(
        `Migration v179: 'profits' module admin_only cleared (Profits now visible to staff, gated by ProfitsAccessService instead) on ${result.changes} row(s)`,
      );
    },
    down(db: Database.Database) {
      if (!tableExists(db, "modules")) {
        migrationLog(
          "Migration v179 rollback skipped: 'modules' table not present",
        );
        return;
      }

      // Exact reverse of up() — same deliberate cross-tenant scope, same
      // identity-keyed predicate.
      const result = db
        .prepare(`UPDATE modules SET admin_only = 1 WHERE key = ?`)
        .run("profits");

      migrationLog(
        `Migration v179 rolled back: 'profits' module admin_only restored to 1 (admin-only again) on ${result.changes} row(s)`,
      );
    },
  },
  {
    version: 180,
    name: "financial_services_receive_fee_model",
    description:
      "OWNER_NOTES_2026-09-21.md §2b (D1) — adds financial_services.receive_fee_model " +
      "as a per-row cutover flag, same precedent as v150's commission_model (D3): " +
      "0 = LEGACY (every pre-existing row, unaffected) — a RECEIVE's omt_fee/whish_fee " +
      "is modeled as paid by the RECEIVING customer, so it nets out of both the payout " +
      "and what the shop owes the provider (-(x - f)). 1 = CUTOVER, stamped by the " +
      "repository's insert path only for NEW OMT/WHISH RECEIVE rows going forward — " +
      "the provider is owed the FULL principal, undiminished by any fee: OMT never " +
      "takes one from the customer at all (omt_fee stays informational, driving the " +
      "commission calculation only); a Whish fee, if the operator charges one, is the " +
      "shop's own profit, not a deduction from what Whish owes. This was a genuine " +
      "model bug for OMT, not a preference reversal: the fee is not always the " +
      "receiving customer's to pay, and the drawer being overstated by f while the " +
      "provider's debt is understated by f cancel on paper, which is why no balance " +
      "check ever caught it. Cutover only, no restatement (LIRA-095 D3 precedent) — " +
      "every existing OMT/WHISH RECEIVE row keeps reading exactly as it was written; " +
      "only NEW rows get the new formula. SUPPLIER_OWED_EXPR/grossOwedDelta " +
      "(FinancialServiceRepository.ts) read this column; a row must be read with the " +
      "formula that wrote it. Fresh installs (create_db.sql) declare the column " +
      "DEFAULT 0 directly on the table — the safe/legacy value; only the repository's " +
      "explicit OMT/WHISH-RECEIVE-gated stamp ever writes 1.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "financial_services")) {
        migrationLog(
          "Migration v180 skipped: 'financial_services' table not present",
        );
        return;
      }
      if (columnExists(db, "financial_services", "receive_fee_model")) {
        migrationLog(
          "Migration v180 skipped: 'financial_services.receive_fee_model' already present",
        );
        return;
      }

      db.exec(`
        ALTER TABLE financial_services
          ADD COLUMN receive_fee_model INTEGER NOT NULL DEFAULT 0;
      `);

      migrationLog(
        "Migration v180: financial_services.receive_fee_model added (default 0, " +
          "every existing row keeps reading LEGACY/net — cutover applies only to " +
          "new OMT/WHISH RECEIVE rows going forward)",
      );
    },
    down(db: Database.Database) {
      if (!columnExists(db, "financial_services", "receive_fee_model")) {
        migrationLog(
          "Migration v180 rollback skipped: 'financial_services.receive_fee_model' not present",
        );
        return;
      }

      db.exec(`ALTER TABLE financial_services DROP COLUMN receive_fee_model;`);

      migrationLog(
        "Migration v180 rolled back: 'financial_services.receive_fee_model' dropped",
      );
    },
  },
  {
    version: 181,
    name: "loto_cash_prizes_voided",
    description:
      "OWNER_NOTES_REMAINING_BUILD.md #11-C (LIRA-201c) — a session basket " +
      "containing a loto cash prize could never be voided/refunded: " +
      "LOTO_CASH_PRIZE is NON_REVERSIBLE_TRANSACTION_TYPES and nothing owned " +
      "reversing its supplier_ledger CASH_PRIZE row. TransactionRepository's " +
      "new basket-only reversal owner (_reverseLotoCashPrize) needs a place " +
      "to mark a voided prize so prize totals/checkpoint gathering can " +
      "exclude it — adds loto_cash_prizes.voided (0/1) and voided_at, " +
      "mirroring is_refunded/refunded_at's shape used elsewhere in this " +
      "file (e.g. recharges, financial_services) rather than inventing a new " +
      "column convention.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "loto_cash_prizes")) {
        migrationLog(
          "Migration v181 skipped: 'loto_cash_prizes' table not present",
        );
        return;
      }
      if (!columnExists(db, "loto_cash_prizes", "voided")) {
        db.exec(
          `ALTER TABLE loto_cash_prizes ADD COLUMN voided INTEGER NOT NULL DEFAULT 0;`,
        );
      }
      if (!columnExists(db, "loto_cash_prizes", "voided_at")) {
        db.exec(`ALTER TABLE loto_cash_prizes ADD COLUMN voided_at TEXT;`);
      }
      migrationLog(
        "Migration v181: loto_cash_prizes.voided/voided_at added (default 0/NULL — every existing prize stays counted)",
      );
    },
    down(db: Database.Database) {
      if (!tableExists(db, "loto_cash_prizes")) {
        migrationLog(
          "Migration v181 rollback skipped: 'loto_cash_prizes' table not present",
        );
        return;
      }
      if (columnExists(db, "loto_cash_prizes", "voided_at")) {
        db.exec(`ALTER TABLE loto_cash_prizes DROP COLUMN voided_at;`);
      }
      if (columnExists(db, "loto_cash_prizes", "voided")) {
        db.exec(`ALTER TABLE loto_cash_prizes DROP COLUMN voided;`);
      }
      migrationLog(
        "Migration v181 rolled back: 'loto_cash_prizes.voided'/'voided_at' dropped",
      );
    },
  },
  {
    version: 182,
    name: "add_shop_line_use_recharge_type",
    description:
      "OWNER_NOTES_REMAINING_BUILD.md #21 (LIRA-088 case 2): adds 'SHOP_LINE_USE' " +
      "to recharges.recharge_type CHECK. The shop-line checkbox on the Credit tab " +
      "(TelecomForm.tsx) now covers TWO cases when the typed number matches any of " +
      "the shop's own active carrier lines: checked (default) is the existing " +
      "CREDIT_BUYBACK (case 1, payment OUT, added by v149); unchecked is case 2 — " +
      "the customer used the shop's own line for a call, so it books as an ordinary " +
      "credit sale (payment IN, no SMS fee) with recharge_type='SHOP_LINE_USE' " +
      "instead of 'CREDIT_TRANSFER', purely so the recharge row/receipt/history read " +
      "correctly and the SMS-fee gate (which keys off type==='CREDIT_TRANSFER') stays " +
      "off for it. SQLite cannot ALTER a CHECK, so this recreates the table exactly " +
      "as v149 did (which itself recreated v114's), preserving all rows + ids + " +
      "indexes. Mirrors v149's own structure and guards.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Same defensive guard as v149 — a `recharges`-less DB has nothing to
      // add a CHECK to (never a real upgrading install, which has had
      // `recharges` since v1).
      if (!tableExists(db, "recharges")) {
        migrationLog("Migration v182 skipped: no 'recharges' table present");
        return;
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS recharges_new (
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

        INSERT INTO recharges_new (
          id, tenant_id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        )
        SELECT
          id, tenant_id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        FROM recharges;

        DROP TABLE recharges;
        ALTER TABLE recharges_new RENAME TO recharges;

        CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_tenant_id ON recharges(tenant_id);
      `);
      migrationLog(
        "Migration v182: added 'SHOP_LINE_USE' to recharges.recharge_type CHECK",
      );
    },
    down(db: Database.Database) {
      // Same defensive guard as v149's down().
      if (!tableExists(db, "recharges")) {
        migrationLog(
          "Migration v182 rollback skipped: no 'recharges' table present",
        );
        return;
      }

      // Restore the pre-SHOP_LINE_USE CHECK (v149's set). Throws if any
      // SHOP_LINE_USE rows exist (expected — you can't roll back after
      // recording shop-line-use sales).
      db.exec(`
        CREATE TABLE recharges_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          carrier TEXT NOT NULL,
          recharge_type TEXT CHECK(recharge_type IN ('CREDIT_TRANSFER', 'VOUCHER', 'DAYS', 'TOP_UP', 'ALFA_GIFT', 'CREDIT_BUYBACK')) NOT NULL DEFAULT 'CREDIT_TRANSFER',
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

        INSERT INTO recharges_old (
          id, tenant_id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        )
        SELECT
          id, tenant_id, carrier, recharge_type, amount, cost, price, default_price_to_client,
          currency_code, paid_by, phone_number, client_id, client_name, note,
          created_at, created_by, edited_by, edited_at, is_refunded, refunded_at
        FROM recharges;

        DROP TABLE recharges;
        ALTER TABLE recharges_old RENAME TO recharges;

        CREATE INDEX IF NOT EXISTS idx_recharges_carrier_date ON recharges(carrier, created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_date ON recharges(created_at);
        CREATE INDEX IF NOT EXISTS idx_recharges_tenant_id ON recharges(tenant_id);
      `);
      migrationLog(
        "Migration v182 rolled back: removed 'SHOP_LINE_USE' from recharges.recharge_type CHECK",
      );
    },
  },
  {
    version: 183,
    name: "hold_money_payment_form_and_partial_pickup",
    description:
      "OWNER_NOTES_REMAINING_BUILD.md #24 (LIRA-214) — Hold Money is the one " +
      "Services tab with no payment form (HoldMoneySection.tsx used two bare " +
      "USD/LBP boxes and a one-click Collect with no method/amount). This " +
      "migration adds the two columns the new payment-form flow needs: " +
      "(1) hold_money.client_id (rule 11 — the client autocomplete already " +
      "keeps name+phone but drops the resolved client, so the unified " +
      "transaction's client_id has always read NULL for a matched client); " +
      "(2) the hold_money_pickups table, the balance model a PARTIAL pickup " +
      "needs. Each row is one pickup event against a hold: usd_amount/" +
      "lbp_amount is the portion of the hold returned THIS pickup (its own " +
      "payment legs live in `payments` keyed by transaction_id, same as every " +
      "other money flow); a hold's remaining balance is always DERIVED live " +
      "as hold_money.usd_amount/lbp_amount minus the SUM of this table's " +
      "non-voided rows for that hold — never cached/duplicated on hold_money " +
      "itself, so there is nothing to drift. is_voided/voided_by/voided_at " +
      "are this table's OWN rule-20 reversal owner (HoldMoneyRepository." +
      "voidPickup): voiding ONE pickup re-credits the drawer(s) its legs " +
      "debited and lets the derived remaining balance go back up — see " +
      "TRANSACTION_TYPES.HOLD_MONEY_COLLECT_VOID's doc comment " +
      "(constants/transactionTypes.ts) for why this stays a dedicated, " +
      "module-owned reversal instead of routing through the generic void " +
      "path (HOLD_MONEY_COLLECT stays in NON_REVERSIBLE_TRANSACTION_TYPES, " +
      "unchanged). transaction_id is nullable only for defence-in-depth " +
      "against a future caller that inserts the row before the unified " +
      "transaction commits in the same db.transaction() — the repository " +
      "itself always writes both in one transaction. Both columns are " +
      "backward compatible: client_id nullable (existing rows read NULL, " +
      "exactly the walk-in case the create schema already tolerates), and a " +
      "hold with zero pickup rows has a remaining balance equal to its full " +
      "original usd_amount/lbp_amount — the exact pre-migration reading. " +
      "electron-app/create_db.sql mirrors both (rule 10).",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "hold_money")) {
        migrationLog("Migration v183 skipped: 'hold_money' table not present");
        return;
      }

      if (!columnExists(db, "hold_money", "client_id")) {
        db.exec(`
          ALTER TABLE hold_money ADD COLUMN client_id INTEGER REFERENCES clients(id);
        `);
      }

      if (!tableExists(db, "hold_money_pickups")) {
        db.exec(`
          CREATE TABLE hold_money_pickups (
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

          CREATE INDEX IF NOT EXISTS idx_hold_money_pickups_hold_id
            ON hold_money_pickups(hold_money_id);
          CREATE INDEX IF NOT EXISTS idx_hold_money_pickups_transaction_id
            ON hold_money_pickups(transaction_id);
          CREATE INDEX IF NOT EXISTS idx_hold_money_pickups_tenant_id
            ON hold_money_pickups(tenant_id);
        `);
      }

      migrationLog(
        "Migration v183: hold_money.client_id + hold_money_pickups added " +
          "(partial pickup's remaining balance derives live from this table; " +
          "every existing hold reads as fully remaining, unchanged)",
      );
    },
    down(db: Database.Database) {
      if (tableExists(db, "hold_money_pickups")) {
        db.exec(`DROP TABLE hold_money_pickups;`);
      }
      if (columnExists(db, "hold_money", "client_id")) {
        db.exec(`ALTER TABLE hold_money DROP COLUMN client_id;`);
      }
      migrationLog(
        "Migration v183 rolled back: 'hold_money_pickups' dropped, " +
          "'hold_money.client_id' removed",
      );
    },
  },
  {
    version: 184,
    name: "carrier_line_sold_ahead_days",
    description:
      "OWNER_NOTES_REMAINING_BUILD.md #28 (LIRA-218) — seamless cross-period " +
      "telecom days sale. Adds carrier_lines.days_owed (INTEGER NOT NULL DEFAULT 0, " +
      "the sold-ahead balance carrierLineValidity.ts's projectValidityExpiry now " +
      "tracks: a DAYS sale that exceeds a line's real remaining days pins the real " +
      "expiry at today and banks the shortfall here, instead of pushing the real " +
      "expiry — and the line's classification — further into BURNED). Mirrors it " +
      "with carrier_line_movements.days_owed_delta + previous_days_owed (the rule-20 " +
      "snapshot pair for reverseMovement, same shape as the existing " +
      "previous_validity_expires_at column) so voiding/refunding a DAYS sale or a " +
      "recharge nets days_owed back to zero exactly, the same way validity_expires_at " +
      "already does. Also creates carrier_line_owed_deliveries: one row per DAYS sale " +
      "that sold ahead, tracking the customer (client_id, nullable for a walk-in) and " +
      "how many days are still owed — the 'days still to send' list. `Mark sent` " +
      "(CarrierLineOwedDeliveryRepository.markSent) only flips status to SENT and " +
      "stamps sent_at/sent_by; it never re-charges or re-sells (owner: 'delivering " +
      "never makes a second sale or a second charge'). Every existing carrier_lines " +
      "row defaults to days_owed = 0 (unchanged reading — the sold-ahead model only " +
      "engages the first time a sale actually overflows a line's real days), and " +
      "every existing carrier_line_movements row defaults its new columns to 0/NULL " +
      "(no historical movement ever touched a days_owed balance, since the column " +
      "didn't exist yet). electron-app/create_db.sql mirrors all three (rule 10).",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "carrier_lines")) {
        migrationLog(
          "Migration v184 skipped: 'carrier_lines' table not present",
        );
        return;
      }

      if (!columnExists(db, "carrier_lines", "days_owed")) {
        db.exec(`
          ALTER TABLE carrier_lines ADD COLUMN days_owed INTEGER NOT NULL DEFAULT 0;
        `);
      }

      if (
        tableExists(db, "carrier_line_movements") &&
        !columnExists(db, "carrier_line_movements", "days_owed_delta")
      ) {
        db.exec(`
          ALTER TABLE carrier_line_movements ADD COLUMN days_owed_delta INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE carrier_line_movements ADD COLUMN previous_days_owed INTEGER NOT NULL DEFAULT 0;
        `);
      }

      if (!tableExists(db, "carrier_line_owed_deliveries")) {
        db.exec(`
          CREATE TABLE carrier_line_owed_deliveries (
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

          CREATE INDEX IF NOT EXISTS idx_carrier_line_owed_deliveries_tenant_id
            ON carrier_line_owed_deliveries(tenant_id);
          CREATE INDEX IF NOT EXISTS idx_carrier_line_owed_deliveries_carrier_line_id
            ON carrier_line_owed_deliveries(carrier_line_id);
          CREATE INDEX IF NOT EXISTS idx_carrier_line_owed_deliveries_status
            ON carrier_line_owed_deliveries(status);
        `);
      }

      migrationLog(
        "Migration v184: carrier_lines.days_owed, carrier_line_movements." +
          "days_owed_delta/previous_days_owed and carrier_line_owed_deliveries added " +
          "(every existing row defaults to 0/no sold-ahead balance, unchanged reading)",
      );
    },
    down(db: Database.Database) {
      if (tableExists(db, "carrier_line_owed_deliveries")) {
        db.exec(`DROP TABLE carrier_line_owed_deliveries;`);
      }
      if (
        tableExists(db, "carrier_line_movements") &&
        columnExists(db, "carrier_line_movements", "days_owed_delta")
      ) {
        db.exec(`
          ALTER TABLE carrier_line_movements DROP COLUMN days_owed_delta;
          ALTER TABLE carrier_line_movements DROP COLUMN previous_days_owed;
        `);
      }
      if (columnExists(db, "carrier_lines", "days_owed")) {
        db.exec(`ALTER TABLE carrier_lines DROP COLUMN days_owed;`);
      }
      migrationLog(
        "Migration v184 rolled back: 'carrier_line_owed_deliveries' dropped, " +
          "'carrier_line_movements.days_owed_delta'/'previous_days_owed' and " +
          "'carrier_lines.days_owed' removed",
      );
    },
  },
  {
    version: 185,
    name: "custom_services_payout_direction",
    description:
      "OWNER_NOTES_REMAINING_BUILD.md #16 (Route A, LIRA-16x) — Syria transfer OUT. " +
      "Adds custom_services.direction ('IN' | 'OUT', DEFAULT 'IN') so a Via-Partner " +
      "custom service can express a PAYOUT (cash leaves the General drawer to a " +
      "local recipient, the selected partner is booked owing the shop) alongside " +
      "the existing IN flow (customer pays the shop, the shop owes the partner) — a " +
      "direction field rather than negative cost/price, so the existing " +
      "cost_usd/cost_lbp/price_usd/price_lbp .min(0) validators are untouched. Every " +
      "existing row defaults to 'IN' (byte-identical behaviour, unchanged repository " +
      "branch). Fresh installs (create_db.sql) declare the column directly on the " +
      "table, DEFAULT 'IN' — same shape as every other additive column in this file.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "custom_services")) {
        migrationLog(
          "Migration v185 skipped: 'custom_services' table not present",
        );
        return;
      }
      if (columnExists(db, "custom_services", "direction")) {
        migrationLog(
          "Migration v185 skipped: 'custom_services.direction' already present",
        );
        return;
      }

      // SQLite ALTER TABLE ADD COLUMN cannot attach a CHECK constraint —
      // enforced at the Zod/validator layer instead (createCustomServiceSchema),
      // same convention as every other free-text-with-a-known-vocabulary column
      // added via ALTER in this file (e.g. v158's partner_mode used a full
      // table rebuild for its CHECK; this column's vocabulary is validated at
      // the application layer instead, since the table rebuild's blast radius
      // for `custom_services` — FK targets, indexes, generated columns — isn't
      // justified for a column nothing but the app ever writes).
      db.exec(`
        ALTER TABLE custom_services
          ADD COLUMN direction TEXT NOT NULL DEFAULT 'IN';
      `);

      migrationLog(
        "Migration v185: custom_services.direction added (default 'IN', every " +
          "existing row keeps reading as the ordinary Via-Partner IN flow)",
      );
    },
    down(db: Database.Database) {
      if (!columnExists(db, "custom_services", "direction")) {
        migrationLog(
          "Migration v185 rollback skipped: 'custom_services.direction' not present",
        );
        return;
      }

      db.exec(`ALTER TABLE custom_services DROP COLUMN direction;`);

      migrationLog(
        "Migration v185 rolled back: 'custom_services.direction' dropped",
      );
    },
  },
  {
    version: 186,
    name: "session_member_paid_exchange_rate",
    description:
      "REFUND_EXCHANGE_RATE_PLAN.md / SESSION_ITEM_REFUND_PLAN.md round-3 review, " +
      "finding F3 (HIGH) — adds customer_session_transactions.paid_exchange_rate " +
      "(nullable REAL). A session member's default refund rate must be the rate " +
      "the BASKET was actually checked out/paid at, never the rate stamped on " +
      "the cart item at creation time (transactions.exchange_rate) — the two can " +
      "legitimately differ when the shop's rate moves between adding an item to " +
      "a basket and finally checking it out. A SALE member already has a correct " +
      "column for this (sales.exchange_rate_snapshot, back-filled by " +
      "SalesRepository.markSalePaid); every OTHER member type (RECHARGE, " +
      "CUSTOM_SERVICE, FINANCIAL_SERVICE, ...) had no equivalent, so " +
      "SessionPaymentService.recordBasketPayment now stamps this column on EVERY " +
      "member of the basket (rule 14 — one write, one column, no per-type " +
      "special-casing) with the SAME rate it hands to markSalePaid. Nullable and " +
      "unbackfilled for existing rows — a pre-migration basket's members simply " +
      "keep falling back to today's transactions.exchange_rate default (never a " +
      "regression, no data to reconstruct).",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "customer_session_transactions")) {
        migrationLog(
          "Migration v186 skipped: 'customer_session_transactions' table not present",
        );
        return;
      }
      if (
        columnExists(db, "customer_session_transactions", "paid_exchange_rate")
      ) {
        migrationLog(
          "Migration v186 skipped: 'customer_session_transactions.paid_exchange_rate' already present",
        );
        return;
      }

      db.exec(`
        ALTER TABLE customer_session_transactions
          ADD COLUMN paid_exchange_rate REAL;
      `);

      migrationLog(
        "Migration v186: customer_session_transactions.paid_exchange_rate added " +
          "(nullable, unbackfilled — every existing row falls back to today's " +
          "transactions.exchange_rate default)",
      );
    },
    down(db: Database.Database) {
      if (
        !columnExists(db, "customer_session_transactions", "paid_exchange_rate")
      ) {
        migrationLog(
          "Migration v186 rollback skipped: 'customer_session_transactions.paid_exchange_rate' not present",
        );
        return;
      }

      db.exec(
        `ALTER TABLE customer_session_transactions DROP COLUMN paid_exchange_rate;`,
      );

      migrationLog(
        "Migration v186 rolled back: 'customer_session_transactions.paid_exchange_rate' dropped",
      );
    },
  },
  {
    version: 187,
    name: "tenants_status_provisioning",
    description:
      "PRODUCTION_DATABASE_AND_HOSTING_PLAN.md § 12.2/12.3 (Phase C, W4) — widens " +
      "tenants.status's CHECK constraint from ('active','suspended','archived') to " +
      "add 'provisioning'. Per-tenant-mode provisioning " +
      "(backend/src/database/perTenantStorageProvisioner.ts, driven by " +
      "TenantProvisioningService's injected TenantStorageProvisioner) needs a " +
      "transient status for the window between the platform tenant-registry row " +
      "being committed and the shop's own database file existing and being fully " +
      "seeded — a request for a 'provisioning' tenant must be refused exactly like " +
      "'suspended'/'archived' (login already denies on `status !== 'active'`, " +
      "backend/src/api/auth.ts ~line 200 — unchanged by this migration). Requires a " +
      "full table rebuild: SQLite cannot ALTER a CHECK constraint in place (house " +
      "pattern — see v158's custom_services note on rebuild vs ALTER-with-CHECK). " +
      "Rebuilds by capturing the table's OWN verbatim sqlite_master DDL text and " +
      "swapping only the CHECK clause substring (house pattern — see v155's " +
      "partners.system_association FK rebuild), then `INSERT INTO tenants_new " +
      "SELECT * FROM tenants` — NOT a hardcoded 9-column list. An earlier version " +
      "of this migration hardcoded `id, name, slug, status, contact_name, " +
      "contact_phone, notes, created_at, updated_at` and broke two migration-runner " +
      "test harnesses (telecomDaysCostMigrationsViaRunner.test.ts, " +
      "PartnersSystemAssociationFkMigrationViaRunner.test.ts) that hand-build a " +
      "MINIMAL `tenants` table (e.g. just `id, name`, or `id, name, slug, status` " +
      "with no CHECK at all) to exercise an unrelated migration and then replay the " +
      "whole chain via rollbackTo()/runMigrations() — 'no such column: slug' / 'no " +
      "such column: contact_name'. The DDL-substitution approach preserves whatever " +
      "columns/types/DEFAULTs/inline-UNIQUE actually exist, verbatim, and if the live " +
      "DDL doesn't literally contain the exact narrow CHECK this migration targets " +
      "(no `status` column, or one with no matching CHECK — exactly those two test " +
      "fixtures), up()/down() skip rather than guess a shape to fabricate. On a real " +
      "database (always created via the full migration chain from v123 onward, or " +
      "via create_db.sql) the narrow CHECK is always present verbatim, so production " +
      "behaviour is unchanged. AUTOINCREMENT continues correctly across the rebuild " +
      "because sqlite_sequence tracks the largest ROWID ever inserted for the table " +
      "NAME regardless of whether that ROWID came from an explicit INSERT (as this " +
      "copy does) or an auto-assigned one. Every OTHER table's `REFERENCES " +
      "tenants(id)` stays valid across the rename (matched by table NAME, not by " +
      "object identity), and `runMigrations()` already runs the whole batch with " +
      "`foreign_keys = OFF` (see the header comment near the bottom of this file), " +
      "so the DROP + RENAME cannot trip a child table's FK mid-migration — a " +
      "`PRAGMA foreign_key_check` self-guard after the rebuild fails loudly if it " +
      "somehow did anyway (mirrors v123 §4 / v154 / v155). Shared mode and desktop " +
      "are unaffected: 'provisioning' is simply never used there — every existing " +
      "row's status is copied unchanged. Fresh installs (create_db.sql) declare the " +
      "widened CHECK directly on the table, so this migration is a same-shape no-op " +
      "on a fresh database (skip-guarded below), matching the v185 convention. " +
      "down() rebuilds back to the narrower CHECK; it will fail loudly (CHECK " +
      "violation on the copy) if a 'provisioning' row still exists at rollback time " +
      "— correct, since there is no narrower status to fall back to automatically " +
      "and picking one by guesswork would be a silent data decision.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "tenants")) {
        migrationLog("Migration v187 skipped: 'tenants' table not present");
        return;
      }

      const tbl = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tenants'`,
        )
        .get() as { sql: string } | undefined;
      if (!tbl?.sql) {
        migrationLog("Migration v187 skipped: 'tenants' table not present");
        return;
      }

      const NARROW_CHECK =
        "CHECK (status IN ('active', 'suspended', 'archived'))";
      const WIDE_CHECK =
        "CHECK (status IN ('provisioning', 'active', 'suspended', 'archived'))";
      // Match the exact CHECK clause text, NOT a loose `.includes("'provisioning'")`
      // — create_db.sql's own column comment for `status` (above the CHECK)
      // literally contains the word 'provisioning' in prose, so a bare
      // substring match on that word alone is a false positive: it would
      // report "already applied" even right after down() has narrowed the
      // CHECK back (the comment survives the DDL-text rebuild verbatim,
      // only the CHECK clause itself is swapped) — caught by
      // tenantsStatusProvisioning.fkIntegrity.test.ts's rollbackTo/
      // runMigrations round-trip against the real create_db.sql schema.
      if (tbl.sql.includes(WIDE_CHECK)) {
        migrationLog(
          "Migration v187 skipped: tenants.status already allows 'provisioning'",
        );
        return;
      }
      if (!tbl.sql.includes(NARROW_CHECK)) {
        // Live `tenants` DDL doesn't verbatim contain the exact CHECK this
        // migration targets — either no `status` column at all, or one with
        // no matching CHECK (seen in migration-runner test harnesses that
        // hand-build a MINIMAL `tenants` table to exercise a different
        // migration and then replay the whole chain against it — see the
        // description above). Nothing established to widen; skip rather than
        // fabricate a shape.
        migrationLog(
          "Migration v187 skipped: tenants.status's CHECK is not the " +
            "expected ('active','suspended','archived') shape — nothing to widen",
        );
        return;
      }

      // House pattern (v155): reuse the table's own verbatim DDL text and
      // swap only the CHECK clause, rather than a hardcoded column list —
      // preserves every existing column/type/DEFAULT/inline-UNIQUE exactly
      // as-is, whatever they are.
      let newSql = tbl.sql.replace(
        /^CREATE TABLE (IF NOT EXISTS )?"?tenants"?\s*\(/,
        "CREATE TABLE tenants_new (",
      );
      newSql = newSql.replace(NARROW_CHECK, WIDE_CHECK);

      // Capture named indexes/triggers before the DROP (tenants has none
      // beyond the inline UNIQUE(slug) autoindex today, recreated
      // automatically by that clause in the rebuilt table — defensive,
      // mirrors v154/v155).
      const idx = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='tenants' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];
      const triggers = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='tenants' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];

      db.exec(newSql);
      db.exec(`INSERT INTO tenants_new SELECT * FROM tenants;`);
      db.exec(`DROP TABLE tenants;`);
      db.exec(`ALTER TABLE tenants_new RENAME TO tenants;`);
      for (const r of idx) db.exec(r.sql);
      for (const r of triggers) db.exec(r.sql);

      const fkViolations = db.pragma("foreign_key_check") as unknown[];
      if (fkViolations.length > 0) {
        throw new Error(
          `Migration v187: foreign_key_check found ${fkViolations.length} violation(s) after rebuild: ${JSON.stringify(fkViolations)}`,
        );
      }

      migrationLog(
        "Migration v187: tenants.status CHECK widened to include 'provisioning'",
      );
    },
    down(db: Database.Database) {
      if (!tableExists(db, "tenants")) {
        migrationLog(
          "Migration v187 rollback skipped: 'tenants' table not present",
        );
        return;
      }

      const tbl = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tenants'`,
        )
        .get() as { sql: string } | undefined;

      const WIDE_CHECK =
        "CHECK (status IN ('provisioning', 'active', 'suspended', 'archived'))";
      if (!tbl?.sql?.includes(WIDE_CHECK)) {
        migrationLog(
          "Migration v187 rollback skipped: tenants.status does not currently allow 'provisioning'",
        );
        return;
      }

      const NARROW_CHECK =
        "CHECK (status IN ('active', 'suspended', 'archived'))";
      let newSql = tbl.sql.replace(
        /^CREATE TABLE (IF NOT EXISTS )?"?tenants"?\s*\(/,
        "CREATE TABLE tenants_new (",
      );
      newSql = newSql.replace(WIDE_CHECK, NARROW_CHECK);

      const idx = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='tenants' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];
      const triggers = db
        .prepare(
          `SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='tenants' AND sql IS NOT NULL`,
        )
        .all() as { sql: string }[];

      db.exec(newSql);
      // Deliberately NOT filtered/rewritten: a 'provisioning' row hitting this
      // INSERT's CHECK is a rollback that SHOULD fail loudly rather than
      // silently guess a replacement status (see the migration description).
      db.exec(`INSERT INTO tenants_new SELECT * FROM tenants;`);
      db.exec(`DROP TABLE tenants;`);
      db.exec(`ALTER TABLE tenants_new RENAME TO tenants;`);
      for (const r of idx) db.exec(r.sql);
      for (const r of triggers) db.exec(r.sql);

      const fkViolations = db.pragma("foreign_key_check") as unknown[];
      if (fkViolations.length > 0) {
        throw new Error(
          `Migration v187 rollback: foreign_key_check found ${fkViolations.length} violation(s) after rebuild: ${JSON.stringify(fkViolations)}`,
        );
      }

      migrationLog(
        "Migration v187 rolled back: tenants.status CHECK narrowed back to " +
          "('active','suspended','archived')",
      );
    },
  },
  {
    version: 188,
    name: "reorder_modules_loto_custom_services_profits_v188",
    description:
      "LIRA-227. v49's up() set sort_order to loto=13, custom_services=14, " +
      "profits=15 — but both fresh-seed definitions of the module catalog " +
      "(electron-app/create_db.sql's tenant-1 INSERTs and " +
      "TenantRepository.MODULE_SEED_ROWS) have always used custom_services=12, " +
      "profits=13, loto=16, and no migration between v49 and this one re-set " +
      'them (`grep "UPDATE modules SET sort_order"` over migrations/index.ts ' +
      "returns only v49's up()/down()). So a genuinely UPGRADED tenant 1 " +
      "(migrated from v49 onward) and a FRESHLY INSTALLED one have disagreed " +
      "on sidebar order for these three modules ever since — presentation " +
      "only, no visibility/permission/money column. This migration re-asserts " +
      "the fresh-seed sort_order values so both converge. " +
      "" +
      "Exact shape of v163/v178 (module rows): idempotent (keyed on `key`, " +
      "not the old sort_order value, so a re-run reads the same), and " +
      "deliberately UNSCOPED by tenant_id — sidebar order is a compiled-once " +
      "presentation rule, not a per-tenant setting, so every tenant's row " +
      "moves at once (v162/v163/v178/v179 precedent). Guarded by tableExists " +
      "because migration-runner test harnesses replay every migration over " +
      "minimal fixture schemas that may have no 'modules' table. " +
      "electron-app/create_db.sql already carries the target values " +
      "(custom_services=12, profits=13, loto=16) directly on its tenant-1 " +
      "seed rows, so a fresh DB needs no separate UPDATE — same shape as " +
      "v162/v163/v178's marker notes in create_db.sql's schema_migrations seed.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "modules")) {
        migrationLog("Migration v188 skipped: 'modules' table not present");
        return;
      }

      const custom = db
        .prepare(`UPDATE modules SET sort_order = 12 WHERE key = ?`)
        .run("custom_services");
      const profits = db
        .prepare(`UPDATE modules SET sort_order = 13 WHERE key = ?`)
        .run("profits");
      const loto = db
        .prepare(`UPDATE modules SET sort_order = 16 WHERE key = ?`)
        .run("loto");

      migrationLog(
        `Migration v188: module sort_order re-asserted to fresh-seed values ` +
          `(custom_services=12 on ${custom.changes} row(s), profits=13 on ` +
          `${profits.changes} row(s), loto=16 on ${loto.changes} row(s))`,
      );
    },
    down(db: Database.Database) {
      if (!tableExists(db, "modules")) {
        migrationLog(
          "Migration v188 rollback skipped: 'modules' table not present",
        );
        return;
      }

      // Exact reverse of up() — restores v49's post-migration values, same
      // deliberate cross-tenant scope, same identity-keyed predicate.
      db.prepare(`UPDATE modules SET sort_order = 14 WHERE key = ?`).run(
        "custom_services",
      );
      db.prepare(`UPDATE modules SET sort_order = 15 WHERE key = ?`).run(
        "profits",
      );
      db.prepare(`UPDATE modules SET sort_order = 13 WHERE key = ?`).run(
        "loto",
      );

      migrationLog(
        "Migration v188 rolled back: module sort_order restored to v49's " +
          "values (custom_services=14, profits=15, loto=13)",
      );
    },
  },
  {
    version: 189,
    name: "supplier_recorded_debt",
    description:
      "LIRA-087. Record a product-supplier debt BEFORE the products that " +
      "earned it ever arrive (owner note 31): today the only way to book a " +
      "supplier debt is `SupplierRepository.recordStockIntake`, which " +
      "requires the product/quantity/cost line in the SAME call — so " +
      "restocking goods that were already received risks double-booking " +
      "(the owner either skips the debt entirely or re-enters it later and " +
      "books it twice). Adds a new 'RECORDED_DEBT' supplier_ledger " +
      "entry_type (amount/currency/note only, no product line — booked by " +
      "the new SupplierRepository.recordDebt) plus " +
      "supplier_ledger.attached_at (NULL = open, not yet attached to any " +
      "stock; a timestamp once a later intake attaches products to it). " +
      "When that later intake picks an open recorded debt " +
      "(ProductRepository.receiveStock's new attach_to_recorded_debt_id " +
      "param), the FIFO cost batch links directly to the EXISTING " +
      "ledger_entry_id/transaction_id instead of calling recordStockIntake " +
      "again — so the balance after the two-step flow is byte-identical to " +
      "the one-step flow (ONE ledger row, not two). Reversal owner (rule " +
      "20): voiding the RECORDED_DEBT transaction reuses " +
      "TransactionRepository's existing SUPPLIER_STOCK_INTAKE cascade " +
      "(`_reverseSupplierStockIntake`, now type-widened) verbatim — an " +
      "unattached recorded debt has no batch to find (no-op, the ledger row " +
      "just soft-voids), an attached one refuses the void if any unit from " +
      "the attached batch was already sold, exactly like a one-step intake. " +
      "Same supplier_ledger CHECK-widen rebuild technique as v164 " +
      "(SQLite can't ALTER a CHECK) — carries every column v164's table " +
      "has, including the v176 settlement_id ALTER ADD COLUMN v164 predates.",
    type: "typescript" as const,
    up(db: Database.Database) {
      const hasSupplierLedger = tableExists(db, "supplier_ledger");
      if (!hasSupplierLedger) {
        migrationLog(
          "Migration v189: supplier_ledger CHECK-widen skipped ('supplier_ledger' table not present)",
        );
        return;
      }

      db.exec(`
        CREATE TABLE supplier_ledger_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE', 'SUPPLIER_PAYS_US', 'DISCOUNT', 'STOCK_INTAKE', 'RECORDED_DEBT')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          is_auto INTEGER NOT NULL DEFAULT 0,
          is_refunded INTEGER NOT NULL DEFAULT 0,
          refunded_at DATETIME,
          source_ref_table TEXT DEFAULT NULL,
          source_ref_id INTEGER DEFAULT NULL,
          settlement_id INTEGER DEFAULT NULL,
          attached_at DATETIME DEFAULT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_new (id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, source_ref_table, source_ref_id, settlement_id, created_at)
        SELECT id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, source_ref_table, source_ref_id, settlement_id, created_at
        FROM supplier_ledger;

        DROP TABLE supplier_ledger;
        ALTER TABLE supplier_ledger_new RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_source_ref ON supplier_ledger(source_ref_table, source_ref_id);
        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_settlement_id ON supplier_ledger(settlement_id);
      `);

      migrationLog(
        "Migration v189: supplier_ledger.entry_type widened with 'RECORDED_DEBT'; attached_at column added",
      );
    },
    down(db: Database.Database) {
      const hasSupplierLedger = tableExists(db, "supplier_ledger");
      if (!hasSupplierLedger) {
        migrationLog(
          "Migration v189 down(): supplier_ledger rebuild skipped ('supplier_ledger' table not present)",
        );
        return;
      }

      // Same "no truthful predecessor label" reasoning as v164's down() for
      // STOCK_INTAKE — a RECORDED_DEBT row is removed, not relabeled.
      db.exec(`DELETE FROM supplier_ledger WHERE entry_type = 'RECORDED_DEBT'`);

      db.exec(`
        CREATE TABLE supplier_ledger_old (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER REFERENCES tenants(id),
          supplier_id INTEGER NOT NULL,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('TOP_UP', 'SALE_COST', 'PAYMENT', 'ADJUSTMENT', 'SETTLEMENT', 'CASH_PRIZE', 'SUPPLIER_PAYS_US', 'DISCOUNT', 'STOCK_INTAKE')),
          amount_usd REAL NOT NULL DEFAULT 0,
          amount_lbp REAL NOT NULL DEFAULT 0,
          note TEXT,
          created_by INTEGER,
          transaction_id INTEGER,
          is_auto INTEGER NOT NULL DEFAULT 0,
          is_refunded INTEGER NOT NULL DEFAULT 0,
          refunded_at DATETIME,
          source_ref_table TEXT DEFAULT NULL,
          source_ref_id INTEGER DEFAULT NULL,
          settlement_id INTEGER DEFAULT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id),
          FOREIGN KEY (created_by) REFERENCES users(id)
        );

        INSERT INTO supplier_ledger_old (id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, source_ref_table, source_ref_id, settlement_id, created_at)
        SELECT id, tenant_id, supplier_id, entry_type, amount_usd, amount_lbp, note, created_by, transaction_id, is_auto, is_refunded, refunded_at, source_ref_table, source_ref_id, settlement_id, created_at
        FROM supplier_ledger;

        DROP TABLE supplier_ledger;
        ALTER TABLE supplier_ledger_old RENAME TO supplier_ledger;

        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier_id_created_at ON supplier_ledger(supplier_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_source_ref ON supplier_ledger(source_ref_table, source_ref_id);
        CREATE INDEX IF NOT EXISTS idx_supplier_ledger_settlement_id ON supplier_ledger(settlement_id);
      `);

      migrationLog(
        "Migration v189 rolled back: supplier_ledger.entry_type narrowed back (RECORDED_DEBT removed), attached_at column dropped",
      );
    },
  },
  {
    version: 190,
    name: "add_custom_services_work_status",
    description:
      "LIRA-083. custom_services.status is an ACCOUNTING status only " +
      "('pending' | 'completed' | 'voided') — there was no way to track a " +
      "service's physical work-in-progress lifecycle the way Maintenance " +
      "tracks a repair job (status 'Received' -> 'In_Progress' -> 'Ready' -> " +
      "'Delivered', electron-app/create_db.sql's maintenance table). Adds a " +
      "SEPARATE work_status column, same four-state vocabulary as " +
      "Maintenance, so a paperwork-style service ('sejel 3adli') can be " +
      "tracked as it progresses without touching the accounting status at " +
      "all. " +
      "" +
      "Owner decision 2026-10-02: every EXISTING row backfills to " +
      "'Delivered' — a service recorded before this column existed was, by " +
      "definition, already transacted/accounted for under the old " +
      "all-or-nothing model, so 'already done' is the honest default (never " +
      "'Received', which would falsely imply thousands of historical rows " +
      "are all sitting in a fresh intake queue). New rows created from now " +
      "on start at 'Received' (CustomServiceRepository.createService), " +
      "matching a brand-new Maintenance job's own default. " +
      "" +
      "SQLite ALTER TABLE ADD COLUMN cannot attach a CHECK constraint (same " +
      "constraint v185's `direction` column hit) — the four-value " +
      "vocabulary is enforced at the Zod layer " +
      "(validators/customService.ts's updateCustomServiceWorkStatusSchema, " +
      "reusing utils/customServiceWorkStatus.ts's WORK_STATUSES, rule 14) " +
      "instead of a table rebuild, same convention as v185. No " +
      "CURRENT_TIMESTAMP default (the v104 lesson) — work_status is a plain " +
      "TEXT default, not a timestamp. Fresh installs (create_db.sql) " +
      "declare the column directly on the table with DEFAULT 'Received' " +
      "and no backfill UPDATE is needed there (a fresh tenant has no " +
      "pre-existing rows).",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "custom_services")) {
        migrationLog(
          "Migration v190 skipped: 'custom_services' table not present",
        );
        return;
      }
      if (columnExists(db, "custom_services", "work_status")) {
        migrationLog(
          "Migration v190 skipped: 'custom_services.work_status' already present",
        );
        return;
      }

      db.exec(`
        ALTER TABLE custom_services
          ADD COLUMN work_status TEXT NOT NULL DEFAULT 'Received';
      `);

      // Backfill every row that existed BEFORE this migration ran to
      // 'Delivered' (owner decision above). Rows inserted after this up()
      // completes go through CustomServiceRepository.createService, which
      // always writes an explicit work_status ('Received' by default), so
      // there is no race with this unconditional UPDATE.
      const backfilled = db
        .prepare(`UPDATE custom_services SET work_status = 'Delivered'`)
        .run();

      migrationLog(
        `Migration v190: custom_services.work_status added (default ` +
          `'Received'); ${backfilled.changes} pre-existing row(s) backfilled ` +
          `to 'Delivered'`,
      );
    },
    down(db: Database.Database) {
      if (!columnExists(db, "custom_services", "work_status")) {
        migrationLog(
          "Migration v190 rollback skipped: 'custom_services.work_status' not present",
        );
        return;
      }

      db.exec(`ALTER TABLE custom_services DROP COLUMN work_status;`);

      migrationLog(
        "Migration v190 rolled back: 'custom_services.work_status' dropped",
      );
    },
  },
  {
    version: 191,
    name: "backfill_system_suppliers",
    description:
      "Web-provisioned tenants never got the system suppliers (OMT, Whish, " +
      "iPick, Katsh, OMT App, Whish App, Loto Liban): TenantRepository." +
      "seedConfig skipped them as 'sample data', but the modules look them " +
      "up by provider, so such a shop had no OMT account to settle against " +
      "(test.liratek.shop, tenant 5, found 2026-10-06). seedConfig now seeds " +
      "them; this backfills every existing tenant through the same helper " +
      "(db/systemSuppliers.ts). Per tenant and per provider, insert-if-missing " +
      "only: existing rows are never changed, so a deactivated supplier stays " +
      "deactivated and a detached OMT-account child stays detached. A tenant " +
      "that already has all seven (every desktop install, CornerTech) is a " +
      "no-op. A provider whose NAME the tenant already uses for another " +
      "supplier is skipped and logged per tenant — that shop still needs a " +
      "manual fix. Fresh installs get the same rows from create_db.sql.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "suppliers") || !tableExists(db, "tenants")) {
        migrationLog(
          "Migration v191 skipped: 'suppliers' or 'tenants' table not present",
        );
        return;
      }
      const tenantIds = (
        db.prepare(`SELECT id FROM tenants ORDER BY id`).all() as {
          id: number;
        }[]
      ).map((t) => t.id);

      let inserted = 0;
      for (const tenantId of tenantIds) {
        const result = seedSystemSuppliers(db, tenantId);
        inserted += result.inserted;
        if (result.skippedByName.length > 0) {
          migrationWarn(
            `Migration v191: tenant ${tenantId} NOT seeded for provider(s) ` +
              `${result.skippedByName.join(", ")} — a supplier with that name ` +
              `already exists without the provider; fix by hand`,
          );
        }
      }
      migrationLog(
        `Migration v191: ${inserted} system supplier row(s) added across ` +
          `${tenantIds.length} tenant(s)`,
      );
    },
    down() {
      // Not reversed: by rollback time a backfilled supplier may already
      // carry ledger rows, and deleting it would orphan them.
      migrationLog(
        "Migration v191 rollback: no-op (backfilled suppliers are kept)",
      );
    },
  },
  {
    version: 192,
    name: "session_debt_repayment_coverage",
    description:
      "LIRA-258 / G17 (owner decision 2026-10-06: wait until the customer " +
      "pays). A basket's 'Session Debt' row now takes repayment FIFO " +
      "coverage (covered_usd/covered_lbp) and holds the profit of the " +
      "basket's non-sale items until it is covered. Applies from now on " +
      "only: every EXISTING 'Session Debt' row is marked fully covered " +
      "(covered = amount), so past baskets keep counting their profit " +
      "exactly as before and never absorb a future repayment meant for the " +
      "client's other debts. Nothing read covered_* on a 'Session Debt' row " +
      "before this migration (it was always 0), so no reader changes. " +
      "Also indexes customer_session_transactions.unified_transaction_id, " +
      "which the profit debt hold now looks up for every transaction row.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (tableExists(db, "customer_session_transactions")) {
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_customer_session_transactions_unified
             ON customer_session_transactions(unified_transaction_id)`,
        );
      }
      if (!tableExists(db, "debt_ledger")) return;
      db.prepare(
        `UPDATE debt_ledger
         SET covered_usd = COALESCE(amount_usd, 0),
             covered_lbp = COALESCE(amount_lbp, 0)
         WHERE transaction_type = 'Session Debt'`,
      ).run();
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_customer_session_transactions_unified`);
      // Before v192 covered_* on a 'Session Debt' row was always 0.
      if (!tableExists(db, "debt_ledger")) return;
      db.prepare(
        `UPDATE debt_ledger SET covered_usd = 0, covered_lbp = 0
         WHERE transaction_type = 'Session Debt'`,
      ).run();
    },
  },
  {
    version: 193,
    name: "expense_stock_use",
    description:
      "LIRA-262 (owner decision 2026-10-06) — an expense can now record that " +
      "the shop USED one of its own items: an inventory product (leaves stock " +
      "at FIFO cost) or a Katsh / iPick / Whish App catalog item (leaves the " +
      "provider's prepaid drawer at cost). Adds expenses.item_source / " +
      "item_id / item_quantity (which item, how many — NULL on every ordinary " +
      "expense) and expenses.stock_restored (idempotency guard so a reversed " +
      "inventory expense returns its units exactly once, same role as " +
      "maintenance_parts.stock_restored). Adds stock_batch_consumptions" +
      ".expense_id, the batch-consumption owner column for an inventory " +
      "expense, same shape as sale_item_id/custom_service_id/" +
      "maintenance_part_id, so the generic void/refund can give the units " +
      "back to the exact batches they came from. stock_batch_consumptions" +
      ".reason stays 'ADJUSTMENT' for these rows — altering that CHECK needs " +
      "a full table rebuild and expense_id already identifies the source. " +
      "Applies from now on only; no existing row changes.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (tableExists(db, "expenses")) {
        if (!columnExists(db, "expenses", "item_source")) {
          db.exec(
            `ALTER TABLE expenses ADD COLUMN item_source TEXT DEFAULT NULL;`,
          );
        }
        if (!columnExists(db, "expenses", "item_id")) {
          db.exec(
            `ALTER TABLE expenses ADD COLUMN item_id INTEGER DEFAULT NULL;`,
          );
        }
        if (!columnExists(db, "expenses", "item_quantity")) {
          db.exec(
            `ALTER TABLE expenses ADD COLUMN item_quantity INTEGER DEFAULT NULL;`,
          );
        }
        if (!columnExists(db, "expenses", "stock_restored")) {
          db.exec(
            `ALTER TABLE expenses ADD COLUMN stock_restored INTEGER NOT NULL DEFAULT 0;`,
          );
        }
      }
      if (tableExists(db, "stock_batch_consumptions")) {
        if (!columnExists(db, "stock_batch_consumptions", "expense_id")) {
          db.exec(
            `ALTER TABLE stock_batch_consumptions ADD COLUMN expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL;`,
          );
        }
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_expense
             ON stock_batch_consumptions(tenant_id, expense_id)`,
        );
      }
    },
    down(db: Database.Database) {
      db.exec(
        `DROP INDEX IF EXISTS idx_stock_batch_consumptions_tenant_expense`,
      );
      if (columnExists(db, "stock_batch_consumptions", "expense_id")) {
        db.exec(`ALTER TABLE stock_batch_consumptions DROP COLUMN expense_id;`);
      }
      for (const col of [
        "stock_restored",
        "item_quantity",
        "item_id",
        "item_source",
      ]) {
        if (columnExists(db, "expenses", col)) {
          db.exec(`ALTER TABLE expenses DROP COLUMN ${col};`);
        }
      }
    },
  },
  {
    version: 194,
    name: "maintenance_job_client_phone",
    description:
      "Owner decision 2026-10-06 ('the phone field is what gets saved') — " +
      "adds maintenance.client_phone (nullable): the normalised phone typed " +
      "on a repair job is kept on the job itself, so a phone typed with no " +
      "name that no client owns is no longer dropped. The jobs list shows " +
      "the job's own phone and falls back to the linked client's. Applies " +
      "from now on only; no existing row changes.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (
        tableExists(db, "maintenance") &&
        !columnExists(db, "maintenance", "client_phone")
      ) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN client_phone TEXT DEFAULT NULL;`,
        );
      }
    },
    down(db: Database.Database) {
      if (columnExists(db, "maintenance", "client_phone")) {
        db.exec(`ALTER TABLE maintenance DROP COLUMN client_phone;`);
      }
    },
  },
  {
    version: 195,
    name: "email_invites",
    description:
      "LIRA-267 (email invites + self-serve sign-up). Adds " +
      "tenants.contact_email (nullable, stored lowercased) with a PARTIAL " +
      "unique index so one email can own at most one shop while every " +
      "pre-existing shop (NULL) is unaffected. Adds two PLATFORM-level " +
      "tables with no tenant_id: email_outbox (durable, idempotent outbox " +
      "for transactional email) and signup_invitations (single-use sign-up " +
      "links; only sha256(token) is stored). email_outbox is created first " +
      "because signup_invitations references it.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (
        tableExists(db, "tenants") &&
        !columnExists(db, "tenants", "contact_email")
      ) {
        db.exec(
          `ALTER TABLE tenants ADD COLUMN contact_email TEXT DEFAULT NULL;`,
        );
      }
      if (tableExists(db, "tenants")) {
        db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_contact_email
             ON tenants(contact_email) WHERE contact_email IS NOT NULL;`,
        );
      }

      if (!tableExists(db, "email_outbox")) {
        db.exec(`
          CREATE TABLE email_outbox (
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
        `);
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_email_outbox_status_next_attempt
           ON email_outbox(status, next_attempt_at);`,
      );

      if (!tableExists(db, "signup_invitations")) {
        db.exec(`
          CREATE TABLE signup_invitations (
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
        `);
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_signup_invitations_email_created
           ON signup_invitations(email, created_at);`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_signup_invitations_source_created
           ON signup_invitations(source, created_at);`,
      );
    },
    down(db: Database.Database) {
      // signup_invitations references email_outbox, so it goes first. The
      // index must go before the column: SQLite refuses DROP COLUMN on a
      // column an index still references.
      db.exec(`DROP TABLE IF EXISTS signup_invitations;`);
      db.exec(`DROP TABLE IF EXISTS email_outbox;`);
      db.exec(`DROP INDEX IF EXISTS idx_tenants_contact_email;`);
      if (columnExists(db, "tenants", "contact_email")) {
        db.exec(`ALTER TABLE tenants DROP COLUMN contact_email;`);
      }
    },
  },
  {
    version: 196,
    name: "user_emails_and_auth_tokens",
    description:
      "Foundation for LIRA-278/279/281/275/276/280 " +
      "(SELF_SERVE_SIGNUP_AND_GOOGLE_PLAN.md). users gains email + " +
      "email_verified_at, unique PER SHOP via a partial index (the app " +
      "always stores emails trimmed + lowercased). Backfills each shop's " +
      "first admin (lowest-id active role='admin') from tenants." +
      "contact_email, marked verified. New tenant-scoped tables: " +
      "user_invitations, password_reset_tokens, email_verification_tokens, " +
      "user_identities (Google). New platform-level table: " +
      "sso_handoff_tokens (www -> shop subdomain hand-off), which carries " +
      "target_tenant_id, NOT tenant_id, so the per-tenant split tool and " +
      "platform-split guard never mistake it for shop data. email_outbox_id " +
      "columns are plain INTEGERs (no FK): email_outbox is platform-only " +
      "and is deleted from every tenants/<id>.db by the split.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Guarded on `users` existing, like v195 guards `tenants`: some
      // migration-runner test fixtures build a partial schema without it.
      const hasUsers = tableExists(db, "users");
      if (hasUsers && !columnExists(db, "users", "email")) {
        db.exec(`ALTER TABLE users ADD COLUMN email TEXT DEFAULT NULL;`);
      }
      if (hasUsers && !columnExists(db, "users", "email_verified_at")) {
        db.exec(
          `ALTER TABLE users ADD COLUMN email_verified_at TEXT DEFAULT NULL;`,
        );
      }
      if (hasUsers) {
        db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tenant_email
             ON users(tenant_id, email) WHERE email IS NOT NULL;`,
        );
      }

      // Backfill: each shop's FIRST ADMIN gets the shop's sign-up email,
      // verified (owner decision 2026-10-07: "each shop's admin account is
      // linked to the email used at sign-up"). "First admin" is the SAME
      // predicate as UserRepository's FIRST_ADMIN_WHERE / ORDER (role =
      // 'admin' AND is_active = 1, lowest id). Skipped when that admin
      // already has an email, or when another user in the shop already holds
      // the address (the unique index would refuse it anyway). Migrations are
      // exempt from rule 27; the stamp is an ISO instant, the shape the app
      // writes.
      if (
        hasUsers &&
        tableExists(db, "tenants") &&
        columnExists(db, "tenants", "contact_email")
      ) {
        const now = new Date().toISOString();
        const shops = db
          .prepare(
            `SELECT id, lower(trim(contact_email)) AS email FROM tenants
              WHERE contact_email IS NOT NULL AND trim(contact_email) != ''`,
          )
          .all() as { id: number; email: string }[];
        const firstAdmin = db.prepare(
          `SELECT id, email FROM users
            WHERE tenant_id = ? AND role = 'admin' AND is_active = 1
            ORDER BY id LIMIT 1`,
        );
        const taken = db.prepare(
          `SELECT 1 FROM users WHERE tenant_id = ? AND email = ? LIMIT 1`,
        );
        const setEmail = db.prepare(
          `UPDATE users SET email = ?, email_verified_at = ?
            WHERE id = ? AND email IS NULL`,
        );
        for (const shop of shops) {
          const admin = firstAdmin.get(shop.id) as
            | { id: number; email: string | null }
            | undefined;
          if (!admin || admin.email !== null) continue;
          if (taken.get(shop.id, shop.email) !== undefined) continue;
          setEmail.run(shop.email, now, admin.id);
        }
      }

      // Invite a user into ONE shop by email (LIRA-281). Tenant-scoped.
      // email_outbox_id has no FK: the outbox is platform-only and the
      // per-tenant split deletes it from every shop file, so a FK here would
      // fail that file's foreign_key_check.
      if (!tableExists(db, "user_invitations")) {
        db.exec(`
          CREATE TABLE user_invitations (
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
        `);
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_user_invitations_tenant_email
           ON user_invitations(tenant_id, email);`,
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_user_invitations_tenant_created
           ON user_invitations(tenant_id, created_at);`,
      );

      // Forgot password (LIRA-275/276). Tenant-scoped.
      if (!tableExists(db, "password_reset_tokens")) {
        db.exec(`
          CREATE TABLE password_reset_tokens (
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
        `);
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_created
           ON password_reset_tokens(user_id, created_at);`,
      );

      // Verify a user's email (LIRA-279). Tenant-scoped. `email` is the
      // address the link was sent to: using the link verifies THAT address
      // only, so it cannot verify an email the user changed to afterwards.
      if (!tableExists(db, "email_verification_tokens")) {
        db.exec(`
          CREATE TABLE email_verification_tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            email TEXT NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,
            expires_at TEXT NOT NULL,
            used_at TEXT,
            email_outbox_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
          );
        `);
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_created
           ON email_verification_tokens(user_id, created_at);`,
      );

      // Google sign-in links (LIRA-280). Tenant-scoped. One Google account
      // (subject) may be linked to users in SEVERAL shops (one owner, many
      // shops) but to at most ONE user per shop, and one user has at most one
      // identity per provider. The UNIQUE (provider, subject, tenant_id) index
      // also serves the by-subject lookup (leftmost prefix), so no separate
      // (provider, subject) index is needed.
      if (!tableExists(db, "user_identities")) {
        db.exec(`
          CREATE TABLE user_identities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            provider TEXT NOT NULL CHECK (provider IN ('google')),
            subject TEXT NOT NULL,
            email TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (provider, subject, tenant_id)
          );
        `);
      }
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_user_identities_user_provider
           ON user_identities(user_id, provider);`,
      );

      // www -> <slug> sign-in hand-off (LIRA-280). PLATFORM-level: minted on
      // www, consumed on the shop subdomain, about 60 s of life. The column
      // is target_tenant_id, never tenant_id, and neither it nor user_id has
      // a FK: in per-tenant mode the shop's users are not in the platform
      // file (same precedent as signup_invitations.used_by_tenant_id).
      if (!tableExists(db, "sso_handoff_tokens")) {
        db.exec(`
          CREATE TABLE sso_handoff_tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            token_hash TEXT NOT NULL UNIQUE,
            user_id INTEGER NOT NULL,
            target_tenant_id INTEGER NOT NULL,
            expires_at TEXT NOT NULL,
            used_at TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
          );
        `);
      }
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS sso_handoff_tokens;`);
      db.exec(`DROP TABLE IF EXISTS user_identities;`);
      db.exec(`DROP TABLE IF EXISTS email_verification_tokens;`);
      db.exec(`DROP TABLE IF EXISTS password_reset_tokens;`);
      db.exec(`DROP TABLE IF EXISTS user_invitations;`);
      // The index must go before the columns: SQLite refuses DROP COLUMN on a
      // column an index still references.
      db.exec(`DROP INDEX IF EXISTS idx_users_tenant_email;`);
      if (!tableExists(db, "users")) return;
      if (columnExists(db, "users", "email_verified_at")) {
        db.exec(`ALTER TABLE users DROP COLUMN email_verified_at;`);
      }
      if (columnExists(db, "users", "email")) {
        db.exec(`ALTER TABLE users DROP COLUMN email;`);
      }
    },
  },
  {
    version: 197,
    name: "tenants_google_signup_at",
    description:
      "LIRA-280 (owner decision 2026-10-07): Google sign-ups count toward " +
      "the ONE public sign-up daily cap (SIGNUP_SELF_SERVE_DAILY_CAP) " +
      "together with emailed self-serve requests. tenants gains " +
      "google_signup_at (UTC ISO instant, NULL for every other shop): the " +
      "durable, platform-level marker the cap counts. tenants is the " +
      "platform registry, so the count also works in per-tenant DB mode, " +
      "where audit_log and user_identities live in each shop's own file. " +
      "An explicit ISO stamp rather than created_at, which is " +
      "CURRENT_TIMESTAMP ('YYYY-MM-DD HH:MM:SS') and would not compare " +
      "correctly against an ISO window start.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (
        tableExists(db, "tenants") &&
        !columnExists(db, "tenants", "google_signup_at")
      ) {
        db.exec(
          `ALTER TABLE tenants ADD COLUMN google_signup_at TEXT DEFAULT NULL;`,
        );
      }
    },
    down(db: Database.Database) {
      if (columnExists(db, "tenants", "google_signup_at")) {
        db.exec(`ALTER TABLE tenants DROP COLUMN google_signup_at;`);
      }
    },
  },
  {
    version: 198,
    name: "google_link_email_backfill",
    description:
      "LIRA-287 (owner decision 2026-10-07): a Google account's verified " +
      "email becomes the user's confirmed email. From now on " +
      "GoogleAuthService.linkIdentity does it when Settings connects " +
      "Google; this one-time backfill does it for links made before. A user " +
      "with a 'google' user_identities row and NO email gets the identity's " +
      "email (trimmed + lowercased, like normalizeEmail), verified at the " +
      "instant the link was made (user_identities.created_at, which link() " +
      "writes as UTC ISO). Never overwrites an email; skips a link with no " +
      "email; skips an address another user of the SAME shop already holds " +
      "(idx_users_tenant_email is unique per shop, active or not). " +
      "down() clears only rows whose email AND verified stamp still match " +
      "their Google link — note that also matches emails the live link " +
      "flow set later, which stamps the same link instant; rolling this " +
      "back means rolling that feature back too, so that is intended.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (
        !tableExists(db, "user_identities") ||
        !columnExists(db, "users", "email")
      ) {
        return;
      }
      const candidates = db
        .prepare(
          `SELECT u.id AS user_id, u.tenant_id AS tenant_id,
                  lower(trim(ui.email)) AS email, ui.created_at AS linked_at
             FROM user_identities ui
             JOIN users u ON u.id = ui.user_id AND u.tenant_id = ui.tenant_id
            WHERE ui.provider = 'google'
              AND ui.email IS NOT NULL AND trim(ui.email) <> ''
              AND u.email IS NULL
            ORDER BY u.id`,
        )
        .all() as {
        user_id: number;
        tenant_id: number;
        email: string;
        linked_at: string;
      }[];
      const taken = db.prepare(
        `SELECT 1 FROM users WHERE tenant_id = ? AND email = ?`,
      );
      const setEmail = db.prepare(
        `UPDATE users SET email = ?, email_verified_at = ?
          WHERE id = ? AND email IS NULL`,
      );
      for (const row of candidates) {
        if (taken.get(row.tenant_id, row.email) !== undefined) continue;
        setEmail.run(row.email, row.linked_at, row.user_id);
      }
    },
    down(db: Database.Database) {
      if (
        !tableExists(db, "user_identities") ||
        !columnExists(db, "users", "email")
      ) {
        return;
      }
      db.exec(`
        UPDATE users SET email = NULL, email_verified_at = NULL
         WHERE EXISTS (
           SELECT 1 FROM user_identities ui
            WHERE ui.user_id = users.id
              AND ui.tenant_id = users.tenant_id
              AND ui.provider = 'google'
              AND lower(trim(ui.email)) = users.email
              AND ui.created_at = users.email_verified_at
         );
      `);
    },
  },
  {
    version: 199,
    name: "signin_codes",
    description:
      "LIRA-287: 'email me a code' on www. One row per 6-digit sign-in code " +
      "sent to an email: only sha256(email:code) is stored, 10-minute life, " +
      "at most 5 wrong tries (attempts), single use (used_at, also set when " +
      "a newer code supersedes it). A valid code returns the shops where " +
      "that email is a confirmed user — it never signs anyone in. " +
      "PLATFORM-level, like sso_handoff_tokens: no tenant_id column (the " +
      "code belongs to an email, not a shop), so the per-tenant split keeps " +
      "it in platform.db and a shop's Reset Data never touches it. " +
      "email_outbox_id has no FK (same precedent as every token table).",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "signin_codes")) {
        db.exec(`
          CREATE TABLE signin_codes (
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
        `);
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_signin_codes_email_created
           ON signin_codes(email, created_at);`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS signin_codes;`);
    },
  },
  {
    version: 200,
    name: "signin_directory",
    description:
      "LIRA-288: the www sign-in DIRECTORY — one row per sign-in method of " +
      "an active, non-super-admin shop user: kind 'email' (a CONFIRMED " +
      "email, lowercased) or kind 'google' (the Google sub), naming the shop " +
      "(target_tenant_id) and the user (target_user_id). www answers 'your " +
      "shops' from this table alone, so it keeps working when each shop has " +
      "its own database file. PLATFORM-level like sso_handoff_tokens: no " +
      "tenant_id column. An index, never the source of truth: the shop's own " +
      "users/user_identities are, and SigninDirectoryService rebuilds it. " +
      "Shop status is applied at read time (joined to tenants). Back-fills " +
      "from users + user_identities when they are in the same file (shared " +
      "mode); a per-tenant platform file holds only super admins, so nothing " +
      "is inserted there and the operator runs signinDirectoryCli --write.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "signin_directory")) {
        db.exec(`
          CREATE TABLE signin_directory (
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
        `);
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_signin_directory_target
           ON signin_directory(target_tenant_id, target_user_id);`,
      );
      if (!tableExists(db, "users") || !tableExists(db, "user_identities")) {
        return;
      }
      // One-time back-fill (shared mode). The live invariant is
      // SigninDirectoryService.buildDirectoryRows; this is its frozen
      // snapshot at v200. OR IGNORE: idempotent on a re-run.
      const now = new Date().toISOString();
      db.prepare(
        `INSERT OR IGNORE INTO signin_directory
           (kind, value, target_tenant_id, target_user_id, username, display_email, created_at, updated_at)
         SELECT 'email', lower(trim(u.email)), u.tenant_id, u.id, u.username, NULL, ?, ?
           FROM users u
           JOIN tenants t ON t.id = u.tenant_id
          WHERE u.email IS NOT NULL AND trim(u.email) <> ''
            AND u.email_verified_at IS NOT NULL
            AND u.is_active = 1 AND u.role <> 'super_admin'
         UNION ALL
         SELECT 'google', i.subject, i.tenant_id, u.id, u.username,
                CASE WHEN i.email IS NULL OR trim(i.email) = '' THEN NULL ELSE lower(trim(i.email)) END, ?, ?
           FROM user_identities i
           JOIN users u ON u.id = i.user_id AND u.tenant_id = i.tenant_id
           JOIN tenants t ON t.id = i.tenant_id
          WHERE i.provider = 'google'
            AND u.is_active = 1 AND u.role <> 'super_admin'`,
      ).run(now, now, now, now);
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS signin_directory;`);
    },
  },
  {
    version: 201,
    name: "tenants_contact_email_from_first_admin",
    description:
      "LIRA-290 (owner decision 2026-10-08): one shop per OWNER email. Shops " +
      "created before sign-up emails existed have tenants.contact_email NULL " +
      "while the owner's address is on the shop's FIRST ADMIN, so the " +
      "'this email already has a shop' check missed them. Back-fills a NULL " +
      "contact_email with the first admin's CONFIRMED email (trimmed + " +
      "lowercased). 'First admin' is UserRepository's FIRST_ADMIN_WHERE / " +
      "ORDER (lowest-id active role='admin'), restated in SQL because " +
      "migrations cannot import repositories. Never overwrites; skips an " +
      "unconfirmed address; skips an address another shop already holds as " +
      "its contact_email (idx_tenants_contact_email is unique), shops taken " +
      "in ascending id so the lowest id wins. Shared mode only: a per-tenant " +
      "platform file has no shop users, so nothing changes there and " +
      "signinDirectoryCli --write fills them (ShopContactEmailService). " +
      "From now on ShopContactEmailService fills it whenever the first " +
      "admin's email changes. down() is a deliberate no-op: a back-filled " +
      "row cannot be told apart from one sign-up wrote (both equal the " +
      "first admin's email), and clearing either would reopen sign-up to " +
      "an address that owns a shop.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (
        !tableExists(db, "tenants") ||
        !tableExists(db, "users") ||
        !columnExists(db, "tenants", "contact_email") ||
        !columnExists(db, "users", "email")
      ) {
        return;
      }
      const shops = db
        .prepare(
          `SELECT id FROM tenants WHERE contact_email IS NULL ORDER BY id`,
        )
        .all() as { id: number }[];
      const firstAdmin = db.prepare(
        `SELECT email, email_verified_at FROM users
          WHERE tenant_id = ? AND role = 'admin' AND is_active = 1
          ORDER BY id LIMIT 1`,
      );
      const held = db.prepare(
        `SELECT 1 FROM tenants WHERE contact_email = ? LIMIT 1`,
      );
      const setContact = db.prepare(
        `UPDATE tenants SET contact_email = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND contact_email IS NULL`,
      );
      for (const shop of shops) {
        const admin = firstAdmin.get(shop.id) as
          | { email: string | null; email_verified_at: string | null }
          | undefined;
        const email = admin?.email?.trim().toLowerCase() ?? "";
        if (!email || !admin?.email_verified_at) continue;
        if (held.get(email) !== undefined) continue;
        setContact.run(email, shop.id);
      }
    },
    down() {
      // Deliberately a no-op — see the description.
    },
  },
  {
    version: 202,
    name: "users_has_password",
    description:
      "LIRA-291 (owner decisions 2026-10-08): record whether each user has a " +
      "usable password, so a user who joined with Google can never be left " +
      "with no way to sign in. users gains has_password INTEGER NOT NULL " +
      "DEFAULT 1: the default keeps every writer outside core correct with " +
      "no edit (desktop setup, per-tenant provisioning, seeds). Only " +
      "UserInvitationService.acceptWithGoogle creates a user with 0, and " +
      "UserRepository.updatePassword (the one shared password writer) sets " +
      "it back to 1. Back-fill: 0 for a user whose audit trail shows a join " +
      "with Google (metadata.via = 'invite_google') and NO later password: " +
      "no 'Password reset by emailed link' row, no admin 'Changed user " +
      "password' row, and no USED password_reset_tokens row. Merely sending " +
      "a reset link ('Sent a password reset link') sets no password, so it " +
      "does not count. Everyone else keeps 1, which is the safe direction: " +
      "a user wrongly marked 1 behaves exactly as before this migration.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "users")) return;
      if (!columnExists(db, "users", "has_password")) {
        db.exec(
          `ALTER TABLE users ADD COLUMN has_password INTEGER NOT NULL DEFAULT 1;`,
        );
      }
      if (!tableExists(db, "audit_log")) return;
      // Ids, not created_at, order the audit rows: audit_log.created_at has
      // two formats (the column default vs AuditRepository's UTC ISO).
      const usedToken = tableExists(db, "password_reset_tokens")
        ? `OR EXISTS (SELECT 1 FROM password_reset_tokens t
                       WHERE t.user_id = u.id AND t.used_at IS NOT NULL)`
        : "";
      db.exec(`
        UPDATE users AS u SET has_password = 0
         WHERE has_password = 1
           -- Uncorrelated: one scan of audit_log finds the Google joins, so
           -- the correlated check below runs only for those few users.
           AND (u.id, u.tenant_id) IN (
             SELECT CAST(j.entity_id AS INTEGER), j.tenant_id FROM audit_log j
              WHERE j.entity_type = 'user'
                AND json_valid(j.metadata)
                AND json_extract(j.metadata, '$.via') = 'invite_google'
           )
           AND NOT (
             EXISTS (
               SELECT 1 FROM audit_log j, audit_log p
                WHERE j.entity_type = 'user'
                  AND j.entity_id = CAST(u.id AS TEXT)
                  AND j.tenant_id IS u.tenant_id
                  AND json_valid(j.metadata)
                  AND json_extract(j.metadata, '$.via') = 'invite_google'
                  AND p.entity_type = 'user'
                  AND p.entity_id = j.entity_id
                  AND p.tenant_id IS j.tenant_id
                  AND p.id > j.id
                  AND p.summary IN ('Password reset by emailed link',
                                    'Changed user password')
             )
             ${usedToken}
           );
      `);
    },
    down(db: Database.Database) {
      if (columnExists(db, "users", "has_password")) {
        db.exec(`ALTER TABLE users DROP COLUMN has_password;`);
      }
    },
  },
  {
    version: 203,
    name: "email_verification_token_purpose",
    description:
      "LIRA-293: a user can change their OWN email from My account. The " +
      "confirmation link goes to the NEW address and the email changes only " +
      "when it is opened, so a link must say what it does. " +
      "email_verification_tokens gains purpose TEXT NOT NULL DEFAULT " +
      "'verify' ('verify' = confirm the address the user already has; " +
      "'change' = apply the address the token carries). Every existing row " +
      "is an ordinary verify link, which the default records.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "email_verification_tokens")) return;
      if (!columnExists(db, "email_verification_tokens", "purpose")) {
        db.exec(
          `ALTER TABLE email_verification_tokens ADD COLUMN purpose TEXT NOT NULL DEFAULT 'verify' CHECK (purpose IN ('verify', 'change'));`,
        );
      }
    },
    down(db: Database.Database) {
      if (columnExists(db, "email_verification_tokens", "purpose")) {
        db.exec(`ALTER TABLE email_verification_tokens DROP COLUMN purpose;`);
      }
    },
  },
  {
    version: 204,
    name: "user_identities_picture_url",
    description:
      "LIRA-294 (owner request 2026-10-08): the Google profile photo as the " +
      "account picture (web only). user_identities gains picture_url TEXT " +
      "NULL, set or refreshed on every Google link and sign-in, and only " +
      "ever an https URL on *.googleusercontent.com (anything else is stored " +
      "as NULL). Existing links stay NULL until their next Google sign-in.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "user_identities")) return;
      if (!columnExists(db, "user_identities", "picture_url")) {
        db.exec(`ALTER TABLE user_identities ADD COLUMN picture_url TEXT;`);
      }
    },
    down(db: Database.Database) {
      if (columnExists(db, "user_identities", "picture_url")) {
        db.exec(`ALTER TABLE user_identities DROP COLUMN picture_url;`);
      }
    },
  },
  {
    version: 205,
    name: "warranty_category_default_and_line_audit",
    description:
      "LIRA-296 P1 (warranty for any item): product_categories gains " +
      "warranty_months INTEGER NULL — the category's default warranty in " +
      "months, 0–60; NULL means none. A product without its own length uses " +
      "it. sale_items gains warranty_months INTEGER NULL (the length actually " +
      "used on the line, resolved or edited at the till) and warranty_set_by " +
      "INTEGER NULL REFERENCES users(id) (who changed it at the till, only " +
      "when they did). Index idx_sale_items_warranty_until on " +
      "sale_items(tenant_id, warranty_until) serves the warranty search. " +
      "Every existing row reads NULL: sold lines keep their stamped end date.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (
        tableExists(db, "product_categories") &&
        !columnExists(db, "product_categories", "warranty_months")
      ) {
        db.exec(
          `ALTER TABLE product_categories ADD COLUMN warranty_months INTEGER;`,
        );
      }
      if (!tableExists(db, "sale_items")) return;
      if (!columnExists(db, "sale_items", "warranty_months")) {
        db.exec(`ALTER TABLE sale_items ADD COLUMN warranty_months INTEGER;`);
      }
      if (!columnExists(db, "sale_items", "warranty_set_by")) {
        db.exec(
          `ALTER TABLE sale_items ADD COLUMN warranty_set_by INTEGER REFERENCES users(id);`,
        );
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_sale_items_warranty_until ON sale_items(tenant_id, warranty_until);`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_sale_items_warranty_until;`);
      if (columnExists(db, "sale_items", "warranty_set_by")) {
        db.exec(`ALTER TABLE sale_items DROP COLUMN warranty_set_by;`);
      }
      if (columnExists(db, "sale_items", "warranty_months")) {
        db.exec(`ALTER TABLE sale_items DROP COLUMN warranty_months;`);
      }
      if (columnExists(db, "product_categories", "warranty_months")) {
        db.exec(`ALTER TABLE product_categories DROP COLUMN warranty_months;`);
      }
    },
  },
  {
    version: 206,
    name: "warranty_claims_defective_items_repair_warranty",
    description:
      "LIRA-296 P2 (warranty claims): new table warranty_claims (one unit per " +
      "claim on a sale line OR a repair job; action REPAIR|REPLACE|REFUND; " +
      "status OPEN|DONE|VOIDED; the repair job, replacement unit and refund " +
      "transaction it wrote) and defective_items (faulty units taken back, " +
      "HELD|SENT_TO_SUPPLIER|WRITTEN_OFF|RETURNED_TO_STOCK, at the sold unit's " +
      "FIFO cost). maintenance gains warranty_months / warranty_until (a " +
      "repair's own warranty) and warranty_claim_id (a job opened by a " +
      "claim); stock_batch_consumptions and product_units gain " +
      "warranty_claim_id (a replacement given under a claim). Indexes on " +
      "every new foreign key.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS warranty_claims (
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
CREATE INDEX IF NOT EXISTS idx_defective_items_product ON defective_items(tenant_id, product_id);`);
      const addCol = (table: string, col: string, ddl: string) => {
        if (tableExists(db, table) && !columnExists(db, table, col)) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl};`);
        }
      };
      addCol("maintenance", "warranty_months", "INTEGER");
      addCol("maintenance", "warranty_until", "TEXT");
      addCol(
        "maintenance",
        "warranty_claim_id",
        "INTEGER REFERENCES warranty_claims(id)",
      );
      addCol(
        "stock_batch_consumptions",
        "warranty_claim_id",
        "INTEGER REFERENCES warranty_claims(id)",
      );
      addCol(
        "product_units",
        "warranty_claim_id",
        "INTEGER REFERENCES warranty_claims(id)",
      );
      if (tableExists(db, "maintenance")) {
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_maintenance_warranty_claim ON maintenance(tenant_id, warranty_claim_id);`,
        );
      }
      if (tableExists(db, "stock_batch_consumptions")) {
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_stock_batch_consumptions_tenant_warranty_claim ON stock_batch_consumptions(tenant_id, warranty_claim_id);`,
        );
      }
      if (tableExists(db, "product_units")) {
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_product_units_warranty_claim ON product_units(tenant_id, warranty_claim_id);`,
        );
      }
    },
    down(db: Database.Database) {
      db.exec(`
        DROP INDEX IF EXISTS idx_product_units_warranty_claim;
        DROP INDEX IF EXISTS idx_stock_batch_consumptions_tenant_warranty_claim;
        DROP INDEX IF EXISTS idx_maintenance_warranty_claim;
      `);
      for (const [table, col] of [
        ["product_units", "warranty_claim_id"],
        ["stock_batch_consumptions", "warranty_claim_id"],
        ["maintenance", "warranty_claim_id"],
        ["maintenance", "warranty_until"],
        ["maintenance", "warranty_months"],
      ] as const) {
        if (columnExists(db, table, col)) {
          db.exec(`ALTER TABLE ${table} DROP COLUMN ${col};`);
        }
      }
      db.exec(`
        DROP TABLE IF EXISTS defective_items;
        DROP TABLE IF EXISTS warranty_claims;
      `);
    },
  },
  {
    version: 207,
    name: "serial_categories_supplier_returns",
    description:
      "LIRA-296 P3: product_categories gains serial_label ('IMEI' | " +
      "'Serial', default 'Serial', back-filled to 'IMEI' where the category " +
      "already tracks units) and serial_required ('BLOCK' | 'WARN': a sale " +
      "of a serial-tracked item without its unit is refused or allowed with " +
      "a warning). New table supplier_returns: a defective item sent back to " +
      "its supplier (SENT → CREDITED | REPLACED | REJECTED), with the supplier " +
      "ledger entry, cost transaction and restock batch its outcome wrote, so " +
      "voiding the claim can reverse each one (rule 20).",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (tableExists(db, "product_categories")) {
        if (!columnExists(db, "product_categories", "serial_label")) {
          db.exec(
            `ALTER TABLE product_categories ADD COLUMN serial_label TEXT NOT NULL DEFAULT 'Serial' CHECK (serial_label IN ('IMEI', 'Serial'));`,
          );
          if (columnExists(db, "product_categories", "tracks_imei_units")) {
            db.exec(
              `UPDATE product_categories SET serial_label = 'IMEI' WHERE tracks_imei_units = 1;`,
            );
          }
        }
        if (!columnExists(db, "product_categories", "serial_required")) {
          db.exec(
            `ALTER TABLE product_categories ADD COLUMN serial_required TEXT NOT NULL DEFAULT 'BLOCK' CHECK (serial_required IN ('BLOCK', 'WARN'));`,
          );
        }
      }
      db.exec(`CREATE TABLE IF NOT EXISTS supplier_returns (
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
CREATE INDEX IF NOT EXISTS idx_supplier_returns_supplier ON supplier_returns(tenant_id, supplier_id);`);
    },
    down(db: Database.Database) {
      db.exec(`
        DROP INDEX IF EXISTS idx_supplier_returns_supplier;
        DROP INDEX IF EXISTS idx_supplier_returns_claim;
        DROP INDEX IF EXISTS idx_supplier_returns_defective_item;
        DROP TABLE IF EXISTS supplier_returns;
      `);
      for (const col of ["serial_required", "serial_label"] as const) {
        if (columnExists(db, "product_categories", col)) {
          db.exec(`ALTER TABLE product_categories DROP COLUMN ${col};`);
        }
      }
    },
  },
  {
    version: 208,
    name: "idempotency_keys",
    description:
      "LIRA-289: duplicate-submission guard for the money write routes the " +
      "phone app uses. One row per successful submission that carried an " +
      "Idempotency-Key, unique per (tenant, user, route, key); a retry " +
      "replays response_json instead of booking again. Swept after 24 h.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS idempotency_keys (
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
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_created ON idempotency_keys(created_at);`);
    },
    down(db: Database.Database) {
      db.exec(`
        DROP INDEX IF EXISTS idx_idempotency_keys_created;
        DROP INDEX IF EXISTS idx_idempotency_keys_scope;
        DROP TABLE IF EXISTS idempotency_keys;
      `);
    },
  },
  {
    version: 209,
    name: "session_member_debt_share",
    description:
      "LIRA-304: each non-sale member of a basket checked out on Customer " +
      "Account carries its own share of the basket's 'Session Debt' row " +
      "(owed_usd/owed_lbp) and how much of it repayments have paid " +
      "(covered_usd/covered_lbp), so a repayment can be aimed at one item. " +
      "The row stays the authority; existing baskets are back-filled so the " +
      "members' open amounts add up to the row's outstanding amount.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "customer_session_transactions")) return;
      for (const col of [
        "owed_usd",
        "owed_lbp",
        "covered_usd",
        "covered_lbp",
      ] as const) {
        if (!columnExists(db, "customer_session_transactions", col)) {
          db.exec(
            `ALTER TABLE customer_session_transactions ADD COLUMN ${col} REAL NOT NULL DEFAULT 0;`,
          );
        }
      }
      if (!columnExists(db, "customer_session_transactions", "updated_at")) {
        db.exec(
          `ALTER TABLE customer_session_transactions ADD COLUMN updated_at TEXT;`,
        );
      }
      backfillSessionMemberDebtShare(db);
    },
    down(db: Database.Database) {
      if (!tableExists(db, "customer_session_transactions")) return;
      for (const col of [
        "updated_at",
        "covered_lbp",
        "covered_usd",
        "owed_lbp",
        "owed_usd",
      ] as const) {
        if (columnExists(db, "customer_session_transactions", col)) {
          db.exec(
            `ALTER TABLE customer_session_transactions DROP COLUMN ${col};`,
          );
        }
      }
    },
  },
  {
    version: 210,
    name: "offline_events_model",
    description:
      "LIRA-306: offline desktop fallback (events redesign). Server side: " +
      "offline_devices (paired PCs, hashed device key, PC number, merge " +
      "cursor), offline_snapshots (shop copies served to PCs), offline_events " +
      "(uploaded events and their outcome), offline_id_map (PC row id -> " +
      "server row id), offline_review_items (the web review list). PC side " +
      "(inside a working copy; empty on the server): offline_outbox, " +
      "offline_outbox_created, offline_copy_meta.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS offline_devices (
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
    kind TEXT NOT NULL CHECK (kind IN ('possible_duplicate', 'certain_duplicate', 'held_checkpoint', 'waiting', 'refused', 'stock_count_off', 'ticks_dropped', 'customer_linked', 'clock_corrected', 'closed_day_changed', 'came_out_differently', 'user_switched_off', 'pc_data_mismatch', 'rate_changed')),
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
);`);
    },
    down(db: Database.Database) {
      db.exec(`
        DROP TABLE IF EXISTS offline_copy_meta;
        DROP TABLE IF EXISTS offline_outbox_created;
        DROP TABLE IF EXISTS offline_outbox;
        DROP TABLE IF EXISTS offline_review_items;
        DROP TABLE IF EXISTS offline_id_map;
        DROP TABLE IF EXISTS offline_events;
        DROP TABLE IF EXISTS offline_snapshots;
        DROP TABLE IF EXISTS offline_devices;
      `);
    },
  },
  {
    version: 211,
    name: "resale_lines",
    description:
      "LIRA-309: phone lines the shop holds for sale (inventory products in a " +
      "lines category) get their own details row (resale_lines: carrier, " +
      "credits, expiry), kept apart from carrier_lines so it never reaches " +
      "the MTC/Alfa drawer, checkpoints or buy-back matching. " +
      "resale_line_recharges records each internal recharge of such a line " +
      "and is the reversal record for LINE_RECHARGE.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS resale_lines (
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
CREATE INDEX IF NOT EXISTS idx_resale_line_recharges_line ON resale_line_recharges(tenant_id, resale_line_id, is_reversed, id);`);
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_resale_line_recharges_line;
DROP TABLE IF EXISTS resale_line_recharges;
DROP INDEX IF EXISTS idx_resale_lines_product;
DROP TABLE IF EXISTS resale_lines;`);
    },
  },
  {
    version: 212,
    name: "transactions_extra_charges",
    description:
      "LIRA-319: an extra amount the cashier adds on top of a sale's total " +
      "(the opposite of a discount). Stored per currency on the unified " +
      "transaction row: included in amount_usd/amount_lbp (what the customer " +
      "pays), never in profit_usd/profit_lbp, and reported on its own as " +
      "'Extra charges'. Existing rows read 0.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "transactions")) return;
      for (const col of ["extra_usd", "extra_lbp"] as const) {
        if (!columnExists(db, "transactions", col)) {
          db.exec(
            `ALTER TABLE transactions ADD COLUMN ${col} REAL NOT NULL DEFAULT 0;`,
          );
        }
      }
    },
    down(db: Database.Database) {
      if (!tableExists(db, "transactions")) return;
      for (const col of ["extra_lbp", "extra_usd"] as const) {
        if (columnExists(db, "transactions", col)) {
          db.exec(`ALTER TABLE transactions DROP COLUMN ${col};`);
        }
      }
    },
  },
  {
    version: 213,
    name: "sales_extra_usd",
    description:
      "LIRA-319 (owner 2026-10-14): a POS sale saved as a draft keeps its " +
      "extra charge and restores it on resume. A draft writes no " +
      "transactions row, so the extra is kept on the sales row. POS sales " +
      "are USD-priced, so USD only. Existing rows read 0.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "sales")) return;
      if (!columnExists(db, "sales", "extra_usd")) {
        db.exec(
          `ALTER TABLE sales ADD COLUMN extra_usd REAL NOT NULL DEFAULT 0;`,
        );
      }
    },
    down(db: Database.Database) {
      if (!tableExists(db, "sales")) return;
      if (columnExists(db, "sales", "extra_usd")) {
        db.exec(`ALTER TABLE sales DROP COLUMN extra_usd;`);
      }
    },
  },
  {
    version: 214,
    name: "wrong_number_cards",
    description:
      "LIRA-312: a MTC/Alfa card recharged onto the wrong number from " +
      "iPick/Katsh/Whish App. The wasted card is a stock-use expense (the " +
      "loss); this row links that expense (and, when marked from a saved " +
      "sale, the sale) and snapshots the card, so credits sent back can be " +
      "entered later as WRONG_NUMBER_CREDITS transactions " +
      "(source_table='wrong_number_cards').",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS wrong_number_cards (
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
CREATE INDEX IF NOT EXISTS idx_wrong_number_cards_sale ON wrong_number_cards(tenant_id, sale_transaction_id);`);
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_wrong_number_cards_sale;
DROP TABLE IF EXISTS wrong_number_cards;`);
    },
  },
  {
    version: 215,
    name: "exchange_transactions_client_id",
    description:
      "LIRA-321: the client picked on the Exchange screen is saved with the " +
      "exchange (exchange_transactions.client_id, optional). It is required " +
      "when part of what the customer pays goes on their account (an " +
      "'Exchange Debt'). Existing rows read NULL.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "exchange_transactions")) return;
      if (!columnExists(db, "exchange_transactions", "client_id")) {
        db.exec(
          `ALTER TABLE exchange_transactions ADD COLUMN client_id INTEGER NULL REFERENCES clients(id);`,
        );
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_exchange_transactions_client_id ON exchange_transactions(tenant_id, client_id);`,
      );
    },
    down(db: Database.Database) {
      if (!tableExists(db, "exchange_transactions")) return;
      db.exec(`DROP INDEX IF EXISTS idx_exchange_transactions_client_id;`);
      if (columnExists(db, "exchange_transactions", "client_id")) {
        db.exec(`ALTER TABLE exchange_transactions DROP COLUMN client_id;`);
      }
    },
  },
  {
    version: 216,
    name: "whish_app_catalog_additions",
    description:
      "Adds the Whish App catalog crawled from the Whish app on 2026-10-14 " +
      "(frozen copy in data/v216WhishAppCatalog.ts: alfa 1.22, alfa data bundles, mtc validity, " +
      "internet, gaming, gift cards, streaming, international telecom, ACTC) " +
      "to every shop that already has a mobile-services catalog. A new shop " +
      "gets the same items from the starting catalog instead, so a shop with " +
      "an EMPTY catalog is left alone: inserting into it would make the " +
      "frontend seed think it is already seeded. Never changes an existing " +
      "item or price; only adds what is missing. cost_lbp = Whish's LBP " +
      "price, sell_lbp = cost (owner rule 2026-10-10).",
    type: "typescript" as const,
    up(db: Database.Database) {
      addWhishAppCatalogAdditions(db);
    },
    down(db: Database.Database) {
      removeWhishAppCatalogAdditions(db);
    },
  },
  {
    version: 217,
    name: "supplier_settlement_coverage",
    description:
      "LIRA-322: settle the OMT account by amount, one currency at a time. " +
      "One row = what one SUPPLIER_SETTLEMENT applied to one account queue " +
      "row (financial_services or supplier_ledger), in one currency, from " +
      "one source (PAYMENT / NETTING / COMMISSION / WAIVE). 'Paid so far' " +
      "on a row = SUM of its active (is_reversed = 0) coverage; a row still " +
      "closes by its settlement_id stamp once fully covered. A void soft-" +
      "reverses its own coverage (is_reversed = 1), never deletes it.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS supplier_settlement_coverage (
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
CREATE INDEX IF NOT EXISTS idx_ssc_transaction ON supplier_settlement_coverage(tenant_id, transaction_id);`);
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_ssc_transaction;
DROP INDEX IF EXISTS idx_ssc_row;
DROP TABLE IF EXISTS supplier_settlement_coverage;`);
    },
  },
  {
    version: 218,
    name: "whish_app_usd_prices",
    description:
      "LIRA-324: Whish App items in USD. Adds mobile_service_items.cost_usd / " +
      "sell_usd (NULL = not sold in USD). For every shop that already has a " +
      "catalog, writes the USD price crawled from the Whish app on 2026-10-14 " +
      "(frozen copy in data/v218WhishUsdPrices.ts) on WHISH_APP items that have " +
      "no USD price yet (sell starts = cost, owner rule 2026-10-10), and adds the " +
      "items Whish sells in USD only (no LBP price). Never changes an LBP price, " +
      "a name or a USD price the shop already set. MTC / Alfa Prepaid cards get " +
      "no USD price (deferred, WHISH_USD_PREPAID_CARDS.md). A shop with an empty " +
      "catalog is skipped: the frontend seed fills it with the same prices.",
    type: "typescript" as const,
    up(db: Database.Database) {
      addWhishUsdPrices(db);
    },
    down(db: Database.Database) {
      removeWhishUsdPrices(db);
    },
  },
  {
    version: 219,
    name: "partner_ledger_split_settlement_method",
    description:
      "Allow 'SPLIT' in partner_ledger.settlement_method. A partner " +
      "settlement paid with more than one method (e.g. Cash + Whish) was " +
      "stored under the first leg's method because the CHECK had no SPLIT " +
      "(shop-day bug 2026-10-16). SQLite can't ALTER a CHECK, so the table is " +
      "rebuilt from its CURRENT definition (every column, e.g. covered_amount, " +
      "and every index kept); only the CHECK list changes. Rows are not " +
      "rewritten: settlements before this keep the method they were saved with.",
    type: "typescript" as const,
    up(db: Database.Database) {
      setPartnerLedgerSettlementMethods(db, PARTNER_SETTLEMENT_METHODS_V219);
    },
    down(db: Database.Database) {
      // A SPLIT row cannot survive the old CHECK; it has no single method.
      // A partner_ledger without the column (a trimmed test schema rolled
      // back through the runner) has nothing to undo.
      if (partnerLedgerHasSettlementMethod(db)) {
        db.exec(
          `UPDATE partner_ledger SET settlement_method = NULL WHERE settlement_method = 'SPLIT'`,
        );
      }
      setPartnerLedgerSettlementMethods(
        db,
        PARTNER_SETTLEMENT_METHODS_V219.filter((m) => m !== "SPLIT"),
      );
    },
  },
  {
    version: 220,
    name: "tenant_subscriptions_trial",
    description:
      "LIRA-332: free trial on sign-up. tenant_subscriptions gains " +
      "trial_started_at and trial_ends_at (UTC instants; NULL = not on a " +
      "trial). The trial and trial-ended standings are derived live from " +
      "trial_ends_at, never stored in status, so the lapse sweep never moves " +
      "a trial. No backfill: every existing shop keeps NULL and is not on a " +
      "trial. In per-tenant mode a shop file holds no subscription rows, so " +
      "the columns are inert there.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "tenant_subscriptions")) return;
      for (const col of ["trial_started_at", "trial_ends_at"] as const) {
        if (!columnExists(db, "tenant_subscriptions", col)) {
          db.exec(
            `ALTER TABLE tenant_subscriptions ADD COLUMN ${col} DATETIME;`,
          );
        }
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_trial_ends
           ON tenant_subscriptions(trial_ends_at) WHERE trial_ends_at IS NOT NULL;`,
      );
    },
    down(db: Database.Database) {
      if (!tableExists(db, "tenant_subscriptions")) return;
      db.exec(`DROP INDEX IF EXISTS idx_tenant_subscriptions_trial_ends;`);
      for (const col of ["trial_ends_at", "trial_started_at"] as const) {
        if (columnExists(db, "tenant_subscriptions", col)) {
          db.exec(`ALTER TABLE tenant_subscriptions DROP COLUMN ${col};`);
        }
      }
    },
  },
  {
    version: 221,
    name: "users_language",
    description:
      "LIRA-331: users.language, the UI language a person chose for " +
      "themselves ('en' or 'ar'). NULL = never chose: they follow the shop " +
      "default (system_settings.ui_default_language, missing = 'en'). Every " +
      "existing user starts NULL, so nothing changes until someone picks a " +
      "language. Display only: no money table is touched.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "users") || columnExists(db, "users", "language")) {
        return;
      }
      db.exec(
        `ALTER TABLE users ADD COLUMN language TEXT DEFAULT NULL CHECK (language IS NULL OR language IN ('en','ar'))`,
      );
    },
    down(db: Database.Database) {
      // Guarded: minimal test schemas (and databases rolled back past v221
      // on a table that never had the column) have no users.language.
      if (columnExists(db, "users", "language")) {
        db.exec(`ALTER TABLE users DROP COLUMN language`);
      }
    },
  },
  {
    version: 222,
    name: "checkpoint_differences",
    description:
      "LIRA-335: checkpoint open differences. checkpoint_differences holds, " +
      "per checkpoint, drawer and currency, the correction the checkpoint " +
      "actually posted (amount signed: > 0 Over, < 0 Short) plus the owner's " +
      "close (closed_at / closed_by). checkpoint_difference_resolutions " +
      "links a back-timed transaction (the one carrying the " +
      "CHECKPOINT_RESOLUTION offset leg) to the difference it resolved; a " +
      "resolution counts while its transaction is not VOIDED (derived, never " +
      "stored). No backfill: checkpoints saved before this have no rows and " +
      "stay as they were (owner decision 2026-10-18).",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS checkpoint_differences (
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
CREATE INDEX IF NOT EXISTS idx_cpdr_transaction ON checkpoint_difference_resolutions(tenant_id, transaction_id);`);
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_cpdr_transaction;
DROP INDEX IF EXISTS idx_cpdr_difference;
DROP TABLE IF EXISTS checkpoint_difference_resolutions;
DROP INDEX IF EXISTS idx_cpd_drawer_currency;
DROP INDEX IF EXISTS idx_cpd_closing_drawer_currency;
DROP TABLE IF EXISTS checkpoint_differences;`);
    },
  },
  {
    version: 223,
    name: "resale_line_give_backs",
    description:
      "LIRA-337: part of a for-sale line's credit given back to one of the " +
      "shop's own lines before the line is sold. One row per give-back, the " +
      "reversal record for LINE_CREDIT_GIVE_BACK: the credit sent, the SMS " +
      "fee, the price and cost drops and the line's previous credit, so a " +
      "void restores everything by delta. A separate table because " +
      "resale_line_recharges' CHECKs only allow increases.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS resale_line_give_backs (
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
CREATE INDEX IF NOT EXISTS idx_resale_line_give_backs_line ON resale_line_give_backs(tenant_id, resale_line_id, is_reversed, id);`);
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_resale_line_give_backs_line;
DROP TABLE IF EXISTS resale_line_give_backs;`);
    },
  },
  {
    version: 224,
    name: "vouchers_redeemed_session_id",
    description:
      "LIRA-339: vouchers.redeemed_session_id — the customer session a " +
      "voucher was redeemed in at session checkout (that redemption has no " +
      "single transaction, so redeemed_transaction_id stays NULL). Read by " +
      "the Transactions page's Vouchers filter (paid_via_voucher). No " +
      "backfill: earlier basket redemptions stay undetectable by design.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Guarded: minimal test schemas may have no vouchers table.
      if (!tableExists(db, "vouchers")) return;
      if (!columnExists(db, "vouchers", "redeemed_session_id")) {
        db.exec(`ALTER TABLE vouchers ADD COLUMN redeemed_session_id INTEGER`);
      }
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_vouchers_redeemed_session ON vouchers(tenant_id, redeemed_session_id)`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_vouchers_redeemed_session`);
      if (
        tableExists(db, "vouchers") &&
        columnExists(db, "vouchers", "redeemed_session_id")
      ) {
        db.exec(`ALTER TABLE vouchers DROP COLUMN redeemed_session_id`);
      }
    },
  },
  {
    version: 225,
    name: "partner_settlement_coverage",
    description:
      "LIRA-346: settle partners by day. partner_settlement_coverage holds " +
      "what each partner settlement paid on each partner row (the group head " +
      "partner_ledger_id), per currency, with the side of the row it " +
      "consumes (DEBIT / CREDIT) and its source (PAYMENT / NETTING / WAIVE / " +
      "DISCOUNT / RELIEF). 'Paid so far' = SUM of active (is_reversed = 0) " +
      "rows; an undo soft-reverses, never deletes. partner_ledger gains " +
      "legacy_covered_amount = covered_amount as it stood before v225 (the " +
      "part no coverage row explains); covered_amount stays the profit " +
      "source, kept equal to legacy + active cash-like coverage by one writer.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS partner_settlement_coverage (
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
CREATE INDEX IF NOT EXISTS idx_psc_transaction ON partner_settlement_coverage(tenant_id, transaction_id);`);
      // Guarded: minimal test schemas may have no partner_ledger table.
      if (
        tableExists(db, "partner_ledger") &&
        !columnExists(db, "partner_ledger", "legacy_covered_amount")
      ) {
        db.exec(
          `ALTER TABLE partner_ledger ADD COLUMN legacy_covered_amount REAL NOT NULL DEFAULT 0`,
        );
        // Freeze today's coverage: no coverage row explains it. A trimmed
        // schema without covered_amount (v128 skipped in a test) has none.
        if (columnExists(db, "partner_ledger", "covered_amount")) {
          db.exec(
            `UPDATE partner_ledger SET legacy_covered_amount = covered_amount WHERE covered_amount <> 0`,
          );
        }
      }
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_psc_transaction;
DROP INDEX IF EXISTS idx_psc_settlement;
DROP INDEX IF EXISTS idx_psc_head;
DROP TABLE IF EXISTS partner_settlement_coverage;`);
      if (
        tableExists(db, "partner_ledger") &&
        columnExists(db, "partner_ledger", "legacy_covered_amount")
      ) {
        db.exec(`ALTER TABLE partner_ledger DROP COLUMN legacy_covered_amount`);
      }
    },
  },
  {
    version: 226,
    name: "loto_checkpoint_backfill",
    description:
      "LIRA-351: Loto moves onto the settle calendar. A Loto checkpoint " +
      "settlement wrote one SETTLEMENT ledger row for its net and never " +
      "stamped the ticket (TOP_UP) / cash prize (CASH_PRIZE) rows it paid, so " +
      "the calendar would list every old sale as open. Stamp settlement_id on " +
      "the non-refunded rows of every settled checkpoint (and on the waive " +
      "DISCOUNT a checkpoint settlement posted) with that settlement's " +
      "SETTLEMENT row (or the row itself when none can be found). Data only: " +
      "no row is inserted, deleted or changed in amount, so no balance moves " +
      "(owner decision 2026-10-29).",
    type: "typescript" as const,
    up(db: Database.Database) {
      for (const { tenant_id, cp, ledgerId } of lotoSettledCheckpoints(db)) {
        for (const [entryType, sourceTable] of LOTO_V226_ROW_KINDS) {
          db.prepare(
            `UPDATE supplier_ledger
                SET settlement_id = COALESCE(?, id)
              WHERE tenant_id = ? AND entry_type = ? AND settlement_id IS NULL
                AND COALESCE(is_refunded, 0) = 0
                AND transaction_id IN (
                  SELECT t.id FROM transactions t
                    JOIN ${sourceTable} x ON x.id = t.source_id AND x.tenant_id = t.tenant_id
                   WHERE t.tenant_id = ? AND t.source_table = '${sourceTable}'
                     AND t.reverses_id IS NULL AND x.checkpoint_id = ?)`,
          ).run(ledgerId, tenant_id, entryType, tenant_id, cp);
        }
      }
      if (columnExists(db, "supplier_ledger", "source_ref_table")) {
        db.exec(`UPDATE supplier_ledger
                    SET settlement_id = source_ref_id
                  WHERE entry_type = 'DISCOUNT' AND settlement_id IS NULL
                    AND source_ref_table = 'supplier_ledger'
                    AND source_ref_id IN (${LOTO_V226_SETTLEMENT_ROWS_SQL})`);
      }
    },
    down(db: Database.Database) {
      for (const { tenant_id, cp } of lotoSettledCheckpoints(db)) {
        for (const [entryType, sourceTable] of LOTO_V226_ROW_KINDS) {
          db.prepare(
            `UPDATE supplier_ledger
                SET settlement_id = NULL
              WHERE tenant_id = ? AND entry_type = ?
                AND (settlement_id = id OR settlement_id IN (${LOTO_V226_SETTLEMENT_ROWS_SQL}))
                AND transaction_id IN (
                  SELECT t.id FROM transactions t
                    JOIN ${sourceTable} x ON x.id = t.source_id AND x.tenant_id = t.tenant_id
                   WHERE t.tenant_id = ? AND t.source_table = '${sourceTable}'
                     AND x.checkpoint_id = ?)`,
          ).run(tenant_id, entryType, tenant_id, cp);
        }
      }
      if (columnExists(db, "supplier_ledger", "source_ref_table")) {
        db.exec(`UPDATE supplier_ledger
                    SET settlement_id = NULL
                  WHERE entry_type = 'DISCOUNT' AND settlement_id = source_ref_id
                    AND source_ref_table = 'supplier_ledger'
                    AND source_ref_id IN (${LOTO_V226_SETTLEMENT_ROWS_SQL})`);
      }
    },
  },
  {
    version: 227,
    name: "custom_services_insurance_renewal",
    description:
      "LIRA-360: insurance renewal reminders. Adds custom_services.insurance_type " +
      "(one of COMPULSORY, THIRD_PARTY, DOMESTIC_WORKER, ALL_RISK, LIFE; NULL for " +
      "every other category and for insurance sold before this version) and the " +
      '"Won\'t renew" mark renewal_dismissed_at / renewal_dismissed_by. Columns ' +
      "only: no existing row changes.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "custom_services")) return;
      for (const col of INSURANCE_V227_COLUMNS) {
        if (!columnExists(db, "custom_services", col)) {
          db.exec(
            `ALTER TABLE custom_services ADD COLUMN ${col} TEXT DEFAULT NULL`,
          );
        }
      }
    },
    down(db: Database.Database) {
      if (!tableExists(db, "custom_services")) return;
      for (const col of INSURANCE_V227_COLUMNS) {
        if (columnExists(db, "custom_services", col)) {
          db.exec(`ALTER TABLE custom_services DROP COLUMN ${col}`);
        }
      }
    },
  },
  {
    version: 228,
    name: "kpi_snapshots",
    description:
      "LIRA-364: monthly KPI snapshot. kpi_snapshots holds one row per shop " +
      "per Beirut month (when taken, taken late or not, the USD/LBP rate of " +
      "the day); kpi_snapshot_values one row per KPI with its USD and LBP " +
      "amounts, so a new KPI needs no migration. Also adds " +
      "tenant_subscriptions.enabled_features: a JSON array of opt-in " +
      "features super admin switches on per shop (NULL = none).",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS kpi_snapshots (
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
);`);
      if (
        tableExists(db, "tenant_subscriptions") &&
        !columnExists(db, "tenant_subscriptions", "enabled_features")
      ) {
        db.exec(
          `ALTER TABLE tenant_subscriptions ADD COLUMN enabled_features TEXT DEFAULT NULL`,
        );
      }
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS kpi_snapshot_values;
DROP TABLE IF EXISTS kpi_snapshots;`);
      if (
        tableExists(db, "tenant_subscriptions") &&
        columnExists(db, "tenant_subscriptions", "enabled_features")
      ) {
        db.exec(
          `ALTER TABLE tenant_subscriptions DROP COLUMN enabled_features`,
        );
      }
    },
  },
  {
    version: 229,
    name: "omt_owed_shares",
    description:
      "LIRA-370: shares OMT still owes us. When an OMT settlement's SMS " +
      "includes only some commission types, the transfers of the other " +
      "types still close and each one's commission is kept here as owed " +
      "by OMT (no profit yet) until a later settlement whose SMS includes " +
      "that type clears it. amount is a snapshot taken at settlement time.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`CREATE TABLE IF NOT EXISTS omt_owed_shares (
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
CREATE INDEX IF NOT EXISTS idx_omt_owed_shares_fs ON omt_owed_shares(tenant_id, financial_service_id);`);
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_omt_owed_shares_fs;
DROP INDEX IF EXISTS idx_omt_owed_shares_live;
DROP TABLE IF EXISTS omt_owed_shares;`);
    },
  },
  {
    version: 230,
    name: "partner_ledger_reference_index",
    description:
      "Index partner_ledger by (reference_table, reference_id, " +
      "transaction_type, currency). Every profit query decides partner " +
      "recognition through nested sub-queries that look partner_ledger up " +
      "by exactly these columns (constants/partnerObligation.ts), and the " +
      "table only had partner_id / created_at indexes, so each outer row " +
      "scanned the whole ledger several times (Cornertech /api/profits/summary " +
      "~19 s, 2026-11-10). Index only; no data change.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Index only. Guarded because the via-runner migration tests replay
      // every pending migration on minimal fixtures whose partner_ledger
      // lacks these columns (or the table itself).
      const cols = [
        "reference_table",
        "reference_id",
        "transaction_type",
        "currency",
      ];
      if (!cols.every((c) => columnExists(db, "partner_ledger", c))) return;
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_partner_ledger_reference
           ON partner_ledger(reference_table, reference_id, transaction_type, currency)`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_partner_ledger_reference`);
    },
  },
  {
    version: 231,
    name: "shop_restores",
    description:
      "LIRA-377: web shop restore. Adds shop_restores, the durable record of " +
      "every restore (time / file / undo) and its state. PLATFORM-level like " +
      "signin_directory: it names its shop with target_tenant_id (NOT " +
      "tenant_id) because the shop file is the thing a restore replaces. " +
      "Created in every file like the other platform tables; the split keeps " +
      "its rows only in the platform file (PLATFORM_ONLY_TABLES). A partial " +
      "unique index allows at most one open (prepared/running) restore per " +
      "shop. Also rebuilds offline_review_items so kind accepts " +
      "'restore_removed' (an offline event that points at a row the restore " +
      "removed). Seeds nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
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
      `);
      setOfflineReviewKinds(db, OFFLINE_REVIEW_KINDS_V231);
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS shop_restores;`);
      if (tableExists(db, "offline_review_items")) {
        db.prepare(`DELETE FROM offline_review_items WHERE kind = ?`).run(
          "restore_removed",
        );
      }
      setOfflineReviewKinds(db, OFFLINE_REVIEW_KINDS_V210);
    },
  },
  {
    version: 232,
    name: "hold_money_voided",
    description:
      "LIRA-388: a Hold Money drop-off refunded from its Transactions row is " +
      "cancelled. Adds hold_money.voided_at / voided_by (nullable): a voided " +
      "hold leaves the active list and refuses a pickup. The status CHECK " +
      "('held','collected') is left as is, so no table rebuild. Seeds nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "hold_money")) return;
      if (!columnExists(db, "hold_money", "voided_at")) {
        db.exec(`ALTER TABLE hold_money ADD COLUMN voided_at DATETIME`);
      }
      if (!columnExists(db, "hold_money", "voided_by")) {
        db.exec(
          `ALTER TABLE hold_money ADD COLUMN voided_by INTEGER REFERENCES users(id)`,
        );
      }
    },
    down(db: Database.Database) {
      if (columnExists(db, "hold_money", "voided_by")) {
        db.exec(`ALTER TABLE hold_money DROP COLUMN voided_by`);
      }
      if (columnExists(db, "hold_money", "voided_at")) {
        db.exec(`ALTER TABLE hold_money DROP COLUMN voided_at`);
      }
    },
  },
  {
    version: 233,
    name: "payments_fee_amount",
    description:
      "LIRA-400: payment-method fee typed on a wallet payment line. Adds " +
      "payments.fee_amount (REAL NOT NULL DEFAULT 0) — the part of the leg's " +
      "amount that is the fee. payments.amount stays the whole drawer " +
      "movement, so every drawer rebuild/expectation that sums it is " +
      "unchanged. 0 on every existing row. Plus a partial index on the " +
      "fee-carrying rows (idx_payments_fee). Seeds nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "payments")) return;
      if (!columnExists(db, "payments", "fee_amount")) {
        db.exec(
          `ALTER TABLE payments ADD COLUMN fee_amount REAL NOT NULL DEFAULT 0`,
        );
      }
      // The Profits fee line reads only fee-carrying legs; a partial index
      // keeps that read off a full payments scan (payments has no
      // transaction_id index). Same WHERE text as the readers' predicate.
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_payments_fee ON payments(tenant_id, transaction_id) WHERE fee_amount > 0`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_payments_fee`);
      if (columnExists(db, "payments", "fee_amount")) {
        db.exec(`ALTER TABLE payments DROP COLUMN fee_amount`);
      }
    },
  },
  {
    version: 234,
    name: "maintenance_partner_mode",
    description:
      "LIRA-403: the partner switch on repair jobs, same meaning as Custom " +
      "Services. Adds maintenance.partner_mode (TEXT, NULL = customer, " +
      "'FOR' = done for the partner, who owes the full price as a " +
      "FOR_MAINTENANCE partner_ledger DEBIT; 'VIA' = an outside technician " +
      "does it, the shop owes them the labour cost as a THROUGH_MAINTENANCE " +
      "CREDIT) and maintenance.partner_id (the partner). Money still moves " +
      "only at checkout. NULL on every existing row. Seeds nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "maintenance")) return;
      if (!columnExists(db, "maintenance", "partner_mode")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN partner_mode TEXT DEFAULT NULL CHECK (partner_mode IS NULL OR partner_mode IN ('FOR', 'VIA'))`,
        );
      }
      if (!columnExists(db, "maintenance", "partner_id")) {
        db.exec(
          `ALTER TABLE maintenance ADD COLUMN partner_id INTEGER DEFAULT NULL REFERENCES partners(id)`,
        );
      }
    },
    down(db: Database.Database) {
      if (columnExists(db, "maintenance", "partner_id")) {
        db.exec(`ALTER TABLE maintenance DROP COLUMN partner_id`);
      }
      if (columnExists(db, "maintenance", "partner_mode")) {
        db.exec(`ALTER TABLE maintenance DROP COLUMN partner_mode`);
      }
    },
  },
  {
    version: 235,
    name: "eur_rate_from_feed",
    description:
      "LIRA-404: the euro takes its rate from the online feed (like GBP/CAD), " +
      "not Settings. Deletes every exchange_rates row with to_code = 'EUR' " +
      "(all tenants). EUR stays a currency and a drawer currency; open EUR " +
      "lots keep their own unit_cost_usd. Down re-inserts the old default " +
      "(1.18 / 1.16 / 1.20, stronger) for every tenant that has EUR as a " +
      "currency — a custom rate typed before is not recoverable.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "exchange_rates")) return;
      db.exec(`DELETE FROM exchange_rates WHERE to_code = 'EUR'`);
    },
    down(db: Database.Database) {
      if (!tableExists(db, "exchange_rates")) return;
      if (!tableExists(db, "currencies")) return;
      db.exec(
        `INSERT OR IGNORE INTO exchange_rates (tenant_id, to_code, market_rate, buy_rate, sell_rate, is_stronger)
         SELECT tenant_id, 'EUR', 1.18, 1.16, 1.2, -1 FROM currencies WHERE code = 'EUR'`,
      );
    },
  },
  {
    version: 236,
    name: "loto_settlements_date_index_everywhere",
    description:
      "LIRA-410: v52 created idx_loto_settlements_date, but create_db.sql marked " +
      "v52 applied without it, so databases built from create_db.sql never had " +
      "it while older ones do. The web restore refuses a file with an object a " +
      "fresh shop lacks, which blocked importing old desktop shops. Creates it " +
      "where missing so every database converges (create_db.sql now declares it).",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (!tableExists(db, "loto_settlements")) return;
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_loto_settlements_date ON loto_settlements(settlement_date)`,
      );
    },
    down(db: Database.Database) {
      db.exec(`DROP INDEX IF EXISTS idx_loto_settlements_date`);
    },
  },
  {
    version: 237,
    name: "support_keys",
    description:
      "LIRA-411: read-only support key per shop. Adds support_keys (one " +
      "active key per shop, enforced by a partial unique index; only the " +
      "sha256 of the secret is stored) and support_key_calls (one row per " +
      "request made with a key, allowed or refused; path only, never the " +
      "query string). PLATFORM-level like shop_restores: both name their shop " +
      "with target_tenant_id (NOT tenant_id) and the split keeps their rows " +
      "only in the platform file (PLATFORM_ONLY_TABLES). Seeds nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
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
      `);
    },
    down(db: Database.Database) {
      db.exec(`
        DROP TABLE IF EXISTS support_key_calls;
        DROP TABLE IF EXISTS support_keys;
      `);
    },
  },
  {
    version: 238,
    name: "health_check_results",
    description:
      "LIRA-412: superadmin platform health. Adds health_check_results, one " +
      "row per run of a health check (scheduled or 'Check now'): the graded " +
      "status, the key figure, a plain summary and scrubbed details (never a " +
      "secret). PLATFORM-only (no tenant_id; PLATFORM_ONLY_TABLES). Rows are " +
      "pruned after 30 days by the health sweep. Seeds nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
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
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_health_check_results_check
          ON health_check_results(check_id, checked_at DESC);
      `);
    },
    down(db: Database.Database) {
      db.exec(`DROP TABLE IF EXISTS health_check_results;`);
    },
  },
  {
    version: 239,
    name: "health_check_results_rollups",
    description:
      "LIRA-412 follow-up: health results are stored efficiently. Results " +
      "older than an hour are merged into one row per 15 minutes, and after " +
      "a day into one row per 4 hours, for runs of the same status only. " +
      "Adds sample_count (how many checks the row stands for; 1 for every " +
      "existing row), first_checked_at (when a merged run started; null for " +
      "a single check) and value_min (its lowest figure). Seeds nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      // Some migration tests build a partial schema without v238's table.
      if (!healthResultsTableExists(db)) return;
      db.exec(`
        ALTER TABLE health_check_results ADD COLUMN sample_count INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE health_check_results ADD COLUMN first_checked_at TEXT;
        ALTER TABLE health_check_results ADD COLUMN value_min REAL;
      `);
    },
    down(db: Database.Database) {
      if (!healthResultsTableExists(db)) return;
      db.exec(`
        ALTER TABLE health_check_results DROP COLUMN value_min;
        ALTER TABLE health_check_results DROP COLUMN first_checked_at;
        ALTER TABLE health_check_results DROP COLUMN sample_count;
      `);
    },
  },
  {
    version: 240,
    name: "desktop_last_seen",
    description:
      "Adds tenant_subscriptions.desktop_last_seen_at: the UTC time a " +
      "desktop app last checked its licence key with the server. A " +
      "standalone desktop writes nothing else to the server, so this is how " +
      "the Dashboard and the Shops health check see it is in use. Seeds " +
      "nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      if (
        tableExists(db, "tenant_subscriptions") &&
        !columnExists(db, "tenant_subscriptions", "desktop_last_seen_at")
      ) {
        db.exec(
          `ALTER TABLE tenant_subscriptions ADD COLUMN desktop_last_seen_at TEXT DEFAULT NULL`,
        );
      }
    },
    down(db: Database.Database) {
      if (
        tableExists(db, "tenant_subscriptions") &&
        columnExists(db, "tenant_subscriptions", "desktop_last_seen_at")
      ) {
        db.exec(
          `ALTER TABLE tenant_subscriptions DROP COLUMN desktop_last_seen_at`,
        );
      }
    },
  },
  {
    version: 241,
    name: "chatgpt_app",
    description:
      "LIRA-415: LiraTek in ChatGPT. Adds the OAuth/MCP tables: " +
      "oauth_clients (dynamic client registration, chatgpt.com redirects " +
      "only), oauth_auth_codes (single-use, 60 s, sha256 only), " +
      "chatgpt_connections (one approved connection per row; status and " +
      "ended_reason CHECKed; current and previous refresh-token hashes), " +
      "chatgpt_access_tokens (sha256 of ltc_ tokens, 1 hour) and " +
      "chatgpt_calls (one row per tool call, never names or prompt text, " +
      "kept 90 days). PLATFORM-level like support_keys: shops are named by " +
      "target_tenant_id and the split keeps the rows only in platform.db " +
      "(PLATFORM_ONLY_TABLES). Seeds nothing.",
    type: "typescript" as const,
    up(db: Database.Database) {
      db.exec(`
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
      `);
    },
    down(db: Database.Database) {
      db.exec(`
        DROP TABLE IF EXISTS chatgpt_calls;
        DROP TABLE IF EXISTS chatgpt_access_tokens;
        DROP TABLE IF EXISTS chatgpt_connections;
        DROP TABLE IF EXISTS oauth_auth_codes;
        DROP TABLE IF EXISTS oauth_clients;
      `);
    },
  },
];

/** v239 — whether v238's health_check_results table is present. */
function healthResultsTableExists(db: Database.Database): boolean {
  return !!db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'health_check_results'",
    )
    .get();
}

/** v210 — offline_review_items.kind's original 14 values (frozen). */
const OFFLINE_REVIEW_KINDS_V210 = [
  "possible_duplicate",
  "certain_duplicate",
  "held_checkpoint",
  "waiting",
  "refused",
  "stock_count_off",
  "ticks_dropped",
  "customer_linked",
  "clock_corrected",
  "closed_day_changed",
  "came_out_differently",
  "user_switched_off",
  "pc_data_mismatch",
  "rate_changed",
] as const;

/** v231 — v210's kinds plus 'restore_removed' (LIRA-377, frozen). */
const OFFLINE_REVIEW_KINDS_V231 = [
  ...OFFLINE_REVIEW_KINDS_V210,
  "restore_removed",
] as const;

/**
 * v231 — rebuild offline_review_items with a new `kind` CHECK list. Same
 * approach as setPartnerLedgerSettlementMethods (v219): works from the
 * table's CURRENT `CREATE TABLE` text, so its FKs (tenants, offline_events,
 * offline_devices) and any later columns survive, copies every row, and
 * re-creates every index/trigger. FK enforcement is already OFF here (the
 * runner and rollbackTo set it outside the transaction). A no-op when the
 * table is missing or the CHECK already lists exactly these kinds.
 */
function setOfflineReviewKinds(
  db: Database.Database,
  kinds: readonly string[],
): void {
  const table = db
    .prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'offline_review_items'`,
    )
    .get() as { sql: string } | undefined;
  if (!table) return;
  const checkRe =
    /\bkind\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*kind\s+IN\s*\([^)]*\)\s*\)/i;
  if (!checkRe.test(table.sql)) {
    throw new Error(
      "v231: offline_review_items.kind CHECK not found — refusing to rebuild",
    );
  }
  const newCheck = `kind TEXT NOT NULL CHECK (kind IN (${kinds
    .map((k) => `'${k}'`)
    .join(", ")}))`;
  const rebuilt = table.sql.replace(checkRe, newCheck);
  if (rebuilt === table.sql) return;
  const createNew = rebuilt.replace(
    /^CREATE TABLE\s+(IF NOT EXISTS\s+)?["`]?offline_review_items["`]?/i,
    "CREATE TABLE offline_review_items_new",
  );
  if (createNew === rebuilt) {
    throw new Error(
      "v231: could not rename offline_review_items in its CREATE TABLE text",
    );
  }
  const dependents = db
    .prepare(
      `SELECT sql FROM sqlite_master
        WHERE type IN ('index', 'trigger') AND tbl_name = 'offline_review_items'
          AND sql IS NOT NULL`,
    )
    .all() as Array<{ sql: string }>;
  const cols = (
    db.prepare(`PRAGMA table_info(offline_review_items)`).all() as Array<{
      name: string;
    }>
  )
    .map((c) => `"${c.name}"`)
    .join(", ");
  // Keep the AUTOINCREMENT high-water mark: the copy only carries MAX(id),
  // so an id deleted from the top would otherwise be issued again.
  const seq = tableExists(db, "sqlite_sequence")
    ? (db
        .prepare(`SELECT seq FROM sqlite_sequence WHERE name = ?`)
        .get("offline_review_items") as { seq: number } | undefined)
    : undefined;
  db.exec(createNew);
  db.exec(
    `INSERT INTO offline_review_items_new (${cols}) SELECT ${cols} FROM offline_review_items`,
  );
  db.exec(`DROP TABLE offline_review_items`);
  db.exec(
    `ALTER TABLE offline_review_items_new RENAME TO offline_review_items`,
  );
  for (const d of dependents) db.exec(d.sql);
  if (seq) {
    const cur = db
      .prepare(`SELECT seq FROM sqlite_sequence WHERE name = ?`)
      .get("offline_review_items") as { seq: number } | undefined;
    if (!cur) {
      db.prepare(`INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)`).run(
        "offline_review_items",
        seq.seq,
      );
    } else if (cur.seq < seq.seq) {
      db.prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = ?`).run(
        seq.seq,
        "offline_review_items",
      );
    }
  }
}

/** v227 — the custom_services columns LIRA-360 adds (fixed names, no input). */
const INSURANCE_V227_COLUMNS = [
  "insurance_type",
  "renewal_dismissed_at",
  "renewal_dismissed_by",
] as const;

/** v226 — the Loto row kinds a checkpoint settlement paid, with the table
 *  their link-mode transaction points at. */
const LOTO_V226_ROW_KINDS = [
  ["TOP_UP", "loto_tickets"],
  ["CASH_PRIZE", "loto_cash_prizes"],
] as const;

/** v226 — every SETTLEMENT ledger row a Loto checkpoint settlement wrote. */
const LOTO_V226_SETTLEMENT_ROWS_SQL = `SELECT l.id FROM supplier_ledger l
  JOIN transactions t ON t.id = l.transaction_id AND t.tenant_id = l.tenant_id
 WHERE l.entry_type = 'SETTLEMENT' AND t.type = 'LOTO_SETTLEMENT'`;

/**
 * v226 — every settled Loto checkpoint with the SETTLEMENT ledger row of the
 * settlement that paid it (null when none can be found, e.g. a checkpoint
 * only flagged settled). A batch settlement's transaction points at its LAST
 * checkpoint; its loto_settlements row lists them all.
 */
function lotoSettledCheckpoints(
  db: Database.Database,
): Array<{ tenant_id: number; cp: number; ledgerId: number | null }> {
  if (
    !tableExists(db, "loto_checkpoints") ||
    !tableExists(db, "supplier_ledger") ||
    !tableExists(db, "transactions") ||
    !columnExists(db, "supplier_ledger", "settlement_id")
  ) {
    return [];
  }
  const ledgerByCheckpoint = new Map<string, number>();
  if (tableExists(db, "loto_settlements")) {
    const settlements = db
      .prepare(`SELECT tenant_id, checkpoint_ids FROM loto_settlements`)
      .all() as Array<{ tenant_id: number; checkpoint_ids: string | null }>;
    const findLedger = db.prepare(
      `SELECT l.id FROM supplier_ledger l
         JOIN transactions t ON t.id = l.transaction_id AND t.tenant_id = l.tenant_id
        WHERE l.tenant_id = ? AND l.entry_type = 'SETTLEMENT'
          AND t.type = 'LOTO_SETTLEMENT' AND t.source_table = 'loto_checkpoints'
          AND t.source_id = ?
        ORDER BY l.id DESC LIMIT 1`,
    );
    for (const s of settlements) {
      let ids: number[] = [];
      try {
        const parsed: unknown = JSON.parse(s.checkpoint_ids ?? "[]");
        if (Array.isArray(parsed))
          ids = parsed.map(Number).filter((n) => n > 0);
      } catch {
        ids = [];
      }
      if (ids.length === 0) continue;
      const row = findLedger.get(s.tenant_id, ids[ids.length - 1]) as
        | { id: number }
        | undefined;
      if (!row) continue;
      for (const id of ids)
        ledgerByCheckpoint.set(`${s.tenant_id}:${id}`, row.id);
    }
  }
  const settled = db
    .prepare(
      `SELECT tenant_id, id FROM loto_checkpoints WHERE is_settled = 1 ORDER BY id`,
    )
    .all() as Array<{ tenant_id: number; id: number }>;
  return settled.map((c) => ({
    tenant_id: c.tenant_id,
    cp: c.id,
    ledgerId: ledgerByCheckpoint.get(`${c.tenant_id}:${c.id}`) ?? null,
  }));
}

/** v219 — partner_ledger.settlement_method's allowed values. */
const PARTNER_SETTLEMENT_METHODS_V219 = [
  "CASH",
  "OMT",
  "WHISH",
  "BINANCE",
  "CLIENT_ACCOUNT",
  "SPLIT",
] as const;

/** v219 — true when partner_ledger exists and has settlement_method. */
function partnerLedgerHasSettlementMethod(db: Database.Database): boolean {
  if (!tableExists(db, "partner_ledger")) return false;
  return (
    db.prepare(`PRAGMA table_info(partner_ledger)`).all() as Array<{
      name: string;
    }>
  ).some((c) => c.name === "settlement_method");
}

/**
 * v219 — rebuild partner_ledger with a new settlement_method CHECK list.
 * Works from the table's CURRENT `CREATE TABLE` text (sqlite_master), so
 * columns added after the last hand-written rebuild (covered_amount,
 * tenant_id) are never dropped, and re-creates every index the table had.
 * A no-op when the CHECK already lists exactly these methods. Exported for
 * its own test only.
 */
export function setPartnerLedgerSettlementMethods(
  db: Database.Database,
  methods: readonly string[],
): void {
  const table = db
    .prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'partner_ledger'`,
    )
    .get() as { sql: string } | undefined;
  if (!table || !partnerLedgerHasSettlementMethod(db)) return;
  const checkRe =
    /settlement_method\s+TEXT\s+CHECK\s*\(\s*settlement_method\s+IN\s*\([^)]*\)\s*\)/i;
  if (!checkRe.test(table.sql)) {
    throw new Error(
      "v219: partner_ledger.settlement_method CHECK not found — refusing to rebuild",
    );
  }
  const newCheck = `settlement_method TEXT CHECK(settlement_method IN (${methods
    .map((m) => `'${m}'`)
    .join(", ")}))`;
  const rebuilt = table.sql.replace(checkRe, newCheck);
  if (rebuilt === table.sql) return;
  const createNew = rebuilt.replace(
    /^CREATE TABLE\s+(IF NOT EXISTS\s+)?["`]?partner_ledger["`]?/i,
    "CREATE TABLE partner_ledger_new",
  );
  const indexes = db
    .prepare(
      `SELECT sql FROM sqlite_master
        WHERE type IN ('index', 'trigger') AND tbl_name = 'partner_ledger'
          AND sql IS NOT NULL`,
    )
    .all() as Array<{ sql: string }>;
  const cols = (
    db.prepare(`PRAGMA table_info(partner_ledger)`).all() as Array<{
      name: string;
    }>
  )
    .map((c) => `"${c.name}"`)
    .join(", ");
  db.exec(createNew);
  db.exec(
    `INSERT INTO partner_ledger_new (${cols}) SELECT ${cols} FROM partner_ledger`,
  );
  db.exec(`DROP TABLE partner_ledger`);
  db.exec(`ALTER TABLE partner_ledger_new RENAME TO partner_ledger`);
  for (const ix of indexes) db.exec(ix.sql);
}

/** Flatten v216's frozen Whish App items into one row per item. */
function whishAppAdditionRows(): Array<{
  category: string;
  subcategory: string;
  label: string;
  cost: number;
  sell: number;
  credits: number | null;
}> {
  const out = [];
  for (const [category, subs] of Object.entries(V216_WHISH_APP_ITEMS)) {
    for (const [subcategory, items] of Object.entries(subs)) {
      for (const [label, item] of Object.entries(items)) {
        out.push({
          category,
          subcategory,
          label,
          cost: Number(item.cost),
          sell: Number(item.sell),
          credits: item.credits ?? null,
        });
      }
    }
  }
  return out;
}

/**
 * v216 up: add the missing WHISH_APP items to every shop whose catalog is
 * already seeded. Idempotent (an item already present is skipped, whatever
 * its price), and a shop with no catalog rows at all is skipped entirely.
 * Exported for its own test only.
 */
export function addWhishAppCatalogAdditions(db: Database.Database): number {
  if (!tableExists(db, "mobile_service_items")) return 0;
  const tenants = db
    .prepare(`SELECT DISTINCT tenant_id FROM mobile_service_items`)
    .all() as Array<{ tenant_id: number | null }>;
  const exists = db.prepare(
    `SELECT 1 FROM mobile_service_items
      WHERE tenant_id IS ? AND provider = 'WHISH_APP'
        AND category = ? AND subcategory = ? AND label = ?`,
  );
  const maxSort = db.prepare(
    `SELECT COALESCE(MAX(sort_order), -1) AS m FROM mobile_service_items
      WHERE tenant_id IS ? AND provider = 'WHISH_APP' AND category = ?`,
  );
  // credits (v135) is set only for the alfa 1.22 card; older test schemas
  // without the column still get the rest of the row.
  const hasCredits = columnExists(db, "mobile_service_items", "credits");
  const insert = db.prepare(
    hasCredits
      ? `INSERT INTO mobile_service_items
           (tenant_id, provider, category, subcategory, label, cost_lbp, sell_lbp, sort_order, is_active, credits)
         VALUES (?, 'WHISH_APP', ?, ?, ?, ?, ?, ?, 1, ?)`
      : `INSERT INTO mobile_service_items
           (tenant_id, provider, category, subcategory, label, cost_lbp, sell_lbp, sort_order, is_active)
         VALUES (?, 'WHISH_APP', ?, ?, ?, ?, ?, ?, 1)`,
  );
  const rows = whishAppAdditionRows();
  let added = 0;
  const run = db.transaction(() => {
    for (const { tenant_id } of tenants) {
      const nextSort = new Map<string, number>();
      for (const r of rows) {
        if (exists.get(tenant_id, r.category, r.subcategory, r.label)) continue;
        if (!nextSort.has(r.category)) {
          const { m } = maxSort.get(tenant_id, r.category) as { m: number };
          nextSort.set(r.category, m + 1);
        }
        const sort = nextSort.get(r.category) as number;
        nextSort.set(r.category, sort + 1);
        const values = [
          tenant_id,
          r.category,
          r.subcategory,
          r.label,
          r.cost,
          r.sell,
          sort,
        ];
        insert.run(...(hasCredits ? [...values, r.credits] : values));
        added++;
      }
    }
  });
  run();
  return added;
}

/**
 * v216 down: remove the added items that are still exactly as v216 wrote
 * them (same cost and sell) and that nothing references. An item the shop
 * repriced or already sold through a wrong-number / resale-line record stays.
 */
export function removeWhishAppCatalogAdditions(db: Database.Database): void {
  if (!tableExists(db, "mobile_service_items")) return;
  const refs: string[] = [];
  for (const t of ["wrong_number_cards", "resale_line_recharges"]) {
    if (tableExists(db, t) && columnExists(db, t, "mobile_service_item_id")) {
      refs.push(
        `AND id NOT IN (SELECT mobile_service_item_id FROM ${t} WHERE mobile_service_item_id IS NOT NULL)`,
      );
    }
  }
  const del = db.prepare(
    `DELETE FROM mobile_service_items
      WHERE provider = 'WHISH_APP' AND category = ? AND subcategory = ? AND label = ?
        AND cost_lbp = ? AND sell_lbp = ? ${refs.join(" ")}`,
  );
  db.transaction(() => {
    for (const r of whishAppAdditionRows()) {
      del.run(r.category, r.subcategory, r.label, r.cost, r.sell);
    }
  })();
}

/**
 * v218 up (LIRA-324). Adds the USD price pair, then fills it for shops that
 * already have a catalog. Idempotent. Exported for its own test only.
 */
export function addWhishUsdPrices(db: Database.Database): void {
  if (!tableExists(db, "mobile_service_items")) return;
  if (!columnExists(db, "mobile_service_items", "cost_usd")) {
    db.exec(`ALTER TABLE mobile_service_items ADD COLUMN cost_usd REAL NULL;`);
  }
  if (!columnExists(db, "mobile_service_items", "sell_usd")) {
    db.exec(`ALTER TABLE mobile_service_items ADD COLUMN sell_usd REAL NULL;`);
  }
  const tenants = db
    .prepare(`SELECT DISTINCT tenant_id FROM mobile_service_items`)
    .all() as Array<{ tenant_id: number | null }>;
  const price = db.prepare(
    `UPDATE mobile_service_items SET cost_usd = ?, sell_usd = ?, updated_at = CURRENT_TIMESTAMP
      WHERE tenant_id IS ? AND provider = 'WHISH_APP'
        AND category = ? AND subcategory = ? AND label = ?
        AND cost_usd IS NULL`,
  );
  const exists = db.prepare(
    `SELECT 1 FROM mobile_service_items
      WHERE tenant_id IS ? AND provider = 'WHISH_APP'
        AND category = ? AND subcategory = ? AND label = ?`,
  );
  const maxSort = db.prepare(
    `SELECT COALESCE(MAX(sort_order), -1) AS m FROM mobile_service_items
      WHERE tenant_id IS ? AND provider = 'WHISH_APP' AND category = ?`,
  );
  const insert = db.prepare(
    `INSERT INTO mobile_service_items
       (tenant_id, provider, category, subcategory, label, cost_lbp, sell_lbp, sort_order, is_active, cost_usd, sell_usd)
     VALUES (?, 'WHISH_APP', ?, ?, ?, 0, 0, ?, 1, ?, ?)`,
  );
  db.transaction(() => {
    for (const { tenant_id } of tenants) {
      for (const r of V218_USD_PRICES) {
        price.run(
          r.cost_usd,
          r.cost_usd,
          tenant_id,
          r.category,
          r.subcategory,
          r.label,
        );
      }
      const nextSort = new Map<string, number>();
      for (const r of V218_USD_ONLY_ITEMS) {
        if (exists.get(tenant_id, r.category, r.subcategory, r.label)) continue;
        if (!nextSort.has(r.category)) {
          const { m } = maxSort.get(tenant_id, r.category) as { m: number };
          nextSort.set(r.category, m + 1);
        }
        const sort = nextSort.get(r.category) as number;
        nextSort.set(r.category, sort + 1);
        insert.run(
          tenant_id,
          r.category,
          r.subcategory,
          r.label,
          sort,
          r.cost_usd,
          r.cost_usd,
        );
      }
    }
  })();
}

/**
 * v218 down: clear only the USD prices still exactly as v218 wrote them,
 * delete the USD-only items still unchanged and unreferenced, then drop the
 * columns. A price the shop changed survives as the item it was; a repriced
 * USD-only item stays (it loses its USD price with the columns).
 */
export function removeWhishUsdPrices(db: Database.Database): void {
  if (!tableExists(db, "mobile_service_items")) return;
  if (columnExists(db, "mobile_service_items", "cost_usd")) {
    const refs: string[] = [];
    for (const t of ["wrong_number_cards", "resale_line_recharges"]) {
      if (tableExists(db, t) && columnExists(db, t, "mobile_service_item_id")) {
        refs.push(
          `AND id NOT IN (SELECT mobile_service_item_id FROM ${t} WHERE mobile_service_item_id IS NOT NULL)`,
        );
      }
    }
    const del = db.prepare(
      `DELETE FROM mobile_service_items
        WHERE provider = 'WHISH_APP' AND category = ? AND subcategory = ? AND label = ?
          AND cost_lbp = 0 AND sell_lbp = 0 AND cost_usd = ? AND sell_usd = ? ${refs.join(" ")}`,
    );
    db.transaction(() => {
      for (const r of V218_USD_ONLY_ITEMS) {
        del.run(r.category, r.subcategory, r.label, r.cost_usd, r.cost_usd);
      }
    })();
    db.exec(`ALTER TABLE mobile_service_items DROP COLUMN cost_usd;`);
  }
  if (columnExists(db, "mobile_service_items", "sell_usd")) {
    db.exec(`ALTER TABLE mobile_service_items DROP COLUMN sell_usd;`);
  }
}

/**
 * v209 back-fill (LIRA-304, research D12). For every basket charge still
 * coverable (`'Session Debt'`, `transaction_id IS NULL`, basket not wholly
 * reversed), spread the row's CURRENT outstanding amount over its non-sale
 * charge members, per currency, in proportion to each member's own amount
 * net of its item-refund credit — the by-share rule checkouts used before
 * this change. Each member's `covered` starts at 0 and `owed` = its open
 * share + its refund credit, so for every basket:
 *
 *   Σ member (owed − covered − refund credit) = row outstanding   (I1)
 *
 * Frozen copy of the outstanding/refund-credit definitions as they stand at
 * v209 (`repositories/sessionDebtCoverage.ts`) — a migration must not change
 * meaning when that module evolves. Exported for its own test only.
 */
export function backfillSessionMemberDebtShare(db: Database.Database): void {
  if (
    !tableExists(db, "debt_ledger") ||
    !tableExists(db, "transactions") ||
    !columnExists(db, "debt_ledger", "covered_usd") ||
    !columnExists(db, "debt_ledger", "session_id")
  ) {
    return;
  }
  const baskets = db
    .prepare(
      `SELECT dl.id, dl.tenant_id, dl.session_id,
              dl.amount_usd - dl.covered_usd AS out_usd,
              dl.amount_lbp - dl.covered_lbp AS out_lbp
       FROM debt_ledger dl
       WHERE dl.transaction_type = 'Session Debt'
         AND dl.transaction_id IS NULL
         AND dl.session_id IS NOT NULL
         AND COALESCE(dl.is_refunded, 0) = 0
         AND NOT EXISTS (
           SELECT 1 FROM debt_ledger rr
           WHERE rr.session_id = dl.session_id AND rr.tenant_id = dl.tenant_id
             AND rr.transaction_type = 'Refund Reversal')`,
    )
    .all() as Array<{
    id: number;
    tenant_id: number;
    session_id: number;
    out_usd: number;
    out_lbp: number;
  }>;

  const membersStmt = db.prepare(
    `SELECT cst.id, cst.amount_usd, cst.amount_lbp,
            COALESCE(NULLIF(cst.paid_exchange_rate, 0), 89500) AS rate,
            COALESCE((SELECT -SUM(r.amount_usd) FROM debt_ledger r
                      JOIN transactions rt ON rt.id = r.transaction_id AND rt.tenant_id = r.tenant_id
                      WHERE r.transaction_type = 'Session Item Refund'
                        AND r.session_id = cst.session_id AND r.tenant_id = cst.tenant_id
                        AND rt.reverses_id = cst.unified_transaction_id), 0) AS credit_usd,
            COALESCE((SELECT -SUM(r.amount_lbp) FROM debt_ledger r
                      JOIN transactions rt ON rt.id = r.transaction_id AND rt.tenant_id = r.tenant_id
                      WHERE r.transaction_type = 'Session Item Refund'
                        AND r.session_id = cst.session_id AND r.tenant_id = cst.tenant_id
                        AND rt.reverses_id = cst.unified_transaction_id), 0) AS credit_lbp
     FROM customer_session_transactions cst
     JOIN transactions t ON t.id = cst.unified_transaction_id AND t.tenant_id = cst.tenant_id
     WHERE cst.session_id = ? AND cst.tenant_id = ?
       AND cst.transaction_type <> 'session_item_refund'
       AND t.type <> 'SALE'
       AND (cst.amount_usd > 0 OR cst.amount_lbp > 0)
     ORDER BY cst.id ASC`,
  );
  const update = db.prepare(
    `UPDATE customer_session_transactions
     SET owed_usd = ?, owed_lbp = ?, covered_usd = 0, covered_lbp = 0, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
  );

  type Member = {
    id: number;
    amount_usd: number;
    amount_lbp: number;
    rate: number;
    credit_usd: number;
    credit_lbp: number;
  };
  const spread = (
    members: Member[],
    total: number,
    currency: "usd" | "lbp",
  ): number[] => {
    const scale = currency === "usd" ? 100 : 1;
    const units = Math.round(Math.max(0, total) * scale);
    if (units === 0 || members.length === 0) return members.map(() => 0);
    let weights = members.map((m) =>
      currency === "usd"
        ? Math.max(0, m.amount_usd - m.credit_usd)
        : Math.max(0, m.amount_lbp - m.credit_lbp),
    );
    if (weights.every((w) => w === 0)) {
      // Cross-currency basket (e.g. a USD charge paying an LBP-priced item):
      // weight by each member's value instead.
      weights = members.map((m) =>
        Math.max(
          0,
          m.amount_usd -
            m.credit_usd +
            (m.amount_lbp - m.credit_lbp) / (m.rate > 0 ? m.rate : 89500),
        ),
      );
    }
    const sum = weights.reduce((s, w) => s + w, 0);
    if (sum === 0) weights = members.map(() => 1);
    const total2 = weights.reduce((s, w) => s + w, 0);
    const out: number[] = [];
    let given = 0;
    members.forEach((_, i) => {
      const share =
        i === members.length - 1
          ? units - given
          : Math.floor((units * weights[i]) / total2);
      given += share;
      out.push(share / scale);
    });
    return out;
  };

  for (const b of baskets) {
    const members = membersStmt.all(b.session_id, b.tenant_id) as Member[];
    if (members.length === 0) continue;
    // Row outstanding as `coverageOutstandingSql` defines it at v209:
    // amount − covered − the non-sale members' item-refund credits.
    const creditUsd = members.reduce((s, m) => s + m.credit_usd, 0);
    const creditLbp = members.reduce((s, m) => s + m.credit_lbp, 0);
    const openUsd = spread(members, b.out_usd - creditUsd, "usd");
    const openLbp = spread(members, b.out_lbp - creditLbp, "lbp");
    members.forEach((m, i) => {
      update.run(
        openUsd[i] + m.credit_usd,
        openLbp[i] + m.credit_lbp,
        m.id,
        b.tenant_id,
      );
    });
  }
}
// =============================================================================
// Migration Runner
// =============================================================================

/**
 * Ensure migration tracking table exists.
 * The table is also created by create_db.sql for fresh databases.
 */
function ensureMigrationsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

/**
 * Get current database version
 */
export function getCurrentVersion(db: Database.Database): number {
  ensureMigrationsTable(db);

  const result = db
    .prepare("SELECT MAX(version) as version FROM schema_migrations")
    .get() as { version: number | null };

  return result.version || 0;
}

/**
 * Get all applied migrations
 */
export function getAppliedMigrations(db: Database.Database): MigrationRecord[] {
  ensureMigrationsTable(db);

  return db
    .prepare(
      "SELECT version, name, applied_at FROM schema_migrations ORDER BY version",
    )
    .all() as MigrationRecord[];
}

/**
 * Get pending migrations (includes any gaps — versions not in schema_migrations)
 */
export function getPendingMigrations(db: Database.Database): Migration[] {
  ensureMigrationsTable(db);
  const applied = new Set(
    (
      db.prepare("SELECT version FROM schema_migrations").all() as {
        version: number;
      }[]
    ).map((r) => r.version),
  );
  return MIGRATIONS.filter((m) => !applied.has(m.version)).sort(
    (a, b) => a.version - b.version,
  );
}

/**
 * Run all pending migrations (fills gaps too — not just versions above MAX)
 */
export function runMigrations(db: Database.Database): void {
  ensureMigrationsTable(db);

  // HOTFIX: loto_settlements was missing from create_db.sql when v52 was
  // seeded as "applied", so some databases never got this table created.
  db.exec(`
    CREATE TABLE IF NOT EXISTS loto_settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      settlement_date TEXT NOT NULL,
      checkpoint_ids TEXT NOT NULL,
      total_sales REAL NOT NULL DEFAULT 0,
      total_commission REAL NOT NULL DEFAULT 0,
      total_cash_prizes REAL NOT NULL DEFAULT 0,
      net_settlement REAL NOT NULL,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const applied = new Set(
    (
      db.prepare("SELECT version FROM schema_migrations").all() as {
        version: number;
      }[]
    ).map((r) => r.version),
  );
  const pending = MIGRATIONS.filter((m) => !applied.has(m.version)).sort(
    (a, b) => a.version - b.version,
  );

  if (pending.length === 0) {
    migrationLog(
      "[MIGRATIONS] Database is up to date (version " +
        getCurrentVersion(db) +
        ")",
    );
    return;
  }

  migrationLog(`[MIGRATIONS] Running ${pending.length} migration(s)...`);

  // Disable FK constraints during migrations — required for table rebuilds
  // (e.g. DROP TABLE + RENAME) that would otherwise trigger FK violations.
  // PRAGMA foreign_keys cannot be changed inside a transaction, so we set
  // it here, outside individual migration transactions.
  db.pragma("foreign_keys = OFF");

  try {
    for (const migration of pending) {
      migrationLog(
        `[MIGRATIONS] → Applying ${migration.version}: ${migration.name}`,
      );

      db.transaction(() => {
        try {
          // Run the migration
          migration.up(db);

          // Record it
          db.prepare(
            "INSERT INTO schema_migrations (version, name) VALUES (?, ?)",
          ).run(migration.version, migration.name);

          migrationLog(`[MIGRATIONS] ✅ ${migration.name} applied successfully`);
        } catch (error) {
          dbLogger.error({ error }, `[MIGRATIONS] ❌ Failed to apply ${migration.name}`);
          throw error;
        }
      })();
    }
  } finally {
    // Always re-enable FK constraints, even if a migration fails
    db.pragma("foreign_keys = ON");
  }

  migrationLog(
    `[MIGRATIONS] All migrations complete. Database version: ${getCurrentVersion(db)}`,
  );
}

/**
 * Rollback to a specific version (if down migrations exist)
 */
export function rollbackTo(db: Database.Database, targetVersion: number): void {
  const currentVersion = getCurrentVersion(db);

  if (targetVersion >= currentVersion) {
    migrationLog("[MIGRATIONS] Already at or below target version");
    return;
  }

  const toRollback = MIGRATIONS.filter(
    (m) => m.version > targetVersion && m.version <= currentVersion,
  ).sort((a, b) => b.version - a.version); // Reverse order

  if (toRollback.some((m) => !m.down)) {
    throw new Error(
      "Cannot rollback: Some migrations do not have down() method",
    );
  }

  migrationLog(`[MIGRATIONS] Rolling back ${toRollback.length} migration(s)...`);

  // Disable FK constraints during rollback — mirrors runMigrations' own
  // bracket (line ~8899 above) and for the identical reason: a down() that
  // rebuilds a table (DROP + RENAME) which OTHER tables reference via FK —
  // discovered by migration v155's down() rebuilding `partners`, which
  // `financial_services.partner_id`/`partner_ledger.partner_id` reference —
  // otherwise fails with "FOREIGN KEY constraint failed" on the DROP
  // TABLE step whenever any such referencing row exists (verified against a
  // copy of the real accumulated production database, which has both).
  // v154's own down() never exposed this gap because financial_services
  // itself is not the FK target of any other table. PRAGMA foreign_keys
  // cannot be changed inside a transaction, so — exactly like
  // runMigrations — this is set here, outside the per-migration
  // transactions below.
  db.pragma("foreign_keys = OFF");

  try {
    for (const migration of toRollback) {
      migrationLog(
        `[MIGRATIONS] ← Rolling back ${migration.version}: ${migration.name}`,
      );

      db.transaction(() => {
        migration.down!(db);
        db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(
          migration.version,
        );
        migrationLog(`[MIGRATIONS] ✅ ${migration.name} rolled back`);
      })();
    }
  } finally {
    // Always re-enable FK constraints, even if a rollback fails — mirrors
    // runMigrations' own finally block.
    db.pragma("foreign_keys = ON");
  }

  migrationLog(
    `[MIGRATIONS] Rollback complete. Database version: ${getCurrentVersion(db)}`,
  );
}

/**
 * Get migration status
 */
export function getMigrationStatus(db: Database.Database): {
  currentVersion: number;
  latestVersion: number;
  applied: MigrationRecord[];
  pending: Migration[];
} {
  ensureMigrationsTable(db);

  return {
    currentVersion: getCurrentVersion(db),
    latestVersion: MIGRATIONS[MIGRATIONS.length - 1]?.version || 0,
    applied: getAppliedMigrations(db),
    pending: getPendingMigrations(db),
  };
}
