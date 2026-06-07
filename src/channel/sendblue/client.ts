import type { Logger } from "../../logger.ts";
import type { SendResult } from "../../domain/types.ts";

export interface SendblueClientOptions {
  apiBase: string;
  apiKey: string;
  apiSecret: string;
  fromNumber?: string;
  statusCallbackUrl?: string;
  logger: Logger;
  // injectable for tests
  fetchImpl?: typeof fetch;
}

interface SendArgs {
  number: string;
  content?: string;
  mediaUrl?: string;
}

// Thin client over Sendblue's send-message API.
//   POST {apiBase}/api/send-message
//   headers: sb-api-key-id, sb-api-secret-key, content-type: application/json
//   body: { number, content, from_number?, media_url?, status_callback? }
export class SendblueClient {
  private readonly opts: SendblueClientOptions;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: SendblueClientOptions) {
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async send(args: SendArgs): Promise<SendResult> {
    const url = `${this.opts.apiBase}/api/send-message`;
    const body: Record<string, unknown> = {
      number: args.number,
      content: args.content ?? "",
    };
    if (this.opts.fromNumber) body.from_number = this.opts.fromNumber;
    if (args.mediaUrl) body.media_url = args.mediaUrl;
    if (this.opts.statusCallbackUrl) body.status_callback = this.opts.statusCallbackUrl;

    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sb-api-key-id": this.opts.apiKey,
        "sb-api-secret-key": this.opts.apiSecret,
      },
      body: JSON.stringify(body),
    });

    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // non-JSON body; keep raw text
    }

    if (!res.ok) {
      this.opts.logger.error("sendblue send failed", { status: res.status, body: text.slice(0, 500) });
      throw new Error(`sendblue send failed: ${res.status}`);
    }

    return {
      providerMessageId: parsed?.message_handle,
      status: parsed?.status,
      raw: parsed ?? text,
    };
  }
}
