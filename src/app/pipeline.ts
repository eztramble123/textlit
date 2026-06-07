import type { Config } from "../config.ts";
import type { Logger } from "../logger.ts";
import { idempotencyKey } from "../ids.ts";
import type { ArtifactType, NormalizedInbound } from "../domain/types.ts";
import { classifyArtifact, parseCategoryAnswer } from "../domain/artifact.ts";
import { parseAffirmation, parseCommand } from "../domain/commands.ts";
import { detectConfirmation } from "../domain/confirmation.ts";
import { enrichPrompt, deriveTitle } from "../domain/prompt.ts";
import { msg } from "../domain/messages.ts";
import type { OwnerState, Project, Store } from "../store/types.ts";
import type { Notifier } from "./notifier.ts";

export type PipelineResult =
  | { status: "rejected_unauthorized" }
  | { status: "duplicate" }
  | { status: "handled"; action: string };

export interface PipelineDeps {
  store: Store;
  notifier: Notifier;
  config: Config;
  logger: Logger;
}

// Turns a verified, normalized inbound message into actions: authorize, dedupe,
// then route to a control command, a pending-answer, a revision of the active
// creation, or a brand-new creation (asking one category question when the
// request is ambiguous, and one scoped confirmation when the action warrants it).
export class InboundPipeline {
  private store: Store;
  private notifier: Notifier;
  private config: Config;
  private logger: Logger;

  constructor(deps: PipelineDeps) {
    this.store = deps.store;
    this.notifier = deps.notifier;
    this.config = deps.config;
    this.logger = deps.logger;
  }

  private sendText(toId: string, body: string): void {
    void this.notifier.text(toId, body);
  }

  async handleInbound(message: NormalizedInbound): Promise<PipelineResult> {
    // 1) Authorization: initial release serves only the owner's iPhone.
    if (message.senderId !== this.config.ownerPhone) {
      this.logger.warn("rejected unauthorized sender", { senderId: message.senderId });
      return { status: "rejected_unauthorized" };
    }

    // 2) Deduplicate by Sendblue message_handle. A duplicate webhook does
    // nothing — no second creation, no second reply.
    const fresh = await this.store.recordInboundOnce({
      providerMessageId: message.providerMessageId,
      senderId: message.senderId,
    });
    if (!fresh) {
      this.logger.info("ignoring duplicate webhook", { messageId: message.providerMessageId });
      return { status: "duplicate" };
    }

    // 3) Route.
    const action = await this.route(message);
    return { status: "handled", action };
  }

  private async route(message: NormalizedInbound): Promise<string> {
    const ownerId = message.senderId;
    const text = message.text.trim();
    const state = await this.store.getOwnerState(ownerId);
    const cmd = parseCommand(text);

    // Whole-message controls should stay instant even if a stale clarification
    // or confirmation is pending. Category/yes-no answers still fall through.
    if (cmd) return this.handleCommand(ownerId, cmd);

    // Pending answers take priority over free-form creation/revision text.
    if (state.pending.kind === "confirm") return this.resolveConfirm(message, state);
    if (state.pending.kind === "clarify_category") return this.resolveClarify(message, state);

    // Empty message with no pending context — nudge.
    if (text.length === 0) {
      this.sendText(ownerId, msg.help());
      return "empty";
    }

    // Active creation present → follow-up revises it (keeping its type).
    if (state.activeProjectId) {
      const project = await this.store.getProject(state.activeProjectId);
      if (project) return this.startRevise(message, project);
    }

    // Otherwise it's a new creation.
    return this.startCreate(message, text);
  }

  // --- Command handlers -----------------------------------------------------

  private async handleCommand(
    ownerId: string,
    cmd: ReturnType<typeof parseCommand> & object,
  ): Promise<string> {
    await this.store.setOwnerState(ownerId, { pending: { kind: "none" } });

    switch (cmd.kind) {
      case "greeting":
        this.sendText(ownerId, msg.greeting());
        return "greeting";
      case "help":
        this.sendText(ownerId, msg.help());
        return "help";
      case "projects": {
        const projects = await this.store.listProjects(ownerId);
        this.sendText(ownerId, msg.projectsList(projects));
        return "projects";
      }
      case "status":
        return this.handleStatus(ownerId);
      case "use":
        return this.handleUse(ownerId, cmd.ref);
      case "new":
        await this.store.setOwnerState(ownerId, {
          activeProjectId: null,
          pending: { kind: "none" },
        });
        this.sendText(ownerId, msg.newStarted());
        return "new";
      case "cancel":
        this.sendText(ownerId, msg.cancelReceived());
        return "cancel";
    }
  }

  private async handleStatus(ownerId: string): Promise<string> {
    const state = await this.store.getOwnerState(ownerId);
    if (!state.activeProjectId) {
      this.sendText(ownerId, msg.noActiveProject());
      return "status_none";
    }
    const project = await this.store.getProject(state.activeProjectId);
    if (!project) {
      this.sendText(ownerId, msg.noActiveProject());
      return "status_none";
    }
    const jobs = await this.store.listJobsForProject(project.id);
    this.sendText(ownerId, msg.statusReport(project, jobs.at(-1) ?? null));
    return "status";
  }

  private async handleUse(ownerId: string, ref: string): Promise<string> {
    const projects = await this.store.listProjects(ownerId);
    let target: Project | undefined;

    const asIndex = Number.parseInt(ref, 10);
    if (String(asIndex) === ref && asIndex >= 1 && asIndex <= projects.length) {
      target = projects[asIndex - 1];
    } else {
      const needle = ref.toLowerCase();
      target =
        projects.find((p) => p.id === ref) ??
        projects.find((p) => (p.title ?? "").toLowerCase().includes(needle));
    }

    if (!target) {
      this.sendText(ownerId, msg.useNotFound(ref));
      return "use_not_found";
    }
    await this.store.setOwnerState(ownerId, {
      activeProjectId: target.id,
      pending: { kind: "none" },
    });
    this.sendText(ownerId, msg.useSwitched(target));
    return "use";
  }

  // --- Pending-answer resolvers --------------------------------------------

  private async resolveClarify(message: NormalizedInbound, state: OwnerState): Promise<string> {
    if (state.pending.kind !== "clarify_category") return "noop";
    const type = parseCategoryAnswer(message.text);
    if (!type) {
      this.sendText(message.senderId, msg.categoryQuestion());
      return "clarify_reprompt";
    }
    const prompt = state.pending.prompt;
    // Clear pending now that we know the type; continue into create.
    await this.store.setOwnerState(message.senderId, { pending: { kind: "none" } });
    return this.createWithType(message, type, prompt);
  }

  private async resolveConfirm(message: NormalizedInbound, state: OwnerState): Promise<string> {
    if (state.pending.kind !== "confirm") return "noop";
    const answer = parseAffirmation(message.text);
    if (answer === null) {
      this.sendText(message.senderId, msg.confirmQuestion(state.pending.reason));
      return "confirm_reprompt";
    }
    const draft = state.pending.draft;
    await this.store.setOwnerState(message.senderId, { pending: { kind: "none" } });
    if (answer === "no") {
      this.sendText(message.senderId, msg.confirmCancelled());
      return "confirm_cancelled";
    }
    // Confirmed: enqueue the drafted action.
    if (draft.type === "create") {
      await this.enqueueCreate(message.senderId, draft.artifactType, draft.prompt, message.providerMessageId);
      return "confirm_create";
    }
    const project = draft.projectId ? await this.store.getProject(draft.projectId) : null;
    if (!project) {
      this.sendText(message.senderId, msg.noActiveProject());
      return "confirm_revise_missing";
    }
    await this.enqueueRevise(message.senderId, project, draft.prompt, message.providerMessageId);
    return "confirm_revise";
  }

  // --- Creation / revision --------------------------------------------------

  private async startCreate(message: NormalizedInbound, text: string): Promise<string> {
    const classification = classifyArtifact(text);
    if (classification.ambiguous || classification.type === null) {
      await this.store.setOwnerState(message.senderId, {
        pending: { kind: "clarify_category", prompt: text, originMessageId: message.providerMessageId },
      });
      this.sendText(message.senderId, msg.categoryQuestion());
      return "clarify";
    }
    return this.createWithType(message, classification.type, text);
  }

  private async createWithType(
    message: NormalizedInbound,
    type: ArtifactType,
    prompt: string,
  ): Promise<string> {
    const confirm = detectConfirmation(prompt);
    if (confirm.required && confirm.reason) {
      await this.store.setOwnerState(message.senderId, {
        pending: {
          kind: "confirm",
          reason: confirm.reason,
          draft: { type: "create", artifactType: type, prompt, originMessageId: message.providerMessageId },
        },
      });
      this.sendText(message.senderId, msg.confirmQuestion(confirm.reason));
      return "confirm_required";
    }
    await this.enqueueCreate(message.senderId, type, prompt, message.providerMessageId);
    return "create";
  }

  private async startRevise(message: NormalizedInbound, project: Project): Promise<string> {
    const prompt = message.text.trim();
    const confirm = detectConfirmation(prompt);
    if (confirm.required && confirm.reason) {
      await this.store.setOwnerState(message.senderId, {
        pending: {
          kind: "confirm",
          reason: confirm.reason,
          draft: {
            type: "revise",
            artifactType: project.artifactType,
            prompt,
            projectId: project.id,
            originMessageId: message.providerMessageId,
          },
        },
      });
      this.sendText(message.senderId, msg.confirmQuestion(confirm.reason));
      return "confirm_required";
    }
    await this.enqueueRevise(message.senderId, project, prompt, message.providerMessageId);
    return "revise";
  }

  // --- Enqueue helpers (create the durable job + ack) -----------------------

  private async enqueueCreate(
    ownerId: string,
    type: ArtifactType,
    rawPrompt: string,
    originMessageId: string,
  ): Promise<Project> {
    const project = await this.store.createProject({
      ownerId,
      artifactType: type,
      status: "building",
      title: deriveTitle(rawPrompt),
    });
    await this.store.setOwnerState(ownerId, {
      activeProjectId: project.id,
      pending: { kind: "none" },
    });
    await this.store.enqueueJob({
      projectId: project.id,
      type: "create",
      artifactType: type,
      prompt: enrichPrompt(type, rawPrompt),
      idempotencyKey: idempotencyKey(originMessageId, "create"),
      originMessageId,
    });
    this.sendText(ownerId, msg.ackCreate(type));
    this.logger.info("enqueued create", { projectId: project.id, type });
    return project;
  }

  private async enqueueRevise(
    ownerId: string,
    project: Project,
    rawPrompt: string,
    originMessageId: string,
  ): Promise<void> {
    await this.store.setOwnerState(ownerId, { pending: { kind: "none" } });
    await this.store.updateProject(project.id, { status: "revising" });
    await this.store.enqueueJob({
      projectId: project.id,
      type: "revise",
      artifactType: project.artifactType, // revision never changes the type
      prompt: enrichPrompt(project.artifactType, rawPrompt),
      idempotencyKey: idempotencyKey(originMessageId, "revise"),
      originMessageId,
    });
    this.sendText(ownerId, msg.ackRevise(project.artifactType));
    this.logger.info("enqueued revise", { projectId: project.id });
  }
}
