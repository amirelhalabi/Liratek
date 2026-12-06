/** @jest-environment jsdom */
/**
 * LIRA-411 (T031) — the shop's Audit Log shows the support-access entries
 * in plain words instead of "SUPPORT KEY SWITCHED OFF", and the Action
 * filter offers the same words. An action with no label still reads as its
 * code with spaces (the old fallback). One row per day of use is written by
 * the server; here one SUPPORT_ACCESS_READ row stands for that day.
 * Written before the label map (rule 17).
 */
import { render, screen, waitFor } from "@testing-library/react";
import { SUPPORT_AUDIT_ACTIONS } from "@liratek/core";
import AuditLogViewer from "../AuditLogViewer";
import { auditActionLabel } from "../../auditConstants";
import { i18n, loadLanguage } from "@/i18n/setup";

jest.mock("../../../../../../packages/ui/src/utils/tableExport", () => ({
  exportToExcel: jest.fn(),
  exportToPdf: jest.fn(),
}));

const search = jest.fn();
// rule 25: ONE identity for the whole file.
const mockApi = { audit: { search } };
jest.mock("@liratek/ui", () => ({
  ...jest.requireActual("@liratek/ui"),
  useApi: () => mockApi,
}));

const EXPECTED: Record<string, string> = {
  [SUPPORT_AUDIT_ACTIONS.created]: "Support access turned on",
  [SUPPORT_AUDIT_ACTIONS.renewed]: "Support access extended",
  [SUPPORT_AUDIT_ACTIONS.revoked]: "Support access ended by LiraTek",
  [SUPPORT_AUDIT_ACTIONS.switchedOff]: "Support access switched off",
  [SUPPORT_AUDIT_ACTIONS.read]: "LiraTek support viewed data",
};

function row(id: number, action: string) {
  return {
    id,
    user_id: 1,
    username: "owner",
    role: "admin",
    action,
    entity_type: "settings",
    entity_id: null,
    summary: `row ${id}`,
    created_at: "2026-12-06 07:00:00",
  };
}

beforeEach(() => {
  search.mockReset();
  class IO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, { IntersectionObserver: IO });
});

describe("Audit Log — support access actions", () => {
  it("shows every support action in plain words, with a fallback for unknown actions", async () => {
    const actions = [...Object.values(SUPPORT_AUDIT_ACTIONS), "SOME_NEW_THING"];
    search.mockResolvedValue({
      success: true,
      rows: actions.map((a, i) => row(100 - i, a)),
    });
    render(
      <AuditLogViewer
        action=""
        entityType=""
        search=""
        from=""
        to=""
        limit={50}
      />,
    );
    await waitFor(() =>
      expect(screen.getByText("row 100")).toBeInTheDocument(),
    );
    for (const label of Object.values(EXPECTED)) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.queryByText(/SUPPORT KEY/)).not.toBeInTheDocument();
    expect(screen.queryByText("SUPPORT ACCESS READ")).not.toBeInTheDocument();
    expect(screen.getByText("SOME NEW THING")).toBeInTheDocument();
    // existing actions keep their old look
    expect(
      auditActionLabel("SETTINGS_CHANGE", i18n.getFixedT("en", "audit")),
    ).toBe("SETTINGS CHANGE");
  });

  it("every support action has an Arabic label too", async () => {
    await loadLanguage("ar");
    const ar = i18n.getFixedT("ar", "audit");
    for (const action of Object.values(SUPPORT_AUDIT_ACTIONS)) {
      const label = auditActionLabel(action, ar);
      expect(label).not.toBe(action.replace(/_/g, " "));
      expect(label).not.toBe(EXPECTED[action]);
    }
  });
});
