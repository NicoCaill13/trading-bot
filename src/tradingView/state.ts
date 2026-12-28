import { isRecord } from '../utils';

export interface TradingViewWatchlistBucketState {
  watchlistId: string;
  symbols: string[];
}

export interface PublishedStop {
  symbol: string;
  stop: number;
}

export interface TradingViewSyncState {
  trend: TradingViewWatchlistBucketState | null;
  trading: TradingViewWatchlistBucketState | null;
  pineScriptId: string;
  pineHash: string;
  lastSyncedTradingDay: string;
  updatedAt: string;
  publishedStops: PublishedStop[];
}

function parseBucketState(raw: unknown): TradingViewWatchlistBucketState | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.watchlistId !== 'string' ||
    !Array.isArray(raw.symbols) ||
    !raw.symbols.every((item): item is string => typeof item === 'string')
  ) {
    return null;
  }
  return {
    watchlistId: raw.watchlistId,
    symbols: raw.symbols,
  };
}

export function parseSyncState(raw: unknown): TradingViewSyncState | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.pineScriptId !== 'string' || typeof raw.pineHash !== 'string') {
    return null;
  }

  let trend = parseBucketState(raw.trend);
  const trading = parseBucketState(raw.trading);

  // Backwards-compatibility with single-watchlist state schema.
  if (trend === null && typeof raw.watchlistId === 'string' && Array.isArray(raw.symbols)) {
    trend = parseBucketState({ watchlistId: raw.watchlistId, symbols: raw.symbols });
  }

  return {
    trend,
    trading,
    pineScriptId: raw.pineScriptId,
    pineHash: raw.pineHash,
    lastSyncedTradingDay:
      typeof raw.lastSyncedTradingDay === 'string' ? raw.lastSyncedTradingDay : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    publishedStops: parsePublishedStops(raw.publishedStops),
  };
}

function parsePublishedStops(raw: unknown): PublishedStop[] {
  if (!Array.isArray(raw)) return [];
  const stops: PublishedStop[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.symbol !== 'string' || typeof item.stop !== 'number') {
      continue;
    }
    if (!Number.isFinite(item.stop)) continue;
    stops.push({ symbol: item.symbol, stop: item.stop });
  }
  return stops;
}
