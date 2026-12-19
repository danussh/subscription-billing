const BRANDS: Record<string, string> = { '3': 'amex', '4': 'visa', '5': 'mastercard' };

/** Display only. The server detects the real brand when it tokenises the card. */
export const guessBrand = (number: string) => BRANDS[number.trim()[0] ?? ''] ?? 'card';

interface Props {
  brand: string;
  number: string;
  expiry: string;
}

export function CardVisual({ brand, number, expiry }: Props) {
  return (
    <div className="card-visual">
      <div className="card-top">
        <span className="card-chip" />
        <span className="card-brand">{brand.toUpperCase()}</span>
      </div>
      <div className="card-number">{number || '•••• •••• •••• ••••'}</div>
      <div className="card-bottom">
        <span>Demo card</span>
        <span>{expiry || 'MM/YY'}</span>
      </div>
    </div>
  );
}
