import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import config from '../src/config';
import { evaluatePublishCandidate, selectPublishedCards } from '../src/signalEngine';
import type { PriceBar, SwingSetup } from '../src/types';

const bars: PriceBar[] = Array.from({ length: 260 }, () => ({
  open: 99, high: 101, low: 98, close: 100, volume: 1_000_000,
}));

function evaluate(overrides: Partial<SwingSetup>, adr = 5) {
  const setup: SwingSetup = {
    pattern: 'VCP',
    state: 'FORMING_AT_PIVOT',
    pivot: 100,
    stop: 95,
    rvol: 1,
    thesis: 'test',
    volumeDryUpRatio: null,
    contractionDepths: [],
    ...overrides,
  };
  return evaluatePublishCandidate('ACME', 'NASDAQ', bars, null, setup, 90, adr);
}

describe('evaluatePublishCandidate', () => {
  it('publishes trend stops from 5% to 9%', () => {
    for (const stop of [95, 93, 91.5]) assert.equal(evaluate({ stop }).ok, true, `stop ${stop}`);
  });

  it('caps trend stops at 9% whatever the ADR', () => {
    assert.deepEqual(evaluate({ stop: 90 }, 10), { ok: false, reason: 'wide_risk' });
  });

  it('rejects trend stops whose 2R target does not cover the fees', () => {
    assert.deepEqual(evaluate({ stop: 96 }), { ok: false, reason: 'broker' });
  });

  it('publishes an episodic pivot through the trend gates', () => {
    const outcome = evaluate({ pattern: 'EPISODIC_PIVOT', state: 'FRESH_BREAKOUT', stop: 94 });
    assert.equal(outcome.ok, true);
  });

  it('does not apply the trend ticket to an elastic bounce', () => {
    const outcome = evaluate({
      pattern: 'ELASTIC_BOUNCE',
      track: 'ELASTIC_BOUNCE',
      stop: 97,
      target1Override: 103,
    });
    assert.equal(outcome.ok, true);
  });
});

describe('selectPublishedCards', () => {
  it('caps each track on dollar volume and carries no score', () => {
    const outcome = evaluate({ stop: 94 });
    assert.ok(outcome.ok);
    assert.equal(outcome.card.dollarVolume, 100_000_000);
    assert.equal('masterScore' in outcome.card || 'grade' in outcome.card, false);

    const cards = Array.from({ length: 20 }, (_, i) =>
      ({ ...outcome.card, symbol: `S${i}`, dollarVolume: i }));
    const selected = selectPublishedCards(cards).map(card => card.symbol);
    assert.equal(selected.length, config.patterns.maxPublished);
    assert.equal(selected[0], 'S19');
  });
});
