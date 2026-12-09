import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBollingerBands,
  computeRsi,
  detectElasticBounce,
  isDownwardBandWalk,
  type ElasticBounceOpts,
} from '../../src/patterns/elasticBounce';
import type { PriceBar, WeeklyBar } from '../../src/types';

const opts: ElasticBounceOpts = {
  minPrice: 12,
  minDollarVolume: 40_000_000,
  minAdrPct: 4.5,
  sma200Period: 200,
  rsiPeriod: 2,
  maxRsi2: 10,
  swingLowLookback: 20,
  weeklyBbPeriod: 20,
  weeklyBbStdDev: 2,
  exitSmaPeriod: 5,
  contextSmaPeriod: 20,
  maxHoldSessions: 5,
  minCloseLocation: 0.5,
  rvolAvgDays: 14,
  baseMaxRiskPct: 0.11,
  adrRiskMultiple: 1.6,
  minRiskPct: 0.015,
  minUpsidePct: 0.025,
  minRewardRisk: 0.5,
};

function bar(close: number, patch: Partial<PriceBar> = {}): PriceBar {
  return {
    open: patch.open ?? close - 0.3,
    high: patch.high ?? close + 0.5,
    low: patch.low ?? close - 0.5,
    close: patch.close ?? close,
    volume: patch.volume ?? 2_000_000,
  };
}

function week(close: number, index: number): WeeklyBar {
  const start = new Date(Date.UTC(2024, 0, 1 + index * 7));
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 4);
  return {
    weekStart: start.toISOString().slice(0, 10),
    weekEnd: end.toISOString().slice(0, 10),
    sessions: 5,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 5_000_000,
  };
}

/** Rising daily series whose last bar is a small reclaim still under the 5-day average. */
function buildRsiSeries(): PriceBar[] {
  const bars: PriceBar[] = [];
  for (let i = 0; i < 205; i++) bars.push(bar(80 + i * 0.45));
  bars.push(bar(164));
  bars.push(bar(155));
  bars.push(bar(146));
  bars.push({
    open: 140.2,
    high: 145.4,
    low: 138.4,
    close: 144.6,
    volume: 2_000_000,
  });
  return bars;
}

/**
 * Recent 20-day lows sit just above today's low. Today closes up, so RSI(2)
 * is not in the extreme zone, but the failed low is a Turtle Soup.
 */
function buildTurtleSeries(): PriceBar[] {
  const bars: PriceBar[] = [];
  for (let i = 0; i < 190; i++) bars.push(bar(110));
  const tail = [
    154, 154, 154, 154, 154, 154, 154, 154, 154, 154, 154, 154, 154, 154, 154, 154,
    152, 150, 139, 139.5,
  ];
  for (const close of tail) {
    bars.push(bar(close, { open: close + 0.4, high: close + 0.6, low: close - 1 }));
  }
  bars.push({
    open: 137.4,
    high: 141.0,
    low: 136.5,
    close: 140.0,
    volume: 2_000_000,
  });
  return bars;
}

function calmWeeks(): WeeklyBar[] {
  return Array.from({ length: 30 }, (_, index) => week(100 + index, index));
}

function walkingDownWeeks(): WeeklyBar[] {
  const weeks = Array.from({ length: 24 }, (_, index) => week(100, index));
  weeks.push(week(70, 24));
  weeks.push(week(45, 25));
  return weeks;
}

describe('computeBollingerBands', () => {
  it('computes symmetric 2-sigma bands around the SMA', () => {
    const bb = computeBollingerBands(Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 90 : 110)), 20, 2);
    assert.ok(bb);
    assert.equal(bb.middle, 100);
    assert.equal(bb.lower, 80);
    assert.equal(bb.upper, 120);
  });
});

describe('computeRsi', () => {
  it('returns 100 when every change is a gain and 0 when the last changes are losses', () => {
    assert.equal(computeRsi([10, 11, 12, 13], 2), 100);
    assert.equal(computeRsi([100, 100, 90, 80], 2), 0);
  });
});

describe('isDownwardBandWalk', () => {
  it('rejects a close still outside a lower band that is opening downward', () => {
    const previous = { middle: 100, lower: 90, upper: 110 };
    const current = { middle: 90, lower: 70, upper: 110 };
    assert.equal(isDownwardBandWalk(current, previous, 68), true);
    assert.equal(isDownwardBandWalk(current, previous, 75), false);
  });
});

describe('detectElasticBounce', () => {
  it('publishes an RSI(2) reclaim above the 200-day average with the exit at the 5-day average', () => {
    const bars = buildRsiSeries();
    const setup = detectElasticBounce(bars, calmWeeks(), null, 80_000_000, 6, opts);
    assert.ok(setup);
    const last = bars[bars.length - 1];
    assert.equal(setup.pattern, 'ELASTIC_BOUNCE');
    assert.equal(setup.track, 'ELASTIC_BOUNCE');
    assert.equal(setup.state, 'FRESH_BREAKOUT');
    assert.equal(setup.pivot, last.close);
    assert.equal(setup.stop, last.low);
    assert.equal(setup.target1Override, setup.sma5Daily);
    assert.equal(setup.target2Override, setup.sma5Daily);
    assert.ok((setup.sma5Daily ?? 0) > last.close);
    assert.ok(last.close > (setup.sma200Daily ?? Infinity));
    assert.ok((setup.rsi2 ?? 100) <= opts.maxRsi2);
    assert.match(setup.thesis, /MM5/);
    assert.match(setup.thesis, /5 séances/);
    assert.doesNotMatch(setup.thesis, /3R/);
  });

  it('publishes a failed 20-day low even when RSI(2) is not extreme', () => {
    const bars = buildTurtleSeries();
    const setup = detectElasticBounce(bars, calmWeeks(), null, 80_000_000, 6, opts);
    assert.ok(setup);
    assert.ok((setup.rsi2 ?? 0) > opts.maxRsi2);
    assert.match(setup.thesis, /plus bas 20 séances/);
    assert.equal(setup.stop, bars[bars.length - 1].low);
    assert.equal(setup.target1Override, setup.sma5Daily);
  });

  it('rejects a close that is not above the 200-day average', () => {
    const bars = buildRsiSeries();
    const last = bars[bars.length - 1];
    bars[bars.length - 1] = { ...last, open: 88, high: 96, low: 86, close: 94 };
    assert.equal(detectElasticBounce(bars, calmWeeks(), null, 80_000_000, 6, opts), null);
  });

  it('rejects a weekly band that is opening downward with the close still outside it', () => {
    const bars = buildRsiSeries();
    assert.equal(detectElasticBounce(bars, walkingDownWeeks(), null, 80_000_000, 6, opts), null);
  });

  it('rejects a bar that does not close above its open', () => {
    const bars = buildRsiSeries();
    const last = bars[bars.length - 1];
    bars[bars.length - 1] = { ...last, open: last.close + 1 };
    assert.equal(detectElasticBounce(bars, calmWeeks(), null, 80_000_000, 6, opts), null);
  });

  it('rejects illiquid names even when the signal matches', () => {
    const bars = buildRsiSeries();
    assert.equal(detectElasticBounce(bars, calmWeeks(), null, 20_000_000, 6, opts), null);
  });

  it('rejects a bounce whose SMA5 upside is trivial vs risk (OLLI case)', () => {
    const bars: PriceBar[] = [];
    for (let i = 0; i < 200; i++) bars.push(bar(80));
    for (const close of [94.5, 94.0, 93.2, 92.9]) {
      bars.push(bar(close, { low: close - 1 }));
    }
    bars.push({
      open: 87.6,
      high: 94.7,
      low: 86.0,
      close: 92.87,
      volume: 2_000_000,
    });
    assert.equal(detectElasticBounce(bars, calmWeeks(), null, 80_000_000, 5, opts), null);
  });
});
