import config from './config';
import { createHeartbeatWriter, readHeartbeat } from './heartbeat';
import { createLogger } from './logger';
import { isTradingDay } from './marketCalendar';
import { alertCritical } from './notifier';
import { isScanOverdue, nextScanInstant, runScheduledScan } from './scheduledScan';
import { runSwingScan } from './screener';
import type { HeartbeatSnapshot, SessionPhase } from './types';
import {
  estCalendarDayKey,
  getESTDate,
  toErrorMessage,
} from './utils';

const log = createLogger('SYSTEM');

const MAX_SCAN_ATTEMPTS = 3;
const SCAN_RETRY_DELAY_MS = 5 * 60_000;

interface RuntimeState {
  startedAt: string;
  phase: SessionPhase;
  phaseSince: string;
  tradingDay: boolean;
  lastScanAt: string | null;
  reportTradingDay: string | null;
  candidateCount: number;
}

function parseArgs(argv: readonly string[]): { once: boolean; date: string | null } {
  let once = false;
  let date: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--once') once = true;
    if (arg === '--date') {
      date = argv[i + 1] ?? null;
      if (date === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new Error('[SYSTEM] --date expects YYYY-MM-DD');
      }
      i++;
    }
  }
  return { once: once || date !== null, date };
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  // Read before the writer starts and overwrites the previous process's file.
  const previous = readHeartbeat(config.paths.heartbeat);
  const state: RuntimeState = {
    startedAt: new Date().toISOString(),
    phase: 'idle',
    phaseSince: new Date().toISOString(),
    tradingDay: false,
    lastScanAt: previous?.lastScanAt ?? null,
    reportTradingDay: previous?.reportTradingDay ?? null,
    candidateCount: previous?.candidateCount ?? 0,
  };

  const setPhase = (phase: SessionPhase): void => {
    if (state.phase === phase) return;
    state.phase = phase;
    state.phaseSince = new Date().toISOString();
  };

  const heartbeat = createHeartbeatWriter(
    config.paths.heartbeat,
    config.health.heartbeatIntervalMs,
    (): HeartbeatSnapshot => ({
      writtenAt: new Date().toISOString(),
      startedAt: state.startedAt,
      pid: process.pid,
      sessionPhase: state.phase,
      sessionPhaseSince: state.phaseSince,
      tradingDay: state.tradingDay,
      lastScanAt: state.lastScanAt,
      reportTradingDay: state.reportTradingDay,
      candidateCount: state.candidateCount,
    }),
  );
  heartbeat.start();

  const scan = async (date: string | null): Promise<void> => {
    setPhase('scanning');
    const report = await runSwingScan(date ?? undefined);
    // A replay is not today's scan: it must not cancel a catch-up.
    if (date === null) {
      state.lastScanAt = new Date().toISOString();
      state.reportTradingDay = report.tradingDay;
      state.candidateCount = report.cards.length;
      state.tradingDay = true;
      heartbeat.flush();
    }
    setPhase('idle');
  };

  if (args.once) {
    try {
      await scan(args.date);
    } catch (err) {
      const message = toErrorMessage(err);
      log.error(message);
      await alertCritical('Radar swing', message);
      heartbeat.stop();
      process.exitCode = 1;
      return;
    }
    heartbeat.stop();
    return;
  }

  log.info(
    `Swing study radar scheduled at ` +
    `${String(config.schedule.hour).padStart(2, '0')}:` +
    `${String(config.schedule.minute).padStart(2, '0')} ${config.schedule.timeZone}`,
  );

  const runSlot = async (): Promise<void> => {
    const outcome = await runScheduledScan({
      isTradingDay: () => isTradingDay(),
      scan: () => scan(null),
      onTradingDay: tradingDay => {
        state.tradingDay = tradingDay;
      },
      onFailure: async (err, attempt) => {
        const message = toErrorMessage(err);
        log.error(`Scan attempt ${attempt}/${MAX_SCAN_ATTEMPTS} failed: ${message}`);
        setPhase('idle');
        await alertCritical('Radar swing', message);
      },
      waitBeforeRetry: () => {
        log.info('Retrying in 5 min');
        return sleep(SCAN_RETRY_DELAY_MS);
      },
      maxAttempts: MAX_SCAN_ATTEMPTS,
    });
    if (outcome === 'market_closed') {
      log.info(`Market closed on ${estCalendarDayKey(getESTDate())} — scan skipped`);
    }
  };

  if (isScanOverdue(Date.now(), state.lastScanAt, config.schedule)) {
    log.info('Scan slot already passed today without a scan — catching up now');
    await runSlot();
  }

  for (;;) {
    const when = nextScanInstant(Date.now(), config.schedule);
    const waitMs = Math.max(0, when.getTime() - Date.now());
    log.info(`Next scan at ${when.toISOString()} (in ${Math.round(waitMs / 60000)} min)`);
    await sleep(waitMs);
    await runSlot();
  }
}

void main();
