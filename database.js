import { DatabaseSync } from 'node:sqlite'

export function openDatabase(file) {
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversations (id INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS members (
      conversation_id INTEGER NOT NULL REFERENCES conversations ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
      last_read INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (conversation_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, sent INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL REFERENCES conversations ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation_id, id);
  `)
  return db
}
