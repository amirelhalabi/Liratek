/**
 * `sqliteLocalWriteMs` — "when did this SQLite file last really change?",
 * the local half of the backup-lag checks (`backups`, `shop_backups`).
 *
 * The times below are the ones read off the server on 2026-12-11: a deploy
 * restarted the machine at 22:37:53 UTC, the shutdown checkpoint touched
 * every shop's main file at 22:37:52, and three quiet shops then read as
 * "up to 2,797.7 min behind" although Litestream had already uploaded their
 * last real change. A checkpoint copies pages from the -wal into the main
 * file; it adds nothing to back up.
 */
import { sqliteLocalWriteMs } from "../r2.js";

const at = (iso: string) => new Date(iso).getTime();
const stat = (times: Record<string, number>) => (p: string) => times[p] ?? null;

describe("sqliteLocalWriteMs", () => {
  it("takes the -wal time, not the main file a restart touched", () => {
    const lastRealWrite = at("2026-12-09T01:15:00.561Z");
    const times = {
      "/data/tenants/5.db": at("2026-12-11T22:37:52.218Z"),
      "/data/tenants/5.db-wal": lastRealWrite,
    };
    expect(sqliteLocalWriteMs(stat(times), "/data/tenants/5.db")).toBe(lastRealWrite);
  });

  it("takes the -wal time when the -wal is the newer of the two", () => {
    const times = {
      "/data/liratek.db": at("2026-12-11T20:00:00.000Z"),
      "/data/liratek.db-wal": at("2026-12-11T23:18:56.655Z"),
    };
    expect(sqliteLocalWriteMs(stat(times), "/data/liratek.db")).toBe(times["/data/liratek.db-wal"]);
  });

  it("falls back to the main file when there is no -wal", () => {
    const times = { "/data/tenants/7.db": at("2026-12-11T10:00:00.000Z") };
    expect(sqliteLocalWriteMs(stat(times), "/data/tenants/7.db")).toBe(times["/data/tenants/7.db"]);
  });

  it("is null when the database does not exist", () => {
    expect(sqliteLocalWriteMs(stat({}), "/data/tenants/9.db")).toBeNull();
  });
});
