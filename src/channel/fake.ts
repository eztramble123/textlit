import { newId } from "../ids.ts";
import type { NormalizedInbound, SendResult } from "../domain/types.ts";
import type {
  ChannelProvider,
  InboundParseResult,
  RawRequest,
  StatusParseResult,
} from "./types.ts";

export interface SentMessage {
  toId: string;
  text?: string;
  mediaUrl?: string;
}

// Test/dev channel that records everything it "sends" instead of hitting a
// network, and parses inbound straight from a JSON body (no signature). Lets
// tests drive the pipeline and assert on exactly what the user would receive.
export class FakeChannelProvider implements ChannelProvider {
  readonly channel = "fake";
  readonly sent: SentMessage[] = [];

  verifyAndParseInbound(req: RawRequest): InboundParseResult {
    try {
      const message = JSON.parse(req.rawBody) as NormalizedInbound;
      if (!message.providerMessageId) return { ok: false, reason: "invalid" };
      return { ok: true, message };
    } catch {
      return { ok: false, reason: "invalid" };
    }
  }

  parseStatus(req: RawRequest): StatusParseResult {
    try {
      const update = JSON.parse(req.rawBody);
      return { ok: true, update };
    } catch {
      return { ok: false, reason: "invalid" };
    }
  }

  async sendText(toId: string, text: string): Promise<SendResult> {
    this.sent.push({ toId, text });
    return { providerMessageId: newId("fakemsg"), status: "QUEUED" };
  }

  async sendMedia(toId: string, mediaUrl: string, caption?: string): Promise<SendResult> {
    this.sent.push({ toId, mediaUrl, text: caption });
    return { providerMessageId: newId("fakemsg"), status: "QUEUED" };
  }

  // convenience for assertions
  texts(): string[] {
    return this.sent.filter((m) => m.text != null).map((m) => m.text!);
  }
  lastText(): string | undefined {
    return this.texts().at(-1);
  }
  clear(): void {
    this.sent.length = 0;
  }
}
