import type { Logger } from "../logger.ts";
import type { ArtifactType } from "../domain/types.ts";
import type {
  CreateInput,
  ReplitAdapter,
  ReplitMutationResult,
  ReplitProjectInfo,
  ReviseInput,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Minimal MCP-over-HTTP (Streamable HTTP) JSON-RPC client.
//
// The Replit MCP server is reached over HTTP. We perform the `initialize`
// handshake once, then issue `tools/call`. Responses may be plain JSON or an
// SSE stream; both are handled. This is intentionally dependency-free and
// defensive: exact Replit tool names/result shapes are configurable
// (REPLIT_MCP_TOOLS) and field extraction is best-effort, because the precise
// schema is owned by Replit and may evolve. Replit's public MCP server is:
//   https://replit-mcp.com/server/mcp
// and currently exposes create_app_from_prompt, update_app_using_prompt,
// resolve_app_by_name, and ask_question. Textlit only needs create/update/ask
// because it stores replIds for projects it creates.
// ---------------------------------------------------------------------------

interface McpOptions {
  url: string;
  token?: string; // static bearer (testing); otherwise use getAccessToken
  getAccessToken?: () => Promise<string | undefined>;
  logger: Logger;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

type JsonRpcResult = { result?: any; error?: { code: number; message: string } };

// A network error that happened *before* the request could have been processed
// (connection refused / DNS failure). Only these are safe to treat as a clean
// failure; everything else is "unknown".
const isPreSendNetworkError = (err: unknown): boolean => {
  const code = (err as any)?.cause?.code ?? (err as any)?.code;
  return code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EAI_AGAIN";
};

class McpHttpClient {
  private opts: McpOptions;
  private fetchImpl: typeof fetch;
  private id = 0;
  private sessionId: string | undefined;
  private initialized = false;

  constructor(opts: McpOptions) {
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async rpc(method: string, params: unknown, timeoutMs: number): Promise<JsonRpcResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      };
      const bearer = this.opts.token ?? (this.opts.getAccessToken ? await this.opts.getAccessToken() : undefined);
      if (bearer) headers.authorization = `Bearer ${bearer}`;
      if (this.sessionId) headers["mcp-session-id"] = this.sessionId;

      const res = await this.fetchImpl(this.opts.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
        signal: controller.signal,
      });

      const sid = res.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;

      const ctype = res.headers.get("content-type") ?? "";
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 300)}`);
      }
      return ctype.includes("text/event-stream") ? parseSse(text) : (JSON.parse(text) as JsonRpcResult);
    } finally {
      clearTimeout(timer);
    }
  }

  // Fire-and-forget JSON-RPC notification (no id, no response expected).
  private async notify(method: string, params: unknown): Promise<void> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    const bearer = this.opts.token ?? (this.opts.getAccessToken ? await this.opts.getAccessToken() : undefined);
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    await this.fetchImpl(this.opts.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
    }).catch(() => {
      /* notifications are best-effort */
    });
  }

  private async ensureInit(): Promise<void> {
    if (this.initialized) return;
    await this.rpc(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "textlit", version: "0.1.0" },
      },
      Math.min(this.opts.timeoutMs, 30_000),
    );
    // The MCP spec requires this after a successful initialize.
    await this.notify("notifications/initialized", {});
    this.initialized = true;
  }

  async listTools(): Promise<Array<{ name: string; description?: string }>> {
    await this.ensureInit();
    const res = await this.rpc("tools/list", {}, Math.min(this.opts.timeoutMs, 30_000));
    if (res.error) throw new Error(`tools/list failed: ${res.error.message}`);
    return res.result?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<any> {
    await this.ensureInit();
    const res = await this.rpc("tools/call", { name, arguments: args }, this.opts.timeoutMs);
    if (res.error) {
      const err = new Error(`MCP tool error: ${res.error.message}`);
      (err as any).mcpToolError = true;
      throw err;
    }
    return res.result;
  }
}

// Parse the last JSON-RPC payload out of an SSE response body.
const parseSse = (body: string): JsonRpcResult => {
  let last: JsonRpcResult = {};
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      const data = line.slice(5).trim();
      if (data && data !== "[DONE]") {
        try {
          last = JSON.parse(data);
        } catch {
          /* skip non-JSON keepalives */
        }
      }
    }
  }
  return last;
};

// Pull our domain fields out of an MCP tool result, tolerating a range of
// shapes: structuredContent, JSON inside a text block, or a bare URL.
const extract = (result: any): Omit<ReplitMutationResult, "outcome"> => {
  const candidates: any[] = [];
  if (result?.structuredContent) candidates.push(result.structuredContent);
  for (const block of result?.content ?? []) {
    if (block?.type === "text" && typeof block.text === "string") {
      try {
        candidates.push(JSON.parse(block.text));
      } catch {
        const url = /(https?:\/\/\S+)/.exec(block.text)?.[1];
        if (url) candidates.push({ shareUrl: url });
      }
    }
  }
  const merged = Object.assign({}, ...candidates.reverse());
  // The Agent builds asynchronously; any non-terminal phase (e.g. "creating")
  // means the build is still in progress and the link will keep filling in.
  const phase = typeof merged.phase === "string" ? merged.phase.toLowerCase() : "";
  const TERMINAL = ["complete", "completed", "done", "ready", "deployed", "finished", "success"];
  return {
    projectRef: merged.projectRef ?? merged.replId ?? merged.app_id ?? merged.id ?? merged.appId,
    title: merged.title ?? merged.name ?? merged.userSpecifiedAppName,
    summary: merged.summary ?? merged.description,
    previewImageUrl: merged.previewImageUrl ?? merged.preview ?? merged.screenshot,
    shareUrl: merged.shareUrl ?? merged.replUrl ?? merged.url ?? merged.deploymentUrl,
    building: phase !== "" && !TERMINAL.includes(phase),
  };
};

// Maps Textlit artifact types to Replit Agent `app_stack` enum values.
const STACK_BY_ARTIFACT: Record<ArtifactType, string> = {
  slides: "slides",
  animation: "animation",
  app: "react_website",
  mobile_app: "mobile_app",
  game: "3d_game",
  document: "document",
  spreadsheet: "spreadsheet",
  dataviz: "data_visualization",
  design: "design",
};

const revisionArgs = (projectRef: string, prompt: string): Record<string, unknown> => ({
  replId: projectRef,
  changeDescription: prompt,
  userQuotes: null,
  attachmentSummary: null,
});

export class ReplitMcpAdapter implements ReplitAdapter {
  private client: McpHttpClient;
  private tools: { create: string; revise: string; inspect: string; url: string };
  private logger: Logger;

  constructor(opts: McpOptions & { tools: ReplitMcpAdapter["tools"] }) {
    this.client = new McpHttpClient(opts);
    this.tools = opts.tools;
    this.logger = opts.logger;
  }

  private async mutate(
    tool: string,
    args: Record<string, unknown>,
  ): Promise<ReplitMutationResult> {
    try {
      const result = await this.client.callTool(tool, args);
      if (result?.isError) {
        return { outcome: "failed", retriable: false, error: stringifyToolError(result) };
      }
      return { outcome: "success", ...extract(result) };
    } catch (err) {
      // Classify carefully — this is the heart of "never blindly retry uncertain
      // Replit mutations".
      if ((err as any)?.name === "AbortError") {
        this.logger.warn("replit mcp call timed out", { tool });
        return { outcome: "unknown", error: "timeout" };
      }
      if (isPreSendNetworkError(err)) {
        // Request never reached the server → mutation definitely did not apply.
        return { outcome: "failed", retriable: true, error: String((err as Error).message) };
      }
      if ((err as any)?.mcpToolError) {
        return { outcome: "failed", retriable: false, error: String((err as Error).message) };
      }
      // Anything else (response lost mid-flight, parse error after send, etc.)
      // is genuinely uncertain.
      this.logger.error("replit mcp call uncertain", { tool, err: String(err) });
      return { outcome: "unknown", error: String((err as Error).message) };
    }
  }

  // Read-only connectivity/auth check — lists the server's tools without
  // triggering a build (no Agent credits spent).
  async listTools(): Promise<Array<{ name: string; description?: string }>> {
    return this.client.listTools();
  }

  async create(input: CreateInput): Promise<ReplitMutationResult> {
    return this.mutate(this.tools.create, {
      appDescription: input.prompt,
      app_stack: STACK_BY_ARTIFACT[input.artifactType],
      userSpecifiedAppName: null,
      userQuotes: null,
      attachmentSummary: null,
    });
  }

  async revise(input: ReviseInput): Promise<ReplitMutationResult> {
    return this.mutate(this.tools.revise, revisionArgs(input.projectRef, input.prompt));
  }

  async inspect(projectRef: string): Promise<ReplitProjectInfo> {
    try {
      const result = await this.client.callTool(this.tools.inspect, {
        replId: projectRef,
        question: "What is the current build status, app name, and shareable Replit URL?",
      });
      const e = extract(result);
      return { projectRef, title: e.title, summary: e.summary, previewImageUrl: e.previewImageUrl, shareUrl: e.shareUrl, status: "ready" };
    } catch (err) {
      this.logger.warn("replit mcp inspect failed", { err: String(err) });
      return { projectRef, status: "unknown" };
    }
  }

  async getShareableUrl(projectRef: string): Promise<string> {
    const result = await this.client.callTool(this.tools.url, {
      replId: projectRef,
      question: "Return only the shareable Replit URL for this app.",
    });
    const url = extract(result).shareUrl;
    if (!url) throw new Error("no shareable url returned");
    return url;
  }
}

const stringifyToolError = (result: any): string => {
  const block = (result?.content ?? []).find((b: any) => b?.type === "text");
  return block?.text ?? "tool reported isError";
};
