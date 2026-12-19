import { useState } from 'react';
import { ApiError, api } from '../api';
import { intervalLabel, money, price } from '../format';
import type { BillingInterval, CardInput, Plan } from '../types';
import { CardForm } from './CardForm';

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

  return (
    <section className="narrow">
      <button className="link" onClick={onBack}>
        ← Back to plans
      </button>
      <h1>Checkout</h1>
      <div className="panel summary">
        <div>
          <strong>{plan.name}</strong> · billed {intervalLabel(interval)}
        </div>
        <div className="price-sm">{money(price(plan, interval))}</div>
      </div>
      {error && <div className="banner error">{error}</div>}
      <div className="panel">
        <CardForm submitLabel={`Pay ${money(price(plan, interval))}`} busy={busy} testCards={testCards} onSubmit={pay} />
      </div>
    </section>
  );
}
