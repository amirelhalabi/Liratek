import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import type { PlatformHealthSummary } from "@liratek/core";
import { usePlatformHealthQuery } from "../../hooks/usePlatformHealth";
import { HealthCard } from "./HealthCard";
import { HEALTH_ICONS, HEALTH_TEXT_CLASSES } from "./healthStatus";

/** The one line at the top (US2): healthy, N need attention, or unknown. */
function OverallLine({ overall }: { overall: PlatformHealthSummary["overall"] }) {
  const { t } = useTranslation("admin");
  const Icon = HEALTH_ICONS[overall.status];
  let text: string;
  if (overall.attention > 0) {
    text = t("analytics.attention", { count: overall.attention });
  } else if (overall.status === "green") {
    text = t("analytics.allHealthy");
  } else {
    text = t("analytics.someUnknown");
  }
  return (
    <div
      data-testid="health-overall"
      data-status={overall.status}
      className="bg-slate-800 rounded-xl border border-slate-700/50 p-4 mb-6 flex items-center gap-3"
    >
      <Icon
        className={`w-6 h-6 ${HEALTH_TEXT_CLASSES[overall.status]}`}
        aria-hidden="true"
      />
      <p className="text-lg font-semibold text-white">{text}</p>
    </div>
  );
}

/**
 * LIRA-412 US2 — the superadmin Analytics tab: platform health at a glance.
 * One overall line and one card per check; re-read every 60 s while open.
 */
export function AnalyticsPage() {
  const { t } = useTranslation("admin");
  const { data, isLoading, isError, refetch, isFetching } = usePlatformHealthQuery();

  return (
    <div className="h-full p-6">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold text-white">{t("analytics.title")}</h1>
        <button
          onClick={() => refetch()}
          disabled={isFetching}
          className="p-2 rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-800 disabled:opacity-50 transition-colors"
          title={t("tenants.refresh")}
          aria-label={t("tenants.refresh")}
        >
          <RefreshCw size={16} className={isFetching ? "animate-spin" : ""} />
        </button>
      </div>

      {isLoading ? (
        <p className="text-slate-400">{t("analytics.loading")}</p>
      ) : isError || !data ? (
        <div className="bg-slate-800 rounded-xl border border-slate-700/50 p-10 text-center">
          <p className="text-red-400">{t("analytics.loadFailed")}</p>
          <button
            type="button"
            onClick={() => refetch()}
            className="mt-3 text-sm text-slate-300 hover:text-white px-3 py-1.5 rounded-lg border border-slate-600 hover:border-slate-500 transition-colors"
          >
            {t("analytics.retry")}
          </button>
        </div>
      ) : (
        <>
          <OverallLine overall={data.overall} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {data.checks.map((check) => (
              <HealthCard key={check.id} check={check} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default AnalyticsPage;
