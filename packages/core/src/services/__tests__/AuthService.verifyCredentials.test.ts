/**
 * LIRA-415 T025 (guard, written first) — `AuthService.verifyCredentials`:
 * the credential check the ChatGPT sign-in page uses. It must run the SAME
 * path as `login` (realm-scoped lookup, `verifyPassword`, the platform
 * tenant-status gate) and must NEVER create a `sessions` row.
 *
 * "The existing lockout and rate counters" live in the backend
 * (`authLimiter`, per IP, failures only); they are proven on the sign-in
 * route in `backend/src/api/__tests__/oauth.signin.refusals.test.ts`. What
 * core can prove is that both methods give the same answer for the same
 * credentials, so the limiter counts the same failures for both.
 *
 * Harness: two real in-memory files built from create_db.sql, routed like
 * per-tenant mode (shop 5's users in its own file, the tenant status in the
 * platform file).
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { setDatabaseResolver, closeDatabase } from "../../db/connection.js";
import {
  runWithTenant,
  getCurrentTenantId,
  resetTenantContext,
} from "../../db/tenantContext.js";
import { AuthService, resetAuthService } from "../AuthService.js";
import { resetUserRepository } from "../../repositories/UserRepository.js";
import { resetSessionRepository } from "../../repositories/SessionRepository.js";
import { hashPassword } from "../../utils/crypto.js";

const CREATE_DB_SQL = fs.readFileSync(
  path.join(__dirname, "../../../../../electron-app/create_db.sql"),
  "utf8",
);

const SHOP = 5;
const PASSWORD = "Str0ng-Password!5";

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  db.exec(CREATE_DB_SQL);
  return db;
}

let platformDb: Database.Database;
let shopDb: Database.Database;

beforeEach(() => {
  resetAuthService();
  resetUserRepository();
  resetSessionRepository();
  platformDb = freshDb();
  platformDb
    .prepare(`INSERT INTO tenants (id, name, slug, status) VALUES (?, 'Shop Five', 'shop-five', 'active')`)
    .run(SHOP);
  shopDb = freshDb();
  shopDb
    .prepare(`INSERT INTO tenants (id, name, slug, status) VALUES (?, 'Shop Five', 'shop-five', 'active')`)
    .run(SHOP);
  const insert = shopDb.prepare(
    `INSERT INTO users (tenant_id, username, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?)`,
  );
  insert.run(SHOP, "owner", hashPassword(PASSWORD), "admin", 1);
  insert.run(SHOP, "cashier", hashPassword(PASSWORD), "staff", 1);
  insert.run(SHOP, "gone", hashPassword(PASSWORD), "admin", 0);
  setDatabaseResolver(() => {
    try {
      return getCurrentTenantId() === SHOP ? shopDb : platformDb;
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

const sessions = (): number =>
  (shopDb.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number }).n +
  (platformDb.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number }).n;

const inShop = <T>(fn: () => T): T => runWithTenant(SHOP, fn);

describe("AuthService.verifyCredentials (T025)", () => {
  it("valid credentials return the user (no password hash) and insert NO sessions row", () => {
    const svc = new AuthService();
    const before = sessions();
    const result = inShop(() => svc.verifyCredentials(SHOP, "owner", PASSWORD));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.user.username).toBe("owner");
    expect(result.user.role).toBe("admin");
    expect(result.user.tenant_id).toBe(SHOP);
    expect(result.user).not.toHaveProperty("password_hash");
    expect(sessions()).toBe(before);
  });

  it("a wrong password is refused with login's own message, no session", () => {
    const svc = new AuthService();
    const result = inShop(() => svc.verifyCredentials(SHOP, "owner", "wrong-password"));
    expect(result).toEqual({ ok: false, error: "Invalid username or password" });
    expect(sessions()).toBe(0);
  });

  it("an inactive user is refused exactly like an unknown one", () => {
    const svc = new AuthService();
    const inactive = inShop(() => svc.verifyCredentials(SHOP, "gone", PASSWORD));
    const unknown = inShop(() => svc.verifyCredentials(SHOP, "nobody", PASSWORD));
    expect(inactive).toEqual({ ok: false, error: "Invalid username or password" });
    expect(unknown).toEqual(inactive);
  });

  it("a staff user's credentials verify (the admin check is the caller's decision)", () => {
    const svc = new AuthService();
    const result = inShop(() => svc.verifyCredentials(SHOP, "cashier", PASSWORD));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user.role).toBe("staff");
  });

  it("a suspended shop (platform row) is refused, like login", () => {
    platformDb.prepare(`UPDATE tenants SET status = 'suspended' WHERE id = ?`).run(SHOP);
    const svc = new AuthService();
    const result = inShop(() => svc.verifyCredentials(SHOP, "owner", PASSWORD));
    expect(result.ok).toBe(false);
    expect(sessions()).toBe(0);
  });

  it("gives the same verdict as login for the same credentials (one shared path)", async () => {
    const svc = new AuthService();
    for (const [user, pw] of [
      ["owner", PASSWORD],
      ["owner", "nope"],
      ["gone", PASSWORD],
      ["nobody", PASSWORD],
    ] as const) {
      const verified = inShop(() => svc.verifyCredentials(SHOP, user, pw));
      const login = await inShop(() => svc.login(user, pw, { realm: SHOP }));
      expect(verified.ok).toBe(login.success);
      if (!verified.ok) expect(verified.error).toBe(login.error);
    }
  });
});
