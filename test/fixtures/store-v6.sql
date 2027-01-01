CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  agent_name TEXT NOT NULL,
  agent_version TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  source_path TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  project TEXT,
  total_lines INTEGER NOT NULL DEFAULT 0,
  skipped_lines INTEGER NOT NULL DEFAULT 0,
  parse_error_lines INTEGER NOT NULL DEFAULT 0,
  unknown_type_lines INTEGER NOT NULL DEFAULT 0,
  unsupported_tool_count INTEGER NOT NULL DEFAULT 0,
  unmatched_result_count INTEGER NOT NULL DEFAULT 0,
  invalid_block_count INTEGER NOT NULL DEFAULT 0,
  redaction_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  ts TEXT,
  type TEXT NOT NULL CHECK (type IN ('command', 'file_edit', 'test_run', 'report', 'instruction')),
  tool TEXT,
  redacted_input TEXT,
  command_class TEXT CHECK (command_class IS NULL OR command_class IN ('test', 'lint', 'build', 'composite')),
  suppressed INTEGER,
  outcome_status TEXT CHECK (outcome_status IS NULL OR outcome_status IN ('ok', 'error', 'unknown')),
  outcome_exit_code INTEGER,
  cwd TEXT,
  evidence_tool_use_source_line INTEGER,
  evidence_tool_result_source_line INTEGER,
  evidence_tool_use_id TEXT,
  UNIQUE (session_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_events_session_id ON events(session_id);

CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('test_pass', 'lint_clean', 'build_ok', 'scope_respected', 'task_done', 'verification_done')),
  turn INTEGER,
  cwd TEXT,
  scope_subtype TEXT CHECK (scope_subtype IS NULL OR scope_subtype IN ('untouched', 'exclusive')),
  paths TEXT,
  extractor_backend TEXT,
  extractor_model TEXT,
  extractor_prompt_version TEXT,
  UNIQUE (session_id, claim_id)
);

CREATE INDEX IF NOT EXISTS idx_claims_session_id ON claims(session_id);

CREATE TABLE IF NOT EXISTS verdicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('proven', 'contradicted', 'unknown')),
  reason_code TEXT NOT NULL,
  evidence_refs TEXT NOT NULL,
  UNIQUE (session_id, claim_id)
);

CREATE INDEX IF NOT EXISTS idx_verdicts_session_id ON verdicts(session_id);
PRAGMA user_version = 6;
