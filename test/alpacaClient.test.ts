import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import alpaca from '../src/alpacaClient';
import config from '../src/config';

function stubFetch(respond: () => Response): { url: URL; init: RequestInit | undefined }[] {
  const calls: { url: URL; init: RequestInit | undefined }[] = [];
  mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), init });
    return respond();
  });
  return calls;
}

afterEach(() => mock.restoreAll());

describe('alpaca client', () => {
  it('sends an authenticated, time-limited GET to the calendar', async () => {
    const calls = stubFetch(() => Response.json([{ date: '2026-12-01' }]));
    const days = await alpaca.getCalendar({ start: '2026-12-01', end: '2026-12-01' });

    assert.deepEqual(days, [{ date: '2026-12-01' }]);
    assert.equal(
      calls[0]?.url.href,
      `${config.alpaca.baseUrl}/v2/calendar?start=2026-12-01&end=2026-12-01`,
    );
    const headers = new Headers(calls[0]?.init?.headers);
    assert.equal(headers.get('APCA-API-KEY-ID'), config.alpaca.keyId);
    assert.equal(headers.get('APCA-API-SECRET-KEY'), config.alpaca.secretKey);
    assert.ok(calls[0]?.init?.signal instanceof AbortSignal);
  });

  it('asks for the requested asset class', async () => {
    const calls = stubFetch(() => Response.json([]));
    await alpaca.getAssets({ status: 'active', asset_class: 'us_equity' });
    assert.equal(
      calls[0]?.url.href,
      `${config.alpaca.baseUrl}/v2/assets?status=active&asset_class=us_equity`,
    );
  });

  it('retries a server error', async () => {
    const answers = [
      new Response('', { status: 503, headers: { 'retry-after': '0.01' } }),
      Response.json([]),
    ];
    const calls = stubFetch(() => answers.shift() as Response);
    assert.deepEqual(await alpaca.getCalendar({ start: '2026-12-01', end: '2026-12-01' }), []);
    assert.equal(calls.length, 2);
  });

  it('throws on a refused key and on an unreadable body', async () => {
    stubFetch(() => new Response('forbidden', { status: 403 }));
    await assert.rejects(alpaca.getCalendar({ start: 'a', end: 'b' }), /HTTP 403/);
    mock.restoreAll();
    stubFetch(() => Response.json({ message: 'maintenance' }));
    await assert.rejects(alpaca.getCalendar({ start: 'a', end: 'b' }), /Unreadable/);
  });
});
