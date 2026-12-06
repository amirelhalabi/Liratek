import { useState } from "react";

/**
 * Sidebar collapsed or not, remembered across reloads. One hook for the shop
 * app (MainLayout) and the superadmin panel, so both behave the same.
 */
export function useSidebarCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem("sidebar_collapsed") === "true",
  );
  const toggle = () =>
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem("sidebar_collapsed", String(next));
      return next;
    });
  return [collapsed, toggle];
}
