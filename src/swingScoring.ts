import { capQtyByMaxNotional, computeRiskBasedQty } from './riskSizing';
import type { SwingSetup } from './types';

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
