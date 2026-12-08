/**
 * LIRA-415 T033 — `get_sales_summary`'s answer, assembled from the
 * Transactions page's own Summary (`TransactionSummaryService.summarize`,
 * `group_by: "type"`, one day). Pure: no SQL, no clock (rules 13, 27) —
 * "today" is passed in by the caller.
 *
 * Mapping (one rule, used for the totals, the kinds and the refunds):
 * a summary line becomes one entry per currency whose volume is not 0, and
 * that entry carries the line's count (summary lines count transactions,
 * not currencies). `count` at the top is the day's count, once.
 */
import {
  SUMMARY_MODULE_LABELS,
  type SummaryModuleKey,
} from "../../utils/transactionListFilter.js";
import type { TransactionSummaryResult } from "../../validators/transactionSummary.js";
import type { SalesSummaryOutput } from "../../validators/chatgptTools.js";
import type { ChatGptLocale } from "../../repositories/ChatGptConnectionRepository.js";

/**
 * Arabic names of the Summary's Type rows. The page shows
 * `packages/ui/src/i18n/locales/ar/audit.json` `summary.modules`, which the
 * API image cannot read (backend/Dockerfile ships only core + backend, the
 * same reason as `backend/src/api/oauthStrings.ts`). This is therefore a
 * GUARDED copy: `ChatGptToolService.sales.test.ts` fails the moment it and
 * the page's file disagree, key for key. English is `SUMMARY_MODULE_LABELS`
 * itself (guarded against the en file by the same test).
 */
export const SALES_KIND_LABELS_AR: Readonly<Record<SummaryModuleKey, string>> =
  {
    sales: "المبيعات",
    financial: "التحويلات والفواتير",
    telecom: "MTC / Alfa",
    exchange: "صرف العملات",
    loto: "لوتو",
    repairs: "التصليحات",
    services: "الخدمات",
    expenses: "المصاريف",
    vouchers: "القسائم",
    holdMoney: "الأمانات",
    debts: "الديون والحسابات",
    suppliers: "الموردون",
    partners: "الشركاء",
    drawers: "الصناديق",
    basket: "سلة الجلسة",
    discounts: "الخصومات",
    refunds: "المرتجعات",
    clients: "الزبائن",
  };

/** A Summary Type row's name in the connection's locale; an unknown
 *  (newer) module reads as its own key. */
export function salesKindLabel(key: string, locale: ChatGptLocale): string {
  const labels = locale === "ar" ? SALES_KIND_LABELS_AR : SUMMARY_MODULE_LABELS;
  return (labels as Record<string, string | undefined>)[key] ?? key;
}

type CurrencyLine = { currency: "USD" | "LBP"; total: number; count: number };

/** One entry per currency with a non-zero volume, carrying `count`. */
export function perCurrencyLines(
  count: number,
  usd: number,
  lbp: number,
): CurrencyLine[] {
  const out: CurrencyLine[] = [];
  if (usd !== 0) out.push({ currency: "USD", total: usd, count });
  if (lbp !== 0) out.push({ currency: "LBP", total: lbp, count });
  return out;
}

/** The answer for a day that has not happened yet in the shop's zone. */
export function futureDaySalesSummary(day: string): SalesSummaryOutput {
  return {
    day,
    count: 0,
    currencies: [],
    by_kind: [],
    refunds: [],
    note: "no_data_yet",
  };
}

/** Assemble the tool's answer from the page's own Summary result. */
export function assembleSalesSummary(
  day: string,
  summary: TransactionSummaryResult,
  locale: ChatGptLocale,
): SalesSummaryOutput {
  const refunded = summary.refunded;
  return {
    day,
    count: summary.total.count,
    currencies: perCurrencyLines(
      summary.total.count,
      summary.total.volume_usd,
      summary.total.volume_lbp,
    ),
    by_kind: summary.rows.flatMap((row) =>
      perCurrencyLines(row.count, row.volume_usd, row.volume_lbp).map(
        (line) => ({ kind_label: salesKindLabel(row.key, locale), ...line }),
      ),
    ),
    refunds: refunded
      ? perCurrencyLines(
          refunded.count,
          refunded.volume_usd,
          refunded.volume_lbp,
        )
      : [],
  };
}
