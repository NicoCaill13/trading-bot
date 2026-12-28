# Swing Study Radar

Radar de lecture seule sur les actions US. Il applique, après la clôture, les filtres de Weinstein, Minervini, O'Neil, Kullamägi et Wyckoff, puis écrit une fiche par setup encore actionnable. Aucun ordre n'est envoyé à Alpaca.

Ce n'est pas une preuve d'edge. Les études déjà dans `scripts/study*.ts` n'ont pas validé le momentum, la dérive post-catalyseur ni la surprise de résultats sur cet univers. Le radar sert à préparer une liste d'étude, pas à trader à ta place.

## Ce qu'il retient

Architecture bi-moteur sur les actions ordinaires NYSE et NASDAQ (hors ETF) :

**Piste 1 — Leaders en Tendance (Phase 2 / Momentum).** Univers prix ≥ 10 $, dollar volume moyen 20 séances ≥ 20 M$, ADR 14 jours > 3 %. Le Trend Template Daily de Minervini doit passer (prix et empilement SMA50 / SMA150 / SMA200, SMA200 haussière, à plus de 30 % du plus bas 52 semaines, à moins de 25 % du plus haut, force relative ≥ 70), **confirmé en Weekly par une vraie Phase 2 de Weinstein** (`Close > SMA30W` avec `SMA30W` haussière). Ensuite une seule figure, dans cet ordre : VCP, tasse avec anse, drapeau de Kullamägi, base plate (15–25 séances), spring de Wyckoff (creux ≥ 0,8 % sous support), épaule-tête-épaule inversée, ou **episodic pivot** (gap ≥ 10 %, RVOL 50j ≥ 3, catalyseur presse haussier).

**Piste 2 — Rebonds élastiques (court terme).** Prix ≥ 12 $, dollar volume ≥ 40 M$/j, ADR ≥ 4,5 %. Le cours doit clôturer au-dessus de la MM200. Signal : RSI(2) ≤ 10, ou échec d'un plus bas 20 séances réintégré le jour même, avec une bougie de reprise (clôture au-dessus de l'ouverture, dans la moitié haute). Une bande de Bollinger weekly qui s'ouvre vers le bas, clôture encore sous la bande, écarte la fiche. Stop sous le plus bas du signal. Sortie sur la MM5, ou au bout de 5 séances.

**Supports & Résistances Weekly ("Overhead Supply").** Les bougies hebdomadaires sont reconstruites depuis les barres daily ajustées des splits (`SMA10W`, `SMA30W`, `SMA40W`, *3-Weeks Tight*, zones de pivots S/R sur 52 semaines). Tout setup qui bute sur un plafond Weekly multi-touches à moins de `1,4R` au-dessus de l'entrée (`1,1R` sur simple sommet isolé) est écarté (`rejectedOverheadSupply`) ; l'absence de plafond hebdomadaire est signalée en **Voie libre (Blue Sky)**. Pour la piste 1, un stop supérieur à 9 % écarte la fiche, tout comme un stop inférieur à 3 % ou un objectif 2R qui ne couvre pas trois fois les frais Trade Republic (ticket de 90 €, 1 € par ordre, soit un stop d'environ 4,45 % au minimum). La taille affichée est indicative : capital de référence × risque / (entrée − stop), plafonnée en notionnel. Le régime de SPY et QQQ (moyennes 50 et 200, jours de distribution) est écrit en tête du rapport et ne bloque pas la liste : en correction les fiches restent là, marquées « observation ».

## Lancer

```bash
npm install
cp .env.example .env
npm run scan
```

`npm run scan -- --date 2026-11-24` refait le rapport d'une séance passée. `npm start` attend chaque jour de bourse US **14:00 Europe/Paris** (avant l'ouverture de Wall Street), puis scanne la dernière séance déjà clôturée. Le watchdog (`npm run watchdog`) vérifie que le processus écrit encore son heartbeat et qu'un scan du jour calendaire de Paris existe après 14:20.

Sorties :

- `data/reports/YYYY-MM-DD-swing-study.md`
- `data/reports/YYYY-MM-DD-swing-study.json`
- `data/watchlist.json` (même contenu, pour le watchdog)

Chaque fiche a un lien TradingView, le pivot, le stop, le risque, les objectifs 2R et 3R, la force relative et, pour un episodic pivot, le titre de presse.

### Synchronisation TradingView (optionnelle)

Le radar peut pousser automatiquement les valeurs retenues dans une watchlist personnalisée TradingView et mettre à jour un indicateur Pine v6 (`Niveaux Bot IA`) qui trace entrées, supports, résistances, stops et objectifs en 0 à 3 appels MCP par jour :

```bash
npm run tv:auth
```

Cela ouvre l'autorisation OAuth 2.1 dans le navigateur et crée `./data/tv-oauth.json` (`0600`). Sur un serveur distant sans navigateur, copiez `./data/tv-oauth.json` puis activez `TV_SYNC_ENABLED=true`, `TV_TREND_WATCHLIST_ID` (liste `Trending IA`), `TV_TRADING_WATCHLIST_ID` (liste `Trading IA`) et `TV_PINE_SCRIPT_ID` dans `.env`.

## Vérifier

```bash
npm test
npm run typecheck
npm run typecheck:all
```

## Layout

| Fichier | Rôle |
|---|---|
| `src/index.ts` | CLI `--once` / `--date`, ou boucle 14:00 Europe/Paris |
| `src/screener.ts` | Univers, barres daily, entonnoir, écriture du rapport |
| `src/marketRegime.ts` | Régime SPY / QQQ |
| `src/relativeStrength.ts` | Centile de force relative |
| `src/trendTemplate.ts` | Huit critères Daily de Minervini |
| `src/weeklyStructure.ts` | Agrégation 1W, Phase Weinstein, SMA10W/30W/40W, zones S/R Weekly |
| `src/patterns/` | VCP, tasse, drapeau, base, spring, ETEI, episodic pivot |
| `src/swingScoring.ts` | Note /100 et taille indicative |
| `src/reportFormatter.ts` | Markdown et alerte |
| `scripts/study*.ts` | Études déjà menées, inchangées dans leur conclusion |
