# Architecture

A visual overview of the system. The reasoning behind each choice is in
[DECISIONS.md](./DECISIONS.md), and the API reference is in the [README](./README.md#api).

1. [System overview](#1-system-overview)
2. [Checkout](#2-checkout)
3. [Plan changes](#3-plan-changes)
4. [Renewals and retries](#4-renewals-and-retries)
5. [Subscription states](#5-subscription-states)
6. [Where duplicate charges are stopped](#6-where-duplicate-charges-are-stopped)
7. [Known limit: crashes during checkout or an upgrade](#7-known-limit-crashes-during-checkout-or-an-upgrade)

---

## 1. System overview

```mermaid
flowchart TD
    UI["React UI<br/>web/src"]
    HTTP["HTTP layer<br/>Express routes, Zod validation, Idempotency-Key"]

    subgraph SERVICES["Services: run the workflows"]
        SUBS["SubscriptionService<br/>subscribe, change plan, cancel"]
        BILL["BillingService<br/>renewals, retries, period-end cancellation"]
        PAY["PaymentService<br/>collects an invoice, records each attempt"]
    end

    DOMAIN["Domain: pure rules<br/>proration, billing periods, retry schedule, state machine"]
    CLOCK["Clock<br/>simulated time"]
    REPOS["Repositories<br/>SQL"]
    PORT["PaymentGateway<br/>interface"]
    MOCK["MockPaymentGateway<br/>deterministic failures"]
    DB[("SQLite")]

    UI -->|"REST, JSON"| HTTP
    HTTP --> SUBS
    HTTP --> BILL
    SUBS --> PAY
    BILL --> PAY
    SERVICES --> DOMAIN
    SERVICES --> CLOCK
    SERVICES --> REPOS
    PAY --> PORT
    SUBS -->|"tokenise card"| PORT
    MOCK -.->|implements| PORT
    REPOS --> DB
    MOCK -->|"its own tables"| DB
```

- The domain layer does no I/O, so the billing rules can be tested on their own.
- Services depend on the gateway interface, not the mock. A real provider would be a new
  implementation of that interface.
- `server/src/container.ts` wires everything together.

## 2. Checkout

The subscription is created only after the payment succeeds.

```mermaid
sequenceDiagram
    actor User
    participant API
    participant Subs as SubscriptionService
    participant Pay as PaymentService
    participant GW as Gateway
    participant DB as SQLite

    User->>API: POST /subscriptions with plan, interval and card
    API->>Subs: subscribe (holding the user lock)
    Subs->>GW: tokenise card
    GW-->>Subs: token, brand, last4
    Subs->>DB: save card (brand and last4 only)
    Subs->>DB: create invoice (open)
    Subs->>Pay: collect invoice
    Pay->>DB: save attempt (pending) with its idempotency key
    Pay->>GW: charge amount with the same key
    alt Payment succeeds
        GW-->>Pay: succeeded
        Pay->>DB: attempt succeeded, invoice paid
        Subs->>DB: create subscription (active)
        API-->>User: 201 with subscription and invoice
    else Payment is declined
        GW-->>Pay: declined
        Pay->>DB: attempt failed
        Subs->>DB: invoice failed
        API-->>User: 402 with the reason, no subscription
    end
```

## 3. Plan changes

```mermaid
flowchart TD
    START["Customer picks another plan"] --> KIND{"Upgrade or downgrade?"}
    KIND -->|Downgrade| SCHED["Save it as a scheduled change<br/>No charge or credit now"]
    SCHED --> RENEW["Applied at the next renewal"]
    KIND -->|Upgrade| NET{"Prorated total"}
    NET -->|"Above zero"| CHARGE["Charge the card"]
    NET -->|"Below zero"| CREDIT["Add to account credit<br/>Invoice: credited"]
    NET -->|"Zero"| APPLY
    CHARGE -->|Succeeds| APPLY["Switch plan now"]
    CHARGE -->|Declined| KEEP["Keep the current plan<br/>Invoice: failed"]
    CREDIT --> APPLY
```

A higher tier is an upgrade. Within the same tier, monthly to yearly is an upgrade and yearly
to monthly is a downgrade. The proration formula is in
[DECISIONS.md §4](./DECISIONS.md#4-plan-changes-and-proration).

## 4. Renewals and retries

The "Simulate billing cycle" button moves the clock to the next billing date and starts this
flow. In production a scheduler would start it.

```mermaid
flowchart TD
    DUE["Billing period ends"] --> CANCEL{"Cancellation scheduled?"}
    CANCEL -->|Yes| ENDED["Subscription canceled<br/>No new invoice"]
    CANCEL -->|No| PENDING["Apply a scheduled downgrade, if any"]
    PENDING --> INVOICE["Create the renewal invoice<br/>one per period"]
    INVOICE --> FIRST{"Payment succeeds?"}
    FIRST -->|Yes| ACTIVE["Active<br/>Period extended"]
    FIRST -->|No| PASTDUE["Past due"]
    PASTDUE --> R1{"Retry on day 1"}
    R1 -->|Succeeds| ACTIVE
    R1 -->|Fails| R2{"Retry on day 3"}
    R2 -->|Succeeds| ACTIVE
    R2 -->|Fails| R3{"Retry on day 7"}
    R3 -->|Succeeds| ACTIVE
    R3 -->|Fails| DEAD["Subscription canceled<br/>Invoice failed"]
```

Days are counted from the first failure. Updating the card while past due retries the payment
straight away, and that extra attempt doesn't use up a scheduled retry.

## 5. Subscription states

```mermaid
stateDiagram-v2
    [*] --> active: checkout payment succeeds
    active --> active: renewal or plan change
    active --> past_due: renewal payment fails
    past_due --> past_due: retry fails, more remain
    past_due --> active: retry succeeds
    past_due --> canceled: last retry fails, or cancel immediately
    active --> canceled: cancel immediately, or at period end
    canceled --> [*]
```

`canceled` is final. Subscribing again creates a new subscription.

## 6. Where duplicate charges are stopped

```mermaid
flowchart LR
    A["Request sent twice"] --> H["HTTP<br/>Idempotency-Key replays the first response"]
    B["Two requests at once"] --> L["Per-user lock<br/>one billing operation at a time"]
    C["Billing run repeated"] --> D["Database<br/>one renewal invoice per period"]
    E["Gateway response lost"] --> G["Gateway<br/>same key returns the first result"]
```

Details are in [DECISIONS.md §10](./DECISIONS.md#10-idempotency-and-data-integrity).

## 7. Known limit: crashes during checkout or an upgrade

Renewals recover from a crash in the middle of a payment: the next billing run finds the
pending attempt and sends it again with the same key, so the customer isn't charged twice.

Checkout and upgrades have no such follow-up. If the server stops after the card is charged but
before the plan is saved, the customer has paid without getting the plan. In production, a
recovery job at startup would find these unfinished payments, resend them with the same key,
and then either complete the change or refund it.
