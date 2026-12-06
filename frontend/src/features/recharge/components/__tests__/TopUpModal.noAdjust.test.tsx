/**
 * LIRA-412 T038 (FR-012, owner 2026-12-06) — the Top-up "From Client" payout
 * carries no fee or margin, so it gets NO "− Discount | + Extra" line and
 * keeps the LIRA-382 "− Less | + Extra" line. Real TopUpModal + real
 * payment box. A regression guard on code that already behaves this way —
 * not proven failing-first (rule 17: nothing was re-broken to prove it).
 */
import { render, screen, fireEvent } from "@testing-library/react";
import { TopUpModal } from "@liratek/ui";

describe("TopUpModal — no-fee payout keeps the LIRA-382 line (LIRA-412 T038)", () => {
  it("From Client: the '− Less | + Extra' line is drawn, the fee line is not", () => {
    render(
      <TopUpModal
        isOpen
        onClose={jest.fn()}
        onConfirm={jest.fn()}
        onConfirmClient={jest.fn()}
        clientPaymentMethods={[{ code: "CASH", label: "Cash" }]}
        provider="WHISH_APP"
        allDrawers={[
          { name: "General", usdBalance: 500, lbpBalance: 0 },
          { name: "Whish_App", usdBalance: 0, lbpBalance: 0 },
        ]}
        destinationDrawer="Whish_App"
        defaultSourceDrawer="General"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /from client/i }));
    fireEvent.change(screen.getAllByPlaceholderText("0.00")[0], {
      target: { value: "100" },
    });
    expect(screen.getByTestId("payout-extra-less")).toBeInTheDocument();
    expect(screen.queryByTestId("payout-adjust-line")).toBeNull();
  });
});
