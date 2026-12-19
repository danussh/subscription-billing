/**
 * Schema. All timestamps are ISO-8601 UTC strings produced by Date#toISOString(), which sort
 * lexicographically, so range comparisons in SQL are correct. All money is integer cents.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id                    TEXT PRIMARY KEY,
  email                 TEXT NOT NULL UNIQUE,
  name                  TEXT NOT NULL,
  credit_balance_cents  INTEGER NOT NULL DEFAULT 0 CHECK (credit_balance_cents >= 0),
  created_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plans (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  tier                 INTEGER NOT NULL UNIQUE,
  monthly_price_cents  INTEGER NOT NULL CHECK (monthly_price_cents > 0),
  yearly_price_cents   INTEGER NOT NULL CHECK (yearly_price_cents > 0),
  project_limit        INTEGER,               -- NULL = unlimited
  features             TEXT NOT NULL          -- JSON array of strings
);

CREATE TABLE IF NOT EXISTS payment_methods (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id),
  gateway_token  TEXT NOT NULL UNIQUE,        -- opaque reference into the gateway's vault
  brand          TEXT NOT NULL,
  last4          TEXT NOT NULL CHECK (length(last4) = 4),
  exp_month      INTEGER NOT NULL CHECK (exp_month BETWEEN 1 AND 12),
  exp_year       INTEGER NOT NULL,
  is_default     INTEGER NOT NULL DEFAULT 1 CHECK (is_default IN (0, 1)),
  created_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_payment_methods_one_default
  ON payment_methods(user_id) WHERE is_default = 1;

CREATE TABLE IF NOT EXISTS subscriptions (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES users(id),
  plan_id               TEXT NOT NULL REFERENCES plans(id),
  billing_interval      TEXT NOT NULL CHECK (billing_interval IN ('month', 'year')),
  status                TEXT NOT NULL CHECK (status IN ('active', 'past_due', 'canceled')),
  billing_cycle_anchor  TEXT NOT NULL,
  current_period_start  TEXT NOT NULL,
  current_period_end    TEXT NOT NULL,
  cancel_at_period_end  INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1)),
  pending_plan_id       TEXT REFERENCES plans(id),
  pending_interval      TEXT CHECK (pending_interval IN ('month', 'year')),
  canceled_at           TEXT,
  ended_at              TEXT,
  cancellation_reason   TEXT CHECK (cancellation_reason IN ('requested_immediate', 'requested_period_end', 'payment_failed')),
  version               INTEGER NOT NULL DEFAULT 0,   -- optimistic concurrency control
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  CHECK (current_period_end > current_period_start),
  CHECK ((pending_plan_id IS NULL) = (pending_interval IS NULL)),
  CHECK ((status = 'canceled') = (ended_at IS NOT NULL))
);
-- A user can hold at most one live (non-cancelled) subscription.
CREATE UNIQUE INDEX IF NOT EXISTS ux_subscriptions_one_live_per_user
  ON subscriptions(user_id) WHERE status <> 'canceled';
CREATE INDEX IF NOT EXISTS ix_subscriptions_due
  ON subscriptions(status, current_period_end);

CREATE TABLE IF NOT EXISTS invoices (
  id                       TEXT PRIMARY KEY,
  number                   INTEGER NOT NULL UNIQUE,
  user_id                  TEXT NOT NULL REFERENCES users(id),
  subscription_id          TEXT REFERENCES subscriptions(id),   -- NULL for a failed checkout
  billing_reason           TEXT NOT NULL CHECK (billing_reason IN ('subscription_create', 'subscription_cycle', 'subscription_update')),
  status                   TEXT NOT NULL CHECK (status IN ('open', 'paid', 'failed', 'void', 'credited')),
  description              TEXT NOT NULL,
  currency                 TEXT NOT NULL DEFAULT 'usd',
  subtotal_cents           INTEGER NOT NULL,                   -- sum of lines; negative = net credit
  credit_applied_cents     INTEGER NOT NULL DEFAULT 0 CHECK (credit_applied_cents >= 0),
  amount_due_cents         INTEGER NOT NULL CHECK (amount_due_cents >= 0),
  period_start             TEXT,
  period_end               TEXT,
  attempt_count            INTEGER NOT NULL DEFAULT 0,
  next_payment_attempt_at  TEXT,
  paid_at                  TEXT,
  dedupe_key               TEXT UNIQUE,   -- e.g. cycle:<sub>:<period_start>; makes renewals exactly-once
  created_at               TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_invoices_user ON invoices(user_id, number);
CREATE INDEX IF NOT EXISTS ix_invoices_retry ON invoices(status, next_payment_attempt_at);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id            TEXT PRIMARY KEY,
  invoice_id    TEXT NOT NULL REFERENCES invoices(id),
  description   TEXT NOT NULL,
  amount_cents  INTEGER NOT NULL,
  period_start  TEXT,
  period_end    TEXT,
  position      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_attempts (
  id                 TEXT PRIMARY KEY,
  invoice_id         TEXT NOT NULL REFERENCES invoices(id),
  attempt_number     INTEGER NOT NULL,
  amount_cents       INTEGER NOT NULL,
  payment_method_id  TEXT REFERENCES payment_methods(id),
  idempotency_key    TEXT NOT NULL UNIQUE,                 -- forwarded to the gateway
  trigger            TEXT NOT NULL CHECK (trigger IN ('initial', 'scheduled_retry', 'manual')),
  status             TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  gateway_charge_id  TEXT,
  failure_code       TEXT,
  failure_message    TEXT,
  created_at         TEXT NOT NULL,
  UNIQUE (invoice_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS subscription_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id  TEXT NOT NULL REFERENCES subscriptions(id),
  type             TEXT NOT NULL,
  from_status      TEXT,
  to_status        TEXT,
  data             TEXT,
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_subscription_events_sub ON subscription_events(subscription_id, id);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id        TEXT NOT NULL,
  key            TEXT NOT NULL,
  method_path    TEXT NOT NULL,
  request_hash   TEXT NOT NULL,
  status_code    INTEGER,          -- NULL while the original request is still in flight
  response_body  TEXT,
  created_at     TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS app_state (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- ── Mock payment gateway's own storage ("their" database, not ours) ──────────────────
CREATE TABLE IF NOT EXISTS gateway_cards (
  token       TEXT PRIMARY KEY,
  brand       TEXT NOT NULL,
  last4       TEXT NOT NULL,
  exp_month   INTEGER NOT NULL,
  exp_year    INTEGER NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gateway_charges (
  id               TEXT PRIMARY KEY,
  idempotency_key  TEXT NOT NULL UNIQUE,
  request_hash     TEXT NOT NULL,
  token            TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL,
  currency         TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  failure_code     TEXT,
  failure_message  TEXT,
  created_at       TEXT NOT NULL
);
`;
