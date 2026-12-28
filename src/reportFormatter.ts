import type { MarketRegimeStatus, StudyCard, SwingStudyReport, WeinsteinStage } from './types';

const STATUS_LABEL: Record<MarketRegimeStatus, string> = {
  CONFIRMED_UPTREND: 'tendance confirmée',
  UPTREND_UNDER_PRESSURE: 'tendance sous pression',
  CORRECTION: 'correction',
};

const STAGE_LABEL: Record<WeinsteinStage, string> = {
  STAGE_1: 'Phase 1 (base)',
  STAGE_2: 'Phase 2 (avancée)',
  STAGE_3: 'Phase 3 (sommet)',
  STAGE_4: 'Phase 4 (déclin)',
};

function money(value: number): string {
  return value.toFixed(2);
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)} %`;
}

/** At 0 % exposure cards stay visible as a study list, never as an entry. */
function isObservationOnly(report: SwingStudyReport): boolean {
  return report.recommendedExposurePct === 0;
}

function renderCard(
  lines: string[],
  card: StudyCard,
  index: number,
  observationOnly: boolean,
): void {
  const isElastic = card.track === 'ELASTIC_BOUNCE' || card.pattern === 'ELASTIC_BOUNCE';
  const isSameDay = card.pattern === 'SAME_DAY_BAND';
  lines.push(`### ${index + 1}. ${card.symbol} — ${card.grade} (${card.masterScore}/100)${observationOnly ? ' — observation' : ''}`);
  lines.push('');
  lines.push(`[Graphique](${card.tradingViewUrl})`);
  lines.push('');
  lines.push(`${card.pattern} / ${card.state}. ${card.thesis}`);
  if (card.catalystHeadline) {
    lines.push(`Catalyseur : ${card.catalystHeadline}`);
  }
  lines.push('');
  lines.push(`- Clôture : ${money(card.close)}`);
  lines.push(`- Pivot : ${money(card.pivot)}`);
  lines.push(`- Stop : ${money(card.stop)} (risque ${pct(card.riskPct)})`);
  lines.push(`- Entrée de référence : ${money(card.entry)}`);
  if (isSameDay) {
    const gain = card.entry > 0 ? (card.target2r - card.entry) / card.entry : 0;
    lines.push(`- Entrée (MM20) : ${money(card.entry)}`);
    lines.push(`- Sortie (Bollinger haute) : ${money(card.target2r)} (+${pct(gain)})`);
    lines.push('- Échéance : la séance');
  } else if (isElastic) {
    const g1 = card.entry > 0 ? (card.target2r - card.entry) / card.entry : 0;
    lines.push(`- Sortie (MM5 Daily) : ${money(card.target2r)} (+${pct(g1)})`);
    lines.push('- Échéance : 5 séances, la tenue s\'arrête là');
  } else {
    lines.push(`- Objectif 2R : ${money(card.target2r)}`);
    lines.push(`- Objectif 3R : ${money(card.target3r)}`);
  }
  lines.push(`- Taille indicative : ${card.referenceQty} titre(s)`);
  lines.push(`- RS : ${card.rsRating ?? 'n/a'}`);
  lines.push(`- ADR : ${card.adrPct.toFixed(2)} %`);
  lines.push(`- RVOL : ${card.rvol === null ? 'n/a' : card.rvol.toFixed(2) + 'x'}`);
  lines.push(
    `- Distance au plus haut 52 semaines : ` +
    `${card.distanceFromHigh52wPct === null ? 'n/a' : pct(card.distanceFromHigh52wPct)}`,
  );
  if (isElastic) {
    lines.push(
      `- Repères élastique : MM200 ${card.sma200Daily == null ? 'n/a' : money(card.sma200Daily)}, ` +
      `RSI(2) ${card.rsi2 == null ? 'n/a' : card.rsi2.toFixed(1)}, ` +
      `MM5 ${card.sma5Daily == null ? 'n/a' : money(card.sma5Daily)}, ` +
      `MM20 (contexte) ${card.mm20Daily == null ? 'n/a' : money(card.mm20Daily)}, ` +
      `Bollinger W basse ${card.weeklyBollingerLower == null ? 'n/a' : money(card.weeklyBollingerLower)}`,
    );
  }
  lines.push(
    `- Daily MM : EMA10 ${card.ema10 === null ? 'n/a' : money(card.ema10)}, ` +
    `EMA20 ${card.ema20 === null ? 'n/a' : money(card.ema20)}, ` +
    `SMA50 ${card.sma50 === null ? 'n/a' : money(card.sma50)}`,
  );
  const stageStr = card.weeklyStage ? STAGE_LABEL[card.weeklyStage] : 'n/a';
  const tightStr = card.tightWeeksCount >= 3 ? ` (${card.tightWeeksCount} semaines serrées)` : '';
  lines.push(
    `- Weekly Tendance : ${stageStr}${tightStr} — ` +
    `SMA10W ${card.sma10w === null ? 'n/a' : money(card.sma10w)}, ` +
    `SMA30W ${card.sma30w === null ? 'n/a' : money(card.sma30w)}, ` +
    `SMA40W ${card.sma40w === null ? 'n/a' : money(card.sma40w)}` +
    `${card.weeklyMaAligned ? ' [alignées]' : ''}`,
  );
  const resistanceStr = card.weeklyBlueSky
    ? 'Voie libre (Blue Sky)'
    : card.weeklyResistance !== null
      ? `${money(card.weeklyResistance)} (${card.roomToResistanceR !== null ? card.roomToResistanceR.toFixed(1) + 'R' : 'n/a'})`
      : 'n/a';
  lines.push(
    `- Weekly S/R : Support ${card.weeklySupport === null ? 'n/a' : money(card.weeklySupport)} | ` +
    `Résistance ${resistanceStr}`,
  );
  lines.push('');
}

/** French study sheet. No orders are implied; levels are a checklist. */
export function formatSwingReport(report: SwingStudyReport): string {
  const lines: string[] = [];
  lines.push(`# Radar swing — ${report.tradingDay}`);
  lines.push('');
  lines.push(`Généré le ${report.generatedAt}. Lecture seule : aucun ordre n'est transmis.`);
  lines.push('');
  lines.push('## Régime');
  lines.push('');
  lines.push(
    `Lecture combinée : **${STATUS_LABEL[report.combinedStatus]}**. ` +
    `Exposition indicative : **${report.recommendedExposurePct} %**.` +
    (isObservationOnly(report) ? ' Les fiches ci-dessous sont en observation : pas d\'entrée.' : ''),
  );
  lines.push('');
  for (const regime of report.regimes) {
    const weeklyInfo = regime.weeklyStage
      ? `, Weekly ${STAGE_LABEL[regime.weeklyStage]} (SMA10W ${regime.sma10w ? money(regime.sma10w) : 'n/a'} / SMA30W ${regime.sma30w ? money(regime.sma30w) : 'n/a'})`
      : '';
    lines.push(
      `- ${regime.symbol} : ${STATUS_LABEL[regime.status]}, ` +
      `close ${money(regime.close)}, SMA50 ${money(regime.sma50)}, ` +
      `SMA200 ${money(regime.sma200)}, SMA50 ${regime.sma50Rising ? 'haussière' : 'non haussière'}, ` +
      `${regime.distributionDays} jour(s) de distribution${weeklyInfo}`,
    );
  }
  lines.push('');
  lines.push('## Entonnoir');
  lines.push('');
  const funnel = report.funnel;
  lines.push(`- Univers : ${funnel.universe}`);
  lines.push(`- Liquides : ${funnel.liquid}`);
  lines.push(`- ADR : ${funnel.adrPass}`);
  lines.push(`- Trend Template (Daily) : ${funnel.templatePass}`);
  lines.push(`- Phase 2 Weinstein (Weekly) : ${funnel.weeklyTrendPass}`);
  lines.push(`- Figures chartistes (Piste 1) : ${funnel.chartSetups}`);
  lines.push(`- Episodic pivots candidats / retenus : ${funnel.episodicCandidates} / ${funnel.episodicPass}`);
  lines.push(
    `- Rebonds élastiques (MM200, RSI(2) ou plus bas 20j) candidats / retenus (Piste 2) : ` +
    `${funnel.elasticCandidates ?? 0} / ${funnel.elasticPass ?? 0}`,
  );
  lines.push(`- Écartés car résistance Weekly trop proche : ${funnel.rejectedOverheadSupply}`);
  lines.push(`- Écartés car le stop dépasse le plafond de risque : ${funnel.rejectedWideRisk}`);
  lines.push(`- Écartés car le gain ne couvre pas les frais ou le stop est trop serré : ${funnel.rejectedBroker ?? 0}`);
  lines.push(`- Fiches publiées : ${funnel.published}`);
  lines.push('');

  if (report.cards.length === 0) {
    lines.push('## Fiches');
    lines.push('');
    lines.push('Aucune fiche aujourd\'hui.');
    return lines.join('\n');
  }

  const trendCards = report.cards.filter(
    card => card.track !== 'ELASTIC_BOUNCE' && card.pattern !== 'ELASTIC_BOUNCE',
  );
  const elasticCards = report.cards.filter(
    card => card.track === 'ELASTIC_BOUNCE' || card.pattern === 'ELASTIC_BOUNCE',
  );

  lines.push('## Piste 1 — Leaders en Tendance (Phase 2 / Momentum)');
  lines.push('');
  if (trendCards.length === 0) {
    lines.push('Aucun setup de tendance au pivot sur cette séance.');
    lines.push('');
  } else {
    trendCards.forEach((card, idx) => renderCard(lines, card, idx, isObservationOnly(report)));
  }

  lines.push('## Piste 2 — Rebonds élastiques (au-dessus de la MM200)');
  lines.push('');
  lines.push(
    '*Court terme : sortie sur la MM5 Daily, ou au bout de 5 séances. Stop sous le plus bas du signal. Pas de tenue 3R.*',
  );
  lines.push('');
  if (elasticCards.length === 0) {
    lines.push('Aucun rebond élastique qualifié sur cette séance.');
    lines.push('');
  } else {
    elasticCards.forEach((card, idx) => renderCard(lines, card, idx, isObservationOnly(report)));
  }

  return lines.join('\n');
}

export function formatSwingAlert(report: SwingStudyReport): string {
  const trendCount = report.cards.filter(
    c => c.track !== 'ELASTIC_BOUNCE' && c.pattern !== 'ELASTIC_BOUNCE',
  ).length;
  const elasticCount = report.cards.length - trendCount;
  const header =
    `${STATUS_LABEL[report.combinedStatus]} — exposition ${report.recommendedExposurePct} %\n` +
    `${report.cards.length} fiche(s)${isObservationOnly(report) ? ' en observation' : ''} (Swing: ${trendCount} | Élastique: ${elasticCount})`;
  if (report.cards.length === 0) return header;

  const top = report.cards.slice(0, 10).map(card => {
    const isElastic = card.track === 'ELASTIC_BOUNCE' || card.pattern === 'ELASTIC_BOUNCE';
    if (card.pattern === 'SAME_DAY_BAND') {
      const gain = card.entry > 0 ? ((card.target2r - card.entry) / card.entry) * 100 : 0;
      return `[SEANCE] ${card.symbol} ${card.grade} MM20 ${card.entry.toFixed(2)} stop ${card.stop.toFixed(2)} -> BB ${card.target2r.toFixed(2)} (+${gain.toFixed(1)}%)`;
    }
    if (isElastic) {
      return `[ELASTIC] ${card.symbol} ${card.grade} pivot ${card.pivot.toFixed(2)} stop ${card.stop.toFixed(2)} -> MM5 ${card.target2r.toFixed(2)}`;
    }
    const sr = card.weeklyBlueSky
      ? 'BlueSky'
      : card.roomToResistanceR !== null
        ? `R:${card.roomToResistanceR.toFixed(1)}R`
        : 'W';
    return `[TREND] ${card.symbol} ${card.grade} ${card.pattern} [${sr}] pivot ${card.pivot.toFixed(2)} stop ${card.stop.toFixed(2)}`;
  });
  return `${header}\n${top.join('\n')}`;
}
