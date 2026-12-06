/**
 * LIRA-412 (T022) — Partners settle-by-day "Extra": the payer pays MORE
 * than owed (owner decision 2026-12-06).
 *
 *   (a) PARTNER payer (the partner owes the shop): the days close at what
 *       was owed and the extra is shop income — `extra_*` on the
 *       PARTNER_SETTLEMENT transaction (counted by `extraChargeProfit`), not
 *       a partner credit on the account.
 *   (b) SHOP payer (the shop owes the partner): the days close at what was
 *       owed and the extra is a books-only "Extra paid" expense linked to
 *       the settlement's anchor partner_ledger row (`is_auto`, rule 26).
 *
 * Reversal owner (rule 20): the settlement's void / refund
 * (`_reversePartnerSettlementLedger` for the ledger and coverage, the
 * ACTIVE-row rule / REFUND negation for the stamp, and
 * `_cascadeExpenseSiblingVoid` for the expense). Create + reverse nets to
 * 0 per currency on drawers, partner balance, profit, extras and expenses.
 *
 * Rule 17: written before the implementation; the first run's failures are
 * recorded in the LIRA-412 hand-off report.
 */
import Database from "better-sqlite3";
import {
  initFixedTenantContext,
  resetTenantContext,
  runWithTenant,
} from "../../db/tenantContext";
import { buildDb, drawerTotals, fundDrawer } from "../testHelpers/omtAccountDb";
import {
  PartnerSettlementRepository,
  resetPartnerSettlementRepository,
} from "../PartnerSettlementRepository";
import { PartnerRepository, resetPartnerRepository } from "../PartnerRepository";
import {
  getTransactionRepository,
  resetTransactionRepository,
} from "../TransactionRepository";
import { resetSettingsRepository } from "../SettingsRepository";
import { resetSettingsService } from "../../services/SettingsService";
import { PartnerService } from "../../services/PartnerService";
import { buildDaySelections } from "../../utils/settleDaySelections";
import {
  partnerSettleDaysSchema,
  type PartnerSettleDaysInput,
} from "../../validators/partner";

const UTC = { clientTzOffsetMinutes: 0 };
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

let db: Database.Database;
let service: PartnerService;
let partnerRepo: PartnerRepository;
let partnerId: number;

const run = <T>(fn: () => T): T => runWithTenant(1, fn, UTC);
const pair = (sql: string, ...args: unknown[]) => {
  const r = db.prepare(sql).get(...args) as { usd: number | null; lbp: number | null };
  return { usd: r6(r.usd ?? 0), lbp: r6(r.lbp ?? 0) };
};

beforeEach(() => {
  resetTransactionRepository();
  resetPartnerRepository();
  resetPartnerSettlementRepository();
  resetSettingsRepository();
  resetSettingsService();
  db = buildDb();
  (globalThis as Record<string, unknown>).__LIRATEK_TEST_DB__ = db;
  initFixedTenantContext(1);
  partnerRepo = new PartnerRepository();
  service = new PartnerService(partnerRepo, new PartnerSettlementRepository());
  fundDrawer(db, "General", "USD", 10_000);
  fundDrawer(db, "General", "LBP", 900_000_000);
  partnerId = run(() => partnerRepo.create({ name: "Karim" }).id);
});

afterEach(() => {
  resetTenantContext();
  resetTransactionRepository();
  resetPartnerRepository();
  resetPartnerSettlementRepository();
  resetSettingsRepository();
  resetSettingsService();
  db.close();
});

function ledgerRow(
  type: string,
  direction: "DEBIT" | "CREDIT",
  amount: number,
  currency: "USD" | "LBP",
  at: string,
  refId: number,
): void {
  db.prepare(
    `INSERT INTO partner_ledger
       (tenant_id, partner_id, transaction_type, reference_table, reference_id, amount, currency, direction, created_at)
     VALUES (1, ?, ?, 'financial_services', ?, ?, ?, ?, ?)`,
  ).run(partnerId, type, refId, amount, currency, direction, at);
}

function snapshot() {
  const bal = run(() => service.getPartnerBalance(partnerId));
  return {
    drawers: drawerTotals(db),
    balance: { usd: r6(bal.usd), lbp: r6(bal.lbp) },
    profit: pair(
      `SELECT SUM(profit_usd) AS usd, SUM(profit_lbp) AS lbp FROM transactions WHERE status = 'ACTIVE'`,
    ),
    extra: pair(
      `SELECT SUM(extra_usd) AS usd, SUM(extra_lbp) AS lbp FROM transactions WHERE status = 'ACTIVE'`,
    ),
    expenses: pair(
      `SELECT SUM(amount_usd) AS usd, SUM(amount_lbp) AS lbp FROM expenses
        WHERE status != 'voided' AND COALESCE(is_refunded, 0) = 0`,
    ),
    coverage: (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM partner_settlement_coverage WHERE is_reversed = 0`,
        )
        .get() as { n: number }
    ).n,
    open: run(() => service.getSettleOpenRows(partnerId)).length,
  };
}

function counts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of ["partner_ledger", "transactions", "payments", "expenses"]) {
    out[t] = (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  }
  return out;
}

/** The by-day request, built the way the sheet builds it, then parsed by
 *  the core schema (Zod strips any key it does not know — rule 23). */
function daysRequest(
  day: string,
  currency: "USD" | "LBP",
  section: Record<string, unknown>,
): PartnerSettleDaysInput {
  const sel = buildDaySelections(run(() => service.getSettleOpenRows(partnerId)), {
    pickedDays: [day],
    untickedRows: new Set(),
  });
  return partnerSettleDaysSchema.parse({
    partnerId,
    selections: sel.selections.map((s) => s.id),
    include_account_credits: true,
    credit_used: sel.credit_used,
    expected_owed: sel.expected_owed,
    per_currency: { [currency]: section },
  });
}

function settle(req: PartnerSettleDaysInput): number {
  const res = run(() => service.settleDays({ ...req, userId: 1 }));
  if (!res.success) throw new Error(res.error);
  return res.id!;
}

const cash = (currency_code: "USD" | "LBP", amount: number) => ({
  method: "CASH",
  currency_code,
  amount,
});

function anchorOf(txnId: number): number {
  return (
    db.prepare(`SELECT source_id FROM transactions WHERE id = ?`).get(txnId) as {
      source_id: number;
    }
  ).source_id;
}

function linkedExpenses(anchor: number) {
  return db
    .prepare(
      `SELECT id, category, amount_usd, amount_lbp, is_refunded FROM expenses
        WHERE source_ref_table = 'partner_ledger' AND source_ref_id = ?`,
    )
    .all(anchor) as Array<{
    id: number;
    category: string;
    amount_usd: number;
    amount_lbp: number;
    is_refunded: number;
  }>;
}

function expectNetZero(
  before: ReturnType<typeof snapshot>,
  after: ReturnType<typeof snapshot>,
): void {
  expect(after).toEqual(before);
}

// ── (b) SHOP payer ─────────────────────────────────────────────────────────

describe("LIRA-412 — partner settle Extra, SHOP payer (USD)", () => {
  beforeEach(() => {
    ledgerRow("THROUGH_OMT_SEND", "CREDIT", 300, "USD", "2026-10-20 10:00:00", 9001);
  });

  const shopPays = (money: number, extra: number) =>
    daysRequest("2026-10-20", "USD", {
      payer: "SHOP",
      payments: [cash("USD", money)],
      extra,
    });

  it("shop owes $300, pays $302 with Extra $2 → balance 0, day closed, drawer −302, books-only 'Extra paid' $2 (is_auto)", () => {
    const before = snapshot();
    expect(before.balance.usd).toBe(-300);
    const txnId = settle(shopPays(302, 2));
    const after = snapshot();

    expect(r6(after.drawers.usd - before.drawers.usd)).toBe(-302);
    expect(after.balance.usd).toBe(0);
    expect(after.open).toBe(0);
    expect(r6(after.extra.usd - before.extra.usd)).toBe(0);
    expect(r6(after.profit.usd - before.profit.usd)).toBe(0);
    expect(r6(after.expenses.usd - before.expenses.usd)).toBe(2);
    const exp = linkedExpenses(anchorOf(txnId));
    expect(exp).toHaveLength(1);
    expect(exp[0].category).toBe("Extra paid");
    expect(r6(exp[0].amount_usd)).toBe(2);
    const meta = JSON.parse(
      (
        db
          .prepare(
            `SELECT metadata_json FROM transactions WHERE source_table = 'expenses' AND source_id = ?`,
          )
          .get(exp[0].id) as { metadata_json: string }
      ).metadata_json,
    ) as { is_auto?: boolean };
    expect(meta.is_auto).toBe(true);
    const expPayments = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM payments p JOIN transactions t ON t.id = p.transaction_id
            WHERE t.source_table = 'expenses' AND t.source_id = ?`,
        )
        .get(exp[0].id) as { n: number }
    ).n;
    expect(expPayments).toBe(0);
  });

  it("void nets every ledger to 0 and voids the expense", () => {
    const before = snapshot();
    const txnId = settle(shopPays(302, 2));
    run(() => getTransactionRepository().voidTransaction(txnId, 1));
    expectNetZero(before, snapshot());
    expect(linkedExpenses(anchorOf(txnId))[0].is_refunded).toBe(1);
  });

  it("refund nets every ledger to 0", () => {
    const before = snapshot();
    const txnId = settle(shopPays(302, 2));
    run(() => getTransactionRepository().refundTransaction(txnId, 1));
    expectNetZero(before, snapshot());
  });

  it("refuses money below owed + extra: nothing written", () => {
    const c = counts();
    expect(() => settle(shopPays(301, 2))).toThrow(/extra/i);
    expect(counts()).toEqual(c);
  });

  it("refuses when the owner turned extras off", () => {
    db.prepare(
      `INSERT OR REPLACE INTO system_settings (tenant_id, key_name, value) VALUES (1, 'allow_payment_extra', 'disabled')`,
    ).run();
    resetSettingsRepository();
    resetSettingsService();
    const c = counts();
    expect(() => settle(shopPays(302, 2))).toThrow("Extras are turned off in Settings.");
    expect(counts()).toEqual(c);
  });
});

// ── (a) PARTNER payer ──────────────────────────────────────────────────────

describe("LIRA-412 — partner settle Extra, PARTNER payer (LBP)", () => {
  beforeEach(() => {
    ledgerRow("FOR_OMT_SEND", "DEBIT", 900_000, "LBP", "2026-10-21 10:00:00", 9101);
  });

  const partnerPays = (money: number, extra: number) =>
    daysRequest("2026-10-21", "LBP", {
      payer: "PARTNER",
      payments: [cash("LBP", money)],
      extra,
    });

  it("partner owes 900,000, pays 905,000 with Extra 5,000 → balance 0, +5,000 extra income on the settlement, no expense", () => {
    const before = snapshot();
    expect(before.balance.lbp).toBe(900_000);
    const txnId = settle(partnerPays(905_000, 5_000));
    const after = snapshot();

    expect(after.drawers.lbp - before.drawers.lbp).toBe(905_000);
    expect(after.balance.lbp).toBe(0);
    expect(after.open).toBe(0);
    expect(after.extra.lbp - before.extra.lbp).toBe(5_000);
    expect(after.profit.lbp - before.profit.lbp).toBe(0);
    expect(after.expenses).toEqual(before.expenses);
    const txn = db
      .prepare(`SELECT extra_usd, extra_lbp FROM transactions WHERE id = ?`)
      .get(txnId) as { extra_usd: number; extra_lbp: number };
    expect(txn).toEqual({ extra_usd: 0, extra_lbp: 5_000 });
  });

  it("void nets every ledger to 0", () => {
    const before = snapshot();
    const txnId = settle(partnerPays(905_000, 5_000));
    run(() => getTransactionRepository().voidTransaction(txnId, 1));
    expectNetZero(before, snapshot());
  });

  it("refund nets every ledger to 0 (the REFUND row gives the extra back)", () => {
    const before = snapshot();
    const txnId = settle(partnerPays(905_000, 5_000));
    run(() => getTransactionRepository().refundTransaction(txnId, 1));
    expectNetZero(before, snapshot());
  });

  it("the server refuses Extra 460,000 LBP past the schema (cap 450,000): nothing written", () => {
    const req = partnerPays(900_000, 0);
    req.per_currency.LBP = {
      ...req.per_currency.LBP!,
      payments: [cash("LBP", 1_360_000)],
      extra: 460_000,
    } as typeof req.per_currency.LBP;
    const c = counts();
    expect(() => settle(req)).toThrow(/450,000/);
    expect(counts()).toEqual(c);
  });
});

describe("LIRA-412 — partner settle Extra schema", () => {
  const raw = (section: Record<string, unknown>, currency: "USD" | "LBP" = "USD") => ({
    partnerId: 1,
    selections: [1],
    expected_owed: { usd: 100, lbp: 0 },
    per_currency: {
      [currency]: { payer: "SHOP", payments: [cash(currency, 100)], ...section },
    },
  });

  it("keeps Extra $5, refuses $5.01 and 450,001 LBP", () => {
    const ok = partnerSettleDaysSchema.safeParse(raw({ extra: 5 }));
    expect(ok.success).toBe(true);
    expect(
      (ok as { data: { per_currency: { USD: { extra?: number } } } }).data
        .per_currency.USD.extra,
    ).toBe(5);
    expect(partnerSettleDaysSchema.safeParse(raw({ extra: 5.01 })).success).toBe(false);
    expect(
      partnerSettleDaysSchema.safeParse(raw({ extra: 450_001 }, "LBP")).success,
    ).toBe(false);
  });

  it("refuses Extra with Forgive in the same section", () => {
    expect(
      partnerSettleDaysSchema.safeParse(raw({ extra: 1, forgive: { amount: 1 } }))
        .success,
    ).toBe(false);
  });
});
