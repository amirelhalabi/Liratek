/**
 * Validation schemas for API requests
 * Uses Zod for runtime type validation
 */

export * from "./client.js";
export * from "./product.js";
export * from "./inventory.js";
// LIRA-297: remembered item costs (item-costs:set / POST /api/item-costs).
export * from "./itemCost.js";
export * from "./sale.js";
export * from "./auth.js";
// User management (create/password/active/role) — deliberately a separate
// module from auth.js; see user.ts's header for why.
export * from "./user.js";
export * from "./common.js";
export * from "./financial.js";
export * from "./debt.js";
export * from "./exchange.js";
export * from "./discount.js";
export * from "./recharge.js";
export * from "./expense.js";
export * from "./closing.js";
export * from "./rate.js";
export * from "./maintenance.js";
export * from "./customService.js";
export * from "./servicePreset.js";
export * from "./tenant.js";
export * from "./signupInvitation.js";
// LIRA-332: the owner's Activate subscription / Extend trial actions.
export * from "./subscription.js";
// Account email, user invites, password reset, Google (v196 foundation).
export * from "./account.js";
// LIRA-287: www "email me a code" sign-in.
export * from "./signinCode.js";
export * from "./loto.js";
export * from "./session.js";
export * from "./rechargeBasket.js";
export * from "./holdMoney.js";
export * from "./partner.js";
export * from "./voucher.js";
// LIRA-297 item 3: mobile-service item pictures (voucher-images:set).
export * from "./voucherImage.js";
// LIRA-297 item 3: first-run Setup wizard payload (type contract only).
export * from "./setup.js";
export * from "./counterparty.js";
export * from "./supplier.js";
export * from "./transaction.js";
// LIRA-389: Audit & Transactions Summary view + list drill-down keys.
export * from "./transactionSummary.js";
// LIRA-329: per-kind transaction details + payment snapshot (browser-safe).
export * from "./transactionDetails.js";
export * from "./carrierLine.js";
export * from "./mobileServiceItem.js";
export * from "./drawerCashout.js";
export * from "./walletExchange.js";
export * from "./exchangeLot.js";
export * from "./productUnit.js";
export * from "./resaleLine.js";
// LIRA-312: wrong-number card recharges and credits sent back.
export * from "./wrongNumber.js";
// LIRA-321: "Customer pays" lines on payout screens. This barrel is
// re-exported by BOTH entry points (index.ts and browser.ts).
export * from "./customerLegs.js";
// 2026-10-25: the one rule for which OUT (change) legs a checkout accepts.
export * from "./changeLegs.js";
// Primary Cash Drawer plan §8.6: `systemFloatTopup.ts`
// (createSystemFloatTopupSchema/systemFloatDrawerNameSchema) is retired and
// replaced by the generic drawerTransfer.ts contract below — nothing else in
// the tree imports the old schema (electron-app/schemas + backend's REST
// route are both re-pointed at createDrawerTransferSchema in this same
// slice).
export * from "./drawerTransfer.js";
export * from "./serviceProvider.js";
export * from "./profits.js";
export * from "./databaseReset.js";
export * from "./dashboard.js";
// LIRA-296: warranty search, claims, defective items and the terms setting.
export * from "./warranty.js";
// LIRA-289: phone app sign-in.
export * from "./mobileAuth.js";
// LIRA-297: currency / payment-method CRUD and drawer top-up contracts.
export * from "./currency.js";
export * from "./paymentMethod.js";
export * from "./drawerTopUp.js";
// LIRA-306: offline desktop fallback (pairing, events, manifest, review).
export * from "./offline.js";
// LIRA-333: the allow-list for links opened outside LiraTek (app:open-external).
export * from "./app.js";
// LIRA-331: a user's own UI language.
export * from "./userPreferences.js";
// LIRA-348: Audit & Transactions open on today, 50 at a time (keyset paging).
export * from "./tablePaging.js";
// Web "Download backup" (Settings › Backup): the browser's local file stamp.
export * from "./backup.js";
// LIRA-377 web shop restore: prepare / confirm / cancel / file-upload query.
export * from "./restore.js";
export * from "./legFee.js";
// LIRA-411 read-only support key: superadmin + shop admin route contracts.
export * from "./supportKeys.js";
// LIRA-412 superadmin platform health route contracts.
export * from "./platformHealth.js";
// LIRA-415 LiraTek in ChatGPT: MCP tool input/output schemas (zod leaf).
export * from "./chatgptTools.js";
// LIRA-415 US6: the shop's Settings › ChatGPT routes (zod leaf).
export * from "./chatgptConnections.js";
