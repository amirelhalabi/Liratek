/**
 * E2E: LIRA-119 (PFT-3b) — financial services "for partner": every
 * provider × direction books the partner ledger + drawers per the
 * owner-validated catalog, and void nets everything to 0.
 *
 * Model (docs/plans/done_plans/PARTNER_FOR_TRANSACTIONS_PLAN.md, "⭐ VALIDATED FLOW
 * CATALOG"): a FOR-partner financial service has NO walk-in customer — no
 * counter cash-in, no payout, no client debt, no supplier auto-record.
 *   SEND  → partner OWES the shop (partner_ledger DEBIT):
 *     - OMT/WHISH (the shop's OWN system) — LIRA-258 / owner decision D1
 *       (2026-10-06): obligations only. Partner owes amount+fee
 *       (FOR_OMT_SEND / FOR_WHISH_SEND DEBIT), the system supplier gets a
 *       TOP_UP +(amount+fee), NO drawer moves, and any OUT payment leg is
 *       rejected ("A partner OMT/Whish SEND has no payment legs").
 *     - OMT_APP/WHISH_APP: the transfer leaves the app's OWN drawer by the
 *       amount (owner rule 2026-12-12; any other drawer is refused);
 *       partner owes amount + fee.
 *     - BINANCE: Binance drawer −USDT; partner owes the USD sell price
 *       (amount + fee) — partner debt is USD, never USDT.
 *     - iPick/Katsh (cost/price): provider drawer −cost; partner owes the
 *       SELLING price (margin immediate).
 *   RECEIVE → shop OWES the partner (partner_ledger CREDIT):
 *     - the service's own drawer INCREASES by the received amount;
 *     - OMT/WHISH: credit = full amount (no fee);
 *     - OMT_APP: credit = full amount — OMT_APP RECEIVE takes NO fee "for
 *       now" (D1, OWNER_NOTES_2026-09-21.md §2b case #5); the repository
 *       hard-rejects a nonzero commission/feePayments on this combination
 *       instead of silently booking one;
 *     - WHISH_APP: credit = amount − fee (fee optional, unchanged by D1);
 *     - BINANCE: drawer +USDT, credit = (amount − fee) in USD.
 *
 * Rule 15: every case uses its OWN fresh partner (identity by returned id)
 * and asserts DELTAS on getBalance + named drawers, never row position.
 *
 * Rule 17 (failing-first) — each case carries a discriminator that FAILS on
 * the pre-PFT-3b code (which ran the legacy walk-in dispatch + a collapsed
 * OMT/WHISH auto-record for FOR rows):
 *   - OMT/WHISH SEND: the system drawer delta (old code credited
 *     OMT_System/Whish_System +amount+fee; new leaves it untouched) and, since
 *     LIRA-258, the OMT supplier delta (+amount+fee) with no OUT leg sent —
 *     the pre-LIRA-258 code debited OMT_System by the disbursement and booked
 *     no supplier TOP_UP.
 *   - OMT_APP/WHISH_APP SEND: transaction_type (old: FOR_OMT_SEND /
 *     FOR_WHISH_SEND) + the app drawer delta (old wallet block debited it).
 *   - BINANCE: the partner USD balance (old booked USDT → usd delta 0) +
 *     transaction_type (old: FOR_WHISH_SEND).
 *   - RECEIVE (all): drawer sign (old DECREASED the system drawer to pay a
 *     customer out) + transaction_type.
 *   - iPick/Katsh: transaction_type (old: FOR_WHISH_SEND) + General delta
 *     (old credited the customer "price inflow" to General).
 *   - reject: old code ACCEPTED customer IN legs in FOR mode.
 */

import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

test.describe.configure({ retries: 0 });

type LedgerEntry = {
  transaction_type: string | null;
  amount: number;
  currency: string;
  direction: "DEBIT" | "CREDIT";
  notes: string | null;
};

type SupplierRow = { id: number; provider: string | null };
type SupplierBalanceRow = {
  supplier_id: number;
  total_usd: number;
  total_lbp: number;
};

type Api = {
  api: {
    suppliers: {
      list: (search?: string, includeInactive?: boolean) => Promise<SupplierRow[]>;
      getBalances: (includeInactive?: boolean) => Promise<SupplierBalanceRow[]>;
    };
    partners: {
      create: (d: { name: string; phone?: string }) => Promise<{
        success: boolean;
        data?: { id: number };
        error?: string;
      }>;
      getBalance: (id: number) => Promise<{ usd: number; lbp: number }>;
      getLedger: (id: number) => Promise<{ entries: LedgerEntry[] }>;
    };
    omt: {
      addTransaction: (
        d: unknown,
      ) => Promise<{ success: boolean; id?: number; error?: string }>;
    };
    recharge: {
      getDrawerBalances: () => Promise<
        Array<{
          name: string;
          usdBalance: number;
          lbpBalance: number;
          usdtBalance: number;
        }>
      >;
    };
    transactions: {
      getRecent: (n: number) => Promise<
        Array<{
          id: number;
          type: string;
          summary: string | null;
          client_name: string | null;
        }>
      >;
      void: (id: number) => Promise<{ success: boolean; error?: string }>;
    };
  };
};

type Snapshot = {
  bal: { usd: number; lbp: number };
  drawers: Record<string, { usd: number; lbp: number; usdt: number }>;
  /** Supplier USD balance keyed by `provider` (identity, never row position;
   *  includeInactive because the seeded Whish supplier is inactive). */
  suppliers: Record<string, number>;
};

async function snapshot(page: Page, partnerId: number): Promise<Snapshot> {
  return page.evaluate(async (id) => {
    const w = window as unknown as Api;
    const bal = await w.api.partners.getBalance(id);
    const rows = await w.api.recharge.getDrawerBalances();
    const drawers: Snapshot["drawers"] = {};
    for (const r of rows) {
      drawers[r.name] = {
        usd: r.usdBalance ?? 0,
        lbp: r.lbpBalance ?? 0,
        usdt: r.usdtBalance ?? 0,
      };
    }
    const supplierRows = await w.api.suppliers.list("", true);
    const balances = await w.api.suppliers.getBalances(true);
    const suppliers: Snapshot["suppliers"] = {};
    for (const s of supplierRows) {
      // First match wins — same resolution as every other spec's `.find`.
      if (!s.provider || s.provider in suppliers) continue;
      suppliers[s.provider] =
        balances.find((b) => b.supplier_id === s.id)?.total_usd ?? 0;
    }
    return { bal: { usd: bal.usd, lbp: bal.lbp }, drawers, suppliers };
  }, partnerId);
}

function supplierUsd(s: Snapshot, provider: string): number {
  return s.suppliers[provider] ?? 0;
}

function drawerVal(
  s: Snapshot,
  name: string,
  field: "usd" | "lbp" | "usdt",
): number {
  return s.drawers[name]?.[field] ?? 0;
}

async function createPartner(page: Page, label: string): Promise<number> {
  return page.evaluate(async (l) => {
    const w = window as unknown as Api;
    const c = await w.api.partners.create({
      name: `${l} ${Date.now()}`,
      phone: `${Date.now()}`.slice(-8),
    });
    if (!c.success || !c.data) throw new Error(c.error ?? "create failed");
    return c.data.id;
  }, label);
}

type Case = {
  label: string;
  payload: Record<string, unknown>;
  match: string; // unique summary substring for identity matching
  type: string; // expected partner_ledger transaction_type
  direction: "DEBIT" | "CREDIT";
  balDelta: { usd: number; lbp: number };
  // named drawer deltas to assert (0-deltas are the failing-first
  // discriminators against the legacy dispatch)
  drawerChecks: Array<{
    name: string;
    field: "usd" | "lbp" | "usdt";
    delta: number;
  }>;
  /** Supplier USD balance deltas, by supplier `provider` (LIRA-258). */
  supplierChecks?: Array<{ provider: string; delta: number }>;
};

const CASES: Case[] = [
  {
    // LIRA-258: FOR OMT/WHISH SEND books obligations only
    label:
      "OMT SEND 100.11 + fee 3 (no legs) → partner owes 103.11, OMT supplier +103.11, no drawer moves",
    payload: {
      provider: "OMT",
      serviceType: "SEND",
      amount: 100.11,
      currency: "USD",
      omtServiceType: "INTRA",
      omtFee: 3,
      // Owner decision D1 (2026-10-06): the shop disburses nothing at the
      // counter — the Services page sends an empty leg list.
      payments: [],
    },
    match: "100.11",
    type: "FOR_OMT_SEND",
    direction: "DEBIT",
    balDelta: { usd: 103.11, lbp: 0 },
    drawerChecks: [
      // No drawer moves: the send runs on the shop's OWN OMT account, so the
      // shop now owes OMT (supplier TOP_UP) and the partner owes the shop.
      // Pre-LIRA-258 this debited OMT_System −103.11.
      { name: "OMT_System", field: "usd", delta: 0 },
      { name: "General", field: "usd", delta: 0 },
    ],
    supplierChecks: [{ provider: "OMT", delta: 103.11 }],
  },
  {
    label: "OMT RECEIVE 80.12 → OMT_System +80.12, shop owes full (no fee)",
    payload: {
      provider: "OMT",
      serviceType: "RECEIVE",
      amount: 80.12,
      currency: "USD",
    },
    match: "80.12",
    type: "FOR_OMT_RECEIVE",
    direction: "CREDIT",
    balDelta: { usd: -80.12, lbp: 0 },
    drawerChecks: [
      // Owner decision #6: a FOR-partner RECEIVE moves NO drawer at
      // transaction time. The partner's customer dealt with the PARTNER's
      // counter, so no banknotes crossed this shop's — the obligations are
      // the whole event (provider owes the shop; the shop owes the partner,
      // paid at settlement). Under the float model this credited the system
      // drawer by the full amount, which is what this pair now guards against.
      { name: "OMT_System", field: "usd", delta: 0 },
      { name: "General", field: "usd", delta: 0 },
    ],
  },
  {
    // Owner rule 2026-12-12: an app send always leaves the app's own drawer
    // by the amount; the partner owes amount + fee. (Before: Cash legs.)
    label: "OMT App SEND: 20.33 out of OMT_App → FOR_OMT_APP_SEND 22.33",
    payload: {
      provider: "OMT_APP",
      serviceType: "SEND",
      amount: 20.33,
      currency: "USD",
      commission: 2,
      payments: [
        {
          method: "OMT",
          currencyCode: "USD",
          amount: 20.33,
          direction: "OUT",
        },
      ],
    },
    match: "20.33",
    // Failing-first: legacy auto-record typed this FOR_OMT_SEND.
    type: "FOR_OMT_APP_SEND",
    direction: "DEBIT",
    balDelta: { usd: 22.33, lbp: 0 },
    drawerChecks: [
      { name: "OMT_App", field: "usd", delta: -20.33 },
      { name: "General", field: "usd", delta: 0 },
    ],
  },
  {
    // D1 (OWNER_NOTES_2026-09-21.md §2b case #5, 2026-09-23): OMT App
    // RECEIVE takes NO fee "for now" — `commission` is omitted here (a
    // nonzero one is hard-rejected, see the dedicated guard test below).
    // With fee=0, `creditAmount = amountAbs - fee` (the FOR-partner RECEIVE
    // branch, FinancialServiceRepository.ts ~:2793) collapses to the full
    // amount — the shop owes the partner everything, same as the OMT/WHISH
    // system RECEIVE cases above. OLD -> NEW: owed 28.34 (netting a $2 fee)
    // -> owed the full 30.34.
    label: "OMT App RECEIVE 30.34 (no fee) → OMT_App +30.34, owes full 30.34",
    payload: {
      provider: "OMT_APP",
      serviceType: "RECEIVE",
      amount: 30.34,
      currency: "USD",
    },
    match: "30.34",
    type: "FOR_OMT_APP_RECEIVE",
    direction: "CREDIT",
    balDelta: { usd: -30.34, lbp: 0 },
    drawerChecks: [
      { name: "OMT_App", field: "usd", delta: 30.34 },
      { name: "General", field: "usd", delta: 0 },
    ],
  },
  {
    label: "Whish App SEND: 25.44 out of Whish_App → FOR_WHISH_APP_SEND 26.44",
    payload: {
      provider: "WHISH_APP",
      serviceType: "SEND",
      amount: 25.44,
      currency: "USD",
      commission: 1,
      payments: [
        {
          method: "WHISH",
          currencyCode: "USD",
          amount: 25.44,
          direction: "OUT",
        },
      ],
    },
    match: "25.44",
    type: "FOR_WHISH_APP_SEND",
    direction: "DEBIT",
    balDelta: { usd: 26.44, lbp: 0 },
    drawerChecks: [
      { name: "Whish_App", field: "usd", delta: -25.44 },
      { name: "General", field: "usd", delta: 0 },
    ],
  },
  {
    label: "Whish App RECEIVE 35.45 (fee 1.5) → Whish_App +35.45, owes 33.95",
    payload: {
      provider: "WHISH_APP",
      serviceType: "RECEIVE",
      amount: 35.45,
      currency: "USD",
      commission: 1.5,
    },
    match: "35.45",
    type: "FOR_WHISH_APP_RECEIVE",
    direction: "CREDIT",
    balDelta: { usd: -33.95, lbp: 0 },
    drawerChecks: [
      { name: "Whish_App", field: "usd", delta: 35.45 },
      { name: "General", field: "usd", delta: 0 },
    ],
  },
  {
    label:
      "Binance SEND 60.55 USDT (fee 2) → drawer −60.55 USDT, owes 62.55 USD",
    payload: {
      provider: "BINANCE",
      serviceType: "SEND",
      amount: 60.55,
      currency: "USDT",
      commission: 2,
    },
    match: "60.55",
    // Failing-first: legacy typed this FOR_WHISH_SEND in USDT → usd delta 0.
    type: "FOR_BINANCE_SEND",
    direction: "DEBIT",
    balDelta: { usd: 62.55, lbp: 0 },
    drawerChecks: [
      { name: "Binance", field: "usdt", delta: -60.55 },
      { name: "General", field: "usd", delta: 0 },
    ],
  },
  {
    label:
      "Binance RECEIVE 45.56 USDT (fee 1.5) → drawer +45.56, owes 44.06 USD",
    payload: {
      provider: "BINANCE",
      serviceType: "RECEIVE",
      amount: 45.56,
      currency: "USDT",
      commission: 1.5,
    },
    match: "45.56",
    type: "FOR_BINANCE_RECEIVE",
    direction: "CREDIT",
    balDelta: { usd: -44.06, lbp: 0 },
    drawerChecks: [
      { name: "Binance", field: "usdt", delta: 45.56 },
      { name: "General", field: "usd", delta: 0 },
    ],
  },
  {
    label: "iPick catalog SEND cost 90 / price 100.66 → partner owes price",
    payload: {
      provider: "iPick",
      serviceType: "SEND",
      amount: 100.66,
      currency: "USD",
      cost: 90,
      price: 100.66,
      // Owner ask 2026-07-14: the item detail must reach the partner ledger
      // notes (the Partners page Notes column showed "—" before).
      note: "alfa: 7.58 (Prepaid)",
    },
    match: "100.66",
    type: "FOR_IPICK",
    direction: "DEBIT",
    balDelta: { usd: 100.66, lbp: 0 },
    drawerChecks: [
      { name: "iPick", field: "usd", delta: -90 },
      // Failing-first: legacy price-inflow credited General +price.
      { name: "General", field: "usd", delta: 0 },
    ],
  },
  {
    label: "Katsh catalog SEND cost 45 / price 50.77 → partner owes price",
    payload: {
      provider: "Katsh",
      serviceType: "SEND",
      amount: 50.77,
      currency: "USD",
      cost: 45,
      price: 50.77,
    },
    match: "50.77",
    type: "FOR_KATSH",
    direction: "DEBIT",
    balDelta: { usd: 50.77, lbp: 0 },
    drawerChecks: [
      { name: "Katsh", field: "usd", delta: -45 },
      { name: "General", field: "usd", delta: 0 },
    ],
  },
];

test.describe("LIRA-119 — financial services for a partner (every provider × direction)", () => {
  for (const c of CASES) {
    test(c.label, async ({ appPage }) => {
      const partnerId = await createPartner(appPage, "L119");
      const before = await snapshot(appPage, partnerId);

      const res = await appPage.evaluate(
        async ({ payload, partnerId }) => {
          const w = window as unknown as Api;
          const r = await w.api.omt.addTransaction({
            ...payload,
            partnerId,
            partnerMode: "FOR",
          });
          const ledger = await w.api.partners.getLedger(partnerId);
          return {
            ok: r.success,
            error: r.error ?? null,
            entries: ledger.entries,
          };
        },
        { payload: c.payload, partnerId },
      );

      expect(res.error).toBeNull();
      expect(res.ok).toBe(true);

      // Identity: the fresh partner has EXACTLY one ledger row — ours.
      expect(res.entries).toHaveLength(1);
      expect(res.entries[0].transaction_type).toBe(c.type);
      expect(res.entries[0].direction).toBe(c.direction);
      // Owner ask 2026-07-14: the ledger row carries human detail — the item
      // label when the form sent one, else provider + direction.
      const expectedNote =
        (c.payload.note as string | undefined) ??
        `${c.payload.provider} ${c.payload.serviceType}`;
      expect(res.entries[0].notes ?? "").toContain(expectedNote);

      const afterCreate = await snapshot(appPage, partnerId);
      expect(afterCreate.bal.usd - before.bal.usd).toBeCloseTo(
        c.balDelta.usd,
        2,
      );
      expect(afterCreate.bal.lbp - before.bal.lbp).toBeCloseTo(
        c.balDelta.lbp,
        0,
      );
      for (const d of c.drawerChecks) {
        expect(
          drawerVal(afterCreate, d.name, d.field) -
            drawerVal(before, d.name, d.field),
          `${d.name}.${d.field} delta after create`,
        ).toBeCloseTo(d.delta, 2);
      }
      for (const sc of c.supplierChecks ?? []) {
        expect(
          supplierUsd(afterCreate, sc.provider) -
            supplierUsd(before, sc.provider),
          `${sc.provider} supplier usd delta after create`,
        ).toBeCloseTo(sc.delta, 2);
      }

      // Void (rule 20): partner ledger AND every touched drawer net to 0.
      // Also assert the owner-asked client label: the transactions table
      // shows the partner as "<name> [partner]" in the client column.
      const voided = await appPage.evaluate(async (match) => {
        const w = window as unknown as Api;
        const row = (await w.api.transactions.getRecent(100)).find(
          (t) =>
            t.type === "FINANCIAL_SERVICE" && (t.summary ?? "").includes(match),
        );
        const r = row
          ? await w.api.transactions.void(row.id)
          : { success: false, error: "txn not found" };
        return {
          ok: r.success,
          error: r.error ?? null,
          clientName: row?.client_name ?? null,
        };
      }, c.match);
      expect(voided.error).toBeNull();
      expect(voided.ok).toBe(true);
      expect(voided.clientName ?? "").toMatch(/ \[partner\]$/);

      const afterVoid = await snapshot(appPage, partnerId);
      expect(afterVoid.bal.usd - before.bal.usd).toBeCloseTo(0, 2);
      expect(afterVoid.bal.lbp - before.bal.lbp).toBeCloseTo(0, 0);
      for (const d of c.drawerChecks) {
        expect(
          drawerVal(afterVoid, d.name, d.field) -
            drawerVal(before, d.name, d.field),
          `${d.name}.${d.field} delta after void`,
        ).toBeCloseTo(0, 2);
      }
      for (const sc of c.supplierChecks ?? []) {
        expect(
          supplierUsd(afterVoid, sc.provider) -
            supplierUsd(before, sc.provider),
          `${sc.provider} supplier usd delta after void`,
        ).toBeCloseTo(0, 2);
      }
    });
  }

  // LIRA-258: FOR OMT/WHISH SEND books obligations only — so a disbursement
  // (OUT) leg on a FOR-partner OMT SEND is refused outright rather than
  // silently ignored or double-booked against a drawer. Nothing is written:
  // no partner row, no supplier TOP_UP, no drawer move.
  test("OMT SEND FOR a partner WITH an OUT disbursement leg is REJECTED — a partner OMT/Whish SEND has no payment legs", async ({
    appPage,
  }) => {
    const partnerId = await createPartner(appPage, "L119noLeg");
    const before = await snapshot(appPage, partnerId);

    const res = await appPage.evaluate(async (partnerId) => {
      const w = window as unknown as Api;
      const r = await w.api.omt.addTransaction({
        provider: "OMT",
        serviceType: "SEND",
        amount: 41.17,
        currency: "USD",
        omtServiceType: "INTRA",
        omtFee: 1,
        partnerId,
        partnerMode: "FOR",
        payments: [
          {
            method: "CASH",
            currencyCode: "USD",
            amount: 42.17,
            direction: "OUT",
          },
        ],
      });
      const ledger = await w.api.partners.getLedger(partnerId);
      return {
        ok: r.success,
        error: r.error ?? null,
        entryCount: ledger.entries.length,
      };
    }, partnerId);

    expect(res.ok).toBe(false);
    expect(res.error ?? "").toContain(
      "A partner OMT/Whish SEND has no payment legs",
    );
    expect(res.entryCount).toBe(0);

    const after = await snapshot(appPage, partnerId);
    expect(after.bal.usd - before.bal.usd).toBeCloseTo(0, 2);
    expect(
      supplierUsd(after, "OMT") - supplierUsd(before, "OMT"),
      "OMT supplier must be untouched by a rejected transaction",
    ).toBeCloseTo(0, 2);
    for (const drawer of ["OMT_System", "General"]) {
      expect(
        drawerVal(after, drawer, "usd") - drawerVal(before, drawer, "usd"),
        `${drawer}.usd must be untouched by a rejected transaction`,
      ).toBeCloseTo(0, 2);
    }
  });

  // D1 (OWNER_NOTES_2026-09-21.md §2b case #5): OMT App RECEIVE has no fee
  // "for now" — the repository hard-rejects a nonzero commission/feePayments
  // on this exact combination, checked BEFORE the FOR-partner dispatch (the
  // guard sits at FinancialServiceRepository.ts ~:1768, ahead of the
  // `partnerMode === "FOR"` early-return dispatch further down the same
  // function), so a FOR-partner OMT App RECEIVE with a fee typed must be
  // refused exactly like a walk-in one — no partner ledger row, no drawer
  // move.
  test("OMT App RECEIVE FOR a partner WITH a fee is REJECTED — OMT_APP RECEIVE takes no fee yet", async ({
    appPage,
  }) => {
    const partnerId = await createPartner(appPage, "L119noFee");
    const before = await snapshot(appPage, partnerId);

    const res = await appPage.evaluate(async (partnerId) => {
      const w = window as unknown as Api;
      const r = await w.api.omt.addTransaction({
        provider: "OMT_APP",
        serviceType: "RECEIVE",
        amount: 30.34,
        currency: "USD",
        commission: 2,
        partnerId,
        partnerMode: "FOR",
      });
      const ledger = await w.api.partners.getLedger(partnerId);
      return {
        ok: r.success,
        error: r.error ?? null,
        entryCount: ledger.entries.length,
      };
    }, partnerId);

    expect(res.ok).toBe(false);
    // Owner decision 2026-09-25: OMT_APP RECEIVE now shares the SAME D1
    // message as OMT system RECEIVE (OMT_RECEIVE_NO_FEE_MESSAGE), not its
    // own bespoke text.
    expect(res.error ?? "").toContain(
      "OMT RECEIVE never takes a fee from the customer",
    );
    // Nothing was written: the guard fires before any row exists.
    expect(res.entryCount).toBe(0);

    const after = await snapshot(appPage, partnerId);
    expect(after.bal.usd - before.bal.usd).toBeCloseTo(0, 2);
    for (const drawer of ["OMT_App", "General"]) {
      expect(
        drawerVal(after, drawer, "usd") - drawerVal(before, drawer, "usd"),
        `${drawer}.usd must be untouched by a rejected transaction`,
      ).toBeCloseTo(0, 2);
    }
  });

  test("a counter payment (IN leg) on a for-partner financial service is rejected", async ({
    appPage,
  }) => {
    const partnerId = await createPartner(appPage, "L119R");
    const before = await snapshot(appPage, partnerId);

    const res = await appPage.evaluate(async (partnerId) => {
      const w = window as unknown as Api;
      const r = await w.api.omt.addTransaction({
        provider: "OMT_APP",
        serviceType: "SEND",
        amount: 21.99,
        currency: "USD",
        commission: 2,
        partnerId,
        partnerMode: "FOR",
        payments: [
          {
            method: "CASH",
            currencyCode: "USD",
            amount: 23.99,
            direction: "IN",
          },
        ],
      });
      return { ok: r.success, error: r.error ?? null };
    }, partnerId);

    // Failing-first: the legacy dispatch ACCEPTED customer IN legs in FOR mode.
    expect(res.ok).toBe(false);
    expect(res.error ?? "").toContain("no counter payment");

    const after = await snapshot(appPage, partnerId);
    expect(after.bal.usd - before.bal.usd).toBeCloseTo(0, 2);
    expect(
      drawerVal(after, "General", "usd") - drawerVal(before, "General", "usd"),
    ).toBeCloseTo(0, 2);
  });

  // ── FOR-partner is impossible on the SECONDARY system ─────────────────────
  // "FOR partner" means the partner's customer, OUR system (that is the
  // Services page's own wording next to the toggle). The whole reason a
  // provider is *secondary* is that the shop has no account on its rails, so
  // it cannot run anything FOR anyone there — only THROUGH the partner, who
  // does have the account.
  //
  // The UI has always enforced this: the "For Partner" toggle renders only
  // when `provider !== partnerSystem`, so no operator can produce this
  // combination. The backend did NOT, and these two cases used to live in the
  // happy-path table above asserting Whish_System balances — reachable only
  // because this spec hand-builds IPC payloads and never touches a locator
  // (the exact blind spot the OMT float-model handover, section 4.1,
  // documents). A FOR-partner RECEIVE on the secondary system also booked a
  // supplier obligation against a supplier row that `listSuppliers`
  // deliberately HIDES — money real in the database and invisible in the app.
  //
  // SYSTEM providers only: OMT App / Whish App / Binance FOR-partner stay in
  // the table above, because those wallets hold money the shop really owns.
  for (const serviceType of ["SEND", "RECEIVE"] as const) {
    test(`WHISH ${serviceType} FOR a partner is REJECTED — the secondary system can only be used THROUGH one`, async ({
      appPage,
    }) => {
      const partnerId = await createPartner(appPage, "L119sec");
      const before = await snapshot(appPage, partnerId);

      const res = await appPage.evaluate(
        async ({ partnerId, serviceType }) => {
          const w = window as unknown as Api;
          const r = await w.api.omt.addTransaction({
            provider: "WHISH",
            serviceType,
            amount: 40.23,
            currency: "USD",
            partnerId,
            partnerMode: "FOR",
            // LIRA-258: FOR OMT/WHISH SEND books obligations only — no OUT
            // leg is sent, so the secondary-system guard is the ONLY reason
            // this can be refused (an OUT leg would now trip the no-legs
            // guard instead and mask what this test is about).
            ...(serviceType === "SEND" ? { payments: [] } : {}),
          });
          const ledger = await w.api.partners.getLedger(partnerId);
          return {
            ok: r.success,
            error: r.error ?? null,
            entryCount: ledger.entries.length,
          };
        },
        { partnerId, serviceType },
      );

      expect(res.ok).toBe(false);
      expect(res.error ?? "").toMatch(/secondary system/i);
      expect(res.error ?? "").toMatch(/THROUGH a partner, not FOR one/i);

      // Nothing was written anywhere: no partner ledger row, no drawer move.
      // A rejection that still left a side-effect would be worse than the
      // behaviour it replaced.
      expect(res.entryCount).toBe(0);
      const after = await snapshot(appPage, partnerId);
      expect(after.bal.usd - before.bal.usd).toBeCloseTo(0, 2);
      for (const drawer of ["General", "Whish_System", "OMT_System"]) {
        expect(
          drawerVal(after, drawer, "usd") - drawerVal(before, drawer, "usd"),
          `${drawer}.usd must be untouched by a rejected transaction`,
        ).toBeCloseTo(0, 2);
      }
    });
  }
});
