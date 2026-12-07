import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Activity,
  KeyRound,
  LayoutDashboard,
  type LucideIcon,
} from "lucide-react";
import {
  SidebarLink,
  SidebarShell,
} from "@/shared/components/layouts/SidebarShell";
import { useSidebarCollapsed } from "@/shared/hooks/useSidebarCollapsed";
import { useAuth } from "@/features/auth/context/AuthContext";

interface SuperAdminLayoutProps {
  children: ReactNode;
}

/** LIRA-412 US1 — the panel's tabs. Each has its own address, so the
 *  highlighted tab survives a reload or a bookmark (the URL drives it). */
const ADMIN_TABS: readonly {
  to: string;
  labelKey: "dashboard" | "analytics" | "account";
  icon: LucideIcon;
}[] = [
  { to: "/admin/tenants", labelKey: "dashboard", icon: LayoutDashboard },
  { to: "/admin/analytics", labelKey: "analytics", icon: Activity },
  { to: "/admin/account", labelKey: "account", icon: KeyRound },
];

/**
 * Standalone shell for the super-admin control plane — NOT the POS
 * `MainLayout` (its top bar and data widgets need a shop and would fail
 * closed with no tenant in scope). The sidebar IS the shop app's own frame
 * (`SidebarShell`), so both realms look and behave the same: full height,
 * collapses to icons, remembered across reloads. Only the links differ.
 */
export function SuperAdminLayout({ children }: SuperAdminLayoutProps) {
  const { t } = useTranslation("admin");
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [isCollapsed, toggleSidebar] = useSidebarCollapsed();

  const handleLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  return (
    <div className="flex h-screen bg-slate-900 text-white overflow-hidden">
      <SidebarShell
        isCollapsed={isCollapsed}
        toggleSidebar={toggleSidebar}
        title={t("layout.title")}
        navLabel={t("layout.nav.sections")}
      >
        {ADMIN_TABS.map(({ to, labelKey, icon }) => (
          <SidebarLink
            key={to}
            to={to}
            end
            icon={icon}
            label={t(`layout.nav.${labelKey}`)}
            isCollapsed={isCollapsed}
          />
        ))}
      </SidebarShell>
      <div className="flex-1 flex flex-col overflow-hidden">
        <header className="h-12 shrink-0 flex items-center justify-end px-6 bg-slate-900 border-b border-slate-700">
          <button
            onClick={handleLogout}
            className="text-sm text-slate-300 hover:text-white px-3 py-1.5 rounded-lg border border-slate-600 hover:border-slate-500 transition-colors"
          >
            {t("layout.logout")}
          </button>
        </header>
        <main className="flex-1 min-w-0 overflow-auto bg-slate-950">
          {children}
        </main>
      </div>
    </div>
  );
}

export default SuperAdminLayout;
