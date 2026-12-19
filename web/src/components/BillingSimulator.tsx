import { useState } from 'react';
import { api } from '../api';
import { date, dateTime } from '../format';
import type { BillingEvent, Subscription } from '../types';

interface Props {
  now: string | null;
  subscription: Subscription | null;
  log: BillingEvent[];
  onEvents: (events: BillingEvent[]) => void;
  onRefresh: () => Promise<unknown>;
  onReset: () => Promise<unknown>;
}

/**
 * Drives the simulated clock. "Simulate billing cycle" jumps to the next billing event
 * (period end, or the next dunning retry when past due) and runs the billing engine.
 */
export function BillingSimulator({ now, subscription, log, onEvents, onRefresh, onReset }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<{ events: BillingEvent[] } | unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const r = (await fn()) as { events?: BillingEvent[] };
      if (r?.events) {
        onEvents(r.events.length ? r.events : [{ type: 'noop', message: 'Nothing was due.', at: new Date().toISOString() }]);
      }
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const next =
    subscription?.status === 'past_due'
      ? subscription.openInvoice?.nextPaymentAttemptAt
        ? `retry on ${date(subscription.openInvoice.nextPaymentAttemptAt)}`
        : null
      : subscription
        ? `${subscription.cancelAtPeriodEnd ? 'cancellation' : 'renewal'} on ${date(subscription.currentPeriodEnd)}`
        : null;

  return (
    <div className="panel simulator">
      <h3>Billing simulator</h3>
      <div className="label">Simulated time</div>
      <div className="clock">{now ? dateTime(now) : '—'}</div>
      {next && <div className="muted">Next event: {next}</div>}

      <button className="primary block" disabled={busy || !subscription} onClick={() => run(api.simulateCycle)}>
        ▶ Simulate billing cycle
      </button>
      <div className="row">
        <button disabled={busy} onClick={() => run(() => api.advanceClock(1))}>
          +1 day
        </button>
        <button disabled={busy} onClick={() => run(() => api.advanceClock(7))}>
          +7 days
        </button>
        <button disabled={busy} onClick={() => run(() => api.advanceClock(30))}>
          +30 days
        </button>
      </div>
      {error && <div className="inline-error">{error}</div>}

      <h4>Event log</h4>
      {log.length === 0 ? (
        <div className="muted">Billing events will appear here.</div>
      ) : (
        <ul className="log">
          {log.map((e, i) => (
            <li key={i} className={`log-${e.type}`}>
              <div className="muted">{dateTime(e.at)}</div>
              {e.message}
            </li>
          ))}
        </ul>
      )}
      <button
        className="link danger-link"
        disabled={busy}
        onClick={() => {
          if (confirm('Reset all data and the simulated clock?')) run(async () => { await api.reset(); await onReset(); });
        }}
      >
        Reset demo data
      </button>
    </div>
  );
}
