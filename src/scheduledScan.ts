import { estCalendarDayKey, toZonedDate, zonedWallTimeToUtc } from './utils';

export interface ScanSchedule {
  hour: number;
  minute: number;
  timeZone: string;
}

/** Instant of the daily slot, `dayOffset` days after the wall-clock day of `atMs`. */
function slotInstant(atMs: number, schedule: ScanSchedule, dayOffset: number): Date {
  const wall = toZonedDate(new Date(atMs), schedule.timeZone);
  wall.setDate(wall.getDate() + dayOffset);
  return zonedWallTimeToUtc(wall, schedule.hour, schedule.minute, schedule.timeZone);
}

export function nextScanInstant(fromMs: number, schedule: ScanSchedule): Date {
  const today = slotInstant(fromMs, schedule, 0);
  return today.getTime() > fromMs ? today : slotInstant(fromMs, schedule, 1);
}

/**
 * True when a process starting at `nowMs` missed today's slot. The day is the
 * one of the schedule zone, as in the watchdog's own freshness rule.
 */
export function isScanOverdue(
  nowMs: number,
  lastScanAt: string | null,
  schedule: ScanSchedule,
): boolean {
  if (nowMs < slotInstant(nowMs, schedule, 0).getTime()) return false;
  const lastScan = new Date(lastScanAt ?? Number.NaN);
  if (Number.isNaN(lastScan.getTime())) return true;
  const dayKey = (instant: Date): string =>
    estCalendarDayKey(toZonedDate(instant, schedule.timeZone));
  return dayKey(lastScan) !== dayKey(new Date(nowMs));
}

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
