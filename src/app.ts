import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import { AppError } from './domain/errors.js';
import { INSUFFICIENT_FUNDS, type PaymentService } from './services/payment-service.js';

export interface AppDeps {
  service: PaymentService;
  logger?: boolean;
}

// ---------- Schémas JSON (validation des entrées ET documentation OpenAPI) ----------

const ID = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } as const;
const REFERENCE = { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' } as const;

const USER = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string', nullable: true },
    balance: { type: 'integer', description: 'Solde en FCFA' },
    currency: { type: 'string', enum: ['XOF'] },
    createdAt: { type: 'string', format: 'date-time' },
  },
} as const;

const PAYMENT = {
  type: 'object',
  properties: {
    reference: { type: 'string' },
    userId: { type: 'string' },
    amount: { type: 'integer', description: 'Montant en FCFA' },
    currency: { type: 'string', enum: ['XOF'] },
    status: { type: 'string', enum: ['PENDING', 'SUCCESS', 'FAILED'] },
    failureReason: { type: 'string', nullable: true, description: 'Ex. INSUFFICIENT_FUNDS' },
    description: { type: 'string', nullable: true },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;

const ERROR_BODY = {
  type: 'object',
  properties: {
    error: {
      type: 'object',
      properties: { code: { type: 'string' }, message: { type: 'string' } },
    },
  },
} as const;

/** Réponse d'erreur documentée (enveloppe `{ error: { code, message } }`). */
const err = (description: string) => ({ ...ERROR_BODY, description });



const BAD_REQUEST = err('Requête invalide (validation des entrées) : VALIDATION_ERROR / BAD_REQUEST');
const SERVER_ERROR = err('Erreur interne : INTERNAL_ERROR (aucune donnée modifiée)');

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

export async function buildApp({ service, logger = false }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger,
    bodyLimit: 16 * 1024,
    // Pas de coercition de types : "1000" (chaîne) ou 10.5 ne sont jamais acceptés comme montant.
    ajv: { customOptions: { coerceTypes: false } },
  });

  // API JSON uniquement : tout autre Content-Type (ex. text/plain) est refusé avec 415.
  app.removeContentTypeParser('text/plain');

  // Documentation OpenAPI : spec JSON sur /docs/json, interface interactive sur /docs.
  // Doit être enregistrée AVANT les routes pour les capturer.
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Mini-système de paiement',
        description:
          'API de paiement : utilisateurs, soldes, paiements idempotents.\n\n' +
          'Montants en **FCFA (XOF)**, **entiers** (pas de décimales). ' +
          'La `reference` d\'un paiement est choisie par le client et sert de clé d\'idempotence.\n\n' +
          'Toutes les erreurs ont la forme `{ "error": { "code": "...", "message": "..." } }`.',
        version: '1.0.0',
      },
      tags: [
        { name: 'Utilisateurs', description: 'Comptes, soldes et historiques' },
        { name: 'Paiements', description: 'Création et consultation de paiements' },
        { name: 'Système', description: 'Supervision' },
      ],
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  // Données financières : jamais de mise en cache par un navigateur ou un proxy.
  app.addHook('onSend', async (req, reply) => {
    if (!req.url.startsWith('/docs')) reply.header('Cache-Control', 'no-store');
  });

  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({
      error: { code: 'NOT_FOUND', message: `Route introuvable : ${req.method} ${req.url.split('?')[0]}` },
    }),
  );

  app.setErrorHandler((e: Error & { validation?: unknown; statusCode?: number }, req, reply) => {
    if (e instanceof AppError) {
      return reply.code(e.statusCode).send({ error: { code: e.code, message: e.message } });
    }
    if (e.validation) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: e.message } });
    }
    if (e.statusCode && e.statusCode < 500) {
      return reply
        .code(e.statusCode)
        .send({ error: { code: STATUS_CODES[e.statusCode] ?? 'BAD_REQUEST', message: e.message } });
    }
    req.log.error(e);
    return reply
      .code(500)
      .send({ error: { code: 'INTERNAL_ERROR', message: 'Erreur interne, aucune donnée modifiée' } });
  });

  app.get(
    '/health',
    {
      schema: {
        tags: ['Système'],
        summary: 'Vérifier que le service répond',
        response: {
          200: { type: 'object', properties: { status: { type: 'string', enum: ['ok'] } } },
        },
      },
    },
    async () => ({ status: 'ok' }),
  );

  // 1. Créer / initialiser un utilisateur avec un solde
  app.post<{ Body: { id?: string; name?: string; balance: number } }>(
    '/users',
    {
      schema: {
        tags: ['Utilisateurs'],
        summary: 'Créer un utilisateur avec un solde initial',
        body: {
          type: 'object',
          required: ['balance'],
          additionalProperties: false,
          properties: {
            id: { ...ID, description: 'Identifiant (généré si absent)' },
            name: { type: 'string', maxLength: 100 },
            balance: { type: 'integer', minimum: 0, description: 'Solde initial en FCFA (entier)' },
          },
          examples: [{ id: 'alice', name: 'Alice', balance: 100000 }],
        },
        response: {
          201: { ...USER, description: 'Utilisateur créé (en-tête Location : /users/{id}/balance)' },
          400: BAD_REQUEST,
          409: err('USER_ALREADY_EXISTS : un utilisateur existe déjà avec cet id'),
          500: SERVER_ERROR,
        },
      },
    },
    async (req, reply) => {
      const user = service.createUser(req.body);
      return reply.code(201).header('Location', `/users/${user.id}/balance`).send(user);
    },
  );

  // 5. Solde disponible
  app.get<{ Params: { id: string } }>(
    '/users/:id/balance',
    {
      schema: {
        tags: ['Utilisateurs'],
        summary: "Consulter le solde disponible d'un utilisateur",
        params: { type: 'object', properties: { id: ID } },
        response: {
          200: {
            type: 'object',
            description: 'Solde disponible',
            properties: {
              userId: { type: 'string' },
              balance: { type: 'integer' },
              currency: { type: 'string', enum: ['XOF'] },
            },
          },
          400: BAD_REQUEST,
          404: err('USER_NOT_FOUND'),
          500: SERVER_ERROR,
        },
      },
    },
    async (req) => service.getBalance(req.params.id),
  );

  // 4. Historique des paiements d'un utilisateur
  app.get<{ Params: { id: string }; Querystring: { limit?: string; offset?: string } }>(
    '/users/:id/payments',
    {
      schema: {
        tags: ['Utilisateurs'],
        summary: "Historique des paiements d'un utilisateur (du plus récent au plus ancien)",
        params: { type: 'object', properties: { id: ID } },
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'string', pattern: '^[0-9]{1,4}$', description: '1 à 100 (défaut 20)' },
            offset: { type: 'string', pattern: '^[0-9]{1,9}$', description: 'défaut 0' },
          },
        },
        response: {
          200: {
            type: 'object',
            description: 'Page de paiements',
            properties: {
              userId: { type: 'string' },
              total: { type: 'integer', description: 'Nombre total de paiements' },
              limit: { type: 'integer' },
              offset: { type: 'integer' },
              items: { type: 'array', items: PAYMENT },
            },
          },
          400: BAD_REQUEST,
          404: err('USER_NOT_FOUND'),
          500: SERVER_ERROR,
        },
      },
    },
    async (req) =>
      service.listPayments(req.params.id, {
        limit: req.query.limit === undefined ? undefined : Number(req.query.limit),
        offset: req.query.offset === undefined ? undefined : Number(req.query.offset),
      }),
  );

  // 2. Effectuer un paiement
  app.post<{
    Body: { userId: string; amount: number; reference: string; description?: string };
  }>(
    '/payments',
    {
      schema: {
        tags: ['Paiements'],
        summary: 'Effectuer un paiement (idempotent sur la référence)',
        description:
          '- **201** : paiement effectué (en-tête `Location`).\n' +
          '- **200** : rejeu d\'une référence déjà traitée, **aucun nouveau débit** (en-tête `Idempotent-Replayed: true`).\n' +
          '- **422** : solde insuffisant (le paiement est conservé avec le statut `FAILED`).\n' +
          '- **409** : référence déjà utilisée avec un contenu différent.',
        body: {
          type: 'object',
          required: ['userId', 'amount', 'reference'],
          additionalProperties: false,
          properties: {
            userId: ID,
            amount: { type: 'integer', minimum: 1, description: 'Montant en FCFA (entier > 0)' },
            reference: { ...REFERENCE, description: 'Référence unique, choisie par le client' },
            description: { type: 'string', maxLength: 255 },
          },
          examples: [{ userId: 'alice', amount: 30000, reference: 'PAY-001', description: 'Achat' }],
        },
        response: {
          200: { ...PAYMENT, description: 'Rejeu idempotent : paiement existant, aucun nouveau débit' },
          201: { ...PAYMENT, description: 'Paiement effectué (en-tête Location : /payments/{reference})' },
          400: BAD_REQUEST,
          404: err('USER_NOT_FOUND'),
          409: err('REFERENCE_CONFLICT : même référence avec un autre montant ou utilisateur'),
          422: {
            type: 'object',
            description: 'INSUFFICIENT_FUNDS : solde insuffisant, paiement enregistré en FAILED',
            properties: { ...ERROR_BODY.properties, payment: PAYMENT },
          },
          500: SERVER_ERROR,
        },
      },
    },
    async (req, reply) => {
      const { payment, replayed } = service.pay(req.body);
      if (replayed) reply.header('Idempotent-Replayed', 'true');

      if (payment.status === 'FAILED') {
        return reply.code(422).send({
          error: {
            code: payment.failureReason ?? INSUFFICIENT_FUNDS,
            message: 'Solde insuffisant pour effectuer ce paiement',
          },
          payment,
        });
      }
      if (replayed) return reply.code(200).send(payment);
      return reply.code(201).header('Location', `/payments/${payment.reference}`).send(payment);
    },
  );

  // 3. Consulter un paiement par sa référence
  app.get<{ Params: { reference: string } }>(
    '/payments/:reference',
    {
      schema: {
        tags: ['Paiements'],
        summary: "Consulter les informations d'un paiement à partir de sa référence",
        params: { type: 'object', properties: { reference: REFERENCE } },
        response: {
          200: { ...PAYMENT, description: 'Paiement' },
          400: BAD_REQUEST,
          404: err('PAYMENT_NOT_FOUND'),
          500: SERVER_ERROR,
        },
      },
    },
    async (req) => service.getPayment(req.params.reference),
  );

  return app;
}
