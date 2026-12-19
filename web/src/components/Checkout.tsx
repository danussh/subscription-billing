import { useState } from 'react';
import { ApiError, api } from '../api';
import { intervalLabel, money, price } from '../format';
import type { BillingInterval, CardInput, Plan } from '../types';
import { CardForm } from './CardForm';
import { FeatureList } from './FeatureList';
import { Icon } from './Icon';

interface Props {
  plan: Plan;
  interval: BillingInterval;
  testCards: Record<string, string>;
  onBack: () => void;
  onSuccess: () => void;
  onFailure: () => void;
}

export function Checkout({ plan, interval, testCards, onBack, onSuccess, onFailure }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pay = async (card: CardInput) => {
    setBusy(true);
    setError(null);
    try {
      await api.subscribe(plan.id, interval, card);
      onSuccess();
    } catch (e) {
      const err = e as ApiError;
      setError(err.status === 402 ? `Payment failed: ${err.message} No subscription was created.` : err.message);
      onFailure();
    } finally {
      setBusy(false);
    }
  };

  const total = money(price(plan, interval));

  return (
    <section>
      <button className="link back" onClick={onBack}>
        <Icon name="back" /> Back to plans
      </button>
      <h1>Checkout</h1>
      {error && <div className="banner error" role="alert">{error}</div>}
      <div className="checkout">
        <div className="panel">
          <h3>Card details</h3>
          <CardForm submitLabel={`Pay ${total}`} busy={busy} testCards={testCards} onSubmit={pay} />
        </div>
        <div className="panel order">
          <h3>Order summary</h3>
          <div className="order-line">
            <span>
              {plan.name}, billed {intervalLabel(interval)}
            </span>
            <span className="num">{total}</span>
          </div>
          <FeatureList features={plan.features} />
          <div className="order-line total">
            <span>Due today</span>
            <span className="num">{total}</span>
          </div>
          <p className="muted">Renews every {interval} at the same price until you cancel.</p>
        </div>
      </div>
    </section>
  );
}
