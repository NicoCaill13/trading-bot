---
paths:
  - "prisma/**/migrations/**"
  - "scripts/**"
---

# Migrations & imports de données

- Toute migration exige une autorisation explicite préalable, sur la base moteur uniquement.
- Jamais sur une base distante sans autorisation.
- Imports idempotents, depuis des fichiers locaux, hachés (SHA-256), chaque collecte traçable. Transactions et progression loggée.
