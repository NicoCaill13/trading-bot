---
paths:
  - "src/**/*.ts"
---

# Architecture du moteur

## Stack
Node.js 26 LTS, npm, TypeScript strict, CommonJS (`module: commonjs`, `target: es2021`).
Aucun alias `@/` n'est configuré : imports relatifs.

## Architecture hexagonale
- `src/domain/` : pur. Aucun import de framework, Prisma, réseau, fs ; pas de `Date.now()`, `new Date()` sans argument, `Math.random()`. Données, instant de décision, configuration et versions passés en entrée.
- `src/application/` : ports orientés usages (`src/application/ports/`) et cas d'usage. Ne dépend que du domaine.
- `src/infrastructure/` : adaptateurs (persistance Prisma, fournisseurs, horloge, hachage).
- `src/interfaces/cli/` : seule interface du moteur, en processus distinct. Aucune route HTTP.
- Interdits : un repository par table, GenericRepository, abstraction sans justification.
- Contrats aux frontières du moteur : validation explicite à l'entrée (Zod n'est pas installé). Types Prisma jamais exposés au domaine.
- La pureté du domaine et le sens des dépendances sont vérifiés par ESLint (`.eslintrc.cjs`).

## Style
- Fichiers kebab-case, classes PascalCase, méthodes camelCase, constantes UPPER_SNAKE_CASE. 2 espaces, Prettier (`.prettierrc.json`).
- async/await, pas de `any`.
