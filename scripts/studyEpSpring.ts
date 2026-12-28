/**
 * Decides H1, H2 and H3 of prereg-ep-spring.md, on 2020-2024 only.
 * Needs the signals saved by `npm run backtest`.
 *
 * Run once: npx tsx scripts/studyEpSpring.ts
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../src/config';
import { computeAdrPct, passesAdrGate } from '../src/screenerMath';
import { passesLiquidityGate } from '../src/signalEngine';
import {
  DEVELOPMENT_CUTOFF,
  futureSplitFactor,
  historyWindow,
  loadHistory,
  rescaleBars,
  shiftDay,
  type HistorySeries,
} from './lib/backtestHistory';
import { clusteredMean, FORWARD_SESSIONS, simulateTrade, type Signal } from './lib/backtestSim';
import {
  buildBook,
  curveStats,
  matchDrawdown,
  ROUND_TRIP_COST,
  simulatePortfolio,
  simulateTrailingExit,
  TRAIL_HOLD,
  TRAIL_SMA,
  type StudyTrade,
} from './lib/epSpringStudy';
import type { DatedDailyBar } from '../src/types';

const YEARS = [2020, 2021, 2022, 2023, 2024];
/** Enough calendar days for 60 sessions after the last signal of a year. */
const FORWARD_DAYS = 100;
const DRAWS = 100;
const Z_THREE_TESTS = 2.394;
const Z_95 = 1.96;
const SPY_SMA = 200;

interface Candidate {
  signal: Signal;
  history: DatedDailyBar[];
  spyAboveSma: boolean;
  /** Sessions between the signal and the cutoff, from the calendar alone. */
  sessionsLeft: number;
}

/** Mean return of the liquid, volatile names of the signal session over the same dates. */
type Peers = (trade: StudyTrade) => number;

interface Hypothesis {
  name: string;
  trades: StudyTrade[];
  baseline: { label: string; trades: StudyTrade[] };
  mustBeat?: boolean;
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};
const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;
const net = (trade: StudyTrade): number => trade.returnPct - ROUND_TRIP_COST;
const weekOf = (day: string): string =>
  shiftDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const inYear = (trade: StudyTrade, year: number): boolean => trade.entryDay.startsWith(`${year}`);

function interval(trades: readonly StudyTrade[], pick: (trade: StudyTrade) => number, z: number) {
  const stat = clusteredMean(
    trades.map(trade => ({ value: pick(trade), cluster: weekOf(trade.entryDay) })),
  );
  if (stat === null) return { mean: NaN, margin: NaN, low: NaN };
  const margin = (stat.margin / 1.96) * z;
  return { mean: stat.mean, margin, low: stat.mean - margin };
}

function seededRandom(seed: number): () => number {
  let state = seed * 7_919 + 1;
  return () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647;
}

/** Exits of the live rules. The path is complete by date, so a short one means delisted. */
function currentExit(signal: Signal): StudyTrade | null {
  const result = simulateTrade({ ...signal, delisted: true }, config.patterns.maxExtensionPct);
  return result.kind === 'trade' ? { ...result.trade, exitAtOpen: false } : null;
}

async function loadYear(year: number, calendar: readonly string[]) {
  const file = path.resolve(`data/backtest/signals/${year}.json`);
  const saved = (JSON.parse(await fs.readFile(file, 'utf8')) as Signal[])
    .filter(({ card }) => card.pattern === 'EPISODIC_PIVOT' || card.pattern === 'WYCKOFF_SPRING');
  const history = await loadHistory(historyWindow(year, FORWARD_DAYS));
  const bySymbol = new Map(history.map(series => [series.symbol, series]));
  const spy = bySymbol.get('SPY');
  if (spy === undefined) throw new Error('[STUDY] SPY history missing');
  const position = new Map(calendar.map((day, index) => [day, index]));

  const candidates = saved.map((signal): Candidate => {
    const series = bySymbol.get(signal.card.symbol);
    const at = position.get(signal.day);
    if (series === undefined || at === undefined) {
      throw new Error(`[STUDY] ${signal.card.symbol} ${signal.day}: history missing`);
    }
    const pathEnd = calendar[Math.min(at + TRAIL_HOLD, calendar.length - 1)];
    const factor = futureSplitFactor(series.splits, signal.day);
    const until = series.bars.findIndex(bar => bar.day === signal.day) + 1;
    const spyCloses = spy.bars.filter(bar => bar.day <= signal.day).slice(-SPY_SMA)
      .map(bar => bar.close);
    if (spyCloses.length < SPY_SMA) throw new Error('[STUDY] SPY SMA200 history missing');
    return {
      signal: {
        ...signal,
        forward: rescaleBars(series.bars.slice(until).filter(bar => bar.day <= pathEnd), factor),
      },
      history: rescaleBars(series.bars.slice(Math.max(0, until - TRAIL_SMA), until), factor),
      spyAboveSma: spyCloses[SPY_SMA - 1] > mean(spyCloses),
      sessionsLeft: calendar.length - 1 - at,
    };
  });

  const pools = new Map<string, HistorySeries[]>();
  const poolOn = (day: string): HistorySeries[] => {
    const known = pools.get(day);
    if (known) return known;
    const pool = history.filter(({ symbol, bars, splits }) => {
      if (config.universe.benchmarks.includes(symbol)) return false;
      const until = bars.findIndex(bar => bar.day === day) + 1;
      if (until === 0) return false;
      const recent = rescaleBars(
        bars.slice(Math.max(0, until - config.universe.dollarVolumeDays - 1), until),
        futureSplitFactor(splits, day),
      );
      if (!passesLiquidityGate(recent, day)) return false;
      const adr = computeAdrPct(recent, config.universe.adrLookbackDays);
      return adr !== null && passesAdrGate(adr, config.universe.minAdrPct);
    });
    pools.set(day, pool);
    return pool;
  };
  const peers: Peers = ({ signal, entryDay, exitDay, exitAtOpen }) => mean(
    poolOn(signal.day).flatMap(({ bars }) => {
      const from = bars.findIndex(bar => bar.day === entryDay);
      if (from < 0) return [];
      let to = from;
      while (to + 1 < bars.length && bars[to + 1].day <= exitDay) to++;
      const sold = exitAtOpen && bars[to].day === exitDay ? bars[to].open : bars[to].close;
      return [sold / bars[from].open - 1];
    }),
  );
  return { candidates, peers };
}

function judge(
  { name, trades, baseline, mustBeat }: Hypothesis,
  excess: ReadonlyMap<StudyTrade, number>,
  calendar: readonly string[],
  spyCloses: readonly number[],
): void {
  console.log(`\n=== ${name}`);
  const verdicts: boolean[] = [];
  const row = (label: string, ok: boolean, detail: string): void => {
    verdicts.push(ok);
    console.log(`${ok ? 'OK' : 'KO'}  ${label.padEnd(22)} ${detail}`);
  };
  const netMean = (rows: readonly StudyTrade[]): number => mean(rows.map(net));

  row('1 size', trades.length >= 80, `${trades.length} trades (>= 80)`);

  const gain = interval(trades, net, Z_THREE_TESTS);
  row('2 net gain', gain.low > 0,
    `mean ${pct(gain.mean)} +- ${pct(gain.margin)} at 98.3%, low bound ${pct(gain.low)}`);

  const best = [...trades].sort((a, b) => b.returnPct - a.returnPct);
  const withoutBest = netMean(best.slice(5));
  row('3 without top 5', withoutBest > 0, pct(withoutBest));

  const perYear = YEARS.map(year => trades.filter(trade => inYear(trade, year)));
  const leftOut = YEARS.map(year => netMean(trades.filter(trade => !inYear(trade, year))));
  const positive = perYear.filter(rows => rows.length > 0 && netMean(rows) > 0).length;
  row('4 years', leftOut.every(value => value > 0) && positive >= 3,
    `${positive}/5 positive; ` +
    YEARS.map((year, i) => `${year} n=${perYear[i].length} ` +
      `${perYear[i].length ? pct(netMean(perYear[i])) : '-'} (without: ${pct(leftOut[i])})`).join('; '));

  const edge = interval(trades, trade => excess.get(trade) ?? NaN, Z_95);
  row('5 selection', edge.low > 0,
    `excess ${pct(edge.mean)} +- ${pct(edge.margin)} at 95%, low bound ${pct(edge.low)}`);

  const draws = Array.from({ length: DRAWS }, (_, i) => {
    const { equity, taken } = simulatePortfolio(trades, calendar, seededRandom(i + 1));
    return { ...curveStats([calendar[0], ...calendar], equity), taken };
  });
  const annual = median(draws.map(draw => draw.annualReturn));
  const drawdown = median(draws.map(draw => draw.maxDrawdown));
  const mix = matchDrawdown(calendar, spyCloses, drawdown);
  row('6 versus SPY mix', annual > mix.annualReturn,
    `${pct(annual)}/year, max drawdown ${pct(drawdown)}, ${median(draws.map(d => d.taken))} trades ` +
    `taken; mix ${pct(mix.annualReturn)}/year with ${pct(mix.weight)} SPY`);

  if (mustBeat) {
    const other = baseline.trades;
    row('7 rejected are worse', other.length > 0 && netMean(other) < gain.mean,
      `kept ${pct(gain.mean)} (n=${trades.length}), rejected ${pct(netMean(other))} ` +
      `(n=${other.length}); rejected by year ` +
      YEARS.map(year => `${year} n=${other.filter(trade => inYear(trade, year)).length}`).join(', '));
  } else console.log('--  7 rejected are worse   H2 only');

  console.log(`=> ${verdicts.every(Boolean) ? 'PASS' : 'REJECTED'}`);

  const describeRows = (label: string, rows: readonly StudyTrade[]): void => {
    if (rows.length === 0) return;
    const stat = interval(rows, net, Z_95);
    const held = mean(rows.map(trade =>
      trade.signal.forward.findIndex(bar => bar.day === trade.exitDay) + 1));
    console.log(`    ${label.padEnd(24)} n=${rows.length} net ${pct(stat.mean)} +- ` +
      `${pct(stat.margin)} (95%) median ${pct(median(rows.map(net)))} ` +
      `win ${pct(rows.filter(trade => net(trade) > 0).length / rows.length)} held ${held.toFixed(1)}`);
  };
  describeRows('tested', trades);
  describeRows(baseline.label, baseline.trades);
  const jumps = trades.filter(({ signal, exitDay }) => signal.forward.some((bar, i, bars) =>
    i > 0 && bar.day <= exitDay && Math.abs(bar.open / bars[i - 1].close - 1) > 0.4));
  console.log(`    overnight moves above 40%: ${jumps.map(trade =>
    `${trade.signal.card.symbol} ${trade.entryDay} ${pct(trade.returnPct)}`).join(', ') || 'none'}`);
}

async function main(): Promise<void> {
  const benchmark = (await loadHistory({ from: `${YEARS[0]}-01-01`, to: DEVELOPMENT_CUTOFF }))
    .find(({ symbol }) => symbol === 'SPY');
  if (benchmark === undefined) throw new Error('[STUDY] SPY history missing');
  const calendar = benchmark.bars.map(bar => bar.day);

  const candidates: Candidate[] = [];
  const peersByYear = new Map<string, Peers>();
  const excess = new Map<StudyTrade, number>();
  const measure = (trades: readonly StudyTrade[]): void => {
    for (const trade of trades) {
      const peers = peersByYear.get(trade.signal.day.slice(0, 4));
      if (peers) excess.set(trade, trade.returnPct - peers(trade));
    }
  };
  for (const year of YEARS) {
    const loaded = await loadYear(year, calendar);
    candidates.push(...loaded.candidates);
    peersByYear.set(String(year), loaded.peers);
  }

  const histories = new Map(candidates.map(({ signal, history }) => [signal, history]));
  const trailing = (signal: Signal): StudyTrade | null =>
    simulateTrailingExit(signal, histories.get(signal) ?? []);
  const eligible = (sessions: number, pattern?: string): Candidate[] => candidates.filter(
    ({ signal, sessionsLeft }) =>
      sessionsLeft >= sessions && (pattern === undefined || signal.card.pattern === pattern),
  );
  const exitStudy = (name: string, pattern: string): Hypothesis => {
    const pool = eligible(TRAIL_HOLD, pattern);
    const trades = buildBook(pool.map(({ signal }) => signal), trailing);
    console.log(`${name}: ${eligible(0, pattern).length} signals, ${pool.length} with ` +
      `${TRAIL_HOLD} sessions, last on ${pool[pool.length - 1].signal.day}`);
    return {
      name,
      trades,
      baseline: {
        label: 'current exit, same trades',
        trades: trades.map(({ signal }) => currentExit(signal)).filter(trade => trade !== null),
      },
    };
  };
  const h1 = exitStudy('H1 EP, SMA20 exit', 'EPISODIC_PIVOT');
  const pool = eligible(FORWARD_SESSIONS);
  const side = (above: boolean): StudyTrade[] => buildBook(
    pool.filter(({ spyAboveSma }) => spyAboveSma === above).map(({ signal }) => signal), currentExit,
  );
  const h2: Hypothesis = {
    name: 'H2 EP + spring, SPY above SMA200',
    trades: side(true),
    baseline: { label: 'rejected by the filter', trades: side(false) },
    mustBeat: true,
  };
  const h3 = exitStudy('H3 spring, SMA20 exit', 'WYCKOFF_SPRING');

  const spyCloses = benchmark.bars.map(bar => bar.close);
  for (const hypothesis of [h1, h2, h3]) {
    measure(hypothesis.trades);
    judge(hypothesis, excess, calendar, spyCloses);
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
