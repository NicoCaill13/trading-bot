/** Pure trade simulation and statistics for the signal backtest. */

import type { DatedDailyBar, StudyCard } from '../../src/types';

/** Sessions a buy stop at the pivot stays live before the setup is dropped. */
export const ENTRY_WINDOW = 5;
export const TREND_HOLD = 20;
/** The elastic track exits on its 5-day average, or after five sessions. */
export const ELASTIC_HOLD = 5;
/** Longest path a trade can need after its signal. */
export const FORWARD_SESSIONS = ENTRY_WINDOW + TREND_HOLD;

export type SignalCard = Pick<
  StudyCard,
  'symbol' | 'track' | 'pattern' | 'state' | 'masterScore' | 'pivot' | 'stop' | 'target2r'
>;

export interface Signal {
  day: string;
  card: SignalCard;
  regime: string;
  /** Sessions after the signal, on the signal day's price scale. */
  forward: readonly DatedDailyBar[];
  /** The series ends before the data set does: the name was delisted or acquired. */
  delisted: boolean;
}

export interface Trade {
  signal: Signal;
  entryDay: string;
  exitDay: string;
  entry: number;
  returnPct: number;
  /** Return in units of initial risk, before costs. */
  r: number;
}

export type SimResult =
  | { kind: 'trade'; trade: Trade }
  | { kind: 'unfilled'; until: string }
  | { kind: 'incomplete' };

function findEntry(
  { card, forward }: Signal,
  maxExtensionPct: number,
): { index: number; price: number } | null {
  const first = forward[0];
  if (card.track === 'ELASTIC_BOUNCE' || card.state === 'FRESH_BREAKOUT') {
    const tradable = first.open > card.stop && first.open < card.target2r;
    return tradable ? { index: 0, price: first.open } : null;
  }
  for (let i = 0; i < Math.min(ENTRY_WINDOW, forward.length); i++) {
    if (forward[i].high <= card.pivot) {
      if (forward[i].close <= card.stop) return null;
      continue;
    }
    if (forward[i].open > card.pivot * (1 + maxExtensionPct)) return null;
    return { index: i, price: Math.max(forward[i].open, card.pivot) };
  }
  return null;
}

/**
 * Daily bars hide the intraday order, so every tie goes against the trade: the
 * stop is hit before the target, and an intraday entry cannot reach its target
 * on the entry session.
 */
export function simulateTrade(signal: Signal, maxExtensionPct: number): SimResult {
  const { card, forward, delisted } = signal;
  const elastic = card.track === 'ELASTIC_BOUNCE';
  const atOpen = elastic || card.state === 'FRESH_BREAKOUT';
  if (forward.length === 0) return { kind: 'incomplete' };

  const fill = findEntry(signal, maxExtensionPct);
  if (fill === null) {
    const waited = atOpen ? 1 : ENTRY_WINDOW;
    if (forward.length < waited && !delisted) return { kind: 'incomplete' };
    return { kind: 'unfilled', until: forward[Math.min(waited, forward.length) - 1].day };
  }

  const entry = fill.price;
  const risk = entry - card.stop;
  const target = elastic ? card.target2r : entry + 2 * risk;
  const close = (index: number, price: number): SimResult => ({
    kind: 'trade',
    trade: {
      signal,
      entryDay: forward[fill.index].day,
      exitDay: forward[index].day,
      entry,
      returnPct: price / entry - 1,
      r: (price - entry) / risk,
    },
  });

  const lastHeld = fill.index + (elastic ? ELASTIC_HOLD : TREND_HOLD) - 1;
  for (let i = fill.index; i <= Math.min(lastHeld, forward.length - 1); i++) {
    const bar = forward[i];
    const overnight = i > fill.index;
    if (bar.low <= card.stop) return close(i, overnight ? Math.min(bar.open, card.stop) : card.stop);
    if (bar.high >= target && (atOpen || overnight)) {
      return close(i, overnight ? Math.max(bar.open, target) : target);
    }
  }
  if (forward.length > lastHeld) return close(lastHeld, forward[lastHeld].close);
  if (delisted) return close(forward.length - 1, forward[forward.length - 1].close);
  return { kind: 'incomplete' };
}

export interface SimulatedBook {
  trades: Trade[];
  unfilled: number;
  incomplete: number;
}

/** One position per symbol: a signal is ignored while an earlier one is live. */
export function simulateBook(signals: readonly Signal[], maxExtensionPct: number): SimulatedBook {
  const busyUntil = new Map<string, string>();
  const book: SimulatedBook = { trades: [], unfilled: 0, incomplete: 0 };
  const ordered = [...signals].sort((a, b) => a.day.localeCompare(b.day));
  for (const signal of ordered) {
    const { symbol } = signal.card;
    if (signal.day <= (busyUntil.get(symbol) ?? '')) continue;
    const result = simulateTrade(signal, maxExtensionPct);
    if (result.kind === 'trade') {
      book.trades.push(result.trade);
      busyUntil.set(symbol, result.trade.exitDay);
    } else if (result.kind === 'unfilled') {
      book.unfilled++;
      busyUntil.set(symbol, result.until);
    } else book.incomplete++;
  }
  return book;
}

export interface ClusteredMean {
  mean: number;
  /** Half-width of the 95 % interval. */
  margin: number;
}

/**
 * Trades opened the same week share the same market, so they are not
 * independent. Clustering keeps the interval honest.
 */
export function clusteredMean(
  rows: readonly { value: number; cluster: string }[],
): ClusteredMean | null {
  if (rows.length === 0) return null;
  const mean = rows.reduce((sum, row) => sum + row.value, 0) / rows.length;
  const residuals = new Map<string, number>();
  for (const { value, cluster } of rows) {
    residuals.set(cluster, (residuals.get(cluster) ?? 0) + value - mean);
  }
  const groups = residuals.size;
  if (groups < 2) return { mean, margin: Infinity };
  let squares = 0;
  for (const total of residuals.values()) squares += total * total;
  const variance = (squares * groups) / (groups - 1) / (rows.length * rows.length);
  return { mean, margin: 1.96 * Math.sqrt(variance) };
}
