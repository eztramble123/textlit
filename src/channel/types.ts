import type {
  DeliveryUpdate,
  NormalizedInbound,
  SendResult,
} from "../domain/types.ts";

// A transport-agnostic view of an incoming HTTP webhook: the exact raw body
// (needed for signature verification) plus case-insensitive header access.
export interface RawRequest {
  header(name: string): string | undefined;
  rawBody: string;
}

export type InboundParseResult =
  | { ok: true; message: NormalizedInbound }
  | { ok: false; reason: "bad_signature" | "ignored" | "invalid"; detail?: string };

export type StatusParseResult =
  | { ok: true; update: DeliveryUpdate }
  | { ok: false; reason: "bad_signature" | "ignored" | "invalid"; detail?: string };

// The channel adapter the spec calls for: receive messages, send text/media,
// and report delivery state. Keeping the rest of the system behind this
// interface is what allows a later invite-only expansion to another channel.
export interface ChannelProvider {
  readonly channel: string;
  verifyAndParseInbound(req: RawRequest): InboundParseResult;
  parseStatus(req: RawRequest): StatusParseResult;
  sendText(toId: string, text: string): Promise<SendResult>;
  sendMedia(toId: string, mediaUrl: string, caption?: string): Promise<SendResult>;
}
