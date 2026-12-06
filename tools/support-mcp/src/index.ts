#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { KeyStoreError, loadKeys } from "./keyStore.js";
import { buildServer } from "./server.js";
import { logger } from "./logger.js";

async function main(): Promise<void> {
  let shops;
  try {
    shops = loadKeys(process.env.LIRATEK_SUPPORT_KEYS ?? undefined);
  } catch (e) {
    logger.error(e instanceof KeyStoreError ? e.message : String(e));
    process.exit(1);
  }
  const server = buildServer({ shops });
  await server.connect(new StdioServerTransport());
  logger.info(
    `ready — ${shops.length} shop(s): ${shops.map((s) => s.name).join(", ")}`,
  );
}

main().catch((e: unknown) => {
  logger.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
  process.exit(1);
});
