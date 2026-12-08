/**
 * LIRA-415 T049 — `get_amounts_owed` (contracts/mcp-tools.md): what the
 * shop owes, or is owed by, OMT, Whish and its suppliers, per currency, as
 * the Suppliers page shows it (the OMT account rolled up; settled and
 * archived ones left out). Assembly is core's
 * `ChatGptToolService.amountsOwed()` (no SQL, rule 13); the direction comes
 * from core's one mapping `supplierBalanceDirection`.
 *
 * No call-row subject: there is nothing to name.
 */
import {
  emptyInput,
  amountsOwedOutput,
  getChatGptToolService,
  type AmountsOwedOutput,
  type EmptyInput,
} from "@liratek/core";
import { defineChatGptTool } from "../toolDef.js";
import { chatgptMoneyText } from "./moneyText.js";

export const owedTool = defineChatGptTool<EmptyInput, AmountsOwedOutput>({
  name: "get_amounts_owed",
  description: "What the shop owes, or is owed by, OMT, Whish and its suppliers, per currency.",
  input: emptyInput,
  output: amountsOwedOutput,
  handler: () => getChatGptToolService().amountsOwed(),
  text: (out) => {
    if (out.parties.length === 0) return "The shop has no open balance with OMT, Whish or any supplier.";
    const lines = out.parties.map((p) => {
      const parts = p.balances.map((b) =>
        b.direction === "shop_owes"
          ? `you owe ${chatgptMoneyText(b.currency, b.amount)}`
          : `owes you ${chatgptMoneyText(b.currency, b.amount)}`,
      );
      return `${p.name}: ${parts.join(", ")}`;
    });
    return `${out.parties.length} open balance(s). ${lines.join("; ")}.`;
  },
});
