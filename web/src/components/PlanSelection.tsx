import { useState } from 'react';
import { ApiError, api } from '../api';
import { date, intervalLabel, money, price } from '../format';
import type { BillingInterval, Plan, PlanChangeQuote, Subscription } from '../types';
import { Dialog } from './Dialog';
import { FeatureList } from './FeatureList';

interface Props {
  plans: Plan[];
  subscription: Subscription | null;
  onChoose: (plan: Plan, interval: BillingInterval) => void;
  onChanged: () => void;
}

export function PlanSelection({ plans, subscription, onChoose, onChanged }: Props) {
  const [interval, setBillingInterval] = useState<BillingInterval>(subscription?.billingInterval ?? 'month');
  const [quote, setQuote] = useState<{ plan: Plan; quote: PlanChangeQuote } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isCurrent = (p: Plan) => subscription?.planId === p.id && subscription.billingInterval === interval;
  const isPending = (p: Plan) => subscription?.pendingPlanId === p.id && subscription.pendingInterval === interval;

  const select = async (plan: Plan) => {
    setError(null);
    if (!subscription) return onChoose(plan, interval);
    try {
      setQuote({ plan, quote: await api.previewChange(subscription.id, plan.id, interval) });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const closeQuote = () => {
    setQuote(null);
    setError(null);
  };

  const confirm = async () => {
    if (!subscription || !quote) return;
    setBusy(true);
    setError(null);
    try {
      await api.changePlan(subscription.id, quote.plan.id, interval);
      setQuote(null);
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 402 ? `Payment failed: ${e.message}` : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <div className="section-head">
        <div>
          <h1>{subscription ? 'Change plan' : 'Choose a plan'}</h1>
          <p className="lead">
            {subscription
              ? 'Upgrades start today and you pay the difference. Downgrades start when your current period ends.'
              : 'Pay monthly, or pay yearly and save. You can switch or cancel at any time.'}
          </p>
        </div>
        <div className="toggle">
          {(['month', 'year'] as const).map((i) => (
            <button key={i} className={interval === i ? 'active' : ''} aria-pressed={interval === i} onClick={() => setBillingInterval(i)}>
              {i === 'month' ? 'Monthly' : 'Yearly'}
            </button>
          ))}
        </div>
      </div>
      {error && !quote && <div className="banner error" role="alert">{error}</div>}

      <div className="plans">
        {plans.map((p) => (
          <div key={p.id} className={`plan ${isCurrent(p) ? 'current' : ''}`}>
            <div className="plan-head">
              <h2>{p.name}</h2>
              {isCurrent(p) && <span className="badge badge-credited">Your plan</span>}
            </div>
            <div className="price">
              {money(price(p, interval))}
              <span> per {interval}</span>
            </div>
            <p className="saving">
              {interval === 'year'
                ? `Saves ${money(p.monthlyPriceCents * 12 - p.yearlyPriceCents)} compared with monthly`
                : `Or ${money(p.yearlyPriceCents)} per year`}
            </p>
            <FeatureList features={p.features} />
            {isCurrent(p) ? (
              <button disabled>Current plan</button>
            ) : isPending(p) ? (
              <button disabled>Scheduled for {date(subscription!.currentPeriodEnd)}</button>
            ) : (
              <button className="primary" onClick={() => select(p)}>
                {subscription ? `Switch to ${p.name}` : `Select ${p.name}`}
              </button>
            )}
          </div>
        ))}
      </div>

      {quote && (
        <Dialog
          title={`${quote.quote.kind === 'upgrade' ? 'Upgrade' : 'Downgrade'} to ${quote.plan.name} (${intervalLabel(interval)})`}
          onClose={closeQuote}
        >
          {error && <div className="banner error" role="alert">{error}</div>}
          {quote.quote.effective === 'period_end' ? (
            <p>
              Downgrades take effect at the end of your current billing period, on{' '}
              <strong>{date(quote.quote.effectiveAt)}</strong>. You keep your current plan until then and won’t be
              charged now. From then on you’ll pay {money(price(quote.plan, interval))} per {interval}.
            </p>
          ) : (
            <>
              <p>
                Upgrades take effect immediately.{' '}
                {quote.quote.resetsBillingCycle
                  ? `Your billing cycle restarts today and renews on ${date(quote.quote.newPeriodEnd)}.`
                  : `Your renewal date stays ${date(quote.quote.newPeriodEnd)}.`}
              </p>
              <table className="lines">
                <tbody>
                  {quote.quote.lines.map((l) => (
                    <tr key={l.description}>
                      <td>{l.description}</td>
                      <td className="num">{money(l.amountCents)}</td>
                    </tr>
                  ))}
                  {quote.quote.creditAppliedCents > 0 && (
                    <tr>
                      <td>Account credit applied</td>
                      <td className="num">{money(-quote.quote.creditAppliedCents)}</td>
                    </tr>
                  )}
                  <tr className="total">
                    <td>{quote.quote.netCents < 0 ? 'Credit added to your account' : 'Due today'}</td>
                    <td className="num">
                      {money(quote.quote.netCents < 0 ? quote.quote.creditToBalanceCents : quote.quote.amountDueNowCents)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </>
          )}
          <div className="actions">
            <button onClick={closeQuote}>Keep current plan</button>
            <button className="primary" disabled={busy} onClick={confirm}>
              {busy ? 'Processing…' : quote.quote.kind === 'upgrade' ? 'Confirm upgrade' : 'Schedule downgrade'}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
