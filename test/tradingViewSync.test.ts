import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  parseMcpHttpBody,
} from '../src/tradingView/mcpSession';
import {
  writeSecretJsonAtomic,
  type FetchLike,
  type TradingViewOAuthCredentials,
} from '../src/tradingView/oauth';
import {
  buildLevelsPineScript,
  computePineHash,
} from '../src/tradingView/pine';
import {
  parseWatchlistSymbols,
  planWatchlistDiff,
  toTradingViewSymbol,
} from '../src/tradingView/watchlist';
import {
  reviewPublishedCards,
  syncTradingViewStudyList,
  type TradingViewSyncConfig,
} from '../src/tradingViewSync';
import type { Logger, StudyCard, SwingStudyReport } from '../src/types';

const silentLog: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function makeCard(overrides: Partial<StudyCard> = {}): StudyCard {
  return {
    symbol: 'BOX',
    exchange: 'NYSE',
    track: 'TREND',
    pattern: 'ETEI',
    state: 'FRESH_BREAKOUT',
    close: 45.67,
    pivot: 44.885,
    stop: 42.28,
    riskPct: 0.0742,
    entry: 45.67,
    target2r: 52.45,
    dollarVolume: 50_000_000,
    rsRating: 94,
    adrPct: 3.25,
    rvol: 2.21,
    distanceFromHigh52wPct: 0.04,
    mm7Daily: null,
    mm20Daily: null,
    weeklyBollingerLower: null,
    ema10: 44.94,
    ema20: 43.99,
    sma50: 40.28,
    weeklyStage: 'STAGE_2',
    sma10w: 41.9,
    sma30w: 33.84,
    sma40w: 31.44,
    weeklyMaAligned: true,
    tightWeeksCount: 1,
    weeklySupport: 44.885,
    weeklyResistance: null,
    weeklyBlueSky: true,
    roomToResistanceR: null,
    thesis: 'Inverse head and shoulders',
    catalystHeadline: null,
    tradingViewUrl: 'https://www.tradingview.com/chart/?symbol=NYSE:BOX',
    ...overrides,
  };
}

function makeReport(cards: StudyCard[], tradingDay = '2026-12-01'): SwingStudyReport {
  return {
    generatedAt: '2026-12-02T10:00:00.000Z',
    tradingDay,
    benchmarkReturn: 0.01,
    universeSize: 6600,
    liquidFiltered: 1900,
    symbols: cards.map(card => ({ symbol: card.symbol, origin: 'V1_CORE' })),
    regimes: [],
    combinedStatus: 'CORRECTION',
    recommendedExposurePct: 0,
    funnel: {
      universe: 6600,
      liquid: 1900,
      adrPass: 1100,
      templatePass: 160,
      weeklyTrendPass: 160,
      chartSetups: 20,
      episodicCandidates: 0,
      episodicPass: 0,
      elasticCandidates: 0,
      elasticPass: 0,
      rejectedOverheadSupply: 10,
      rejectedWideRisk: 9,
      published: cards.length,
    },
    cards,
  };
}

describe('TradingView symbol & Pine v6 generation', () => {
  it('qualifies NYSE and NASDAQ symbols consistently', () => {
    assert.equal(toTradingViewSymbol('nyse', 'box'), 'NYSE:BOX');
    assert.equal(toTradingViewSymbol('NASDAQ', 'crox'), 'NASDAQ:CROX');
  });

  it('generates clean Trend and Elastic branches without duplicate lines', () => {
    const box = makeCard();
    const crox = makeCard({
      symbol: 'CROX',
      exchange: 'NASDAQ',
      state: 'FORMING_AT_PIVOT',
      entry: 162.61,
      pivot: 162.61,
      stop: 153.915,
      target2r: 180.0,
      weeklySupport: 140.85,
      weeklyResistance: 195.5,
      weeklyBlueSky: false,
    });
    const be = makeCard({
      symbol: 'BE',
      exchange: 'NYSE',
      track: 'ELASTIC_BOUNCE',
      pattern: 'ELASTIC_BOUNCE',
      entry: 163.02,
      pivot: 161.5,
      stop: 153.11,
      target2r: 180.5,
      sma5Daily: 180.5,
      weeklyBollingerLower: 137.16,
      weeklySupport: null,
      weeklyResistance: 210.0,
      weeklyBlueSky: false,
    });

    const code = buildLevelsPineScript([box, crox, be]);
    assert.match(code, /^\/\/@version=6/m);
    assert.match(
      code,
      /request\.currency_rate\(currency\.USD, syminfo\.currency, ignore_invalid_currency=true\)/,
    );
    assert.match(code, /string rawSpec = switch syminfo\.ticker/);
    assert.doesNotMatch(code, /if syminfo\.ticker ==/);

    assert.match(
      code,
      /"BOX" => "44\.89\|teal\|Pivot \/ Support W;42\.28\|red\|Invalidation"/,
    );
    assert.match(
      code,
      /"CROX" => "162\.61\|teal\|Pivot;140\.85\|green\|Support W;195\.5\|purple\|Resistance W;153\.92\|red\|Invalidation"/,
    );
    assert.match(
      code,
      /"BE" => "161\.5\|teal\|Cloture reperee;137\.16\|green\|Support BB W;210\|purple\|Resistance W;153\.11\|red\|Invalidation;180\.5\|orange\|MM5"/,
    );
    assert.doesNotMatch(code, /entree|sortie|\b[23]R\b|"Stop/i);

    const emptyCode = buildLevelsPineScript([]);
    assert.match(emptyCode, /^string rawSpec = ""$/m);
    assert.doesNotMatch(emptyCode, /switch syminfo\.ticker/);
    assert.match(emptyCode, /plot\(na, title="", display=display\.none\)/);

    assert.equal(computePineHash(code), computePineHash(buildLevelsPineScript([box, crox, be])));
  });
});

describe('planWatchlistDiff', () => {
  it('computes minimal batched removals and additions', () => {
    const diff = planWatchlistDiff(
      ['NYSE:BOX', 'NASDAQ:LTH'],
      ['NYSE:BOX', 'NASDAQ:CROX', 'NASDAQ:CROX'],
      true,
    );
    assert.deepEqual(diff.toRemove, ['NASDAQ:LTH']);
    assert.deepEqual(diff.toAdd, ['NASDAQ:CROX']);
    assert.deepEqual(diff.nextSymbols, ['NYSE:BOX', 'NASDAQ:CROX']);
  });

  it('preserves existing watchlist when desired is empty and clearWhenEmpty=false', () => {
    const diff = planWatchlistDiff(['NYSE:BOX'], [], false);
    assert.deepEqual(diff.toRemove, []);
    assert.deepEqual(diff.toAdd, []);
    assert.deepEqual(diff.nextSymbols, ['NYSE:BOX']);
  });
});

describe('parseMcpHttpBody', () => {
  it('parses SSE event streams matching request id', () => {
    const sse = [
      'event: message',
      'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}',
      '',
      'event: message',
      'data: {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"ok"}]}}',
      '',
    ].join('\n');

    const rpc = parseMcpHttpBody(sse, 'text/event-stream; charset=utf-8', 2);
    assert.equal(rpc.id, 2);
  });
});

describe('parseWatchlistSymbols', () => {
  it('reads string symbols and ignores the trailing quota note', () => {
    const text = [
      '{"symbols":["NYSE:BOX","NASDAQ:NTSK","NASDAQ:NTSK"]}',
      'Note: quota',
    ].join('\n');
    assert.deepEqual(parseWatchlistSymbols(text), ['NYSE:BOX', 'NASDAQ:NTSK']);
  });

  it('reads object symbols', () => {
    const text = JSON.stringify({
      companies: [{ symbol: 'NASDAQ:ENPH' }, { pro_symbol: 'nyse:dk' }],
    });
    assert.deepEqual(parseWatchlistSymbols(text), ['NASDAQ:ENPH', 'NYSE:DK']);
  });

  it('accepts an explicit empty list', () => {
    assert.deepEqual(parseWatchlistSymbols('{"symbols":[]}'), []);
  });

  it('reads symbols nested under the watchlist object', () => {
    const text = JSON.stringify({
      watchlist: {
        id: 358212571,
        name: 'Trending IA',
        symbols: ['NASDAQ:PLUS', 'NYSE:IOT'],
      },
    });
    assert.deepEqual(parseWatchlistSymbols(text), ['NASDAQ:PLUS', 'NYSE:IOT']);
  });

  it('refuses a payload that cannot prove the list contents', () => {
    assert.throws(() => parseWatchlistSymbols('{"name":"Trending IA"}'), /refusing to clear/);
    assert.throws(() => parseWatchlistSymbols('not-json'), /not JSON/);
  });
});

describe('syncTradingViewStudyList', () => {
  async function makeTempEnv(): Promise<{
    dir: string;
    cfg: TradingViewSyncConfig;
    creds: TradingViewOAuthCredentials;
  }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-sync-test-'));
    const oauthPath = path.join(dir, 'tv-oauth.json');
    const statePath = path.join(dir, 'tv-state.json');
    const creds: TradingViewOAuthCredentials = {
      issuer: 'https://www.tradingview.com',
      mcpUrl: 'https://mcp.tradingview.com/mcp',
      clientId: 'client-123',
      accessToken: 'token-valid',
      refreshToken: 'refresh-initial',
      expiresAtMs: 2_000_000_000_000,
      updatedAt: '2026-12-02T10:00:00.000Z',
    };
    await writeSecretJsonAtomic(oauthPath, creds);

    const cfg: TradingViewSyncConfig = {
      enabled: true,
      mcpUrl: 'https://mcp.tradingview.com/mcp',
      oauthIssuer: 'https://www.tradingview.com',
      trendWatchlistId: '358212571',
      tradingWatchlistId: '358216488',
      pineScriptId: 'USER;67f7a0e632af439486dabfdb9bf2a352',
      oauthPath,
      statePath,
      clearWhenEmpty: true,
      requestTimeoutMs: 5000,
    };

    return { dir, cfg, creds };
  }

  it('compares the stop of the previous sync on the scale left by a later split', async () => {
    const { dir, cfg } = await makeTempEnv();
    const quote = { 'NYSE:BOX': { close: 45.67, low: 43, premarket_close: null } };
    const fetchFn: FetchLike = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string };
      if (payload.method === 'notifications/initialized') return new Response('', { status: 202 });
      const result = payload.method === 'initialize'
        ? { protocolVersion: '2025-03-26', capabilities: {} }
        : { content: [{ type: 'text', text: JSON.stringify({ success: true, data: quote }) }] };
      return Response.json({ jsonrpc: '2.0', id: payload.id, result });
    };
    const review = (exDate: string) => reviewPublishedCards(
      [makeCard()],
      cfg,
      0.05,
      { getSplits: symbol => (symbol === 'BOX' ? [{ symbol, exDate, ratio: 10 }] : []) },
      { fetchFn, nowMs: () => 1_700_000_000_000, log: silentLog },
    );

    try {
      await fs.writeFile(cfg.statePath, JSON.stringify({
        pineScriptId: cfg.pineScriptId,
        pineHash: 'hash',
        lastSyncedTradingDay: '2026-11-27',
        updatedAt: '2026-11-30T13:05:00.000Z',
        publishedStops: [{ symbol: 'NYSE:BOX', stop: 420 }],
      }));

      const afterSplit = await review('2026-12-01');
      assert.equal(afterSplit.error, null);
      assert.equal(afterSplit.cards.length, 1);

      const alreadyApplied = await review('2026-11-30');
      assert.equal(alreadyApplied.error, null);
      assert.match(alreadyApplied.rejected[0]?.reason ?? '', /previous invalidation 420.00/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('removes live symbols that are no longer published and only re-reads on the next scan', async () => {
    const { dir, cfg } = await makeTempEnv();
    const lists = new Map<string, string[]>([
      ['358212571', ['NYSE:BOX', 'NASDAQ:NTSK']],
      ['358216488', ['NASDAQ:ENPH', 'NASDAQ:GDS']],
    ]);
    const rpcCalls: Array<{ method: string; toolName?: string; args?: Record<string, unknown> }> = [];

    const fetchFn: FetchLike = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      rpcCalls.push({
        method: payload.method,
        toolName: payload.params?.name,
        args: payload.params?.arguments,
      });

      if (payload.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: payload.id,
            result: { protocolVersion: '2025-03-26', capabilities: {} },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'mcp-session-id': 'sess-abc',
            },
          },
        );
      }

      if (payload.method === 'notifications/initialized') {
        return new Response('', { status: 202 });
      }

      const toolName = payload.params?.name ?? '';
      const args = payload.params?.arguments ?? {};
      const watchlistId = String(args.watchlist_id ?? '');
      let text = 'ok';
      if (toolName === 'mcp-watchlist-get-watchlist') {
        text = JSON.stringify({ symbols: lists.get(watchlistId) ?? [] });
      } else if (toolName === 'mcp-watchlist-remove-from-watchlist') {
        const removing = new Set((args.symbols as string[]) ?? []);
        lists.set(
          watchlistId,
          (lists.get(watchlistId) ?? []).filter(symbol => !removing.has(symbol)),
        );
      } else if (toolName === 'mcp-watchlist-add-to-watchlist') {
        const current = lists.get(watchlistId) ?? [];
        for (const symbol of (args.symbols as string[]) ?? []) {
          if (!current.includes(symbol)) current.push(symbol);
        }
        lists.set(watchlistId, current);
      }

      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: payload.id,
          result: { content: [{ type: 'text', text }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    try {
      const elasticCard = makeCard({
        symbol: 'ENPH',
        exchange: 'NASDAQ',
        track: 'ELASTIC_BOUNCE',
        pattern: 'ELASTIC_BOUNCE',
      });
      const report = makeReport([makeCard(), elasticCard]);
      const first = await syncTradingViewStudyList(report, cfg, {
        fetchFn,
        nowMs: () => 1_700_000_000_000,
        log: silentLog,
      });
      assert.equal(first.error, null);
      assert.equal(first.toolCallsUsed, 5);
      assert.deepEqual(first.addedSymbols, []);
      assert.deepEqual(first.removedSymbols, ['NASDAQ:NTSK', 'NASDAQ:GDS']);
      assert.equal(first.pineUpdated, true);

      const toolInvocations = rpcCalls.filter(c => c.method === 'tools/call');
      assert.deepEqual(
        toolInvocations.map(call => call.toolName),
        [
          'mcp-watchlist-get-watchlist',
          'mcp-watchlist-get-watchlist',
          'mcp-watchlist-remove-from-watchlist',
          'mcp-watchlist-remove-from-watchlist',
          'mcp-tv-update-pine-script',
        ],
      );
      assert.deepEqual(toolInvocations[2].args?.symbols, ['NASDAQ:NTSK']);
      assert.equal(toolInvocations[2].args?.watchlist_id, '358212571');
      assert.deepEqual(toolInvocations[3].args?.symbols, ['NASDAQ:GDS']);
      assert.equal(toolInvocations[3].args?.watchlist_id, '358216488');

      const callsBeforeRepeat = toolInvocations.length;
      const second = await syncTradingViewStudyList(report, cfg, {
        fetchFn,
        nowMs: () => 1_700_000_010_000,
        log: silentLog,
      });
      assert.equal(second.error, null);
      assert.equal(second.toolCallsUsed, 2);
      assert.equal(second.skippedUnchanged, true);
      assert.equal(second.removedSymbols.length, 0);
      const repeatTools = rpcCalls
        .filter(c => c.method === 'tools/call')
        .slice(callsBeforeRepeat);
      assert.deepEqual(
        repeatTools.map(call => call.toolName),
        ['mcp-watchlist-get-watchlist', 'mcp-watchlist-get-watchlist'],
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('refreshes expired OAuth token with mode 0600 and isolates API errors', async () => {
    const { dir, cfg, creds } = await makeTempEnv();
    await writeSecretJsonAtomic(cfg.oauthPath, {
      ...creds,
      expiresAtMs: 1_000,
    });

    let refreshCalled = false;
    const fetchFn: FetchLike = async (url, init) => {
      if (url.endsWith('/mcp/oauth/token')) {
        refreshCalled = true;
        return new Response(
          JSON.stringify({
            access_token: 'fresh-access',
            refresh_token: 'fresh-refresh',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number;
        method: string;
      };
      if (payload.method === 'initialize') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: {} }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (payload.method === 'notifications/initialized') {
        return new Response('', { status: 202 });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: payload.id,
          result: {
            content: [
              {
                type: 'text',
                text: 'watchlists api: 404: No SymbolsList matches the given query.',
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    try {
      const summary = await syncTradingViewStudyList(makeReport([makeCard()]), cfg, {
        fetchFn,
        nowMs: () => 1_700_000_000_000,
        log: silentLog,
      });
      assert.equal(refreshCalled, true);
      assert.ok(summary.error !== null && summary.error.includes('404'));

      const stat = await fs.stat(cfg.oauthPath);
      assert.equal(stat.mode & 0o777, 0o600);
      const saved = JSON.parse(await fs.readFile(cfg.oauthPath, 'utf8')) as {
        accessToken: string;
        refreshToken: string;
      };
      assert.equal(saved.accessToken, 'fresh-access');
      assert.equal(saved.refreshToken, 'fresh-refresh');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
