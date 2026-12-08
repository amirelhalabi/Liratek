/**
 * LIRA-415 T048 — `get_amounts_owed`' answer, assembled from the Suppliers
 * page's own sources. Pure: no SQL (rule 13).
 *
 * Mirrors `frontend/src/features/suppliers/pages/Suppliers/index.tsx`:
 * - Balances are `SupplierService.getSupplierBalances()` with its default
 *   (active only; account children and the secondary OMT/Whish system are
 *   already left out). The page fetches inactive ones too but its totals
 *   skip `is_active === 0` (`totalOwed`), and an archived supplier is an
 *   inactive one (LIRA-362), so archived suppliers never appear here.
 * - The page also drops the partner (secondary) system by provider
 *   (`sortedSuppliers`: `s.provider !== partnerSystem`), even when the SQL's
 *   active-children exemption kept it — so do we.
 * - An OMT-style account PARENT shows its rolled-up `AccountBalance` total
 *   (parent + children), exactly as the account card and `totalOwed` do; its
 *   children never get their own party.
 * - `kind`: the page's Companies tab is `is_system === 1` ("provider"), its
 *   Products tab `is_system === 0` ("supplier").
 * - Direction per currency: `supplierBalanceDirection` (the page's
 *   `describeBalance`); a settled currency is dropped, and a party left with
 *   no open currency is dropped.
 * - Order: providers, then suppliers, each by name (the page sorts by name).
 */
import { supplierBalanceDirection } from "../../constants/supplierBalanceDirection.js";
import type {
  AccountBalance,
  SupplierBalance,
  SupplierEntity,
} from "../../repositories/SupplierRepository.js";
import type { AmountsOwedOutput } from "../../validators/chatgptTools.js";

export interface AmountsOwedSources {
  suppliers: readonly Pick<
    SupplierEntity,
    "id" | "name" | "provider" | "is_system" | "is_active"
  >[];
  balances: readonly SupplierBalance[];
  accounts: readonly AccountBalance[];
  /** The shop's secondary system ("WHISH" when the base is OMT). */
  partnerSystem: string;
}

type Party = AmountsOwedOutput["parties"][number];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The open balances of one party, per currency, in the page's words. */
export function owedBalancesOf(usd: number, lbp: number): Party["balances"] {
  const out: Party["balances"] = [];
  for (const [currency, value] of [
    ["USD", usd],
    ["LBP", lbp],
  ] as const) {
    const direction = supplierBalanceDirection(value);
    if (direction) out.push({ currency, amount: round2(Math.abs(value)), direction });
  }
  return out;
}

export function assembleAmountsOwed(src: AmountsOwedSources): AmountsOwedOutput {
  const byId = new Map(src.suppliers.map((s) => [s.id, s] as const));
  const accountByParent = new Map(
    src.accounts.map((a) => [a.account_supplier_id, a] as const),
  );
  const childIds = new Set(
    src.accounts.flatMap((a) =>
      a.children.filter((c) => !c.is_parent).map((c) => c.supplier_id),
    ),
  );

  const parties: Party[] = [];
  for (const b of src.balances) {
    const s = byId.get(b.supplier_id);
    if (!s || s.is_active === 0) continue;
    if (s.provider === src.partnerSystem) continue;
    if (childIds.has(s.id)) continue;
    const account = accountByParent.get(s.id);
    const balances = account
      ? owedBalancesOf(Number(account.total_usd || 0), Number(account.total_lbp || 0))
      : owedBalancesOf(Number(b.total_usd || 0), Number(b.total_lbp || 0));
    if (balances.length === 0) continue;
    parties.push({
      name: account?.account_name || s.name,
      kind: s.is_system === 1 ? "provider" : "supplier",
      balances,
    });
  }

  parties.sort((a, b) =>
    a.kind !== b.kind
      ? a.kind === "provider"
        ? -1
        : 1
      : a.name.localeCompare(b.name, "en"),
  );
  return { parties };
}
