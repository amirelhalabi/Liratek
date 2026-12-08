/**
 * Authentication Service
 *
 * Business logic layer for authentication operations.
 * Uses UserRepository for data access and crypto utils for password handling.
 *
 * This service encapsulates:
 * - Login/logout logic
 * - Password verification and hashing
 * - Session management coordination
 * - Activity logging
 */

import { UserRepository, getUserRepository } from "../repositories/index.js";
import { getCurrentTenantId } from "../db/tenantContext.js";
import {
  SessionRepository,
  getSessionRepository,
} from "../repositories/index.js";
import type {
  SafeUser,
  UserEntity,
  CreateUserData,
  CreateSessionData,
} from "../repositories/index.js";
// Imported directly from the concrete file, not the barrel: SafeSession is
// new (SESSION_RESILIENCE_AND_DEVICES_PLAN.md Part 2) and repositories/index.js
// is outside this change's file ownership. Type-only, so it costs nothing at
// runtime either way.
import type { SafeSession } from "../repositories/SessionRepository.js";
import {
  getSigninDirectoryService,
  type SigninDirectorySync,
} from "./SigninDirectoryService.js";
// LIRA-415 T045. A cycle (ChatGptConnectionService imports getAuthService),
// safe because both sides only call each other inside methods, never at load.
import { getChatGptConnectionService } from "./ChatGptConnectionService.js";
import { authLogger } from "../utils/logger.js";
import {
  validatePasswordComplexity,
  hashPassword,
  verifyPassword,
} from "../utils/crypto.js";
import {
  AuthenticationError,
  AuthorizationError,
  ValidationError,
  ConflictError,
  BusinessRuleError,
  PasswordNotSetError,
  WrongPasswordError,
} from "../utils/errors.js";

// =============================================================================
// Types
// =============================================================================

export interface LoginResult {
  success: boolean;
  user?: SafeUser;
  token?: string; // Session token
  error?: string;
}

export interface LoginOptions {
  /**
   * Which realm to authenticate against: a tenant id, or null for the
   * platform realm (super_admins). Supplied by the caller from the request
   * host once subdomain tenancy is enabled.
   *
   * Omit it when the host says nothing about the realm; login then infers
   * one -- see resolveWithoutRealm, because since v172 two tenants can
   * share a username.
   */
  realm?: number | null;
  rememberMe?: boolean;
  deviceType?: "electron" | "web" | "mobile";
  deviceInfo?: string;
  ipAddress?: string;
}

/** LIRA-415: `verifyCredentials` — who the user is, with no session. */
export type VerifyCredentialsResult =
  | { ok: true; user: SafeUser }
  | { ok: false; error: string };

export interface CreateUserResult {
  success: boolean;
  user?: SafeUser;
  error?: string;
}

export interface ChangePasswordResult {
  success: boolean;
  error?: string;
  /** LIRA-293 `changePassword`: how many OTHER sessions were signed out. */
  sessionsRevoked?: number;
}

/** LIRA-293: what "Change password" answers on both transports. */
export interface ChangeOwnPasswordResult {
  /** Other sessions signed out (this one is kept). */
  sessionsRevoked: number;
  /** A "password changed" notice was queued (web, confirmed email only). */
  noticeSent: boolean;
}

/** LIRA-293: options for a user changing their OWN password. */
export interface ChangePasswordOptions {
  /**
   * The session making this call. Given: every OTHER session of the user is
   * signed out and this one is kept. `null`: the caller could not resolve
   * its own session, so NOTHING is revoked (revoking with an unknown token
   * would end the caller's own session too). Omitted: nothing is revoked.
   */
  keepSessionToken?: string | null;
}

/** LIRA-415 T045: ends a user's ChatGPT connections when they lose admin rights. */
export interface ChatGptConnectionEnder {
  endForUser(tenantId: number, userId: number, reason: "admin_removed"): number;
}

// =============================================================================
// Auth Service Class
// =============================================================================

export class AuthService {
  private userRepo: UserRepository;
  private sessionRepo: SessionRepository;
  private directory: SigninDirectorySync;
  private chatgpt: () => ChatGptConnectionEnder;

  /** `directory` (LIRA-288): re-synced after deactivate / reactivate /
   * role change, so www stops (or starts again) listing the shop.
   * `chatgpt` (LIRA-415 T045): resolved lazily, only when an admin loses
   * admin rights. */
  constructor(
    userRepo?: UserRepository,
    sessionRepo?: SessionRepository,
    directory?: SigninDirectorySync,
    chatgpt?: ChatGptConnectionEnder,
  ) {
    this.userRepo = userRepo ?? getUserRepository();
    this.sessionRepo = sessionRepo ?? getSessionRepository();
    this.directory = directory ?? getSigninDirectoryService();
    this.chatgpt = chatgpt ? () => chatgpt : () => getChatGptConnectionService();
  }

  /**
   * LIRA-415 T045: after a committed change that took admin rights away,
   * end that user's ChatGPT connections in the CURRENT shop (tokens deleted
   * at once). Never throws: the per-call re-check in `verifyAccessToken` is
   * the backstop, and a role change must not fail because of this.
   */
  private endChatGptForUser(userId: number): void {
    try {
      this.chatgpt().endForUser(getCurrentTenantId(), userId, "admin_removed");
    } catch (error) {
      authLogger.error({ error, userId }, "ending ChatGPT connections failed");
    }
  }

  /** After a user-state commit: re-sync that user's directory rows in the
   * CURRENT shop. Never throws (the sync logs its own failure). */
  private syncDirectory(userId: number): void {
    let tenantId: number;
    try {
      tenantId = getCurrentTenantId();
    } catch {
      return;
    }
    this.directory.syncUser(tenantId, userId);
  }

  // ---------------------------------------------------------------------------
  // Authentication
  // ---------------------------------------------------------------------------

  /**
   * Authenticate a user with username and password
   * Creates a session in the database upon successful login
   */
  async login(
    username: string,
    password: string,
    options: LoginOptions = {},
  ): Promise<LoginResult> {
    try {
      // Realm-scoped lookup. Since v172 usernames are unique per TENANT, so
      // a bare by-username lookup can match more than one row.
      //
      // options.realm is supplied by the caller when the request host resolves
      // to a tenant (or to the platform realm). When it is undefined,
      // host-based tenancy is off and the realm has to be inferred.
      const checked = this.checkCredentials(username, password, options.realm);
      if (!checked.ok) {
        return { success: false, error: checked.error };
      }
      const user = checked.entity;

      // Create session in database (tenant_id denormalized from the user —
      // login runs before any tenant context exists)
      const sessionData: CreateSessionData = {
        user_id: user.id,
        device_type: options.deviceType || "unknown",
        device_info: options.deviceInfo,
        ip_address: options.ipAddress,
        remember_me: options.rememberMe || false,
        tenant_id: user.tenant_id ?? null,
      };

      const session = this.sessionRepo.createSession(sessionData);

      // Create safe user object (without password)
      const { password_hash, ...safeUser } = user;

      return {
        success: true,
        user: safeUser as SafeUser,
        token: session.token,
      };
    } catch (error) {
      return { success: false, error: "Authentication failed" };
    }
  }

  /**
   * LIRA-415 T026 — check a username and password in an explicit realm
   * WITHOUT signing in: the ChatGPT sign-in page (backend
   * `/oauth/authorize/sign-in`) needs to know who the user is, but must not
   * leave a `sessions` row behind. The SAME path as `login`
   * (`checkCredentials`: realm-scoped lookup, `verifyPassword`, the platform
   * tenant-status gate), so both answer identically for the same
   * credentials and the backend's `authLimiter` counts the same failures.
   * Inactive users are refused like unknown ones (the realm lookup only
   * sees active users). The caller decides on the role.
   *
   * Per-tenant mode: call it inside `runWithTenant(realm, …)`, like login.
   */
  verifyCredentials(
    realm: number | null,
    username: string,
    password: string,
  ): VerifyCredentialsResult {
    try {
      const checked = this.checkCredentials(username, password, realm);
      if (!checked.ok) return { ok: false, error: checked.error };
      const { password_hash: _hash, ...safeUser } = checked.entity;
      return { ok: true, user: safeUser as SafeUser };
    } catch {
      return { ok: false, error: "Authentication failed" };
    }
  }

  /**
   * The credential check shared by `login` and `verifyCredentials` (rule
   * 14): realm-scoped lookup (or the realmless inference), password, and the
   * tenant realm gate — users of a suspended/archived tenant cannot sign in.
   * Platform users (super_admin, tenant_id NULL) skip the status check.
   * Desktop is unaffected: its users all belong to tenant 1 ('Default'),
   * seeded 'active' by migration v123 / create_db.sql.
   */
  private checkCredentials(
    username: string,
    password: string,
    realm: number | null | undefined,
  ): { ok: true; entity: UserEntity } | { ok: false; error: string } {
    // Realm-scoped lookup. Since v172 usernames are unique per TENANT, so
    // a bare by-username lookup can match more than one row. `realm` is
    // supplied by the caller when the request host resolves to a tenant (or
    // to the platform realm); undefined means it has to be inferred.
    const user =
      realm !== undefined
        ? this.userRepo.findByUsernameInRealm(username, realm)
        : this.resolveWithoutRealm(username);
    if (!user) {
      return { ok: false, error: "Invalid username or password" };
    }
    if (!verifyPassword(password, user.password_hash)) {
      return { ok: false, error: "Invalid username or password" };
    }
    if (user.tenant_id != null) {
      const tenantStatus = this.userRepo.getTenantStatus(user.tenant_id);
      if (tenantStatus !== "active") {
        return { ok: false, error: "Account suspended — contact support" };
      }
    }
    return { ok: true, entity: user };
  }

  /**
   * Resolve a login when the request tells us nothing about the realm.
   *
   * Host-based tenancy is off (no `APP_BASE_DOMAIN`), so every tenant shares
   * one hostname and the username alone has to identify the account. Since
   * v172 that can be ambiguous: two shops may both own 'admin'.
   *
   * Order of preference, and why:
   *   1. Unambiguous name -> the single match. The common case, and the only
   *      one that existed before per-tenant usernames.
   *   2. The PLATFORM realm (`tenant_id IS NULL`) -> super admins. They
   *      operate the deployment; locking the operator out is the worst
   *      outcome available.
   *   3. The deployment's FIRST tenant -> the incumbent shop, whose staff
   *      were logging in before any other tenant existed.
   *
   * This deliberately REPLACED an earlier "refuse when ambiguous" rule, which
   * looked safer and was not: with a public `/api/auth/signup`, anyone holding
   * an invite link could register a shop whose admin is named 'admin' and
   * thereby lock the incumbent out of their own login — an availability attack
   * through a public endpoint. Preferring the incumbent leaks nothing, because
   * the password check still runs against whichever row comes back: a newcomer
   * who picks a taken username simply fails to authenticate. The cost is that
   * such a newcomer cannot log in on the shared hostname at all, which is
   * honest — their subdomain does not exist until `APP_BASE_DOMAIN` and
   * wildcard DNS are configured, and once they are, `options.realm` is always
   * supplied and none of this runs.
   */
  private resolveWithoutRealm(username: string): UserEntity | null {
    if (this.userRepo.countByUsername(username) <= 1) {
      return this.userRepo.findByUsername(username);
    }

    const platformUser = this.userRepo.findByUsernameInRealm(username, null);
    if (platformUser) {
      return platformUser;
    }

    const anchor = this.userRepo.getAnchorTenantId();
    return anchor === null
      ? null
      : this.userRepo.findByUsernameInRealm(username, anchor);
  }

  /**
   * Validate a session token
   * Returns the user if session is valid, null otherwise
   *
   * This whole path runs BEFORE tenant context exists (the backend middleware
   * derives the request's tenant context FROM this validation), so every
   * lookup here is deliberately global: session by token, activity refresh on
   * the already-validated row, user by id. Suspended/archived-tenant sessions
   * are rejected HERE, against `userRepo.getTenantStatus()` — the one method
   * that forces PLATFORM scope internally, never the ambient scope the
   * caller happens to be running in. That distinction is the entire point:
   * session validation itself runs inside the shop's own `runWithTenant`
   * scope (B-D1), and once `TENANT_DB_MODE=per-tenant` is set, a status read
   * against that ambient scope would land on the shop file's local `tenants`
   * MIRROR row, not the platform row a super admin's suspend action actually
   * changes (`PRODUCTION_DATABASE_AND_HOSTING_PLAN.md` § 12.2). Keeping the
   * gate here (service = policy, rule 13) rather than folding it back into
   * `SessionRepository.validateSession`'s SQL keeps that repository's query
   * scoped to the single file its session row lives in, with no join across
   * files it cannot make.
   *
   * DELIBERATELY NO try/catch here (SESSION_RESILIENCE_AND_DEVICES_PLAN.md
   * Part 1). `null` means exactly one thing to every caller: THIS SESSION IS
   * INVALID, and `authenticateJWT` turns that into a 401 that signs the user
   * out. Every genuinely-invalid case below already returns `null` as a
   * VALUE (no session row, expired, suspended tenant — all inside
   * sessionRepo.validateSession; deactivated/deleted user, below) — none of
   * them need a catch. A THROWN error (SQLITE_BUSY, disk I/O, any
   * DatabaseError from the repository calls below) is a different fact — "I
   * could not check" — and must propagate so the HTTP layer can answer 503
   * (retry, keep the session) instead of lying "your session expired" to
   * whoever is mid-sale on a transient blip. Swallowing it back into `null`
   * here would silently reintroduce that bug.
   *
   * Do NOT reintroduce a blanket catch that returns null on any throw — that
   * reads as "fail open" from the caller's perspective in the sense that it
   * hides a real infrastructure failure behind the SAME signal as a genuine
   * expiry, which is the whole defect this fixes. It is not a security hole
   * either way (both outcomes deny the request), but it destroys the
   * distinction the 401/503 split exists to preserve.
   */
  async validateSession(token: string): Promise<SafeUser | null> {
    const session = this.sessionRepo.validateSession(token);

    if (!session) {
      return null;
    }

    // Tenant realm gate: a suspended/archived tenant's existing sessions
    // stop working immediately, not just at next login — reject WITHOUT
    // deleting, so the session can revive on reactivation before it expires
    // (same semantics the old in-file JOIN preserved, now read from the
    // platform row instead of whatever file is in ambient scope). Platform
    // sessions (tenant_id NULL, super_admin) skip the check entirely.
    if (session.tenant_id !== null) {
      const tenantStatus = this.userRepo.getTenantStatus(session.tenant_id);
      if (tenantStatus !== "active") {
        return null;
      }
    }

    // Update activity timestamp (on the validated row — no tenant-scoped
    // re-fetch)
    this.sessionRepo.touchActivity(session);

    // Get user (global: super admins have tenant_id NULL and would be
    // invisible to the tenant-scoped findById)
    const user = this.userRepo.findByIdGlobal(session.user_id);

    if (!user || user.is_active !== 1) {
      // User no longer exists or is inactive
      this.sessionRepo.deleteByToken(token);
      return null;
    }

    const { password_hash, ...safeUser } = user;
    return safeUser as SafeUser;
  }

  /**
   * Logout a user by deleting their session
   */
  async logout(token: string): Promise<boolean> {
    try {
      return this.sessionRepo.deleteByToken(token);
    } catch (error) {
      return false;
    }
  }

  /**
   * Logout user from all devices
   */
  async logoutAll(userId: number): Promise<number> {
    try {
      return this.sessionRepo.deleteByUserId(userId);
    } catch (error) {
      return 0;
    }
  }

  // ---------------------------------------------------------------------------
  // Signed-in devices (SESSION_RESILIENCE_AND_DEVICES_PLAN.md Part 2)
  //
  // Own-sessions-only for v1 (scope decision in the plan): every method here
  // takes the CALLER's own `userId`, resolved server-side from the caller's
  // validated session/JWT — never accept a `userId` argument sourced from
  // request input for these three.
  //
  // No try/catch: these read/write real device state, so a repository throw
  // (SQLITE_BUSY, disk I/O) must reach the caller as a failure, not silently
  // report "0 sessions" / "revoked" when nothing happened — the same
  // reasoning that removed the swallow from validateSession above.
  // ---------------------------------------------------------------------------

  /**
   * List the caller's own active sessions in the client-safe shape (no
   * `token`, ever — see `SessionRepository.toSafeSession`). `currentToken`
   * is the token behind the request making this call, so `is_current` can be
   * computed server-side; the client has no token for any session but its
   * own and so could never compute it itself.
   *
   * An admin sees every user's sessions in their own shop; anyone else sees
   * only their own (owner decision 2026-10-19). `role` must come from the
   * server-side session or JWT, never from the client.
   */
  async listUserSessions(
    userId: number,
    currentToken: string,
    role?: string,
  ): Promise<SafeSession[]> {
    return this.sessionRepo
      .findActiveWithUsers(role === "admin" ? null : userId)
      .map((session) => this.sessionRepo.toSafeSession(session, currentToken));
  }

  /**
   * Revoke one of the caller's own sessions by id ("Revoke" on a device
   * row). Delegates the id+user_id+tenant_id scoping entirely to
   * `SessionRepository.deleteByIdForUser` — an id belonging to another user
   * or another tenant simply does not match the WHERE clause and this
   * returns `false`, the same outcome as an id that never existed.
   */
  async revokeUserSession(
    id: number,
    userId: number,
    role?: string,
  ): Promise<boolean> {
    // An admin may end any session in their shop; the tenant scope in
    // deleteByIdInTenant still keeps other shops out of reach.
    return role === "admin"
      ? this.sessionRepo.deleteByIdInTenant(id)
      : this.sessionRepo.deleteByIdForUser(id, userId);
  }

  /**
   * "Sign out everywhere else": revoke every one of the caller's active
   * sessions EXCEPT the one making this call. Built from `findActiveByUserId`
   * + per-row `deleteByIdForUser` rather than a bulk "delete all, re-create
   * mine" — the caller's own row is never touched, so its `expires_at`/
   * `last_activity_at` survive untouched and the caller is never at risk of
   * revoking itself through a race with its own logout.
   */
  async revokeOtherSessions(
    userId: number,
    currentToken: string,
  ): Promise<number> {
    const sessions = this.sessionRepo.findActiveByUserId(userId);
    let revoked = 0;
    for (const session of sessions) {
      if (session.token === currentToken) {
        continue; // never revoke the session making this call
      }
      if (this.sessionRepo.deleteByIdForUser(session.id, userId)) {
        revoked++;
      }
    }
    return revoked;
  }

  // ---------------------------------------------------------------------------
  // User Management
  // ---------------------------------------------------------------------------

  /**
   * Create a new user (admin only operation)
   *
   * `tenant_id` is optional: when omitted the repository defaults it to the
   * current tenant context (desktop fixed tenant / web request scope). This
   * method only mints tenant-realm roles — platform users (super_admin) are
   * created exclusively by the backend startup bootstrap, never through here.
   */
  async createUser(
    data: {
      username: string;
      password: string;
      role: "admin" | "staff";
      tenant_id?: number | null;
    },
    actorRole: string,
  ): Promise<CreateUserResult> {
    // Authorization check
    if (actorRole !== "admin") {
      throw new AuthorizationError("Only administrators can create users");
    }

    // Validate username
    if (!data.username?.trim()) {
      throw new ValidationError("Username is required");
    }
    if (data.username.length < 3) {
      throw new ValidationError("Username must be at least 3 characters");
    }

    // Validate password
    const passwordValidation = validatePasswordComplexity(data.password);
    if (!passwordValidation.valid) {
      throw new ValidationError(passwordValidation.errors.join(", "));
    }

    // Duplicate check scoped to the realm the user will belong to. A global
    // check here would reject a name that is perfectly free in this tenant --
    // exactly the bad signup experience v172 exists to fix. The DB indexes
    // (UNIQUE(tenant_id, username) + the partial platform one) are the real
    // guarantee; this only produces a better error than a raw constraint
    // failure.
    // Resolve the realm best-effort. getCurrentTenantId() is fail-closed and
    // THROWS with no ambient context, so calling it unguarded turned every
    // context-free createUser into an error -- a regression, since the old
    // global check never needed context. When the realm cannot be determined
    // the pre-check is skipped and the DB indexes do the enforcing; they are
    // the real guarantee either way, and this check only exists to produce a
    // clearer error than a raw constraint failure.
    let realm: number | null | undefined = data.tenant_id;
    if (realm === undefined) {
      try {
        realm = getCurrentTenantId();
      } catch {
        realm = undefined;
      }
    }
    if (
      realm !== undefined &&
      this.userRepo.usernameExistsInRealm(data.username.trim(), realm)
    ) {
      throw new ConflictError("Username already exists");
    }

    // Hash password and create user
    const passwordHash = await hashPassword(data.password);
    const createData: CreateUserData = {
      username: data.username.trim(),
      password_hash: passwordHash,
      role: data.role,
      is_active: 1,
      ...(data.tenant_id !== undefined ? { tenant_id: data.tenant_id } : {}),
    };

    const user = this.userRepo.createUser(createData);
    const safeUser = this.userRepo.findByIdSafe(user.id);
    if (!safeUser) {
      return { success: false, error: "Failed to load created user profile" };
    }

    return { success: true, user: safeUser };
  }

  /**
   * A user changes their OWN password with their current one (LIRA-293,
   * My account; desktop IPC and web REST both call this). Order:
   *   1. the user must exist and HAVE a password (`PasswordNotSetError` —
   *      a user who joined with Google uses "Set a password");
   *   2. the current password must match (`WrongPasswordError`, the one
   *      generic refusal, code WRONG_PASSWORD);
   *   3. the new password meets the ONE password rule (`ValidationError`);
   *   4. the password is written (`updatePassword`, the one shared writer),
   *      then, with `keepSessionToken`, every OTHER session of the user is
   *      signed out (`revokeOtherSessions`) and that one is kept.
   * The caller (route / IPC handler) audits and sends any notice email.
   */
  async changePassword(
    userId: number,
    currentPassword: string,
    newPassword: string,
    options: ChangePasswordOptions = {},
  ): Promise<ChangePasswordResult> {
    // Find user with password hash
    const user = this.userRepo.findById(userId);
    if (!user) {
      throw new AuthenticationError("User not found");
    }
    const newHash = await this.checkPasswordChange(
      this.userRepo.hasPassword(userId),
      user.password_hash,
      currentPassword,
      newPassword,
    );
    const updated = this.userRepo.updatePassword(userId, newHash);

    if (!updated) {
      throw new BusinessRuleError("Failed to update password");
    }

    const sessionsRevoked = options.keepSessionToken
      ? await this.revokeOtherSessions(userId, options.keepSessionToken)
      : 0;

    return { success: true, sessionsRevoked };
  }

  /**
   * The super admin (platform realm, `tenant_id` NULL) changes their OWN
   * password. Same rules and order as `changePassword`, but every read and
   * write targets the platform row only, so a platform user id can never
   * reach a shop user. Call inside `runWithoutTenant()`. No notice email:
   * the platform account has no confirmed email of its own.
   */
  async changePlatformPassword(
    userId: number,
    currentPassword: string,
    newPassword: string,
    options: ChangePasswordOptions = {},
  ): Promise<ChangePasswordResult> {
    const user = this.userRepo.findByIdGlobal(userId);
    if (!user || user.tenant_id !== null || user.role !== "super_admin") {
      throw new AuthenticationError("User not found");
    }
    // A platform account is always created with a password (it has no
    // Google sign-in), so a stored hash is the "has a password" fact here.
    const newHash = await this.checkPasswordChange(
      Boolean(user.password_hash),
      user.password_hash,
      currentPassword,
      newPassword,
    );
    if (!this.userRepo.updatePlatformPassword(userId, newHash)) {
      throw new BusinessRuleError("Failed to update password");
    }
    const sessionsRevoked = options.keepSessionToken
      ? this.sessionRepo.revokeOtherPlatformSessions(
          userId,
          options.keepSessionToken,
        )
      : 0;
    return { success: true, sessionsRevoked };
  }

  /**
   * The checks every own-password change makes, in order: the user HAS a
   * password, the current one matches, the new one meets the ONE password
   * rule. Returns the new hash.
   */
  private async checkPasswordChange(
    hasPassword: boolean,
    passwordHash: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<string> {
    if (!hasPassword) {
      throw new PasswordNotSetError();
    }
    if (!verifyPassword(currentPassword, passwordHash)) {
      throw new WrongPasswordError();
    }
    const passwordValidation = validatePasswordComplexity(newPassword);
    if (!passwordValidation.valid) {
      throw new ValidationError(passwordValidation.errors.join(", "));
    }
    return hashPassword(newPassword);
  }

  /**
   * Reset a user's password (admin operation)
   */
  async resetPassword(
    userId: number,
    newPassword: string,
    actorRole: string,
  ): Promise<ChangePasswordResult> {
    // Authorization check
    if (actorRole !== "admin") {
      throw new AuthorizationError("Only administrators can reset passwords");
    }

    // Find user
    const user = this.userRepo.findById(userId);
    if (!user) {
      throw new AuthenticationError("User not found");
    }

    // Validate new password
    const passwordValidation = validatePasswordComplexity(newPassword);
    if (!passwordValidation.valid) {
      throw new ValidationError(passwordValidation.errors.join(", "));
    }

    // Hash and update password
    const newHash = await hashPassword(newPassword);
    const updated = this.userRepo.updatePassword(userId, newHash);

    if (!updated) {
      throw new BusinessRuleError("Failed to reset password");
    }

    // A password set by an admin is a credential change like any other: sign
    // the user out everywhere, as changePassword and the emailed reset link do.
    const sessionsRevoked = this.sessionRepo.deleteByUserId(userId);

    return { success: true, sessionsRevoked };
  }

  /**
   * Deactivate a user (soft delete)
   */
  deactivateUser(userId: number, actorId: number, actorRole: string): boolean {
    // Authorization check
    if (actorRole !== "admin") {
      throw new AuthorizationError("Only administrators can deactivate users");
    }

    // Cannot deactivate yourself
    if (userId === actorId) {
      throw new BusinessRuleError("Cannot deactivate your own account");
    }

    // Check if this is the last admin
    const user = this.userRepo.findById(userId);
    if (user?.role === "admin" && this.userRepo.countActiveAdmins() <= 1) {
      throw new BusinessRuleError("Cannot deactivate the last administrator");
    }

    const changed = this.userRepo.softDeleteById(userId);
    if (changed) {
      this.syncDirectory(userId);
      if (user?.role === "admin") this.endChatGptForUser(userId);
    }
    return changed;
  }

  /**
   * Reactivate a user
   */
  reactivateUser(userId: number, actorRole: string): boolean {
    // Authorization check
    if (actorRole !== "admin") {
      throw new AuthorizationError("Only administrators can reactivate users");
    }

    const changed = this.userRepo.restore(userId);
    if (changed) this.syncDirectory(userId);
    return changed;
  }

  /**
   * Change a user's role (admin only operation).
   *
   * Guards mirror deactivateUser above: same authorization check, and the
   * same last-admin protection — demoting the last active admin to staff
   * would leave the tenant with no admin, the exact outcome
   * deactivateUser already refuses for deletion. reactivateUser has no
   * such guard because activating never reduces the admin count, and
   * neither does promoting staff -> admin here, so the guard only applies
   * to an admin -> staff change.
   *
   * The write goes through userRepo.updateUser, which is TENANT-SCOPED
   * (an explicit `WHERE id = ? AND tenant_id = ?` — see that method's own
   * doc comment for why it does not delegate to the generic
   * `BaseRepository.update()`): a userId belonging to another tenant
   * simply does not match the WHERE clause and this returns false, the
   * same not-found-shaped outcome as an id that does not exist at all —
   * mirroring reactivateUser/deactivateUser, which also report failure as
   * `false` rather than throwing on an unknown id. This replaces the old
   * IPC handler's raw
   * `UPDATE users SET role = ? WHERE id = ?` (no tenant_id predicate),
   * which let an admin change another TENANT's user's role by guessing an
   * id.
   */
  setUserRole(
    userId: number,
    role: "admin" | "staff",
    actorRole: string,
  ): boolean {
    // Authorization check
    if (actorRole !== "admin") {
      throw new AuthorizationError("Only administrators can change roles");
    }

    // Check if this would demote the last admin
    const user = this.userRepo.findById(userId);
    if (
      user?.role === "admin" &&
      role === "staff" &&
      this.userRepo.countActiveAdmins() <= 1
    ) {
      throw new BusinessRuleError("Cannot demote the last administrator");
    }

    const updated = this.userRepo.updateUser(userId, { role });
    if (updated !== null) {
      this.syncDirectory(userId);
      // The web session carries the role it was signed in with, so a changed
      // role must end the user's sessions — otherwise a demoted admin keeps
      // admin rights until they stop using the app. They sign in again and
      // get the new role.
      if (user?.role !== role) this.sessionRepo.deleteByUserId(userId);
      if (user?.role === "admin" && role !== "admin") {
        this.endChatGptForUser(userId);
      }
    }
    return updated !== null;
  }

  // ---------------------------------------------------------------------------
  // Query Methods
  // ---------------------------------------------------------------------------

  /**
   * Get all active users (safe version without passwords)
   */
  getAllUsers(): SafeUser[] {
    return this.userRepo.findAllSafe();
  }

  /**
   * Get all users including inactive (admin only)
   */
  getAllUsersIncludingInactive(actorRole: string): SafeUser[] {
    if (actorRole !== "admin") {
      throw new AuthorizationError(
        "Only administrators can view inactive users",
      );
    }
    return this.userRepo.findAllIncludingInactive();
  }

  /**
   * Get a user by ID (safe version)
   */
  getUserById(id: number): SafeUser | null {
    return this.userRepo.findByIdSafe(id);
  }

  /**
   * Validate if a user can perform an action based on role
   */
  canPerformAction(userRole: string, requiredRole: "admin" | "staff"): boolean {
    if (requiredRole === "admin") {
      return userRole === "admin";
    }
    // Staff actions can be performed by both admin and staff
    return userRole === "admin" || userRole === "staff";
  }
}

// =============================================================================
// Singleton Instance
// =============================================================================

let authServiceInstance: AuthService | null = null;

export function getAuthService(): AuthService {
  if (!authServiceInstance) {
    authServiceInstance = new AuthService();
  }
  return authServiceInstance;
}

/** Reset the singleton (for testing) */
export function resetAuthService(): void {
  authServiceInstance = null;
}
