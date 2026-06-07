import type { Logger } from "../logger.ts";
import type { ChannelProvider } from "../channel/types.ts";
import type { Project } from "../store/types.ts";
import { msg } from "../domain/messages.ts";

// Sends user-facing messages over the channel. Centralizes two policies:
//  - SEND_REPLIES can be disabled (dry-run) without touching call sites.
//  - completion messages attach the preview image when present, and fall back
//    to summary + link if there is no preview or the media send fails.
export class Notifier {
  private provider: ChannelProvider;
  private logger: Logger;
  private sendReplies: boolean;

  constructor(provider: ChannelProvider, logger: Logger, sendReplies: boolean) {
    this.provider = provider;
    this.logger = logger;
    this.sendReplies = sendReplies;
  }

  async text(toId: string, body: string): Promise<void> {
    if (!this.sendReplies) {
      this.logger.info("reply suppressed (SEND_REPLIES=false)", { toId, body });
      return;
    }
    try {
      await this.provider.sendText(toId, body);
    } catch (err) {
      this.logger.error("failed to send text", { toId, err: String(err) });
    }
  }

  // Deliver the completion: prefer an image+caption message; on any preview
  // problem, guarantee the user still gets the summary and shareable link.
  async completion(toId: string, project: Project): Promise<void> {
    const body = msg.completion(project);
    if (!this.sendReplies) {
      this.logger.info("completion suppressed (SEND_REPLIES=false)", { toId, body });
      return;
    }
    if (project.previewUrl) {
      try {
        await this.provider.sendMedia(toId, project.previewUrl, body);
        return;
      } catch (err) {
        this.logger.warn("preview send failed; falling back to summary + link", {
          toId,
          err: String(err),
        });
      }
    }
    try {
      await this.provider.sendText(toId, body);
    } catch (err) {
      this.logger.error("failed to send completion", { toId, err: String(err) });
    }
  }
}
