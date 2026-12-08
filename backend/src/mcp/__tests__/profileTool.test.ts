/**
 * LIRA-415 T030 — `get_shop_profile` through the real call wrapper. Not
 * proven failing-first: written with the tool. The assembly itself (platform
 * shop name, shop-file username, opaque id) is proven on real SQLite in
 * core's `ChatGptToolService.profile.test.ts`.
 */
import { jest } from "@jest/globals";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { ChatGptToolService, getCurrentTenantId, type RecordChatGptCallInput } from "@liratek/core";
import { CHATGPT_TOOLS, runChatGptTool, toolDescriptor } from "../server.js";
import type { ChatGptRequestContext } from "../auth.js";

const CONN: ChatGptRequestContext = { connectionId: 3, tenantId: 5, userId: 11, locale: "en" };

afterEach(() => jest.restoreAllMocks());

const tool = () => CHATGPT_TOOLS.find((t) => t.name === "get_shop_profile")!;

describe("get_shop_profile", () => {
  it("is published with _meta openai/profile and an empty input", () => {
    const d = toolDescriptor(tool());
    expect(d._meta).toEqual({ "openai/profile": true });
    expect(d.inputSchema).toMatchObject({ type: "object" });
    expect(Object.keys((d.outputSchema.properties ?? {}) as object).sort()).toEqual(["id", "name", "nickname"]);
  });

  it("answers id/name/nickname from ChatGptToolService, inside the connection's shop scope", async () => {
    let seenTenant: number | null = null;
    const profile = jest.spyOn(ChatGptToolService.prototype, "profile").mockImplementation((caller) => {
      seenTenant = getCurrentTenantId();
      expect(caller).toEqual({ connectionId: 3, tenantId: 5, userId: 11 });
      return { id: "ltp_" + "a".repeat(32), name: "Cedar Mobile", nickname: "owner" };
    });
    const rows: RecordChatGptCallInput[] = [];
    const res = await runChatGptTool(tool(), {}, undefined, CONN, { record: (r) => void rows.push(r) });
    expect(profile).toHaveBeenCalledTimes(1);
    expect(seenTenant).toBe(5);
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toEqual({ id: "ltp_" + "a".repeat(32), name: "Cedar Mobile", nickname: "owner" });
    expect(JSON.stringify(res)).not.toMatch(/@|email/i);
    expect(rows).toEqual([expect.objectContaining({ tool: "get_shop_profile", outcome: "answered", connectionId: 3 })]);
  });

  it("an extra field from the service never reaches ChatGPT (output schema strips it)", async () => {
    jest.spyOn(ChatGptToolService.prototype, "profile").mockReturnValue({
      id: "ltp_x",
      name: "S",
      nickname: "u",
      email: "owner@example.com",
    } as never);
    const res = await runChatGptTool(tool(), {}, undefined, CONN, { record: () => undefined });
    expect(res.structuredContent).toEqual({ id: "ltp_x", name: "S", nickname: "u" });
  });
});
