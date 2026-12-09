import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { judgeCardQuote, parseSymbolQuoteBatch, type QuoteSnapshot } from '../src/quoteGate';
import type { StudyCard } from '../src/types';

function card(overrides: Partial<StudyCard> = {}): StudyCard {
  return {
    symbol: 'ENPH',
    exchange: 'NASDAQ',
    track: 'ELASTIC_BOUNCE',
    pattern: 'ELASTIC_BOUNCE',
    state: 'FRESH_BREAKOUT',
    grade: 'A',
    masterScore: 73,
    close: 22.61,
    pivot: 22.61,
    stop: 21.98,
    riskPct: 0.028,
    entry: 22.61,
    target2r: 24.89,
    target3r: 29.9,
    referenceQty: 100,
    rsRating: 3,
    adrPct: 6,
    rvol: 1.2,
    distanceFromHigh52wPct: 0.4,
    mm7Daily: 21.13,
    mm20Daily: 24.89,
    weeklyBollingerLower: 19.77,
    ema10: null,
    ema20: null,
    sma50: null,
    weeklyStage: 'STAGE_4',
    sma10w: null,
    sma30w: null,
    sma40w: null,
    weeklyMaAligned: false,
    tightWeeksCount: 0,
    weeklySupport: null,
    weeklyResistance: null,
    weeklyBlueSky: false,
    roomToResistanceR: null,
    thesis: 'bounce',
    catalystHeadline: null,
    tradingViewUrl: 'https://www.tradingview.com/chart/?symbol=NASDAQ:ENPH',
    ...overrides,
  };
}

const unchanged: QuoteSnapshot = { close: 22.61, low: 21.98, premarketClose: null };

describe('judgeCardQuote', () => {
  it('keeps a card when the quote is still the signal bar', () => {
    assert.equal(judgeCardQuote(card(), unchanged, null, 0.05), null);
  });

  it('keeps an elastic name whose low only reprints the previous stop', () => {
    assert.equal(judgeCardQuote(card(), unchanged, 21.98, 0.05), null);
  });

  it('rejects a low that trades through the stop just computed', () => {
    const quote: QuoteSnapshot = { close: 22.62, low: 21.82, premarketClose: null };
    assert.match(judgeCardQuote(card(), quote, null, 0.05) ?? '', /through stop 21.98/);
  });

  it('rejects a later low that trades through the stop published yesterday', () => {
    const quote: QuoteSnapshot = { close: 22.1, low: 21.82, premarketClose: null };
    const next = card({ close: 22.1, stop: 21.82, entry: 22.1 });
    assert.match(judgeCardQuote(next, quote, 21.98, 0.05) ?? '', /previous stop 21.98/);
  });

  it('rejects a premarket gap through the stop', () => {
    const quote: QuoteSnapshot = { close: 22.61, low: 21.98, premarketClose: 21.5 };
    assert.match(judgeCardQuote(card(), quote, null, 0.05) ?? '', /premarket 21.50/);
  });

  it('rejects a trend breakout already extended in premarket', () => {
    const trend = card({
      symbol: 'PLUS',
      exchange: 'NASDAQ',
      track: 'TREND',
      pattern: 'VCP',
      close: 99.59,
      entry: 99.59,
      stop: 96.43,
    });
    const quote: QuoteSnapshot = { close: 99.59, low: 98.7, premarketClose: 106 };
    assert.match(judgeCardQuote(trend, quote, null, 0.05) ?? '', /extended past entry/);
  });

  it('does not reject an elastic bounce for being extended', () => {
    const quote: QuoteSnapshot = { close: 22.61, low: 21.98, premarketClose: 25 };
    assert.equal(judgeCardQuote(card(), quote, null, 0.05), null);
  });

  it('rejects a same-day band whose premarket has already reached the upper band', () => {
    const session = card({
      symbol: 'PRCH',
      track: 'TREND',
      pattern: 'SAME_DAY_BAND',
      state: 'FORMING_AT_PIVOT',
      close: 21.7,
      pivot: 21.36,
      entry: 21.36,
      stop: 21.27,
      target2r: 22.77,
      target3r: 22.77,
    });
    const quote: QuoteSnapshot = { close: 21.7, low: 21.27, premarketClose: 22.9 };
    assert.match(judgeCardQuote(session, quote, null, 0.05) ?? '', /upper band 22.77/);
  });

  it('keeps the card when the batch has no row for it', () => {
    assert.equal(judgeCardQuote(card(), undefined, 21.98, 0.05), null);
  });
});

describe('parseSymbolQuoteBatch', () => {
  it('reads close, low and premarket and ignores the quota note', () => {
    const text = [
      JSON.stringify({
        success: true,
        data: {
          'NASDAQ:ENPH': { close: 22.62, low: 21.82, premarket_close: 22.4 },
        },
      }),
      'Note: quota',
    ].join('\n');
    const quotes = parseSymbolQuoteBatch(text);
    assert.deepEqual(quotes.get('NASDAQ:ENPH'), {
      close: 22.62,
      low: 21.82,
      premarketClose: 22.4,
    });
  });

  it('throws when the payload cannot be trusted', () => {
    assert.throws(() => parseSymbolQuoteBatch('{"success":false}'), /no data/);
  });
});
