/** @jest-environment jsdom */
/**
 * LIRA-412 US1 — the superadmin panel has a sidebar with Dashboard and
 * Analytics. Each tab has its own address, the open one is highlighted (so a
 * reload or bookmark keeps it), and the sidebar is the shop app's own
 * (SidebarShell): same look, collapses to icons, remembered.
 */
import { render, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { SuperAdminLayout } from "../SuperAdminLayout";

const mockLogout = jest.fn();
const mockAuth = { logout: mockLogout };
jest.mock("@/features/auth/context/AuthContext", () => ({
  useAuth: () => mockAuth,
}));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/admin/tenants"
          element={
            <SuperAdminLayout>
              <p>tenants page</p>
            </SuperAdminLayout>
          }
        />
        <Route
          path="/admin/analytics"
          element={
            <SuperAdminLayout>
              <p>analytics page</p>
            </SuperAdminLayout>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("SuperAdminLayout sidebar", () => {
  it("shows Dashboard (selected) and Analytics on the tenants page", () => {
    renderAt("/admin/tenants");
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    const dashboard = within(nav).getByRole("link", { name: /Dashboard/ });
    const analytics = within(nav).getByRole("link", { name: /Analytics/ });
    expect(dashboard).toHaveAttribute("href", "/admin/tenants");
    expect(analytics).toHaveAttribute("href", "/admin/analytics");
    expect(dashboard).toHaveAttribute("aria-current", "page");
    expect(analytics).not.toHaveAttribute("aria-current");
    expect(screen.getByText("tenants page")).toBeInTheDocument();
  });

  it("highlights Analytics when its own address is opened", () => {
    renderAt("/admin/analytics");
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(
      within(nav).getByRole("link", { name: /Analytics/ }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(nav).getByRole("link", { name: /Dashboard/ }),
    ).not.toHaveAttribute("aria-current");
  });

  it("clicking Analytics navigates to it", () => {
    renderAt("/admin/tenants");
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    fireEvent.click(within(nav).getByRole("link", { name: /Analytics/ }));
    expect(screen.getByText("analytics page")).toBeInTheDocument();
  });

  it("uses the shop app's sidebar: title, collapse to icons, remembered", () => {
    localStorage.removeItem("sidebar_collapsed");
    const { unmount } = renderAt("/admin/tenants");
    expect(
      screen.getByRole("heading", { name: "LiraTek Admin" }),
    ).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(within(nav).getByText("Dashboard")).toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Collapse Sidebar"));
    // Collapsed: icons only, the name moves to the link's tooltip.
    expect(within(nav).queryByText("Dashboard")).not.toBeInTheDocument();
    expect(within(nav).getByTitle("Dashboard")).toBeInTheDocument();
    expect(localStorage.getItem("sidebar_collapsed")).toBe("true");

    unmount();
    renderAt("/admin/tenants");
    expect(screen.getByTitle("Expand Sidebar")).toBeInTheDocument();
    localStorage.removeItem("sidebar_collapsed");
  });
});
