# Git & sécurité

## Branches
- Interdiction de travailler ou de commit sur `master`, `main` ou `develop`.
- Si la branche courante est l'une d'elles : refuser d'écrire du code et demander une branche.
- Nommage : `{type}/{description}` (ex. `feature/pre-match-engine-stage-1`).
  Types : `feature`, `fix`, `docs`, `style`, `refactor`, `test`, `build`, `chore`.
- Aucun commit, push, stash, reset, clean ou push forcé sans autorisation explicite.

## Dépendances
- Interdiction d'installer une dépendance seul : proposer la commande `npm install …` dans le chat.
- npm est le seul gestionnaire (`package-lock.json`). Jamais bun, yarn ni pnpm.
- Installation reproductible : `npm ci`.

## Environnement
- macOS ou Linux, commandes Bash. Version de Node fixée par `.nvmrc`.
- Docs locales (`docs/spec-v1.md`, `prisma/`) avant toute recherche web.

## Fichiers sensibles
- Ne jamais lire, afficher ni committer `.env` / `.env.*`, credentials ou clés API.
- Aucun CSV réel de fournisseur dans Git (fixtures synthétiques uniquement).
- Ne pas committer `dist/`, `coverage/`, `node_modules/`.
