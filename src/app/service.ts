import type { Config } from "../config.ts";
import type { Logger } from "../logger.ts";
import type { ChannelProvider, RawRequest } from "../channel/types.ts";
import type { ReplitAdapter } from "../replit/types.ts";
import type { Store } from "../store/types.ts";
import { Notifier } from "./notifier.ts";
import { InboundPipeline } from "./pipeline.ts";
import { JobWorker } from "../worker/worker.ts";

export interface WebhookResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface ServiceParts {
  config: Config;
  logger: Logger;
  provider: ChannelProvider;
  store: Store;
  replit: ReplitAdapter;
  progressAfterMs?: number;
}

// Top-level application service. Owns the webhook handlers and the worker, and
// is what the HTTP server (and the tests) talk to.
export class TextlitService {
  readonly config: Config;
  readonly logger: Logger;
  readonly provider: ChannelProvider;
  readonly store: Store;
  readonly notifier: Notifier;
  readonly pipeline: InboundPipeline;
  readonly worker: JobWorker;

  constructor(parts: ServiceParts) {
    this.config = parts.config;
    this.logger = parts.logger;
    this.provider = parts.provider;
    this.store = parts.store;
    this.notifier = new Notifier(parts.provider, parts.logger, parts.config.sendReplies);
    this.pipeline = new InboundPipeline({
      store: parts.store,
      notifier: this.notifier,
      config: parts.config,
      logger: parts.logger,
    });
    this.worker = new JobWorker({
      store: parts.store,
      replit: parts.replit,
      notifier: this.notifier,
      logger: parts.logger,
      timeoutMs: parts.config.jobTimeoutMs,
      pollMs: parts.config.workerPollMs,
      progressAfterMs: parts.progressAfterMs,
    });
  }

  // POST /webhooks/sendblue/receive
  async handleReceive(req: RawRequest): Promise<WebhookResponse> {
    const parsed = this.provider.verifyAndParseInbound(req);
    if (!parsed.ok) {
      if (parsed.reason === "bad_signature") return { status: 401, body: { error: "invalid signature" } };
      if (parsed.reason === "ignored") return { status: 200, body: { status: "ignored", reason: parsed.detail } };
      return { status: 400, body: { error: "invalid payload", detail: parsed.detail } };
    }

    const result = await this.pipeline.handleInbound(parsed.message);
    // Always 200 for business outcomes so Sendblue does not retry-deliver.
    switch (result.status) {
      case "rejected_unauthorized":
        return { status: 200, body: { status: "rejected" } };
      case "duplicate":
        return { status: 200, body: { status: "duplicate" } };
      case "handled":
        return { status: 200, body: { status: "ok", action: result.action } };
    }
  }

  // POST /webhooks/sendblue/status
  async handleStatus(req: RawRequest): Promise<WebhookResponse> {
    const parsed = this.provider.parseStatus(req);
    if (!parsed.ok) {
      if (parsed.reason === "bad_signature") return { status: 401, body: { error: "invalid signature" } };
      return { status: 400, body: { error: "invalid payload", detail: parsed.detail } };
    }
    await this.store.recordDelivery(parsed.update);
    if (parsed.update.isSmsFallback) {
      this.logger.warn("SMS fallback detected (iMessage downgraded)", {
        messageId: parsed.update.providerMessageId,
      });
    }
    return {
      status: 200,
      body: { status: "ok", smsFallback: parsed.update.isSmsFallback, delivery: parsed.update.status },
    };
  }

  startWorker(): void {
    this.worker.start();
  }

  async stop(): Promise<void> {
    await this.worker.stop();
    await this.store.close();
  }
}
