import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import alpaca from '../src/alpacaClient';
import config from '../src/config';
import { loadAdjustedSeries, runSwingScan } from '../src/screener';
import { loadSplitIndex } from '../src/corporateActions';

const TRADING_DAY = '2026-11-30';
const SCAN_DAY = '2026-12-01';
const START_DAY = '2026-11-02';

const SPLIT_BODY = {
  corporate_actions: {
    forward_splits: [{ symbol: 'TEST', ex_date: SCAN_DAY, new_rate: 10, old_rate: 1 }],
  },
};

const savedPaths = { ...config.paths };
let dir = '';

/** Flat 1,000 $ weekday bars up to the close before the split. */
function flatBars(): object[] {
  const bars: object[] = [];
  const end = Date.parse(`${TRADING_DAY}T05:00:00Z`);
  for (let t = Date.parse(`${START_DAY}T05:00:00Z`); t <= end; t += 86_400_000) {
    const weekday = new Date(t).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    bars.push({ t: new Date(t).toISOString(), o: 1000, h: 1000, l: 1000, c: 1000, v: 1_000_000 });
  }
  return bars;
}

/** Answers the two Alpaca data endpoints and refuses anything else. */
function stubNetwork(): URL[] {
  const urls: URL[] = [];
  mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.pathname.endsWith('/corporate-actions')) {
      const visible = (url.searchParams.get('end') ?? '') >= SCAN_DAY;
      return Response.json(visible ? SPLIT_BODY : { corporate_actions: {} });
    }
    if (url.pathname.endsWith('/stocks/bars')) {
      const symbols = (url.searchParams.get('symbols') ?? '').split(',');
      return Response.json({
        bars: Object.fromEntries(symbols.map(symbol => [symbol, flatBars()])),
        next_page_token: null,
      });
    }
    throw new Error(`Unexpected request to ${url.hostname}`);
  });
  return urls;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'swing-split-'));
  Object.assign(config.paths, {
    watchlist: path.join(dir, 'watchlist.json'),
    eodCache: path.join(dir, 'eod'),
    reports: path.join(dir, 'reports'),
  });
});

afterEach(async () => {
  mock.restoreAll();
  mock.timers.reset();
  Object.assign(config.paths, savedPaths);
  await fs.rm(dir, { recursive: true, force: true });
});

describe('split effective on the morning of the scan', () => {
  it('runs without any live channel, whatever the local .env holds', () => {
    assert.deepEqual(config.notify, {
      discordWebhookUrl: null,
      telegramBotToken: null,
      telegramChatId: null,
    });
    assert.equal(config.tradingView.enabled, false);
  });

  it('puts the levels on the new scale, from the network and from a warm cache', async () => {
    const urls = stubNetwork();
    const evening = await loadSplitIndex(START_DAY, TRADING_DAY);
    const before = await loadAdjustedSeries(['TEST'], TRADING_DAY, START_DAY, evening);
    assert.equal(before.get('TEST')?.at(-1)?.close, 1000);

    const barCalls = urls.length;
    const morning = await loadSplitIndex(START_DAY, SCAN_DAY);
    const after = await loadAdjustedSeries(['TEST'], TRADING_DAY, START_DAY, morning);
    assert.equal(urls.length, barCalls + 1, 'the cached bars must be reused');
    assert.equal(after.get('TEST')?.at(-1)?.close, 100);
    assert.equal(after.get('TEST')?.at(-1)?.volume, 10_000_000);

    await fs.rm(config.paths.eodCache, { recursive: true });
    const cold = await loadAdjustedSeries(['TEST'], TRADING_DAY, START_DAY, morning);
    assert.deepEqual(cold.get('TEST'), after.get('TEST'));
  });

  it('asks for events up to today when live, up to the replayed day otherwise', async () => {
    mock.timers.enable({ apis: ['Date'], now: Date.parse(`${SCAN_DAY}T13:05:00Z`) });
    const urls = stubNetwork();
    const client = alpaca as unknown as Record<'getAssets' | 'getCalendar', () => Promise<unknown>>;
    mock.method(client, 'getAssets', async () => [
      { symbol: 'TEST', name: 'Test Inc', exchange: 'NASDAQ', tradable: true, attributes: [] },
    ]);
    mock.method(client, 'getCalendar', async () => [{ date: TRADING_DAY }, { date: SCAN_DAY }]);

    const live = await runSwingScan();
    await runSwingScan(TRADING_DAY);

    assert.equal(live.tradingDay, TRADING_DAY);
    const ends = urls
      .filter(url => url.pathname.endsWith('/corporate-actions'))
      .map(url => url.searchParams.get('end'));
    assert.deepEqual(ends, [SCAN_DAY, TRADING_DAY]);
  });
});
