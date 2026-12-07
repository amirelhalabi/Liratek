/**
 * The sidebar's frame, shared by the shop app (`Sidebar.tsx`) and the
 * superadmin panel (`SuperAdminLayout.tsx`) so both look and behave the
 * same: full height, a title row with the collapse toggle, a scrolling link
 * list whose scrollbar only shows while the pointer is over it, and the
 * version at the bottom. The links themselves are the caller's — the shop's
 * come from its modules, which the superadmin (no shop) does not have.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import clsx from "clsx";
import { useTranslation } from "react-i18next";
import { PanelLeft, PanelLeftClose, Star, type LucideIcon } from "lucide-react";
import { DirIcon } from "@liratek/ui/components/ui/DirIcon";

interface SidebarShellProps {
  isCollapsed: boolean;
  toggleSidebar: () => void;
  /** Shown in the title row while expanded. */
  title: string;
  /** Accessible name of the link list. */
  navLabel?: string;
  /** Reopens "What's new"; omitted -> the version is plain text. */
  onOpenWhatsNew?: () => void;
  /** LIRA-414 — opens the Google review page; omitted -> no "Rate LiraTek" link. */
  onRate?: () => void;
  children: ReactNode;
}

export function SidebarShell({
  isCollapsed,
  toggleSidebar,
  title,
  navLabel,
  onOpenWhatsNew,
  onRate,
  children,
}: SidebarShellProps) {
  const { t } = useTranslation("layout");
  // No scrollbar (and no space for one) at rest; shown while the pointer is
  // over the list. Driven by state rather than CSS :hover, which Chrome does
  // not reliably repaint on a scrollbar (it stuck after a drag).
  const navRef = useRef<HTMLElement>(null);
  const [showScrollbar, setShowScrollbar] = useState(false);
  useEffect(() => {
    if (!showScrollbar) return;
    const onUp = (e: PointerEvent) => {
      const nav = navRef.current;
      if (nav && !nav.contains(e.target as Node)) setShowScrollbar(false);
    };
    window.addEventListener("pointerup", onUp);
    return () => window.removeEventListener("pointerup", onUp);
  }, [showScrollbar]);

  return (
    <aside
      className={clsx(
        "bg-slate-900 border-e border-slate-700 flex flex-col transition-all duration-300 ease-in-out",
        isCollapsed ? "w-15" : "w-64",
      )}
    >
      <div
        className={clsx(
          "h-12 flex items-center border-b border-slate-700",
          isCollapsed ? "justify-center px-1" : "justify-between px-4",
        )}
      >
        {!isCollapsed && (
          <h1 className="text-xl font-bold bg-gradient-to-r from-violet-400 to-indigo-400 bg-clip-text text-transparent whitespace-nowrap overflow-hidden">
            {title}
          </h1>
        )}
        <button
          onClick={toggleSidebar}
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          title={
            isCollapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")
          }
        >
          {isCollapsed ? (
            <DirIcon icon={PanelLeft} width={20} height={20} />
          ) : (
            <DirIcon icon={PanelLeftClose} width={20} height={20} />
          )}
        </button>
      </div>

      <nav
        ref={navRef}
        aria-label={navLabel}
        onPointerEnter={() => setShowScrollbar(true)}
        onPointerLeave={(e) => {
          // While the bar is being dragged the pointer is captured; hide it
          // on release instead (window listener above).
          if (e.buttons === 0) setShowScrollbar(false);
        }}
        className={clsx(
          "flex-1 p-3 overflow-y-auto overflow-x-hidden sidebar-scroll",
          showScrollbar && "sidebar-scroll--visible",
        )}
      >
        {children}
      </nav>

      <div
        className={clsx(
          "p-1 border-t border-slate-700 text-xs text-slate-500 overflow-hidden flex items-center justify-center",
          isCollapsed ? "flex-col gap-1" : "gap-3",
        )}
      >
        {onOpenWhatsNew ? (
          <button
            type="button"
            onClick={onOpenWhatsNew}
            aria-label={t("nav.whatsNew")}
            title={t("nav.whatsNew")}
            className="hover:text-violet-400 transition-colors"
          >
            v{__APP_VERSION__}
          </button>
        ) : (
          <p>v{__APP_VERSION__}</p>
        )}
        {onRate && (
          <>
            {!isCollapsed && (
              <span aria-hidden="true" className="text-slate-700">
                ·
              </span>
            )}
            <button
              type="button"
              onClick={onRate}
              aria-label={t("nav.rateLiraTek")}
              title={t("nav.rateLiraTek")}
              className="flex items-center gap-1 whitespace-nowrap text-slate-400 hover:text-violet-400 transition-colors"
            >
              <Star size={12} fill="currentColor" />
              {!isCollapsed && t("nav.rateLiraTek")}
            </button>
          </>
        )}
      </div>
    </aside>
  );
}

/** One plain sidebar link, in the shop sidebar's look (e.g. its Warranty link). */
export function SidebarLink({
  to,
  icon: Icon,
  label,
  isCollapsed,
  end,
}: {
  to: string;
  icon: LucideIcon;
  label: string;
  isCollapsed: boolean;
  end?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end ?? false}
      className={({ isActive }) =>
        clsx(
          "flex items-center gap-3 py-2.5 rounded-xl transition-all font-medium whitespace-nowrap w-full",
          isActive
            ? "bg-violet-600 text-white shadow-lg shadow-violet-900/20"
            : "text-slate-400 hover:bg-slate-800 hover:text-white",
          isCollapsed ? "justify-center px-1" : "px-3",
        )
      }
      title={isCollapsed ? label : undefined}
    >
      <Icon size={20} className="min-w-[20px]" />
      {!isCollapsed && (
        <span className="opacity-100 transition-opacity duration-200">
          {label}
        </span>
      )}
    </NavLink>
  );
}
