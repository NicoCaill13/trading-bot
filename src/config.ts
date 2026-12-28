import { optionalEnv, parseFloatEnv, parseIntEnv, parseStringEnv, requireEnv } from './env';

function parseFeed(envKey: string, raw: string | undefined, fallback: 'iex' | 'sip'): 'iex' | 'sip' {
  const value = (raw ?? fallback).trim().toLowerCase();
  if (value === 'iex' || value === 'sip') return value;
  throw new Error(`[SYSTEM] ${envKey} must be iex|sip: "${raw ?? ''}"`);
}

const scanTimeZone = parseStringEnv('SCAN_TIMEZONE', 'Europe/Paris');
const scanHour = parseIntEnv('SCAN_HOUR', 14);
const scanMinute = parseIntEnv('SCAN_MINUTE', 0);

const config = {
  alpaca: {
    keyId: requireEnv('ALPACA_KEY_ID'),
    secretKey: requireEnv('ALPACA_SECRET_KEY'),
    baseUrl: process.env.ALPACA_BASE_URL ?? 'https://paper-api.alpaca.markets',
    dataUrl: process.env.ALPACA_DATA_URL ?? 'https://data.alpaca.markets',
    dataFeed: parseFeed('ALPACA_DATA_FEED', process.env.ALPACA_DATA_FEED, 'sip'),
    /**
     * A non-realtime SIP plan rejects any window that ends inside the last
     * 15 minutes. One extra minute absorbs clock skew.
     */
    sipDelayMs: parseIntEnv('SIP_DELAY_MS', 16 * 60_000),
    paper: true as const,
  },

  /**
   * Research scripts still read these keys. They are not the swing radar's
   * own universe (that lives under `universe`).
   */
  screener: {
    minClosePrice: parseFloatEnv('MIN_CLOSE_PRICE', 5),
    maxClosePrice: parseFloatEnv('MAX_CLOSE_PRICE', 100),
    eveningScreenerEnabled: process.env.EVENING_SCREENER_ENABLED !== 'false',
  },

  premarket: {
    poolMinPrevDollarVolume: parseFloatEnv('POOL_SIP_MIN_DOLLAR_VOLUME', 5_000_000),
  },

  /**
   * When the process wakes. 14:00 Europe/Paris is before the US cash open all
   * year, including the weeks when the DST switches are not aligned.
   */
  schedule: {
    timeZone: scanTimeZone,
    hour: scanHour,
    minute: scanMinute,
  },

  session: {
    /**
     * NY close used only to decide which session is complete. A Paris-morning
     * scan stays before this cutoff, so it studies the previous US close.
     */
    screenerHour: 16,
    screenerMinute: 30,
    preMarketHour: parseIntEnv('PREMARKET_HOUR', 9),
    preMarketMinute: parseIntEnv('PREMARKET_MINUTE', 15),
  },

  universe: {
    minClosePrice: parseFloatEnv('SWING_MIN_PRICE', 15),
    minDollarVolume: parseFloatEnv('SWING_MIN_DOLLAR_VOLUME', 20_000_000),
    dollarVolumeDays: parseIntEnv('SWING_DOLLAR_VOLUME_DAYS', 20),
    minAdrPct: parseFloatEnv('SWING_MIN_ADR_PCT', 3.0),
    adrLookbackDays: parseIntEnv('SWING_ADR_LOOKBACK_DAYS', 14),
    historySessions: parseIntEnv('SWING_HISTORY_SESSIONS', 300),
    allowedExchanges: ['NYSE', 'NASDAQ'] as readonly string[],
    benchmarks: ['SPY', 'QQQ'] as readonly string[],
  },

  weekly: {
    sma10Period: 10,
    sma30Period: 30,
    sma40Period: 40,
    slopeWeeks: 4,
    swingWing: 2,
    zoneTolerancePct: 0.02,
    tightWeekTolerancePct: 0.015,
    overheadBufferPct: 0.015,
    minRoomToResistanceR: parseFloatEnv('SWING_MIN_ROOM_TO_RESISTANCE_R', 1.4),
    singleTouchMinRoomR: parseFloatEnv('SWING_SINGLE_TOUCH_MIN_ROOM_R', 1.1),
  },

  trendTemplate: {
    sma50Period: 50,
    sma150Period: 150,
    sma200Period: 200,
    sma200SlopeBars: 20,
    minRsRating: parseFloatEnv('SWING_MIN_RS', 70),
    low52wMultiple: 1.30,
    high52wFloor: 0.75,
    weekSessions: 252,
  },

  regime: {
    distributionWindow: 25,
    distributionDeclinePct: 0.002,
    distributionRallyResetPct: 0.05,
    pressureDistributionMin: 5,
    correctionDistributionMin: 7,
  },

  patterns: {
    swingWing: 2,
    maxDistanceBelowPct: 0.06,
    maxExtensionPct: 0.05,
    minBreakoutRvol: 1.5,
    rvolAvgDays: 14,
    maxRiskPct: 0.09,
    hardMaxRiskPct: 0.11,
    trendAdrRiskMultiple: 1.8,
    maxPublished: parseIntEnv('SWING_TREND_MAX_CARDS', 12),
    vcpMinBaseBars: 15,
    vcpMaxBaseBars: 130,
    vcpMinContractions: 2,
    vcpMaxContractions: 5,
    vcpContractionRatio: 0.85,
    vcpMaxLastContraction: 0.12,
    vcpDryUpRatio: 0.75,
    cupMinBars: 35,
    cupMaxBars: 325,
    cupMinDepthPct: 0.12,
    cupMaxDepthPct: 0.35,
    handleMinBars: 5,
    handleMaxBars: 25,
    handleMaxRetracePct: 0.12,
    flagImpulseMinPct: 0.30,
    flagImpulseMaxBars: 40,
    flagMinBars: 5,
    flagMaxBars: 25,
    flagVolDryUpRatio: 0.60,
    flagAdrRiskMultiple: 1.2,
    flatBaseMinBars: 15,
    flatBaseBars: 25,
    flatBaseAtrShort: 10,
    flatBaseAtrRef: 30,
    flatBaseAtrCompressionRatio: 0.90,
    flatBaseMaxRangePct: 0.12,
    springMinDepthPct: 0.008,
    reversalMaxAgeBars: 2,
  },

  sameDayBand: {
    smaPeriod: 20,
    sma50Period: 50,
    sma200Period: 200,
    bbStdDev: 2,
    risingLookback: 5,
    maxCloseAboveSma: 0.025,
    tagTolerance: 0.002,
    maxPiercePct: 0.02,
    minReversalCloseLocation: 0.45,
    minGainPct: 0.05,
    maxGainAdrMultiple: 1.5,
    minStopPct: 0.008,
    minRsRating: 70,
    rvolAvgDays: 14,
  },

  elasticBounce: {
    minPrice: parseFloatEnv('ELASTIC_MIN_PRICE', 15),
    minDollarVolume: parseFloatEnv('ELASTIC_MIN_DOLLAR_VOLUME', 40_000_000),
    minAdrPct: parseFloatEnv('ELASTIC_MIN_ADR_PCT', 4.5),
    sma200Period: 200,
    rsiPeriod: 2,
    maxRsi2: 10,
    swingLowLookback: 20,
    weeklyBbPeriod: 20,
    weeklyBbStdDev: 2,
    exitSmaPeriod: 5,
    contextSmaPeriod: 20,
    maxHoldSessions: 5,
    minCloseLocation: 0.5,
    rvolAvgDays: 14,
    baseMaxRiskPct: 0.11,
    adrRiskMultiple: 1.6,
    minRiskPct: 0.03,
    minUpsidePct: 0.12,
    minRewardRisk: 2,
    maxPublished: parseIntEnv('ELASTIC_MAX_CARDS', 8),
  },

  episodicPivot: {
    minGapPct: parseFloatEnv('EP_MIN_GAP_PCT', 0.10),
    minRvol: parseFloatEnv('EP_MIN_RVOL', 3),
    rvolAvgDays: 50,
    minCloseLocation: 0.65,
    newsLookbackHours: parseIntEnv('SENTIMENT_LOOKBACK_HOURS', 48),
  },

  tradeRepublic: {
    feePerOrderEur: 1,
    ordersPerRoundTrip: 2,
    minTicketEur: 90,
    minNetFeeMultiple: 3,
    minUpsidePct: 0.12,
    minRiskPct: 0.03,
    maxRiskPct: 0.07,
    minRewardRisk: 2,
  },

  referenceSizing: {
    capitalUsd: parseFloatEnv('REFERENCE_CAPITAL_USD', 100_000),
    riskPerTradePct: parseFloatEnv('REFERENCE_RISK_PCT', 0.01),
    maxPositionPct: parseFloatEnv('REFERENCE_MAX_POSITION_PCT', 0.20),
    minRiskRewardRatio: 2,
  },

  sentiment: {
    enabled: process.env.SENTIMENT_FILTER_ENABLED === 'true',
    lookbackHours: parseIntEnv('SENTIMENT_LOOKBACK_HOURS', 48),
    maxHeadlinesPerSymbol: parseIntEnv('SENTIMENT_MAX_HEADLINES', 25),
    fetchConcurrency: parseIntEnv('SENTIMENT_FETCH_CONCURRENCY', 5),
  },

  policyMonitor: {
    secUserAgent: parseStringEnv(
      'POLICY_MONITOR_SEC_USER_AGENT',
      'trading-bot research (personal)',
    ),
  },

  paths: {
    watchlist: './data/watchlist.json',
    heartbeat: parseStringEnv('HEARTBEAT_PATH', './data/heartbeat.json'),
    eodCache: parseStringEnv('EOD_CACHE_PATH', './data/eod'),
    reports: parseStringEnv('SWING_REPORTS_PATH', './data/reports'),
  },

  health: {
    heartbeatIntervalMs: parseIntEnv('HEARTBEAT_INTERVAL_MS', 20_000),
  },

  notify: {
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL ?? null,
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN ?? null,
    telegramChatId: process.env.TELEGRAM_CHAT_ID ?? null,
  },

  tradingView: {
    enabled: process.env.TV_SYNC_ENABLED === 'true',
    mcpUrl: parseStringEnv('TV_MCP_URL', 'https://mcp.tradingview.com/mcp'),
    oauthIssuer: parseStringEnv('TV_OAUTH_ISSUER', 'https://www.tradingview.com'),
    trendWatchlistId: optionalEnv('TV_TREND_WATCHLIST_ID') ?? optionalEnv('TV_WATCHLIST_ID'),
    tradingWatchlistId: optionalEnv('TV_TRADING_WATCHLIST_ID'),
    pineScriptId: optionalEnv('TV_PINE_SCRIPT_ID'),
    oauthPath: parseStringEnv('TV_OAUTH_PATH', './data/tv-oauth.json'),
    statePath: parseStringEnv('TV_STATE_PATH', './data/tv-state.json'),
    clearWhenEmpty: process.env.TV_CLEAR_ON_EMPTY !== 'false',
    requestTimeoutMs: parseIntEnv('TV_REQUEST_TIMEOUT_MS', 20_000),
  },
};

(function validateConfig(): void {
  const u = config.universe;
  if (u.minClosePrice <= 0) {
    throw new Error(`[SYSTEM] SWING_MIN_PRICE must be > 0: ${u.minClosePrice}`);
  }
  if (u.minDollarVolume <= 0) {
    throw new Error(`[SYSTEM] SWING_MIN_DOLLAR_VOLUME must be > 0: ${u.minDollarVolume}`);
  }
  if (u.historySessions < config.trendTemplate.weekSessions) {
    throw new Error(
      `[SYSTEM] SWING_HISTORY_SESSIONS must be >= 252: ${u.historySessions}`,
    );
  }
  if (scanHour < 0 || scanHour > 23 || scanMinute < 0 || scanMinute > 59) {
    throw new Error(`[SYSTEM] SCAN_HOUR/SCAN_MINUTE out of range: ${scanHour}:${scanMinute}`);
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: scanTimeZone });
  } catch {
    throw new Error(`[SYSTEM] SCAN_TIMEZONE is not a valid IANA zone: "${scanTimeZone}"`);
  }
  const s = config.referenceSizing;
  if (s.capitalUsd <= 0 || s.riskPerTradePct <= 0 || s.maxPositionPct <= 0) {
    throw new Error('[SYSTEM] REFERENCE_CAPITAL_USD, REFERENCE_RISK_PCT and REFERENCE_MAX_POSITION_PCT must be > 0');
  }
  if (config.sentiment.lookbackHours < 1 || config.sentiment.lookbackHours > 168) {
    throw new Error(
      `[SYSTEM] SENTIMENT_LOOKBACK_HOURS out of bounds (1–168): ${config.sentiment.lookbackHours}`,
    );
  }
  if (config.tradingView.enabled) {
    if (
      (!config.tradingView.trendWatchlistId && !config.tradingView.tradingWatchlistId) ||
      !config.tradingView.pineScriptId
    ) {
      throw new Error(
        '[SYSTEM] TV_TREND_WATCHLIST_ID (or TV_TRADING_WATCHLIST_ID) and TV_PINE_SCRIPT_ID are required when TV_SYNC_ENABLED=true',
      );
    }
    if (config.tradingView.requestTimeoutMs < 1000) {
      throw new Error(
        `[SYSTEM] TV_REQUEST_TIMEOUT_MS must be >= 1000: ${config.tradingView.requestTimeoutMs}`,
      );
    }
  }
})();

export default config;
