import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectSameDayBand, type SameDayBandOpts } from '../../src/patterns/sameDayBand';
import type { PriceBar } from '../../src/types';

const opts: SameDayBandOpts = {
  smaPeriod: 20,
  sma50Period: 50,
  sma200Period: 200,
  bbStdDev: 2,
  risingLookback: 5,
  maxCloseAboveSma: 0.025,
  tagTolerance: 0.01,
  maxPiercePct: 0.02,
  minGainPct: 0.04,
  maxGainAdrMultiple: 1.5,
  minStopPct: 0.004,
  rvolAvgDays: 14,
};

function bar(close: number, high = close + 0.2, low = close - 0.2, volume = 100): PriceBar {
  return { open: close, high, low, close, volume };
}

/** Rise into a pause whose band sits about 5% above the 20-day average. */
function bandSeries(last: PriceBar): PriceBar[] {
  const bars: PriceBar[] = [];
  for (let i = 0; i < 155; i++) bars.push(bar(12));
  for (let i = 0; i < 25; i++) bars.push(bar(16 + i * 0.16));
  for (let i = 0; i < 19; i++) {
    const close = i % 2 === 0 ? 20.5 : 21.5;
    bars.push(bar(close, close + 0.3, close - 0.3, 80));
  }
  bars.push(last);
  return bars;
}

describe('detectSameDayBand', () => {
  it('buys the 20-day average and targets the upper band', () => {
    const setup = detectSameDayBand(
      bandSeries({ open: 20.9, high: 21.6, low: 20.85, close: 21.2, volume: 90 }),
      5,
      opts,
    );
    assert.ok(setup);
    assert.equal(setup.pattern, 'SAME_DAY_BAND');
    assert.equal(setup.state, 'FORMING_AT_PIVOT');
    assert.ok(Math.abs(setup.pivot - 21) < 0.35);
    assert.equal(setup.stop, 20.85);
    assert.equal(setup.target1Override, setup.target2Override);
    assert.ok((setup.target1Override ?? 0) > setup.pivot);
    const gain = ((setup.target1Override ?? 0) - setup.pivot) / setup.pivot;
    assert.ok(gain >= 0.04 && gain <= 0.075);
    assert.match(setup.thesis, /dans la séance/);
  });

  it('rejects a band the last bar has already tagged', () => {
    const setup = detectSameDayBand(
      bandSeries({ open: 20.9, high: 23.5, low: 20.85, close: 21.2, volume: 90 }),
      5,
      opts,
    );
    assert.equal(setup, null);
  });

  it('rejects a band that is more than one session away', () => {
    const setup = detectSameDayBand(
      bandSeries({ open: 20.9, high: 21.6, low: 20.85, close: 21.2, volume: 90 }),
      2,
      opts,
    );
    assert.equal(setup, null);
  });
});
