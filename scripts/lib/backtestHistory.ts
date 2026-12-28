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
  /** Last session on record, before any trimming to a window. */
  lastDay: string;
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

/** Loads bars inside [from, to] only: a worker holds its own period, not a decade. */
export async function loadHistory(from: string, to: string): Promise<HistorySeries[]> {
  const files = (await fs.readdir(HISTORY_DIR)).filter(name => name.startsWith('shard-')).sort();
  const out: HistorySeries[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const shard = JSON.parse(await fs.readFile(path.join(HISTORY_DIR, file), 'utf8')) as PackedSeries[];
    for (const { symbol, splits, bars } of shard) {
      const last = bars[bars.length - 1];
      // A renamed company can be served under both tickers: keep one copy.
      const signature = `${last.join()}|${bars[bars.length >> 1].join()}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      const kept = bars.filter(([day]) => day >= from && day <= to);
      if (kept.length === 0) continue;
      out.push({
        symbol,
        splits,
        lastDay: last[0],
        bars: kept.map(([day, open, high, low, close, volume]) =>
          ({ day, open, high, low, close, volume })),
      });
    }
  }
  return out;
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
