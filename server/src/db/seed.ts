import type { DB } from './database.js';

/** The single hard-coded user (authentication is out of scope). */
export const DEMO_USER_ID = 'usr_demo';

const PLANS = [
  {
    id: 'basic',
    name: 'Basic',
    tier: 1,
    monthly: 1_000,
    yearly: 10_000,
    projectLimit: 1,
    features: ['1 project', 'Community support'],
  },
  {
    id: 'pro',
    name: 'Pro',
    tier: 2,
    monthly: 3_000,
    yearly: 30_000,
    projectLimit: 10,
    features: ['10 projects', 'Email support'],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    tier: 3,
    monthly: 10_000,
    yearly: 100_000,
    projectLimit: null,
    features: ['Unlimited projects', 'Priority support'],
  },
];

/** Idempotent: safe to run on every boot. */
export function seed(db: DB): void {
  const insertPlan = db.prepare(
    `INSERT INTO plans (id, name, tier, monthly_price_cents, yearly_price_cents, project_limit, features)
     VALUES (@id, @name, @tier, @monthly, @yearly, @projectLimit, @features)
     ON CONFLICT(id) DO NOTHING`,
  );
  db.transaction(() => {
    for (const p of PLANS) insertPlan.run({ ...p, features: JSON.stringify(p.features) });
    db.prepare(
      `INSERT INTO users (id, email, name, credit_balance_cents, created_at)
       VALUES (?, ?, ?, 0, ?) ON CONFLICT(id) DO NOTHING`,
    ).run(DEMO_USER_ID, 'demo@example.com', 'Demo User', new Date().toISOString());
  })();
}
