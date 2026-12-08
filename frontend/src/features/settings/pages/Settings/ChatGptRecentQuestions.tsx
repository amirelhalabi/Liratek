/**
 * LIRA-415 US7 — "Recent questions" in Settings › People › ChatGPT.
 *
 * The shop's last 100 ChatGPT calls, newest first, refused ones included:
 * when, the kind of question (in the user's language), what it was about
 * (a day, or a client whose name is looked up here for display — the server
 * only ever stores the client's id), and the outcome as text plus an icon.
 *
 * Client names come from the existing client list read, and only when at
 * least one call is about a client. A client that cannot be found (deleted,
 * or the list failed) shows as "client #id".
 *
 * Its own loading / error / empty states, so a failure here never hides the
 * connections above. Data through `useApi()` + TanStack Query: `api` is only
 * read inside query functions, never in a dependency list (rule 25).
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, AlertTriangle, Ban } from "lucide-react";
import { useApi } from "@liratek/ui";
import { CHATGPT_CALLS_MAX, type ChatGptCallSummary } from "@liratek/core";
import { useFormat } from "@/i18n/useFormat";
import { parseDbDate } from "@/shared/utils/parseDbDate";

const CHATGPT_CALLS_KEYS = {
  list: ["settings", "chatgpt-calls"] as const,
  clients: ["settings", "chatgpt-calls", "client-names"] as const,
};

/** Tools the screen has a label for; anything else shows its raw name. */
const TOOL_KEYS = {
  get_sales_summary: "chatgpt.calls.tool.get_sales_summary",
  list_debtors: "chatgpt.calls.tool.list_debtors",
  get_amounts_owed: "chatgpt.calls.tool.get_amounts_owed",
  list_low_stock: "chatgpt.calls.tool.list_low_stock",
  get_shop_profile: "chatgpt.calls.tool.get_shop_profile",
} as const;

/** Refusal / failure codes (contracts/mcp-tools.md) with a plain reason. */
const REASON_KEYS = {
  invalid_token: "chatgpt.calls.reason.invalid_token",
  shop_inactive: "chatgpt.calls.reason.shop_inactive",
  not_admin: "chatgpt.calls.reason.not_admin",
  idle_expired: "chatgpt.calls.reason.idle_expired",
  rate_limited: "chatgpt.calls.reason.rate_limited",
  bad_input: "chatgpt.calls.reason.bad_input",
  failed_internal: "chatgpt.calls.reason.failed_internal",
} as const;

const OUTCOME_KEYS = {
  answered: "chatgpt.calls.outcome.answered",
  refused: "chatgpt.calls.outcome.refused",
  failed: "chatgpt.calls.outcome.failed",
} as const;

function hasKey<T extends object>(map: T, key: string): key is Extract<keyof T, string> {
  return Object.prototype.hasOwnProperty.call(map, key);
}

/** A YYYY-MM-DD as a LOCAL calendar day — never via UTC midnight (rule 27). */
function localDayDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

const OUTCOME_STYLE: Record<
  ChatGptCallSummary["outcome"],
  { Icon: typeof CheckCircle2; className: string }
> = {
  answered: { Icon: CheckCircle2, className: "text-emerald-400" },
  refused: { Icon: Ban, className: "text-amber-400" },
  failed: { Icon: AlertTriangle, className: "text-red-400" },
};

export function ChatGptRecentQuestions() {
  const api = useApi();
  const { t } = useTranslation("settings");
  const { formatDate, formatDateTime } = useFormat();

  const calls = useQuery({
    queryKey: CHATGPT_CALLS_KEYS.list,
    queryFn: () => api.getChatGptCalls(CHATGPT_CALLS_MAX),
  });

  const rows = useMemo(() => calls.data?.calls ?? [], [calls.data]);
  const needsClients = rows.some((c) => c.subject_client_id !== null);

  const clients = useQuery({
    queryKey: CHATGPT_CALLS_KEYS.clients,
    queryFn: () => api.getClients(""),
    enabled: needsClients,
  });

  const clientNames = useMemo(() => {
    const map = new Map<number, string>();
    for (const c of clients.data ?? []) map.set(c.id, c.full_name);
    return map;
  }, [clients.data]);

  const toolLabel = (tool: string): string =>
    tool === "-"
      ? t("chatgpt.calls.noTool")
      : hasKey(TOOL_KEYS, tool)
        ? t(TOOL_KEYS[tool])
        : tool;

  const subjectText = (c: ChatGptCallSummary): string | null => {
    if (c.subject_day) return formatDate(localDayDate(c.subject_day));
    if (c.subject_client_id !== null) {
      return (
        clientNames.get(c.subject_client_id) ??
        t("chatgpt.calls.client", { id: c.subject_client_id })
      );
    }
    return null;
  };

  const reasonText = (c: ChatGptCallSummary): string | null => {
    if (c.outcome === "answered") return null;
    return c.reason !== null && hasKey(REASON_KEYS, c.reason)
      ? t(REASON_KEYS[c.reason])
      : t("chatgpt.calls.reason.other");
  };

  return (
    <section className="space-y-2" aria-labelledby="chatgpt-recent-questions">
      <h3
        id="chatgpt-recent-questions"
        className="text-xs font-semibold uppercase tracking-wider text-slate-500"
      >
        {t("chatgpt.calls.title")}
      </h3>
      <p className="text-xs text-slate-400">{t("chatgpt.calls.intro")}</p>
      {calls.isLoading ? (
        <p className="text-sm text-slate-400">{t("chatgpt.calls.loading")}</p>
      ) : calls.isError ? (
        // Not role="alert": the connections' own errors use that role.
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">
          {t("chatgpt.calls.loadFailed")}
        </div>
      ) : rows.length === 0 ? (
        <div className="bg-slate-800 rounded-xl border border-slate-700/50 p-4 text-sm text-slate-400">
          {t("chatgpt.calls.empty")}
        </div>
      ) : (
        <ul className="bg-slate-800 rounded-xl border border-slate-700/50 divide-y divide-slate-700">
          {rows.map((c) => {
            const { Icon, className } = OUTCOME_STYLE[c.outcome];
            const subject = subjectText(c);
            const reason = reasonText(c);
            return (
              <li
                key={c.id}
                data-testid={`chatgpt-call-${c.id}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm"
              >
                <span className="w-40 shrink-0 text-xs text-slate-400 tabular-nums">
                  {formatDateTime(parseDbDate(c.at))}
                </span>
                <span className="w-32 shrink-0 text-white">
                  {toolLabel(c.tool)}
                </span>
                <span className="min-w-0 flex-1 truncate text-slate-300">
                  {subject ?? ""}
                </span>
                <span
                  className={`flex items-center gap-1.5 ${className}`}
                  title={reason ?? undefined}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t(OUTCOME_KEYS[c.outcome])}</span>
                  {reason && (
                    <span className="text-xs text-slate-400">· {reason}</span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
