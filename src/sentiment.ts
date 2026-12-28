/**
 * Lightweight lexicon sentiment + bullish catalyst gate (#21).
 * Pure classification — news I/O lives behind NewsProvider.
 */
import type { NewsHeadline } from './newsProvider';
import type { NewsSentiment } from './types';

const BULLISH_TERMS = [
  'upgrade',
  'upgraded',
  'beats',
  'beat estimates',
  'surge',
  'surges',
  'soar',
  'soars',
  'rally',
  'rallies',
  'record high',
  'all-time high',
  'raises guidance',
  'raises outlook',
  'raised guidance',
  'buyout',
  'acquisition',
  'acquired',
  'merger',
  'partnership',
  'breakthrough',
  'fda approval',
  'fda clears',
  'contract win',
  'wins contract',
  'outperform',
  'overweight',
  'initiates buy',
  'price target raised',
  'strong buy',
  'earnings beat',
  'lifts annual',
  'lifts forecast',
  'raises full-year',
  'positive data',
  'trial results',
] as const;

const BEARISH_TERMS = [
  'downgrade',
  'downgraded',
  'misses',
  'missed estimates',
  'plunge',
  'plunges',
  'tumble',
  'tumbles',
  'lawsuit',
  'probe',
  'investigation',
  'fraud',
  'bankruptcy',
  'chapter 11',
  'cuts guidance',
  'cut guidance',
  'lowers outlook',
  'warning',
  'layoffs',
  'underperform',
  'underweight',
  'price target cut',
  'sell rating',
  'sec charges',
  'delisting',
  'adverse event',
  'adverse events',
  'clinical hold',
  'trial halt',
] as const;

export interface HeadlineSentiment {
  sentiment: NewsSentiment;
  bullHits: number;
  bearHits: number;
  score: number;
}

export interface CatalystAssessment {
  passes: boolean;
  sentiment: NewsSentiment;
  catalystScore: number;
  catalystHeadline: string | null;
  headlineCount: number;
}

function countTermHits(text: string, terms: readonly string[]): number {
  let hits = 0;
  for (const term of terms) {
    if (text.includes(term)) hits += 1;
  }
  return hits;
}

/**
 * Classify a single headline with a deterministic lexicon.
 * Ties / no hits → NEUTRAL. Bearish wins ties when both > 0? Spec: clear majority.
 */
export function classifyHeadline(headline: string): HeadlineSentiment {
  const text = headline.toLowerCase();
  const bullHits = countTermHits(text, BULLISH_TERMS);
  const bearHits = countTermHits(text, BEARISH_TERMS);
  const score = bullHits - bearHits;

  let sentiment: NewsSentiment = 'NEUTRAL';
  if (bullHits > bearHits && bullHits > 0) sentiment = 'BULLISH';
  else if (bearHits > bullHits && bearHits > 0) sentiment = 'BEARISH';

  return { sentiment, bullHits, bearHits, score };
}

/**
 * Require at least one BULLISH headline in the lookback window.
 * Empty / fetch-failed list → fails the gate (anti pump without catalyst).
 */
export function assessBullishCatalyst(
  headlines: readonly NewsHeadline[],
): CatalystAssessment {
  if (headlines.length === 0) {
    return {
      passes: false,
      sentiment: 'NEUTRAL',
      catalystScore: 0,
      catalystHeadline: null,
      headlineCount: 0,
    };
  }

  let bestBull: NewsHeadline | null = null;
  let bestScore = 0;
  let bullishCount = 0;
  let worstSentiment: NewsSentiment = 'NEUTRAL';

  for (const h of headlines) {
    const classified = classifyHeadline(h.headline);
    if (classified.sentiment === 'BEARISH') worstSentiment = 'BEARISH';
    if (classified.sentiment === 'BULLISH') {
      bullishCount += 1;
      if (classified.score > bestScore || bestBull === null) {
        bestScore = classified.score;
        bestBull = h;
      }
    }
  }

  if (bestBull !== null) {
    return {
      passes: true,
      sentiment: 'BULLISH',
      catalystScore: bullishCount,
      catalystHeadline: bestBull.headline,
      headlineCount: headlines.length,
    };
  }

  return {
    passes: false,
    sentiment: worstSentiment === 'BEARISH' ? 'BEARISH' : 'NEUTRAL',
    catalystScore: 0,
    catalystHeadline: headlines[0]?.headline ?? null,
    headlineCount: headlines.length,
  };
}

/**
 * Gap-hold news track: at least one bullish headline, and no bearish one.
 * Mixed tape (TYRA: data then adverse events) fails closed.
 */
export function assessStrictBullishCatalyst(
  headlines: readonly NewsHeadline[],
): CatalystAssessment {
  const base = assessBullishCatalyst(headlines);
  if (!base.passes) return base;

  for (const h of headlines) {
    if (classifyHeadline(h.headline).sentiment === 'BEARISH') {
      return {
        passes: false,
        sentiment: 'BEARISH',
        catalystScore: 0,
        catalystHeadline: h.headline,
        headlineCount: headlines.length,
      };
    }
  }

  return base;
}
