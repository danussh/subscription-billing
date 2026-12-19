# Design Decisions

This document records the main engineering decisions, what they trade off, and what I would
change for production.

1. [Architecture](#1-architecture)
2. [Data model](#2-data-model)
3. [Subscription state model](#3-subscription-state-model)
4. [Plan changes and proration](#4-plan-changes-and-proration)
5. [Cancellation](#5-cancellation)
6. [Billing cycle and simulated time](#6-billing-cycle-and-simulated-time)
7. [Payment failures and dunning (retry policy)](#7-payment-failures-and-dunning-retry-policy)
8. [Invoices](#8-invoices)
9. [Mock payment gateway](#9-mock-payment-gateway)
10. [Idempotency and data integrity](#10-idempotency-and-data-integrity)
11. [API design](#11-api-design)
12. [Testing strategy](#12-testing-strategy)
13. [Trade-offs and what I'd do next](#13-trade-offs-and-what-id-do-next)

---

## 1. Architecture

```
HTTP (Express) ─► Services ─► Repositories ─► SQLite
   │ Zod validation   │  │
   │ Idempotency-Key  │  └─► PaymentGateway (port) ─► MockPaymentGateway (own tables)
   │ error mapping    └────► domain/ (pure functions: proration, periods, dunning, state machine)
```

- **`domain/` is pure.** Proration, billing-period arithmetic, plan-change classification,
  the retry schedule and the state machine are plain functions with no I/O, so they can be
  unit-tested exhaustively. These are the parts where bugs cost money.
- **Services own the workflows**, and each has one job:
  - `PaymentService` collects an invoice through the gateway and records each attempt. It
    deliberately does **not** decide what a failure means.
  - `SubscriptionService` handles customer commands: subscribe, change plan, cancel,
    reactivate, update card.
  - `BillingService` handles time-driven work: renewals, period-end cancellations, scheduled
    retries. In production a cron job or queue worker would call `runDue()`.
- **The gateway is a port.** Services depend on the `PaymentGateway` interface. The mock
  lives in its own module with its own tables, standing in for "their" database.
- **All time comes from an injected `Clock`.** That makes billing simulation possible and
  keeps tests deterministic. No service calls `new Date()` directly.
- **`container.ts`** is the composition root and wires dependencies explicitly. There is no
  DI framework.

### Technology choices

The brief leaves the stack open. I optimised for three things: one-command setup for a
reviewer, strong data integrity, and few layers between the reader and the billing logic.

| Choice | Why | Alternatives considered |
|---|---|---|
| **SQLite** (better-sqlite3) | Billing data is relational and needs atomic writes and constraints. SQLite provides transactions, foreign keys, CHECKs and partial unique indexes with no server to install. better-sqlite3 is synchronous, so nothing can interleave inside `db.transaction(fn)`. | **Postgres:** my choice for production, but it adds a server or Docker to the setup. **MongoDB:** a weaker fit for relational data with cross-entity constraints. **In-memory:** loses data on restart and enforces nothing. |
| **Plain SQL, no ORM** | Constraints and transaction boundaries stay visible, and they are a key part of this design. All SQL for the billing entities sits in `repositories/`. The cost is hand-written row mapping. | Prisma, Drizzle: less boilerplate, but another layer to read through. |
| **TypeScript** | One language for server and UI. Statuses, intervals and billing reasons are union types, so an invalid value is a compile error. | Plain JavaScript: no such check. |
| **Express 5** | Small and widely known. It forwards rejected promises to the error middleware, so handlers need no wrappers. | NestJS: more structure than about 20 routes need. Fastify: equally suitable, but its speed isn't needed here. |
| **Zod** | Validates every request body at the HTTP boundary and infers its TypeScript type, so services receive well-formed input. | Hand-written checks: easy to let drift from the types. |
| **React + Vite** | Five simple screens as static files, which the API server can also serve, so `npm start` uses one port. | Next.js: server rendering and routing add nothing here. |
| **Vitest + Supertest** | Runs TypeScript directly, and covers both pure functions and real HTTP requests. | Jest: needs extra TypeScript and ESM configuration. |

**Moving to Postgres.** The schema would carry over with small changes, but the repositories
and transactions would become asynchronous, and the in-process lock would become row locks
(§10). The remaining limits of SQLite are covered in §13.

## 2. Data model

```mermaid
erDiagram
    USERS ||--o{ PAYMENT_METHODS : has
    USERS ||--o{ SUBSCRIPTIONS : has
    USERS ||--o{ INVOICES : billed
    PLANS ||--o{ SUBSCRIPTIONS : "plan_id / pending_plan_id"
    SUBSCRIPTIONS ||--o{ INVOICES : generates
    SUBSCRIPTIONS ||--o{ SUBSCRIPTION_EVENTS : "audit log"
    INVOICES ||--|{ INVOICE_LINES : contains
    INVOICES ||--o{ PAYMENT_ATTEMPTS : "paid via"
    PAYMENT_METHODS ||--o{ PAYMENT_ATTEMPTS : charged
```

| Table | Key columns | Notes |
|---|---|---|
| `users` | `id`, `email`, `credit_balance_cents` | One seeded user. `CHECK (credit_balance_cents >= 0)`. |
| `plans` | `id`, `tier`, `monthly_price_cents`, `yearly_price_cents`, `project_limit` | `tier` orders plans for upgrade/downgrade. `project_limit NULL` = unlimited. |
| `payment_methods` | `user_id`, `gateway_token`, `brand`, `last4`, `exp_month`, `exp_year`, `is_default` | **Only last4/brand/expiry plus an opaque gateway token** are stored, never the PAN or CVC. A partial unique index allows one default per user. |
| `subscriptions` | `user_id`, `plan_id`, `billing_interval`, `status`, `billing_cycle_anchor`, `current_period_start/end`, `cancel_at_period_end`, `pending_plan_id/interval`, `canceled_at`, `ended_at`, `cancellation_reason`, `version` | **Partial unique index `(user_id) WHERE status <> 'canceled'`** means at most one live subscription per user. CHECKs: `period_end > period_start`; pending plan and interval are set together; `status='canceled' ⇔ ended_at IS NOT NULL`. `version` is used for optimistic locking. |
| `invoices` | `number`, `subscription_id` (nullable), `billing_reason`, `status`, `description`, `subtotal_cents`, `credit_applied_cents`, `amount_due_cents`, `period_start/end`, `attempt_count`, `next_payment_attempt_at`, `paid_at`, `dedupe_key UNIQUE` | `subscription_id` is NULL for a failed checkout, because no subscription exists. `dedupe_key` makes renewals exactly-once. |
| `invoice_lines` | `invoice_id`, `description`, `amount_cents`, `period_start/end` | Proration shows up as a negative "unused time" line plus a positive "remaining time" line. |
| `payment_attempts` | `invoice_id`, `attempt_number`, `trigger` (`initial`/`scheduled_retry`/`manual`), `status` (`pending`/`succeeded`/`failed`), `idempotency_key UNIQUE`, `failure_code`, `gateway_charge_id` | One row per charge attempt. This is the history of failed payments. |
| `subscription_events` | `subscription_id`, `type`, `from_status`, `to_status`, `data` (JSON) | Append-only audit log of every transition. |
| `idempotency_keys` | `(user_id, key)` PK, `request_hash`, `status_code`, `response_body` | HTTP-level idempotency. |
| `app_state` | `key`, `value` | Persisted simulated-clock offset. |
| `gateway_cards`, `gateway_charges` | owned by the mock gateway | The gateway's vault and its charge ledger (`idempotency_key UNIQUE`). |

**Conventions**
- **Money is integer cents**, so there is no floating-point error. Rounding happens once per
  invoice line, half away from zero.
- **Timestamps are ISO-8601 UTC strings** from `toISOString()`. They have a fixed format and
  sort lexicographically, so `WHERE current_period_end <= ?` is correct.
- **Prices live on `plans`** (two columns) rather than a separate `prices` table. With
  exactly two intervals this is simpler. A Stripe-style `prices` table would be the next step
  for price versioning or grandfathering.
- **Subscription snapshot vs plan price.** A renewal charges the plan's *current* price. To
  keep existing customers on old prices, I would add a `price_id` on the subscription that
  points to an immutable price row.

## 3. Subscription state model

Statuses: `active`, `past_due`, `canceled`. Two flags modify `active`:
`cancel_at_period_end` and a pending (scheduled) plan change.

```
                    renewal ok / upgrade / downgrade applied
                   ┌──────────────┐
                   ▼              │
 checkout ok ──► ACTIVE ──────────┘
                 │   ▲  │
   renewal fails │   │  │ cancel immediately, or
                 ▼   │  │ period end with cancel_at_period_end
             PAST_DUE│  │
   retry ok / card ──┘  ▼
   updated & paid     CANCELED  (terminal)
                 │      ▲
                 └──────┘ retries exhausted, or cancel immediately
```

| From → To | Trigger |
|---|---|
| ∅ → `active` | Checkout payment succeeds. **A failed checkout creates no subscription.** |
| `active` → `active` | Renewal succeeds, upgrade, scheduled downgrade applied |
| `active` → `past_due` | Renewal payment fails |
| `past_due` → `active` | Scheduled retry succeeds, or a card update triggers a successful retry |
| `past_due` → `canceled` | Retries exhausted (`payment_failed`), or cancel immediately |
| `active` → `canceled` | Cancel immediately, or period end reached with `cancel_at_period_end` |
| `canceled` → anything | Not allowed. Resubscribing creates a new subscription. |

The transition table is in `domain/subscriptionStateMachine.ts`.
`SubscriptionRepository.update()` checks every status change against it, so the rule cannot
be bypassed. Every transition also writes a `subscription_events` row.

**Why no `incomplete` or `trialing` status?** The spec says a failed checkout creates no
subscription. So the subscription row is inserted only after the first charge succeeds, and
the per-user lock covers the gap (see §10). Trials are out of scope.

**What a user may do in each state**

| Action | active | active + cancel scheduled | past_due | canceled |
|---|---|---|---|---|
| Upgrade/downgrade | ✅ | ❌ resume first | ❌ pay first | ❌ |
| Cancel at period end | ✅ (idempotent) | ✅ no-op | ❌ use immediate | ❌ |
| Cancel immediately | ✅ | ✅ | ✅ (voids open invoice) | ❌ |
| Reactivate | – | ✅ | – | ❌ (resubscribe) |
| Update card | ✅ | ✅ | ✅ + immediate retry | ✅ |

Plan changes are blocked while past due so that a customer with an unpaid invoice cannot
take on a bigger one. They are blocked while a cancellation is scheduled to avoid ambiguity:
should an upgrade cancel the cancellation? An explicit *Resume* is clearer than guessing.

## 4. Plan changes and proration

### Upgrade or downgrade?

Classified in `domain/planChange.ts`:
1. Higher `tier` → **upgrade**. Lower `tier` → **downgrade**.
2. Same tier: monthly → yearly is an **upgrade** (longer commitment, more paid upfront).
   Yearly → monthly is a **downgrade**.

So, for example, *Pro yearly → Enterprise monthly* counts as an upgrade.

### Policy: upgrades apply immediately, downgrades at period end

**Upgrades take effect immediately, prorated.** The customer wants the bigger plan now, and
we collect the extra money now.

**Downgrades take effect at the end of the current billing period.** Reasons:
- **The customer already paid for the period.** Downgrading immediately means a refund or
  credit for the unused higher tier. That adds money movement and complexity for little
  customer benefit, since they keep the higher plan until renewal anyway.
- **It prevents abuse.** Otherwise a customer could upgrade, use Enterprise for a day, then
  downgrade and get most of the money back as credit.
- **Entitlements stay predictable.** Features such as a project limit don't disappear in the
  middle of a cycle. The customer has until the period end to get under the new limit.
- This matches what Stripe, Chargebee, and most SaaS products do by default.

A downgrade is stored as `pending_plan_id` / `pending_interval`. It can be withdrawn
(`DELETE /scheduled-change`), replaced by another downgrade, or cleared by an upgrade. At
renewal, `BillingService` applies it **before** creating the renewal invoice, so the invoice
charges the new, lower price. If the interval changes (yearly → monthly), the billing cycle
anchor moves to that boundary.

### Proration formula

Implemented in `domain/proration.ts`. Time is measured to the millisecond.

```
f = (period_end − change_at) / (period_end − period_start)        ∈ [0, 1]

Same billing interval: the billing anchor and period end are kept
    credit = round(old_price × f)              line: "Unused time on <old> after <date>"   (negative)
    charge = round(new_price × f)              line: "Remaining time on <new> after <date>"
    net    = charge − credit

Interval changes (e.g. monthly → yearly): the cycle restarts at change_at
    credit = round(old_price × f)
    charge = new_price                         full price of the new period
    net    = charge − credit
```

- `net > 0`: an invoice (`billing_reason = subscription_update`) is created and **charged
  immediately**. Any existing account credit is applied first. If the charge is declined,
  the invoice is marked `failed`, the API returns **402**, and **the subscription is left
  unchanged**.
- `net < 0`: possible only when the interval changes, for example *Pro yearly ($300) →
  Enterprise monthly ($100)* early in the year. The invoice gets status `credited`, and
  `|net|` is added to `users.credit_balance_cents`. Later invoices apply that credit
  automatically through `credit_applied_cents`. An invoice that credit covers in full is
  marked paid without calling the gateway.
- **Rounding.** Each line is rounded to whole cents separately, so the lines always add up
  exactly to the invoice total. A customer adding up the lines gets the same number.

**Worked example** (also a test). Basic monthly, period Jan 1 → Feb 1 (31 days). Upgrade to
Pro monthly on Jan 16, so 16 of 31 days remain:

| Line | Calculation | Amount |
|---|---|---|
| Unused time on Basic (monthly) | −round(1000 × 16/31) = −round(516.13) | −$5.16 |
| Remaining time on Pro (monthly) | round(3000 × 16/31) = round(1548.39) | $15.48 |
| **Charged now** | | **$10.32** |

The renewal date stays Feb 1, when the full Pro price ($30) is charged.

**Why the cycle restarts on an interval change.** Keeping a monthly anchor on a yearly plan
(or the reverse) produces odd partial periods. Restarting at the change date and crediting
the unused old period is simple, and it's what Stripe does on interval changes.

`GET /subscriptions/:id/change-plan/preview` runs the same calculation with no side effects.
The UI shows that quote before the customer confirms.

## 5. Cancellation

| Mode | Behaviour |
|---|---|
| **Immediately** | `status = canceled`, `ended_at = now`. Any open (dunning) invoice is **voided** so it is never retried. **No refund** for unused time (assumption). The proration function could credit it in one line if the business wants that. |
| **At period end** | `cancel_at_period_end = true` and `canceled_at = now` (when it was requested). The subscription stays `active` with full access until `current_period_end`. Then the billing run sets it to `canceled` (`ended_at = period_end`) and **no renewal invoice is created**. It can be undone with `POST /reactivate`. Any pending downgrade is cleared. |

A past-due subscription can only be cancelled immediately. Its period has already ended, so
"cancel at period end" has no meaning there.

## 6. Billing cycle and simulated time

**Billing periods** (`domain/billingPeriod.ts`):
- Calendar months in UTC, clamped to the end of shorter months (Jan 31 + 1 month = Feb 28/29).
- **Anchored to `billing_cycle_anchor`**, not chained from the previous period end. Chaining
  drifts (Jan 31 → Feb 28 → Mar 28 → …). Anchoring gives Jan 31 → Feb 28 → **Mar 31** →
  Apr 30.

**The clock.** `SimulatedClock` returns `Date.now() + offset`, and the offset is stored in
`app_state`, so time travel survives restarts and real time keeps flowing.
`ManualClock` gives tests full control.

**The billing run** (`BillingService.runDue()`) is what a scheduler would call. It is safe to
call at any time, any number of times, including concurrently. Each pass:
1. Finds `active` subscriptions with `current_period_end <= now`. For each, under the user's
   lock, it re-reads and re-checks the row, then does one of:
   - `cancel_at_period_end` → `canceled`
   - otherwise applies any scheduled downgrade, creates the renewal invoice (with a dedupe
     key), and charges it. Success extends the period. Failure moves the subscription to
     `past_due`.
2. Finds `open` invoices with `next_payment_attempt_at <= now` and runs the scheduled retry.
3. Repeats until nothing is due. A big clock jump (+365 days) therefore catches up on all 12
   monthly renewals, interleaved correctly with any failures. A guard caps the number of
   passes.

**Simulation endpoints:**
- `POST /billing/simulate-cycle` (the UI's **▶ Simulate billing cycle** button) jumps
  straight to the user's next billing event (the period end, or the next retry when past
  due) and runs billing. One click is one meaningful step.
- `POST /billing/advance-clock {days}` moves the clock by a fixed amount and runs billing.
- `POST /billing/run` runs billing at the current time.

## 7. Payment failures and dunning (retry policy)

```
attempt 1   T        renewal at period end      fails → PAST_DUE, invoice stays `open`
attempt 2   T + 1d   scheduled retry
attempt 3   T + 3d   scheduled retry
attempt 4   T + 7d   last scheduled retry       fails → invoice `failed`, subscription CANCELED (payment_failed)
```

- **The schedule is fixed offsets from the first failure,** `RETRY_SCHEDULE_DAYS = [1, 3, 7]`
  in `domain/dunning.ts`. That is 4 automatic attempts over a week. Spreading attempts out
  covers the usual temporary causes (insufficient funds before payday, a bank risk block)
  without hammering the card. Fixed offsets are easy to explain to a customer ("we'll try
  again on Feb 4"), and the next attempt time is stored on the invoice
  (`next_payment_attempt_at`), so it shows in the UI and the API.
- **Customer-initiated retry.** Updating the card while past due retries the open invoice
  **immediately** with `trigger = manual`. Manual attempts **don't use up the automatic retry
  budget** and **don't change the schedule**, so a customer who mistypes a new card isn't
  pushed closer to cancellation.
- **Access while past due.** The subscription keeps access during the grace period (status
  `past_due`, which the UI shows with a banner). Revoking access is a product decision. A
  real system might restrict features in this state.
- **What recovery pays for.** When a retry succeeds, the subscription becomes `active` for the
  **period the invoice was for** (`invoice.period_start → period_end`), which starts at the old
  period end. The customer does not get the grace days for free, and the billing cycle keeps
  its anchor.
- **Automatic cancellation** happens after the last retry fails: the invoice becomes
  `failed`, and the subscription becomes `canceled` with
  `cancellation_reason = payment_failed`.
- **Failed upgrade or checkout charges are not retried.** The customer is in the flow, so
  they see the 402 right away and can try another card.

## 8. Invoices

An invoice is created for **every** money event:

| Event | `billing_reason` | Resulting status |
|---|---|---|
| Checkout succeeds | `subscription_create` | `paid` |
| Checkout fails | `subscription_create` | `failed` (`subscription_id` NULL, attempt recorded) |
| Renewal succeeds | `subscription_cycle` | `paid` |
| Renewal fails | `subscription_cycle` | `open` during dunning, then `paid` (recovered), `failed` (retries exhausted) or `void` (cancelled) |
| Upgrade with net charge | `subscription_update` | `paid`, or `failed` if declined |
| Upgrade with net credit | `subscription_update` | `credited` |

Each invoice includes the **date** (`created_at`), the **amount** (`subtotal_cents`,
`credit_applied_cents`, `amount_due_cents`), the **status**, a human-readable
**description**, line items, the service period, and the full list of **payment attempts**
with failure codes and messages.

**One invoice per billing event, many attempts per invoice.** I did not create a new invoice
for each retry. A renewal is one debt, so one invoice plus several `payment_attempts`
matches reality: there is one thing owed and several tries to collect it. The full history
of failed attempts is still kept. This is also Stripe's model.

**Account credit** is recorded on the invoice when it is created and deducted from the
balance only when the invoice is paid. If the invoice fails or is voided, the customer keeps
the credit.

## 9. Mock payment gateway

`gateway/mockPaymentGateway.ts` implements the `PaymentGateway` port:

```ts
tokenizeCard(card) → { token, brand, last4, expMonth, expYear }
charge(amountCents, paymentMethodToken, { idempotencyKey }) → { chargeId, status, failureCode, failureMessage, replayed }
```

It has its own tables (`gateway_cards`, `gateway_charges`) that the application never
touches. It optionally simulates latency, which helps the concurrency tests.

### Failure triggers (deterministic)

Behaviour depends on the card's last four digits. These mirror Stripe's test cards.

| Last 4 | Result |
|---|---|
| `0002` | Always `card_declined` |
| `9995` | Always `insufficient_funds` |
| `0341` | First charge succeeds, every later charge is `card_declined`. **This is how to demo a renewal failure:** checkout works, the renewal doesn't. The rule depends only on the number of successful charges on that token, so it is deterministic. |
| any | `expired_card` if the card's expiry month is in the past **at charge time** (simulated clock), so a card can expire in the middle of a subscription |
| other | Succeeds |

Malformed requests are a different category from declines and raise `GatewayError`: a
number that fails Luhn, a bad CVC, an amount ≤ 0, or reuse of an idempotency key. The API
maps a malformed card to 400, not 402.

### Idempotency strategy (gateway level)

- `charge` **requires** an idempotency key. The gateway stores each charge with its key
  (`UNIQUE`) and a SHA-256 hash of `(amount, token, currency)`.
- **Same key and same parameters** return the stored result with `replayed: true`. No second
  charge happens, whether the original succeeded or failed.
- **Same key with different parameters** is rejected with `idempotency_key_reused`. That
  would be a client bug, and silently charging is the worst possible response to it.
- The gateway checks for an existing key both before and after its simulated network delay,
  so concurrent calls with the same key produce one charge (tested).
- **How the application picks the key.** It is deterministic: `"<invoice_id>:attempt:<n>"`.
  The key is written to `payment_attempts` (status `pending`) **in a committed transaction
  before the gateway is called**. If the process crashes or the gateway times out after
  charging, the attempt stays `pending`. The next run finds the pending attempt and re-sends
  the **same key**, and the gateway returns the original outcome. A test simulates exactly
  this: the gateway charges the card, then the response is lost.

## 10. Idempotency and data integrity

Duplicate charges are prevented at four independent layers:

| Layer | Mechanism | Protects against |
|---|---|---|
| **HTTP** | `Idempotency-Key` header. `(user, key)` is claimed atomically, the final response (2xx/4xx) is stored and replayed, the same key with a different body returns 422, the same key while the first request is still running returns 409, and 5xx releases the key. Only a hash of the body is stored, never the card number. | Double-clicks, client and network retries |
| **Business invariants in the DB** | Partial unique index (one live subscription per user). `invoices.dedupe_key = cycle:<sub>:<period_start>` (one renewal invoice per period). `payment_attempts.idempotency_key UNIQUE`. CHECK constraints (credit ≥ 0, period ordering, status ⇔ ended_at). | Logic bugs, racing billing runs |
| **Concurrency** | A per-user async mutex (`lib/mutex.ts`) serialises every billing operation for a user, both customer commands and billing runs. Inside the lock, rows are re-read and preconditions re-checked. Subscription updates also use **optimistic locking** (`WHERE version = ?`) as a second safeguard. | Two requests both passing the "no subscription yet" check across the `await` on the gateway |
| **Gateway** | Deterministic per-attempt idempotency key, recorded before the call (§9) | Crashes and timeouts between charging and recording the result |

**Transactions.** All database writes for one logical step run in one SQLite transaction.
The gateway call is never inside a transaction, because a database transaction should never
be held open across a network call. Instead, the work is split into
*prepare (commit) → external call → record (commit)*, and the deterministic idempotency key
makes it safe to re-run.

The tests cover these guarantees directly: concurrent checkouts lead to exactly one charge,
concurrent billing runs lead to exactly one renewal charge, repeated runs don't double-charge,
and a lost gateway response is recovered without a second charge. Removing the mutex makes
two tests fail.

**Multi-instance deployment.** The in-process mutex only works with a single process. With
several API or worker instances I would use Postgres with `SELECT … FOR UPDATE` on the
subscription or user row, or advisory locks, for the same critical sections. Billing runs
would claim work with `FOR UPDATE SKIP LOCKED`. The database constraints and idempotency keys
already work across processes.

## 11. API design

- **Resource-oriented REST**: `/plans`, `/subscriptions`, `/invoices`. State changes that
  aren't simple CRUD are modelled as sub-resource actions (`POST /subscriptions/:id/cancel`,
  `/change-plan`, `/reactivate`), because a cancellation is a domain command with rules,
  not a field update.
- **`GET /subscription` (singular)** returns the current user's subscription. The UI needs
  this constantly, and in this model a user has one live subscription.
- **Preview endpoint** (`GET …/change-plan/preview`) runs the exact code path
  `change-plan` uses, so the price shown is the price charged.
- **Status codes carry meaning.** 402 for declines (with the failed `invoiceId`), 409 for
  "not allowed in this state" with a stable `code`, 400 for validation, 422 for idempotency
  misuse. Clients branch on `error.code`, never on the message text.
- **Responses are camelCase DTOs.** Internal fields such as `gatewayToken` are stripped from
  responses.
- **Simulation and reset endpoints** live under `/billing/*` and `/dev/*`. In production they
  would be removed or put behind admin auth, and a scheduler would call `runDue()`.

## 12. Testing strategy

`npm test` runs 65 tests in about 0.3 s. Each test gets a fresh in-memory SQLite database
and a `ManualClock`.

| File | Covers |
|---|---|
| `domain.test.ts` | Month clamping, anchor without drift, proration (half period, rounding, interval change, net credit), upgrade/downgrade classification, retry schedule, state machine, Luhn |
| `gateway.test.ts` | Each failure trigger, expiry at charge time, idempotent replay, concurrent same-key calls, key reuse with different parameters, invalid input |
| `subscriptions.test.ts` | Checkout success and failure (no subscription, failed invoice), only last4 stored, duplicate and concurrent checkout, upgrade amounts and anchor, monthly → yearly, net credit applied over later renewals, declined upgrade leaves state unchanged, scheduled downgrade applied at renewal, yearly → monthly, both cancel modes, reactivate, guards |
| `billing.test.ts` | Renewal, repeated and concurrent runs, 12-month catch-up, Jan 31 anchor, **crash recovery with no double charge**, past-due transition, full dunning schedule and auto-cancel, recovery through card update and through scheduled retry, manual retries outside the budget, immediate cancel voids the open invoice, audit log |
| `api.test.ts` | Request/response contracts, 402/400/404/409/422 shapes, Idempotency-Key replay, token never exposed |

I checked that the suite catches real regressions by breaking the code on purpose. Shortening
the retry schedule fails 3 tests. Removing the per-user lock fails the 2 concurrency tests.

`ManualClock` can also **tick on every read** (`tickMs`). This catches code that reads the clock
twice and assumes both reads return the same instant. Manual testing found one such bug: the
upgrade path took its period end and its new anchor from different clock reads, 1 ms apart,
which created a 1 ms billing period. A regression test now covers it.

## 13. Trade-offs and what I'd do next

| Decision | Trade-off |
|---|---|
| SQLite + in-process lock | Zero-setup and fully transactional, but only for a single instance. For production: Postgres plus row locks (§10). |
| Synchronous billing run triggered by API | Simple and observable for a demo. For production: a scheduler plus a queue, with one job per subscription so a slow gateway can't stall everyone. |
| Prices on the `plans` row | Simple, but a price change affects existing subscribers at their next renewal. A versioned `prices` table would fix that. |
| No refund on immediate cancel | A simple, common policy. It is a one-line change to credit unused time with the existing proration function. |
| Credit balance instead of refunds to the card | Avoids building refunds in the mock gateway. Real systems usually offer both. |
| Downgrade timing not configurable | Period-end only, as justified in §4. Could become a per-plan or per-request option. |
| Dunning schedule in code | Easy to test. In production it would be configuration, and each failure would trigger customer emails (out of scope). |
| Past-due subscriptions keep access | Friendlier during temporary card problems. Some businesses would restrict access. |

**Next steps:** webhook-style domain events (outbox table) for notifications and analytics;
entitlement checks such as project limits enforced by plan; versioned prices; refunds and
credit notes; Postgres plus a worker process; authentication and multi-user support;
end-to-end UI tests with Playwright.
