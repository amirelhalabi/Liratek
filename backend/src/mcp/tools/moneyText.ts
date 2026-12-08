/**
 * LIRA-415 — the one way a tool's short `content` text writes an amount
 * (`$12.50`, `900,000 LBP`). Fixed `en-US` grouping, never the host locale
 * (rule 27); the figures themselves travel in `structuredContent`.
 */
export function chatgptMoneyText(currency: "USD" | "LBP", amount: number): string {
  return currency === "USD"
    ? `$${amount.toFixed(2)}`
    : `${Math.round(amount).toLocaleString("en-US")} LBP`;
}
