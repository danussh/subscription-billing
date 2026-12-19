import { useState, type FormEvent } from 'react';
import type { CardInput } from '../types';
import { CardVisual, guessBrand } from './CardVisual';

const TEST_CARD_LABELS: Record<string, string> = {
  success: 'Always works',
  declined: 'Always declined',
  insufficientFunds: 'Insufficient funds',
  failsAfterFirstCharge: 'Works once, then fails',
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
      <CardVisual brand={guessBrand(number)} number={number} expiry={expiry} />
      <div className="test-cards">
        <span>Pick a test card. Don’t enter a real one.</span>
        <div>
          {Object.entries(testCards).map(([key, value]) => {
            const formatted = value.replace(/(\d{4})(?=\d)/g, '$1 ');
            return (
              <button
                type="button"
                key={key}
                className={`test-card ${number === formatted ? 'active' : ''}`}
                aria-pressed={number === formatted}
                onClick={() => setNumber(formatted)}
              >
                <strong>{value.slice(-4)}</strong> {TEST_CARD_LABELS[key] ?? key}
              </button>
            );
          })}
        </div>
      </div>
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
      {error && <div className="inline-error" role="alert">{error}</div>}
      <button className="primary large" type="submit" disabled={busy}>
        {busy ? 'Processing…' : submitLabel}
      </button>
    </form>
  );
}
