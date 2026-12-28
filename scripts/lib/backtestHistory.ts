/**
 * Multi-year daily history for the backtest, delisted names included.
 * Stored in shards so an interrupted download resumes where it stopped.
 */

import fs from 'fs/promises';
import path from 'path';
import type { AlpacaBar } from '@alpacahq/alpaca-trade-api';
import alpaca from '../../src/alpacaClient';
import config from '../../src/config';
import { applySplits, loadSplitIndex, type SplitEvent } from '../../src/corporateActions';
import { fetchDailyBars } from '../../src/dailyBars';
import { readJson, writeJsonAtomic } from '../../src/jsonStore';
import { isEtfLikeProduct } from '../../src/screenerMath';
import { clampQueryEnd } from '../../src/utils';
import { getJson } from './barFetch';
import type { DatedDailyBar } from '../../src/types';

const HISTORY_DIR = path.resolve('data/backtest/history');
const HISTORY_START = '2018-06-01';
/** Last session a development run may read. Everything after it is the holdout. */
export const DEVELOPMENT_CUTOFF = '2024-12-31';
/** Same depth as the live scan: 525 calendar days. */
const WARMUP_DAYS = 540;
const FORWARD_DAYS = 60;
/** A series silent for longer than this before the window ends has stopped trading. */
const DELISTED_AFTER_DAYS = 7;
const SHARD_SIZE = 400;
const DOWNLOAD_LANES = 3;
/** Wider than the live gates, so a later study can look below them. */
const STORE_MIN_PRICE = 5;
const STORE_MIN_DOLLAR_VOLUME = 5_000_000;
const DOLLAR_VOLUME_DAYS = 20;

type PackedBar = [day: string, open: number, high: number, low: number, close: number, volume: number];

interface PackedSeries {
  symbol: string;
  splits: SplitEvent[];
  bars: PackedBar[];
}

interface HistoryManifest {
  start: string;
  end: string;
  symbols: string[];
}

export interface HistorySeries {
  symbol: string;
  splits: readonly SplitEvent[];
  /** Adjusted for every split up to the end of the data set. */
  bars: DatedDailyBar[];
}

const manifestPath = path.join(HISTORY_DIR, 'manifest.json');
const shardPath = (index: number): string =>
  path.join(HISTORY_DIR, `shard-${String(index).padStart(3, '0')}.json`);

function isManifest(value: unknown): value is HistoryManifest {
  const manifest = value as Partial<HistoryManifest> | null;
  return typeof manifest?.start === 'string' && typeof manifest.end === 'string' &&
    Array.isArray(manifest.symbols);
}

/** Companies bought or wiped out are often absent from the asset list. */
async function fetchDisappearedSymbols(start: string, end: string): Promise<string[]> {
  const symbols: string[] = [];
  let pageToken: string | null = null;
  do {
    const params = new URLSearchParams({
      types: 'cash_merger,stock_merger,stock_and_cash_merger,worthless_removal',
      start,
      end,
      limit: '1000',
    });
    if (pageToken) params.set('page_token', pageToken);
    const body = await getJson(`${config.alpaca.dataUrl}/v1/corporate-actions?${params.toString()}`);
    const groups = Object.values((body.corporate_actions ?? {}) as Record<string, unknown[]>);
    for (const entry of groups.flat() as { acquiree_symbol?: unknown; symbol?: unknown }[]) {
      const symbol = entry.acquiree_symbol ?? entry.symbol;
      if (typeof symbol === 'string') symbols.push(symbol);
    }
    pageToken = typeof body.next_page_token === 'string' ? body.next_page_token : null;
  } while (pageToken);
  return symbols;
}

async function resolveSymbols(start: string, end: string): Promise<string[]> {
  const excluded = new Set<string>();
  const symbols = new Set<string>(config.universe.benchmarks);
  for (const status of ['active', 'inactive']) {
    for (const asset of await alpaca.getAssets({ status, asset_class: 'us_equity' })) {
      const venueOk = status === 'active'
        ? config.universe.allowedExchanges.includes(asset.exchange ?? '')
        : !['ARCA', 'BATS'].includes(asset.exchange ?? '');
      if (venueOk && !isEtfLikeProduct({ name: asset.name, attributes: asset.attributes })) {
        symbols.add(asset.symbol);
      } else excluded.add(asset.symbol);
    }
  }
  for (const symbol of await fetchDisappearedSymbols(start, end)) {
    if (!excluded.has(symbol)) symbols.add(symbol);
  }
  return [...symbols].filter(symbol => /^[A-Z]{1,5}$/.test(symbol)).sort();
}

function everTradable(bars: readonly AlpacaBar[]): boolean {
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].ClosePrice * bars[i].Volume;
    const expired = bars[i - DOLLAR_VOLUME_DAYS];
    if (expired) sum -= expired.ClosePrice * expired.Volume;
    if (
      i >= DOLLAR_VOLUME_DAYS - 1 &&
      bars[i].ClosePrice >= STORE_MIN_PRICE &&
      sum / DOLLAR_VOLUME_DAYS >= STORE_MIN_DOLLAR_VOLUME
    ) return true;
  }
  return false;
}

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true, () => false);
}

export async function downloadHistory(end: string, log: (line: string) => void): Promise<void> {
  const saved = await readJson(manifestPath);
  let manifest: HistoryManifest;
  if (isManifest(saved)) manifest = saved;
  else {
    manifest = { start: HISTORY_START, end, symbols: await resolveSymbols(HISTORY_START, end) };
    await writeJsonAtomic(manifestPath, manifest);
  }
  const { start, end: until, symbols } = manifest;
  const shards = Math.ceil(symbols.length / SHARD_SIZE);
  log(`${symbols.length} symbols, ${start} to ${until}, ${shards} shards`);

  const splits = await loadSplitIndex(start, until);
  // The broker fallback hides split dates, which would leak future splits into past prices.
  if (splits.mode !== 'own') throw new Error('[BACKTEST] Split history unavailable, retry later');

  let next = 0;
  let done = 0;
  const lane = async (): Promise<void> => {
    while (next < shards) {
      const index = next++;
      if (!await exists(shardPath(index))) {
        const batch = symbols.slice(index * SHARD_SIZE, (index + 1) * SHARD_SIZE);
        const series: PackedSeries[] = [];
        await fetchDailyBars(
          batch,
          new Date(`${start}T00:00:00Z`),
          clampQueryEnd(
            new Date(`${until}T23:59:59Z`), config.alpaca.dataFeed, config.alpaca.sipDelayMs,
          ),
          config.alpaca.dataFeed,
          'raw',
          (symbol, raw) => {
            const bars = raw.map(bar => ({
              Symbol: symbol, Timestamp: bar.t, OpenPrice: bar.o, HighPrice: bar.h,
              LowPrice: bar.l, ClosePrice: bar.c, Volume: bar.v, VWAP: bar.c, TradeCount: 0,
            }) as AlpacaBar);
            if (!config.universe.benchmarks.includes(symbol) && !everTradable(bars)) return;
            const events = [...splits.getSplits(symbol)];
            series.push({
              symbol,
              splits: events,
              // Daily bars are stamped at New York midnight, so the UTC date is the session.
              bars: applySplits(bars, events).map(bar => [
                bar.Timestamp.slice(0, 10), bar.OpenPrice, bar.HighPrice,
                bar.LowPrice, bar.ClosePrice, bar.Volume,
              ]),
            });
          },
        );
        await writeJsonAtomic(shardPath(index), series);
      }
      done++;
      if (done % 5 === 0 || done === shards) log(`history ${done}/${shards}`);
    }
  };
  await Promise.all(Array.from({ length: DOWNLOAD_LANES }, lane));
}

export function shiftDay(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

/** Bars needed to replay `year`. A development year never reaches past the cutoff. */
export function historyWindow(
  year: number,
  forwardDays = FORWARD_DAYS,
): { from: string; to: string } {
  const lastDay = `${year}-12-31`;
  const to = shiftDay(lastDay, forwardDays);
  return {
    from: shiftDay(`${year}-01-01`, -WARMUP_DAYS),
    to: lastDay <= DEVELOPMENT_CUTOFF && to > DEVELOPMENT_CUTOFF ? DEVELOPMENT_CUTOFF : to,
  };
}

/** The only way to read prices: nothing outside [from, to] leaves this function. */
export async function loadHistory(
  { from, to }: { from: string; to: string },
  directory = HISTORY_DIR,
): Promise<HistorySeries[]> {
  const files = (await fs.readdir(directory)).filter(name => name.startsWith('shard-')).sort();
  const out: HistorySeries[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const shard = JSON.parse(await fs.readFile(path.join(directory, file), 'utf8')) as PackedSeries[];
    for (const { symbol, splits, bars } of shard) {
      const kept = bars.filter(([day]) => day >= from && day <= to);
      if (kept.length === 0) continue;
      // A renamed company can be served under both tickers: keep one copy.
      const signature = `${kept[kept.length - 1].join()}|${kept[kept.length >> 1].join()}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      out.push({
        symbol,
        splits,
        bars: kept.map(([day, open, high, low, close, volume]) =>
          ({ day, open, high, low, close, volume })),
      });
    }
  }
  return out;
}

/**
 * Sessions following `index`, or null when the window ends before the path does.
 * Keeping a cut path would bias the sample: fast stops resolve, slow winners do not.
 */
export function forwardPath(
  bars: readonly DatedDailyBar[],
  index: number,
  sessions: number,
  windowEnd: string,
): { forward: DatedDailyBar[]; delisted: boolean } | null {
  const forward = bars.slice(index + 1, index + 1 + sessions);
  if (forward.length === sessions) return { forward, delisted: false };
  const delisted = bars[bars.length - 1].day < shiftDay(windowEnd, -DELISTED_AFTER_DAYS);
  return delisted ? { forward, delisted } : null;
}

/** Ratio from today's share scale back to the scale quoted on `day`. */
export function futureSplitFactor(splits: readonly SplitEvent[], day: string): number {
  return splits.reduce((factor, split) => (split.exDate > day ? factor * split.ratio : factor), 1);
}

export function rescaleBars(bars: DatedDailyBar[], factor: number): DatedDailyBar[] {
  if (factor === 1) return bars;
  return bars.map(bar => ({
    day: bar.day,
    open: bar.open * factor,
    high: bar.high * factor,
    low: bar.low * factor,
    close: bar.close * factor,
    volume: bar.volume / factor,
  }));
}
