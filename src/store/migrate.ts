import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pkg from "pg";
import { rootLogger } from "../logger.ts";

const { Pool } = pkg;

// Applies schema.sql to DATABASE_URL. Idempotent (all statements use IF NOT
// EXISTS), so it is safe to run on every Reserved VM boot.
export const migrate = async (databaseUrl: string): Promise<void> => {
  const sql = await readFile(join(import.meta.dirname, "schema.sql"), "utf8");
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await pool.query(sql);
    rootLogger.info("migration applied");
  } finally {
    await pool.end();
  }
};

// Allow `node src/store/migrate.ts` as a standalone command.
if (import.meta.filename === process.argv[1]) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    rootLogger.error("DATABASE_URL is required to migrate");
    process.exit(1);
  }
  migrate(url).catch((err) => {
    rootLogger.error("migration failed", { err: String(err) });
    process.exit(1);
  });
}
