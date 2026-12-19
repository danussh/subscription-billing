import { Fragment, useState } from 'react';
import { date, dateTime, money } from '../format';
import type { InvoiceWithDetails } from '../types';
import { Icon } from './Icon';
import { StatusBadge } from './StatusBadge';

const REASON: Record<InvoiceWithDetails['billingReason'], string> = {
  subscription_create: 'Initial',
  subscription_cycle: 'Renewal',
  subscription_update: 'Proration',
};

const TRIGGER: Record<string, string> = {
  initial: 'Initial charge',
  scheduled_retry: 'Scheduled retry',
  manual: 'Manual retry (card updated)',
};

export function InvoiceHistory({ invoices }: { invoices: InvoiceWithDetails[] }) {
  const [open, setOpen] = useState<string | null>(null);

  const paid = invoices.filter((i) => i.status === 'paid').reduce((sum, i) => sum + i.amountDueCents, 0);
  const unpaid = invoices.filter((i) => i.status === 'open').reduce((sum, i) => sum + i.amountDueCents, 0);
  const failedAttempts = invoices.flatMap((i) => i.attempts).filter((a) => a.status === 'failed').length;

  return (
    <section>
      <h1>Invoice history</h1>
      {invoices.length === 0 ? (
        <div className="panel empty">
          <h2>No invoices yet</h2>
          <p>Every checkout, renewal and plan change creates one, even when the payment fails.</p>
        </div>
      ) : (
        <>
          <dl className="totals">
            <div>
              <dt>Charged to card</dt>
              <dd>{money(paid)}</dd>
            </div>
            <div>
              <dt>Still owed</dt>
              <dd>{money(unpaid)}</dd>
            </div>
            <div>
              <dt>Failed payment attempts</dt>
              <dd>{failedAttempts}</dd>
            </div>
          </dl>
          <div className="table-wrap">
            <table className="invoices">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Date</th>
                  <th>Type</th>
                  <th>Description</th>
                  <th className="num">Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <Fragment key={inv.id}>
                    <tr className="clickable" onClick={() => setOpen(open === inv.id ? null : inv.id)}>
                      <td>
                        <button
                          className="expand"
                          aria-expanded={open === inv.id}
                          aria-label={`Details for invoice ${inv.number}`}
                        >
                          <Icon name="chevron" /> {inv.number}
                        </button>
                      </td>
                      <td>{date(inv.createdAt)}</td>
                      <td>{REASON[inv.billingReason]}</td>
                      <td>{inv.description}</td>
                      <td className="num">{money(inv.subtotalCents)}</td>
                      <td>
                        <StatusBadge status={inv.status} />
                      </td>
                    </tr>
                    {open === inv.id && (
                      <tr className="details">
                        <td colSpan={6}>
                          <table className="lines">
                            <tbody>
                              {inv.lines.map((l) => (
                                <tr key={l.id}>
                                  <td>{l.description}</td>
                                  <td className="num">{money(l.amountCents)}</td>
                                </tr>
                              ))}
                              {inv.creditAppliedCents > 0 && (
                                <tr>
                                  <td>Account credit applied</td>
                                  <td className="num">{money(-inv.creditAppliedCents)}</td>
                                </tr>
                              )}
                              <tr className="total">
                                <td>{inv.subtotalCents < 0 ? 'Credited to account balance' : 'Amount due'}</td>
                                <td className="num">{money(inv.subtotalCents < 0 ? -inv.subtotalCents : inv.amountDueCents)}</td>
                              </tr>
                            </tbody>
                          </table>
                          {inv.periodStart && inv.periodEnd && (
                            <div className="muted">
                              Service period: {date(inv.periodStart)} – {date(inv.periodEnd)}
                            </div>
                          )}
                          {inv.attempts.length > 0 && (
                            <>
                              <h4>Payment attempts</h4>
                              <ul className="attempts">
                                {inv.attempts.map((a) => (
                                  <li key={a.id}>
                                    <StatusBadge status={a.status} /> #{a.attemptNumber} · {TRIGGER[a.trigger]} ·{' '}
                                    {money(a.amountCents)} · {dateTime(a.createdAt)}
                                    {a.failureMessage && <span className="fail"> — {a.failureMessage}</span>}
                                  </li>
                                ))}
                              </ul>
                            </>
                          )}
                          {inv.nextPaymentAttemptAt && (
                            <div className="muted">Next retry: {date(inv.nextPaymentAttemptAt)}</div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
