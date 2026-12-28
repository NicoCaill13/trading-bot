import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isScanOverdue,
  nextScanInstant,
  runScheduledScan,
  type ScheduledScanDeps,
} from '../src/scheduledScan';

function harness(overrides: Partial<ScheduledScanDeps> = {}) {
  const seen = { scans: 0, failures: 0, waits: 0, tradingDay: false };
  const deps: ScheduledScanDeps = {
    isTradingDay: async () => true,
    scan: async () => { seen.scans++; },
    onTradingDay: value => { seen.tradingDay = value; },
    onFailure: async () => { seen.failures++; },
    waitBeforeRetry: async () => { seen.waits++; },
    maxAttempts: 3,
    ...overrides,
  };
  return { deps, seen };
}

describe('runScheduledScan', () => {
  it('scans once on a trading day', async () => {
    const { deps, seen } = harness();
    assert.equal(await runScheduledScan(deps), 'scanned');
    assert.deepEqual(seen, { scans: 1, failures: 0, waits: 0, tradingDay: true });
  });

  it('skips a real holiday without any alert', async () => {
    const { deps, seen } = harness({ isTradingDay: async () => false });
    assert.equal(await runScheduledScan(deps), 'market_closed');
    assert.deepEqual(seen, { scans: 0, failures: 0, waits: 0, tradingDay: false });
  });

  it('retries a calendar outage, then scans', async () => {
    let calls = 0;
    const { deps, seen } = harness({
      isTradingDay: async () => {
        if (++calls === 1) throw new Error('ECONNRESET');
        return true;
      },
    });
    assert.equal(await runScheduledScan(deps), 'scanned');
    assert.deepEqual(seen, { scans: 1, failures: 1, waits: 1, tradingDay: true });
  });

  it('keeps the day due for the watchdog when the calendar never answers', async () => {
    const { deps, seen } = harness({
      isTradingDay: async () => { throw new Error('ECONNRESET'); },
    });
    assert.equal(await runScheduledScan(deps), 'failed');
    assert.deepEqual(seen, { scans: 0, failures: 3, waits: 2, tradingDay: true });
  });
});

const SCHEDULE = { hour: 14, minute: 0, timeZone: 'Europe/Paris' };

describe('nextScanInstant', () => {
  it('returns today before the slot and tomorrow from the slot on', () => {
    const next = (iso: string) => nextScanInstant(Date.parse(iso), SCHEDULE).toISOString();
    assert.equal(next('2026-12-01T12:59:59.000Z'), '2026-12-01T13:00:00.000Z');
    assert.equal(next('2026-12-01T13:00:00.000Z'), '2026-12-02T13:00:00.000Z');
  });

  it('keeps the Paris hour across a clock change', () => {
    const next = nextScanInstant(Date.parse('2026-10-24T12:30:00Z'), SCHEDULE);
    assert.equal(next.toISOString(), '2026-10-25T13:00:00.000Z');
  });
});

describe('isScanOverdue', () => {
  const at = (iso: string, lastScanAt: string | null) =>
    isScanOverdue(Date.parse(iso), lastScanAt, SCHEDULE);

  it('waits for the slot when the process starts before it', () => {
    assert.equal(at('2026-12-01T12:59:00Z', '2026-11-30T13:02:00Z'), false);
  });

  it('catches up when the process starts after a missed slot', () => {
    assert.equal(at('2026-12-01T17:00:00Z', '2026-11-30T13:02:00Z'), true);
    assert.equal(at('2026-12-01T17:00:00Z', null), true);
    assert.equal(at('2026-12-01T17:00:00Z', 'corrupt'), true);
  });

  it('does not scan twice when today was already scanned', () => {
    assert.equal(at('2026-12-01T17:00:00Z', '2026-12-01T13:02:00Z'), false);
  });
});
