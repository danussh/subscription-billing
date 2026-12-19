# Subscription Management System

A simplified subscription billing system (in the spirit of Stripe Billing / Chargebee) with a
mock payment gateway. It covers plans, checkout, upgrades and downgrades with proration,
both kinds of cancellation, recurring billing simulation, dunning (payment retries), and
invoices.

- **Backend:** Node 20, TypeScript, Express 5, SQLite (better-sqlite3), Zod
- **Frontend:** React 19 + Vite
- **Tests:** Vitest + Supertest (65 tests: domain math, gateway, services, HTTP)

Design rationale, schema, state model, proration formula and retry policy are in
**[DECISIONS.md](./DECISIONS.md)**.
Diagrams of the system and its main flows are in **[ARCHITECTURE.md](./ARCHITECTURE.md)**.

---

## Setup

Requires **Node.js ≥ 20**.

```bash
npm install          # installs both workspaces (server, web)

npm run dev          # API on :3001 + UI on :5173 with hot reload → open http://localhost:5173
# or
npm start            # builds the UI and serves UI + API from one port → open http://localhost:3001

npm test             # run the test suite
npm run typecheck    # typecheck server and web
```

Data lives in `server/billing.db` (SQLite) and is created and seeded on first boot. Use the
**Reset demo data** button in the UI (or `POST /api/dev/reset`) to start fresh.

| Env var              | Default             | Purpose                                         |
| -------------------- | ------------------- | ----------------------------------------------- |
| `PORT`               | `3001`              | API port                                        |
| `DB_FILE`            | `server/billing.db` | SQLite file (`:memory:` works too)              |
| `GATEWAY_LATENCY_MS` | `300`               | Simulated gateway round-trip delay              |

## Test cards

Failures are deterministic and depend on the **last four digits** of the card. Any future
expiry and any 3–4 digit CVV work. The checkout form has one-click buttons for each card.

| Card number           | Behaviour                                                              |
| --------------------- | ---------------------------------------------------------------------- |
| `4242 4242 4242 4242` | Always succeeds                                                        |
| `4000 0000 0000 0002` | Always declined (`card_declined`)                                      |
| `4000 0000 0000 9995` | Always declined (`insufficient_funds`)                                 |
| `4000 0000 0000 0341` | **First charge succeeds, every later charge is declined.** Check out with it, then simulate a renewal to see dunning. |
| Any card past expiry  | Declined at charge time (`expired_card`)                               |
| Fails Luhn check      | Rejected at tokenisation with `400 invalid_number`                     |

## Demo walkthrough

The **How it works** tab in the app explains the simulator and lists short scenarios to try.

1. **Plans** → choose a billing period → **Select** a plan → pay with `…4242`. You get an
   active subscription and a paid invoice.
2. **Upgrade:** on Plans, pick a higher tier. A proration preview appears. Confirm to be
   charged the prorated difference right away.
3. **Downgrade:** pick a lower tier. It is scheduled for the period end (shown as a banner),
   and you can withdraw it.
4. **Proration credit:** reset, subscribe to **Pro yearly** ($300), then switch the toggle to
   **Monthly** and pick **Enterprise** ($100/month). The unused yearly time is worth more than
   the new price, so you get a **credited** invoice of −$200 and a $200 account credit. The
   next two renewals are paid from that credit, so the card isn't charged.
5. **▶ Simulate billing cycle** (right sidebar) jumps the simulated clock to the next billing
   event and runs billing. A renewal invoice appears, or the scheduled downgrade is applied.
6. **Dunning:** reset, then subscribe with `…0341`. Simulate a cycle: the renewal fails and
   the subscription goes **Past due**. Each further simulation runs the next retry
   (day +1, +3, +7). After the last one the subscription is **cancelled automatically**.
   You can also **Update card** to `…4242` while past due, which retries straight away and
   reactivates the subscription.
7. **Cancel:** press **Cancel subscription**, then choose *Cancel at period end* (can be undone with *Resume*) or *Cancel immediately*.
8. **Invoices:** click a row to see its line items, credit applied, and every payment attempt.

## Requirements coverage

Where each requirement in the brief is implemented (all paths under `server/src` unless noted).

| Requirement | Implementation | Code |
| ----------- | -------------- | ---- |
| 1. Seed Basic / Pro / Enterprise | Seeded on boot. Prices are in cents, and a `null` project limit means unlimited | `db/seed.ts` |
| 2. Subscribe; a successful payment creates an active subscription and an invoice | The subscription row is created only after the charge succeeds | `services/subscriptionService.ts` (`subscribe`) |
| 2. A failed payment creates no subscription and shows an error | `402` with the decline reason plus a `failed` invoice. The UI says no subscription was created | `subscribe`, `web/src/components/Checkout.tsx` |
| 3. Upgrade / downgrade with proration | Upgrades are immediate and prorated. Downgrades are scheduled for period end. See DECISIONS §4 | `domain/planChange.ts`, `domain/proration.ts`, `changePlan` |
| 4. Cancel immediately / at period end | Both, and a period-end cancellation can be undone | `cancel`, `services/billingService.ts` (`renew`) |
| 5. Simulate a billing cycle (API or UI) | `POST /billing/simulate-cycle` and the sidebar button. Success extends the period and creates an invoice; failure sets Past due | `billingService.ts` (`simulateNextCycle`, `renew`) |
| 6. Deterministic failures, retry policy, auto-cancel | Card `…0002` and others fail (see Test cards). Retries on day +1, +3, +7, then the subscription is cancelled. See DECISIONS §7 | `gateway/mockPaymentGateway.ts`, `domain/dunning.ts`, `billingService.ts` (`retryScheduled`) |
| 7. Invoices: initial, renewal, proration charge and credit, failed | `billingReason` plus statuses `paid`, `open`, `failed`, `void`, `credited`. Each invoice has a date, amount, status, description, line items and payment attempts | `repositories/invoiceRepository.ts`, `web/src/components/InvoiceHistory.tsx` |
| Mock gateway as a separate module, idempotent | A `PaymentGateway` interface and a mock with its own tables. Idempotency keys are derived from the attempt. See DECISIONS §9–10 | `gateway/`, `services/paymentService.ts` |
| Data model: User, Plans, Subscription, Payment Method, Invoice | Plus invoice lines, payment attempts, an audit log and idempotency keys. Cards are stored as brand and last4 only | `db/schema.ts`, DECISIONS §2 |
| REST APIs | See [API](#api) below | `http/routes/index.ts` |
| UI: plans, checkout, dashboard, invoices, simulate button | One component for each | `web/src/components/` |
| Tests for critical business logic | 65 tests covering proration, billing periods, gateway, plan changes, dunning, crash recovery and HTTP | `server/test/` |

---

## API

Base URL: `/api`. All amounts are **integer cents** (USD). Timestamps are ISO-8601 UTC.
Every request acts as the single seeded user `usr_demo`, because authentication is out of scope.

### Conventions

- **Errors** use one shape: `{ "error": { "code": "card_declined", "message": "…", ...details } }`

  | Status | Meaning                                                                    |
  | ------ | -------------------------------------------------------------------------- |
  | 400    | Validation error (`validation_error`, `invalid_number`, `no_change`, …)    |
  | 402    | Payment declined (`card_declined`, `insufficient_funds`, `expired_card`); includes `invoiceId` |
  | 404    | Unknown resource                                                           |
  | 409    | Not allowed in the current state (`already_subscribed`, `subscription_past_due`, `cancellation_scheduled`, …) |
  | 422    | `Idempotency-Key` reused with a different request body                     |

- **Idempotency:** send `Idempotency-Key: <uuid>` on any `POST`/`PUT`/`DELETE`. Repeating the
  same key with the same body replays the original response (with header
  `Idempotent-Replayed: true`) without running the request again. The UI sends a key on every
  mutation.

### Plans

| Method | Path         | Description              |
| ------ | ------------ | ------------------------ |
| GET    | `/plans`     | List plans (by tier)     |

```json
{ "data": [ { "id": "basic", "name": "Basic", "tier": 1, "monthlyPriceCents": 1000,
              "yearlyPriceCents": 10000, "projectLimit": 1, "features": ["1 project", "…"] }, … ] }
```

### Account and payment method

| Method | Path              | Description                                                                 |
| ------ | ----------------- | --------------------------------------------------------------------------- |
| GET    | `/me`             | User (incl. `creditBalanceCents`), default card (brand/last4/expiry), simulated `now`, test cards |
| PUT    | `/payment-method` | Replace the default card. **If the subscription is past due, the open invoice is retried immediately.** |

```http
PUT /api/payment-method
{ "card": { "number": "4242424242424242", "expMonth": 12, "expYear": 2030, "cvc": "123" } }

200 { "paymentMethod": { "brand": "visa", "last4": "4242", … },
      "subscription": { … },
      "retry": { "attempted": true, "recovered": true } }
```

### Subscriptions

| Method | Path                                                         | Description                                       |
| ------ | ------------------------------------------------------------ | ------------------------------------------------- |
| GET    | `/subscription`                                              | The current subscription: the live one, or the most recent cancelled one, or `null` |
| POST   | `/subscriptions`                                             | **Subscribe** (checkout)                          |
| GET    | `/subscriptions/:id`                                         | Get one subscription                              |
| GET    | `/subscriptions/:id/change-plan/preview?planId=&interval=`   | Proration quote, no side effects                  |
| POST   | `/subscriptions/:id/change-plan`                             | **Upgrade** (immediate, prorated) or **downgrade** (scheduled) |
| DELETE | `/subscriptions/:id/scheduled-change`                        | Withdraw a scheduled downgrade                    |
| POST   | `/subscriptions/:id/cancel`                                  | **Cancel**, `{ "mode": "immediate" \| "period_end" }` |
| POST   | `/subscriptions/:id/reactivate`                              | Undo a `period_end` cancellation                  |
| GET    | `/subscriptions/:id/events`                                  | Audit log of state transitions                    |

**Subscribe**

```http
POST /api/subscriptions
Idempotency-Key: 2b0c…
{ "planId": "pro", "interval": "month",
  "card": { "number": "4242424242424242", "expMonth": 12, "expYear": 2030, "cvc": "123" } }

201 { "subscription": { "id": "sub_…", "status": "active", "planId": "pro",
                        "billingInterval": "month",
                        "currentPeriodStart": "2026-01-01T00:00:00.000Z",
                        "currentPeriodEnd":   "2026-02-01T00:00:00.000Z",
                        "cancelAtPeriodEnd": false, "pendingPlanId": null,
                        "plan": { … }, "openInvoice": null,
                        "upcomingRenewal": { "at": "2026-02-01…", "amountCents": 3000, … } },
      "invoice": { "id": "in_…", "number": 1001, "status": "paid", "amountDueCents": 3000,
                   "lines": [ … ], "attempts": [ … ] } }

402 { "error": { "code": "card_declined", "message": "Your card was declined.", "invoiceId": "in_…" } }
409 { "error": { "code": "already_subscribed", … } }
```

**Change plan**

```http
POST /api/subscriptions/sub_…/change-plan
{ "planId": "enterprise", "interval": "month" }

200 { "subscription": { … },
      "quote": { "kind": "upgrade", "effective": "immediate", "resetsBillingCycle": false,
                 "lines": [ { "description": "Unused time on Pro (monthly) after Jan 16, 2026", "amountCents": -1548 },
                            { "description": "Remaining time on Enterprise (monthly) after Jan 16, 2026", "amountCents": 5161 } ],
                 "netCents": 3613, "creditAppliedCents": 0, "amountDueNowCents": 3613, "creditToBalanceCents": 0 },
      "invoice": { … } }               // null for a downgrade (kind: "downgrade", effective: "period_end")
```

### Invoices

| Method | Path            | Description                                                   |
| ------ | --------------- | ------------------------------------------------------------- |
| GET    | `/invoices`     | Invoice history, newest first, with `lines` and `attempts`    |
| GET    | `/invoices/:id` | One invoice                                                   |

Each invoice has `createdAt` (date), `subtotalCents` / `amountDueCents` (amount), `status`
(`paid`, `open`, `failed`, `void`, `credited`), `description`, `billingReason`
(`subscription_create`, `subscription_cycle`, `subscription_update`), the service period,
and the list of payment attempts with failure codes.

### Billing simulation

| Method | Path                     | Description                                                                 |
| ------ | ------------------------ | --------------------------------------------------------------------------- |
| POST   | `/billing/simulate-cycle`| Jump the clock to the user's next billing event (period end, or next retry if past due) and run billing |
| POST   | `/billing/advance-clock` | `{ "days": 7 }`: move the clock forward, then run everything that is due    |
| POST   | `/billing/run`           | Run due billing at the current simulated time (what a cron job would call)  |
| GET    | `/billing/clock`         | Current simulated time                                                      |
| POST   | `/dev/reset`             | Wipe data, re-seed, reset the clock                                         |

```json
POST /api/billing/simulate-cycle
200 { "now": "2026-02-01T00:00:00.000Z",
      "events": [ { "type": "payment_failed", "subscriptionId": "sub_…", "invoiceId": "in_…",
                    "message": "Renewal payment failed (Your card was declined.). Subscription is past due; next retry Feb 2, 2026" } ] }
```

Event types: `subscription_renewed`, `payment_failed`, `payment_retry_failed`,
`payment_recovered`, `scheduled_change_applied`, `subscription_canceled`.

---

## Project structure

```
server/src
  domain/         Pure business rules, no I/O: proration, billing periods, plan-change
                  classification, dunning schedule, subscription state machine
  gateway/        PaymentGateway port + MockPaymentGateway (its own tables, deterministic failures, idempotency)
  repositories/   SQL access and row ↔ domain mapping
  services/       PaymentService (collect invoice), SubscriptionService (customer commands),
                  BillingService (renewals, retries, period-end cancellation)
  http/           Express app, routes, Zod schemas, idempotency and error middleware
  lib/            Clock (simulated time), per-user mutex, errors, ids
  db/             Schema, seed
  container.ts    Composition root (dependency wiring)
server/test       domain, gateway, subscriptions, billing, api tests
web/src           React UI: PlanSelection, Checkout, Dashboard, InvoiceHistory, BillingSimulator, Guide
```

## Assumptions

- One hard-coded user with no authentication. Every handler reads the user id from
  `res.locals.userId`, so adding real auth only touches one middleware.
- A user can have **at most one live subscription** (enforced by a partial unique index).
  Resubscribing after cancellation creates a new subscription.
- USD only. No taxes, coupons, or refunds to the card. Proration credits go to an
  **account credit balance** that is applied automatically to future invoices.
- **Cancel immediately** gives no refund for unused time. This is common SaaS policy, and it
  is a one-line change to credit the unused time with the existing proration function.
- **Downgrades take effect at period end** and **upgrades immediately**. The reasoning is in
  DECISIONS.md.
- Each user keeps one default card. Updating it creates a new payment method and leaves the
  old ones in place for the audit trail.
- Time is **simulated** with a persisted clock offset. Real wall-clock time still advances,
  so the clock never goes backwards.
- Single process. Concurrency control is a per-user in-process lock plus database constraints.
  DECISIONS.md explains what changes for multiple instances.
