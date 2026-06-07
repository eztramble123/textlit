import type { Config } from "../config.ts";
import type { Logger } from "../logger.ts";
import { InMemoryStore } from "./memory.ts";
import type { Store } from "./types.ts";

// Selects the durable Postgres store when DATABASE_URL is configured, otherwise
// an in-memory store (local dev / tests). The Postgres module is imported lazily
// so environments without a database never load `pg` at all.
export const createStore = async (config: Config, logger: Logger): Promise<Store> => {
  if (config.databaseUrl) {
    const { PostgresStore } = await import("./postgres.ts");
    logger.info("using PostgresStore");
    return new PostgresStore(config.databaseUrl);
  }
  logger.warn("using InMemoryStore (not durable across restarts) — set DATABASE_URL for production");
  return new InMemoryStore();
};
