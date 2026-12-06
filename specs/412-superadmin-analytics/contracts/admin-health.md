# Contract: superadmin health routes (authenticateJWT + requireSuperAdmin)

Envelope `{ success, data?, error?, code? }`, HTTP 200 on failure.

## GET /api/admin/health
```json
{ "success": true, "data": {
  "overall": { "status": "green|amber|red|grey", "attention": 2 },
  "checks": [{
    "id": "fly_volume", "label": "Fly volume", "service": "Fly.io",
    "status": "amber", "shownStatus": "amber", "stale": false,
    "value": 78.4, "summary": "Disk 78% used — over 70%",
    "checkedAt": "2026-12-06T10:05:00Z", "intervalMinutes": 5,
    "link": "https://fly.io/apps/<app>/volumes"
  }]
}}
```

## GET /api/admin/health/:checkId/history?days=7
`data: [{ checkedAt, status, value, summary, trigger }]`, newest first, max 7 days (default 7).

## POST /api/admin/health/:checkId/run
Runs one probe now and returns the new check object (same shape as above). Refusals: `UNKNOWN_CHECK`, `TOO_SOON` (under 60 s since the last manual run), with `retryAfterSeconds`.

Frontend adapter functions: `getPlatformHealth()`, `getHealthHistory(checkId, days)`, `runHealthCheck(checkId)`. Types are exported from core (`PlatformHealthSummary`, `HealthCheckView`).
