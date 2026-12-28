import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runScheduledScan, type ScheduledScanDeps } from '../src/scheduledScan';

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
