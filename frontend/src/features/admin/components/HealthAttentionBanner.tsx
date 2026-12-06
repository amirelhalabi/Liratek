/**
 * LIRA-412 US5 — the Dashboard's banner when any health card is shown red:
 * "N services need attention", linking to Analytics. Counts red cards only
 * (the contract's `overall.attention` also counts amber).
 *
 * It must never block the Dashboard: while loading, on a failed read, or
 * with nothing red, it renders nothing.
 */
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { XCircle } from "lucide-react";
import { usePlatformHealthQuery } from "../hooks/usePlatformHealth";

export function HealthAttentionBanner() {
  const { t } = useTranslation("admin");
  const { data } = usePlatformHealthQuery();
  const red = data?.checks.filter((c) => c.shownStatus === "red").length ?? 0;
  if (red === 0) return null;
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-3 px-4 py-3 rounded-xl border border-red-500/30 bg-red-500/10 text-sm text-red-300"
    >
      <XCircle size={18} aria-hidden="true" />
      <span className="font-medium">{t("analytics.banner", { count: red })}</span>
      <Link
        to="/admin/analytics"
        className="ms-auto text-red-200 underline hover:text-white"
      >
        {t("analytics.bannerLink")}
      </Link>
    </div>
  );
}
