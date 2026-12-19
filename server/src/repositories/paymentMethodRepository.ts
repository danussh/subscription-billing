import type { DB } from '../db/database.js';
import type { PaymentMethod } from '../domain/types.js';

interface Row {
  id: string;
  user_id: string;
  gateway_token: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  is_default: number;
  created_at: string;
}

const map = (r: Row): PaymentMethod => ({
  id: r.id,
  userId: r.user_id,
  gatewayToken: r.gateway_token,
  brand: r.brand,
  last4: r.last4,
  expMonth: r.exp_month,
  expYear: r.exp_year,
  isDefault: r.is_default === 1,
  createdAt: r.created_at,
});

export class PaymentMethodRepository {
  constructor(private readonly db: DB) {}

  findDefault(userId: string): PaymentMethod | null {
    const row = this.db
      .prepare(`SELECT * FROM payment_methods WHERE user_id = ? AND is_default = 1`)
      .get(userId) as Row | undefined;
    return row ? map(row) : null;
  }

  findById(id: string): PaymentMethod | null {
    const row = this.db.prepare(`SELECT * FROM payment_methods WHERE id = ?`).get(id) as Row | undefined;
    return row ? map(row) : null;
  }

  /** Inserts a new card and makes it the user's default. Call inside a transaction. */
  insertAsDefault(pm: Omit<PaymentMethod, 'isDefault'>): PaymentMethod {
    this.db.prepare(`UPDATE payment_methods SET is_default = 0 WHERE user_id = ? AND is_default = 1`).run(pm.userId);
    this.db
      .prepare(
        `INSERT INTO payment_methods (id, user_id, gateway_token, brand, last4, exp_month, exp_year, is_default, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(pm.id, pm.userId, pm.gatewayToken, pm.brand, pm.last4, pm.expMonth, pm.expYear, pm.createdAt);
    return { ...pm, isDefault: true };
  }
}
