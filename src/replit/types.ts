import type { ArtifactType } from "../domain/types.ts";

// Outcome of a Replit mutation:
//  - success: mutation applied; result fields populated.
//  - failed:  mutation provably did NOT apply (safe to retry if retriable).
//  - unknown: we could not confirm whether the mutation applied (timeout,
//             transport loss). MUST NOT be blindly retried — that risks a
//             duplicate creation.
export type ReplitOutcome = "success" | "failed" | "unknown";

export interface ReplitMutationResult {
  outcome: ReplitOutcome;
  projectRef?: string;
  title?: string;
  summary?: string;
  previewImageUrl?: string;
  shareUrl?: string;
  error?: string;
  retriable?: boolean; // only meaningful when outcome === "failed"
  // True when the Agent accepted the request and is still building
  // asynchronously (e.g. phase="creating"). The shareUrl is live and shows
  // progress; there is no completion callback, so we reply with the link now.
  building?: boolean;
}

export interface CreateInput {
  artifactType: ArtifactType;
  prompt: string; // already enriched with the artifact type
  idempotencyKey: string;
}

export interface ReviseInput {
  projectRef: string;
  artifactType: ArtifactType;
  prompt: string;
  idempotencyKey: string;
}

export interface ReplitProjectInfo {
  projectRef: string;
  title?: string;
  summary?: string;
  previewImageUrl?: string;
  shareUrl?: string;
  status?: string;
}

// The Replit adapter the spec calls for: create, revise, inspect, and retrieve
// shareable URLs.
export interface ReplitAdapter {
  create(input: CreateInput): Promise<ReplitMutationResult>;
  revise(input: ReviseInput): Promise<ReplitMutationResult>;
  inspect(projectRef: string): Promise<ReplitProjectInfo>;
  getShareableUrl(projectRef: string): Promise<string>;
}
