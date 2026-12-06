import { createContext, useContext, type ReactNode } from "react";

/**
 * Shop-wide payment adjustment policy (LIRA-412).
 *
 * Read by MultiPaymentInput to decide whether the Discount and Extra sides of
 * its adjustment line are offered. Pages never pass these switches; the app
 * mounts one provider fed from the shop settings. Without a provider both
 * sides stay allowed, so tests and screens rendered outside the app keep
 * today's behaviour.
 */
export interface PaymentPolicy {
  allowDiscount: boolean;
  allowExtra: boolean;
}

export const DEFAULT_PAYMENT_POLICY: PaymentPolicy = Object.freeze({
  allowDiscount: true,
  allowExtra: true,
});

const PaymentPolicyContext = createContext<PaymentPolicy>(
  DEFAULT_PAYMENT_POLICY,
);

/** The caller must pass a stable (memoised) value — see rule 25. */
export function PaymentPolicyProvider({
  value,
  children,
}: {
  value: PaymentPolicy;
  children: ReactNode;
}) {
  return (
    <PaymentPolicyContext.Provider value={value}>
      {children}
    </PaymentPolicyContext.Provider>
  );
}

export function usePaymentPolicy(): PaymentPolicy {
  return useContext(PaymentPolicyContext);
}
