import { capQtyByMaxNotional, computeRiskBasedQty } from './riskSizing';
import type {
  StudyGrade,
  SwingSetup,
  WeeklyAssessment,
  WeeklyClearance,
} from './types';

export interface ScoreInput {
  rsRating: number | null;
  setup: SwingSetup;
  riskPct: number;
  adrPct: number;
  distanceFromHigh52wPct: number | null;
  weekly?: WeeklyAssessment | null;
  clearance?: WeeklyClearance | null;
}

export interface ScoreResult {
  masterScore: number;
  grade: StudyGrade;
}

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function scoreWeekly(
  weekly: WeeklyAssessment | null | undefined,
  clearance: WeeklyClearance | null | undefined,
): number {
  if (!weekly) return 10;

  let trendPts = 0;
  if (weekly.stage === 'STAGE_2') {
    trendPts = weekly.maAligned ? 8 : 5;
  } else if (weekly.stage === 'STAGE_1') {
    trendPts = 3;
  }

  let clearancePts = 4;
  if (clearance) {
    if (clearance.blueSky) {
      clearancePts = 8;
    } else if (clearance.roomToResistanceR !== null) {
      clearancePts = 8 * clamp01((clearance.roomToResistanceR - 1) / 4);
    } else {
      clearancePts = 0;
    }
  }

  let accumPts = 0;
  if (weekly.tightWeeksCount >= 3) accumPts += 2;
  if (clearance?.nearSma10wSupport) accumPts += 2;

  return trendPts + clearancePts + accumPts;
}

function scoreElasticSetup(input: ScoreInput): ScoreResult {
  const { setup, riskPct, adrPct } = input;
  const entry = setup.pivot;
  const exit = setup.sma5Daily ?? setup.target1Override ?? entry;
  const rewardPerShare = Math.max(0, exit - entry);
  const riskPerShare = Math.max(1e-9, entry * riskPct);
  const rrToExit = rewardPerShare / riskPerShare;
  const upsidePct = entry > 0 ? rewardPerShare / entry : 0;

  // Exit is the 5-day average, a short snap-back, not a move to the 20-day mean.
  const rrPts = 25 * clamp01((rrToExit - 0.3) / 1.2);
  const upsidePts = 25 * clamp01(upsidePct / 0.04);
  const rsi = setup.rsi2;
  const rsiPts = rsi === null || rsi === undefined ? 10 : 30 * clamp01((15 - rsi) / 15);
  const adr = adrPct / 100;
  const adrPts = 10 * clamp01((adrPct - 5) / 6);
  const stopPts = riskPct <= 0 ? 0 : 10 * clamp01((1.3 * adr) / riskPct);

  const masterScore = Math.round(rrPts + upsidePts + rsiPts + adrPts + stopPts);
  let grade: StudyGrade = 'B';
  if (masterScore >= 80) grade = 'A+';
  else if (masterScore >= 65) grade = 'A';
  return { masterScore, grade };
}

/**
 * 100-point multi-timeframe study score.
 * Trend setups: RS 20, daily contraction / dry-up 20, weekly structure / S-R 20,
 * pivot location & breakout volume 15, 52-week high proximity 15, risk vs ADR 10.
 * Elastic setups score the snap-back to the 5-day average and the RSI(2) extreme.
 */
function scoreSameDayBand(input: ScoreInput): ScoreResult {
  const entry = input.setup.pivot;
  const exit = input.setup.target1Override ?? entry;
  const gain = entry > 0 ? Math.max(0, exit - entry) / entry : 0;
  const adr = input.adrPct / 100;
  const gainPts = 50 * clamp01((gain - 0.04) / 0.03);
  const fit = adr > 0 ? gain / adr : 0;
  const fitPts = 30 * clamp01(1 - Math.abs(fit - 1.25) / 0.75);
  const rewardRisk = input.riskPct > 0 ? gain / input.riskPct : 0;
  const rrPts = 20 * clamp01((rewardRisk - 1) / 3);
  const masterScore = Math.round(gainPts + fitPts + rrPts);
  let grade: StudyGrade = 'B';
  if (masterScore >= 80) grade = 'A+';
  else if (masterScore >= 65) grade = 'A';
  return { masterScore, grade };
}

export function scoreSetup(input: ScoreInput): ScoreResult {
  if (input.setup.pattern === 'SAME_DAY_BAND') return scoreSameDayBand(input);
  if (input.setup.pattern === 'ELASTIC_BOUNCE' || input.setup.track === 'ELASTIC_BOUNCE') {
    return scoreElasticSetup(input);
  }
  const rs = input.rsRating === null ? 0 : clamp01(input.rsRating / 99) * 20;

  const dry = input.setup.volumeDryUpRatio === null
    ? 0.5
    : clamp01(1 - input.setup.volumeDryUpRatio);
  const steps = input.setup.contractionDepths.length;
  const contraction = steps === 0 ? 0.4 : clamp01(steps / 4);
  const compression = (0.6 * dry + 0.4 * contraction) * 20;

  const weeklyPts = scoreWeekly(input.weekly, input.clearance);

  let location = 6;
  if (input.setup.state === 'FORMING_AT_PIVOT') location = 12;
  if (input.setup.state === 'FRESH_BREAKOUT') {
    const rvol = input.setup.rvol ?? 0;
    location = 15 * clamp01(rvol / 3);
  }

  const distance = input.distanceFromHigh52wPct;
  const highProximity = distance === null
    ? 0
    : (1 - clamp01(distance / 0.25)) * 15;

  const adr = input.adrPct / 100;
  const asymmetry = input.riskPct <= 0
    ? 0
    : input.riskPct <= adr
      ? 10
      : 10 * clamp01(adr / input.riskPct);

  const masterScore = Math.round(
    rs + compression + weeklyPts + location + highProximity + asymmetry,
  );
  let grade: StudyGrade = 'B';
  if (masterScore >= 80) grade = 'A+';
  else if (masterScore >= 65) grade = 'A';

  return { masterScore, grade };
}

export interface TheoreticalPlan {
  entry: number;
  riskPct: number;
  target2r: number;
  target3r: number;
  qty: number;
}

export function buildTheoreticalPlan(
  setup: SwingSetup,
  close: number,
  capital: number,
  riskPerTradePct: number,
  maxPositionPct: number,
): TheoreticalPlan | null {
  const entry = setup.state === 'FRESH_BREAKOUT' ? close : setup.pivot;
  if (!(entry > setup.stop) || !(entry > 0)) return null;
  const riskPct = (entry - setup.stop) / entry;
  const qty = capQtyByMaxNotional(
    computeRiskBasedQty(capital, riskPerTradePct, entry, setup.stop),
    entry,
    capital,
    maxPositionPct,
  );
  const riskPerShare = entry - setup.stop;
  return {
    entry,
    riskPct,
    target2r: setup.target1Override ?? entry + 2 * riskPerShare,
    target3r: setup.target2Override ?? entry + 3 * riskPerShare,
    qty,
  };
}
