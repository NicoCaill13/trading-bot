import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tradeRepublicRejection, type TradeRepublicRules } from '../src/tradeRepublic';

const rules: TradeRepublicRules = {
  feePerOrderEur: 1,
  ordersPerRoundTrip: 2,
  minTicketEur: 90,
  minNetFeeMultiple: 3,
  minUpsidePct: 0.12,
  minRiskPct: 0.03,
  maxRiskPct: 0.07,
  minRewardRisk: 2,
};

describe('tradeRepublicRejection', () => {
  it('keeps a 5% stop and a 15% target', () => {
    assert.equal(
      tradeRepublicRejection({ entry: 50, riskPct: 0.05, target2r: 57.5 }, rules),
      null,
    );
  });

  it('rejects the LFST-style 0.8% stop', () => {
    const reason = tradeRepublicRejection({ entry: 14.15, riskPct: 0.0078, target2r: 15.07 }, rules);
    assert.match(reason ?? '', /stop/);
  });

  it('rejects a 6% band target even with a wide enough stop', () => {
    const reason = tradeRepublicRejection({ entry: 58.49, riskPct: 0.04, target2r: 62.06 }, rules);
    assert.match(reason ?? '', /upside/);
  });

  it('rejects a 2.5% elastic snap', () => {
    const reason = tradeRepublicRejection({ entry: 49.13, riskPct: 0.04, target2r: 50.37 }, rules);
    assert.match(reason ?? '', /upside/);
  });
});
