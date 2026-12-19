import type { BillingInterval, Plan } from './types';

export const money = (cents: number) =>
  `${cents < 0 ? '−' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export const date = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    : '—';

export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC';

export const price = (plan: Plan, interval: BillingInterval) =>
  interval === 'month' ? plan.monthlyPriceCents : plan.yearlyPriceCents;

export const intervalLabel = (i: BillingInterval) => (i === 'month' ? 'monthly' : 'yearly');

const DAY_MS = 86_400_000;

/** Whole days from one instant to another, rounded up and never negative. */
export const daysBetween = (from: string, to: string) =>
  Math.max(0, Math.ceil((new Date(to).getTime() - new Date(from).getTime()) / DAY_MS));

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
