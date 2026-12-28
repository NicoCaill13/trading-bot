import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusteredMean, simulateBook, simulateTrade, type Signal } from '../scripts/lib/backtestSim';
import { futureSplitFactor, rescaleBars } from '../scripts/lib/backtestHistory';
import type { DatedDailyBar } from '../src/types';

type Ohlc = [open: number, high: number, low: number, close: number];

function signal(path: Ohlc[], card: Partial<Signal['card']> = {}, delisted = false): Signal {
  const forward: DatedDailyBar[] = path.map(([open, high, low, close], i) => ({
    day: `2024-01-${String(i + 2).padStart(2, '0')}`, open, high, low, close, volume: 1,
  }));
  return {
    day: '2024-01-01',
    regime: 'CONFIRMED_UPTREND',
    forward,
    delisted,
    card: {
      symbol: 'ACME', track: 'TREND', pattern: 'VCP', state: 'FORMING_AT_PIVOT',
      masterScore: 70, pivot: 100, stop: 95, target2r: 110, ...card,
    },
  };
}

const flat = (count: number, price = 101): Ohlc[] =>
  Array.from({ length: count }, () => [price, price + 1, price - 1, price]);

function tradeOf(input: Signal) {
  const result = simulateTrade(input, 0.03);
  assert.equal(result.kind, 'trade');
  return result.kind === 'trade' ? result.trade : assert.fail();
}

describe('simulateTrade', () => {
  it('waits for the pivot, then takes the 2R target', () => {
    const trade = tradeOf(signal([[98, 99, 97, 98], [99, 101, 98, 101], [102, 111, 101, 110]]));
    assert.equal(trade.entry, 100);
    assert.equal(trade.r, 2);
    assert.equal(trade.entryDay, '2024-01-03');
  });

  it('assumes the stop came first when one bar holds both levels', () => {
    assert.equal(tradeOf(signal([[99, 101, 98, 101], [101, 112, 94, 105]])).r, -1);
  });

  it('fills at the open when the price gaps through the stop', () => {
    assert.equal(tradeOf(signal([[99, 101, 98, 101], [90, 91, 88, 89]])).r, -2);
  });

  it('drops the setup when the pivot is not reached in five sessions', () => {
    assert.equal(simulateTrade(signal(flat(6, 97)), 0.03).kind, 'unfilled');
  });

  it('does not chase a gap beyond the maximum extension', () => {
    assert.equal(simulateTrade(signal([[108, 112, 107, 111], ...flat(5)]), 0.03).kind, 'unfilled');
  });

  it('exits after twenty sessions, and flags a path cut by the end of the data', () => {
    const path: Ohlc[] = [[99, 101, 98, 101], ...flat(25)];
    assert.equal(tradeOf(signal(path)).exitDay, '2024-01-21');
    assert.equal(simulateTrade(signal(path.slice(0, 10)), 0.03).kind, 'incomplete');
  });

  it('closes a delisted name on its last price', () => {
    assert.equal(tradeOf(signal([[99, 101, 98, 101], ...flat(3, 104)], {}, true)).r, 0.8);
  });

  it('gives an elastic bounce five sessions from the next open', () => {
    const elastic = signal(flat(10), {
      track: 'ELASTIC_BOUNCE', pattern: 'ELASTIC_BOUNCE', state: 'FRESH_BREAKOUT', target2r: 104,
    });
    assert.equal(tradeOf(elastic).exitDay, '2024-01-06');
  });
});

describe('simulateBook', () => {
  it('ignores a repeated signal while the first position is open', () => {
    const first = signal([[99, 101, 98, 101], ...flat(25)]);
    const repeated = { ...first, day: '2024-01-05' };
    assert.equal(simulateBook([first, repeated], 0.03).trades.length, 1);
  });
});

describe('clusteredMean', () => {
  it('does not count copies of the same week as extra evidence', () => {
    const rows = [1, -1, 2, 0].map((value, i) => ({ value, cluster: `w${i}` }));
    const copied = [...rows, ...rows, ...rows];
    assert.equal(clusteredMean(copied)?.margin.toFixed(6), clusteredMean(rows)?.margin.toFixed(6));
  });
});

describe('split scale', () => {
  it('restores the price quoted before a later split', () => {
    const splits = [{ symbol: 'ACME', exDate: '2024-06-10', ratio: 10 }];
    assert.equal(futureSplitFactor(splits, '2024-06-07'), 10);
    assert.equal(futureSplitFactor(splits, '2024-06-10'), 1);
    const bar = { day: '2024-06-07', open: 12, high: 13, low: 11, close: 12, volume: 1000 };
    assert.deepEqual(rescaleBars([bar], 10)[0], {
      day: '2024-06-07', open: 120, high: 130, low: 110, close: 120, volume: 100,
    });
  });
});
