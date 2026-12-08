/**
 * LIRA-415 US6 — Settings › People › ChatGPT (web app, shop admins).
 *
 * Lists the shop's ChatGPT connections: who connected it ("connected by" is
 * the admin's name as at connecting — a snapshot, rule 31), when, and when
 * ChatGPT last used it. Disconnect asks in the page first, then ends the
 * connection at once (the next ChatGPT request is refused). Ended
 * connections stay listed for 30 days, without a button.
 *
 * Empty state: shown whenever no connection is ACTIVE, even if recently
 * ended ones are listed below it — the question the admin has is "is
 * ChatGPT connected right now?".
 *
 * Hidden on the desktop app (`isElectron()`: no ChatGPT connection there)
 * and for staff. Data through `useApi()` + TanStack Query (rule 19).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "@liratek/ui";
import type { ChatGptConnectionSummary } from "@liratek/core";
import { isElectron } from "@/api/backendApi";
import { useAuth } from "@/features/auth/context/AuthContext";
import { useFormat } from "@/i18n/useFormat";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import { newIdempotencyKey } from "@/shared/hooks/useIdempotencyKey";
import logger from "@/utils/logger";
import { activityAge } from "./devicesFormat";
import { ChatGptRecentQuestions } from "./ChatGptRecentQuestions";
import {
  SETTINGS_DANGER_BUTTON,
  SETTINGS_SECONDARY_BUTTON,
} from "./settingsUi";

const CHATGPT_CONNECTION_KEYS = {
  list: ["settings", "chatgpt-connections"] as const,
};

/** The pending confirmation: which connection, and its one-time key. */
interface PendingDisconnect {
  id: number;
  idempotencyKey: string;
}

function ChatGptConnectionsList() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { t } = useTranslation("settings");
  const { formatDate } = useFormat();
  const [pending, setPending] = useState<PendingDisconnect | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: CHATGPT_CONNECTION_KEYS.list,
    queryFn: () => api.getChatGptConnections(),
  });

  const disconnect = useMutation({
    mutationFn: (p: PendingDisconnect) =>
      api.disconnectChatGptConnection(p.id, {
        idempotencyKey: p.idempotencyKey,
      }),
    onSuccess: (res) => {
      if (res.success) {
        setPending(null);
        setActionError(null);
      } else {
        // Keep the same key: a retry of this press is the same request.
        setActionError(res.error ?? t("chatgpt.disconnectFailed"));
      }
    },
    onError: (err) => {
      logger.error("Failed to disconnect ChatGPT:", err);
      setActionError(t("chatgpt.disconnectFailed"));
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: CHATGPT_CONNECTION_KEYS.list,
      }),
  });

  const lastUsed = (iso: string | null): string => {
    if (!iso) return t("chatgpt.notUsed");
    // Ages are measured from when the list was read (pure during render).
    const age = activityAge(iso, list.dataUpdatedAt);
    const when =
      age.unit === "now"
        ? t("chatgpt.age.now")
        : t(`chatgpt.age.${age.unit}`, { n: age.n });
    return t("chatgpt.lastUsed", { when });
  };

  if (list.isLoading) {
    return <p className="text-sm text-slate-400">{t("chatgpt.loading")}</p>;
  }
  if (list.isError) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300"
      >
        {t("chatgpt.loadFailed")}
      </div>
    );
  }

  const connections = list.data?.connections ?? [];
  const active = connections.filter((c) => c.status === "active");
  const ended = connections.filter((c) => c.status !== "active");

  const row = (c: ChatGptConnectionSummary) => {
    const isActive = c.status === "active";
    return (
      <li key={c.id} className="space-y-2">
        <div
          data-testid={`chatgpt-connection-${c.id}`}
          className={`flex flex-wrap items-center justify-between gap-3 bg-slate-800 rounded-xl border border-slate-700/50 p-4 ${isActive ? "" : "opacity-70"}`}
        >
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm text-white">
              <span title={t("chatgpt.connectedByHint")}>
                {t("chatgpt.connectedBy", { name: c.connected_by })}
              </span>
              <span className="text-slate-400">
                {" · "}
                {t("chatgpt.connectedOn", {
                  date: formatDate(parseDbDate(c.consented_at)),
                })}
              </span>
            </p>
            <p className="text-xs text-slate-400">
              {isActive
                ? lastUsed(c.last_used_at)
                : c.ended_at
                  ? t("chatgpt.endedOn", {
                      status: t(`chatgpt.status.${c.status}`),
                      date: formatDate(parseDbDate(c.ended_at)),
                    })
                  : t(`chatgpt.status.${c.status}`)}
            </p>
          </div>
          {isActive && (
            <button
              type="button"
              onClick={() => {
                setActionError(null);
                setPending({ id: c.id, idempotencyKey: newIdempotencyKey() });
              }}
              disabled={disconnect.isPending}
              className={SETTINGS_DANGER_BUTTON}
            >
              {t("chatgpt.disconnect")}
            </button>
          )}
        </div>
        {pending?.id === c.id && (
          <div
            role="dialog"
            aria-labelledby={`chatgpt-confirm-${c.id}`}
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3"
          >
            <p
              id={`chatgpt-confirm-${c.id}`}
              className="text-sm font-semibold text-amber-200"
            >
              {t("chatgpt.confirmTitle")}
            </p>
            <p className="mt-1 text-sm text-amber-100/80">
              {t("chatgpt.confirmBody")}
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate(pending)}
                className={SETTINGS_DANGER_BUTTON}
              >
                {disconnect.isPending
                  ? t("chatgpt.disconnecting")
                  : t("chatgpt.disconnect")}
              </button>
              <button
                type="button"
                disabled={disconnect.isPending}
                onClick={() => {
                  setPending(null);
                  setActionError(null);
                }}
                className={SETTINGS_SECONDARY_BUTTON}
              >
                {t("chatgpt.cancel")}
              </button>
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300"
        >
          {actionError}
        </div>
      )}
      {active.length === 0 ? (
        <div className="bg-slate-800 rounded-xl border border-slate-700/50 p-4">
          <p className="text-sm text-white">{t("chatgpt.notConnected")}</p>
          <p className="mt-1 text-sm text-slate-400">
            {t("chatgpt.howToConnect")}
          </p>
        </div>
      ) : (
        <ul className="space-y-3">{active.map(row)}</ul>
      )}
      {ended.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            {t("chatgpt.recentlyEnded")}
          </h3>
          <ul className="space-y-3">{ended.map(row)}</ul>
        </section>
      )}
    </div>
  );
}

/** The connections, then (US7) the recent questions — each with its own
 *  loading and error states, so one failing never hides the other. */
function ChatGptConnectionsInner() {
  return (
    <div className="space-y-6">
      <ChatGptConnectionsList />
      <ChatGptRecentQuestions />
    </div>
  );
}

export default function ChatGptConnectionsTab() {
  const { user } = useAuth();
  // Checked before anything mounts, so staff and the desktop never read.
  if (isElectron() || user?.role !== "admin") return null;
  return <ChatGptConnectionsInner />;
}
