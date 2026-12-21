import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { newId, randomToken, sha256Hex } from '../core/format.js';

// Loaded via createRequire so bundlers (esbuild/tsup) keep the `node:sqlite` specifier intact.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

export type Db = DatabaseSyncType;

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function ensureColumn(db: Db, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function migrate(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'free',
      avatar_url TEXT,
      github_id INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS domains (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hostname TEXT NOT NULL,
      origin TEXT NOT NULL,
      token TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      verified_at INTEGER,
      method TEXT,
      last_checked_at INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE(user_id, hostname)
    );
    CREATE TABLE IF NOT EXISTS probes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      region TEXT NOT NULL,
      ipv4 TEXT,
      ipv6_prefix TEXT,
      egress_sources_json TEXT NOT NULL DEFAULT '[]',
      max_browsers INTEGER NOT NULL DEFAULT 40,
      version TEXT,
      secret_hash TEXT NOT NULL,
      last_seen_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      slug TEXT NOT NULL UNIQUE,
      url TEXT NOT NULL,
      host TEXT NOT NULL,
      label TEXT,
      profile TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      verdict TEXT,
      visibility TEXT NOT NULL DEFAULT 'private',
      is_demo INTEGER NOT NULL DEFAULT 0,
      sandbox INTEGER NOT NULL DEFAULT 0,
      plan_json TEXT NOT NULL,
      regions_json TEXT NOT NULL DEFAULT '[]',
      raw_json TEXT,
      report_json TEXT,
      report_html TEXT,
      progress_json TEXT,
      progress_history_json TEXT NOT NULL DEFAULT '[]',
      error TEXT,
      abort_reason TEXT,
      abort_requested INTEGER NOT NULL DEFAULT 0,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      deadline_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_runs_user ON runs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
    CREATE INDEX IF NOT EXISTS idx_runs_host_status ON runs(host, status);
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      probe_id TEXT NOT NULL REFERENCES probes(id) ON DELETE CASCADE,
      region TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      job_json TEXT NOT NULL,
      progress_json TEXT,
      result_json TEXT,
      error TEXT,
      abort_requested INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      assigned_at INTEGER,
      started_at INTEGER,
      finished_at INTEGER,
      lease_expires_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_run ON jobs(run_id);
    CREATE INDEX IF NOT EXISTS idx_jobs_probe_status ON jobs(probe_id, status);
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
  `);
  ensureColumn(db, 'users', 'github_id', 'INTEGER');
  ensureColumn(db, 'jobs', 'progress_json', 'TEXT');
}

export function getSetting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function getOrCreateSessionSecret(db: Db): string {
  const existing = getSetting(db, 'session_secret');
  if (existing) return existing;
  const secret = randomToken(32);
  setSetting(db, 'session_secret', secret);
  return secret;
}

export function createUser(
  db: Db,
  input: { email: string; name?: string; avatarUrl?: string; plan?: string; githubId?: number },
): UserRow {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address');
  if (input.githubId != null) {
    const byGh = db.prepare('SELECT * FROM users WHERE github_id = ?').get(input.githubId) as unknown as UserRow | undefined;
    if (byGh) {
      if (byGh.email !== email) {
        const emailConflict = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, byGh.id) as
          | { id: string }
          | undefined;
        if (!emailConflict) {
          db.prepare('UPDATE users SET email = ?, avatar_url = COALESCE(?, avatar_url) WHERE id = ?').run(
            email,
            input.avatarUrl ?? null,
            byGh.id,
          );
          return db.prepare('SELECT * FROM users WHERE id = ?').get(byGh.id) as unknown as UserRow;
        }
      }
      return byGh;
    }
  }
  const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as unknown as UserRow | undefined;
  if (existing) {
    if (input.githubId != null && existing.github_id == null) {
      db.prepare('UPDATE users SET github_id = ?, avatar_url = COALESCE(?, avatar_url) WHERE id = ?').run(
        input.githubId,
        input.avatarUrl ?? null,
        existing.id,
      );
      return db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as unknown as UserRow;
    }
    return existing;
  }
  const id = newId('usr');
  const now = Date.now();
  const name = (input.name?.trim() || email.split('@')[0] || 'Founder').slice(0, 60);
  db.prepare('INSERT INTO users(id, email, name, plan, avatar_url, github_id, created_at) VALUES (?,?,?,?,?,?,?)').run(
    id,
    email,
    name,
    input.plan ?? 'free',
    input.avatarUrl ?? null,
    input.githubId ?? null,
    now,
  );
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow;
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  plan: string;
  avatar_url: string | null;
  github_id?: number | null;
  created_at: number;
}

export interface TokenRow {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  token_hash: string;
  created_at: number;
  last_used_at: number | null;
}

export interface DomainRow {
  id: string;
  user_id: string;
  hostname: string;
  origin: string;
  token: string;
  verified: number;
  verified_at: number | null;
  method: string | null;
  last_checked_at: number | null;
  created_at: number;
}

export interface ProbeRow {
  id: string;
  name: string;
  region: string;
  ipv4: string | null;
  ipv6_prefix: string | null;
  egress_sources_json: string;
  max_browsers: number;
  version: string | null;
  secret_hash: string;
  last_seen_at: number;
  created_at: number;
  status: string;
}

export interface RunRow {
  id: string;
  user_id: string | null;
  slug: string;
  url: string;
  host: string;
  label: string | null;
  profile: string;
  mode: string;
  status: string;
  verdict: string | null;
  visibility: string;
  is_demo: number;
  sandbox: number;
  plan_json: string;
  regions_json: string;
  raw_json: string | null;
  report_json: string | null;
  report_html: string | null;
  progress_json: string | null;
  progress_history_json: string;
  error: string | null;
  abort_reason: string | null;
  abort_requested: number;
  warnings_json: string;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  deadline_at: number;
}

export interface JobRow {
  id: string;
  run_id: string;
  probe_id: string;
  region: string;
  status: string;
  job_json: string;
  progress_json?: string | null;
  result_json: string | null;
  error: string | null;
  abort_requested: number;
  created_at: number;
  assigned_at: number | null;
  started_at: number | null;
  finished_at: number | null;
  lease_expires_at: number | null;
}

export function hashToken(token: string): string {
  return sha256Hex(token);
}
