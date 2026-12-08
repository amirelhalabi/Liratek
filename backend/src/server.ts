import express from "express";
import { createServer } from "http";
import { Server as SocketIOServer } from "socket.io";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";
import { fileURLToPath } from "url";

// Load environment variables from root directory first
// fileURLToPath, not URL.pathname: on Windows .pathname yields "/C:/..." —
// an invalid path that fs silently fails to open, so backend/.env was never
// actually loaded there.
dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });
dotenv.config();

import { getDatabase } from "./database/connection.js";
import {
  CORS_ORIGIN,
  PORT,
  HOST,
  logger,
  validateProductionEnv,
  getSigninDirectoryService,
} from "@liratek/core";

// Validate production environment (will throw if required vars are missing)
validateProductionEnv();

// Export logger for use in other modules
export { logger };

const app = express();

// Behind a reverse proxy (nginx in docker-compose.yml, plus Caddy once TLS is
// terminated) every request arrives from the proxy's address. Without this,
// `req.ip` is that single address for ALL traffic, so express-rate-limit stops
// being per-IP and becomes one shared bucket for the entire deployment — the
// whole shop locked out by 100 requests. Trusting exactly one hop makes it read
// the client from X-Forwarded-For as nginx sets it.
//
// The safety of this depends on the backend NOT being publicly reachable: a
// direct client could otherwise forge X-Forwarded-For and dodge the limiter.
// That is why compose uses `expose` rather than `ports` for this service.
app.set("trust proxy", 1);

const httpServer = createServer(app);
import type { DefaultEventsMap } from "socket.io";
import { setIO, type SocketData } from "./websocket/io.js";
const io = new SocketIOServer<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  SocketData
>(httpServer, {
  cors: {
    origin: CORS_ORIGIN,
    credentials: true,
  },
});

// Register Socket.IO instance for use elsewhere without importing server.ts.
// setIO() also registers the tenant-scoping handshake middleware
// (`io.use(socketAuthMiddleware)`, plan §WP8) — every connection is
// verified and room-joined before it reaches `io.on("connection")` below.
setIO(io);

// Middleware
app.use(helmet());
app.use(
  cors({
    origin: CORS_ORIGIN,
    credentials: true,
    // The backup download's file name (Settings › Backup) — readable by the
    // page only when listed here, in setups where the API is cross-origin.
    exposedHeaders: ["Content-Disposition"],
  }),
);
// Body size limit. Express's default is 100 kB, which is far too small for
// this app and silently broke two real features on the web build:
//
//   - the Excel debt import (POST /api/clients/import-debts) posts the parsed
//     rows as JSON; a routine shop's client list came to 583 kB and was
//     rejected before the route ever ran;
//   - the receipt logo is stored as a base64 data URL in a setting, so any
//     photo-sized image blows the same limit on save.
//
// Desktop never hit either, because IPC has no such limit — which is exactly
// how it stayed unnoticed until the web build.
//
// 10 MB is chosen to clear both with room to spare while still being a real
// ceiling. This parser runs BEFORE authentication (it is app-level), so the
// limit is also what bounds an unauthenticated POST; apiLimiter caps the rate
// on top of that.
const BODY_SIZE_LIMIT = "10mb";
app.use(express.json({ limit: BODY_SIZE_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: BODY_SIZE_LIMIT }));

// Request logging with correlation IDs
import { requestLogger } from "./middleware/requestLogger.js";
app.use(requestLogger);

// LIRA-415: LiraTek in ChatGPT — /mcp, /oauth/* and the ChatGPT
// /.well-known documents. Mounted BEFORE apiLimiter, supportReadOnly,
// invalidateOnMutation and the trial/subscription gates: the shop comes from
// the verified `ltc_` token's own connection row (never the request host),
// and no /api gate may run on a ChatGPT call. 404 unless
// CHATGPT_APP_ENABLED is on. The router has its own limiters.
import { chatgptRouter } from "./mcp/router.js";
app.use(chatgptRouter);

// Rate limiting
import { apiLimiter } from "./middleware/rateLimit.js";
app.use("/api/", apiLimiter); // General API rate limiting

// LIRA-411: a read-only support key (X-LiraTek-Support-Key) can never write.
// Mounted BEFORE invalidateOnMutation, the trial/subscription gates and every
// router, so a write with the key is refused before any shop logic runs;
// also refuses deny-listed reads and records every call. After apiLimiter so
// refused calls are still rate-limited (approved departure from plan R2).
import { supportReadOnly } from "./middleware/supportReadOnly.js";
app.use(supportReadOnly);

// Push cache invalidation to a tenant s connected clients after any successful
// write, so the UI does not have to discover changes by polling. Derived from
// the request in ONE place, so a new route is covered the day it is added --
// the backend previously had a single emit site and every other mutation was
// invisible to connected clients.
import { invalidateOnMutation } from "./middleware/invalidateOnMutation.js";
import { requireWritableSubscription } from "./middleware/requireWritableSubscription.js";
import { requireOpenTrial } from "./middleware/requireOpenTrial.js";
import { startLapseSweep } from "./services/lapseSweep.js";
import { startKpiSnapshotSweep } from "./services/kpiSnapshotSweep.js";
import { startSessionSweep } from "./services/sessionSweep.js";
import { startRestorePointSweep } from "./services/restorePointSweep.js";
import { startAuthCleanupSweep } from "./services/authCleanupSweep.js";
import { startPlatformHealthSweep } from "./services/platformHealthSweep.js";
import { scheduleSigninDirectoryCheck } from "./database/signinDirectoryCheck.js";
import { startEmailOutbox, stopEmailOutbox } from "./email/outboxWorker.js";
app.use(invalidateOnMutation);

// Block writes for a tenant whose subscription has lapsed to read_only.
// Reads are never blocked -- a lapsed shop must still see its own
// receivables. Mounted app-wide rather than per-router so no future route
// can forget it; it derives the tenant from the bearer token itself,
// because each router runs its own authenticateJWT AFTER this point.
// LIRA-332: an ENDED FREE TRIAL refuses every write except an allowlist
// (view, export, sign-out, own password/email, access-removing). Mounted
// immediately BEFORE the read-only gate so such a shop always gets the trial
// wording, never "subscription has lapsed".
app.use(requireOpenTrial);
app.use(requireWritableSubscription);

// Import routes
import authRoutes from "./api/auth.js";
import mobileAuthRoutes from "./api/mobileAuth.js";
import clientsRoutes from "./api/clients.js";
import salesRoutes from "./api/sales.js";
import inventoryRoutes from "./api/inventory.js";
import dashboardRoutes from "./api/dashboard.js";
import debtsRoutes from "./api/debts.js";
import exchangeRoutes from "./api/exchange.js";
import expensesRoutes from "./api/expenses.js";
import settingsRoutes from "./api/settings.js";
import rechargeRoutes from "./api/recharge.js";
import servicesRoutes from "./api/services.js";
import maintenanceRoutes from "./api/maintenance.js";
import currenciesRoutes from "./api/currencies.js";
import closingRoutes from "./api/closing.js";
import suppliersRoutes from "./api/suppliers.js";
import kpiRoutes from "./api/kpi.js";
import ratesRoutes from "./api/rates.js";
import usersRoutes from "./api/users.js";
import activityRoutes from "./api/activity.js";
import transactionsRoutes from "./api/transactions.js";
import reportsRoutes from "./api/reports.js";
import sessionsRoutes from "./api/sessions.js";
import modulesRoutes from "./api/modules.js";
import paymentMethodsRoutes from "./api/paymentMethods.js";
import serviceProvidersRoutes from "./api/serviceProviders.js";
import healthRoutes from "./api/health.js";
import itemCostsRoutes from "./api/item-costs.js";
import voucherImagesRoutes from "./api/voucher-images.js";
import customServicesRoutes from "./api/customServices.js";
import profitsRoutes from "./api/profits.js";
import lotoRoutes from "./api/loto.js";
import holdMoneyRoutes from "./api/holdMoney.js";
import servicePresetsRoutes from "./api/servicePresets.js";
import auditRoutes from "./api/audit.js";
import drawerTopUpRoutes from "./api/drawerTopUp.js";
import drawerCashoutRoutes from "./api/drawerCashout.js";
import walletExchangeRoutes from "./api/walletExchange.js";
import exchangeLotsRoutes from "./api/exchangeLots.js";
import productUnitsRoutes from "./api/productUnits.js";
import warrantyRoutes from "./api/warranty.js";
import partnersRoutes from "./api/partners.js";
import vouchersRoutes from "./api/vouchers.js";
import adminRoutes from "./api/admin.js";
import subscriptionRoutes from "./api/subscription.js";
import carrierLinesRoutes from "./api/carrierLines.js";
import resaleLinesRoutes from "./api/resaleLines.js";
import wrongNumbersRoutes from "./api/wrongNumbers.js";
// LIRA-326 — Mobile Recharge basket checkout (one payment, many providers).
import rechargeBasketRoutes from "./api/rechargeBasket.js";
import mobileServiceItemsRoutes from "./api/mobileServiceItems.js";
import databaseResetRoutes from "./api/databaseReset.js";
import whatsappRoutes from "./api/whatsapp.js";
// Account features (v196 foundation, SELF_SERVE_SIGNUP_AND_GOOGLE_PLAN.md
// "Contracts"). Mounted up front so each feature edits only its own file.
import userInvitationsRoutes from "./api/userInvitations.js";
import userEmailRoutes from "./api/userEmail.js";
// LIRA-331: a user's own UI language.
import userPreferencesRoutes from "./api/userPreferences.js";
import offlineRoutes from "./api/offline.js";
// Web "Download backup" (Settings › Backup): an admin downloads their own shop.
import backupRoutes from "./api/backup.js";
// LIRA-377 web shop restore (admins; per-tenant mode only).
import restoreRoutes from "./api/restore.js";
// LIRA-411: the shop admin's support-access switch (admins; web only).
import supportAccessRoutes from "./api/supportAccess.js";
// LIRA-415 US6: the shop admin's ChatGPT connections list + Disconnect (web only).
import chatgptConnectionsRoutes from "./api/chatgptConnections.js";
import { startOfflineProcessorTimer } from "./offline/processorTimer.js";
import passwordResetRoutes from "./api/passwordReset.js";
import googleAuthRoutes from "./api/googleAuth.js";
import signinCodeRoutes from "./api/signinCode.js";

// Health checks (no /api prefix for easier monitoring)
app.use("/health", healthRoutes);

// API Routes
// NOTE: authLimiter is applied INSIDE authRoutes, on the credential-checking
// routes only (`/login`), not here on the whole router.
//
// Mounting it here throttled `/me`, `/logout` and `/signup-status` as well.
// With `skipSuccessfulRequests: true` only failures count — and `/api/auth/me`
// answers 401 on every page load while logged OUT. So roughly five visits to
// the login page, with no login ever attempted, exhausted the quota and locked
// the visitor out for 15 minutes with "Too many login attempts from this IP".
// It also broke bootstrap outright, because `signup-status` (which the login
// page needs to render) was throttled by the same counter.
// Google sign-in (feature D) lives under /api/auth/google; mounted BEFORE
// authRoutes so nothing in auth.ts can shadow it.
app.use("/api/auth/google", googleAuthRoutes);
// LIRA-287: www "email me a code" sign-in (public). Before authRoutes.
app.use("/api/auth/signin-code", signinCodeRoutes);
app.use("/api/auth", authRoutes);
// LIRA-289: phone app sign-in (shop address in the body, admins only).
app.use("/api/mobile/auth", mobileAuthRoutes);
app.use("/api/clients", clientsRoutes);
app.use("/api/sales", salesRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/debts", debtsRoutes);
app.use("/api/exchange", exchangeRoutes);
app.use("/api/expenses", expensesRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/recharge", rechargeRoutes);
app.use("/api/services", servicesRoutes);
app.use("/api/maintenance", maintenanceRoutes);
app.use("/api/currencies", currenciesRoutes);
app.use("/api/closing", closingRoutes);
app.use("/api/suppliers", suppliersRoutes);
// LIRA-364 — Monthly progress (admin, read-only).
app.use("/api/kpi", kpiRoutes);
app.use("/api/rates", ratesRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/activity", activityRoutes);
app.use("/api/transactions", transactionsRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/sessions", sessionsRoutes);
app.use("/api/modules", modulesRoutes);
app.use("/api/payment-methods", paymentMethodsRoutes);
app.use("/api/service-providers", serviceProvidersRoutes);
app.use("/api/item-costs", itemCostsRoutes);
app.use("/api/voucher-images", voucherImagesRoutes);
app.use("/api/custom-services", customServicesRoutes);
app.use("/api/profits", profitsRoutes);
app.use("/api/loto", lotoRoutes);
app.use("/api/hold-money", holdMoneyRoutes);
app.use("/api/service-presets", servicePresetsRoutes);
app.use("/api/audit", auditRoutes);
app.use("/api/drawer-topup", drawerTopUpRoutes);
app.use("/api/drawer-cashout", drawerCashoutRoutes);
app.use("/api/wallet-exchange", walletExchangeRoutes);
app.use("/api/exchange-lots", exchangeLotsRoutes);
app.use("/api/product-units", productUnitsRoutes);
// LIRA-296 — warranty for any item.
app.use("/api/warranty", warrantyRoutes);
app.use("/api/partners", partnersRoutes);
app.use("/api/vouchers", vouchersRoutes);
// /api/voice is NOT mounted (owner decision 2026-10-16): voice is not built
// on web yet, and api/voice.ts runs ONE transcription session for the whole
// server, so every shop's transcripts reached every connected shop. Mount it
// again only once sessions are kept per connection and the upgrade checks
// the session (isLiveSession).
app.use("/api/admin", adminRoutes);
app.use("/api/subscription", subscriptionRoutes);
app.use("/api/carrier-lines", carrierLinesRoutes);
app.use("/api/resale-lines", resaleLinesRoutes);
// LIRA-312 — wrong-number card recharges.
app.use("/api/wrong-numbers", wrongNumbersRoutes);
app.use("/api/recharge-basket", rechargeBasketRoutes);
app.use("/api/mobile-service-items", mobileServiceItemsRoutes);
// Final URLs: GET /api/database/reset/preview, POST /api/database/reset
// (LIRA-165 — routes live in databaseReset.ts, paths are relative there).
app.use("/api/database", databaseResetRoutes);
// The REST half of ClientForm's dual-mode `api.sendWhatsAppMessage` /
// Settings > Integrations' `api.sendWhatsAppTestMessage` (backendApi.ts) —
// previously missing entirely, so sending WhatsApp in the browser 404'd.
app.use("/api/whatsapp", whatsappRoutes);
// Account features (v196): invite a user into a shop (B), a user's own email
// (B), forgot/reset password (C). Each router mixes public and authenticated
// routes and applies authenticateJWT + requireRole per route.
app.use("/api/user-invitations", userInvitationsRoutes);
app.use("/api/user-email", userEmailRoutes);
app.use("/api/user-preferences", userPreferencesRoutes);
app.use("/api/password-reset", passwordResetRoutes);
// LIRA-306 offline desktop fallback: PC device-key routes (review routes: US3).
app.use("/api/offline", offlineRoutes);
app.use("/api/backup", backupRoutes);
app.use("/api/restore", restoreRoutes);
app.use("/api/support-access", supportAccessRoutes);
app.use("/api/chatgpt-connections", chatgptConnectionsRoutes);

app.get("/api", (_req, res) => {
  res.json({ message: "LiraTek API Server", version: "1.0.0" });
});

// WebSocket connection handling
io.on("connection", (socket) => {
  logger.info({ socketId: socket.id }, "Client connected");

  socket.on("disconnect", () => {
    logger.info({ socketId: socket.id }, "Client disconnected");
  });
});

// Error handling
//
// Honours the status an error already carries instead of flattening
// everything to 500. body-parser and friends throw errors with a `status` and
// `expose: true`, meaning "this is the caller's fault and the message is safe
// to show them" — a 413 from an oversized upload is the caller's problem, not
// a server fault, and reporting it as "Internal server error" sent the owner
// looking for a backend bug that did not exist. The real answer was that the
// file was bigger than the body limit, which the client can act on.
//
// Anything WITHOUT an exposed 4xx status is still a genuine server fault: it
// keeps the generic 500 and the message stays hidden, because an unexpected
// stack can carry table names, paths and query fragments.
app.use(
  (
    err: Error & { status?: number; statusCode?: number; expose?: boolean },
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const status = err.status ?? err.statusCode;
    const isClientFault =
      typeof status === "number" && status >= 400 && status < 500;

    if (isClientFault && err.expose) {
      logger.warn({ err, status }, "Request rejected");
      res.status(status).json({ error: err.message });
      return;
    }

    logger.error({ err }, "Unhandled error");
    res.status(500).json({ error: "Internal server error" });
  },
);

// Initialize database
getDatabase();

// Start server
httpServer.listen(PORT, HOST, () => {
  logger.info(
    { port: PORT, host: HOST },
    `🚀 Server running on http://${HOST}:${PORT}`,
  );
  logger.info(`📡 WebSocket server ready`);

  // Move lapsed subscriptions along. Idempotent and hourly, so a missed run
  // or a double run both equal one run -- see lapseSweep.ts.
  startLapseSweep();

  // LIRA-364: save each shop's month-end KPI snapshot. Idempotent and
  // hourly, like the lapse sweep -- see kpiSnapshotSweep.ts.
  startKpiSnapshotSweep();

  // Purge expired/idle auth sessions from every database this process
  // serves (platform + every tenant file in per-tenant mode). Idempotent
  // and every 5 minutes, matching desktop's own sweep -- see sessionSweep.ts.
  startSessionSweep();

  // Delete sign-in codes, hand-off tokens and reset/verify links once they
  // have been expired for 7 days (platform + every tenant file). Hourly,
  // first run ~30s after boot -- see authCleanupSweep.ts.
  startAuthCleanupSweep();

  // LIRA-306: merge rounds for events uploaded by paired PCs (gathering
  // pause after an upload + a 60 s restart-safe sweep) -- processorTimer.ts.
  startOfflineProcessorTimer();

  // LIRA-377: expire unconfirmed restores (15 min) and delete before-restore
  // copies older than 7 days (newest per shop kept) -- restorePointSweep.ts.
  startRestorePointSweep();

  // LIRA-412: superadmin platform health checks -- fast every 5 min, slow
  // daily, results kept 30 days (GET-only probes) -- platformHealthSweep.ts.
  startPlatformHealthSweep();

  // LIRA-288: once, a minute after boot, compare the www sign-in directory
  // with every shop's records and WARN on drift (never fixes, never blocks)
  // -- see database/signinDirectoryCheck.ts. The repair is the operator CLI.
  scheduleSigninDirectoryCheck(getSigninDirectoryService(), logger);

  // Send queued email (sign-up invites). A durable outbox polled every 30s;
  // not started when EMAIL_TRANSPORT=disabled or the mail config is invalid
  // -- see email/outboxWorker.ts. For smtp it first checks the login in the
  // background (not awaited: boot never waits on the mail server); a
  // refused login switches email OFF. It does not throw or reject by
  // contract; the guard is belt and braces, because a throw here, inside the
  // listen callback, is uncaught and would take the whole API down over a
  // mail problem.
  try {
    void startEmailOutbox();
  } catch (error) {
    logger.error({ error }, "email outbox failed to start; email is OFF");
  }
});

// Graceful shutdown
process.on("SIGTERM", () => {
  logger.info("SIGTERM received, shutting down gracefully");
  // Stop picking up new email. A send cut off mid-flight stays in `sending`
  // until the worker's stuck-row recovery returns it to `pending`.
  stopEmailOutbox();
  httpServer.close(() => {
    logger.info("Server closed");
    process.exit(0);
  });
});

export { app, io };
