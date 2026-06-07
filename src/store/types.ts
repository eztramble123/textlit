import type { ArtifactType, DeliveryUpdate } from "../domain/types.ts";

export type ProjectStatus =
  | "queued" // project row created, create job not yet finished
  | "building"
  | "revising"
  | "ready"
  | "failed"
  | "unknown"; // a mutation's outcome could not be confirmed

export interface Project {
  id: string;
  ownerId: string;
  artifactType: ArtifactType;
  replitRef: string | null;
  title: string | null;
  shareUrl: string | null;
  previewUrl: string | null;
  lastSummary: string | null;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
}

export type JobType = "create" | "revise";

export type JobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "unknown"; // mutation outcome unconfirmed; must NOT be blindly retried

export interface JobResult {
  outcome: "success" | "failed" | "unknown";
  summary?: string;
  shareUrl?: string;
  previewUrl?: string;
  replitRef?: string;
  title?: string;
  error?: string;
}

export interface Job {
  id: string;
  projectId: string;
  type: JobType;
  artifactType: ArtifactType;
  status: JobStatus;
  prompt: string; // enriched prompt actually sent to Replit
  idempotencyKey: string;
  originMessageId: string; // inbound message that triggered this job
  attempts: number;
  maxAttempts: number;
  lockedBy: string | null;
  lockedAt: string | null;
  runDeadline: string | null; // ISO; when running, the point past which it is "unknown"
  result: JobResult | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

// Persisted conversational state for the single owner: which project is active
// and whether we are waiting on an answer (category clarification or a scoped
// confirmation).
export type PendingState =
  | { kind: "none" }
  | { kind: "clarify_category"; prompt: string; originMessageId: string }
  | {
      kind: "confirm";
      reason: string;
      draft: {
        type: JobType;
        artifactType: ArtifactType;
        prompt: string; // raw user prompt; enriched at enqueue time
        projectId?: string; // present for revise; absent for create (project not made yet)
        originMessageId: string;
      };
    };

export interface OwnerState {
  ownerId: string;
  activeProjectId: string | null;
  pending: PendingState;
  updatedAt: string;
}

export interface NewProject {
  ownerId: string;
  artifactType: ArtifactType;
  status: ProjectStatus;
  title?: string | null;
}

export interface NewJob {
  projectId: string;
  type: JobType;
  artifactType: ArtifactType;
  prompt: string;
  idempotencyKey: string;
  originMessageId: string;
  maxAttempts?: number;
}

export interface Store {
  // --- Deduplication (by Sendblue message_handle) ---------------------------
  // Returns true if this is the first time we've seen the message, false if it
  // is a duplicate that should be ignored.
  recordInboundOnce(input: {
    providerMessageId: string;
    senderId: string;
    intent?: string;
  }): Promise<boolean>;

  // --- Projects -------------------------------------------------------------
  createProject(p: NewProject): Promise<Project>;
  getProject(id: string): Promise<Project | null>;
  listProjects(ownerId: string): Promise<Project[]>;
  updateProject(id: string, patch: Partial<Omit<Project, "id" | "createdAt">>): Promise<Project>;

  // --- Owner conversational state -------------------------------------------
  getOwnerState(ownerId: string): Promise<OwnerState>;
  setOwnerState(
    ownerId: string,
    patch: Partial<Pick<OwnerState, "activeProjectId" | "pending">>,
  ): Promise<OwnerState>;

  // --- Jobs -----------------------------------------------------------------
  // Idempotent: if a job with the same idempotencyKey already exists, returns it
  // instead of creating a duplicate.
  enqueueJob(j: NewJob): Promise<Job>;
  getJob(id: string): Promise<Job | null>;
  getJobByIdempotencyKey(key: string): Promise<Job | null>;
  listJobsForProject(projectId: string): Promise<Job[]>;

  // Atomically claim the next runnable job for a worker. Enforces one running
  // mutation per project. Sets status=running, locked_by, run_deadline.
  claimNextJob(workerId: string, timeoutMs: number): Promise<Job | null>;

  // Terminal transition for a claimed job.
  completeJob(
    id: string,
    patch: { status: Exclude<JobStatus, "running">; result?: JobResult | null; error?: string | null },
  ): Promise<Job>;

  // Requeue a job that failed in a retriable way (mutation provably NOT applied).
  requeueJob(id: string): Promise<Job>;

  // Reconcile jobs left "running" past their deadline (worker death or MCP
  // timeout). They become "unknown" — never blindly retried. Returns the
  // reconciled jobs so the caller can notify the user.
  reconcileStaleRunning(now?: Date): Promise<Job[]>;

  // --- Deliveries / SMS fallback -------------------------------------------
  recordDelivery(d: DeliveryUpdate): Promise<void>;
  getDelivery(providerMessageId: string): Promise<DeliveryUpdate | null>;

  // --- Small durable key/value (e.g. the rotating Replit OAuth refresh token) -
  getKv(key: string): Promise<string | null>;
  setKv(key: string, value: string): Promise<void>;

  // --- Lifecycle ------------------------------------------------------------
  close(): Promise<void>;
}
