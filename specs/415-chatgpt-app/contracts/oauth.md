# Contract: OAuth endpoints (api.liratek.shop)

These are mounted before the tenant-host middleware. The shop comes from the grant, never from the host. Responses are standard OAuth JSON: they do **not** use the LiraTek `{ success }` envelope, because ChatGPT is the client. This is an exception to rule 6, limited to these routes and `/mcp`.

| Method and path | Purpose |
|---|---|
| `GET /.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` | Returns `{ resource: "<MCP_URL>", authorization_servers: ["https://api.liratek.shop"], scopes_supported: ["shop.read"], bearer_methods_supported: ["header"] }` |
| `GET /.well-known/oauth-authorization-server` | Returns `issuer`, `authorization_endpoint` (`/oauth/authorize`), `token_endpoint` (`/oauth/token`), `registration_endpoint` (`/oauth/register`), `revocation_endpoint` (`/oauth/revoke`), `response_types_supported: ["code"]`, `grant_types_supported: ["authorization_code","refresh_token"]`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, `scopes_supported: ["shop.read"]`, `authorization_response_iss_parameter_supported: true` |
| `GET /.well-known/openai-apps-challenge` | Plain text: the value of env `OPENAI_APPS_CHALLENGE`. Returns 404 when the value is unset |
| `POST /oauth/register` | RFC 7591. Body: `client_name`, `redirect_uris[]`. Every redirect URI must start with `https://chatgpt.com/connector/oauth/` or equal `https://chatgpt.com/connector_platform_oauth_redirect`; otherwise the answer is 400 `invalid_redirect_uri`. Rate limit: 10 per hour per IP. Returns 201 with `client_id`, `client_id_issued_at`, `redirect_uris`, `token_endpoint_auth_method: "none"` |
| `GET /oauth/authorize` | Needs `response_type=code`, `client_id`, `redirect_uri` (registered, exact match), `code_challenge`, `code_challenge_method=S256`, `state`, and `resource` (must equal the MCP URL). Optional: `scope`, `ui_locales`. An invalid client or redirect gives an HTML error page and **no redirect**. Otherwise it shows the sign-in page: shop address, username, password, in en or ar from `ui_locales` with `Accept-Language` as fallback, and a language switch |
| `POST /oauth/authorize/sign-in` | Form post with a CSRF token tied to a signed, httpOnly, 10-minute cookie that holds the request. Checks, in order: (1) the shop exists, is `active` and is a web shop (research R8); (2) the credentials, via `AuthService.verifyCredentials` with the login rate limits; (3) the role is `admin`. Each refusal shows a plain message on the page; a wrong shop and a wrong password give the same message. On success it shows the consent page |
| `POST /oauth/authorize/consent` | Allow: creates the code and redirects 302 to `redirect_uri?code=…&state=…&iss=https://api.liratek.shop`. Cancel: redirects with `error=access_denied&state=…&iss=…` |
| `POST /oauth/token` | Form-encoded. `grant_type=authorization_code`: `code`, `redirect_uri`, `client_id`, `code_verifier` (S256 check), `resource`. Creates the connection and returns `{ access_token: "ltc_…", token_type: "Bearer", expires_in: 3600, refresh_token: "ltr_…", scope: "shop.read" }`. `grant_type=refresh_token`: rotates, and the old refresh token stops working. Reusing a token ends the connection. Errors: RFC 6749 `invalid_grant` / `invalid_request` / `invalid_client` |
| `POST /oauth/revoke` | RFC 7009. Either token type disconnects the connection (`chatgpt_revoked`). Always returns 200 |

## Sign-in page copy

The sign-in page itself is plain HTML rendered by the server. It uses the same look as the web app's login and the LiraTek logo, has no scripts, and keys come from new `oauth.*` en/ar strings.

The consent page reads: **"ChatGPT wants to use your LiraTek shop <Shop name>"**. Below that: "It can read sales, debts, balances and low stock. It can't sell, pay or change anything. You can disconnect it in Settings at any time." Buttons: **Allow**, **Cancel**.
