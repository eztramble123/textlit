import { z } from "zod";

// Centralized, validated configuration. Everything the service needs to run is
// derived here so the rest of the code can depend on a typed object instead of
// reaching into process.env.

const boolish = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v == null ? def : ["1", "true", "yes", "on"].includes(v.toLowerCase())));

const RawSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.string().default("development"),
  PUBLIC_BASE_URL: z.string().default("http://localhost:3000"),

  OWNER_PHONE: z.string().min(1, "OWNER_PHONE is required"),

  SENDBLUE_SIGNING_SECRET: z.string().default(""),
  SENDBLUE_SIGNATURE_MODE: z.enum(["shared", "hmac"]).default("shared"),
  SENDBLUE_API_KEY: z.string().default(""),
  SENDBLUE_API_SECRET: z.string().default(""),
  SENDBLUE_API_BASE: z.string().default("https://api.sendblue.co"),
  SENDBLUE_FROM_NUMBER: z.string().optional(),

  DATABASE_URL: z.string().optional(),

  REPLIT_ADAPTER: z.enum(["fake", "mcp"]).default("fake"),
  REPLIT_MCP_URL: z.string().default("https://replit-mcp.com/server/mcp"),
  REPLIT_MCP_TOKEN: z.string().optional(), // static bearer override (testing only)
  REPLIT_MCP_TOOLS: z.string().optional(),
  // OAuth 2.1 / OIDC (Replit MCP is OAuth-only; offline_access yields a refresh
  // token so the service runs headless after a one-time consent).
  REPLIT_OAUTH_ISSUER: z.string().default("https://replit.com/oidc"),
  REPLIT_OAUTH_CLIENT_ID: z.string().optional(),
  REPLIT_OAUTH_REFRESH_TOKEN: z.string().optional(),
  REPLIT_OAUTH_SCOPE: z.string().default("openid offline_access apps:read apps:write"),

  JOB_TIMEOUT_MS: z.coerce.number().int().positive().default(600_000),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(1000),
  SEND_REPLIES: boolish(true),
});

export type Config = {
  port: number;
  nodeEnv: string;
  publicBaseUrl: string;
  ownerPhone: string;
  sendblue: {
    signingSecret: string;
    signatureMode: "shared" | "hmac";
    apiKey: string;
    apiSecret: string;
    apiBase: string;
    fromNumber?: string;
  };
  databaseUrl?: string;
  replit: {
    adapter: "fake" | "mcp";
    mcpUrl: string;
    mcpToken?: string;
    toolNames: { create: string; revise: string; inspect: string; url: string };
    oauth: {
      issuer: string;
      clientId?: string;
      refreshToken?: string;
      scope: string;
    };
  };
  jobTimeoutMs: number;
  workerPollMs: number;
  sendReplies: boolean;
};

const parseToolNames = (raw: string | undefined): Config["replit"]["toolNames"] => {
  const defaults = {
    create: "create_app_from_prompt",
    revise: "update_app_using_prompt",
    inspect: "ask_question",
    url: "ask_question",
  };
  if (!raw) return defaults;
  for (const pair of raw.split(",")) {
    const [k, v] = pair.split("=").map((s) => s.trim());
    if (k && v && k in defaults) (defaults as Record<string, string>)[k] = v;
  }
  return defaults;
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const r = RawSchema.parse(env);
  return {
    port: r.PORT,
    nodeEnv: r.NODE_ENV,
    publicBaseUrl: r.PUBLIC_BASE_URL.replace(/\/+$/, ""),
    ownerPhone: normalizePhone(r.OWNER_PHONE),
    sendblue: {
      signingSecret: r.SENDBLUE_SIGNING_SECRET,
      signatureMode: r.SENDBLUE_SIGNATURE_MODE,
      apiKey: r.SENDBLUE_API_KEY,
      apiSecret: r.SENDBLUE_API_SECRET,
      apiBase: r.SENDBLUE_API_BASE.replace(/\/+$/, ""),
      fromNumber: r.SENDBLUE_FROM_NUMBER,
    },
    databaseUrl: r.DATABASE_URL || undefined,
    replit: {
      adapter: r.REPLIT_ADAPTER,
      mcpUrl: r.REPLIT_MCP_URL,
      mcpToken: r.REPLIT_MCP_TOKEN,
      toolNames: parseToolNames(r.REPLIT_MCP_TOOLS),
      oauth: {
        issuer: r.REPLIT_OAUTH_ISSUER.replace(/\/+$/, ""),
        clientId: r.REPLIT_OAUTH_CLIENT_ID,
        refreshToken: r.REPLIT_OAUTH_REFRESH_TOKEN,
        scope: r.REPLIT_OAUTH_SCOPE,
      },
    },
    jobTimeoutMs: r.JOB_TIMEOUT_MS,
    workerPollMs: r.WORKER_POLL_MS,
    sendReplies: r.SEND_REPLIES,
  };
};

// Normalize a phone number to a comparable E.164-ish form: keep a leading "+"
// and digits only. Authorization compares normalized values so "+1 (555) 555-0123"
// and "+15555550123" are treated as the same owner.
export const normalizePhone = (raw: string): string => {
  const trimmed = raw.trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/[^\d]/g, "");
  return (hasPlus ? "+" : "") + digits;
};
