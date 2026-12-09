import type { PriceBar, SwingSetup, WeeklyAssessment, WeeklyBar } from '../types';
import { computeBarRvol } from './bars';

/**
 * Short-term elastic long, from the published rules rather than a band tag:
 * Connors (only above the 200-day average, RSI(2) extreme, exit at the 5-day
 * average), Raschke Turtle Soup (a 20-day low that fails the same session),
 * Bollinger (a lower band that is opening while price closes outside it is a
 * trend, not a bounce). The hold is a few sessions. There is no 3R target.
 */
export interface ElasticBounceOpts {
  minPrice: number;
  minDollarVolume: number;
  minAdrPct: number;
  sma200Period: number;
  rsiPeriod: number;
  maxRsi2: number;
  swingLowLookback: number;
  weeklyBbPeriod: number;
  weeklyBbStdDev: number;
  exitSmaPeriod: number;
  contextSmaPeriod: number;
  maxHoldSessions: number;
  minCloseLocation: number;
  rvolAvgDays: number;
  baseMaxRiskPct: number;
  adrRiskMultiple: number;
  minRiskPct: number;
  minUpsidePct: number;
  minRewardRisk: number;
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
  endExclusive: number = values.length,
): BollingerBands | null {
  if (period < 2 || endExclusive < period || endExclusive > values.length) return null;
  const middle = computeSmaAt(values, period, endExclusive);
  if (middle === null) return null;
  let variance = 0;
  for (let i = endExclusive - period; i < endExclusive; i++) {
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

/** Wilder RSI. A flat series (no gain and no loss) returns 50. */
export function computeRsi(
  values: readonly number[],
  period: number,
  endExclusive: number = values.length,
): number | null {
  if (period < 1 || endExclusive < period + 1 || endExclusive > values.length) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < endExclusive; i++) {
    const diff = values[i] - values[i - 1];
    const up = diff > 0 ? diff : 0;
    const down = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + up) / period;
    avgLoss = (avgLoss * (period - 1) + down) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/**
 * Bollinger's band walk: the lower band is falling, the band is opening,
 * and the weekly close is still outside it. A tag that closes back inside
 * is not a walk.
 */
export function isDownwardBandWalk(
  current: BollingerBands,
  previous: BollingerBands,
  close: number,
): boolean {
  if (!(current.middle > 0) || !(previous.middle > 0)) return false;
  const bandwidthNow = (current.upper - current.lower) / current.middle;
  const bandwidthPrev = (previous.upper - previous.lower) / previous.middle;
  return current.lower < previous.lower && bandwidthNow > bandwidthPrev && close < current.lower;
}

function lowestLow(
  bars: readonly PriceBar[],
  fromInclusive: number,
  toExclusive: number,
): number | null {
  if (fromInclusive < 0 || toExclusive <= fromInclusive || toExclusive > bars.length) return null;
  let low = Infinity;
  for (let i = fromInclusive; i < toExclusive; i++) {
    if (bars[i].low < low) low = bars[i].low;
  }
  return Number.isFinite(low) ? low : null;
}

export function detectElasticBounce(
  bars: readonly PriceBar[],
  weeks: readonly WeeklyBar[],
  _weekly: WeeklyAssessment | null,
  dollarVolume: number,
  adrPct: number,
  opts: ElasticBounceOpts,
): SwingSetup | null {
  const n = bars.length;
  const minDaily = Math.max(
    opts.sma200Period,
    opts.exitSmaPeriod,
    opts.contextSmaPeriod,
    opts.swingLowLookback + 1,
    opts.rsiPeriod + 1,
    opts.rvolAvgDays + 1,
  );
  const minWeekly = opts.weeklyBbPeriod + 1;
  if (n < minDaily || weeks.length < minWeekly) return null;

  const last = bars[n - 1];
  if (last.close < opts.minPrice) return null;
  if (dollarVolume < opts.minDollarVolume) return null;
  if (adrPct < opts.minAdrPct) return null;

  const range = last.high - last.low;
  if (!(range > 0) || !(last.close > last.open)) return null;
  const closeLocation = (last.close - last.low) / range;
  if (closeLocation < opts.minCloseLocation) return null;

  const dailyCloses = bars.map(bar => bar.close);
  const sma200 = computeSmaAt(dailyCloses, opts.sma200Period, n);
  const sma5 = computeSmaAt(dailyCloses, opts.exitSmaPeriod, n);
  const sma20 = computeSmaAt(dailyCloses, opts.contextSmaPeriod, n);
  const rsi = computeRsi(dailyCloses, opts.rsiPeriod, n);
  if (sma200 === null || sma5 === null || rsi === null) return null;
  if (!(last.close > sma200)) return null;
  if (!(sma5 > last.close)) return null;

  const weeklyCloses = weeks.map(week => week.close);
  const bbNow = computeBollingerBands(weeklyCloses, opts.weeklyBbPeriod, opts.weeklyBbStdDev);
  const bbPrev = computeBollingerBands(
    weeklyCloses,
    opts.weeklyBbPeriod,
    opts.weeklyBbStdDev,
    weeks.length - 1,
  );
  if (bbNow === null || bbPrev === null || !(bbNow.lower > 0)) return null;
  const curWeek = weeks[weeks.length - 1];
  if (isDownwardBandWalk(bbNow, bbPrev, curWeek.close)) return null;

  const priorLow = lowestLow(bars, n - 1 - opts.swingLowLookback, n - 1);
  if (priorLow === null) return null;
  const rsiTrigger = rsi <= opts.maxRsi2;
  const turtleTrigger = last.low < priorLow && last.close > priorLow;
  if (!rsiTrigger && !turtleTrigger) return null;

  const entry = last.close;
  const stop = last.low;
  if (!(entry > stop)) return null;
  const riskPct = (entry - stop) / entry;
  const maxAllowedRisk = Math.max(opts.baseMaxRiskPct, opts.adrRiskMultiple * (adrPct / 100));
  if (riskPct <= opts.minRiskPct || riskPct > maxAllowedRisk) return null;

  const upsidePct = (sma5 - entry) / entry;
  if (upsidePct < opts.minUpsidePct) return null;
  if (upsidePct / riskPct < opts.minRewardRisk) return null;

  const rvol = computeBarRvol(bars, n - 1, opts.rvolAvgDays);
  const triggers: string[] = [];
  if (rsiTrigger) triggers.push(`RSI(2) ${rsi.toFixed(1)}`);
  if (turtleTrigger) triggers.push('échec du plus bas 20 séances réintégré');
  const thesis =
    `Au-dessus de la MM200 (${sma200.toFixed(2)}). ${triggers.join(', ')}. ` +
    `Sortie MM5 ${sma5.toFixed(2)} ou ${opts.maxHoldSessions} séances. Stop ${stop.toFixed(2)}.`;

  const taggedLowerBand = curWeek.low <= bbNow.lower * 1.03;

  return {
    pattern: 'ELASTIC_BOUNCE',
    track: 'ELASTIC_BOUNCE',
    state: 'FRESH_BREAKOUT',
    pivot: entry,
    stop,
    rvol,
    thesis,
    volumeDryUpRatio: null,
    contractionDepths: [riskPct],
    target1Override: sma5,
    target2Override: sma5,
    sma5Daily: sma5,
    sma200Daily: sma200,
    rsi2: rsi,
    mm20Daily: sma20,
    weeklyBollingerLower: taggedLowerBand ? bbNow.lower : null,
  };
}
