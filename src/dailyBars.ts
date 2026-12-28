/**
 * Multi-symbol daily bars over raw REST. The SDK fetches one ticker at a time,
 * which cannot sweep the tradable universe inside the 09:15 window.
 *
 * Kept in src/ so the live eligible pool can use SIP previous-session volume
 * instead of the IEX-scale PrevDailyBar that getSnapshots returns (no feed
 * query param in SDK 3.1.x).
 */

import { getAlpacaJson } from './alpacaHttp';
import config from './config';

export type DataFeed = 'iex' | 'sip';

export interface DailyBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface DailyLiquidity {
  previousClose: number;
  previousVolume: number;
}

const SYMBOL_BATCH_SIZE = 800;

export async function fetchDailyBars(
  symbols: readonly string[],
  start: Date,
  end: Date,
  feed: DataFeed,
  adjustment: 'raw' | 'split' = 'raw',
  onSymbol: (symbol: string, bars: DailyBar[]) => void | Promise<void>,
): Promise<void> {
  for (let i = 0; i < symbols.length; i += SYMBOL_BATCH_SIZE) {
    const batch = symbols.slice(i, i + SYMBOL_BATCH_SIZE);
    const merged = new Map<string, DailyBar[]>();
    let pageToken: string | null = null;

    do {
      const params = new URLSearchParams({
        symbols: batch.join(','),
        timeframe: '1Day',
        start: start.toISOString(),
        end: end.toISOString(),
        feed,
        limit: '10000',
        adjustment,
      });
      if (pageToken) params.set('page_token', pageToken);

      const body = await getAlpacaJson(
        `${config.alpaca.dataUrl}/v2/stocks/bars?${params.toString()}`,
      ) as Record<string, unknown>;
      const bars = (body['bars'] ?? {}) as Record<string, DailyBar[]>;

      for (const [symbol, list] of Object.entries(bars)) {
        const existing = merged.get(symbol);
        if (existing) existing.push(...list);
        else merged.set(symbol, list);
      }

      pageToken = (body['next_page_token'] as string | null) ?? null;
    } while (pageToken);

    for (const [symbol, list] of merged) {
      await onSymbol(symbol, list);
    }
  }
}

/**
 * Last completed daily bar strictly before `cutoff`. Used as previous-session
 * close and volume for the 09:15 pool.
 */
export function lastDailyBefore(
  bars: readonly DailyBar[],
  cutoffMs: number,
): DailyLiquidity | null {
  let found: DailyBar | null = null;
  for (const bar of [...bars].sort((a, b) => Date.parse(a.t) - Date.parse(b.t))) {
    if (Date.parse(bar.t) >= cutoffMs) break;
    found = bar;
  }
  if (found === null || !(found.c > 0) || !(found.v > 0)) return null;
  return { previousClose: found.c, previousVolume: found.v };
}

export function dailyLiquidityBySymbol(
  barsBySymbol: ReadonlyMap<string, DailyBar[]>,
  cutoffMs: number,
): Map<string, DailyLiquidity> {
  const out = new Map<string, DailyLiquidity>();
  for (const [symbol, bars] of barsBySymbol) {
    const liq = lastDailyBefore(bars, cutoffMs);
    if (liq !== null) out.set(symbol, liq);
  }
  return out;
}
