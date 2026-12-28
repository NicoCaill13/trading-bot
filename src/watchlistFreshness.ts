/**
 * Watchlist calendar freshness — pure.
 *
 * A file on disk is not a valid list for session D. The list is current only
 * when it was screened from the last required EOD close. Age in hours is a
 * legacy fallback for heartbeats that predate these fields.
 */

export interface RequiredWatchlistDayInput {
  /** YYYY-MM-DD in America/New_York. */
  todayNy: string;
  todayIsTrading: boolean;
  minutesSinceMidnight: number;
  /** Minutes since midnight of the post-close screener (20:00 → 1200). */
  screenerMinutes: number;
  /** Last Alpaca trading day strictly before `todayNy`. */
  previousTradingDay: string | null;
}

/**
 * Before the EOD screener of a trading day, the required list is the previous
 * session's close. From screener time onward on a trading day, it is today.
 * Weekends and holidays keep the previous session.
 *
 * When the evening Core screener is off, the previous session's Core list is
 * not this strategy's universe: required is null until pre-market, then today.
 */
export function resolveRequiredWatchlistTradingDay(
  input: RequiredWatchlistDayInput,
): string | null {
  if (input.todayIsTrading && input.minutesSinceMidnight >= input.screenerMinutes) {
    return input.todayNy;
  }
  return input.previousTradingDay;
}
