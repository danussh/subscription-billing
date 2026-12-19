import { conflict } from '../lib/errors.js';
import type { SubscriptionStatus } from './types.js';

/**
 *            ┌──────── renewal / upgrade ───────┐
 *            ▼                                  │
 *   (checkout ok) ──► ACTIVE ───────────────────┘
 *                     │   ▲
 *     renewal fails   │   │ retry succeeds / card updated
 *                     ▼   │
 *                   PAST_DUE ── retries exhausted ──► CANCELED
 *                     │                                 ▲
 *                     └─────── cancel immediately ──────┤
 *   ACTIVE ── cancel immediately / period end reached with cancel_at_period_end ──┘
 *
 * CANCELED is terminal: resubscribing creates a new subscription.
 */
const ALLOWED: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  active: ['active', 'past_due', 'canceled'],
  past_due: ['active', 'past_due', 'canceled'],
  canceled: [],
};

export function canTransition(from: SubscriptionStatus, to: SubscriptionStatus): boolean {
  return ALLOWED[from].includes(to);
}

export function assertTransition(from: SubscriptionStatus, to: SubscriptionStatus): void {
  if (!canTransition(from, to)) {
    throw conflict('invalid_state_transition', `Subscription cannot move from ${from} to ${to}`);
  }
}
