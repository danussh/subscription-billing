// Mirrors the API's JSON shapes (see server/src/domain/types.ts).
export type BillingInterval = 'month' | 'year';
export type SubscriptionStatus = 'active' | 'past_due' | 'canceled';
export type InvoiceStatus = 'open' | 'paid' | 'failed' | 'void' | 'credited';

export interface Plan {
  id: string;
  name: string;
  tier: number;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  projectLimit: number | null;
  features: string[];
}

export interface Invoice {
  id: string;
  number: number;
  subscriptionId: string | null;
  billingReason: 'subscription_create' | 'subscription_cycle' | 'subscription_update';
  status: InvoiceStatus;
  description: string;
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
  lines: Array<{ id: string; description: string; amountCents: number }>;
  attempts: Array<{
    id: string;
    attemptNumber: number;
    amountCents: number;
    trigger: 'initial' | 'scheduled_retry' | 'manual';
    status: 'pending' | 'succeeded' | 'failed';
    failureCode: string | null;
    failureMessage: string | null;
    createdAt: string;
  }>;
}

export interface Subscription {
  id: string;
  planId: string;
  billingInterval: BillingInterval;
  status: SubscriptionStatus;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  pendingPlanId: string | null;
  pendingInterval: BillingInterval | null;
  canceledAt: string | null;
  endedAt: string | null;
  cancellationReason: string | null;
  createdAt: string;
  plan: Plan;
  pendingPlan: Plan | null;
  openInvoice: Invoice | null;
  upcomingRenewal: { at: string; amountCents: number; description: string } | null;
}

export interface Me {
  user: { id: string; name: string; email: string; creditBalanceCents: number };
  paymentMethod: { id: string; brand: string; last4: string; expMonth: number; expYear: number } | null;
  now: string;
  testCards: Record<string, string>;
}

export interface PlanChangeQuote {
  kind: 'upgrade' | 'downgrade';
  effective: 'immediate' | 'period_end';
  effectiveAt: string;
  resetsBillingCycle: boolean;
  newPeriodEnd: string | null;
  lines: Array<{ description: string; amountCents: number }>;
  netCents: number;
  creditAppliedCents: number;
  amountDueNowCents: number;
  creditToBalanceCents: number;
}

export interface BillingEvent {
  type: string;
  message: string;
  at: string;
}

export interface CardInput {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
}
