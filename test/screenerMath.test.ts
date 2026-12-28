import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAdrPct,
  isAllowedExchange,
  isEtfLikeProduct,
  passesAdrGate,
  type OhlcBar,
} from '../src/screenerMath';

function bar(high: number, low: number, close: number): OhlcBar {
  return { high, low, close };
}

describe('computeAdrPct', () => {
  it('averages ((H-L)/C)*100 over lookback', () => {
    // Day1: (12-10)/10*100 = 20; Day2: (11-10)/10*100 = 10 → ADR = 15
    const bars = [bar(12, 10, 10), bar(11, 10, 10)];
    assert.equal(computeAdrPct(bars, 2), 15);
  });

  it('uses only the last N bars', () => {
    const bars = [bar(20, 10, 10), bar(11, 10, 10), bar(11, 10, 10)];
    // last 2: 10 + 10 → 10
    assert.equal(computeAdrPct(bars, 2), 10);
  });

  it('returns null when history is insufficient', () => {
    assert.equal(computeAdrPct([bar(11, 10, 10)], 2), null);
  });

  it('returns null when a close is non-positive', () => {
    assert.equal(computeAdrPct([bar(11, 10, 10), bar(11, 10, 0)], 2), null);
  });
});

describe('passesAdrGate', () => {
  it('rejects ADR at or below the floor', () => {
    assert.equal(passesAdrGate(4.0, 4.0), false);
    assert.equal(passesAdrGate(3.9, 4.0), false);
  });

  it('accepts ADR strictly above the floor', () => {
    assert.equal(passesAdrGate(4.01, 4.0), true);
  });
});

describe('isAllowedExchange', () => {
  const allowed = ['NYSE', 'NASDAQ'] as const;

  it('accepts NYSE and NASDAQ case-insensitively', () => {
    assert.equal(isAllowedExchange('NYSE', allowed), true);
    assert.equal(isAllowedExchange('nasdaq', allowed), true);
  });

  it('rejects ARCA / AMEX / empty', () => {
    assert.equal(isAllowedExchange('ARCA', allowed), false);
    assert.equal(isAllowedExchange('AMEX', allowed), false);
    assert.equal(isAllowedExchange('', allowed), false);
  });
});

describe('isEtfLikeProduct', () => {
  it('rejects the NASDAQ ETFs that filled the 27/08 watchlist', () => {
    assert.equal(isEtfLikeProduct({ name: 'ProShares UltraPro Short QQQ' }), true);
    assert.equal(isEtfLikeProduct({ name: 'ProShares UltraPro QQQ' }), true);
    assert.equal(
      isEtfLikeProduct({
        name: 'Direxion Shares ETF Trust Direxion Daily TSLA Bull 2X ETF',
      }),
      true,
    );
    assert.equal(isEtfLikeProduct({ name: 'iShares Bitcoin Trust ETF Shares' }), true);
    assert.equal(isEtfLikeProduct({ name: 'iShares Ethereum Trust ETF Shares' }), true);
    assert.equal(isEtfLikeProduct({ name: 'Invesco QQQ Trust, Series 1' }), true);
  });

  it('keeps common stock / corporate names from the same tape', () => {
    assert.equal(isEtfLikeProduct({ name: 'Intel Corporation Common Stock' }), false);
    assert.equal(isEtfLikeProduct({ name: 'American Airlines Group Inc. Common Stock' }), false);
    assert.equal(isEtfLikeProduct({ name: 'BitMine Immersion Technologies, Inc.' }), false);
    assert.equal(isEtfLikeProduct({ name: 'Circle Internet Group, Inc.' }), false);
    assert.equal(isEtfLikeProduct({ name: 'Invesco Ltd. Common Stock' }), false);
  });

  it('fails closed on a missing name and on an explicit etf attribute', () => {
    assert.equal(isEtfLikeProduct({ name: '' }), true);
    assert.equal(isEtfLikeProduct({ name: 'Mystery Co', attributes: ['etf'] }), true);
  });
});
