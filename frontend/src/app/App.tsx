import { HashRouter, Routes, Route, Navigate } from "react-router-dom";
import { lazyWithReload } from "@/shared/utils/lazyWithReload";
import { Suspense, useEffect } from "react";
import { useAutoReloadOnNewVersion } from "@/shared/hooks/useAutoReloadOnNewVersion";
import { useTranslation } from "react-i18next";
import { AuthProvider, useAuth } from "@/features/auth/context/AuthContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { LanguageProvider } from "@/contexts/LanguageContext";
import {
  SessionProvider,
  useSession,
} from "@/features/sessions/context/SessionContext";
import { RechargeBasketProvider } from "@/features/recharge/context/RechargeBasketContext";
import { ModuleProvider } from "@/contexts/ModuleContext";
import { CurrencyProvider } from "@/contexts/CurrencyContext";
import { ActiveModuleProvider } from "@/contexts/ActiveModuleContext";
import { MobileServiceItemsProvider } from "@/contexts/MobileServiceItemsContext";
import Login from "@/features/auth/pages/Login";
import Signup from "@/features/auth/pages/Signup";
// Account-feature pages (SELF_SERVE_SIGNUP_AND_GOOGLE_PLAN.md "Contracts").
// One anchor per feature, blank-line separated so parallel branches merge
// cleanly; add your import directly under YOUR anchor only.
// [auth-B] imports: JoinShop (/join), VerifyEmail (/verify-email)
import JoinShop from "@/features/auth/pages/JoinShop";
import VerifyEmail from "@/features/auth/pages/VerifyEmail";

// [auth-C] imports: ForgotPassword (/forgot-password), ResetPassword (/reset-password)
import ForgotPassword from "@/features/auth/pages/ForgotPassword";
import ResetPassword from "@/features/auth/pages/ResetPassword";

// [auth-D] imports: GoogleAuth (/auth/google)
import GoogleAuth from "@/features/auth/pages/GoogleAuth";

import Dashboard from "@/features/dashboard/pages/Dashboard";

// Lazy-loaded routes
const ProductList = lazyWithReload(
  () => import("@/features/inventory/pages/Inventory/ProductList"),
);
const PhoneUnits = lazyWithReload(
  () => import("@/features/inventory/pages/PhoneUnits"),
);
// LIRA-309 — shop lines and lines held for sale.
const PhoneLines = lazyWithReload(
  () => import("@/features/phoneLines/pages/PhoneLines"),
);
// LIRA-296 — warranty lookup for any item.
const WarrantyLookup = lazyWithReload(
  () => import("@/features/warranty/pages/WarrantyLookup"),
);
const ClientList = lazyWithReload(
  () => import("@/features/clients/pages/Clients/ClientList"),
);
const POS = lazyWithReload(() => import("@/features/sales/pages/POS"));
const Debts = lazyWithReload(() => import("@/features/debts/pages/Debts"));
const Exchange = lazyWithReload(
  () => import("@/features/exchange/pages/Exchange"),
);
const Services = lazyWithReload(
  () => import("@/features/services/pages/Services"),
);
const Recharge = lazyWithReload(
  () => import("@/features/recharge/pages/Recharge"),
);
const Expenses = lazyWithReload(
  () => import("@/features/expenses/pages/Expenses"),
);
const Loto = lazyWithReload(() => import("@/features/loto/pages/Loto"));
const Maintenance = lazyWithReload(
  () => import("@/features/maintenance/pages/Maintenance"),
);
const CustomServices = lazyWithReload(
  () => import("@/features/custom-services/pages/CustomServices"),
);
const Settings = lazyWithReload(
  () => import("@/features/settings/pages/Settings"),
);
// LIRA-291: every role's own sign-in methods and devices.
const MyAccount = lazyWithReload(
  () => import("@/features/account/pages/MyAccount"),
);
const Profits = lazyWithReload(
  () => import("@/features/profits/pages/Profits"),
);
const CheckpointTimeline = lazyWithReload(
  () => import("@/features/closing/pages/CheckpointTimeline"),
);
// LIRA-364 — Monthly progress (admins; shows "not switched on" otherwise).
const MonthlyProgress = lazyWithReload(
  () => import("@/features/kpi/pages/MonthlyProgress"),
);
const SetupWizard = lazyWithReload(
  () => import("@/features/setup/SetupWizard"),
);
const AuditPage = lazyWithReload(
  () => import("@/features/audit/pages/AuditPage"),
);
// LIRA-306 US3 — offline work to review (web app, admins).
const OfflineReview = lazyWithReload(
  () => import("@/features/offline/pages/OfflineReview"),
);
const CustomerSessions = lazyWithReload(
  () => import("@/features/sessions/pages/CustomerSessions"),
);
const Partners = lazyWithReload(
  () => import("@/features/partners/pages/Partners"),
);
const Suppliers = lazyWithReload(
  () => import("@/features/suppliers/pages/Suppliers"),
);
const Vouchers = lazyWithReload(
  () => import("@/features/vouchers/pages/Vouchers"),
);
// Super-admin control plane (web-only — plan §5). No Electron equivalent.
const Tenants = lazyWithReload(() => import("@/features/admin/pages/Tenants"));
const AdminAnalytics = lazyWithReload(
  () => import("@/features/admin/pages/Analytics"),
);
const AdminAccount = lazyWithReload(
  () => import("@/features/admin/pages/Account"),
);
import { ProfitsPasswordGate } from "@/features/profits/components/ProfitsPasswordGate";
import MainLayout from "@/shared/components/layouts/MainLayout";
import { SuperAdminLayout } from "@/features/admin/components/SuperAdminLayout";
import HomeGrid from "@/shared/components/layouts/HomeGrid";
import "@/index.css";
import { ApiProvider } from "@liratek/ui";
import { OfflineGate } from "@/features/offline/components/OfflineGate";
import { backendApiAdapter } from "@/api/adapter";
import { FeatureFlagProvider } from "@/contexts/FeatureFlagContext";
import { ErrorBoundary } from "@/shared/components/ErrorBoundary";
import { applyUiScale, readSavedUiScale } from "@/shared/utils/uiScale";
import { useVoiceBotSettings } from "@/hooks/useVoiceBotSettings";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Local IPC calls don't benefit from retry/window-focus refetch
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

// Wrapper for protected routes
function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, isSetupRequired, user } = useAuth();
  const { t } = useTranslation("layout");

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center text-white">
        {t("app.loading")}
      </div>
    );
  }

  if (isSetupRequired) {
    return <Navigate to="/setup" />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" />;
  }

  // Super admins (web-only, plan §5) have no tenant context: every POS route
  // under MainLayout would 500 fail-closed (repositories throw with no
  // tenant in scope). Defensively redirect into their own realm instead of
  // ever mounting MainLayout for them. An impersonation session carries
  // role "admin" (not "super_admin"), so this never catches it.
  if (user?.role === "super_admin") {
    return <Navigate to="/admin/tenants" replace />;
  }

  return <MainLayout>{children}</MainLayout>;
}

// Wrapper for the super-admin control plane (plan §5) — a separate realm
// from the POS app entirely. Renders a minimal standalone shell, never
// MainLayout. An active impersonation session (even one that somehow carries
// role super_admin) is excluded — /api/admin/* rejects impersonation tokens
// server-side (no re-escalation), so there is nothing useful to show here.
function SuperAdminRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, user, isImpersonating } = useAuth();
  const { t } = useTranslation("layout");

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center text-white">
        {t("app.loading")}
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (user?.role !== "super_admin" || isImpersonating) {
    return <Navigate to="/" replace />;
  }

  return <SuperAdminLayout>{children}</SuperAdminLayout>;
}

// Wrapper for admin-only routes (defense-in-depth on top of ProtectedRoute).
// Reuses the same admin check as the rest of the app: useAuth().user?.role.
// Non-admins are redirected home instead of seeing profit/margin data.
function AdminRoute({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated, isLoading } = useAuth();

  // While auth is resolving (or before login), defer to ProtectedRoute, which
  // handles the loading spinner and login/setup redirects. This avoids a
  // premature "home" redirect for an admin whose session is still restoring.
  if (isLoading || !isAuthenticated) {
    return <ProtectedRoute>{children}</ProtectedRoute>;
  }

  if (user?.role !== "admin") {
    return <Navigate to="/" replace />;
  }

  return <ProtectedRoute>{children}</ProtectedRoute>;
}

/** Renders HomeGrid or Dashboard based on layout mode */
function HomeRoute() {
  const mode = localStorage.getItem("layout_mode") || "left-panel";
  return mode === "page-view" ? <HomeGrid /> : <Dashboard />;
}

/** Fallback loader for Suspense */
function PageLoader() {
  const { t } = useTranslation("layout");
  return (
    <div className="min-h-[400px] w-full flex flex-col items-center justify-center gap-4 text-slate-400">
      <div className="w-12 h-12 border-4 border-slate-700 border-t-violet-500 rounded-full animate-spin"></div>
      <p className="text-sm font-medium animate-pulse">
        {t("app.loadingExperience")}
      </p>
    </div>
  );
}

function AppRoutes() {
  const { isSetupRequired } = useAuth();
  return (
    <Suspense fallback={<PageLoader />}>
      <Routes>
        <Route
          path="/setup"
          element={isSetupRequired ? <SetupWizard /> : <Navigate to="/" />}
        />
        <Route path="/login" element={<Login />} />
        {/* LIRA-287: platform (super) admins sign in here with a username.
            Deliberately linked from nowhere: www's own sign-in is the email
            one. */}
        <Route path="/platform" element={<Login adminOnly />} />
        <Route path="/signup" element={<Signup />} />
        {/* [auth-B] routes: /join, /verify-email (public) */}
        <Route path="/join" element={<JoinShop />} />
        <Route path="/verify-email" element={<VerifyEmail />} />

        {/* [auth-C] routes: /forgot-password, /reset-password (public) */}
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />

        {/* [auth-D] routes: /auth/google (public, www only) */}
        <Route path="/auth/google" element={<GoogleAuth />} />

        <Route
          path="/"
          element={
            <ProtectedRoute>
              <HomeRoute />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/products"
          element={
            <ProtectedRoute>
              <ProductList />
            </ProtectedRoute>
          }
        />
        {/* LIRA-143 — the shop-wide IMEI register. Reached from the Inventory
            header, not the sidebar (no nav entry by design). */}
        <Route
          path="/inventory/units"
          element={
            <ProtectedRoute>
              <PhoneUnits />
            </ProtectedRoute>
          }
        />
        <Route
          path="/phone-lines"
          element={
            <ProtectedRoute>
              <PhoneLines />
            </ProtectedRoute>
          }
        />
        {/* LIRA-296 — find any warranty item (admin and staff; the search
            itself is role-gated on both transports). */}
        <Route
          path="/warranty"
          element={
            <ProtectedRoute>
              <WarrantyLookup />
            </ProtectedRoute>
          }
        />
        <Route
          path="/clients"
          element={
            <ProtectedRoute>
              <ClientList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/pos"
          element={
            <ProtectedRoute>
              <POS />
            </ProtectedRoute>
          }
        />
        <Route
          path="/debts"
          element={
            <ProtectedRoute>
              <Debts />
            </ProtectedRoute>
          }
        />
        <Route
          path="/exchange"
          element={
            <ProtectedRoute>
              <Exchange />
            </ProtectedRoute>
          }
        />
        <Route
          path="/omt-whish"
          element={
            <ProtectedRoute>
              <Services />
            </ProtectedRoute>
          }
        />
        {/* LIRA-116: `/services` was the OMT/Whish route until the rename to
            `/omt-whish` (it collided with the `custom_services` module, whose UI
            label is "Services"). Kept as a transitional redirect so old deep links,
            bookmarks and a user mid-session still land on the same page. */}
        <Route
          path="/services"
          element={<Navigate to="/omt-whish" replace />}
        />
        <Route
          path="/recharge"
          element={
            <ProtectedRoute>
              <Recharge />
            </ProtectedRoute>
          }
        />
        <Route
          path="/maintenance"
          element={
            <ProtectedRoute>
              <Maintenance />
            </ProtectedRoute>
          }
        />
        <Route
          path="/custom-services"
          element={
            <ProtectedRoute>
              <CustomServices />
            </ProtectedRoute>
          }
        />
        <Route
          path="/expenses"
          element={
            <ProtectedRoute>
              <Expenses />
            </ProtectedRoute>
          }
        />
        <Route
          path="/loto"
          element={
            <ProtectedRoute>
              <Loto />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings"
          element={
            <AdminRoute>
              <Settings />
            </AdminRoute>
          }
        />
        {/* LIRA-291: NOT AdminRoute — staff manage their own sign-in methods
            here (Settings is admin-only). */}
        <Route
          path="/account"
          element={
            <ProtectedRoute>
              <MyAccount />
            </ProtectedRoute>
          }
        />
        {/* Profits password gate (PROFITS_GATE_CONTRACT.md): visible to both
            roles now (migration v163) — the per-page password replaces the
            role gate, admin included. ProfitsPasswordGate is imported eagerly
            (not lazy) so it renders instantly; Profits itself stays lazy so
            its heavy chunk only loads after a successful unlock. */}
        <Route
          path="/profits"
          element={
            <ProtectedRoute>
              <ProfitsPasswordGate>
                <Profits />
              </ProfitsPasswordGate>
            </ProtectedRoute>
          }
        />
        <Route
          path="/checkpoint-timeline"
          element={
            <AdminRoute>
              <CheckpointTimeline />
            </AdminRoute>
          }
        />
        <Route
          path="/monthly-progress"
          element={
            <AdminRoute>
              <MonthlyProgress />
            </AdminRoute>
          }
        />
        <Route
          path="/offline-review"
          element={
            <AdminRoute>
              <OfflineReview />
            </AdminRoute>
          }
        />
        <Route
          path="/audit"
          element={
            <ProtectedRoute>
              <AuditPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/customer-sessions"
          element={
            <ProtectedRoute>
              <CustomerSessions />
            </ProtectedRoute>
          }
        />
        <Route
          path="/partners"
          element={
            <ProtectedRoute>
              <Partners />
            </ProtectedRoute>
          }
        />
        <Route
          path="/suppliers"
          element={
            <ProtectedRoute>
              <Suppliers />
            </ProtectedRoute>
          }
        />
        <Route
          path="/vouchers"
          element={
            <ProtectedRoute>
              <Vouchers />
            </ProtectedRoute>
          }
        />
        {/* Super-admin control plane (web-only, plan §5) — its own realm,
            SuperAdminRoute + a minimal shell, never MainLayout/ProtectedRoute. */}
        <Route
          path="/admin/tenants"
          element={
            <SuperAdminRoute>
              <Tenants />
            </SuperAdminRoute>
          }
        />
        {/* LIRA-412 US1 — the Analytics tab of the same panel. */}
        <Route
          path="/admin/analytics"
          element={
            <SuperAdminRoute>
              <AdminAnalytics />
            </SuperAdminRoute>
          }
        />
        {/* The super admin's own password (2026-12-07). */}
        <Route
          path="/admin/account"
          element={
            <SuperAdminRoute>
              <AdminAccount />
            </SuperAdminRoute>
          }
        />
        {/* Redirect all other paths to home */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

/**
 * The Mobile Recharge basket, told whether a customer session is open (owner
 * rule 2026-10-16: a session never has partner sales), so a basket-wide For
 * Partner is turned off even when the session opens on another page.
 */
function SessionAwareRechargeBasketProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { activeSession } = useSession();
  return (
    <RechargeBasketProvider inSession={!!activeSession}>
      {children}
    </RechargeBasketProvider>
  );
}

function App() {
  const { isLoaded } = useVoiceBotSettings();
  const { t } = useTranslation("layout");

  // Apply saved UI scale on startup — desktop only (Electron zoom factor).
  // On the web applyUiScale ignores it: the browser's own zoom is the scale
  // there (LIRA-295).
  useEffect(() => {
    const saved = readSavedUiScale();
    if (saved !== null) applyUiScale(saved);
  }, []);

  // Web: a newer deployed build reloads this tab by itself, but only when the
  // cashier has nothing picked or typed (desktop has its own updater).
  useAutoReloadOnNewVersion();

  // Don't render until settings are loaded
  if (!isLoaded) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center text-white">
        {t("app.loading")}
      </div>
    );
  }

  return (
    // ErrorBoundary catches any unhandled render crash and shows a recovery screen
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          {/* HashRouter is recommended for Electron to avoid path issues in production */}
          <ApiProvider adapter={backendApiAdapter}>
            {/* LIRA-306: a paired desktop on standby shows only its standby
              screen; offline it shows a banner over the app. Web and
              never-paired desktops render the app unchanged. */}
            <OfflineGate>
              <HashRouter>
                <ActiveModuleProvider>
                  <AuthProvider>
                    {/* ModuleProvider and FeatureFlagProvider sit BELOW
                    AuthProvider for the same reason CurrencyProvider does
                    (see its comment below): both fetch JWT-gated REST
                    endpoints, so mounting them above AuthProvider meant a
                    cold login fetched before the token existed, cached an
                    empty result and never retried. The visible symptom was a
                    half-empty first render — sidebar showing only Checkpoint
                    Timeline, one drawer card of ten — that a reload fixed.
                    They ALSO need to be here for their auth gate to work at
                    all: useAuth() throws outside AuthProvider. */}
                    {/* LIRA-331: below AuthProvider (it reads the signed-in
                    user's language) and above every page. */}
                    <LanguageProvider>
                      <ModuleProvider>
                        <FeatureFlagProvider>
                          {/* Mounted below AuthProvider so the currency load runs
                        with an authenticated session — in web mode
                        GET /api/currencies is JWT-gated, so a boot-time fetch
                        (before login) 401ed, left `currencies` empty, and every
                        amount rendered with its CODE instead of its SYMBOL
                        ("300.00 EUR" instead of "€300.00"). Re-runs when the
                        user logs in (see the auth gate inside CurrencyContext). */}
                          <CurrencyProvider>
                            <SessionProvider>
                              {/* Mounted below AuthProvider so the catalog seed/load
                            runs with an authenticated session (seeding requires
                            admin/staff role) and re-runs when the user logs in. */}
                              <MobileServiceItemsProvider>
                                {/* LIRA-326: the Mobile Recharge basket sits
                              above the routes so picks survive switching
                              provider tabs and leaving the page (not kept
                              across a reload). */}
                                <SessionAwareRechargeBasketProvider>
                                  <AppRoutes />
                                </SessionAwareRechargeBasketProvider>
                              </MobileServiceItemsProvider>
                            </SessionProvider>
                          </CurrencyProvider>
                        </FeatureFlagProvider>
                      </ModuleProvider>
                    </LanguageProvider>
                  </AuthProvider>
                </ActiveModuleProvider>
              </HashRouter>
            </OfflineGate>
          </ApiProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
