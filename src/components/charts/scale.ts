/** "Nice" linear scale ticks (1, 2, 5 × 10ⁿ) covering [min, max], always including 0. */
export function niceTicks(min: number, max: number, target = 4): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (lo === hi) return [0, 1];
  const raw = (hi - lo) / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

/**
 * Axis labels with just enough decimals to tell neighbouring ticks apart: a range like
 * $1.70M–$1.78M reads "$1.70M, $1.72M, …" instead of "$1.7M" on every tick.
 */
export function tickLabels(
  ticks: readonly number[],
  format: (value: number, fractionDigits: number) => string,
  maxDigits = 4,
): string[] {
  let labels: string[] = [];
  for (let digits = 1; digits <= maxDigits; digits++) {
    labels = ticks.map((t) => format(t, digits));
    if (labels.every((l, i) => i === 0 || l !== labels[i - 1])) break;
  }
  return labels;
}
