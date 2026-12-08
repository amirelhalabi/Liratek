/**
 * LIRA-415 T014 — `recordCall` and `prune` (not proven failing-first:
 * written with the service).
 *
 * - a subject is kept only when it is a day or `client:<id>`; anything else
 *   (a name, prompt text) is stored as null;
 * - a failing insert never throws into the request;
 * - prune passes the 90-day / 1-day cut-offs from the injected clock.
 */
import { ChatGptConnectionService } from "../ChatGptConnectionService.js";
import type { ChatGptConnectionRepository } from "../../repositories/ChatGptConnectionRepository.js";

const NOW = new Date("2026-12-08T10:00:00.000Z");
const repo = {
  insertCall: jest.fn(() => 1),
  pruneExpiredTokens: jest.fn(() => 2),
  pruneCallsOlderThan: jest.fn(() => 3),
  pruneCodesExpiredBefore: jest.fn(() => 4),
  expireIdleConnections: jest.fn(() => 5),
};
const svc = () =>
  new ChatGptConnectionService({
    repo: repo as unknown as ChatGptConnectionRepository,
    userFacts: () => null,
    shopStatus: () => null,
    now: () => NOW,
  });

beforeEach(() => jest.clearAllMocks());

describe("recordCall", () => {
  const base = { connectionId: 3, tenantId: 5, tool: "list_debtors", outcome: "answered" as const, reason: null, durationMs: 12.6 };

  it("keeps a day or a client id as the subject", () => {
    svc().recordCall({ ...base, subject: "2026-12-08" });
    svc().recordCall({ ...base, subject: "client:42" });
    expect(repo.insertCall.mock.calls.map((c) => (c as unknown as [{ subject: string }])[0].subject)).toEqual([
      "2026-12-08",
      "client:42",
    ]);
    expect(repo.insertCall).toHaveBeenCalledWith(
      expect.objectContaining({ durationMs: 13, now: NOW.toISOString(), targetTenantId: 5 }),
    );
  });

  it("never stores a name or free text as the subject", () => {
    svc().recordCall({ ...base, subject: "Ahmad Khalil" });
    svc().recordCall({ ...base, subject: "how much does Ahmad owe" });
    for (const c of repo.insertCall.mock.calls) {
      expect((c as unknown as [{ subject: string | null }])[0].subject).toBeNull();
    }
  });

  it("swallows a failed insert", () => {
    repo.insertCall.mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    expect(() => svc().recordCall({ ...base, subject: null })).not.toThrow();
  });
});

describe("prune", () => {
  it("uses the injected clock for every cut-off", () => {
    expect(svc().prune()).toEqual({ expiredTokens: 2, oldCalls: 3, oldCodes: 4, idleConnections: 5 });
    expect(repo.pruneExpiredTokens).toHaveBeenCalledWith(NOW.toISOString());
    expect(repo.pruneCallsOlderThan).toHaveBeenCalledWith("2026-09-09T10:00:00.000Z");
    expect(repo.pruneCodesExpiredBefore).toHaveBeenCalledWith("2026-12-07T10:00:00.000Z");
    expect(repo.expireIdleConnections).toHaveBeenCalledWith("2026-09-09T10:00:00.000Z", NOW.toISOString());
  });
});
