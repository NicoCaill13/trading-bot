# Workflow projet

## Lots
- Un lot = une issue GitHub (#3 Lot 0 … #13 Étape 3). Lire l'issue et vérifier que le lot précédent est clos.
- Plan court, puis diff par lot de fichiers, puis Accept / Reject, puis écriture. Jamais de lot suivant sans validation explicite.

## ANALYSE vs EXÉCUTION
- ANALYSE : rapport dans la conversation (ou `./docs/` si demandé), aucune modification.
- EXÉCUTION : limitée au périmètre de l'issue. Mode pas clair : demander avant d'écrire.

## Clôture de lot
1. `npm run typecheck`, `npm run lint`, `npm test` (+ `npm run build` si le code applicatif change).
2. Rapport : fichiers modifiés, commandes exécutées, résultats, écarts, proposition du lot suivant.
3. Proposer un commit ; commit et push uniquement sur autorisation.

## Commits
Conventional commits (`feat|fix|docs|style|refactor|test|chore|build(scope): subject`).
commitlint et husky ne sont pas installés : convention appliquée manuellement.
