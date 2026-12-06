# liratek-support-mcp

A local MCP server (stdio) that lets Claude Code **read** a LiraTek shop's
data with that shop's support key (LIRA-411). It can only send `GET`
requests. There is no code path for POST/PUT/PATCH/DELETE, and the server
refuses them anyway (`SUPPORT_READ_ONLY`).

This package is **not** a yarn workspace. Install it with npm, inside this
folder only. Vercel, the Fly Dockerfile and electron-builder do not include
`tools/`.

## Install

```bash
cd tools/support-mcp
npm ci
npm run build      # → dist/index.js
npm test           # vitest, mocked fetch, no network
```

Node 22 or newer is required (it uses the built-in `fetch`).

## Keys file

The keys stay on your machine at `~/.liratek-support/keys.json`. Never put
them in the repo.

```bash
mkdir -p ~/.liratek-support
chmod 700 ~/.liratek-support
cat > ~/.liratek-support/keys.json <<'JSON'
{
  "shops": [
    {
      "name": "cornertech",
      "baseUrl": "https://cornertech.liratek.shop",
      "key": "lts_…",
      "expiresAt": "2026-12-13"
    }
  ]
}
JSON
chmod 600 ~/.liratek-support/keys.json
```

- `baseUrl` is the shop's own host. The key works only for that shop, and it must be `https://`.
- `expiresAt` is optional. It is only shown by `list_shops`.
- If the file can be read by group or others (any mode wider than `600`), the server refuses to start and tells you to run `chmod 600`.
- To use another file, set `LIRATEK_SUPPORT_KEYS=/path/to/keys.json`.

## Register in Claude Code (user scope only)

```bash
claude mcp add --scope user liratek-support -- node /ABSOLUTE/PATH/TO/tools/support-mcp/dist/index.js
```

Use `--scope user`, which writes to `~/.claude.json`. **Never** add it to
the repo's `.mcp.json`: that file is shared with everyone who clones the
repo.

## Tools

| Tool                  | Reads                                                                                                      | Gives                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_shops`          | key file only                                                                                              | name, URL, tenant id, key id, expiry if written                                                                                                           |
| `omt_open_items`      | `GET /api/suppliers/:id/account-unsettled`                                                                 | open rows; gross / covered / remaining per day and in total, USD and LBP                                                                                  |
| `omt_settlements`     | `GET /api/transactions/recent?type=SUPPLIER_SETTLEMENT&day_from&day_to` (+ `/:id` if a row lacks metadata) | per settlement and per currency: direction, paid, sms_amount, commission, extra, account_credit_applied, difference; expected_owed; status and undo links |
| `transactions_by_day` | `GET /api/transactions/recent?day_from&day_to&provider&type`                                               | compact rows                                                                                                                                              |
| `client_transactions` | `GET /api/clients?search=` then `GET /api/transactions/client/:id`                                         | rows. If several clients match a name, they are listed for you to pick from.                                                                              |
| `transaction`         | `GET /api/transactions/:id`                                                                                | full row plus parsed metadata                                                                                                                             |

Notes:

- `supplierId` defaults to `3`. That is a row id inside each shop, so pass the right one if OMT has a different id in that shop.
- Lists say `MAY BE TRUNCATED` when they reach `limit`. Default is 200 (100 for a client), maximum 1000.
- Days are shop days (`YYYY-MM-DD`). They are sent as `day_from`/`day_to`, so the server applies the shop's calendar, not UTC.

## Refusals

When the shop refuses a request, the tool returns plain text naming the
shop and what to do next, for example:

> Support access for cornertech is off (SUPPORT_EXPIRED) — renew it in the superadmin panel.

The codes are: `INVALID_SUPPORT_KEY`, `SUPPORT_EXPIRED`, `SUPPORT_OFF`,
`SUPPORT_SHOP_INACTIVE`, `SUPPORT_READ_ONLY`, `SUPPORT_DENIED_PATH` and
`SUPPORT_NO_ADMIN`.

## Rules for changing this package

- stdout carries the MCP protocol. Log with `src/logger.ts`, which writes to stderr. Never use `console.log`.
- `SupportClient` exposes `get()` only. Do not add a method parameter or a body.
- Never send an `Authorization` header: a Bearer token would override the support key on the server.
