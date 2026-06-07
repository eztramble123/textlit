import pkg from "pg";
import { makePool } from "./pgPool.ts";
import { newId } from "../ids.ts";
import type { DeliveryUpdate } from "../domain/types.ts";
import type {
  Job,
  JobResult,
  JobStatus,
  NewJob,
  NewProject,
  OwnerState,
  PendingState,
  Project,
  Store,
} from "./types.ts";

const { Pool } = pkg;
type Pool = InstanceType<typeof Pool>;

const iso = (v: unknown): string =>
  v instanceof Date ? v.toISOString() : String(v);

const mapProject = (r: any): Project => ({
  id: r.id,
  ownerId: r.owner_id,
  artifactType: r.artifact_type,
  replitRef: r.replit_ref,
  title: r.title,
  shareUrl: r.share_url,
  previewUrl: r.preview_url,
  lastSummary: r.last_summary,
  status: r.status,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

const mapJob = (r: any): Job => ({
  id: r.id,
  projectId: r.project_id,
  type: r.type,
  artifactType: r.artifact_type,
  status: r.status,
  prompt: r.prompt,
  idempotencyKey: r.idempotency_key,
  originMessageId: r.origin_message_id,
  attempts: r.attempts,
  maxAttempts: r.max_attempts,
  lockedBy: r.locked_by,
  lockedAt: r.locked_at ? iso(r.locked_at) : null,
  runDeadline: r.run_deadline ? iso(r.run_deadline) : null,
  result: (r.result as JobResult | null) ?? null,
  error: r.error,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

// Postgres-backed Store. This is the durable production backend: queued work
// survives a Reserved VM restart, claims are serialized per project via row
// locks, and timed-out mutations reconcile to "unknown".
export class PostgresStore implements Store {
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = makePool(connectionString);
  }

  async recordInboundOnce(input: {
    providerMessageId: string;
    senderId: string;
    intent?: string;
  }): Promise<boolean> {
    const res = await this.pool.query(
      `INSERT INTO processed_messages (provider_message_id, sender_id, intent)
       VALUES ($1, $2, $3)
       ON CONFLICT (provider_message_id) DO NOTHING`,
      [input.providerMessageId, input.senderId, input.intent ?? null],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async createProject(p: NewProject): Promise<Project> {
    const res = await this.pool.query(
      `INSERT INTO projects (id, owner_id, artifact_type, title, status)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [newId("proj"), p.ownerId, p.artifactType, p.title ?? null, p.status],
    );
    return mapProject(res.rows[0]);
  }

  async getProject(id: string): Promise<Project | null> {
    const res = await this.pool.query(`SELECT * FROM projects WHERE id = $1`, [id]);
    return res.rows[0] ? mapProject(res.rows[0]) : null;
  }

  async listProjects(ownerId: string): Promise<Project[]> {
    const res = await this.pool.query(
      `SELECT * FROM projects WHERE owner_id = $1 ORDER BY seq DESC`,
      [ownerId],
    );
    return res.rows.map(mapProject);
  }

  async updateProject(
    id: string,
    patch: Partial<Omit<Project, "id" | "createdAt">>,
  ): Promise<Project> {
    const cols: Record<string, string> = {
      ownerId: "owner_id",
      artifactType: "artifact_type",
      replitRef: "replit_ref",
      title: "title",
      shareUrl: "share_url",
      previewUrl: "preview_url",
      lastSummary: "last_summary",
      status: "status",
    };
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [k, v] of Object.entries(patch)) {
      const col = cols[k];
      if (!col) continue;
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    }
    sets.push(`updated_at = now()`);
    vals.push(id);
    const res = await this.pool.query(
      `UPDATE projects SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING *`,
      vals,
    );
    if (!res.rows[0]) throw new Error(`project not found: ${id}`);
    return mapProject(res.rows[0]);
  }

  async getOwnerState(ownerId: string): Promise<OwnerState> {
    const res = await this.pool.query(`SELECT * FROM owner_state WHERE owner_id = $1`, [ownerId]);
    const r = res.rows[0];
    if (!r) {
      return { ownerId, activeProjectId: null, pending: { kind: "none" }, updatedAt: iso(new Date()) };
    }
    return {
      ownerId: r.owner_id,
      activeProjectId: r.active_project_id,
      pending: (r.pending as PendingState) ?? { kind: "none" },
      updatedAt: iso(r.updated_at),
    };
  }

  async setOwnerState(
    ownerId: string,
    patch: Partial<Pick<OwnerState, "activeProjectId" | "pending">>,
  ): Promise<OwnerState> {
    const current = await this.getOwnerState(ownerId);
    const next: OwnerState = {
      ...current,
      ...patch,
      ownerId,
      updatedAt: iso(new Date()),
    };
    const res = await this.pool.query(
      `INSERT INTO owner_state (owner_id, active_project_id, pending, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (owner_id) DO UPDATE
         SET active_project_id = EXCLUDED.active_project_id,
             pending = EXCLUDED.pending,
             updated_at = now()
       RETURNING *`,
      [ownerId, next.activeProjectId, JSON.stringify(next.pending)],
    );
    const r = res.rows[0];
    return {
      ownerId: r.owner_id,
      activeProjectId: r.active_project_id,
      pending: r.pending as PendingState,
      updatedAt: iso(r.updated_at),
    };
  }

  async enqueueJob(j: NewJob): Promise<Job> {
    const res = await this.pool.query(
      `INSERT INTO jobs (id, project_id, type, artifact_type, prompt, idempotency_key, origin_message_id, max_attempts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      [
        newId("job"),
        j.projectId,
        j.type,
        j.artifactType,
        j.prompt,
        j.idempotencyKey,
        j.originMessageId,
        j.maxAttempts ?? 1,
      ],
    );
    if (res.rows[0]) return mapJob(res.rows[0]);
    const existing = await this.getJobByIdempotencyKey(j.idempotencyKey);
    if (!existing) throw new Error("enqueueJob: conflict but no existing job found");
    return existing;
  }

  async getJob(id: string): Promise<Job | null> {
    const res = await this.pool.query(`SELECT * FROM jobs WHERE id = $1`, [id]);
    return res.rows[0] ? mapJob(res.rows[0]) : null;
  }

  async getJobByIdempotencyKey(key: string): Promise<Job | null> {
    const res = await this.pool.query(`SELECT * FROM jobs WHERE idempotency_key = $1`, [key]);
    return res.rows[0] ? mapJob(res.rows[0]) : null;
  }

  async listJobsForProject(projectId: string): Promise<Job[]> {
    const res = await this.pool.query(
      `SELECT * FROM jobs WHERE project_id = $1 ORDER BY seq ASC`,
      [projectId],
    );
    return res.rows.map(mapJob);
  }

  async claimNextJob(workerId: string, timeoutMs: number): Promise<Job | null> {
    // Pick the oldest queued job whose project has no running job, lock the row
    // with SKIP LOCKED so concurrent workers never grab the same one, and flip
    // it to running with a deadline. This is the per-project serialization point.
    const res = await this.pool.query(
      `UPDATE jobs SET
         status = 'running',
         locked_by = $1,
         locked_at = now(),
         run_deadline = now() + ($2::bigint * interval '1 millisecond'),
         attempts = attempts + 1,
         updated_at = now()
       WHERE id = (
         SELECT j.id FROM jobs j
         WHERE j.status = 'queued'
           AND NOT EXISTS (
             SELECT 1 FROM jobs r
             WHERE r.project_id = j.project_id AND r.status = 'running'
           )
         ORDER BY j.seq
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       RETURNING *`,
      [workerId, timeoutMs],
    );
    return res.rows[0] ? mapJob(res.rows[0]) : null;
  }

  async completeJob(
    id: string,
    patch: { status: Exclude<JobStatus, "running">; result?: JobResult | null; error?: string | null },
  ): Promise<Job> {
    const res = await this.pool.query(
      `UPDATE jobs SET
         status = $2,
         result = COALESCE($3::jsonb, result),
         error = $4,
         locked_by = NULL,
         locked_at = NULL,
         run_deadline = NULL,
         updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [id, patch.status, patch.result ? JSON.stringify(patch.result) : null, patch.error ?? null],
    );
    if (!res.rows[0]) throw new Error(`job not found: ${id}`);
    return mapJob(res.rows[0]);
  }

  async requeueJob(id: string): Promise<Job> {
    const res = await this.pool.query(
      `UPDATE jobs SET status='queued', locked_by=NULL, locked_at=NULL, run_deadline=NULL, updated_at=now()
       WHERE id = $1 RETURNING *`,
      [id],
    );
    if (!res.rows[0]) throw new Error(`job not found: ${id}`);
    return mapJob(res.rows[0]);
  }

  async reconcileStaleRunning(now: Date = new Date()): Promise<Job[]> {
    const res = await this.pool.query(
      `UPDATE jobs SET
         status = 'unknown',
         error = COALESCE(error, 'reconciled: running past deadline (worker death or MCP timeout)'),
         locked_by = NULL, locked_at = NULL, run_deadline = NULL, updated_at = now()
       WHERE status = 'running' AND run_deadline IS NOT NULL AND run_deadline < $1
       RETURNING *`,
      [now.toISOString()],
    );
    return res.rows.map(mapJob);
  }

  async recordDelivery(d: DeliveryUpdate): Promise<void> {
    await this.pool.query(
      `INSERT INTO deliveries (provider_message_id, status, is_sms_fallback, error_code, error_message, raw, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (provider_message_id) DO UPDATE
         SET status = EXCLUDED.status,
             is_sms_fallback = EXCLUDED.is_sms_fallback,
             error_code = EXCLUDED.error_code,
             error_message = EXCLUDED.error_message,
             raw = EXCLUDED.raw,
             updated_at = now()`,
      [
        d.providerMessageId,
        d.status,
        d.isSmsFallback,
        d.errorCode ?? null,
        d.errorMessage ?? null,
        JSON.stringify(d.raw ?? null),
      ],
    );
  }

  async getDelivery(providerMessageId: string): Promise<DeliveryUpdate | null> {
    const res = await this.pool.query(`SELECT * FROM deliveries WHERE provider_message_id = $1`, [
      providerMessageId,
    ]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      channel: "sendblue",
      providerMessageId: r.provider_message_id,
      status: r.status,
      isSmsFallback: r.is_sms_fallback,
      errorCode: r.error_code ?? undefined,
      errorMessage: r.error_message ?? undefined,
      raw: r.raw,
    };
  }

  async getKv(key: string): Promise<string | null> {
    const res = await this.pool.query(`SELECT value FROM kv WHERE key = $1`, [key]);
    return res.rows[0]?.value ?? null;
  }

  async setKv(key: string, value: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO kv (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, value],
    );
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
