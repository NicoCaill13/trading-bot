import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildTheoreticalPlan } from '../src/swingScoring';
import { formatSwingAlert, formatSwingReport } from '../src/reportFormatter';
import type { SwingSetup, SwingStudyReport } from '../src/types';

const setup: SwingSetup = {
  pattern: 'VCP',
  state: 'FORMING_AT_PIVOT',
  pivot: 50,
  stop: 47,
  rvol: 0.6,
  thesis: 'VCP test',
  volumeDryUpRatio: 0.4,
  contractionDepths: [0.2, 0.08, 0.04],
};

describe('buildTheoreticalPlan', () => {
  it('sizes from the pivot when the base has not broken out', () => {
    const plan = buildTheoreticalPlan(setup, 49, 100_000, 0.01, 0.2);
    assert.ok(plan);
    assert.equal(plan.entry, 50);
    assert.equal(plan.qty, Math.floor(1000 / 3));
    assert.equal(plan.target2r, 50 + 2 * 3);
  });

  it('returns null when the stop is not under the entry', () => {
    assert.equal(
      buildTheoreticalPlan({ ...setup, stop: 60 }, 49, 100_000, 0.01, 0.2),
      null,
    );
  });
});

describe('formatSwingReport', () => {
  it('names the regime and each published card', () => {
    const report: SwingStudyReport = {
      generatedAt: '2026-11-25T21:00:00.000Z',
      tradingDay: '2026-11-25',
      benchmarkReturn: 0.01,
      universeSize: 100,
      liquidFiltered: 10,
      symbols: [{ symbol: 'ACME', origin: 'V1_CORE' }],
      regimes: [{
        symbol: 'SPY',
        status: 'CONFIRMED_UPTREND',
        close: 500,
        sma50: 480,
        sma200: 450,
        sma50Rising: true,
        distributionDays: 2,
        recommendedExposurePct: 100,
      }],
      combinedStatus: 'CONFIRMED_UPTREND',
      recommendedExposurePct: 100,
      funnel: {
        universe: 100,
        liquid: 10,
        adrPass: 4,
        templatePass: 2,
        weeklyTrendPass: 2,
        chartSetups: 1,
        episodicCandidates: 0,
        episodicPass: 0,
        rejectedOverheadSupply: 0,
        rejectedWideRisk: 1,
        published: 1,
      },
      cards: [{
        symbol: 'ACME',
        exchange: 'NASDAQ',
        pattern: 'VCP',
        state: 'FORMING_AT_PIVOT',
        close: 49,
        pivot: 50,
        stop: 47,
        riskPct: 0.06,
        entry: 50,
        target2r: 56,
        dollarVolume: 50_000_000,
        rsRating: 88,
        adrPct: 5,
        rvol: 0.5,
        distanceFromHigh52wPct: 0.04,
        ema10: 48,
        ema20: 47,
        sma50: 45,
        weeklyStage: 'STAGE_2',
        sma10w: 46,
        sma30w: 41,
        sma40w: 39,
        weeklyMaAligned: true,
        tightWeeksCount: 3,
        weeklySupport: 46,
        weeklyResistance: null,
        weeklyBlueSky: true,
        roomToResistanceR: null,
        thesis: 'three contractions',
        catalystHeadline: null,
        tradingViewUrl: 'https://www.tradingview.com/chart/?symbol=NASDAQ:ACME',
      }],
    };
    const text = formatSwingReport(report);
    assert.match(text, /ACME/);
    assert.match(text, /tendance confirmée/);
    assert.match(text, /Phase 2 \(avancée\)/);
    assert.match(text, /Voie libre \(Blue Sky\)/);
    assert.match(text, /aucun ordre/);

    // Every regime: observation only, no score and nothing that reads like an order.
    const correction = { ...report, combinedStatus: 'CORRECTION' as const, recommendedExposurePct: 0 as const };
    const elastic = {
      ...report,
      cards: [{ ...report.cards[0], track: 'ELASTIC_BOUNCE' as const, pattern: 'ELASTIC_BOUNCE' as const }],
    };
    const capped = {
      ...report,
      cards: [{ ...report.cards[0], weeklyBlueSky: false, weeklyResistance: 53.9, roomToResistanceR: 1.3 }],
    };
    assert.match(formatSwingReport(capped), /Résistance 53\.90 \(10\.0 % au-dessus de la clôture\)/);
    for (const variant of [report, correction, elastic, capped]) {
      const sheet = formatSwingReport(variant);
      const alert = formatSwingAlert(variant);
      assert.match(sheet, /### 1\. ACME — observation/);
      assert.match(sheet, /Invalidation : 47\.00 \(4\.1 % sous la clôture\)/);
      assert.match(alert, /1 fiche\(s\) en observation/);
      assert.match(alert, /ACME.* pivot 50\.00 invalidation 47\.00/);
      for (const output of [sheet, alert]) {
        assert.doesNotMatch(output, /\/100|entrée|sortie|objectif|\bstop\b|\dR\b|taille|exposition|achat/i);
      }
    }
  });
});
