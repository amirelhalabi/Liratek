import { Activity } from "lucide-react";
import { useTranslation } from "react-i18next";

/**
 * LIRA-412 US1 — the superadmin Analytics tab. A placeholder for now: the
 * health checks (US2+) come later. No backend calls on purpose.
 */
export function AnalyticsPage() {
  const { t } = useTranslation("admin");
  return (
    <div className="h-full p-6">
      <h1 className="text-2xl font-bold text-white mb-6">
        {t("analytics.title")}
      </h1>
      <div className="bg-slate-800 rounded-xl border border-slate-700/50 p-10 text-center">
        <Activity className="w-8 h-8 text-violet-400 mx-auto mb-3" />
        <p className="text-white">{t("analytics.comingSoon")}</p>
        <p className="mt-1 text-sm text-slate-400">
          {t("analytics.comingSoonHint")}
        </p>
      </div>
    </div>
  );
}

export default AnalyticsPage;
