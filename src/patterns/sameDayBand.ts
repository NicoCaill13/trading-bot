import type { PriceBar, SwingSetup } from '../types';
import { computeBarRvol } from './bars';
import { computeBollingerBands, computeSmaAt } from './elasticBounce';

export interface SameDayBandOpts {
  smaPeriod: number;
  sma50Period: number;
  sma200Period: number;
  bbStdDev: number;
  risingLookback: number;
  /** Last close may sit this far above the 20-day average and still be "on" it. */
  maxCloseAboveSma: number;
  /** Low must actually test the average (at most a tiny fraction above it). */
  tagTolerance: number;
  /** Low may pierce the average by this much. A deeper break is not the touch. */
  maxPiercePct: number;
  /** Reject bearish bars crushed onto the average: require green bar or upper-half close. */
  minReversalCloseLocation: number;
  minGainPct: number;
  /** Upper band must sit within this multiple of ADR, so the exit fits in one session. */
  maxGainAdrMultiple: number;
  minStopPct: number;
  rvolAvgDays: number;
}

/**
 * Daily long: buy the 20-day average, sell the upper Bollinger band.
 * The band has to be close enough that one session can reach it.
 * The average must be rising, with price above the 50- and 200-day averages.
 */
export function detectSameDayBand(
  bars: readonly PriceBar[],
  adrPct: number,
  opts: SameDayBandOpts,
): SwingSetup | null {
  const n = bars.length;
  const need = Math.max(opts.sma200Period, opts.smaPeriod + opts.risingLookback);
  if (n < need || !(adrPct > 0)) return null;

  const closes = bars.map(bar => bar.close);
  const bands = computeBollingerBands(closes, opts.smaPeriod, opts.bbStdDev);
  const sma50 = computeSmaAt(closes, opts.sma50Period);
  const sma200 = computeSmaAt(closes, opts.sma200Period);
  const smaThen = computeSmaAt(closes, opts.smaPeriod, n - opts.risingLookback);
  if (bands === null || sma50 === null || sma200 === null || smaThen === null) return null;

  const sma = bands.middle;
  const upper = bands.upper;
  const last = bars[n - 1];
  if (!(sma > smaThen) || !(sma > sma50) || !(last.close > sma200)) return null;
  if (!(last.close > sma) || last.close > sma * (1 + opts.maxCloseAboveSma)) return null;
  if (last.low > sma * (1 + opts.tagTolerance) || last.low < sma * (1 - opts.maxPiercePct)) {
    return null;
  }
  const barRange = last.high - last.low;
  if (!(barRange > 0)) return null;
  const closeLocation = (last.close - last.low) / barRange;
  const hasBuyerRejection =
    last.close > last.open || closeLocation >= opts.minReversalCloseLocation;
  if (!hasBuyerRejection) return null;
  if (!(upper > last.high)) return null;

  const gain = (upper - sma) / sma;
  const adr = adrPct / 100;
  if (gain < opts.minGainPct || gain > opts.maxGainAdrMultiple * adr) return null;

  let stop = last.low < sma ? last.low : sma * (1 - opts.minStopPct);
  if ((sma - stop) / sma < opts.minStopPct) stop = sma * (1 - opts.minStopPct);
  if (!(sma > stop)) return null;

  return {
    pattern: 'SAME_DAY_BAND',
    state: 'FORMING_AT_PIVOT',
    pivot: sma,
    stop,
    rvol: computeBarRvol(bars, n - 1, opts.rvolAvgDays),
    thesis:
      `Entrée MM20 ${sma.toFixed(2)}, sortie Bollinger haute ${upper.toFixed(2)} ` +
      `(+${(gain * 100).toFixed(1)}%) dans la séance`,
    volumeDryUpRatio: null,
    contractionDepths: [],
    target1Override: upper,
    target2Override: upper,
    mm20Daily: sma,
    sma200Daily: sma200,
  };
}
