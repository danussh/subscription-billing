import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Container } from '../container.js';
import { currentUser } from './middleware/currentUser.js';
import { errorHandler } from './middleware/errorHandler.js';
import { idempotency } from './middleware/idempotency.js';
import { apiRouter } from './routes/index.js';

export function createApp(c: Container, options: { staticDir?: string } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use('/api', currentUser, idempotency(c.repos.idempotency, c.clock), apiRouter(c));
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found' } });
  });

  // Serve the built UI (npm start) so the whole app runs on one port.
  if (options.staticDir && existsSync(options.staticDir)) {
    app.use(express.static(options.staticDir));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(options.staticDir!, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
