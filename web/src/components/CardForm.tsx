import { useState, type FormEvent } from 'react';
import type { CardInput } from '../types';

const TEST_CARD_LABELS: Record<string, string> = {
  success: 'Succeeds',
  declined: 'Always declined',
  insufficientFunds: 'Insufficient funds',
  failsAfterFirstCharge: 'Succeeds once, then declines (renewal failure)',
};

interface Props {
  submitLabel: string;
  busy: boolean;
  testCards: Record<string, string>;
  onSubmit: (card: CardInput) => void;
}

/** Mock card entry. Card data goes straight to the API, which tokenises it at the mock gateway. */
export function CardForm({ submitLabel, busy, testCards, onSubmit }: Props) {
  const [number, setNumber] = useState('4242 4242 4242 4242');
  const [expiry, setExpiry] = useState('12/30');
  const [cvc, setCvc] = useState('123');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const m = /^\s*(\d{1,2})\s*\/\s*(\d{2}|\d{4})\s*$/.exec(expiry);
    if (!m) return setError('Expiry must be MM/YY');
    setError(null);
    onSubmit({ number, expMonth: Number(m[1]), expYear: Number(m[2]), cvc });
  };

  return (
    <form className="card-form" onSubmit={submit}>
      <label>
        Card number
        <input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" autoComplete="off" />
      </label>
      <div className="row">
        <label>
          Expiry (MM/YY)
          <input value={expiry} onChange={(e) => setExpiry(e.target.value)} placeholder="12/30" />
        </label>
        <label>
          CVV
          <input value={cvc} onChange={(e) => setCvc(e.target.value)} inputMode="numeric" maxLength={4} />
        </label>
      </div>
      {error && <div className="inline-error">{error}</div>}
      <div className="test-cards">
        <span>Test cards:</span>
        {Object.entries(testCards).map(([key, value]) => (
          <button type="button" key={key} className="chip" onClick={() => setNumber(value.replace(/(\d{4})(?=\d)/g, '$1 '))}>
            …{value.slice(-4)} <small>{TEST_CARD_LABELS[key] ?? key}</small>
          </button>
        ))}
      </div>
      <button className="primary" type="submit" disabled={busy}>
        {busy ? 'Processing…' : submitLabel}
      </button>
    </form>
  );
}
