/**
 * LIRA-415 T014 — `verifyAccessToken` with its REAL default lookups, in the
 * per-tenant layout (not proven failing-first: written with the service).
 *
 * The T006 guard injects `userFacts` / `shopStatus`; this file proves the
 * defaults read the right FILE: the connecting admin from the shop's own
 * database, the shop status from the platform database, and the token and
 * connection from the platform database — exactly as on Fly.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setDatabaseResolver, closeDatabase } from "../../db/connection.js";
import { getCurrentTenantId, resetTenantContext } from "../../db/tenantContext.js";
import { resetChatGptConnectionRepository } from "../../repositories/ChatGptConnectionRepository.js";
import { resetUserRepository } from "../../repositories/UserRepository.js";
import { ChatGptConnectionService } from "../ChatGptConnectionService.js";
import { hashToken } from "../chatgptTokenFormat.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);
const NOW = new Date("2026-12-08T10:00:00.000Z");
const TOKEN = "ltc_" + "9".repeat(64);

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(CREATE_DB_SQL);
  return db;
}

let platformDb: Database.Database;
let shopDb: Database.Database;

beforeEach(() => {
  resetChatGptConnectionRepository();
  resetUserRepository();
  platformDb = freshDb();
  shopDb = freshDb();
  for (const db of [platformDb, shopDb]) {
    db.exec(`INSERT INTO tenants (id, name, slug, status) VALUES (5, 'Shop Five', 'shop-five', 'active')`);
  }
  // The admin exists ONLY in the shop's own file.
  shopDb.exec(`INSERT INTO users (id, tenant_id, username, password_hash, role, is_active) VALUES (11, 5, 'owner', 'x', 'admin', 1)`);
  platformDb.exec(`
    INSERT INTO chatgpt_connections
      (id, target_tenant_id, user_id, user_display_name, client_id, status, consent_locale, consented_at)
    VALUES (3, 5, 11, 'owner', 'ltcc_x', 'active', 'en', '2026-12-08T09:00:00.000Z');
  `);
  platformDb
    .prepare(`INSERT INTO chatgpt_access_tokens (connection_id, token_hash, expires_at) VALUES (3, ?, '2026-12-08T11:00:00.000Z')`)
    .run(hashToken(TOKEN));
  setDatabaseResolver(() => {
    try {
      return getCurrentTenantId() === 5 ? shopDb : platformDb;
    } catch {
      return platformDb;
    }
  });
});

afterEach(() => {
  setDatabaseResolver(null);
  closeDatabase();
  resetTenantContext();
  platformDb.close();
  shopDb.close();
});

const svc = () => new ChatGptConnectionService({ now: () => NOW });
const status = () =>
  (platformDb.prepare(`SELECT status, ended_reason FROM chatgpt_connections WHERE id = 3`).get() as {
    status: string;
    ended_reason: string | null;
  });

describe("verifyAccessToken with the default lookups (per-tenant files)", () => {
  it("valid: admin read from the shop file, shop status from the platform file; last_used touched", () => {
    expect(svc().verifyAccessToken(TOKEN)).toEqual({ ok: true, connectionId: 3, tenantId: 5, userId: 11, locale: "en" });
    expect(
      (platformDb.prepare(`SELECT last_used_at FROM chatgpt_connections WHERE id = 3`).get() as { last_used_at: string })
        .last_used_at,
    ).toBe(NOW.toISOString());
  });

  it("the user turned into staff IN THE SHOP FILE → not_admin, connection ended, token deleted", () => {
    shopDb.exec(`UPDATE users SET role = 'staff' WHERE id = 11`);
    expect(svc().verifyAccessToken(TOKEN)).toMatchObject({ ok: false, reason: "not_admin" });
    expect(status()).toEqual({ status: "ended", ended_reason: "admin_removed" });
    expect(platformDb.prepare(`SELECT COUNT(*) AS n FROM chatgpt_access_tokens`).get()).toEqual({ n: 0 });
  });

  it("the shop suspended IN THE PLATFORM FILE (shop mirror still active) → shop_inactive", () => {
    platformDb.exec(`UPDATE tenants SET status = 'suspended' WHERE id = 5`);
    expect(svc().verifyAccessToken(TOKEN)).toMatchObject({ ok: false, reason: "shop_inactive" });
    expect(status()).toEqual({ status: "ended", ended_reason: "shop_inactive" });
  });
});
