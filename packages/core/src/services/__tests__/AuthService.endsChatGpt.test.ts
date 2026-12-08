/**
 * LIRA-415 T045 (guard, written first) — an admin who loses admin rights
 * loses their ChatGPT connections at once (`admin_removed`), not on
 * ChatGPT's next call. Real AuthService and real ChatGptConnectionService
 * defaults, in the per-tenant two-file layout (users in the shop file,
 * connections in the platform file), exactly as on Fly.
 *
 * Paths: demote admin → staff; deactivate an admin. Controls: promoting
 * staff, re-saving the same role, and another admin's connection stay put.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setDatabaseResolver, closeDatabase } from "../../db/connection.js";
import {
  getCurrentTenantId,
  resetTenantContext,
  runWithTenant,
} from "../../db/tenantContext.js";
import { resetChatGptConnectionRepository } from "../../repositories/ChatGptConnectionRepository.js";
import { resetUserRepository } from "../../repositories/UserRepository.js";
import { resetSessionRepository } from "../../repositories/SessionRepository.js";
import { AuthService } from "../AuthService.js";
import { resetChatGptConnectionService } from "../ChatGptConnectionService.js";
import { hashToken } from "../chatgptTokenFormat.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);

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
  resetChatGptConnectionService();
  resetUserRepository();
  resetSessionRepository();
  platformDb = freshDb();
  shopDb = freshDb();
  for (const db of [platformDb, shopDb]) {
    db.exec(`INSERT INTO tenants (id, name, slug, status) VALUES (5, 'Shop Five', 'shop-five', 'active')`);
  }
  shopDb.exec(`
    INSERT INTO users (id, tenant_id, username, password_hash, role, is_active) VALUES
      (11, 5, 'owner', 'x', 'admin', 1),
      (13, 5, 'partner', 'x', 'admin', 1),
      (12, 5, 'cashier', 'x', 'staff', 1);
  `);
  platformDb.exec(`
    INSERT INTO chatgpt_connections
      (id, target_tenant_id, user_id, user_display_name, client_id, status, consent_locale, consented_at)
    VALUES
      (3, 5, 11, 'owner', 'ltcc_x', 'active', 'en', '2026-12-08T09:00:00.000Z'),
      (4, 5, 13, 'partner', 'ltcc_x', 'active', 'en', '2026-12-08T09:00:00.000Z');
  `);
  const tok = platformDb.prepare(
    `INSERT INTO chatgpt_access_tokens (connection_id, token_hash, expires_at) VALUES (?, ?, '2099-01-01T00:00:00.000Z')`,
  );
  tok.run(3, hashToken("ltc_" + "3".repeat(64)));
  tok.run(4, hashToken("ltc_" + "4".repeat(64)));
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

const conn = (id: number) =>
  platformDb
    .prepare(`SELECT status, ended_reason FROM chatgpt_connections WHERE id = ?`)
    .get(id) as { status: string; ended_reason: string | null };
const tokens = (id: number) =>
  (platformDb.prepare(`SELECT COUNT(*) AS n FROM chatgpt_access_tokens WHERE connection_id = ?`).get(id) as {
    n: number;
  }).n;

const inShop = <T>(fn: () => T): T => runWithTenant(5, fn);

describe("AuthService ends ChatGPT connections when an admin loses admin rights", () => {
  it("demoting an admin to staff ends THEIR connections (admin_removed) and deletes the tokens", () => {
    expect(inShop(() => new AuthService().setUserRole(11, "staff", "admin"))).toBe(true);
    expect(conn(3)).toEqual({ status: "ended", ended_reason: "admin_removed" });
    expect(tokens(3)).toBe(0);
    // another admin's connection is untouched
    expect(conn(4)).toEqual({ status: "active", ended_reason: null });
    expect(tokens(4)).toBe(1);
  });

  it("deactivating an admin ends their connections", () => {
    expect(inShop(() => new AuthService().deactivateUser(11, 13, "admin"))).toBe(true);
    expect(conn(3)).toEqual({ status: "ended", ended_reason: "admin_removed" });
    expect(tokens(3)).toBe(0);
    expect(conn(4).status).toBe("active");
  });

  it("re-saving the same admin role, or promoting staff, ends nothing", () => {
    inShop(() => new AuthService().setUserRole(11, "admin", "admin"));
    inShop(() => new AuthService().setUserRole(12, "admin", "admin"));
    expect(conn(3).status).toBe("active");
    expect(conn(4).status).toBe("active");
  });

  it("a refused change (last admin) ends nothing", () => {
    inShop(() => new AuthService().setUserRole(13, "staff", "admin"));
    expect(() => inShop(() => new AuthService().setUserRole(11, "staff", "admin"))).toThrow(/last administrator/);
    expect(conn(3).status).toBe("active");
  });
});
