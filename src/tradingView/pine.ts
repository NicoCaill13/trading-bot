import crypto from 'node:crypto';
import type { StudyCard } from '../types';

const PRICE_MERGE_EPSILON = 0.02;
type PineColorToken = 'teal' | 'green' | 'purple' | 'red' | 'orange';

interface PineLevel {
  price: number;
  colorToken: PineColorToken;
  label: string;
}

function roundPrice(value: number): number {
  return Math.round(value * 100) / 100;
}

function escapePineString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function sanitizeSpecLabel(raw: string): string {
  return escapePineString(raw.replace(/[;|]/g, ' ').trim());
}

export function computePineHash(code: string): string {
  return crypto.createHash('sha256').update(code, 'utf8').digest('hex');
}

/** Observed levels only: no entry, no target. */
function collectCardLevels(card: StudyCard): PineLevel[] {
  const isElastic = card.track === 'ELASTIC_BOUNCE' || card.pattern === 'ELASTIC_BOUNCE';
  const levels: PineLevel[] = [];
  const add = (
    price: number | null | undefined,
    colorToken: PineColorToken,
    label: string,
  ): void => {
    if (price !== null && price !== undefined) {
      levels.push({ price: roundPrice(price), colorToken, label });
    }
  };

  add(card.pivot, 'teal', isElastic ? 'Cloture reperee' : 'Pivot');
  if (isElastic && card.weeklyBollingerLower != null) {
    add(card.weeklyBollingerLower, 'green', 'Support BB W');
  } else add(card.weeklySupport, 'green', 'Support W');
  if (isElastic || !card.weeklyBlueSky) add(card.weeklyResistance, 'purple', 'Resistance W');
  add(card.stop, 'red', 'Invalidation');
  if (isElastic) add(card.sma5Daily, 'orange', 'MM5');

  return mergeCoincidentLevels(levels);
}

const COLOR_PRIORITY: Record<PineColorToken, number> = {
  red: 6,
  teal: 5,
  orange: 4,
  green: 2,
  purple: 1,
};

function mergeCoincidentLevels(levels: readonly PineLevel[]): PineLevel[] {
  const merged: PineLevel[] = [];
  for (const level of levels) {
    const existing = merged.find(
      item => Math.abs(item.price - level.price) <= PRICE_MERGE_EPSILON,
    );
    if (existing === undefined) {
      merged.push({ ...level });
      continue;
    }
    if (!existing.label.includes(level.label)) {
      existing.label = `${existing.label} / ${level.label}`;
    }
    if (COLOR_PRIORITY[level.colorToken] > COLOR_PRIORITY[existing.colorToken]) {
      existing.colorToken = level.colorToken;
    }
  }
  return merged;
}

function serializeCardLevels(card: StudyCard): string {
  return collectCardLevels(card)
    .map(level => `${level.price}|${level.colorToken}|${sanitizeSpecLabel(level.label)}`)
    .join(';');
}

/**
 * Deterministic Pine v6 overlay source for the published study cards.
 *
 * Levels are stored in a compact 1-line-per-ticker lookup table (`switch`)
 * and converted dynamically from USD to `syminfo.currency` (e.g. EUR when the
 * user switches the chart currency scale). Dynamic timestamps are omitted so
 * identical levels produce an identical SHA-256 hash and consume zero MCP calls.
 */
export function buildLevelsPineScript(cards: readonly StudyCard[]): string {
  const seen = new Set<string>();
  const uniqueCards: StudyCard[] = [];
  for (const card of cards) {
    const key = card.symbol.trim().toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueCards.push(card);
  }

  const specBlock: string[] = [];
  if (uniqueCards.length === 0) {
    specBlock.push('string rawSpec = ""');
  } else {
    specBlock.push('string rawSpec = switch syminfo.ticker');
    for (const card of uniqueCards) {
      const ticker = escapePineString(card.symbol.trim().toUpperCase());
      specBlock.push(`    "${ticker}" => "${serializeCardLevels(card)}"`);
    }
    specBlock.push('    => ""');
  }

  const lines: string[] = [
    '//@version=6',
    'indicator("Niveaux Bot IA", overlay=true, max_lines_count=100, max_labels_count=100)',
    '',
    'float rawFx = request.currency_rate(currency.USD, syminfo.currency, ignore_invalid_currency=true)',
    'float fxRate = na(rawFx) ? 1.0 : rawFx',
    '',
    'var line[] levelLines = array.new_line()',
    'var label[] levelLabels = array.new_label()',
    '',
    'clearLevels() =>',
    '    while array.size(levelLines) > 0',
    '        line.delete(array.pop(levelLines))',
    '    while array.size(levelLabels) > 0',
    '        label.delete(array.pop(levelLabels))',
    '',
    'resolveColor(string token) =>',
    '    switch token',
    '        "teal" => color.teal',
    '        "green" => color.green',
    '        "purple" => color.purple',
    '        "red" => color.red',
    '        "orange" => color.orange',
    '        => color.gray',
    '',
    'addLevel(float usdPrice, float rate, color col, string title) =>',
    '    float price = usdPrice * rate',
    '    string unit = str.length(syminfo.currency) > 0 ? " " + syminfo.currency : ""',
    '    string txt = title + " " + str.tostring(price, "0.00") + unit',
    '    array.push(levelLines, line.new(bar_index, price, bar_index + 1, price, extend=extend.both, color=col, width=2))',
    '    array.push(levelLabels, label.new(bar_index, price, txt, style=label.style_label_left, color=col, textcolor=color.white, size=size.small))',
    '',
    ...specBlock,
    '',
    'if barstate.islast',
    '    clearLevels()',
    '    if str.length(rawSpec) > 0',
    '        string[] entries = str.split(rawSpec, ";")',
    '        for entry in entries',
    '            string[] parts = str.split(entry, "|")',
    '            if array.size(parts) == 3',
    '                float usdPrice = str.tonumber(array.get(parts, 0))',
    '                color col = resolveColor(array.get(parts, 1))',
    '                string title = array.get(parts, 2)',
    '                if not na(usdPrice)',
    '                    addLevel(usdPrice, fxRate, col, title)',
    '',
    // TradingView rejects a script with no plot/line/label output at compile time.
    // Keep a hidden series so an empty day (no published cards) still compiles.
    'plot(na, title="", display=display.none)',
  ];

  return `${lines.join('\n')}\n`;
}
