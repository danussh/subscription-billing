import type { BillingInterval } from './types.js';

/**
 * Adds calendar months in UTC, clamping to the last day of the target month
 * (Jan 31 + 1 month = Feb 28/29), preserving the time of day.
 */
export function addMonthsClamped(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const targetYear = y + Math.floor(m / 12);
  const targetMonth = ((m % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const day = Math.min(date.getUTCDate(), lastDay);
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      day,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

export function monthsIn(interval: BillingInterval): number {
  return interval === 'month' ? 1 : 12;
}

export function addInterval(date: Date, interval: BillingInterval, count = 1): Date {
  return addMonthsClamped(date, monthsIn(interval) * count);
}

/**
 * Next period boundary after `currentPeriodEnd`, always computed from the billing-cycle
 * anchor rather than from the previous boundary. This prevents day drift:
 * anchor Jan 31 → Feb 28 → Mar 31 → Apr 30 (not Feb 28 → Mar 28 → Apr 28).
 */
export function nextPeriodEnd(anchor: Date, currentPeriodEnd: Date, interval: BillingInterval): Date {
  let k = 1;
  let candidate = addInterval(anchor, interval, k);
  while (candidate.getTime() <= currentPeriodEnd.getTime()) {
    k += 1;
    candidate = addInterval(anchor, interval, k);
  }
  return candidate;
}
