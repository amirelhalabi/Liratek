import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  adminGetSupportKey,
  adminCreateSupportKey,
  adminRenewSupportKey,
  adminRevokeSupportKey,
} from "@/api/backendApi";
import { ADMIN_TENANT_KEYS } from "./useTenants";

/**
 * LIRA-411 — one shop's read-only support key, for the superadmin panel.
 *
 * The full key comes back ONLY from create. It never goes into the query
 * cache: the panel keeps it in its own state and the status query (which
 * never carries it) is merely invalidated. Every write also refreshes the
 * tenants list, whose rows carry the `supportAccess` summary.
 */
export const SUPPORT_KEY_KEYS = {
  detail: (tenantId: number) => ["admin", "support-key", tenantId] as const,
};

export function useSupportKeyQuery(tenantId: number) {
  return useQuery({
    queryKey: SUPPORT_KEY_KEYS.detail(tenantId),
    queryFn: () => adminGetSupportKey(tenantId),
    // The window is opened to see fresh last-used and calls; never show a cached read.
    refetchOnMount: "always",
  });
}

function useInvalidateSupportKey(tenantId: number) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({
      queryKey: SUPPORT_KEY_KEYS.detail(tenantId),
    });
    void queryClient.invalidateQueries({ queryKey: ADMIN_TENANT_KEYS.all });
  };
}

export function useCreateSupportKeyMutation(tenantId: number) {
  const invalidate = useInvalidateSupportKey(tenantId);
  return useMutation({
    mutationFn: () => adminCreateSupportKey(tenantId),
    onSuccess: invalidate,
  });
}

export function useRenewSupportKeyMutation(tenantId: number) {
  const invalidate = useInvalidateSupportKey(tenantId);
  return useMutation({
    mutationFn: () => adminRenewSupportKey(tenantId),
    // Settled, not success: see revoke below.
    onSettled: invalidate,
  });
}

/** Revoke. Also refreshes on a refusal: NO_ACTIVE_KEY means the shop (or
 *  another tab) already ended it, so the panel is out of date. Same for
 *  renew. */
export function useRevokeSupportKeyMutation(tenantId: number) {
  const invalidate = useInvalidateSupportKey(tenantId);
  return useMutation({
    mutationFn: () => adminRevokeSupportKey(tenantId),
    onSettled: invalidate,
  });
}
