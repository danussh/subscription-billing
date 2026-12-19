import type { DB } from '../db/database.js';
import { addInterval } from '../domain/billingPeriod.js';
import { formatDate } from '../domain/format.js';
import { classifyPlanChange, type PlanChangeKind } from '../domain/planChange.js';
import { calculateProration, type ProrationLine } from '../domain/proration.js';
import {
  planLabel,
  planPrice,
  type BillingInterval,
  type Invoice,
  type InvoiceWithDetails,
  type PaymentMethod,
  type Plan,
  type Subscription,
} from '../domain/types.js';
import { GatewayError, type CardDetails, type PaymentGateway } from '../gateway/paymentGateway.js';
import type { Clock } from '../lib/clock.js';
import { badRequest, conflict, paymentFailed } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import type { KeyedMutex } from '../lib/mutex.js';
import type { InvoiceRepository } from '../repositories/invoiceRepository.js';
import type { SubscriptionEventRepository } from '../repositories/miscRepositories.js';
import type { PaymentMethodRepository } from '../repositories/paymentMethodRepository.js';
import type { PlanRepository } from '../repositories/planRepository.js';
import type { SubscriptionRepository } from '../repositories/subscriptionRepository.js';
import type { UserRepository } from '../repositories/userRepository.js';
import type { BillingService } from './billingService.js';
import type { PaymentService } from './paymentService.js';

export interface SubscriptionView extends Subscription {
  plan: Plan;
  pendingPlan: Plan | null;
  /** Unpaid invoice under dunning (past-due only). */
  openInvoice: Invoice | null;
  /** What the next renewal will charge, if one is going to happen. */
  upcomingRenewal: { at: string; amountCents: number; description: string } | null;
}

export interface PlanChangeQuote {
  kind: Exclude<PlanChangeKind, 'none'>;
  effective: 'immediate' | 'period_end';
  effectiveAt: string;
  targetPlanId: string;
  targetInterval: BillingInterval;
  resetsBillingCycle: boolean;
  newPeriodStart: string | null;
  newPeriodEnd: string | null;
  lines: ProrationLine[];
  /** Net proration (charge − credit). Negative = credit for the customer. */
  netCents: number;
  creditAppliedCents: number;
  amountDueNowCents: number;
  creditToBalanceCents: number;
}

export interface SubscribeInput {
  planId: string;
  interval: BillingInterval;
  card: CardDetails;
}

/** Customer-initiated subscription lifecycle commands. All run under the per-user lock. */
export class SubscriptionService {
  constructor(
    private readonly db: DB,
    private readonly subscriptions: SubscriptionRepository,
    private readonly invoices: InvoiceRepository,
    private readonly plans: PlanRepository,
    private readonly users: UserRepository,
    private readonly paymentMethods: PaymentMethodRepository,
    private readonly events: SubscriptionEventRepository,
    private readonly payments: PaymentService,
    private readonly billing: BillingService,
    private readonly gateway: PaymentGateway,
    private readonly clock: Clock,
    private readonly lock: KeyedMutex,
  ) {}

  // ── queries ─────────────────────────────────────────────────────────────────────────

  getCurrent(userId: string): SubscriptionView | null {
    const sub = this.subscriptions.findCurrentByUser(userId);
    return sub ? this.view(sub) : null;
  }

  get(userId: string, id: string): SubscriptionView {
    return this.view(this.subscriptions.getForUser(id, userId));
  }

  previewChange(userId: string, id: string, planId: string, interval: BillingInterval): PlanChangeQuote {
    const sub = this.subscriptions.getForUser(id, userId);
    this.assertChangeable(sub);
    return this.quote(sub, this.plans.get(planId), interval, this.clock.now());
  }

  // ── commands ────────────────────────────────────────────────────────────────────────

  /**
   * Checkout. The subscription row is only created after the first payment succeeds, so a
   * decline leaves no subscription behind — just a `failed` invoice as an audit record.
   */
  async subscribe(
    userId: string,
    input: SubscribeInput,
  ): Promise<{ subscription: SubscriptionView; invoice: InvoiceWithDetails }> {
    return this.lock.run(`user:${userId}`, async () => {
      const plan = this.plans.get(input.planId);
      if (this.subscriptions.findLiveByUser(userId)) {
        throw conflict('already_subscribed', 'You already have a subscription. Change plan instead.');
      }
      await this.saveCard(userId, input.card);

      const now = this.clock.now();
      const nowIso = now.toISOString();
      const periodEnd = addInterval(now, input.interval);
      const price = planPrice(plan, input.interval);
      const label = planLabel(plan, input.interval);

      const invoice = this.db.transaction(() =>
        this.invoices.create({
          userId,
          subscriptionId: null,
          billingReason: 'subscription_create',
          status: 'open',
          description: `New subscription: ${label}`,
          creditAppliedCents: Math.min(this.users.get(userId).creditBalanceCents, price),
          periodStart: nowIso,
          periodEnd: periodEnd.toISOString(),
          createdAt: nowIso,
          lines: [
            {
              description: `${label} · ${formatDate(now)} – ${formatDate(periodEnd)}`,
              amountCents: price,
              periodStart: nowIso,
              periodEnd: periodEnd.toISOString(),
            },
          ],
        }),
      )();

      const result = await this.payments.collect(invoice.id, 'initial');
      if (!result.paid) {
        this.invoices.update(invoice.id, { status: 'failed' });
        throw paymentFailed(result.failureCode, result.failureMessage, { invoiceId: invoice.id });
      }

      const sub = this.db.transaction(() => {
        const created = this.subscriptions.insert({
          id: newId('sub'),
          userId,
          planId: plan.id,
          billingInterval: input.interval,
          status: 'active',
          billingCycleAnchor: nowIso,
          currentPeriodStart: nowIso,
          currentPeriodEnd: periodEnd.toISOString(),
          cancelAtPeriodEnd: false,
          pendingPlanId: null,
          pendingInterval: null,
          canceledAt: null,
          endedAt: null,
          cancellationReason: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        this.invoices.update(invoice.id, { subscriptionId: created.id });
        this.event(created, 'subscription_created', null, 'active', { planId: plan.id, interval: input.interval, invoiceId: invoice.id });
        return created;
      })();

      return { subscription: this.view(sub), invoice: this.invoices.getWithDetails(invoice.id, userId) };
    });
  }

  /**
   * Upgrades apply immediately with proration; downgrades are scheduled for period end.
   * A failed upgrade charge leaves the subscription untouched.
   */
  async changePlan(
    userId: string,
    id: string,
    planId: string,
    interval: BillingInterval,
  ): Promise<{ subscription: SubscriptionView; quote: PlanChangeQuote; invoice: InvoiceWithDetails | null }> {
    return this.lock.run(`user:${userId}`, async () => {
      const sub = this.subscriptions.getForUser(id, userId);
      this.assertChangeable(sub);
      const target = this.plans.get(planId);
      // Read the clock once: the quote's period boundaries and the new anchor must agree exactly.
      const now = this.clock.now();
      const nowIso = now.toISOString();
      const quote = this.quote(sub, target, interval, now);

      if (quote.kind === 'downgrade') {
        const updated = this.db.transaction(() => {
          const u = this.subscriptions.update(sub, { pendingPlanId: target.id, pendingInterval: interval }, nowIso);
          this.event(sub, 'downgrade_scheduled', sub.status, sub.status, {
            toPlan: target.id,
            toInterval: interval,
            effectiveAt: sub.currentPeriodEnd,
          });
          return u;
        })();
        return { subscription: this.view(updated), quote, invoice: null };
      }

      const fromLabel = planLabel(this.plans.get(sub.planId), sub.billingInterval);
      const toLabel = planLabel(target, interval);
      const invoice = this.db.transaction(() => {
        const inv = this.invoices.create({
          userId,
          subscriptionId: sub.id,
          billingReason: 'subscription_update',
          status: quote.netCents > 0 ? 'open' : quote.netCents < 0 ? 'credited' : 'paid',
          description: `Plan change: ${fromLabel} → ${toLabel}`,
          creditAppliedCents: quote.creditAppliedCents,
          periodStart: nowIso,
          periodEnd: quote.newPeriodEnd,
          createdAt: nowIso,
          lines: quote.lines,
        });
        if (quote.netCents < 0) this.users.adjustCredit(userId, quote.creditToBalanceCents);
        if (quote.netCents === 0) this.invoices.update(inv.id, { paidAt: nowIso });
        return inv;
      })();

      if (quote.netCents > 0) {
        const result = await this.payments.collect(invoice.id, 'initial');
        if (!result.paid) {
          this.db.transaction(() => {
            this.invoices.update(invoice.id, { status: 'failed' });
            this.event(sub, 'upgrade_payment_failed', sub.status, sub.status, {
              toPlan: target.id,
              invoiceId: invoice.id,
              failureCode: result.failureCode,
            });
          })();
          throw paymentFailed(result.failureCode, result.failureMessage, { invoiceId: invoice.id });
        }
      }

      const updated = this.db.transaction(() => {
        const u = this.subscriptions.update(
          sub,
          {
            planId: target.id,
            billingInterval: interval,
            pendingPlanId: null,
            pendingInterval: null,
            ...(quote.resetsBillingCycle
              ? { billingCycleAnchor: nowIso, currentPeriodStart: nowIso, currentPeriodEnd: quote.newPeriodEnd! }
              : {}),
          },
          nowIso,
        );
        this.event(sub, 'plan_upgraded', sub.status, sub.status, {
          fromPlan: sub.planId,
          fromInterval: sub.billingInterval,
          toPlan: target.id,
          toInterval: interval,
          invoiceId: invoice.id,
          netCents: quote.netCents,
        });
        return u;
      })();

      return { subscription: this.view(updated), quote, invoice: this.invoices.getWithDetails(invoice.id, userId) };
    });
  }

  async cancelScheduledChange(userId: string, id: string): Promise<SubscriptionView> {
    return this.lock.run(`user:${userId}`, async () => {
      const sub = this.subscriptions.getForUser(id, userId);
      if (!sub.pendingPlanId) throw conflict('no_scheduled_change', 'There is no scheduled plan change.');
      const nowIso = this.clock.now().toISOString();
      const updated = this.db.transaction(() => {
        const u = this.subscriptions.update(sub, { pendingPlanId: null, pendingInterval: null }, nowIso);
        this.event(sub, 'scheduled_change_canceled', sub.status, sub.status, { toPlan: sub.pendingPlanId });
        return u;
      })();
      return this.view(updated);
    });
  }

  async cancel(userId: string, id: string, mode: 'immediate' | 'period_end'): Promise<SubscriptionView> {
    return this.lock.run(`user:${userId}`, async () => {
      const sub = this.subscriptions.getForUser(id, userId);
      if (sub.status === 'canceled') throw conflict('already_canceled', 'Subscription is already cancelled.');
      const nowIso = this.clock.now().toISOString();

      if (mode === 'immediate') {
        const updated = this.db.transaction(() => {
          const open = this.invoices.findOpenBySubscription(sub.id);
          if (open) this.invoices.update(open.id, { status: 'void', nextPaymentAttemptAt: null });
          const u = this.subscriptions.update(
            sub,
            {
              status: 'canceled',
              canceledAt: nowIso,
              endedAt: nowIso,
              cancellationReason: 'requested_immediate',
              cancelAtPeriodEnd: false,
              pendingPlanId: null,
              pendingInterval: null,
            },
            nowIso,
          );
          this.event(sub, 'subscription_canceled', sub.status, 'canceled', {
            reason: 'requested_immediate',
            voidedInvoiceId: open?.id ?? null,
          });
          return u;
        })();
        return this.view(updated);
      }

      if (sub.status === 'past_due') {
        throw conflict('subscription_past_due', 'A past-due subscription can only be cancelled immediately.');
      }
      if (sub.cancelAtPeriodEnd) return this.view(sub); // already scheduled: idempotent
      const updated = this.db.transaction(() => {
        const u = this.subscriptions.update(
          sub,
          {
            cancelAtPeriodEnd: true,
            canceledAt: nowIso,
            cancellationReason: 'requested_period_end',
            pendingPlanId: null,
            pendingInterval: null,
          },
          nowIso,
        );
        this.event(sub, 'cancellation_scheduled', sub.status, sub.status, { effectiveAt: sub.currentPeriodEnd });
        return u;
      })();
      return this.view(updated);
    });
  }

  /** Undo a scheduled (period-end) cancellation. */
  async reactivate(userId: string, id: string): Promise<SubscriptionView> {
    return this.lock.run(`user:${userId}`, async () => {
      const sub = this.subscriptions.getForUser(id, userId);
      if (sub.status !== 'active' || !sub.cancelAtPeriodEnd) {
        throw conflict('not_pending_cancellation', 'Only an active subscription scheduled to cancel can be resumed.');
      }
      const nowIso = this.clock.now().toISOString();
      const updated = this.db.transaction(() => {
        const u = this.subscriptions.update(
          sub,
          { cancelAtPeriodEnd: false, canceledAt: null, cancellationReason: null },
          nowIso,
        );
        this.event(sub, 'cancellation_withdrawn', sub.status, sub.status, {});
        return u;
      })();
      return this.view(updated);
    });
  }

  /**
   * Replaces the default card. If the subscription is past due, the open invoice is retried
   * immediately with the new card.
   */
  async updatePaymentMethod(
    userId: string,
    card: CardDetails,
  ): Promise<{ paymentMethod: PaymentMethod; subscription: SubscriptionView | null; retry: { attempted: boolean; recovered: boolean; failureMessage?: string } }> {
    return this.lock.run(`user:${userId}`, async () => {
      const paymentMethod = await this.saveCard(userId, card);
      const live = this.subscriptions.findLiveByUser(userId);
      let retry: { attempted: boolean; recovered: boolean; failureMessage?: string } = { attempted: false, recovered: false };
      if (live?.status === 'past_due') {
        retry = { attempted: true, ...(await this.billing.retryPastDueNow(live)) };
      }
      return { paymentMethod, subscription: this.getCurrent(userId), retry };
    });
  }

  // ── helpers ─────────────────────────────────────────────────────────────────────────

  private assertChangeable(sub: Subscription): void {
    if (sub.status === 'canceled') throw conflict('subscription_canceled', 'This subscription is cancelled.');
    if (sub.status === 'past_due') {
      throw conflict('subscription_past_due', 'Settle the outstanding invoice (update your card) before changing plans.');
    }
    if (sub.cancelAtPeriodEnd) {
      throw conflict('cancellation_scheduled', 'This subscription is scheduled to cancel. Resume it before changing plans.');
    }
    if (new Date(sub.currentPeriodEnd) <= this.clock.now()) {
      throw conflict('renewal_due', 'A renewal is due for this subscription. Run billing first.');
    }
  }

  private quote(sub: Subscription, target: Plan, interval: BillingInterval, now: Date): PlanChangeQuote {
    const current = this.plans.get(sub.planId);
    const kind = classifyPlanChange({ plan: current, interval: sub.billingInterval }, { plan: target, interval });
    if (kind === 'none') throw badRequest('no_change', 'You are already on this plan.');

    if (kind === 'downgrade') {
      return {
        kind,
        effective: 'period_end',
        effectiveAt: sub.currentPeriodEnd,
        targetPlanId: target.id,
        targetInterval: interval,
        resetsBillingCycle: interval !== sub.billingInterval,
        newPeriodStart: null,
        newPeriodEnd: null,
        lines: [],
        netCents: 0,
        creditAppliedCents: 0,
        amountDueNowCents: 0,
        creditToBalanceCents: 0,
      };
    }

    const resetsCycle = interval !== sub.billingInterval;
    const newPeriodEnd = resetsCycle ? addInterval(now, interval) : new Date(sub.currentPeriodEnd);
    const proration = calculateProration({
      oldPriceCents: planPrice(current, sub.billingInterval),
      newPriceCents: planPrice(target, interval),
      oldLabel: planLabel(current, sub.billingInterval),
      newLabel: planLabel(target, interval),
      periodStart: new Date(sub.currentPeriodStart),
      periodEnd: new Date(sub.currentPeriodEnd),
      changeAt: now,
      resetsCycle,
      newPeriodEnd,
    });
    const net = proration.netCents;
    const creditApplied = net > 0 ? Math.min(this.users.get(sub.userId).creditBalanceCents, net) : 0;
    return {
      kind,
      effective: 'immediate',
      effectiveAt: now.toISOString(),
      targetPlanId: target.id,
      targetInterval: interval,
      resetsBillingCycle: resetsCycle,
      newPeriodStart: resetsCycle ? now.toISOString() : sub.currentPeriodStart,
      newPeriodEnd: newPeriodEnd.toISOString(),
      lines: proration.lines,
      netCents: net,
      creditAppliedCents: creditApplied,
      amountDueNowCents: Math.max(0, net - creditApplied),
      creditToBalanceCents: net < 0 ? -net : 0,
    };
  }

  private async saveCard(userId: string, card: CardDetails): Promise<PaymentMethod> {
    let tokenized;
    try {
      tokenized = await this.gateway.tokenizeCard(card);
    } catch (err) {
      if (err instanceof GatewayError) throw badRequest(err.code, err.message);
      throw err;
    }
    return this.db.transaction(() =>
      this.paymentMethods.insertAsDefault({
        id: newId('pm'),
        userId,
        gatewayToken: tokenized.token,
        brand: tokenized.brand,
        last4: tokenized.last4,
        expMonth: tokenized.expMonth,
        expYear: tokenized.expYear,
        createdAt: this.clock.now().toISOString(),
      }),
    )();
  }

  private view(sub: Subscription): SubscriptionView {
    const plan = this.plans.get(sub.planId);
    const pendingPlan = sub.pendingPlanId ? this.plans.get(sub.pendingPlanId) : null;
    let upcomingRenewal: SubscriptionView['upcomingRenewal'] = null;
    if (sub.status === 'active' && !sub.cancelAtPeriodEnd) {
      const nextPlan = pendingPlan ?? plan;
      const nextInterval = sub.pendingInterval ?? sub.billingInterval;
      upcomingRenewal = {
        at: sub.currentPeriodEnd,
        amountCents: planPrice(nextPlan, nextInterval),
        description: planLabel(nextPlan, nextInterval),
      };
    }
    return {
      ...sub,
      plan,
      pendingPlan,
      openInvoice: sub.status === 'past_due' ? this.invoices.findOpenBySubscription(sub.id) : null,
      upcomingRenewal,
    };
  }

  private event(
    sub: Subscription,
    type: string,
    from: Subscription['status'] | null,
    to: Subscription['status'] | null,
    data: Record<string, unknown>,
  ): void {
    this.events.record({
      subscriptionId: sub.id,
      type,
      fromStatus: from,
      toStatus: to,
      data,
      createdAt: this.clock.now().toISOString(),
    });
  }
}
