/**
 * LIRA-415 T035 — `ChatGptToolService.debtors()` (list_debtors) on the real
 * schema, against the Debts page's own source `DebtService.getDebtors()`
 * (`DebtRepository.findAllDebtors`, ordered by the USD-equivalent balance).
 *
 * Written FIRST (rule 17): it must fail while `debtors` / `maskPhoneLast3`
 * are missing.
 *
 * Fixture (rate 89,000):
 *   c1 "Ali Hassan"  +961 3 123 456   owes $50
 *   c2 "ali hassan"  71 987 654       owes 8,900,000 LBP ($100 equivalent → first)
 *   c3 "Sara"        03111222         owes $10, has a 445,000 LBP credit
 *   c4 "Paid Up"     70000444         $30 charged then $30 repaid → owes nothing
 *   c5 "Credit Only" no phone         -$20 (the shop owes them) → not a debtor
 *   f1..f22 "Filler n" no phone       owes $n.25
 * Debtors: c2, c1, c3 and 22 fillers = 25 → top 20 shown, more_count 5.
 */
import type Database from "better-sqlite3";
import {
  installDebtItemTestDb,
  uninstallDebtItemTestDb,
  addClient,
} from "../../repositories/testHelpers/debtItemDb";
import {
  initFixedTenantContext,
  resetTenantContext,
} from "../../db/tenantContext";
import { resetDebtRepository } from "../../repositories/DebtRepository";
import { getDebtService, resetDebtService } from "../DebtService";
import { ChatGptToolService } from "../ChatGptToolService";
import { maskPhoneLast3 } from "../../utils/maskPhone";
import {
  listDebtorsInput,
  listDebtorsOutput,
} from "../../validators/chatgptTools";

let db: Database.Database;

function debt(clientId: number, usd: number, lbp = 0, type = "Sale Debt") {
  db.prepare(
    `INSERT INTO debt_ledger (tenant_id, client_id, transaction_type, amount_usd, amount_lbp, created_by)
     VALUES (1, ?, ?, ?, ?, 1)`,
  ).run(clientId, type, usd, lbp);
}

const PHONES: Record<number, string> = {
  1: "+961 3 123 456",
  2: "71 987 654",
  3: "03111222",
  4: "70000444",
};

function seed(): void {
  addClient(db, 1, "Ali Hassan", PHONES[1]!);
  addClient(db, 2, "ali hassan", PHONES[2]!);
  addClient(db, 3, "Sara", PHONES[3]!);
  addClient(db, 4, "Paid Up", PHONES[4]!);
  addClient(db, 5, "Credit Only", null);
  addClient(db, 6, "Never Owed", "76555666");
  debt(1, 50);
  debt(2, 0, 8_900_000);
  debt(3, 10);
  debt(3, 0, -445_000, "Repayment");
  debt(4, 30);
  debt(4, -30, 0, "Repayment");
  debt(5, -20, 0, "Repayment");
  for (let n = 1; n <= 22; n++) {
    addClient(db, 100 + n, `Filler ${n}`, null);
    debt(100 + n, n + 0.25);
  }
}

const READ_TABLES = [
  "debt_ledger",
  "clients",
  "exchange_rates",
  "transactions",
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
  resetDebtRepository();
  resetDebtService();
  seed();
});

afterEach(() => {
  resetDebtService();
  resetDebtRepository();
  resetTenantContext();
  uninstallDebtItemTestDb(db);
});

const svc = () => new ChatGptToolService();
const call = (input: Record<string, unknown> = {}) =>
  svc().debtors(listDebtorsInput.parse(input));

describe("LIRA-415 T035 — list_debtors matches the Debts page", () => {
  it("biggest first in the Debts page's own order, USD and LBP separate, top 20 + more_count", () => {
    const out = call();
    expect(listDebtorsOutput.safeParse(out).success).toBe(true);

    const pageOrder = getDebtService()
      .getDebtors()
      .filter((d) => d.total_debt_usd > 0.01 || d.total_debt_lbp > 0.5)
      .map((d) => d.id);
    expect(out.clients.map((c) => c.client_id)).toEqual(pageOrder.slice(0, 20));
    expect(out.clients).toHaveLength(20);
    expect(out.more_count).toBe(5);

    expect(out.clients[0]).toEqual({
      client_id: 2,
      name: "ali hassan",
      phone_last3: "654",
      owes: [{ currency: "LBP", amount: 8_900_000 }],
    });
    expect(out.clients[1]).toEqual({
      client_id: 1,
      name: "Ali Hassan",
      phone_last3: "456",
      owes: [{ currency: "USD", amount: 50 }],
    });
    // Order: c2 (100), c1 (50), Filler 22..5 (22.25..5.25) = 20 rows; Sara's
    // net $5 equivalent ($10 − 445,000 LBP) puts her 21st, as on the page.
    expect(out.clients.map((c) => c.client_id)).not.toContain(3);
  });

  it("total covers EVERY debtor (not just the 20 shown), per currency, owed amounts only", () => {
    const out = call();
    // USD: 50 (c1) + 10 (c3) + Σ(n + 0.25, n = 1..22) = 60 + 253 + 5.5 = 318.5
    // LBP: 8,900,000 (c2); c3's credit is not netted in.
    expect(out.total).toEqual([
      { currency: "USD", amount: 318.5 },
      { currency: "LBP", amount: 8_900_000 },
    ]);
  });

  it("the shop's own debt to a client (credit) and a settled client are not debtors", () => {
    const ids = call({ limit: 20 }).clients.map((c) => c.client_id);
    expect(ids).not.toContain(4);
    expect(ids).not.toContain(5);
  });

  it("limit narrows the list and more_count grows to match", () => {
    const out = call({ limit: 3 });
    expect(out.clients.map((c) => c.client_id)).toEqual([2, 1, 122]);
    expect(out.more_count).toBe(22);
  });

  it("name: case-insensitive contains, every match (duplicate names), phones partly hidden", () => {
    const out = call({ name: "ALI" });
    expect(out.clients.map((c) => [c.client_id, c.phone_last3])).toEqual([
      [2, "654"],
      [1, "456"],
    ]);
    expect(out.more_count).toBe(0);
    expect(out.total).toEqual([
      { currency: "USD", amount: 50 },
      { currency: "LBP", amount: 8_900_000 },
    ]);
  });

  it("name: a client whose balance is settled is listed as owing nothing", () => {
    const out = call({ name: "paid" });
    expect(out.clients).toEqual([
      { client_id: 4, name: "Paid Up", phone_last3: "444", owes: [] },
    ]);
    expect(out.total).toEqual([]);
  });

  it("name: Sara owes USD only (her LBP credit is not shown as a debt)", () => {
    const out = call({ name: "sara" });
    expect(out.clients).toEqual([
      {
        client_id: 3,
        name: "Sara",
        phone_last3: "222",
        owes: [{ currency: "USD", amount: 10 }],
      },
    ]);
  });

  it("name: nobody matching → empty (the tool says they owe nothing)", () => {
    const out = call({ name: "Never Owed" });
    expect(out).toEqual({ total: [], clients: [], more_count: 0 });
  });

  it("no full phone number anywhere in the serialized output", () => {
    const json = JSON.stringify([
      call(),
      call({ name: "ali" }),
      call({ name: "sara" }),
      call({ name: "paid" }),
    ]);
    for (const phone of Object.values(PHONES)) {
      const digits = phone.replace(/\D/g, "");
      expect(json).not.toContain(digits);
      expect(json).not.toContain(digits.slice(-4));
      expect(json).not.toContain(phone);
    }
  });

  it("read-only: total_changes() and the read tables' row counts are unchanged", () => {
    const before = snapshot();
    call();
    call({ name: "ali" });
    expect(snapshot()).toEqual(before);
  });
});

describe("LIRA-415 — maskPhoneLast3", () => {
  it.each([
    ["+961 3 123 456", "456"],
    ["71987654", "654"],
    ["03-111-222", "222"],
    ["1234", "234"],
  ])("%s → %s", (phone, last3) => {
    expect(maskPhoneLast3(phone)).toBe(last3);
  });

  it.each([[null], [undefined], [""], ["12"], ["123"], ["abc"]])(
    "%p → null (too short to hide anything)",
    (phone) => {
      expect(maskPhoneLast3(phone)).toBeNull();
    },
  );
});
