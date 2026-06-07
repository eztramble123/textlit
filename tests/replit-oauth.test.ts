import { test } from "node:test";
import assert from "node:assert/strict";
import { ReplitOAuth } from "../src/replit/oauth.ts";
import { ReplitMcpAdapter } from "../src/replit/mcp.ts";
import { silentLogger } from "./helpers.ts";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const TOOLS = {
  create: "create_app_from_prompt",
  revise: "update_app_using_prompt",
  inspect: "ask_question",
  url: "ask_question",
};

test("ReplitOAuth refreshes once and caches the access token", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return jsonResponse({ access_token: "acc-1", expires_in: 3600 });
  }) as unknown as typeof fetch;

  const oauth = new ReplitOAuth({
    tokenEndpoint: "https://replit.com/oidc/token",
    clientId: "client-1",
    refreshToken: "refresh-1",
    logger: silentLogger,
    fetchImpl,
  });

  assert.equal(await oauth.getAccessToken(), "acc-1");
  assert.equal(await oauth.getAccessToken(), "acc-1"); // served from cache
  assert.equal(calls, 1);
});

test("ReplitOAuth surfaces and persists a rotated refresh token", async () => {
  let rotated: string | undefined;
  const fetchImpl = (async () =>
    jsonResponse({ access_token: "acc", expires_in: 1, refresh_token: "refresh-2" })) as unknown as typeof fetch;

  const oauth = new ReplitOAuth({
    tokenEndpoint: "https://replit.com/oidc/token",
    clientId: "c",
    refreshToken: "refresh-1",
    logger: silentLogger,
    fetchImpl,
    onRefreshTokenRotated: (t) => {
      rotated = t;
    },
  });

  await oauth.getAccessToken();
  assert.equal(rotated, "refresh-2");
  assert.equal(oauth.currentRefreshToken(), "refresh-2");
});

test("ReplitOAuth throws on a failed refresh", async () => {
  const fetchImpl = (async () => jsonResponse({ error: "invalid_grant" }, 400)) as unknown as typeof fetch;
  const oauth = new ReplitOAuth({
    tokenEndpoint: "https://replit.com/oidc/token",
    clientId: "c",
    refreshToken: "expired",
    logger: silentLogger,
    fetchImpl,
  });
  await assert.rejects(() => oauth.getAccessToken(), /OAuth refresh failed/);
});

test("the access-token provider is used as the MCP bearer", async () => {
  let seenAuth: string | undefined;
  const fetchImpl = (async (_url: any, init: any) => {
    seenAuth = init.headers?.authorization;
    const body = JSON.parse(init.body);
    return jsonResponse({ jsonrpc: "2.0", id: body.id, result: { structuredContent: { replId: "r", replUrl: "u" } } });
  }) as unknown as typeof fetch;

  const adapter = new ReplitMcpAdapter({
    url: "https://replit-mcp.com/server/mcp",
    getAccessToken: async () => "fresh-access-token",
    tools: TOOLS,
    timeoutMs: 5000,
    logger: silentLogger,
    fetchImpl,
  });
  await adapter.create({ artifactType: "slides", prompt: "x", idempotencyKey: "k" });
  assert.equal(seenAuth, "Bearer fresh-access-token");
});

test("MCP adapter returns 'unknown' on timeout — never a blind retry", async () => {
  const fetchImpl = ((_url: any, init: any) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        const e = new Error("aborted");
        e.name = "AbortError";
        reject(e);
      });
    })) as unknown as typeof fetch;

  const adapter = new ReplitMcpAdapter({
    url: "https://replit-mcp.com/server/mcp",
    token: "static",
    tools: TOOLS,
    timeoutMs: 25,
    logger: silentLogger,
    fetchImpl,
  });

  const result = await adapter.create({ artifactType: "app", prompt: "x", idempotencyKey: "k" });
  assert.equal(result.outcome, "unknown");
});
