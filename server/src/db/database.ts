import Database from 'better-sqlite3';
import { SCHEMA_SQL } from './schema.js';
import { seed } from './seed.js';

export type DB = Database.Database;

export function openDatabase(filename: string): DB {
  const db = new Database(filename);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA_SQL);
  seed(db);
  return db;
}

/** Drops all data and re-seeds. Used by the demo "reset" endpoint and tests. */
export function resetDatabase(db: DB): void {
  const tables = [
    'subscription_events',
    'payment_attempts',
    'invoice_lines',
    'invoices',
    'subscriptions',
    'payment_methods',
    'idempotency_keys',
    'gateway_charges',
    'gateway_cards',
    'app_state',
    'plans',
    'users',
  ];
  db.transaction(() => {
    for (const t of tables) db.prepare(`DELETE FROM ${t}`).run();
  })();
  seed(db);
}
