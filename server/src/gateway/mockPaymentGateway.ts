import { createHash } from 'node:crypto';
import type { DB } from '../db/database.js';
import { detectBrand, luhnValid, normalizeCardNumber } from '../domain/card.js';
import type { Clock } from '../lib/clock.js';
import { newId } from '../lib/ids.js';
import {
  GatewayError,
  type CardDetails,
  type ChargeOptions,
  type ChargeResult,
  type PaymentGateway,
  type TokenizedCard,
} from './paymentGateway.js';

/**
 * Deterministic failure triggers, keyed on the card's last four digits:
 *
 *   …0002  always declined            card_declined
 *   …9995  always declined            insufficient_funds
 *   …0341  first charge succeeds, every later charge is declined (card_declined).
 *          Lets you check out successfully and then watch the renewal fail.
 *   expired card (at charge time)      expired_card
 *   anything else (e.g. 4242…)         succeeds
 */
export const TEST_CARDS = {
  success: '4242424242424242',
  declined: '4000000000000002',
  insufficientFunds: '4000000000009995',
  failsAfterFirstCharge: '4000000000000341',
} as const;

const DECLINE_MESSAGES: Record<string, string> = {
  card_declined: 'Your card was declined.',
  insufficient_funds: 'Your card has insufficient funds.',
  expired_card: 'Your card has expired.',
};

interface ChargeRow {
  id: string;
  request_hash: string;
  amount_cents: number;
  status: 'succeeded' | 'failed';
  failure_code: string | null;
  failure_message: string | null;
}

interface CardRow {
  token: string;
  last4: string;
  exp_month: number;
  exp_year: number;
}

export class MockPaymentGateway implements PaymentGateway {
  constructor(
    private readonly db: DB,
    private readonly clock: Clock,
    private readonly latencyMs = 0,
  ) {}

  async tokenizeCard(card: CardDetails): Promise<TokenizedCard> {
    await this.simulateLatency();
    const number = normalizeCardNumber(card.number);
    if (!/^\d{12,19}$/.test(number) || !luhnValid(number)) {
      throw new GatewayError('invalid_number', 'The card number is invalid.');
    }
    if (!/^\d{3,4}$/.test(card.cvc)) {
      throw new GatewayError('invalid_cvc', 'The card security code is invalid.');
    }
    if (card.expMonth < 1 || card.expMonth > 12) {
      throw new GatewayError('invalid_expiry_month', 'The expiry month is invalid.');
    }
    const result: TokenizedCard = {
      token: newId('tok'),
      brand: detectBrand(number),
      last4: number.slice(-4),
      expMonth: card.expMonth,
      expYear: card.expYear,
    };
    this.db
      .prepare(
        `INSERT INTO gateway_cards (token, brand, last4, exp_month, exp_year, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(result.token, result.brand, result.last4, result.expMonth, result.expYear, this.clock.now().toISOString());
    return result;
  }

  async charge(amountCents: number, paymentMethodToken: string, options: ChargeOptions): Promise<ChargeResult> {
    const currency = options.currency ?? 'usd';
    if (!options.idempotencyKey) throw new GatewayError('missing_idempotency_key', 'An idempotency key is required.');
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      throw new GatewayError('invalid_amount', 'Amount must be a positive integer number of cents.');
    }
    const requestHash = hash({ amountCents, paymentMethodToken, currency });

    // Idempotency: same key → same result, no second charge. Same key with different
    // parameters is a client bug and is rejected loudly.
    const existing = this.findCharge(options.idempotencyKey);
    if (existing) return this.replay(existing, requestHash);

    await this.simulateLatency();

    // Re-check after the (simulated) network round trip in case a concurrent call won.
    const raced = this.findCharge(options.idempotencyKey);
    if (raced) return this.replay(raced, requestHash);

    const card = this.db.prepare(`SELECT * FROM gateway_cards WHERE token = ?`).get(paymentMethodToken) as
      | CardRow
      | undefined;
    if (!card) throw new GatewayError('invalid_payment_method', 'Unknown payment method token.');

    const failureCode = this.decide(card);
    const row: ChargeRow = {
      id: newId('ch'),
      request_hash: requestHash,
      amount_cents: amountCents,
      status: failureCode ? 'failed' : 'succeeded',
      failure_code: failureCode,
      failure_message: failureCode ? (DECLINE_MESSAGES[failureCode] ?? 'Payment failed.') : null,
    };
    this.db
      .prepare(
        `INSERT INTO gateway_charges
           (id, idempotency_key, request_hash, token, amount_cents, currency, status, failure_code, failure_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        options.idempotencyKey,
        requestHash,
        paymentMethodToken,
        amountCents,
        currency,
        row.status,
        row.failure_code,
        row.failure_message,
        this.clock.now().toISOString(),
      );
    return toResult(row, false);
  }

  /** Total successful charges captured for a token — handy for tests and the "0341" trigger. */
  successfulChargeCount(token: string): number {
    const r = this.db
      .prepare(`SELECT COUNT(*) AS n FROM gateway_charges WHERE token = ? AND status = 'succeeded'`)
      .get(token) as { n: number };
    return r.n;
  }

  private decide(card: CardRow): string | null {
    const now = this.clock.now();
    // A card is valid through the last moment of its expiry month.
    const expiresAt = Date.UTC(card.exp_year, card.exp_month, 1);
    if (now.getTime() >= expiresAt) return 'expired_card';
    switch (card.last4) {
      case '0002':
        return 'card_declined';
      case '9995':
        return 'insufficient_funds';
      case '0341':
        return this.successfulChargeCount(card.token) > 0 ? 'card_declined' : null;
      default:
        return null;
    }
  }

  private findCharge(idempotencyKey: string): ChargeRow | undefined {
    return this.db.prepare(`SELECT * FROM gateway_charges WHERE idempotency_key = ?`).get(idempotencyKey) as
      | ChargeRow
      | undefined;
  }

  private replay(row: ChargeRow, requestHash: string): ChargeResult {
    if (row.request_hash !== requestHash) {
      throw new GatewayError(
        'idempotency_key_reused',
        'This idempotency key was already used with different parameters.',
      );
    }
    return toResult(row, true);
  }

  private async simulateLatency(): Promise<void> {
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
  }
}

function toResult(row: ChargeRow, replayed: boolean): ChargeResult {
  return {
    chargeId: row.id,
    status: row.status,
    amountCents: row.amount_cents,
    failureCode: row.failure_code,
    failureMessage: row.failure_message,
    replayed,
  };
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
