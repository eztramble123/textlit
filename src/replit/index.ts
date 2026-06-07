import type { Config } from "../config.ts";
import type { Logger } from "../logger.ts";
import { FakeReplitAdapter } from "./fake.ts";
import { ReplitMcpAdapter } from "./mcp.ts";
import { ReplitOAuth } from "./oauth.ts";
import type { RefreshTokenStore } from "./tokenStore.ts";
import type { ReplitAdapter } from "./types.ts";

// Chooses the Replit adapter. Default is the deterministic fake (no network).
// With REPLIT_ADAPTER=mcp it talks to Replit's live MCP server, authenticating
// headlessly with an OAuth refresh token (obtained once via `npm run
// replit:auth`). Rotated refresh tokens are persisted via `tokenStore` so the
// service keeps working across restarts.
export const createReplitAdapter = async (
  config: Config,
  logger: Logger,
  tokenStore?: RefreshTokenStore,
): Promise<ReplitAdapter> => {
  if (config.replit.adapter !== "mcp") {
    logger.info("using FakeReplitAdapter (deterministic, offline)");
    return new FakeReplitAdapter();
  }

  const { mcpUrl, mcpToken, oauth, toolNames } = config.replit;
  if (!mcpUrl) throw new Error("REPLIT_ADAPTER=mcp requires REPLIT_MCP_URL");

  let getAccessToken: (() => Promise<string | undefined>) | undefined;
  if (mcpToken) {
    logger.warn("using ReplitMcpAdapter with a static REPLIT_MCP_TOKEN (testing only)", { url: mcpUrl });
  } else if (oauth.refreshToken || (tokenStore && (await tokenStore.load()))) {
    if (!oauth.clientId) {
      throw new Error(
        "REPLIT_OAUTH_REFRESH_TOKEN is set but REPLIT_OAUTH_CLIENT_ID is missing — run `npm run replit:auth`.",
      );
    }
    // Prefer a previously persisted (rotated) token over the env seed.
    const persisted = tokenStore ? await tokenStore.load() : undefined;
    const provider = new ReplitOAuth({
      tokenEndpoint: `${oauth.issuer}/token`,
      clientId: oauth.clientId,
      refreshToken: persisted ?? oauth.refreshToken!,
      scope: oauth.scope,
      logger,
      onRefreshTokenRotated: tokenStore ? (t) => tokenStore.save(t) : undefined,
    });
    getAccessToken = () => provider.getAccessToken();
    logger.info("using ReplitMcpAdapter (OAuth refresh-token auth)", {
      url: mcpUrl,
      tokenSource: persisted ? "persisted" : "env",
    });
  } else {
    throw new Error(
      "REPLIT_ADAPTER=mcp needs auth: set REPLIT_OAUTH_REFRESH_TOKEN (+ REPLIT_OAUTH_CLIENT_ID) via `npm run replit:auth`, or REPLIT_MCP_TOKEN for testing.",
    );
  }

  return new ReplitMcpAdapter({
    url: mcpUrl,
    token: mcpToken,
    getAccessToken,
    tools: toolNames,
    timeoutMs: config.jobTimeoutMs,
    logger,
  });
};
