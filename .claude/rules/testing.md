---
paths:
  - "**/*.spec.ts"
  - "test/**"
  - "jest.config.ts"
---

# Tests

Runner : Jest 30 + ts-jest (`jest.config.ts`), `TZ=UTC` via `test/jest.setup.ts`.

- Fichiers `*.spec.ts` sous `src/` (colocalisés) ou `test/`.
- Commandes : `npm test`, `npm run test:unit`, `npx jest <chemin>`.
- Domaine : tests unitaires purs, sans DB, réseau ni horloge réelle (horloge injectée).
- Intégration persistance : base de test dédiée au moteur (Lot 1C+) ; nettoyage après.
- Fixtures CSV synthétiques uniquement (`test/fixtures/`). Aucun appel réseau dans les tests.
- Aucun ajout de code sans test correspondant.

```typescript
describe('ServiceName', () => {
  it('should do something', () => {
    // Arrange / Act / Assert
  });
});
```
