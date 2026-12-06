/**
 * Analytics charts — the last 24 hours of one card's figure (response time,
 * memory, disk, backup lag) as a small area chart. The current figure sits
 * above it with its unit. Amber/red bands from HEALTH_TREND_CHARTS show as
 * dashed lines once the line comes near them (recharts drops a reference
 * line outside the visible range).
 */
import { useTranslation } from "react-i18next";
import {
  Area,
  AreaChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  YAxis,
} from "recharts";
import {
  HEALTH_TREND_CHARTS,
  type HealthCheckId,
  type HealthStatus,
  type HealthTrendPoint,
} from "@liratek/core";
import { formatNumber } from "@liratek/ui/i18n/format";
import { useFormat } from "@/i18n/useFormat";

const LINE_COLORS: Record<HealthStatus, string> = {
  green: "#34d399",
  amber: "#fbbf24",
  red: "#f87171",
  grey: "#94a3b8",
};

/** The checks that have a line (the keys of HEALTH_TREND_CHARTS). */
type ChartedCheckId = "app" | "fly_machine" | "fly_volume" | "backups";

interface Props {
  checkId: HealthCheckId;
  status: HealthStatus;
  /** The card's current figure (null = none). */
  value: number | null;
  /** Oldest first; undefined while loading. */
  series: HealthTrendPoint[] | undefined;
}

export function HealthSparkline({ checkId, status, value, series }: Props) {
  const { t } = useTranslation("admin");
  const { formatTime } = useFormat();
  const chart = HEALTH_TREND_CHARTS[checkId];
  if (!chart) return null;
  const metricKey = `analytics.trend.metric.${checkId as ChartedCheckId}` as const;

  const withUnit = (v: number) =>
    t(`analytics.trend.unit.${chart.unit}`, { value: formatNumber(v) });
  const color = LINE_COLORS[status];
  const points = series ?? [];
  const max = points.reduce((m, p) => Math.max(m, p.v), 0);

  return (
    <div data-testid="health-sparkline">
      <div className="flex items-baseline justify-between text-[11px] text-slate-500">
        <span>
          {t(metricKey)} · {t("analytics.trend.last24h")}
        </span>
        {value !== null && checkId !== "fly_machine" && (
          <span className="text-sm font-semibold text-slate-200 tabular-nums">
            {withUnit(value)}
          </span>
        )}
        {checkId === "fly_machine" && points.length > 0 && (
          <span className="text-sm font-semibold text-slate-200 tabular-nums">
            {withUnit(points[points.length - 1]!.v)}
          </span>
        )}
      </div>
      <div className="h-14 -mx-1">
        {points.length < 2 ? (
          <p className="h-full flex items-center text-[11px] text-slate-500 px-1">
            {t("analytics.trend.notEnough")}
          </p>
        ) : (
          <ResponsiveContainer
            width="100%"
            height="100%"
            initialDimension={{ width: 300, height: 56 }}
          >
            <AreaChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
              <defs>
                <linearGradient id={`spark-${checkId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={color} stopOpacity={0} />
                </linearGradient>
              </defs>
              <YAxis hide domain={[0, Math.max(max * 1.25, 1)]} />
              {chart.amber !== null && (
                <ReferenceLine y={chart.amber} stroke={LINE_COLORS.amber} strokeDasharray="3 3" strokeOpacity={0.6} />
              )}
              {chart.red !== null && (
                <ReferenceLine y={chart.red} stroke={LINE_COLORS.red} strokeDasharray="3 3" strokeOpacity={0.6} />
              )}
              <Tooltip
                cursor={{ stroke: "#475569" }}
                content={({ active, payload }) => {
                  const p = payload?.[0]?.payload as HealthTrendPoint | undefined;
                  if (!active || !p) return null;
                  return (
                    <div className="rounded-md border border-slate-600 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 shadow">
                      <span className="text-slate-400">{formatTime(new Date(p.t))}</span>{" "}
                      <span className="font-semibold tabular-nums">{withUnit(p.v)}</span>
                    </div>
                  );
                }}
              />
              <Area
                type="monotone"
                dataKey="v"
                stroke={color}
                strokeWidth={1.5}
                fill={`url(#spark-${checkId})`}
                isAnimationActive={false}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
