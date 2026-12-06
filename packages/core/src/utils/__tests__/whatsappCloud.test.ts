/**
 * The one WhatsApp Cloud API call: a template with body parameters (health
 * alerts), the shop's plain text, and failures returned, never thrown.
 */
import { postWhatsAppCloud } from "../whatsappCloud";

const creds = { accessToken: "tok", phoneNumberId: "123" };

function okFetch() {
  return jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ messages: [{ id: "wamid.9" }] }),
  })) as unknown as jest.Mock & typeof fetch;
}

describe("postWhatsAppCloud", () => {
  it("sends a template with its body parameters to the international number", async () => {
    const f = okFetch();
    const r = await postWhatsAppCloud(
      creds,
      "81077357",
      { type: "template", name: "health_alert", languageCode: "en", bodyParams: ["Backups: Healthy → Problem"] },
      f,
    );
    expect(r).toEqual({ success: true, messageId: "wamid.9" });
    const [url, init] = f.mock.calls[0] as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe("https://graph.facebook.com/v21.0/123/messages");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: "whatsapp",
      to: "96181077357",
      type: "template",
      template: {
        name: "health_alert",
        language: { code: "en" },
        components: [{ type: "body", parameters: [{ type: "text", text: "Backups: Healthy → Problem" }] }],
      },
    });
  });

  it("a template without parameters has no components (hello_world)", async () => {
    const f = okFetch();
    await postWhatsAppCloud(creds, "81077357", { type: "template", name: "hello_world", languageCode: "en_US" }, f);
    const body = JSON.parse((f.mock.calls[0] as [string, { body: string }])[1].body);
    expect(body.template).toEqual({ name: "hello_world", language: { code: "en_US" } });
  });

  it("returns Meta's error text instead of throwing", async () => {
    const f = jest.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: { message: "Error validating access token" } }),
    })) as unknown as typeof fetch;
    expect(await postWhatsAppCloud(creds, "81077357", { type: "text", text: "x" }, f)).toEqual({
      success: false,
      error: "Error validating access token",
    });
  });

  it("returns a network failure instead of throwing", async () => {
    const f = jest.fn(async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    expect(await postWhatsAppCloud(creds, "81077357", { type: "text", text: "x" }, f)).toEqual({
      success: false,
      error: "Network error: ECONNRESET",
    });
  });
});
