import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import alpaca from '../src/alpacaClient';
import {
  getPreviousTradingDay,
  isTradingDay,
  queryRequiredWatchlistTradingDay,
} from '../src/marketCalendar';

const TUESDAY_MORNING = new Date(2026, 11, 1, 8, 5);

function stubCalendar(answer: () => Promise<unknown>): void {
  mock.method(alpaca as unknown as { getCalendar: () => Promise<unknown> }, 'getCalendar', answer);
}

afterEach(() => mock.restoreAll());

describe('market calendar', () => {
  it('reads an empty answer as a closed market', async () => {
    stubCalendar(async () => []);
    assert.equal(await isTradingDay(TUESDAY_MORNING), false);
  });

  it('throws on an outage instead of reporting a holiday', async () => {
    stubCalendar(async () => { throw new Error('ECONNRESET'); });
    await assert.rejects(isTradingDay(TUESDAY_MORNING), /ECONNRESET/);
    await assert.rejects(queryRequiredWatchlistTradingDay(TUESDAY_MORNING), /ECONNRESET/);
  });

  it('throws on an unreadable answer', async () => {
    stubCalendar(async () => ({ message: 'maintenance' }));
    await assert.rejects(isTradingDay(TUESDAY_MORNING), /Unreadable/);
  });

  it('returns the last session strictly before the date', async () => {
    stubCalendar(async () => [
      { date: '2026-11-27' }, { date: '2026-11-30' }, { date: '2026-12-01' },
    ]);
    assert.equal(await getPreviousTradingDay(TUESDAY_MORNING), '2026-11-30');
  });
});
