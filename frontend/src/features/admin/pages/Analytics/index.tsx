import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import {
  HEALTH_CHECK_GROUPS,
  overallHealthStatus,
  type HealthCheckTrend,
  type HealthCheckView,
  type PlatformHealthSummary,
} from "@liratek/core";
import {
  useHealthTrendsQuery,
  usePlatformHealthQuery,
} from "../../hooks/usePlatformHealth";
import { CostsSection } from "./CostsSection";
import { HealthCard } from "./HealthCard";
import { PhoneAlertsLine } from "./PhoneAlertsLine";
import { HealthStatusBadge } from "./HealthStatusBadge";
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

/** One section of cards (HEALTH_CHECK_GROUPS), with the worst status of its cards. */
function HealthGroup({
  groupId,
  checks,
  trends,
}: {
  groupId: (typeof HEALTH_CHECK_GROUPS)[number]["id"];
  checks: HealthCheckView[];
  trends: HealthCheckTrend[] | undefined;
}) {
  const { t } = useTranslation("admin");
  const headingId = `health-group-${groupId}`;
  if (checks.length === 0) return null;
  return (
    <section aria-labelledby={headingId} data-testid={headingId}>
      <div className="flex items-center gap-2 mb-2">
        <h2 id={headingId} className="text-sm font-semibold uppercase tracking-wide text-slate-400">
          {t(`analytics.groups.${groupId}`)}
        </h2>
        <HealthStatusBadge status={overallHealthStatus(checks.map((c) => c.shownStatus))} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {checks.map((check) => (
          <HealthCard
            key={check.id}
            check={check}
            trend={trends?.find((tr) => tr.id === check.id)}
          />
        ))}
      </div>
    </section>
  );
}

/**
 * LIRA-412 US2 — the superadmin Analytics tab: platform health at a glance.
 * One overall line and one card per check; re-read every 60 s while open.
 */
export function AnalyticsPage() {
  const { t } = useTranslation("admin");
  const { data, isLoading, isError, refetch, isFetching } = usePlatformHealthQuery();
  // Charts load on their own: the cards never wait for them, and a failed
  // read only hides the charts.
  const trends = useHealthTrendsQuery();

  return (
    <div className="h-full p-6">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold text-white">{t("analytics.title")}</h1>
        <button
          onClick={() => {
            void refetch();
            void trends.refetch();
          }}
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
          <PhoneAlertsLine />
          <div className="grid gap-x-6 gap-y-8 2xl:grid-cols-2">
            {HEALTH_CHECK_GROUPS.map((g) => (
              <HealthGroup
                key={g.id}
                groupId={g.id}
                checks={g.checks
                  .map((id) => data.checks.find((c) => c.id === id))
                  .filter((c): c is HealthCheckView => c !== undefined)}
                trends={trends.data}
              />
            ))}
          </div>
          <CostsSection />
        </>
      )}
    </div>
  );
}

export default AnalyticsPage;
