import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './jsonStore';
import { createLogger } from './logger';
import { judgeCardQuote, parseSymbolQuoteBatch, type QuoteRejection } from './quoteGate';
import type { Logger, StudyCard, SwingStudyReport } from './types';
import { toErrorMessage } from './utils';

const defaultLog = createLogger('TV_SYNC');

const MCP_PROTOCOL_VERSION = '2025-03-26';
const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const PRICE_MERGE_EPSILON = 0.02;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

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

export interface TradingViewOAuthCredentials {
  issuer: string;
  mcpUrl: string;
  clientId: string;
  clientSecret?: string;
  tokenEndpoint?: string;
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  scope?: string;
  updatedAt: string;
}

export interface TradingViewWatchlistBucketState {
  watchlistId: string;
  symbols: string[];
}

export interface PublishedStop {
  symbol: string;
  stop: number;
}

export interface TradingViewSyncState {
  trend: TradingViewWatchlistBucketState | null;
  trading: TradingViewWatchlistBucketState | null;
  pineScriptId: string;
  pineHash: string;
  lastSyncedTradingDay: string;
  updatedAt: string;
  publishedStops: PublishedStop[];
}

export interface WatchlistDiffPlan {
  toRemove: string[];
  toAdd: string[];
  nextSymbols: string[];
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

type PineColorToken = 'teal' | 'green' | 'aqua' | 'purple' | 'red' | 'orange';

interface PineLevel {
  price: number;
  colorToken: PineColorToken;
  label: string;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

interface McpContentItem {
  type?: string;
  text?: string;
}

interface McpCallToolResult {
  content?: McpContentItem[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toTradingViewSymbol(exchange: string, symbol: string): string {
  const venue = exchange.trim().toUpperCase() === 'NYSE' ? 'NYSE' : 'NASDAQ';
  return `${venue}:${symbol.trim().toUpperCase()}`;
}

export function isTradingBucketCard(card: StudyCard): boolean {
  return (
    card.track === 'ELASTIC_BOUNCE' ||
    card.pattern === 'ELASTIC_BOUNCE' ||
    card.pattern === 'EPISODIC_PIVOT' ||
    card.pattern === 'SAME_DAY_BAND'
  );
}

function roundPrice(value: number): number {
  return Math.round(value * 100) / 100;
}

function escapePineString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function sanitizeSpecLabel(raw: string): string {
  return escapePineString(raw.replace(/[;|]/g, ' ').trim());
}

export function computePineHash(code: string): string {
  return crypto.createHash('sha256').update(code, 'utf8').digest('hex');
}

function collectCardLevels(card: StudyCard): PineLevel[] {
  if (card.pattern === 'SAME_DAY_BAND') {
    return [
      { price: roundPrice(card.entry), colorToken: 'teal', label: 'Entree MM20' },
      { price: roundPrice(card.stop), colorToken: 'red', label: 'Stop' },
      { price: roundPrice(card.target2r), colorToken: 'orange', label: 'BB haute' },
    ];
  }

  const levels: PineLevel[] = [];
  const isElastic = card.track === 'ELASTIC_BOUNCE' || card.pattern === 'ELASTIC_BOUNCE';
  const entrySameAsPivot = Math.abs(card.entry - card.pivot) <= PRICE_MERGE_EPSILON;

  if (entrySameAsPivot) {
    levels.push({
      price: roundPrice(card.entry),
      colorToken: 'teal',
      label: isElastic ? 'Entree' : 'Entree / pivot',
    });
    if (isElastic) {
      if (card.weeklyBollingerLower !== null && card.weeklyBollingerLower !== undefined) {
        levels.push({
          price: roundPrice(card.weeklyBollingerLower),
          colorToken: 'green',
          label: 'Support BB W',
        });
      } else if (card.weeklySupport !== null) {
        levels.push({
          price: roundPrice(card.weeklySupport),
          colorToken: 'green',
          label: 'Support W',
        });
      }
    } else if (
      card.weeklySupport !== null &&
      Math.abs(card.weeklySupport - card.entry) > PRICE_MERGE_EPSILON
    ) {
      levels.push({
        price: roundPrice(card.weeklySupport),
        colorToken: 'green',
        label: 'Support W',
      });
    }
  } else {
    levels.push({
      price: roundPrice(card.entry),
      colorToken: 'teal',
      label: 'Entree',
    });
    if (isElastic) {
      if (card.weeklyBollingerLower !== null && card.weeklyBollingerLower !== undefined) {
        levels.push({
          price: roundPrice(card.weeklyBollingerLower),
          colorToken: 'green',
          label: 'Support BB W',
        });
      } else if (card.weeklySupport !== null) {
        levels.push({
          price: roundPrice(card.weeklySupport),
          colorToken: 'green',
          label: 'Support W',
        });
      }
    } else if (
      card.weeklySupport !== null &&
      Math.abs(card.weeklySupport - card.pivot) <= PRICE_MERGE_EPSILON
    ) {
      levels.push({
        price: roundPrice(card.pivot),
        colorToken: 'green',
        label: 'Support / pivot',
      });
    } else {
      levels.push({
        price: roundPrice(card.pivot),
        colorToken: 'aqua',
        label: 'Pivot',
      });
      if (card.weeklySupport !== null) {
        levels.push({
          price: roundPrice(card.weeklySupport),
          colorToken: 'green',
          label: 'Support W',
        });
      }
    }
  }

  if (card.weeklyResistance !== null && (isElastic || !card.weeklyBlueSky)) {
    levels.push({
      price: roundPrice(card.weeklyResistance),
      colorToken: 'purple',
      label: 'Resistance W',
    });
  }

  levels.push({
    price: roundPrice(card.stop),
    colorToken: 'red',
    label: 'Stop',
  });

  if (isElastic) {
    levels.push({
      price: roundPrice(card.target2r),
      colorToken: 'orange',
      label: 'Sortie MM5',
    });
  } else {
    levels.push({
      price: roundPrice(card.target2r),
      colorToken: 'orange',
      label: 'Sortie 2R',
    });
    levels.push({
      price: roundPrice(card.target3r),
      colorToken: 'orange',
      label: 'Sortie 3R',
    });
  }

  return mergeCoincidentLevels(levels);
}

const COLOR_PRIORITY: Record<PineColorToken, number> = {
  red: 6,
  teal: 5,
  orange: 4,
  aqua: 3,
  green: 2,
  purple: 1,
};

function mergeCoincidentLevels(levels: readonly PineLevel[]): PineLevel[] {
  const merged: PineLevel[] = [];
  for (const level of levels) {
    const existing = merged.find(
      item => Math.abs(item.price - level.price) <= PRICE_MERGE_EPSILON,
    );
    if (existing === undefined) {
      merged.push({ ...level });
      continue;
    }
    if (!existing.label.includes(level.label)) {
      existing.label = `${existing.label} / ${level.label}`;
    }
    if (COLOR_PRIORITY[level.colorToken] > COLOR_PRIORITY[existing.colorToken]) {
      existing.colorToken = level.colorToken;
    }
  }
  return merged;
}

function serializeCardLevels(card: StudyCard): string {
  return collectCardLevels(card)
    .map(level => `${level.price}|${level.colorToken}|${sanitizeSpecLabel(level.label)}`)
    .join(';');
}

/**
 * Deterministic Pine v6 overlay source for the published study cards.
 *
 * Levels are stored in a compact 1-line-per-ticker lookup table (`switch`)
 * and converted dynamically from USD to `syminfo.currency` (e.g. EUR when the
 * user switches the chart currency scale). Dynamic timestamps are omitted so
 * identical levels produce an identical SHA-256 hash and consume zero MCP calls.
 */
export function buildLevelsPineScript(cards: readonly StudyCard[]): string {
  const seen = new Set<string>();
  const uniqueCards: StudyCard[] = [];
  for (const card of cards) {
    const key = card.symbol.trim().toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueCards.push(card);
  }

  const specBlock: string[] = [];
  if (uniqueCards.length === 0) {
    specBlock.push('string rawSpec = ""');
  } else {
    specBlock.push('string rawSpec = switch syminfo.ticker');
    for (const card of uniqueCards) {
      const ticker = escapePineString(card.symbol.trim().toUpperCase());
      specBlock.push(`    "${ticker}" => "${serializeCardLevels(card)}"`);
    }
    specBlock.push('    => ""');
  }

  const lines: string[] = [
    '//@version=6',
    'indicator("Niveaux Bot IA", overlay=true, max_lines_count=100, max_labels_count=100)',
    '',
    'float rawFx = request.currency_rate(currency.USD, syminfo.currency, ignore_invalid_currency=true)',
    'float fxRate = na(rawFx) ? 1.0 : rawFx',
    '',
    'var line[] levelLines = array.new_line()',
    'var label[] levelLabels = array.new_label()',
    '',
    'clearLevels() =>',
    '    while array.size(levelLines) > 0',
    '        line.delete(array.pop(levelLines))',
    '    while array.size(levelLabels) > 0',
    '        label.delete(array.pop(levelLabels))',
    '',
    'resolveColor(string token) =>',
    '    switch token',
    '        "teal" => color.teal',
    '        "green" => color.green',
    '        "aqua" => color.aqua',
    '        "purple" => color.purple',
    '        "red" => color.red',
    '        "orange" => color.orange',
    '        => color.gray',
    '',
    'addLevel(float usdPrice, float rate, color col, string title) =>',
    '    float price = usdPrice * rate',
    '    string unit = str.length(syminfo.currency) > 0 ? " " + syminfo.currency : ""',
    '    string txt = title + " " + str.tostring(price, "0.00") + unit',
    '    array.push(levelLines, line.new(bar_index, price, bar_index + 1, price, extend=extend.both, color=col, width=2))',
    '    array.push(levelLabels, label.new(bar_index, price, txt, style=label.style_label_left, color=col, textcolor=color.white, size=size.small))',
    '',
    ...specBlock,
    '',
    'if barstate.islast',
    '    clearLevels()',
    '    if str.length(rawSpec) > 0',
    '        string[] entries = str.split(rawSpec, ";")',
    '        for entry in entries',
    '            string[] parts = str.split(entry, "|")',
    '            if array.size(parts) == 3',
    '                float usdPrice = str.tonumber(array.get(parts, 0))',
    '                color col = resolveColor(array.get(parts, 1))',
    '                string title = array.get(parts, 2)',
    '                if not na(usdPrice)',
    '                    addLevel(usdPrice, fxRate, col, title)',
    '',
    // TradingView rejects a script with no plot/line/label output at compile time.
    // Keep a hidden series so an empty day (no published cards) still compiles.
    'plot(na, title="", display=display.none)',
  ];

  return `${lines.join('\n')}\n`;
}

export function planWatchlistDiff(
  previousSymbols: readonly string[],
  desiredSymbols: readonly string[],
  clearWhenEmpty: boolean,
): WatchlistDiffPlan {
  const dedupDesired: string[] = [];
  const desiredSet = new Set<string>();
  for (const sym of desiredSymbols) {
    if (desiredSet.has(sym)) continue;
    desiredSet.add(sym);
    dedupDesired.push(sym);
  }

  if (dedupDesired.length === 0 && !clearWhenEmpty) {
    return {
      toRemove: [],
      toAdd: [],
      nextSymbols: [...previousSymbols],
    };
  }

  const prevSet = new Set<string>(previousSymbols);
  const toRemove = previousSymbols.filter(sym => !desiredSet.has(sym));
  const toAdd = dedupDesired.filter(sym => !prevSet.has(sym));

  return {
    toRemove,
    toAdd,
    nextSymbols: dedupDesired,
  };
}

export async function writeSecretJsonAtomic(
  filePath: string,
  payload: unknown,
): Promise<void> {
  const resolved = path.resolve(filePath);
  const tempPath = `${resolved}.${process.pid}.tmp`;
  try {
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.chmod(tempPath, 0o600);
    await fs.rename(tempPath, resolved);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

function parseOAuthCredentials(raw: unknown): TradingViewOAuthCredentials | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.issuer !== 'string' ||
    typeof raw.mcpUrl !== 'string' ||
    typeof raw.clientId !== 'string' ||
    typeof raw.accessToken !== 'string' ||
    typeof raw.refreshToken !== 'string' ||
    typeof raw.expiresAtMs !== 'number'
  ) {
    return null;
  }
  return {
    issuer: raw.issuer,
    mcpUrl: raw.mcpUrl,
    clientId: raw.clientId,
    clientSecret: typeof raw.clientSecret === 'string' ? raw.clientSecret : undefined,
    tokenEndpoint: typeof raw.tokenEndpoint === 'string' ? raw.tokenEndpoint : undefined,
    accessToken: raw.accessToken,
    refreshToken: raw.refreshToken,
    expiresAtMs: raw.expiresAtMs,
    scope: typeof raw.scope === 'string' ? raw.scope : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
  };
}

function parseBucketState(raw: unknown): TradingViewWatchlistBucketState | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.watchlistId !== 'string' ||
    !Array.isArray(raw.symbols) ||
    !raw.symbols.every((item): item is string => typeof item === 'string')
  ) {
    return null;
  }
  return {
    watchlistId: raw.watchlistId,
    symbols: raw.symbols,
  };
}

function parseSyncState(raw: unknown): TradingViewSyncState | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.pineScriptId !== 'string' || typeof raw.pineHash !== 'string') {
    return null;
  }

  let trend = parseBucketState(raw.trend);
  const trading = parseBucketState(raw.trading);

  // Backwards-compatibility with single-watchlist state schema.
  if (trend === null && typeof raw.watchlistId === 'string' && Array.isArray(raw.symbols)) {
    trend = parseBucketState({ watchlistId: raw.watchlistId, symbols: raw.symbols });
  }

  return {
    trend,
    trading,
    pineScriptId: raw.pineScriptId,
    pineHash: raw.pineHash,
    lastSyncedTradingDay:
      typeof raw.lastSyncedTradingDay === 'string' ? raw.lastSyncedTradingDay : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    publishedStops: parsePublishedStops(raw.publishedStops),
  };
}

function parsePublishedStops(raw: unknown): PublishedStop[] {
  if (!Array.isArray(raw)) return [];
  const stops: PublishedStop[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.symbol !== 'string' || typeof item.stop !== 'number') {
      continue;
    }
    if (!Number.isFinite(item.stop)) continue;
    stops.push({ symbol: item.symbol, stop: item.stop });
  }
  return stops;
}

async function fetchWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshOAuthCredentials(
  creds: TradingViewOAuthCredentials,
  oauthPath: string,
  fetchFn: FetchLike,
  nowMs: () => number,
  timeoutMs: number,
): Promise<TradingViewOAuthCredentials> {
  const tokenEndpoint =
    creds.tokenEndpoint ?? `${creds.issuer.replace(/\/+$/, '')}/mcp/oauth/token`;
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: creds.refreshToken,
    client_id: creds.clientId,
    resource: creds.mcpUrl,
  });
  if (creds.clientSecret !== undefined && creds.clientSecret !== '') {
    form.set('client_secret', creds.clientSecret);
  }

  const res = await fetchWithTimeout(
    fetchFn,
    tokenEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    },
    timeoutMs,
  );

  const rawBody = await res.text();
  if (!res.ok) {
    throw new Error(
      `OAuth token refresh failed (HTTP ${res.status}): ${rawBody.slice(0, 240)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody) as unknown;
  } catch {
    throw new Error('OAuth token refresh returned invalid JSON');
  }
  if (!isRecord(parsed) || typeof parsed.access_token !== 'string') {
    throw new Error('OAuth token refresh missing access_token');
  }

  const expiresInSec =
    typeof parsed.expires_in === 'number' && Number.isFinite(parsed.expires_in)
      ? parsed.expires_in
      : 3600;
  const now = nowMs();
  const nextCreds: TradingViewOAuthCredentials = {
    ...creds,
    accessToken: parsed.access_token,
    refreshToken:
      typeof parsed.refresh_token === 'string' && parsed.refresh_token !== ''
        ? parsed.refresh_token
        : creds.refreshToken,
    expiresAtMs: now + expiresInSec * 1000,
    scope: typeof parsed.scope === 'string' ? parsed.scope : creds.scope,
    updatedAt: new Date(now).toISOString(),
  };

  await writeSecretJsonAtomic(oauthPath, nextCreds);
  return nextCreds;
}

export function parseMcpHttpBody(
  rawText: string,
  contentType: string | null,
  expectedId: number,
): JsonRpcResponse {
  const isSse = (contentType ?? '').toLowerCase().includes('text/event-stream');
  const candidates: JsonRpcResponse[] = [];

  if (isSse) {
    const lines = rawText.split(/\r?\n/);
    let dataBuffer: string[] = [];
    const flush = (): void => {
      if (dataBuffer.length === 0) return;
      const joined = dataBuffer.join('\n').trim();
      dataBuffer = [];
      if (joined === '' || joined === '[DONE]') return;
      try {
        const parsed = JSON.parse(joined) as unknown;
        if (isRecord(parsed)) candidates.push(parsed as JsonRpcResponse);
      } catch {
        // Ignore non-JSON keepalive comments or partial diagnostics.
      }
    };
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataBuffer.push(line.slice(5).trimStart());
      } else if (line.trim() === '') {
        flush();
      }
    }
    flush();
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch {
      throw new Error(`Invalid JSON-RPC response from MCP server: ${rawText.slice(0, 200)}`);
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (isRecord(item)) candidates.push(item as JsonRpcResponse);
      }
    } else if (isRecord(parsed)) {
      candidates.push(parsed as JsonRpcResponse);
    }
  }

  const exact = candidates.find(msg => msg.id === expectedId);
  if (exact !== undefined) return exact;
  const fallback = candidates.find(msg => msg.result !== undefined || msg.error !== undefined);
  if (fallback !== undefined) return fallback;
  throw new Error(`No JSON-RPC response matched request id=${expectedId}`);
}

const TRADINGVIEW_SYMBOL = /^[A-Z][A-Z0-9]*:[A-Z0-9][A-Z0-9./-]*$/;

function readSymbol(value: unknown): string | null {
  if (typeof value === 'string') {
    const symbol = value.trim().toUpperCase();
    return TRADINGVIEW_SYMBOL.test(symbol) ? symbol : null;
  }
  if (!isRecord(value)) return null;
  for (const key of ['symbol', 'pro_symbol', 'name', 'ticker']) {
    const symbol = readSymbol(value[key]);
    if (symbol !== null) return symbol;
  }
  return null;
}

/**
 * Symbols currently stored on a custom watchlist.
 * A missing or unreadable list throws: an empty parse must never be treated as
 * "the list is empty", or the next diff would delete every ticker.
 */
export function parseWatchlistSymbols(toolText: string): string[] {
  const withoutNote = toolText.split(/\r?\nNote:/)[0].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutNote) as unknown;
  } catch {
    throw new Error('Watchlist response is not JSON — refusing to treat the list as empty');
  }
  if (!isRecord(parsed)) {
    throw new Error('Watchlist response is not an object — refusing to treat the list as empty');
  }
  const nested = isRecord(parsed.watchlist)
    ? parsed.watchlist
    : isRecord(parsed.data)
      ? isRecord(parsed.data.watchlist) ? parsed.data.watchlist : parsed.data
      : null;
  const rawList =
    (Array.isArray(parsed.symbols) ? parsed.symbols : null) ??
    (Array.isArray(parsed.companies) ? parsed.companies : null) ??
    (Array.isArray(parsed.items) ? parsed.items : null) ??
    (nested !== null && Array.isArray(nested.symbols) ? nested.symbols : null) ??
    (nested !== null && Array.isArray(nested.companies) ? nested.companies : null) ??
    (nested !== null && Array.isArray(nested.items) ? nested.items : null);
  if (rawList === null) {
    throw new Error('Watchlist response has no symbols array — refusing to clear the list');
  }

  const symbols: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const symbol = readSymbol(item);
    if (symbol === null || seen.has(symbol)) continue;
    seen.add(symbol);
    symbols.push(symbol);
  }
  if (symbols.length === 0 && rawList.length > 0) {
    throw new Error(
      'Watchlist symbols were not EXCHANGE:TICKER — refusing to clear the list',
    );
  }
  return symbols;
}

function assertToolResultSucceeded(
  toolName: string,
  rawResult: unknown,
  log: Logger,
): string {
  if (!isRecord(rawResult)) return '';
  const toolResult = rawResult as McpCallToolResult;

  const textBlocks: string[] = [];
  if (Array.isArray(toolResult.content)) {
    for (const block of toolResult.content) {
      if (isRecord(block) && typeof block.text === 'string') {
        textBlocks.push(block.text);
      }
    }
  }
  const combinedText = textBlocks.join('\n').trim();

  for (const line of combinedText.split(/\r?\n/)) {
    if (line.startsWith('Note:')) {
      log.info(line);
    }
  }

  if (toolResult.isError === true) {
    throw new Error(`${toolName} failed: ${combinedText || 'MCP tool returned isError=true'}`);
  }

  const inspectObject = (obj: Record<string, unknown>): void => {
    if (obj.success === false || obj.compile_failed === true) {
      throw new Error(`${toolName} rejected payload: ${JSON.stringify(obj).slice(0, 300)}`);
    }
    if (typeof obj.error === 'string' && obj.error !== '') {
      throw new Error(`${toolName} error: ${obj.error}`);
    }
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      throw new Error(`${toolName} compile errors: ${JSON.stringify(obj.errors).slice(0, 300)}`);
    }
  };

  if (isRecord(toolResult.structuredContent)) {
    inspectObject(toolResult.structuredContent);
  }

  if (combinedText !== '') {
    const firstLine = combinedText.split(/\r?\n/)[0].trim();
    if (/^(watchlists api:|pine api:|alerts api:|error:)/i.test(firstLine)) {
      throw new Error(`${toolName} API error: ${firstLine}`);
    }
    if (firstLine.startsWith('{')) {
      try {
        const parsedFirst = JSON.parse(firstLine) as unknown;
        if (isRecord(parsedFirst)) inspectObject(parsedFirst);
      } catch {
        // Multi-line JSON block; try full text before any trailing Note line.
        const withoutNote = combinedText.split(/\r?\nNote:/)[0].trim();
        try {
          const parsedBody = JSON.parse(withoutNote) as unknown;
          if (isRecord(parsedBody)) inspectObject(parsedBody);
        } catch {
          // Plain-text informational message.
        }
      }
    }
  }

  return combinedText;
}

class McpStreamableHttpSession {
  private sessionId: string | null = null;
  private initialized = false;
  private nextId = 1;

  constructor(
    private readonly mcpUrl: string,
    private creds: TradingViewOAuthCredentials,
    private readonly oauthPath: string,
    private readonly fetchFn: FetchLike,
    private readonly nowMs: () => number,
    private readonly timeoutMs: number,
    private readonly log: Logger,
  ) {}

  private async postRaw(payload: Record<string, unknown>): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.creds.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.sessionId !== null) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }
    return fetchWithTimeout(
      this.fetchFn,
      this.mcpUrl,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      this.timeoutMs,
    );
  }

  private async sendWithAuthRetry(payload: Record<string, unknown>): Promise<Response> {
    let res = await this.postRaw(payload);
    if (res.status === 401) {
      this.log.info('MCP returned 401 — refreshing TradingView OAuth token');
      this.creds = await refreshOAuthCredentials(
        this.creds,
        this.oauthPath,
        this.fetchFn,
        this.nowMs,
        this.timeoutMs,
      );
      res = await this.postRaw(payload);
    }
    return res;
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;

    const initId = this.nextId++;
    const initRes = await this.sendWithAuthRetry({
      jsonrpc: '2.0',
      id: initId,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: {
          name: 'trading-bot-study-radar',
          version: '1.0.0',
        },
      },
    });

    const initText = await initRes.text();
    if (!initRes.ok) {
      throw new Error(`MCP initialize failed (HTTP ${initRes.status}): ${initText.slice(0, 240)}`);
    }

    const returnedSession = initRes.headers.get('mcp-session-id');
    if (returnedSession !== null && returnedSession.trim() !== '') {
      this.sessionId = returnedSession.trim();
    }

    const rpcInit = parseMcpHttpBody(
      initText,
      initRes.headers.get('content-type'),
      initId,
    );
    if (rpcInit.error !== undefined) {
      throw new Error(`MCP initialize error: ${rpcInit.error.message ?? 'unknown'}`);
    }

    const notifRes = await this.sendWithAuthRetry({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    if (!notifRes.ok) {
      const notifBody = await notifRes.text();
      throw new Error(
        `MCP initialized notification failed (HTTP ${notifRes.status}): ${notifBody.slice(0, 200)}`,
      );
    }

    this.initialized = true;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    await this.ensureInitialized();
    const id = this.nextId++;
    const res = await this.sendWithAuthRetry({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: {
        name,
        arguments: args,
      },
    });

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(
        `MCP tool ${name} failed (HTTP ${res.status}): ${rawText.slice(0, 240)}`,
      );
    }

    const rpc = parseMcpHttpBody(rawText, res.headers.get('content-type'), id);
    if (rpc.error !== undefined) {
      throw new Error(`MCP tool ${name} RPC error: ${rpc.error.message ?? 'unknown'}`);
    }

    return assertToolResultSucceeded(name, rpc.result, this.log);
  }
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
      const reason = judgeCardQuote(
        card,
        quotes.get(symbol),
        previousStops.get(symbol) ?? null,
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
