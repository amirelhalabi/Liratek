/**
 * Superadmin phone alerts (WhatsApp) — the backend half: settings from the
 * environment (all or nothing), one combined message per round through the
 * template, a failed send kept for the next round, "Send test alert", and
 * the status line the Analytics page shows (never the token, only the
 * number's last digits).
 */
import { jest } from "@jest/globals";
import type { HealthAlertSample, WhatsAppPayload, WhatsAppResult } from "@liratek/core";

jest.mock("../../server.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { createHealthAlerter, readHealthAlertConfig } from "../alerts";

const FULL_ENV = {
  HEALTH_ALERT_WHATSAPP_TOKEN: "tok",
  HEALTH_ALERT_WHATSAPP_PHONE_NUMBER_ID: "123",
  HEALTH_ALERT_WHATSAPP_TO: "81077357",
  HEALTH_ALERT_WHATSAPP_TEMPLATE: "health_alert",
};

describe("readHealthAlertConfig", () => {
  it("off when nothing is set", () => {
    expect(readHealthAlertConfig({})).toEqual({ state: "off" });
  });

  it("partial names what is missing (never a value)", () => {
    expect(readHealthAlertConfig({ HEALTH_ALERT_WHATSAPP_TOKEN: "tok" })).toEqual({
      state: "partial",
      missing: [
        "HEALTH_ALERT_WHATSAPP_PHONE_NUMBER_ID",
        "HEALTH_ALERT_WHATSAPP_TO",
        "HEALTH_ALERT_WHATSAPP_TEMPLATE",
      ],
    });
  });

  it("on with every value; language defaults to en", () => {
    expect(readHealthAlertConfig(FULL_ENV)).toEqual({
      state: "on",
      creds: { accessToken: "tok", phoneNumberId: "123" },
      to: "81077357",
      template: "health_alert",
      languageCode: "en",
    });
    expect(readHealthAlertConfig({ ...FULL_ENV, HEALTH_ALERT_WHATSAPP_TEMPLATE_LANG: "en_US" })).toMatchObject({
      languageCode: "en_US",
    });
  });
});

type Send = (to: string, payload: WhatsAppPayload) => Promise<WhatsAppResult>;

function setup(env: Record<string, string> = FULL_ENV, result: WhatsAppResult = { success: true, messageId: "m1" }) {
  const history: Record<string, HealthAlertSample[]> = {};
  const sends: Array<{ to: string; payload: WhatsAppPayload }> = [];
  let answer = result;
  let now = 0;
  const send = jest.fn<Send>(async (to, payload) => {
    sends.push({ to, payload });
    return answer;
  });
  const alerter = createHealthAlerter({
    env: () => env,
    samples: (id) => history[id] ?? [],
    send: (_creds, to, payload) => send(to, payload),
    nowMs: () => now,
  });
  const push = (id: string, status: HealthAlertSample["status"], summary = `${id} ${status}`) => {
    (history[id] ??= []).unshift({ status, trigger: "schedule", sampleCount: 1, summary });
  };
  return {
    alerter,
    sends,
    push,
    tick: () => (now += 5 * 60_000),
    setAnswer: (r: WhatsAppResult) => (answer = r),
  };
}

describe("health alerter", () => {
  it("sends nothing while all is the same", async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      t.push("app", "green");
      t.tick();
      await t.alerter.afterRound(["app"]);
    }
    expect(t.sends).toEqual([]);
  });

  it("one message per round for every confirmed change, through the template", async () => {
    const t = setup();
    for (const st of ["green", "green", "red", "red"] as const) {
      t.push("app", st, st === "red" ? "Down — HTTP 502" : "Up");
      t.push("backups", st === "red" ? "amber" : "green", "Backups 40 min behind");
      t.tick();
      await t.alerter.afterRound(["app", "backups"]);
    }
    expect(t.sends).toEqual([
      {
        to: "81077357",
        payload: {
          type: "template",
          name: "health_alert",
          languageCode: "en",
          bodyParams: [
            "LiraTek app: Healthy → Problem — Down — HTTP 502 | Backups: Healthy → Warning — Backups 40 min behind",
          ],
        },
      },
    ]);
    expect(t.alerter.status()).toMatchObject({
      state: "on",
      toLast4: "7357",
      lastSend: { kind: "alert", ok: true, error: null },
    });
  });

  it("a failed send is shown and tried again next round", async () => {
    const t = setup(FULL_ENV, { success: false, error: "Template not approved" });
    for (const st of ["green", "green", "red", "red"] as const) {
      t.push("app", st);
      t.tick();
      await t.alerter.afterRound(["app"]);
    }
    expect(t.sends).toHaveLength(1);
    expect(t.alerter.status().lastSend).toMatchObject({ ok: false, error: "Template not approved" });

    t.setAnswer({ success: true });
    t.push("app", "red");
    t.tick();
    await t.alerter.afterRound(["app"]);
    expect(t.sends).toHaveLength(2);
    t.push("app", "red");
    t.tick();
    await t.alerter.afterRound(["app"]);
    expect(t.sends).toHaveLength(2);
  });

  it("does nothing when alerts are not set up", async () => {
    const t = setup({});
    for (const st of ["green", "green", "red", "red"] as const) {
      t.push("app", st);
      t.tick();
      await t.alerter.afterRound(["app"]);
    }
    expect(t.sends).toEqual([]);
    expect(t.alerter.status()).toEqual({ state: "off", missing: [], toLast4: null, template: null, lastSend: null });
  });

  it("Send test alert goes through the same template", async () => {
    const t = setup();
    const r = await t.alerter.sendTest();
    expect(r).toEqual({ success: true, messageId: "m1" });
    expect(t.sends[0]!.payload).toMatchObject({
      type: "template",
      name: "health_alert",
      bodyParams: ["Test alert from LiraTek Analytics — phone alerts work"],
    });
    expect(t.alerter.status().lastSend).toMatchObject({ kind: "test", ok: true });
  });

  it("Meta's hello_world template is a delivery check only: sent without parameters", async () => {
    const t = setup({ ...FULL_ENV, HEALTH_ALERT_WHATSAPP_TEMPLATE: "hello_world", HEALTH_ALERT_WHATSAPP_TEMPLATE_LANG: "en_US" });
    await t.alerter.sendTest();
    expect(t.sends[0]!.payload).toEqual({ type: "template", name: "hello_world", languageCode: "en_US" });
  });

  it("Send test alert refuses when not set up, naming what is missing", async () => {
    const t = setup({ HEALTH_ALERT_WHATSAPP_TOKEN: "tok" });
    expect(await t.alerter.sendTest()).toEqual({
      success: false,
      error:
        "Phone alerts are not set up: missing HEALTH_ALERT_WHATSAPP_PHONE_NUMBER_ID, HEALTH_ALERT_WHATSAPP_TO, HEALTH_ALERT_WHATSAPP_TEMPLATE",
    });
    expect(t.sends).toEqual([]);
  });
});
