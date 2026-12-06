import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** One shop the owner holds a support key for. */
export interface ShopKey {
  name: string;
  baseUrl: string;
  key: string;
  /** Optional, owner-written (e.g. "2026-12-13"): shown by list_shops. */
  expiresAt?: string;
}

export class KeyStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyStoreError";
  }
}

export function defaultKeyFilePath(): string {
  return join(homedir(), ".liratek-support", "keys.json");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Reads `~/.liratek-support/keys.json` (`{ shops: [{ name, baseUrl, key }] }`).
 * Refuses when the file is readable or writable by group/others (mode wider
 * than 0600): the keys read shop money data.
 */
export function loadKeys(path: string = defaultKeyFilePath()): ShopKey[] {
  let mode: number;
  try {
    mode = statSync(path).mode;
  } catch {
    throw new KeyStoreError(
      `Key file not found at ${path}. Create it with {"shops":[{"name","baseUrl","key"}]} and run: chmod 600 ${path}`,
    );
  }
  if ((mode & 0o077) !== 0) {
    const shown = (mode & 0o777).toString(8).padStart(3, "0");
    throw new KeyStoreError(
      `Key file ${path} has mode ${shown}, which lets other users read it. Run: chmod 600 ${path} — refusing to start until then.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new KeyStoreError(`Key file ${path} is not valid JSON.`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.shops)) {
    throw new KeyStoreError(
      `Key file ${path} must look like {"shops":[{"name","baseUrl","key"}]}.`,
    );
  }

  const shops: ShopKey[] = [];
  const seen = new Set<string>();
  parsed.shops.forEach((entry: unknown, i: number) => {
    if (
      !isRecord(entry) ||
      typeof entry.name !== "string" ||
      entry.name.trim() === "" ||
      typeof entry.baseUrl !== "string" ||
      typeof entry.key !== "string" ||
      entry.key.trim() === ""
    ) {
      throw new KeyStoreError(
        `Key file ${path}: shops[${i}] needs string "name", "baseUrl" and "key".`,
      );
    }
    let url: URL;
    try {
      url = new URL(entry.baseUrl);
    } catch {
      throw new KeyStoreError(
        `Key file ${path}: shops[${i}] baseUrl "${entry.baseUrl}" is not a URL.`,
      );
    }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !local) {
      throw new KeyStoreError(
        `Key file ${path}: shops[${i}] baseUrl must be https:// (the key travels in a header).`,
      );
    }
    const name = entry.name.trim();
    if (seen.has(name)) {
      throw new KeyStoreError(
        `Key file ${path}: shop name "${name}" appears twice.`,
      );
    }
    seen.add(name);
    shops.push({
      name,
      baseUrl: url.origin,
      key: entry.key.trim(),
      ...(typeof entry.expiresAt === "string"
        ? { expiresAt: entry.expiresAt }
        : {}),
    });
  });
  if (shops.length === 0) {
    throw new KeyStoreError(`Key file ${path} lists no shops.`);
  }
  return shops;
}

/** The tenant and key id parts of `lts_<tenantId>_<keyId>_<secret>` — never the secret. */
export function describeKey(key: string): { tenantId: string; keyId: string } {
  const parts = key.split("_");
  if (parts.length === 4 && parts[0] === "lts") {
    return { tenantId: parts[1] ?? "?", keyId: parts[2] ?? "?" };
  }
  return { tenantId: "?", keyId: "malformed" };
}
