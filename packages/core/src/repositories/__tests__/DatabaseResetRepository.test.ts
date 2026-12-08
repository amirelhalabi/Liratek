/**
 * DatabaseResetRepository (LIRA-165 — Settings › Reset Data).
 *
 * The in-memory database is built by executing `electron-app/create_db.sql`
 * itself (not a hand-written partial schema) so the fixture cannot silently
 * drift from the real schema — a missing table/column here would otherwise
 * make every test die in SETUP looking like a broken assertion (see
 * reference_test_schema_completeness lesson). `PRAGMA foreign_keys = ON` is
 * turned on after the schema+seed exec to mirror `electron-app/main.ts`'s
 * runtime enforcement, so the tests genuinely exercise
 * `defer_foreign_keys` rather than assuming it works.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import Database from "better-sqlite3";
import {
  DatabaseResetRepository,
  resetDatabaseResetRepository,
} from "../DatabaseResetRepository.js";
import { runWithTenant, resetTenantContext } from "../../db/tenantContext.js";
import {
  RESET_WIPE_TABLES,
  RESET_KEEP_TABLES,
  RESET_ZERO_TABLES,
  RESET_EXCLUDED_TABLES,
} from "../../constants/resetTables.js";

type TestGlobal = typeof globalThis & {
  __LIRATEK_TEST_DB__?: Database.Database;
};

const CREATE_DB_SQL_PATH = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "electron-app",
  "create_db.sql",
);

function createTestDb(): Database.Database {
  const db = new Database(":memory:");
  const sql = fs.readFileSync(CREATE_DB_SQL_PATH, "utf8");
  db.exec(sql);
  // Mirrors electron-app/main.ts's runtime PRAGMA — turned on AFTER the
  // schema+seed exec (which relies on FK checks being off while it runs in
  // whatever order create_db.sql happens to declare things).
  db.pragma("foreign_keys = ON");
  return db;
}

function countRows(
  db: Database.Database,
  table: string,
  tenantId: number,
): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE tenant_id = ?`)
    .get(tenantId) as { n: number };
  return row.n;
}

/**
 * Inserts at least ONE row into every `RESET_WIPE_TABLES` table for the given
 * tenant, satisfying every NOT-NULL foreign key in `create_db.sql` (nullable
 * FKs are left NULL — they need no parent row). Several rows are "parents"
 * another row's mandatory FK needs; since 2026-10-07 some of those parents
 * (`suppliers`, `partners`, `products`, `carrier_lines`) are KEPT setup
 * (KEEP / ZERO), and the fixture also writes rows into kept setup tables
 * (`item_costs`, `mobile_service_items`, `product_suppliers`,
 * `voucher_images`, login `sessions`) — they simply don't count toward the
 * WIPE set. The "fixture sanity" step in each test asserts every WIPE table
 * holds exactly 1 row, so a silently-skipped table cannot pass vacuously.
 * `defer_foreign_keys` removes any insertion-order requirement.
 */
function insertTenantFixture(db: Database.Database, tenantId: number): void {
  const run = db.transaction(() => {
    db.pragma("defer_foreign_keys = ON");

    if (tenantId !== 1) {
      db.prepare(
        `INSERT OR IGNORE INTO tenants (id, name, slug, status) VALUES (?, ?, ?, 'active')`,
      ).run(tenantId, `Tenant ${tenantId}`, `tenant-${tenantId}`);
    }

    const userId = db
      .prepare(
        `INSERT INTO users (tenant_id, username, password_hash, role, is_active)
         VALUES (?, ?, '', 'staff', 1)`,
      )
      .run(tenantId, `user${tenantId}`).lastInsertRowid as number;

    // Non-WIPE parents these fixture rows' mandatory FKs need.
    db.prepare(
      `INSERT OR IGNORE INTO currencies (tenant_id, code, name, symbol, decimal_places)
       VALUES (?, 'USD', 'US Dollar', '$', 2)`,
    ).run(tenantId);
    db.prepare(
      `INSERT OR IGNORE INTO service_providers
         (tenant_id, code, label, drawer_name, is_system_provider, is_active, is_system, sort_order)
       VALUES (?, 'OMT', 'OMT', 'OMT_System', 1, 1, 1, 0)`,
    ).run(tenantId);
    // carrier_lines moved to RESET_ZERO_TABLES (LIRA-254) — it is now a
    // non-WIPE parent too, same bucket reasoning as currencies above (kept
    // row, zeroed balance columns, not a delete target).
    const carrierLineId = db
      .prepare(
        `INSERT INTO carrier_lines (tenant_id, carrier, phone_number) VALUES (?, 'alfa', ?)`,
      )
      .run(tenantId, `03-${tenantId}`).lastInsertRowid as number;

    // Mandatory-FK parents for WIPE rows (some WIPE, some kept setup).
    const supplierId = db
      .prepare(`INSERT INTO suppliers (tenant_id, name) VALUES (?, ?)`)
      .run(tenantId, `Fixture Supplier ${tenantId}`).lastInsertRowid as number;
    const clientId = db
      .prepare(
        `INSERT INTO clients (tenant_id, full_name, phone_number) VALUES (?, 'Fixture Client', ?)`,
      )
      .run(tenantId, `phone-${tenantId}`).lastInsertRowid as number;
    const productId = db
      .prepare(
        `INSERT INTO products (tenant_id, name, item_type) VALUES (?, 'Fixture Product', 'Product')`,
      )
      .run(tenantId).lastInsertRowid as number;
    const sessionId = db
      .prepare(
        `INSERT INTO customer_sessions (tenant_id, user_id, started_by) VALUES (?, ?, 'tester')`,
      )
      .run(tenantId, userId).lastInsertRowid as number;
    const closingId = db
      .prepare(`INSERT INTO daily_closings (tenant_id) VALUES (?)`)
      .run(tenantId).lastInsertRowid as number;
    const maintenanceId = db
      .prepare(
        `INSERT INTO maintenance (tenant_id, device_name) VALUES (?, 'Fixture Device')`,
      )
      .run(tenantId).lastInsertRowid as number;
    const partnerId = db
      .prepare(`INSERT INTO partners (tenant_id, name) VALUES (?, ?)`)
      .run(tenantId, `Fixture Partner ${tenantId}`).lastInsertRowid as number;
    const saleId = db
      .prepare(`INSERT INTO sales (tenant_id, client_id) VALUES (?, ?)`)
      .run(tenantId, clientId).lastInsertRowid as number;
    db.prepare(
      `INSERT INTO sale_items (tenant_id, sale_id, product_id) VALUES (?, ?, ?)`,
    ).run(tenantId, saleId, productId);
    const supplierLedgerId = db
      .prepare(
        `INSERT INTO supplier_ledger (tenant_id, supplier_id, entry_type) VALUES (?, ?, 'ADJUSTMENT')`,
      )
      .run(tenantId, supplierId).lastInsertRowid as number;
    const stockBatchId = db
      .prepare(
        `INSERT INTO product_stock_batches (tenant_id, product_id, supplier_id, quantity, quantity_remaining)
         VALUES (?, ?, ?, 1, 1)`,
      )
      .run(tenantId, productId, supplierId).lastInsertRowid as number;
    const fsId = db
      .prepare(
        `INSERT INTO financial_services (tenant_id, provider, service_type, amount, currency)
         VALUES (?, 'OMT', 'BILL', 10, 'USD')`,
      )
      .run(tenantId).lastInsertRowid as number;
    const txnId = db
      .prepare(
        `INSERT INTO transactions (tenant_id, type, source_table, source_id, user_id)
         VALUES (?, 'SALE', 'sales', ?, ?)`,
      )
      .run(tenantId, saleId, userId).lastInsertRowid as number;
    // LIRA-309 v211 — a for-sale line's details and one internal recharge.
    const resaleLineId = db
      .prepare(
        `INSERT INTO resale_lines (tenant_id, product_id, carrier) VALUES (?, ?, 'mtc')`,
      )
      .run(tenantId, productId).lastInsertRowid as number;
    db.prepare(
      `INSERT INTO resale_line_recharges
         (tenant_id, transaction_id, resale_line_id, product_id, source, days_added,
          cost_usd, prev_cost_usd, prev_price_usd, prev_credits)
       VALUES (?, ?, ?, ?, 'DAYS', 30, 3, 15, 25, 0)`,
    ).run(tenantId, txnId, resaleLineId, productId);
    // LIRA-337 v223 — one give-back of the same line (same fixture
    // transaction: one row per table).
    db.prepare(
      `INSERT INTO resale_line_give_backs
         (tenant_id, transaction_id, resale_line_id, product_id, carrier_line_id,
          credits_sent, sms_fee_usd, credit_sell_price_lbp, credit_cost_rate_lbp,
          exchange_rate, price_drop_usd, cost_drop_usd, prev_credits)
       VALUES (?, ?, ?, ?, ?, 5.68, 0.32, 100000, 89500, 89500, 6.7, 5.68, 15)`,
    ).run(tenantId, txnId, resaleLineId, productId, carrierLineId);

    // The remaining tables — one plain row each.
    db.prepare(
      `INSERT INTO audit_log (tenant_id, user_id, username, role, action, entity_type, summary)
       VALUES (?, ?, 'tester', 'staff', 'TEST', 'test', 'fixture')`,
    ).run(tenantId, userId);
    db.prepare(
      `INSERT INTO carrier_line_movements (tenant_id, carrier_line_id, reason) VALUES (?, ?, 'TEST')`,
    ).run(tenantId, carrierLineId);
    db.prepare(
      `INSERT INTO carrier_line_owed_deliveries (tenant_id, carrier_line_id, days_owed) VALUES (?, ?, 30)`,
    ).run(tenantId, carrierLineId);
    db.prepare(
      `INSERT INTO custom_services (tenant_id, description) VALUES (?, 'Fixture service')`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO customer_session_transactions (tenant_id, session_id, transaction_type, transaction_id)
       VALUES (?, ?, 'sale', ?)`,
    ).run(tenantId, sessionId, saleId);
    db.prepare(
      `INSERT INTO daily_closing_amounts (tenant_id, closing_id, drawer_name, currency_code)
       VALUES (?, ?, 'General', 'USD')`,
    ).run(tenantId, closingId);
    db.prepare(
      `INSERT INTO daily_closing_carrier_lines (tenant_id, closing_id, carrier_line_id) VALUES (?, ?, ?)`,
    ).run(tenantId, closingId, carrierLineId);
    // LIRA-335 v222 — one open difference of the fixture checkpoint and one
    // resolution of it by the fixture transaction.
    const differenceId = db
      .prepare(
        `INSERT INTO checkpoint_differences (tenant_id, closing_id, drawer_name, currency_code, amount)
         VALUES (?, ?, 'General', 'USD', -5)`,
      )
      .run(tenantId, closingId).lastInsertRowid as number;
    db.prepare(
      `INSERT INTO checkpoint_difference_resolutions (tenant_id, difference_id, transaction_id, amount)
       VALUES (?, ?, ?, -5)`,
    ).run(tenantId, differenceId, txnId);
    db.prepare(
      `INSERT INTO debt_ledger (tenant_id, client_id, transaction_type) VALUES (?, ?, 'Test Debt')`,
    ).run(tenantId, clientId);
    db.prepare(
      `INSERT INTO drawer_cashouts (tenant_id, notes) VALUES (?, 'Fixture cashout')`,
    ).run(tenantId);
    db.prepare(`INSERT INTO drawer_topups (tenant_id) VALUES (?)`).run(
      tenantId,
    );
    db.prepare(
      `INSERT INTO drawer_transfers (tenant_id, from_drawer, to_drawer, amount_usd, amount_lbp)
       VALUES (?, 'General', 'OMT_System', 1, 0)`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO exchange_lot_settlements
         (tenant_id, basis_source, settled_by_table, settled_by_id, qty, unit_cost_usd, unit_proceeds_usd, profit_usd)
       VALUES (?, 'MARKET', 'exchange_transactions', 1, 1, 1, 1, 0)`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO exchange_lots
         (tenant_id, currency_code, source_type, original_qty, remaining_qty, unit_cost_usd, acquired_at)
       VALUES (?, 'USD', 'ADJUSTMENT', 1, 1, 1, CURRENT_TIMESTAMP)`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO exchange_position_adjustments (tenant_id, currency_code, qty) VALUES (?, 'USD', 1)`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO exchange_transactions
         (tenant_id, type, from_currency, to_currency, amount_in, amount_out, rate)
       VALUES (?, 'BUY', 'USD', 'LBP', 1, 1, 1)`,
    ).run(tenantId);
    const expenseId = db
      .prepare(`INSERT INTO expenses (tenant_id) VALUES (?)`)
      .run(tenantId).lastInsertRowid as number;
    const holdMoneyId = db
      .prepare(
        `INSERT INTO hold_money (tenant_id, client_name) VALUES (?, 'Fixture')`,
      )
      .run(tenantId).lastInsertRowid as number;
    db.prepare(
      `INSERT INTO hold_money_pickups (tenant_id, hold_money_id, usd_amount)
       VALUES (?, ?, 1)`,
    ).run(tenantId, holdMoneyId);
    db.prepare(
      `INSERT INTO item_costs (tenant_id, provider, category, item_key, cost)
       VALUES (?, 'test', 'test', 'test-key', 1)`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO loto_cash_prizes (tenant_id, prize_amount, prize_date) VALUES (?, 10, '2026-01-01')`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO loto_checkpoints (tenant_id, checkpoint_date, period_start, period_end)
       VALUES (?, '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO loto_monthly_fees (tenant_id, fee_amount, fee_month, fee_year, recorded_date)
       VALUES (?, 10, 'January', 2026, '2026-01-01')`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO loto_settlements (tenant_id, settlement_date, checkpoint_ids, net_settlement)
       VALUES (?, '2026-01-01', '[]', 0)`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO loto_tickets (tenant_id, sale_amount, commission_amount, sale_date)
       VALUES (?, 10, 1, '2026-01-01')`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO maintenance_parts (tenant_id, maintenance_id, product_id, product_name, quantity)
       VALUES (?, ?, ?, 'Part', 1)`,
    ).run(tenantId, maintenanceId, productId);
    db.prepare(
      `INSERT INTO maintenance_status_history (tenant_id, maintenance_id, to_status)
       VALUES (?, ?, 'Received')`,
    ).run(tenantId, maintenanceId);
    const mobileItemId = db
      .prepare(
        `INSERT INTO mobile_service_items (tenant_id, provider, category, subcategory, label)
         VALUES (?, 'mtc', 'recharge', 'credit', 'Fixture')`,
      )
      .run(tenantId).lastInsertRowid as number;
    // LIRA-312 v214 — a wrong-number card record on the fixture expense.
    db.prepare(
      `INSERT INTO wrong_number_cards
         (tenant_id, expense_id, expense_transaction_id, provider, carrier,
          mobile_service_item_id, card_label, card_cost_lbp, card_credit_usd, wrong_number)
       VALUES (?, ?, ?, 'iPick', 'alfa', ?, 'Alfa 7.58', 770000, 7.58, '03111111')`,
    ).run(tenantId, expenseId, txnId, mobileItemId);
    const partnerLedgerId = Number(
      db
        .prepare(
          `INSERT INTO partner_ledger (tenant_id, partner_id, transaction_type, amount, direction)
           VALUES (?, ?, 'TEST', 1, 'DEBIT')`,
        )
        .run(tenantId, partnerId).lastInsertRowid,
    );
    // LIRA-346 v225 — what a partner settlement paid on one partner row.
    db.prepare(
      `INSERT INTO partner_settlement_coverage
         (tenant_id, settlement_ledger_id, partner_ledger_id, partner_id, currency, side, amount, source)
       VALUES (?, ?, ?, ?, 'USD', 'DEBIT', 1, 'PAYMENT')`,
    ).run(tenantId, partnerLedgerId, partnerLedgerId, partnerId);
    db.prepare(
      `INSERT INTO payments (tenant_id, method, drawer_name, currency_code, amount)
       VALUES (?, 'CASH', 'General', 'USD', 1)`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO product_suppliers (tenant_id, name) VALUES (?, ?)`,
    ).run(tenantId, `Fixture Product Supplier ${tenantId}`);
    db.prepare(
      `INSERT INTO product_units (tenant_id, product_id, imei) VALUES (?, ?, ?)`,
    ).run(tenantId, productId, `IMEI-${tenantId}`);
    db.prepare(
      `INSERT INTO recharges (tenant_id, carrier, amount, created_by) VALUES (?, 'mtc', 1, ?)`,
    ).run(tenantId, userId);
    db.prepare(
      `INSERT INTO session_cart_items
         (tenant_id, session_id, item_id, module, label, amount, ipc_channel)
       VALUES (?, ?, 'item1', 'pos', 'Fixture', 1, 'channel')`,
    ).run(tenantId, sessionId);
    db.prepare(
      `INSERT INTO sessions (tenant_id, user_id, token, expires_at) VALUES (?, ?, ?, '2030-01-01')`,
    ).run(tenantId, userId, `token-${tenantId}`);
    db.prepare(
      `INSERT INTO settlement_commission_allocations
         (tenant_id, settlement_ledger_id, financial_service_id, service_type, provider)
       VALUES (?, ?, ?, 'BILL', 'OMT')`,
    ).run(tenantId, supplierLedgerId, fsId);
    db.prepare(
      `INSERT INTO stock_adjustments
         (tenant_id, product_id, delta, old_quantity, new_quantity, reason)
       VALUES (?, ?, 1, 0, 1, 'test')`,
    ).run(tenantId, productId);
    db.prepare(
      `INSERT INTO stock_batch_consumptions (tenant_id, batch_id, product_id, quantity, unit_cost_usd)
       VALUES (?, ?, ?, 1, 1)`,
    ).run(tenantId, stockBatchId, productId);
    db.prepare(
      `INSERT INTO supplier_purchases (tenant_id, supplier_id, total_usd) VALUES (?, ?, 10)`,
    ).run(tenantId, supplierId);
    db.prepare(
      `INSERT INTO supplier_settlements (tenant_id, supplier_id, ledger_entry_id, model)
       VALUES (?, ?, ?, 0)`,
    ).run(tenantId, supplierId, supplierLedgerId);
    // LIRA-322 v217 — what a settlement applied to one account queue row.
    db.prepare(
      `INSERT INTO supplier_settlement_coverage
         (tenant_id, transaction_id, anchor_ledger_id, row_kind, row_id,
          member_supplier_id, currency, amount, source)
       VALUES (?, ?, ?, 'FINANCIAL_SERVICE', ?, ?, 'USD', 1, 'PAYMENT')`,
    ).run(tenantId, txnId, supplierLedgerId, fsId, supplierId);
    // LIRA-370 v229 — commission OMT still owes after a settlement.
    db.prepare(
      `INSERT INTO omt_owed_shares
         (tenant_id, financial_service_id, omt_service_type, currency, amount,
          created_settlement_txn_id, created_anchor_ledger_id)
       VALUES (?, ?, 'INTRA', 'USD', 0.1, ?, ?)`,
    ).run(tenantId, fsId, txnId, supplierLedgerId);
    db.prepare(
      `INSERT INTO voucher_images (tenant_id, provider, category, item_key, image_path)
       VALUES (?, 'test', 'test', 'key', 'path.png')`,
    ).run(tenantId);
    db.prepare(
      `INSERT INTO vouchers (tenant_id, code, client_id, client_name, amount, created_by)
       VALUES (?, ?, ?, 'Fixture', 10, ?)`,
    ).run(tenantId, `CODE-${tenantId}`, clientId, userId);
    db.prepare(
      `INSERT INTO wallet_exchanges
         (tenant_id, drawer_name, from_currency, to_currency, amount_in, amount_out, rate)
       VALUES (?, 'OMT_App', 'USD', 'LBP', 1, 1, 1)`,
    ).run(tenantId);
    // LIRA-296 v206 — a warranty claim and its defective item.
    const saleItemId = Number(
      (
        db
          .prepare(`SELECT id FROM sale_items WHERE tenant_id = ? LIMIT 1`)
          .get(tenantId) as { id: number }
      ).id,
    );
    const claimId = Number(
      db
        .prepare(
          `INSERT INTO warranty_claims (tenant_id, sale_item_id, action, status, user_id)
           VALUES (?, ?, 'REFUND', 'DONE', ?)`,
        )
        .run(tenantId, saleItemId, userId).lastInsertRowid,
    );
    const defectiveId = Number(
      db
        .prepare(
          `INSERT INTO defective_items (tenant_id, product_id, quantity, unit_cost_usd, warranty_claim_id)
           VALUES (?, ?, 1, 1, ?)`,
        )
        .run(tenantId, productId, claimId).lastInsertRowid,
    );
    // LIRA-296 v207 — that item sent back to its supplier.
    db.prepare(
      `INSERT INTO supplier_returns (tenant_id, defective_item_id, warranty_claim_id, supplier_id, user_id)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(tenantId, defectiveId, claimId, supplierId, userId);
    // LIRA-289 v208 — a stored reply to a phone submission.
    db.prepare(
      `INSERT INTO idempotency_keys (tenant_id, user_id, route, idem_key, response_json, created_at, updated_at)
       VALUES (?, ?, 'POST /api/services/transactions', 'fixture-key-0001', '{}', '2026-01-01', '2026-01-01')`,
    ).run(tenantId, userId);
    // LIRA-364 v228 — one saved month with one KPI value.
    const kpiSnapshotId = db
      .prepare(
        `INSERT INTO kpi_snapshots (tenant_id, month, taken_at) VALUES (?, '2026-01', '2026-01-31 22:00:00')`,
      )
      .run(tenantId).lastInsertRowid;
    db.prepare(
      `INSERT INTO kpi_snapshot_values (tenant_id, snapshot_id, kpi_key) VALUES (?, ?, 'stock_value')`,
    ).run(tenantId, kpiSnapshotId);
    // LIRA-306 v210 — offline rows: devices/events (KEEP) and the five
    // tables a reset wipes (id map, review items, PC outbox tables).
    const T = "2026-01-01";
    const deviceId = Number(
      db
        .prepare(
          `INSERT INTO offline_devices (tenant_id, device_no, name, key_id, key_hash, paired_by, paired_at, created_at, updated_at)
           VALUES (?, 1, 'PC', ?, 'h', ?, ?, ?, ?)`,
        )
        .run(tenantId, `k${tenantId}aaaaaaaaaaa`.slice(0, 12), userId, T, T, T).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO offline_id_map (tenant_id, offline_id, device_id, table_name, server_id, event_id, link_kind, created_at, updated_at)
       VALUES (?, ?, ?, 'clients', ?, 'e', 'created', ?, ?)`,
    ).run(tenantId, 1_004_000_000_000 + tenantId, deviceId, clientId, T, T);
    db.prepare(
      `INSERT INTO offline_review_items (tenant_id, event_row_id, device_id, kind, details_json, created_at, updated_at)
       VALUES (?, NULL, ?, 'pc_data_mismatch', '{}', ?, ?)`,
    ).run(tenantId, deviceId, T, T);
    db.prepare(
      `INSERT INTO offline_outbox (tenant_id, event_id, device_seq, channel, payload_json, payload_hash, actor_user_id,
         occurred_at, client_day, client_tz_offset_minutes, copy_id, app_version, schema_version, schema_shape_json,
         rates_json, created_json, depends_on_json, created_at, updated_at)
       VALUES (?, ?, 1, 'sales:process', '{}', 'h', ?, ?, '2026-01-01', 180, 'c', '1', 210, '{}', '{}', '{}', '[]', ?, ?)`,
    ).run(tenantId, `ev-${tenantId}`, userId, T, T, T);
    db.prepare(
      `INSERT INTO offline_outbox_created (tenant_id, offline_id, table_name, event_id, created_at, updated_at)
       VALUES (?, ?, 'clients', 'e', ?, ?)`,
    ).run(tenantId, 1_004_000_000_000 + tenantId, T, T);
    db.prepare(
      `INSERT INTO offline_copy_meta (tenant_id, copy_id, built_at, schema_version, high_water_json, created_at, updated_at)
       VALUES (?, 'c', ?, 210, '{}', ?, ?)`,
    ).run(tenantId, T, T, T);
  });
  run();
}

describe("DatabaseResetRepository", () => {
  let db: Database.Database;
  let repo: DatabaseResetRepository;

  beforeEach(() => {
    db = createTestDb();
    (globalThis as TestGlobal).__LIRATEK_TEST_DB__ = db;
    repo = new DatabaseResetRepository();
  });

  afterEach(() => {
    delete (globalThis as TestGlobal).__LIRATEK_TEST_DB__;
    resetTenantContext();
    resetDatabaseResetRepository();
    db.close();
  });

  it("wipes every RESET_WIPE_TABLES row for the tenant", () => {
    insertTenantFixture(db, 1);

    // Fixture sanity — every WIPE table starts with exactly 1 row, and the
    // fixture wrote a row into every one of them, not fewer
    // (a silently-skipped table would otherwise make this test pass
    // vacuously on that table).
    for (const table of RESET_WIPE_TABLES) {
      expect(countRows(db, table, 1)).toBe(1);
    }

    runWithTenant(1, () => repo.resetTenantData());

    for (const table of RESET_WIPE_TABLES) {
      expect(countRows(db, table, 1)).toBe(0);
    }
  });

  it("never touches another tenant's rows (tenant isolation)", () => {
    insertTenantFixture(db, 1);
    insertTenantFixture(db, 2);

    runWithTenant(1, () => repo.resetTenantData());

    for (const table of RESET_WIPE_TABLES) {
      expect(countRows(db, table, 1)).toBe(0);
      expect(countRows(db, table, 2)).toBe(1);
    }
  });

  it("leaves every RESET_KEEP_TABLES row exactly as it was", () => {
    // create_db.sql's own fresh-install seed already populates every KEEP
    // table for tenant 1 (currencies, modules, payment_methods, ...) — no
    // extra fixture needed.
    const before: Record<string, string> = {};
    for (const table of RESET_KEEP_TABLES) {
      before[table] = JSON.stringify(
        db.prepare(`SELECT * FROM "${table}"`).all(),
      );
    }

    runWithTenant(1, () => repo.resetTenantData());

    for (const table of RESET_KEEP_TABLES) {
      const after = JSON.stringify(
        db.prepare(`SELECT * FROM "${table}"`).all(),
      );
      expect(after).toBe(before[table]);
    }
  });

  // The old "deletes only ad-hoc suppliers" and "wipes and reseeds
  // product_categories / service_presets" cases asserted the behaviour the
  // owner reversed on 2026-10-07 (a reset now KEEPS every supplier, partner,
  // category, preset, Mobile Services item and product). Their guards live in
  // DatabaseResetRepository.keepsSetup.test.ts.

  it("zeroes drawer_balances without deleting rows", () => {
    expect(RESET_ZERO_TABLES.map((z) => z.table)).toEqual([
      "drawer_balances",
      "carrier_lines",
      "products",
    ]);
    expect(
      RESET_ZERO_TABLES.find((z) => z.table === "drawer_balances")?.columns,
    ).toEqual(["balance"]);

    const before = db
      .prepare(`SELECT COUNT(*) AS n FROM drawer_balances WHERE tenant_id = 1`)
      .get() as { n: number };
    expect(before.n).toBeGreaterThan(0);

    db.prepare(
      `UPDATE drawer_balances SET balance = 500 WHERE tenant_id = 1 AND drawer_name = 'General' AND currency_code = 'USD'`,
    ).run();

    runWithTenant(1, () => repo.resetTenantData());

    const after = db
      .prepare(`SELECT COUNT(*) AS n FROM drawer_balances WHERE tenant_id = 1`)
      .get() as { n: number };
    expect(after.n).toBe(before.n);

    // The exact predicate ClosingRepository.hasInitialBalancesSet() uses.
    const nonZero = db
      .prepare(
        `SELECT COUNT(*) AS n FROM drawer_balances WHERE tenant_id = 1 AND balance != 0`,
      )
      .get() as { n: number };
    expect(nonZero.n).toBe(0);
  });

  it("never touches sync_queue / sync_errors / email_outbox / signup_invitations / sso_handoff_tokens (EXCLUDED — no tenant_id column)", () => {
    for (const table of RESET_EXCLUDED_TABLES) {
      expect([
        "email_outbox",
        "signup_invitations",
        "signin_codes",
        // LIRA-288: the www sign-in directory (platform level).
        "signin_directory",
        // LIRA-377: the platform's record of shop restores.
        "shop_restores",
        "sso_handoff_tokens",
        // LIRA-411: platform support keys + their call records.
        "support_key_calls",
        "support_keys",
        // LIRA-412: superadmin platform health results.
        "health_check_results",
        // LIRA-415: ChatGPT OAuth clients, codes, connections, tokens, calls.
        "oauth_clients",
        "oauth_auth_codes",
        "chatgpt_connections",
        "chatgpt_access_tokens",
        "chatgpt_calls",
        "sync_errors",
        "sync_queue",
      ]).toContain(table);
    }

    db.prepare(`INSERT INTO sync_queue (table_name) VALUES ('test')`).run();
    db.prepare(`INSERT INTO sync_errors (endpoint) VALUES ('test')`).run();
    // LIRA-267: platform-level invite + its email — one shop's reset must
    // never delete another shop's (or a prospective shop's) invitation.
    db.prepare(
      `INSERT INTO email_outbox (idempotency_key, template, to_email, data_json, next_attempt_at, give_up_at)
       VALUES ('k', 'signup-invite', 'x@example.com', '{}', '2026-10-07T00:00:00.000Z', '2026-10-10T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO signup_invitations (email, token_hash, source, expires_at)
       VALUES ('x@example.com', 'h', 'self', '2026-10-10T00:00:00.000Z')`,
    ).run();
    // v196: platform-level sign-in hand-off.
    db.prepare(
      `INSERT INTO sso_handoff_tokens (token_hash, user_id, target_tenant_id, expires_at)
       VALUES ('h', 1, 1, '2026-10-10T00:00:00.000Z')`,
    ).run();
    // v199 (LIRA-287): platform-level www sign-in code.
    db.prepare(
      `INSERT INTO signin_codes (email, code_hash, expires_at)
       VALUES ('x@example.com', 'h', '2026-10-10T00:00:00.000Z')`,
    ).run();

    runWithTenant(1, () => repo.resetTenantData());

    for (const table of [
      "email_outbox",
      "signup_invitations",
      "signin_codes",
      "sso_handoff_tokens",
    ]) {
      const n = (
        db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }
      ).n;
      expect(n).toBe(1);
    }

    const queueCount = (
      db.prepare(`SELECT COUNT(*) AS n FROM sync_queue`).get() as {
        n: number;
      }
    ).n;
    const errorsCount = (
      db.prepare(`SELECT COUNT(*) AS n FROM sync_errors`).get() as {
        n: number;
      }
    ).n;
    expect(queueCount).toBe(1);
    expect(errorsCount).toBe(1);
  });

  it("LIRA-254: keeps carrier_lines rows, zeroing credits/days_owed, wipes their movement history, posts no CARRIER_LINE_ADJUSTMENT transaction, and the MTC/Alfa drawer nets to 0", () => {
    const lineId = db
      .prepare(
        `INSERT INTO carrier_lines
           (tenant_id, carrier, phone_number, label, credits, days_owed, validity_expires_at, is_active, is_primary)
         VALUES (1, 'mtc', '71-123456', 'Shop Line', 500, 12, '2027-06-01', 1, 1)`,
      )
      .run().lastInsertRowid as number;

    db.prepare(
      `INSERT INTO carrier_line_movements (tenant_id, carrier_line_id, reason, credits_delta)
       VALUES (1, ?, 'TEST', 500)`,
    ).run(lineId);
    db.prepare(
      `INSERT INTO carrier_line_owed_deliveries (tenant_id, carrier_line_id, days_owed) VALUES (1, ?, 5)`,
    ).run(lineId);
    // Mirrors LIRA-252's drawer = Σ active line credits invariant — a
    // nonzero MTC drawer balance that the reset's zeroing must also catch.
    db.prepare(
      `INSERT INTO drawer_balances (tenant_id, drawer_name, currency_code, balance)
       VALUES (1, 'MTC_System', 'USD', 500)`,
    ).run();

    runWithTenant(1, () => repo.resetTenantData());

    const line = db
      .prepare(`SELECT * FROM carrier_lines WHERE id = ?`)
      .get(lineId) as Record<string, unknown>;
    expect(line).toBeTruthy();
    expect(line.credits).toBe(0);
    expect(line.days_owed).toBe(0);
    // Shop-setup identity columns survive untouched, same as currencies.
    expect(line.carrier).toBe("mtc");
    expect(line.phone_number).toBe("71-123456");
    expect(line.label).toBe("Shop Line");
    expect(line.is_primary).toBe(1);
    expect(line.is_active).toBe(1);
    // The SIM's real-world expiry is not a balance — kept as-is.
    expect(line.validity_expires_at).toBe("2027-06-01");

    const movementCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM carrier_line_movements WHERE tenant_id = 1`,
        )
        .get() as { n: number }
    ).n;
    expect(movementCount).toBe(0);

    const owedCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM carrier_line_owed_deliveries WHERE tenant_id = 1`,
        )
        .get() as { n: number }
    ).n;
    expect(owedCount).toBe(0);

    const adjustmentCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM transactions
           WHERE tenant_id = 1 AND type = 'CARRIER_LINE_ADJUSTMENT'`,
        )
        .get() as { n: number }
    ).n;
    expect(adjustmentCount).toBe(0);

    const drawer = db
      .prepare(
        `SELECT balance FROM drawer_balances
         WHERE tenant_id = 1 AND drawer_name = 'MTC_System' AND currency_code = 'USD'`,
      )
      .get() as { balance: number };
    expect(drawer.balance).toBe(0);
  });

  it("LIRA-254: tenant isolation — another tenant's carrier_lines rows and movements are untouched", () => {
    const line1 = db
      .prepare(
        `INSERT INTO carrier_lines (tenant_id, carrier, phone_number, credits, days_owed)
         VALUES (1, 'alfa', '03-111111', 200, 3)`,
      )
      .run().lastInsertRowid as number;
    db.prepare(
      `INSERT INTO tenants (id, name, slug, status) VALUES (2, 'Tenant 2', 'tenant-2', 'active')`,
    ).run();
    const line2 = db
      .prepare(
        `INSERT INTO carrier_lines (tenant_id, carrier, phone_number, credits, days_owed)
         VALUES (2, 'alfa', '03-222222', 200, 3)`,
      )
      .run().lastInsertRowid as number;
    db.prepare(
      `INSERT INTO carrier_line_movements (tenant_id, carrier_line_id, reason) VALUES (2, ?, 'TEST')`,
    ).run(line2);

    runWithTenant(1, () => repo.resetTenantData());

    const t1 = db
      .prepare(`SELECT credits, days_owed FROM carrier_lines WHERE id = ?`)
      .get(line1) as { credits: number; days_owed: number };
    expect(t1.credits).toBe(0);
    expect(t1.days_owed).toBe(0);

    const t2 = db
      .prepare(`SELECT credits, days_owed FROM carrier_lines WHERE id = ?`)
      .get(line2) as { credits: number; days_owed: number };
    expect(t2.credits).toBe(200);
    expect(t2.days_owed).toBe(3);

    const t2Movements = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM carrier_line_movements WHERE tenant_id = 2`,
        )
        .get() as { n: number }
    ).n;
    expect(t2Movements).toBe(1);
  });

  it("previewCounts reports the exact per-table counts resetTenantData will delete", () => {
    insertTenantFixture(db, 1);

    const preview = runWithTenant(1, () => repo.previewCounts());

    for (const table of RESET_WIPE_TABLES) {
      expect(preview.counts[table]).toBe(1);
    }
    expect(preview.totalRows).toBe(
      Object.values(preview.counts).reduce((sum, n) => sum + n, 0),
    );

    // The preview lists exactly the WIPE set — no kept setup table.
    expect(Object.keys(preview.counts).sort()).toEqual(
      [...RESET_WIPE_TABLES].sort(),
    );
    const result = runWithTenant(1, () => repo.resetTenantData());

    // `totalDeleted` is legitimately LOWER than `totalRows` — do not "fix"
    // that to an equality. The wipe runs parent-before-child, so a child row
    // is often already gone by FK cascade when its own `DELETE` runs, and
    // `changes` reports 0 for it. Measured here: 7 tables
    // (daily_closing_carrier_lines, maintenance_parts,
    // maintenance_status_history, session_cart_items,
    // settlement_commission_allocations, stock_adjustments,
    // supplier_settlements). Every one of those rows IS deleted — only the
    // attribution differs — which makes the PREVIEW the honest number for the
    // confirmation UI and `totalDeleted` the under-count.
    expect(result.totalDeleted).toBeLessThanOrEqual(preview.totalRows);
    expect(result.totalDeleted).toBeGreaterThan(0);
  });

  it("leaves no dangling foreign key after a reset (kept setup rows vs wiped operational rows)", () => {
    // Every table populated, for two tenants, so a kept row (supplier,
    // partner, product, carrier line) has children in wiped tables.
    insertTenantFixture(db, 1);
    insertTenantFixture(db, 2);
    // Fixture sanity: the populated database starts FK-clean, so a non-empty
    // check afterwards can only come from the reset.
    expect(db.pragma("foreign_key_check")).toEqual([]);

    runWithTenant(1, () => repo.resetTenantData());

    expect(db.pragma("foreign_key_check")).toEqual([]);
  });
});
