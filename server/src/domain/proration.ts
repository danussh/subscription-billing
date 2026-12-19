import { formatDate } from './format.js';
import { roundCents } from './money.js';

/**
 * Proration for an immediate (upgrade) plan change.
 *
 *   f = (periodEnd − changeAt) / (periodEnd − periodStart)        remaining fraction, in [0, 1]
 *
 *   Same billing interval (cycle anchor is kept):
 *     credit = round(oldPrice × f)        "unused time on old plan"
 *     charge = round(newPrice × f)        "remaining time on new plan"
 *     net    = charge − credit
 *
 *   Billing interval changes (e.g. monthly → yearly; a new cycle starts now):
 *     credit = round(oldPrice × f)
 *     charge = newPrice                   full price of the new, freshly started period
 *     net    = charge − credit
 *
 *   net > 0 → charged immediately.  net < 0 → added to the customer's credit balance and
 *   applied to future invoices.
 *
 * Each line is rounded to whole cents independently so that the invoice lines always sum
 * exactly to the invoice total.
 */
export interface ProrationInput {
  oldPriceCents: number;
  newPriceCents: number;
  oldLabel: string;
  newLabel: string;
  periodStart: Date;
  periodEnd: Date;
  changeAt: Date;
  /** True when the billing interval changes, which restarts the cycle at `changeAt`. */
  resetsCycle: boolean;
  newPeriodEnd: Date;
}

export interface ProrationLine {
  description: string;
  amountCents: number;
  periodStart: string;
  periodEnd: string;
}

export interface ProrationResult {
  remainingFraction: number;
  lines: ProrationLine[];
  netCents: number;
}

export function remainingFraction(periodStart: Date, periodEnd: Date, at: Date): number {
  const total = periodEnd.getTime() - periodStart.getTime();
  if (total <= 0) return 0;
  const remaining = periodEnd.getTime() - at.getTime();
  return Math.min(1, Math.max(0, remaining / total));
}

export function calculateProration(input: ProrationInput): ProrationResult {
  const f = remainingFraction(input.periodStart, input.periodEnd, input.changeAt);
  const credit = roundCents(input.oldPriceCents * f);
  const charge = input.resetsCycle ? input.newPriceCents : roundCents(input.newPriceCents * f);
  const changeAtIso = input.changeAt.toISOString();

  const lines: ProrationLine[] = [
    {
      description: `Unused time on ${input.oldLabel} after ${formatDate(input.changeAt)}`,
      amountCents: -credit,
      periodStart: changeAtIso,
      periodEnd: input.periodEnd.toISOString(),
    },
    {
      description: input.resetsCycle
        ? `${input.newLabel} · ${formatDate(input.changeAt)} – ${formatDate(input.newPeriodEnd)}`
        : `Remaining time on ${input.newLabel} after ${formatDate(input.changeAt)}`,
      amountCents: charge,
      periodStart: changeAtIso,
      periodEnd: input.newPeriodEnd.toISOString(),
    },
  ];

  return { remainingFraction: f, lines, netCents: charge - credit };
}
