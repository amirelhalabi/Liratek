import { useTranslation } from "react-i18next";
import type { HealthStatus } from "@liratek/core";
import { HEALTH_BADGE_CLASSES, HEALTH_ICONS } from "./healthStatus";

/** LIRA-412 — a health status pill: icon + text label, never colour alone. */
export function HealthStatusBadge({
  status,
  testId,
}: {
  status: HealthStatus;
  testId?: string;
}) {
  const { t } = useTranslation("admin");
  const Icon = HEALTH_ICONS[status];
  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${HEALTH_BADGE_CLASSES[status]}`}
    >
      <Icon size={12} aria-hidden="true" />
      {t(`analytics.status.${status}`)}
    </span>
  );
}
