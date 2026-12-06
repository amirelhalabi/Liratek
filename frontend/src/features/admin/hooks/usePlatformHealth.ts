import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HealthCheckId } from "@liratek/core";
import {
  getHealthAlertStatus,
  getHealthHistory,
  getHealthTrends,
  getPlatformCosts,
  getPlatformHealth,
  runHealthCheck,
  sendHealthTestAlert,
} from "@/api/backendApi";

/**
 * LIRA-412 US2/US5 — the superadmin's platform health (Analytics page and
 * the Dashboard banner). Web-only, like the rest of the control plane, so
 * these wrap the `@/api/backendApi` admin functions directly (the LIRA-411
 * `useSupportKey` pattern), not `useApi()`.
 */
export const PLATFORM_HEALTH_KEYS = {
  all: ["admin", "platform-health"] as const,
  summary: () => ["admin", "platform-health", "summary"] as const,
  history: (checkId: HealthCheckId) =>
    ["admin", "platform-health", "history", checkId] as const,
  trends: () => ["admin", "platform-health", "trends"] as const,
  costs: () => ["admin", "platform-health", "costs"] as const,
  alerts: () => ["admin", "platform-health", "alerts"] as const,
};

/** How often an open page re-reads the cards (the sweep runs every 5 min). */
export const PLATFORM_HEALTH_REFETCH_MS = 60_000;

export function usePlatformHealthQuery() {
  return useQuery({
    queryKey: PLATFORM_HEALTH_KEYS.summary(),
    queryFn: () => getPlatformHealth(),
    // Opened to see the current state; never show a cached read first.
    refetchOnMount: "always",
    refetchInterval: PLATFORM_HEALTH_REFETCH_MS,
  });
}

/** Every card's chart data (7-day strip + 24-hour line), re-read with the cards. */
export function useHealthTrendsQuery() {
  return useQuery({
    queryKey: PLATFORM_HEALTH_KEYS.trends(),
    queryFn: () => getHealthTrends(),
    refetchOnMount: "always",
    refetchInterval: PLATFORM_HEALTH_REFETCH_MS,
  });
}

/** One check's last 7 days. Fetched only while its card is open. */
export function useHealthHistoryQuery(checkId: HealthCheckId, enabled: boolean) {
  return useQuery({
    queryKey: PLATFORM_HEALTH_KEYS.history(checkId),
    queryFn: () => getHealthHistory(checkId),
    enabled,
    refetchOnMount: "always",
  });
}

/** "Check now". Refreshes on a refusal too (settled, not success): another
 *  tab or the timer may have stored a newer result. */
export function useRunHealthCheckMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (checkId: HealthCheckId) => runHealthCheck(checkId),
    onSettled: (_data, _err, checkId) => {
      void queryClient.invalidateQueries({
        queryKey: PLATFORM_HEALTH_KEYS.summary(),
      });
      void queryClient.invalidateQueries({
        queryKey: PLATFORM_HEALTH_KEYS.history(checkId),
      });
      void queryClient.invalidateQueries({
        queryKey: PLATFORM_HEALTH_KEYS.trends(),
      });
    },
  });
}

/**
 * This month's costs. The server caches them for an hour (billing figures
 * move slowly and the outside APIs are rate-limited), so no polling here.
 */
export function usePlatformCostsQuery() {
  return useQuery({
    queryKey: PLATFORM_HEALTH_KEYS.costs(),
    queryFn: () => getPlatformCosts(),
    staleTime: 5 * 60_000,
  });
}

/** "Read again now": bypasses the server's hour-long cache. */
export function useRefreshPlatformCostsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => getPlatformCosts(true),
    onSuccess: (data) => queryClient.setQueryData(PLATFORM_HEALTH_KEYS.costs(), data),
  });
}

/** Phone alerts: set up or not, and how the last message went. */
export function useHealthAlertStatusQuery() {
  return useQuery({
    queryKey: PLATFORM_HEALTH_KEYS.alerts(),
    queryFn: () => getHealthAlertStatus(),
    refetchOnMount: "always",
    refetchInterval: PLATFORM_HEALTH_REFETCH_MS,
  });
}

/** "Send test alert"; the status line re-reads either way. */
export function useSendHealthTestAlertMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => sendHealthTestAlert(),
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: PLATFORM_HEALTH_KEYS.alerts() }),
  });
}
