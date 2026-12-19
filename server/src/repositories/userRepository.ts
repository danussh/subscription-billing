import type { DB } from '../db/database.js';
import type { User } from '../domain/types.js';
import { notFound } from '../lib/errors.js';

interface Row {
  id: string;
  email: string;
  name: string;
  credit_balance_cents: number;
  created_at: string;
}

const map = (r: Row): User => ({
  id: r.id,
  email: r.email,
  name: r.name,
  creditBalanceCents: r.credit_balance_cents,
  createdAt: r.created_at,
});

export class UserRepository {
  constructor(private readonly db: DB) {}

  get(id: string): User {
    const row = this.db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as Row | undefined;
    if (!row) throw notFound('User');
    return map(row);
  }

  /** Positive delta adds credit, negative consumes it. The CHECK constraint forbids going below zero. */
  adjustCredit(id: string, deltaCents: number): void {
    if (deltaCents === 0) return;
    this.db.prepare(`UPDATE users SET credit_balance_cents = credit_balance_cents + ? WHERE id = ?`).run(deltaCents, id);
  }
}
