/**
 * The auth-row cleanup timer: runs the core sweep with the current time,
 * logs counts, and never lets a failure escape the interval.
 */
const mockSweepAll = jest.fn();
const mockPruneCalls = jest.fn();
const mockChatGptPrune = jest.fn();

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock("@liratek/core", () => ({
  getAuthTokenCleanupService: () => ({ sweepAll: mockSweepAll }),
  // LIRA-411: support-key call records older than 90 days.
  getSupportKeyService: () => ({ pruneCalls: mockPruneCalls }),
  // LIRA-415: ChatGPT tokens, codes, call records and idle connections.
  getChatGptConnectionService: () => ({ prune: mockChatGptPrune }),
}));

import { logger } from "../../server.js";
import {
  AUTH_CLEANUP_BOOT_DELAY_MS,
  AUTH_CLEANUP_INTERVAL_MS,
  runAuthCleanupOnce,
  startAuthCleanupSweep,
  stopAuthCleanupSweep,
} from "../authCleanupSweep.js";

const EMPTY = {
  signinCodes: 0,
  ssoHandoffTokens: 0,
  passwordResetTokens: 0,
  emailVerificationTokens: 0,
  sweptDatabaseCount: 1,
  platformFailed: false,
  failedTenantIds: [] as number[],
};

describe("authCleanupSweep", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSweepAll.mockReturnValue(EMPTY);
    mockChatGptPrune.mockReturnValue({ expiredTokens: 0, oldCalls: 0, oldCodes: 0, idleConnections: 0 });
  });

  it("LIRA-415: runs the ChatGPT prune each tick and logs only when it removed something", () => {
    runAuthCleanupOnce();
    expect(mockChatGptPrune).toHaveBeenCalledTimes(1);
    expect(logger.info).not.toHaveBeenCalledWith(expect.anything(), "chatgpt connection cleanup completed");
    mockChatGptPrune.mockReturnValue({ expiredTokens: 2, oldCalls: 0, oldCodes: 0, idleConnections: 1 });
    runAuthCleanupOnce();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ expiredTokens: 2, idleConnections: 1 }),
      "chatgpt connection cleanup completed",
    );
  });

  it("LIRA-415: a failing ChatGPT prune is logged, never thrown", () => {
    mockChatGptPrune.mockImplementation(() => {
      throw new Error("locked");
    });
    expect(() => runAuthCleanupOnce()).not.toThrow();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.any(Error) }),
      "chatgpt connection cleanup failed",
    );
  });

  afterEach(() => {
    stopAuthCleanupSweep();
    jest.useRealTimers();
  });

  it("passes the current time as an ISO string and logs counts at info", () => {
    mockSweepAll.mockReturnValue({ ...EMPTY, signinCodes: 3, passwordResetTokens: 2 });
    runAuthCleanupOnce();

    const [now] = mockSweepAll.mock.calls[0] as [string];
    expect(new Date(now).toISOString()).toBe(now);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ signinCodes: 3, passwordResetTokens: 2 }),
      "auth token cleanup completed",
    );
  });

  it("stays quiet when nothing was deleted and nothing failed", () => {
    runAuthCleanupOnce();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("logs when a database failed even if nothing was deleted", () => {
    mockSweepAll.mockReturnValue({ ...EMPTY, failedTenantIds: [9] });
    runAuthCleanupOnce();
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it("never throws: a failing sweep is logged as an error", () => {
    mockSweepAll.mockImplementation(() => {
      throw new Error("db gone");
    });
    expect(() => runAuthCleanupOnce()).not.toThrow();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.any(Error) }),
      "auth token cleanup failed",
    );
  });

  it("runs once shortly after boot, then hourly; stop clears both timers", () => {
    jest.useFakeTimers();
    expect(AUTH_CLEANUP_INTERVAL_MS).toBe(60 * 60 * 1000);

    startAuthCleanupSweep();
    expect(mockSweepAll).not.toHaveBeenCalled();

    jest.advanceTimersByTime(AUTH_CLEANUP_BOOT_DELAY_MS);
    expect(mockSweepAll).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(AUTH_CLEANUP_INTERVAL_MS);
    expect(mockSweepAll).toHaveBeenCalledTimes(2);

    stopAuthCleanupSweep();
    jest.advanceTimersByTime(3 * AUTH_CLEANUP_INTERVAL_MS);
    expect(mockSweepAll).toHaveBeenCalledTimes(2);
  });

  it("LIRA-411: prunes old support-key call records on every run, logging only when it deleted some", () => {
    mockPruneCalls.mockReturnValue(0);
    runAuthCleanupOnce();
    expect(mockPruneCalls).toHaveBeenCalledTimes(1);
    expect(logger.info).not.toHaveBeenCalled();
    mockPruneCalls.mockReturnValue(4);
    runAuthCleanupOnce();
    expect(logger.info).toHaveBeenCalledWith({ deleted: 4 }, "support key call cleanup completed");
  });

  it("LIRA-411: a failing support-call prune never stops the auth cleanup", () => {
    mockPruneCalls.mockImplementation(() => {
      throw new Error("locked");
    });
    expect(() => runAuthCleanupOnce()).not.toThrow();
    expect(mockSweepAll).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.any(Error) }),
      "support key call cleanup failed",
    );
  });

  it("stopping before the boot run fires cancels it too", () => {
    jest.useFakeTimers();
    startAuthCleanupSweep();
    stopAuthCleanupSweep();
    jest.advanceTimersByTime(AUTH_CLEANUP_BOOT_DELAY_MS + AUTH_CLEANUP_INTERVAL_MS);
    expect(mockSweepAll).not.toHaveBeenCalled();
  });
});
