/**
 * LIRA-415 T037 — `list_debtors` (contracts/mcp-tools.md): the clients who
 * owe the shop, biggest first, USD and LBP apart, as the Debts page lists
 * them. Phones leave as their last 3 digits only. Assembly is core's
 * `ChatGptToolService.debtors()` (no SQL, rule 13).
 *
 * No call-row subject: the name looked up is never stored, and the row's
 * subject only keeps a day or `client:<id>` (ChatGptConnectionService).
 */
import {
  getChatGptToolService,
  listDebtorsInput,
  listDebtorsOutput,
  type ListDebtorsInput,
  type ListDebtorsOutput,
} from "@liratek/core";
import { defineChatGptTool } from "../toolDef.js";
import { chatgptMoneyText } from "./moneyText.js";

export const debtorsTool = defineChatGptTool<ListDebtorsInput, ListDebtorsOutput>({
  name: "list_debtors",
  description:
    "Clients who owe the shop money, biggest first, with USD and LBP separate. Use `name` to look up one client.",
  input: listDebtorsInput,
  output: listDebtorsOutput,
  handler: (input) => getChatGptToolService().debtors(input),
  text: (out) => {
    if (out.clients.length === 0) return "No matching client owes the shop anything.";
    if (out.clients.every((c) => c.owes.length === 0)) {
      return out.clients.length === 1
        ? "This client owes the shop nothing."
        : `${out.clients.length} matching clients; none of them owes the shop anything.`;
    }
    const total = out.total.map((o) => chatgptMoneyText(o.currency, o.amount)).join(" and ");
    const more = out.more_count > 0 ? ` (${out.more_count} more not shown)` : "";
    return `${out.clients.length} client(s)${more}, owing ${total} in total.`;
  },
});
