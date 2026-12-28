/**
 * Shared types for the swing study radar.
 *
 * TradeRecord and the small enums it depends on stay so the expectancy
 * module (and its tests) keep compiling. The live bot no longer writes trades.
 */

export type SignalOrigin = 'V1_CORE' | 'V2_PLAYMAKER';
export type SpyTrend = 'bullish' | 'bearish' | 'neutral' | 'unknown';
export type FibLevelName = '23.6' | '38.2' | '50.0' | '61.8' | '78.6';
export type ExitReason = string;

export type NewsSentiment = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface WatchlistSymbol {
  symbol: string;
  origin: SignalOrigin;
  source?: 'core' | 'satellite';
  sentiment?: NewsSentiment;
  catalystScore?: number;
  catalystHeadline?: string;
}

export interface Watchlist {
  generatedAt: string;
  tradingDay?: string;
  benchmarkReturn: number | null;
  universeSize: number;
  liquidFiltered: number;
  symbols: WatchlistSymbol[];
}

export interface TradeRecord {
  symbol: string;
  origin: SignalOrigin;
  alpha_vs_spy: number | null;
  gap_percentage: number | null;
  relative_volume: number | null;
  entry_time: string;
  entry_price: number;
  qty: number;
  vwap_at_entry: number;
  ema9_at_entry: number | null;
  sma20_at_entry: number | null;
  distance_to_sma20_percent: number | null;
  spy_trend_5m: SpyTrend;
  scale_out_price: number | null;
  scale_out_qty: number | null;
  scale_out_reason: 'target-5pct' | 'target-7pct' | 'target-atr' | null;
  fib_level_at_entry: number | null;
  fib_level_name_at_entry: FibLevelName | null;
  exit_time: string | null;
  exit_price: number | null;
  exit_reason: ExitReason | null;
  net_pnl_dollars: number | null;
  net_pnl_percentage: number | null;
  mfe_percent: number | null;
  mae_percent: number | null;
  equity_at_entry: number | null;
  risk_dollars_at_entry: number | null;
  pnl_r: number | null;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface DiscordField {
  name: string;
  value: string;
  inline?: boolean;
}

export type SessionPhase = 'idle' | 'scanning' | 'non_trading_day';

export interface HeartbeatSnapshot {
  writtenAt: string;
  startedAt: string;
  pid: number;
  sessionPhase: SessionPhase;
  sessionPhaseSince: string;
  tradingDay: boolean;
  lastScanAt: string | null;
  reportTradingDay: string | null;
  candidateCount: number;
}

export type WatchdogFindingCode = 'HEARTBEAT_MISSING' | 'HEARTBEAT_STALE' | 'REPORT_STALE';

export interface WatchdogFinding {
  code: WatchdogFindingCode;
  message: string;
}

export interface WatchdogThresholds {
  heartbeatStaleMs: number;
  reportMaxAgeHours: number;
  /**
   * Minutes since midnight in `reportDueTimeZone` after which a scan dated
   * that calendar day is required. The report itself still names the last
   * completed US session, which is not that calendar day.
   */
  reportDueMinute: number;
  reportDueTimeZone: string;
}

/** Daily bar used by every pure detector. Oldest to newest. */
export interface PriceBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Daily bar tagged with its NY session day (YYYY-MM-DD) for weekly aggregation. */
export interface DatedDailyBar extends PriceBar {
  day: string;
}

/** ISO-week OHLCV bar built from split-adjusted daily sessions. */
export interface WeeklyBar extends PriceBar {
  weekStart: string;
  weekEnd: string;
  sessions: number;
}

export type WeinsteinStage = 'STAGE_1' | 'STAGE_2' | 'STAGE_3' | 'STAGE_4';

export interface PriceZone {
  price: number;
  touches: number;
}

export interface WeeklyAssessment {
  stage: WeinsteinStage;
  close: number;
  sma10w: number;
  sma30w: number;
  sma40w: number | null;
  sma30wSlopePct: number;
  maAligned: boolean;
  tightWeeksCount: number;
  supportZones: PriceZone[];
  resistanceZones: PriceZone[];
}

export interface WeeklyClearance {
  nearestSupport: PriceZone | null;
  nearestResistance: PriceZone | null;
  blueSky: boolean;
  roomToResistancePct: number | null;
  roomToResistanceR: number | null;
  nearSma10wSupport: boolean;
}

export type MarketRegimeStatus =
  | 'CONFIRMED_UPTREND'
  | 'UPTREND_UNDER_PRESSURE'
  | 'CORRECTION';

export type SetupState = 'FORMING_AT_PIVOT' | 'FRESH_BREAKOUT';

export type SetupTrack = 'TREND' | 'ELASTIC_BOUNCE';

export type SwingPattern =
  | 'VCP'
  | 'CUP_HANDLE'
  | 'KULLAMAGI_FLAG'
  | 'FLAT_BASE'
  | 'WYCKOFF_SPRING'
  | 'ETEI'
  | 'EPISODIC_PIVOT'
  | 'ELASTIC_BOUNCE'
  | 'SAME_DAY_BAND';


export interface SwingSetup {
  pattern: SwingPattern;
  track?: SetupTrack;
  state: SetupState;
  pivot: number;
  stop: number;
  rvol: number | null;
  thesis: string;
  /** Average volume of the contraction / average volume before it. Lower is drier. */
  volumeDryUpRatio: number | null;
  contractionDepths: number[];
  /** Elastic exit is the daily SMA5. Both overrides carry that price so a 3R fallback is not invented. */
  target1Override?: number;
  target2Override?: number;
  sma5Daily?: number | null;
  sma200Daily?: number | null;
  rsi2?: number | null;
  mm7Daily?: number | null;
  mm20Daily?: number | null;
  weeklyBollingerLower?: number | null;
}

export interface IndexRegime {
  symbol: string;
  status: MarketRegimeStatus;
  close: number;
  sma50: number;
  sma200: number;
  sma50Rising: boolean;
  distributionDays: number;
  recommendedExposurePct: 0 | 50 | 100;
  weeklyStage?: WeinsteinStage | null;
  sma10w?: number | null;
  sma30w?: number | null;
}

export interface FunnelStats {
  universe: number;
  liquid: number;
  adrPass: number;
  templatePass: number;
  weeklyTrendPass: number;
  chartSetups: number;
  episodicCandidates: number;
  episodicPass: number;
  elasticCandidates?: number;
  elasticPass?: number;
  sameDayCandidates?: number;
  rejectedOverheadSupply: number;
  rejectedWideRisk: number;
  rejectedBroker?: number;
  published: number;
}

export interface StudyCard {
  symbol: string;
  exchange: string;
  track?: SetupTrack;
  pattern: SwingPattern;
  state: SetupState;
  close: number;
  pivot: number;
  stop: number;
  riskPct: number;
  entry: number;
  target2r: number;
  /** Mean dollar volume over the liquidity window. */
  dollarVolume: number;
  rsRating: number | null;
  adrPct: number;
  rvol: number | null;
  distanceFromHigh52wPct: number | null;
  sma5Daily?: number | null;
  sma200Daily?: number | null;
  rsi2?: number | null;
  mm7Daily?: number | null;
  mm20Daily?: number | null;
  weeklyBollingerLower?: number | null;
  ema10: number | null;
  ema20: number | null;
  sma50: number | null;
  weeklyStage: WeinsteinStage | null;
  sma10w: number | null;
  sma30w: number | null;
  sma40w: number | null;
  weeklyMaAligned: boolean;
  tightWeeksCount: number;
  weeklySupport: number | null;
  weeklyResistance: number | null;
  weeklyBlueSky: boolean;
  roomToResistanceR: number | null;
  thesis: string;
  catalystHeadline: string | null;
  tradingViewUrl: string;
}

export interface SwingStudyReport {
  generatedAt: string;
  tradingDay: string;
  benchmarkReturn: number | null;
  universeSize: number;
  liquidFiltered: number;
  symbols: WatchlistSymbol[];
  regimes: IndexRegime[];
  combinedStatus: MarketRegimeStatus;
  recommendedExposurePct: 0 | 50 | 100;
  funnel: FunnelStats;
  cards: StudyCard[];
}

/** Daily bar as stored in the EOD cache; field names are part of the cache format. */
export interface AlpacaBar {
  Symbol: string;
  OpenPrice: number;
  HighPrice: number;
  LowPrice: number;
  ClosePrice: number;
  Volume: number;
  Timestamp: string;
  VWAP: number;
  TradeCount: number;
}
