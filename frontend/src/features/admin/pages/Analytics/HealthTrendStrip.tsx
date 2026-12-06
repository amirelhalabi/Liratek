/**
 * Analytics charts — one card's last 7 days as a strip of small blocks
 * (4 hours each for 5-minute checks, a day each for daily ones), coloured by
 * the worst result in the block, plus the share of results that were
 * healthy. Each block names its time and status on hover, and the whole
 * strip has a text label, so colour is never the only signal.
 */
import { useTranslation } from "react-i18next";
import type { HealthCheckTrend, HealthStatus } from "@liratek/core";
import { useFormat } from "@/i18n/useFormat";

const BLOCK_CLASSES: Record<HealthStatus, string> = {
  green: "bg-emerald-500/70",
  amber: "bg-amber-400/80",
  red: "bg-red-400/90",
  grey: "bg-slate-500/70",
};

export function HealthTrendStrip({ trend }: { trend: HealthCheckTrend }) {
  const { t } = useTranslation("admin");
  const { formatDateTime } = useFormat();
  const share =
    trend.healthyPct === null
      ? t("analytics.trend.noData")
      : t("analytics.trend.healthyShare", { pct: trend.healthyPct });

  return (
    <div data-testid="health-trend-strip">
      <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
        <span>{t("analytics.trend.last7Days")}</span>
        <span className="tabular-nums">{share}</span>
      </div>
      <div
        role="img"
        aria-label={`${t("analytics.trend.last7Days")}: ${share}`}
        className="flex gap-[2px] h-5"
      >
        {trend.buckets.map((b) => {
          const status = b.status
            ? t(`analytics.status.${b.status}`)
            : t("analytics.trend.noResult");
          return (
            <span
              key={b.start}
              title={`${formatDateTime(new Date(b.start))} — ${status}`}
              data-status={b.status ?? "none"}
              className={`flex-1 rounded-[2px] ${b.status ? BLOCK_CLASSES[b.status] : "bg-slate-700/40"}`}
            />
          );
        })}
      </div>
    </div>
  );
}
