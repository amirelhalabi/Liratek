/**
 * ChatGPT Connection Repository — PLATFORM-only (LIRA-415, migration v241).
 *
 * The five tables of the ChatGPT app: `oauth_clients`, `oauth_auth_codes`,
 * `chatgpt_connections`, `chatgpt_access_tokens`, `chatgpt_calls`. Only
 * sha256 hashes of codes and tokens are ever stored.
 *
 * Platform scope is FORCED internally (`runWithoutTenant`), like
 * `ShopRestoresRepository` / `SupportKeyRepository`: the /mcp tool wrapper
 * runs inside the shop's own `runWithTenant` scope, which in per-tenant mode
 * resolves to the shop's file — these rows belong to the platform and must
 * outlive a shop restore. The shop is named by `target_tenant_id`, always an
 * explicit parameter.
 *
 * Every instant is a UTC ISO string supplied by the caller (rule 27) — no
 * clock here and no SQLite `datetime('now')`. State transitions are enforced
 * in the UPDATE's WHERE clause; each returns whether a row changed.
 *
 * SQL only — every policy question belongs to `ChatGptConnectionService`
 * (rule 13).
 */

import type Database from "better-sqlite3";
import { getDatabase } from "../db/connection.js";
import { runWithoutTenant } from "../db/tenantContext.js";

// =============================================================================
// Types
// =============================================================================

export type ChatGptConnectionStatus =
  | "active"
  | "disconnected"
  | "ended"
  | "expired";

export type ChatGptEndedReason =
  | "shop_disconnected"
  | "chatgpt_revoked"
  | "admin_removed"
  | "shop_inactive"
  | "idle_90_days"
  | "code_reused";

export type ChatGptLocale = "en" | "ar";

export type ChatGptCallOutcome = "answered" | "refused" | "failed";

export interface OAuthClientRow {
  id: number;
  client_id: string;
  client_name: string;
  redirect_uris_json: string;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OAuthAuthCodeRow {
  id: number;
  code_hash: string;
  client_id: string;
  target_tenant_id: number;
  user_id: number;
  redirect_uri: string;
  code_challenge: string;
  resource: string;
  consent_locale: ChatGptLocale;
  expires_at: string;
  used_at: string | null;
  /** The connection this code produced on exchange (for code-reuse revocation). */
  connection_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface ChatGptConnectionRow {
  id: number;
  target_tenant_id: number;
  user_id: number;
  /** Snapshot "as at connecting" (rule 31) — never updated afterwards. */
  user_display_name: string;
  client_id: string;
  status: ChatGptConnectionStatus;
  ended_reason: ChatGptEndedReason | null;
  ended_at: string | null;
  ended_by_user_id: number | null;
  consent_locale: ChatGptLocale;
  consented_at: string;
  last_used_at: string | null;
  refresh_token_hash: string | null;
  refresh_previous_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChatGptAccessTokenRow {
  id: number;
  connection_id: number;
  token_hash: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface ChatGptCallRow {
  id: number;
  connection_id: number | null;
  target_tenant_id: number | null;
  tool: string;
  subject: string | null;
  outcome: ChatGptCallOutcome;
  reason: string | null;
  duration_ms: number;
  created_at: string;
  updated_at: string;
}

export interface InsertOAuthClientInput {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  now: string;
}

export interface InsertOAuthCodeInput {
  codeHash: string;
  clientId: string;
  targetTenantId: number;
  userId: number;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  consentLocale: ChatGptLocale;
  expiresAt: string;
  now: string;
}

export interface InsertChatGptConnectionInput {
  targetTenantId: number;
  userId: number;
  userDisplayName: string;
  clientId: string;
  consentLocale: ChatGptLocale;
  refreshTokenHash: string;
  now: string;
}

export interface InsertChatGptAccessTokenInput {
  connectionId: number;
  tokenHash: string;
  expiresAt: string;
  now: string;
}

export interface InsertChatGptCallInput {
  connectionId: number | null;
  targetTenantId: number | null;
  tool: string;
  subject: string | null;
  outcome: ChatGptCallOutcome;
  reason: string | null;
  durationMs: number;
  now: string;
}

/** last_used_at is written at most this often per connection. */
export const CHATGPT_TOUCH_INTERVAL_MS = 60_000;

const CLIENT_COLUMNS = `
  id, client_id, client_name, redirect_uris_json, last_used_at,
  created_at, updated_at
`;

const CODE_COLUMNS = `
  id, code_hash, client_id, target_tenant_id, user_id, redirect_uri,
  code_challenge, resource, consent_locale, expires_at, used_at,
  connection_id, created_at, updated_at
`;

const CONNECTION_COLUMNS = `
  id, target_tenant_id, user_id, user_display_name, client_id, status,
  ended_reason, ended_at, ended_by_user_id, consent_locale, consented_at,
  last_used_at, refresh_token_hash, refresh_previous_hash, created_at,
  updated_at
`;

const TOKEN_COLUMNS = `
  id, connection_id, token_hash, expires_at, created_at, updated_at
`;

const CALL_COLUMNS = `
  id, connection_id, target_tenant_id, tool, subject, outcome, reason,
  duration_ms, created_at, updated_at
`;

// =============================================================================
// Repository
// =============================================================================

export class ChatGptConnectionRepository {
  private get db(): Database.Database {
    return getDatabase();
  }

  // ---------------------------------------------------------------------------
  // oauth_clients
  // ---------------------------------------------------------------------------

  insertClient(data: InsertOAuthClientInput): OAuthClientRow {
    return runWithoutTenant(() => {
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO oauth_clients
               (client_id, client_name, redirect_uris_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            data.clientId,
            data.clientName,
            JSON.stringify(data.redirectUris),
            data.now,
            data.now,
          ).lastInsertRowid,
      );
      return this.db
        .prepare(`SELECT ${CLIENT_COLUMNS} FROM oauth_clients WHERE id = ?`)
        .get(id) as OAuthClientRow;
    });
  }

  findClient(clientId: string): OAuthClientRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(
            `SELECT ${CLIENT_COLUMNS} FROM oauth_clients WHERE client_id = ?`,
          )
          .get(clientId) as OAuthClientRow | undefined) ?? null,
    );
  }

  /** Sets last_used_at = now at most once a minute per client. */
  touchClient(clientId: string, now: string): boolean {
    const threshold = touchThreshold(now);
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `UPDATE oauth_clients SET last_used_at = ?, updated_at = ?
              WHERE client_id = ? AND (last_used_at IS NULL OR last_used_at <= ?)`,
          )
          .run(now, now, clientId, threshold).changes === 1,
    );
  }

  // ---------------------------------------------------------------------------
  // oauth_auth_codes
  // ---------------------------------------------------------------------------

  insertCode(data: InsertOAuthCodeInput): OAuthAuthCodeRow {
    return runWithoutTenant(() => {
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO oauth_auth_codes
               (code_hash, client_id, target_tenant_id, user_id, redirect_uri,
                code_challenge, resource, consent_locale, expires_at,
                created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            data.codeHash,
            data.clientId,
            data.targetTenantId,
            data.userId,
            data.redirectUri,
            data.codeChallenge,
            data.resource,
            data.consentLocale,
            data.expiresAt,
            data.now,
            data.now,
          ).lastInsertRowid,
      );
      return this.db
        .prepare(`SELECT ${CODE_COLUMNS} FROM oauth_auth_codes WHERE id = ?`)
        .get(id) as OAuthAuthCodeRow;
    });
  }

  findCodeByHash(codeHash: string): OAuthAuthCodeRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(
            `SELECT ${CODE_COLUMNS} FROM oauth_auth_codes WHERE code_hash = ?`,
          )
          .get(codeHash) as OAuthAuthCodeRow | undefined) ?? null,
    );
  }

  /**
   * unused → used, recording the connection it produced. False when the code
   * was already used (a concurrent second exchange loses here).
   */
  markCodeUsed(id: number, connectionId: number | null, now: string): boolean {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `UPDATE oauth_auth_codes
                SET used_at = ?, connection_id = ?, updated_at = ?
              WHERE id = ? AND used_at IS NULL`,
          )
          .run(now, connectionId, now, id).changes === 1,
    );
  }

  /**
   * The code exchange, in ONE transaction (T027): claim the unused code,
   * create the connection, link the code to it, and issue the first access
   * token. Null when the code was already used (a concurrent second
   * exchange loses here) — nothing is written then. Linking inside the same
   * transaction means a later reuse of the code always finds the connection
   * to end.
   */
  claimCodeAndCreateConnection(
    codeId: number,
    conn: InsertChatGptConnectionInput,
    access: Omit<InsertChatGptAccessTokenInput, "connectionId">,
  ): ChatGptConnectionRow | null {
    return runWithoutTenant(() => {
      const db = this.db;
      const tx = db.transaction((): ChatGptConnectionRow | null => {
        if (!this.markCodeUsed(codeId, null, conn.now)) return null;
        const created = this.insertConnection(conn);
        db.prepare(
          `UPDATE oauth_auth_codes SET connection_id = ?, updated_at = ?
            WHERE id = ?`,
        ).run(created.id, conn.now, codeId);
        this.insertAccessToken({ ...access, connectionId: created.id });
        return created;
      });
      return tx();
    });
  }

  // ---------------------------------------------------------------------------
  // chatgpt_connections
  // ---------------------------------------------------------------------------

  insertConnection(data: InsertChatGptConnectionInput): ChatGptConnectionRow {
    return runWithoutTenant(() => {
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO chatgpt_connections
               (target_tenant_id, user_id, user_display_name, client_id, status,
                consent_locale, consented_at, refresh_token_hash,
                created_at, updated_at)
             VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
          )
          .run(
            data.targetTenantId,
            data.userId,
            data.userDisplayName,
            data.clientId,
            data.consentLocale,
            data.now,
            data.refreshTokenHash,
            data.now,
            data.now,
          ).lastInsertRowid,
      );
      return this.findConnection(id)!;
    });
  }

  findConnection(id: number): ChatGptConnectionRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(
            `SELECT ${CONNECTION_COLUMNS} FROM chatgpt_connections WHERE id = ?`,
          )
          .get(id) as ChatGptConnectionRow | undefined) ?? null,
    );
  }

  findConnectionByRefreshHash(hash: string): ChatGptConnectionRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(
            `SELECT ${CONNECTION_COLUMNS} FROM chatgpt_connections
              WHERE refresh_token_hash = ?`,
          )
          .get(hash) as ChatGptConnectionRow | undefined) ?? null,
    );
  }

  findConnectionByPreviousRefreshHash(
    hash: string,
  ): ChatGptConnectionRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(
            `SELECT ${CONNECTION_COLUMNS} FROM chatgpt_connections
              WHERE refresh_previous_hash = ?
              ORDER BY id DESC LIMIT 1`,
          )
          .get(hash) as ChatGptConnectionRow | undefined) ?? null,
    );
  }

  /**
   * Refresh rotation: current → previous, new → current, only while the
   * connection is active AND the presented hash is still the current one (a
   * concurrent second rotation with the same token loses here).
   */
  rotateRefresh(
    id: number,
    expectedCurrentHash: string,
    newHash: string,
    now: string,
  ): boolean {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `UPDATE chatgpt_connections
                SET refresh_previous_hash = refresh_token_hash,
                    refresh_token_hash = ?, updated_at = ?
              WHERE id = ? AND status = 'active' AND refresh_token_hash = ?`,
          )
          .run(newHash, now, id, expectedCurrentHash).changes === 1,
    );
  }

  /**
   * Refresh grant (T027): rotate the refresh token (guarded exactly like
   * `rotateRefresh`) and issue the new access token, in one transaction.
   * False — and nothing written — when the rotation lost.
   */
  rotateRefreshAndIssue(
    id: number,
    expectedCurrentHash: string,
    newHash: string,
    access: Omit<InsertChatGptAccessTokenInput, "connectionId">,
  ): boolean {
    return runWithoutTenant(() => {
      const tx = this.db.transaction((): boolean => {
        if (!this.rotateRefresh(id, expectedCurrentHash, newHash, access.now)) {
          return false;
        }
        this.insertAccessToken({ ...access, connectionId: id });
        return true;
      });
      return tx();
    });
  }

  /**
   * active → disconnected | ended | expired, and every access token of the
   * connection deleted in the SAME transaction, so access stops on the next
   * request (SC-005). Returns false when the connection was not active.
   */
  endConnection(
    id: number,
    status: Exclude<ChatGptConnectionStatus, "active">,
    reason: ChatGptEndedReason,
    byUserId: number | null,
    now: string,
  ): boolean {
    return runWithoutTenant(() => {
      const db = this.db;
      const tx = db.transaction((): boolean => {
        const changed =
          db
            .prepare(
              `UPDATE chatgpt_connections
                  SET status = ?, ended_reason = ?, ended_at = ?,
                      ended_by_user_id = ?, refresh_token_hash = NULL,
                      updated_at = ?
                WHERE id = ? AND status = 'active'`,
            )
            .run(status, reason, now, byUserId, now, id).changes === 1;
        db.prepare(
          `DELETE FROM chatgpt_access_tokens WHERE connection_id = ?`,
        ).run(id);
        return changed;
      });
      return tx();
    });
  }

  /** Sets last_used_at = now at most once a minute per connection. */
  touchLastUsed(id: number, now: string): boolean {
    const threshold = touchThreshold(now);
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `UPDATE chatgpt_connections SET last_used_at = ?
              WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)`,
          )
          .run(now, id, threshold).changes === 1,
    );
  }

  /** The shop's connections, newest first (any status). */
  listForTenant(tenantId: number): ChatGptConnectionRow[] {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `SELECT ${CONNECTION_COLUMNS} FROM chatgpt_connections
              WHERE target_tenant_id = ?
              ORDER BY id DESC`,
          )
          .all(tenantId) as ChatGptConnectionRow[],
    );
  }

  // ---------------------------------------------------------------------------
  // chatgpt_access_tokens
  // ---------------------------------------------------------------------------

  insertAccessToken(data: InsertChatGptAccessTokenInput): ChatGptAccessTokenRow {
    return runWithoutTenant(() => {
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO chatgpt_access_tokens
               (connection_id, token_hash, expires_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            data.connectionId,
            data.tokenHash,
            data.expiresAt,
            data.now,
            data.now,
          ).lastInsertRowid,
      );
      return this.db
        .prepare(
          `SELECT ${TOKEN_COLUMNS} FROM chatgpt_access_tokens WHERE id = ?`,
        )
        .get(id) as ChatGptAccessTokenRow;
    });
  }

  findAccessTokenByHash(hash: string): ChatGptAccessTokenRow | null {
    return runWithoutTenant(
      () =>
        (this.db
          .prepare(
            `SELECT ${TOKEN_COLUMNS} FROM chatgpt_access_tokens
              WHERE token_hash = ?`,
          )
          .get(hash) as ChatGptAccessTokenRow | undefined) ?? null,
    );
  }

  // ---------------------------------------------------------------------------
  // chatgpt_calls
  // ---------------------------------------------------------------------------

  insertCall(data: InsertChatGptCallInput): number {
    return runWithoutTenant(() =>
      Number(
        this.db
          .prepare(
            `INSERT INTO chatgpt_calls
               (connection_id, target_tenant_id, tool, subject, outcome,
                reason, duration_ms, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            data.connectionId,
            data.targetTenantId,
            data.tool,
            data.subject,
            data.outcome,
            data.reason,
            data.durationMs,
            data.now,
            data.now,
          ).lastInsertRowid,
      ),
    );
  }

  /** The shop's newest calls, newest first. */
  listCallsForTenant(tenantId: number, limit: number): ChatGptCallRow[] {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            `SELECT ${CALL_COLUMNS} FROM chatgpt_calls
              WHERE target_tenant_id = ?
              ORDER BY created_at DESC, id DESC
              LIMIT ?`,
          )
          .all(tenantId, limit) as ChatGptCallRow[],
    );
  }

  // ---------------------------------------------------------------------------
  // Retention sweep
  // ---------------------------------------------------------------------------

  /** Deletes every shop's access tokens expired at `now`; returns how many. */
  pruneExpiredTokens(now: string): number {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            /* tenant-exempt: platform-only table; cross-shop retention sweep */
            `DELETE FROM chatgpt_access_tokens WHERE expires_at <= ?`,
          )
          .run(now).changes,
    );
  }

  /** Deletes every shop's expired codes older than `beforeIso`. */
  pruneCodesExpiredBefore(beforeIso: string): number {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            /* tenant-exempt: platform-only table; cross-shop retention sweep */
            `DELETE FROM oauth_auth_codes WHERE expires_at < ?`,
          )
          .run(beforeIso).changes,
    );
  }

  /** Deletes every shop's call records created before `beforeIso`. */
  pruneCallsOlderThan(beforeIso: string): number {
    return runWithoutTenant(
      () =>
        this.db
          .prepare(
            /* tenant-exempt: platform-only table; cross-shop retention sweep */
            `DELETE FROM chatgpt_calls WHERE created_at < ?`,
          )
          .run(beforeIso).changes,
    );
  }

  /**
   * Every active connection last used (or, never used, consented) before
   * `beforeIso` → expired / idle_90_days, with its access tokens deleted, in
   * one transaction. Returns how many connections expired.
   */
  expireIdleConnections(beforeIso: string, now: string): number {
    return runWithoutTenant(() => {
      const db = this.db;
      const tx = db.transaction((): number => {
        const ids = (
          db
            .prepare(
              /* tenant-exempt: platform-only table; cross-shop idle sweep */
              `SELECT id FROM chatgpt_connections
                WHERE status = 'active'
                  AND COALESCE(last_used_at, consented_at) < ?`,
            )
            .all(beforeIso) as Array<{ id: number }>
        ).map((r) => r.id);
        const end = db.prepare(
          `UPDATE chatgpt_connections
              SET status = 'expired', ended_reason = 'idle_90_days',
                  ended_at = ?, ended_by_user_id = NULL,
                  refresh_token_hash = NULL, updated_at = ?
            WHERE id = ? AND status = 'active'`,
        );
        const drop = db.prepare(
          `DELETE FROM chatgpt_access_tokens WHERE connection_id = ?`,
        );
        let n = 0;
        for (const id of ids) {
          n += end.run(now, now, id).changes;
          drop.run(id);
        }
        return n;
      });
      return tx();
    });
  }

  /**
   * T045: every ACTIVE connection of one shop (and, when `userId` is given,
   * of that connecting user only) → ended / `reason`, with its access tokens
   * deleted, in one transaction. Returns how many connections ended.
   */
  endActiveForTenant(
    tenantId: number,
    userId: number | null,
    reason: ChatGptEndedReason,
    now: string,
  ): number {
    return runWithoutTenant(() => {
      const db = this.db;
      const tx = db.transaction((): number => {
        const ids = (
          userId === null
            ? db
                .prepare(
                  `SELECT id FROM chatgpt_connections
                    WHERE target_tenant_id = ? AND status = 'active'`,
                )
                .all(tenantId)
            : db
                .prepare(
                  `SELECT id FROM chatgpt_connections
                    WHERE target_tenant_id = ? AND user_id = ? AND status = 'active'`,
                )
                .all(tenantId, userId)
        ) as Array<{ id: number }>;
        const end = db.prepare(
          `UPDATE chatgpt_connections
              SET status = 'ended', ended_reason = ?, ended_at = ?,
                  ended_by_user_id = NULL, refresh_token_hash = NULL,
                  updated_at = ?
            WHERE id = ? AND status = 'active'`,
        );
        const drop = db.prepare(
          `DELETE FROM chatgpt_access_tokens WHERE connection_id = ?`,
        );
        let n = 0;
        for (const { id } of ids) {
          n += end.run(reason, now, now, id).changes;
          drop.run(id);
        }
        return n;
      });
      return tx();
    });
  }
}

/** The instant one touch interval before `now` (UTC ISO). */
function touchThreshold(now: string): string {
  return new Date(Date.parse(now) - CHATGPT_TOUCH_INTERVAL_MS).toISOString();
}

let instance: ChatGptConnectionRepository | null = null;

export function getChatGptConnectionRepository(): ChatGptConnectionRepository {
  if (!instance) instance = new ChatGptConnectionRepository();
  return instance;
}

export function resetChatGptConnectionRepository(): void {
  instance = null;
}
