/** @jest-environment jsdom */
/**
 * LIRA-411 T023 — the Tenants list shows each shop's support access at a
 * glance ("On until <date>", or its status), read from the row's
 * `supportAccess` summary, and the row's Support button opens that shop's
 * Support access window. The window (which fetches) mounts only when opened.
 */
import { render, screen, fireEvent, within } from "@testing-library/react";
import type { AdminTenant } from "@/api/backendApi";

const tenantsQuery = {
  data: [] as AdminTenant[],
  isLoading: false,
  isError: false,
  error: null,
  refetch: jest.fn(),
  isFetching: false,
};
const idleMutation = { mutateAsync: jest.fn(), isPending: false };
jest.mock("../../../hooks/useTenants", () => ({
  useTenantsQuery: () => tenantsQuery,
  useCreateTenantMutation: () => idleMutation,
  useUpdateTenantMutation: () => idleMutation,
  useImpersonateTenantMutation: () => idleMutation,
}));
const subsQuery = { data: { subscriptions: [], sellableModules: [] } };
jest.mock("../../../hooks/useSubscriptions", () => ({
  useSubscriptionsQuery: () => subsQuery,
}));
const invitationsQuery = {
  data: { emailConfigured: true, invitations: [] },
  isLoading: false,
  isError: false,
  error: null,
};
jest.mock("../../../hooks/useSignupInvitations", () => ({
  useSignupInvitationsQuery: () => invitationsQuery,
  useRevokeSignupInvitationMutation: () => idleMutation,
  useCreateSignupInvitationMutation: () => idleMutation,
}));
jest.mock("../../../components/PlanModal", () => ({ PlanModal: () => null }));
jest.mock("../../../components/DeleteTenantModal", () => ({
  DeleteTenantModal: () => null,
}));
// LIRA-412: the health banner has its own test (HealthAttentionBanner.test.tsx).
jest.mock("../../../components/HealthAttentionBanner", () => ({
  HealthAttentionBanner: () => null,
}));
jest.mock("@liratek/ui", () => ({ ConfirmModal: () => null }));
const mockPanel = jest.fn();
jest.mock("../SupportAccessPanel", () => {
  const actual = jest.requireActual("../SupportAccessPanel");
  return {
    ...actual,
    SupportAccessPanel: (props: { tenant: { id: number; name: string } }) => {
      mockPanel(props);
      return <div data-testid="support-panel">{props.tenant.name}</div>;
    },
  };
});

import TenantsPage from "../index";

function tenant(id: number, over: Partial<AdminTenant> = {}): AdminTenant {
  return {
    id,
    name: `Shop ${id}`,
    slug: `shop${id}`,
    status: "active",
    contact_name: null,
    contact_phone: null,
    notes: null,
    user_count: 1,
    last_activity: null,
    created_at: "2026-10-19 09:00:00",
    ...over,
  };
}

function rowOf(name: string): HTMLElement {
  return screen.getByText(name).closest("tr")!;
}

beforeEach(() => {
  jest.clearAllMocks();
  tenantsQuery.data = [
    tenant(2, {
      supportAccess: { status: "active", expiresAt: "2027-01-05T10:00:00.000Z" },
    }),
    tenant(3, { supportAccess: { status: "switched_off", expiresAt: null } }),
    tenant(4),
  ];
});

describe("Tenants list — support access", () => {
  it("an active key reads 'On until <date>'", () => {
    render(<TenantsPage />);
    expect(rowOf("Shop 2").textContent).toMatch(/On until .*2027/);
  });

  it("other states show their badge; a row without a summary reads Off", () => {
    render(<TenantsPage />);
    expect(rowOf("Shop 3")).toHaveTextContent("Switched off by shop");
    expect(rowOf("Shop 4")).toHaveTextContent("Off");
  });

  it("the Support button opens that shop's window, which is not mounted before", () => {
    render(<TenantsPage />);
    expect(screen.queryByTestId("support-panel")).toBeNull();
    expect(mockPanel).not.toHaveBeenCalled();
    fireEvent.click(within(rowOf("Shop 3")).getByRole("button", { name: "Support" }));
    expect(screen.getByTestId("support-panel")).toHaveTextContent("Shop 3");
    expect(mockPanel.mock.calls[0][0].tenant).toMatchObject({ id: 3, name: "Shop 3" });
  });
});
