import { describe, expect, it } from 'vitest';
import { TEST_CARDS } from '../src/gateway/mockPaymentGateway.js';
import type { PaymentGateway } from '../src/gateway/paymentGateway.js';
import { newId } from '../src/lib/ids.js';
import { USER, card, setup } from './helpers.js';

describe('renewals', () => {
  it('successful renewal extends the period and generates a paid invoice', async () => {
    const t = setup();
    await t.subscribe('pro', 'month');
    const report = await t.c.billing.simulateNextCycle(USER);

    expect(report.events.map((e) => e.type)).toEqual(['subscription_renewed']);
    expect(t.c.subscriptions.getCurrent(USER)).toMatchObject({
      status: 'active',
      currentPeriodStart: '2026-02-01T00:00:00.000Z',
      currentPeriodEnd: '2026-03-01T00:00:00.000Z',
    });
    expect(t.invoices().at(-1)).toMatchObject({
      billingReason: 'subscription_cycle',
      status: 'paid',
      amountDueCents: 3000,
      periodStart: '2026-02-01T00:00:00.000Z',
      periodEnd: '2026-03-01T00:00:00.000Z',
    });
  });

  it('running billing repeatedly at the same instant never double-charges', async () => {
    const t = setup();
    await t.subscribe();
    await t.c.billing.simulateNextCycle(USER);
    await t.c.billing.runDue();
    await t.c.billing.runDue();
    expect(t.chargeCount()).toBe(2);
    expect(t.invoices()).toHaveLength(2);
  });

  it('concurrent billing runs never double-charge', async () => {
    const t = setup({ latencyMs: 5 });
    await t.subscribe();
    t.clock.advanceTo(new Date('2026-02-01T00:00:00Z'));
    await Promise.all([t.c.billing.runDue(), t.c.billing.runDue(), t.c.billing.runDue()]);
    expect(t.chargeCount()).toBe(2);
  });

  it('catches up on every missed period after a large clock jump', async () => {
    const t = setup();
    await t.subscribe('basic', 'month');
    await t.c.billing.advanceClock(365);
    expect(t.invoices().filter((i) => i.billingReason === 'subscription_cycle')).toHaveLength(12);
    expect(t.c.subscriptions.getCurrent(USER)!.currentPeriodEnd).toBe('2027-02-01T00:00:00.000Z');
  });

  it('keeps the billing day anchored (Jan 31 → Feb 28 → Mar 31)', async () => {
    const t = setup({ start: new Date('2026-01-31T12:00:00Z') });
    await t.subscribe();
    await t.c.billing.simulateNextCycle(USER);
    await t.c.billing.simulateNextCycle(USER);
    expect(t.invoices().map((i) => i.periodEnd!.slice(0, 10))).toEqual(['2026-02-28', '2026-03-31', '2026-04-30']);
  });

  it('one simulated cycle produces exactly one renewal even when real time ticks between clock reads', async () => {
    // Regression: the upgrade path once read the clock twice, so the new anchor landed 1 ms after
    // the period end and the next "period" lasted 1 ms — two renewals per cycle.
    const t = setup({ tickMs: 1 });
    const { subscription } = await t.subscribe('pro', 'year');
    await t.c.subscriptions.changePlan(USER, subscription.id, 'enterprise', 'month'); // resets cycle
    const report = await t.c.billing.simulateNextCycle(USER);
    expect(report.events.map((e) => e.type)).toEqual(['subscription_renewed']);
    const sub = t.c.subscriptions.getCurrent(USER)!;
    const lengthDays = (Date.parse(sub.currentPeriodEnd) - Date.parse(sub.currentPeriodStart)) / 86_400_000;
    expect(lengthDays).toBeGreaterThanOrEqual(28);
  });

  it('recovers from a crash between charging and recording the result without double-charging', async () => {
    // Gateway charges the card, then the response is "lost" once (timeout / process crash).
    let failNext = true;
    const t = setup({
      wrapGateway: (g): PaymentGateway => ({
        tokenizeCard: (c) => g.tokenizeCard(c),
        charge: async (amount, token, opts) => {
          const result = await g.charge(amount, token, opts);
          if (failNext && opts.idempotencyKey.includes('attempt')) {
            const isRenewal = t.c.repos.invoices.get(opts.idempotencyKey.split(':')[0]!).billingReason === 'subscription_cycle';
            if (isRenewal) {
              failNext = false;
              throw new Error('ETIMEDOUT');
            }
          }
          return result;
        },
      }),
    });
    await t.subscribe();
    t.clock.advanceTo(new Date('2026-02-01T00:00:00Z'));
    await expect(t.c.billing.runDue()).rejects.toThrow('ETIMEDOUT');

    const pending = t.invoices().at(-1)!;
    expect(pending.status).toBe('open');
    expect(pending.attempts[0]!.status).toBe('pending');

    await t.c.billing.runDue(); // same invoice (dedupe key), same attempt, same idempotency key
    expect(t.invoices()).toHaveLength(2);
    expect(t.invoices().at(-1)).toMatchObject({ status: 'paid', attemptCount: 1 });
    expect(t.chargeCount()).toBe(2); // initial + exactly one renewal
    expect(t.c.subscriptions.getCurrent(USER)!.currentPeriodEnd).toBe('2026-03-01T00:00:00.000Z');
  });
});

describe('payment failures and dunning', () => {
  it('failed renewal moves the subscription to past_due and schedules a retry', async () => {
    const t = setup();
    await t.subscribe('basic', 'month', TEST_CARDS.failsAfterFirstCharge);
    const report = await t.c.billing.simulateNextCycle(USER);

    expect(report.events.map((e) => e.type)).toEqual(['payment_failed']);
    const sub = t.c.subscriptions.getCurrent(USER)!;
    expect(sub.status).toBe('past_due');
    expect(sub.currentPeriodEnd).toBe('2026-02-01T00:00:00.000Z'); // not extended
    expect(sub.openInvoice).toMatchObject({
      status: 'open',
      attemptCount: 1,
      nextPaymentAttemptAt: '2026-02-02T00:00:00.000Z',
    });
  });

  it('retries on the schedule, then cancels and marks the invoice failed', async () => {
    const t = setup();
    await t.subscribe('basic', 'month', TEST_CARDS.failsAfterFirstCharge);
    const types: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await t.c.billing.simulateNextCycle(USER);
      types.push(...r.events.map((e) => e.type));
    }
    expect(types).toEqual(['payment_failed', 'payment_retry_failed', 'payment_retry_failed', 'subscription_canceled']);

    const inv = t.invoices().at(-1)!;
    expect(inv).toMatchObject({ status: 'failed', attemptCount: 4, nextPaymentAttemptAt: null });
    expect(inv.attempts.map((a) => a.createdAt.slice(0, 10))).toEqual([
      '2026-02-01',
      '2026-02-02',
      '2026-02-04',
      '2026-02-08',
    ]);
    expect(t.c.subscriptions.getCurrent(USER)).toMatchObject({
      status: 'canceled',
      cancellationReason: 'payment_failed',
      endedAt: '2026-02-08T00:00:00.000Z',
    });
    await expect(t.c.billing.simulateNextCycle(USER)).rejects.toMatchObject({ code: 'no_live_subscription' });
  });

  it('updating the card while past due retries immediately and reactivates for the unpaid period', async () => {
    const t = setup();
    await t.subscribe('basic', 'month', TEST_CARDS.failsAfterFirstCharge);
    await t.c.billing.simulateNextCycle(USER);
    t.clock.advanceTo(new Date('2026-02-01T12:00:00Z'));

    const r = await t.c.subscriptions.updatePaymentMethod(USER, card(TEST_CARDS.success));
    expect(r.retry).toEqual({ attempted: true, recovered: true });
    expect(r.subscription).toMatchObject({
      status: 'active',
      currentPeriodStart: '2026-02-01T00:00:00.000Z', // no free days during the grace period
      currentPeriodEnd: '2026-03-01T00:00:00.000Z',
      openInvoice: null,
    });
    const inv = t.invoices().at(-1)!;
    expect(inv.status).toBe('paid');
    expect(inv.attempts.map((a) => [a.trigger, a.status])).toEqual([
      ['initial', 'failed'],
      ['manual', 'succeeded'],
    ]);
  });

  it('a scheduled retry can succeed and reactivate the subscription', async () => {
    const t = setup();
    await t.subscribe('basic', 'month', TEST_CARDS.failsAfterFirstCharge);
    await t.c.billing.simulateNextCycle(USER);
    // Customer swaps the card at the gateway out-of-band (no immediate retry).
    const tok = await t.gateway.tokenizeCard(card(TEST_CARDS.success));
    t.c.repos.paymentMethods.insertAsDefault({
      id: newId('pm'),
      userId: USER,
      gatewayToken: tok.token,
      brand: tok.brand,
      last4: tok.last4,
      expMonth: tok.expMonth,
      expYear: tok.expYear,
      createdAt: t.clock.now().toISOString(),
    });
    const report = await t.c.billing.simulateNextCycle(USER);
    expect(report.events.map((e) => e.type)).toEqual(['payment_recovered']);
    expect(t.c.subscriptions.getCurrent(USER)!.status).toBe('active');
  });

  it('manual retries do not consume the automatic retry budget', async () => {
    const t = setup();
    await t.subscribe('basic', 'month', TEST_CARDS.failsAfterFirstCharge);
    await t.c.billing.simulateNextCycle(USER); // attempt 1 (automatic) fails
    const r = await t.c.subscriptions.updatePaymentMethod(USER, card(TEST_CARDS.declined)); // manual, fails
    expect(r.retry).toMatchObject({ attempted: true, recovered: false });
    expect(r.subscription!.openInvoice!.nextPaymentAttemptAt).toBe('2026-02-02T00:00:00.000Z'); // unchanged

    for (let i = 0; i < 3; i++) await t.c.billing.simulateNextCycle(USER);
    const inv = t.invoices().at(-1)!;
    expect(inv.attempts).toHaveLength(5); // 4 automatic + 1 manual
    expect(t.c.subscriptions.getCurrent(USER)!.status).toBe('canceled');
  });

  it('blocks plan changes and period-end cancellation while past due, but allows immediate cancel', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('basic', 'month', TEST_CARDS.failsAfterFirstCharge);
    await t.c.billing.simulateNextCycle(USER);

    await expect(t.c.subscriptions.changePlan(USER, subscription.id, 'pro', 'month')).rejects.toMatchObject({
      code: 'subscription_past_due',
    });
    await expect(t.c.subscriptions.cancel(USER, subscription.id, 'period_end')).rejects.toMatchObject({
      code: 'subscription_past_due',
    });
    const s = await t.c.subscriptions.cancel(USER, subscription.id, 'immediate');
    expect(s.status).toBe('canceled');
    expect(t.invoices().at(-1)).toMatchObject({ status: 'void', nextPaymentAttemptAt: null });

    await t.c.billing.advanceClock(30);
    expect(t.invoices().at(-1)!.attempts).toHaveLength(1); // no retries after cancellation
  });

  it('records every transition in the audit log', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('basic', 'month', TEST_CARDS.failsAfterFirstCharge);
    await t.c.billing.simulateNextCycle(USER);
    await t.c.subscriptions.updatePaymentMethod(USER, card());
    const events = t.c.repos.events.list(subscription.id);
    expect(events.map((e) => [e.type, e.fromStatus, e.toStatus])).toEqual([
      ['subscription_created', null, 'active'],
      ['payment_failed', 'active', 'past_due'],
      ['payment_recovered', 'past_due', 'active'],
    ]);
  });
});
