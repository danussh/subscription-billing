import type { ReactNode } from 'react';

interface Scenario {
  title: string;
  steps: ReactNode[];
  result: string;
}

const SCENARIOS: Scenario[] = [
  {
    title: 'Subscribe and renew',
    steps: [
      <>On <b>Plans</b>, select Pro and pay with the card ending 4242.</>,
      <>Press <b>Simulate billing cycle</b>.</>,
    ],
    result: 'The clock jumps to the renewal date, the period moves forward and a second paid invoice appears.',
  },
  {
    title: 'A declined checkout',
    steps: [<>Select a plan.</>, <>Choose the test card ending 0002 and pay.</>],
    result: 'You see an error, no subscription is created, and the failed attempt is listed under Invoices.',
  },
  {
    title: 'A renewal that fails',
    steps: [
      <>Subscribe with the card ending 0341. It works once, then always declines.</>,
      <>Press <b>Simulate billing cycle</b>. The subscription becomes past due.</>,
      <>Keep pressing it to run the retries on days 1, 3 and 7.</>,
    ],
    result: 'After the last retry the subscription is cancelled. To rescue it earlier, update the card to 4242.',
  },
  {
    title: 'Upgrade part-way through a period',
    steps: [
      <>Subscribe to Basic monthly.</>,
      <>Press <b>+7 days</b>.</>,
      <>On <b>Plans</b>, switch to Pro and read the price breakdown.</>,
    ],
    result: 'You pay only for the days left, less a credit for the unused days on Basic.',
  },
  {
    title: 'Downgrade',
    steps: [
      <>From Pro, switch to Basic.</>,
      <>Press <b>Simulate billing cycle</b>.</>,
    ],
    result: 'You keep Pro until the period ends, then renew on Basic at the lower price.',
  },
  {
    title: 'Cancel at period end',
    steps: [
      <>On <b>Subscription</b>, choose <b>Cancel at period end</b>.</>,
      <>Press <b>Simulate billing cycle</b>.</>,
    ],
    result: 'The subscription stays active until the end date, then ends without another charge.',
  },
];

export function Guide({ onStart }: { onStart: () => void }) {
  return (
    <section>
      <div className="section-head">
        <div>
          <h1>How this demo works</h1>
          <p className="lead">
            A real subscription takes weeks to renew. Here the app runs on its own clock, so you can move time forward and
            watch the billing happen.
          </p>
        </div>
        <button className="primary" onClick={onStart}>
          Go to plans
        </button>
      </div>

      <div className="panel">
        <h3>The billing simulator</h3>
        <dl className="definitions">
          <dt>Simulate billing cycle</dt>
          <dd>
            Jumps to the next billing date and runs billing. That could be a renewal, a payment retry, a scheduled plan change
            or a cancellation.
          </dd>
          <dt>+1, +7, +30 days</dt>
          <dd>Moves the clock by that many days and runs anything that became due. Often nothing does.</dd>
          <dt>Reset demo data</dt>
          <dd>Deletes the subscription and invoices, and sets the clock back to today.</dd>
        </dl>
      </div>

      <h2 className="subhead">Things to try</h2>
      <div className="scenarios">
        {SCENARIOS.map((s) => (
          <article key={s.title} className="panel">
            <h3>{s.title}</h3>
            <ol>
              {s.steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
            <p className="result">{s.result}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
