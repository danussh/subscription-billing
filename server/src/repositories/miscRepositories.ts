import type { DB } from '../db/database.js';
import type { OffsetStore } from '../lib/clock.js';

export interface SubscriptionEvent {
  id: number;
  subscriptionId: string;
  type: string;
  fromStatus: string | null;
  toStatus: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
}

/** Append-only audit log of everything that happens to a subscription. */
export class SubscriptionEventRepository {
  constructor(private readonly db: DB) {}

  record(e: Omit<SubscriptionEvent, 'id'>): void {
    this.db
      .prepare(
        `INSERT INTO subscription_events (subscription_id, type, from_status, to_status, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(e.subscriptionId, e.type, e.fromStatus, e.toStatus, e.data ? JSON.stringify(e.data) : null, e.createdAt);
  }

  list(subscriptionId: string): SubscriptionEvent[] {
    const rows = this.db
      .prepare(`SELECT * FROM subscription_events WHERE subscription_id = ? ORDER BY id`)
      .all(subscriptionId) as Array<{
      id: number;
      subscription_id: string;
      type: string;
      from_status: string | null;
      to_status: string | null;
      data: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      subscriptionId: r.subscription_id,
      type: r.type,
      fromStatus: r.from_status,
      toStatus: r.to_status,
      data: r.data ? (JSON.parse(r.data) as Record<string, unknown>) : null,
      createdAt: r.created_at,
    }));
  }
}

/** Persists the simulated-clock offset so "time travel" survives restarts. */
export class ClockOffsetStore implements OffsetStore {
  constructor(private readonly db: DB) {}

  getOffsetMs(): number {
    const row = this.db.prepare(`SELECT value FROM app_state WHERE key = 'clock_offset_ms'`).get() as
      | { value: string }
      | undefined;
    return row ? Number(row.value) : 0;
  }

  setOffsetMs(ms: number): void {
    this.db
      .prepare(
        `INSERT INTO app_state (key, value) VALUES ('clock_offset_ms', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(String(ms));
  }
}

export interface StoredIdempotentResponse {
  requestHash: string;
  statusCode: number | null;
  responseBody: string | null;
}

export class IdempotencyRepository {
  constructor(private readonly db: DB) {}

  find(userId: string, key: string): StoredIdempotentResponse | null {
    const row = this.db
      .prepare(`SELECT request_hash, status_code, response_body FROM idempotency_keys WHERE user_id = ? AND key = ?`)
      .get(userId, key) as { request_hash: string; status_code: number | null; response_body: string | null } | undefined;
    return row ? { requestHash: row.request_hash, statusCode: row.status_code, responseBody: row.response_body } : null;
  }

  /** Returns false if the key already exists (another request claimed it first). */
  claim(userId: string, key: string, methodPath: string, requestHash: string, nowIso: string): boolean {
    const r = this.db
      .prepare(
        `INSERT INTO idempotency_keys (user_id, key, method_path, request_hash, created_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, key) DO NOTHING`,
      )
      .run(userId, key, methodPath, requestHash, nowIso);
    return r.changes === 1;
  }

  complete(userId: string, key: string, statusCode: number, body: string): void {
    this.db
      .prepare(`UPDATE idempotency_keys SET status_code = ?, response_body = ? WHERE user_id = ? AND key = ?`)
      .run(statusCode, body, userId, key);
  }

  release(userId: string, key: string): void {
    this.db.prepare(`DELETE FROM idempotency_keys WHERE user_id = ? AND key = ?`).run(userId, key);
  }
}
