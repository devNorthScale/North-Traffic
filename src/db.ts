import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT } from './config.ts';

export type Db = DatabaseSync;

/**
 * Mudanças para bancos criados por versões anteriores, em ordem. Cada uma roda uma vez só: o número da última aplicada
 * fica em `PRAGMA user_version`. Banco novo já nasce do `schema.sql` na forma final e não passa por aqui.
 * Para mudar o banco: altere o `schema.sql` e acrescente um item no fim desta lista (nunca edite os que já existem).
 */
const MIGRATIONS: string[] = [
  // 1 — Entrar com Facebook: dono do token, origem da conexão e validade do acesso.
  `ALTER TABLE connections ADD COLUMN owner_id TEXT;
   ALTER TABLE connections ADD COLUMN source TEXT NOT NULL DEFAULT 'token';
   ALTER TABLE connections ADD COLUMN token_expires_at TEXT;`,
];

export function openDb(file: string): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');

  const existing = !!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'connections'").get();
  db.exec(readFileSync(resolve(ROOT, 'src', 'schema.sql'), 'utf8'));
  if (!existing) {
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    return db;
  }
  const applied = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  for (let version = applied; version < MIGRATIONS.length; version++) {
    tx(db, () => {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
  return db;
}

/** Roda `fn` numa transação: ou grava tudo, ou não grava nada. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
