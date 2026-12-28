/**
 * Projects any instant onto a zone's wall-clock. The returned Date carries that
 * zone's calendar fields in its local getters — it is a wall-clock carrier, not
 * a valid instant, and must never be compared to Date.now().
 */
export function toZonedDate(instant: Date, timeZone: string): Date {
  return new Date(instant.toLocaleString('en-US', { timeZone }));
}

/** America/New_York wall-clock carrier. See `toZonedDate`. */
export function toESTDate(instant: Date): Date {
  return toZonedDate(instant, 'America/New_York');
}

export function getESTDate(): Date {
  return toESTDate(new Date());
}

/** Minutes since local midnight for a wall-clock carrier from toESTDate(). */
export function minutesSinceMidnight(est: Date): number {
  return est.getHours() * 60 + est.getMinutes();
}

/**
 * YYYY-MM-DD key from a wall-clock carrier. Uses local getters on purpose:
 * toISOString would re-project the carrier to UTC and shift the calendar day.
 */
export function estCalendarDayKey(est: Date): string {
  const month = String(est.getMonth() + 1).padStart(2, '0');
  const day = String(est.getDate()).padStart(2, '0');
  return `${est.getFullYear()}-${month}-${day}`;
}

/**
 * Convert a wall-clock time on the given calendar day to a UTC instant.
 * The calendar day is read from the carrier's local getters. One refinement
 * pass absorbs a DST gap or overlap.
 */
export function zonedWallTimeToUtc(
  wallCalendarDay: Date,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const year = wallCalendarDay.getFullYear();
  const month = wallCalendarDay.getMonth() + 1;
  const day = wallCalendarDay.getDate();

  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsetMs = zoneOffsetMsAt(new Date(utcGuess), timeZone);
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0) - offsetMs;
  const offset2 = zoneOffsetMsAt(new Date(utc), timeZone);
  utc = Date.UTC(year, month - 1, day, hour, minute, 0) - offset2;
  return new Date(utc);
}

/** America/New_York wall time to UTC. See `zonedWallTimeToUtc`. */
export function nyWallTimeToUtc(
  estCalendarDay: Date,
  hour: number,
  minute: number,
): Date {
  return zonedWallTimeToUtc(estCalendarDay, hour, minute, 'America/New_York');
}

function zoneOffsetMsAt(instant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = dtf.formatToParts(instant);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour === '24' ? '0' : map.hour),
    Number(map.minute),
    Number(map.second),
  );
  return asUtc - instant.getTime();
}

/**
 * Latest instant a feed will actually serve, for a requested query end.
 *
 * A SIP plan without real-time entitlement rejects any window whose end falls
 * inside the delay period, and rejects the whole request with 403 rather than
 * truncating it. Callers must clamp up front: the failure is indistinguishable
 * from a credentials problem once it surfaces.
 */
export function clampQueryEnd(
  requestedEnd: Date,
  feed: 'iex' | 'sip',
  sipDelayMs: number,
  now: Date = new Date(),
): Date {
  if (feed !== 'sip') return requestedEnd;
  const latest = new Date(now.getTime() - sipDelayMs);
  return requestedEnd.getTime() > latest.getTime() ? latest : requestedEnd;
}

/** Narrows an untyped JSON value to a plain object, so fields can be checked one by one. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Escapes text placed inside HTML markup (not inside an attribute). */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  // Axios / SDK errors expose response.data or response.status
  if (typeof err === 'object' && err !== null) {
    const e = err as Record<string, unknown>;
    const status  = (e['response'] as Record<string, unknown> | undefined)?.['status'];
    const data    = (e['response'] as Record<string, unknown> | undefined)?.['data'];
    const msg     = e['message'];
    if (status !== undefined) return `HTTP ${status}: ${JSON.stringify(data ?? msg)}`;
    if (msg !== undefined)    return String(msg);
    return JSON.stringify(err);
  }
  return String(err);
}
