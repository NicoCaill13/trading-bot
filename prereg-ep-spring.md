# Pré-enregistrement : sorties et régime sur episodic pivot et spring

Écrit et commité avant tout calcul de H1, H2 et H3. Données : 2020-01-01 à 2024-12-31. La période 2025-2026 reste fermée.

## Ce qui est déjà connu (ces tests ne sont pas vierges)

- Sur 2020-2024, sortie actuelle, brut par trade : EP +1,64 % (122 trades), spring +0,91 % (218 trades). Les deux perdent en 2022.
- EP gardé 20 séances sans objectif : 2,0 % ± 2,0 avec stop, 3,5 % ± 2,4 sans stop.
- Une réussite n'autorise donc qu'une chose : ouvrir la validation 2025-2026.

## Hypothèses

- **H1, EP** : stop initial conservé, pas d'objectif 2R. Sortie à l'ouverture qui suit une clôture sous la MM20, 60 séances maximum.
- **H2, EP + spring** : signal pris seulement si SPY clôture au-dessus de sa MM200 le jour du signal. Sorties actuelles inchangées.
- **H3, spring** : même sortie que H1, sans aucun réglage.

Un seul essai par hypothèse. Aucune variante, combinaison ni retouche de seuil après lecture.

## Signaux et trades

- Signaux : fiches EP et spring publiées par `src/signalEngine.ts`, sans changement. Le filtre presse n'est pas simulé.
- Entrée inchangée : ouverture de la séance suivante, si elle est au-dessus du stop et sous l'objectif 2R affiché. Tous les signaux EP et spring suivent cette règle.
- Une position par action et par hypothèse. Un signal est ignoré tant que la précédente est ouverte. H2 filtre d'abord les signaux, puis constitue un livre pour les gardés et un pour les écartés.
- **Coupure (anti-censure)** : H1 et H3 excluent tout signal qui n'a pas 60 séances complètes jusqu'au 2024-12-31 inclus ; H2, 25 séances. La règle lit seulement la date du signal et le calendrier de bourse (séances de SPY), jamais l'issue du trade.
- Action qui cesse de coter : sortie à sa dernière clôture connue.
- Aucun trade n'est retiré après coup. Les écarts de cours de plus de 40 % entre deux séances pendant un trade sont listés pour information.

## Exécution de la sortie MM20

- MM20 et MM200 : moyennes simples de clôtures ajustées des splits, non ajustées des dividendes. La MM20 inclut les clôtures d'avant l'entrée.
- Le stop initial reste prioritaire tant que le trade est ouvert, séance d'entrée comprise. Touché en séance : sortie au stop. Ouverture sous le stop : sortie à l'ouverture.
- La règle « clôture < MM20 » s'évalue dès la première clôture après l'entrée, donc celle de la séance d'entrée. Sortie à l'ouverture suivante.
- Sans autre sortie : clôture de la 60e séance, séance d'entrée comprise.

## Critères

Coût : ticket de 1 000 €, 2 € de frais et 0,5 % de slippage aller-retour, soit 0,7 %. Un seul critère manqué rejette l'hypothèse.

1. **Taille** : au moins 80 trades.
2. **Gain net** : borne basse de l'IC à 98,3 % (trois essais, z = 2,394) de la moyenne nette au-dessus de 0. Erreur regroupée par semaine d'entrée.
3. **Concentration** : moyenne nette positive sans les 5 meilleurs trades.
4. **Années** (année d'entrée) : moyenne nette positive en retirant n'importe quelle année, et au moins 3 années positives sur 5. Une année sans trade n'est pas positive. Les effectifs gardés et écartés sont affichés par année.
5. **Vraie sélection** : borne basse de l'IC 95 % au-dessus de 0 pour l'écart brut avec la moyenne des actions qui passent les filtres de liquidité et d'ADR le jour du signal. Elles sont achetées à la même ouverture et vendues la même séance, à l'ouverture si le trade sort sur la MM20, sinon à la clôture.
6. **Face à SPY** : rendement annuel supérieur à un mélange SPY + cash de même drawdown maximal.
   - Capital 10 000 €, `1 000 €` fixes par position, 10 positions maximum, sans levier. Cash à 0 %, SPY hors dividendes.
   - S'il y a plus de signaux que de places, choix au hasard : 100 tirages. On retient le rendement annuel médian et le drawdown maximal médian, en valorisation quotidienne à la clôture.
   - Mélange : part de SPY constante, rééquilibrée chaque jour sans frais, plafonnée à 100 %.
   - Même période pour les deux : toutes les séances de 2020 à 2024.
7. **H2 seulement** : moyenne nette des trades écartés inférieure à celle des trades gardés. Sans trade écarté, le critère échoue.

## Restitution

- Les 7 critères ligne par ligne (OK / KO) avec leurs chiffres.
- H1 et H3 : sortie actuelle recalculée sur exactement les mêmes trades, à titre descriptif.
- H2 : la sortie ne change pas ; la comparaison porte sur les trades gardés et écartés.

## Décision

Si les trois hypothèses échouent, on acte qu'il n'y a pas d'avantage exploitable dans ces figures.

## Résultat (exécution unique du 2026-12-28)

Commande : `npx tsx scripts/studyEpSpring.ts`, après `npm run backtest`. Protocole commité avant le calcul (`0cf263c`). Chiffres nets de 0,7 % de coût, sauf le critère 5, brut.

| Critère | H1 | H2 | H3 |
|---|---|---|---|
| 1. Taille | OK : 112 | OK : 302 | OK : 229 |
| 2. Gain net, IC 98,3 % | KO : -0,05 % ± 2,28 | KO : 0,35 % ± 1,29 | KO : -0,24 % ± 1,41 |
| 3. Sans le top 5 | KO : -1,48 % | OK : 0,00 % (arrondi, positif) | KO : -1,15 % |
| 4. Années | KO : 3/5 positives, négatif sans 2020, 2021 ou 2023 | OK : 3/5 positives, minimum 0,08 % sans 2023 | KO : 2/5 positives |
| 5. Sélection, IC 95 % | KO : -0,44 % ± 2,04 | KO : 0,61 % ± 1,00 | KO : 0,20 % ± 1,09 |
| 6. Par an, contre SPY + cash | KO : -0,10 % contre 3,13 % | KO : 2,20 % contre 5,73 % | KO : -0,99 % contre 7,86 % |
| 7. Trades écartés | - | OK : -0,20 % contre 0,35 % | - |
| **Verdict** | **Rejetée** | **Rejetée** | **Rejetée** |

Drawdown maximal médian : H1 8,72 %, H2 15,83 %, H3 21,58 %.

Effectifs par année d'entrée, 2020 à 2024 : H1 36 / 21 / 10 / 25 / 20 ; H2 gardés 63 / 97 / 9 / 59 / 74, écartés 16 / 0 / 34 / 9 / 0 ; H3 41 / 78 / 35 / 40 / 35.

Sortie actuelle sur les mêmes trades, à titre descriptif : EP 0,37 % net contre -0,05 % avec la MM20 ; spring 0,02 % contre -0,24 %.

**Décision : pas d'avantage exploitable dans ces figures.** Les marges sont larges : ce n'est pas la preuve d'un effet nul, mais rien ne justifie de miser dessus. La période 2025-2026 reste fermée.
