import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveRequiredWatchlistTradingDay,
} from '../src/watchlistFreshness';

const SCREENER_MINUTES = 20 * 60;

describe('resolveRequiredWatchlistTradingDay', () => {
  it('requires the previous session before the EOD screener on a trading day', () => {
    assert.equal(
      resolveRequiredWatchlistTradingDay({
        todayNy: '2026-08-19',
        todayIsTrading: true,
        minutesSinceMidnight: 10 * 60,
        screenerMinutes: SCREENER_MINUTES,
        previousTradingDay: '2026-08-18',
      }),
      '2026-08-18',
    );
  });

  it('requires today from screener time onward on a trading day', () => {
    assert.equal(
      resolveRequiredWatchlistTradingDay({
        todayNy: '2026-08-18',
        todayIsTrading: true,
        minutesSinceMidnight: SCREENER_MINUTES,
        screenerMinutes: SCREENER_MINUTES,
        previousTradingDay: '2026-08-17',
      }),
      '2026-08-18',
    );
  });

  it('keeps the previous session on a weekend', () => {
    assert.equal(
      resolveRequiredWatchlistTradingDay({
        todayNy: '2026-08-22',
        todayIsTrading: false,
        minutesSinceMidnight: 22 * 60,
        screenerMinutes: SCREENER_MINUTES,
        previousTradingDay: '2026-08-21',
      }),
      '2026-08-21',
    );
  });

  it('returns null when the previous session is unknown before screener time', () => {
    assert.equal(
      resolveRequiredWatchlistTradingDay({
        todayNy: '2026-08-19',
        todayIsTrading: true,
        minutesSinceMidnight: 10 * 60,
        screenerMinutes: SCREENER_MINUTES,
        previousTradingDay: null,
      }),
      null,
    );
  });
});
