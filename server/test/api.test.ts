import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { TEST_CARDS } from '../src/gateway/mockPaymentGateway.js';
import { createApp } from '../src/http/app.js';
import { card, setup } from './helpers.js';

function api() {
  const t = setup();
  return { ...t, http: request(createApp(t.c)) };
}

const body = (planId = 'pro', number: string = TEST_CARDS.success) => ({
  planId,
  interval: 'month',
  card: card(number),
});

describe('REST API', () => {
  it('GET /api/plans lists the three seeded plans', async () => {
    const { http } = api();
    const res = await http.get('/api/plans').expect(200);
    expect(res.body.data.map((p: { id: string; monthlyPriceCents: number; yearlyPriceCents: number }) => [p.id, p.monthlyPriceCents, p.yearlyPriceCents])).toEqual([
      ['basic', 1000, 10000],
      ['pro', 3000, 30000],
      ['enterprise', 10000, 100000],
    ]);
  });

  it('POST /api/subscriptions → 201 with subscription and invoice', async () => {
    const { http } = api();
    const res = await http.post('/api/subscriptions').send(body()).expect(201);
    expect(res.body.subscription.status).toBe('active');
    expect(res.body.invoice.status).toBe('paid');
    const current = await http.get('/api/subscription').expect(200);
    expect(current.body.data.id).toBe(res.body.subscription.id);
  });

  it('declined card → 402 with error code and the failed invoice id', async () => {
    const { http } = api();
    const res = await http.post('/api/subscriptions').send(body('pro', TEST_CARDS.declined)).expect(402);
    expect(res.body.error).toMatchObject({ code: 'card_declined', message: 'Your card was declined.' });
    expect(res.body.error.invoiceId).toMatch(/^in_/);
    expect((await http.get('/api/subscription')).body.data).toBeNull();
  });

  it('validates input → 400', async () => {
    const { http } = api();
    const res = await http
      .post('/api/subscriptions')
      .send({ planId: 'pro', interval: 'weekly', card: { number: '4242', expMonth: 13, expYear: 2030, cvc: '1' } })
      .expect(400);
    expect(res.body.error.code).toBe('validation_error');
    await http.post('/api/subscriptions').send(body('pro', '4242424242424241')).expect(400); // Luhn
    await http.post('/api/subscriptions').send(body('platinum')).expect(404);
  });

  it('Idempotency-Key replays the original response instead of charging again', async () => {
    const { http, chargeCount, invoices } = api();
    const first = await http.post('/api/subscriptions').set('Idempotency-Key', 'abc').send(body()).expect(201);
    const replay = await http.post('/api/subscriptions').set('Idempotency-Key', 'abc').send(body()).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    expect(chargeCount()).toBe(1);
    expect(invoices()).toHaveLength(1);

    // Without the key a duplicate is still blocked by the one-live-subscription rule.
    await http.post('/api/subscriptions').send(body()).expect(409);
  });

  it('Idempotency-Key reused with a different body → 422', async () => {
    const { http } = api();
    await http.post('/api/subscriptions').set('Idempotency-Key', 'k').send(body('pro')).expect(201);
    const res = await http.post('/api/subscriptions').set('Idempotency-Key', 'k').send(body('basic')).expect(422);
    expect(res.body.error.code).toBe('idempotency_key_reused');
  });

  it('plan change preview, upgrade, cancel and simulate-cycle endpoints', async () => {
    const { http, clock } = api();
    const sub = (await http.post('/api/subscriptions').send(body('basic')).expect(201)).body.subscription;
    clock.advanceTo(new Date('2026-01-16T00:00:00Z'));

    const preview = await http
      .get(`/api/subscriptions/${sub.id}/change-plan/preview`)
      .query({ planId: 'pro', interval: 'month' })
      .expect(200);
    expect(preview.body.data).toMatchObject({ kind: 'upgrade', amountDueNowCents: 1032 });

    const changed = await http
      .post(`/api/subscriptions/${sub.id}/change-plan`)
      .send({ planId: 'pro', interval: 'month' })
      .expect(200);
    expect(changed.body.subscription.planId).toBe('pro');

    await http.post(`/api/subscriptions/${sub.id}/cancel`).send({ mode: 'period_end' }).expect(200);
    const sim = await http.post('/api/billing/simulate-cycle').expect(200);
    expect(sim.body.events[0].type).toBe('subscription_canceled');

    const invoices = await http.get('/api/invoices').expect(200);
    expect(invoices.body.data.map((i: { billingReason: string }) => i.billingReason)).toEqual([
      'subscription_update',
      'subscription_create',
    ]);
    const events = await http.get(`/api/subscriptions/${sub.id}/events`).expect(200);
    expect(events.body.data.at(-1).type).toBe('subscription_canceled');
  });

  it('PUT /api/payment-method never returns the gateway token', async () => {
    const { http } = api();
    const res = await http.put('/api/payment-method').send({ card: card() }).expect(200);
    expect(res.body.paymentMethod.last4).toBe('4242');
    expect(res.body.paymentMethod.gatewayToken).toBeUndefined();
  });

  it('unknown routes → 404 JSON', async () => {
    const { http } = api();
    const res = await http.get('/api/nope').expect(404);
    expect(res.body.error.code).toBe('not_found');
  });
});
