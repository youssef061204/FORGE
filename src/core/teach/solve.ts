/** Finds the fixed rates in a formula: 4.50 plus 1.20 per kg, 24 an hour at night and 18 by day. */

/** Least squares by elimination; undefined when the columns can't tell the rates apart. */
export function fit(columns: ArrayLike<number>[], y: ArrayLike<number>): number[] | undefined {
  const k = columns.length;
  const a = columns.map((p, i) => [...columns.map((q) => dot(p, q)), dot(p, y), i]);
  for (let c = 0; c < k; c++) {
    let best = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(a[r][c]) > Math.abs(a[best][c])) best = r;
    if (Math.abs(a[best][c]) < 1e-9 * (1 + Math.abs(dot(columns[c], columns[c])))) return undefined;
    [a[c], a[best]] = [a[best], a[c]];
    for (let r = 0; r < k; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let j = c; j <= k; j++) a[r][j] -= f * a[c][j];
    }
  }
  return a.map((row, c) => row[k] / row[c]);
}
function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** The plainest rates that give every figure to within `half`, or undefined. */
export function rates(columns: ArrayLike<number>[], y: ArrayLike<number>, half: number): number[] | undefined {
  const raw = fit(columns, y);
  if (!raw || raw.some((x) => !Number.isFinite(x))) return undefined;
  const good = (cs: number[]) => {
    for (let i = 0; i < y.length; i++) {
      let s = 0;
      for (let c = 0; c < cs.length; c++) s += cs[c] * columns[c][i];
      if (!(Math.abs(s - y[i]) <= half + 1e-9 * Math.max(1, Math.abs(y[i])))) return false;
    }
    return true;
  };
  // Even the best fit misses by more than rounding can explain.
  for (let i = 0; i < y.length; i++) {
    let s = 0;
    for (let c = 0; c < raw.length; c++) s += raw[c] * columns[c][i];
    if (Math.abs(s - y[i]) > 3 * half + 1e-7 * Math.max(1, Math.abs(y[i]))) return undefined;
  }
  for (let p = 0; p <= 4; p++) {
    const plain = raw.map((x) => Number(x.toFixed(p)));
    if (good(plain)) return plain;
  }
  return undefined;
}
/** A rate the sentence gives, as itself or as a percentage: "25% extra" is 1.25. */
export const spoken = (c: number, numbers: Set<number>) => [...numbers].some((h) => [h, h / 100, 1 + h / 100, 1 - h / 100].some((x) => Math.abs(x - Math.abs(c)) < 1e-9));
/** Digits that carry meaning: 24 has two, 0.05 has one. */
export const weight = (c: number) => String(Math.abs(c)).replace(/0+$|\.|^0+/g, "").length;
