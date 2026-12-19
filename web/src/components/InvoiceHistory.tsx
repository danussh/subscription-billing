import { Fragment, useState } from 'react';
import { date, dateTime, money } from '../format';
import type { InvoiceWithDetails } from '../types';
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

  return (
    <section>
      <h1>Invoice history</h1>
      {invoices.length === 0 ? (
        <div className="panel empty">No invoices yet.</div>
      ) : (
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
                  <td>{inv.number}</td>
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
      )}
    </section>
  );
}
