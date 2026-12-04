/**
 * LIRA-410 — move a desktop-only shop into a web shop.
 *
 * Turns a COPY of a desktop `liratek.db` (one shop, id 1 on every desktop)
 * into a file the web's own "Restore from a backup file" (LIRA-377,
 * `ShopRestoreService.prepareFile`) accepts for the target web shop. This
 * service does only what that restore cannot:
 *
 *   1. the same pre-checks the restore runs (header, integrity, exactly one
 *      shop with only its own rows, not newer than the server);
 *   2. migrate to the server's version;
 *   3. re-key the one shop to the target shop id (every shop-id column) and
 *      shape it like every per-shop web file (`narrowToTenant`: no
 *      subscription row, no platform-only rows);
 *   4. when an email is given, give the desktop admin that email, confirmed
 *      (owner decision U1, 2026-12-04). Optional: the web shop sign-in takes
 *      the username, so with no email every user is left as on the desktop
 *      (owner decision, 2026-12-04, for FROUFROU);
 *   5. check the result: integrity ok, no foreign-key violation, no schema
 *      object a fresh shop lacks (the restore's UNEXPECTED_SCHEMA_OBJECT).
 *
 * Everything else — carrying the web shop's secrets, offline set and Google
 * links, raising sequences, the preview, the typed-name confirm, the swap,
 * the undo copy, the sign-in directory — stays the restore's job. Never
 * writes to the source file; never overwrites an existing output; leaves no
 * output on any refusal. Every refusal is a value, never a throw.
 *
 * No SQL here (rule 13). Uses `fs`: exported from `index.ts` only, never
 * `browser.ts` (rule 29). "now" comes from the caller (rule 27).
 */
import fs from "node:fs";
import { MIGRATIONS } from "../db/migrations/index.js";
import type { ShopRestoreFileRepository } from "../repositories/ShopRestoreFileRepository.js";
import type { DesktopImportRepository } from "../repositories/DesktopImportRepository.js";
import { dbLogger } from "../utils/logger.js";

const SERVER_SCHEMA_VERSION = Math.max(...MIGRATIONS.map((m) => m.version));

export type DesktopImportRefusalCode =
  | "INVALID_INPUT"
  | "OUTPUT_EXISTS"
  | "NOT_A_SHOP_FILE"
  | "FILE_DAMAGED"
  | "MIXED_SHOPS"
  | "NEWER_VERSION"
  | "ADMIN_NOT_FOUND"
  | "UNEXPECTED_SCHEMA_OBJECT"
  | "CHECK_FAILED";

export const DESKTOP_IMPORT_REFUSAL_MESSAGES: Readonly<Record<DesktopImportRefusalCode, string>> = {
  INVALID_INPUT: "The shop id is missing or invalid, or the email is invalid",
  OUTPUT_EXISTS: "The output file already exists; it is never overwritten",
  NOT_A_SHOP_FILE: "This is not a LiraTek shop file",
  FILE_DAMAGED: "This file is damaged",
  MIXED_SHOPS: "This file contains data of more than one shop",
  NEWER_VERSION: "This file was made by a newer version than the server",
  ADMIN_NOT_FOUND: "No user with that admin username is in the file",
  UNEXPECTED_SCHEMA_OBJECT: "The imported file contains something a fresh shop does not; the web restore would refuse it",
  CHECK_FAILED: "The imported file failed its final checks",
};

export interface DesktopImportInput {
  /** The desktop file (a copy is safest; it is only ever read). */
  sourcePath: string;
  /** Where the web-ready file is written; must not exist. */
  outputPath: string;
  /** The new web shop's id. */
  targetTenantId: number;
  /** Optional: an email given to the desktop admin, confirmed. Omitted: no user changes. */
  adminEmail?: string;
  /** The desktop admin's username (default `admin`); used only with `adminEmail`. */
  adminUsername?: string;
  /** The caller's "now" (ISO), stamped as the email's confirmation time. */
  now: string;
}

export interface DesktopImportReport {
  fromTenantId: number;
  toTenantId: number;
  shopName: string;
  fromVersion: number;
  toVersion: number;
  /** Rows per table: the source as read, and the output after migration + re-key. */
  tables: { table: string; before: number; after: number }[];
  /** The user given the email; null when no email was given. */
  admin: { username: string; email: string } | null;
}

export type DesktopImportOutcome =
  | { ok: true; data: DesktopImportReport }
  | { ok: false; code: DesktopImportRefusalCode; message: string; detail?: string };

export interface DesktopImportDeps {
  files: ShopRestoreFileRepository;
  imports: DesktopImportRepository;
  /** The verbatim `create_db.sql` (the fresh-shop reference schema). */
  createDbSql: () => string;
}

class Refusal extends Error {
  constructor(
    readonly code: DesktopImportRefusalCode,
    readonly detail?: string,
  ) {
    super(code);
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class DesktopImportService {
  constructor(private readonly deps: DesktopImportDeps) {}

  importFile(input: DesktopImportInput): DesktopImportOutcome {
    const adminUsername = input.adminUsername ?? "admin";
    let wroteOutput = false;
    try {
      const email = input.adminEmail;
      if (
        !Number.isInteger(input.targetTenantId) ||
        input.targetTenantId < 1 ||
        (email !== undefined && (!EMAIL_RE.test(email) || !adminUsername.trim()))
      ) {
        throw new Refusal("INVALID_INPUT");
      }
      if (fs.existsSync(input.outputPath)) throw new Refusal("OUTPUT_EXISTS");

      const from = this.checkSource(input.sourcePath);
      const before = new Map(this.deps.imports.tableCounts(input.sourcePath).map((r) => [r.table, r.rows]));

      this.deps.imports.snapshot(input.sourcePath, input.outputPath);
      wroteOutput = true;
      const out = input.outputPath;

      if (email !== undefined && !this.deps.imports.hasUser(out, adminUsername)) throw new Refusal("ADMIN_NOT_FOUND");
      this.deps.imports.migrate(out);

      this.deps.imports.rekeyShop(out, from.id, input.targetTenantId);
      this.deps.imports.narrowToShop(out, input.targetTenantId);
      const violations = this.deps.imports.foreignKeyViolations(out);
      if (violations.length > 0) throw new Refusal("CHECK_FAILED", `${violations.length} foreign-key violation(s) after re-keying`);
      if (email !== undefined) this.deps.imports.setUserEmail(out, adminUsername, email, input.now);

      const integrity = this.deps.imports.integrity(out);
      if (integrity !== "ok") throw new Refusal("CHECK_FAILED", `integrity: ${integrity}`);
      const problem = this.deps.files.ownShopProblem(out, input.targetTenantId);
      if (problem) throw new Refusal("CHECK_FAILED", problem);
      const unexpected = this.unexpectedObjects(out);
      if (unexpected.length > 0) throw new Refusal("UNEXPECTED_SCHEMA_OBJECT", unexpected.join(", "));

      const after = this.deps.imports.tableCounts(out);
      const toVersion = this.deps.files.inspect(out).maxMigration;
      dbLogger.info(
        { fromTenantId: from.id, toTenantId: input.targetTenantId, fromVersion: from.version, toVersion },
        "desktop import: web-ready file written",
      );
      return {
        ok: true,
        data: {
          fromTenantId: from.id,
          toTenantId: input.targetTenantId,
          shopName: from.name,
          fromVersion: from.version,
          toVersion,
          tables: after.map((r) => ({ table: r.table, before: before.get(r.table) ?? 0, after: r.rows })),
          admin: email !== undefined ? { username: adminUsername, email } : null,
        },
      };
    } catch (error) {
      if (wroteOutput) fs.rmSync(input.outputPath, { force: true });
      if (error instanceof Refusal) {
        dbLogger.warn({ code: error.code, detail: error.detail }, "desktop import refused");
        return { ok: false, code: error.code, message: DESKTOP_IMPORT_REFUSAL_MESSAGES[error.code], ...(error.detail ? { detail: error.detail } : {}) };
      }
      dbLogger.error({ error }, "desktop import failed");
      return {
        ok: false,
        code: "CHECK_FAILED",
        message: DESKTOP_IMPORT_REFUSAL_MESSAGES.CHECK_FAILED,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** The restore's own pre-checks, for a file of ANY single shop (a desktop file is shop 1). */
  private checkSource(filePath: string): { id: number; name: string; version: number } {
    const files = this.deps.files;
    if (!fs.existsSync(filePath) || !files.hasSqliteHeader(filePath)) throw new Refusal("NOT_A_SHOP_FILE");
    const facts = files.inspect(filePath);
    if (!facts.openable || facts.integrity !== "ok") throw new Refusal("FILE_DAMAGED", facts.integrity ?? undefined);
    if (!facts.hasShopTables || facts.tenants.length === 0) throw new Refusal("NOT_A_SHOP_FILE");
    if (facts.tenants.length > 1) throw new Refusal("MIXED_SHOPS");
    const own = facts.tenants[0]!;
    if (facts.maxMigration > SERVER_SCHEMA_VERSION) throw new Refusal("NEWER_VERSION");
    const problem = files.ownShopProblem(filePath, own.id);
    if (problem) throw new Refusal("MIXED_SHOPS", problem);
    return { id: own.id, name: own.name, version: facts.maxMigration };
  }

  private unexpectedObjects(filePath: string): string[] {
    const ref = new Set(this.deps.files.buildReferenceSchema(this.deps.createDbSql()).map((o) => `${o.type}:${o.name}`));
    return this.deps.files
      .schemaObjects(filePath)
      .map((o) => `${o.type}:${o.name}`)
      .filter((k) => !ref.has(k));
  }
}
