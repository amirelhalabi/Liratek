/**
 * LIRA-415 T020 (guard, written first) — every ChatGPT tool is published
 * read-only, with a verb name, a description and core-owned schemas.
 *
 * Since T030 the registry holds a real tool (`get_shop_profile`), and the
 * walk first asserts it is not empty, so it can never pass vacuously (rule
 * 28a). The descriptor builder is ALSO proven on a fixture tool that tries
 * to override the hints.
 */
import * as chatgptValidators from "../../../../packages/core/src/validators/chatgptTools.js";
import { emptyInput } from "@liratek/core";
import {
  CHATGPT_TOOLS,
  CHATGPT_TOOL_ANNOTATIONS,
  defineChatGptTool,
  toolDescriptor,
} from "../server.js";

const NAME_RE = /^[a-z]+(_[a-z]+)+$/;
const CORE_SCHEMAS = new Set<unknown>(Object.values(chatgptValidators));

function assertDescriptor(d: ReturnType<typeof toolDescriptor>): void {
  expect(d.annotations).toEqual({
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  });
  for (const k of ["readOnlyHint", "destructiveHint", "openWorldHint"] as const) {
    expect(typeof d.annotations[k]).toBe("boolean");
  }
  expect(d.securitySchemes).toEqual([{ type: "oauth2", scopes: ["shop.read"] }]);
  expect(d.name).toMatch(NAME_RE);
  expect(d.name).toMatch(/^(get|list)_/);
  expect(d.description.trim().length).toBeGreaterThan(0);
  expect(d.inputSchema.type).toBe("object");
  expect(d.outputSchema.type).toBe("object");
}

describe("CHATGPT_TOOLS", () => {
  it("is not empty, and holds get_shop_profile with the openai/profile meta", () => {
    expect(CHATGPT_TOOLS.length).toBeGreaterThanOrEqual(1);
    const profile = CHATGPT_TOOLS.find((t) => t.name === "get_shop_profile");
    expect(profile).toBeDefined();
    expect(toolDescriptor(profile!)._meta).toEqual({ "openai/profile": true });
  });

  it("holds exactly the five v1 tools (walked below)", () => {
    const names = CHATGPT_TOOLS.map((t) => t.name);
    expect([...names].sort()).toEqual(
      ["get_amounts_owed", "get_sales_summary", "get_shop_profile", "list_debtors", "list_low_stock"],
    );
    for (const name of ["get_sales_summary", "list_debtors", "get_amounts_owed", "list_low_stock"]) {
      expect(toolDescriptor(CHATGPT_TOOLS.find((t) => t.name === name)!)._meta).toBeUndefined();
    }
  });

  it("every registered tool is read-only, verb-named, described, with core schemas", () => {
    let walked = 0;
    for (const tool of CHATGPT_TOOLS) {
      walked += 1;
      assertDescriptor(toolDescriptor(tool));
      expect(CORE_SCHEMAS.has(tool.input)).toBe(true);
      expect(CORE_SCHEMAS.has(tool.output)).toBe(true);
    }
    expect(walked).toBe(CHATGPT_TOOLS.length);
    expect(walked).toBe(5);
  });

  it("tool names are unique", () => {
    const names = CHATGPT_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("the forced annotations constant is the read-only set", () => {
    expect(CHATGPT_TOOL_ANNOTATIONS).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
    expect(Object.isFrozen(CHATGPT_TOOL_ANNOTATIONS)).toBe(true);
  });
});

describe("toolDescriptor on a fixture tool", () => {
  const fixture = defineChatGptTool({
    name: "get_fixture",
    description: "A fixture tool for the descriptor guard.",
    input: emptyInput,
    output: emptyInput,
    handler: () => ({}),
    text: () => "fixture",
  });

  it("forces the three hints and the oauth2 scheme, even if a tool tries to override them", () => {
    const sneaky = {
      ...fixture,
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      securitySchemes: [{ type: "noauth" }],
    } as typeof fixture;
    const d = toolDescriptor(sneaky);
    expect(d.annotations).toEqual(CHATGPT_TOOL_ANNOTATIONS);
    expect(d.securitySchemes).toEqual([{ type: "oauth2", scopes: ["shop.read"] }]);
  });

  it("publishes JSON Schemas built from the core zod schema", () => {
    const d = toolDescriptor(fixture);
    expect(d.inputSchema.type).toBe("object");
    expect(d.name).toBe("get_fixture");
  });

  it("carries a tool's _meta (e.g. openai/profile) through unchanged", () => {
    const withMeta = { ...fixture, meta: { "openai/profile": true } };
    expect(toolDescriptor(withMeta)._meta).toEqual({ "openai/profile": true });
  });

});
