import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { MockPaymentGateway, TEST_CARDS } from '../src/gateway/mockPaymentGateway.js';
import { GatewayError } from '../src/gateway/paymentGateway.js';
import { ManualClock } from '../src/lib/clock.js';
import { card } from './helpers.js';

function gw(latencyMs = 0) {
  const db = openDatabase(':memory:');
  const clock = new ManualClock(new Date('2026-01-01T00:00:00Z'));
  return { gateway: new MockPaymentGateway(db, clock, latencyMs), clock };
}

describe('MockPaymentGateway', () => {
  it('stores only last4/brand on the token and charges a good card', async () => {
    const { gateway } = gw();
    const t = await gateway.tokenizeCard(card(TEST_CARDS.success));
    expect(t).toMatchObject({ brand: 'visa', last4: '4242' });
    const r = await gateway.charge(1000, t.token, { idempotencyKey: 'k1' });
    expect(r).toMatchObject({ status: 'succeeded', amountCents: 1000, replayed: false });
  });

  it.each([
    [TEST_CARDS.declined, 'card_declined'],
    [TEST_CARDS.insufficientFunds, 'insufficient_funds'],
  ])('card %s deterministically fails with %s', async (number, code) => {
    const { gateway } = gw();
    const t = await gateway.tokenizeCard(card(number));
    for (const key of ['a', 'b', 'c']) {
      const r = await gateway.charge(1000, t.token, { idempotencyKey: key });
      expect(r).toMatchObject({ status: 'failed', failureCode: code });
    }
  });

  it('card ending 0341 succeeds once, then always declines', async () => {
    const { gateway } = gw();
    const t = await gateway.tokenizeCard(card(TEST_CARDS.failsAfterFirstCharge));
    expect((await gateway.charge(1000, t.token, { idempotencyKey: 'a' })).status).toBe('succeeded');
    expect((await gateway.charge(1000, t.token, { idempotencyKey: 'b' })).status).toBe('failed');
  });

  it('declines a card once it has expired', async () => {
    const { gateway, clock } = gw();
    const t = await gateway.tokenizeCard({ ...card(), expMonth: 1, expYear: 2026 });
    expect((await gateway.charge(1000, t.token, { idempotencyKey: 'a' })).status).toBe('succeeded');
    clock.advanceTo(new Date('2026-02-01T00:00:00Z'));
    expect(await gateway.charge(1000, t.token, { idempotencyKey: 'b' })).toMatchObject({ failureCode: 'expired_card' });
  });

  it('is idempotent: replaying a key returns the original charge without charging again', async () => {
    const { gateway } = gw();
    const t = await gateway.tokenizeCard(card());
    const first = await gateway.charge(1000, t.token, { idempotencyKey: 'same' });
    const second = await gateway.charge(1000, t.token, { idempotencyKey: 'same' });
    expect(second.chargeId).toBe(first.chargeId);
    expect(second.replayed).toBe(true);
    expect(gateway.successfulChargeCount(t.token)).toBe(1);
  });

  it('is idempotent under concurrency (simultaneous calls with the same key)', async () => {
    const { gateway } = gw(5);
    const t = await gateway.tokenizeCard(card());
    const results = await Promise.all([1, 2, 3].map(() => gateway.charge(1000, t.token, { idempotencyKey: 'race' })));
    expect(new Set(results.map((r) => r.chargeId)).size).toBe(1);
    expect(gateway.successfulChargeCount(t.token)).toBe(1);
  });

  it('rejects reuse of an idempotency key with different parameters', async () => {
    const { gateway } = gw();
    const t = await gateway.tokenizeCard(card());
    await gateway.charge(1000, t.token, { idempotencyKey: 'k' });
    await expect(gateway.charge(2000, t.token, { idempotencyKey: 'k' })).rejects.toMatchObject({
      code: 'idempotency_key_reused',
    });
  });

  it('rejects invalid card numbers and non-positive amounts', async () => {
    const { gateway } = gw();
    await expect(gateway.tokenizeCard(card('4242424242424241'))).rejects.toBeInstanceOf(GatewayError);
    const t = await gateway.tokenizeCard(card());
    await expect(gateway.charge(0, t.token, { idempotencyKey: 'z' })).rejects.toMatchObject({ code: 'invalid_amount' });
  });
});
