/**
 * LIRA-410 — moving a desktop-only shop into a web shop.
 *
 * The desktop file is shop 1 and may carry the legacy v52 index
 * `idx_loto_settlements_date`. The import must turn it into a file the web's
 * own "Restore from a backup file" (LIRA-377 `prepareFile`) ACCEPTS for the
 * target shop — so the end-to-end case below runs the real restore checks,
 * not a hand copy of them. Written FIRST against a stub (rule 17).
 *
 * Not covered here: upgrading a genuinely old file (v161 → latest). That was
 * run on a real client copy (72 migrations, totals unchanged — see
 * `docs/plans/todo_plans/DESKTOP_TO_WEB_IMPORT_PLAN.md`); building an old
 * schema in jest would need every `down()`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { closeDatabase, initDatabase } from "../../db/connection.js";
import { MIGRATIONS, runMigrations } from "../../db/migrations/index.js";
import { ShopRestoresRepository } from "../../repositories/ShopRestoresRepository.js";
import { ShopRestoreRepository } from "../../repositories/ShopRestoreRepository.js";
import { ShopRestoreFileRepository } from "../../repositories/ShopRestoreFileRepository.js";
import { DesktopImportRepository } from "../../repositories/DesktopImportRepository.js";
import type { ShopFilePort } from "../restorePorts.js";
import { ShopRestoreService, type RestoreActor } from "../ShopRestoreService.js";
import { DesktopImportService } from "../DesktopImportService.js";

const CREATE_DB_SQL = fs.readFileSync(path.join(__dirname, "../../../../../electron-app/create_db.sql"), "utf-8");
const SHOP = 3;
const SHOP_NAME = "Froufrou";
const OWNER_EMAIL = "owner@froufrou.test";
const NOW = new Date(Date.now() + 60_000).toISOString();

let tmp: string;
let template: string;
let platform: Database.Database;
let dirs: { tenantsDir: string; workDir: string; pointsDir: string };
let restore: ShopRestoreService;
let importer: DesktopImportService;
let n = 0;

const actor = (): RestoreActor => ({ tenantId: SHOP, userId: 1, username: "admin", role: "admin", now: NOW });

function scopedTables(db: Database.Database): string[] {
  const names = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]).map((r) => r.name);
  return names.filter((t) => (db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).some((c) => c.name === "tenant_id"));
}

/** A desktop shop file: shop 1, two users, a client with a sale and its payment, the legacy index. */
function desktopFile(edit?: (db: Database.Database) => void): string {
  n += 1;
  const p = path.join(tmp, `desktop-${n}.db`);
  fs.copyFileSync(template, p);
  const db = new Database(p);
  db.pragma("foreign_keys = OFF");
  // A real desktop file gains a subscription row from the migrations (seen on
  // the client's file, 2026-12-04); keep one so the import must handle it.
  db.exec(`DELETE FROM tenant_subscriptions`);
  db.exec(`INSERT INTO tenant_subscriptions (tenant_id, plan, status) VALUES (1, 'standard', 'active')`);
  db.prepare(`UPDATE tenants SET name = 'FROUFROU toys&gifts' WHERE id = 1`).run();
  db.prepare(`UPDATE users SET password_hash = 'hash-admin' WHERE username = 'admin'`).run();
  db.prepare(`INSERT INTO users (tenant_id, username, password_hash, role, is_active) VALUES (1, 'Hiba', 'hash-hiba', 'admin', 1)`).run();
  const client = db.prepare(`INSERT INTO clients (tenant_id, full_name, phone_number) VALUES (1, 'Rana', '70111222')`).run().lastInsertRowid;
  db.prepare(
    `INSERT INTO sales (tenant_id, client_id, total_amount_usd, final_amount_usd, paid_usd, created_at) VALUES (1, ?, 25.5, 25.5, 25.5, '2026-12-03 10:09:45')`,
  ).run(client);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_loto_settlements_date ON loto_settlements(settlement_date)`);
  edit?.(db);
  db.close();
  return p;
}

const out = (src: string): string => src.replace(/\.db$/, `.web-${SHOP}.db`);

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "liratek-desktop-import-"));
  template = path.join(tmp, "template.db");
  const t = new Database(template);
  t.exec(CREATE_DB_SQL);
  initDatabase(t);
  runMigrations(t);
  closeDatabase();
  t.close();

  platform = new Database(":memory:");
  platform.exec(CREATE_DB_SQL);
  initDatabase(platform);
  runMigrations(platform);
  platform
    .prepare(`INSERT INTO tenants (id, name, slug, status, contact_email, created_at, updated_at) VALUES (?, ?, 'froufrou', 'active', ?, '2026-01-01 00:00:00', '2026-01-01 00:00:00')`)
    .run(SHOP, SHOP_NAME, OWNER_EMAIL);

  // The new, empty web shop the desktop data is restored into.
  dirs = { tenantsDir: path.join(tmp, "tenants"), workDir: path.join(tmp, "restore-work"), pointsDir: path.join(tmp, "restore-points") };
  fs.mkdirSync(dirs.tenantsDir, { recursive: true });
  const live = path.join(dirs.tenantsDir, `${SHOP}.db`);
  fs.copyFileSync(template, live);
  const liveDb = new Database(live);
  liveDb.pragma("foreign_keys = OFF");
  liveDb.exec(`DELETE FROM tenant_subscriptions`);
  for (const tb of scopedTables(liveDb)) liveDb.prepare(`UPDATE "${tb}" SET tenant_id = ? WHERE tenant_id IS NOT NULL`).run(SHOP);
  liveDb.prepare(`UPDATE tenants SET id = ?, name = ?, slug = 'froufrou'`).run(SHOP, SHOP_NAME);
  liveDb.close();

  const shopFile: ShopFilePort = {
    async migrateCandidate(p) {
      const db = new Database(p);
      runMigrations(db);
      db.close();
    },
    async swap() {
      throw new Error("not used here");
    },
  };
  restore = new ShopRestoreService({
    restores: new ShopRestoresRepository(),
    candidates: new ShopRestoreRepository(),
    files: new ShopRestoreFileRepository(),
    ports: {
      shopFile,
      source: {
        async fetchAt() {
          throw new Error("not used here");
        },
      },
      dirs,
      createDbSql: () => CREATE_DB_SQL,
    },
    userEmail: () => null,
    audit: () => undefined,
    syncDirectory: () => undefined,
    enqueueEmail: () => undefined,
  });

  importer = new DesktopImportService({
    files: new ShopRestoreFileRepository(),
    imports: new DesktopImportRepository(),
    createDbSql: () => CREATE_DB_SQL,
  });
});

afterAll(() => {
  closeDatabase();
  platform.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  platform.exec(`DELETE FROM shop_restores`);
});

const run = (src: string, extra: Partial<Parameters<DesktopImportService["importFile"]>[0]> = {}) =>
  importer.importFile({ sourcePath: src, outputPath: out(src), targetTenantId: SHOP, adminEmail: OWNER_EMAIL, now: NOW, ...extra });

describe("importFile — a desktop file becomes a file the web restore accepts", () => {
  it("the web restore's prepareFile accepts the imported file for the target shop", async () => {
    const result = run(desktopFile());
    expect(result).toMatchObject({ ok: true });

    // The restore consumes (renames) its upload: hand it a copy.
    fs.mkdirSync(dirs.workDir, { recursive: true });
    const upload = path.join(dirs.workDir, "import.upload");
    fs.copyFileSync(out(path.join(tmp, `desktop-${n}.db`)), upload);
    const prepared = await restore.prepareFile(actor(), { uploadPath: upload, clientTzOffsetMin: 120 });
    expect(prepared).toMatchObject({ ok: true });
    if (!prepared.ok) return;
    // "Restoring to" shows the shop's last recorded activity (the $25.50 sale),
    // never the import's own time (rehearsal finding, 2026-12-04).
    expect(prepared.data.preview.shownAt).toBe("2026-12-03T10:09:45Z");
  });

  it("every row moves to the target shop and nothing is lost", () => {
    const src = desktopFile();
    const result = run(src);
    if (!result.ok) throw new Error(result.message);

    const db = new Database(out(src), { readonly: true });
    for (const t of scopedTables(db)) {
      expect({ t, left: (db.prepare(`SELECT COUNT(*) AS c FROM "${t}" WHERE tenant_id != ?`).get(SHOP) as { c: number }).c }).toEqual({ t, left: 0 });
    }
    expect(db.prepare(`SELECT id FROM tenants`).all()).toEqual([{ id: SHOP }]);
    expect(db.prepare(`SELECT username, password_hash FROM users ORDER BY id`).all()).toEqual([
      { username: "admin", password_hash: "hash-admin" },
      { username: "Hiba", password_hash: "hash-hiba" },
    ]);
    expect(db.prepare(`SELECT total_amount_usd, created_at FROM sales`).all()).toEqual([{ total_amount_usd: 25.5, created_at: "2026-12-03 10:09:45" }]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    // Shaped like every per-shop web file: the subscription lives in the platform file only.
    expect(db.prepare(`SELECT COUNT(*) AS c FROM tenant_subscriptions`).get()).toEqual({ c: 0 });
    db.close();

    const sales = result.data.tables.find((r) => r.table === "sales");
    expect(sales).toEqual({ table: "sales", before: 1, after: 1 });
    expect(result.data).toMatchObject({ fromTenantId: 1, toTenantId: SHOP });
  });

  it("the desktop admin gets the owner's email, confirmed; other users are untouched", () => {
    const src = desktopFile();
    const result = run(src);
    expect(result).toMatchObject({ ok: true, data: { admin: { username: "admin", email: OWNER_EMAIL } } });
    const db = new Database(out(src), { readonly: true });
    const rows = db.prepare(`SELECT username, email, email_verified_at FROM users ORDER BY id`).all() as { username: string; email: string | null; email_verified_at: string | null }[];
    db.close();
    expect(rows[0]).toMatchObject({ username: "admin", email: OWNER_EMAIL });
    expect(rows[0]!.email_verified_at).not.toBeNull();
    expect(rows[1]).toEqual({ username: "Hiba", email: null, email_verified_at: null });
  });

  it("with no email, every user is left exactly as on the desktop (owner decision 2026-12-04)", () => {
    // The web shop sign-in takes the username; an email is optional. With
    // none given, nothing about any user changes and no admin is required.
    const src = desktopFile((db) => {
      db.prepare(`UPDATE users SET email = 'kept@desk.top' WHERE username = 'Hiba'`).run();
    });
    const result = run(src, { adminEmail: undefined, adminUsername: "nobody" });
    expect(result).toMatchObject({ ok: true, data: { admin: null } });
    const db = new Database(out(src), { readonly: true });
    const rows = db.prepare(`SELECT username, password_hash, email, email_verified_at FROM users ORDER BY id`).all();
    db.close();
    expect(rows).toEqual([
      { username: "admin", password_hash: "hash-admin", email: null, email_verified_at: null },
      { username: "Hiba", password_hash: "hash-hiba", email: "kept@desk.top", email_verified_at: null },
    ]);
  });

  it("never changes the source file", () => {
    const src = desktopFile();
    const before = fs.readFileSync(src);
    run(src);
    expect(fs.readFileSync(src).equals(before)).toBe(true);
  });
});

describe("importFile — refusals leave no output file", () => {
  function refused(src: string, extra: Partial<Parameters<DesktopImportService["importFile"]>[0]> = {}) {
    const result = run(src, extra);
    expect(result.ok).toBe(false);
    expect(fs.existsSync(extra.outputPath ?? out(src))).toBe(false);
    return result;
  }

  it("a text file is NOT_A_SHOP_FILE", () => {
    const p = path.join(tmp, "notes.db");
    fs.writeFileSync(p, "not a database ".repeat(200));
    expect(refused(p)).toMatchObject({ code: "NOT_A_SHOP_FILE" });
  });

  it("a file holding two shops is MIXED_SHOPS", () => {
    const src = desktopFile((db) => db.exec(`INSERT INTO tenants (id, name, slug, status) VALUES (7, 'Other', 'other', 'active')`));
    expect(refused(src)).toMatchObject({ code: "MIXED_SHOPS" });
  });

  it("a file from a newer version is NEWER_VERSION", () => {
    const latest = Math.max(...MIGRATIONS.map((m) => m.version));
    const src = desktopFile((db) => db.prepare(`INSERT INTO schema_migrations (version, name) VALUES (?, 'future')`).run(latest + 1));
    expect(refused(src)).toMatchObject({ code: "NEWER_VERSION" });
  });

  it("no user with the admin username is ADMIN_NOT_FOUND", () => {
    expect(refused(desktopFile(), { adminUsername: "nobody" })).toMatchObject({ code: "ADMIN_NOT_FOUND" });
  });

  it("an existing output file is never overwritten (OUTPUT_EXISTS)", () => {
    const src = desktopFile();
    fs.writeFileSync(out(src), "keep me");
    const result = run(src);
    expect(result).toMatchObject({ ok: false, code: "OUTPUT_EXISTS" });
    expect(fs.readFileSync(out(src), "utf-8")).toBe("keep me");
  });
});
