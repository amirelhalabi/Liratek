/**
 * LIRA-346 — the ONE payload builder for "settle picked days" on the
 * Partners page (rule 22): the calendar sheet and "Settle old history up
 * to…" both build their request here.
 *
 * Every payload is parsed through the core `partnerSettleDaysSchema`
 * (rule 24: the field names come from the schema, never hand-typed), and
 * the selection is compared against core's `buildDaySelections` on the same
 * rows.
 *
 * Failing-first (rule 17): written before `partnerSettleDaysPayload.ts`
 * existed.
 */
import {
  buildDaySelections,
  partnerSettleDaysSchema,
  type PartnerSettleDaysPayload,
  type PartnerSettleRow,
} from "@liratek/core";
import {
  buildPartnerOldHistoryPayload,
  buildPartnerSettleDaysPayload,
  oldHistoryWouldSettle,
  planPartnerSettle,
} from "../partnerSettleDaysPayload";

function row(
  over: Partial<PartnerSettleRow> & Pick<PartnerSettleRow, "id" | "shop_day">,
): PartnerSettleRow {
  const usd = over.amount_usd ?? 0;
  const lbp = over.amount_lbp ?? 0;
  return {
    kind: "LEDGER",
    partner_id: 7,
    currency: lbp !== 0 ? "LBP" : "USD",
    transaction_type: "FOR_POS",
    direction: usd + lbp >= 0 ? "DEBIT" : "CREDIT",
    reference_table: null,
    reference_id: null,
    notes: null,
    source_txn_id: null,
    created_at: `${over.shop_day} 09:00:00`,
    covered_usd: 0,
    covered_lbp: 0,
    remaining_usd: usd,
    remaining_lbp: lbp,
    row_scope: "DAY",
    unit_class: "DAY",
    relief_origin: null,
    relief_ref: null,
    ...over,
    amount_usd: usd,
    amount_lbp: lbp,
  };
}

// P2 (spec 346): For +$100 on 20 Oct (the partner owes the shop), Through
// −$300 on 21 Oct (the shop owes the partner). Net: the shop pays $200.
const FOR_20 = row({ id: 11, shop_day: "2026-10-20", amount_usd: 100 });
const THROUGH_21 = row({
  id: 12,
  shop_day: "2026-10-21",
  amount_usd: -300,
  transaction_type: "THROUGH_OMT_SEND",
});
const LBP_22 = row({ id: 13, shop_day: "2026-10-22", amount_lbp: 450000 });
// Partner credit: an overpay from an earlier settlement (sits on no day).
const CREDIT = row({
  id: 30,
  shop_day: "2026-10-01",
  amount_usd: -50,
  transaction_type: "SETTLEMENT",
  row_scope: "ACCOUNT",
  unit_class: "PAYER",
});

const parse = (p: unknown) => partnerSettleDaysSchema.parse(p);

describe("planPartnerSettle / buildPartnerSettleDaysPayload (LIRA-346)", () => {
  it("P2: For +100 and Through −300 settle together — one USD section, the shop pays 200", () => {
    const rows = [FOR_20, THROUGH_21];
    const plan = planPartnerSettle(rows, {
      pickedDays: ["2026-10-20", "2026-10-21"],
    });
    expect(plan.currencies.USD.payer).toBe("SHOP");
    expect(plan.currencies.USD.prefill).toBe(-200);
    expect(plan.currencies.LBP.touched).toBe(false);

    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: rows,
        pickedDays: ["2026-10-20", "2026-10-21"],
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 200 }],
          },
        },
        exchangeRate: 89000,
      }),
    );
    expect(payload.partnerId).toBe(7);
    expect(payload.selections).toEqual([11, 12]);
    expect(payload.include_account_credits).toBe(true);
    expect(payload.expected_owed).toEqual({ usd: -200, lbp: 0 });
    expect(payload.per_currency.USD).toEqual({
      payer: "SHOP",
      payments: [{ method: "CASH", currency_code: "USD", amount: 200 }],
    });
    expect(payload.per_currency.LBP).toBeUndefined();
    expect(payload.exchange_rate).toBe(89000);
    // Same selection as the core builder on the same rows (rule 22).
    const core = buildDaySelections(rows, {
      pickedDays: ["2026-10-20", "2026-10-21"],
    });
    expect(payload.selections).toEqual(core.selections.map((s) => s.id));
    expect(payload.expected_owed).toEqual(core.expected_owed);
  });

  it("skipping a day leaves its rows out; the partner pays", () => {
    const rows = [FOR_20, THROUGH_21];
    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: rows,
        pickedDays: ["2026-10-20"],
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 100 }],
          },
        },
      }),
    );
    expect(payload.selections).toEqual([11]);
    expect(payload.per_currency.USD?.payer).toBe("PARTNER");
    expect(payload.expected_owed).toEqual({ usd: 100, lbp: 0 });
  });

  it("an unticked row of a picked day is left out", () => {
    const rows = [FOR_20, THROUGH_21];
    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: rows,
        pickedDays: ["2026-10-20", "2026-10-21"],
        untickedRows: new Set(["LEDGER:12"]),
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 100 }],
          },
        },
      }),
    );
    expect(payload.selections).toEqual([11]);
    expect(payload.per_currency.USD?.payer).toBe("PARTNER");
  });

  it("partner credit: pre-filled with min(owed, credit), sent as credit_used, payment pre-fill follows", () => {
    const rows = [FOR_20, CREDIT];
    const plan = planPartnerSettle(rows, { pickedDays: ["2026-10-20"] });
    expect(plan.currencies.USD.creditTotal).toBe(50);
    expect(plan.currencies.USD.creditUsed).toBe(50);
    expect(plan.currencies.USD.prefill).toBe(50);

    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: rows,
        pickedDays: ["2026-10-20"],
        money: {
          USD: { lines: [{ method: "CASH", currencyCode: "USD", amount: 50 }] },
        },
      }),
    );
    expect(payload.credit_used).toEqual({ usd: 50, lbp: 0 });
    expect(payload.include_account_credits).toBe(true);
    // expected_owed = picked days + every open account row (signed).
    expect(payload.expected_owed).toEqual({ usd: 50, lbp: 0 });
  });

  it("a typed credit is clamped to what may be used", () => {
    const plan = planPartnerSettle([FOR_20, CREDIT], {
      pickedDays: ["2026-10-20"],
      creditUsed: { usd: 80 },
    });
    expect(plan.currencies.USD.creditUsed).toBe(50);
    const lower = planPartnerSettle([FOR_20, CREDIT], {
      pickedDays: ["2026-10-20"],
      creditUsed: { usd: 20 },
    });
    expect(lower.currencies.USD.creditUsed).toBe(20);
    expect(lower.currencies.USD.prefill).toBe(80);
  });

  it("change handed back goes as OUT legs; the discount goes for either payer (LIRA-372)", () => {
    const rows = [FOR_20, LBP_22];
    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: rows,
        pickedDays: ["2026-10-20", "2026-10-22"],
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 100 }],
            returnLegs: [{ method: "CASH", currencyCode: "USD", amount: 20 }],
            forgive: { amount: 5, reason: " Goodwill " },
          },
          LBP: {
            lines: [{ method: "CASH", currencyCode: "LBP", amount: 450000 }],
          },
        },
        notes: " Week 43 ",
      }),
    );
    expect(payload.per_currency.USD).toEqual({
      payer: "PARTNER",
      payments: [
        { method: "CASH", currency_code: "USD", amount: 100 },
        { method: "CASH", currency_code: "USD", amount: 20, direction: "OUT" },
      ],
      forgive: { amount: 5, reason: "Goodwill" },
    });
    expect(payload.per_currency.LBP?.payments).toEqual([
      { method: "CASH", currency_code: "LBP", amount: 450000 },
    ]);
    expect(payload.notes).toBe("Week 43");

    // LIRA-372 (rule 24 rewrite) — the shop pays: the discount is sent too
    // (the server books it "received"). Was: never sent.
    const shopPays = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: [FOR_20, THROUGH_21],
        pickedDays: ["2026-10-20", "2026-10-21"],
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 200 }],
            forgive: { amount: 5 },
          },
        },
      }),
    );
    expect(shopPays.per_currency.USD?.forgive).toEqual({ amount: 5 });
  });

  it("netting that closes everything with no money still sends the section, with no payments", () => {
    const even = row({
      id: 14,
      shop_day: "2026-10-21",
      amount_usd: -100,
      transaction_type: "THROUGH_OMT_SEND",
    });
    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: [FOR_20, even],
        pickedDays: ["2026-10-20", "2026-10-21"],
      }),
    );
    expect(payload.selections).toEqual([11, 14]);
    expect(payload.per_currency.USD).toEqual({
      payer: "PARTNER",
      payments: [],
    });
  });

  it("old history: every open day up to the date, credit only where the days owe, no money", () => {
    const old = row({ id: 9, shop_day: "2026-09-01", amount_usd: 40 });
    const rows = [old, FOR_20, CREDIT];
    const payload = parse(
      buildPartnerOldHistoryPayload({
        partnerId: 7,
        openRows: rows,
        upTo: "2026-09-30",
      }),
    );
    expect(payload.selections).toEqual([9]);
    expect(payload.include_account_credits).toBe(true);
    expect(payload.credit_used).toEqual({ usd: 40, lbp: 0 });
    expect(payload.per_currency.USD?.payments).toEqual([]);
    expect(payload.per_currency.LBP).toBeUndefined();
    expect(payload.expected_owed).toEqual({ usd: -10, lbp: 0 });
  });
  it("old history: offered only when the server's allocator would close something (no money)", () => {
    const old = row({ id: 9, shop_day: "2026-09-01", amount_usd: 40 });
    // A debt alone, no credit, nothing to net: the server says "nothing to settle".
    expect(oldHistoryWouldSettle([old, FOR_20], "2026-09-30")).toBe(false);
    // The partner's credit pays it.
    expect(oldHistoryWouldSettle([old, CREDIT], "2026-09-30")).toBe(true);
    // A For and a Through net against each other.
    expect(oldHistoryWouldSettle([FOR_20, THROUGH_21], "2026-10-21")).toBe(
      true,
    );
    // No open day up to the date.
    expect(oldHistoryWouldSettle([FOR_20], "2026-10-01")).toBe(false);
  });
});

// LIRA-359 (owner decision 2026-10-29) — a box may be paid in the other
// currency, converted at the box rate. Failing-first (rule 17).
describe("buildPartnerSettleDaysPayload — a box paid in the other currency (LIRA-359)", () => {
  // The shop owes the partner $8 on 29 Oct (RAWAD HMAIDI, Cornertech).
  const OWES_8 = row({
    id: 41,
    shop_day: "2026-10-29",
    amount_usd: -8,
    transaction_type: "THROUGH_CUSTOM_SERVICE",
  });
  const OWES_700K = row({
    id: 42,
    shop_day: "2026-10-29",
    amount_lbp: -700000,
    transaction_type: "ADJUSTMENT",
  });

  it("an LBP line in the $ box keeps its whole-lira amount and the rate is sent; the schema accepts it", () => {
    const payload = buildPartnerSettleDaysPayload({
      partnerId: 7,
      openRows: [OWES_8],
      pickedDays: ["2026-10-29"],
      money: {
        USD: {
          lines: [{ method: "CASH", currencyCode: "LBP", amount: 712000 }],
        },
      },
      exchangeRate: 89000,
    });
    const parsed = parse(payload);
    expect(parsed.per_currency.USD?.payments).toEqual([
      { method: "CASH", currency_code: "LBP", amount: 712000 },
    ]);
    expect(parsed.exchange_rate).toBe(89000);
  });

  it("a $ line in the LBP box keeps its cents (not rounded to a whole lira)", () => {
    const payload = buildPartnerSettleDaysPayload({
      partnerId: 7,
      openRows: [OWES_700K],
      pickedDays: ["2026-10-29"],
      money: {
        LBP: { lines: [{ method: "CASH", currencyCode: "USD", amount: 7.87 }] },
      },
      exchangeRate: 89000,
    });
    expect(parse(payload).per_currency.LBP?.payments).toEqual([
      { method: "CASH", currency_code: "USD", amount: 7.87 },
    ]);
  });
});

/**
 * LIRA-367 — an earlier settlement that paid the partner MORE than the
 * days it closed leaves an ACCOUNT row the partner owes back (+). Found on
 * Cornertech: SAMER was paid $4,072 on 31 Oct for $3,088 of days; the extra
 * $984 was for 24 Oct ($784) and 27 Oct ($200), which were re-entered and
 * not ticked. The server nets that +$984 against the picked days the shop
 * owes (allocator step 1c), so the sheet must not ask the shop to pay it
 * again. Failing-first (rule 17).
 */
describe("LIRA-367 — money already paid to the partner covers picked days", () => {
  const OMT_24 = row({
    id: 148,
    shop_day: "2026-10-24",
    amount_usd: -784,
    transaction_type: "FOR_OMT_RECEIVE",
  });
  const OMT_27 = row({
    id: 150,
    shop_day: "2026-10-27",
    amount_usd: -200,
    transaction_type: "FOR_OMT_RECEIVE",
  });
  const EXTRA_PAID = row({
    id: 170,
    shop_day: "2026-10-31",
    amount_usd: 984,
    transaction_type: "SETTLEMENT",
    row_scope: "ACCOUNT",
    unit_class: "PAYER",
  });
  const TODAY = row({
    id: 173,
    shop_day: "2026-10-31",
    amount_usd: -189.14,
    transaction_type: "FOR_OMT_RECEIVE",
  });
  const rows = [OMT_24, OMT_27, EXTRA_PAID, TODAY];

  it("Samer: 24 + 27 Oct ticked — $984 already paid covers them, the shop pays $0", () => {
    const plan = planPartnerSettle(rows, {
      pickedDays: ["2026-10-24", "2026-10-27"],
    });
    expect(plan.currencies.USD.owed).toBeCloseTo(-984, 2);
    expect(plan.currencies.USD.paidBefore).toBeCloseTo(984, 2);
    expect(plan.currencies.USD.prefill).toBeCloseTo(0, 2);
    expect(plan.currencies.USD.touched).toBe(true);
  });

  it("Samer: 24 + 27 + 31 Oct ticked — only today's $189.14 is left to pay", () => {
    const plan = planPartnerSettle(rows, {
      pickedDays: ["2026-10-24", "2026-10-27", "2026-10-31"],
    });
    expect(plan.currencies.USD.paidBefore).toBeCloseTo(984, 2);
    expect(plan.currencies.USD.prefill).toBeCloseTo(-189.14, 2);
    expect(plan.currencies.USD.payer).toBe("SHOP");
  });

  it("the extra is bigger than the picked days: it covers them and the rest stays", () => {
    const plan = planPartnerSettle(rows, { pickedDays: ["2026-10-27"] });
    expect(plan.currencies.USD.paidBefore).toBeCloseTo(200, 2);
    expect(plan.currencies.USD.prefill).toBeCloseTo(0, 2);
  });

  it("the partner owes on the picked days: nothing is netted here (unchanged)", () => {
    const plan = planPartnerSettle([FOR_20, EXTRA_PAID], {
      pickedDays: ["2026-10-20"],
    });
    expect(plan.currencies.USD.paidBefore).toBe(0);
    expect(plan.currencies.USD.prefill).toBeCloseTo(100, 2);
  });

  it("the payload parses and carries the account scope ($0 sent, nothing to pay)", () => {
    const payload = buildPartnerSettleDaysPayload({
      partnerId: 24,
      openRows: rows,
      pickedDays: ["2026-10-24", "2026-10-27"],
    });
    const parsed = parse(payload);
    expect(parsed.include_account_credits).toBe(true);
    expect(parsed.selections).toEqual([148, 150]);
    expect(parsed.expected_owed.usd).toBeCloseTo(0, 2);
  });
});

/**
 * LIRA-412 (FR-011) — the settle Extra: the payer pays more than owed, in a
 * section's own currency. The key comes from the core schema's input type
 * (rule 24); every payload parses through `partnerSettleDaysSchema`.
 *
 * Rule 17: written before the builder sent `extra` — see the LIRA-412
 * report for the recorded failure.
 */
describe("buildPartnerSettleDaysPayload — settle Extra (LIRA-412)", () => {
  type Section = NonNullable<PartnerSettleDaysPayload["per_currency"]["USD"]>;
  const EXTRA: keyof Section = "extra";
  const FORGIVE: keyof Section = "forgive";

  it("partner owes $100, pays $105 with Extra $5: the section carries extra 5 and no forgive", () => {
    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: [FOR_20],
        pickedDays: ["2026-10-20"],
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 105 }],
            extra: 5,
          },
        },
      }),
    );
    const usd = payload.per_currency.USD as Record<string, unknown>;
    expect(usd[EXTRA]).toBe(5);
    expect(usd[FORGIVE]).toBeUndefined();
  });

  it("the shop owes $200 and adds Extra 1.555: the extra is rounded to cents", () => {
    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: [FOR_20, THROUGH_21],
        pickedDays: ["2026-10-20", "2026-10-21"],
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 201.56 }],
            extra: 1.555,
          },
        },
      }),
    );
    expect(payload.per_currency.USD?.payer).toBe("SHOP");
    expect((payload.per_currency.USD as Record<string, unknown>)[EXTRA]).toBe(
      1.56,
    );
  });

  it("no extra (0): the key is left out", () => {
    const payload = parse(
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: [FOR_20],
        pickedDays: ["2026-10-20"],
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 100 }],
            extra: 0,
          },
        },
      }),
    );
    expect(EXTRA in (payload.per_currency.USD ?? {})).toBe(false);
  });

  it("a forgive AND an extra in one currency is refused, never sent", () => {
    expect(() =>
      buildPartnerSettleDaysPayload({
        partnerId: 7,
        openRows: [FOR_20],
        pickedDays: ["2026-10-20"],
        money: {
          USD: {
            lines: [{ method: "CASH", currencyCode: "USD", amount: 100 }],
            forgive: { amount: 2 },
            extra: 2,
          },
        },
      }),
    ).toThrow(/never both/i);
  });
});
