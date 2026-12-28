import type { StudyCard } from './types';

export interface QuoteSnapshot {
  close: number | null;
  low: number | null;
  premarketClose: number | null;
}

export interface QuoteRejection {
  symbol: string;
  reason: string;
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stopWasPierced(low: number, stop: number): boolean {
  return low < stop - Math.max(0.01, stop * 0.001);
}

/**
 * One batch payload from mcp-tv-get-symbol-data-batch.
 * Unknown columns are ignored. A failed payload throws so the caller keeps the
 * original cards instead of rejecting them on a partial read.
 */
export function parseSymbolQuoteBatch(toolText: string): Map<string, QuoteSnapshot> {
  const withoutNote = toolText.split(/\r?\nNote:/)[0].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutNote) as unknown;
  } catch {
    throw new Error('Symbol quote batch is not JSON');
  }
  if (!isRecord(parsed) || parsed.success === false || !isRecord(parsed.data)) {
    throw new Error('Symbol quote batch has no data');
  }

  const quotes = new Map<string, QuoteSnapshot>();
  for (const [symbol, raw] of Object.entries(parsed.data)) {
    if (!isRecord(raw)) continue;
    quotes.set(symbol, {
      close: readNumber(raw.close),
      low: readNumber(raw.low),
      premarketClose: readNumber(raw.premarket_close),
    });
  }
  return quotes;
}

/**
 * Returns a rejection reason when a live quote kills the card we are about to
 * publish. No quote means the decision stands: absence of data is not a veto.
 * Elastic names are not rejected for being extended; that is the bounce.
 */
export function judgeCardQuote(
  card: StudyCard,
  quote: QuoteSnapshot | undefined,
  previousStop: number | null,
  maxExtensionPct: number,
): string | null {
  if (quote === undefined) return null;

  if (previousStop !== null && quote.low !== null && stopWasPierced(quote.low, previousStop)) {
    return `low ${quote.low.toFixed(2)} through previous invalidation ${previousStop.toFixed(2)}`;
  }
  if (quote.premarketClose !== null && quote.premarketClose <= card.stop) {
    return `premarket ${quote.premarketClose.toFixed(2)} <= invalidation ${card.stop.toFixed(2)}`;
  }
  if (
    quote.close !== null &&
    quote.close <= card.stop &&
    Math.abs(quote.close - card.close) > Math.max(0.01, card.close * 0.002)
  ) {
    return `last ${quote.close.toFixed(2)} <= invalidation ${card.stop.toFixed(2)}`;
  }
  if (quote.low !== null && stopWasPierced(quote.low, card.stop)) {
    return `low ${quote.low.toFixed(2)} through invalidation ${card.stop.toFixed(2)}`;
  }

  if (
    card.pattern === 'SAME_DAY_BAND' &&
    quote.premarketClose !== null &&
    quote.premarketClose >= card.target2r
  ) {
    return `premarket ${quote.premarketClose.toFixed(2)} already at the upper band ${card.target2r.toFixed(2)}`;
  }

  const isElastic = card.track === 'ELASTIC_BOUNCE' || card.pattern === 'ELASTIC_BOUNCE';
  if (
    !isElastic &&
    card.state === 'FRESH_BREAKOUT' &&
    quote.premarketClose !== null &&
    quote.premarketClose > card.entry * (1 + maxExtensionPct)
  ) {
    return `premarket ${quote.premarketClose.toFixed(2)} extended past close ${card.entry.toFixed(2)}`;
  }
  return null;
}
