import { describe, expect, it } from 'vitest';
import { TEST_CARDS } from '../src/gateway/mockPaymentGateway.js';
import { AppError } from '../src/lib/errors.js';
import { USER, card, setup } from './helpers.js';

const at = (iso: string) => new Date(iso);

describe('checkout', () => {
  it('successful payment creates an active subscription and a paid invoice', async () => {
    const t = setup();
    const { subscription, invoice } = await t.subscribe('pro', 'month');
    expect(subscription).toMatchObject({
      status: 'active',
      planId: 'pro',
      billingInterval: 'month',
      currentPeriodStart: '2026-01-01T00:00:00.000Z',
      currentPeriodEnd: '2026-02-01T00:00:00.000Z',
    });
    expect(invoice).toMatchObject({
      status: 'paid',
      billingReason: 'subscription_create',
      amountDueCents: 3000,
      subscriptionId: subscription.id,
    });
    expect(invoice.attempts).toHaveLength(1);
    expect(t.totalCharged()).toBe(3000);
  });

  it('yearly billing charges the yearly price for a 12-month period', async () => {
    const t = setup();
    const { subscription, invoice } = await t.subscribe('enterprise', 'year');
    expect(invoice.amountDueCents).toBe(100000);
    expect(subscription.currentPeriodEnd).toBe('2027-01-01T00:00:00.000Z');
  });

  it('failed payment creates no subscription, records a failed invoice, and returns 402', async () => {
    const t = setup();
    const err = await t.subscribe('pro', 'month', TEST_CARDS.declined).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 402, code: 'card_declined' });
    expect(t.c.subscriptions.getCurrent(USER)).toBeNull();
    const [inv] = t.invoices();
    expect(inv).toMatchObject({ status: 'failed', subscriptionId: null, amountDueCents: 3000 });
    expect(inv!.attempts[0]).toMatchObject({ status: 'failed', failureCode: 'card_declined' });
  });

  it('only stores last4 and brand for the card', async () => {
    const t = setup();
    await t.subscribe();
    const row = t.db.prepare(`SELECT * FROM payment_methods`).get() as Record<string, unknown>;
    expect(row).toMatchObject({ last4: '4242', brand: 'visa' });
    expect(JSON.stringify(row)).not.toContain('4242424242424242');
  });

  it('rejects a second subscription while one is live', async () => {
    const t = setup();
    await t.subscribe();
    await expect(t.subscribe('pro')).rejects.toMatchObject({ status: 409, code: 'already_subscribed' });
    expect(t.chargeCount()).toBe(1);
  });

  it('concurrent checkouts charge exactly once', async () => {
    const t = setup({ latencyMs: 5 });
    const results = await Promise.allSettled([t.subscribe('basic'), t.subscribe('pro'), t.subscribe('enterprise')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(t.chargeCount()).toBe(1);
  });

  it('allows resubscribing after cancellation', async () => {
    const t = setup();
    const { subscription } = await t.subscribe();
    await t.c.subscriptions.cancel(USER, subscription.id, 'immediate');
    const again = await t.subscribe('pro');
    expect(again.subscription.status).toBe('active');
    expect(again.subscription.id).not.toBe(subscription.id);
  });
});

describe('upgrades (immediate, prorated)', () => {
  it('charges the prorated difference and keeps the billing anchor (same interval)', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('basic', 'month'); // Jan 1 → Feb 1 (31 days)
    t.clock.advanceTo(at('2026-01-16T00:00:00Z')); // 16 of 31 days remain

    const preview = t.c.subscriptions.previewChange(USER, subscription.id, 'pro', 'month');
    // credit = round(1000 × 16/31) = 516, charge = round(3000 × 16/31) = 1548
    expect(preview.lines.map((l) => l.amountCents)).toEqual([-516, 1548]);
    expect(preview.amountDueNowCents).toBe(1032);

    const result = await t.c.subscriptions.changePlan(USER, subscription.id, 'pro', 'month');
    expect(result.subscription).toMatchObject({
      planId: 'pro',
      currentPeriodStart: '2026-01-01T00:00:00.000Z',
      currentPeriodEnd: '2026-02-01T00:00:00.000Z',
    });
    expect(result.invoice).toMatchObject({ status: 'paid', billingReason: 'subscription_update', subtotalCents: 1032 });
    expect(t.totalCharged()).toBe(1000 + 1032);
  });

  it('monthly → yearly restarts the cycle and credits unused monthly time', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('basic', 'month');
    t.clock.advanceTo(at('2026-01-16T00:00:00Z'));
    const result = await t.c.subscriptions.changePlan(USER, subscription.id, 'basic', 'year');
    expect(result.invoice!.amountDueCents).toBe(10000 - 516);
    expect(result.subscription).toMatchObject({
      billingInterval: 'year',
      currentPeriodStart: '2026-01-16T00:00:00.000Z',
      currentPeriodEnd: '2027-01-16T00:00:00.000Z',
    });
  });

  it('a net-negative proration becomes account credit, applied to later renewals', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('pro', 'year'); // paid 30000
    const result = await t.c.subscriptions.changePlan(USER, subscription.id, 'enterprise', 'month');
    expect(result.invoice).toMatchObject({ status: 'credited', subtotalCents: -20000, amountDueCents: 0 });
    expect(t.c.repos.users.get(USER).creditBalanceCents).toBe(20000);

    await t.c.billing.simulateNextCycle(USER); // Feb 1: 10000 covered entirely by credit
    await t.c.billing.simulateNextCycle(USER); // Mar 1: 10000 covered entirely by credit
    await t.c.billing.simulateNextCycle(USER); // Apr 1: charged to card
    const renewals = t.invoices().filter((i) => i.billingReason === 'subscription_cycle');
    expect(renewals.map((i) => [i.creditAppliedCents, i.amountDueCents, i.status])).toEqual([
      [10000, 0, 'paid'],
      [10000, 0, 'paid'],
      [0, 10000, 'paid'],
    ]);
    expect(renewals[0]!.attempts).toHaveLength(0); // no gateway call needed
    expect(t.c.repos.users.get(USER).creditBalanceCents).toBe(0);
    expect(t.totalCharged()).toBe(30000 + 10000);
  });

  it('a declined upgrade charge leaves the subscription unchanged', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('basic', 'month', TEST_CARDS.failsAfterFirstCharge);
    t.clock.advanceTo(at('2026-01-10T00:00:00Z'));
    await expect(t.c.subscriptions.changePlan(USER, subscription.id, 'pro', 'month')).rejects.toMatchObject({
      status: 402,
    });
    expect(t.c.subscriptions.getCurrent(USER)).toMatchObject({ planId: 'basic', status: 'active' });
    expect(t.invoices().at(-1)).toMatchObject({ status: 'failed', billingReason: 'subscription_update' });
  });

  it('upgrading clears a previously scheduled downgrade', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('pro', 'month');
    await t.c.subscriptions.changePlan(USER, subscription.id, 'basic', 'month');
    const r = await t.c.subscriptions.changePlan(USER, subscription.id, 'enterprise', 'month');
    expect(r.subscription).toMatchObject({ planId: 'enterprise', pendingPlanId: null });
  });

  it('rejects a no-op change', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('pro', 'month');
    await expect(t.c.subscriptions.changePlan(USER, subscription.id, 'pro', 'month')).rejects.toMatchObject({
      code: 'no_change',
    });
  });
});

describe('downgrades (scheduled for period end)', () => {
  it('does not charge or credit now, and applies the new plan at renewal', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('pro', 'month');
    t.clock.advanceTo(at('2026-01-10T00:00:00Z'));
    const r = await t.c.subscriptions.changePlan(USER, subscription.id, 'basic', 'month');
    expect(r.quote).toMatchObject({ effective: 'period_end', effectiveAt: '2026-02-01T00:00:00.000Z' });
    expect(r.invoice).toBeNull();
    expect(r.subscription).toMatchObject({ planId: 'pro', pendingPlanId: 'basic', pendingInterval: 'month' });
    expect(r.subscription.upcomingRenewal).toMatchObject({ amountCents: 1000 });

    await t.c.billing.simulateNextCycle(USER);
    const sub = t.c.subscriptions.getCurrent(USER)!;
    expect(sub).toMatchObject({ planId: 'basic', pendingPlanId: null, currentPeriodEnd: '2026-03-01T00:00:00.000Z' });
    expect(t.invoices().at(-1)).toMatchObject({ amountDueCents: 1000, status: 'paid' });
  });

  it('yearly → monthly downgrade starts monthly cycles at the old period end', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('pro', 'year');
    await t.c.subscriptions.changePlan(USER, subscription.id, 'pro', 'month');
    await t.c.billing.simulateNextCycle(USER);
    expect(t.c.subscriptions.getCurrent(USER)).toMatchObject({
      billingInterval: 'month',
      currentPeriodStart: '2027-01-01T00:00:00.000Z',
      currentPeriodEnd: '2027-02-01T00:00:00.000Z',
    });
    expect(t.invoices().at(-1)!.amountDueCents).toBe(3000);
  });

  it('a scheduled downgrade can be withdrawn', async () => {
    const t = setup();
    const { subscription } = await t.subscribe('pro', 'month');
    await t.c.subscriptions.changePlan(USER, subscription.id, 'basic', 'month');
    const s = await t.c.subscriptions.cancelScheduledChange(USER, subscription.id);
    expect(s.pendingPlanId).toBeNull();
    await t.c.billing.simulateNextCycle(USER);
    expect(t.invoices().at(-1)!.amountDueCents).toBe(3000);
  });
});

describe('cancellation', () => {
  it('cancel immediately ends access now with no further charges', async () => {
    const t = setup();
    const { subscription } = await t.subscribe();
    t.clock.advanceTo(at('2026-01-10T00:00:00Z'));
    const s = await t.c.subscriptions.cancel(USER, subscription.id, 'immediate');
    expect(s).toMatchObject({
      status: 'canceled',
      endedAt: '2026-01-10T00:00:00.000Z',
      cancellationReason: 'requested_immediate',
    });
    t.clock.advanceTo(at('2026-06-01T00:00:00Z'));
    await t.c.billing.runDue();
    expect(t.chargeCount()).toBe(1);
  });

  it('cancel at period end keeps the subscription active until the period ends, then stops billing', async () => {
    const t = setup();
    const { subscription } = await t.subscribe();
    const s = await t.c.subscriptions.cancel(USER, subscription.id, 'period_end');
    expect(s).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, upcomingRenewal: null });

    const report = await t.c.billing.simulateNextCycle(USER);
    expect(report.events.map((e) => e.type)).toEqual(['subscription_canceled']);
    expect(t.c.subscriptions.getCurrent(USER)).toMatchObject({
      status: 'canceled',
      endedAt: '2026-02-01T00:00:00.000Z',
    });
    expect(t.chargeCount()).toBe(1);
    expect(t.invoices()).toHaveLength(1);
  });

  it('a period-end cancellation can be withdrawn (reactivate)', async () => {
    const t = setup();
    const { subscription } = await t.subscribe();
    await t.c.subscriptions.cancel(USER, subscription.id, 'period_end');
    await t.c.subscriptions.reactivate(USER, subscription.id);
    await t.c.billing.simulateNextCycle(USER);
    expect(t.c.subscriptions.getCurrent(USER)).toMatchObject({ status: 'active' });
    expect(t.chargeCount()).toBe(2);
  });

  it('blocks plan changes while cancellation is scheduled', async () => {
    const t = setup();
    const { subscription } = await t.subscribe();
    await t.c.subscriptions.cancel(USER, subscription.id, 'period_end');
    await expect(t.c.subscriptions.changePlan(USER, subscription.id, 'pro', 'month')).rejects.toMatchObject({
      code: 'cancellation_scheduled',
    });
  });

  it('cannot cancel twice', async () => {
    const t = setup();
    const { subscription } = await t.subscribe();
    await t.c.subscriptions.cancel(USER, subscription.id, 'immediate');
    await expect(t.c.subscriptions.cancel(USER, subscription.id, 'immediate')).rejects.toMatchObject({
      code: 'already_canceled',
    });
  });
});

describe('payment method updates', () => {
  it('replaces the default card', async () => {
    const t = setup();
    await t.subscribe();
    const r = await t.c.subscriptions.updatePaymentMethod(USER, card('5555555555554444'));
    expect(r.paymentMethod).toMatchObject({ brand: 'mastercard', last4: '4444' });
    expect(r.retry.attempted).toBe(false);
    expect(t.c.repos.paymentMethods.findDefault(USER)!.last4).toBe('4444');
  });
});
