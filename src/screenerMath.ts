/**
 * Pure screener liquidity / ADR helpers — no I/O, unit-testable.
 */

export interface OhlcBar {
  high: number;
  low: number;
  close: number;
}

/**
 * ADR% over the last `lookbackDays` bars:
 * mean(((high - low) / close) * 100). Returns null if fewer than lookbackDays
 * bars with close > 0.
 */
export function computeAdrPct(
  bars: readonly OhlcBar[],
  lookbackDays: number,
): number | null {
  if (lookbackDays < 1 || bars.length < lookbackDays) return null;

  const slice = bars.slice(-lookbackDays);
  let sum = 0;
  for (const bar of slice) {
    if (bar.close <= 0) return null;
    sum += ((bar.high - bar.low) / bar.close) * 100;
  }
  return sum / lookbackDays;
}

/** Spec: reject when ADR <= minAdrPct. */
export function passesAdrGate(adrPct: number, minAdrPct: number): boolean {
  return adrPct > minAdrPct;
}

export function isAllowedExchange(
  exchange: string,
  allowed: readonly string[],
): boolean {
  const normalized = exchange.trim().toUpperCase();
  return allowed.some(a => a.toUpperCase() === normalized);
}

/**
 * Alpaca lists ETFs under `us_equity` with no `attributes: ["etf"]` flag.
 * Opening Drive is stock-only — names are the only reliable discriminator.
 * Empty name fails closed so an unnamed payload never reaches the watchlist.
 */
const ETF_VEHICLE_RE = /\b(?:ETF|ETN|ETP|ETMF)s?\b/i;
const ETF_ISSUER_OR_SHARE_CLASS_RE =
  /\b(?:ProShares|Direxion|iShares|SPDR|UltraPro|UltraShort)\b/i;
const ETF_LEVERAGED_DAILY_RE =
  /\bDaily\b.+\b(?:Bull|Bear)\b|\b(?:Bull|Bear)\b.+\b\d+X\b/i;
const ETF_TRUST_SERIES_RE = /\bTrust,\s*Series\b/i;

export function isEtfLikeProduct(params: {
  name?: string | null;
  attributes?: readonly string[] | null;
}): boolean {
  const attributes = params.attributes ?? [];
  if (attributes.some(a => a.trim().toLowerCase() === 'etf')) {
    return true;
  }

  const name = (params.name ?? '').trim();
  if (name.length === 0) return true;

  return (
    ETF_VEHICLE_RE.test(name) ||
    ETF_ISSUER_OR_SHARE_CLASS_RE.test(name) ||
    ETF_LEVERAGED_DAILY_RE.test(name) ||
    ETF_TRUST_SERIES_RE.test(name)
  );
}
