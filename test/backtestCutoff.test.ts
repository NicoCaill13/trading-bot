import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEVELOPMENT_CUTOFF,
  forwardPath,
  historyWindow,
  loadHistory,
  shiftDay,
} from '../scripts/lib/backtestHistory';

const POISON = 999_999;
let directory: string;

/** Daily bars from 2018 to 2026. Every price after the cutoff is poisoned. */
function packed(symbol: string, price: number, lastDay = '2026-12-01') {
  const bars = [];
  for (let day = '2018-06-01'; day <= lastDay; day = shiftDay(day, 1)) {
    const value = day > DEVELOPMENT_CUTOFF ? POISON : price;
    bars.push([day, value, value, value, value, 1_000]);
  }
  return { symbol, splits: [], bars };
}

before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'backtest-cutoff-'));
  await fs.writeFile(
    path.join(directory, 'shard-000.json'),
    JSON.stringify([packed('SPY', 400), packed('GONE', 20, '2024-11-15')]),
  );
});
after(() => fs.rm(directory, { recursive: true, force: true }));

describe('development cutoff', () => {
  it('never lets a development year read a later price', async () => {
    for (const year of [2020, 2021, 2022, 2023, 2024]) {
      const history = await loadHistory(historyWindow(year), directory);
      assert.equal(history.length, 2, `year ${year}`);
      for (const { bars } of history) {
        assert.ok(bars.every(bar => bar.day <= DEVELOPMENT_CUTOFF), `year ${year}`);
        assert.ok(bars.every(bar => bar.close !== POISON), `year ${year}`);
      }
    }
  });

  it('reads up to the cutoff itself, and past it only for a holdout year', async () => {
    const [development] = await loadHistory(historyWindow(2024), directory);
    assert.equal(development.bars[development.bars.length - 1].day, DEVELOPMENT_CUTOFF);
    assert.ok(historyWindow(2025).to > DEVELOPMENT_CUTOFF);
  });

  it('drops a path cut by the cutoff but keeps a delisted one', async () => {
    const [live, gone] = await loadHistory(historyWindow(2024), directory);
    const at = (bars: typeof live.bars, day: string) => bars.findIndex(bar => bar.day === day);

    assert.equal(forwardPath(live.bars, at(live.bars, '2024-12-20'), 25, DEVELOPMENT_CUTOFF), null);
    assert.equal(
      forwardPath(live.bars, at(live.bars, '2024-12-01'), 25, DEVELOPMENT_CUTOFF)?.forward.length, 25,
    );
    const delisted = forwardPath(gone.bars, at(gone.bars, '2024-11-10'), 25, DEVELOPMENT_CUTOFF);
    assert.equal(delisted?.delisted, true);
    assert.equal(delisted?.forward.length, 5);
  });
});
