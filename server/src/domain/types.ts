export type BillingInterval = 'month' | 'year';
export const BILLING_INTERVALS: readonly BillingInterval[] = ['month', 'year'];

export type SubscriptionStatus = 'active' | 'past_due' | 'canceled';

export type InvoiceStatus =
  | 'open' // unpaid, payment retries scheduled (dunning)
  | 'paid' // collected (or fully covered by account credit)
  | 'failed' // terminal: checkout/upgrade decline, or dunning exhausted
  | 'void' // abandoned, e.g. subscription cancelled while invoice was open
  | 'credited'; // net-negative proration; amount added to the customer's credit balance

export type BillingReason = 'subscription_create' | 'subscription_cycle' | 'subscription_update';

/** initial = first charge of an invoice; scheduled_retry = dunning; manual = card updated by customer. */
export type PaymentTrigger = 'initial' | 'scheduled_retry' | 'manual';

export type CancellationReason = 'requested_immediate' | 'requested_period_end' | 'payment_failed';

export interface User {
  id: string;
  email: string;
  name: string;
  creditBalanceCents: number;
  createdAt: string;
}

export interface Plan {
  id: string;
  name: string;
  tier: number;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  projectLimit: number | null; // null = unlimited
  features: string[];
}

export interface PaymentMethod {
  id: string;
  userId: string;
  gatewayToken: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  isDefault: boolean;
  createdAt: string;
}

export interface Subscription {
  id: string;
  userId: string;
  planId: string;
  billingInterval: BillingInterval;
  status: SubscriptionStatus;
  billingCycleAnchor: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  pendingPlanId: string | null;
  pendingInterval: BillingInterval | null;
  canceledAt: string | null;
  endedAt: string | null;
  cancellationReason: CancellationReason | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceLine {
  id: string;
  invoiceId: string;
  description: string;
  amountCents: number;
  periodStart: string | null;
  periodEnd: string | null;
}

export interface PaymentAttempt {
  id: string;
  invoiceId: string;
  attemptNumber: number;
  amountCents: number;
  paymentMethodId: string | null;
  idempotencyKey: string;
  trigger: PaymentTrigger;
  status: 'pending' | 'succeeded' | 'failed';
  gatewayChargeId: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  createdAt: string;
}

export interface Invoice {
  id: string;
  number: number;
  userId: string;
  subscriptionId: string | null;
  billingReason: BillingReason;
  status: InvoiceStatus;
  description: string;
  currency: string;
  subtotalCents: number;
  creditAppliedCents: number;
  amountDueCents: number;
  periodStart: string | null;
  periodEnd: string | null;
  attemptCount: number;
  nextPaymentAttemptAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface InvoiceWithDetails extends Invoice {
  lines: InvoiceLine[];
  attempts: PaymentAttempt[];
}

export function planPrice(plan: Plan, interval: BillingInterval): number {
  return interval === 'month' ? plan.monthlyPriceCents : plan.yearlyPriceCents;
}

export function planLabel(plan: Plan, interval: BillingInterval): string {
  return `${plan.name} (${interval === 'month' ? 'monthly' : 'yearly'})`;
}
