

/**
 * SMA ending at `endExclusive` (exclusive index into closes).
 * Uses closes[endExclusive - period .. endExclusive - 1].
 */
export function computeSmaAt(
  closes: readonly number[],
  endExclusive: number,
  period: number,
): number | null {
  if (period < 1 || endExclusive < period) return null;

  const start = endExclusive - period;
  let sum = 0;
  for (let i = start; i < endExclusive; i++) {
    const c = closes[i];
    if (!(c > 0)) return null;
    sum += c;
  }
  return sum / period;
}
