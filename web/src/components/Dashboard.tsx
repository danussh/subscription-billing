import { useState } from 'react';
import { api } from '../api';
import { date, daysBetween, intervalLabel, money, plural, price } from '../format';
import type { BillingEvent, CardInput, InvoiceWithDetails, Me, Subscription } from '../types';
import { CardForm } from './CardForm';
import { CardVisual } from './CardVisual';
import { Dialog } from './Dialog';
import { DunningSteps } from './DunningSteps';
import { StatusBadge } from './StatusBadge';

interface Props {
  subscription: Subscription | null;
  me: Me | null;
  invoices: InvoiceWithDetails[];
  onRefresh: () => Promise<unknown>;
  onChangePlan: () => void;
  onViewInvoices: () => void;
  onEvents: (events: BillingEvent[]) => void;
}

const ENDED_REASON: Record<string, string> = {
  requested_immediate: 'You cancelled immediately',
  requested_period_end: 'You cancelled at the end of the period',
  payment_failed: 'All payment retries failed',
};

export function Dashboard({ subscription: sub, me, invoices, onRefresh, onChangePlan, onViewInvoices, onEvents }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'card' | 'cancel' | null>(null);

  const run = async (fn: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setDialog(null);
      if (success) setNotice(success);
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openDialog = (d: 'card' | 'cancel') => {
    setError(null);
    setDialog(d);
  };

  const updateCard = (card: CardInput) =>
    run(async () => {
      const { retry } = await api.updateCard(card);
      if (!retry.attempted) return setNotice('Card updated.');
      const message = retry.recovered
        ? 'Card updated. The outstanding invoice is paid and the subscription is active again.'
        : `Card updated, but the retry failed: ${retry.failureMessage}`;
      onEvents([{ type: retry.recovered ? 'payment_recovered' : 'payment_retry_failed', message, at: me?.now ?? new Date().toISOString() }]);
      if (retry.recovered) setNotice(message);
      else {
        await onRefresh();
        throw new Error(message);
      }
    });

  if (!sub || !me) {
    return (
      <section>
        <h1>Subscription</h1>
        <div className="panel empty">
          <h2>No subscription yet</h2>
          <p>Pick a plan and pay with a test card to get started.</p>
          <button className="primary" onClick={onChangePlan}>
            Browse plans
          </button>
        </div>
      </section>
    );
  }

  const live = sub.status !== 'canceled';
  const changeable = sub.status === 'active' && !sub.cancelAtPeriodEnd;
  const pm = me.paymentMethod;
  const credit = me.user.creditBalanceCents;
  const totalDays = daysBetween(sub.currentPeriodStart, sub.currentPeriodEnd);
  const daysLeft = Math.min(totalDays, daysBetween(me.now, sub.currentPeriodEnd));

  return (
    <section>
      <h1>Subscription</h1>

      {error && !dialog && <div className="banner error" role="alert">{error}</div>}
      {notice && <div className="banner ok" role="status">{notice}</div>}

      {sub.cancelAtPeriodEnd && live && (
        <div className="banner info">
          <span>
            Your subscription ends on <strong>{date(sub.currentPeriodEnd)}</strong>. You won’t be charged again.
          </span>
          <button disabled={busy} onClick={() => run(() => api.reactivate(sub.id), 'Subscription resumed.')}>
            Resume subscription
          </button>
        </div>
      )}
      {sub.pendingPlan && sub.pendingInterval && (
        <div className="banner info">
          <span>
            Switching to <strong>{sub.pendingPlan.name} ({intervalLabel(sub.pendingInterval)})</strong> on{' '}
            {date(sub.currentPeriodEnd)}.
          </span>
          <button disabled={busy} onClick={() => run(() => api.cancelScheduledChange(sub.id), 'Scheduled change cancelled.')}>
            Keep current plan
          </button>
        </div>
      )}

      <div className={`hero ${live ? '' : 'ended'}`}>
        <div className="hero-head">
          <div>
            <h2>{sub.plan.name}</h2>
            <p>{sub.plan.features.join(', ')}</p>
          </div>
          <StatusBadge status={sub.status} />
        </div>
        <div className="hero-price">
          {money(price(sub.plan, sub.billingInterval))}
          <span> per {sub.billingInterval}</span>
        </div>
        {sub.status === 'active' && (
          <div className="period">
            <progress max={totalDays} value={totalDays - daysLeft} aria-label="Billing period used" />
            <div className="period-labels">
              <span>{date(sub.currentPeriodStart)}</span>
              <strong>{plural(daysLeft, 'day')} left</strong>
              <span>{date(sub.currentPeriodEnd)}</span>
            </div>
          </div>
        )}
        {sub.status === 'past_due' && <p>The paid period ended on {date(sub.currentPeriodEnd)}.</p>}
        {!live && (
          <p>
            Ended on {date(sub.endedAt)}. {ENDED_REASON[sub.cancellationReason ?? '']}
          </p>
        )}
        <div className="hero-actions">
          <button className="on-dark" disabled={busy || (live && !changeable)} onClick={onChangePlan}>
            {live ? 'Change plan' : 'Subscribe again'}
          </button>
          {live && (
            <button className="on-dark quiet" disabled={busy} onClick={() => openDialog('cancel')}>
              Cancel subscription
            </button>
          )}
        </div>
      </div>

      {sub.status === 'past_due' && sub.openInvoice && (
        <DunningSteps invoice={sub.openInvoice} details={invoices.find((i) => i.id === sub.openInvoice!.id)} />
      )}

      <div className="two-col">
        <div className="panel">
          <h3>Payment method</h3>
          {pm ? (
            <CardVisual
              brand={pm.brand}
              number={`•••• •••• •••• ${pm.last4}`}
              expiry={`${String(pm.expMonth).padStart(2, '0')}/${String(pm.expYear).slice(-2)}`}
            />
          ) : (
            <p className="muted">No card saved.</p>
          )}
          <button disabled={busy} onClick={() => openDialog('card')}>
            Update card
          </button>
        </div>

        <div className="panel">
          <h3>Next charge</h3>
          {sub.upcomingRenewal ? (
            <>
              <div className="amount">{money(Math.max(0, sub.upcomingRenewal.amountCents - credit))}</div>
              <p className="muted">
                {sub.upcomingRenewal.description} on {date(sub.upcomingRenewal.at)}
              </p>
            </>
          ) : sub.openInvoice ? (
            <>
              <div className="amount">{money(sub.openInvoice.amountDueCents)}</div>
              <p className="muted">Retry on {date(sub.openInvoice.nextPaymentAttemptAt)}</p>
            </>
          ) : (
            <p className="muted">No more charges are planned.</p>
          )}
          {credit > 0 && (
            <p className="credit">
              You have {money(credit)} of account credit. It’s used before your card is charged.
            </p>
          )}

          <div className="list-head">
            <h3>Recent invoices</h3>
            <button className="link" onClick={onViewInvoices}>
              View all
            </button>
          </div>
          <ul className="recent">
            {invoices.slice(0, 3).map((inv) => (
              <li key={inv.id}>
                <span>
                  {inv.description}
                  <small>{date(inv.createdAt)}</small>
                </span>
                <span className="num">{money(inv.subtotalCents)}</span>
                <StatusBadge status={inv.status} />
              </li>
            ))}
          </ul>
        </div>
      </div>

      {dialog === 'card' && (
        <Dialog title="Update card" onClose={() => setDialog(null)}>
          {error && <div className="banner error" role="alert">{error}</div>}
          <CardForm
            submitLabel={sub.status === 'past_due' ? 'Save card and pay now' : 'Save card'}
            busy={busy}
            testCards={me.testCards}
            onSubmit={updateCard}
          />
        </Dialog>
      )}

      {dialog === 'cancel' && (
        <Dialog title="Cancel subscription" onClose={() => setDialog(null)}>
          {error && <div className="banner error" role="alert">{error}</div>}
          {changeable && (
            <div className="choice">
              <div>
                <strong>At period end</strong>
                <p>Keep {sub.plan.name} until {date(sub.currentPeriodEnd)}. You can change your mind before then.</p>
              </div>
              <button
                disabled={busy}
                onClick={() =>
                  run(() => api.cancel(sub.id, 'period_end'), 'Cancellation scheduled for the end of the period.')
                }
              >
                Cancel at period end
              </button>
            </div>
          )}
          <div className="choice">
            <div>
              <strong>Right now</strong>
              <p>Access ends immediately. Unused time isn’t refunded, and this can’t be undone.</p>
            </div>
            <button
              className="danger-solid"
              disabled={busy}
              onClick={() => run(() => api.cancel(sub.id, 'immediate'), 'Subscription cancelled.')}
            >
              Cancel immediately
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
