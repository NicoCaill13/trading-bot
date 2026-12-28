import { rescalePrice, type SplitIndex } from './corporateActions';
import { readJson, writeJsonAtomic } from './jsonStore';
import { createLogger } from './logger';
import { judgeCardQuote, parseSymbolQuoteBatch, type QuoteRejection } from './quoteGate';
import { McpStreamableHttpSession } from './tradingView/mcpSession';
import {
  TOKEN_EXPIRY_BUFFER_MS,
  parseOAuthCredentials,
  refreshOAuthCredentials,
  type FetchLike,
} from './tradingView/oauth';
import { buildLevelsPineScript, computePineHash } from './tradingView/pine';
import { parseSyncState, type TradingViewSyncState } from './tradingView/state';
import {
  isTradingBucketCard,
  parseWatchlistSymbols,
  planWatchlistDiff,
  toTradingViewSymbol,
  type WatchlistDiffPlan,
} from './tradingView/watchlist';
import type { Logger, StudyCard, SwingStudyReport } from './types';
import { estCalendarDayKey, toESTDate, toErrorMessage } from './utils';

const defaultLog = createLogger('TV_SYNC');

export interface TradingViewSyncConfig {
  enabled: boolean;
  mcpUrl: string;
  oauthIssuer: string;
  trendWatchlistId: string | null;
  tradingWatchlistId: string | null;
  pineScriptId: string | null;
  oauthPath: string;
  statePath: string;
  clearWhenEmpty: boolean;
  requestTimeoutMs: number;
}

export interface TradingViewSyncSummary {
  attempted: boolean;
  toolCallsUsed: number;
  addedSymbols: string[];
  removedSymbols: string[];
  pineUpdated: boolean;
  skippedUnchanged: boolean;
  error: string | null;
}

export interface TradingViewSyncDeps {
  fetchFn?: FetchLike;
  nowMs?: () => number;
  log?: Logger;
}

interface BucketWorkItem {
  key: 'trend' | 'trading';
  watchlistId: string;
  desired: string[];
  diff: WatchlistDiffPlan;
  currentSymbols: string[];
}

/**
 * Synchronizes the published study report to TradingView (dual custom watchlists
 * `Trending IA` + `Trading IA` and single Pine v6 overlay script).
 *
 * Each run reads the live lists (one call per list). Symbols present on TradingView
 * but absent from today's cards are removed, so the lists stay aligned with the
 * Pine table. The local state file only remembers the last pine hash.
 *
 * Never throws: any OAuth, network, or quota error is captured in `summary.error`
 * so the primary Alpaca scan and notifications remain unaffected.
 */
export async function syncTradingViewStudyList(
  report: SwingStudyReport,
  cfg: TradingViewSyncConfig,
  deps: TradingViewSyncDeps = {},
): Promise<TradingViewSyncSummary> {
  const log = deps.log ?? defaultLog;
  const fetchFn: FetchLike = deps.fetchFn ?? globalThis.fetch.bind(globalThis);
  const nowMs = deps.nowMs ?? Date.now;

  if (!cfg.enabled) {
    return {
      attempted: false,
      toolCallsUsed: 0,
      addedSymbols: [],
      removedSymbols: [],
      pineUpdated: false,
      skippedUnchanged: false,
      error: null,
    };
  }

  if ((!cfg.trendWatchlistId && !cfg.tradingWatchlistId) || !cfg.pineScriptId) {
    const error =
      'TV_TREND_WATCHLIST_ID (or TV_TRADING_WATCHLIST_ID) and TV_PINE_SCRIPT_ID must be set when TV_SYNC_ENABLED=true';
    log.warn(error);
    return {
      attempted: true,
      toolCallsUsed: 0,
      addedSymbols: [],
      removedSymbols: [],
      pineUpdated: false,
      skippedUnchanged: false,
      error,
    };
  }

  let toolCallsUsed = 0;
  const addedSymbols: string[] = [];
  const removedSymbols: string[] = [];
  let pineUpdated = false;

  const rawPrevState = await readJson(cfg.statePath);
  const prevState = parseSyncState(rawPrevState);
  const prevPineHash =
    prevState !== null && prevState.pineScriptId === cfg.pineScriptId
      ? prevState.pineHash
      : '';

  const splitLists =
    cfg.trendWatchlistId !== null &&
    cfg.tradingWatchlistId !== null &&
    cfg.trendWatchlistId !== cfg.tradingWatchlistId;

  const emptyDiff = (): WatchlistDiffPlan => ({ toRemove: [], toAdd: [], nextSymbols: [] });
  const buckets: BucketWorkItem[] = [];
  if (splitLists && cfg.trendWatchlistId !== null && cfg.tradingWatchlistId !== null) {
    buckets.push({
      key: 'trend',
      watchlistId: cfg.trendWatchlistId,
      desired: report.cards
        .filter(card => !isTradingBucketCard(card))
        .map(card => toTradingViewSymbol(card.exchange, card.symbol)),
      diff: emptyDiff(),
      currentSymbols: [],
    });
    buckets.push({
      key: 'trading',
      watchlistId: cfg.tradingWatchlistId,
      desired: report.cards
        .filter(card => isTradingBucketCard(card))
        .map(card => toTradingViewSymbol(card.exchange, card.symbol)),
      diff: emptyDiff(),
      currentSymbols: [],
    });
  } else if (cfg.trendWatchlistId !== null) {
    buckets.push({
      key: 'trend',
      watchlistId: cfg.trendWatchlistId,
      desired: report.cards.map(card => toTradingViewSymbol(card.exchange, card.symbol)),
      diff: emptyDiff(),
      currentSymbols: [],
    });
  } else if (cfg.tradingWatchlistId !== null) {
    buckets.push({
      key: 'trading',
      watchlistId: cfg.tradingWatchlistId,
      desired: report.cards
        .filter(card => isTradingBucketCard(card))
        .map(card => toTradingViewSymbol(card.exchange, card.symbol)),
      diff: emptyDiff(),
      currentSymbols: [],
    });
  }

  const pineCode = buildLevelsPineScript(report.cards);
  const nextPineHash = computePineHash(pineCode);
  const shouldUpdatePine =
    nextPineHash !== prevPineHash &&
    (report.cards.length > 0 || (cfg.clearWhenEmpty && prevPineHash !== ''));

  let currentPineHash = prevPineHash;
  const buildStateSnapshot = (useFinalTargets: boolean): TradingViewSyncState => {
    const trendItem = buckets.find(b => b.key === 'trend');
    const tradingItem = buckets.find(b => b.key === 'trading');
    return {
      trend:
        trendItem !== undefined
          ? {
              watchlistId: trendItem.watchlistId,
              symbols: useFinalTargets ? trendItem.diff.nextSymbols : trendItem.currentSymbols,
            }
          : prevState?.trend ?? null,
      trading:
        tradingItem !== undefined
          ? {
              watchlistId: tradingItem.watchlistId,
              symbols: useFinalTargets ? tradingItem.diff.nextSymbols : tradingItem.currentSymbols,
            }
          : prevState?.trading ?? null,
      pineScriptId: cfg.pineScriptId!,
      pineHash: currentPineHash,
      lastSyncedTradingDay: report.tradingDay,
      updatedAt: new Date(nowMs()).toISOString(),
      publishedStops: report.cards.map(card => ({
        symbol: toTradingViewSymbol(card.exchange, card.symbol),
        stop: card.stop,
      })),
    };
  };

  try {
    const rawCreds = await readJson(cfg.oauthPath);
    let creds = parseOAuthCredentials(rawCreds);
    if (creds === null) {
      throw new Error(
        `Missing or invalid OAuth file at ${cfg.oauthPath} — run "npm run tv:auth" first`,
      );
    }

    if (nowMs() + TOKEN_EXPIRY_BUFFER_MS >= creds.expiresAtMs) {
      log.info('Refreshing expired TradingView OAuth access token');
      creds = await refreshOAuthCredentials(
        creds,
        cfg.oauthPath,
        fetchFn,
        nowMs,
        cfg.requestTimeoutMs,
      );
    }

    const session = new McpStreamableHttpSession(
      cfg.mcpUrl,
      creds,
      cfg.oauthPath,
      fetchFn,
      nowMs,
      cfg.requestTimeoutMs,
      log,
    );

    for (const bucket of buckets) {
      const listed = await session.callTool('mcp-watchlist-get-watchlist', {
        watchlist_id: bucket.watchlistId,
      });
      toolCallsUsed++;
      const liveSymbols = parseWatchlistSymbols(listed);
      bucket.currentSymbols = liveSymbols;
      bucket.diff = planWatchlistDiff(liveSymbols, bucket.desired, cfg.clearWhenEmpty);
    }

    const anyWatchlistWork = buckets.some(
      b => b.diff.toRemove.length > 0 || b.diff.toAdd.length > 0,
    );
    if (!anyWatchlistWork && !shouldUpdatePine) {
      await writeJsonAtomic(cfg.statePath, buildStateSnapshot(true), { pretty: true });
      log.info(
        `TradingView already in sync for ${report.tradingDay} ` +
        `(${toolCallsUsed} MCP read(s), no list or script change)`,
      );
      return {
        attempted: true,
        toolCallsUsed,
        addedSymbols,
        removedSymbols,
        pineUpdated: false,
        skippedUnchanged: true,
        error: null,
      };
    }

    for (const bucket of buckets) {
      if (bucket.diff.toRemove.length > 0) {
        await session.callTool('mcp-watchlist-remove-from-watchlist', {
          watchlist_id: bucket.watchlistId,
          symbols: bucket.diff.toRemove,
        });
        toolCallsUsed++;
        removedSymbols.push(...bucket.diff.toRemove);
        const removedSet = new Set(bucket.diff.toRemove);
        bucket.currentSymbols = bucket.currentSymbols.filter(sym => !removedSet.has(sym));
      }

      if (bucket.diff.toAdd.length > 0) {
        await session.callTool('mcp-watchlist-add-to-watchlist', {
          watchlist_id: bucket.watchlistId,
          symbols: bucket.diff.toAdd,
        });
        toolCallsUsed++;
        addedSymbols.push(...bucket.diff.toAdd);
        for (const sym of bucket.diff.toAdd) {
          if (!bucket.currentSymbols.includes(sym)) bucket.currentSymbols.push(sym);
        }
      }
    }

    if (shouldUpdatePine) {
      await session.callTool('mcp-tv-update-pine-script', {
        script_id: cfg.pineScriptId,
        code: pineCode,
      });
      toolCallsUsed++;
      pineUpdated = true;
      currentPineHash = nextPineHash;
    }

    await writeJsonAtomic(cfg.statePath, buildStateSnapshot(true), { pretty: true });

    log.info(
      `Synced ${report.tradingDay} to TradingView in ${toolCallsUsed} MCP call(s) ` +
      `(added ${addedSymbols.length}, removed ${removedSymbols.length}, pineUpdated=${pineUpdated})`,
    );

    return {
      attempted: true,
      toolCallsUsed,
      addedSymbols,
      removedSymbols,
      pineUpdated,
      skippedUnchanged: false,
      error: null,
    };
  } catch (err) {
    if (toolCallsUsed > 0) {
      await writeJsonAtomic(cfg.statePath, buildStateSnapshot(false), { pretty: true }).catch(
        () => undefined,
      );
    }

    const error = toErrorMessage(err);
    log.warn(`TradingView sync failed after ${toolCallsUsed} call(s): ${error}`);
    return {
      attempted: true,
      toolCallsUsed,
      addedSymbols,
      removedSymbols,
      pineUpdated,
      skippedUnchanged: false,
      error,
    };
  }
}

/** NY day a state file was written on, which is the price scale of its levels. */
function nyDayOf(isoInstant: string): string | null {
  const parsed = new Date(isoInstant);
  return Number.isNaN(parsed.getTime()) ? null : estCalendarDayKey(toESTDate(parsed));
}

const QUOTE_COLUMNS = ['close', 'low', 'premarket_close'];

/**
 * One MCP batch on the cards about to be published. A quote that is already
 * through the stop, or through the stop stored at the previous sync, drops
 * the card. A failed call keeps every card.
 */
export async function reviewPublishedCards(
  cards: readonly StudyCard[],
  cfg: TradingViewSyncConfig,
  maxExtensionPct: number,
  splits: Pick<SplitIndex, 'getSplits'>,
  deps: TradingViewSyncDeps = {},
): Promise<{ cards: StudyCard[]; rejected: QuoteRejection[]; error: string | null }> {
  const keptAll = cards.slice();
  if (!cfg.enabled || cards.length === 0) {
    return { cards: keptAll, rejected: [], error: null };
  }

  const log = deps.log ?? defaultLog;
  const fetchFn: FetchLike = deps.fetchFn ?? globalThis.fetch.bind(globalThis);
  const nowMs = deps.nowMs ?? Date.now;

  try {
    const previous = parseSyncState(await readJson(cfg.statePath));
    const previousStops = new Map(
      (previous?.publishedStops ?? []).map(item => [item.symbol, item.stop]),
    );
    const previousDay = nyDayOf(previous?.updatedAt ?? '') ?? previous?.lastSyncedTradingDay ?? '';

    const rawCreds = await readJson(cfg.oauthPath);
    let creds = parseOAuthCredentials(rawCreds);
    if (creds === null) {
      throw new Error(
        `Missing or invalid OAuth file at ${cfg.oauthPath} — run "npm run tv:auth" first`,
      );
    }
    if (nowMs() + TOKEN_EXPIRY_BUFFER_MS >= creds.expiresAtMs) {
      creds = await refreshOAuthCredentials(
        creds,
        cfg.oauthPath,
        fetchFn,
        nowMs,
        cfg.requestTimeoutMs,
      );
    }

    const session = new McpStreamableHttpSession(
      cfg.mcpUrl,
      creds,
      cfg.oauthPath,
      fetchFn,
      nowMs,
      cfg.requestTimeoutMs,
      log,
    );
    const text = await session.callTool('mcp-tv-get-symbol-data-batch', {
      symbols: cards.map(card => toTradingViewSymbol(card.exchange, card.symbol)),
      columns: QUOTE_COLUMNS,
    });
    const quotes = parseSymbolQuoteBatch(text);

    const kept: StudyCard[] = [];
    const rejected: QuoteRejection[] = [];
    for (const card of cards) {
      const symbol = toTradingViewSymbol(card.exchange, card.symbol);
      const previousStop = previousStops.get(symbol);
      const reason = judgeCardQuote(
        card,
        quotes.get(symbol),
        previousStop === undefined
          ? null
          : rescalePrice(previousStop, previousDay, splits.getSplits(card.symbol)),
        maxExtensionPct,
      );
      if (reason === null) kept.push(card);
      else rejected.push({ symbol: card.symbol, reason });
    }
    return { cards: kept, rejected, error: null };
  } catch (err) {
    const error = toErrorMessage(err);
    log.warn(`Quote gate skipped: ${error}`);
    return { cards: keptAll, rejected: [], error };
  }
}
