import { randomUUID } from "node:crypto";
import type { Config } from "../src/config.ts";
import type { Logger } from "../src/logger.ts";
import type { NormalizedInbound } from "../src/domain/types.ts";
import type { RawRequest } from "../src/channel/types.ts";
import { InMemoryStore } from "../src/store/memory.ts";
import { FakeChannelProvider } from "../src/channel/fake.ts";
import { FakeReplitAdapter, type FakeReplitOptions } from "../src/replit/fake.ts";
import { SendblueChannelProvider } from "../src/channel/sendblue/provider.ts";
import { TextlitService } from "../src/app/service.ts";

export const OWNER = "+15555550123";
export const SECRET = "test-secret";

// Silent logger so the test output stays readable.
export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return silentLogger;
  },
};

export const testConfig = (overrides: Partial<Config> = {}): Config => {
  const { sendblue, replit, ...rest } = overrides;
  return {
    port: 0,
    nodeEnv: "test",
    publicBaseUrl: "http://localhost",
    ownerPhone: OWNER,
    databaseUrl: undefined,
    jobTimeoutMs: 600_000,
    workerPollMs: 5,
    sendReplies: true,
    ...rest,
    sendblue: {
      signingSecret: SECRET,
      signatureMode: "shared",
      apiKey: "key",
      apiSecret: "secret",
      apiBase: "https://api.sendblue.co",
      fromNumber: "+15555559999",
      ...(sendblue ?? {}),
    },
    replit: {
      adapter: "fake",
      mcpUrl: "https://replit-mcp.com/server/mcp",
      toolNames: {
        create: "create_app_from_prompt",
        revise: "update_app_using_prompt",
        inspect: "ask_question",
        url: "ask_question",
      },
      oauth: {
        issuer: "https://replit.com/oidc",
        scope: "openid offline_access apps:read apps:write",
      },
      ...(replit ?? {}),
    },
  };
};

// A normalized inbound message (used with the FakeChannelProvider path).
export const normalizedInbound = (
  overrides: Partial<NormalizedInbound> = {},
): NormalizedInbound => ({
  channel: "sendblue",
  providerMessageId: `mh_${randomUUID()}`,
  senderId: OWNER,
  recipientId: "+15555559999",
  text: "hello",
  mediaUrls: [],
  receivedAt: new Date().toISOString(),
  raw: {},
  ...overrides,
});

// A raw Sendblue webhook payload (used with the real SendblueChannelProvider).
export const sendbluePayload = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  content: "hello",
  from_number: OWNER,
  to_number: "+15555559999",
  message_handle: `mh_${randomUUID()}`,
  is_outbound: false,
  status: "RECEIVED",
  ...overrides,
});

export const rawRequest = (body: unknown, headers: Record<string, string> = {}): RawRequest => {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    rawBody: typeof body === "string" ? body : JSON.stringify(body),
    header: (name) => lower[name.toLowerCase()],
  };
};

export const signedRequest = (payload: Record<string, unknown>, secret = SECRET): RawRequest =>
  rawRequest(payload, { "sb-signing-secret": secret });

// ---- Harness A: FakeChannelProvider (fast, asserts on sent texts) ----------
export interface FakeHarness {
  service: TextlitService;
  store: InMemoryStore;
  replit: FakeReplitAdapter;
  provider: FakeChannelProvider;
  config: Config;
  // POST an inbound normalized message through the receive handler.
  receive(message: NormalizedInbound): Promise<void>;
  // Convenience: send a text from the owner with a fresh message id.
  say(text: string, overrides?: Partial<NormalizedInbound>): Promise<void>;
}

export const buildFakeHarness = (
  opts: { configOverrides?: Partial<Config>; replitOptions?: FakeReplitOptions; progressAfterMs?: number } = {},
): FakeHarness => {
  const config = testConfig(opts.configOverrides);
  const store = new InMemoryStore();
  const replit = new FakeReplitAdapter(opts.replitOptions);
  const provider = new FakeChannelProvider();
  const service = new TextlitService({
    config,
    logger: silentLogger,
    provider,
    store,
    replit,
    progressAfterMs: opts.progressAfterMs ?? 10 ** 7,
  });
  return {
    service,
    store,
    replit,
    provider,
    config,
    receive: async (message) => {
      await service.handleReceive(rawRequest(message));
    },
    say: async (text, overrides) => {
      await service.handleReceive(rawRequest(normalizedInbound({ text, ...overrides })));
    },
  };
};

// ---- Harness B: real SendblueChannelProvider with a recording fetch --------
export interface RecordedSend {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export const recordingFetch = (): { fetch: typeof fetch; calls: RecordedSend[] } => {
  const calls: RecordedSend[] = [];
  const fn = (async (url: any, init: any) => {
    calls.push({
      url: String(url),
      body: init?.body ? JSON.parse(init.body) : {},
      headers: init?.headers ?? {},
    });
    return new Response(JSON.stringify({ message_handle: `out_${randomUUID()}`, status: "QUEUED" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetch: fn, calls };
};

export interface SendblueHarness {
  service: TextlitService;
  store: InMemoryStore;
  replit: FakeReplitAdapter;
  sends: RecordedSend[];
  config: Config;
}

export const buildSendblueHarness = (
  opts: { configOverrides?: Partial<Config>; replitOptions?: FakeReplitOptions; progressAfterMs?: number } = {},
): SendblueHarness => {
  const config = testConfig(opts.configOverrides);
  const store = new InMemoryStore();
  const replit = new FakeReplitAdapter(opts.replitOptions);
  const rec = recordingFetch();
  const provider = new SendblueChannelProvider(config, silentLogger, rec.fetch);
  const service = new TextlitService({
    config,
    logger: silentLogger,
    provider,
    store,
    replit,
    progressAfterMs: opts.progressAfterMs ?? 10 ** 7,
  });
  return { service, store, replit, sends: rec.calls, config };
};

// Drain the worker until the queue is empty (deterministic; no polling loop).
export const drainWorker = async (service: TextlitService, max = 50): Promise<number> => {
  let processed = 0;
  for (let i = 0; i < max; i++) {
    const did = await service.worker.runOnce();
    if (!did) break;
    processed++;
  }
  return processed;
};
