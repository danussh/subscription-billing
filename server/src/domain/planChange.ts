import type { BillingInterval, Plan } from './types.js';

export type PlanChangeKind = 'upgrade' | 'downgrade' | 'none';

/**
 * Upgrade vs downgrade is decided by plan tier; for the same tier, moving to a longer
 * commitment (monthly → yearly) is an upgrade and the reverse is a downgrade.
 *
 * Policy (see DECISIONS.md):
 *   upgrade   → applied immediately, prorated
 *   downgrade → scheduled for the end of the current billing period, no proration
 */
export function classifyPlanChange(
  current: { plan: Plan; interval: BillingInterval },
  target: { plan: Plan; interval: BillingInterval },
): PlanChangeKind {
  if (current.plan.id === target.plan.id && current.interval === target.interval) return 'none';
  if (target.plan.tier > current.plan.tier) return 'upgrade';
  if (target.plan.tier < current.plan.tier) return 'downgrade';
  return target.interval === 'year' ? 'upgrade' : 'downgrade';
}
