import alpaca from './alpacaClient';
import config from './config';
import { getESTDate, minutesSinceMidnight, toErrorMessage } from './utils';
import { resolveRequiredWatchlistTradingDay } from './watchlistFreshness';

export interface TradingCalendarDay {
  date: string;
  open: string;
  close: string;
}

function formatEstDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Alpaca sessions between two NY dates, inclusive. Throws when the calendar is
 * unreachable or unreadable: callers must not mistake an outage for a holiday.
 */
async function fetchSessions(start: string, end: string): Promise<TradingCalendarDay[]> {
  let entries: unknown;
  try {
    entries = await alpaca.getCalendar({ start, end });
  } catch (err) {
    throw new Error(`[CALENDAR] Lookup failed for ${start} → ${end}: ${toErrorMessage(err)}`);
  }
  if (!Array.isArray(entries)) {
    throw new Error(`[CALENDAR] Unreadable response for ${start} → ${end}`);
  }
  return entries as TradingCalendarDay[];
}

export async function isTradingDay(date = getESTDate()): Promise<boolean> {
  const day = formatEstDate(date);
  return (await fetchSessions(day, day)).length > 0;
}

const PREVIOUS_DAY_LOOKBACK_DAYS = 14;

/** Last Alpaca session strictly before `date` (NY wall-clock). */
export async function getPreviousTradingDay(date = getESTDate()): Promise<string | null> {
  const end = formatEstDate(date);
  const start = new Date(date.getTime());
  start.setDate(start.getDate() - PREVIOUS_DAY_LOOKBACK_DAYS);

  const sessions = await fetchSessions(formatEstDate(start), end);
  return sessions.filter(session => session.date < end).at(-1)?.date ?? null;
}

export async function queryRequiredWatchlistTradingDay(
  date = getESTDate(),
): Promise<string | null> {
  const todayIsTrading = await isTradingDay(date);
  const previousTradingDay = await getPreviousTradingDay(date);
  return resolveRequiredWatchlistTradingDay({
    todayNy: formatEstDate(date),
    todayIsTrading,
    minutesSinceMidnight: minutesSinceMidnight(date),
    screenerMinutes: config.session.screenerHour * 60 + config.session.screenerMinute,
    previousTradingDay,
    // The radar always studies the last completed US close. The legacy
    // EVENING_SCREENER_ENABLED=false path returns null on a holiday and
    // before 09:15 NY, which makes `npm run scan` unusable.
  });
}
