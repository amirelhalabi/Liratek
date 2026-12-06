/**
 * LIRA-411 US3 — Settings › People › Support access (web app, shop admins).
 *
 * Tells the shop whether LiraTek support can currently read its data, and
 * lets an admin stop it in one click (FR-013):
 *   on:  "Support access on until <date> · last used <relative> [Switch off]"
 *   off: "Support access off"
 * Hidden on the desktop app (`isElectron()`: a desktop shop has no web support
 * key) and for staff. `api` is read through a ref (rule 25).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@liratek/ui";
import type { ShopSupportAccess } from "@liratek/core";
import { isElectron } from "@/api/backendApi";
import { useAuth } from "@/features/auth/context/AuthContext";
import { useFormat } from "@/i18n/useFormat";
import { parseDbDate } from "@/shared/utils/parseDbDate";
import logger from "@/utils/logger";
import { activityAge } from "./devicesFormat";
import { SETTINGS_DANGER_BUTTON } from "./settingsUi";

function SupportAccessRowInner() {
  const api = useApi();
  const apiRef = useRef(api);
  apiRef.current = api;
  const { t } = useTranslation("settings");
  const { formatDate } = useFormat();

  const [access, setAccess] = useState<ShopSupportAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setAccess(await apiRef.current.getSupportAccess());
    } catch (err) {
      logger.error("Failed to load support access:", err);
      setError(t("supportAccess.loadFailed"));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const switchOff = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRef.current.switchOffSupportAccess();
      if (!res.success) {
        setError(res.error ?? t("supportAccess.switchOffFailed"));
      }
      // Re-read either way: NO_ACTIVE_KEY means it was already off.
      await load();
    } catch (err) {
      logger.error("Failed to switch off support access:", err);
      setError(t("supportAccess.switchOffFailed"));
    } finally {
      setBusy(false);
    }
  };

  const lastUsed = (iso: string | null | undefined): string => {
    if (!iso) return t("supportAccess.notUsed");
    const age = activityAge(iso, Date.now());
    const when =
      age.unit === "now"
        ? t("supportAccess.age.now")
        : t(`supportAccess.age.${age.unit}`, { n: age.n });
    return t("supportAccess.lastUsed", { when });
  };

  const isOn = access?.status === "on";

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300"
        >
          {error}
        </div>
      )}
      {access && (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-800 rounded-xl border border-slate-700/50 p-4">
          {isOn ? (
            <p className="text-sm text-white">
              {t("supportAccess.onUntil", {
                date: access.expiresAt
                  ? formatDate(parseDbDate(access.expiresAt))
                  : "—",
              })}
              {" · "}
              <span className="text-slate-400">
                {lastUsed(access.lastUsedAt)}
              </span>
            </p>
          ) : (
            <p className="text-sm text-slate-400">{t("supportAccess.off")}</p>
          )}
          {isOn && (
            <button
              type="button"
              onClick={() => void switchOff()}
              disabled={busy}
              className={SETTINGS_DANGER_BUTTON}
            >
              {busy
                ? t("supportAccess.switchingOff")
                : t("supportAccess.switchOff")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function SupportAccessRow() {
  const { user } = useAuth();
  // Checked before anything mounts, so staff and the desktop never read.
  if (isElectron() || user?.role !== "admin") return null;
  return <SupportAccessRowInner />;
}
