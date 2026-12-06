/**
 * LIRA-413 T015 (FR-004) — every existing core writer that accepts a
 * discount (incl. Waive / Forgive) or an extra refuses it, BEFORE writing,
 * when the owner turned that side off — and is unchanged when it is on.
 *
 * Repositories are fakes that record every method touched: a refusal must
 * touch no write method (for most writers: no repository method at all).
 * The real policy module runs; only the settings service is mocked.
 */
import { SalesService } from "../SalesService.js";
import { MaintenanceService } from "../MaintenanceService.js";
import { SessionCheckoutService } from "../SessionCheckoutService.js";
import { LotoService } from "../LotoService.js";
import { CustomServiceService } from "../CustomServiceService.js";
import { FinancialService } from "../FinancialService.js";
import { RechargeService } from "../RechargeService.js";
import { VoucherService } from "../VoucherService.js";
import { ExchangeService } from "../ExchangeService.js";
import { DebtService } from "../DebtService.js";
import { SupplierService } from "../SupplierService.js";
import { PartnerService } from "../PartnerService.js";

const flags: Record<string, string | undefined> = {};

jest.mock("../SettingsService.js", () => ({
  getSettingsService: () => ({
    getFeatureFlag: (key: string) =>
      flags[key] === "disabled" ? "disabled" : "enabled",
    getSettingValue: () => undefined,
  }),
}));

const DISCOUNT_OFF = "Discounts are turned off in Settings.";
const EXTRA_OFF = "Extras are turned off in Settings.";

function switchOff(side: "discount" | "extra"): void {
  flags[side === "discount" ? "allow_payment_discount" : "allow_payment_extra"] =
    "disabled";
}

afterEach(() => {
  delete flags.allow_payment_discount;
  delete flags.allow_payment_extra;
});

/** A repository fake: every method returns a success-shaped object and is
 *  recorded in `calls`; `overrides` replace specific methods. */
function fakeRepo(overrides: Record<string, (...a: never[]) => unknown> = {}) {
  const calls: string[] = [];
  const repo = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then" || typeof prop === "symbol") return undefined;
        const name = String(prop);
        return (...args: never[]) => {
          calls.push(name);
          const o = overrides[name];
          return o ? o(...args) : { success: true, id: 1 };
        };
      },
    },
  );
  return { repo, calls };
}

/** The writer's error, whether it returned `{ success:false, error }` or
 *  threw; null when it reported success. */
async function outcome(run: () => unknown): Promise<string | null> {
  try {
    const r = (await run()) as { success?: boolean; error?: string } | null;
    if (r && typeof r === "object" && r.success === false) {
      return r.error ?? "failed";
    }
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const WRITE_PREFIXES = [
  "create",
  "update",
  "process",
  "add",
  "settle",
  "sell",
  "record",
  "insert",
  "set",
  "sync",
];
function writesIn(calls: string[]): string[] {
  return calls.filter((c) => WRITE_PREFIXES.some((p) => c.startsWith(p)));
}


describe("LIRA-413 — writers refuse a turned-off discount / extra", () => {
  // ── POS ────────────────────────────────────────────────────────────────
  describe("POS (SalesService.processSale)", () => {
    const sale = (extra: Partial<Record<string, number>>) =>
      ({
        items: [{ product_id: 1, quantity: 1, price: 10 }],
        total_amount: 10,
        final_amount: 10,
        discount: 0,
        ...extra,
      }) as never;
    const svc = (repo: object) => new SalesService(repo as never, {} as never);

    it("discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => svc(repo).processSale(sale({ discount: 1 }), 1))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("extra off ⇒ refused, nothing written", async () => {
      switchOff("extra");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => svc(repo).processSale(sale({ extra_usd: 1 }), 1))).toBe(EXTRA_OFF);
      expect(calls).toEqual([]);
    });
    it("switches on ⇒ written", async () => {
      const { repo, calls } = fakeRepo();
      await outcome(() => svc(repo).processSale(sale({ discount: 1 }), 1));
      expect(calls).toContain("processSale");
    });
  });

  // ── Maintenance ────────────────────────────────────────────────────────
  describe("Maintenance (MaintenanceService.saveJob)", () => {
    const job = (extra: Record<string, unknown>) =>
      ({
        device_name: "Phone",
        status: "Delivered_Paid",
        currency: "USD",
        price_usd: 20,
        final_amount_usd: 20,
        parts: [],
        payments: [{ method: "CASH", currencyCode: "USD", amount: 20 }],
        ...extra,
      }) as never;
    const mk = () =>
      fakeRepo({
        withTransaction: ((fn: () => unknown) => fn()) as never,
        findById: (() => undefined) as never,
        isJobCharged: (() => false) as never,
        isLiveWarrantyJob: (() => false) as never,
        createJob: (() => 1) as never,
      });

    it("discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = mk();
      expect(
        await outcome(() => new MaintenanceService(repo as never).saveJob(job({ discount_usd: 2, final_amount_usd: 18 }), 1)),
      ).toBe(DISCOUNT_OFF);
      expect(writesIn(calls)).toEqual([]);
    });
    it("extra off ⇒ refused, nothing written", async () => {
      switchOff("extra");
      const { repo, calls } = mk();
      expect(
        await outcome(() => new MaintenanceService(repo as never).saveJob(job({ extra_usd: 2 }), 1)),
      ).toBe(EXTRA_OFF);
      expect(writesIn(calls)).toEqual([]);
    });
    it("a save that books no money (status / notes edit) is never refused", async () => {
      switchOff("discount");
      const { repo, calls } = mk();
      await outcome(() =>
        new MaintenanceService(repo as never).saveJob(
          job({ status: "In_Progress", payments: [], discount_usd: 2, final_amount_usd: 18 }),
          1,
        ),
      );
      expect(calls).toContain("createJob");
    });
    it("switches on ⇒ written", async () => {
      const { repo, calls } = mk();
      await outcome(() => new MaintenanceService(repo as never).saveJob(job({ discount_usd: 2, final_amount_usd: 18 }), 1));
      expect(calls).toContain("createJob");
    });
  });

  // ── Session checkout ───────────────────────────────────────────────────
  describe("Session checkout (SessionCheckoutService.checkout)", () => {
    const req = (extra: Record<string, number>) =>
      ({ sessionId: 1, cartItems: [{ ipcChannel: "sales:process" }], userId: 1, exchangeRate: 89500, ...extra }) as never;
    const mk = () => {
      const svc = new SessionCheckoutService();
      const getSessionDetails = jest.fn(async () => ({ success: false, error: "stub" }));
      (svc as unknown as { sessionService: unknown }).sessionService = { getSessionDetails };
      return { svc, getSessionDetails };
    };

    it.each([
      ["basket discount", { discount_usd: 1 }],
      ["waive", { waived_usd: 1 }],
    ])("discount off ⇒ %s refused before anything is read or written", async (_l, extra) => {
      switchOff("discount");
      const { svc, getSessionDetails } = mk();
      expect(await outcome(() => svc.checkout(req(extra), { username: "u" }))).toBe(DISCOUNT_OFF);
      expect(getSessionDetails).not.toHaveBeenCalled();
    });
    it("extra off ⇒ refused", async () => {
      switchOff("extra");
      const { svc, getSessionDetails } = mk();
      expect(await outcome(() => svc.checkout(req({ extra_usd: 1 }), { username: "u" }))).toBe(EXTRA_OFF);
      expect(getSessionDetails).not.toHaveBeenCalled();
    });
    it("payout rounding / kept change are not a discount or extra", async () => {
      switchOff("discount");
      switchOff("extra");
      const { svc, getSessionDetails } = mk();
      await outcome(() => svc.checkout(req({ rounding_given_usd: 1, kept_change_usd: 1 }), { username: "u" }));
      expect(getSessionDetails).toHaveBeenCalled();
    });
    it("switches on ⇒ proceeds", async () => {
      const { svc, getSessionDetails } = mk();
      await outcome(() => svc.checkout(req({ discount_usd: 1 }), { username: "u" }));
      expect(getSessionDetails).toHaveBeenCalled();
    });
  });

  // ── Loto ───────────────────────────────────────────────────────────────
  describe("Loto (LotoService.sellTicket)", () => {
    const mk = () => {
      const t = fakeRepo({ createTicket: (() => ({ id: 1, sale_amount: 1, commission_amount: 0 })) as never });
      const s = fakeRepo({ get: (() => undefined) as never, getValue: (() => undefined) as never });
      const svc = new LotoService(t.repo as never, s.repo as never, {} as never, {} as never, {} as never);
      return { svc, calls: t.calls };
    };
    const ticket = (extra: Record<string, number>) =>
      ({ ticket_number: "1", sale_amount: 100000, commission_rate: 0.1, currency: "LBP", userId: 1, ...extra }) as never;

    it("discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { svc, calls } = mk();
      expect(await outcome(() => svc.sellTicket(ticket({ discount_lbp: 1000 })))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("extra off ⇒ refused, nothing written", async () => {
      switchOff("extra");
      const { svc, calls } = mk();
      expect(await outcome(() => svc.sellTicket(ticket({ extra_lbp: 1000 })))).toBe(EXTRA_OFF);
      expect(calls).toEqual([]);
    });
    it("switches on ⇒ written", async () => {
      const { svc, calls } = mk();
      await outcome(() => svc.sellTicket(ticket({ discount_lbp: 1000 })));
      expect(calls).toContain("createTicket");
    });
  });

  // ── Custom Services ────────────────────────────────────────────────────
  describe("Custom Services (CustomServiceService.addService)", () => {
    const data = (extra: Record<string, number>) =>
      ({ description: "x", price_usd: 10, cost_usd: 5, ...extra }) as never;
    it("discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new CustomServiceService(repo as never).addService(data({ discount_usd: 1 })))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("extra off ⇒ refused, nothing written", async () => {
      switchOff("extra");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new CustomServiceService(repo as never).addService(data({ extra_usd: 1 })))).toBe(EXTRA_OFF);
      expect(calls).toEqual([]);
    });
    it("switches on ⇒ written", async () => {
      const { repo, calls } = fakeRepo();
      await outcome(() => new CustomServiceService(repo as never).addService(data({ discount_usd: 1 })));
      expect(calls).toContain("createService");
    });
  });

  // ── OMT / Whish (FinancialService) ─────────────────────────────────────
  describe("OMT/Whish send (FinancialService.addTransaction)", () => {
    const data = (extra: Record<string, number>) =>
      ({ provider: "OMT", serviceType: "SEND", amount: 100, currency: "USD", commission: 1, ...extra }) as never;
    it.each([
      ["discount_amount", { discount_amount: 1 }],
      ["customer_waived_amount (customer-pays Discount)", { customer_waived_amount: 1 }],
    ])("discount off ⇒ %s refused, nothing written", async (_l, extra) => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new FinancialService(repo as never).addTransaction(data(extra)))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("extra off ⇒ refused, nothing written", async () => {
      switchOff("extra");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new FinancialService(repo as never).addTransaction(data({ extra_usd: 1 })))).toBe(EXTRA_OFF);
      expect(calls).toEqual([]);
    });
    it("switches on ⇒ written", async () => {
      const { repo, calls } = fakeRepo();
      await outcome(() => new FinancialService(repo as never).addTransaction(data({ discount_amount: 1 })));
      expect(calls).toContain("createTransaction");
    });
  });

  // ── Recharge ───────────────────────────────────────────────────────────
  describe("Recharge (RechargeService.processRecharge)", () => {
    const data = (extra: Record<string, number>) =>
      ({ provider: "MTC", type: "CREDIT_TRANSFER", amount: 10, price: 12, currency: "USD", ...extra }) as never;
    it("discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new RechargeService(repo as never).processRecharge(data({ discount: 1 })))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("extra off ⇒ refused, nothing written", async () => {
      switchOff("extra");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new RechargeService(repo as never).processRecharge(data({ extra_usd: 1 })))).toBe(EXTRA_OFF);
      expect(calls).toEqual([]);
    });
    it("switches on ⇒ written", async () => {
      const { repo, calls } = fakeRepo();
      await outcome(() => new RechargeService(repo as never).processRecharge(data({ discount: 1 })));
      expect(calls).toContain("processRecharge");
    });
  });

  // ── Vouchers ───────────────────────────────────────────────────────────
  describe("Vouchers (VoucherService.createVoucher)", () => {
    const input = { clientId: 1, amount: 50, currency: "USD", discount_amount: 1 } as never;
    it("discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new VoucherService(repo as never).createVoucher(input, 1))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("switches on ⇒ not refused by the switch", async () => {
      const { repo } = fakeRepo();
      expect(await outcome(() => new VoucherService(repo as never).createVoucher(input, 1))).not.toBe(DISCOUNT_OFF);
    });
  });

  // ── Exchange customer-pays Discount ────────────────────────────────────
  describe("Exchange customer-pays Discount (ExchangeService)", () => {
    const input = { fromCurrency: "USD", toCurrency: "LBP", amountIn: 100, customer_waived_amount: 1 } as never;
    it("addTransaction: discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new ExchangeService(repo as never, {} as never).addTransaction(input))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("addDirectTransaction: discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new ExchangeService(repo as never, {} as never).addDirectTransaction(input))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("addDirectTransaction: switch on ⇒ written", async () => {
      const { repo, calls } = fakeRepo({ createTransaction: (() => ({ id: 1, bookedProfitUsd: 0 })) as never });
      await outcome(() => new ExchangeService(repo as never, {} as never).addDirectTransaction(input));
      expect(calls).toContain("createTransaction");
    });
  });

  // ── Debt repayment ─────────────────────────────────────────────────────
  describe("Debt repayment (DebtService.addRepayment)", () => {
    const data = {
      clientId: 7,
      amountUSD: 10,
      amountLBP: 0,
      userId: 1,
      payments: [{ method: "CASH", currencyCode: "USD", amount: 9 }],
      discount: { amount_usd: 1, amount_lbp: 0 },
    } as never;
    it("discount off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => new DebtService(repo as never).addRepayment(data))).toBe(DISCOUNT_OFF);
      expect(calls).toEqual([]);
    });
    it("switch on ⇒ written", async () => {
      const { repo, calls } = fakeRepo();
      await outcome(() => new DebtService(repo as never).addRepayment(data));
      expect(calls).toContain("addRepayment");
    });
  });

  // ── Supplier settle ────────────────────────────────────────────────────
  describe("Supplier settle discount / waive (SupplierService)", () => {
    const svcWith = (repo: object): SupplierService => {
      const svc = Object.create(SupplierService.prototype) as SupplierService;
      (svc as unknown as { repo: unknown }).repo = repo;
      return svc;
    };
    const discount = { amount_usd: 1, amount_lbp: 0 };
    const cases: Array<[string, (s: SupplierService) => unknown, string]> = [
      [
        "settleTransactions discount",
        (s) => s.settleTransactions({ supplier_id: 1, financial_service_ids: [1], amount_usd: 10, amount_lbp: 0, discount } as never),
        "settleTransactions",
      ],
      [
        "settleAccount discount (whole-row path)",
        (s) => s.settleAccount({ account_supplier_id: 1, selections: [{ id: 1 }], discount } as never),
        "settleAccount",
      ],
      [
        "settleAccount per-currency waive",
        (s) =>
          s.settleAccount({
            account_supplier_id: 1,
            per_currency: { USD: { direction: "PAY", payments: [], waive: 1 } },
          } as never),
        "settleAccountByAmount",
      ],
      [
        "recordSupplierCashflow discount",
        (s) =>
          s.recordSupplierCashflow({
            supplier_id: 1,
            direction: "PAY",
            payments: [{ method: "CASH", currency_code: "USD", amount: 9 }],
            discount,
          } as never),
        "recordSupplierCashflow",
      ],
    ];
    it.each(cases)("%s: discount off ⇒ refused, nothing written", async (_l, run) => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      expect(await outcome(() => run(svcWith(repo)))).toBe(DISCOUNT_OFF);
      expect(writesIn(calls)).toEqual([]);
    });
    it.each(cases)("%s: switch on ⇒ not refused by the switch", async (_l, run) => {
      const { repo } = fakeRepo({ findById: (() => ({ provider: "X" })) as never, settlesByDay: (() => true) as never });
      expect(await outcome(() => run(svcWith(repo)))).not.toBe(DISCOUNT_OFF);
    });
  });

  // ── Partner settle ─────────────────────────────────────────────────────
  describe("Partner settle discount / forgive (PartnerService)", () => {
    it("settle discount: off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      const { repo: settleRepo, calls: sCalls } = fakeRepo();
      expect(
        await outcome(() =>
          new PartnerService(repo as never, settleRepo as never).settle({
            partnerId: 1,
            amount: 10,
            currency: "USD",
            settlementMethod: "CASH",
            userId: 1,
            discount: { amount_usd: 1, amount_lbp: 0 },
          }),
        ),
      ).toBe(DISCOUNT_OFF);
      expect(writesIn([...calls, ...sCalls])).toEqual([]);
    });
    it("settleDays forgive: off ⇒ refused, nothing written", async () => {
      switchOff("discount");
      const { repo, calls } = fakeRepo();
      const { repo: settleRepo, calls: sCalls } = fakeRepo();
      expect(
        await outcome(() =>
          new PartnerService(repo as never, settleRepo as never).settleDays({
            partnerId: 1,
            selections: [1],
            per_currency: { USD: { payer: "PARTNER", payments: [], forgive: { amount: 1 } } },
            userId: 1,
          } as never),
        ),
      ).toBe(DISCOUNT_OFF);
      expect([...calls, ...sCalls]).toEqual([]);
    });
    it("settleDays forgive: switch on ⇒ written", async () => {
      const { repo } = fakeRepo();
      const { repo: settleRepo, calls: sCalls } = fakeRepo();
      await outcome(() =>
        new PartnerService(repo as never, settleRepo as never).settleDays({
          partnerId: 1,
          selections: [1],
          per_currency: { USD: { payer: "PARTNER", payments: [], forgive: { amount: 1 } } },
          userId: 1,
        } as never),
      );
      expect(sCalls).toContain("settleDays");
    });
  });
});
