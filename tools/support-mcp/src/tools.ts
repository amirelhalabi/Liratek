import { describeKey, type ShopKey } from "./keyStore.js";
import {
  idSegment,
  SupportClient,
  type FetchLike,
  type JsonObject,
} from "./httpClient.js";

export interface ToolContext {
  shops: ShopKey[];
  fetchImpl?: FetchLike;
}

export interface ToolOutput {
  text: string;
  isError?: boolean;
}

/** OMT's account supplier id on the shops this was built for. Per-tenant row id: pass supplierId when it differs. */
export const DEFAULT_OMT_SUPPLIER_ID = 3;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LIMIT = 1000;
const SETTLEMENT_DETAIL_CAP = 25;

// ---------------------------------------------------------------- helpers

function isRecord(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function records(v: unknown): JsonObject[] {
  return Array.isArray(v) ? v.filter(isRecord) : [];
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Strips float noise from a sum (never rounds to display precision). */
function tidy(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function out(value: unknown): ToolOutput {
  return { text: JSON.stringify(value) };
}

function fail(text: string): ToolOutput {
  return { text, isError: true };
}

export function resolveShop(shops: ShopKey[], name?: string): ShopKey {
  const names = shops.map((s) => s.name).join(", ");
  if (name === undefined || name.trim() === "") {
    if (shops.length === 1 && shops[0]) return shops[0];
    throw new Error(`Say which shop: one of ${names}`);
  }
  const shop = shops.find((s) => s.name === name.trim());
  if (!shop) throw new Error(`Unknown shop "${name}". Known shops: ${names}`);
  return shop;
}

function clientFor(ctx: ToolContext, shopName?: string): SupportClient {
  return new SupportClient(resolveShop(ctx.shops, shopName), ctx.fetchImpl);
}

function checkDay(value: string | undefined, label: string): void {
  if (value !== undefined && !DAY_RE.test(value)) {
    throw new Error(`${label} must be a shop day YYYY-MM-DD`);
  }
}

function checkLimit(limit: number | undefined, fallback: number): number {
  const n = limit ?? fallback;
  if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_LIMIT) {
    throw new Error(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  }
  return n;
}

/** `metadata_json` is a string column; malformed or null never throws. */
export function parseMetadata(raw: unknown): {
  meta: JsonObject | null;
  raw?: string;
} {
  if (isRecord(raw)) return { meta: raw };
  if (typeof raw !== "string" || raw === "") return { meta: null };
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? { meta: parsed } : { meta: null, raw };
  } catch {
    return { meta: null, raw };
  }
}

const ROW_FIELDS = [
  "id",
  "created_at",
  "type",
  "status",
  "amount_usd",
  "amount_lbp",
  "profit_usd",
  "profit_lbp",
  "extra_usd",
  "extra_lbp",
  "exchange_rate",
  "client_id",
  "client_name",
  "summary",
  "reverses_id",
  "reversed_by_id",
  "source_table",
  "source_id",
  "username",
  "session_id",
] as const;

const ROW_META_FIELDS = ["provider", "service_type", "is_auto"] as const;

/** A compact transaction row for lists: money fields + identity, no noise. */
export function compactRow(row: JsonObject): JsonObject {
  const r: JsonObject = {};
  for (const f of ROW_FIELDS) {
    if (row[f] !== undefined && row[f] !== null) r[f] = row[f];
  }
  const { meta } = parseMetadata(row.metadata_json);
  if (meta) {
    for (const f of ROW_META_FIELDS) {
      if (meta[f] !== undefined && meta[f] !== null) r[f] = meta[f];
    }
  }
  return r;
}

function truncationNote(count: number, limit: number): string | undefined {
  return count >= limit
    ? `Result hit limit=${limit}: the list MAY BE TRUNCATED. Narrow the days or raise limit.`
    : undefined;
}

// ---------------------------------------------------------------- tools

export function listShops(ctx: ToolContext): ToolOutput {
  return out(
    ctx.shops.map((s) => {
      const k = describeKey(s.key);
      return {
        name: s.name,
        baseUrl: s.baseUrl,
        tenantId: k.tenantId,
        keyId: k.keyId,
        expiresAt: s.expiresAt ?? "unknown",
      };
    }),
  );
}

interface CurrencyBucket {
  gross: number;
  covered: number;
  remaining: number;
}

function bucket(): CurrencyBucket {
  return { gross: 0, covered: 0, remaining: 0 };
}

export async function omtOpenItems(
  ctx: ToolContext,
  args: { shop?: string; supplierId?: number },
): Promise<ToolOutput> {
  const client = clientFor(ctx, args.shop);
  const supplierId = idSegment(
    args.supplierId ?? DEFAULT_OMT_SUPPLIER_ID,
    "supplierId",
  );
  const res = await client.get(
    `/api/suppliers/${supplierId}/account-unsettled`,
  );
  if (!res.ok) return fail(res.message);
  const rows = records(res.body.transactions);

  const days = new Map<
    string,
    { count: number; USD: CurrencyBucket; LBP: CurrencyBucket }
  >();
  const total = { USD: bucket(), LBP: bucket() };
  const items: JsonObject[] = [];
  for (const row of rows) {
    // ACCOUNT rows (settlement remainders, manual pay/receive) sit on no day.
    const scope = row.row_scope === "ACCOUNT" ? "ACCOUNT" : null;
    const key =
      scope ?? (typeof row.shop_day === "string" ? row.shop_day : "unknown");
    const d = days.get(key) ?? { count: 0, USD: bucket(), LBP: bucket() };
    d.count += 1;
    for (const [cur, lower] of [
      ["USD", "usd"],
      ["LBP", "lbp"],
    ] as const) {
      const gross = num(row[`amount_${lower}`]);
      const covered = num(row[`covered_${lower}`]);
      const remaining = num(row[`remaining_${lower}`]);
      d[cur].gross += gross;
      d[cur].covered += covered;
      d[cur].remaining += remaining;
      total[cur].gross += gross;
      total[cur].covered += covered;
      total[cur].remaining += remaining;
    }
    days.set(key, d);
    items.push({
      kind: row.kind,
      id: row.id,
      transaction_id: row.transaction_id,
      shop_day: row.shop_day,
      row_scope: row.row_scope,
      source: row.source_name,
      service_type: row.service_type ?? row.entry_type,
      omt_service_type: row.omt_service_type,
      amount_usd: row.amount_usd,
      amount_lbp: row.amount_lbp,
      covered_usd: row.covered_usd,
      covered_lbp: row.covered_lbp,
      remaining_usd: row.remaining_usd,
      remaining_lbp: row.remaining_lbp,
      commission_usd: row.commission_usd,
      commission_lbp: row.commission_lbp,
      relief_origin: row.relief_origin ?? undefined,
    });
  }

  const tidyBucket = (b: CurrencyBucket): CurrencyBucket => ({
    gross: tidy(b.gross),
    covered: tidy(b.covered),
    remaining: tidy(b.remaining),
  });
  return out({
    shop: client.shopName,
    supplierId: Number(supplierId),
    note: "Signs as the server sends them: + = shop owes OMT, − = OMT owes shop. Sums are of the rows below.",
    open_rows: rows.length,
    total: { USD: tidyBucket(total.USD), LBP: tidyBucket(total.LBP) },
    by_day: [...days.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, d]) => ({
        day,
        rows: d.count,
        USD: tidyBucket(d.USD),
        LBP: tidyBucket(d.LBP),
      })),
    items,
  });
}

const PER_CURRENCY_FIELDS = [
  "direction",
  "paid",
  "commission",
  "waive",
  "extra",
  "account_credit_applied",
  "sms_amount",
  "expected_commission",
  "extra_commission",
  "difference",
  "omt_asks_more",
  "owed_shares_cleared",
  "owed_shares_created",
] as const;

function settlementView(row: JsonObject, meta: JsonObject | null): JsonObject {
  const base: JsonObject = {
    id: row.id,
    created_at: row.created_at,
    status: row.status,
    reverses_id: row.reverses_id ?? null,
    reversed_by_id: row.reversed_by_id ?? null,
    amount_usd: row.amount_usd,
    amount_lbp: row.amount_lbp,
    summary: row.summary,
    username: row.username,
  };
  if (!meta) {
    base.metadata = "missing or unreadable";
    return base;
  }
  base.mode = meta.mode ?? null;
  base.account_supplier_id = meta.account_supplier_id ?? null;
  if (meta.note !== undefined) base.note = meta.note;
  // expected_owed is top-level metadata keyed lowercase {usd, lbp}.
  if (meta.expected_owed !== undefined) base.expected_owed = meta.expected_owed;
  if (meta.credit_used !== undefined) base.credit_used = meta.credit_used;
  if (meta.cashout_commission_usd !== undefined)
    base.cashout_commission_usd = meta.cashout_commission_usd;
  if (meta.cashout_commission_lbp !== undefined)
    base.cashout_commission_lbp = meta.cashout_commission_lbp;
  if (meta.covered_omt_service_types !== undefined)
    base.covered_omt_service_types = meta.covered_omt_service_types;

  const pc = isRecord(meta.per_currency) ? meta.per_currency : null;
  if (!pc) {
    base.per_currency = null;
    base.legacy =
      "No per-currency breakdown (settled before amount-first mode): use amount_usd/amount_lbp.";
    return base;
  }
  const perCurrency: JsonObject = {};
  for (const cur of ["USD", "LBP"] as const) {
    const s = pc[cur];
    if (!isRecord(s)) continue;
    const v: JsonObject = {};
    for (const f of PER_CURRENCY_FIELDS) {
      if (s[f] !== undefined) v[f] = s[f];
    }
    perCurrency[cur] = v;
  }
  base.per_currency = perCurrency;
  return base;
}

export async function omtSettlements(
  ctx: ToolContext,
  args: {
    shop?: string;
    from?: string;
    to?: string;
    supplierId?: number;
    limit?: number;
  },
): Promise<ToolOutput> {
  checkDay(args.from, "from");
  checkDay(args.to, "to");
  const limit = checkLimit(args.limit, 200);
  const supplierId = Number(
    idSegment(args.supplierId ?? DEFAULT_OMT_SUPPLIER_ID, "supplierId"),
  );
  const client = clientFor(ctx, args.shop);
  const res = await client.get("/api/transactions/recent", {
    type: "SUPPLIER_SETTLEMENT",
    day_from: args.from,
    day_to: args.to,
    limit,
  });
  if (!res.ok) return fail(res.message);
  const rows = records(res.body.transactions);

  const settlements: JsonObject[] = [];
  const otherAccounts: unknown[] = [];
  const noAccount: unknown[] = [];
  let detailFetches = 0;
  for (const listRow of rows) {
    let row = listRow;
    let { meta } = parseMetadata(row.metadata_json);
    // /recent carries metadata_json; fall back to /:id only if it is absent.
    if (!meta && detailFetches < SETTLEMENT_DETAIL_CAP) {
      detailFetches += 1;
      const detail = await client.get(
        `/api/transactions/${idSegment(String(row.id), "id")}`,
      );
      if (!detail.ok) return fail(detail.message);
      if (isRecord(detail.body.transaction)) {
        row = { ...row, ...detail.body.transaction };
        meta = parseMetadata(row.metadata_json).meta;
      }
    }
    const account = meta?.account_supplier_id;
    if (typeof account !== "number") {
      noAccount.push(row.id);
      continue;
    }
    if (account !== supplierId) {
      otherAccounts.push(row.id);
      continue;
    }
    settlements.push(settlementView(row, meta));
  }

  return out({
    shop: client.shopName,
    supplierId,
    days: { from: args.from ?? null, to: args.to ?? null },
    warning: truncationNote(rows.length, limit),
    note: "Figures are the stored settlement metadata, unrounded. A REFUND/VOIDED status or reversed_by_id means the settlement was undone.",
    settlements,
    skipped: {
      other_account_settlement_ids: otherAccounts,
      without_account_settlement_ids: noAccount,
    },
  });
}

export async function transactionsByDay(
  ctx: ToolContext,
  args: {
    shop?: string;
    day_from: string;
    day_to?: string;
    provider?: string;
    type?: string;
    limit?: number;
  },
): Promise<ToolOutput> {
  checkDay(args.day_from, "day_from");
  checkDay(args.day_to, "day_to");
  const limit = checkLimit(args.limit, 200);
  const client = clientFor(ctx, args.shop);
  const res = await client.get("/api/transactions/recent", {
    day_from: args.day_from,
    day_to: args.day_to ?? args.day_from,
    provider: args.provider,
    type: args.type,
    limit,
  });
  if (!res.ok) return fail(res.message);
  const rows = records(res.body.transactions);
  return out({
    shop: client.shopName,
    days: { from: args.day_from, to: args.day_to ?? args.day_from },
    count: rows.length,
    warning: truncationNote(rows.length, limit),
    rows: rows.map(compactRow),
  });
}

export async function clientTransactions(
  ctx: ToolContext,
  args: { shop?: string; clientId?: number; name?: string; limit?: number },
): Promise<ToolOutput> {
  const limit = checkLimit(args.limit, 100);
  const client = clientFor(ctx, args.shop);
  let clientId: number;
  let matched: JsonObject | undefined;
  if (args.clientId !== undefined) {
    clientId = Number(idSegment(args.clientId, "clientId"));
  } else if (args.name !== undefined && args.name.trim() !== "") {
    // Only `search`: the route's schema types `limit` as a number, which a
    // query string cannot satisfy.
    const found = await client.get("/api/clients", {
      search: args.name.trim(),
    });
    if (!found.ok) return fail(found.message);
    const data = isRecord(found.body.data) ? found.body.data : {};
    const clients = records(data.clients);
    const brief = clients.map((c) => ({
      id: c.id,
      full_name: c.full_name ?? c.name,
      phone: c.phone_number ?? c.phone,
    }));
    if (clients.length === 0) {
      return fail(`No client in ${client.shopName} matches "${args.name}".`);
    }
    if (clients.length > 1) {
      return out({
        shop: client.shopName,
        message: `${clients.length} clients match "${args.name}". Call again with clientId.`,
        matches: brief,
      });
    }
    const only = clients[0];
    if (!only || typeof only.id !== "number") {
      return fail(`The client lookup in ${client.shopName} returned no id.`);
    }
    clientId = only.id;
    matched = brief[0];
  } else {
    return fail("Give clientId or name.");
  }

  const res = await client.get(
    `/api/transactions/client/${idSegment(clientId, "clientId")}`,
    { limit },
  );
  if (!res.ok) return fail(res.message);
  const rows = records(res.body.transactions);
  return out({
    shop: client.shopName,
    clientId,
    client: matched,
    count: rows.length,
    warning: truncationNote(rows.length, limit),
    rows: rows.map(compactRow),
  });
}

export async function transaction(
  ctx: ToolContext,
  args: { shop?: string; id: number },
): Promise<ToolOutput> {
  const client = clientFor(ctx, args.shop);
  const res = await client.get(`/api/transactions/${idSegment(args.id, "id")}`);
  if (!res.ok) return fail(res.message);
  if (!isRecord(res.body.transaction)) {
    return fail(`${client.shopName} returned no transaction ${args.id}.`);
  }
  const row = res.body.transaction;
  const { meta, raw } = parseMetadata(row.metadata_json);
  const { metadata_json: _omit, ...rest } = row;
  void _omit;
  return out({
    shop: client.shopName,
    transaction: rest,
    metadata: meta ?? (raw !== undefined ? { unparsed: raw } : null),
  });
}
