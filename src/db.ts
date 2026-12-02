import Database from 'better-sqlite3';

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  balance    INTEGER NOT NULL CHECK (balance >= 0),   -- dernier rempart : jamais négatif
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  reference      TEXT PRIMARY KEY,                     -- unicité garantie par la base
  user_id        TEXT NOT NULL REFERENCES users(id),
  amount         INTEGER NOT NULL CHECK (amount > 0),
  status         TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCESS', 'FAILED')),
  failure_reason TEXT,
  description    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_user ON payments (user_id, created_at DESC);
`;

/**
 * Ouvre (et initialise) la base SQLite.
 * - WAL : lecteurs et écrivain ne se bloquent pas mutuellement.
 * - busy_timeout : un second processus attend le verrou d'écriture au lieu d'échouer.
 * - foreign_keys : intégrité référentielle (désactivée par défaut dans SQLite).
 */
export function openDatabase(path = ':memory:'): DB {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  return db;
}
