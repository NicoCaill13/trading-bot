import fs from 'fs/promises';
import path from 'path';
import type { AlpacaBar } from '@alpacahq/alpaca-trade-api';
import alpaca from './alpacaClient';
import config from './config';
import { applySplits, loadSplitIndex, type SplitIndex } from './corporateActions';
import { fetchDailyBars, type DailyBar } from './dailyBars';
import {
  EOD_CACHE_KEEP_DAYS,
  flushEodCacheWriteFailures,
  pruneEodCache,
  readEodBars,
  resetEodCacheWriteFailures,
  writeEodBars,
} from './eodCache';
import { createLogger } from './logger';
import { queryRequiredWatchlistTradingDay } from './marketCalendar';
import { assessIndexRegime, combineRegimes } from './marketRegime';
import { createNewsProvider } from './newsProvider';
import { alertCritical, alertInfo } from './notifier';
import { detectEpisodicPivot } from './patterns/episodicPivot';
import { detectElasticBounce } from './patterns/elasticBounce';
import { detectSameDayBand } from './patterns/sameDayBand';
import { detectCupAndHandle, detectFlatBase, detectKullamagiFlag } from './patterns/continuation';
import { detectEtei, detectWyckoffSpring } from './patterns/reversal';
import { detectVcp } from './patterns/vcp';
import type { ContinuationOpts } from './patterns/continuation';
import type { PivotStateOpts } from './patterns/bars';
import type { VcpOpts } from './patterns/vcp';
import { assignRsRatings, distanceFromHigh52w, momentumScore } from './relativeStrength';
import { formatSwingAlert, formatSwingReport } from './reportFormatter';
import { tradeRepublicRejection } from './tradeRepublic';
import { computeAdrPct, isAllowedExchange, isEtfLikeProduct, passesAdrGate } from './screenerMath';
import { assessStrictBullishCatalyst } from './sentiment';
import { buildTheoreticalPlan, scoreSetup } from './swingScoring';
import { syncTradingViewStudyList, toTradingViewSymbol, reviewPublishedCards } from './tradingViewSync';
import { assessTrendTemplate } from './trendTemplate';
import {
  aggregateWeeklyBars,
  assessWeeklyStructure,
  evaluateWeeklyClearance,
} from './weeklyStructure';
import { writeJsonAtomic } from './jsonStore';
import { clampQueryEnd, estCalendarDayKey, nyWallTimeToUtc, toErrorMessage, toESTDate } from './utils';
import type {
  DatedDailyBar,
  FunnelStats,
  PriceBar,
  StudyCard,
  SwingSetup,
  SwingStudyReport,
  WeeklyAssessment,
} from './types';

const log = createLogger('SCREENER');
const newsProvider = createNewsProvider();
const CALENDAR_DAYS_PER_SESSION = 1.75;

export interface UniverseAsset {
  symbol: string;
  exchange: string;
}

export async function getDynamicUniverseAssets(): Promise<UniverseAsset[]> {
  log.info('Fetching dynamic universe from Alpaca...');
  const assets = await alpaca.getAssets({ status: 'active', asset_class: 'us_equity' });
  const filtered: UniverseAsset[] = [];

  for (const asset of assets) {
    if (!asset.tradable) continue;
    if (asset.symbol.includes('.') || asset.symbol.includes('/')) continue;
    if (!isAllowedExchange(asset.exchange ?? '', config.universe.allowedExchanges)) continue;
    if (isEtfLikeProduct({ name: asset.name, attributes: asset.attributes })) continue;
    filtered.push({ symbol: asset.symbol, exchange: asset.exchange });
  }

  log.info(`Universe ${filtered.length} common stocks (from ${assets.length} assets)`);
  return filtered;
}

export async function getDynamicUniverse(): Promise<string[]> {
  const assets = await getDynamicUniverseAssets();
  return assets.map(asset => asset.symbol);
}

function parseNyDay(day: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (match === null) throw new Error(`[SCREENER] Invalid trading day ${day}`);
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function shiftDays(day: string, delta: number): string {
  const date = parseNyDay(day);
  date.setDate(date.getDate() + delta);
  return estCalendarDayKey(date);
}

function toAlpacaBar(symbol: string, bar: DailyBar): AlpacaBar {
  return {
    Symbol: symbol,
    Timestamp: bar.t,
    OpenPrice: bar.o,
    HighPrice: bar.h,
    LowPrice: bar.l,
    ClosePrice: bar.c,
    Volume: bar.v,
    VWAP: bar.c,
    TradeCount: 0,
  } as AlpacaBar;
}

function toPriceBars(bars: readonly AlpacaBar[]): PriceBar[] {
  return bars.map(bar => ({
    open: bar.OpenPrice,
    high: bar.HighPrice,
    low: bar.LowPrice,
    close: bar.ClosePrice,
    volume: bar.Volume,
  }));
}

function toDatedDailyBars(bars: readonly AlpacaBar[]): DatedDailyBar[] {
  return bars.map(bar => ({
    day: barSessionDay(bar.Timestamp),
    open: bar.OpenPrice,
    high: bar.HighPrice,
    low: bar.LowPrice,
    close: bar.ClosePrice,
    volume: bar.Volume,
  }));
}

function barSessionDay(timestamp: string): string {
  return estCalendarDayKey(toESTDate(new Date(timestamp)));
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

interface KeptBars {
  price: PriceBar[];
  dated: DatedDailyBar[];
}

function passesLiquidityGate(kept: KeptBars, tradingDay: string): boolean {
  const last = kept.dated[kept.dated.length - 1];
  if (last === undefined || last.day !== tradingDay) return false;
  if (!(kept.price[kept.price.length - 1].close >= config.universe.minClosePrice)) return false;
  const dollarVolume = averageDollarVolume(kept.price, config.universe.dollarVolumeDays);
  return dollarVolume !== null && dollarVolume >= config.universe.minDollarVolume;
}

function toKeptBars(bars: readonly AlpacaBar[]): KeptBars {
  return { price: toPriceBars(bars), dated: toDatedDailyBars(bars) };
}

async function loadAdjustedSeries(
  symbols: readonly string[],
  tradingDay: string,
  startDay: string,
  splits: SplitIndex,
): Promise<Map<string, KeptBars>> {
  const benchmarks = new Set(config.universe.benchmarks);
  const out = new Map<string, KeptBars>();
  const missing: string[] = [];

  const remember = (symbol: string, bars: AlpacaBar[]): void => {
    if (bars.length === 0) return;
    const kept = toKeptBars(bars);
    if (!benchmarks.has(symbol) && !passesLiquidityGate(kept, tradingDay)) return;
    out.set(symbol, kept);
  };

  let seen = 0;
  for (const symbol of symbols) {
    const cached = await readEodBars(tradingDay, symbol, startDay, splits.mode);
    if (cached !== null && cached.length > 0) remember(symbol, cached);
    else missing.push(symbol);
    seen++;
    if (seen % 2000 === 0) {
      log.info(`Cache scan ${seen}/${symbols.length}, kept ${out.size}`);
    }
  }

  if (missing.length === 0) {
    log.info(`Kept ${out.size} liquid series in memory`);
    return out;
  }

  const start = nyWallTimeToUtc(parseNyDay(startDay), 0, 0);
  const end = clampQueryEnd(
    nyWallTimeToUtc(parseNyDay(shiftDays(tradingDay, 1)), 0, 0),
    config.alpaca.dataFeed,
    config.alpaca.sipDelayMs,
  );
  log.info(`Fetching ${missing.length} daily series (${startDay} → ${tradingDay})`);
  await fetchDailyBars(
    missing,
    start,
    end,
    config.alpaca.dataFeed,
    splits.mode === 'own' ? 'raw' : 'split',
    async (symbol, series) => {
      const alpacaBars = series
        .map(bar => toAlpacaBar(symbol, bar))
        .filter(bar => {
          const day = barSessionDay(bar.Timestamp);
          return day >= startDay && day <= tradingDay;
        })
        .sort((a, b) => a.Timestamp.localeCompare(b.Timestamp));
      const adjusted = splits.mode === 'own'
        ? applySplits(alpacaBars, splits.getSplits(symbol))
        : alpacaBars;
      if (adjusted.length === 0) return;
      await writeEodBars(tradingDay, symbol, startDay, splits.mode, adjusted);
      remember(symbol, adjusted);
    },
  );

  log.info(`Kept ${out.size} liquid series in memory`);
  return out;
}

function emptyFunnel(universe: number): FunnelStats {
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

interface Draft {
  card: StudyCard;
  headline: string | null;
}

type PublishOutcome =
  | { ok: true; draft: Draft }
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
    draft: {
      headline: null,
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
): Draft | null {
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
  return outcome.draft;
}

async function attachCatalysts(drafts: Draft[], tradingDay: string): Promise<StudyCard[]> {
  const lookbackMs = config.episodicPivot.newsLookbackHours * 60 * 60 * 1000;
  const end = nyWallTimeToUtc(parseNyDay(shiftDays(tradingDay, 1)), 12, 0);
  const start = new Date(end.getTime() - lookbackMs);
  const cards: StudyCard[] = [];
  const concurrency = config.sentiment.fetchConcurrency;

  for (let i = 0; i < drafts.length; i += concurrency) {
    const batch = drafts.slice(i, i + concurrency);
    const resolved = await Promise.all(batch.map(async draft => {
      if (draft.card.pattern !== 'EPISODIC_PIVOT') return draft.card;
      try {
        const headlines = await newsProvider.getHeadlines(draft.card.symbol, start, end);
        const assessment = assessStrictBullishCatalyst(headlines);
        if (!assessment.passes) return null;
        return {
          ...draft.card,
          catalystHeadline: assessment.catalystHeadline,
          thesis: `${draft.card.thesis}. ${assessment.catalystHeadline ?? ''}`.trim(),
        };
      } catch (err) {
        log.warn(`${draft.card.symbol} episodic pivot dropped — news: ${toErrorMessage(err)}`);
        return null;
      }
    }));
    for (const card of resolved) {
      if (card !== null) cards.push(card);
    }
  }
  return cards;
}

export async function runSwingScan(asOfTradingDay?: string): Promise<SwingStudyReport> {
  resetEodCacheWriteFailures();
  await pruneEodCache(path.resolve(config.paths.eodCache), EOD_CACHE_KEEP_DAYS);
  const tradingDay = asOfTradingDay ?? await queryRequiredWatchlistTradingDay();
  if (tradingDay === null) {
    throw new Error('[SCREENER] Cannot resolve a trading day');
  }

  const startDay = shiftDays(
    tradingDay,
    -Math.ceil(config.universe.historySessions * CALENDAR_DAYS_PER_SESSION),
  );
  const assets = await getDynamicUniverseAssets();
  const exchangeBySymbol = new Map(assets.map(asset => [asset.symbol, asset.exchange]));
  const symbols = [
    ...config.universe.benchmarks,
    ...assets.map(asset => asset.symbol),
  ];
  const splits = await loadSplitIndex(startDay, tradingDay);
  const series = await loadAdjustedSeries(symbols, tradingDay, startDay, splits);
  flushEodCacheWriteFailures();

  const regimes = config.universe.benchmarks
    .map(symbol => {
      const kept = series.get(symbol);
      if (kept === undefined) return null;
      const dailyRegime = assessIndexRegime(symbol, kept.price, {
        ...config.regime,
        sma50Period: config.trendTemplate.sma50Period,
        sma200Period: config.trendTemplate.sma200Period,
        sma50SlopeBars: config.trendTemplate.sma200SlopeBars,
      });
      if (dailyRegime === null) return null;
      const weeks = aggregateWeeklyBars(kept.dated);
      const weekly = assessWeeklyStructure(weeks, config.weekly);
      return {
        ...dailyRegime,
        weeklyStage: weekly?.stage ?? null,
        sma10w: weekly?.sma10w ?? null,
        sma30w: weekly?.sma30w ?? null,
      };
    })
    .filter((regime): regime is NonNullable<typeof regime> => regime !== null);
  const combined = combineRegimes(regimes);

  const funnel = emptyFunnel(assets.length);
  const liquid: { symbol: string; bars: PriceBar[]; dated: DatedDailyBar[]; dollarVolume: number }[] = [];

  for (const asset of assets) {
    const kept = series.get(asset.symbol);
    series.delete(asset.symbol);
    const lastDay = kept?.dated[kept.dated.length - 1]?.day;
    if (kept === undefined || lastDay !== tradingDay) continue;
    const bars = kept.price;
    const last = bars[bars.length - 1];
    if (!(last.close >= config.universe.minClosePrice)) continue;
    const dollarVolume = averageDollarVolume(bars, config.universe.dollarVolumeDays);
    if (dollarVolume === null || dollarVolume < config.universe.minDollarVolume) continue;
    liquid.push({ symbol: asset.symbol, bars, dated: kept.dated, dollarVolume });
  }
  funnel.liquid = liquid.length;

  const scored = liquid.flatMap(entry => {
    const score = momentumScore(entry.bars.map(bar => bar.close));
    return score === null ? [] : [{ symbol: entry.symbol, score }];
  });
  const ratings = assignRsRatings(scored);

  const drafts: Draft[] = [];
  for (const entry of liquid) {
    const adr = computeAdrPct(
      entry.bars.map(bar => ({ high: bar.high, low: bar.low, close: bar.close })),
      config.universe.adrLookbackDays,
    );
    if (adr === null || !passesAdrGate(adr, config.universe.minAdrPct)) continue;
    funnel.adrPass++;

    const weeks = aggregateWeeklyBars(entry.dated);
    const weekly = assessWeeklyStructure(weeks, config.weekly);

    const rs = ratings.get(entry.symbol) ?? null;
    const template = rs === null
      ? null
      : assessTrendTemplate(entry.bars, rs, config.trendTemplate);
    // One card per symbol: chart setup first, then episodic pivot, then elastic bounce.
    let hasDraft = false;
    if (template?.passed) {
      funnel.templatePass++;
      if (weekly !== null && weekly.stage === 'STAGE_2') {
        funnel.weeklyTrendPass++;
        const setups = detectChartSetups(entry.bars);
        if (setups.length > 0) {
          funnel.chartSetups++;
          const exchange = exchangeBySymbol.get(entry.symbol) ?? 'NASDAQ';
          let accepted: Draft | null = null;
          let firstRejection: 'wide_risk' | 'overhead_supply' | 'broker' = 'wide_risk';
          for (let idx = 0; idx < setups.length; idx++) {
            const outcome = evaluatePublishCandidate(
              entry.symbol,
              exchange,
              entry.bars,
              weekly,
              setups[idx],
              rs,
              adr,
            );
            if (outcome.ok) {
              accepted = outcome.draft;
              break;
            }
            if (idx === 0) firstRejection = outcome.reason;
          }
          if (accepted !== null) {
            drafts.push(accepted);
            hasDraft = true;
          } else recordRejection(firstRejection, funnel);
        }
      }
    }

    // Same-day MM20 to upper-band trips are a zero-fee scalp. They stay in the
    // funnel and are not published: a 0.8% stop and a 6% target do not survive
    // a 1 EUR Trade Republic order.
    if (
      weekly !== null &&
      weekly.stage === 'STAGE_2' &&
      rs !== null &&
      rs >= config.sameDayBand.minRsRating
    ) {
      const session = detectSameDayBand(entry.bars, adr, config.sameDayBand);
      if (session !== null) {
        funnel.sameDayCandidates = (funnel.sameDayCandidates ?? 0) + 1;
      }
    }

    const episodic = detectEpisodicPivot(entry.bars, config.episodicPivot);
    if (episodic !== null && (weekly === null || weekly.close > weekly.sma30w)) {
      funnel.episodicCandidates++;
      if (!hasDraft) {
        const draft = tryPublish(
          entry.symbol,
          exchangeBySymbol.get(entry.symbol) ?? 'NASDAQ',
          entry.bars,
          weekly,
          episodic,
          rs,
          adr,
          funnel,
        );
        if (draft !== null) {
          drafts.push(draft);
          hasDraft = true;
        }
      }
    }

    // Track 2 — elastic long above the 200-day average (RSI(2) or a failed 20-day low).
    // Skipped when the name already qualifies as a trend leader.
    if (!hasDraft && !template?.passed) {
      const elastic = detectElasticBounce(
        entry.bars,
        weeks,
        weekly,
        entry.dollarVolume,
        adr,
        config.elasticBounce,
      );
      if (elastic !== null) {
        funnel.elasticCandidates = (funnel.elasticCandidates ?? 0) + 1;
        const draft = tryPublish(
          entry.symbol,
          exchangeBySymbol.get(entry.symbol) ?? 'NASDAQ',
          entry.bars,
          weekly,
          elastic,
          rs,
          adr,
          funnel,
        );
        if (draft !== null) drafts.push(draft);
      }
    }
  }

  const resolvedCards = await attachCatalysts(drafts, tradingDay);
  const byScore = (a: StudyCard, b: StudyCard): number =>
    b.masterScore - a.masterScore || a.symbol.localeCompare(b.symbol);
  const trendCards = resolvedCards
    .filter(card => card.track !== 'ELASTIC_BOUNCE')
    .sort(byScore)
    .slice(0, config.patterns.maxPublished);
  const elasticCards = resolvedCards
    .filter(card => card.track === 'ELASTIC_BOUNCE')
    .sort(byScore)
    .slice(0, config.elasticBounce.maxPublished);
  const selected = [...trendCards, ...elasticCards];
  let cards = selected;
  const quoteRejections: string[] = [];
  if (config.tradingView.enabled && asOfTradingDay === undefined && selected.length > 0) {
    const review = await reviewPublishedCards(
      selected,
      config.tradingView,
      config.patterns.maxExtensionPct,
    );
    if (review.error !== null) {
      log.warn(`Quote gate skipped: ${review.error}`);
    } else {
      cards = review.cards;
      for (const item of review.rejected) {
        log.info(`Quote gate rejected ${item.symbol}: ${item.reason}`);
        quoteRejections.push(`${item.symbol}: ${item.reason}`);
      }
    }
  }

  funnel.published = cards.length;
  funnel.episodicPass = cards.filter(card => card.pattern === 'EPISODIC_PIVOT').length;
  funnel.elasticPass = cards.filter(card => card.track === 'ELASTIC_BOUNCE').length;
  const trendCount = cards.filter(card => card.track !== 'ELASTIC_BOUNCE').length;
  const elasticCount = cards.length - trendCount;

  const spy = series.get('SPY');
  let benchmarkReturn: number | null = null;
  if (spy !== undefined && spy.price.length > 21) {
    const last = spy.price[spy.price.length - 1].close;
    const past = spy.price[spy.price.length - 21].close;
    if (past > 0) benchmarkReturn = last / past - 1;
  }

  const report: SwingStudyReport = {
    generatedAt: new Date().toISOString(),
    tradingDay,
    benchmarkReturn,
    universeSize: assets.length,
    liquidFiltered: funnel.liquid,
    symbols: cards.map(card => ({ symbol: card.symbol, origin: 'V1_CORE' as const })),
    regimes,
    combinedStatus: combined.status,
    recommendedExposurePct: combined.recommendedExposurePct,
    funnel,
    cards,
  };

  await writeJsonAtomic(path.resolve(config.paths.watchlist), report, { pretty: true });
  const reportDir = path.resolve(config.paths.reports);
  await fs.mkdir(reportDir, { recursive: true });
  const stem = path.join(reportDir, `${tradingDay}-swing-study`);
  await fs.writeFile(`${stem}.md`, formatSwingReport(report), 'utf8');
  await writeJsonAtomic(`${stem}.json`, report, { pretty: true });

  log.info(
    `Scan ${tradingDay}: published ${cards.length} ` +
    `(trend ${trendCount}, séance ${cards.filter(card => card.pattern === 'SAME_DAY_BAND').length}/${funnel.sameDayCandidates ?? 0}, ` +
    `elastic ${elasticCount}/${funnel.elasticCandidates ?? 0}, ` +
    `template ${funnel.templatePass}, weekly Stage 2 ${funnel.weeklyTrendPass}, ` +
    `episodic ${funnel.episodicPass}, overhead supply ${funnel.rejectedOverheadSupply}, ` +
    `wide stop ${funnel.rejectedWideRisk})`,
  );
  const alertBody = quoteRejections.length === 0
    ? formatSwingAlert(report)
    : `${formatSwingAlert(report)}\nÉcartés par le cours: ${quoteRejections.join(' | ')}`;
  await alertInfo(`Radar swing ${tradingDay}`, alertBody);

  if (config.tradingView.enabled) {
    if (asOfTradingDay !== undefined) {
      log.info('Skipping TradingView sync on historical replay (--date)');
    } else {
      const tvSummary = await syncTradingViewStudyList(report, config.tradingView);
      if (tvSummary.error !== null) {
        await alertCritical('TradingView sync', tvSummary.error);
      }
    }
  }

  return report;
}
