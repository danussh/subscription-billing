import { createContainer } from '../src/container.js';
import { openDatabase } from '../src/db/database.js';
import { DEMO_USER_ID } from '../src/db/seed.js';
import { MockPaymentGateway, TEST_CARDS } from '../src/gateway/mockPaymentGateway.js';
import type { PaymentGateway } from '../src/gateway/paymentGateway.js';
import { ManualClock } from '../src/lib/clock.js';

export const USER = DEMO_USER_ID;
export const START = new Date('2026-01-01T00:00:00.000Z');

export function card(number: string = TEST_CARDS.success) {
  return { number, expMonth: 12, expYear: 2030, cvc: '123' };
}

export function setup(
  options: { start?: Date; latencyMs?: number; tickMs?: number; wrapGateway?: (g: PaymentGateway) => PaymentGateway } = {},
) {
  const db = openDatabase(':memory:');
  const clock = new ManualClock(options.start ?? START, options.tickMs ?? 0);
  const gateway = new MockPaymentGateway(db, clock, options.latencyMs ?? 0);
  const c = createContainer({ db, clock, gateway: options.wrapGateway ? options.wrapGateway(gateway) : gateway });

  const chargeCount = () =>
    (db.prepare(`SELECT COUNT(*) AS n FROM gateway_charges WHERE status = 'succeeded'`).get() as { n: number }).n;
  const totalCharged = () =>
    (db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS s FROM gateway_charges WHERE status = 'succeeded'`).get() as {
      s: number;
    }).s;
  const invoices = () => c.repos.invoices.listByUser(USER).reverse(); // oldest first
  const subscribe = (planId = 'basic', interval: 'month' | 'year' = 'month', number: string = TEST_CARDS.success) =>
    c.subscriptions.subscribe(USER, { planId, interval, card: card(number) });

  return { db, clock, gateway, c, chargeCount, totalCharged, invoices, subscribe };
}
