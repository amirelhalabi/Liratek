/**
 * LIRA-269 — the Binance cash-out (CryptoForm RECEIVE) sheet's discount.
 *
 * A discount comes off the shop's fee, so the customer receives MORE: the
 * sheet's payout target must be `walletReceiveAmounts(...).payout` (the
 * helper the server pays out by), not the payout minus the discount. When
 * the customer pays the fee separately, the payout is unchanged and the fee
 * to collect shrinks instead. The discount still reaches the page
 * (`onDiscountChange`) so the payload books `commission = fee − discount`.
 *
 * Real CryptoForm; PaymentSheet stubbed to record its props.
 */

/**
 * Binance cash-out (CryptoForm RECEIVE) is a PAYOUT. Owner decisions
 * 2026-10-07 (FEATURE_GUIDE §4.1 "Kept change"): its payment sheet runs in
 * `payer="payout"` mode — no change (OUT) legs, a small shortfall kept as
 * profit via `onKeptChange`. A Binance SEND stays a customer payment.
 *
 * Real CryptoForm, PaymentSheet stubbed to record the props it receives.
 * Rule 17: run against the pre-change form first — see the task report.
 */

import type { MultiPaymentAdjust } from "@liratek/ui";
import { useState } from "react";
import { render, act } from "@testing-library/react";
import type { PaymentLine } from "@liratek/ui";
import { CryptoForm } from "../CryptoForm";

interface SheetProps {
  totalAmount?: number;
  adjust?: MultiPaymentAdjust;
  counterFlow?: {
    totalAmount: number;
    seedLines?: Array<{ method: string; currencyCode: string; amount: number }>;
  };
}
const mockSheetProps: { last?: SheetProps } = {};
jest.mock("../PaymentSheet", () => ({
  PaymentSheet: (props: SheetProps) => {
    mockSheetProps.last = props;
    return null;
  },
}));

const onDiscountChangeSpy = jest.fn();
import { PROVIDER_CONFIGS } from "../../types";

const BINANCE_CONFIG = PROVIDER_CONFIGS.find((p) => p.key === "BINANCE")!;

const mockAddOMTTransaction = jest
  .fn()
  .mockResolvedValue({ success: true, id: 1 });
const mockApi = { addOMTTransaction: mockAddOMTTransaction };

jest.mock("@liratek/ui", () => ({
  ...jest.requireActual("@liratek/ui"),
  useApi: () => mockApi,
  DecimalInput: ({
    id,
    value,
    onChange,
    placeholder,
    className,
  }: {
    id?: string;
    value: number;
    onChange: (n: number) => void;
    placeholder?: string;
    className?: string;
  }) => (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      value={value === 0 ? "" : String(value)}
      placeholder={placeholder}
      className={className}
      onChange={(e) =>
        onChange(parseFloat(e.target.value.replace(/,/g, "")) || 0)
      }
    />
  ),
}));

let mockActiveSession: unknown = null;
jest.mock("@/features/sessions/context/SessionContext", () => ({
  useSession: () => ({ activeSession: mockActiveSession }),
}));

jest.mock("@/shared/components/ClientAutocompleteInput", () => ({
  ClientAutocompleteInput: () => null,
}));

jest.mock("@/shared/components/TransactionTimeOverride", () => ({
  TransactionTimeOverride: () => null,
}));

jest.mock("@/features/partners/components/PartnerSelector", () => ({
  PartnerSelector: () => null,
}));

jest.mock("../HistoryModal", () => ({
  HistoryModal: () => null,
}));

jest.mock("@/utils/logger", () => ({
  __esModule: true,
  default: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

const PAYOUT_PAYMENT_METHODS = [
  { code: "CASH", label: "Cash" },
  { code: "CUSTOMER_ACCOUNT", label: "Customer Account" },
];
const FEE_PAYMENT_METHODS = [
  { code: "CASH", label: "Cash" },
  { code: "OMT", label: "OMT Wallet" },
  { code: "CUSTOMER_ACCOUNT", label: "Customer Account" },
];

/** Reproduces the props-down wiring Recharge/index.tsx owns for real —
 *  CryptoForm itself holds none of this state. */
function Harness({
  initialCryptoType = "RECEIVE",
  separately = false,
}: {
  initialCryptoType?: "SEND" | "RECEIVE";
  separately?: boolean;
}) {
  const [cryptoType, setCryptoType] = useState<"SEND" | "RECEIVE">(
    initialCryptoType,
  );
  const [cryptoAmount, setCryptoAmount] = useState("100");
  const [cryptoFee, setCryptoFee] = useState("2");
  const [feeIncluded, setFeeIncluded] = useState(false);
  const [feeCollectedSeparately, setFeeCollectedSeparately] =
    useState(separately);
  const [, setCustomerLines] = useState<PaymentLine[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  return (
    <CryptoForm
      activeConfig={BINANCE_CONFIG}
      cryptoType={cryptoType}
      setCryptoType={setCryptoType}
      cryptoAmount={cryptoAmount}
      setCryptoAmount={setCryptoAmount}
      cryptoClientName=""
      setCryptoClientName={jest.fn()}
      cryptoClientPhone=""
      setCryptoClientPhone={jest.fn()}
      cryptoClientId={null}
      setCryptoClientId={jest.fn()}
      cryptoDescription=""
      setCryptoDescription={jest.fn()}
      cryptoFee={cryptoFee}
      setCryptoFee={setCryptoFee}
      feeIncluded={feeIncluded}
      setFeeIncluded={setFeeIncluded}
      feeCollectedSeparately={feeCollectedSeparately}
      setFeeCollectedSeparately={setFeeCollectedSeparately}
      onCustomerLinesChange={setCustomerLines}
      onCustomerForgivenChange={jest.fn()}
      customerPaymentMethods={FEE_PAYMENT_METHODS}
      handleCryptoSubmit={jest.fn()}
      isSubmitting={false}
      binanceTransactions={[]}
      loadCryptoData={jest.fn()}
      showHistory={showHistory}
      setShowHistory={setShowHistory}
      paymentMethods={PAYOUT_PAYMENT_METHODS}
      onPaymentLinesChange={jest.fn()}
      onDiscountChange={onDiscountChangeSpy}
      exchangeRate={89000}
    />
  );
}

// LIRA-365 US2 (owner 2026-11-01): one Discount per screen, in the box
// where the customer pays. On a walk-in cash-out that is the "Customer
// pays" box, so the Shop pays box offers no fee Discount and a stray one
// changes nothing. (These used to assert the LIRA-269 fee discount.)
describe("CryptoForm — a walk-in cash-out has no fee Discount (LIRA-365)", () => {
  beforeEach(() => {
    delete mockSheetProps.last;
    mockActiveSession = null;
    onDiscountChangeSpy.mockClear();
  });

  it("fee on top: 100 USDT + $2 fee — no fee Discount; a stray one keeps the payout at $100", () => {
    render(<Harness />);
    expect(mockSheetProps.last?.adjust?.discount).toBeUndefined();
    expect(mockSheetProps.last?.totalAmount).toBe(100);
    act(() =>
      mockSheetProps.last?.adjust?.discount?.onChange([
        { amount: 0.5, currency: "USD" },
      ]),
    );
    expect(mockSheetProps.last?.totalAmount).toBe(100);
  });

  it("customer pays the fee separately: the fee line stays $2 (the Discount is in Customer pays)", () => {
    render(<Harness separately />);
    expect(mockSheetProps.last?.adjust?.discount).toBeUndefined();
    expect(mockSheetProps.last?.counterFlow?.totalAmount).toBe(102);
    act(() =>
      mockSheetProps.last?.adjust?.discount?.onChange([
        { amount: 0.5, currency: "USD" },
      ]),
    );
    expect(mockSheetProps.last?.totalAmount).toBe(100);
    expect(mockSheetProps.last?.counterFlow?.totalAmount).toBe(102);
    expect(mockSheetProps.last?.counterFlow?.seedLines).toEqual([
      { method: "BINANCE", currencyCode: "USDT", amount: 100 },
      { method: "CASH", currencyCode: "USD", amount: 2 },
    ]);
  });

  it("inside a customer session the cash-out sheet offers no discount (the basket books none)", () => {
    mockActiveSession = { id: 1 };
    render(<Harness />);
    expect(mockSheetProps.last?.adjust?.discount).toBeUndefined();
  });
});
