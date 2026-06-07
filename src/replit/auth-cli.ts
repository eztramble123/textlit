import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { rootLogger } from "../logger.ts";
import { discoverOidc, registerClient } from "./oauth.ts";
import { FileRefreshTokenStore } from "./tokenStore.ts";

// One-time interactive consent. Run `npm run replit:auth`, sign in to the Replit
// account that should own Textlit's creations, and copy the printed
// REPLIT_OAUTH_CLIENT_ID + REPLIT_OAUTH_REFRESH_TOKEN into your secrets. The
// service then runs headless (refresh-token grant). Reads only OAuth-relevant
// env, so it works without the rest of the app's configuration.

const b64url = (buf: Buffer): string =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const main = async (): Promise<void> => {
  const issuer = (process.env.REPLIT_OAUTH_ISSUER ?? "https://replit.com/oidc").replace(/\/+$/, "");
  const scope = process.env.REPLIT_OAUTH_SCOPE ?? "openid offline_access apps:read apps:write";
  const mcpUrl = process.env.REPLIT_MCP_URL ?? "https://replit-mcp.com/server/mcp";
  const port = Number(process.env.REPLIT_OAUTH_CALLBACK_PORT ?? 8723);
  const redirectUri = `http://localhost:${port}/callback`;

  const endpoints = await discoverOidc(issuer);

  let clientId = process.env.REPLIT_OAUTH_CLIENT_ID;
  if (!clientId) {
    if (!endpoints.registrationEndpoint) {
      throw new Error("OIDC has no registration endpoint; set REPLIT_OAUTH_CLIENT_ID manually.");
    }
    clientId = await registerClient(endpoints.registrationEndpoint, redirectUri, scope);
    rootLogger.info("registered a public OAuth client", { clientId });
  }

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));

  const authUrl = new URL(endpoints.authorizationEndpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", scope);
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", mcpUrl); // MCP requires a resource indicator

  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", redirectUri);
      if (url.pathname !== "/callback") {
        res.writeHead(404);
        res.end();
        return;
      }
      const error = url.searchParams.get("error");
      const returnedState = url.searchParams.get("state");
      const c = url.searchParams.get("code");
      res.writeHead(error ? 400 : 200, { "content-type": "text/html" });
      res.end(
        error
          ? `<h2>Authorization failed</h2><p>${error}</p>`
          : "<h2>Textlit connected to Replit ✅</h2><p>You can close this tab and return to the terminal.</p>",
      );
      server.close();
      if (error) reject(new Error(`authorization error: ${error}`));
      else if (returnedState !== state) reject(new Error("state mismatch (possible CSRF)"));
      else if (!c) reject(new Error("no authorization code returned"));
      else resolve(c);
    });
    server.listen(port, () => {
      process.stdout.write(
        `\nOpen this URL and approve access for the Replit account that will own Textlit's apps:\n\n${authUrl.toString()}\n\n`,
      );
      try {
        spawn("open", [authUrl.toString()], { stdio: "ignore", detached: true }).unref();
      } catch {
        /* manual open */
      }
    });
  });

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
  });
  const res = await fetch(endpoints.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`token exchange failed: ${res.status} ${text.slice(0, 300)}`);
  const tok = JSON.parse(text) as { refresh_token?: string };
  if (!tok.refresh_token) {
    throw new Error("no refresh_token returned — confirm the 'offline_access' scope was granted.");
  }

  // Seed the local file store so `npm start` / `npm run replit:verify` pick it up
  // immediately without a manual copy.
  await new FileRefreshTokenStore().save(tok.refresh_token);

  process.stdout.write(
    `\n✅ Success. Add these to your Replit Secrets (or .env):\n\n` +
      `REPLIT_ADAPTER=mcp\n` +
      `REPLIT_OAUTH_CLIENT_ID=${clientId}\n` +
      `REPLIT_OAUTH_REFRESH_TOKEN=${tok.refresh_token}\n\n` +
      `Keep the refresh token secret. If Replit rotates it, re-run this command.\n`,
  );
  process.exit(0);
};

main().catch((err) => {
  rootLogger.error("replit auth failed", { err: String(err) });
  process.exit(1);
});
