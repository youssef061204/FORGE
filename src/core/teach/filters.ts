/** Finds the condition that keeps exactly the rows a person kept. */
import { dayText } from "../recipe/values";
import { quoteText } from "../recipe/expr";
import { clockOf, type Feature } from "./features";
import { NO_HINT, unitsIn, type Hint } from "./hint";


/** A yes/no test on every row, packed 32 rows to a word. */
export type Atom = { expr: string; bits: Uint32Array; cost: number; uses: string; said?: boolean; column?: string };

/**
 * Which rows must survive. Each row belongs to the class of report rows it could
 * have produced (-1 for none), and each class must keep `need` of its rows
 * (at least one when the report only lists different rows).
 */
export type Target = { n: number; classOf: Int32Array; need: number[]; distinct: boolean };

const words = (n: number) => (n + 31) >> 5;
export function pack(n: number, test: (i: number) => boolean): Uint32Array {
  const b = new Uint32Array(words(n));
  for (let i = 0; i < n; i++) if (test(i)) b[i >> 5] |= 1 << (i & 31);
  return b;
}
export const has = (b: Uint32Array, i: number) => (b[i >> 5] >>> (i & 31)) & 1;

/** Which comparison keeps `edge` and drops `out`, taking the sentence's side when both would do. */
export const upward = (t: number, out: number, edge: number, hint: Hint): ">" | ">=" => {
  if (t === out) return ">";
  if (t === edge) return ">=";
  const ops = hint.limits?.get(Math.abs(t)) ?? hint.labels?.get(t);
  return ops ? (ops.has(">") !== ops.has(">=") && (ops.has(">") ? ops.has("<=") : false) ? ">" : ">=") : hint.strict ? ">" : ">=";
};

const downward = (t: number, out: number, edge: number, hint: Hint): "<" | "<=" => {
  if (t === out) return "<";
  if (t === edge) return "<=";
  const ops = hint.limits?.get(Math.abs(t)) ?? hint.labels?.get(t);
  return ops ? (ops.has("<") && !ops.has("<=") ? "<" : "<=") : hint.strict ? "<" : "<=";
};

/** The plainest number in [low, high], where low is ruled out by a kept/dropped row and high is allowed. */
function niceBetween(low: number, high: number, hint: Hint, whole = false): number {
  if (whole && Math.floor(high) > low) { const t = niceBetween(low, high, hint); return Number.isInteger(t) ? t : Math.floor(high); }
  for (const [h, ops] of [...(hint.limits ?? []), ...(hint.labels ?? [])]) if ((h > low && h <= high && ops.has(">=")) || (h >= low && h < high && ops.has("<="))) return h;
  for (const h of hint.numbers) if (h >= low && h <= high) return h;
  if (low === -Infinity) return high;
  for (const h of hint.numbers) if (-h >= low && -h <= high) return -h;
  if (low <= 0 && high >= 0) return 0;
  const span = high - low;
  if (!(span > 0)) return high;
  for (let e = Math.ceil(Math.log10(Math.max(Math.abs(high), Math.abs(low), 1))) + 1; e > -7; e--) {
    for (const m of [5, 2.5, 2, 1]) {
      const step = m * 10 ** e;
      const k = Math.floor(high / step + 1e-9) * step;
      if (k >= low - 1e-12 && k <= high + 1e-12) return Number(k.toPrecision(12));
    }
  }
  return high;
}
const digits = (x: number) => String(Math.abs(x)).replace(/0+$|\.|^0+/g, "").length;

/** Order numbers and other running codes: a limit on one is never what a sentence meant. */
export const isCode = (f: Feature) =>
  !!f.column && new Set(f.keys).size === f.keys.length && f.keys.length > 2 && (/(^|[_ ])(id|no|nr|number|code|ref)$/i.test(f.column) || (!!f.nums && f.nums.every((x, i) => i === 0 || x === f.nums![i - 1]! + 1)));

const DAY = /^\d{4}-\d{2}-\d{2}/;
function niceDay(low: number, high: number): number {
  if (low === -Infinity) return high;
  let best = high;
  let score = -1;
  for (let d = high; d >= low && d > high - 800; d--) {
    const t = dayText(d);
    const s = t.endsWith("-01-01") ? 4 : t.endsWith("-01") ? 3 : t.endsWith("-15") ? 1 : 0;
    if (s > score) [best, score] = [d, s];
  }
  return best;
}

/** "before noon", "after 5pm", "from 17:30": minutes after midnight. */
export function clockTimes(text: string): Set<number> {
  const out = new Set<number>();
  if (/\b(noon|midday|morning|afternoon)\b/i.test(text)) out.add(720);
  for (const m of text.matchAll(/\b(\d{1,2})(?::(\d\d))?\s?(am|pm)\b/gi)) out.add((Number(m[1]) % 12) * 60 + Number(m[2] ?? 0) + (/pm/i.test(m[3]) ? 720 : 0));
  for (const m of text.matchAll(/\b(\d{1,2}):(\d\d)\b(?!\s?[ap]m)/gi)) out.add(Number(m[1]) * 60 + Number(m[2]));
  for (const m of text.matchAll(/\b(\d{1,2})(?::(\d\d))? (?:in the|at) (morning|afternoon|evening|night)\b/gi)) out.add((Number(m[1]) % 12) * 60 + Number(m[2] ?? 0) + (/morning/i.test(m[3]) ? 0 : 720));
  if (/\bevening\b/i.test(text)) out.add(1080);
  return out;
}

export function atomsFor(features: Feature[], target: Target, hint: Hint = NO_HINT): Atom[] {
  const { n, classOf, need, distinct } = target;
  const inside: number[] = [];
  const outside: number[] = [];
  for (let i = 0; i < n; i++) (classOf[i] >= 0 ? inside : outside).push(i);
  const out: Atom[] = [];
  const seen = new Map<string, number>();
  const add = (expr: string, test: (i: number) => boolean, cost: number, uses: string, said = false) => {
    const bits = pack(n, test);
    let on = 0;
    for (let i = 0; i < n; i++) on += has(bits, i);
    // A condition every row happens to meet still counts when the sentence names it.
    if (on === 0 || (on === n && !said)) return;
    const sig = bits.join(",") ;
    const times = seen.get(sig) ?? 0;
    if (times >= 60) return;
    seen.set(sig, times + 1);
    out.push({ expr, bits, cost, uses, said });
  };
  const literal = (f: Feature, i: number) => {
    const v = f.values[i];
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    if (f.nums && typeof v === "string") return String(f.nums[i]);
    return quoteText(String(v));
  };
  /** The tightest limit every class can still meet. */
  const limit = (xs: (number | null)[], up: boolean) => {
    const per: number[][] = need.map(() => []);
    for (const i of inside) if (xs[i] !== null) per[classOf[i]].push(xs[i]!);
    let t = up ? Infinity : -Infinity;
    for (let c = 0; c < per.length; c++) {
      const k = distinct ? 1 : need[c];
      if (per[c].length < k) return undefined;
      const s = per[c].sort((a, b) => (up ? b - a : a - b));
      t = up ? Math.min(t, s[k - 1]) : Math.max(t, s[k - 1]);
    }
    return Number.isFinite(t) ? t : undefined;
  };

  const period = /\b(this|current) (month|week|year)\b/i.exec(hint.text)?.[2].toLowerCase();
  const lastMonth = /\b(last|previous) month\b/i.test(hint.text);
  // "Starting from 7 up to 10", of a column of clock times.
  for (const r of hint.ranges ?? [])
    if (r.from >= 0 && r.to <= 24 && Number.isInteger(r.from) && Number.isInteger(r.to) && !r.out)
      for (const f of features) {
        const at = f.column && !f.nums && !f.days ? clockOf(f) : undefined;
        if (!at) continue;
        const two = (x: number) => `'${String(x).padStart(2, "0")}:00'`;
        const named = new RegExp(`\\b${f.column!.slice(0, 5).replace(/[^a-z]/gi, ".")}`, "i").test(hint.text);
        if (f.values.every((v) => v === null || v === "" || /^\d\d:/.test(String(v)))) add(`${f.expr} >= ${two(r.from)} and ${f.expr} < ${two(r.to)}`, (j) => at[j] !== null && at[j]! >= r.from * 60 && at[j]! < r.to * 60, named ? 1.8 : 2.6, f.expr, true);
      }
  // "Outside 6.5 to 8.5", "between 10 and 20".
  for (const r of hint.ranges ?? [])
    for (const f of features) {
      if (!f.nums || f.test || !(f.column || /_between\(|_until\(/.test(f.expr))) continue;
      const e = f.column ? `num(${f.expr})` : f.expr;
      const v = f.nums;
      if (r.out) add(`(${e} < ${r.from} or ${e} > ${r.to})`, (j) => v[j] !== null && (v[j]! < r.from || v[j]! > r.to), 2 + 0.4 * (f.cost - 1), f.expr, true);
      else add(`(${e} >= ${r.from} and ${e} <= ${r.to})`, (j) => v[j] !== null && v[j]! >= r.from && v[j]! <= r.to, 2 + 0.4 * (f.cost - 1), f.expr, true);
    }
  // One column against another.
  const nums = features.filter((f) => f.nums && f.column).slice(0, 14);
  const days = features.filter((f) => f.days && f.column).slice(0, 8);
  const texts = features.filter((f) => !f.nums && !f.days && f.column).slice(0, 12);
  for (const [set, wrap, val] of [[nums, (f: Feature) => `num(${f.expr})`, (f: Feature) => f.nums!], [days, (f: Feature) => f.expr, (f: Feature) => f.days!]] as const)
    for (let a = 0; a < set.length; a++)
      for (let b = 0; b < set.length; b++) {
        if (a === b) continue;
        const [x, y] = [val(set[a]), val(set[b])];
        const both = (g: (p: number, q: number) => boolean) => (j: number) => x[j] !== null && y[j] !== null && g(x[j]!, y[j]!);
        add(`${wrap(set[a])} > ${wrap(set[b])}`, both((p, q) => p > q), 3.2, set[a].expr);
        add(`${wrap(set[a])} >= ${wrap(set[b])}`, both((p, q) => p >= q), 3.3, set[a].expr);
        if (a < b) add(`${wrap(set[a])} == ${wrap(set[b])}`, both((p, q) => p === q), 3.6, set[a].expr);
        if (a < b) add(`${wrap(set[a])} != ${wrap(set[b])}`, both((p, q) => p !== q), 3.6, set[a].expr);
      }
  for (let a = 0; a < texts.length; a++)
    for (let b = a + 1; b < texts.length; b++) {
      add(`${texts[a].expr} == ${texts[b].expr}`, (j) => texts[a].keys[j] === texts[b].keys[j], 3.6, texts[a].expr);
      add(`${texts[a].expr} != ${texts[b].expr}`, (j) => texts[a].keys[j] !== texts[b].keys[j], 3.6, texts[a].expr);
    }
  for (const f of features) {
    const c = f.cost - 1;
    if (f.test) {
      const said = f.expr.includes("add_days") ? lastMonth : !!period && f.expr.startsWith(period);
      add(f.expr, (j) => f.values[j] === true, said ? 1.2 : 2.4 + c, f.expr, said);
      continue;
    }
    const keyCount = new Map<string, number>();
    for (const k of f.keys) keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
    const first = new Map<string, number>();
    f.keys.forEach((k, i) => first.has(k) || first.set(k, i));
    const few = keyCount.size <= 40;
    const unique = keyCount.size > n * 0.9 && n > 5 ? 2.5 : 0;
    const word = (k: string) => (hint.words.has(k.toLowerCase()) || (k.length > 3 && hint.values?.has(k.toLowerCase())) || hint.values?.has(`${f.column}=${k.toLowerCase()}`) ? -1.2 : hint.text && Number.isNaN(Number(k.replace("#", ""))) ? 0.8 : 0);
    const barred = (k: string) => !!hint.not?.has(k.toLowerCase());
    if (few && keyCount.size > 1)
      for (const [k, i] of first) {
        if (k === "") {
          const asked = f.column && hint.columns?.includes(f.column) ? -1 : 0;
          add(`is_empty(${f.expr})`, (j) => f.keys[j] === "", 2.2 + c + asked, f.expr);
          add(`not is_empty(${f.expr})`, (j) => f.keys[j] !== "", 2.2 + c + asked, f.expr);
          continue;
        }
        const lit = literal(f, i);
        const odd = f.nums ? 1 : 0;
        add(`${f.expr} == ${lit}`, (j) => f.keys[j] === k, 2 + c + unique + odd + (barred(k) ? 0.8 : word(k)), f.expr, word(k) < 0 && !barred(k));
        add(`${f.expr} != ${lit}`, (j) => f.keys[j] !== k, 2.4 + c + unique + odd + (barred(k) ? -1.4 : word(k)), f.expr, barred(k));
      }
    // "Pending or refunded": both were named, even if only one turned up this time.
    const named = [...first.keys()].filter((k) => k !== "" && !f.nums && f.column && hint.values?.has(k.toLowerCase()));
    if (named.length > 1 && named.length < keyCount.size) add(`${f.expr} in [${named.map((k) => literal(f, first.get(k)!)).join(", ")}]`, (j) => named.includes(f.keys[j]), 1.6 + c, f.expr, true);
    // A short list of kept or dropped values.
    const kept = new Set(inside.map((i) => f.keys[i]));
    const dropped = new Set(outside.map((i) => f.keys[i]));
    const list = (ks: Set<string>, not: boolean) => {
      if (ks.size < 2 || ks.size > 8 || ks.has("") || keyCount.size <= ks.size) return;
      const items = [...ks].map((k) => literal(f, first.get(k)!));
      add(`${f.expr} ${not ? "not in" : "in"} [${items.join(", ")}]`, (j) => ks.has(f.keys[j]) !== not, 2.6 + c + unique + 0.9 * ks.size + (f.nums ? 2 : 0) + [...ks].reduce((s, k) => s + (word(k) < 0 ? -0.9 : 0), 0), f.expr, [...ks].every((k) => word(k) < 0));
    };
    list(kept, false);
    list(new Set([...dropped].filter((k) => !kept.has(k))), true);

    const line = (xs: (number | null)[], show: (x: number) => string, pick: (a: number, b: number) => number, wrap: string, day: boolean) => {
      const present = [...new Set(xs.filter((x): x is number => x !== null))].sort((a, b) => a - b);
      if (present.length < 2) return;
      const test = (op: string, t: number, cost: number) => {
        const g = op === ">=" ? (x: number) => x >= t : op === ">" ? (x: number) => x > t : op === "<=" ? (x: number) => x <= t : (x: number) => x < t;
        // A limit nowhere near the figures in a column isn't about that column.
        const [a, b] = [Math.abs(present[0]), Math.abs(present.at(-1)!)];
        const far = !/^\(?(days|minutes|hours)_/.test(f.expr) && t !== 0 && (Math.abs(t) > 4 * Math.max(a, b) || (present[0] > 0 && Math.abs(t) * 20 < a) || (t < 0 && present[0] >= 0));
        const plain = hint.numbers.has(Math.abs(t)) && t !== 0 && !far ? -1.5 : 0;
        add(`${wrap} ${op} ${show(t)}`, (j) => xs[j] !== null && g(xs[j]!), cost + c + plain + (t === 0 && op.length > 1 && f.expr.startsWith("(") ? 0.3 : 0), f.expr, plain < 0 || (t === 0 && !f.column));
      };
      // The sentence's own numbers, whether or not a row in this file sits near them.
      if (!day && f.cost < 3 && (f.column ? !isCode(f) : /^\(|^(days_|minutes_|hours_)|[*-]/.test(f.expr)))
        for (const h of hint.numbers)
          // "At least 5 years" isn't 5 days.
          if (!(/^days_/.test(f.expr) && new RegExp(`\\b${h} (?:years?|months?|hours?|minutes?)\\b`, "i").test(hint.text) && !new RegExp(`\\b${h} days?\\b`, "i").test(hint.text))) if (!f.column || /^zq\d/.test(f.column) || !hint.near?.has(h) || hint.near.get(h)!.has(f.column)) for (const t of f.column ? [h] : [h, -h, 0])
            for (const op of hint.strict === true ? [">", "<"] : hint.strict === false ? [">=", "<="] : [">=", "<=", ">", "<"]) test(op, t, 2.8);
      // "Over ten minutes", of a column in seconds.
      if (!day && f.column && !isCode(f))
        for (const u of unitsIn(hint.text).slice(1))
          for (const [h, ops] of hint.limits ?? []) if (present.length && h > 0 && h * u < present.at(-1)! && h * u > present[0]) for (const op of ops) test(op, h * u, 2.6);
      if (/^hour\(/.test(f.expr)) for (const t of clockTimes(hint.clock ?? hint.text)) if (t % 60 === 0) for (const op of [">=", "<"]) add(`${wrap} ${op} ${t / 60}`, (j) => xs[j] !== null && (op === ">=" ? xs[j]! >= t / 60 : xs[j]! < t / 60), 1.5, f.expr, true);
      if (/^days_until/.test(f.expr)) {
        const calm = hint.window ? 1.6 : 1.8;
        for (const op of ["<", "<=", ">=", ">"]) add(`${wrap} ${op} 0`, (j) => xs[j] !== null && (op === "<" ? xs[j]! < 0 : op === "<=" ? xs[j]! <= 0 : op === ">" ? xs[j]! > 0 : xs[j]! >= 0), calm + c, f.expr, hint.window !== undefined);
        // "Within the next 7 days" is one thing to say, though two things to check.
        for (const h of new Set([...hint.numbers, 7, 14, 30])) {
          const k = hint.numbers.has(h) ? (hint.window === "ahead" || hint.window === "behind" ? 1.6 : 2.6) : 4;
          add(`${wrap} >= 0 and ${wrap} <= ${h}`, (j) => xs[j] !== null && xs[j]! >= 0 && xs[j]! <= h, k + c + (hint.window === "behind" ? 2 : 0), f.expr, k < 2);
          add(`${wrap} <= 0 and ${wrap} >= -${h}`, (j) => xs[j] !== null && xs[j]! <= 0 && xs[j]! >= -h, k + c + (hint.window === "ahead" ? 2 : 0), f.expr, k < 2);
        }
      }
      const up = limit(xs, true);
      if (up !== undefined) {
        const below = present.filter((x) => x < up).at(-1);
        if (below !== undefined) {
          const t = pick(below, up);
          test(upward(t, below, up, hint), t, 2.6 + (day ? (dayText(t).endsWith("-01") ? 0 : 1) : 0.45 * digits(t)));
        }
      }
      const down = limit(xs, false);
      if (down !== undefined) {
        const above = present.find((x) => x > down);
        if (above !== undefined) {
          const t = day ? pick(down, above) : -pick(-above, -down);
          test(downward(t, above, down, hint), t, 2.6 + (day ? (dayText(t).endsWith("-01") ? 0 : 1) : 0.45 * digits(t)));
        }
      }
      // Limits that shut out every dropped row, for "either … or …".
      const outs = outside.map((i) => xs[i]).filter((x): x is number => x !== null);
      if (outs.length && outs.length === outside.length) {
        const top = Math.max(...outs);
        const next = present.find((x) => x > top);
        if (next !== undefined) {
          const t = pick(top, next);
          test(t === top || (t !== next && hint.strict) ? ">" : ">=", t, 3 + (day ? 0.5 : 0.45 * digits(t)));
        }
        const low = Math.min(...outs);
        const prev = present.filter((x) => x < low).at(-1);
        if (prev !== undefined) {
          const t = day ? pick(prev, low) : -pick(-low, -prev);
          test(t === low || (t !== prev && hint.strict) ? "<" : "<=", t, 3 + (day ? 0.5 : 0.45 * digits(t)));
        }
      }
    };
    if (f.nums) {
      const whole = f.nums.every((x) => x === null || Number.isInteger(x));
      line(f.nums, String, (a, b) => niceBetween(a, b, hint, whole), f.column ? `num(${f.expr})` : f.expr, false);
      const filled = f.nums.filter((x): x is number => x !== null);
      if (f.column && filled.length > 1) {
        const e = `num(${f.expr})`;
        const [hi, lo, mean] = [Math.max(...filled), Math.min(...filled), filled.reduce((a, b) => a + b, 0) / filled.length];
        add(`${e} == max(${e})`, (j) => f.nums![j] === hi, 3 + c, f.expr);
        add(`${e} == min(${e})`, (j) => f.nums![j] === lo, 3 + c, f.expr);
        add(`${e} > mean(${e})`, (j) => f.nums![j] !== null && f.nums![j]! > mean, 3.6 + c, f.expr);
        add(`${e} < mean(${e})`, (j) => f.nums![j] !== null && f.nums![j]! < mean, 3.6 + c, f.expr);
        // "Less than half the average", "twice the usual".
        if (/\b(average|mean|usual|normal|typical)\b/i.test(hint.text))
          for (const [re, k] of [[/\bhalf\b/i, 0.5], [/\b(twice|double)\b/i, 2], [/\b(three times|triple)\b/i, 3]] as const)
            if (re.test(hint.text)) for (const [op, g] of [["<", (x: number) => x < mean * k], [">", (x: number) => x > mean * k]] as const) add(`${e} ${op} mean(${e}) * ${k}`, (j) => f.nums![j] !== null && g(f.nums![j]!), 1.6 + c, f.expr, true);
      }
    } else if (f.days && f.column) {
      const iso = f.values.every((v) => v === null || v === "" || (typeof v === "string" && DAY.test(v.trim())));
      line(f.days, (d) => quoteText(dayText(d)), niceDay, iso ? f.expr : `date(${f.expr})`, true);
      const e = iso ? f.expr : `date(${f.expr})`;
      const filled = f.days.filter((x): x is number => x !== null);
      if (filled.length > 1) {
        const stamps = f.values.map((v) => (typeof v === "string" ? v.trim() : ""));
        const hi = iso ? stamps.reduce((a, b) => (b > a ? b : a), "") : "";
        add(`${e} == max(${e})`, iso ? (j) => stamps[j] === hi : (j) => f.days![j] === Math.max(...filled), 3 + c, f.expr);
      }
    } else if (f.column && !f.nums) {
      // Times of day, "before noon": zero-padded times compare as text.
      const clock = clockOf(f);
      if (clock && f.values.every((v) => v === null || v === "" || /^\d\d:/.test(String(v)))) {
        const show = (x: number) => quoteText(`${String(Math.floor(x / 60)).padStart(2, "0")}:${String(Math.round(x % 60)).padStart(2, "0")}`);
        const told = clockTimes(hint.clock ?? hint.text);
        const marks = new Set(told);
        const edge = (from: number, to: number) => {
          for (const step of [60, 30, 15, 5, 1]) for (let t = Math.ceil((from + 0.01) / step) * step; t <= to; t += step) return void marks.add(t);
        };
        const present = [...new Set(clock.filter((x): x is number => x !== null))].sort((a, b) => a - b);
        const [up, down] = [limit(clock, true), limit(clock, false)];
        if (up !== undefined) edge(present.filter((x) => x < up).at(-1) ?? 0, up);
        if (down !== undefined) edge(down, present.find((x) => x > down) ?? 1440);
        // "Between 7:00 and 9:00", "from 6pm to 8pm".
        const pair = /\b(?:between|from) (\d{1,2}(?::\d\d)? ?(?:am|pm)?|midnight|noon) (?:and|to|until|till) (\d{1,2}(?::\d\d)? ?(?:am|pm)?|midnight|noon)\b/i.exec(hint.clock ?? hint.text);
        if (pair) {
          const read = (s: string, other: string) => { const m = /(\d{1,2})(?::(\d\d))? ?(am|pm)?/i.exec(s); if (!m) return /noon/i.test(s) ? 720 : 0; const half = m[3] ?? /(am|pm)/i.exec(other)?.[1]; return half ? (Number(m[1]) % 12) * 60 + Number(m[2] ?? 0) + (/pm/i.test(half) ? 720 : 0) : Number(m[1]) * 60 + Number(m[2] ?? 0); };
          const [lo, hi] = [read(pair[1], pair[2]), read(pair[2], pair[1])];
          if (lo < hi && hi <= 1440 && /:|am|pm|noon|midnight/i.test(pair[1] + pair[2])) for (const op of ["<=", "<"]) add(`(${f.expr} >= ${show(lo)} and ${f.expr} ${op} ${show(hi)})`, (j) => clock[j] !== null && clock[j]! >= lo && (op === "<" ? clock[j]! < hi : clock[j]! <= hi), op === "<" ? 1.3 : 1.2, f.expr, true);
        }
        for (const t of marks)
          for (const op of ["<", ">=", "<=", ">"]) {
            const g = (x: number) => (op === "<" ? x < t : op === ">=" ? x >= t : op === "<=" ? x <= t : x > t);
            add(`${f.expr} ${op} ${show(t)}`, (j) => clock[j] !== null && g(clock[j]!), (told.has(t) ? 1.4 : 2.8) + (op.length === (op[0] === "<" ? 2 : 1) ? 0.3 : 0), f.expr, told.has(t));
          }
      }
      // Words every kept row has, or every dropped row has.
      const lower = f.values.map((v) => (typeof v === "string" ? v.toLowerCase() : ""));
      const shared = (rows: number[]) => {
        if (!rows.length) return [];
        let set: Set<string> | undefined;
        for (const i of rows) {
          const w = new Set(lower[i].split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 2));
          set = set ? new Set([...set].filter((x) => w.has(x))) : w;
          if (!set.size) break;
        }
        return [...(set ?? [])].slice(0, 12);
      };
      if (keyCount.size > 2) {
        for (const w of shared(inside)) add(`icontains(${f.expr}, ${quoteText(w)})`, (j) => lower[j].includes(w), 3.2 + c + word(w), f.expr);
        for (const w of shared(outside)) add(`not icontains(${f.expr}, ${quoteText(w)})`, (j) => !lower[j].includes(w), 3.4 + c + word(w), f.expr);
      }
    }
  }

  return out.sort((a, b) => a.cost - b.cost);
}

/** Up to `keep` conditions that leave exactly the right rows, plainest first. */
export function learnFilter(atoms: Atom[], target: Target, keep = 8, hint: Hint = NO_HINT): Atom[] {
  const { n, classOf, need, distinct } = target;
  const outside = pack(n, (i) => classOf[i] < 0);
  const w = outside.length;
  const members: number[][] = need.map(() => []);
  for (let i = 0; i < n; i++) if (classOf[i] >= 0) members[classOf[i]].push(i);
  const classes = need.map((_, c) => c).sort((a, b) => members[a].length - members[b].length);
  /** 0 when too few rows survive, 1 when enough, 2 when exactly right among the insiders. Stops counting once it knows. */
  const inside = (b: Uint32Array): 0 | 1 | 2 => {
    let exact = true;
    for (const c of classes) {
      let k = 0;
      const enough = distinct ? 1 : need[c] + (exact ? 1 : 0);
      for (const i of members[c]) if (has(b, i) && ++k >= enough) break;
      if (k < (distinct ? 1 : need[c])) return 0;
      if (!distinct && k !== need[c]) exact = false;
    }
    return exact ? 2 : 1;
  };
  const right = (b: Uint32Array): boolean => {
    for (const c of classes) {
      let k = 0;
      for (const i of members[c]) if (has(b, i) && ++k > (distinct ? 0 : need[c])) break;
      if (distinct ? !k : k !== need[c]) return false;
    }
    return true;
  };
  const clear = (b: Uint32Array) => {
    for (let k = 0; k < w; k++) if (b[k] & outside[k]) return false;
    return true;
  };
  const found: Atom[] = [];
  const wide: Atom[] = [];
  for (const a of atoms) {
    const s = inside(a.bits);
    if (s === 2 && clear(a.bits)) found.push(a);
    else if (s) wide.push(a);
  }
  const join = (xs: Atom[], word: "and" | "or"): Atom => {
    const bits = xs[0].bits.slice();
    for (const x of xs.slice(1)) for (let k = 0; k < w; k++) word === "and" ? (bits[k] &= x.bits[k]) : (bits[k] |= x.bits[k]);
    const same = new Set(xs.map((x) => x.uses)).size < xs.length ? -0.5 : 0;
    return { expr: xs.map((x) => (word === "or" && / and /.test(x.expr) ? `(${x.expr})` : x.expr)).join(` ${word} `), bits, cost: xs.reduce((s, x) => s + x.cost, 0) + (xs.length - 1) * (word === "and" ? 0.8 : 1.6) + same, uses: xs[0].uses };
  };
  const short = wide.length > 90 ? [...wide].sort((a, b) => a.cost - b.cost).slice(0, 260) : wide;
  const tmp = new Uint32Array(w);
  if (found.length < keep || found[0]?.cost > 5)
    for (let a = 0; a < short.length; a++)
      for (let b = a + 1; b < short.length; b++) {
        let bad = 0;
        for (let k = 0; k < w && !bad; k++) bad = short[a].bits[k] & short[b].bits[k] & outside[k];
        if (bad) continue;
        for (let k = 0; k < w; k++) tmp[k] = short[a].bits[k] & short[b].bits[k];
        if (right(tmp)) found.push(join([short[a], short[b]], "and"));
        if (found.length > 6000) break;
      }
  if (!found.length) {
    // Three conditions: fix the first two, then look for one that removes what's left.
    const top = short.slice(0, 90);
    outer: for (let a = 0; a < top.length; a++)
      for (let b = a + 1; b < top.length; b++) {
        for (let k = 0; k < w; k++) tmp[k] = top[a].bits[k] & top[b].bits[k];
        if (!inside(tmp)) continue;
        for (let c = b + 1; c < top.length; c++) {
          let bad = 0;
          for (let k = 0; k < w && !bad; k++) bad = tmp[k] & top[c].bits[k] & outside[k];
          if (bad) continue;
          const three = join([top[a], top[b], top[c]], "and");
          if (right(three.bits)) found.push(three);
          if (found.length > 40) break outer;
        }
      }
  }
  // "A red card or at least three yellows": said outright, so it is tried even when something simpler fits by luck.
  const either = /\bor (?:at least|at most|more than|fewer than|less than|over|under|above|below|an?|any|no|has|have|had|with|is|are|was|were|who|that|those|when|if|still)\b/i.test(hint.text);
  if (either || !found.length || found[0].cost > 6) {
    const tight = atoms.filter((a) => clear(a.bits)).slice(0, 220);
    for (let a = 0; a < tight.length; a++)
      for (let b = a + 1; b < tight.length; b++) {
        for (let k = 0; k < w; k++) tmp[k] = tight[a].bits[k] | tight[b].bits[k];
        if (right(tmp)) {
          const both = join([tight[a], tight[b]], "or");
          found.push(either && tight[a].uses !== tight[b].uses ? { ...both, cost: both.cost - 3.5 } : both);
        }
        if (found.length > 600) break;
      }
  }
  // Three things the sentence names, each doing part of the work.
  const named = atoms.filter((a) => a.said && inside(a.bits)).slice(0, 30);
  for (let a = 0; a < named.length; a++)
    for (let b = a + 1; b < named.length; b++) {
      if (named[a].uses === named[b].uses) continue;
      for (let c = b + 1; c < named.length; c++) {
        if (named[c].uses === named[a].uses || named[c].uses === named[b].uses) continue;
        let bad = 0;
        for (let k = 0; k < w && !bad; k++) bad = named[a].bits[k] & named[b].bits[k] & named[c].bits[k] & outside[k];
        if (bad) continue;
        const three = join([named[a], named[b], named[c]], "and");
        if (right(three.bits)) found.push({ ...three, cost: three.cost - 1.5 });
      }
    }
  // Conditions the sentence names that change nothing in this file, but may in the next one.
  found.sort((a, b) => a.cost - b.cost);
  const said = atoms.filter((a) => a.said && inside(a.bits)).slice(0, 40);
  for (let round = 0, from = found.slice(0, 24); round < 2 && from.length; round++) {
   const more: Atom[] = [];
   for (const f of from)
    for (const a of said) {
      if (f.expr.includes(a.expr) || / or /.test(f.expr)) continue;
      // A number or a column already spoken for isn't said twice.
      const n = /-?\d+(?:\.\d+)?$/.exec(a.expr)?.[0].replace("-", "");
      if (n ? new RegExp(`(?<![\\d.])${n}(?![\\d.])`).test(f.expr) : f.expr.includes(a.uses)) continue;
      for (let k = 0; k < w; k++) tmp[k] = f.bits[k] & a.bits[k];
      if (right(tmp)) more.push({ ...join([f, a], "and"), cost: f.cost + Math.max(0.3, a.cost * 0.3) + (n && hint.numbers.size && !hint.near?.get(Number(n)) ? 1.2 : 0) });
    }
   found.push(...more);
   from = more.sort((a, b) => a.cost - b.cost).slice(0, 12);
  }
  found.sort((a, b) => a.cost - b.cost);
  return found.slice(0, keep);
}
