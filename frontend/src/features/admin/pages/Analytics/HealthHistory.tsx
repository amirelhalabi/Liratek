/** LIRA-412 US2 — one check's last 7 days, newest first (FR-007). */
import { useTranslation } from "react-i18next";
import type { HealthCheckId } from "@liratek/core";
import { formatNumber } from "@liratek/ui/i18n/format";
import { useFormat } from "@/i18n/useFormat";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import { useHealthHistoryQuery } from "../../hooks/usePlatformHealth";
import { HealthStatusBadge } from "./HealthStatusBadge";

export function HealthHistory({ checkId }: { checkId: HealthCheckId }) {
  const { t } = useTranslation("admin");
  const { formatDateTime } = useFormat();
  const query = useHealthHistoryQuery(checkId, true);

  if (query.isLoading) {
    return (
      <p className="text-xs text-slate-400">{t("analytics.history.loading")}</p>
    );
  }
  if (query.isError) {
    return (
      <p className="text-xs text-red-400">{t("analytics.history.failed")}</p>
    );
  }
  const rows = query.data ?? [];
  if (rows.length === 0) {
    return (
      <p className="text-xs text-slate-400">{t("analytics.history.empty")}</p>
    );
  }
  return (
    <ul
      aria-label={t("analytics.history.title")}
      className="max-h-64 overflow-y-auto divide-y divide-slate-700 rounded-lg border border-slate-700 bg-slate-900"
    >
      {rows.map((row, i) => (
        <li
          key={`${row.checkedAt}-${i}`}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs"
        >
          <span className="text-slate-400 tabular-nums">
            {formatDateTime(parseDbDate(row.checkedAt))}
          </span>
          <HealthStatusBadge status={row.status} />
          <span className="flex-1 min-w-0 text-slate-200">{row.summary}</span>
          {row.value !== null && (
            <span className="text-slate-400 tabular-nums">
              {formatNumber(row.value)}
            </span>
          )}
          <span className="text-slate-500">
            {t(`analytics.history.trigger.${row.trigger}`)}
          </span>
        </li>
      ))}
    </ul>
  );
}
