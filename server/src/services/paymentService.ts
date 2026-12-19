import type { DB } from '../db/database.js';
import type { Invoice, PaymentAttempt, PaymentTrigger } from '../domain/types.js';
import { GatewayError, type ChargeResult, type PaymentGateway } from '../gateway/paymentGateway.js';
import type { Clock } from '../lib/clock.js';
import { conflict } from '../lib/errors.js';
import type { InvoiceRepository } from '../repositories/invoiceRepository.js';
import type { PaymentMethodRepository } from '../repositories/paymentMethodRepository.js';
import type { UserRepository } from '../repositories/userRepository.js';

export type CollectionResult =
  | { paid: true; invoice: Invoice }
  | { paid: false; invoice: Invoice; failureCode: string; failureMessage: string };

/**
 * Collects payment for an invoice through the gateway. It records every attempt but does NOT
 * decide what an invoice/subscription becomes after a failure — that is the caller's policy
 * (checkout → failed, renewal → dunning).
 *
 * Crash safety: the attempt row (with its idempotency key) is committed *before* the gateway
 * call. If the process dies mid-call the attempt stays `pending`; the next collection re-sends
 * the same key and the gateway returns the original outcome instead of charging twice.
 */
export class PaymentService {
  constructor(
    private readonly db: DB,
    private readonly invoices: InvoiceRepository,
    private readonly paymentMethods: PaymentMethodRepository,
    private readonly users: UserRepository,
    private readonly gateway: PaymentGateway,
    private readonly clock: Clock,
  ) {}

  async collect(invoiceId: string, trigger: PaymentTrigger): Promise<CollectionResult> {
    const invoice = this.invoices.get(invoiceId);
    if (invoice.status === 'paid') return { paid: true, invoice };
    if (invoice.status !== 'open') {
      throw conflict('invoice_not_payable', `Invoice ${invoice.number} is ${invoice.status} and cannot be paid`);
    }

    // Fully covered by account credit: nothing to charge.
    if (invoice.amountDueCents === 0) {
      return { paid: true, invoice: this.db.transaction(() => this.settle(invoice))() };
    }

    const attempt = this.db.transaction(
      () => this.invoices.findPendingAttempt(invoice.id) ?? this.startAttempt(invoice, trigger),
    )();
    const pm = attempt.paymentMethodId ? this.paymentMethods.findById(attempt.paymentMethodId) : null;
    if (!pm) return this.fail(invoice, attempt, 'no_payment_method', 'No payment method on file.');

    let result: ChargeResult;
    try {
      result = await this.gateway.charge(attempt.amountCents, pm.gatewayToken, {
        idempotencyKey: attempt.idempotencyKey,
        currency: invoice.currency,
      });
    } catch (err) {
      if (err instanceof GatewayError) return this.fail(invoice, attempt, err.code, err.message);
      // Unknown/transport error: outcome unknown, so leave the attempt pending. It is re-sent
      // with the same idempotency key on the next collection.
      throw err;
    }

    if (result.status === 'succeeded') {
      return this.db.transaction(() => {
        this.invoices.updateAttempt(attempt.id, { status: 'succeeded', gatewayChargeId: result.chargeId });
        return { paid: true as const, invoice: this.settle(invoice) };
      })();
    }
    return this.fail(
      invoice,
      attempt,
      result.failureCode ?? 'card_declined',
      result.failureMessage ?? 'Payment failed.',
      result.chargeId,
    );
  }

  private startAttempt(invoice: Invoice, trigger: PaymentTrigger): PaymentAttempt {
    const attemptNumber = invoice.attemptCount + 1;
    const pm = this.paymentMethods.findDefault(invoice.userId);
    const attempt = this.invoices.insertAttempt({
      invoiceId: invoice.id,
      attemptNumber,
      amountCents: invoice.amountDueCents,
      paymentMethodId: pm?.id ?? null,
      // Deterministic per (invoice, attempt): a replay of the same attempt can never double-charge.
      idempotencyKey: `${invoice.id}:attempt:${attemptNumber}`,
      trigger,
      status: 'pending',
      gatewayChargeId: null,
      failureCode: null,
      failureMessage: null,
      createdAt: this.clock.now().toISOString(),
    });
    this.invoices.update(invoice.id, { attemptCount: attemptNumber });
    return attempt;
  }

  /** Marks the invoice paid and consumes the account credit that was applied to it. */
  private settle(invoice: Invoice): Invoice {
    this.users.adjustCredit(invoice.userId, -invoice.creditAppliedCents);
    return this.invoices.update(invoice.id, {
      status: 'paid',
      paidAt: this.clock.now().toISOString(),
      nextPaymentAttemptAt: null,
    });
  }

  private fail(
    invoice: Invoice,
    attempt: PaymentAttempt,
    failureCode: string,
    failureMessage: string,
    chargeId: string | null = null,
  ): CollectionResult {
    this.invoices.updateAttempt(attempt.id, {
      status: 'failed',
      failureCode,
      failureMessage,
      gatewayChargeId: chargeId,
    });
    return { paid: false, invoice: this.invoices.get(invoice.id), failureCode, failureMessage };
  }
}
