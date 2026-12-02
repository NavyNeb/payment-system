import { randomUUID } from 'node:crypto';
import { immediateTransaction, type DB } from '../db.js';
import {
  PaymentNotFoundError,
  ReferenceConflictError,
  UserAlreadyExistsError,
  UserNotFoundError,
} from '../domain/errors.js';
import { CURRENCY, parseAmount, parseBalance } from '../domain/money.js';
import {
  parseOptionalText,
  parseReference,
  parseUserId,
} from '../domain/validation.js';

export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface User {
  id: string;
  name: string | null;
  balance: number;
  currency: typeof CURRENCY;
  createdAt: string;
}

export interface Payment {
  reference: string;
  userId: string;
  amount: number;
  currency: typeof CURRENCY;
  status: PaymentStatus;
  failureReason: string | null;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PayInput {
  userId: unknown;
  amount: unknown;
  reference: unknown;
  description?: unknown;
}

export interface PayResult {
  payment: Payment;
  /** true si la référence existait déjà : aucun nouveau débit n'a eu lieu. */
  replayed: boolean;
}

export interface PaymentPage {
  userId: string;
  total: number;
  limit: number;
  offset: number;
  items: Payment[];
}

/** Points d'injection de panne, utilisés uniquement par les tests (scénario E). */
export interface ServiceHooks {
  /** Appelé après le débit, avant que le paiement ne passe à SUCCESS. */
  afterDebit?: () => void;
}

interface UserRow {
  id: string;
  name: string | null;
  balance: number;
  created_at: string;
}

interface PaymentRow {
  reference: string;
  user_id: string;
  amount: number;
  status: PaymentStatus;
  failure_reason: string | null;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export const INSUFFICIENT_FUNDS = 'INSUFFICIENT_FUNDS';

const toUser = (r: UserRow): User => ({
  id: r.id,
  name: r.name,
  balance: r.balance,
  currency: CURRENCY,
  createdAt: r.created_at,
});

const toPayment = (r: PaymentRow): Payment => ({
  reference: r.reference,
  userId: r.user_id,
  amount: r.amount,
  currency: CURRENCY,
  status: r.status,
  failureReason: r.failure_reason,
  description: r.description,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class PaymentService {
  private readonly stmts;

  constructor(
    private readonly db: DB,
    private readonly hooks: ServiceHooks = {},
  ) {
    this.stmts = {
      insertUser: db.prepare(
        'INSERT INTO users (id, name, balance, created_at) VALUES (@id, @name, @balance, @createdAt)',
      ),
      getUser: db.prepare('SELECT * FROM users WHERE id = ?'),
      getPayment: db.prepare('SELECT * FROM payments WHERE reference = ?'),
      insertPayment: db.prepare(
        `INSERT INTO payments (reference, user_id, amount, status, description, created_at, updated_at)
         VALUES (@reference, @userId, @amount, 'PENDING', @description, @now, @now)`,
      ),
      // Débit conditionnel ATOMIQUE : la vérification du solde et le débit sont une seule instruction.
      debit: db.prepare(
        'UPDATE users SET balance = balance - @amount WHERE id = @userId AND balance >= @amount',
      ),
      setStatus: db.prepare(
        'UPDATE payments SET status = @status, failure_reason = @reason, updated_at = @now WHERE reference = @reference',
      ),
      listPayments: db.prepare(
        'SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?',
      ),
      countPayments: db.prepare('SELECT COUNT(*) AS n FROM payments WHERE user_id = ?'),
    };
  }

  createUser(input: { id?: unknown; name?: unknown; balance: unknown }): User {
    const id = input.id === undefined ? randomUUID() : parseUserId(input.id);
    const name = parseOptionalText(input.name, 'name', 100);
    const balance = parseBalance(input.balance);

    try {
      this.stmts.insertUser.run({ id, name, balance, createdAt: new Date().toISOString() });
    } catch (err) {
      if (/UNIQUE constraint failed: users\.id/.test((err as Error).message)) {
        throw new UserAlreadyExistsError(id);
      }
      throw err;
    }
    return this.requireUser(id);
  }

  getBalance(userId: unknown): { userId: string; balance: number; currency: typeof CURRENCY } {
    const user = this.requireUser(parseUserId(userId));
    return { userId: user.id, balance: user.balance, currency: CURRENCY };
  }

  getPayment(reference: unknown): Payment {
    const ref = parseReference(reference);
    const row = this.stmts.getPayment.get(ref) as unknown as PaymentRow | undefined;
    if (!row) throw new PaymentNotFoundError(ref);
    return toPayment(row);
  }

  listPayments(userId: unknown, opts: { limit?: number; offset?: number } = {}): PaymentPage {
    const id = parseUserId(userId);
    this.requireUser(id);
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);
    const rows = this.stmts.listPayments.all(id, limit, offset) as unknown as PaymentRow[];
    const { n } = this.stmts.countPayments.get(id) as unknown as { n: number };
    return { userId: id, total: n, limit, offset, items: rows.map(toPayment) };
  }

  /**
   * Effectue un paiement.
   *
   * Tout se passe dans UNE transaction `BEGIN IMMEDIATE` (verrou d'écriture pris dès le début,
   * y compris entre processus, voir immediateTransaction) : soit tout est validé, soit rien ne l'est.
   *
   *  1. référence déjà connue ?  -> rejeu idempotent (aucun débit) ou conflit si le contenu diffère
   *  2. création du paiement en PENDING
   *  3. débit conditionnel atomique (solde >= montant)
   *       - 0 ligne modifiée -> paiement FAILED / INSUFFICIENT_FUNDS (résultat métier, conservé)
   *       - sinon            -> paiement SUCCESS
   *  Toute exception inattendue annule la transaction : ni débit, ni paiement orphelin.
   */
  pay(raw: PayInput): PayResult {
    const userId = parseUserId(raw.userId);
    const amount = parseAmount(raw.amount);
    const reference = parseReference(raw.reference);
    const description = parseOptionalText(raw.description, 'description');

    return immediateTransaction(this.db, (): PayResult => {
      const existing = this.stmts.getPayment.get(reference) as unknown as PaymentRow | undefined;
      if (existing) {
        if (existing.user_id !== userId || existing.amount !== amount) {
          throw new ReferenceConflictError(reference);
        }
        return { payment: toPayment(existing), replayed: true };
      }

      this.requireUser(userId);

      const now = new Date().toISOString();
      this.stmts.insertPayment.run({ reference, userId, amount, description, now });

      const debited = Number(this.stmts.debit.run({ userId, amount }).changes) === 1;
      if (!debited) {
        this.stmts.setStatus.run({ reference, status: 'FAILED', reason: INSUFFICIENT_FUNDS, now });
        return { payment: this.readPayment(reference), replayed: false };
      }

      this.hooks.afterDebit?.();

      this.stmts.setStatus.run({ reference, status: 'SUCCESS', reason: null, now });
      return { payment: this.readPayment(reference), replayed: false };
    });
  }

  private readPayment(reference: string): Payment {
    return toPayment(this.stmts.getPayment.get(reference) as unknown as PaymentRow);
  }

  private requireUser(id: string): User {
    const row = this.stmts.getUser.get(id) as unknown as UserRow | undefined;
    if (!row) throw new UserNotFoundError(id);
    return toUser(row);
  }
}
