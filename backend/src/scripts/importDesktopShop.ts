#!/usr/bin/env node
/**
 * LIRA-410 — operator CLI: turn a desktop-only shop's `liratek.db` into a
 * file the web shop's own "Restore from a backup file" accepts. Thin wrapper
 * around `@liratek/core`'s `DesktopImportService`
 * (`docs/plans/todo_plans/DESKTOP_TO_WEB_IMPORT_PLAN.md`).
 *
 * Usage (from the repo root):
 *
 *   yarn shop:import-desktop <desktopDbPath> --shop <webShopId> [--email <ownerEmail> [--admin <username>]] [--out <path>]
 *
 * `--email` is optional: the web shop sign-in takes the username. Given, the
 * desktop admin (`--admin`, default `admin`) gets it, confirmed; omitted, no
 * user changes.
 *
 * Writes `<desktopDbPath without .db>.web-<shopId>.db` (or `--out`); never
 * writes to the input and never overwrites an existing output. Then upload
 * the output on the web shop: Settings › Backup › Restore › from a file.
 *
 * Prints the JSON report to stdout (`process.stdout.write`: backend lint's
 * `no-console` allows only `warn`/`error`); status lines go to stderr. Exit
 * 0 on success, 1 on a refusal, 2 on bad usage. Relative paths are taken from
 * the directory the command was typed in (`INIT_CWD`), not `backend/`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopImportRepository, DesktopImportService, ShopRestoreFileRepository } from "@liratek/core";

function usage(): never {
  console.error(
    "Usage: yarn shop:import-desktop <desktopDbPath> --shop <webShopId> [--email <ownerEmail> [--admin <username>]] [--out <path>]",
  );
  process.exit(2);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function main(): void {
  const args = process.argv.slice(2);
  const source = args[0];
  const shop = Number(flag(args, "--shop"));
  const email = flag(args, "--email");
  if (!source || source.startsWith("--") || !Number.isInteger(shop)) usage();
  if (args.includes("--email") && (!email || email.startsWith("--"))) usage();

  const base = process.env.INIT_CWD ?? process.cwd();
  const sourcePath = path.resolve(base, source);
  const out = flag(args, "--out");
  const outputPath = out ? path.resolve(base, out) : sourcePath.replace(/(\.db)?$/, `.web-${shop}.db`);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const createDbSqlPath = path.resolve(here, "../../../electron-app/create_db.sql");

  const service = new DesktopImportService({
    files: new ShopRestoreFileRepository(),
    imports: new DesktopImportRepository(),
    createDbSql: () => fs.readFileSync(createDbSqlPath, "utf-8"),
  });
  const result = service.importFile({
    sourcePath,
    outputPath,
    targetTenantId: shop,
    adminEmail: email,
    adminUsername: flag(args, "--admin"),
    now: new Date().toISOString(),
  });

  if (!result.ok) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    console.error(`\nimport-desktop: REFUSED — ${result.code}: ${result.message}${result.detail ? ` (${result.detail})` : ""}`);
    process.exit(1);
  }

  const r = result.data;
  const changed = r.tables.filter((t) => t.before !== t.after);
  process.stdout.write(JSON.stringify({ ...r, tables: undefined, changedTables: changed }, null, 2) + "\n");
  console.error(
    `\nimport-desktop: OK — "${r.shopName}" shop ${r.fromTenantId} → web shop ${r.toTenantId}, ` +
      `v${r.fromVersion} → v${r.toVersion}; ` +
      (r.admin ? `${r.admin.username} gets the email ${r.admin.email}.\n` : `users unchanged (no email given).\n`) +
      `  Wrote ${outputPath}\n` +
      `  ${changed.length} table(s) changed row count (migrations add rows; check they are expected).\n` +
      `  Next: web shop › Settings › Backup › Restore › from a file › upload it.`,
  );
}

main();
