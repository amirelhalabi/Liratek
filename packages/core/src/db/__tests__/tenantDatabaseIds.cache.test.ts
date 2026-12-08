/**
 * LIRA-415 follow-up (b) — the R8 "has its own DB file" check no longer
 * lists the tenants directory on every /mcp request, refresh and sign-in:
 * `tenantHasOwnDatabase` keeps the listing for 60 s.
 *
 * Written BEFORE `tenantHasOwnDatabase` existed (rule 17).
 *
 * - a known shop within 60 s reads the directory once;
 * - after 60 s it reads again;
 * - a shop NOT in the cached list re-reads once before answering, so a shop
 *   created a moment ago is never refused for a minute;
 * - an unknown shop is still refused after that re-read;
 * - no lister installed (shared mode) → every shop passes, nothing is read;
 * - installing a new lister drops the cache.
 */
import {
  setTenantDatabaseIdLister,
  tenantHasOwnDatabase,
  TENANT_DB_LIST_CACHE_MS,
} from "../tenantDatabaseIds.js";

let reads = 0;
let ids: number[] = [];
let clock = 1_000_000;
const now = () => clock;

beforeEach(() => {
  reads = 0;
  ids = [5];
  clock = 1_000_000;
  setTenantDatabaseIdLister(() => {
    reads += 1;
    return [...ids];
  });
});

afterEach(() => setTenantDatabaseIdLister(null));

it("caches for 60 s", () => {
  expect(TENANT_DB_LIST_CACHE_MS).toBe(60_000);
});

it("a known shop: one directory read within 60 s, a fresh read after", () => {
  expect(tenantHasOwnDatabase(5, now)).toBe(true);
  clock += 59_000;
  expect(tenantHasOwnDatabase(5, now)).toBe(true);
  expect(reads).toBe(1);
  clock += 2_000;
  expect(tenantHasOwnDatabase(5, now)).toBe(true);
  expect(reads).toBe(2);
});

it("a shop created a moment ago is not refused for a minute (miss → one re-read)", () => {
  expect(tenantHasOwnDatabase(5, now)).toBe(true);
  ids = [5, 7];
  expect(tenantHasOwnDatabase(7, now)).toBe(true);
  expect(reads).toBe(2);
  expect(tenantHasOwnDatabase(7, now)).toBe(true);
  expect(reads).toBe(2);
});

it("an unknown shop is refused after its one re-read", () => {
  expect(tenantHasOwnDatabase(5, now)).toBe(true); // warm
  expect(tenantHasOwnDatabase(9, now)).toBe(false);
  expect(reads).toBe(2);
});

it("no lister installed (shared mode): every shop passes and nothing is read", () => {
  setTenantDatabaseIdLister(null);
  expect(tenantHasOwnDatabase(42, now)).toBe(true);
  expect(reads).toBe(0);
});

it("installing a new lister drops the cache", () => {
  expect(tenantHasOwnDatabase(5, now)).toBe(true);
  setTenantDatabaseIdLister(() => []);
  expect(tenantHasOwnDatabase(5, now)).toBe(false);
});
