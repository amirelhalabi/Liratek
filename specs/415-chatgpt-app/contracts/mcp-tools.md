# Contract: MCP endpoint and tools

`POST /mcp` uses Streamable HTTP in stateless mode, with JSON responses. `GET` and `DELETE` on `/mcp` return 405.

Authorization runs before the protocol, on every request:
- An `Authorization: Bearer ltc_…` header must match an unexpired access token of an `active` connection.
- On each call, the service re-checks the connection's user (still an active `admin` in that shop's database), the shop (`active`, web) and the 90-day idle rule.
- Any failure returns 401 with `WWW-Authenticate: Bearer resource_metadata="https://api.liratek.shop/.well-known/oauth-protected-resource/mcp", error="invalid_token"`. The body contains no LiraTek error details.
- A web session JWT is refused the same way (research R3).
- Rate limit: 60 per minute per shop (`chatgpt:<tenantId>`). Above that, the answer is HTTP 429 and a `refused/rate_limited` call row.

Each tool runs inside `runWithTenant(tenantId, …, { clientDay, clientTzOffsetMinutes })`. Each call writes one `chatgpt_calls` row.

Every tool:
- has `annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }`, all three set explicitly;
- has `securitySchemes: [{ type: "oauth2", scopes: ["shop.read"] }]`;
- returns both `structuredContent`, which matches its `outputSchema`, and a short `content` text;
- includes no internal ids in its output, except client ids that the user can ask about again.

Input schemas live in `packages/core/src/validators/chatgptTools.ts`, written once and shared by the tools and the tests.

## get_sales_summary

- **Description:** "Sales for one day in the user's LiraTek shop: total per currency, number of sales, and the split by kind (POS, recharge, services…). Use `day` when the user names a day; leave it empty for today."
- **Input:** `{ day?: "YYYY-MM-DD" }`.
- **Output:** `{ day, currencies: [{ currency: "USD"|"LBP", total, count }], by_kind: [{ kind_label, currency, total, count }], refunds: [{ currency, total, count }] }`. `kind_label` is in the connection's locale.
- **A future day:** returns empty arrays and `note: "no_data_yet"`.
- **Added in implementation (T033):** a top-level `count` (the day's count, once). Summary lines count transactions per kind, not per currency, so each currency line (in `currencies`, `by_kind`, `refunds`) is one entry per currency whose total is not 0, carrying its line's count; never add counts across currencies.
- **`refunds`** = the originals of that day that were refunded whole and therefore LEFT OUT of the totals (the Summary's new `refunded` field), at their own amounts. Dated by the sale, not the refund; partly refunded originals stay in the totals with their refund netted.

## list_debtors

- **Description:** "Clients who owe the shop money, biggest first, with USD and LBP separate. Use `name` to look up one client."
- **Input:** `{ name?: string (1–60), limit?: 1–20 (default 20) }`.
- **Output:** `{ total: [{ currency, amount }], clients: [{ client_id, name, phone_last3, owes: [{ currency, amount }] }], more_count }`.
- **More than one match for `name`:** returns all matches (at most 20).

## get_amounts_owed

- **Description:** "What the shop owes, or is owed by, OMT, Whish and its suppliers, per currency."
- **Input:** `{}`.
- **Output:** `{ parties: [{ name, kind: "provider"|"supplier", balances: [{ currency, amount, direction: "shop_owes"|"owes_shop" }] }] }`.
- Rows with a zero balance are dropped. Archived suppliers are skipped. The direction comes from one named mapping (research R6): `supplierBalanceDirection` in `packages/core/src/constants/supplierBalanceDirection.ts` — positive ledger sum = `shop_owes`, negative = `owes_shop`, |x| ≤ 0.005 = settled (dropped), the Suppliers page's own `balanceBucket` rule. Order: providers (`is_system = 1`), then suppliers, each by name.

## list_low_stock

- **Description:** "Products at or below their low-stock level, lowest first."
- **Input:** `{ limit?: 1–30 (default 30) }`.
- **Output:** `{ items: [{ name, quantity_left, low_stock_level }], more_count }`.
- Items = `InventoryService.getLowStockProducts()`, re-sorted lowest quantity first (name breaks ties). Empty → "Nothing is running low."

## get_shop_profile

- **Meta:** `_meta: { "openai/profile": true }`.
- **Description:** "Which LiraTek shop and user this connection belongs to."
- **Output:** `{ id: "<opaque per-connection id>", name: "<shop name>", nickname: "<username>" }`. Never an email.

## Refusal and failure codes

These go in `chatgpt_calls.reason` and use plain text in tool errors.

- `invalid_token`, `shop_inactive`, `not_admin`, `idle_expired`, `rate_limited`, `bad_input`
- `failed_internal`: the error text is "LiraTek is not available right now".
