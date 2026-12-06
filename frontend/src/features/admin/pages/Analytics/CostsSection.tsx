/**
 * LIRA-412 phase 2 — "Costs this month": the month-so-far total, a bar
 * showing each service's share of it, and one card per service (Fly, Vercel,
 * Cloudflare R2) with a Billed / Estimate label, the whole-month projection,
 * the breakdown and a link to the service's own billing page. A service
 * that is not connected or failed shows why, and adds nothing to the total.
 */
import { useTranslation } from "react-i18next";
import { ExternalLink, RefreshCw } from "lucide-react";
import type { CostServiceId, CostView } from "@liratek/core";
import { formatMoney } from "@liratek/ui/i18n/format";
import { useFormat } from "@/i18n/useFormat";
import {
  usePlatformCostsQuery,
  useRefreshPlatformCostsMutation,
} from "../../hooks/usePlatformHealth";

const SERVICE_COLORS: Record<CostServiceId, string> = {
  fly: "bg-violet-400",
  vercel: "bg-sky-400",
  cloudflare: "bg-orange-400",
};

const usd = (v: number) =>
  formatMoney(v, "USD", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function ShareBar({
  services,
  total,
}: {
  services: CostView[];
  total: number;
}) {
  const { t } = useTranslation("admin");
  const shown = services.filter((s) => (s.monthToDateUsd ?? 0) > 0);
  if (total <= 0 || shown.length === 0) return null;
  return (
    <div className="mt-3">
      <div
        className="flex h-2.5 overflow-hidden rounded-full bg-slate-700"
        role="img"
        aria-label={t("analytics.costs.share")}
        data-testid="costs-share-bar"
      >
        {shown.map((s) => (
          <div
            key={s.id}
            className={SERVICE_COLORS[s.id]}
            style={{ width: `${((s.monthToDateUsd ?? 0) / total) * 100}%` }}
            title={`${s.label} ${usd(s.monthToDateUsd ?? 0)}`}
          />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
        {shown.map((s) => (
          <li key={s.id} className="flex items-center gap-1.5">
            <span
              className={`inline-block w-2 h-2 rounded-full ${SERVICE_COLORS[s.id]}`}
              aria-hidden="true"
            />
            {s.label} · {Math.round(((s.monthToDateUsd ?? 0) / total) * 100)}%
          </li>
        ))}
      </ul>
    </div>
  );
}

function CostCard({ cost }: { cost: CostView }) {
  const { t } = useTranslation("admin");
  const sourceLabel =
    cost.source === "billed"
      ? t("analytics.costs.billed")
      : t("analytics.costs.estimate");
  return (
    <div
      data-testid={`cost-card-${cost.id}`}
      data-status={cost.status}
      className="bg-slate-800 rounded-xl border border-slate-700/50 p-4 flex flex-col gap-2"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold text-white">
          <span
            className={`inline-block w-2.5 h-2.5 rounded-full ${SERVICE_COLORS[cost.id]}`}
            aria-hidden="true"
          />
          {cost.label}
        </h3>
        <span
          className={`text-[11px] px-2 py-0.5 rounded-full border ${
            cost.source === "billed"
              ? "border-emerald-500/40 text-emerald-300"
              : "border-slate-500/60 text-slate-300"
          }`}
        >
          {sourceLabel}
        </span>
      </div>

      {cost.status === "ok" && cost.monthToDateUsd !== null ? (
        <>
          <p className="text-2xl font-bold text-white tabular-nums">
            {usd(cost.monthToDateUsd)}
          </p>
          {cost.projectedUsd !== null && (
            <p className="text-xs text-slate-400 tabular-nums">
              {t("analytics.costs.projected", {
                value: usd(cost.projectedUsd),
              })}
            </p>
          )}
          {cost.breakdown.length > 0 && (
            <ul className="text-xs text-slate-300 divide-y divide-slate-700/60">
              {cost.breakdown.map((line) => (
                <li
                  key={line.label}
                  className="flex justify-between gap-3 py-1"
                >
                  <span className="truncate" title={line.label}>
                    {line.label}
                  </span>
                  <span className="tabular-nums shrink-0">{usd(line.usd)}</span>
                </li>
              ))}
            </ul>
          )}
          {cost.note && (
            <p className="text-[11px] text-slate-500">{cost.note}</p>
          )}
        </>
      ) : (
        <p className="text-sm text-slate-400">
          {/* A not-connected reason already reads "Not connected — set X". */}
          {cost.status === "not_connected" && cost.error ? (
            cost.error
          ) : (
            <>
              <span className="font-medium text-slate-300">
                {cost.status === "not_connected"
                  ? t("analytics.costs.notConnected")
                  : t("analytics.costs.failed")}
              </span>
              {cost.error ? ` — ${cost.error}` : ""}
            </>
          )}
        </p>
      )}

      <a
        href={cost.link}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-auto inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white"
      >
        {t("analytics.costs.openBilling")}
        <ExternalLink size={12} aria-hidden="true" />
      </a>
    </div>
  );
}

export function CostsSection() {
  const { t } = useTranslation("admin");
  const { formatDateTime } = useFormat();
  const { data, isLoading, isError } = usePlatformCostsQuery();
  const refresh = useRefreshPlatformCostsMutation();
  const checkedAt = data?.services.find((s) => s.checkedAt)?.checkedAt ?? null;

  return (
    <section
      aria-labelledby="costs-heading"
      data-testid="costs-section"
      className="mt-8"
    >
      <div className="flex items-center justify-between mb-2">
        <h2
          id="costs-heading"
          className="text-sm font-semibold uppercase tracking-wide text-slate-400"
        >
          {t("analytics.costs.title")}
        </h2>
        <button
          type="button"
          onClick={() => refresh.mutate()}
          disabled={refresh.isPending}
          className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white px-2.5 py-1 rounded-lg border border-slate-600 hover:border-slate-500 disabled:opacity-50 transition-colors"
        >
          <RefreshCw
            size={12}
            className={refresh.isPending ? "animate-spin" : ""}
            aria-hidden="true"
          />
          {t("analytics.costs.refresh")}
        </button>
      </div>

      {isLoading ? (
        <p className="text-slate-400 text-sm">{t("analytics.costs.loading")}</p>
      ) : isError || !data ? (
        <p className="text-red-400 text-sm">
          {t("analytics.costs.loadFailed")}
        </p>
      ) : (
        <>
          <div className="bg-slate-800 rounded-xl border border-slate-700/50 p-4 mb-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs text-slate-400">
                {t("analytics.costs.total")}
              </span>
              {checkedAt && (
                <span className="text-[11px] text-slate-500">
                  {t("analytics.costs.checkedAt", {
                    time: formatDateTime(new Date(checkedAt)),
                  })}
                </span>
              )}
            </div>
            <p
              data-testid="costs-total"
              className="text-3xl font-bold text-white tabular-nums"
            >
              {usd(data.totalMonthToDateUsd)}
            </p>
            <ShareBar
              services={data.services}
              total={data.totalMonthToDateUsd}
            />
            <p className="mt-3 text-[11px] text-slate-500">
              {t("analytics.costs.estimateHint")}
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {data.services.map((s) => (
              <CostCard key={s.id} cost={s} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
