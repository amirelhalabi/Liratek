/**
 * Superadmin phone alerts (owner 2026-12-06): a WhatsApp message when a
 * health check turns red or amber, and when it is healthy again.
 *
 * The decision (`HealthAlertTracker`, `formatHealthAlert`) is core's and
 * pure; this file only reads the platform's sender from the environment and
 * sends. The sender is the PLATFORM's own WhatsApp number — never a shop's
 * Settings (the sweep runs with no shop selected).
 *
 * Settings, all or none (a half-set alert that never arrives is worse than
 * none, so a partial set logs loudly and stays off):
 *   HEALTH_ALERT_WHATSAPP_TOKEN            System User token (never expires)
 *   HEALTH_ALERT_WHATSAPP_PHONE_NUMBER_ID  the sender's Phone Number ID
 *   HEALTH_ALERT_WHATSAPP_TO               the owner's number
 *   HEALTH_ALERT_WHATSAPP_TEMPLATE         approved template, body "{{1}}"
 *   HEALTH_ALERT_WHATSAPP_TEMPLATE_LANG    optional, default "en"
 *
 * A template is required: WhatsApp only delivers free text within 24 hours
 * of the owner last writing to the number, which an alert cannot count on.
 * Meta's built-in `hello_world` is accepted as a delivery check only (it
 * has no {{1}}, so the alert text is left out).
 *
 * Limits, said plainly: the alerts run inside the Fly machine, so if the
 * machine itself is down no message can go out; grey (no answer) never
 * alerts.
 */
import {
  HEALTH_CHECKS,
  HealthAlertTracker,
  formatHealthAlert,
  getPlatformHealthService,
  postWhatsAppCloud,
  type HealthAlertChange,
  type HealthAlertLastSend,
  type HealthAlertStatus,
  type HealthAlertSample,
  type HealthCheckId,
  type WhatsAppCredentials,
  type WhatsAppPayload,
  type WhatsAppResult,
} from "@liratek/core";
import { logger } from "../server.js";

const REQUIRED = [
  "HEALTH_ALERT_WHATSAPP_TOKEN",
  "HEALTH_ALERT_WHATSAPP_PHONE_NUMBER_ID",
  "HEALTH_ALERT_WHATSAPP_TO",
  "HEALTH_ALERT_WHATSAPP_TEMPLATE",
] as const;

/** Meta's pre-approved template; it has no {{1}}. */
const HELLO_WORLD = "hello_world";
const TEST_TEXT = "Test alert from LiraTek Analytics — phone alerts work";

type Env = Record<string, string | undefined>;

export type HealthAlertConfig =
  | { state: "off" }
  | { state: "partial"; missing: string[] }
  | {
      state: "on";
      creds: WhatsAppCredentials;
      to: string;
      template: string;
      languageCode: string;
    };

export function readHealthAlertConfig(env: Env): HealthAlertConfig {
  const value = (k: string) => (env[k] ?? "").trim();
  const missing = REQUIRED.filter((k) => value(k) === "");
  if (missing.length === REQUIRED.length) return { state: "off" };
  if (missing.length > 0) return { state: "partial", missing: [...missing] };
  return {
    state: "on",
    creds: {
      accessToken: value("HEALTH_ALERT_WHATSAPP_TOKEN"),
      phoneNumberId: value("HEALTH_ALERT_WHATSAPP_PHONE_NUMBER_ID"),
    },
    to: value("HEALTH_ALERT_WHATSAPP_TO"),
    template: value("HEALTH_ALERT_WHATSAPP_TEMPLATE"),
    languageCode: value("HEALTH_ALERT_WHATSAPP_TEMPLATE_LANG") || "en",
  };
}

export interface HealthAlerterDeps {
  env: () => Env;
  samples: (checkId: HealthCheckId) => HealthAlertSample[];
  send: (
    creds: WhatsAppCredentials,
    to: string,
    payload: WhatsAppPayload,
  ) => Promise<WhatsAppResult>;
  nowMs: () => number;
}

const labelOf = (id: string) => HEALTH_CHECKS.find((c) => c.id === id)?.label ?? id;
const intervalOf = (id: string) =>
  HEALTH_CHECKS.find((c) => c.id === id)?.interval ?? "fast";

export function createHealthAlerter(deps: HealthAlerterDeps) {
  const tracker = new HealthAlertTracker();
  let lastSend: HealthAlertLastSend | null = null;
  let warnedPartial = false;

  function config(): HealthAlertConfig {
    const cfg = readHealthAlertConfig(deps.env());
    if (cfg.state === "partial" && !warnedPartial) {
      warnedPartial = true;
      logger.error(
        { missing: cfg.missing },
        "phone alerts are half set up and stay OFF — set every HEALTH_ALERT_WHATSAPP_* secret",
      );
    }
    return cfg;
  }

  function payloadFor(
    cfg: Extract<HealthAlertConfig, { state: "on" }>,
    text: string,
  ): WhatsAppPayload {
    return cfg.template === HELLO_WORLD
      ? { type: "template", name: cfg.template, languageCode: cfg.languageCode }
      : {
          type: "template",
          name: cfg.template,
          languageCode: cfg.languageCode,
          bodyParams: [text],
        };
  }

  async function deliver(
    cfg: Extract<HealthAlertConfig, { state: "on" }>,
    kind: HealthAlertLastSend["kind"],
    text: string,
  ): Promise<WhatsAppResult> {
    let result: WhatsAppResult;
    try {
      result = await deps.send(cfg.creds, cfg.to, payloadFor(cfg, text));
    } catch (error) {
      result = { success: false, error: error instanceof Error ? error.message : String(error) };
    }
    lastSend = {
      kind,
      at: new Date(deps.nowMs()).toISOString(),
      ok: result.success,
      error: result.success ? null : (result.error ?? "Unknown error"),
    };
    if (result.success) logger.info({ kind }, "phone alert sent");
    else logger.warn({ kind, error: lastSend.error }, "phone alert could not be sent");
    return result;
  }

  return {
    /** After a sweep round: one message for every confirmed change. */
    async afterRound(ids: readonly HealthCheckId[]): Promise<void> {
      const cfg = config();
      if (cfg.state !== "on") return;
      const now = deps.nowMs();
      const changes: HealthAlertChange[] = [];
      for (const id of ids) {
        const change = tracker.step(id, intervalOf(id), deps.samples(id), now);
        if (change) changes.push(change);
      }
      if (changes.length === 0) return;
      const result = await deliver(cfg, "alert", formatHealthAlert(changes, labelOf));
      // Only a delivered change is remembered; a failed one is tried again.
      if (result.success) for (const c of changes) tracker.markSent(c, now);
    },

    async sendTest(): Promise<WhatsAppResult> {
      const cfg = config();
      if (cfg.state !== "on") {
        const missing = cfg.state === "partial" ? cfg.missing : [...REQUIRED];
        return {
          success: false,
          error: `Phone alerts are not set up: missing ${missing.join(", ")}`,
        };
      }
      return deliver(cfg, "test", TEST_TEXT);
    },

    status(): HealthAlertStatus {
      const cfg = readHealthAlertConfig(deps.env());
      if (cfg.state !== "on") {
        return {
          state: cfg.state,
          missing: cfg.state === "partial" ? cfg.missing : [],
          toLast4: null,
          template: null,
          lastSend,
        };
      }
      const digits = cfg.to.replace(/\D/g, "");
      return {
        state: "on",
        missing: [],
        toLast4: digits.slice(-4),
        template: cfg.template,
        lastSend,
      };
    },
  };
}

export type HealthAlerter = ReturnType<typeof createHealthAlerter>;

let instance: HealthAlerter | null = null;

/** The server's one alerter (one Fly machine, so in-memory state is enough). */
export function getHealthAlerter(): HealthAlerter {
  instance ??= createHealthAlerter({
    env: () => process.env,
    samples: (id) => getPlatformHealthService().alertSamples(id),
    send: (creds, to, payload) => postWhatsAppCloud(creds, to, payload),
    // Background job: the server clock is the right "now" (rule 27).
    nowMs: () => Date.now(),
  });
  return instance;
}
