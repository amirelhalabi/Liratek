/**
 * LIRA-410 — the SQL of moving a desktop-only shop file into a web shop
 * (`DesktopImportService` orchestrates; rule 13).
 *
 * Every method works on a FILE PATH the service owns (a fresh copy), never
 * on the live database or the app's connection. Opens files and
 * reaches `runMigrations`: exported from `index.ts`
 * only, never `browser.ts` (rule 29).
 */
import Database from "better-sqlite3";
import { quoteIdent, isSimpleIdentifier, narrowToTenant } from "../db/tenantSplit.js";
import { runMigrations } from "../db/migrations/index.js";

/** A column that names the shop a row belongs to (`tenant_id`, `target_tenant_id`, `used_by_tenant_id`). */
const SHOP_COLUMN_RE = /(^|_)tenant_id$/;

export interface ShopColumn {
  table: string;
  column: string;
}

export interface TableCount {
  table: string;
  rows: number;
}

export interface DesktopImportRepositoryOptions {
  /** Injectable for backend jest, which maps `better-sqlite3` to a mock. */
  DatabaseCtor?: typeof Database;
}

export class DesktopImportRepository {
  private readonly DatabaseCtor: typeof Database;

  constructor(opts: DesktopImportRepositoryOptions = {}) {
    this.DatabaseCtor = opts.DatabaseCtor ?? Database;
  }

  private withFile<T>(filePath: string, fn: (db: Database.Database) => T, readonly = false): T {
    const db = new this.DatabaseCtor(filePath, { readonly, fileMustExist: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  /** A complete, consistent copy of `source` (its `-wal` included) at `dest`. Never writes to `source`. */
  snapshot(source: string, dest: string): void {
    this.withFile(source, (db) => db.prepare(`VACUUM INTO ?`).run(dest), true);
  }

  /** Bring the copy to the server's schema version (the same runner every shop uses). */
  migrate(filePath: string): void {
    this.withFile(filePath, (db) => runMigrations(db));
  }

  /** Rows per table (every table, for the before/after report). */
  tableCounts(filePath: string): TableCount[] {
    return this.withFile(
      filePath,
      (db) =>
        this.tables(db).map((table) => ({
          table,
          rows: (db.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(table)}` /* tenant-exempt: whole import file */).get() as { c: number }).c,
        })),
      true,
    );
  }

  /** Every (table, column) that holds a shop id, discovered from the schema (never a hand list, rule 14). */
  shopColumns(filePath: string): ShopColumn[] {
    return this.withFile(filePath, (db) => this.shopColumnsOf(db), true);
  }

  /**
   * Move every row of shop `from` to shop `to`, including the `tenants` row,
   * in one transaction with foreign keys off (the file is a private copy).
   */
  rekeyShop(filePath: string, from: number, to: number): void {
    return this.withFile(filePath, (db) => {
      db.pragma("foreign_keys = OFF");
      db.transaction(() => {
        for (const { table, column } of this.shopColumnsOf(db)) {
          db.prepare(
            `UPDATE ${quoteIdent(table)} SET ${quoteIdent(column)} = ? WHERE ${quoteIdent(column)} = ?` /* tenant-exempt: re-keys the whole import file */,
          ).run(to, from);
        }
        db.prepare(`UPDATE tenants SET id = ? WHERE id = ?` /* tenant-exempt: the shop's own file */).run(to, from);
      })();
    });
  }

  foreignKeyViolations(filePath: string): unknown[] {
    return this.withFile(filePath, (db) => db.pragma("foreign_key_check") as unknown[], true);
  }

  /**
   * Shape the file exactly like every per-shop web file, with the ONE
   * implementation the Phase D split and the offline snapshot share
   * (`narrowToTenant`, rule 14): other shops' and shop-less rows, platform-only
   * tables and `tenant_subscriptions` (platform file only) are removed.
   * Throws when the file has a table that would be carried unfiltered.
   */
  narrowToShop(filePath: string, tenantId: number): void {
    this.withFile(filePath, (db) => {
      narrowToTenant(db, tenantId, { sourceDb: db, label: filePath });
    });
  }

  /** Give one user a confirmed email. Returns false when no such user exists. */
  setUserEmail(filePath: string, username: string, email: string, now: string): boolean {
    return this.withFile(filePath, (db) => {
      const res = db
        .prepare(`UPDATE users SET email = ?, email_verified_at = ? WHERE username = ?` /* tenant-exempt: one shop's own file */)
        .run(email, now, username);
      return res.changes > 0;
    });
  }

  hasUser(filePath: string, username: string): boolean {
    return this.withFile(
      filePath,
      (db) => !!db.prepare(`SELECT 1 FROM users WHERE username = ?` /* tenant-exempt: one shop's own file */).get(username),
      true,
    );
  }

  integrity(filePath: string): string {
    return this.withFile(filePath, (db) => String(db.pragma("integrity_check", { simple: true })), true);
  }

  private tables(db: Database.Database): string[] {
    return (
      db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]
    )
      .map((r) => r.name)
      .filter(isSimpleIdentifier);
  }

  private shopColumnsOf(db: Database.Database): ShopColumn[] {
    const out: ShopColumn[] = [];
    for (const table of this.tables(db)) {
      if (table === "tenants") continue;
      for (const c of db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[]) {
        if (SHOP_COLUMN_RE.test(c.name) && isSimpleIdentifier(c.name)) out.push({ table, column: c.name });
      }
    }
    return out;
  }
}
