/** Pure rules of the study frozen in prereg-ep-spring.md. */

import type { DatedDailyBar } from '../../src/types';
import type { Signal, Trade } from './backtestSim';

export const TRAIL_SMA = 20;
export const TRAIL_HOLD = 60;
export const CAPITAL = 10_000;
export const TICKET = 1_000;
export const MAX_POSITIONS = 10;
/** 2 EUR of fees on the ticket, plus 0.5% of slippage, per round trip. */
export const ROUND_TRIP_COST = 2 / TICKET + 0.005;

export interface StudyTrade extends Trade {
  /** A moving-average exit sells at the open; every other exit is dated at the close. */
  exitAtOpen: boolean;
}

/** `history` ends on the signal session, on the same price scale as the forward path. */
export function simulateTrailingExit(
  signal: Signal,
  history: readonly DatedDailyBar[],
): StudyTrade | null {
  const { card, forward } = signal;
  const entry = forward[0]?.open;
  if (entry === undefined || entry <= card.stop || entry >= card.target2r) return null;

  const closes = history.slice(-(TRAIL_SMA - 1)).map(bar => bar.close);
  if (closes.length < TRAIL_SMA - 1) throw new Error(`${card.symbol}: no SMA${TRAIL_SMA} history`);
  const close = (index: number, price: number, exitAtOpen = false): StudyTrade => ({
    signal,
    entryDay: forward[0].day,
    exitDay: forward[index].day,
    entry,
    returnPct: price / entry - 1,
    r: (price - entry) / (entry - card.stop),
    exitAtOpen,
  });

  const last = Math.min(TRAIL_HOLD, forward.length) - 1;
  let sellAtOpen = false;
  for (let i = 0; i <= last; i++) {
    const bar = forward[i];
    if (sellAtOpen) return close(i, bar.open, true);
    if (bar.low <= card.stop) return close(i, i > 0 ? Math.min(bar.open, card.stop) : card.stop);
    closes.push(bar.close);
    const average = closes.slice(-TRAIL_SMA).reduce((sum, value) => sum + value, 0) / TRAIL_SMA;
    sellAtOpen = bar.close < average;
  }
  return close(last, forward[last].close);
}

/** One position per symbol, in signal order. */
export function buildBook<T extends Trade>(
  signals: readonly Signal[],
  simulate: (signal: Signal) => T | null,
): T[] {
  const busyUntil = new Map<string, string>();
  const trades: T[] = [];
  for (const signal of [...signals].sort((a, b) => a.day.localeCompare(b.day))) {
    const { symbol } = signal.card;
    if (signal.day <= (busyUntil.get(symbol) ?? '')) continue;
    const trade = simulate(signal);
    if (trade === null) continue;
    trades.push(trade);
    busyUntil.set(symbol, trade.exitDay);
  }
  return trades;
}

export interface CurveStats {
  annualReturn: number;
  maxDrawdown: number;
}

export function curveStats(days: readonly string[], equity: readonly number[]): CurveStats {
  let peak = equity[0];
  let maxDrawdown = 0;
  for (const value of equity) {
    peak = Math.max(peak, value);
    maxDrawdown = Math.max(maxDrawdown, 1 - value / peak);
  }
  const years = (Date.parse(days[days.length - 1]) - Date.parse(days[0])) / (365.25 * 86_400_000);
  return { annualReturn: (equity[equity.length - 1] / equity[0]) ** (1 / years) - 1, maxDrawdown };
}

/** Fixed tickets, no leverage. Surplus signals of one session are drawn at random. */
export function simulatePortfolio(
  trades: readonly StudyTrade[],
  calendar: readonly string[],
  random: () => number,
): { equity: number[]; taken: number } {
  const entries = new Map<string, StudyTrade[]>();
  for (const trade of trades) {
    entries.set(trade.entryDay, [...entries.get(trade.entryDay) ?? [], trade]);
  }
  const sideCost = (TICKET * ROUND_TRIP_COST) / 2;
  let cash = CAPITAL;
  let open: { trade: StudyTrade; value: number }[] = [];
  let taken = 0;
  const equity = [CAPITAL];
  const settle = (due: (trade: StudyTrade) => boolean): void => {
    open = open.filter(({ trade }) => {
      if (!due(trade)) return true;
      cash += TICKET * (1 + trade.returnPct) - sideCost;
      return false;
    });
  };

  for (const day of calendar) {
    settle(trade => trade.exitDay === day && trade.exitAtOpen);
    const queue = (entries.get(day) ?? []).map(trade => ({ trade, rank: random() }));
    for (const { trade } of queue.sort((a, b) => a.rank - b.rank)) {
      if (open.length >= MAX_POSITIONS || cash < TICKET + sideCost) break;
      cash -= TICKET + sideCost;
      open.push({ trade, value: TICKET });
      taken++;
    }
    settle(trade => trade.exitDay === day);
    for (const position of open) {
      const bar = position.trade.signal.forward.find(candidate => candidate.day === day);
      if (bar) position.value = (TICKET * bar.close) / position.trade.entry;
    }
    equity.push(cash + open.reduce((sum, { value }) => sum + value, 0));
  }
  return { equity, taken };
}

/** Constant SPY weight, rebalanced daily, with the requested maximum drawdown. */
export function matchDrawdown(
  days: readonly string[],
  closes: readonly number[],
  maxDrawdown: number,
): CurveStats & { weight: number } {
  const at = (weight: number): CurveStats => {
    const equity = [1];
    for (let i = 1; i < closes.length; i++) {
      equity.push(equity[i - 1] * (1 + weight * (closes[i] / closes[i - 1] - 1)));
    }
    return curveStats(days, equity);
  };
  let low = 0;
  let high = 1;
  if (at(1).maxDrawdown <= maxDrawdown) low = 1;
  else {
    for (let i = 0; i < 40; i++) {
      const middle = (low + high) / 2;
      if (at(middle).maxDrawdown < maxDrawdown) low = middle;
      else high = middle;
    }
  }
  return { ...at(low), weight: low };
}
