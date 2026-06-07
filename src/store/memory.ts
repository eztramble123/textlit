import { newId } from "../ids.ts";
import type { DeliveryUpdate } from "../domain/types.ts";
import type {
  Job,
  JobResult,
  JobStatus,
  NewJob,
  NewProject,
  OwnerState,
  Project,
  Store,
} from "./types.ts";

// In-memory Store. Used for tests and as a zero-config local-dev backend. It
// faithfully reproduces the Postgres semantics (idempotent dedup/enqueue,
// per-project serialization on claim, deadline reconciliation) so the same
// pipeline/worker code exercises both backends. JavaScript's single-threaded
// event loop gives us the atomicity each method relies on — no await happens
// between reading and writing shared state inside a method.
export class InMemoryStore implements Store {
  private processed = new Map<string, { senderId: string; intent?: string; receivedAt: string }>();
  private projects = new Map<string, Project>();
  private jobs = new Map<string, Job>();
  private jobsByKey = new Map<string, string>();
  private ownerStates = new Map<string, OwnerState>();
  private deliveries = new Map<string, DeliveryUpdate>();

  // Monotonic creation sequence. Wall-clock timestamps collide at millisecond
  // resolution under fast/test traffic, so ordering (newest project first, FIFO
  // jobs) is keyed on this instead of createdAt.
  private counter = 0;
  private seqOf = new Map<string, number>();

  private now(): string {
    return new Date().toISOString();
  }
  private clone<T>(v: T): T {
    return structuredClone(v);
  }

  async recordInboundOnce(input: {
    providerMessageId: string;
    senderId: string;
    intent?: string;
  }): Promise<boolean> {
    if (this.processed.has(input.providerMessageId)) return false;
    this.processed.set(input.providerMessageId, {
      senderId: input.senderId,
      intent: input.intent,
      receivedAt: this.now(),
    });
    return true;
  }

  async createProject(p: NewProject): Promise<Project> {
    const ts = this.now();
    const project: Project = {
      id: newId("proj"),
      ownerId: p.ownerId,
      artifactType: p.artifactType,
      replitRef: null,
      title: p.title ?? null,
      shareUrl: null,
      previewUrl: null,
      lastSummary: null,
      status: p.status,
      createdAt: ts,
      updatedAt: ts,
    };
    this.projects.set(project.id, project);
    this.seqOf.set(project.id, this.counter++);
    return this.clone(project);
  }

  async getProject(id: string): Promise<Project | null> {
    const p = this.projects.get(id);
    return p ? this.clone(p) : null;
  }

  async listProjects(ownerId: string): Promise<Project[]> {
    return [...this.projects.values()]
      .filter((p) => p.ownerId === ownerId)
      .sort((a, b) => (this.seqOf.get(b.id) ?? 0) - (this.seqOf.get(a.id) ?? 0)) // newest first
      .map((p) => this.clone(p));
  }

  async updateProject(
    id: string,
    patch: Partial<Omit<Project, "id" | "createdAt">>,
  ): Promise<Project> {
    const p = this.projects.get(id);
    if (!p) throw new Error(`project not found: ${id}`);
    const next: Project = { ...p, ...patch, id: p.id, createdAt: p.createdAt, updatedAt: this.now() };
    this.projects.set(id, next);
    return this.clone(next);
  }

  async getOwnerState(ownerId: string): Promise<OwnerState> {
    const existing = this.ownerStates.get(ownerId);
    if (existing) return this.clone(existing);
    return { ownerId, activeProjectId: null, pending: { kind: "none" }, updatedAt: this.now() };
  }

  async setOwnerState(
    ownerId: string,
    patch: Partial<Pick<OwnerState, "activeProjectId" | "pending">>,
  ): Promise<OwnerState> {
    const current = await this.getOwnerState(ownerId);
    const next: OwnerState = { ...current, ...patch, ownerId, updatedAt: this.now() };
    this.ownerStates.set(ownerId, next);
    return this.clone(next);
  }

  async enqueueJob(j: NewJob): Promise<Job> {
    const existingId = this.jobsByKey.get(j.idempotencyKey);
    if (existingId) {
      const existing = this.jobs.get(existingId)!;
      return this.clone(existing);
    }
    const ts = this.now();
    const job: Job = {
      id: newId("job"),
      projectId: j.projectId,
      type: j.type,
      artifactType: j.artifactType,
      status: "queued",
      prompt: j.prompt,
      idempotencyKey: j.idempotencyKey,
      originMessageId: j.originMessageId,
      attempts: 0,
      maxAttempts: j.maxAttempts ?? 1,
      lockedBy: null,
      lockedAt: null,
      runDeadline: null,
      result: null,
      error: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.jobs.set(job.id, job);
    this.jobsByKey.set(job.idempotencyKey, job.id);
    this.seqOf.set(job.id, this.counter++);
    return this.clone(job);
  }

  async getJob(id: string): Promise<Job | null> {
    const j = this.jobs.get(id);
    return j ? this.clone(j) : null;
  }

  async getJobByIdempotencyKey(key: string): Promise<Job | null> {
    const id = this.jobsByKey.get(key);
    return id ? this.clone(this.jobs.get(id)!) : null;
  }

  async listJobsForProject(projectId: string): Promise<Job[]> {
    return [...this.jobs.values()]
      .filter((j) => j.projectId === projectId)
      .sort((a, b) => (this.seqOf.get(a.id) ?? 0) - (this.seqOf.get(b.id) ?? 0)) // FIFO
      .map((j) => this.clone(j));
  }

  async claimNextJob(workerId: string, timeoutMs: number): Promise<Job | null> {
    const runningProjects = new Set(
      [...this.jobs.values()].filter((j) => j.status === "running").map((j) => j.projectId),
    );
    const candidate = [...this.jobs.values()]
      .filter((j) => j.status === "queued" && !runningProjects.has(j.projectId))
      .sort((a, b) => (this.seqOf.get(a.id) ?? 0) - (this.seqOf.get(b.id) ?? 0))[0];
    if (!candidate) return null;

    const now = new Date();
    candidate.status = "running";
    candidate.lockedBy = workerId;
    candidate.lockedAt = now.toISOString();
    candidate.runDeadline = new Date(now.getTime() + timeoutMs).toISOString();
    candidate.attempts += 1;
    candidate.updatedAt = now.toISOString();
    return this.clone(candidate);
  }

  async completeJob(
    id: string,
    patch: { status: Exclude<JobStatus, "running">; result?: JobResult | null; error?: string | null },
  ): Promise<Job> {
    const j = this.jobs.get(id);
    if (!j) throw new Error(`job not found: ${id}`);
    j.status = patch.status;
    if (patch.result !== undefined) j.result = patch.result;
    if (patch.error !== undefined) j.error = patch.error;
    j.lockedBy = null;
    j.lockedAt = null;
    j.runDeadline = null;
    j.updatedAt = this.now();
    return this.clone(j);
  }

  async requeueJob(id: string): Promise<Job> {
    const j = this.jobs.get(id);
    if (!j) throw new Error(`job not found: ${id}`);
    j.status = "queued";
    j.lockedBy = null;
    j.lockedAt = null;
    j.runDeadline = null;
    j.updatedAt = this.now();
    return this.clone(j);
  }

  async reconcileStaleRunning(now: Date = new Date()): Promise<Job[]> {
    const stale: Job[] = [];
    for (const j of this.jobs.values()) {
      if (j.status === "running" && j.runDeadline && new Date(j.runDeadline) < now) {
        j.status = "unknown";
        j.error = j.error ?? "reconciled: running past deadline (worker death or MCP timeout)";
        j.lockedBy = null;
        j.lockedAt = null;
        j.runDeadline = null;
        j.updatedAt = this.now();
        stale.push(this.clone(j));
      }
    }
    return stale;
  }

  async recordDelivery(d: DeliveryUpdate): Promise<void> {
    this.deliveries.set(d.providerMessageId, this.clone(d));
  }

  async getDelivery(providerMessageId: string): Promise<DeliveryUpdate | null> {
    const d = this.deliveries.get(providerMessageId);
    return d ? this.clone(d) : null;
  }

  private kv = new Map<string, string>();
  async getKv(key: string): Promise<string | null> {
    return this.kv.get(key) ?? null;
  }
  async setKv(key: string, value: string): Promise<void> {
    this.kv.set(key, value);
  }

  async close(): Promise<void> {
    // nothing to release
  }
}
