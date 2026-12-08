/**
 * LIRA-415 US7 — "Recent questions" in Settings › People › ChatGPT.
 *
 * The shop's last 100 ChatGPT calls, newest first, refused ones included,
 * as a table (When · Question · About · Result) on the shared DataTable:
 * a compact "When" (full date and time in the tooltip), the kind of
 * question (in the user's language), what it was about (a day, or a client
 * whose name is looked up here for display — the server only ever stores
 * the client's id), and the outcome as text plus an icon.
 *
 * Owner design 2026-12-08: a burst of repeats folds into ONE row ("Sales
 * ×15", the day span) that expands to the single calls; the rule lives in
 * `groupChatGptCalls.ts` only. Result / Question filters run before
 * grouping; 20 rows a page, a folded row counting as one.
 *
 * Client names come from the existing client list read, and only when at
 * least one call is about a client. A client that cannot be found (deleted,
 * or the list failed) shows as "client #id".
 *
 * Its own loading / error / empty states, so a failure here never hides the
 * connections above. Data through `useApi()` + TanStack Query: `api` is only
 * read inside query functions, never in a dependency list (rule 25).
 */
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, AlertTriangle, Ban, ChevronRight } from "lucide-react";
import { DataTable, useApi } from "@liratek/ui";
import { DirIcon } from "@liratek/ui/components/ui/DirIcon";
import { CHATGPT_CALLS_MAX, type ChatGptCallSummary } from "@liratek/core";
import { useFormat } from "@/i18n/useFormat";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import {
  CHATGPT_TOOL_FILTERS,
  buildChatGptCallRows,
  whenKind,
  type ChatGptCallGroup,
  type ChatGptResultFilter,
  type ChatGptToolFilter,
} from "./groupChatGptCalls";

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

const RESULT_FILTERS: readonly ChatGptResultFilter[] = [
  "all",
  "answered",
  "refused",
  "failed",
];

const SELECT_CLASS =
  "bg-slate-900 border border-slate-600 rounded-lg px-2 py-1.5 text-white text-sm focus:outline-none focus:border-violet-500";

export function ChatGptRecentQuestions() {
  const api = useApi();
  const { t } = useTranslation("settings");
  const { formatDate, formatTime, formatDateTime } = useFormat();
  const [result, setResult] = useState<ChatGptResultFilter>("all");
  const [tool, setTool] = useState<ChatGptToolFilter>("all");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const calls = useQuery({
    queryKey: CHATGPT_CALLS_KEYS.list,
    queryFn: () => api.getChatGptCalls(CHATGPT_CALLS_MAX),
  });

  const rows = useMemo(() => calls.data?.calls ?? [], [calls.data]);
  const needsClients = rows.some((c) => c.subject_client_id !== null);

  // Depends on the calls and filters only — never on `expanded`: a new
  // `data` identity sends the table back to page 1.
  const groups = useMemo(
    () => buildChatGptCallRows(rows, { result, tool }),
    [rows, result, tool],
  );
  const shownCount = useMemo(
    () => groups.reduce((n, g) => n + g.calls.length, 0),
    [groups],
  );

  // Stable columns too: DataTable rebuilds its rows (and resets the page)
  // when the column list changes identity.
  const columns = useMemo(
    () => [
      // text-start: a <th> centres by default, the cells start-align
      { header: t("chatgpt.calls.col.when"), className: "py-2 pe-2 ps-3 text-start" },
      { header: t("chatgpt.calls.col.question"), className: "p-2 text-start" },
      { header: t("chatgpt.calls.col.about"), className: "p-2 text-start" },
      { header: t("chatgpt.calls.col.result"), className: "p-2 text-start" },
    ],
    [t],
  );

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

  const toolLabel = (name: string): string =>
    name === "-"
      ? t("chatgpt.calls.noTool")
      : hasKey(TOOL_KEYS, name)
        ? t(TOOL_KEYS[name])
        : name;

  const clientName = (id: number): string =>
    clientNames.get(id) ?? t("chatgpt.calls.client", { id });

  const subjectText = (c: ChatGptCallSummary): string | null => {
    if (c.subject_day) return formatDate(localDayDate(c.subject_day));
    if (c.subject_client_id !== null) return clientName(c.subject_client_id);
    return null;
  };

  const shortDay = (day: string, withYear: boolean): string =>
    formatDate(localDayDate(day), {
      month: "short",
      day: "numeric",
      ...(withYear ? { year: "numeric" } : {}),
    });

  const groupSubjectText = (g: ChatGptCallGroup): string | null => {
    if (g.firstDay && g.lastDay) {
      if (g.firstDay === g.lastDay) return formatDate(localDayDate(g.firstDay));
      const thisYear = String(new Date().getFullYear());
      const withYear =
        !g.firstDay.startsWith(thisYear) || !g.lastDay.startsWith(thisYear);
      return t("chatgpt.calls.daySpan", {
        from: shortDay(g.firstDay, withYear),
        to: shortDay(g.lastDay, withYear),
      });
    }
    if (g.clientIds.length === 1) return clientName(g.clientIds[0]!);
    if (g.clientIds.length > 1) {
      return t("chatgpt.calls.clients", { count: g.clientIds.length });
    }
    return null;
  };

  const reasonText = (c: ChatGptCallSummary): string | null => {
    if (c.outcome === "answered") return null;
    return c.reason !== null && hasKey(REASON_KEYS, c.reason)
      ? t(REASON_KEYS[c.reason])
      : t("chatgpt.calls.reason.other");
  };

  /** A folded row shows a reason only when every call shares it. */
  const groupReasonText = (g: ChatGptCallGroup): string | null => {
    const first = reasonText(g.newest);
    return g.calls.every((c) => reasonText(c) === first) ? first : null;
  };

  const whenText = (at: string): { short: string; full: string } => {
    const d = parseDbDate(at);
    const full = formatDateTime(d);
    switch (whenKind(d, new Date())) {
      case "today":
        return { short: t("chatgpt.calls.today", { time: formatTime(d) }), full };
      case "yesterday":
        return { short: t("chatgpt.calls.yesterday", { time: formatTime(d) }), full };
      case "thisYear":
        return {
          short: formatDateTime(d, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }),
          full,
        };
      default:
        return {
          short: formatDateTime(d, {
            year: "numeric",
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }),
          full,
        };
    }
  };

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const whenCell = (at: string, indent: boolean) => {
    const w = whenText(at);
    return (
      <td className={`py-2 pe-2 ${indent ? "ps-10" : "ps-3"}`}>
        <span
          data-testid="chatgpt-when"
          title={w.full}
          className="text-xs text-slate-400 tabular-nums whitespace-nowrap"
        >
          {w.short}
        </span>
      </td>
    );
  };

  const resultCell = (
    outcome: ChatGptCallSummary["outcome"],
    reason: string | null,
  ) => {
    const { Icon, className } = OUTCOME_STYLE[outcome];
    return (
      <td className="p-2">
        <span
          className={`flex items-center gap-1.5 ${className}`}
          title={reason ?? undefined}
        >
          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t(OUTCOME_KEYS[outcome])}</span>
          {reason && <span className="text-xs text-slate-400">· {reason}</span>}
        </span>
      </td>
    );
  };

  const callRow = (c: ChatGptCallSummary, child: boolean) => (
    <tr
      key={c.id}
      data-testid={`chatgpt-call-${c.id}`}
      className={`border-t border-slate-800 text-sm ${child ? "bg-slate-900/40" : "hover:bg-slate-800/50"} transition-colors`}
    >
      {whenCell(c.at, child)}
      <td className={`p-2 ${child ? "text-slate-300" : "text-white"}`}>
        {child ? (
          toolLabel(c.tool)
        ) : (
          // a chevron-wide gap, so single rows line up with folded ones
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-[18px]" aria-hidden="true" />
            {toolLabel(c.tool)}
          </span>
        )}
      </td>
      <td className="p-2 text-slate-300 max-w-[16rem] truncate">
        {subjectText(c) ?? ""}
      </td>
      {resultCell(c.outcome, reasonText(c))}
    </tr>
  );

  const renderRow = (g: ChatGptCallGroup) => {
    if (g.calls.length === 1) return callRow(g.newest, false);
    const open = expanded.has(g.key);
    const count = g.calls.length;
    return (
      <Fragment key={g.key}>
        <tr
          data-testid={`chatgpt-call-group-${g.newest.id}`}
          tabIndex={0}
          onClick={() => toggle(g.key)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle(g.key);
            }
          }}
          className="border-t border-slate-800 text-sm cursor-pointer hover:bg-slate-800/50 focus:outline-none focus-visible:bg-slate-800/70 transition-colors"
        >
          {whenCell(g.newest.at, false)}
          <td className="p-2 text-white">
            <span className="inline-flex items-center gap-1.5">
              <button
                type="button"
                aria-expanded={open}
                aria-label={
                  open
                    ? t("chatgpt.calls.collapse")
                    : t("chatgpt.calls.expand", { count })
                }
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(g.key);
                }}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-700 hover:text-white"
              >
                <span
                  className={`block transition-transform ${open ? "rotate-90" : ""}`}
                >
                  <DirIcon icon={ChevronRight} width={14} height={14} />
                </span>
              </button>
              {t("chatgpt.calls.groupQuestion", {
                tool: toolLabel(g.newest.tool),
                count,
              })}
            </span>
          </td>
          <td className="p-2 text-slate-300 max-w-[16rem] truncate">
            {groupSubjectText(g) ?? ""}
          </td>
          {resultCell(g.newest.outcome, groupReasonText(g))}
        </tr>
        {open && g.calls.map((c) => callRow(c, true))}
      </Fragment>
    );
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
        <>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-400">
              {t("chatgpt.calls.filterResult")}
              <select
                value={result}
                onChange={(e) => setResult(e.target.value as ChatGptResultFilter)}
                className={SELECT_CLASS}
              >
                {RESULT_FILTERS.map((r) => (
                  <option key={r} value={r}>
                    {r === "all"
                      ? t("chatgpt.calls.filterAll")
                      : t(OUTCOME_KEYS[r])}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-400">
              {t("chatgpt.calls.filterQuestion")}
              <select
                value={tool}
                onChange={(e) => setTool(e.target.value as ChatGptToolFilter)}
                className={SELECT_CLASS}
              >
                <option value="all">{t("chatgpt.calls.filterAll")}</option>
                {CHATGPT_TOOL_FILTERS.map((name) => (
                  <option key={name} value={name}>
                    {t(TOOL_KEYS[name])}
                  </option>
                ))}
              </select>
            </label>
            <span
              data-testid="chatgpt-calls-count"
              className="ms-auto text-sm text-slate-400"
            >
              {t("chatgpt.calls.count", { count: shownCount })}
            </span>
          </div>
          <div className="border border-slate-700 rounded-xl overflow-hidden">
            <DataTable
              columns={columns}
              data={groups}
              emptyMessage={t("chatgpt.calls.noMatch")}
              paginate
              pageSize={20}
              pageLabel={t("chatgpt.calls.pageLabel")}
              renderRow={renderRow}
            />
          </div>
        </>
      )}
    </section>
  );
}
