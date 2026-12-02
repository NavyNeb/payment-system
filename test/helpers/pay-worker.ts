// Processus indépendant utilisé par le test de concurrence multi-processus.
// Usage : node --import tsx pay-worker.ts <dbPath> <userId> <amount> <reference>
import { openDatabase } from '../../src/db.js';
import { PaymentService } from '../../src/services/payment-service.js';

const [dbPath, userId, amount, reference] = process.argv.slice(2) as [string, string, string, string];
const db = openDatabase(dbPath);
const service = new PaymentService(db);
const { payment, replayed } = service.pay({ userId, amount: Number(amount), reference });
console.log(JSON.stringify({ status: payment.status, replayed }));
db.close();
