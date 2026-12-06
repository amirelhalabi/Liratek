/**
 * LIRA-412 US2 — one check's last 7 days, newest first (FR-007). A run of
 * the same result is one line ("Healthy · 5 checks", from → to, the value
 * range); a problem keeps its own text, and a single check or a "Check now"
 * is shown as it was.
 */
import { useTranslation } from "react-i18next";
import { groupHealthHistory, type HealthCheckId } from "@liratek/core";
import { formatNumber } from "@liratek/ui/i18n/format";
import { useFormat } from "@/i18n/useFormat";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import { useHealthHistoryQuery } from "../../hooks/usePlatformHealth";
import { HealthStatusBadge } from "./HealthStatusBadge";

export function HealthHistory({ checkId }: { checkId: HealthCheckId }) {
  const { t } = useTranslation("admin");
  const { formatDateTime, formatTime } = useFormat();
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
  const rows = groupHealthHistory(query.data ?? []);
  if (rows.length === 0) {
    return (
      <p className="text-xs text-slate-400">{t("analytics.history.empty")}</p>
    );
  }
  return (
    <ul
      aria-label={t("analytics.history.title")}
      className="divide-y divide-slate-700 rounded-lg border border-slate-700 bg-slate-900"
    >
      {rows.map((row, i) => {
        const many = row.count > 1;
        const from = parseDbDate(row.from);
        const to = parseDbDate(row.to);
        const sameDay = from.toDateString() === to.toDateString();
        return (
          <li
            key={`${row.to}-${i}`}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs"
          >
            <span className="text-slate-400 tabular-nums">
              {many
                ? `${formatDateTime(from)} – ${sameDay ? formatTime(to) : formatDateTime(to)}`
                : formatDateTime(to)}
            </span>
            <HealthStatusBadge status={row.status} />
            <span className="flex-1 min-w-0 text-slate-200">
              {/* A healthy run's own texts differ only in the figure. */}
              {many && row.status === "green" ? null : row.summary}
              {many && (
                <span className="text-slate-400">
                  {row.status === "green" ? "" : " · "}
                  {t("analytics.history.checks", { count: row.count })}
                </span>
              )}
            </span>
            {row.valueMax !== null && (
              <span className="text-slate-400 tabular-nums">
                {row.valueMin !== null && row.valueMin !== row.valueMax
                  ? `${formatNumber(row.valueMin)}–${formatNumber(row.valueMax)}`
                  : formatNumber(row.valueMax)}
              </span>
            )}
            {!many && (
              <span className="text-slate-500">
                {t(`analytics.history.trigger.${row.trigger}`)}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
