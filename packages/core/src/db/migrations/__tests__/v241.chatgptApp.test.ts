/**
 * LIRA-415 — migration v241: the five ChatGPT app tables. Not proven
 * failing-first: written with the migration.
 *
 * - it is the migration directly after v240, and the last one;
 * - create_db.sql carries all five tables and seeds schema_migrations 241
 *   (the step commit 309afae1 had to fix for v240);
 * - down drops all five; up adds them back;
 * - every table has id / created_at / updated_at.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { MIGRATIONS, rollbackTo, runMigrations } from "../index";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../../electron-app/create_db.sql"),
  "utf8",
);

const TABLES = [
  "oauth_clients",
  "oauth_auth_codes",
  "chatgpt_connections",
  "chatgpt_access_tokens",
  "chatgpt_calls",
];

const present = (db: Database.Database): string[] =>
  TABLES.filter(
    (t) =>
      !!db
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(t),
  );

describe("v241 chatgpt_app", () => {
  it("is the migration directly after v240, and the last one", () => {
    const i = MIGRATIONS.findIndex((m) => m.version === 241);
    expect(MIGRATIONS[i - 1]?.version).toBe(240);
    expect(MIGRATIONS[i]?.name).toBe("chatgpt_app");
    expect(i).toBe(MIGRATIONS.length - 1);
  });

  it("create_db.sql carries the five tables and the schema_migrations row", () => {
    const db = new Database(":memory:");
    db.exec(CREATE_DB_SQL);
    expect(present(db)).toEqual(TABLES);
    expect(
      db.prepare(`SELECT name FROM schema_migrations WHERE version = 241`).get(),
    ).toEqual({ name: "chatgpt_app" });
    for (const t of TABLES) {
      const cols = (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
      expect(cols).toEqual(expect.arrayContaining(["id", "created_at", "updated_at"]));
    }
    db.close();
  });

  it("down drops all five, up adds them back", () => {
    const db = new Database(":memory:");
    db.exec(CREATE_DB_SQL);
    rollbackTo(db, 240);
    expect(present(db)).toEqual([]);
    runMigrations(db);
    expect(present(db)).toEqual(TABLES);
    db.close();
  });
});
