import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildLevelsPineScript,
  computePineHash,
  parseMcpHttpBody,
  planWatchlistDiff,
  syncTradingViewStudyList,
  toTradingViewSymbol,
  writeSecretJsonAtomic,
  type FetchLike,
  type TradingViewOAuthCredentials,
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
    grade: 'A',
    masterScore: 72,
    close: 45.67,
    pivot: 44.885,
    stop: 42.28,
    riskPct: 0.0742,
    entry: 45.67,
    target2r: 52.45,
    target3r: 55.84,
    referenceQty: 294,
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
      target3r: 188.695,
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
      target3r: 205.0,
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
      /"BOX" => "45\.67\|teal\|Entree;44\.89\|green\|Support \/ pivot;42\.28\|red\|Stop;52\.45\|orange\|Sortie 2R;55\.84\|orange\|Sortie 3R"/,
    );
    assert.match(
      code,
      /"CROX" => "162\.61\|teal\|Entree \/ pivot;140\.85\|green\|Support W;195\.5\|purple\|Resistance W;153\.92\|red\|Stop;180\|orange\|Sortie 2R;188\.7\|orange\|Sortie 3R"/,
    );
    assert.match(
      code,
      /"BE" => "163\.02\|teal\|Entree;137\.16\|green\|Support BB W;210\|purple\|Resistance W;153\.11\|red\|Stop;180\.5\|orange\|Sortie MM20D;205\|orange\|Sortie Obj 2"/,
    );

    const emptyCode = buildLevelsPineScript([]);
    assert.match(emptyCode, /^string rawSpec = ""$/m);
    assert.doesNotMatch(emptyCode, /switch syminfo\.ticker/);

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

  it('routes Trend and Elastic cards to separate watchlists and uses 0 calls on repeat scan', async () => {
    const { dir, cfg } = await makeTempEnv();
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

      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: payload.id,
          result: {
            content: [
              {
                type: 'text',
                text: '{"symbols":["NYSE:BOX"],"watchlist_id":"358212571"}\nNote: More than half of your daily tool-call quota has been used.',
              },
            ],
          },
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
      assert.equal(first.toolCallsUsed, 3);
      assert.deepEqual(first.addedSymbols, ['NYSE:BOX', 'NASDAQ:ENPH']);
      assert.equal(first.pineUpdated, true);

      const toolInvocations = rpcCalls.filter(c => c.method === 'tools/call');
      assert.equal(toolInvocations.length, 3);
      assert.equal(toolInvocations[0].toolName, 'mcp-watchlist-add-to-watchlist');
      assert.equal(toolInvocations[0].args?.watchlist_id, '358212571');
      assert.deepEqual(toolInvocations[0].args?.symbols, ['NYSE:BOX']);
      assert.equal(toolInvocations[1].toolName, 'mcp-watchlist-add-to-watchlist');
      assert.equal(toolInvocations[1].args?.watchlist_id, '358216488');
      assert.deepEqual(toolInvocations[1].args?.symbols, ['NASDAQ:ENPH']);
      assert.equal(toolInvocations[2].toolName, 'mcp-tv-update-pine-script');

      const totalNetworkBeforeRepeat = rpcCalls.length;
      const second = await syncTradingViewStudyList(report, cfg, {
        fetchFn,
        nowMs: () => 1_700_000_010_000,
        log: silentLog,
      });
      assert.equal(second.error, null);
      assert.equal(second.toolCallsUsed, 0);
      assert.equal(second.skippedUnchanged, true);
      assert.equal(rpcCalls.length, totalNetworkBeforeRepeat);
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
