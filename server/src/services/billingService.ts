import type { DB } from '../db/database.js';
import { nextPeriodEnd } from '../domain/billingPeriod.js';
import { nextRetryAt } from '../domain/dunning.js';
import { formatDate } from '../domain/format.js';
import { formatCents } from '../domain/money.js';
import { planLabel, planPrice, type Invoice, type Subscription, type SubscriptionStatus } from '../domain/types.js';
import { DAY_MS, type Clock } from '../lib/clock.js';
import { conflict } from '../lib/errors.js';
import type { KeyedMutex } from '../lib/mutex.js';
import type { InvoiceRepository } from '../repositories/invoiceRepository.js';
import type { SubscriptionEventRepository } from '../repositories/miscRepositories.js';
import type { PlanRepository } from '../repositories/planRepository.js';
import type { SubscriptionRepository } from '../repositories/subscriptionRepository.js';
import type { UserRepository } from '../repositories/userRepository.js';
import type { PaymentService } from './paymentService.js';

export interface BillingEvent {
  type: string;
  subscriptionId: string;
  invoiceId: string | null;
  at: string;
  message: string;
}

export interface BillingRunReport {
  now: string;
  events: BillingEvent[];
}

/** Safety valve for very large clock jumps (each pass handles one period per subscription). */
const MAX_PASSES = 500;

/**
 * Time-driven billing: renewals, period-end cancellations, dunning retries.
 * In production `runDue()` would be invoked by a scheduler (cron/queue worker); here it is
 * triggered by the simulation endpoints after moving the simulated clock.
 */
export class BillingService {
  constructor(
    private readonly db: DB,
    private readonly subscriptions: SubscriptionRepository,
    private readonly invoices: InvoiceRepository,
    private readonly plans: PlanRepository,
    private readonly users: UserRepository,
    private readonly events: SubscriptionEventRepository,
    private readonly payments: PaymentService,
    private readonly clock: Clock,
    private readonly lock: KeyedMutex,
  ) {}

  /** Processes everything that is due at the current (simulated) time. Safe to run repeatedly. */
  async runDue(): Promise<BillingRunReport> {
    const report: BillingEvent[] = [];
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const nowIso = this.clock.now().toISOString();
      const dueSubs = this.subscriptions.findDueForRenewal(nowIso);
      const dueInvoices = this.invoices.findDueForRetry(nowIso);
      if (dueSubs.length === 0 && dueInvoices.length === 0) break;

      for (const sub of dueSubs) {
        await this.lock.run(`user:${sub.userId}`, () => this.renew(sub.id, report));
      }
      for (const inv of dueInvoices) {
        await this.lock.run(`user:${inv.userId}`, () => this.retryScheduled(inv.id, report));
      }
    }
    return { now: this.clock.now().toISOString(), events: report };
  }

  /**
   * "Simulate billing cycle": jumps the clock to the user's next billing event (period end
   * for an active subscription, next retry for a past-due one) and processes it.
   */
  async simulateNextCycle(userId: string): Promise<BillingRunReport> {
    const sub = this.subscriptions.findLiveByUser(userId);
    if (!sub) throw conflict('no_live_subscription', 'There is no active or past-due subscription to bill.');
    let target: string | null = sub.currentPeriodEnd;
    if (sub.status === 'past_due') {
      target = this.invoices.findOpenBySubscription(sub.id)?.nextPaymentAttemptAt ?? null;
    }
    if (target) this.clock.advanceTo(new Date(target));
    return this.runDue();
  }

  async advanceClock(days: number): Promise<BillingRunReport> {
    this.clock.advanceBy(days * DAY_MS);
    return this.runDue();
  }

  /**
   * Customer-initiated retry of a past-due subscription's open invoice (e.g. after updating
   * their card). Must be called while holding the user's lock. Does not consume the
   * automatic retry budget and leaves the dunning schedule unchanged if it fails.
   */
  async retryPastDueNow(sub: Subscription): Promise<{ recovered: boolean; failureMessage?: string }> {
    if (sub.status !== 'past_due') return { recovered: false };
    const invoice = this.invoices.findOpenBySubscription(sub.id);
    if (!invoice) return { recovered: false };
    const result = await this.payments.collect(invoice.id, 'manual');
    if (result.paid) {
      this.recover(sub, result.invoice, []);
      return { recovered: true };
    }
    this.record(sub, 'payment_retry_failed', sub.status, sub.status, [], {
      invoiceId: invoice.id,
      trigger: 'manual',
      failureCode: result.failureCode,
      message: `Manual retry of invoice #${invoice.number} failed: ${result.failureMessage}`,
    });
    return { recovered: false, failureMessage: result.failureMessage };
  }

  // ── internals (caller holds the user lock) ──────────────────────────────────────────

  private async renew(subscriptionId: string, report: BillingEvent[]): Promise<void> {
    let sub = this.subscriptions.findById(subscriptionId);
    const now = this.clock.now();
    if (!sub || sub.status !== 'active' || new Date(sub.currentPeriodEnd) > now) return;

    if (sub.cancelAtPeriodEnd) {
      this.db.transaction(() => {
        this.subscriptions.update(sub!, { status: 'canceled', endedAt: sub!.currentPeriodEnd }, now.toISOString());
        this.record(sub!, 'subscription_canceled', 'active', 'canceled', report, {
          reason: 'requested_period_end',
          message: `Subscription ended at period end (${formatDate(sub!.currentPeriodEnd)})`,
        });
      })();
      return;
    }

    if (sub.pendingPlanId && sub.pendingInterval) {
      sub = this.applyScheduledChange(sub, report);
    }

    const plan = this.plans.get(sub.planId);
    const label = planLabel(plan, sub.billingInterval);
    const periodStart = new Date(sub.currentPeriodEnd);
    const periodEnd = nextPeriodEnd(new Date(sub.billingCycleAnchor), periodStart, sub.billingInterval);
    const price = planPrice(plan, sub.billingInterval);

    // Exactly-once invoice per (subscription, period): if a previous run crashed after creating
    // it, we pick the same invoice back up instead of creating a second one.
    const dedupeKey = `cycle:${sub.id}:${periodStart.toISOString()}`;
    const invoice =
      this.invoices.findByDedupeKey(dedupeKey) ??
      this.db.transaction(() =>
        this.invoices.create({
          userId: sub!.userId,
          subscriptionId: sub!.id,
          billingReason: 'subscription_cycle',
          status: 'open',
          description: `Renewal: ${label}`,
          creditAppliedCents: Math.min(this.users.get(sub!.userId).creditBalanceCents, price),
          periodStart: periodStart.toISOString(),
          periodEnd: periodEnd.toISOString(),
          dedupeKey,
          createdAt: now.toISOString(),
          lines: [
            {
              description: `${label} · ${formatDate(periodStart)} – ${formatDate(periodEnd)}`,
              amountCents: price,
              periodStart: periodStart.toISOString(),
              periodEnd: periodEnd.toISOString(),
            },
          ],
        }),
      )();

    const result = await this.payments.collect(invoice.id, 'initial');
    const current = sub;
    this.db.transaction(() => {
      if (result.paid) {
        this.subscriptions.update(
          current,
          { currentPeriodStart: periodStart.toISOString(), currentPeriodEnd: periodEnd.toISOString() },
          now.toISOString(),
        );
        this.record(current, 'subscription_renewed', 'active', 'active', report, {
          invoiceId: invoice.id,
          message: `Renewed ${label} until ${formatDate(periodEnd)} — charged ${formatCents(result.invoice.amountDueCents)}`,
        });
        return;
      }
      const retryAt = nextRetryAt(now, 1);
      this.invoices.update(invoice.id, { nextPaymentAttemptAt: retryAt?.toISOString() ?? null });
      this.subscriptions.update(current, { status: 'past_due' }, now.toISOString());
      this.record(current, 'payment_failed', 'active', 'past_due', report, {
        invoiceId: invoice.id,
        failureCode: result.failureCode,
        nextRetryAt: retryAt?.toISOString() ?? null,
        message: `Renewal payment failed (${result.failureMessage}). Subscription is past due; next retry ${
          retryAt ? formatDate(retryAt) : 'none'
        }`,
      });
    })();
  }

  private async retryScheduled(invoiceId: string, report: BillingEvent[]): Promise<void> {
    const invoice = this.invoices.get(invoiceId);
    const now = this.clock.now();
    if (invoice.status !== 'open' || !invoice.nextPaymentAttemptAt || new Date(invoice.nextPaymentAttemptAt) > now) {
      return;
    }
    const sub = invoice.subscriptionId ? this.subscriptions.findById(invoice.subscriptionId) : null;
    if (!sub || sub.status !== 'past_due') return;

    const result = await this.payments.collect(invoice.id, 'scheduled_retry');
    if (result.paid) {
      this.recover(sub, result.invoice, report);
      return;
    }

    // Retry budget counts automatic attempts only; customer-triggered (manual) retries are free.
    const automatic = this.invoices.listAttempts(invoice.id).filter((a) => a.trigger !== 'manual');
    const firstFailureAt = new Date(automatic[0]!.createdAt);
    const retryAt = nextRetryAt(firstFailureAt, automatic.length);

    this.db.transaction(() => {
      if (retryAt) {
        this.invoices.update(invoice.id, { nextPaymentAttemptAt: retryAt.toISOString() });
        this.record(sub, 'payment_retry_failed', 'past_due', 'past_due', report, {
          invoiceId: invoice.id,
          attempt: automatic.length,
          failureCode: result.failureCode,
          nextRetryAt: retryAt.toISOString(),
          message: `Retry #${automatic.length - 1} failed (${result.failureMessage}). Next retry ${formatDate(retryAt)}`,
        });
        return;
      }
      this.invoices.update(invoice.id, { status: 'failed', nextPaymentAttemptAt: null });
      this.subscriptions.update(
        sub,
        {
          status: 'canceled',
          canceledAt: now.toISOString(),
          endedAt: now.toISOString(),
          cancellationReason: 'payment_failed',
          cancelAtPeriodEnd: false,
          pendingPlanId: null,
          pendingInterval: null,
        },
        now.toISOString(),
      );
      this.record(sub, 'subscription_canceled', 'past_due', 'canceled', report, {
        invoiceId: invoice.id,
        reason: 'payment_failed',
        message: `All ${automatic.length} payment attempts failed. Subscription cancelled.`,
      });
    })();
  }

  /** Past-due → active. The recovered period is the one the invoice was for (no free days). */
  private recover(sub: Subscription, invoice: Invoice, report: BillingEvent[]): void {
    const nowIso = this.clock.now().toISOString();
    this.db.transaction(() => {
      this.subscriptions.update(
        sub,
        { status: 'active', currentPeriodStart: invoice.periodStart!, currentPeriodEnd: invoice.periodEnd! },
        nowIso,
      );
      this.record(sub, 'payment_recovered', 'past_due', 'active', report, {
        invoiceId: invoice.id,
        message: `Payment of ${formatCents(invoice.amountDueCents)} recovered. Active until ${formatDate(invoice.periodEnd!)}`,
      });
    })();
  }

  private applyScheduledChange(sub: Subscription, report: BillingEvent[]): Subscription {
    const from = planLabel(this.plans.get(sub.planId), sub.billingInterval);
    const toPlan = this.plans.get(sub.pendingPlanId!);
    const to = planLabel(toPlan, sub.pendingInterval!);
    const intervalChanged = sub.pendingInterval !== sub.billingInterval;
    const updated = this.subscriptions.update(
      sub,
      {
        planId: sub.pendingPlanId!,
        billingInterval: sub.pendingInterval!,
        pendingPlanId: null,
        pendingInterval: null,
        // A new interval starts a new cycle at the boundary where it takes effect.
        ...(intervalChanged ? { billingCycleAnchor: sub.currentPeriodEnd } : {}),
      },
      this.clock.now().toISOString(),
    );
    this.record(sub, 'scheduled_change_applied', 'active', 'active', report, {
      fromPlan: sub.planId,
      toPlan: toPlan.id,
      message: `Scheduled downgrade applied: ${from} → ${to}`,
    });
    return updated;
  }

  private record(
    sub: Subscription,
    type: string,
    from: SubscriptionStatus | null,
    to: SubscriptionStatus | null,
    report: BillingEvent[],
    data: Record<string, unknown> & { message: string; invoiceId?: string },
  ): void {
    const at = this.clock.now().toISOString();
    this.events.record({ subscriptionId: sub.id, type, fromStatus: from, toStatus: to, data, createdAt: at });
    report.push({ type, subscriptionId: sub.id, invoiceId: data.invoiceId ?? null, at, message: data.message });
  }
}
