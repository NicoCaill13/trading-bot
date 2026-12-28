import type { TheoreticalPlan } from './swingScoring';

/**
 * Trade Republic charges a fixed euro fee per order, not a percent.
 * A round trip is two orders. Stops tighter than the spread get tagged
 * immediately; targets under ~12% do not pay the fee on a ~90 EUR ticket.
 */
export interface TradeRepublicRules {
  feePerOrderEur: number;
  ordersPerRoundTrip: number;
  minTicketEur: number;
  /** Net profit on the minimum ticket must cover the round-trip fee this many times. */
  minNetFeeMultiple: number;
  minUpsidePct: number;
  minRiskPct: number;
  maxRiskPct: number;
  minRewardRisk: number;
}

export function roundTripFeeEur(rules: TradeRepublicRules): number {
  return rules.feePerOrderEur * rules.ordersPerRoundTrip;
}

/** Null when the plan is a swing a Trade Republic ticket can actually hold. */
export function tradeRepublicRejection(
  plan: Pick<TheoreticalPlan, 'entry' | 'riskPct' | 'target2r'>,
  rules: TradeRepublicRules,
): string | null {
  if (!(plan.entry > 0) || !(plan.riskPct > 0)) return 'invalid plan';
  if (plan.riskPct < rules.minRiskPct) {
    return `stop ${(plan.riskPct * 100).toFixed(1)}% under ${ (rules.minRiskPct * 100).toFixed(0) }%`;
  }
  if (plan.riskPct > rules.maxRiskPct) {
    return `stop ${(plan.riskPct * 100).toFixed(1)}% over ${ (rules.maxRiskPct * 100).toFixed(0) }%`;
  }
  const upside = (plan.target2r - plan.entry) / plan.entry;
  if (upside < rules.minUpsidePct) {
    return `upside ${(upside * 100).toFixed(1)}% under ${(rules.minUpsidePct * 100).toFixed(0)}%`;
  }
  const rewardRisk = upside / plan.riskPct;
  if (rewardRisk < rules.minRewardRisk) {
    return `reward/risk ${rewardRisk.toFixed(1)} under ${rules.minRewardRisk}`;
  }
  const fees = roundTripFeeEur(rules);
  const net = rules.minTicketEur * upside - fees;
  if (net < fees * rules.minNetFeeMultiple) {
    return `net ${net.toFixed(2)} EUR does not cover ${rules.minNetFeeMultiple}x the ${fees} EUR round trip`;
  }
  return null;
}
