import type { DB } from '../db/database.js';
import type {
  BillingReason,
  Invoice,
  InvoiceLine,
  InvoiceStatus,
  InvoiceWithDetails,
  PaymentAttempt,
} from '../domain/types.js';
import { notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { buildSet } from './sql.js';

interface InvoiceRow {
  id: string;
  number: number;
  user_id: string;
  subscription_id: string | null;
  billing_reason: BillingReason;
  status: InvoiceStatus;
  description: string;
  currency: string;
  subtotal_cents: number;
  credit_applied_cents: number;
  amount_due_cents: number;
  period_start: string | null;
  period_end: string | null;
  attempt_count: number;
  next_payment_attempt_at: string | null;
  paid_at: string | null;
  created_at: string;
}

interface LineRow {
  id: string;
  invoice_id: string;
  description: string;
  amount_cents: number;
  period_start: string | null;
  period_end: string | null;
}

interface AttemptRow {
  id: string;
  invoice_id: string;
  attempt_number: number;
  amount_cents: number;
  payment_method_id: string | null;
  idempotency_key: string;
  trigger: PaymentAttempt['trigger'];
  status: PaymentAttempt['status'];
  gateway_charge_id: string | null;
  failure_code: string | null;
  failure_message: string | null;
  created_at: string;
}

const mapInvoice = (r: InvoiceRow): Invoice => ({
  id: r.id,
  number: r.number,
  userId: r.user_id,
  subscriptionId: r.subscription_id,
  billingReason: r.billing_reason,
  status: r.status,
  description: r.description,
  currency: r.currency,
  subtotalCents: r.subtotal_cents,
  creditAppliedCents: r.credit_applied_cents,
  amountDueCents: r.amount_due_cents,
  periodStart: r.period_start,
  periodEnd: r.period_end,
  attemptCount: r.attempt_count,
  nextPaymentAttemptAt: r.next_payment_attempt_at,
  paidAt: r.paid_at,
  createdAt: r.created_at,
});

const mapLine = (r: LineRow): InvoiceLine => ({
  id: r.id,
  invoiceId: r.invoice_id,
  description: r.description,
  amountCents: r.amount_cents,
  periodStart: r.period_start,
  periodEnd: r.period_end,
});

const mapAttempt = (r: AttemptRow): PaymentAttempt => ({
  id: r.id,
  invoiceId: r.invoice_id,
  attemptNumber: r.attempt_number,
  amountCents: r.amount_cents,
  paymentMethodId: r.payment_method_id,
  idempotencyKey: r.idempotency_key,
  trigger: r.trigger,
  status: r.status,
  gatewayChargeId: r.gateway_charge_id,
  failureCode: r.failure_code,
  failureMessage: r.failure_message,
  createdAt: r.created_at,
});

export interface NewInvoice {
  userId: string;
  subscriptionId: string | null;
  billingReason: BillingReason;
  status: InvoiceStatus;
  description: string;
  creditAppliedCents: number;
  periodStart: string | null;
  periodEnd: string | null;
  dedupeKey?: string;
  createdAt: string;
  lines: Array<Pick<InvoiceLine, 'description' | 'amountCents' | 'periodStart' | 'periodEnd'>>;
}

export type InvoicePatch = Partial<
  Pick<
    Invoice,
    'status' | 'subscriptionId' | 'attemptCount' | 'nextPaymentAttemptAt' | 'paidAt' | 'creditAppliedCents' | 'amountDueCents'
  >
>;

export type AttemptPatch = Partial<
  Pick<PaymentAttempt, 'status' | 'gatewayChargeId' | 'failureCode' | 'failureMessage'>
>;

export class InvoiceRepository {
  constructor(private readonly db: DB) {}

  /** Creates the invoice and its lines. Subtotal is derived from the lines, never passed in. */
  create(input: NewInvoice): Invoice {
    const id = newId('in');
    const subtotal = input.lines.reduce((s, l) => s + l.amountCents, 0);
    const amountDue = Math.max(0, subtotal - input.creditAppliedCents);
    const { next } = this.db.prepare(`SELECT COALESCE(MAX(number), 1000) + 1 AS next FROM invoices`).get() as {
      next: number;
    };
    this.db
      .prepare(
        `INSERT INTO invoices (id, number, user_id, subscription_id, billing_reason, status, description,
           subtotal_cents, credit_applied_cents, amount_due_cents, period_start, period_end, dedupe_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        next,
        input.userId,
        input.subscriptionId,
        input.billingReason,
        input.status,
        input.description,
        subtotal,
        input.creditAppliedCents,
        amountDue,
        input.periodStart,
        input.periodEnd,
        input.dedupeKey ?? null,
        input.createdAt,
      );
    const insertLine = this.db.prepare(
      `INSERT INTO invoice_lines (id, invoice_id, description, amount_cents, period_start, period_end, position)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    input.lines.forEach((l, i) =>
      insertLine.run(newId('il'), id, l.description, l.amountCents, l.periodStart, l.periodEnd, i),
    );
    return this.get(id);
  }

  get(id: string): Invoice {
    const row = this.db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(id) as InvoiceRow | undefined;
    if (!row) throw notFound('Invoice');
    return mapInvoice(row);
  }

  findByDedupeKey(key: string): Invoice | null {
    const row = this.db.prepare(`SELECT * FROM invoices WHERE dedupe_key = ?`).get(key) as InvoiceRow | undefined;
    return row ? mapInvoice(row) : null;
  }

  getWithDetails(id: string, userId: string): InvoiceWithDetails {
    const inv = this.get(id);
    if (inv.userId !== userId) throw notFound('Invoice');
    return this.withDetails(inv);
  }

  listByUser(userId: string): InvoiceWithDetails[] {
    const rows = this.db
      .prepare(`SELECT * FROM invoices WHERE user_id = ? ORDER BY number DESC`)
      .all(userId) as InvoiceRow[];
    return rows.map((r) => this.withDetails(mapInvoice(r)));
  }

  findOpenBySubscription(subscriptionId: string): Invoice | null {
    const row = this.db
      .prepare(`SELECT * FROM invoices WHERE subscription_id = ? AND status = 'open' ORDER BY number DESC LIMIT 1`)
      .get(subscriptionId) as InvoiceRow | undefined;
    return row ? mapInvoice(row) : null;
  }

  findDueForRetry(nowIso: string): Invoice[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM invoices WHERE status = 'open' AND next_payment_attempt_at IS NOT NULL
             AND next_payment_attempt_at <= ? ORDER BY next_payment_attempt_at`,
        )
        .all(nowIso) as InvoiceRow[]
    ).map(mapInvoice);
  }

  update(id: string, patch: InvoicePatch): Invoice {
    const { clause, values } = buildSet(patch);
    if (clause) this.db.prepare(`UPDATE invoices SET ${clause} WHERE id = ?`).run(...values, id);
    return this.get(id);
  }

  // ── payment attempts ────────────────────────────────────────────────────────────────

  insertAttempt(a: Omit<PaymentAttempt, 'id'>): PaymentAttempt {
    const id = newId('pa');
    this.db
      .prepare(
        `INSERT INTO payment_attempts (id, invoice_id, attempt_number, amount_cents, payment_method_id,
           idempotency_key, trigger, status, gateway_charge_id, failure_code, failure_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        a.invoiceId,
        a.attemptNumber,
        a.amountCents,
        a.paymentMethodId,
        a.idempotencyKey,
        a.trigger,
        a.status,
        a.gatewayChargeId,
        a.failureCode,
        a.failureMessage,
        a.createdAt,
      );
    return { ...a, id };
  }

  updateAttempt(id: string, patch: AttemptPatch): void {
    const { clause, values } = buildSet(patch);
    this.db.prepare(`UPDATE payment_attempts SET ${clause} WHERE id = ?`).run(...values, id);
  }

  findPendingAttempt(invoiceId: string): PaymentAttempt | null {
    const row = this.db
      .prepare(`SELECT * FROM payment_attempts WHERE invoice_id = ? AND status = 'pending'`)
      .get(invoiceId) as AttemptRow | undefined;
    return row ? mapAttempt(row) : null;
  }

  listAttempts(invoiceId: string): PaymentAttempt[] {
    return (
      this.db
        .prepare(`SELECT * FROM payment_attempts WHERE invoice_id = ? ORDER BY attempt_number`)
        .all(invoiceId) as AttemptRow[]
    ).map(mapAttempt);
  }

  private withDetails(inv: Invoice): InvoiceWithDetails {
    const lines = (
      this.db.prepare(`SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY position`).all(inv.id) as LineRow[]
    ).map(mapLine);
    return { ...inv, lines, attempts: this.listAttempts(inv.id) };
  }
}
