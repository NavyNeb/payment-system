import SwaggerParser from '@apidevtools/swagger-parser';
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

const json = { 'content-type': 'application/json' };

describe('Conformité OpenAPI', () => {
  it('la spec est un document OpenAPI 3 valide (références et schémas résolus)', async () => {
    const spec = (await ctx.app.inject({ method: 'GET', url: '/docs/json' })).json();
    const api = await SwaggerParser.validate(spec);
    expect((api as { openapi: string }).openapi).toMatch(/^3\.0/);
  });

  it('documente les codes de succès ET d\'erreur de chaque route', async () => {
    const spec = (await ctx.app.inject({ method: 'GET', url: '/docs/json' })).json();
    const codes = (path: string, method: string) => Object.keys(spec.paths[path][method].responses);
    expect(codes('/users', 'post')).toEqual(expect.arrayContaining(['201', '400', '409', '500']));
    expect(codes('/payments', 'post')).toEqual(
      expect.arrayContaining(['200', '201', '400', '404', '409', '422', '500']),
    );
    expect(codes('/payments/{reference}', 'get')).toEqual(expect.arrayContaining(['200', '400', '404']));
    expect(codes('/users/{id}/balance', 'get')).toEqual(expect.arrayContaining(['200', '404']));
    expect(codes('/users/{id}/payments', 'get')).toEqual(expect.arrayContaining(['200', '404']));
  });

  it('chaque code HTTP réellement renvoyé par POST /payments est documenté', async () => {
    const spec = (await ctx.app.inject({ method: 'GET', url: '/docs/json' })).json();
    const documented = new Set(Object.keys(spec.paths['/payments'].post.responses));

    await createUser(ctx, 'alice', 10_000);
    await createUser(ctx, 'bob', 10_000);
    const observed = [
      await pay(ctx, { userId: 'alice', amount: 1_000, reference: 'C-1' }), // 201
      await pay(ctx, { userId: 'alice', amount: 1_000, reference: 'C-1' }), // 200
      await pay(ctx, { userId: 'alice', amount: 99_000, reference: 'C-2' }), // 422
      await pay(ctx, { userId: 'alice', amount: 2_000, reference: 'C-1' }), // 409
      await pay(ctx, { userId: 'ghost', amount: 1_000, reference: 'C-3' }), // 404
      await pay(ctx, { userId: 'alice', amount: -1, reference: 'C-4' }), // 400
    ].map((r) => r.statusCode);

    expect(observed).toEqual([201, 200, 422, 409, 404, 400]);
    for (const code of observed) expect(documented.has(String(code))).toBe(true);
  });

  it('range /health dans le groupe « Système » et décrit tous les groupes', async () => {
    const spec = (await ctx.app.inject({ method: 'GET', url: '/docs/json' })).json();
    expect(spec.paths['/health'].get.tags).toEqual(['Système']);
    expect(spec.tags.map((t: { name: string }) => t.name)).toEqual(['Utilisateurs', 'Paiements', 'Système']);
  });
});

describe('Conformité HTTP', () => {
  it('201 Created renvoie un en-tête Location pointant vers la ressource', async () => {
    const user = await ctx.app.inject({ method: 'POST', url: '/users', payload: { id: 'alice', balance: 5_000 } });
    expect(user.statusCode).toBe(201);
    expect(user.headers.location).toBe('/users/alice/balance');

    const payment = await pay(ctx, { userId: 'alice', amount: 1_000, reference: 'LOC-1' });
    expect(payment.statusCode).toBe(201);
    expect(payment.headers.location).toBe('/payments/LOC-1');
    expect((await ctx.app.inject({ method: 'GET', url: payment.headers.location as string })).statusCode).toBe(200);

    // un rejeu (200) ne crée rien : pas de Location
    const replay = await pay(ctx, { userId: 'alice', amount: 1_000, reference: 'LOC-1' });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers.location).toBeUndefined();
  });

  it('répond en JSON UTF-8 et interdit la mise en cache des données financières', async () => {
    await createUser(ctx, 'alice', 5_000);
    for (const url of ['/users/alice/balance', '/users/alice/payments', '/health']) {
      const res = await ctx.app.inject({ method: 'GET', url });
      expect(res.headers['content-type']).toMatch(/^application\/json; charset=utf-8/);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('utilise la même enveloppe d\'erreur pour une route inconnue', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/nope?x=1' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Route introuvable : GET /nope' } });
  });

  it('refuse un JSON mal formé (400) sans plantage', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/payments', headers: json, payload: '{"userId": ' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_REQUEST');
  });

  it('refuse un corps vide ou sans les champs requis (400)', async () => {
    expect((await ctx.app.inject({ method: 'POST', url: '/payments', headers: json, payload: '{}' })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: 'POST', url: '/users', headers: json, payload: '{}' })).statusCode).toBe(400);
  });

  it('refuse un Content-Type non supporté (415)', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/payments',
      headers: { 'content-type': 'text/plain' },
      payload: 'userId=alice',
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('refuse un corps trop volumineux (413)', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/payments',
      headers: json,
      payload: JSON.stringify({ userId: 'alice', amount: 1, reference: 'X', description: 'a'.repeat(20_000) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('ignore les champs inconnus sans les prendre en compte (pas d\'injection de solde)', async () => {
    await createUser(ctx, 'alice', 1_000);
    await pay(ctx, { userId: 'alice', amount: 100, reference: 'EXTRA-1', balance: 9_999_999, status: 'FAILED' });
    const res = await ctx.app.inject({ method: 'GET', url: '/users/alice/balance' });
    expect(res.json().balance).toBe(900);
  });

  it('ne divulgue pas de détails internes sur une erreur 500', async () => {
    await createUser(ctx, 'alice', 1_000);
    ctx.hooks.afterDebit = () => {
      throw new Error('secret: chemin /etc/db.sqlite');
    };
    const res = await pay(ctx, { userId: 'alice', amount: 100, reference: 'LEAK-1' });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toMatch(/secret|sqlite|\/etc|at .*\.ts/i);
  });
});
