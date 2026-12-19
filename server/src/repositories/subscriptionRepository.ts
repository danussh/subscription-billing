import type { DB } from '../db/database.js';
import { assertTransition } from '../domain/subscriptionStateMachine.js';
import type { BillingInterval, CancellationReason, Subscription, SubscriptionStatus } from '../domain/types.js';
import { AppError, notFound } from '../lib/errors.js';
import { buildSet } from './sql.js';

interface Row {
  id: string;
  user_id: string;
  plan_id: string;
  billing_interval: BillingInterval;
  status: SubscriptionStatus;
  billing_cycle_anchor: string;
  current_period_start: string;
  current_period_end: string;
  cancel_at_period_end: number;
  pending_plan_id: string | null;
  pending_interval: BillingInterval | null;
  canceled_at: string | null;
  ended_at: string | null;
  cancellation_reason: CancellationReason | null;
  version: number;
  created_at: string;
  updated_at: string;
}

const map = (r: Row): Subscription => ({
  id: r.id,
  userId: r.user_id,
  planId: r.plan_id,
  billingInterval: r.billing_interval,
  status: r.status,
  billingCycleAnchor: r.billing_cycle_anchor,
  currentPeriodStart: r.current_period_start,
  currentPeriodEnd: r.current_period_end,
  cancelAtPeriodEnd: r.cancel_at_period_end === 1,
  pendingPlanId: r.pending_plan_id,
  pendingInterval: r.pending_interval,
  canceledAt: r.canceled_at,
  endedAt: r.ended_at,
  cancellationReason: r.cancellation_reason,
  version: r.version,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export type SubscriptionPatch = Partial<
  Omit<Subscription, 'id' | 'userId' | 'version' | 'createdAt' | 'updatedAt'>
>;

export class SubscriptionRepository {
  constructor(private readonly db: DB) {}

  findById(id: string): Subscription | null {
    const row = this.db.prepare(`SELECT * FROM subscriptions WHERE id = ?`).get(id) as Row | undefined;
    return row ? map(row) : null;
  }

  getForUser(id: string, userId: string): Subscription {
    const sub = this.findById(id);
    if (!sub || sub.userId !== userId) throw notFound('Subscription');
    return sub;
  }

  findLiveByUser(userId: string): Subscription | null {
    const row = this.db
      .prepare(`SELECT * FROM subscriptions WHERE user_id = ? AND status <> 'canceled'`)
      .get(userId) as Row | undefined;
    return row ? map(row) : null;
  }

  /** The live subscription if any, otherwise the most recently created one. */
  findCurrentByUser(userId: string): Subscription | null {
    const row = this.db
      .prepare(
        `SELECT * FROM subscriptions WHERE user_id = ?
         ORDER BY (status <> 'canceled') DESC, created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(userId) as Row | undefined;
    return row ? map(row) : null;
  }

  findDueForRenewal(nowIso: string): Subscription[] {
    return (
      this.db
        .prepare(`SELECT * FROM subscriptions WHERE status = 'active' AND current_period_end <= ? ORDER BY current_period_end`)
        .all(nowIso) as Row[]
    ).map(map);
  }

  insert(sub: Omit<Subscription, 'version'>): Subscription {
    this.db
      .prepare(
        `INSERT INTO subscriptions (id, user_id, plan_id, billing_interval, status, billing_cycle_anchor,
           current_period_start, current_period_end, cancel_at_period_end, pending_plan_id, pending_interval,
           canceled_at, ended_at, cancellation_reason, version, created_at, updated_at)
         VALUES (@id, @userId, @planId, @billingInterval, @status, @billingCycleAnchor,
           @currentPeriodStart, @currentPeriodEnd, @cancelAtPeriodEnd, @pendingPlanId, @pendingInterval,
           @canceledAt, @endedAt, @cancellationReason, 0, @createdAt, @updatedAt)`,
      )
      .run({ ...sub, cancelAtPeriodEnd: sub.cancelAtPeriodEnd ? 1 : 0 });
    return { ...sub, version: 0 };
  }

  /**
   * Applies a patch with optimistic concurrency control and state-machine validation.
   * Fails if the row changed since `current` was read.
   */
  update(current: Subscription, patch: SubscriptionPatch, nowIso: string): Subscription {
    if (patch.status && patch.status !== current.status) assertTransition(current.status, patch.status);
    const { clause, values } = buildSet({ ...patch, updatedAt: nowIso });
    const result = this.db
      .prepare(`UPDATE subscriptions SET ${clause}, version = version + 1 WHERE id = ? AND version = ?`)
      .run(...values, current.id, current.version);
    if (result.changes !== 1) {
      throw new AppError(409, 'concurrent_modification', 'Subscription was modified concurrently, please retry.');
    }
    return this.findById(current.id)!;
  }
}
