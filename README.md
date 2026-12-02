# Mini-système de paiement

API REST de paiement (TypeScript, Fastify, SQLite). Des utilisateurs ont un solde en FCFA et effectuent des paiements
**atomiques, idempotents et sûrs en cas de concurrence**.

## Prérequis
- Node.js **22.13 ou plus** (testé avec Node 22)
- npm

Aucune base de données à installer et **rien à compiler** : SQLite est intégré à Node (module `node:sqlite`). Un avertissement « ExperimentalWarning: SQLite » au démarrage est normal.

## Installation et exécution
```bash
npm install
npm run build
npm start            # http://localhost:3000
```
Mode développement (sans compilation) : `npm run dev`.

Variables d'environnement (toutes optionnelles) :

| Variable  | Défaut               | Rôle                                      |
|-----------|----------------------|-------------------------------------------|
| `PORT`    | `3000`               | Port d'écoute                             |
| `HOST`    | `0.0.0.0`            | Interface d'écoute                        |
| `DB_PATH` | `./data/payments.db` | Fichier SQLite (`:memory:` pour éphémère) |

**Documentation interactive Swagger : http://localhost:3000/docs** (spec OpenAPI : `/docs/json`).

## Dépannage
- **`EBADENGINE` / `Required: {"node":">=22.13"}`** : votre version de Node est trop ancienne. Installez Node 22 ou plus (`node -v` pour vérifier), puis relancez `npm install`. Le projet utilise le module `node:sqlite`, intégré à Node à partir de la 22.13.
- **Aucune compilation ni Visual Studio / Python nécessaires** : le projet n'a aucune dépendance native.
- **Port déjà utilisé** : `PORT=3001 npm start` (PowerShell : `$env:PORT=3001; npm start`).

## Lancer les tests automatisés
```bash
npm test             # 44 tests : scénarios A à E, validation, API, conformité OpenAPI/HTTP, concurrence multi-processus
npm run typecheck
```

## Tester à la main (curl)
```bash
B=http://localhost:3000
H='content-type: application/json'

# 1. Créer un utilisateur avec 100 000 FCFA
curl -s -H "$H" -d '{"id":"alice","balance":100000}' $B/users

# 2. Payer 30 000 (scénario A)  -> 201, solde 70 000
curl -s -H "$H" -d '{"userId":"alice","amount":30000,"reference":"PAY-1"}' $B/payments

# Scénario C : rejouer la même demande -> 200 + en-tête Idempotent-Replayed, AUCUN nouveau débit
curl -si -H "$H" -d '{"userId":"alice","amount":30000,"reference":"PAY-1"}' $B/payments

# Scénario B : solde insuffisant (80 000 > 70 000) -> 422, solde inchangé
curl -s -H "$H" -d '{"userId":"alice","amount":80000,"reference":"PAY-2"}' $B/payments

# 3. Consulter un paiement par sa référence
curl -s $B/payments/PAY-1

# 4. Historique (du plus récent au plus ancien, ?limit=&offset=)
curl -s "$B/users/alice/payments?limit=10"

# 5. Solde disponible
curl -s $B/users/alice/balance

# Scénario D : 30 paiements de 10 000 en parallèle (15 à la fois) sur le solde restant
seq 1 30 | xargs -P15 -I{} curl -s -o /dev/null -w '%{http_code}\n' \
  -H "$H" -d '{"userId":"alice","amount":10000,"reference":"LOAD-{}"}' $B/payments | sort | uniq -c
curl -s $B/users/alice/balance      # jamais négatif
```

## Endpoints
| Fonctionnalité | Route | Réponses |
|---|---|---|
| Créer un utilisateur | `POST /users` `{id?, name?, balance}` | 201, 400, 409 |
| Effectuer un paiement | `POST /payments` `{userId, amount, reference, description?}` | 201, 200 (rejeu), 422 (solde insuffisant), 400, 404, 409 |
| Paiement par référence | `GET /payments/:reference` | 200, 404 |
| Historique d'un utilisateur | `GET /users/:id/payments?limit&offset` | 200, 404 |
| Solde disponible | `GET /users/:id/balance` | 200, 404 |
| Santé | `GET /health` | 200 |

Les erreurs ont toujours la forme `{ "error": { "code": "...", "message": "..." } }`.
Le détail du fonctionnement et des choix techniques est dans [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
Le rapport de tests (résultats, captures du navigateur, test de panne, conformité) est dans [`docs/RAPPORT_DE_TESTS.md`](docs/RAPPORT_DE_TESTS.md) (version PDF : [`docs/RAPPORT_DE_TESTS.pdf`](docs/RAPPORT_DE_TESTS.pdf)).

## Structure
```
src/
  server.ts                    démarrage (config par variables d'environnement)
  app.ts                       routes HTTP, validation, gestion d'erreurs, Swagger
  db.ts                        ouverture SQLite + schéma + pragmas
  domain/                      erreurs métier, montants (entiers), validation
  services/payment-service.ts  logique métier et transaction de paiement
test/                          scénarios A–E, API, test multi-processus
docs/ARCHITECTURE.md           fonctionnement et choix techniques
docs/RAPPORT_DE_TESTS.md/.pdf  rapport de tests
```

## Utilisation de l'IA
Conformément à l'énoncé (§5, « l'utilisation d'outils d'intelligence artificielle est autorisée »), ce projet a été réalisé avec l'aide d'un outil d'IA : **Claude Code** (Anthropic). Il a été utilisé pour la conception, l'écriture du code, des tests automatisés et de la documentation, ainsi que pour exécuter les vérifications décrites dans le [rapport de tests](docs/RAPPORT_DE_TESTS.md). Les choix techniques et leurs justifications sont détaillés dans [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

Les choix techniques (TypeScript et Fastify, stockage SQLite, API REST sans interface web, documentation Swagger) ont été arrêtés par moi, parmi les options proposées par l'outil. J'ai relu et vérifié l'ensemble du code, des tests et de la documentation.
