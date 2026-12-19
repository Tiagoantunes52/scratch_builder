export interface Distribution {
  p50: number;
  p95: number;
  p99: number;
}

/** Nearest-rank percentile of already sorted values; `p` is 0..1. */
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

export function distribution(values: readonly number[]): Distribution {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => Math.round(percentile(sorted, p) * 10) / 10;
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}
