---
paths:
  - "prisma/**"
  - "src/infrastructure/persistence/**"
---

# Prisma 5

## Schéma moteur (à partir du Lot 1B)
- `prisma/engine/schema.prisma`, `ENGINE_DATABASE_URL`, base dédiée, client généré dans une sortie distincte (fixée au Lot 1B).
- Migrations versionnées et commitées dans `prisma/engine/migrations/`. Jamais de `db push`.
- Aucune migration ni `prisma generate` sans autorisation explicite.
- Pas de `prisma.config.ts` ni d'adapter driver : non utilisés avec Prisma 5 dans ce dépôt.

## Conception
- Vraies relations et clés étrangères ; `onDelete: Restrict` pour les données historiques.
- Pas d'unicité reposant sur une colonne nullable (`replaySequence`, `scopeKey` non nullables).
- Historique immuable : une correction crée une nouvelle version. Données opérationnelles modifiables mais auditées.
- Transactions pour le multi-étapes, `select` pour limiter les champs, erreurs Prisma typées.

## Configuration
- Variables d'environnement contrôlées au démarrage de chaque CLI, sans Zod.
