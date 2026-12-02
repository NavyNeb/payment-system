import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import { AppError } from './domain/errors.js';
import { INSUFFICIENT_FUNDS, type PaymentService } from './services/payment-service.js';

export interface AppDeps {
  service: PaymentService;
  logger?: boolean;
}

const ID = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } as const;
const REFERENCE = { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' } as const;

export async function buildApp({ service, logger = false }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger,
    // Pas de coercition de types : "1000" (chaîne) ou 10.5 ne sont jamais acceptés comme montant.
    ajv: { customOptions: { coerceTypes: false } },
  });

  // Documentation OpenAPI : spec JSON sur /docs/json, interface interactive sur /docs.
  // Doit être enregistrée AVANT les routes pour les capturer.
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Mini-système de paiement',
        description:
          'API de paiement : utilisateurs, soldes, paiements idempotents. Montants en FCFA (XOF), entiers.',
        version: '1.0.0',
      },
      tags: [
        { name: 'Utilisateurs', description: 'Comptes, soldes et historiques' },
        { name: 'Paiements', description: 'Création et consultation de paiements' },
      ],
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.setErrorHandler((err: Error & { validation?: unknown; statusCode?: number }, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err.validation) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: err.message } });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: { code: 'BAD_REQUEST', message: err.message } });
    }
    req.log.error(err);
    return reply
      .code(500)
      .send({ error: { code: 'INTERNAL_ERROR', message: 'Erreur interne, aucune donnée modifiée' } });
  });

  app.get('/health', async () => ({ status: 'ok' }));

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
            id: { ...ID, description: "Identifiant (généré si absent)" },
            name: { type: 'string', maxLength: 100 },
            balance: { type: 'integer', minimum: 0, description: 'Solde initial en FCFA (entier)' },
          },
        },
      },
    },
    async (req, reply) => reply.code(201).send(service.createUser(req.body)),
  );

  // 5. Solde disponible
  app.get<{ Params: { id: string } }>(
    '/users/:id/balance',
    {
      schema: {
        tags: ['Utilisateurs'],
        summary: "Consulter le solde disponible d'un utilisateur",
        params: { type: 'object', properties: { id: ID } },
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
          '201 : paiement effectué. 200 : rejeu d\'une référence déjà traitée (aucun nouveau débit, en-tête `Idempotent-Replayed: true`). ' +
          '422 : solde insuffisant. 409 : référence déjà utilisée avec un contenu différent.',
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
      return reply.code(replayed ? 200 : 201).send(payment);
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
      },
    },
    async (req) => service.getPayment(req.params.reference),
  );

  return app;
}
