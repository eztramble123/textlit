import { test } from "node:test";
import assert from "node:assert/strict";
import { ReplitMcpAdapter } from "../src/replit/mcp.ts";
import { silentLogger } from "./helpers.ts";

type RpcCall = {
  method: string;
  params: any;
  headers: Headers;
};

const buildAdapter = () => {
  const calls: RpcCall[] = [];
  const fetchImpl = (async (_url: any, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({
      method: body.method,
      params: body.params,
      headers: new Headers(init.headers),
    });
    const result =
      body.method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "replit" } }
        : {
            structuredContent: {
              phase: "creating",
              replId: "d44d994b-96e1-4a1c-8085-88401b870a9a",
              replUrl: "https://replit.com/@textlit/App-Name",
            },
          };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "mcp-session-id": "session-1",
      },
    });
  }) as typeof fetch;

  const adapter = new ReplitMcpAdapter({
    url: "https://replit-mcp.com/server/mcp",
    token: "test-token",
    tools: {
      create: "create_app_from_prompt",
      revise: "update_app_using_prompt",
      inspect: "ask_question",
      url: "ask_question",
    },
    timeoutMs: 1000,
    logger: silentLogger,
    fetchImpl,
  });
  return { adapter, calls };
};

test("create calls Replit's documented create_app_from_prompt tool", async () => {
  const { adapter, calls } = buildAdapter();

  const result = await adapter.create({
    artifactType: "app",
    prompt: "Build a tip calculator",
    idempotencyKey: "job_1",
  });

  assert.equal(result.outcome, "success");
  assert.equal(result.projectRef, "d44d994b-96e1-4a1c-8085-88401b870a9a");
  assert.equal(result.shareUrl, "https://replit.com/@textlit/App-Name");
  assert.equal(result.building, true);

  const call = calls.find((c) => c.method === "tools/call")!;
  assert.equal(call.headers.get("authorization"), "Bearer test-token");
  assert.equal(call.headers.get("mcp-session-id"), "session-1");
  assert.deepEqual(call.params, {
    name: "create_app_from_prompt",
    arguments: {
      appDescription: "Build a tip calculator",
      app_stack: "react_website",
      userSpecifiedAppName: null,
      userQuotes: null,
      attachmentSummary: null,
    },
  });
});

test("revise calls Replit's documented update_app_using_prompt tool", async () => {
  const { adapter, calls } = buildAdapter();

  const result = await adapter.revise({
    projectRef: "d44d994b-96e1-4a1c-8085-88401b870a9a",
    artifactType: "app",
    prompt: "Add dark mode",
    idempotencyKey: "job_2",
  });

  assert.equal(result.outcome, "success");
  const call = calls.find((c) => c.method === "tools/call")!;
  assert.deepEqual(call.params, {
    name: "update_app_using_prompt",
    arguments: {
      replId: "d44d994b-96e1-4a1c-8085-88401b870a9a",
      changeDescription: "Add dark mode",
      userQuotes: null,
      attachmentSummary: null,
    },
  });
});
