# Rapport de tests : mini-système de paiement

**Date** : 02/12/2026 · **Version testée** : `main` (API v1.0.0) · **Verdict : ✅ conforme, aucune anomalie ouverte**

## 1. Résumé

| Indicateur | Résultat |
|---|---|
| Tests automatisés | **44 / 44 réussis** (3 fichiers, ~1,2 s) |
| Stabilité | **20 exécutions consécutives** sans échec |
| Scénarios de l'énoncé A à E | **5 / 5 couverts et validés** |
| Règles de gestion (8) | **8 / 8 couvertes** (voir §4) |
| Test dans un vrai navigateur (Swagger UI) | Parcours complet validé (§6) |
| Panne brutale (`kill -9` en pleine charge) | Base cohérente, aucun double débit (§8) |
| Test de mutation | **4 / 4** régressions volontaires détectées (§9) |
| Spec OpenAPI | Valide (OpenAPI 3.0), toutes les réponses documentées |
| Compatibilité Node | Node 22.23 ✅ · Node 24.23 ✅ · Node 20 ⛔ refusé proprement à l'installation |

Pendant ces tests, **5 anomalies** ont été trouvées et corrigées (§10).

## 2. Environnement de test

- Conteneur Linux, **Node 22.23.5** (suite principale) et **Node 24.23.0** (rejeu de la suite), SQLite 3 intégré à Node (`node:sqlite`).
- Navigateur : **Chromium** piloté par Playwright, ouvert sur `http://127.0.0.1:3200/docs`.
- Outils : Vitest (tests), `@apidevtools/swagger-parser` (validation OpenAPI), `curl`/`fetch` (requêtes réelles).
- **Non testé par moi** : Windows et macOS. Le premier test sur Windows (Node 24) a d'ailleurs révélé l'anomalie n° 1 (§10), corrigée depuis.

## 3. Méthode

1. **Tests automatisés** : scénarios métier, validation des entrées, conformité HTTP/OpenAPI, concurrence multi-processus.
2. **Test fonctionnel dans le navigateur** : le parcours utilisateur réel via Swagger UI (« Try it out »).
3. **Tests de robustesse** : charge parallèle sur le vrai serveur compilé, puis arrêt brutal du processus.
4. **Test de mutation** : casser volontairement chaque garantie pour vérifier que les tests le détectent.
5. **Revue de conformité** aux usages REST/HTTP et à OpenAPI.

## 4. Règles de gestion → preuve

| Règle de l'énoncé | Mécanisme | Preuve |
|---|---|---|
| Paiement ≤ solde disponible | Débit conditionnel atomique `WHERE balance >= montant` | Scénario B ; navigateur : 80 000 refusés sur 70 000 |
| Référence unique | `PRIMARY KEY` sur `payments.reference` | Scénario C (409 si contenu différent) |
| Une demande = un seul débit | Référence = clé d'idempotence, rejeu → 200 | Scénario C ; navigateur : 30 rejeux simultanés → 1 débit |
| Demandes simultanées | `BEGIN IMMEDIATE` + WAL + débit conditionnel | Scénario D ; 60 requêtes parallèles → exactement 10 succès |
| Solde jamais négatif | Débit conditionnel **et** `CHECK (balance >= 0)` | Tests B, D, « garde-fou » |
| Statut de suivi | `PENDING → SUCCESS \| FAILED` + `failureReason` | Scénarios A et B |
| Erreur sans incohérence | Une seule transaction, `ROLLBACK` complet | Scénario E ; `kill -9` (§8) |
| Précision des montants | Entiers (FCFA sans décimales), pas de coercition | `"1000"`, `10.5`, `-5`, `0` → 400 |

## 5. Tests automatisés (44)

| Fichier | Tests | Contenu |
|---|---|---|
| `test/scenarios.test.ts` | 12 | Scénarios **A, B, C, D, E**, dont 20 rejeux parallèles, 50 paiements parallèles, **10 processus** concurrents sur un même fichier, panne injectée après le débit, contrainte CHECK |
| `test/api.test.ts` | 19 | Création d'utilisateur, validation des montants (0, négatif, décimal, chaîne, null, hors limites), 404, pagination, tri, isolation entre utilisateurs, spec Swagger |
| `test/conformity.test.ts` | 13 | OpenAPI valide, codes documentés = codes réellement renvoyés, `Location`, `Cache-Control: no-store`, JSON UTF-8, enveloppe d'erreur uniforme, JSON mal formé, 415, 413, champs inconnus ignorés, aucune fuite d'information sur une 500 |

## 6. Test dans le navigateur (Swagger UI)

Parcours exécuté dans Chromium via « Try it out » :

| Étape | Requête | Attendu | Obtenu |
|---|---|---|---|
| 1 | `POST /users` (alice, 100 000) | 201 + `Location` | ✅ 201, `Location: /users/alice/balance`, `cache-control: no-store` |
| 2 | `POST /payments` 30 000, `PAY-001` | 201 + `Location` | ✅ 201, `SUCCESS`, `Location: /payments/PAY-001` |
| 3 | Même requête rejouée | 200, aucun débit | ✅ 200, `idempotent-replayed: true`, pas de `Location` |
| 4 | `POST /payments` 80 000, `PAY-002` | 422, solde intact | ✅ 422 `INSUFFICIENT_FUNDS`, paiement `FAILED` conservé |
| 5 | `GET /users/alice/balance` | 70 000 | ✅ 70 000 |

Vérifications complémentaires exécutées depuis la page (requêtes réelles du navigateur) :

| Cas | Résultat |
|---|---|
| `GET /payments/PAY-001` / `PAY-002` | 200, `SUCCESS` / `FAILED` |
| `GET /users/alice/payments` | 200, total 2, du plus récent au plus ancien |
| Utilisateur ou référence inconnus | 404 |
| Utilisateur existant / référence réutilisée avec un autre montant | 409 / 409 |
| Montant décimal / chaîne / négatif | 400 / 400 / 400 |
| **Scénario D** : 80 000 et 50 000 simultanés sur 100 000 | un 201 et un 422, solde **20 000** |
| **Charge** : 60 paiements de 10 000 simultanés sur 100 000 | **10** succès, 50 refus, solde **0** |
| **Rejeu** : même demande ×30 simultanés | **1** création, 29 rejeux, un seul débit (solde 70 000) |

Les 59 « erreurs » signalées par la console du navigateur sont uniquement les réponses 4xx attendues (journalisées par Chromium). **Aucune erreur JavaScript.**

**Captures de la réponse du serveur dans Swagger UI :**

**① Création d'utilisateur : 201** avec `Location` et `cache-control: no-store`
![Création d'utilisateur, 201](screenshots/02-swagger-creer-utilisateur-201.png)

**② Rejeu de la même demande : 200** avec `idempotent-replayed: true`, aucun nouveau débit
![Rejeu idempotent, 200](screenshots/03-swagger-paiement-rejeu-200.png)

**③ Solde insuffisant : 422** (paiement conservé en `FAILED`)
![Solde insuffisant, 422](screenshots/04-swagger-solde-insuffisant-422.png)

**④ Solde final : 70 000** (seul le paiement de 30 000 a débité)
![Solde final](screenshots/05-swagger-solde-70000.png)

## 7. Conformité aux normes

| Critère | Statut | Détail |
|---|---|---|
| OpenAPI 3.0 valide | ✅ | Validé par `swagger-parser` (test automatisé) |
| Toutes les réponses documentées | ✅ | 200/201/400/404/409/422/500 selon la route, avec schémas |
| Codes de statut sémantiques | ✅ | 201 création, 200 rejeu, 400 validation, 404, 409 conflit, 415, 413, 422 refus métier |
| `201 Created` + en-tête `Location` | ✅ | Utilisateur et paiement |
| Enveloppe d'erreur uniforme | ✅ | `{ "error": { "code", "message" } }` y compris routes inconnues et JSON invalide |
| JSON UTF-8 | ✅ | `content-type: application/json; charset=utf-8` |
| Pas de cache sur données financières | ✅ | `Cache-Control: no-store` |
| Validation stricte des entrées | ✅ | Pas de coercition de types, champs inconnus ignorés, corps limité à 16 Ko |
| Pas de fuite d'information | ✅ | Les 500 ne révèlent ni chemin, ni message SQL, ni trace |
| Idempotence documentée | ✅ | Description de la route et en-tête `Idempotent-Replayed` |
| Exemples dans Swagger | ✅ | Corps de requête pré-remplis |

Avant / après la mise en conformité :

**Avant** : `/health` dans un groupe « default », aucune réponse d'erreur décrite.
![Swagger avant](screenshots/01-swagger-avant.png)

**Après** : groupes cohérents, description complète, toutes les réponses documentées.
![Swagger après](screenshots/06-swagger-apres.png)

## 8. Robustesse : panne brutale en pleine charge

Procédure : 400 paiements de 1 000 envoyés en parallèle à l'utilisateur `victim` (solde 1 000 000), puis `kill -9` du serveur après 60 ms, vérification de la base, redémarrage, et rejeu par le client de **toutes** ses demandes (il ignore lesquelles ont abouti).

| Vérification | Résultat |
|---|---|
| Paiements validés avant la coupure | 24 (24 000 débités) |
| Solde + somme des succès = 1 000 000 | ✅ 976 000 + 24 000 |
| Paiements `PENDING` orphelins | ✅ 0 |
| Après rejeu des 400 demandes | 24 × 200 (déjà traitées) et 376 × 201 |
| Chaque demande débitée **exactement une fois** | ✅ solde final 600 000, 400 succès |

## 9. Test de mutation

Chaque garantie est cassée volontairement, puis la suite est relancée. Le code est restauré ensuite (44/44 vert).

| Mutation | Tests en échec | Détectée |
|---|---|---|
| Retirer le débit conditionnel et la contrainte CHECK | 8 | ✅ |
| Retirer l'idempotence (ignorer une référence connue) | 6 | ✅ |
| Retirer la transaction (pas de ROLLBACK) | 1 | ✅ |
| Autoriser la coercition de types (`"1000"` accepté) | 3 | ✅ |

## 10. Anomalies trouvées et corrigées

| # | Anomalie | Cause | Correction |
|---|---|---|---|
| 1 | `npm install` échoue sur Windows / Node 24 (Visual Studio C++ requis) | `better-sqlite3` n'a pas de binaire précompilé pour Node 24 | Remplacé par `node:sqlite` (intégré à Node) : plus aucune compilation |
| 2 | Échec intermittent `database is locked` (14 échecs sur 25 avec 10 processus) | `busy_timeout` défini **après** le passage en WAL ; `better-sqlite3` masquait le défaut | `busy_timeout` défini en premier ; 40 exécutions sur 40 réussies |
| 3 | Swagger ne documentait que `200` pour chaque route | Réponses non déclarées dans les schémas | Réponses, schémas d'erreur et exemples ajoutés |
| 4 | `Content-Type: text/plain` renvoyait 400 au lieu de 415 | Parseur `text/plain` actif par défaut dans Fastify | Parseur retiré : 415 `UNSUPPORTED_MEDIA_TYPE` |
| 5 | Pas de `Location` sur les 201 ; routes inconnues dans un autre format d'erreur ; `/health` dans un groupe « default » | Valeurs par défaut du framework | `Location`, handler 404 uniforme, groupe « Système » |

Une version trop ancienne de Node (< 22.13) échoue maintenant immédiatement à l'installation avec un message clair (`EBADENGINE`), au lieu d'une erreur cryptique.

## 11. Limites et ce qui n'est pas couvert

- **Plateformes** : tests réalisés sous Linux (Node 22 et 24). Windows et macOS n'ont pas été testés par moi.
- **Un seul nœud** : SQLite sérialise les écritures. Pour plusieurs serveurs applicatifs, il faudrait PostgreSQL (`SELECT … FOR UPDATE`).
- **Performance** : aucun benchmark de débit ; les tests de charge vérifient la **cohérence**, pas la rapidité.
- **Sécurité applicative** : pas d'authentification ni d'autorisation (hors périmètre de l'énoncé).
- **Endurance** : pas de test de longue durée.
- **Devise** : XOF uniquement.

## 12. Conclusion

Les cinq scénarios de l'énoncé et les huit règles de gestion sont couverts par des tests automatisés qui détectent les régressions (test de mutation), et le comportement a été confirmé dans un navigateur réel et sous panne brutale. Les garanties critiques (solde jamais négatif, un seul débit par demande, atomicité) reposent sur la base de données et non sur le seul code applicatif.

**Reproduire** : `npm install && npm test` (44 tests), puis `npm run build && npm start` et ouvrir `http://localhost:3000/docs`.
