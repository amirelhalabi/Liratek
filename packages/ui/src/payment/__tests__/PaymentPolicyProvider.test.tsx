import { render, screen } from "@testing-library/react";
import {
  PaymentPolicyProvider,
  usePaymentPolicy,
} from "../PaymentPolicyProvider";

function Probe() {
  const p = usePaymentPolicy();
  return (
    <span data-testid="policy">
      {String(p.allowDiscount)}|{String(p.allowExtra)}
    </span>
  );
}

describe("PaymentPolicyProvider (LIRA-412)", () => {
  it("allows both sides when no provider is mounted", () => {
    render(<Probe />);
    expect(screen.getByTestId("policy").textContent).toBe("true|true");
  });

  it("returns the provider's value", () => {
    render(
      <PaymentPolicyProvider value={{ allowDiscount: false, allowExtra: true }}>
        <Probe />
      </PaymentPolicyProvider>,
    );
    expect(screen.getByTestId("policy").textContent).toBe("false|true");
  });
});
