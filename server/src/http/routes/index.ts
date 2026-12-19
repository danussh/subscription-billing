import { Router } from 'express';
import type { Container } from '../../container.js';
import { resetDatabase } from '../../db/database.js';
import { TEST_CARDS } from '../../gateway/mockPaymentGateway.js';
import {
  advanceClockSchema,
  cancelSchema,
  changePlanSchema,
  paymentMethodSchema,
  subscribeSchema,
} from '../schemas.js';

export function apiRouter(c: Container): Router {
  const r = Router();
  const uid = (res: { locals: Record<string, unknown> }) => res.locals.userId as string;

  // ── Plans ──────────────────────────────────────────────────────────────────────────
  r.get('/plans', (_req, res) => {
    res.json({ data: c.repos.plans.list() });
  });

  // ── Account ────────────────────────────────────────────────────────────────────────
  r.get('/me', (_req, res) => {
    const userId = uid(res);
    const pm = c.repos.paymentMethods.findDefault(userId);
    res.json({
      user: c.repos.users.get(userId),
      paymentMethod: pm && { id: pm.id, brand: pm.brand, last4: pm.last4, expMonth: pm.expMonth, expYear: pm.expYear },
      now: c.clock.now().toISOString(),
      testCards: TEST_CARDS,
    });
  });

  r.put('/payment-method', async (req, res) => {
    const { card } = paymentMethodSchema.parse(req.body);
    const result = await c.subscriptions.updatePaymentMethod(uid(res), card);
    const { gatewayToken: _hidden, ...paymentMethod } = result.paymentMethod;
    res.json({ ...result, paymentMethod });
  });

  // ── Subscriptions ──────────────────────────────────────────────────────────────────
  r.get('/subscription', (_req, res) => {
    res.json({ data: c.subscriptions.getCurrent(uid(res)) });
  });

  r.post('/subscriptions', async (req, res) => {
    const input = subscribeSchema.parse(req.body);
    const result = await c.subscriptions.subscribe(uid(res), input);
    res.status(201).json(result);
  });

  r.get('/subscriptions/:id', (req, res) => {
    res.json({ data: c.subscriptions.get(uid(res), req.params.id) });
  });

  r.get('/subscriptions/:id/events', (req, res) => {
    c.repos.subscriptions.getForUser(req.params.id, uid(res));
    res.json({ data: c.repos.events.list(req.params.id) });
  });

  r.get('/subscriptions/:id/change-plan/preview', (req, res) => {
    const { planId, interval } = changePlanSchema.parse(req.query);
    res.json({ data: c.subscriptions.previewChange(uid(res), req.params.id, planId, interval) });
  });

  r.post('/subscriptions/:id/change-plan', async (req, res) => {
    const { planId, interval } = changePlanSchema.parse(req.body);
    res.json(await c.subscriptions.changePlan(uid(res), req.params.id, planId, interval));
  });

  r.delete('/subscriptions/:id/scheduled-change', async (req, res) => {
    res.json({ data: await c.subscriptions.cancelScheduledChange(uid(res), req.params.id) });
  });

  r.post('/subscriptions/:id/cancel', async (req, res) => {
    const { mode } = cancelSchema.parse(req.body);
    res.json({ data: await c.subscriptions.cancel(uid(res), req.params.id, mode) });
  });

  r.post('/subscriptions/:id/reactivate', async (req, res) => {
    res.json({ data: await c.subscriptions.reactivate(uid(res), req.params.id) });
  });

  // ── Invoices ───────────────────────────────────────────────────────────────────────
  r.get('/invoices', (_req, res) => {
    res.json({ data: c.repos.invoices.listByUser(uid(res)) });
  });

  r.get('/invoices/:id', (req, res) => {
    res.json({ data: c.repos.invoices.getWithDetails(req.params.id, uid(res)) });
  });

  // ── Billing simulation ─────────────────────────────────────────────────────────────
  r.get('/billing/clock', (_req, res) => {
    res.json({ now: c.clock.now().toISOString() });
  });

  r.post('/billing/simulate-cycle', async (_req, res) => {
    res.json(await c.billing.simulateNextCycle(uid(res)));
  });

  r.post('/billing/advance-clock', async (req, res) => {
    const { days } = advanceClockSchema.parse(req.body);
    res.json(await c.billing.advanceClock(days));
  });

  r.post('/billing/run', async (_req, res) => {
    res.json(await c.billing.runDue());
  });

  // ── Demo helpers ───────────────────────────────────────────────────────────────────
  r.post('/dev/reset', (_req, res) => {
    resetDatabase(c.db);
    c.clock.reset();
    res.json({ ok: true });
  });

  return r;
}
