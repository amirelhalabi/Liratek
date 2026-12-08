/**
 * LIRA-415 T036 — `list_debtors`' answer, assembled from the Debts page's
 * own source (`DebtService.getDebtors` → `DebtRepository.findAllDebtors`,
 * already ordered biggest first by the USD-equivalent balance). Pure: no
 * SQL (rule 13).
 *
 * - A debtor owes more than the Debts page's "outstanding" threshold in at
 *   least one currency ($0.01 / 0.5 LBP, `Debts/index.tsx`). Only POSITIVE
 *   balances are debts: a credit (the shop owes the client) is never shown
 *   as one, and is not netted into another currency.
 * - The page's order is kept as is; never re-sorted here.
 * - `total` covers every debtor matched, not only the ones shown.
 * - A name lookup also lists matched clients whose balance is settled, with
 *   `owes: []` ("owes nothing"); a client never in the ledger is not found.
 * - Phones leave as their last 3 digits only (`maskPhoneLast3`).
 */
import type { DebtorSummary } from "../../repositories/DebtRepository.js";
import { maskPhoneLast3 } from "../../utils/maskPhone.js";
import type {
  ListDebtorsInput,
  ListDebtorsOutput,
} from "../../validators/chatgptTools.js";

/** The Debts page's "still outstanding" threshold per currency. */
export const DEBT_OUTSTANDING_MIN = { USD: 0.01, LBP: 0.5 } as const;

type Owed = ListDebtorsOutput["clients"][number]["owes"];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** What one client owes the shop, per currency (positive balances only). */
export function owedOf(d: Pick<DebtorSummary, "total_debt_usd" | "total_debt_lbp">): Owed {
  const owes: Owed = [];
  if (d.total_debt_usd > DEBT_OUTSTANDING_MIN.USD) {
    owes.push({ currency: "USD", amount: round2(d.total_debt_usd) });
  }
  if (d.total_debt_lbp > DEBT_OUTSTANDING_MIN.LBP) {
    owes.push({ currency: "LBP", amount: round2(d.total_debt_lbp) });
  }
  return owes;
}

export function assembleDebtors(
  rows: readonly DebtorSummary[],
  input: ListDebtorsInput,
): ListDebtorsOutput {
  const term = input.name?.trim().toLowerCase();
  const matched = rows
    .map((d) => ({ d, owes: owedOf(d) }))
    .filter(({ d, owes }) =>
      term
        ? (d.full_name ?? "").toLowerCase().includes(term)
        : owes.length > 0,
    );

  let usd = 0;
  let lbp = 0;
  for (const { owes } of matched) {
    for (const o of owes) {
      if (o.currency === "USD") usd += o.amount;
      else lbp += o.amount;
    }
  }
  const total: ListDebtorsOutput["total"] = [];
  if (usd !== 0) total.push({ currency: "USD", amount: round2(usd) });
  if (lbp !== 0) total.push({ currency: "LBP", amount: round2(lbp) });

  const shown = matched.slice(0, input.limit);
  return {
    total,
    clients: shown.map(({ d, owes }) => ({
      client_id: d.id,
      name: d.full_name,
      phone_last3: maskPhoneLast3(d.phone_number),
      owes,
    })),
    more_count: matched.length - shown.length,
  };
}
