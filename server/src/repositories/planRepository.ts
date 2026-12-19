import type { DB } from '../db/database.js';
import type { Plan } from '../domain/types.js';
import { notFound } from '../lib/errors.js';

interface Row {
  id: string;
  name: string;
  tier: number;
  monthly_price_cents: number;
  yearly_price_cents: number;
  project_limit: number | null;
  features: string;
}

const map = (r: Row): Plan => ({
  id: r.id,
  name: r.name,
  tier: r.tier,
  monthlyPriceCents: r.monthly_price_cents,
  yearlyPriceCents: r.yearly_price_cents,
  projectLimit: r.project_limit,
  features: JSON.parse(r.features) as string[],
});

export class PlanRepository {
  constructor(private readonly db: DB) {}

  list(): Plan[] {
    return (this.db.prepare(`SELECT * FROM plans ORDER BY tier`).all() as Row[]).map(map);
  }

  get(id: string): Plan {
    const row = this.db.prepare(`SELECT * FROM plans WHERE id = ?`).get(id) as Row | undefined;
    if (!row) throw notFound(`Plan '${id}'`);
    return map(row);
  }
}
