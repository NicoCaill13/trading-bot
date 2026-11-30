import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBollingerBands,
  detectElasticBounce,
  type ElasticBounceOpts,
} from '../../src/patterns/elasticBounce';
import { aggregateWeeklyBars, assessWeeklyStructure, DEFAULT_WEEKLY_OPTS } from '../../src/weeklyStructure';
import type { DatedDailyBar } from '../../src/types';

const opts: ElasticBounceOpts = {
  minPrice: 15,
  minDollarVolume: 100_000_000,
  minAdrPct: 6.0,
  weeklyBbPeriod: 20,
  weeklyBbStdDev: 2,
  weeklyMmPeriod: 7,
  weeklyLowerTouchTolerancePct: 0.015,
  dailyMmFastPeriod: 7,
  dailyMmTargetPeriod: 20,
  maxDistanceBelowMm7Pct: 0.06,
  maxExtensionAboveMm7Pct: 0.035,
  mm7DecelerationRatio: 0.85,
  mm7FlatSlopeMaxPct: 0.012,
  minUpsideToMm20Pct: 0.09,
  minCloseLocation: 0.65,
  minRecentRvol: 0.90,
  rvolAvgDays: 14,
  baseMaxRiskPct: 0.10,
  adrRiskMultiple: 1.5,
  minRewardToRisk: 1.5,
};

function addBusinessDays(startIso: string, count: number): string[] {
  const days: string[] = [];
  const d = new Date(`${startIso}T00:00:00Z`);
  while (days.length < count) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) {
      days.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}

function buildElasticSeries(): DatedDailyBar[] {
  // 32 weeks (160 sessions): steady around 220, then sharp 3-week flush to 137, then reversal bar to 161
  const dates = addBusinessDays('2026-03-02', 160);
  const bars: DatedDailyBar[] = [];
  for (let i = 0; i < dates.length; i++) {
    let close = 220 + Math.sin(i / 5) * 4;
    let open = close - 1;
    let high = close + 5;
    let low = close - 5;
    let volume = 2_000_000;

    if (i >= 140 && i < 157) {
      // Sharp selloff from 220 down to 156
      const step = i - 140;
      close = 220 - step * 3.8;
      open = close + 2;
      high = open + 3;
      low = close - 4;
    } else if (i === 157) {
      // Capitulation pierce of Weekly lower Bollinger down to 136.9, hammer close 153
      open = 145;
      low = 136.9;
      high = 155.5;
      close = 153;
      volume = 3_500_000;
    } else if (i === 158) {
      // Stabilization day
      open = 152;
      low = 150;
      high = 156;
      close = 155;
      volume = 2_400_000;
    } else if (i === 159) {
      // Reclaim of flattening Daily MM7 on strong close location
      open = 154.5;
      low = 153;
      high = 159.2;
      close = 159;
      volume = 2_600_000;
    }

    bars.push({ day: dates[i], open, high, low, close, volume });
  }
  return bars;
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

describe('detectElasticBounce', () => {
  it('flags an institutional Weekly Bollinger + flattening Daily MM7 reversal', () => {
    const dated = buildElasticSeries();
    const weeks = aggregateWeeklyBars(dated);
    const weekly = assessWeeklyStructure(weeks, DEFAULT_WEEKLY_OPTS);
    const setup = detectElasticBounce(dated, weeks, weekly, 350_000_000, 9.2, opts);
    assert.ok(setup);
    assert.equal(setup.pattern, 'ELASTIC_BOUNCE');
    assert.equal(setup.track, 'ELASTIC_BOUNCE');
    assert.ok(setup.target1Override !== undefined && setup.target1Override > setup.pivot);
    assert.ok(setup.weeklyBollingerLower !== null && setup.weeklyBollingerLower !== undefined);
  });

  it('rejects illiquid names even when the chart geometry matches', () => {
    const dated = buildElasticSeries();
    const weeks = aggregateWeeklyBars(dated);
    const weekly = assessWeeklyStructure(weeks, DEFAULT_WEEKLY_OPTS);
    assert.equal(detectElasticBounce(dated, weeks, weekly, 20_000_000, 9.2, opts), null);
  });
});
