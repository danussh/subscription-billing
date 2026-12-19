import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Clock } from '../../lib/clock.js';
import type { IdempotencyRepository } from '../../repositories/miscRepositories.js';

/**
 * HTTP-level idempotency via the `Idempotency-Key` header (Stripe-style).
 *
 *  - First request with a key: claimed, executed, and the final response (2xx/4xx) stored.
 *  - Replay with the same key + same body: the stored response is returned verbatim with
 *    `Idempotent-Replayed: true`. Nothing is executed again (no second charge).
 *  - Same key, different body: 422 (client bug).
 *  - Same key while the first request is still running: 409.
 *  - 5xx responses release the key so the client can safely retry.
 *
 * Only a SHA-256 of the request is stored — never the raw card number.
 */
export function idempotency(repo: IdempotencyRepository, clock: Clock): RequestHandler {
  return (req, res, next) => {
    const key = req.header('Idempotency-Key');
    if (!key || req.method === 'GET') return next();
    if (key.length > 255) {
      res.status(400).json({ error: { code: 'invalid_idempotency_key', message: 'Idempotency-Key is too long' } });
      return;
    }

    const userId: string = res.locals.userId;
    const methodPath = `${req.method} ${req.baseUrl}${req.path}`;
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ methodPath, body: req.body ?? null }))
      .digest('hex');

    const existing = repo.find(userId, key);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        res.status(422).json({
          error: { code: 'idempotency_key_reused', message: 'This Idempotency-Key was used with a different request' },
        });
        return;
      }
      if (existing.statusCode === null) {
        res.status(409).json({
          error: { code: 'request_in_progress', message: 'A request with this Idempotency-Key is still in progress' },
        });
        return;
      }
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(existing.statusCode).type('application/json').send(existing.responseBody);
      return;
    }

    if (!repo.claim(userId, key, methodPath, requestHash, clock.now().toISOString())) {
      res.status(409).json({
        error: { code: 'request_in_progress', message: 'A request with this Idempotency-Key is still in progress' },
      });
      return;
    }

    let settled = false;
    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      if (!settled) {
        settled = true;
        if (res.statusCode >= 500) repo.release(userId, key);
        else repo.complete(userId, key, res.statusCode, JSON.stringify(body));
      }
      return originalJson(body);
    };
    res.on('close', () => {
      if (!settled) {
        settled = true;
        repo.release(userId, key);
      }
    });
    next();
  };
}
