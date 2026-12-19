import { useState } from 'react';
import { api } from '../api';
import { date, dateTime, daysBetween, money, plural } from '../format';
import type { BillingEvent, Subscription } from '../types';
import { Dialog } from './Dialog';
import { Icon } from './Icon';

interface Props {
  now: string | null;
  subscription: Subscription | null;
  creditCents: number;
  log: BillingEvent[];
  onEvents: (events: BillingEvent[]) => void;
  onRefresh: () => Promise<unknown>;
  onReset: () => Promise<unknown>;
}

/** What the next simulated cycle will do, in the customer's terms. */
function nextEvent(sub: Subscription, creditCents: number): { title: string; at: string } | null {
  if (sub.status === 'past_due') {
    const invoice = sub.openInvoice;
    if (!invoice?.nextPaymentAttemptAt) return null;
    return { title: `Retry the failed ${money(invoice.amountDueCents)} payment`, at: invoice.nextPaymentAttemptAt };
  }
  if (sub.cancelAtPeriodEnd) return { title: 'End the subscription', at: sub.currentPeriodEnd };
  if (!sub.upcomingRenewal) return null;
  const { amountCents, description, at } = sub.upcomingRenewal;
  const charge = Math.max(0, amountCents - creditCents);
  return { title: `Renew ${description} and charge ${money(charge)}`, at };
}

/**
 * Drives the simulated clock. "Simulate billing cycle" jumps to the next billing event
 * (period end, or the next dunning retry when past due) and runs the billing engine.
 */
export function BillingSimulator({ now, subscription, creditCents, log, onEvents, onRefresh, onReset }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const bill = (fn: () => Promise<{ now: string; events: BillingEvent[] }>) =>
    run(async () => {
      const r = await fn();
      onEvents(
        r.events.length
          ? r.events
          : [{ type: 'noop', message: `Moved to ${date(r.now)}. No billing was due.`, at: r.now }],
      );
    });

  const next = subscription && nextEvent(subscription, creditCents);

  return (
    <div className="panel simulator">
      <h3>Billing simulator</h3>
      <div className="clock">
        <span>Simulated time</span>
        <strong>{now ? dateTime(now) : '—'}</strong>
      </div>

      {next && now ? (
        <div className="next-event">
          <span>Next billing event, {date(next.at)}</span>
          <strong>{next.title}</strong>
        </div>
      ) : (
        <p className="muted">Subscribe to a plan first. Then you can move time forward here to see renewals and retries.</p>
      )}

      <button className="primary block" disabled={busy || !subscription} onClick={() => bill(api.simulateCycle)}>
        <Icon name="play" /> {busy ? 'Running…' : 'Simulate billing cycle'}
      </button>
      {next && now && (
        <p className="muted center">
          {daysBetween(now, next.at) > 0
            ? `Skips ahead ${plural(daysBetween(now, next.at), 'day')} and runs billing`
            : 'Due now. Runs billing'}
        </p>
      )}

      <div className="row">
        {[1, 7, 30].map((days) => (
          <button key={days} disabled={busy || !subscription} onClick={() => bill(() => api.advanceClock(days))}>
            +{plural(days, 'day')}
          </button>
        ))}
      </div>
      {error && <div className="inline-error" role="alert">{error}</div>}

      <h4>Event log</h4>
      {log.length === 0 ? (
        <p className="muted">Renewals, failed payments and cancellations will be listed here.</p>
      ) : (
        <ul className="log" aria-live="polite">
          {log.map((e, i) => (
            <li key={i} className={`log-${e.type}`}>
              <time>{dateTime(e.at)}</time>
              {e.message}
            </li>
          ))}
        </ul>
      )}
      <button className="link danger-link" disabled={busy} onClick={() => setConfirmingReset(true)}>
        Reset demo data
      </button>

      {confirmingReset && (
        <Dialog title="Reset demo data?" onClose={() => setConfirmingReset(false)}>
          <p>This deletes the subscription, card and invoices, and sets the clock back to today.</p>
          <div className="actions">
            <button onClick={() => setConfirmingReset(false)}>Keep data</button>
            <button
              className="danger-solid"
              onClick={() => {
                setConfirmingReset(false);
                run(async () => {
                  await api.reset();
                  await onReset();
                });
              }}
            >
              Reset demo data
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
