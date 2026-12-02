import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { openDatabase, type DB } from '../../src/db.js';
import { PaymentService, type ServiceHooks } from '../../src/services/payment-service.js';

export interface Ctx {
  app: FastifyInstance;
  db: DB;
  service: PaymentService;
  hooks: ServiceHooks;
}

/** App complète sur une base en mémoire. `hooks` est mutable pour injecter des pannes. */
export async function makeCtx(): Promise<Ctx> {
  const db = openDatabase(':memory:');
  const hooks: ServiceHooks = {};
  const service = new PaymentService(db, hooks);
  const app = await buildApp({ service });
  return { app, db, service, hooks };
}

export async function createUser(ctx: Ctx, id: string, balance: number) {
  const res = await ctx.app.inject({ method: 'POST', url: '/users', payload: { id, balance } });
  if (res.statusCode !== 201) throw new Error(`createUser a échoué: ${res.body}`);
}

export const pay = (ctx: Ctx, payload: Record<string, unknown>) =>
  ctx.app.inject({ method: 'POST', url: '/payments', payload });

export const balanceOf = async (ctx: Ctx, id: string): Promise<number> =>
  (await ctx.app.inject({ method: 'GET', url: `/users/${id}/balance` })).json().balance;

export const countPayments = (ctx: Ctx): number =>
  (ctx.db.prepare('SELECT COUNT(*) n FROM payments').get() as unknown as { n: number }).n;
