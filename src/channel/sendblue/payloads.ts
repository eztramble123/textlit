import { z } from "zod";
import { normalizePhone } from "../../config.ts";
import type { DeliveryUpdate, NormalizedInbound } from "../../domain/types.ts";

// Tolerant schema for Sendblue webhook payloads (inbound + status share a shape).
// We `.passthrough()` unknown fields so Sendblue can evolve without breaking us,
// and keep only what we depend on as typed.
export const SendblueWebhookSchema = z
  .object({
    content: z.string().optional().default(""),
    media_url: z.union([z.string(), z.array(z.string())]).optional(),
    from_number: z.string().optional(),
    to_number: z.string().optional(),
    number: z.string().optional(),
    sendblue_number: z.string().optional(),
    message_handle: z.string().optional(),
    is_outbound: z.boolean().optional(),
    status: z.string().optional(),
    error_code: z.union([z.string(), z.number()]).optional(),
    error_message: z.string().optional(),
    was_downgraded: z.boolean().optional(),
    message_type: z.string().optional(),
    service: z.string().optional(),
    date_sent: z.string().optional(),
  })
  .passthrough();

export type SendblueWebhook = z.infer<typeof SendblueWebhookSchema>;

const toMediaArray = (v: string | string[] | undefined): string[] => {
  if (!v) return [];
  return (Array.isArray(v) ? v : [v]).filter((s) => s.trim().length > 0);
};

// A Sendblue message represents an iMessage→SMS downgrade when `was_downgraded`
// is set, or when the carried service/type is explicitly SMS.
export const isSmsFallback = (p: SendblueWebhook): boolean => {
  if (p.was_downgraded === true) return true;
  const svc = (p.service ?? p.message_type ?? "").toLowerCase();
  return svc === "sms";
};

export const isOutbound = (p: SendblueWebhook): boolean => p.is_outbound === true;

export const normalizeInbound = (p: SendblueWebhook): NormalizedInbound => ({
  channel: "sendblue",
  providerMessageId: p.message_handle ?? "",
  senderId: p.from_number ? normalizePhone(p.from_number) : "",
  recipientId: normalizePhone(p.to_number ?? p.number ?? p.sendblue_number ?? ""),
  text: p.content ?? "",
  mediaUrls: toMediaArray(p.media_url),
  receivedAt: p.date_sent ?? new Date().toISOString(),
  raw: p,
});

export const normalizeStatus = (p: SendblueWebhook): DeliveryUpdate => ({
  channel: "sendblue",
  providerMessageId: p.message_handle ?? "",
  status: (p.status ?? "UNKNOWN").toUpperCase(),
  isSmsFallback: isSmsFallback(p),
  errorCode: p.error_code != null ? String(p.error_code) : undefined,
  errorMessage: p.error_message,
  raw: p,
});
