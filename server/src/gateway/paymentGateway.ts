/**
 * Port for the payment provider. The application only depends on this interface;
 * MockPaymentGateway is the sole implementation here, a real one (Stripe, Adyen) would be
 * a drop-in adapter.
 */
export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
}

export interface TokenizedCard {
  token: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

export interface ChargeOptions {
  /** Required. Replaying a key returns the original result instead of charging again. */
  idempotencyKey: string;
  currency?: string;
}

export interface ChargeResult {
  chargeId: string;
  status: 'succeeded' | 'failed';
  amountCents: number;
  failureCode: string | null;
  failureMessage: string | null;
  /** True when this result was served from the idempotency store (no new charge happened). */
  replayed: boolean;
}

export interface PaymentGateway {
  /** Vaults the card and returns an opaque token. Raw PAN/CVC never leave the gateway. */
  tokenizeCard(card: CardDetails): Promise<TokenizedCard>;
  charge(amountCents: number, paymentMethodToken: string, options: ChargeOptions): Promise<ChargeResult>;
}

/** Thrown for malformed requests (bad card number, idempotency key misuse) — not declines. */
export class GatewayError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}
