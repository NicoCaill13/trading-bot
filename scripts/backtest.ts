/**
 * Replays the live signal engine over several years of daily bars.
 *
 *   npm run backtest                 development period, 2020 to 2024
 *   npm run backtest -- --holdout    validation period, 2025 onwards
 *   npm run backtest -- --cached     statistics only, on the last replay
 *
 * Tune on the development period only. Every look at the holdout spends it.
 */

import { fork } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../src/config';
import { writeJsonAtomic } from '../src/jsonStore';
import { combineRegimes } from '../src/marketRegime';
import {
  assessBenchmark,
  emptyFunnel,
  evaluateSession,
  passesLiquidityGate,
  selectPublishedCards,
  type SymbolSeries,
} from '../src/signalEngine';
import { roundTripFeeEur } from '../src/tradeRepublic';
import {
  downloadHistory,
  futureSplitFactor,
  loadHistory,
  rescaleBars,
  type HistorySeries,
} from './lib/backtestHistory';
import {
  clusteredMean,
  FORWARD_SESSIONS,
  simulateBook,
  type Signal,
  type Trade,
} from './lib/backtestSim';
import type { DatedDailyBar } from '../src/types';

const DEVELOPMENT_YEARS = [2020, 2021, 2022, 2023, 2024];
const HOLDOUT_YEARS = [2025, 2026];
const PARALLEL_YEARS = 5;
/** Same depth as the live scan: 525 calendar days. */
const WINDOW_SESSIONS = 362;
const WARMUP_DAYS = 540;
const FORWARD_DAYS = 60;
/** Spread and slippage paid on each side, on top of the broker fee. */
const SLIPPAGE_PER_SIDE = 0.001;
const SIGNALS_DIR = path.resolve('data/backtest/signals');

const signalsPath = (year: number): string => path.join(SIGNALS_DIR, `${year}.json`);

function shiftDay(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

interface IndexedSeries extends HistorySeries {
  position: Map<string, number>;
}

function regimeOn(benchmarks: readonly IndexedSeries[], day: string): string {
  const regimes = benchmarks.flatMap(({ symbol, bars, position }) => {
    const index = position.get(day);
    return index === undefined ? [] : assessBenchmark(symbol, bars.slice(0, index + 1)) ?? [];
  });
  return combineRegimes(regimes).status;
}

async function replayYear(year: number): Promise<void> {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const history = await loadHistory(shiftDay(from, -WARMUP_DAYS), shiftDay(to, FORWARD_DAYS));
  const indexed: IndexedSeries[] = history.map(series => ({
    ...series,
    position: new Map(series.bars.map((bar, index) => [bar.day, index])),
  }));
  const benchmarks = indexed.filter(({ symbol }) => config.universe.benchmarks.includes(symbol));
  const stocks = indexed.filter(({ symbol }) => !config.universe.benchmarks.includes(symbol));
  if (benchmarks.length !== config.universe.benchmarks.length) {
    throw new Error('[BACKTEST] Benchmark history missing');
  }
  const dataEnd = benchmarks[0].lastDay;
  const sessions = benchmarks[0].bars.map(bar => bar.day).filter(day => day >= from && day <= to);

  const signals: Signal[] = [];
  for (const day of sessions) {
    const liquid: SymbolSeries[] = [];
    const futures = new Map<string, { forward: DatedDailyBar[]; delisted: boolean }>();
    for (const { symbol, bars, splits, position, lastDay } of stocks) {
      const index = position.get(day);
      if (index === undefined) continue;
      const factor = futureSplitFactor(splits, day);
      const recent = bars.slice(Math.max(0, index + 1 - config.universe.dollarVolumeDays), index + 1);
      if (!passesLiquidityGate(rescaleBars(recent, factor), day)) continue;
      const window = bars.slice(Math.max(0, index + 1 - WINDOW_SESSIONS), index + 1);
      liquid.push({ symbol, exchange: 'NASDAQ', bars: rescaleBars(window, factor) });
      const forward = rescaleBars(bars.slice(index + 1, index + 1 + FORWARD_SESSIONS), factor);
      futures.set(symbol, {
        forward,
        delisted: forward.length < FORWARD_SESSIONS && lastDay < shiftDay(dataEnd, -7),
      });
    }
    const cards = selectPublishedCards(evaluateSession(liquid, emptyFunnel(liquid.length)));
    if (cards.length === 0) continue;
    const regime = regimeOn(benchmarks, day);
    for (const card of cards) {
      const future = futures.get(card.symbol);
      if (future === undefined) continue;
      const { symbol, track, pattern, state, masterScore, pivot, stop, target2r } = card;
      signals.push({
        day,
        regime,
        card: { symbol, track, pattern, state, masterScore, pivot, stop, target2r },
        ...future,
      });
    }
  }
  await writeJsonAtomic(signalsPath(year), signals);
  console.log(`${year}: ${sessions.length} sessions, ${stocks.length} stocks, ${signals.length} signals`);
}

function replayInChild(year: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = fork(__filename, ['--year', String(year)]);
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`[BACKTEST] Replay of ${year} failed (exit ${code})`));
    });
  });
}

async function replay(years: readonly number[]): Promise<void> {
  const queue = [...years];
  const lane = async (): Promise<void> => {
    for (let year = queue.shift(); year !== undefined; year = queue.shift()) await replayInChild(year);
  };
  await Promise.all(Array.from({ length: PARALLEL_YEARS }, lane));
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;

function report(years: readonly number[], signals: readonly Signal[], spy: HistorySeries): void {
  const { trades, unfilled, incomplete } = simulateBook(signals, config.patterns.maxExtensionPct);
  const spyBars = new Map(spy.bars.map(bar => [bar.day, bar]));
  const cost = roundTripFeeEur(config.tradeRepublic) / config.tradeRepublic.minTicketEur +
    2 * SLIPPAGE_PER_SIDE;
  const excess = ({ entryDay, exitDay, returnPct }: Trade): number => {
    const start = spyBars.get(entryDay);
    const end = spyBars.get(exitDay);
    return start && end ? returnPct - (end.close / start.open - 1) : returnPct;
  };

  console.log(`\n${years[0]}-${years[years.length - 1]}: ${signals.length} cards, ` +
    `${trades.length} trades, ${unfilled} never filled, ${incomplete} still open at data end`);
  console.log(`Cost per round trip: ${pct(cost)} (fees on a ${config.tradeRepublic.minTicketEur} EUR ` +
    'ticket plus slippage). News filter not applied to episodic pivots.');
  console.log('R and its 95% interval are gross. "vs SPY" is gross, over the same days.\n');
  console.log(['group'.padEnd(30), 'n'.padStart(6), 'win'.padStart(7), 'R'.padStart(7),
    '+-'.padStart(6), 'gross'.padStart(7), 'vs SPY'.padStart(7), 'net'.padStart(7)].join(' '));

  const line = (label: string, rows: readonly Trade[]): void => {
    const stat = clusteredMean(rows.map(trade => {
      const monday = new Date(`${trade.entryDay}T00:00:00Z`);
      const cluster = shiftDay(trade.entryDay, -((monday.getUTCDay() + 6) % 7));
      return { value: trade.r, cluster };
    }));
    if (stat === null) return;
    const average = (pick: (trade: Trade) => number): number =>
      rows.reduce((sum, trade) => sum + pick(trade), 0) / rows.length;
    const gross = average(trade => trade.returnPct);
    console.log([
      label.padEnd(30),
      String(rows.length).padStart(6),
      pct(rows.filter(trade => trade.r > 0).length / rows.length).padStart(7),
      stat.mean.toFixed(2).padStart(7),
      stat.margin.toFixed(2).padStart(6),
      pct(gross).padStart(7),
      pct(average(excess)).padStart(7),
      pct(gross - cost).padStart(7),
    ].join(' '));
  };
  const groupBy = (rows: readonly Trade[], key: (trade: Trade) => string): void => {
    for (const label of [...new Set(rows.map(key))].sort()) {
      line(label, rows.filter(trade => key(trade) === label));
    }
    console.log('');
  };

  line('ALL', trades);
  console.log('');
  groupBy(trades, ({ signal }) => signal.card.pattern);
  groupBy(trades, ({ signal }) => `${signal.card.track} ${signal.regime}`);
  groupBy(trades, trade => trade.entryDay.slice(0, 4));
  groupBy(
    trades.filter(({ signal }) => signal.card.track === 'TREND'),
    ({ signal }) => `TREND score ${Math.floor(Math.min(99, signal.card.masterScore) / 10) * 10}+`,
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const yearFlag = args.indexOf('--year');
  if (yearFlag >= 0) return replayYear(Number(args[yearFlag + 1]));

  const years = args.includes('--holdout') ? HOLDOUT_YEARS : DEVELOPMENT_YEARS;
  if (!args.includes('--cached')) {
    await downloadHistory(new Date().toISOString().slice(0, 10), line => console.log(line));
    if (args.includes('--download')) return;
    await replay(years);
  }
  const signals: Signal[] = [];
  for (const year of years) {
    signals.push(...JSON.parse(await fs.readFile(signalsPath(year), 'utf8')) as Signal[]);
  }
  const span = await loadHistory(`${years[0]}-01-01`, `${years[years.length - 1] + 1}-03-31`);
  const spy = span.find(({ symbol }) => symbol === 'SPY');
  if (spy === undefined) throw new Error('[BACKTEST] SPY history missing');
  report(years, signals, spy);
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
