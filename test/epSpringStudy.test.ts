import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBook,
  curveStats,
  matchDrawdown,
  simulatePortfolio,
  simulateTrailingExit,
  type StudyTrade,
} from '../scripts/lib/epSpringStudy';
import { shiftDay } from '../scripts/lib/backtestHistory';
import type { Signal } from '../scripts/lib/backtestSim';
import type { DatedDailyBar } from '../src/types';

const bar = (day: string, open: number, high: number, low: number, close: number): DatedDailyBar =>
  ({ day, open, high, low, close, volume: 1 });
const flat = (day: string, price: number) => bar(day, price, price, price, price);
/** Twenty closes at 100, ending on the signal session. */
const history = Array.from({ length: 20 }, (_, i) => flat(shiftDay('2024-01-01', i - 19), 100));

function signal(forward: DatedDailyBar[], symbol = 'ACME', day = '2024-01-01'): Signal {
  return {
    day, forward, regime: '', delisted: false,
    card: {
      symbol, track: 'TREND', pattern: 'EPISODIC_PIVOT', state: 'FRESH_BREAKOUT',
      masterScore: 0, pivot: 105, stop: 95, target2r: 130,
    },
  };
}
const run = (forward: DatedDailyBar[]): StudyTrade => {
  const trade = simulateTrailingExit(signal(forward), history);
  assert.ok(trade);
  return trade;
};

describe('simulateTrailingExit', () => {
  it('sells at the open after the entry session closes below the average', () => {
    const trade = run([bar('2024-01-02', 104, 105, 97, 98), bar('2024-01-03', 99, 99, 90, 91)]);
    assert.equal(trade.exitDay, '2024-01-03');
    assert.equal(trade.exitAtOpen, true);
    assert.equal(trade.returnPct, 99 / 104 - 1);
  });

  it('gives the stop priority, at the open when the price gaps below it', () => {
    const entry = bar('2024-01-02', 104, 106, 103, 105);
    assert.equal(run([entry, bar('2024-01-03', 104, 104, 94, 104)]).returnPct, 95 / 104 - 1);
    assert.equal(run([entry, bar('2024-01-03', 90, 92, 89, 91)]).returnPct, 90 / 104 - 1);
    assert.equal(run([bar('2024-01-02', 104, 106, 94, 105)]).returnPct, 95 / 104 - 1);
  });

  it('ignores the 2R target and stops at the sixtieth close', () => {
    const forward = Array.from({ length: 70 }, (_, i) =>
      flat(shiftDay('2024-01-02', i), 104 + i));
    const trade = run(forward);
    assert.equal(trade.exitDay, forward[59].day);
    assert.equal(trade.returnPct, 163 / 104 - 1);
  });

  it('skips an open at or below the stop, or beyond the displayed target', () => {
    assert.equal(simulateTrailingExit(signal([flat('2024-01-02', 95)]), history), null);
    assert.equal(simulateTrailingExit(signal([flat('2024-01-02', 130)]), history), null);
  });
});

const trade = (symbol: string, days: string[], returnPct: number, exitAtOpen = false): StudyTrade => ({
  signal: signal(days.map(day => flat(day, 100)), symbol),
  entryDay: days[0], exitDay: days[days.length - 1], entry: 100, returnPct, r: 0, exitAtOpen,
});
const days = ['2024-01-02', '2024-01-03', '2024-01-04'];

describe('buildBook', () => {
  it('ignores a signal while the symbol is held', () => {
    const signals = ['2024-01-01', '2024-01-02', '2024-01-05'].map(day => signal([], 'ACME', day));
    const book = buildBook(signals, s => ({ ...trade('ACME', days, 0), signal: s }));
    assert.deepEqual(book.map(({ signal: s }) => s.day), ['2024-01-01', '2024-01-05']);
  });
});

describe('simulatePortfolio', () => {
  it('charges 7 EUR per round trip on a fixed ticket', () => {
    const { equity } = simulatePortfolio([trade('A', days, 0.1)], days, () => 0.5);
    assert.equal(equity[equity.length - 1].toFixed(2), '10093.00');
  });

  it('never exceeds the cash available', () => {
    const crowd = Array.from({ length: 15 }, (_, i) => trade(`S${i}`, days, 0));
    // Entry costs leave 9 full tickets out of 10 000 EUR.
    assert.equal(simulatePortfolio(crowd, days, () => 0.5).taken, 9);
  });
});

describe('matchDrawdown', () => {
  it('finds the SPY weight that gives the requested drawdown', () => {
    const calendar = ['2024-01-02', '2024-06-03', '2025-01-02'];
    const mix = matchDrawdown(calendar, [100, 80, 120], 0.1);
    assert.equal(mix.weight.toFixed(4), '0.5000');
    assert.equal(mix.maxDrawdown.toFixed(4), '0.1000');
    assert.equal(matchDrawdown(calendar, [100, 80, 120], 0.5).weight, 1);
    assert.equal(curveStats(calendar, [100, 80, 120]).maxDrawdown.toFixed(2), '0.20');
  });
});
