import type { PriceBar, SwingSetup, WeeklyAssessment, WeeklyBar } from '../types';
import { computeBarRvol } from './bars';

export interface ElasticBounceOpts {
  minPrice: number;
  minDollarVolume: number;
  minAdrPct: number;
  weeklyBbPeriod: number;
  weeklyBbStdDev: number;
  weeklyMmPeriod: number;
  weeklyLowerTouchTolerancePct: number;
  dailyMmFastPeriod: number;
  dailyMmTargetPeriod: number;
  maxDistanceBelowMm7Pct: number;
  maxExtensionAboveMm7Pct: number;
  mm7DecelerationRatio: number;
  mm7FlatSlopeMaxPct: number;
  minUpsideToMm20Pct: number;
  minCloseLocation: number;
  minRecentRvol: number;
  rvolAvgDays: number;
  baseMaxRiskPct: number;
  adrRiskMultiple: number;
  minRewardToRisk: number;
}

export interface BollingerBands {
  middle: number;
  lower: number;
  upper: number;
}

export function computeSmaAt(
  values: readonly number[],
  period: number,
  endExclusive: number = values.length,
): number | null {
  if (period < 1 || endExclusive < period || endExclusive > values.length) return null;
  let sum = 0;
  for (let i = endExclusive - period; i < endExclusive; i++) sum += values[i];
  return sum / period;
}

export function computeBollingerBands(
  values: readonly number[],
  period: number,
  stdDevMultiple: number,
): BollingerBands | null {
  if (period < 2 || values.length < period) return null;
  const middle = computeSmaAt(values, period);
  if (middle === null) return null;
  let variance = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - middle;
    variance += diff * diff;
  }
  const sd = Math.sqrt(variance / period);
  return {
    middle,
    lower: middle - stdDevMultiple * sd,
    upper: middle + stdDevMultiple * sd,
  };
}

/**
 * Institutional elastic bounce ("Oversold Rubber-Band"):
 * 1. Weekly low touches or pierces the 20-week lower Bollinger Band (2 sigma)
 *    while weekly close remains below Weekly SMA7.
 * 2. Daily SMA7 downward slope is decelerating / flattening.
 * 3. Bullish daily reversal bar closing in the upper third of its range, either
 *    coiling just under Daily SMA7 or freshly reclaiming it, with >= 1.5R room
 *    to the Daily SMA20 mean-reversion magnet.
 */
export function detectElasticBounce(
  bars: readonly PriceBar[],
  weeks: readonly WeeklyBar[],
  weekly: WeeklyAssessment | null,
  dollarVolume: number,
  adrPct: number,
  opts: ElasticBounceOpts,
): SwingSetup | null {
  const n = bars.length;
  const minDaily = Math.max(opts.dailyMmTargetPeriod, opts.dailyMmFastPeriod + 3, opts.rvolAvgDays + 2);
  const minWeekly = Math.max(opts.weeklyBbPeriod, opts.weeklyMmPeriod, 2);
  if (n < minDaily || weeks.length < minWeekly) return null;

  const last = bars[n - 1];
  if (last.close < opts.minPrice) return null;
  if (dollarVolume < opts.minDollarVolume) return null;
  if (adrPct < opts.minAdrPct) return null;

  const weeklyCloses = weeks.map(w => w.close);
  const bbWeekly = computeBollingerBands(weeklyCloses, opts.weeklyBbPeriod, opts.weeklyBbStdDev);
  const mm7Weekly = computeSmaAt(weeklyCloses, opts.weeklyMmPeriod);
  if (bbWeekly === null || mm7Weekly === null || !(bbWeekly.lower > 0)) return null;

  const curWeek = weeks[weeks.length - 1];
  const prevWeek = weeks[weeks.length - 2];
  const touchCap = bbWeekly.lower * (1 + opts.weeklyLowerTouchTolerancePct);
  if (curWeek.low > touchCap && prevWeek.low > touchCap) return null;
  if (curWeek.close >= mm7Weekly) return null;

  const dailyCloses = bars.map(b => b.close);
  const mm7Now = computeSmaAt(dailyCloses, opts.dailyMmFastPeriod, n);
  const mm7Prev = computeSmaAt(dailyCloses, opts.dailyMmFastPeriod, n - 1);
  const mm7Prev2 = computeSmaAt(dailyCloses, opts.dailyMmFastPeriod, n - 2);
  const mm20Now = computeSmaAt(dailyCloses, opts.dailyMmTargetPeriod, n);
  if (mm7Now === null || mm7Prev === null || mm7Prev2 === null || mm20Now === null) return null;
  if (!(mm7Now > 0) || !(mm7Prev > 0) || !(mm7Prev2 > 0)) return null;

  const upsideToMm20Pct = (mm20Now - last.close) / last.close;
  if (upsideToMm20Pct < opts.minUpsideToMm20Pct) return null;

  const range = last.high - last.low;
  if (!(range > 0) || !(last.close > last.open)) return null;
  const closeLocation = (last.close - last.low) / range;
  if (closeLocation < opts.minCloseLocation) return null;

  const rvol0 = computeBarRvol(bars, n - 1, opts.rvolAvgDays) ?? 0;
  const rvol1 = computeBarRvol(bars, n - 2, opts.rvolAvgDays) ?? 0;
  if (Math.max(rvol0, rvol1) < opts.minRecentRvol) return null;

  const distanceToMm7Pct = (last.close - mm7Now) / mm7Now;
  if (
    distanceToMm7Pct < -opts.maxDistanceBelowMm7Pct ||
    distanceToMm7Pct > opts.maxExtensionAboveMm7Pct
  ) {
    return null;
  }

  const dropPrev = (mm7Prev2 - mm7Prev) / mm7Prev2;
  const dropNow = (mm7Prev - mm7Now) / mm7Prev;
  const decelerating =
    dropNow <= dropPrev * opts.mm7DecelerationRatio ||
    dropNow <= opts.mm7FlatSlopeMaxPct;
  if (!decelerating) return null;

  const reclaimedMm7 = last.close >= mm7Now;
  const pivot = reclaimedMm7 ? last.close : Math.max(last.high, mm7Now);
  const stop = reclaimedMm7 ? last.low : Math.min(last.low, bars[n - 2].low);
  if (!(pivot > stop)) return null;

  const entry = reclaimedMm7 ? last.close : pivot;
  const riskPerShare = entry - stop;
  const riskPct = riskPerShare / entry;
  const maxAllowedRisk = Math.max(opts.baseMaxRiskPct, opts.adrRiskMultiple * (adrPct / 100));
  if (riskPct <= 0.015 || riskPct > maxAllowedRisk) return null;

  const rewardToMm20 = (mm20Now - entry) / riskPerShare;
  if (rewardToMm20 < opts.minRewardToRisk) return null;

  let target2 = entry + 3 * riskPerShare;
  if (weekly) {
    const aboveMm20 = weekly.resistanceZones.find(z => z.price > mm20Now * 1.03);
    if (aboveMm20) {
      target2 = aboveMm20.price;
    } else if (bbWeekly.middle > mm20Now * 1.03) {
      target2 = bbWeekly.middle;
    }
  }
  if (target2 <= mm20Now) {
    target2 = Math.max(mm20Now * 1.05, entry + 3 * riskPerShare);
  }

  const state = reclaimedMm7 ? 'FRESH_BREAKOUT' : 'FORMING_AT_PIVOT';
  const lowTested = Math.min(curWeek.low, prevWeek.low);
  const thesis =
    `Bollinger W basse testée (${lowTested.toFixed(2)} vs BB ${bbWeekly.lower.toFixed(2)}), ` +
    `MM7 Daily s'aplatit (${mm7Now.toFixed(2)}), potentiel +${(upsideToMm20Pct * 100).toFixed(1)}% vers MM20 (${mm20Now.toFixed(2)}, ${rewardToMm20.toFixed(1)}R)`;

  return {
    pattern: 'ELASTIC_BOUNCE',
    track: 'ELASTIC_BOUNCE',
    state,
    pivot,
    stop,
    rvol: Math.max(rvol0, rvol1),
    thesis,
    volumeDryUpRatio: null,
    contractionDepths: [riskPct],
    target1Override: mm20Now,
    target2Override: target2,
    mm7Daily: mm7Now,
    mm20Daily: mm20Now,
    weeklyBollingerLower: bbWeekly.lower,
  };
}
