import fs from 'fs/promises';
import path from 'path';
import type { AlpacaBar } from '@alpacahq/alpaca-trade-api';
import alpaca from './alpacaClient';
import config from './config';
import { applySplits, loadSplitIndex, splitsAfter, type SplitIndex } from './corporateActions';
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
import { combineRegimes } from './marketRegime';
import { createNewsProvider } from './newsProvider';
import { alertCritical, alertInfo } from './notifier';
import { formatSwingAlert, formatSwingReport } from './reportFormatter';
import { isAllowedExchange, isEtfLikeProduct } from './screenerMath';
import { assessStrictBullishCatalyst } from './sentiment';
import {
  assessBenchmark,
  emptyFunnel,
  evaluateSession,
  passesLiquidityGate,
  selectPublishedCards,
  type SymbolSeries,
} from './signalEngine';
import { syncTradingViewStudyList, reviewPublishedCards } from './tradingViewSync';
import {
  aggregateWeeklyBars,
  assessWeeklyStructure,
} from './weeklyStructure';
import { writeJsonAtomic } from './jsonStore';
import { clampQueryEnd, estCalendarDayKey, getESTDate, nyWallTimeToUtc, toErrorMessage, toESTDate } from './utils';
import type {
  DatedDailyBar,
  StudyCard,
  SwingStudyReport,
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

/**
 * Cached bars are on the scale of `tradingDay`, whatever the day they are read.
 * Later events, such as a split effective on the morning of the scan, are
 * applied in memory only.
 */
export async function loadAdjustedSeries(
  symbols: readonly string[],
  tradingDay: string,
  startDay: string,
  splits: SplitIndex,
): Promise<Map<string, DatedDailyBar[]>> {
  const benchmarks = new Set(config.universe.benchmarks);
  const out = new Map<string, DatedDailyBar[]>();
  const missing: string[] = [];

  const remember = (symbol: string, bars: AlpacaBar[]): void => {
    if (bars.length === 0) return;
    const kept = toDatedDailyBars(
      applySplits(bars, splitsAfter(splits.getSplits(symbol), tradingDay)),
    );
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
        ? applySplits(
            alpacaBars,
            splits.getSplits(symbol).filter(split => split.exDate <= tradingDay),
          )
        : alpacaBars;
      if (adjusted.length === 0) return;
      await writeEodBars(tradingDay, symbol, startDay, splits.mode, adjusted);
      remember(symbol, adjusted);
    },
  );

  log.info(`Kept ${out.size} liquid series in memory`);
  return out;
}

async function attachCatalysts(drafts: readonly StudyCard[], tradingDay: string): Promise<StudyCard[]> {
  const lookbackMs = config.episodicPivot.newsLookbackHours * 60 * 60 * 1000;
  const end = nyWallTimeToUtc(parseNyDay(shiftDays(tradingDay, 1)), 12, 0);
  const start = new Date(end.getTime() - lookbackMs);
  const cards: StudyCard[] = [];
  const concurrency = config.sentiment.fetchConcurrency;

  for (let i = 0; i < drafts.length; i += concurrency) {
    const batch = drafts.slice(i, i + concurrency);
    const resolved = await Promise.all(batch.map(async card => {
      if (card.pattern !== 'EPISODIC_PIVOT') return card;
      try {
        const headlines = await newsProvider.getHeadlines(card.symbol, start, end);
        const assessment = assessStrictBullishCatalyst(headlines);
        if (!assessment.passes) return null;
        return {
          ...card,
          catalystHeadline: assessment.catalystHeadline,
          thesis: `${card.thesis}. ${assessment.catalystHeadline ?? ''}`.trim(),
        };
      } catch (err) {
        log.warn(`${card.symbol} episodic pivot dropped — news: ${toErrorMessage(err)}`);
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
  const symbols = [
    ...config.universe.benchmarks,
    ...assets.map(asset => asset.symbol),
  ];
  // A replay stays on the scale of its own day; a live scan uses today's.
  const scaleDay = asOfTradingDay ?? estCalendarDayKey(getESTDate());
  const splits = await loadSplitIndex(startDay, scaleDay);
  const series = await loadAdjustedSeries(symbols, tradingDay, startDay, splits);
  flushEodCacheWriteFailures();

  const regimes = config.universe.benchmarks
    .map(symbol => {
      const kept = series.get(symbol);
      if (kept === undefined) return null;
      const dailyRegime = assessBenchmark(symbol, kept);
      if (dailyRegime === null) return null;
      const weeks = aggregateWeeklyBars(kept);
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
  const liquid: SymbolSeries[] = [];
  for (const { symbol, exchange } of assets) {
    const bars = series.get(symbol);
    if (bars !== undefined && passesLiquidityGate(bars, tradingDay)) {
      liquid.push({ symbol, exchange, bars });
    }
  }
  const drafts = evaluateSession(liquid, funnel);

  const resolvedCards = await attachCatalysts(drafts, tradingDay);
  const selected = selectPublishedCards(resolvedCards);
  let cards = selected;
  const quoteRejections: string[] = [];
  if (config.tradingView.enabled && asOfTradingDay === undefined && selected.length > 0) {
    const review = await reviewPublishedCards(
      selected,
      config.tradingView,
      config.patterns.maxExtensionPct,
      splits,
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
  if (spy !== undefined && spy.length > 21) {
    const last = spy[spy.length - 1].close;
    const past = spy[spy.length - 21].close;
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
