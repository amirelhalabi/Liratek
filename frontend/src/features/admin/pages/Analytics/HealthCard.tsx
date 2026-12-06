/**
 * LIRA-412 US2 — one service's card: status (icon + text label), the reason
 * in plain words, the one figure, when it was last checked (or "stale
 * since", or "No result yet"), a link to the service's own page, "Check
 * now", and the 7-day history behind a toggle.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, ExternalLink, RefreshCw } from "lucide-react";
import type { HealthCheckTrend, HealthCheckView } from "@liratek/core";
import { useFormat } from "@/i18n/useFormat";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import { useRunHealthCheckMutation } from "../../hooks/usePlatformHealth";
import { HealthHistory } from "./HealthHistory";
import { HealthSparkline } from "./HealthSparkline";
import { HealthTrendStrip } from "./HealthTrendStrip";
import { HealthStatusBadge } from "./HealthStatusBadge";
import { formatHealthAgo } from "./healthStatus";

/** Card border per shown status (the badge carries the label). */
const CARD_BORDER: Record<HealthCheckView["shownStatus"], string> = {
  green: "border-slate-700/50",
  amber: "border-amber-500/40",
  red: "border-red-500/50",
  grey: "border-slate-700/50",
};

export function HealthCard({
  check,
  trend,
}: {
  check: HealthCheckView;
  /** The card's charts; undefined while loading or if they failed. */
  trend?: HealthCheckTrend | undefined;
}) {
  const { t } = useTranslation("admin");
  const { formatDateTime } = useFormat();
  const run = useRunHealthCheckMutation();
  const [open, setOpen] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const wordRunError = (err: unknown): string => {
    const e = err as { code?: unknown; retryAfterSeconds?: unknown } | null;
    if (e?.code === "TOO_SOON" && typeof e.retryAfterSeconds === "number") {
      return t("analytics.tooSoon", { seconds: e.retryAfterSeconds });
    }
    if (e?.code === "CHECKS_OFF") return t("analytics.checksOff");
    return t("analytics.runFailed");
  };

  const checkNow = async () => {
    setRunError(null);
    try {
      await run.mutateAsync(check.id);
    } catch (err) {
      setRunError(wordRunError(err));
    }
  };

  let when: string;
  if (!check.checkedAt) {
    when = t("analytics.noResult");
  } else if (check.stale) {
    when = t("analytics.staleSince", {
      date: formatDateTime(parseDbDate(check.checkedAt)),
    });
  } else {
    when = t("analytics.lastChecked", { when: formatHealthAgo(check.checkedAt, t) });
  }

  const titleId = `health-card-${check.id}`;
  return (
    <article
      aria-labelledby={titleId}
      data-status={check.shownStatus}
      data-testid={`health-card-${check.id}`}
      className={`bg-slate-800 rounded-xl border p-4 flex flex-col gap-3 ${CARD_BORDER[check.shownStatus]}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={titleId} className="text-sm font-semibold text-white">
            {check.label}
          </h3>
          <p className="text-xs text-slate-500">{check.service}</p>
        </div>
        <HealthStatusBadge status={check.shownStatus} testId="health-status" />
      </div>

      <p className="text-sm text-slate-200">{check.summary}</p>

      <HealthSparkline
        checkId={check.id}
        status={check.shownStatus}
        value={check.value}
        series={trend?.series ?? undefined}
      />

      {trend && <HealthTrendStrip trend={trend} />}

      <p className="text-xs text-slate-400">{when}</p>

      {runError && (
        <p role="alert" className="text-xs text-red-400">
          {runError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={checkNow}
          disabled={run.isPending}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-600 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-50 transition-colors"
        >
          <RefreshCw
            size={14}
            className={run.isPending ? "animate-spin" : ""}
            aria-hidden="true"
          />
          {run.isPending ? t("analytics.checking") : t("analytics.checkNow")}
        </button>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-600 text-xs text-slate-300 hover:bg-slate-700 transition-colors"
        >
          {open ? (
            <ChevronUp size={14} aria-hidden="true" />
          ) : (
            <ChevronDown size={14} aria-hidden="true" />
          )}
          {open ? t("analytics.hideHistory") : t("analytics.showHistory")}
        </button>
        <a
          href={check.link}
          target="_blank"
          rel="noopener noreferrer"
          className="ms-auto flex items-center gap-1 text-xs text-violet-300 hover:text-violet-200"
        >
          {t("analytics.openService", { service: check.service })}
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      </div>

      {open && (
        <div>
          <p className="text-xs text-slate-400 mb-2">
            {t("analytics.history.title")}
          </p>
          <HealthHistory checkId={check.id} />
        </div>
      )}
    </article>
  );
}
