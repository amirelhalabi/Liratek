/**
 * LIRA-412 — one look per health status, shared by the cards, the history
 * rows, the overall line and the Dashboard banner. Status is never shown by
 * colour alone: each one carries its own icon and a text label
 * (`analytics.status.*`, rendered by `HealthStatusBadge`).
 */
import type { TFunction } from "i18next";
import {
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import type { HealthStatus } from "@liratek/core";
import { parseDbDate } from "@/shared/utils/parseDbDate";

/** The admin pill classes (copied from `SupportStatusBadge`). */
export const HEALTH_BADGE_CLASSES: Record<HealthStatus, string> = {
  green: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  amber: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  red: "bg-red-500/15 text-red-300 border-red-500/30",
  grey: "bg-slate-500/15 text-slate-400 border-slate-500/30",
};

export const HEALTH_ICONS: Record<HealthStatus, LucideIcon> = {
  green: CheckCircle2,
  amber: AlertTriangle,
  red: XCircle,
  grey: HelpCircle,
};

export const HEALTH_TEXT_CLASSES: Record<HealthStatus, string> = {
  green: "text-emerald-400",
  amber: "text-amber-400",
  red: "text-red-300",
  grey: "text-slate-400",
};

/** Compact "2 min ago" / "3 h ago" (the Exchange rates panel's helper). */
export function formatHealthAgo(iso: string, t: TFunction<"admin">): string {
  const ms = Date.now() - parseDbDate(iso).getTime();
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return t("analytics.justNow");
  if (mins < 60) return t("analytics.minutesAgo", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("analytics.hoursAgo", { n: hours });
  return t("analytics.daysAgo", { n: Math.floor(hours / 24) });
}
