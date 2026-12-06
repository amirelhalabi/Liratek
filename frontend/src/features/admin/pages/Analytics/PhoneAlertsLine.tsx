/**
 * One line under the overall status: are WhatsApp alerts on (to which
 * number's last digits), how the last message went, and "Send test alert".
 * Off or half set up says which server settings are missing. The alerts
 * themselves are sent by the server's timer (backend `health/alerts.ts`).
 */
import { useTranslation } from "react-i18next";
import { MessageCircle } from "lucide-react";
import { useFormat } from "@/i18n/useFormat";
import {
  useHealthAlertStatusQuery,
  useSendHealthTestAlertMutation,
} from "../../hooks/usePlatformHealth";

export function PhoneAlertsLine() {
  const { t } = useTranslation("admin");
  const { formatDateTime } = useFormat();
  const { data } = useHealthAlertStatusQuery();
  const test = useSendHealthTestAlertMutation();
  if (!data) return null;

  const last = data.lastSend;
  return (
    <div
      data-testid="health-alerts"
      className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-slate-700/50 bg-slate-800/60 px-4 py-2 text-xs"
    >
      <MessageCircle size={14} className="text-slate-400" aria-hidden="true" />
      <span className={data.state === "on" ? "text-emerald-300" : "text-slate-300"}>
        {data.state === "on"
          ? t("analytics.alerts.on", { last4: data.toLast4 ?? "" })
          : data.state === "partial"
            ? t("analytics.alerts.partial", { missing: data.missing.join(", ") })
            : t("analytics.alerts.off")}
      </span>
      {last && (
        <span className={last.ok ? "text-slate-400" : "text-red-400"}>
          {last.ok
            ? t("analytics.alerts.lastOk", {
                kind: t(`analytics.alerts.kind.${last.kind}`),
                time: formatDateTime(new Date(last.at)),
              })
            : t("analytics.alerts.lastFailed", {
                kind: t(`analytics.alerts.kind.${last.kind}`),
                time: formatDateTime(new Date(last.at)),
                error: last.error ?? "",
              })}
        </span>
      )}
      {data.state === "on" && (
        <button
          type="button"
          onClick={() => test.mutate()}
          disabled={test.isPending}
          className="ms-auto rounded-lg border border-slate-600 px-2.5 py-1 text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-50 transition-colors"
        >
          {test.isPending ? t("analytics.alerts.sending") : t("analytics.alerts.sendTest")}
        </button>
      )}
    </div>
  );
}
