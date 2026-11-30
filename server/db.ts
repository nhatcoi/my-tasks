import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

let dbInstance: DatabaseSync | null = null;
let currentDbPath: string | null = null;

export function getProjectRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Works identically whether running from server/db.ts or dist-server/server/db.js
  if (here.endsWith(path.join('dist-server', 'server'))) {
    return path.resolve(here, '..', '..');
  }
  return path.resolve(here, '..');
}

export function getDataDir(): string {
  const dir = path.resolve(process.env.DATA_DIR || path.join(getProjectRoot(), 'data'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getUploadsDir(): string {
  const dir = path.join(getDataDir(), 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDb(customPath?: string): DatabaseSync {
  const targetPath = customPath || path.join(getDataDir(), 'tasks.db');
  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }

  if (dbInstance) {
    dbInstance.close();
  }

  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }

  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  migrate(db);

  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDbPath = null;
  }
}

function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS captures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      external_id TEXT UNIQUE,
      sender TEXT,
      content TEXT NOT NULL,
      source_url TEXT,
      media_path TEXT,
      media_type TEXT,
      transcript TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_captures_status ON captures(status);
    CREATE INDEX IF NOT EXISTS idx_captures_source ON captures(source);
    CREATE INDEX IF NOT EXISTS idx_captures_created ON captures(created_at DESC);

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo',
      priority TEXT NOT NULL DEFAULT 'medium',
      due_at TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      subtasks_json TEXT NOT NULL DEFAULT '[]',
      source_summary TEXT,
      source_links_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
    CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_at);
    CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks(priority);

    CREATE TABLE IF NOT EXISTS proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL DEFAULT 'create',
      target_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'medium',
      due_at TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      subtasks_json TEXT NOT NULL DEFAULT '[]',
      reasoning TEXT NOT NULL DEFAULT '',
      capture_ids_json TEXT NOT NULL DEFAULT '[]',
      confidence REAL NOT NULL DEFAULT 0.85,
      status TEXT NOT NULL DEFAULT 'pending',
      created_by TEXT NOT NULL DEFAULT 'ai',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_proposals_status ON proposals(status);

    CREATE TABLE IF NOT EXISTS task_captures (
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      capture_id INTEGER NOT NULL REFERENCES captures(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, capture_id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'auto',
      origin_provider TEXT,
      resolved_provider TEXT,
      model TEXT,
      context_usage_json TEXT,
      cwd TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      external_session_id TEXT,
      requires_attention INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated ON agent_sessions(updated_at DESC);

    CREATE TABLE IF NOT EXISTS agent_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_events_session ON agent_events(session_id, id ASC);

    CREATE TABLE IF NOT EXISTS task_agents (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE,
      name TEXT NOT NULL,
      template TEXT NOT NULL DEFAULT 'custom',
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 0,
      trigger_mode TEXT NOT NULL DEFAULT 'schedule',
      schedule_interval_min INTEGER NOT NULL DEFAULT 15,
      schedule_cron TEXT,
      event_source TEXT,
      provider TEXT NOT NULL DEFAULT 'auto',
      model TEXT,
      mcp_servers_json TEXT NOT NULL DEFAULT '[]',
      config_json TEXT NOT NULL DEFAULT '{}',
      steps_json TEXT NOT NULL DEFAULT '[]',
      last_run_at TEXT,
      last_run_status TEXT NOT NULL DEFAULT 'idle',
      last_run_summary TEXT,
      last_session_id TEXT,
      next_run_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_agent_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id TEXT NOT NULL REFERENCES task_agents(id) ON DELETE CASCADE,
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'running',
      session_id TEXT,
      summary TEXT,
      event_excerpt TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_task_agent_runs_agent ON task_agent_runs(agent_id, id DESC);
  `);

  // Safe additive migrations for existing DBs
  const sessionCols = db.prepare('PRAGMA table_info(agent_sessions)').all() as Array<{ name: string }>;
  const hasCol = (name: string) => sessionCols.some((c) => c.name === name);
  if (!hasCol('model')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN model TEXT;');
  }
  if (!hasCol('origin_provider')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN origin_provider TEXT;');
  }
  if (!hasCol('context_usage_json')) {
    db.exec('ALTER TABLE agent_sessions ADD COLUMN context_usage_json TEXT;');
  }

  // Backfill origin_provider from earliest event provider for pre-existing sessions
  db.exec(`
    UPDATE agent_sessions
    SET origin_provider = COALESCE(
      (
        SELECT json_extract(payload_json, '$.provider')
        FROM agent_events
        WHERE session_id = agent_sessions.id
          AND json_extract(payload_json, '$.provider') IS NOT NULL
        ORDER BY id ASC
        LIMIT 1
      ),
      resolved_provider
    )
    WHERE origin_provider IS NULL;
  `);
}

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
