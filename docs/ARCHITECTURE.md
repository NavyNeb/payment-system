# Fonctionnement général et choix techniques

## Vue d'ensemble
```
Client HTTP ──> Fastify (app.ts) ──> PaymentService ──> SQLite (transaction)
                validation JSON      règles métier      CHECK / UNIQUE / FK
```
- **app.ts** : routes, validation stricte des entrées, traduction des erreurs métier en codes HTTP.
- **PaymentService** : toute la logique métier ; il ne dépend pas de HTTP (utilisable et testable seul).
- **SQLite** : source de vérité. Les garanties critiques sont portées par la base, pas par le code applicatif.

## Choix techniques
| Choix | Raison |
|---|---|
| TypeScript + Fastify | Typage strict, validation par schéma JSON, Swagger intégré, démarrage rapide. |
| SQLite via `node:sqlite` (intégré à Node) | Vraies transactions ACID, contraintes d'intégrité, aucune dépendance native à compiler (pas de Visual Studio/C++ sur Windows) ni de base à installer. |
| Montants en **entiers** | Le FCFA n'a pas de décimales : pas de flottant, donc aucune erreur d'arrondi. Aucune coercition (`"1000"` et `10.5` sont refusés). |
| Pas de framework d'ORM | Peu de SQL, et le SQL explicite rend les garanties (débit conditionnel, transaction) visibles. |

## Règles de gestion → mécanismes → tests
| Règle | Mécanisme | Test |
|---|---|---|
| Paiement ≤ solde | `UPDATE … SET balance = balance - :m WHERE id = :u AND balance >= :m` : la vérification et le débit forment **une seule instruction atomique** (pas de « lire puis écrire »). 0 ligne modifiée → refus. | Scénario B |
| Solde jamais négatif | Le débit conditionnel **et** `CHECK (balance >= 0)` en base (dernier rempart, même si le code était contourné). | B, D, « garde-fou » |
| Référence unique | `payments.reference` est `PRIMARY KEY`. | C |
| Une demande = un seul débit (idempotence) | La référence sert de clé d'idempotence : si elle existe déjà avec le même contenu, on renvoie le paiement existant (200, `Idempotent-Replayed: true`) sans débiter. Même référence avec un autre montant/utilisateur → 409. | C (séquentiel et 20 requêtes parallèles) |
| Demandes simultanées | Chaque paiement s'exécute dans `BEGIN IMMEDIATE` (verrou d'écriture pris d'emblée), WAL + `busy_timeout` pour sérialiser aussi les écritures **entre processus**. | D (80 000 + 50 000, 50 × 10 000, 10 processus) |
| Cohérence en cas d'erreur | Insertion du paiement + débit + changement de statut dans **une seule transaction** : toute exception provoque un `ROLLBACK` complet. | E (panne injectée après le débit) |
| Statut de suivi | `PENDING → SUCCESS \| FAILED` (+ `failureReason`). `PENDING` n'existe qu'à l'intérieur de la transaction : jamais visible de l'extérieur. | A, B |
| Précision des montants | Entiers `INTEGER` en base et en code, validés (`Number.isSafeInteger`, > 0, plafonnés à 10¹²). | `api.test.ts` |

## Déroulé d'un paiement (`PaymentService.pay`)
1. Validation des entrées (utilisateur, montant entier > 0, référence).
2. `BEGIN IMMEDIATE`.
3. La référence existe déjà ? → même contenu : **rejeu** (aucun débit) ; contenu différent : **409**.
4. L'utilisateur existe ? sinon **404** (rien n'est écrit).
5. Insertion du paiement en `PENDING`.
6. Débit conditionnel atomique.
   - Refusé → paiement `FAILED / INSUFFICIENT_FUNDS`, **COMMIT** (la tentative est tracée), réponse **422**.
   - Accepté → paiement `SUCCESS`, **COMMIT**, réponse **201**.
7. Toute exception inattendue → `ROLLBACK`, réponse **500**, aucune donnée modifiée. Le client peut rejouer la même référence.

## Décisions et limites assumées
- **La référence est choisie par le client** (clé d'idempotence). C'est ce qui permet à un client qui n'a pas reçu la réponse de réessayer sans risque.
- **Un refus pour solde insuffisant consomme la référence** : le rejeu renvoie le même 422. Pour retenter, le client utilise une nouvelle référence. Choix volontaire : un rejeu doit toujours renvoyer le même résultat.
- **Node est mono-thread** : les tests concurrents en un seul processus ne prouvent pas à eux seuls la correction. C'est pourquoi un test lance 10 **processus** indépendants sur le même fichier SQLite ; la garantie vient bien de la base.
- Devise unique (XOF), sans authentification : hors périmètre de l'énoncé.

## Pistes d'évolution
- Authentification et autorisation (un utilisateur ne voit que ses paiements).
- Table de ledger en écriture seule (écritures débit/crédit) pour l'audit et la réconciliation.
- Expiration des clés d'idempotence, multi-devises, approvisionnement de compte.
- PostgreSQL en production : `SELECT … FOR UPDATE` ou le même débit conditionnel, avec pool de connexions.
- Notifications asynchrones (file de messages) et statuts supplémentaires (`REFUNDED`, `CANCELLED`).
