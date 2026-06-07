import { newId } from "../ids.ts";
import type { Logger } from "../logger.ts";
import type { ArtifactType } from "../domain/types.ts";
import { msg } from "../domain/messages.ts";
import type { ReplitAdapter, ReplitMutationResult } from "../replit/types.ts";
import type { Job, Project, Store } from "../store/types.ts";
import type { Notifier } from "../app/notifier.ts";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t === "object" && "unref" in t) t.unref();
  });

export interface JobWorkerDeps {
  store: Store;
  replit: ReplitAdapter;
  notifier: Notifier;
  logger: Logger;
  timeoutMs: number;
  pollMs: number;
  progressAfterMs?: number;
  stageIntervalMs?: number;
  workerId?: string;
}

// The durable worker. Queued jobs live in the Store, so a restart simply
// resumes them. It claims one job at a time (the Store enforces "one mutation
// per project"), bounds each mutation with a timeout, and — critically — never
// blindly retries an uncertain ("unknown") mutation.
export class JobWorker {
  private store: Store;
  private replit: ReplitAdapter;
  private notifier: Notifier;
  private logger: Logger;
  private timeoutMs: number;
  private pollMs: number;
  private progressAfterMs: number;
  private stageIntervalMs: number;
  readonly workerId: string;

  private running = false;
  private loopPromise: Promise<void> | null = null;

  constructor(deps: JobWorkerDeps) {
    this.store = deps.store;
    this.replit = deps.replit;
    this.notifier = deps.notifier;
    this.logger = deps.logger;
    this.timeoutMs = deps.timeoutMs;
    this.pollMs = deps.pollMs;
    this.progressAfterMs = deps.progressAfterMs ?? 15_000;
    this.stageIntervalMs = deps.stageIntervalMs ?? 30_000;
    this.workerId = deps.workerId ?? newId("worker");
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.loop();
    this.logger.info("worker started", { workerId: this.workerId });
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loopPromise;
    this.logger.info("worker stopped", { workerId: this.workerId });
  }

  private async loop(): Promise<void> {
    while (this.running) {
      let processed = false;
      try {
        processed = await this.runOnce();
      } catch (err) {
        this.logger.error("worker loop error", { err: String(err) });
      }
      if (!processed && this.running) await sleep(this.pollMs);
    }
  }

  // Process at most one job. Exposed for deterministic testing. Returns true if
  // a job was claimed and processed.
  async runOnce(): Promise<boolean> {
    await this.reconcile();
    const job = await this.store.claimNextJob(this.workerId, this.timeoutMs);
    if (!job) return false;
    await this.process(job);
    return true;
  }

  // Jobs left "running" past their deadline (a previous worker died, or a
  // mutation overran) are reconciled to "unknown" and the user is told. They are
  // never silently retried.
  async reconcile(): Promise<void> {
    const stale = await this.store.reconcileStaleRunning();
    for (const job of stale) {
      this.logger.warn("reconciled stale running job to unknown", { jobId: job.id });
      const project = await this.store.getProject(job.projectId);
      if (project) {
        await this.store.updateProject(project.id, { status: "unknown" });
        await this.notifier.text(project.ownerId, msg.unknownOutcome(job.artifactType));
      }
    }
  }

  private async process(job: Job): Promise<void> {
    const log = this.logger.child({ jobId: job.id, type: job.type, projectId: job.projectId });
    const project = await this.store.getProject(job.projectId);
    if (!project) {
      log.error("job references missing project");
      await this.store.completeJob(job.id, { status: "failed", error: "missing project" });
      return;
    }

    // Schedule a progress nudge only for builds slow enough to warrant one.
    let progressSent = false;
    const progressTimer = setTimeout(() => {
      progressSent = true;
      void this.notifier.text(project.ownerId, msg.progress(job.artifactType));
    }, this.progressAfterMs);
    if (typeof progressTimer === "object" && "unref" in progressTimer) progressTimer.unref();

    log.info("processing job", { progressAfterMs: this.progressAfterMs });
    try {
      const result = await this.runWithTimeout(job, project);
      await this.applyOutcome(job, project, result, log);
    } catch (err) {
      // Unexpected throw (not an adapter-classified outcome). Treat as unknown —
      // we cannot be sure the mutation did not partially apply.
      log.error("unexpected job error → unknown", { err: String(err) });
      await this.store.updateProject(project.id, { status: "unknown" });
      await this.store.completeJob(job.id, { status: "unknown", error: String(err) });
      await this.notifier.text(project.ownerId, msg.unknownOutcome(job.artifactType));
    } finally {
      clearTimeout(progressTimer);
      log.debug("job finished", { progressSent });
    }
  }

  // Bound the mutation by the job timeout. If the timer wins, the outcome is
  // "unknown" (no duplicate creation, no retry).
  private runWithTimeout(job: Job, project: Project): Promise<ReplitMutationResult> {
    const work: Promise<ReplitMutationResult> =
      job.type === "create"
        ? this.replit.create({
            artifactType: job.artifactType,
            prompt: job.prompt,
            idempotencyKey: job.idempotencyKey,
          })
        : project.replitRef
          ? this.replit.revise({
              projectRef: project.replitRef,
              artifactType: job.artifactType,
              prompt: job.prompt,
              idempotencyKey: job.idempotencyKey,
            })
          : Promise.resolve<ReplitMutationResult>({
              outcome: "failed",
              retriable: false,
              error: "cannot revise: project has no Replit reference yet",
            });

    const timeout = new Promise<ReplitMutationResult>((resolve) => {
      const t = setTimeout(() => resolve({ outcome: "unknown", error: "timeout" }), this.timeoutMs);
      if (typeof t === "object" && "unref" in t) t.unref();
    });

    return Promise.race([work, timeout]);
  }

  private async applyOutcome(
    job: Job,
    project: Project,
    result: ReplitMutationResult,
    log: Logger,
  ): Promise<void> {
    if (result.outcome === "success") {
      // The Replit Agent builds asynchronously: a "building" result means the
      // request was accepted and the shareUrl is live but still filling in. We
      // send the link now and stream staged progress, rather than claiming it's
      // already done (which is why an immediately-opened link "isn't the project
      // yet"). The fake/instant adapter reports building=false → done now.
      const building = result.building === true;
      const updated = await this.store.updateProject(project.id, {
        status: building ? "building" : "ready",
        replitRef: result.projectRef ?? project.replitRef,
        title: result.title ?? project.title,
        shareUrl: result.shareUrl ?? project.shareUrl,
        previewUrl: result.previewImageUrl ?? project.previewUrl,
        lastSummary: result.summary ?? project.lastSummary,
      });
      await this.store.completeJob(job.id, {
        status: "succeeded",
        result: {
          outcome: "success",
          summary: result.summary,
          shareUrl: result.shareUrl,
          previewUrl: result.previewImageUrl,
          replitRef: result.projectRef,
          title: result.title,
        },
      });

      const url = updated.shareUrl ?? "";
      if (building) {
        log.info("job kicked off async build", { shareUrl: url });
        const started =
          job.type === "revise"
            ? msg.reviseStarted(job.artifactType, url)
            : msg.buildStarted(job.artifactType, url);
        await this.notifier.text(updated.ownerId, started);
        this.scheduleStagedProgress(updated.ownerId, job.artifactType, url);
      } else {
        log.info("job succeeded", { shareUrl: url });
        await this.notifier.completion(updated.ownerId, updated);
      }
      return;
    }

    if (result.outcome === "unknown") {
      await this.store.updateProject(project.id, { status: "unknown" });
      await this.store.completeJob(job.id, {
        status: "unknown",
        result: { outcome: "unknown", error: result.error },
        error: result.error ?? "uncertain outcome",
      });
      log.warn("job outcome unknown — not retrying", { error: result.error });
      await this.notifier.text(project.ownerId, msg.unknownOutcome(job.artifactType));
      return;
    }

    // failed
    await this.store.updateProject(project.id, { status: "failed" });
    await this.store.completeJob(job.id, {
      status: "failed",
      result: { outcome: "failed", error: result.error },
      error: result.error ?? "failed",
    });
    log.warn("job failed", { error: result.error, retriable: result.retriable });
    await this.notifier.text(project.ownerId, msg.failure(job.artifactType));
  }

  // Streams "still working" updates at intervals while the Agent builds, ending
  // with a "should be ready" nudge. Fire-and-forget with unref'd timers so it
  // never blocks the worker or keeps the process alive on its own.
  private scheduleStagedProgress(toId: string, type: ArtifactType, url: string): void {
    const stages = msg.buildProgress(type);
    const schedule = (text: string, step: number) => {
      const t = setTimeout(() => void this.notifier.text(toId, text), step * this.stageIntervalMs);
      if (typeof t === "object" && "unref" in t) t.unref();
    };
    stages.forEach((text, i) => schedule(text, i + 1));
    schedule(msg.buildLikelyReady(type, url), stages.length + 1);
  }
}
