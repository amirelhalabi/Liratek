# Quickstart: checking the LiraTek ChatGPT app (LIRA-415)

How to prove the feature works. For the endpoints and tables, see [contracts/](contracts/) and [data-model.md](data-model.md).

## 1. Automated checks (local)

Run only the affected suites (owner rule: affected tests only, full core suite before push).

| Check | Command | Expected |
|---|---|---|
| Core: token format, connection service, tool service, migration v241 | `yarn workspace @liratek/core test -- chatgpt` | All pass. Each tool test shows no change in `total_changes()` or row counts |
| Backend: OAuth routes, `/mcp` auth, token separation, Settings routes, rate limit | `yarn workspace @liratek/backend test -- chatgpt oauth mcp` | All pass. The two separation guards were seen failing first |
| Tool annotations walk | (inside the backend suite) | Every tool has `readOnlyHint:true`, `destructiveHint:false`, `openWorldHint:false` |
| Day guard | (inside the core suite) | At 22:30 UTC on 2026-12-07, "today" is `2026-12-08` |
| Settings tab | `yarn workspace @liratek/frontend test -- ChatGpt` | Shows connections; Disconnect calls the adapter; staff see nothing |
| Web e2e | `npx playwright test --config playwright.web.config.ts lira-web-1xx-chatgpt` (from `frontend/`) | Full OAuth flow against the web test server, then Disconnect in Settings, then the next `/mcp` call gets 401 |
| Gates | `yarn lint`, `yarn typecheck`, `yarn check:tenant-scoping`, `yarn check:bind-arity`, `yarn check:schema-equivalence`, `node scripts/build-release-notes.cjs --check` | 0 |

## 2. MCP Inspector (local backend)

1. Start the backend locally (`cedar-backend` in `.claude/launch.json`, port 3201) with `MCP_PUBLIC_URL=http://localhost:3201/mcp`.
2. Run `npx @modelcontextprotocol/inspector@latest`. Choose Streamable HTTP with URL `http://localhost:3201/mcp`, then OAuth.
3. Sign in to the Cedar copy with the shop address `cedar`, as admin. Approve the consent screen.
4. Expected:
   - tools/list shows exactly 5 tools;
   - `get_sales_summary` with no day returns today's Beirut date;
   - the figures match the Cedar copy's Transactions Summary view for that day.

## 3. ChatGPT Developer Mode (Test shop, after deploy)

The owner does the parts that need their accounts.

1. In ChatGPT, open Plugins, press +, then "Add custom MCP server". Name it "LiraTek (test)" with URL `https://api.liratek.shop/mcp` and auth OAuth. Accept the warning and choose "Create as a plugin".
2. Sign in as the Test shop's reviewer admin.
3. In a new chat, pick @LiraTek (test) and ask the 5 positive test prompts in [contracts/review-cases.md](contracts/review-cases.md). Each answer must match its expected behaviour.
4. Ask the 3 negative prompts. Expected: the app is not called, or it refuses plainly.
5. In LiraTek Settings, open the ChatGPT tab. The connection is listed. Press Disconnect, then ask again in ChatGPT. Expected: ChatGPT asks you to sign in again.
6. Record the demo video during steps 2 to 5 (an OpenAI review requirement).

## 4. Before submitting

- The privacy policy has a ChatGPT section in English and Arabic (`landing/privacy.html`, `landing/ar.html` link).
- The domain challenge file answers at `https://api.liratek.shop/.well-known/openai-apps-challenge`.
- The reviewer account is password only, an admin of the Test shop only, and can be switched off after review.
