import type { Config } from "../../config.ts";
import type { Logger } from "../../logger.ts";
import type { SendResult } from "../../domain/types.ts";
import type {
  ChannelProvider,
  InboundParseResult,
  RawRequest,
  StatusParseResult,
} from "../types.ts";
import { verifySendblueSignature } from "./signature.ts";
import { SendblueClient } from "./client.ts";
import {
  SendblueWebhookSchema,
  isOutbound,
  normalizeInbound,
  normalizeStatus,
} from "./payloads.ts";

const SIGNATURE_HEADER = "sb-signing-secret";

export class SendblueChannelProvider implements ChannelProvider {
  readonly channel = "sendblue";
  private readonly config: Config;
  private readonly logger: Logger;
  private readonly client: SendblueClient;

  constructor(config: Config, logger: Logger, fetchImpl?: typeof fetch) {
    this.config = config;
    this.logger = logger;
    this.client = new SendblueClient({
      apiBase: config.sendblue.apiBase,
      apiKey: config.sendblue.apiKey,
      apiSecret: config.sendblue.apiSecret,
      fromNumber: config.sendblue.fromNumber,
      statusCallbackUrl: `${config.publicBaseUrl}/webhooks/sendblue/status`,
      logger,
      fetchImpl,
    });
  }

  private checkSignature(req: RawRequest): { ok: boolean } {
    const header = req.header(SIGNATURE_HEADER);
    const result = verifySendblueSignature(
      this.config.sendblue.signatureMode,
      this.config.sendblue.signingSecret,
      req.rawBody,
      header,
    );
    if (result.skipped) {
      this.logger.warn("sendblue signature check skipped — no SENDBLUE_SIGNING_SECRET configured");
    }
    return { ok: result.valid };
  }

  private parseBody(req: RawRequest):
    | { ok: true; payload: ReturnType<typeof SendblueWebhookSchema.parse> }
    | { ok: false } {
    let json: unknown;
    try {
      json = JSON.parse(req.rawBody);
    } catch {
      return { ok: false };
    }
    const parsed = SendblueWebhookSchema.safeParse(json);
    if (parsed.success) return { ok: true, payload: parsed.data };
    // Defense in depth: a real Sendblue payload should never be rejected. If the
    // schema somehow still fails on an unexpected field type, fall back to the
    // raw object — normalizeInbound reads every field defensively (?? defaults).
    this.logger.warn("sendblue payload failed schema; using raw fallback", {
      issues: parsed.error.issues.slice(0, 3),
    });
    if (json && typeof json === "object") {
      return { ok: true, payload: json as ReturnType<typeof SendblueWebhookSchema.parse> };
    }
    return { ok: false };
  }

  verifyAndParseInbound(req: RawRequest): InboundParseResult {
    if (!this.checkSignature(req).ok) return { ok: false, reason: "bad_signature" };

    const parsed = this.parseBody(req);
    if (!parsed.ok) return { ok: false, reason: "invalid", detail: "unparseable body" };
    const p = parsed.payload;

    // The receive webhook can also echo our own outbound messages; ignore those.
    if (isOutbound(p)) return { ok: false, reason: "ignored", detail: "outbound echo" };

    const message = normalizeInbound(p);
    if (!message.providerMessageId) {
      return { ok: false, reason: "invalid", detail: "missing message_handle" };
    }
    if (!message.senderId) {
      return { ok: false, reason: "invalid", detail: "missing from_number" };
    }
    return { ok: true, message };
  }

  parseStatus(req: RawRequest): StatusParseResult {
    if (!this.checkSignature(req).ok) return { ok: false, reason: "bad_signature" };

    const parsed = this.parseBody(req);
    if (!parsed.ok) return { ok: false, reason: "invalid", detail: "unparseable body" };

    const update = normalizeStatus(parsed.payload);
    if (!update.providerMessageId) {
      return { ok: false, reason: "invalid", detail: "missing message_handle" };
    }
    return { ok: true, update };
  }

  async sendText(toId: string, text: string): Promise<SendResult> {
    return this.client.send({ number: toId, content: text });
  }

  async sendMedia(toId: string, mediaUrl: string, caption?: string): Promise<SendResult> {
    return this.client.send({ number: toId, content: caption ?? "", mediaUrl });
  }
}
