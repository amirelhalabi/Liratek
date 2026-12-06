/**
 * The ONE call to Meta's WhatsApp Cloud API (`/messages`). Credentials are
 * arguments, never read here, so both callers share it (rule 14):
 *  - `WhatsAppService` — a shop's own number, from its Settings;
 *  - the superadmin health alerts — the platform's number, from the
 *    server's environment (backend `health/alerts`).
 *
 * No Node built-in (global `fetch` only), so it stays browser-safe.
 * Never logs or returns the token.
 */
import { toWhatsAppNumber } from "./whatsappPhone.js";

export const WHATSAPP_GRAPH_VERSION = "v21.0";

export interface WhatsAppCredentials {
  accessToken: string;
  phoneNumberId: string;
}

export type WhatsAppPayload =
  | { type: "text"; text: string }
  | {
      type: "template";
      name: string;
      languageCode: string;
      /** Values for the template body's {{1}}, {{2}}, … in order. */
      bodyParams?: readonly string[];
    };

export interface WhatsAppResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

type Fetch = typeof fetch;

export async function postWhatsAppCloud(
  creds: WhatsAppCredentials,
  recipientPhone: string,
  payload: WhatsAppPayload,
  fetchImpl: Fetch = fetch,
): Promise<WhatsAppResult> {
  // LIRA-333 (FR-015): the one shared phone rule; refuse before any call.
  const phone = toWhatsAppNumber(recipientPhone);
  if (!phone.ok) return { success: false, error: "Invalid phone number" };

  const body =
    payload.type === "text"
      ? {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: phone.digits,
          type: "text",
          text: { body: payload.text },
        }
      : {
          messaging_product: "whatsapp",
          to: phone.digits,
          type: "template",
          template: {
            name: payload.name,
            language: { code: payload.languageCode },
            ...(payload.bodyParams && payload.bodyParams.length > 0
              ? {
                  components: [
                    {
                      type: "body",
                      parameters: payload.bodyParams.map((text) => ({
                        type: "text",
                        text,
                      })),
                    },
                  ],
                }
              : {}),
          },
        };

  const url = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/${encodeURIComponent(creds.phoneNumberId)}/messages`;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => null)) as {
      error?: { message?: string; error_data?: { details?: string } };
      messages?: Array<{ id?: string }>;
    } | null;
    if (!response.ok) {
      return {
        success: false,
        error:
          data?.error?.message ||
          data?.error?.error_data?.details ||
          `HTTP ${response.status}`,
      };
    }
    return { success: true, messageId: data?.messages?.[0]?.id || undefined };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { success: false, error: `Network error: ${msg}` };
  }
}
