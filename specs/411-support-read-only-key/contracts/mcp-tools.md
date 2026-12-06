# Contract: local support MCP (tools/support-mcp, stdio)

Key file `~/.liratek-support/keys.json` (chmod 600): `{ "shops": [{ "name": "cornertech", "baseUrl": "https://cornertech.liratek.shop", "key": "lts_…" }] }`. Never in the repo.

| Tool | Input | Calls | Output |
|---|---|---|---|
| list_shops | – | key file | names, key expiry if known |
| omt_open_items | shop, supplierId=3 | GET /api/suppliers/:id/account-unsettled | open amount per day per currency + items |
| omt_settlements | shop, from, to | GET /api/transactions/recent type=SUPPLIER_SETTLEMENT + /api/transactions/:id | per settlement, per currency: paid, sms_amount, expected_owed, difference, account_credit_applied, extra |
| transactions_by_day | shop, day_from, day_to, provider? | GET /api/transactions/recent | rows |
| client_transactions | shop, clientId \| name | GET /api/clients, /api/transactions/client/:id | rows |
| transaction | shop, id | GET /api/transactions/:id | full row + metadata |

No tool issues anything but GET. A server refusal code is returned as plain text, e.g. "Support access for cornertech is off (SUPPORT_EXPIRED) — renew it in the superadmin panel."
