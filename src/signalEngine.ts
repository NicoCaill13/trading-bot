/**
 * Pure signal engine: daily bars in, study cards out. No network, disk or clock.
 * The live scan and the backtest both call it, so they cannot drift apart.
 */

import config from './config';
import { assessIndexRegime } from './marketRegime';
import type { PivotStateOpts } from './patterns/bars';
import {
  detectCupAndHandle,
  detectFlatBase,
  detectKullamagiFlag,
  type ContinuationOpts,
} from './patterns/continuation';
import { detectElasticBounce } from './patterns/elasticBounce';
import { detectEpisodicPivot } from './patterns/episodicPivot';
import { detectEtei, detectWyckoffSpring } from './patterns/reversal';
import { detectSameDayBand } from './patterns/sameDayBand';
import { detectVcp, type VcpOpts } from './patterns/vcp';
import { assignRsRatings, distanceFromHigh52w, momentumScore } from './relativeStrength';
import { computeAdrPct, passesAdrGate } from './screenerMath';
import { buildTheoreticalPlan, scoreSetup } from './swingScoring';
import { tradeRepublicRejection } from './tradeRepublic';
import { toTradingViewSymbol } from './tradingViewSync';
import { assessTrendTemplate } from './trendTemplate';
import {
  aggregateWeeklyBars,
  assessWeeklyStructure,
  evaluateWeeklyClearance,
} from './weeklyStructure';
import type {
  DatedDailyBar,
  FunnelStats,
  IndexRegime,
  PriceBar,
  StudyCard,
  SwingSetup,
  WeeklyAssessment,
} from './types';

export interface SymbolSeries {
  symbol: string;
  exchange: string;
  /** Oldest first, last bar on the evaluated session. */
  bars: readonly DatedDailyBar[];
}

function averageDollarVolume(bars: readonly PriceBar[], days: number): number | null {
  if (bars.length < days) return null;
  const slice = bars.slice(-days);
  let sum = 0;
  for (const bar of slice) sum += bar.close * bar.volume;
  return sum / days;
}

function pivotStateOpts(): PivotStateOpts {
  const p = config.patterns;
  return {
    maxDistanceBelowPct: p.maxDistanceBelowPct,
    maxExtensionPct: p.maxExtensionPct,
    minBreakoutRvol: p.minBreakoutRvol,
    rvolAvgDays: p.rvolAvgDays,
  };
}

function continuationOpts(): ContinuationOpts {
  const p = config.patterns;
  return {
    ...pivotStateOpts(),
    cupMinBars: p.cupMinBars,
    cupMaxBars: p.cupMaxBars,
    cupMinDepthPct: p.cupMinDepthPct,
    cupMaxDepthPct: p.cupMaxDepthPct,
    handleMinBars: p.handleMinBars,
    handleMaxBars: p.handleMaxBars,
    handleMaxRetracePct: p.handleMaxRetracePct,
    flagImpulseMinPct: p.flagImpulseMinPct,
    flagImpulseMaxBars: p.flagImpulseMaxBars,
    flagMinBars: p.flagMinBars,
    flagMaxBars: p.flagMaxBars,
    flagVolDryUpRatio: p.flagVolDryUpRatio,
    flagAdrRiskMultiple: p.flagAdrRiskMultiple,
    adrLookbackDays: config.universe.adrLookbackDays,
    flatBaseMinBars: p.flatBaseMinBars,
    flatBaseBars: p.flatBaseBars,
    flatBaseAtrShort: p.flatBaseAtrShort,
    flatBaseAtrRef: p.flatBaseAtrRef,
    flatBaseAtrCompressionRatio: p.flatBaseAtrCompressionRatio,
    flatBaseMaxRangePct: p.flatBaseMaxRangePct,
    maxRiskPct: p.maxRiskPct,
  };
}

function vcpOpts(): VcpOpts {
  const p = config.patterns;
  return {
    ...pivotStateOpts(),
    swingWing: p.swingWing,
    minBaseBars: p.vcpMinBaseBars,
    maxBaseBars: p.vcpMaxBaseBars,
    minContractions: p.vcpMinContractions,
    maxContractions: p.vcpMaxContractions,
    contractionRatio: p.vcpContractionRatio,
    maxLastContraction: p.vcpMaxLastContraction,
    dryUpRatio: p.vcpDryUpRatio,
    dryUpLookback: 50,
  };
}

function detectChartSetups(bars: readonly PriceBar[]): SwingSetup[] {
  const cont = continuationOpts();
  const reversal = {
    swingWing: config.patterns.swingWing,
    springReclaimRvol: config.patterns.minBreakoutRvol,
    springSupportTolerancePct: 0.005,
    springMinDepthPct: config.patterns.springMinDepthPct,
    eteiBreakoutRvol: config.patterns.minBreakoutRvol,
    rvolAvgDays: config.patterns.rvolAvgDays,
    maxAgeBars: config.patterns.reversalMaxAgeBars,
    maxExtensionPct: config.patterns.maxExtensionPct,
  };
  return [
    detectVcp(bars, vcpOpts()),
    detectCupAndHandle(bars, cont),
    detectKullamagiFlag(bars, cont),
    detectFlatBase(bars, cont),
    detectWyckoffSpring(bars, reversal),
    detectEtei(bars, reversal),
  ].filter((setup): setup is SwingSetup => setup !== null);
}

function tradingViewUrl(exchange: string, symbol: string): string {
  const [venue, ticker] = toTradingViewSymbol(exchange, symbol).split(':');
  return `https://www.tradingview.com/chart/?symbol=${venue}:${encodeURIComponent(ticker)}`;
}

export function passesLiquidityGate(
  bars: readonly DatedDailyBar[],
  tradingDay: string,
): boolean {
  const last = bars[bars.length - 1];
  if (last === undefined || last.day !== tradingDay) return false;
  if (!(last.close >= config.universe.minClosePrice)) return false;
  const dollarVolume = averageDollarVolume(bars, config.universe.dollarVolumeDays);
  return dollarVolume !== null && dollarVolume >= config.universe.minDollarVolume;
}

export function emptyFunnel(universe: number): FunnelStats {
  return {
    universe,
    liquid: 0,
    adrPass: 0,
    templatePass: 0,
    weeklyTrendPass: 0,
    chartSetups: 0,
    episodicCandidates: 0,
    episodicPass: 0,
    elasticCandidates: 0,
    elasticPass: 0,
    sameDayCandidates: 0,
    rejectedOverheadSupply: 0,
    rejectedWideRisk: 0,
    rejectedBroker: 0,
    published: 0,
  };
}

type PublishOutcome =
  | { ok: true; card: StudyCard }
  | { ok: false; reason: 'wide_risk' | 'overhead_supply' | 'broker' };

export function evaluatePublishCandidate(
  symbol: string,
  exchange: string,
  bars: readonly PriceBar[],
  weekly: WeeklyAssessment | null,
  setup: SwingSetup,
  rsRating: number | null,
  adr: number,
): PublishOutcome {
  const close = bars[bars.length - 1].close;
  const plan = buildTheoreticalPlan(
    setup,
    close,
    config.referenceSizing.capitalUsd,
    config.referenceSizing.riskPerTradePct,
    config.referenceSizing.maxPositionPct,
  );
  const isElastic = setup.track === 'ELASTIC_BOUNCE' || setup.pattern === 'ELASTIC_BOUNCE';
  const isSameDay = setup.pattern === 'SAME_DAY_BAND';
  const maxRiskAllowed = isElastic
    ? Math.max(
        config.elasticBounce.baseMaxRiskPct,
        config.elasticBounce.adrRiskMultiple * (adr / 100),
      )
    : config.patterns.maxRiskPct;
  if (plan === null || plan.riskPct > maxRiskAllowed) {
    return { ok: false, reason: 'wide_risk' };
  }
  // Elastic exits on the 5-day average, not at 2R: the detector owns its reward gates.
  if (!isElastic && tradeRepublicRejection(plan, config.tradeRepublic) !== null) {
    return { ok: false, reason: 'broker' };
  }

  const clearance = weekly
    ? evaluateWeeklyClearance(weekly, plan.entry, setup.stop, config.weekly.overheadBufferPct)
    : null;
  if (!isElastic && !isSameDay && clearance !== null && !clearance.blueSky && clearance.roomToResistanceR !== null) {
    const minRoomR =
      (clearance.nearestResistance?.touches ?? 0) >= 2
        ? config.weekly.minRoomToResistanceR
        : config.weekly.singleTouchMinRoomR;
    if (clearance.roomToResistanceR < minRoomR) {
      return { ok: false, reason: 'overhead_supply' };
    }
  }

  const highs = bars.map(bar => bar.high);
  const distance = distanceFromHigh52w(highs, close, config.trendTemplate.weekSessions);
  const scored = scoreSetup({
    rsRating,
    setup,
    riskPct: plan.riskPct,
    adrPct: adr,
    distanceFromHigh52wPct: distance,
    weekly,
    clearance,
  });
  const template = assessTrendTemplate(bars, rsRating ?? 0, config.trendTemplate);

  return {
    ok: true,
    card: {
      symbol,
      exchange,
      track: isElastic ? 'ELASTIC_BOUNCE' : 'TREND',
      pattern: setup.pattern,
      state: setup.state,
      grade: scored.grade,
      masterScore: scored.masterScore,
      close,
      pivot: setup.pivot,
      stop: setup.stop,
      riskPct: plan.riskPct,
      entry: plan.entry,
      target2r: plan.target2r,
      target3r: plan.target3r,
      referenceQty: plan.qty,
      rsRating,
      adrPct: adr,
      rvol: setup.rvol,
      distanceFromHigh52wPct: distance,
      sma5Daily: setup.sma5Daily ?? null,
      sma200Daily: setup.sma200Daily ?? null,
      rsi2: setup.rsi2 ?? null,
      mm7Daily: setup.mm7Daily ?? null,
      mm20Daily: setup.mm20Daily ?? null,
      weeklyBollingerLower: setup.weeklyBollingerLower ?? null,
      ema10: template?.ema10 ?? null,
      ema20: template?.ema20 ?? null,
      sma50: template?.sma50 ?? null,
      weeklyStage: weekly?.stage ?? null,
      sma10w: weekly?.sma10w ?? null,
      sma30w: weekly?.sma30w ?? null,
      sma40w: weekly?.sma40w ?? null,
      weeklyMaAligned: weekly?.maAligned ?? false,
      tightWeeksCount: weekly?.tightWeeksCount ?? 0,
      weeklySupport: clearance?.nearestSupport?.price ?? null,
      weeklyResistance: clearance?.nearestResistance?.price ?? null,
      weeklyBlueSky: clearance?.blueSky ?? true,
      roomToResistanceR: clearance?.roomToResistanceR ?? null,
      thesis: setup.thesis,
      catalystHeadline: null,
      tradingViewUrl: tradingViewUrl(exchange, symbol),
    },
  };
}

function recordRejection(
  reason: 'wide_risk' | 'overhead_supply' | 'broker',
  funnel: FunnelStats,
): void {
  if (reason === 'wide_risk') funnel.rejectedWideRisk++;
  else if (reason === 'broker') funnel.rejectedBroker = (funnel.rejectedBroker ?? 0) + 1;
  else funnel.rejectedOverheadSupply++;
}

function tryPublish(
  symbol: string,
  exchange: string,
  bars: readonly PriceBar[],
  weekly: WeeklyAssessment | null,
  setup: SwingSetup,
  rsRating: number | null,
  adr: number,
  funnel: FunnelStats,
): StudyCard | null {
  const outcome = evaluatePublishCandidate(
    symbol,
    exchange,
    bars,
    weekly,
    setup,
    rsRating,
    adr,
  );
  if (!outcome.ok) {
    recordRejection(outcome.reason, funnel);
    return null;
  }
  return outcome.card;
}

export function assessBenchmark(symbol: string, bars: readonly PriceBar[]): IndexRegime | null {
  return assessIndexRegime(symbol, bars, {
    ...config.regime,
    sma50Period: config.trendTemplate.sma50Period,
    sma200Period: config.trendTemplate.sma200Period,
    sma50SlopeBars: config.trendTemplate.sma200SlopeBars,
  });
}

/** At most one card per symbol: chart setup first, then episodic pivot, then elastic bounce. */
function evaluateSymbol(
  { symbol, exchange, bars }: SymbolSeries,
  rs: number | null,
  funnel: FunnelStats,
): StudyCard | null {
  const adr = computeAdrPct(bars, config.universe.adrLookbackDays);
  if (adr === null || !passesAdrGate(adr, config.universe.minAdrPct)) return null;
  funnel.adrPass++;

  const weeks = aggregateWeeklyBars(bars);
  const weekly = assessWeeklyStructure(weeks, config.weekly);
  const template = rs === null ? null : assessTrendTemplate(bars, rs, config.trendTemplate);
  const publish = (setup: SwingSetup): StudyCard | null =>
    tryPublish(symbol, exchange, bars, weekly, setup, rs, adr, funnel);

  let card: StudyCard | null = null;
  if (template?.passed) {
    funnel.templatePass++;
    if (weekly?.stage === 'STAGE_2') {
      funnel.weeklyTrendPass++;
      const setups = detectChartSetups(bars);
      if (setups.length > 0) funnel.chartSetups++;
      const outcomes = setups.map(setup =>
        evaluatePublishCandidate(symbol, exchange, bars, weekly, setup, rs, adr));
      const accepted = outcomes.find(outcome => outcome.ok);
      if (accepted?.ok) card = accepted.card;
      else if (outcomes.length > 0 && !outcomes[0].ok) recordRejection(outcomes[0].reason, funnel);
    }
  }

  // Counted, never published: a 0.8% stop does not survive a 1 EUR order.
  if (
    weekly?.stage === 'STAGE_2' &&
    rs !== null &&
    rs >= config.sameDayBand.minRsRating &&
    detectSameDayBand(bars, adr, config.sameDayBand) !== null
  ) {
    funnel.sameDayCandidates = (funnel.sameDayCandidates ?? 0) + 1;
  }

  const episodic = detectEpisodicPivot(bars, config.episodicPivot);
  if (episodic !== null && (weekly === null || weekly.close > weekly.sma30w)) {
    funnel.episodicCandidates++;
    card ??= publish(episodic);
  }

  if (card === null && !template?.passed) {
    const dollarVolume = averageDollarVolume(bars, config.universe.dollarVolumeDays) ?? 0;
    const elastic = detectElasticBounce(
      bars, weeks, weekly, dollarVolume, adr, config.elasticBounce,
    );
    if (elastic !== null) {
      funnel.elasticCandidates = (funnel.elasticCandidates ?? 0) + 1;
      card = publish(elastic);
    }
  }
  return card;
}

/** Every card of one session. `liquid` must already have passed the liquidity gate. */
export function evaluateSession(
  liquid: readonly SymbolSeries[],
  funnel: FunnelStats,
): StudyCard[] {
  funnel.liquid = liquid.length;
  const ratings = assignRsRatings(liquid.flatMap(({ symbol, bars }) => {
    const score = momentumScore(bars.map(bar => bar.close));
    return score === null ? [] : [{ symbol, score }];
  }));
  return liquid.flatMap(entry =>
    evaluateSymbol(entry, ratings.get(entry.symbol) ?? null, funnel) ?? []);
}

/** Best scores first, capped per track. */
export function selectPublishedCards(cards: readonly StudyCard[]): StudyCard[] {
  const ranked = [...cards].sort(
    (a, b) => b.masterScore - a.masterScore || a.symbol.localeCompare(b.symbol),
  );
  return [
    ...ranked
      .filter(card => card.track !== 'ELASTIC_BOUNCE')
      .slice(0, config.patterns.maxPublished),
    ...ranked
      .filter(card => card.track === 'ELASTIC_BOUNCE')
      .slice(0, config.elasticBounce.maxPublished),
  ];
}
