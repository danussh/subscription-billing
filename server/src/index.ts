import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContainer } from './container.js';
import { openDatabase } from './db/database.js';
import { MockPaymentGateway } from './gateway/mockPaymentGateway.js';
import { createApp } from './http/app.js';
import { SimulatedClock } from './lib/clock.js';
import { ClockOffsetStore } from './repositories/miscRepositories.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3001);
const dbFile = process.env.DB_FILE ?? path.resolve(here, '../billing.db');
const gatewayLatencyMs = Number(process.env.GATEWAY_LATENCY_MS ?? 300);

const db = openDatabase(dbFile);
const clock = new SimulatedClock(new ClockOffsetStore(db));
const gateway = new MockPaymentGateway(db, clock, gatewayLatencyMs);
const container = createContainer({ db, clock, gateway });
const app = createApp(container, { staticDir: path.resolve(here, '../../web/dist') });

app.listen(port, () => {
  console.log(`Billing API listening on http://localhost:${port} (db: ${dbFile})`);
});
