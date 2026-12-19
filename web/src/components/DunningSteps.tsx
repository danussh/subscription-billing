import { date, money } from '../format';
import type { Invoice, InvoiceWithDetails } from '../types';

// Mirrors RETRY_SCHEDULE_DAYS in server/src/domain/dunning.ts.
const STEPS = ['Renewal', 'Day 1 retry', 'Day 3 retry', 'Day 7 retry'];

interface Props {
  invoice: Invoice;
  details: InvoiceWithDetails | undefined;
}

/** Shows how far a past-due subscription is through the automatic retry schedule. */
export function DunningSteps({ invoice, details }: Props) {
  // Retries triggered by updating the card don't use up the automatic schedule.
  const failed = details?.attempts.filter((a) => a.trigger !== 'manual' && a.status === 'failed').length ?? 1;

  return (
    <div className="panel dunning">
      <h3>Payment failed for invoice #{invoice.number}</h3>
      <p>
        {money(invoice.amountDueCents)} is still owed.
        {invoice.nextPaymentAttemptAt && <> The next automatic retry is on {date(invoice.nextPaymentAttemptAt)}.</>} Update
        your card to pay now. If every retry fails, the subscription is cancelled.
      </p>
      <ol className="steps">
        {STEPS.map((label, i) => (
          <li key={label} className={i < failed ? 'failed' : i === failed ? 'next' : ''}>
            <strong>{label}</strong>
            <span>{i < failed ? 'Failed' : i === failed ? 'Up next' : 'Waiting'}</span>
          </li>
        ))}
        <li className="end">
          <strong>Cancelled</strong>
          <span>If all fail</span>
        </li>
      </ol>
    </div>
  );
}
