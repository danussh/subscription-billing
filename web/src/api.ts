import type {
  BillingEvent,
  BillingInterval,
  CardInput,
  InvoiceWithDetails,
  Me,
  Plan,
  PlanChangeQuote,
  Subscription,
} from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown, idempotent = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  // Every mutating request carries a fresh Idempotency-Key, so a network retry of the same
  // request can never double-charge.
  if (idempotent) headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, json?.error?.code ?? 'error', json?.error?.message ?? res.statusText);
  }
  return json as T;
}

export const api = {
  plans: () => call<{ data: Plan[] }>('GET', '/plans').then((r) => r.data),
  me: () => call<Me>('GET', '/me'),
  subscription: () => call<{ data: Subscription | null }>('GET', '/subscription').then((r) => r.data),
  invoices: () => call<{ data: InvoiceWithDetails[] }>('GET', '/invoices').then((r) => r.data),

  subscribe: (planId: string, interval: BillingInterval, card: CardInput) =>
    call<{ subscription: Subscription; invoice: InvoiceWithDetails }>(
      'POST',
      '/subscriptions',
      { planId, interval, card },
      true,
    ),
  previewChange: (id: string, planId: string, interval: BillingInterval) =>
    call<{ data: PlanChangeQuote }>(
      'GET',
      `/subscriptions/${id}/change-plan/preview?planId=${planId}&interval=${interval}`,
    ).then((r) => r.data),
  changePlan: (id: string, planId: string, interval: BillingInterval) =>
    call<{ subscription: Subscription; quote: PlanChangeQuote }>(
      'POST',
      `/subscriptions/${id}/change-plan`,
      { planId, interval },
      true,
    ),
  cancelScheduledChange: (id: string) => call('DELETE', `/subscriptions/${id}/scheduled-change`, undefined, true),
  cancel: (id: string, mode: 'immediate' | 'period_end') =>
    call('POST', `/subscriptions/${id}/cancel`, { mode }, true),
  reactivate: (id: string) => call('POST', `/subscriptions/${id}/reactivate`, undefined, true),
  updateCard: (card: CardInput) =>
    call<{ retry: { attempted: boolean; recovered: boolean; failureMessage?: string } }>(
      'PUT',
      '/payment-method',
      { card },
      true,
    ),

  simulateCycle: () => call<{ now: string; events: BillingEvent[] }>('POST', '/billing/simulate-cycle'),
  advanceClock: (days: number) => call<{ now: string; events: BillingEvent[] }>('POST', '/billing/advance-clock', { days }),
  reset: () => call('POST', '/dev/reset'),
};
