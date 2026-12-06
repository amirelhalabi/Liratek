/**
 * stderr-only logger. stdout is the MCP stdio channel: anything written there
 * that is not protocol corrupts the session, so nothing in this package may
 * use console.log or process.stdout.
 */
export const logger = {
  info(message: string): void {
    process.stderr.write(`[liratek-support] ${message}\n`);
  },
  error(message: string): void {
    process.stderr.write(`[liratek-support] ERROR ${message}\n`);
  },
};
