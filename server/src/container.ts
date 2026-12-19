import type { DB } from './db/database.js';
import type { PaymentGateway } from './gateway/paymentGateway.js';
import type { Clock } from './lib/clock.js';
import { KeyedMutex } from './lib/mutex.js';
import { InvoiceRepository } from './repositories/invoiceRepository.js';
import { IdempotencyRepository, SubscriptionEventRepository } from './repositories/miscRepositories.js';
import { PaymentMethodRepository } from './repositories/paymentMethodRepository.js';
import { PlanRepository } from './repositories/planRepository.js';
import { SubscriptionRepository } from './repositories/subscriptionRepository.js';
import { UserRepository } from './repositories/userRepository.js';
import { BillingService } from './services/billingService.js';
import { PaymentService } from './services/paymentService.js';
import { SubscriptionService } from './services/subscriptionService.js';

/** Composition root: wires repositories and services with explicit dependencies. */
export function createContainer(deps: { db: DB; clock: Clock; gateway: PaymentGateway }) {
  const { db, clock, gateway } = deps;
  const lock = new KeyedMutex();

  const users = new UserRepository(db);
  const plans = new PlanRepository(db);
  const paymentMethods = new PaymentMethodRepository(db);
  const subscriptions = new SubscriptionRepository(db);
  const invoices = new InvoiceRepository(db);
  const events = new SubscriptionEventRepository(db);
  const idempotency = new IdempotencyRepository(db);

  const payments = new PaymentService(db, invoices, paymentMethods, users, gateway, clock);
  const billing = new BillingService(db, subscriptions, invoices, plans, users, events, payments, clock, lock);
  const subscriptionService = new SubscriptionService(
    db,
    subscriptions,
    invoices,
    plans,
    users,
    paymentMethods,
    events,
    payments,
    billing,
    gateway,
    clock,
    lock,
  );

  return {
    db,
    clock,
    gateway,
    repos: { users, plans, paymentMethods, subscriptions, invoices, events, idempotency },
    payments,
    billing,
    subscriptions: subscriptionService,
  };
}

export type Container = ReturnType<typeof createContainer>;
