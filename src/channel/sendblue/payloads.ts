import { z } from "zod";
import { normalizePhone } from "../../config.ts";
import type { DeliveryUpdate, NormalizedInbound } from "../../domain/types.ts";

// Tolerant schema for Sendblue webhook payloads (inbound + status share a shape).
// CRITICAL: Sendblue sends many fields as JSON `null` (e.g. was_downgraded,
// error_code, service), so every field is `.nullish()` (null OR undefined OR
// missing). A stricter `.optional()` would reject the whole real payload and the
// webhook would 400. `.passthrough()` keeps unknown fields so Sendblue can add
// more without breaking us.
export const SendblueWebhookSchema = z
  .object({
    content: z.string().nullish(),
    media_url: z.union([z.string(), z.array(z.string())]).nullish(),
    from_number: z.string().nullish(),
    to_number: z.string().nullish(),
    number: z.string().nullish(),
    sendblue_number: z.string().nullish(),
    message_handle: z.string().nullish(),
    is_outbound: z.boolean().nullish(),
    status: z.string().nullish(),
    error_code: z.union([z.string(), z.number()]).nullish(),
    error_message: z.string().nullish(),
    was_downgraded: z.boolean().nullish(),
    message_type: z.string().nullish(),
    service: z.string().nullish(),
    date_sent: z.string().nullish(),
  })
  .passthrough();

export type SendblueWebhook = z.infer<typeof SendblueWebhookSchema>;

const toMediaArray = (v: string | string[] | null | undefined): string[] => {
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
  errorMessage: p.error_message ?? undefined,
  raw: p,
});
