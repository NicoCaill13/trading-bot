/**
 * Pure V7 risk sizing helpers — no I/O, unit-testable.
 */

export function computeRiskBasedQty(
  equity: number,
  riskPct: number,
  entryPrice: number,
  stopLossPrice: number,
): number {
  const stopDistance = entryPrice - stopLossPrice;
  if (equity <= 0 || riskPct <= 0 || entryPrice <= 0 || stopDistance <= 0) {
    return 0;
  }
  const riskDollars = equity * riskPct;
  return Math.floor(riskDollars / stopDistance);
}

/**
 * Cash-account notional ceiling: qty * entryPrice <= equity * maxPositionPct.
 * Prevents leverage when a tight stop inflates risk-based share count.
 */
export function capQtyByMaxNotional(
  qty: number,
  entryPrice: number,
  equity: number,
  maxPositionPct: number,
): number {
  if (qty < 1 || entryPrice <= 0 || equity <= 0 || maxPositionPct <= 0) return 0;
  const maxNotional = equity * maxPositionPct;
  return Math.min(qty, Math.floor(maxNotional / entryPrice));
}
