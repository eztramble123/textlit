import { newId } from "../ids.ts";
import { ARTIFACT_LABELS } from "../domain/types.ts";
import { deriveTitle } from "../domain/prompt.ts";
import type {
  CreateInput,
  ReplitAdapter,
  ReplitMutationResult,
  ReplitProjectInfo,
  ReviseInput,
} from "./types.ts";

export interface FakeReplitOptions {
  // Simulate a mutation that does not return within the worker's timeout. The
  // promise still settles eventually (with an unref'd timer) so it never keeps
  // the process alive, but the worker's deadline fires first → "unknown".
  hangCreate?: boolean;
  hangRevise?: boolean;
  hangMs?: number;
  // Simulate an explicit failure outcome.
  failCreate?: boolean;
  failRevise?: boolean;
  // Omit the preview image so the completion message must fall back to
  // summary + link only.
  noPreview?: boolean;
  // Add latency without exceeding the timeout (to exercise progress updates).
  delayMs?: number;
}

interface FakeProject {
  projectRef: string;
  artifactType: CreateInput["artifactType"];
  title: string;
  summary: string;
  shareUrl: string;
  previewImageUrl?: string;
  revisions: number;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    // don't hold the event loop open in tests
    if (typeof t === "object" && "unref" in t) t.unref();
  });

// Deterministic, offline Replit stand-in. Default adapter, and the backbone of
// the test suite: it produces real-looking projectRefs, shareable URLs, preview
// images, and summaries without any network.
export class FakeReplitAdapter implements ReplitAdapter {
  readonly projects = new Map<string, FakeProject>();
  options: FakeReplitOptions;
  createCalls = 0;
  reviseCalls = 0;

  constructor(options: FakeReplitOptions = {}) {
    this.options = options;
  }

  private buildProject(input: CreateInput): FakeProject {
    const ref = newId("repl");
    const title = deriveTitle(input.prompt);
    const label = ARTIFACT_LABELS[input.artifactType];
    const shareUrl = `https://replit.com/@textlit/${ref}`;
    return {
      projectRef: ref,
      artifactType: input.artifactType,
      title,
      summary: `Built a ${label}: ${title}.`,
      shareUrl,
      previewImageUrl: this.options.noPreview ? undefined : `${shareUrl}/preview.png`,
      revisions: 0,
    };
  }

  async create(input: CreateInput): Promise<ReplitMutationResult> {
    this.createCalls += 1;
    if (this.options.hangCreate) {
      await sleep(this.options.hangMs ?? 10_000);
    }
    if (this.options.delayMs) await sleep(this.options.delayMs);
    if (this.options.failCreate) {
      return { outcome: "failed", retriable: true, error: "simulated create failure" };
    }
    const project = this.buildProject(input);
    this.projects.set(project.projectRef, project);
    return {
      outcome: "success",
      projectRef: project.projectRef,
      title: project.title,
      summary: project.summary,
      previewImageUrl: project.previewImageUrl,
      shareUrl: project.shareUrl,
    };
  }

  async revise(input: ReviseInput): Promise<ReplitMutationResult> {
    this.reviseCalls += 1;
    if (this.options.hangRevise) {
      await sleep(this.options.hangMs ?? 10_000);
    }
    if (this.options.delayMs) await sleep(this.options.delayMs);
    if (this.options.failRevise) {
      return { outcome: "failed", retriable: true, error: "simulated revise failure" };
    }
    const project = this.projects.get(input.projectRef);
    if (!project) {
      return { outcome: "failed", retriable: false, error: `unknown project ${input.projectRef}` };
    }
    project.revisions += 1;
    project.summary = `Updated your ${ARTIFACT_LABELS[project.artifactType]} (revision ${project.revisions}).`;
    return {
      outcome: "success",
      projectRef: project.projectRef,
      title: project.title,
      summary: project.summary,
      previewImageUrl: project.previewImageUrl,
      shareUrl: project.shareUrl,
    };
  }

  async inspect(projectRef: string): Promise<ReplitProjectInfo> {
    const p = this.projects.get(projectRef);
    if (!p) return { projectRef, status: "not_found" };
    return {
      projectRef,
      title: p.title,
      summary: p.summary,
      previewImageUrl: p.previewImageUrl,
      shareUrl: p.shareUrl,
      status: "ready",
    };
  }

  async getShareableUrl(projectRef: string): Promise<string> {
    const p = this.projects.get(projectRef);
    if (!p) throw new Error(`unknown project ${projectRef}`);
    return p.shareUrl;
  }
}
