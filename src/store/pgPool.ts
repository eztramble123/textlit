import pkg from "pg";

const { Pool } = pkg;
type Pool = InstanceType<typeof Pool>;

// Managed Postgres (Supabase, Neon, Render, …) requires TLS. Their pooled
// endpoints present certs that aren't in Node's default trust store, so we
// enable SSL without strict chain verification for those hosts. Plain local
// Postgres (no SSL hint) connects without TLS.
const needsSsl = (connectionString: string): boolean =>
  /sslmode=require|supabase\.(co|com)|neon\.tech|render\.com|amazonaws\.com|pooler\./i.test(
    connectionString,
  );

export const makePool = (connectionString: string): Pool =>
  new Pool({
    connectionString,
    max: 10,
    ssl: needsSsl(connectionString) ? { rejectUnauthorized: false } : undefined,
  });
