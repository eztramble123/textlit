import { rootLogger } from "../logger.ts";
import { ReplitOAuth } from "./oauth.ts";
import { ReplitMcpAdapter } from "./mcp.ts";
import { FileRefreshTokenStore } from "./tokenStore.ts";

// Read-only live check of the Replit MCP integration. Confirms the OAuth refresh
// token mints an access token AND the MCP server is reachable with the expected
// tools — WITHOUT creating an app (no Agent credits spent).
//
//   node --env-file-if-exists=.env src/replit/verify.ts
//   (or: npm run replit:verify)

const EXPECTED = ["create_app_from_prompt", "update_app_using_prompt", "ask_question"];

const main = async (): Promise<void> => {
  const mcpUrl = process.env.REPLIT_MCP_URL ?? "https://replit-mcp.com/server/mcp";
  const issuer = (process.env.REPLIT_OAUTH_ISSUER ?? "https://replit.com/oidc").replace(/\/+$/, "");
  const scope = process.env.REPLIT_OAUTH_SCOPE ?? "openid offline_access apps:read apps:write";
  const clientId = process.env.REPLIT_OAUTH_CLIENT_ID;
  const refreshToken = process.env.REPLIT_OAUTH_REFRESH_TOKEN;
  const staticToken = process.env.REPLIT_MCP_TOKEN;

  let getAccessToken: (() => Promise<string | undefined>) | undefined;
  if (!staticToken) {
    if (!clientId || !refreshToken) {
      throw new Error(
        "Missing auth: set REPLIT_OAUTH_CLIENT_ID + REPLIT_OAUTH_REFRESH_TOKEN (run `npm run replit:auth`), or REPLIT_MCP_TOKEN.",
      );
    }
    const fileStore = new FileRefreshTokenStore();
    const persisted = await fileStore.load();
    const oauth = new ReplitOAuth({
      tokenEndpoint: `${issuer}/token`,
      clientId,
      refreshToken: persisted ?? refreshToken,
      scope,
      logger: rootLogger,
      onRefreshTokenRotated: (t) => fileStore.save(t),
    });
    process.stdout.write("→ exchanging refresh token for an access token… ");
    const token = await oauth.getAccessToken();
    process.stdout.write(`ok (${token.slice(0, 6)}…)\n`);
    getAccessToken = () => oauth.getAccessToken();
  }

  const adapter = new ReplitMcpAdapter({
    url: mcpUrl,
    token: staticToken,
    getAccessToken,
    tools: { create: "create_app_from_prompt", revise: "update_app_using_prompt", inspect: "ask_question", url: "ask_question" },
    timeoutMs: 30_000,
    logger: rootLogger,
  });

  process.stdout.write(`→ connecting to ${mcpUrl} and listing tools… `);
  const tools = await adapter.listTools();
  process.stdout.write(`ok (${tools.length} tools)\n\n`);

  const names = tools.map((t) => t.name);
  for (const t of names) process.stdout.write(`   • ${t}\n`);

  const missing = EXPECTED.filter((e) => !names.includes(e));
  if (missing.length) {
    process.stdout.write(
      `\n⚠️  Expected tools not found: ${missing.join(", ")}.\n` +
        `   Set REPLIT_MCP_TOOLS to map them (create=…,revise=…,inspect=…,url=…).\n`,
    );
    process.exit(2);
  }
  process.stdout.write(`\n✅ Live MCP connection works and all expected tools are present.\n`);
  process.exit(0);
};

main().catch((err) => {
  rootLogger.error("replit verify failed", { err: String(err) });
  process.exit(1);
});
