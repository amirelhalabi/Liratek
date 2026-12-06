import { useState, type ReactNode } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { Activity, LayoutDashboard, Menu, X, type LucideIcon } from "lucide-react";
import { useAuth } from "@/features/auth/context/AuthContext";

interface SuperAdminLayoutProps {
  children: ReactNode;
}

/** LIRA-412 US1 — the panel's tabs. Each has its own address, so the
 *  highlighted tab survives a reload or a bookmark (the URL drives it). */
const ADMIN_TABS: readonly {
  to: string;
  labelKey: "dashboard" | "analytics";
  icon: LucideIcon;
}[] = [
  { to: "/admin/tenants", labelKey: "dashboard", icon: LayoutDashboard },
  { to: "/admin/analytics", labelKey: "analytics", icon: Activity },
];

/** The shop app's sidebar link look (`shared/components/layouts/Sidebar.tsx`),
 *  copied as-is so the two realms read as one app. */
function navLinkClass({ isActive }: { isActive: boolean }): string {
  return clsx(
    "flex items-center gap-3 py-2.5 px-3 rounded-xl transition-all font-medium whitespace-nowrap w-full",
    isActive
      ? "bg-violet-600 text-white"
      : "text-slate-400 hover:bg-slate-800 hover:text-white",
  );
}

function AdminNavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation("admin");
  return (
    <>
      {ADMIN_TABS.map(({ to, labelKey, icon: Icon }) => (
        <NavLink key={to} to={to} end className={navLinkClass} onClick={onNavigate}>
          <Icon size={20} className="min-w-[20px]" />
          <span>{t(`layout.nav.${labelKey}`)}</span>
        </NavLink>
      ))}
    </>
  );
}

/**
 * Minimal standalone shell for the super-admin control plane — deliberately
 * NOT the POS `MainLayout` (its nav/drawer/sidebar are meaningless outside a
 * tenant context, and every one of its data widgets would 500 fail-closed
 * with no tenant in scope).
 *
 * LIRA-412: a sidebar with Dashboard (the tenants page) and Analytics. Below
 * `lg` the sidebar is hidden and a menu button in the header opens the same
 * links; following one closes the menu.
 */
export function SuperAdminLayout({ children }: SuperAdminLayoutProps) {
  const { t } = useTranslation("admin");
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);

  const handleLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-900">
      <header className="relative flex items-center justify-between px-6 py-4 bg-slate-800 border-b border-slate-700/50">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
            aria-label={
              menuOpen ? t("layout.nav.closeMenu") : t("layout.nav.openMenu")
            }
            className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-700 transition-colors"
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          <span className="text-lg font-bold text-white">
            {t("layout.title")}
          </span>
        </div>
        <button
          onClick={handleLogout}
          className="text-sm text-slate-300 hover:text-white px-3 py-1.5 rounded-lg border border-slate-600 hover:border-slate-500 transition-colors"
        >
          {t("layout.logout")}
        </button>
        {menuOpen && (
          <nav
            aria-label={t("layout.nav.menu")}
            className="lg:hidden absolute start-0 end-0 top-full z-50 p-3 space-y-1 bg-slate-900 border-b border-slate-700 shadow-lg"
          >
            <AdminNavLinks onNavigate={() => setMenuOpen(false)} />
          </nav>
        )}
      </header>
      <div className="flex-1 flex min-h-0">
        <aside className="hidden lg:flex w-56 shrink-0 flex-col bg-slate-900 border-e border-slate-700">
          <nav aria-label={t("layout.nav.sections")} className="p-3 space-y-1">
            <AdminNavLinks />
          </nav>
        </aside>
        <main className="flex-1 min-w-0 overflow-auto">{children}</main>
      </div>
    </div>
  );
}

export default SuperAdminLayout;
