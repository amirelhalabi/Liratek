/**
 * Superadmin Analytics — "Costs this month" (LIRA-412 phase 2). Pure, no
 * imports: the money math and response shapes, shared by the backend
 * fetchers and the frontend (a browser.ts leaf, rule 29).
 *
 * Sources (read 2026-12-06):
 *  - Fly has no billing API (docs.fly.io/about/billing: invoices and the
 *    month-to-date bill are dashboard-only), so Fly is an ESTIMATE: machine
 *    size × time running × published prices (docs.fly.io/about/pricing),
 *    plus volume size. Bandwidth and IP addresses are not included.
 *  - Vercel is BILLED: `GET /v1/billing/charges` returns FOCUS JSONL rows
 *    whose `BilledCost` is "the basis for invoicing".
 *  - Cloudflare R2 is an ESTIMATE: GraphQL Analytics usage × R2 prices
 *    (developers.cloudflare.com/r2/pricing), free tier applied. Cloudflare
 *    says analytics "should not be used as a measure for usage that
 *    Cloudflare uses for billing purposes".
 */

export type CostServiceId = "fly" | "vercel" | "cloudflare";
export type CostSource = "billed" | "estimate";

export interface CostServiceDefinition {
  id: CostServiceId;
  label: string;
  source: CostSource;
  /** The service's own billing page. */
  link: string;
}

export const COST_SERVICES: readonly CostServiceDefinition[] = [
  {
    id: "fly",
    label: "Fly.io",
    source: "estimate",
    link: "https://fly.io/dashboard/personal/billing",
  },
  {
    id: "vercel",
    label: "Vercel",
    source: "billed",
    link: "https://vercel.com/dashboard/usage",
  },
  {
    id: "cloudflare",
    label: "Cloudflare R2",
    source: "estimate",
    link: "https://dash.cloudflare.com/?to=/:account/r2/overview",
  },
];

export interface CostLine {
  label: string;
  usd: number;
}

export interface CostView {
  id: CostServiceId;
  label: string;
  source: CostSource;
  link: string;
  /** ok = figures below; not_connected = a token is missing; error = it failed. */
  status: "ok" | "not_connected" | "error";
  monthToDateUsd: number | null;
  /** The whole month at the current rate; null when not known. */
  projectedUsd: number | null;
  /** Largest first. */
  breakdown: CostLine[];
  /** What the figure leaves out, in plain words. */
  note: string | null;
  /** Why there is no figure (not_connected / error). */
  error: string | null;
  /** UTC ISO of the read; null = never. */
  checkedAt: string | null;
}

export interface CostsSummary {
  /** "YYYY-MM", UTC. */
  month: string;
  /** Sum of the services that have a figure. */
  totalMonthToDateUsd: number;
  services: CostView[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// =============================================================================
// Month window (UTC: the server's month; a few hours either side of
// midnight Beirut does not change a monthly cost read)
// =============================================================================

export interface MonthWindow {
  start: string;
  end: string;
  daysInMonth: number;
  daysElapsed: number;
}

export function monthWindow(now: string): MonthWindow {
  const d = new Date(now);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    daysInMonth: Math.round((end - start) / 86_400_000),
    daysElapsed: (d.getTime() - start) / 86_400_000,
  };
}

// =============================================================================
// Fly (estimate)
// =============================================================================

/**
 * Fly's published presets fit, for a 30-day month in Ashburn (iad):
 * shared CPU $0.69 per CPU, performance CPU $21 per CPU, RAM $6 per GB
 * (256 MB $2.19, 512 MB $3.69, 1 GB $6.70, shared-2x 2 GB $13.39,
 * performance-1x 2 GB $33, performance-2x 4 GB $66 — all within a cent).
 */
export const FLY_PRICES = {
  sharedCpuMonthly: 0.69,
  performanceCpuMonthly: 21,
  ramPerGbMonthly: 6,
  volumePerGbMonthly: 0.15,
  /** "Machine prices vary by region": shared-cpu-1x 1 GB is $6.70 in iad, $7.73 in fra, $8.50 in sin. */
  regionFactor: { iad: 1, fra: 7.73 / 6.7, sin: 8.5 / 6.7 } as Record<
    string,
    number
  >,
} as const;

export interface FlyGuest {
  cpuKind: string;
  cpus: number;
  memoryMb: number;
  region: string;
}

/** A machine's price for 30 days of running. Unknown regions use iad's price. */
export function flyMachineMonthlyUsd(g: FlyGuest): number {
  const cpu =
    g.cpuKind === "performance"
      ? FLY_PRICES.performanceCpuMonthly
      : FLY_PRICES.sharedCpuMonthly;
  const base = g.cpus * cpu + (g.memoryMb / 1024) * FLY_PRICES.ramPerGbMonthly;
  return base * (FLY_PRICES.regionFactor[g.region] ?? 1);
}

export interface FlyUsage {
  machines: Array<{
    id: string;
    state: string;
    createdAt: string;
    guest: FlyGuest;
  }>;
  volumes: Array<{ id: string; sizeGb: number }>;
}

export interface CostEstimate {
  monthToDateUsd: number;
  projectedUsd: number;
  breakdown: CostLine[];
}

function sizeLabel(g: FlyGuest): string {
  const ram =
    g.memoryMb >= 1024 ? `${g.memoryMb / 1024} GB` : `${g.memoryMb} MB`;
  return `${g.cpuKind === "performance" ? "performance" : "shared-cpu"}-${g.cpus}x, ${ram}`;
}

/**
 * Month so far: each STARTED machine from the later of the month start and
 * its creation; a stopped one counts nothing (its small root-disk charge is
 * left out). Volumes are billed while they exist, from the month start.
 */
export function estimateFlyMonth(u: FlyUsage, now: string): CostEstimate {
  const w = monthWindow(now);
  const nowMs = Date.parse(now);
  const startMs = Date.parse(w.start);
  const lines: Array<CostLine & { projected: number }> = [];

  for (const m of u.machines) {
    if (m.state !== "started") continue;
    const perDay = flyMachineMonthlyUsd(m.guest) / 30;
    const fromMs = Math.max(startMs, Date.parse(m.createdAt) || startMs);
    const days = Math.max(0, (nowMs - fromMs) / 86_400_000);
    const remaining = w.daysInMonth - w.daysElapsed;
    lines.push({
      label: `Machine ${m.id} (${sizeLabel(m.guest)})`,
      usd: perDay * days,
      projected: perDay * (days + remaining),
    });
  }
  for (const v of u.volumes) {
    const perDay = (v.sizeGb * FLY_PRICES.volumePerGbMonthly) / 30;
    lines.push({
      label: `Volume ${v.id} (${v.sizeGb} GB)`,
      usd: perDay * w.daysElapsed,
      projected: perDay * w.daysInMonth,
    });
  }
  return {
    monthToDateUsd: round2(lines.reduce((s, l) => s + l.usd, 0)),
    projectedUsd: round2(lines.reduce((s, l) => s + l.projected, 0)),
    breakdown: lines.map((l) => ({ label: l.label, usd: round2(l.usd) })),
  };
}

// =============================================================================
// Cloudflare R2 (estimate, Standard storage)
// =============================================================================

export const R2_PRICES = {
  storagePerGbMonth: 0.015,
  classAPerMillion: 4.5,
  classBPerMillion: 0.36,
  freeStorageGbMonth: 10,
  freeClassA: 1_000_000,
  freeClassB: 10_000_000,
} as const;

/** Operation names per class, from the R2 pricing page. Deletes are free. */
export const R2_CLASS_A_ACTIONS: readonly string[] = [
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
];
export const R2_CLASS_B_ACTIONS: readonly string[] = [
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
];

export interface R2Usage {
  /** Peak stored GB of each day so far this month. */
  dailyPeakGb: number[];
  classA: number;
  classB: number;
  /** Stored GB now (for the projection). */
  currentGb: number;
}

/** "Cloudflare rounds up your usage to the next billing unit" (a million operations). */
function opsUsd(count: number, free: number, perMillion: number): number {
  const over = count - free;
  return over > 0 ? Math.ceil(over / 1_000_000) * perMillion : 0;
}

function storageUsd(gbMonth: number): number {
  return (
    Math.max(0, gbMonth - R2_PRICES.freeStorageGbMonth) *
    R2_PRICES.storagePerGbMonth
  );
}

/** A GB-month is the average daily peak over 30 days; the monthly free tier applies. */
export function estimateR2Month(u: R2Usage, now: string): CostEstimate {
  const w = monthWindow(now);
  const scale = w.daysElapsed > 0 ? w.daysInMonth / w.daysElapsed : 1;
  const gbMonthSoFar = u.dailyPeakGb.reduce((s, g) => s + g, 0) / 30;
  const gbMonthProjected = (u.currentGb * w.daysInMonth) / 30;

  const storage = storageUsd(gbMonthSoFar);
  const a = opsUsd(u.classA, R2_PRICES.freeClassA, R2_PRICES.classAPerMillion);
  const b = opsUsd(u.classB, R2_PRICES.freeClassB, R2_PRICES.classBPerMillion);
  const projected =
    storageUsd(gbMonthProjected) +
    opsUsd(u.classA * scale, R2_PRICES.freeClassA, R2_PRICES.classAPerMillion) +
    opsUsd(u.classB * scale, R2_PRICES.freeClassB, R2_PRICES.classBPerMillion);

  return {
    monthToDateUsd: round2(storage + a + b),
    projectedUsd: round2(projected),
    breakdown: [
      {
        label: `Storage (${round2(u.currentGb)} GB now)`,
        usd: round2(storage),
      },
      {
        label: `Writes and lists (${u.classA.toLocaleString("en-US")} Class A)`,
        usd: round2(a),
      },
      {
        label: `Reads (${u.classB.toLocaleString("en-US")} Class B)`,
        usd: round2(b),
      },
    ].sort((x, y) => y.usd - x.usd),
  };
}

// =============================================================================
// Vercel (billed)
// =============================================================================

/** Sums FOCUS JSONL rows' `BilledCost` per `ChargeDescription`. USD only. */
export function sumVercelCharges(jsonl: string): {
  totalUsd: number;
  breakdown: CostLine[];
} {
  const byProduct = new Map<string, number>();
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as {
      BilledCost?: unknown;
      ChargeDescription?: unknown;
      BillingCurrency?: unknown;
    };
    if (row.BillingCurrency !== undefined && row.BillingCurrency !== "USD") {
      throw new Error(
        `Vercel charge in ${String(row.BillingCurrency)}, expected USD`,
      );
    }
    const cost =
      typeof row.BilledCost === "number"
        ? row.BilledCost
        : Number(row.BilledCost);
    if (!Number.isFinite(cost)) continue;
    const label =
      typeof row.ChargeDescription === "string"
        ? row.ChargeDescription
        : "Other";
    byProduct.set(label, (byProduct.get(label) ?? 0) + cost);
  }
  const breakdown = [...byProduct.entries()]
    .map(([label, usd]) => ({ label, usd: round2(usd) }))
    .sort((x, y) => y.usd - x.usd);
  return {
    totalUsd: round2(breakdown.reduce((s, l) => s + l.usd, 0)),
    breakdown,
  };
}
