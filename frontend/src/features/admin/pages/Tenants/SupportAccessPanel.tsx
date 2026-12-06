/**
 * LIRA-411 US1/US4 — the superadmin's Support access window for one shop.
 *
 * Shows the key's status (on / expired / revoked / switched off by shop /
 * off), expiry, when it was turned on and last used, and the newest calls.
 * Turn on mints a 30-day key and shows it ONCE, with Copy; Renew and Revoke
 * ask first in the app's own confirm window.
 *
 * The full key lives only in this component's state: it is never written to
 * the query cache, the status read never carries it, and closing the window
 * forgets it (FR-003).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Copy, KeyRound, X } from "lucide-react";
import { ConfirmModal } from "@liratek/ui";
import type { SupportKeyStatus } from "@liratek/core";
import { useFormat } from "@/i18n/useFormat";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import {
  useCreateSupportKeyMutation,
  useRenewSupportKeyMutation,
  useRevokeSupportKeyMutation,
  useSupportKeyQuery,
} from "../../hooks/useSupportKey";

const BADGE_CLASSES: Record<SupportKeyStatus, string> = {
  active: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  expired: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  revoked: "bg-slate-500/15 text-slate-400 border-slate-500/30",
  switched_off: "bg-red-500/15 text-red-300 border-red-500/30",
  none: "bg-slate-500/15 text-slate-400 border-slate-500/30",
};

/** The status pill, shared with the tenants table row. */
export function SupportStatusBadge({
  status,
  testId,
}: {
  status: SupportKeyStatus;
  testId?: string;
}) {
  const { t } = useTranslation("admin");
  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${BADGE_CLASSES[status]}`}
    >
      {t(`supportAccess.status.${status}`)}
    </span>
  );
}

/** Refusal codes the admin routes answer, worded for the owner. */
const KNOWN_CODES = ["SHOP_INACTIVE", "NO_WEB_SHOP", "NO_ACTIVE_KEY"] as const;
type KnownCode = (typeof KNOWN_CODES)[number];
function isKnownCode(value: unknown): value is KnownCode {
  return (
    typeof value === "string" &&
    (KNOWN_CODES as readonly string[]).includes(value)
  );
}

type Action = "turnOn" | "renew" | "revoke";

export interface SupportAccessPanelProps {
  tenant: { id: number; name: string };
  onClose: () => void;
}

export function SupportAccessPanel({ tenant, onClose }: SupportAccessPanelProps) {
  const { t } = useTranslation("admin");
  const { formatDateTime } = useFormat();
  const query = useSupportKeyQuery(tenant.id);
  const create = useCreateSupportKeyMutation(tenant.id);
  const renew = useRenewSupportKeyMutation(tenant.id);
  const revoke = useRevokeSupportKeyMutation(tenant.id);

  const [confirm, setConfirm] = useState<Action | null>(null);
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const busy = create.isPending || renew.isPending || revoke.isPending;
  const when = (value: string | null): string =>
    value ? formatDateTime(parseDbDate(value)) : t("supportAccess.never");

  const wordError = (err: unknown): string => {
    const code = (err as { code?: unknown } | null)?.code;
    if (isKnownCode(code)) return t(`supportAccess.errors.${code}`);
    return err instanceof Error && err.message
      ? err.message
      : t("supportAccess.actionFailed");
  };

  const run = async (action: Action) => {
    setConfirm(null);
    setError(null);
    try {
      if (action === "turnOn") {
        const created = await create.mutateAsync();
        setShownKey(created.key);
        setCopied(false);
        // Drop the key from the mutation's own state too.
        create.reset();
      } else if (action === "renew") {
        await renew.mutateAsync();
      } else {
        await revoke.mutateAsync();
      }
    } catch (err) {
      setError(wordError(err));
    }
  };

  const copyKey = async (key: string) => {
    try {
      await navigator.clipboard?.writeText(key);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const data = query.data;
  const status: SupportKeyStatus = data?.status ?? "none";
  const canEnd = status === "active" || status === "expired";
  const canTurnOn = status !== "active";

  const confirmText: Record<Action, { title: string; message: string; label: string }> = {
    turnOn: {
      title: t("supportAccess.turnOnTitle"),
      message: t("supportAccess.turnOnMessage", { name: tenant.name }),
      label: t("supportAccess.turnOn"),
    },
    renew: {
      title: t("supportAccess.renewTitle"),
      message: t("supportAccess.renewMessage", { name: tenant.name }),
      label: t("supportAccess.renew"),
    },
    revoke: {
      title: t("supportAccess.revokeTitle"),
      message: t("supportAccess.revokeMessage", { name: tenant.name }),
      label: t("supportAccess.revoke"),
    },
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-slate-800 rounded-xl border border-slate-700 shadow-xl">
        <div className="flex items-start justify-between p-5 border-b border-slate-700">
          <h2 className="text-lg font-semibold text-white flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-violet-400" />
            {t("supportAccess.title", { name: tenant.name })}
          </h2>
          <button
            onClick={onClose}
            aria-label={t("supportAccess.close")}
            className="text-slate-400 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {error && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-red-500/15 border border-red-500/40 text-red-300 text-sm"
            >
              {error}
            </div>
          )}

          {query.isLoading && (
            <p className="text-sm text-slate-400">
              {t("supportAccess.loading")}
            </p>
          )}
          {query.isError && (
            <p role="alert" className="text-sm text-red-400">
              {t("supportAccess.loadFailed")}
            </p>
          )}

          {data && (
            <>
              <div className="flex items-center gap-3">
                <SupportStatusBadge status={status} testId="support-status" />
                {status === "switched_off" && (
                  <p className="text-sm text-slate-400">
                    {t("supportAccess.switchedOffByShop")}
                  </p>
                )}
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {(
                  [
                    ["expires", data.expiresAt, "support-expires"],
                    ["created", data.createdAt, "support-created"],
                    ["lastUsed", data.lastUsedAt, "support-last-used"],
                  ] as const
                ).map(([label, value, testId]) => (
                  <div
                    key={label}
                    className="bg-slate-900 rounded-lg border border-slate-700/50 p-3"
                  >
                    <dt className="text-xs text-slate-400">
                      {t(`supportAccess.${label}`)}
                    </dt>
                    <dd data-testid={testId} className="text-sm text-white mt-1">
                      {when(value)}
                    </dd>
                  </div>
                ))}
              </dl>

              <div className="flex flex-wrap gap-2">
                {canTurnOn && (
                  <button
                    onClick={() => setConfirm("turnOn")}
                    disabled={busy}
                    className="px-4 py-2 bg-orange-500 hover:bg-orange-600 disabled:bg-slate-700 disabled:text-slate-500 text-white text-sm font-semibold rounded-lg transition-colors"
                  >
                    {t("supportAccess.turnOn")}
                  </button>
                )}
                {canEnd && (
                  <button
                    onClick={() => setConfirm("renew")}
                    disabled={busy}
                    className="px-4 py-2 border border-slate-600 text-slate-300 hover:bg-slate-700 disabled:opacity-40 text-sm rounded-lg transition-colors"
                  >
                    {t("supportAccess.renew")}
                  </button>
                )}
                {canEnd && (
                  <button
                    onClick={() => setConfirm("revoke")}
                    disabled={busy}
                    className="px-4 py-2 border border-red-500/40 text-red-300 hover:bg-red-500/10 disabled:opacity-40 text-sm rounded-lg transition-colors"
                  >
                    {t("supportAccess.revoke")}
                  </button>
                )}
              </div>
            </>
          )}

          {shownKey && (
            <div className="bg-slate-900 border border-violet-500/40 rounded-lg p-3 space-y-2">
              <p className="text-sm font-semibold text-white">
                {t("supportAccess.keyTitle")}
              </p>
              <p className="text-xs text-amber-300 flex items-start gap-1">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                {t("supportAccess.keyHint")}
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-sm text-white font-mono break-all">
                  {shownKey}
                </code>
                <button
                  onClick={() => void copyKey(shownKey)}
                  aria-label={t("supportAccess.copy")}
                  title={copied ? t("supportAccess.copied") : t("supportAccess.copy")}
                  className="text-slate-400 hover:text-white"
                >
                  <Copy className="w-4 h-4" />
                </button>
              </div>
              <button
                onClick={() => setShownKey(null)}
                className="text-xs px-3 py-1.5 rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-700 transition-colors"
              >
                {t("supportAccess.hideKey")}
              </button>
            </div>
          )}

          {data && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-300">
                {t("supportAccess.recentCalls")}
              </h3>
              {data.recentCalls.length === 0 ? (
                <p className="text-sm text-slate-500">
                  {t("supportAccess.noCalls")}
                </p>
              ) : (
                <div className="bg-slate-900 rounded-lg border border-slate-700/50 overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr>
                        {(["at", "method", "path", "result"] as const).map((c) => (
                          <th
                            key={c}
                            className="text-start text-xs text-slate-400 px-3 py-2"
                          >
                            {t(`supportAccess.col.${c}`)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-700">
                      {data.recentCalls.map((call, i) => (
                        <tr key={`${call.at}-${i}`} data-testid="support-call">
                          <td className="px-3 py-2 text-xs text-slate-400 whitespace-nowrap">
                            {formatDateTime(parseDbDate(call.at))}
                          </td>
                          <td className="px-3 py-2 text-xs text-white">
                            {call.method}
                          </td>
                          <td className="px-3 py-2 text-xs text-white font-mono break-all">
                            {call.path}
                          </td>
                          <td
                            className={`px-3 py-2 text-xs ${call.allowed ? "text-emerald-400" : "text-red-300"}`}
                          >
                            {call.allowed
                              ? t("supportAccess.allowed")
                              : (call.refusalCode ?? "—")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      <ConfirmModal
        isOpen={confirm != null}
        title={confirm ? confirmText[confirm].title : ""}
        message={confirm ? confirmText[confirm].message : ""}
        {...(confirm ? { confirmLabel: confirmText[confirm].label } : {})}
        variant={confirm === "revoke" ? "danger" : "info"}
        onConfirm={() => {
          if (confirm) void run(confirm);
        }}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

export default SupportAccessPanel;
