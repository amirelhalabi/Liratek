# Contract: support key on shop REST routes

Request header: `X-LiraTek-Support-Key: lts_<tenantId>_<keyId12hex>_<secret64hex>`; host = the shop's own host (`<slug>.liratek.shop`, X-Forwarded-Host as today). Tenant must match the host's tenant, else refused.

Allowed: GET/HEAD on any shop route an admin can read, except the deny list (research R3). Response = the route's normal response.

Refused (HTTP 200, `{ success:false, code, error }`):
| code | when |
|---|---|
| INVALID_SUPPORT_KEY | malformed, unknown key id, wrong secret, wrong shop |
| SUPPORT_EXPIRED | `expires_at <= now` |
| SUPPORT_OFF | revoked or switched off |
| SUPPORT_SHOP_INACTIVE | shop suspended/deleted |
| SUPPORT_READ_ONLY | any method other than GET/HEAD |
| SUPPORT_DENIED_PATH | deny-list path |
| SUPPORT_NO_ADMIN | shop has no active admin to act as |

A Bearer token in the same request wins; the key is ignored. Every request with the header (allowed or refused, once the key id parses) writes one `support_key_calls` row.
