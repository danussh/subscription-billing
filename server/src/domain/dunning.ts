import { DAY_MS } from '../lib/clock.js';

/**
 * Retry policy for failed renewals.
 *
 * Attempt 1 happens at renewal time. If it fails, the subscription becomes PAST_DUE and
 * retries are scheduled at fixed offsets from that first failure. When the last retry fails
 * the invoice is marked failed and the subscription is cancelled.
 *
 *   attempt 1: T (renewal)   attempt 2: T+1d   attempt 3: T+3d   attempt 4: T+7d → cancel
 */
export const RETRY_SCHEDULE_DAYS: readonly number[] = [1, 3, 7];

export const MAX_PAYMENT_ATTEMPTS = RETRY_SCHEDULE_DAYS.length + 1;

/**
 * @param firstFailureAt when attempt 1 failed
 * @param attemptsMade   number of attempts made so far (≥ 1)
 * @returns when to try next, or null if retries are exhausted
 */
export function nextRetryAt(firstFailureAt: Date, attemptsMade: number): Date | null {
  const offsetDays = RETRY_SCHEDULE_DAYS[attemptsMade - 1];
  if (offsetDays === undefined) return null;
  return new Date(firstFailureAt.getTime() + offsetDays * DAY_MS);
}
