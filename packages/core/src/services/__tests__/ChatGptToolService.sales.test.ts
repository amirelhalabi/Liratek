/**
 * LIRA-415 T032 — `ChatGptToolService.salesSummary()` (get_sales_summary) on
 * the real schema (create_db.sql), against the Transactions page's own
 * Summary view: `TransactionSummaryService.summarize({ group_by: "type",
 * day_from: day, day_to: day })` for the same day in the same tenant.
 *
 * Written FIRST (rule 17): it must fail while `salesSummary` is missing.
 *
 * Fixture, all on 2026-11-10 unless noted:
 *   A  sale $100
 *   B  sale $40, refunded whole (REFUND row the same day)
 *   F  OMT send 900,000 LBP
 *   E  manual expense $20
 *   K  drawer checkpoint (-$3 / +50,000 LBP over/short: counted, never volume)
 *   X  sale $999 on 2026-11-09 (another day: never counted)
 */
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import {
  installDebtItemTestDb,
  uninstallDebtItemTestDb,
} from "../../repositories/testHelpers/debtItemDb";
import {
  initFixedTenantContext,
  resetTenantContext,
} from "../../db/tenantContext";
import { resetTransactionRepository } from "../../repositories/TransactionRepository";
import { resetTransactionSummaryRepository } from "../../repositories/TransactionSummaryRepository";
import {
  getTransactionSummaryService,
  resetTransactionSummaryService,
} from "../TransactionSummaryService";
import { ChatGptToolService } from "../ChatGptToolService";
import {
  SUMMARY_MODULE_LABELS,
  type SummaryModuleKey,
} from "../../utils/transactionListFilter";
import { SALES_KIND_LABELS_AR } from "../chatgptTools/sales";
import {
  salesSummaryOutput,
  type SalesSummaryOutput,
} from "../../validators/chatgptTools";
import { transactionSummarySchema } from "../../validators/transactionSummary";

const DAY = "2026-11-10";
let db: Database.Database;

function insert(sql: string, ...params: unknown[]): number {
  return Number(db.prepare(sql).run(...params).lastInsertRowid);
}

function txn(o: {
  type: string;
  amount_usd: number;
  amount_lbp?: number;
  source_table?: string;
  source_id?: number;
  reverses_id?: number | null;
  at: string;
}): number {
  return insert(
    `INSERT INTO transactions (tenant_id, type, status, source_table, source_id, user_id,
       amount_usd, amount_lbp, reverses_id, summary, created_at)
     VALUES (1, ?, 'ACTIVE', ?, ?, 1, ?, ?, ?, ?, ?)`,
    o.type,
    o.source_table ?? "x",
    o.source_id ?? 0,
    o.amount_usd,
    o.amount_lbp ?? 0,
    o.reverses_id ?? null,
    o.type,
    o.at,
  );
}

function sale(amount: number, at: string): number {
  const saleId = insert(
    `INSERT INTO sales (tenant_id, status) VALUES (1, 'completed')`,
  );
  return txn({
    type: "SALE",
    source_table: "sales",
    source_id: saleId,
    amount_usd: amount,
    at,
  });
}

function seed(): void {
  sale(100, `${DAY} 10:00:00`);
  const b = sale(40, `${DAY} 11:00:00`);
  const bSale = (
    db.prepare(`SELECT source_id FROM transactions WHERE id = ?`).get(b) as {
      source_id: number;
    }
  ).source_id;
  txn({
    type: "REFUND",
    source_table: "sales",
    source_id: bSale,
    amount_usd: -40,
    reverses_id: b,
    at: `${DAY} 12:00:00`,
  });
  txn({
    type: "FINANCIAL_SERVICE",
    source_table: "financial_services",
    source_id: 1,
    amount_usd: 0,
    amount_lbp: 900_000,
    at: `${DAY} 13:00:00`,
  });
  txn({
    type: "EXPENSE",
    source_table: "expenses",
    source_id: 1,
    amount_usd: 20,
    at: `${DAY} 14:00:00`,
  });
  txn({
    type: "CHECKPOINT",
    source_table: "daily_closings",
    source_id: 1,
    amount_usd: -3,
    amount_lbp: 50_000,
    at: `${DAY} 15:00:00`,
  });
  sale(999, "2026-11-09 10:00:00");
}

const READ_TABLES = [
  "transactions",
  "sales",
  "sale_items",
  "payments",
  "exchange_rates",
] as const;

function snapshot(): Record<string, number> {
  const out: Record<string, number> = {
    total_changes: (
      db.prepare(`SELECT total_changes() AS n`).get() as { n: number }
    ).n,
  };
  for (const t of READ_TABLES) {
    out[t] = (
      db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }
    ).n;
  }
  return out;
}

beforeEach(() => {
  db = installDebtItemTestDb();
  initFixedTenantContext(1);
  resetTransactionRepository();
  resetTransactionSummaryRepository();
  resetTransactionSummaryService();
  seed();
});

afterEach(() => {
  resetTransactionSummaryService();
  resetTransactionSummaryRepository();
  resetTransactionRepository();
  resetTenantContext();
  uninstallDebtItemTestDb(db);
});

const svc = () => new ChatGptToolService();

/** The page's own Summary for the day (the source of truth). */
const pageSummary = () =>
  getTransactionSummaryService().summarize(
    transactionSummarySchema.parse({
      group_by: "type",
      day_from: DAY,
      day_to: DAY,
    }),
  );

/** One line per currency whose volume is not zero, carrying the row's count. */
function perCurrency(
  count: number,
  usd: number,
  lbp: number,
): Array<{ currency: "USD" | "LBP"; total: number; count: number }> {
  const out: Array<{ currency: "USD" | "LBP"; total: number; count: number }> =
    [];
  if (usd !== 0) out.push({ currency: "USD", total: usd, count });
  if (lbp !== 0) out.push({ currency: "LBP", total: lbp, count });
  return out;
}

describe("LIRA-415 T032 — get_sales_summary equals the Transactions Summary", () => {
  it("totals per currency, count and by_kind equal summarize() for the same day", () => {
    const page = pageSummary();
    const out = svc().salesSummary({ day: DAY, today: DAY, locale: "en" });

    expect(salesSummaryOutput.safeParse(out).success).toBe(true);
    expect(out.day).toBe(DAY);
    expect(out.note).toBeUndefined();
    expect(out.count).toBe(page.total.count);
    expect(out.currencies).toEqual(
      perCurrency(page.total.count, page.total.volume_usd, page.total.volume_lbp),
    );
    const expectedKinds = page.rows.flatMap((r) =>
      perCurrency(r.count, r.volume_usd, r.volume_lbp).map((c) => ({
        kind_label: SUMMARY_MODULE_LABELS[r.key as SummaryModuleKey] ?? r.key,
        ...c,
      })),
    );
    expect(out.by_kind).toEqual(expectedKinds);

    // Hand-checked anchors: the refunded $40 sale and the other day's $999
    // are not in the sales line; the checkpoint counts but adds nothing.
    expect(out.by_kind).toContainEqual({
      kind_label: "Sales",
      currency: "USD",
      total: 100,
      count: 1,
    });
    expect(JSON.stringify(out)).not.toContain("999");
  });

  it("refunds equal the Summary's refunded originals left out of the totals (never counted twice)", () => {
    const page = pageSummary();
    const out = svc().salesSummary({ day: DAY, today: DAY, locale: "en" });
    expect(page.refunded).toEqual({ count: 1, volume_usd: 40, volume_lbp: 0 });
    expect(out.refunds).toEqual(
      perCurrency(
        page.refunded!.count,
        page.refunded!.volume_usd,
        page.refunded!.volume_lbp,
      ),
    );
    expect(out.refunds).toEqual([{ currency: "USD", total: 40, count: 1 }]);
  });

  it("no profit field exists anywhere in the answer", () => {
    const out = svc().salesSummary({ day: DAY, today: DAY, locale: "en" });
    expect(JSON.stringify(out)).not.toMatch(/profit|cost|margin/i);
  });

  it("a future day returns empty arrays and note no_data_yet (and reads nothing)", () => {
    const out = svc().salesSummary({
      day: "2026-11-11",
      today: DAY,
      locale: "en",
    });
    const expected: SalesSummaryOutput = {
      day: "2026-11-11",
      count: 0,
      currencies: [],
      by_kind: [],
      refunds: [],
      note: "no_data_yet",
    };
    expect(out).toEqual(expected);
  });

  it("a past day with nothing on it is empty WITHOUT a note (no sales, not an error)", () => {
    const out = svc().salesSummary({
      day: "2026-10-01",
      today: DAY,
      locale: "en",
    });
    expect(out).toEqual({
      day: "2026-10-01",
      count: 0,
      currencies: [],
      by_kind: [],
      refunds: [],
    });
  });

  it("kind labels follow the connection's locale (ar)", () => {
    const out = svc().salesSummary({ day: DAY, today: DAY, locale: "ar" });
    expect(out.by_kind).toContainEqual({
      kind_label: "المبيعات",
      currency: "USD",
      total: 100,
      count: 1,
    });
    expect(out.by_kind.map((k) => k.kind_label)).not.toContain("Sales");
  });

  it("read-only: total_changes() and the read tables' row counts are unchanged", () => {
    const before = snapshot();
    svc().salesSummary({ day: DAY, today: DAY, locale: "en" });
    svc().salesSummary({ day: DAY, today: DAY, locale: "ar" });
    expect(snapshot()).toEqual(before);
  });
});

describe("LIRA-415 — the kind labels are the Summary page's own words (guarded copy)", () => {
  const uiModules = (locale: "en" | "ar"): Record<string, string> =>
    (
      JSON.parse(
        fs.readFileSync(
          path.join(
            __dirname,
            `../../../../ui/src/i18n/locales/${locale}/audit.json`,
          ),
          "utf8",
        ),
      ) as { summary: { modules: Record<string, string> } }
    ).summary.modules;

  it("English = SUMMARY_MODULE_LABELS = the page's en audit.json summary.modules", () => {
    expect({ ...SUMMARY_MODULE_LABELS }).toEqual(uiModules("en"));
  });

  it("Arabic = the page's ar audit.json summary.modules, key for key", () => {
    expect({ ...SALES_KIND_LABELS_AR }).toEqual(uiModules("ar"));
  });
});
