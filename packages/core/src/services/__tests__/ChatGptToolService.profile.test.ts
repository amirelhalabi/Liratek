/**
 * LIRA-415 T030 — `ChatGptToolService.profile()` on real SQLite in the
 * per-tenant two-file layout. Not proven failing-first: written with the
 * service.
 *
 * - the shop name comes from the PLATFORM row, not the shop file's stale
 *   mirror;
 * - the username comes from the shop's own file (called inside the shop's
 *   tenant scope, as the /mcp wrapper does);
 * - the id is opaque: stable per connection, different between connections,
 *   and not the connection id;
 * - no email, even when the user has one.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setDatabaseResolver, closeDatabase } from "../../db/connection.js";
import { getCurrentTenantId, resetTenantContext, runWithTenant } from "../../db/tenantContext.js";
import { resetUserRepository } from "../../repositories/UserRepository.js";
import { resetTenantRepository } from "../../repositories/TenantRepository.js";
import { ChatGptToolService } from "../ChatGptToolService.js";
import { chatgptProfileId } from "../chatgptTokenFormat.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);
const SECRET = "test-secret-at-least-32-characters-long!";

let platformDb: Database.Database;
let shopDb: Database.Database;

beforeEach(() => {
  resetUserRepository();
  resetTenantRepository();
  platformDb = new Database(":memory:");
  platformDb.exec(CREATE_DB_SQL);
  shopDb = new Database(":memory:");
  shopDb.exec(CREATE_DB_SQL);
  platformDb.exec(`INSERT INTO tenants (id, name, slug, status) VALUES (5, 'Cedar Mobile', 'cedar-mobile', 'active')`);
  shopDb.exec(`INSERT INTO tenants (id, name, slug, status) VALUES (5, 'Old Name', 'cedar-mobile', 'active')`);
  shopDb.exec(
    `INSERT INTO users (id, tenant_id, username, password_hash, role, is_active, email) VALUES (11, 5, 'owner', 'x', 'admin', 1, 'owner@example.com')`,
  );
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

const service = () => new ChatGptToolService({ profileId: (id) => chatgptProfileId(id, SECRET) });

describe("ChatGptToolService.profile", () => {
  it("platform shop name, shop-file username, opaque id, no email", () => {
    const out = runWithTenant(5, () => service().profile({ connectionId: 3, tenantId: 5, userId: 11 }));
    expect(out.name).toBe("Cedar Mobile");
    expect(out.nickname).toBe("owner");
    expect(out.id).toMatch(/^ltp_[0-9a-f]{32}$/);
    expect(Object.keys(out).sort()).toEqual(["id", "name", "nickname"]);
    expect(JSON.stringify(out)).not.toContain("@");
  });

  it("the id is stable per connection, differs between connections, and depends on the secret", () => {
    expect(chatgptProfileId(3, SECRET)).toBe(chatgptProfileId(3, SECRET));
    expect(chatgptProfileId(3, SECRET)).not.toBe(chatgptProfileId(4, SECRET));
    expect(chatgptProfileId(3, SECRET)).not.toBe(chatgptProfileId(3, SECRET + "x"));
  });

  it("throws (→ failed_internal in the wrapper) when the user no longer exists", () => {
    expect(() =>
      runWithTenant(5, () => service().profile({ connectionId: 3, tenantId: 5, userId: 999 })),
    ).toThrow();
  });
});
