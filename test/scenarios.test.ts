import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { PaymentService } from '../src/services/payment-service.js';
import { balanceOf, countPayments, createUser, makeCtx, pay, type Ctx } from './helpers/setup.js';

let ctx: Ctx;
beforeEach(async () => {
  ctx = await makeCtx();
});
afterEach(async () => {
  await ctx.app.close();
  ctx.db.close();
});

describe('Scénario A : paiement normal', () => {
  it('enregistre le paiement et met à jour le solde', async () => {
    await createUser(ctx, 'alice', 100_000);

    const res = await pay(ctx, { userId: 'alice', amount: 30_000, reference: 'PAY-A1' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      reference: 'PAY-A1',
      userId: 'alice',
      amount: 30_000,
      currency: 'XOF',
      status: 'SUCCESS',
      failureReason: null,
    });
    expect(await balanceOf(ctx, 'alice')).toBe(70_000);

    // consultable par référence ...
    const byRef = await ctx.app.inject({ method: 'GET', url: '/payments/PAY-A1' });
    expect(byRef.statusCode).toBe(200);
    expect(byRef.json().status).toBe('SUCCESS');

    // ... et dans l'historique
    const history = await ctx.app.inject({ method: 'GET', url: '/users/alice/payments' });
    expect(history.json().total).toBe(1);
    expect(history.json().items[0].reference).toBe('PAY-A1');
  });
});

describe('Scénario B : solde insuffisant', () => {
  it('refuse (422), laisse le solde intact et trace le paiement en FAILED', async () => {
    await createUser(ctx, 'bob', 20_000);

    const res = await pay(ctx, { userId: 'bob', amount: 35_000, reference: 'PAY-B1' });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('INSUFFICIENT_FUNDS');
    expect(res.json().payment).toMatchObject({ status: 'FAILED', failureReason: 'INSUFFICIENT_FUNDS' });

    expect(await balanceOf(ctx, 'bob')).toBe(20_000);

    const byRef = await ctx.app.inject({ method: 'GET', url: '/payments/PAY-B1' });
    expect(byRef.json()).toMatchObject({ status: 'FAILED', failureReason: 'INSUFFICIENT_FUNDS' });
  });

  it('autorise un paiement égal au solde exact (solde 0, jamais négatif)', async () => {
    await createUser(ctx, 'bob', 20_000);
    expect((await pay(ctx, { userId: 'bob', amount: 20_000, reference: 'PAY-B2' })).statusCode).toBe(201);
    expect(await balanceOf(ctx, 'bob')).toBe(0);
    expect((await pay(ctx, { userId: 'bob', amount: 1, reference: 'PAY-B3' })).statusCode).toBe(422);
    expect(await balanceOf(ctx, 'bob')).toBe(0);
  });
});

describe('Scénario C : demande répétée (idempotence)', () => {
  it('rejoue la même demande 5 fois en séquence : un seul débit', async () => {
    await createUser(ctx, 'carol', 100_000);
    const payload = { userId: 'carol', amount: 30_000, reference: 'PAY-C1' };

    const first = await pay(ctx, payload);
    expect(first.statusCode).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    for (let i = 0; i < 4; i++) {
      const replay = await pay(ctx, payload);
      expect(replay.statusCode).toBe(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.json().reference).toBe('PAY-C1');
    }

    expect(await balanceOf(ctx, 'carol')).toBe(70_000);
    expect(countPayments(ctx)).toBe(1);
  });

  it('rejoue la même demande 20 fois en parallèle : un seul débit', async () => {
    await createUser(ctx, 'carol', 100_000);
    const payload = { userId: 'carol', amount: 30_000, reference: 'PAY-C2' };

    const results = await Promise.all(Array.from({ length: 20 }, () => pay(ctx, payload)));

    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(19);
    expect(await balanceOf(ctx, 'carol')).toBe(70_000);
    expect(countPayments(ctx)).toBe(1);
  });

  it('rejoue une demande refusée (solde insuffisant) : même résultat, toujours aucun débit', async () => {
    await createUser(ctx, 'carol', 10_000);
    const payload = { userId: 'carol', amount: 30_000, reference: 'PAY-C3' };
    expect((await pay(ctx, payload)).statusCode).toBe(422);
    expect((await pay(ctx, payload)).statusCode).toBe(422);
    expect(await balanceOf(ctx, 'carol')).toBe(10_000);
    expect(countPayments(ctx)).toBe(1);
  });

  it('refuse (409) une même référence avec un montant ou un utilisateur différent', async () => {
    await createUser(ctx, 'carol', 100_000);
    await createUser(ctx, 'dave', 100_000);
    await pay(ctx, { userId: 'carol', amount: 30_000, reference: 'PAY-C4' });

    const otherAmount = await pay(ctx, { userId: 'carol', amount: 40_000, reference: 'PAY-C4' });
    expect(otherAmount.statusCode).toBe(409);
    expect(otherAmount.json().error.code).toBe('REFERENCE_CONFLICT');

    const otherUser = await pay(ctx, { userId: 'dave', amount: 30_000, reference: 'PAY-C4' });
    expect(otherUser.statusCode).toBe(409);

    expect(await balanceOf(ctx, 'carol')).toBe(70_000);
    expect(await balanceOf(ctx, 'dave')).toBe(100_000);
  });
});

describe('Scénario D : demandes simultanées', () => {
  it('100 000 avec 80 000 et 50 000 en parallèle : un seul succès, solde cohérent', async () => {
    await createUser(ctx, 'erin', 100_000);

    const [r1, r2] = await Promise.all([
      pay(ctx, { userId: 'erin', amount: 80_000, reference: 'PAY-D1' }),
      pay(ctx, { userId: 'erin', amount: 50_000, reference: 'PAY-D2' }),
    ]);

    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes).toEqual([201, 422]);

    const balance = await balanceOf(ctx, 'erin');
    expect(balance).toBeGreaterThanOrEqual(0);
    // le solde correspond exactement au paiement qui a réussi
    expect(balance).toBe(r1.statusCode === 201 ? 20_000 : 50_000);
  });

  it('50 paiements de 10 000 sur 100 000 : exactement 10 succès, solde 0', async () => {
    await createUser(ctx, 'erin', 100_000);

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        pay(ctx, { userId: 'erin', amount: 10_000, reference: `PAY-LOAD-${i}` }),
      ),
    );

    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(10);
    expect(results.filter((r) => r.statusCode === 422)).toHaveLength(40);
    expect(await balanceOf(ctx, 'erin')).toBe(0);

    // la somme des paiements réussis == total débité
    const { total } = ctx.db
      .prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE status = 'SUCCESS'")
      .get() as unknown as { total: number };
    expect(total).toBe(100_000);
  });

  it('plusieurs PROCESSUS concurrents sur la même base : jamais de sur-débit', async () => {
    // Node est mono-thread : seul un vrai test multi-processus prouve que la garantie
    // vient de la base (BEGIN IMMEDIATE + débit conditionnel) et non de l'event loop.
    const dir = mkdtempSync(join(tmpdir(), 'pay-'));
    const dbPath = join(dir, 'concurrency.db');
    try {
      const db = openDatabase(dbPath);
      new PaymentService(db).createUser({ id: 'frank', balance: 100_000 });
      db.close();

      const worker = join(import.meta.dirname, 'helpers', 'pay-worker.ts');
      const runWorker = (i: number) =>
        new Promise<{ status: string }>((resolve, reject) => {
          const child = spawn(
            process.execPath,
            ['--import', 'tsx', worker, dbPath, 'frank', '20000', `PAY-MP-${i}`],
            { cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] },
          );
          let out = '';
          let err = '';
          child.stdout.on('data', (d) => (out += d));
          child.stderr.on('data', (d) => (err += d));
          child.on('close', (code) =>
            code === 0 ? resolve(JSON.parse(out.trim().split('\n').pop()!)) : reject(new Error(err)),
          );
        });

      const results = await Promise.all(Array.from({ length: 10 }, (_, i) => runWorker(i)));

      expect(results.filter((r) => r.status === 'SUCCESS')).toHaveLength(5);
      expect(results.filter((r) => r.status === 'FAILED')).toHaveLength(5);

      const check = openDatabase(dbPath);
      const user = check.prepare('SELECT balance FROM users WHERE id = ?').get('frank') as unknown as {
        balance: number;
      };
      expect(user.balance).toBe(0);
      check.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe('Scénario E : erreur pendant le traitement', () => {
  it('annule tout (aucun débit, aucun paiement orphelin) puis permet un rejeu', async () => {
    await createUser(ctx, 'grace', 100_000);

    // Panne simulée APRÈS le débit, AVANT le passage à SUCCESS
    ctx.hooks.afterDebit = () => {
      throw new Error('panne simulée');
    };

    const failed = await pay(ctx, { userId: 'grace', amount: 30_000, reference: 'PAY-E1' });
    expect(failed.statusCode).toBe(500);
    expect(failed.json().error.code).toBe('INTERNAL_ERROR');

    // rollback complet
    expect(await balanceOf(ctx, 'grace')).toBe(100_000);
    expect(countPayments(ctx)).toBe(0);
    expect((await ctx.app.inject({ method: 'GET', url: '/payments/PAY-E1' })).statusCode).toBe(404);

    // la panne disparaît : le client peut rejouer la même référence en toute sécurité
    ctx.hooks.afterDebit = undefined;
    const retry = await pay(ctx, { userId: 'grace', amount: 30_000, reference: 'PAY-E1' });
    expect(retry.statusCode).toBe(201);
    expect(await balanceOf(ctx, 'grace')).toBe(70_000);
    expect(countPayments(ctx)).toBe(1);
  });
});

describe('Garde-fou de la base de données', () => {
  it('la contrainte CHECK refuse un solde négatif même en contournant le service', () => {
    ctx.service.createUser({ id: 'heidi', balance: 100 });
    expect(() => ctx.db.prepare("UPDATE users SET balance = -1 WHERE id = 'heidi'").run()).toThrow(
      /CHECK constraint/,
    );
  });
});
