import type { RequestHandler } from 'express';
import { DEMO_USER_ID } from '../../db/seed.js';

/**
 * Authentication is out of scope: every request acts as the single seeded user. Handlers
 * only ever read `res.locals.userId`, so swapping in real auth is a one-file change.
 */
export const currentUser: RequestHandler = (_req, res, next) => {
  res.locals.userId = DEMO_USER_ID;
  next();
};
