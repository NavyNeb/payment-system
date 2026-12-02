import { DatabaseSync } from 'node:sqlite';

export type DB = DatabaseSync;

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
 * Ouvre (et initialise) la base SQLite (module `node:sqlite`, intégré à Node : rien à compiler).
 * - WAL : lecteurs et écrivain ne se bloquent pas mutuellement.
 * - busy_timeout : un second processus attend le verrou d'écriture au lieu d'échouer.
 * - foreign_keys : intégrité référentielle (désactivée par défaut dans SQLite).
 */
export function openDatabase(path = ':memory:'): DB {
  const db = new DatabaseSync(path);
  // busy_timeout EN PREMIER : le passage en WAL et la création du schéma prennent eux aussi un verrou,
  // et plusieurs processus peuvent ouvrir la base en même temps.
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

/**
 * Exécute `fn` dans une transaction `BEGIN IMMEDIATE` : le verrou d'écriture est pris dès le
 * début (y compris entre processus). COMMIT si `fn` réussit, ROLLBACK complet si elle lève.
 */
export function immediateTransaction<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* la transaction a déjà été annulée par SQLite */
    }
    throw err;
  }
}
