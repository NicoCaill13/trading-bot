import type { StudyCard } from '../types';
import { isRecord } from '../utils';

export interface WatchlistDiffPlan {
  toRemove: string[];
  toAdd: string[];
  nextSymbols: string[];
}

export function toTradingViewSymbol(exchange: string, symbol: string): string {
  const venue = exchange.trim().toUpperCase() === 'NYSE' ? 'NYSE' : 'NASDAQ';
  return `${venue}:${symbol.trim().toUpperCase()}`;
}

export function isTradingBucketCard(card: StudyCard): boolean {
  return (
    card.track === 'ELASTIC_BOUNCE' ||
    card.pattern === 'ELASTIC_BOUNCE' ||
    card.pattern === 'EPISODIC_PIVOT' ||
    card.pattern === 'SAME_DAY_BAND'
  );
}

export function planWatchlistDiff(
  previousSymbols: readonly string[],
  desiredSymbols: readonly string[],
  clearWhenEmpty: boolean,
): WatchlistDiffPlan {
  const dedupDesired: string[] = [];
  const desiredSet = new Set<string>();
  for (const sym of desiredSymbols) {
    if (desiredSet.has(sym)) continue;
    desiredSet.add(sym);
    dedupDesired.push(sym);
  }

  if (dedupDesired.length === 0 && !clearWhenEmpty) {
    return {
      toRemove: [],
      toAdd: [],
      nextSymbols: [...previousSymbols],
    };
  }

  const prevSet = new Set<string>(previousSymbols);
  const toRemove = previousSymbols.filter(sym => !desiredSet.has(sym));
  const toAdd = dedupDesired.filter(sym => !prevSet.has(sym));

  return {
    toRemove,
    toAdd,
    nextSymbols: dedupDesired,
  };
}

const TRADINGVIEW_SYMBOL = /^[A-Z][A-Z0-9]*:[A-Z0-9][A-Z0-9./-]*$/;

function readSymbol(value: unknown): string | null {
  if (typeof value === 'string') {
    const symbol = value.trim().toUpperCase();
    return TRADINGVIEW_SYMBOL.test(symbol) ? symbol : null;
  }
  if (!isRecord(value)) return null;
  for (const key of ['symbol', 'pro_symbol', 'name', 'ticker']) {
    const symbol = readSymbol(value[key]);
    if (symbol !== null) return symbol;
  }
  return null;
}

/**
 * Symbols currently stored on a custom watchlist.
 * A missing or unreadable list throws: an empty parse must never be treated as
 * "the list is empty", or the next diff would delete every ticker.
 */
export function parseWatchlistSymbols(toolText: string): string[] {
  const withoutNote = toolText.split(/\r?\nNote:/)[0].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutNote) as unknown;
  } catch {
    throw new Error('Watchlist response is not JSON — refusing to treat the list as empty');
  }
  if (!isRecord(parsed)) {
    throw new Error('Watchlist response is not an object — refusing to treat the list as empty');
  }
  const nested = isRecord(parsed.watchlist)
    ? parsed.watchlist
    : isRecord(parsed.data)
      ? isRecord(parsed.data.watchlist) ? parsed.data.watchlist : parsed.data
      : null;
  const rawList =
    (Array.isArray(parsed.symbols) ? parsed.symbols : null) ??
    (Array.isArray(parsed.companies) ? parsed.companies : null) ??
    (Array.isArray(parsed.items) ? parsed.items : null) ??
    (nested !== null && Array.isArray(nested.symbols) ? nested.symbols : null) ??
    (nested !== null && Array.isArray(nested.companies) ? nested.companies : null) ??
    (nested !== null && Array.isArray(nested.items) ? nested.items : null);
  if (rawList === null) {
    throw new Error('Watchlist response has no symbols array — refusing to clear the list');
  }

  const symbols: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const symbol = readSymbol(item);
    if (symbol === null || seen.has(symbol)) continue;
    seen.add(symbol);
    symbols.push(symbol);
  }
  if (symbols.length === 0 && rawList.length > 0) {
    throw new Error(
      'Watchlist symbols were not EXCHANGE:TICKER — refusing to clear the list',
    );
  }
  return symbols;
}
