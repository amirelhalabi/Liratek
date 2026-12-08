/**
 * LIRA-415 T046 — `supplierBalanceDirection` says what the Suppliers page
 * says for the same signed balance.
 *
 * The page decides with `@liratek/ui`'s `balanceBucket(amount, BALANCE_EPS)`
 * (`Suppliers/index.tsx` `describeBalance` → `signBucket`). Core cannot
 * import `packages/ui` (rootDir is `src`), so this test transpiles the real
 * `packages/ui/src/utils/balanceColor.ts` and RUNS it: if the page's helper
 * ever changes its threshold or comparisons, this fails.
 *
 * Written with the code (not proven failing-first).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  SUPPLIER_BALANCE_EPS,
  supplierBalanceDirection,
} from "../supplierBalanceDirection";

type Bucket = "SHOP_OWES" | "COUNTERPARTY_OWES" | "SETTLED";
interface BalanceColorModule {
  BALANCE_EPS: number;
  balanceBucket: (amount: number, eps?: number) => Bucket;
}

function loadPageHelper(): BalanceColorModule {
  const file = path.join(
    __dirname,
    "../../../../ui/src/utils/balanceColor.ts",
  );
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  new Function("module", "exports", js)(mod, mod.exports);
  return mod.exports as unknown as BalanceColorModule;
}

const page = loadPageHelper();

/** The page's words for a bucket (`describeBalance`). */
const PAGE_WORDS: Record<Bucket, "shop_owes" | "owes_shop" | null> = {
  SHOP_OWES: "shop_owes", // "You owe …"
  COUNTERPARTY_OWES: "owes_shop", // "They owe you …"
  SETTLED: null, // "Settled"
};

describe("LIRA-415 — supplierBalanceDirection mirrors the Suppliers page", () => {
  it("uses the page's own tolerance", () => {
    expect(SUPPLIER_BALANCE_EPS).toBe(page.BALANCE_EPS);
  });

  it.each([
    0, 0.004, 0.005, 0.006, -0.004, -0.005, -0.006, 1, -1, 150, -20,
    445_000, -445_000, 1e-9, -1e-9,
  ])("%p reads the same as on the page", (amount) => {
    expect(supplierBalanceDirection(amount)).toBe(
      PAGE_WORDS[page.balanceBucket(amount, page.BALANCE_EPS)],
    );
  });

  it("positive = the shop owes; negative = the supplier owes the shop", () => {
    expect(supplierBalanceDirection(100)).toBe("shop_owes");
    expect(supplierBalanceDirection(-100)).toBe("owes_shop");
    expect(supplierBalanceDirection(0)).toBeNull();
  });
});
