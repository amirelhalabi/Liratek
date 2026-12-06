/**
 * WhatsApp Cloud API Service
 *
 * Sends messages via the Meta WhatsApp Cloud API.
 * Requires two settings stored in system_settings:
 *   - whatsapp_api_key: The access token from Meta Developer dashboard
 *   - whatsapp_phone_number_id: The Phone Number ID (sender) from Meta dashboard
 */

import { getSettingsRepository } from "../repositories/index.js";
import {
  postWhatsAppCloud,
  type WhatsAppCredentials,
  type WhatsAppResult,
} from "../utils/whatsappCloud.js";

export type { WhatsAppResult };

export class WhatsAppService {
  /** The shop's own sender, from its Settings; an error when one is missing. */
  private credentials(): WhatsAppCredentials | WhatsAppResult {
    const repo = getSettingsRepository();
    const accessToken = repo.getSettingValue("whatsapp_api_key") || "";
    const phoneNumberId = repo.getSettingValue("whatsapp_phone_number_id") || "";
    if (!accessToken) {
      return {
        success: false,
        error:
          "WhatsApp API access token not configured. Set it in Settings > Integrations.",
      };
    }
    if (!phoneNumberId) {
      return {
        success: false,
        error:
          "WhatsApp Phone Number ID not configured. Set it in Settings > Integrations.",
      };
    }
    return { accessToken, phoneNumberId };
  }

  /**
   * Send a text message via WhatsApp Cloud API
   */
  async sendMessage(
    recipientPhone: string,
    message: string,
  ): Promise<WhatsAppResult> {
    const creds = this.credentials();
    if ("success" in creds) return creds;
    return postWhatsAppCloud(creds, recipientPhone, { type: "text", text: message });
  }

  /**
   * Send a template message via WhatsApp Cloud API.
   * Templates are required for business-initiated conversations
   * (i.e. when the recipient hasn't messaged you in the last 24 hours).
   */
  async sendTemplate(
    recipientPhone: string,
    templateName: string,
    languageCode: string = "en_US",
  ): Promise<WhatsAppResult> {
    const creds = this.credentials();
    if ("success" in creds) return creds;
    return postWhatsAppCloud(creds, recipientPhone, {
      type: "template",
      name: templateName,
      languageCode,
    });
  }

  /**
   * Send a test message using Meta's built-in "hello_world" template.
   * This template is pre-approved on all WhatsApp Business accounts,
   * so it works even when the recipient hasn't messaged you first.
   */
  async sendTestMessage(
    recipientPhone: string,
    _shopName: string,
  ): Promise<WhatsAppResult> {
    return this.sendTemplate(recipientPhone, "hello_world", "en_US");
  }
}

// Singleton
let instance: WhatsAppService | null = null;

export function getWhatsAppService(): WhatsAppService {
  if (!instance) instance = new WhatsAppService();
  return instance;
}

export function resetWhatsAppService(): void {
  instance = null;
}
