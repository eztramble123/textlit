import { Buffer } from "node:buffer";
import type { Logger } from "../logger.ts";

// Replit's MCP server authenticates with OAuth 2.1 + PKCE via OIDC
// (issuer https://replit.com/oidc, scopes: openid offline_access apps:read
// apps:write). There is no static API token. Because `offline_access` yields a
// refresh token, a backend can run headless AFTER a one-time interactive
// consent: capture the refresh token once (see auth-cli.ts), then mint short
// access tokens silently here.

export interface OidcEndpoints {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
}

export const discoverOidc = async (
  issuer: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OidcEndpoints> => {
  const base = issuer.replace(/\/+$/, "");
  const res = await fetchImpl(`${base}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
  const doc = (await res.json()) as any;
  return {
    issuer: doc.issuer ?? base,
    authorizationEndpoint: doc.authorization_endpoint,
    tokenEndpoint: doc.token_endpoint,
    registrationEndpoint: doc.registration_endpoint,
  };
};

interface TokenResponse {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  token_type?: string;
  scope?: string;
}

export interface ReplitOAuthOptions {
  tokenEndpoint: string;
  clientId: string;
  refreshToken: string;
  clientSecret?: string; // omitted for public (PKCE) clients
  scope?: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
  // Invoked when the provider receives a rotated refresh token; persist it so a
  // restart keeps working.
  onRefreshTokenRotated?: (newToken: string) => void | Promise<void>;
}

// Caches an access token and refreshes it (single-flight) shortly before expiry.
export class ReplitOAuth {
  private opts: ReplitOAuthOptions;
  private fetchImpl: typeof fetch;
  private refreshToken: string;
  private access?: { token: string; expiresAt: number };
  private inflight?: Promise<string>;

  constructor(opts: ReplitOAuthOptions) {
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.refreshToken = opts.refreshToken;
  }

  async getAccessToken(): Promise<string> {
    if (this.access && this.access.expiresAt - 60_000 > Date.now()) return this.access.token;
    if (this.inflight) return this.inflight;
    this.inflight = this.refresh().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async refresh(): Promise<string> {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.refreshToken,
      client_id: this.opts.clientId,
    });
    if (this.opts.scope) body.set("scope", this.opts.scope);

    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
    if (this.opts.clientSecret) {
      const basic = Buffer.from(`${this.opts.clientId}:${this.opts.clientSecret}`).toString("base64");
      headers.authorization = `Basic ${basic}`;
    }

    const res = await this.fetchImpl(this.opts.tokenEndpoint, {
      method: "POST",
      headers,
      body: body.toString(),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`OAuth refresh failed: ${res.status} ${text.slice(0, 200)}`);

    const tok = JSON.parse(text) as TokenResponse;
    if (!tok.access_token) throw new Error("OAuth refresh returned no access_token");

    this.access = {
      token: tok.access_token,
      expiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000,
    };
    if (tok.refresh_token && tok.refresh_token !== this.refreshToken) {
      this.refreshToken = tok.refresh_token;
      this.opts.logger.warn("replit oauth refresh token rotated — persist the new value");
      await this.opts.onRefreshTokenRotated?.(tok.refresh_token);
    }
    return tok.access_token;
  }

  currentRefreshToken(): string {
    return this.refreshToken;
  }
}

// Dynamic Client Registration (RFC 7591) — used once by the auth CLI to obtain a
// public client_id when one isn't pre-provisioned.
export const registerClient = async (
  registrationEndpoint: string,
  redirectUri: string,
  scope: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> => {
  const res = await fetchImpl(registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Textlit",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
      scope,
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Dynamic client registration failed: ${res.status} ${text.slice(0, 300)}`);
  const doc = JSON.parse(text) as any;
  if (!doc.client_id) throw new Error("registration returned no client_id");
  return doc.client_id as string;
};
