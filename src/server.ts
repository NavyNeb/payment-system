import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildApp } from './app.js';
import { openDatabase } from './db.js';
import { PaymentService } from './services/payment-service.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';
const dbPath = process.env.DB_PATH ?? './data/payments.db';

if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });

const db = openDatabase(dbPath);
const app = await buildApp({ service: new PaymentService(db), logger: true });

const shutdown = async () => {
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
