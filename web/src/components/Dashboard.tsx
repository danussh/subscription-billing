import { useState } from 'react';
import { api } from '../api';
import { date, intervalLabel, money } from '../format';
import type { BillingEvent, CardInput, Me, Subscription } from '../types';
import { CardForm } from './CardForm';
import { StatusBadge } from './StatusBadge';

interface Props {
  subscription: Subscription | null;
  me: Me | null;
  onRefresh: () => Promise<unknown>;
  onChangePlan: () => void;
  onEvents: (events: BillingEvent[]) => void;
}

export function Dashboard({ subscription: sub, me, onRefresh, onChangePlan, onEvents }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingCard, setEditingCard] = useState(false);

  const run = async (fn: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (success) setNotice(success);
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const updateCard = (card: CardInput) =>
    run(async () => {
      const r = await api.updateCard(card);
      setEditingCard(false);
      if (r.retry.attempted) {
        const message = r.retry.recovered
          ? 'Card updated. Outstanding invoice paid — subscription is active again.'
          : `Card updated, but the retry failed: ${r.retry.failureMessage}`;
        onEvents([{ type: 'manual_retry', message, at: new Date().toISOString() }]);
        setNotice(message);
      } else {
        setNotice('Card updated.');
      }
    });

  if (!sub) {
    return (
      <section>
        <h1>Subscription</h1>
        <div className="panel empty">
          You don’t have a subscription yet.
          <button className="primary" onClick={onChangePlan}>
            Browse plans
          </button>
        </div>
      </section>
    );
  }

  const live = sub.status !== 'canceled';
  const pm = me?.paymentMethod;

  return (
    <section>
      <div className="section-head">
        <h1>Subscription</h1>
        <StatusBadge status={sub.status} />
      </div>

      {error && <div className="banner error">{error}</div>}
      {notice && <div className="banner ok">{notice}</div>}

      {sub.status === 'past_due' && sub.openInvoice && (
        <div className="banner warn">
          <strong>Payment failed.</strong> Invoice #{sub.openInvoice.number} for {money(sub.openInvoice.amountDueCents)} is
          unpaid after {sub.openInvoice.attemptCount} attempt(s).{' '}
          {sub.openInvoice.nextPaymentAttemptAt
            ? `Next automatic retry on ${date(sub.openInvoice.nextPaymentAttemptAt)}.`
            : ''}{' '}
          Update your card to pay now — the subscription is cancelled if all retries fail.
        </div>
      )}
      {sub.cancelAtPeriodEnd && live && (
        <div className="banner info">
          Your subscription will end on <strong>{date(sub.currentPeriodEnd)}</strong>. You won’t be charged again.
          <button disabled={busy} onClick={() => run(() => api.reactivate(sub.id), 'Subscription resumed.')}>
            Resume subscription
          </button>
        </div>
      )}
      {sub.pendingPlan && sub.pendingInterval && (
        <div className="banner info">
          Scheduled change: switching to <strong>{sub.pendingPlan.name} ({intervalLabel(sub.pendingInterval)})</strong>{' '}
          on {date(sub.currentPeriodEnd)}.
          <button
            disabled={busy}
            onClick={() => run(() => api.cancelScheduledChange(sub.id), 'Scheduled change cancelled.')}
          >
            Keep current plan
          </button>
        </div>
      )}

      <div className="grid">
        <div className="panel">
          <div className="label">Plan</div>
          <div className="big">{sub.plan.name}</div>
          <div className="muted">Billed {intervalLabel(sub.billingInterval)}</div>
        </div>
        <div className="panel">
          <div className="label">{live ? 'Current period' : 'Ended'}</div>
          {live ? (
            <div className="big">
              {date(sub.currentPeriodStart)} – {date(sub.currentPeriodEnd)}
            </div>
          ) : (
            <div className="big">{date(sub.endedAt)}</div>
          )}
          <div className="muted">
            {live ? `Subscribed since ${date(sub.createdAt)}` : `Reason: ${sub.cancellationReason?.replace(/_/g, ' ')}`}
          </div>
        </div>
        <div className="panel">
          <div className="label">Next charge</div>
          {sub.upcomingRenewal ? (
            <>
              <div className="big">{money(sub.upcomingRenewal.amountCents)}</div>
              <div className="muted">
                {sub.upcomingRenewal.description} on {date(sub.upcomingRenewal.at)}
              </div>
            </>
          ) : (
            <div className="big">—</div>
          )}
          {me && me.user.creditBalanceCents > 0 && (
            <div className="muted">Account credit: {money(me.user.creditBalanceCents)} (applied automatically)</div>
          )}
        </div>
        <div className="panel">
          <div className="label">Payment method</div>
          <div className="big">{pm ? `${pm.brand.toUpperCase()} •••• ${pm.last4}` : 'None'}</div>
          {pm && (
            <div className="muted">
              Expires {String(pm.expMonth).padStart(2, '0')}/{pm.expYear}
            </div>
          )}
          <button className="link" onClick={() => setEditingCard((v) => !v)}>
            {editingCard ? 'Close' : 'Update card'}
          </button>
        </div>
      </div>

      {editingCard && (
        <div className="panel">
          <h3>Update payment method</h3>
          <CardForm
            submitLabel={sub.status === 'past_due' ? 'Save card and pay now' : 'Save card'}
            busy={busy}
            testCards={me?.testCards ?? {}}
            onSubmit={updateCard}
          />
        </div>
      )}

      {live ? (
        <div className="panel actions-panel">
          <button className="primary" disabled={busy || sub.status !== 'active' || sub.cancelAtPeriodEnd} onClick={onChangePlan}>
            Upgrade / downgrade
          </button>
          <button
            disabled={busy || sub.status !== 'active' || sub.cancelAtPeriodEnd}
            onClick={() => run(() => api.cancel(sub.id, 'period_end'), 'Cancellation scheduled for the end of the period.')}
          >
            Cancel at period end
          </button>
          <button
            className="danger"
            disabled={busy}
            onClick={() => {
              if (confirm('Cancel immediately? Access ends now and unused time is not refunded.')) {
                run(() => api.cancel(sub.id, 'immediate'), 'Subscription cancelled.');
              }
            }}
          >
            Cancel immediately
          </button>
        </div>
      ) : (
        <div className="panel actions-panel">
          <button className="primary" onClick={onChangePlan}>
            Subscribe again
          </button>
        </div>
      )}
    </section>
  );
}
