# Architecture

A short visual overview. The reasoning is in [DECISIONS.md](./DECISIONS.md).

## 1. System overview

```mermaid
flowchart TD
    UI["React UI"] --> API["API<br/>checks each request"]
    API --> SERVICES["Services<br/>subscribe, change plan, cancel, renew, retry"]
    SERVICES --> DOMAIN["Domain rules<br/>proration, dates, retry schedule"]
    SERVICES --> GATEWAY["Mock payment gateway"]
    SERVICES --> REPOS["Repositories"]
    REPOS --> DB[("SQLite")]
```

The billing rules and the payment gateway are separate modules, so the rules can be tested on
their own and the gateway can be replaced.

## 2. Checkout

```mermaid
flowchart TD
    PICK["Choose a plan and enter a card"] --> INVOICE["Create an invoice"]
    INVOICE --> CHARGE{"Payment succeeds?"}
    CHARGE -->|Yes| ACTIVE["Invoice paid<br/>Subscription active"]
    CHARGE -->|No| FAILED["Invoice failed<br/>No subscription, error shown"]
```

## 3. Renewals and retries

```mermaid
flowchart TD
    DUE["Billing period ends"] --> PAY{"Payment succeeds?"}
    PAY -->|Yes| ACTIVE["Active for the next period"]
    PAY -->|No| PASTDUE["Past due<br/>Retry on days 1, 3 and 7"]
    PASTDUE -->|"A retry succeeds"| ACTIVE
    PASTDUE -->|"All retries fail"| CANCELED["Canceled"]
```

## 4. Subscription states

```mermaid
stateDiagram-v2
    [*] --> active: checkout paid
    active --> past_due: renewal fails
    past_due --> active: retry succeeds
    past_due --> canceled: retries run out, or cancelled
    active --> canceled: cancelled
    canceled --> [*]
```
