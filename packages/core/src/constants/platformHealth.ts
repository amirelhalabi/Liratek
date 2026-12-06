/**
 * LIRA-412 — superadmin platform health: the check definitions and the ONE
 * grading table (spec US3; rule 14). Pure and browser-safe (rule 29): no
 * imports, no clock — every instant is passed in.
 *
 * Probes (backend/src/health/probes) fetch raw values only; this module turns
 * a raw value into green / amber / red / grey and a plain reason that names
 * the figure and the threshold ("Disk 88% used — over 85%"). A probe that
 * throws, times out or lacks its secret never reaches `gradeHealthCheck`:
 * `PlatformHealthService` turns that into grey. An answer this module does
 * not recognise is grey too — never guessed as green (FR-006, SC-004).
 */

// =============================================================================
// Checks
// =============================================================================

export const HEALTH_CHECK_IDS = [
  "app",
  "fly_machine",
  "fly_volume",
  "backups",
  "shop_backups",
  "domain",
  "vercel",
  "github_ci",
  "google_signin",
  "shops",
] as const;

export type HealthCheckId = (typeof HEALTH_CHECK_IDS)[number];
export type HealthStatus = "green" | "amber" | "red" | "grey";
export type HealthCheckInterval = "fast" | "slow";
export type HealthCheckTrigger = "schedule" | "manual";

/** Fast checks every 5 min, slow ones once a day (FR-009). */
export const HEALTH_INTERVAL_MINUTES: Record<HealthCheckInterval, number> = {
  fast: 5,
  slow: 1440,
};

/** A result older than this many intervals is shown grey "stale" (FR-006). */
export const HEALTH_STALE_INTERVALS = 2;
/** Results are kept this long (FR-011). */
export const HEALTH_RETENTION_DAYS = 30;
/** History shown when a card is expanded (FR-007). */
export const HEALTH_HISTORY_MAX_DAYS = 7;
/** "Check now" at most once per minute per card (FR-010). */
export const HEALTH_MANUAL_RUN_COOLDOWN_SECONDS = 60;
/** Each probe is cut after this long (spec edge case). */
export const HEALTH_PROBE_TIMEOUT_MS = 10_000;
/** The app check turns red after this many timeouts in a row (research R3). */
export const HEALTH_APP_TIMEOUTS_FOR_RED = 3;

export interface HealthCheckDefinition {
  id: HealthCheckId;
  label: string;
  service: string;
  interval: HealthCheckInterval;
  /** The service's own page (opens in a new tab). */
  link: string;
}

export const HEALTH_CHECKS: readonly HealthCheckDefinition[] = [
  { id: "app", label: "LiraTek app", service: "LiraTek", interval: "fast", link: "https://www.liratek.shop/health" },
  { id: "fly_machine", label: "Fly machine", service: "Fly.io", interval: "fast", link: "https://fly.io/apps/liratek-api/machines" },
  { id: "fly_volume", label: "Fly volume", service: "Fly.io", interval: "fast", link: "https://fly.io/apps/liratek-api/volumes" },
  { id: "backups", label: "Backups", service: "Cloudflare R2", interval: "fast", link: "https://dash.cloudflare.com/" },
  { id: "shop_backups", label: "Shop restore copies", service: "Cloudflare R2", interval: "fast", link: "https://dash.cloudflare.com/" },
  { id: "domain", label: "Domain", service: "Spaceship", interval: "slow", link: "https://www.spaceship.com/" },
  { id: "vercel", label: "Vercel", service: "Vercel", interval: "fast", link: "https://vercel.com/dashboard" },
  { id: "github_ci", label: "GitHub", service: "GitHub", interval: "fast", link: "https://github.com/amirelhalabi/Liratek/actions" },
  { id: "google_signin", label: "Google sign-in", service: "Google Cloud", interval: "slow", link: "https://console.cloud.google.com/apis/credentials" },
  // Slow on purpose: its thresholds are in days and every run scans each
  // shop's activity tables (deviation from the spec's 5 min, PROGRESS.md).
  { id: "shops", label: "Shops", service: "LiraTek", interval: "slow", link: "https://www.liratek.shop/admin" },
];

/**
 * The Analytics page shows the cards in these sections, in this order. Each
 * check is in exactly one group (a core test guards it); labels are the
 * frontend's `analytics.groups.<id>` strings.
 */
export type HealthCheckGroupId = "liratek" | "server" | "backups" | "deploys" | "access";
export interface HealthCheckGroup {
  id: HealthCheckGroupId;
  checks: readonly HealthCheckId[];
}
export const HEALTH_CHECK_GROUPS: readonly HealthCheckGroup[] = [
  { id: "liratek", checks: ["app", "shops"] },
  { id: "server", checks: ["fly_machine", "fly_volume"] },
  { id: "backups", checks: ["backups", "shop_backups"] },
  { id: "deploys", checks: ["vercel", "github_ci"] },
  { id: "access", checks: ["domain", "google_signin"] },
];

export function isHealthCheckId(value: string): value is HealthCheckId {
  return (HEALTH_CHECK_IDS as readonly string[]).includes(value);
}

export function getHealthCheckDefinition(id: HealthCheckId): HealthCheckDefinition {
  // HEALTH_CHECKS lists every id (guarded by platformHealth.test.ts).
  return HEALTH_CHECKS.find((c) => c.id === id)!;
}

// =============================================================================
// Thresholds (spec US3 defaults, defined once — FR-008)
// =============================================================================

export const HEALTH_THRESHOLDS = {
  appSlowMs: 2000,
  memoryAmberPct: 80,
  memoryRedPct: 90,
  diskAmberPct: 70,
  diskRedPct: 85,
  backupAmberMinutes: 15,
  backupRedMinutes: 60,
  shopBackupLateMinutes: 60,
  domainAmberDays: 60,
  domainRedDays: 30,
  vercelBuildingMinutes: 15,
  githubRunningMinutes: 30,
  shopSilentAmberDays: 2,
  shopSilentRedDays: 7,
} as const;

// =============================================================================
// Raw probe values (what each probe returns as `value`)
// =============================================================================

export interface AppProbeValue {
  dbOk: boolean;
  currentVersion: number;
  latestVersion: number;
  /** HTTP status of GET https://www.liratek.shop/health; null = no answer. */
  httpStatus: number | null;
  latencyMs: number | null;
}
export interface FlyMachineProbeValue {
  totalMachines: number;
  runningMachines: number;
  /** null = could not be read. */
  memoryUsedPct: number | null;
}
export interface FlyVolumeProbeValue {
  usedPct: number;
}
export interface BackupsProbeValue {
  /** Newest local write minus newest replicated object; null = no backup. */
  lagMinutes: number | null;
  /** Wall-clock age of the newest replicated object (information only). */
  ageMinutes: number | null;
}
export interface ShopBackupsProbeValue {
  /** lagMinutes null = the shop has no backup at all. */
  shops: Array<{ tenantId: number; lagMinutes: number | null }>;
}
export interface DomainProbeValue {
  /** null = the expiry date could not be read (DNS is still checked). */
  daysLeft: number | null;
  missingRecords: string[];
  /** Why the expiry is unknown, when daysLeft is null. */
  expiryError?: string;
}
export interface VercelProbeValue {
  /** Vercel deployment state: READY, BUILDING, QUEUED, INITIALIZING, ERROR, CANCELED. */
  state: string;
  ageMinutes: number;
}
export interface GithubCiRun {
  workflow: string;
  status: string;
  conclusion: string | null;
  runningMinutes: number;
}
export interface GithubCiProbeValue {
  runs: GithubCiRun[];
}
export interface GoogleSigninProbeValue {
  configured: boolean;
  reachable: boolean;
}
export interface ShopsProbeValue {
  shops: Array<{ tenantId: number; name: string; silentDays: number }>;
}

export interface HealthProbeValueMap {
  app: AppProbeValue;
  fly_machine: FlyMachineProbeValue;
  fly_volume: FlyVolumeProbeValue;
  backups: BackupsProbeValue;
  shop_backups: ShopBackupsProbeValue;
  domain: DomainProbeValue;
  vercel: VercelProbeValue;
  github_ci: GithubCiProbeValue;
  google_signin: GoogleSigninProbeValue;
  shops: ShopsProbeValue;
}

export interface GradeResult {
  status: HealthStatus;
  /** The key figure shown on the card (%, minutes, days, count). */
  value: number | null;
  summary: string;
}

// =============================================================================
// Grading
// =============================================================================

/** 88 → "88", 78.44 → "78.4". */
function num(n: number): string {
  return String(Math.round(n * 10) / 10);
}

function plural(n: number, one: string, many: string): string {
  return `${num(n)} ${n === 1 ? one : many}`;
}

function gradeApp(v: AppProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  const value = v.latencyMs;
  if (!v.dbOk) return { status: "red", value, summary: "Database not answering" };
  if (v.httpStatus === null) return { status: "red", value, summary: "Web app not reachable" };
  if (v.httpStatus !== 200) {
    return { status: "red", value, summary: `Web app down (HTTP ${v.httpStatus})` };
  }
  if (v.currentVersion < v.latestVersion) {
    return {
      status: "red",
      value,
      summary: `Database behind: v${v.currentVersion} of v${v.latestVersion}`,
    };
  }
  if (v.latencyMs !== null && v.latencyMs > T.appSlowMs) {
    return {
      status: "amber",
      value,
      summary: `Slow: ${num(v.latencyMs / 1000)} s — over ${num(T.appSlowMs / 1000)} s`,
    };
  }
  return {
    status: "green",
    value,
    summary: `Up — ${v.latencyMs === null ? "?" : num(v.latencyMs)} ms, database v${v.currentVersion}`,
  };
}

function gradeFlyMachine(v: FlyMachineProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  const value = v.runningMachines;
  if (v.runningMachines === 0) return { status: "red", value, summary: "No machine running" };
  if (v.runningMachines > 1) {
    return {
      status: "red",
      value,
      summary: `${v.runningMachines} machines running — SQLite needs exactly one`,
    };
  }
  if (v.totalMachines > 1) {
    return {
      status: "red",
      value,
      summary: `${v.totalMachines} machines exist — SQLite needs exactly one`,
    };
  }
  const mem = v.memoryUsedPct;
  if (mem !== null && mem > T.memoryRedPct) {
    return { status: "red", value, summary: `Memory ${num(mem)}% used — over ${T.memoryRedPct}%` };
  }
  if (mem !== null && mem >= T.memoryAmberPct) {
    return { status: "amber", value, summary: `Memory ${num(mem)}% used — over ${T.memoryAmberPct}%` };
  }
  return {
    status: "green",
    value,
    summary: `1 machine running, memory ${mem === null ? "unknown" : `${num(mem)}%`}`,
  };
}

function gradeFlyVolume(v: FlyVolumeProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  const p = v.usedPct;
  if (p > T.diskRedPct) return { status: "red", value: p, summary: `Disk ${num(p)}% used — over ${T.diskRedPct}%` };
  if (p >= T.diskAmberPct) {
    return { status: "amber", value: p, summary: `Disk ${num(p)}% used — over ${T.diskAmberPct}%` };
  }
  return { status: "green", value: p, summary: `Disk ${num(p)}% used` };
}

function gradeBackups(v: BackupsProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  const lag = v.lagMinutes;
  if (lag === null) return { status: "red", value: null, summary: "No backup found" };
  if (lag > T.backupRedMinutes) {
    return { status: "red", value: lag, summary: `Backups ${num(lag)} min behind — over ${T.backupRedMinutes} min` };
  }
  if (lag >= T.backupAmberMinutes) {
    return { status: "amber", value: lag, summary: `Backups ${num(lag)} min behind — over ${T.backupAmberMinutes} min` };
  }
  return { status: "green", value: lag, summary: `Backups up to date (${num(lag)} min behind)` };
}

function gradeShopBackups(v: ShopBackupsProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  if (v.shops.length === 0) return { status: "green", value: 0, summary: "No live shops" };
  const missing = v.shops.filter((s) => s.lagMinutes === null);
  if (missing.length > 0) {
    return {
      status: "red",
      value: null,
      summary:
        missing.length === 1
          ? `Shop ${missing[0]!.tenantId} has no backup`
          : `${missing.length} shops have no backup`,
    };
  }
  const lags = v.shops.map((s) => ({ tenantId: s.tenantId, lag: s.lagMinutes as number }));
  const worst = lags.reduce((a, b) => (b.lag > a.lag ? b : a));
  const late = lags.filter((s) => s.lag > T.shopBackupLateMinutes);
  if (late.length > 0) {
    return {
      status: "amber",
      value: worst.lag,
      summary:
        late.length === 1
          ? `Shop ${worst.tenantId} backup ${num(worst.lag)} min behind — over ${T.shopBackupLateMinutes} min`
          : `${late.length} shops' backups over ${T.shopBackupLateMinutes} min behind (worst: shop ${worst.tenantId}, ${num(worst.lag)} min)`,
    };
  }
  return {
    status: "green",
    value: worst.lag,
    summary: `All ${plural(v.shops.length, "shop", "shops")} backed up`,
  };
}

function gradeDomain(v: DomainProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  const d = v.daysLeft;
  if (v.missingRecords.length > 0) {
    return { status: "red", value: d, summary: `DNS record missing: ${v.missingRecords.join(", ")}` };
  }
  if (d === null) {
    return {
      status: "grey",
      value: null,
      summary: `DNS records present; expiry date unknown — ${v.expiryError ?? "no answer"}`,
    };
  }
  if (d < T.domainRedDays) {
    return { status: "red", value: d, summary: `Domain expires in ${plural(d, "day", "days")} — under ${T.domainRedDays}` };
  }
  if (d <= T.domainAmberDays) {
    return { status: "amber", value: d, summary: `Domain expires in ${plural(d, "day", "days")} — under ${T.domainAmberDays}` };
  }
  return { status: "green", value: d, summary: `${plural(d, "day", "days")} left, DNS records present` };
}

const VERCEL_IN_PROGRESS = new Set(["BUILDING", "QUEUED", "INITIALIZING"]);
const VERCEL_FAILED = new Set(["ERROR", "CANCELED"]);

function gradeVercel(v: VercelProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  const age = v.ageMinutes;
  if (VERCEL_FAILED.has(v.state)) {
    return { status: "red", value: age, summary: `Last production deploy failed (${v.state})` };
  }
  if (VERCEL_IN_PROGRESS.has(v.state)) {
    if (age > T.vercelBuildingMinutes) {
      return {
        status: "amber",
        value: age,
        summary: `Deploy ${v.state.toLowerCase()} for ${num(age)} min — over ${T.vercelBuildingMinutes} min`,
      };
    }
    return { status: "green", value: age, summary: `Deploy in progress (${num(age)} min)` };
  }
  if (v.state === "READY") {
    return { status: "green", value: age, summary: "Latest production deploy is live" };
  }
  return { status: "grey", value: null, summary: `Unexpected answer: deploy state ${v.state}` };
}

const GITHUB_PASSED = new Set(["success", "skipped", "neutral"]);
const GITHUB_FAILED = new Set(["failure", "cancelled", "timed_out", "startup_failure", "action_required"]);
const GITHUB_RUNNING = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

function gradeGithubCi(v: GithubCiProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  if (v.runs.length === 0) return { status: "grey", value: null, summary: "No runs on main" };
  const failed = v.runs.filter((r) => r.conclusion !== null && GITHUB_FAILED.has(r.conclusion));
  if (failed.length > 0) {
    return {
      status: "red",
      value: failed.length,
      summary: `${failed.map((r) => r.workflow).join(", ")} failed on main`,
    };
  }
  for (const r of v.runs) {
    const running = r.status !== "completed" && GITHUB_RUNNING.has(r.status);
    const passed = r.status === "completed" && r.conclusion !== null && GITHUB_PASSED.has(r.conclusion);
    if (!running && !passed) {
      return {
        status: "grey",
        value: null,
        summary: `Unexpected answer: ${r.workflow} ${r.status}/${r.conclusion ?? "none"}`,
      };
    }
  }
  const slow = v.runs.find(
    (r) => r.status !== "completed" && r.runningMinutes > T.githubRunningMinutes,
  );
  if (slow) {
    return {
      status: "amber",
      value: 0,
      summary: `${slow.workflow} running for ${num(slow.runningMinutes)} min — over ${T.githubRunningMinutes} min`,
    };
  }
  return { status: "green", value: 0, summary: "main is green" };
}

function gradeGoogleSignin(v: GoogleSigninProbeValue): GradeResult {
  // No amber: Google exposes no expiry for an OAuth client secret (R2).
  if (!v.configured) {
    return { status: "red", value: null, summary: "Sign in with Google is not configured (GOOGLE_CLIENT_ID)" };
  }
  if (!v.reachable) return { status: "red", value: null, summary: "Google sign-in not reachable" };
  return { status: "green", value: null, summary: "Configured; Google reachable" };
}

function gradeShops(v: ShopsProbeValue): GradeResult {
  const T = HEALTH_THRESHOLDS;
  if (v.shops.length === 0) return { status: "green", value: 0, summary: "No active shops" };
  const worst = v.shops.reduce((a, b) => (b.silentDays > a.silentDays ? b : a));
  const d = worst.silentDays;
  const others = v.shops.filter((s) => s.silentDays >= T.shopSilentAmberDays).length - 1;
  const more = others > 0 ? ` (+${others} more)` : "";
  if (d > T.shopSilentRedDays) {
    return { status: "red", value: d, summary: `${worst.name} silent ${plural(d, "day", "days")} — over ${T.shopSilentRedDays}${more}` };
  }
  if (d >= T.shopSilentAmberDays) {
    return { status: "amber", value: d, summary: `${worst.name} silent ${plural(d, "day", "days")} — over ${T.shopSilentAmberDays}${more}` };
  }
  return {
    status: "green",
    value: d,
    summary: `All ${plural(v.shops.length, "active shop", "active shops")} active in the last ${T.shopSilentAmberDays} days`,
  };
}

/** Maps a probe's raw value to a colour and a plain reason (spec US3). */
export function gradeHealthCheck<K extends HealthCheckId>(
  id: K,
  value: HealthProbeValueMap[K],
): GradeResult {
  switch (id) {
    case "app":
      return gradeApp(value as AppProbeValue);
    case "fly_machine":
      return gradeFlyMachine(value as FlyMachineProbeValue);
    case "fly_volume":
      return gradeFlyVolume(value as FlyVolumeProbeValue);
    case "backups":
      return gradeBackups(value as BackupsProbeValue);
    case "shop_backups":
      return gradeShopBackups(value as ShopBackupsProbeValue);
    case "domain":
      return gradeDomain(value as DomainProbeValue);
    case "vercel":
      return gradeVercel(value as VercelProbeValue);
    case "github_ci":
      return gradeGithubCi(value as GithubCiProbeValue);
    case "google_signin":
      return gradeGoogleSignin(value as GoogleSigninProbeValue);
    case "shops":
      return gradeShops(value as ShopsProbeValue);
    default:
      return { status: "grey", value: null, summary: "Unknown check" };
  }
}

// =============================================================================
// Stale + overall (derived on read, never stored)
// =============================================================================

/** True when `now − checkedAt` is more than 2× the check's interval. */
export function isHealthResultStale(
  checkedAt: string,
  interval: HealthCheckInterval,
  now: string,
): boolean {
  const limitMs = HEALTH_STALE_INTERVALS * HEALTH_INTERVAL_MINUTES[interval] * 60_000;
  return Date.parse(now) - Date.parse(checkedAt) > limitMs;
}

/**
 * The overall line's colour: red > amber > grey > green. Green only when
 * every card is green, so an unknown card never reads "All systems healthy"
 * (SC-004). No cards at all is grey.
 */
export function overallHealthStatus(statuses: readonly HealthStatus[]): HealthStatus {
  if (statuses.length === 0) return "grey";
  for (const s of ["red", "amber", "grey"] as const) {
    if (statuses.includes(s)) return s;
  }
  return "green";
}

// =============================================================================
// Response shapes (contracts/admin-health.md) — shared with the frontend
// =============================================================================

export interface HealthCheckView {
  id: HealthCheckId;
  label: string;
  service: string;
  /** The latest stored status (grey when there is no result yet). */
  status: HealthStatus;
  /** What the card shows: `status`, or grey when stale. */
  shownStatus: HealthStatus;
  stale: boolean;
  value: number | null;
  summary: string;
  /** UTC ISO; null = never checked. */
  checkedAt: string | null;
  intervalMinutes: number;
  link: string;
}

export interface PlatformHealthSummary {
  overall: {
    status: HealthStatus;
    /** Cards shown red or amber. */
    attention: number;
  };
  checks: HealthCheckView[];
}

export interface HealthHistoryEntry {
  /** The (last) check's time. */
  checkedAt: string;
  status: HealthStatus;
  /** The figure; for a merged row, its highest. */
  value: number | null;
  summary: string;
  trigger: HealthCheckTrigger;
  /** How many checks the row stands for (1 = a single check). */
  sampleCount: number;
  /** When a merged run started; null for a single check. */
  firstCheckedAt: string | null;
  /** A merged row's lowest figure; null otherwise. */
  valueMin: number | null;
}

/** One line of the history dialog: consecutive results with the same status. */
export interface HealthHistoryGroup {
  status: HealthStatus;
  /** Newest result's text (a single check's own text). */
  summary: string;
  /** Oldest and newest check in the group. */
  from: string;
  to: string;
  /** Checks it stands for. */
  count: number;
  valueMin: number | null;
  valueMax: number | null;
  /** "manual" only for a single "Check now". */
  trigger: HealthCheckTrigger;
}

/**
 * Folds a newest-first history into groups of the same status (and the same
 * text for anything but green, so two different failures stay apart). A
 * manual "Check now" is always its own line. Pure; the dialog's only source.
 */
export function groupHealthHistory(entries: readonly HealthHistoryEntry[]): HealthHistoryGroup[] {
  const groups: HealthHistoryGroup[] = [];
  for (const e of entries) {
    const first = e.firstCheckedAt ?? e.checkedAt;
    const low = e.valueMin ?? e.value;
    const last = groups[groups.length - 1];
    const joins =
      last !== undefined &&
      e.trigger === "schedule" &&
      last.trigger === "schedule" &&
      last.status === e.status &&
      (e.status === "green" || last.summary === e.summary);
    if (joins) {
      last.from = first;
      last.count += e.sampleCount;
      if (low !== null) last.valueMin = last.valueMin === null ? low : Math.min(last.valueMin, low);
      if (e.value !== null) last.valueMax = last.valueMax === null ? e.value : Math.max(last.valueMax, e.value);
      continue;
    }
    groups.push({
      status: e.status,
      summary: e.summary,
      from: first,
      to: e.checkedAt,
      count: e.sampleCount,
      valueMin: low,
      valueMax: e.value,
      trigger: e.trigger,
    });
  }
  return groups;
}

// =============================================================================
// Trends for the Analytics charts (7-day status strip + 24-hour line)
// =============================================================================

/** Days the status strip covers (the same window as the history list). */
export const HEALTH_TREND_DAYS = HEALTH_HISTORY_MAX_DAYS;
/** Strip bucket size: fast checks get 4-hour buckets, slow (daily) ones a day. */
export const HEALTH_TREND_BUCKET_HOURS: Record<HealthCheckInterval, number> = {
  fast: 4,
  slow: 24,
};
/** The line covers the last 24 hours in 15-minute steps. */
export const HEALTH_TREND_SERIES_HOURS = 24;
export const HEALTH_TREND_STEP_MINUTES = 15;

/**
 * Storing results efficiently (owner decision 2026-12-06, option B): only
 * runs of the same status of the fast checks are merged, and the sizes are
 * the charts' own, so the charts read the same from merged rows.
 * Results newer than an hour stay one row per check (newest card, the app's
 * 3-timeouts rule); up to a day old, one row per 15 minutes (the line's
 * step); older, one row per 4 hours (the strip's block).
 */
export const HEALTH_COMPACT_AFTER_MINUTES = 60;
export const HEALTH_COMPACT_FINE_MINUTES = HEALTH_TREND_STEP_MINUTES;
export const HEALTH_COMPACT_COARSE_AFTER_HOURS = HEALTH_TREND_SERIES_HOURS;
export const HEALTH_COMPACT_COARSE_MINUTES = HEALTH_TREND_BUCKET_HOURS.fast * 60;

export interface HealthTrendChart {
  unit: "ms" | "%" | "min";
  /** Dashed lines on the chart; null = no such band for this check. */
  amber: number | null;
  red: number | null;
}

/**
 * Checks whose figure is worth a line chart, with their bands taken from
 * HEALTH_THRESHOLDS (rule 14). Higher is worse for every one of them. The
 * Fly machine line is memory % (read from the stored details), not the
 * machine count the card grades on.
 */
export const HEALTH_TREND_CHARTS: Partial<Record<HealthCheckId, HealthTrendChart>> = {
  app: { unit: "ms", amber: HEALTH_THRESHOLDS.appSlowMs, red: null },
  fly_machine: { unit: "%", amber: HEALTH_THRESHOLDS.memoryAmberPct, red: HEALTH_THRESHOLDS.memoryRedPct },
  fly_volume: { unit: "%", amber: HEALTH_THRESHOLDS.diskAmberPct, red: HEALTH_THRESHOLDS.diskRedPct },
  backups: { unit: "min", amber: HEALTH_THRESHOLDS.backupAmberMinutes, red: HEALTH_THRESHOLDS.backupRedMinutes },
};

/** One stored result, reduced to what the charts need. */
export interface HealthTrendRow {
  checkId: string;
  status: HealthStatus;
  /** The charted figure (see HEALTH_TREND_CHARTS); null = none. */
  metric: number | null;
  checkedAt: string;
  /** Checks a merged row stands for; default 1. */
  sampleCount?: number;
  /** When a merged row's run started; default = checkedAt. */
  firstCheckedAt?: string | null;
}

export interface HealthTrendBucket {
  /** UTC ISO start of the bucket. */
  start: string;
  /** Worst status seen in the bucket; null = no result in it. */
  status: HealthStatus | null;
}

export interface HealthTrendPoint {
  /** UTC ISO start of the 15-minute step. */
  t: string;
  /** Highest figure in the step. */
  v: number;
}

export interface HealthCheckTrend {
  id: HealthCheckId;
  /** Oldest first. */
  buckets: HealthTrendBucket[];
  /** Share of results over the strip's days that were green; null = none. */
  healthyPct: number | null;
  /** Oldest first; null = this check has no chart. */
  series: HealthTrendPoint[] | null;
}

const STATUS_RANK: Record<HealthStatus, number> = { green: 0, grey: 1, amber: 2, red: 3 };

/** Groups stored results into each card's strip, healthy share and line. */
export function buildHealthTrends(rows: readonly HealthTrendRow[], now: string): HealthCheckTrend[] {
  const nowMs = Date.parse(now);
  const fromMs = nowMs - HEALTH_TREND_DAYS * 86_400_000;
  const seriesFromMs = nowMs - HEALTH_TREND_SERIES_HOURS * 3_600_000;
  const stepMs = HEALTH_TREND_STEP_MINUTES * 60_000;

  return HEALTH_CHECKS.map((def) => {
    const bucketMs = HEALTH_TREND_BUCKET_HOURS[def.interval] * 3_600_000;
    const count = Math.round((nowMs - fromMs) / bucketMs);
    const buckets: HealthTrendBucket[] = Array.from({ length: count }, (_, i) => ({
      start: new Date(nowMs - (count - i) * bucketMs).toISOString(),
      status: null,
    }));
    const chart = HEALTH_TREND_CHARTS[def.id];
    const steps = new Map<number, number>();
    let total = 0;
    let green = 0;

    for (const r of rows) {
      if (r.checkId !== def.id) continue;
      const ms = Date.parse(r.checkedAt);
      if (!(ms > fromMs && ms <= nowMs)) continue;
      // A merged row (same status throughout) counts its checks, only the
      // share of them inside the window, and marks every block it spans.
      const n = r.sampleCount ?? 1;
      const firstMs = r.firstCheckedAt ? Date.parse(r.firstCheckedAt) : ms;
      const inWindow = firstMs > fromMs || ms === firstMs ? n : (n * (ms - fromMs)) / (ms - firstMs);
      total += inWindow;
      if (r.status === "green") green += inWindow;
      const lastI = Math.min(count - 1, Math.floor((ms - fromMs) / bucketMs));
      const firstI = Math.max(0, Math.min(lastI, Math.floor((Math.max(firstMs, fromMs + 1) - fromMs) / bucketMs)));
      for (let i = firstI; i <= lastI; i++) {
        const b = buckets[i]!;
        if (b.status === null || STATUS_RANK[r.status] > STATUS_RANK[b.status]) b.status = r.status;
      }
      if (chart && r.metric !== null && Number.isFinite(r.metric) && ms > seriesFromMs) {
        const step = Math.floor(ms / stepMs) * stepMs;
        const prev = steps.get(step);
        if (prev === undefined || r.metric > prev) steps.set(step, r.metric);
      }
    }

    return {
      id: def.id,
      buckets,
      healthyPct: total === 0 ? null : Math.round((green / total) * 1000) / 10,
      series: chart
        ? [...steps.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t: new Date(t).toISOString(), v }))
        : null,
    };
  });
}
