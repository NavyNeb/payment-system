import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createUser, makeCtx, pay, type Ctx } from './helpers/setup.js';

let ctx: Ctx;
beforeEach(async () => {
  ctx = await makeCtx();
});
afterEach(async () => {
  await ctx.app.close();
  ctx.db.close();
});

describe('POST /users', () => {
  it('crée un utilisateur (id généré si absent)', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/users', payload: { balance: 5_000, name: 'Awa' } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ balance: 5_000, name: 'Awa', currency: 'XOF' });
    expect(res.json().id).toMatch(/[0-9a-f-]{36}/);
  });

  it('refuse un id déjà existant (409)', async () => {
    await createUser(ctx, 'alice', 100);
    const res = await ctx.app.inject({ method: 'POST', url: '/users', payload: { id: 'alice', balance: 1 } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('USER_ALREADY_EXISTS');
  });

  it.each([[-1], [10.5], ['1000'], [null], [1e15]])('refuse un solde invalide (%s)', async (balance) => {
    const res = await ctx.app.inject({ method: 'POST', url: '/users', payload: { id: 'x', balance } });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /payments : validation', () => {
  beforeEach(async () => {
    await createUser(ctx, 'alice', 100_000);
  });

  it.each([[0], [-5], [10.5], ['1000'], [null], [Number.MAX_SAFE_INTEGER]])(
    'refuse un montant invalide (%s)',
    async (amount) => {
      const res = await pay(ctx, { userId: 'alice', amount, reference: 'R1' });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    },
  );

  it('refuse une référence manquante ou mal formée', async () => {
    expect((await pay(ctx, { userId: 'alice', amount: 100 })).statusCode).toBe(400);
    expect((await pay(ctx, { userId: 'alice', amount: 100, reference: 'a b/c' })).statusCode).toBe(400);
  });

  it('retourne 404 pour un utilisateur inconnu, sans rien enregistrer', async () => {
    const res = await pay(ctx, { userId: 'ghost', amount: 100, reference: 'R2' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('USER_NOT_FOUND');
    expect((await ctx.app.inject({ method: 'GET', url: '/payments/R2' })).statusCode).toBe(404);
  });
});

describe('GET /payments/:reference et GET /users/:id/*', () => {
  it('retourne 404 pour une référence ou un utilisateur inconnu', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/payments/NOPE' })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'GET', url: '/users/ghost/balance' })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'GET', url: '/users/ghost/payments' })).statusCode).toBe(404);
  });

  it("historique : tri du plus récent au plus ancien + pagination", async () => {
    await createUser(ctx, 'alice', 100_000);
    for (let i = 1; i <= 5; i++) await pay(ctx, { userId: 'alice', amount: 1_000, reference: `H-${i}` });

    const page1 = (await ctx.app.inject({ method: 'GET', url: '/users/alice/payments?limit=2' })).json();
    expect(page1.total).toBe(5);
    expect(page1.items.map((p: { reference: string }) => p.reference)).toEqual(['H-5', 'H-4']);

    const page2 = (await ctx.app.inject({ method: 'GET', url: '/users/alice/payments?limit=2&offset=2' })).json();
    expect(page2.items.map((p: { reference: string }) => p.reference)).toEqual(['H-3', 'H-2']);

    expect((await ctx.app.inject({ method: 'GET', url: '/users/alice/payments?limit=abc' })).statusCode).toBe(400);
  });

  it("l'historique d'un utilisateur ne contient pas les paiements des autres", async () => {
    await createUser(ctx, 'alice', 1_000);
    await createUser(ctx, 'bob', 1_000);
    await pay(ctx, { userId: 'alice', amount: 100, reference: 'ONLY-ALICE' });
    const bob = (await ctx.app.inject({ method: 'GET', url: '/users/bob/payments' })).json();
    expect(bob.total).toBe(0);
    expect(bob.items).toEqual([]);
  });
});

describe('Documentation Swagger', () => {
  it('expose la spec OpenAPI et décrit les routes de paiement', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    const spec = res.json();
    expect(spec.openapi).toMatch(/^3\./);
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/users', '/users/{id}/balance', '/users/{id}/payments', '/payments', '/payments/{reference}']),
    );
  });
});
