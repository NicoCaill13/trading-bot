import type { TheoreticalPlan } from './swingScoring';

/**
 * Trade Republic charges a fixed euro fee per order, not a percent.
 * A round trip is two orders. Stops tighter than the spread get tagged
 * immediately; targets under ~8.9% do not pay the fee on a 90 EUR ticket.
 * The maximum stop is a chart rule and lives in `config.patterns.maxRiskPct`.
 */
export interface TradeRepublicRules {
  feePerOrderEur: number;
  ordersPerRoundTrip: number;
  minTicketEur: number;
  /** Net profit on the minimum ticket must cover the round-trip fee this many times. */
  minNetFeeMultiple: number;
  minRiskPct: number;
  minRewardRisk: number;
}

/** A 2R target is exactly 2R by construction: float noise must not reject it. */
const REWARD_RISK_EPSILON = 1e-9;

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
  const upside = (plan.target2r - plan.entry) / plan.entry;
  const rewardRisk = upside / plan.riskPct;
  if (rewardRisk < rules.minRewardRisk - REWARD_RISK_EPSILON) {
    return `reward/risk ${rewardRisk.toFixed(1)} under ${rules.minRewardRisk}`;
  }
  const fees = roundTripFeeEur(rules);
  const net = rules.minTicketEur * upside - fees;
  if (net < fees * rules.minNetFeeMultiple) {
    return `net ${net.toFixed(2)} EUR does not cover ${rules.minNetFeeMultiple}x the ${fees} EUR round trip`;
  }
  return null;
}
