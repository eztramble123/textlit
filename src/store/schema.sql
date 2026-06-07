-- Textlit PostgreSQL schema. Idempotent: safe to run repeatedly on the
-- Reserved VM at boot (see migrate.ts).

CREATE TABLE IF NOT EXISTS processed_messages (
  provider_message_id TEXT PRIMARY KEY,
  sender_id           TEXT NOT NULL,
  intent              TEXT,
  received_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
  id            TEXT PRIMARY KEY,
  seq           BIGSERIAL,
  owner_id      TEXT NOT NULL,
  artifact_type TEXT NOT NULL, -- validated in the app; new types added freely
  replit_ref    TEXT,
  title         TEXT,
  share_url     TEXT,
  preview_url   TEXT,
  last_summary  TEXT,
  status        TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','building','revising','ready','failed','unknown')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS projects_owner_idx ON projects (owner_id, created_at DESC);
-- Drop the legacy artifact_type CHECK on already-created tables so newly added
-- types (game/document/spreadsheet/dataviz/design) are accepted. Idempotent.
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_artifact_type_check;

CREATE TABLE IF NOT EXISTS jobs (
  id               TEXT PRIMARY KEY,
  seq              BIGSERIAL,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type             TEXT NOT NULL CHECK (type IN ('create','revise')),
  artifact_type    TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued','running','succeeded','failed','unknown')),
  prompt           TEXT NOT NULL,
  idempotency_key  TEXT NOT NULL UNIQUE,
  origin_message_id TEXT NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  max_attempts     INTEGER NOT NULL DEFAULT 1,
  locked_by        TEXT,
  locked_at        TIMESTAMPTZ,
  run_deadline     TIMESTAMPTZ,
  result           JSONB,
  error            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Drives the worker's "next runnable job" query.
CREATE INDEX IF NOT EXISTS jobs_queue_idx ON jobs (status, created_at);
CREATE INDEX IF NOT EXISTS jobs_project_idx ON jobs (project_id, status);

CREATE TABLE IF NOT EXISTS owner_state (
  owner_id          TEXT PRIMARY KEY,
  active_project_id TEXT,
  pending           JSONB NOT NULL DEFAULT '{"kind":"none"}'::jsonb,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS deliveries (
  provider_message_id TEXT PRIMARY KEY,
  status              TEXT NOT NULL,
  is_sms_fallback     BOOLEAN NOT NULL DEFAULT false,
  error_code          TEXT,
  error_message       TEXT,
  raw                 JSONB,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
