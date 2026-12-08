/**
 * LIRA-415 T006 (guard, written first) — `verifyAccessToken`, the check
 * every /mcp request passes (contracts/mcp-tools.md).
 *
 * Mocked repository, user lookup and shop lookup; injected clock. Guards:
 * (a) unknown hash → invalid_token; (b) expired token → invalid_token;
 * (c) connection not `active` → invalid_token; (d) user no longer an active
 * admin → connection ended `admin_removed`; (e) shop not active → ended
 * `shop_inactive`; (f) idle more than 90 days → expired `idle_90_days`;
 * (g) valid → { connectionId, tenantId, userId, locale } and a touch.
 * Anything without the `ltc_` prefix (a JWT, a refresh token) is refused
 * before any lookup.
 */
import {
  ChatGptConnectionService,
  type ChatGptUserFacts,
} from "../ChatGptConnectionService.js";
import { hashToken } from "../chatgptTokenFormat.js";
import type {
  ChatGptAccessTokenRow,
  ChatGptConnectionRepository,
  ChatGptConnectionRow,
} from "../../repositories/ChatGptConnectionRepository.js";

const NOW = new Date("2026-12-08T10:00:00.000Z");
const TOKEN = "ltc_" + "1".repeat(64);

function tokenRow(over: Partial<ChatGptAccessTokenRow> = {}): ChatGptAccessTokenRow {
  return {
    id: 7,
    connection_id: 3,
    token_hash: hashToken(TOKEN),
    expires_at: "2026-12-08T10:30:00.000Z",
    created_at: "2026-12-08T09:30:00.000Z",
    updated_at: "2026-12-08T09:30:00.000Z",
    ...over,
  };
}

function connRow(over: Partial<ChatGptConnectionRow> = {}): ChatGptConnectionRow {
  return {
    id: 3,
    target_tenant_id: 5,
    user_id: 11,
    user_display_name: "owner",
    client_id: "ltcc_" + "a".repeat(32),
    status: "active",
    ended_reason: null,
    ended_at: null,
    ended_by_user_id: null,
    consent_locale: "ar",
    consented_at: "2026-12-01T10:00:00.000Z",
    last_used_at: "2026-12-07T10:00:00.000Z",
    refresh_token_hash: "b".repeat(64),
    refresh_previous_hash: null,
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

let token: ChatGptAccessTokenRow | null;
let conn: ChatGptConnectionRow | null;
let user: ChatGptUserFacts | null;
let shop: string | null;
const repo = {
  findAccessTokenByHash: jest.fn((_h: string) => token),
  findConnection: jest.fn((_id: number) => conn),
  endConnection: jest.fn(() => true),
  touchLastUsed: jest.fn(() => true),
  insertCall: jest.fn(() => 1),
};

function svc(): ChatGptConnectionService {
  return new ChatGptConnectionService({
    repo: repo as unknown as ChatGptConnectionRepository,
    userFacts: () => user,
    shopStatus: () => shop,
    now: () => NOW,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  token = tokenRow();
  conn = connRow();
  user = { role: "admin", isActive: true };
  shop = "active";
});

describe("ChatGptConnectionService.verifyAccessToken", () => {
  it("refuses anything without the ltc_ prefix before any lookup (JWT, refresh token)", () => {
    for (const t of ["eyJhbGciOiJIUzI1NiJ9.e30.sig", "ltr_" + "1".repeat(64), "", undefined]) {
      const r = svc().verifyAccessToken(t);
      expect(r).toMatchObject({ ok: false, reason: "invalid_token" });
    }
    expect(repo.findAccessTokenByHash).not.toHaveBeenCalled();
  });

  it("(a) refuses an unknown hash", () => {
    token = null;
    expect(svc().verifyAccessToken(TOKEN)).toMatchObject({
      ok: false,
      reason: "invalid_token",
      connectionId: null,
    });
    expect(repo.findAccessTokenByHash).toHaveBeenCalledWith(hashToken(TOKEN));
  });

  it("(b) refuses an expired token", () => {
    token = tokenRow({ expires_at: "2026-12-08T09:59:59.999Z" });
    expect(svc().verifyAccessToken(TOKEN)).toMatchObject({
      ok: false,
      reason: "invalid_token",
    });
  });

  it("(c) refuses a connection that is not active", () => {
    for (const status of ["disconnected", "ended", "expired"] as const) {
      conn = connRow({ status });
      expect(svc().verifyAccessToken(TOKEN)).toMatchObject({
        ok: false,
        reason: "invalid_token",
      });
    }
    expect(repo.endConnection).not.toHaveBeenCalled();
  });

  it("(d) ends the connection admin_removed when the user is no longer an active admin", () => {
    for (const u of [null, { role: "staff", isActive: true }, { role: "admin", isActive: false }]) {
      jest.clearAllMocks();
      user = u;
      expect(svc().verifyAccessToken(TOKEN)).toMatchObject({
        ok: false,
        reason: "not_admin",
        connectionId: 3,
        tenantId: 5,
      });
      expect(repo.endConnection).toHaveBeenCalledWith(3, "ended", "admin_removed", null, NOW.toISOString());
    }
  });

  it("(e) ends the connection shop_inactive when the shop is not active", () => {
    for (const s of ["suspended", "archived", null]) {
      jest.clearAllMocks();
      shop = s;
      expect(svc().verifyAccessToken(TOKEN)).toMatchObject({
        ok: false,
        reason: "shop_inactive",
      });
      expect(repo.endConnection).toHaveBeenCalledWith(3, "ended", "shop_inactive", null, NOW.toISOString());
    }
  });

  it("(f) expires the connection idle_90_days after more than 90 days unused", () => {
    conn = connRow({ last_used_at: "2026-09-09T09:59:59.000Z" }); // 90 days + 1 s
    expect(svc().verifyAccessToken(TOKEN)).toMatchObject({
      ok: false,
      reason: "idle_expired",
    });
    expect(repo.endConnection).toHaveBeenCalledWith(3, "expired", "idle_90_days", null, NOW.toISOString());
  });

  it("(f') idle is measured from consent when the connection was never used", () => {
    conn = connRow({ last_used_at: null, consented_at: "2026-08-01T00:00:00.000Z" });
    expect(svc().verifyAccessToken(TOKEN)).toMatchObject({ ok: false, reason: "idle_expired" });
  });

  it("(g) returns the connection's identity when valid, and touches last_used", () => {
    expect(svc().verifyAccessToken(TOKEN)).toEqual({
      ok: true,
      connectionId: 3,
      tenantId: 5,
      userId: 11,
      locale: "ar",
    });
    expect(repo.touchLastUsed).toHaveBeenCalledWith(3, NOW.toISOString());
    expect(repo.endConnection).not.toHaveBeenCalled();
  });

  it("a lookup that throws is refused, never thrown", () => {
    repo.findAccessTokenByHash.mockImplementationOnce(() => {
      throw new Error("db down");
    });
    expect(svc().verifyAccessToken(TOKEN)).toMatchObject({ ok: false, reason: "invalid_token" });
  });
});
