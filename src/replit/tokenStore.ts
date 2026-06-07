import { readFile, writeFile } from "node:fs/promises";
import type { Store } from "../store/types.ts";

// Where the latest Replit OAuth refresh token is kept so rotation survives a
// restart. Production uses the Postgres-backed kv (survives redeploys); local
// runs use a gitignored JSON file.
export interface RefreshTokenStore {
  load(): Promise<string | undefined>;
  save(token: string): Promise<void>;
}

const KEY = "replit_refresh_token";

export class KvRefreshTokenStore implements RefreshTokenStore {
  private store: Store;
  constructor(store: Store) {
    this.store = store;
  }
  async load(): Promise<string | undefined> {
    return (await this.store.getKv(KEY)) ?? undefined;
  }
  async save(token: string): Promise<void> {
    await this.store.setKv(KEY, token);
  }
}

export class FileRefreshTokenStore implements RefreshTokenStore {
  private path: string;
  constructor(path = ".replit_oauth.json") {
    this.path = path;
  }
  async load(): Promise<string | undefined> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8"));
      return typeof parsed?.refresh_token === "string" ? parsed.refresh_token : undefined;
    } catch {
      return undefined;
    }
  }
  async save(token: string): Promise<void> {
    await writeFile(this.path, JSON.stringify({ refresh_token: token }, null, 2), { mode: 0o600 });
  }
}
