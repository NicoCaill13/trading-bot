import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tradeRepublicRejection, type TradeRepublicRules } from '../src/tradeRepublic';

const rules: TradeRepublicRules = {
  feePerOrderEur: 1,
  ordersPerRoundTrip: 2,
  minTicketEur: 90,
  minNetFeeMultiple: 3,
  minRiskPct: 0.03,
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

  it('accepts a 5% stop at 2R and rejects a 4% one on fees', () => {
    assert.equal(tradeRepublicRejection({ entry: 100, riskPct: 0.05, target2r: 110 }, rules), null);
    assert.match(
      tradeRepublicRejection({ entry: 100, riskPct: 0.04, target2r: 108 }, rules) ?? '',
      /round trip/,
    );
  });

  it('never rejects an exact 2R target on float noise', () => {
    for (let cents = 1500; cents < 6500; cents += 7) {
      const entry = cents / 100;
      const stop = Math.round(cents * 0.935) / 100;
      const plan = { entry, riskPct: (entry - stop) / entry, target2r: entry + 2 * (entry - stop) };
      assert.equal(tradeRepublicRejection(plan, rules), null, `entry ${entry}`);
    }
  });

  it('rejects a 6% band target even with a wide enough stop', () => {
    const reason = tradeRepublicRejection({ entry: 58.49, riskPct: 0.04, target2r: 62.06 }, rules);
    assert.match(reason ?? '', /reward\/risk/);
  });

  it('rejects a 2.5% elastic snap', () => {
    const reason = tradeRepublicRejection({ entry: 49.13, riskPct: 0.04, target2r: 50.37 }, rules);
    assert.match(reason ?? '', /reward\/risk/);
  });
});
