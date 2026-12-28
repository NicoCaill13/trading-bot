export type ScheduledScanOutcome = 'scanned' | 'market_closed' | 'failed';

export interface ScheduledScanDeps {
  /** Must throw when the calendar cannot answer: an outage is not a holiday. */
  isTradingDay: () => Promise<boolean>;
  scan: () => Promise<void>;
  onTradingDay: (tradingDay: boolean) => void;
  onFailure: (err: unknown, attempt: number) => Promise<void>;
  waitBeforeRetry: () => Promise<void>;
  maxAttempts: number;
}

/**
 * One daily slot. The calendar lookup is retried like the scan itself, and the
 * day counts as a trading day until the calendar says otherwise, so the
 * watchdog reports a missing scan when the lookup fails or hangs.
 */
export async function runScheduledScan(deps: ScheduledScanDeps): Promise<ScheduledScanOutcome> {
  deps.onTradingDay(true);
  for (let attempt = 1; attempt <= deps.maxAttempts; attempt++) {
    try {
      if (!await deps.isTradingDay()) {
        deps.onTradingDay(false);
        return 'market_closed';
      }
      await deps.scan();
      return 'scanned';
    } catch (err) {
      await deps.onFailure(err, attempt);
      if (attempt < deps.maxAttempts) await deps.waitBeforeRetry();
    }
  }
  return 'failed';
}
