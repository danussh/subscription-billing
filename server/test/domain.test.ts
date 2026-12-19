import { describe, expect, it } from 'vitest';
import { addMonthsClamped, nextPeriodEnd } from '../src/domain/billingPeriod.js';
import { luhnValid, detectBrand } from '../src/domain/card.js';
import { MAX_PAYMENT_ATTEMPTS, nextRetryAt } from '../src/domain/dunning.js';
import { classifyPlanChange } from '../src/domain/planChange.js';
import { calculateProration, remainingFraction } from '../src/domain/proration.js';
import { canTransition } from '../src/domain/subscriptionStateMachine.js';
import type { Plan } from '../src/domain/types.js';

const d = (s: string) => new Date(s);
const plan = (id: string, tier: number): Plan => ({
  id,
  name: id,
  tier,
  monthlyPriceCents: 1,
  yearlyPriceCents: 1,
  projectLimit: null,
  features: [],
});

describe('billing period math', () => {
  it('clamps to the end of shorter months', () => {
    expect(addMonthsClamped(d('2026-01-31T10:00:00Z'), 1).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addMonthsClamped(d('2028-01-31T10:00:00Z'), 1).toISOString()).toBe('2028-02-29T10:00:00.000Z');
    expect(addMonthsClamped(d('2026-12-15T00:00:00Z'), 1).toISOString()).toBe('2027-01-15T00:00:00.000Z');
    expect(addMonthsClamped(d('2028-02-29T00:00:00Z'), 12).toISOString()).toBe('2029-02-28T00:00:00.000Z');
  });

  it('computes period ends from the anchor, so the billing day does not drift', () => {
    const anchor = d('2026-01-31T00:00:00Z');
    const feb = nextPeriodEnd(anchor, anchor, 'month');
    const mar = nextPeriodEnd(anchor, feb, 'month');
    const apr = nextPeriodEnd(anchor, mar, 'month');
    expect([feb, mar, apr].map((x) => x.toISOString().slice(0, 10))).toEqual(['2026-02-28', '2026-03-31', '2026-04-30']);
  });
});

describe('proration', () => {
  const periodStart = d('2026-01-01T00:00:00Z');
  const periodEnd = d('2026-01-31T00:00:00Z'); // 30-day period for round numbers

  it('remaining fraction is clamped to [0, 1]', () => {
    expect(remainingFraction(periodStart, periodEnd, d('2026-01-16T00:00:00Z'))).toBeCloseTo(0.5);
    expect(remainingFraction(periodStart, periodEnd, d('2025-12-01T00:00:00Z'))).toBe(1);
    expect(remainingFraction(periodStart, periodEnd, d('2026-02-15T00:00:00Z'))).toBe(0);
  });

  it('same interval: charges the price difference for the remaining fraction', () => {
    const r = calculateProration({
      oldPriceCents: 1000,
      newPriceCents: 3000,
      oldLabel: 'Basic',
      newLabel: 'Pro',
      periodStart,
      periodEnd,
      changeAt: d('2026-01-16T00:00:00Z'), // halfway
      resetsCycle: false,
      newPeriodEnd: periodEnd,
    });
    expect(r.lines.map((l) => l.amountCents)).toEqual([-500, 1500]);
    expect(r.netCents).toBe(1000);
  });

  it('rounds each line to whole cents and lines always sum to the net', () => {
    const r = calculateProration({
      oldPriceCents: 1000,
      newPriceCents: 3000,
      oldLabel: 'Basic',
      newLabel: 'Pro',
      periodStart,
      periodEnd,
      changeAt: d('2026-01-11T00:00:00Z'), // 20/30 remaining → 666.67 and 2000
      resetsCycle: false,
      newPeriodEnd: periodEnd,
    });
    expect(r.lines.map((l) => l.amountCents)).toEqual([-667, 2000]);
    expect(r.lines.reduce((s, l) => s + l.amountCents, 0)).toBe(r.netCents);
  });

  it('interval change: credits unused time and charges the full new period', () => {
    const r = calculateProration({
      oldPriceCents: 1000,
      newPriceCents: 10000,
      oldLabel: 'Basic monthly',
      newLabel: 'Basic yearly',
      periodStart,
      periodEnd,
      changeAt: d('2026-01-16T00:00:00Z'),
      resetsCycle: true,
      newPeriodEnd: d('2027-01-16T00:00:00Z'),
    });
    expect(r.netCents).toBe(10000 - 500);
  });

  it('can produce a net credit (e.g. Pro yearly → Enterprise monthly early in the year)', () => {
    const r = calculateProration({
      oldPriceCents: 30000,
      newPriceCents: 10000,
      oldLabel: 'Pro yearly',
      newLabel: 'Enterprise monthly',
      periodStart: d('2026-01-01T00:00:00Z'),
      periodEnd: d('2027-01-01T00:00:00Z'),
      changeAt: d('2026-01-01T00:00:00Z'),
      resetsCycle: true,
      newPeriodEnd: d('2026-02-01T00:00:00Z'),
    });
    expect(r.netCents).toBe(-20000);
  });
});

describe('plan change classification', () => {
  const basic = plan('basic', 1);
  const pro = plan('pro', 2);
  it('uses tier first, then commitment length', () => {
    expect(classifyPlanChange({ plan: basic, interval: 'month' }, { plan: pro, interval: 'month' })).toBe('upgrade');
    expect(classifyPlanChange({ plan: pro, interval: 'year' }, { plan: basic, interval: 'year' })).toBe('downgrade');
    expect(classifyPlanChange({ plan: pro, interval: 'month' }, { plan: pro, interval: 'year' })).toBe('upgrade');
    expect(classifyPlanChange({ plan: pro, interval: 'year' }, { plan: pro, interval: 'month' })).toBe('downgrade');
    expect(classifyPlanChange({ plan: pro, interval: 'month' }, { plan: basic, interval: 'year' })).toBe('downgrade');
    expect(classifyPlanChange({ plan: pro, interval: 'month' }, { plan: pro, interval: 'month' })).toBe('none');
  });
});

describe('dunning schedule', () => {
  it('retries at +1, +3, +7 days after the first failure, then gives up', () => {
    const t = d('2026-02-01T00:00:00Z');
    expect(nextRetryAt(t, 1)?.toISOString()).toBe('2026-02-02T00:00:00.000Z');
    expect(nextRetryAt(t, 2)?.toISOString()).toBe('2026-02-04T00:00:00.000Z');
    expect(nextRetryAt(t, 3)?.toISOString()).toBe('2026-02-08T00:00:00.000Z');
    expect(nextRetryAt(t, 4)).toBeNull();
    expect(MAX_PAYMENT_ATTEMPTS).toBe(4);
  });
});

describe('subscription state machine', () => {
  it('allows only the documented transitions', () => {
    expect(canTransition('active', 'past_due')).toBe(true);
    expect(canTransition('past_due', 'active')).toBe(true);
    expect(canTransition('past_due', 'canceled')).toBe(true);
    expect(canTransition('active', 'canceled')).toBe(true);
    expect(canTransition('canceled', 'active')).toBe(false);
    expect(canTransition('canceled', 'past_due')).toBe(false);
  });
});

describe('card helpers', () => {
  it('validates Luhn and detects brand', () => {
    expect(luhnValid('4242424242424242')).toBe(true);
    expect(luhnValid('4242424242424241')).toBe(false);
    expect(detectBrand('4242424242424242')).toBe('visa');
    expect(detectBrand('5555555555554444')).toBe('mastercard');
  });
});
