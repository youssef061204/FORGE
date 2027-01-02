/** Finds how one column of a report was worked out from the rows behind it. */
import { roundTo } from "../recipe/functions";
import { addBusinessDays } from "../recipe/time";
import { dayText } from "../recipe/values";
import { printName, quoteText } from "../recipe/expr";
import type { Json } from "../table";
import { cellKey, clockGaps, clockOf, numbersOf, daysOf, feature, type Feature } from "./features";
import { atomsFor, learnFilter, upward } from "./filters";
import { rates, spoken, weight } from "./solve";
import { saidBands, unitsIn, type Hint } from "./hint";

export type Formula = { expr: string; cost: number; /** set when a whole column is copied */ column?: string };
type Num = { expr: string; v: Float64Array; cost: number; simple: boolean };

const decimals = (v: Json) => {
  const t = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/%$/, "") : "";
  const m = /\.(\d+)$/.exec(t);
  return m ? m[1].length : 0;
};
const nice = (c: number) => {
  const s = String(Number(c.toPrecision(7)));
  return Math.abs(Number(s) - c) <= Math.abs(c) * 1e-9 && s.replace(/[-.]/g, "").replace(/^0+|0+$/g, "").length <= 5 ? Number(s) : undefined;
};
const constCost = (c: number) => ([100, 60, 12, 1000, 24, 7, 52, 10].includes(Math.abs(c)) ? 1 : 1.2 + 0.8 * String(Math.abs(c)).replace(/0+$|\./g, "").length);

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** Columns that share a name usually share a meaning. */
export function nameBonus(target: string, column: string | undefined): number {
  if (!column) return 0;
  const [a, b] = [norm(target), norm(column)];
  if (!a || !b) return 0;
  if (a === b) return -0.9;
  if ((a.length > 2 && b.includes(a)) || (b.length > 2 && a.includes(b))) return -0.5;
  return 0;
}

/** The condition holds for exactly the rows asked for. */
const exact = (bits: Uint32Array, t: { n: number; classOf: Int32Array }) => {
  for (let i = 0; i < t.n; i++) if (((bits[i >> 5] >>> (i & 31)) & 1) !== (t.classOf[i] === 0 ? 1 : 0)) return false;
  return true;
};

/** if(type == 'night', 24, 18): the commonest value goes last. */
export function choice(f: { expr: string; keys: string[]; values: Json[] }, kinds: string[], cs: number[]): string {
  const lit = (q: string) => {
    const v = f.values[f.keys.indexOf(q)];
    return typeof v === "string" ? quoteText(v) : String(v);
  };
  const groups = [...new Set(cs)].map((c) => ({ c, kinds: kinds.filter((_, i) => cs[i] === c) })).sort((a, b) => a.kinds.length - b.kinds.length);
  const last = groups.pop()!;
  return groups.map((g) => `if(${g.kinds.length === 1 ? `${f.expr} == ${lit(g.kinds[0])}` : `${f.expr} in [${g.kinds.map(lit).join(", ")}]`}, ${g.c}, `).join("") + String(last.c) + ")".repeat(groups.length);
}

const MAX_TRIPLE_ROWS = 400;

export function formulasFor(name: string, target: Json[], features: Feature[], rows: number[], hint: Hint, keep = 5, quick = false): Formula[] {
  const m = target.length;
  const keys = target.map(cellKey);
  const found: Formula[] = [];
  const push = (expr: string, cost: number, column?: string) => found.push({ expr, cost, column });
  for (const f of features) {
    let ok = true;
    for (let i = 0; i < m && ok; i++) ok = f.keys[rows[i]] === keys[i];
    if (ok) push(f.expr, f.cost + nameBonus(name, f.column ?? f.expr), f.column);
  }
  found.sort((a, b) => a.cost - b.cost);
  // Empty cells filled with a fixed word.
  for (const f of features) {
    if (!f.column || !f.keys.includes("")) continue;
    let fill: string | undefined;
    let ok = true;
    for (let i = 0; i < m && ok; i++) {
      const k = f.keys[rows[i]];
      if (k !== "") ok = k === keys[i];
      else if (fill === undefined) fill = keys[i];
      else ok = fill === keys[i];
    }
    if (ok && fill) push(`if(is_empty(${f.expr}), ${fill.startsWith("#") ? fill.slice(1) : quoteText(fill)}, ${f.expr})`, 2.6 + nameBonus(name, f.column), undefined);
  }
  if (found.length && found[0].cost <= 2.5) return found.slice(0, keep);
  if (new Set(keys).size === 1 && m > 1 && !found.length) {
    const v = target[0];
    push(v === null || v === "" ? "null" : typeof v === "string" && !keys[0].startsWith("#") ? quoteText(v) : keys[0].startsWith("#") && typeof v === "string" ? quoteText(v.trim()) : String(v), 3);
  }
  const ys = numbersOf(target);
  if (!ys) said();
  picked();
  const mapped = features.map((f) => ({ f, nums: f.nums, days: f.days }));
  if (ys && ys.some((y) => y !== null)) numeric(ys);
  const yd = daysOf(target);
  if (yd && !ys) dates(yd);
  if (!ys && !yd && m > 1 && (!found.length || found[0].cost > 4)) times();
  if (!found.length || found[0].cost > 4) {
    if (!ys) pieces();
    if (!ys) mixed();
    if (!quick) buckets();
  }
  return found.sort((a, b) => a.cost - b.cost).slice(0, keep);

  function numeric(y: (number | null)[]) {
    const at = y.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0);
    const holes = at.length < m;
    const D = Math.min(6, Math.max(...target.map(decimals)));
    const half = 0.5 * 10 ** -D + 1e-9;
    const yv = Float64Array.from(at, (i) => y[i]!);
    const k = yv.length;
    const base: Num[] = [];
    for (const { f, nums } of mapped) {
      if (!nums) continue;
      const v = Float64Array.from(at, (i) => nums[rows[i]] ?? NaN);
      if (v.some(Number.isNaN)) continue;
      // A result cell may only be empty where the source is empty too.
      if (holes && !target.every((t, i) => y[i] !== null || nums[rows[i]] === null)) continue;
      base.push({ expr: f.expr, v, cost: f.cost + nameBonus(name, f.column) * 0.5, simple: true });
    }
    const dayCols = mapped.filter((x) => x.days && x.f.column).slice(0, 6);
    for (const a of dayCols)
      for (const b of dayCols) {
        if (a === b) continue;
        const v = Float64Array.from(at, (i) => (a.days![rows[i]] === null || b.days![rows[i]] === null ? NaN : b.days![rows[i]]! - a.days![rows[i]]!));
        if (!v.some(Number.isNaN)) base.push({ expr: `days_between(${a.f.expr}, ${b.f.expr})`, v, cost: 2.6, simple: true });
      }
    const timed = features.filter((f) => f.days && f.column && f.values.some((v) => typeof v === "string" && v.trim().length > 10)).slice(0, 5);
    for (const a of timed)
      for (const b of timed) {
        if (a === b) continue;
        const ms = (f: Feature, i: number) => Date.parse(String(f.values[rows[i]]).trim().replace(" ", "T").replace(/(:\d{2}(?:\.\d+)?)$/, "$1Z"));
        const v = Float64Array.from(at, (i) => (ms(b, i) - ms(a, i)) / 60000);
        if (v.some(Number.isNaN)) continue;
        base.push({ expr: `minutes_between(${a.expr}, ${b.expr})`, v, cost: 2.6, simple: true });
        base.push({ expr: `hours_between(${a.expr}, ${b.expr})`, v: v.map((x) => x / 60), cost: 2.6, simple: true });
      }
    for (const g of clockGaps(features)) {
      const v = Float64Array.from(at, (i) => g.minutes[rows[i]] ?? NaN);
      if (v.some(Number.isNaN)) continue;
      base.push({ expr: g.expr, v, cost: 2.6, simple: true }, { expr: g.expr.replaceAll("minutes_between", "hours_between"), v: v.map((x) => x / 60), cost: 2.5, simple: true });
    }
    // Time worked once the break is taken off.
    for (const g of clockGaps(features).slice(0, 3))
      for (const f of features.filter((x) => x.column && x.nums && /break|unpaid|lunch|pause|rest|idle|stop/i.test(x.column)).slice(0, 2)) {
        const v = Float64Array.from(at, (i) => (g.minutes[rows[i]] ?? NaN) - (f.nums![rows[i]] ?? NaN));
        if (v.some(Number.isNaN)) continue;
        base.push({ expr: `(${g.expr} - ${f.expr})`, v, cost: 2.9, simple: true }, { expr: `((${g.expr} - ${f.expr}) / 60)`, v: v.map((x) => x / 60), cost: 2.7, simple: true });
      }
    // "Each hour or part of an hour", "every started day".
    if (/\bpart (?:of|hour|day)|\bstarted\b|\bround(?:ed|ing)? up\b|\bor part\b/i.test(hint.text))
      for (const b of base.filter((x) => /(?:minutes|days|hours)_between\(|minutes/i.test(x.expr)).slice(0, 8))
        for (const n of /hour/i.test(hint.text) ? [60] : [1, 7]) {
          const v = b.v.map((x) => Math.ceil(x / n - 1e-9));
          if (v.some((x) => x !== v[0])) base.push({ expr: `ceil(${b.expr}${n > 1 ? ` / ${n}` : ""})`, v, cost: b.cost + 0.4, simple: true });
        }
    // Whole-table totals, for shares.
    const totals: Num[] = [];
    for (const { f, nums } of mapped.slice(0, 40)) {
      if (!nums || !f.column) continue;
      const all = nums.filter((x): x is number => x !== null);
      const e = `num(${f.expr})`;
      const s = all.reduce((a, b) => a + b, 0);
      totals.push({ expr: `sum(${e})`, v: new Float64Array(k).fill(s), cost: 1.6, simple: true });
      totals.push({ expr: `mean(${e})`, v: new Float64Array(k).fill(s / all.length), cost: 2, simple: true });
      totals.push({ expr: `max(${e})`, v: new Float64Array(k).fill(Math.max(...all)), cost: 2, simple: true });
    }
    const check = (e: Num): void => {
      let exact = true;
      for (let i = 0; i < k; i++) {
        const d = Math.abs(e.v[i] - yv[i]);
        if (!(d <= half)) return;
        if (d > 1e-9 * Math.max(1, Math.abs(yv[i]))) exact = false;
      }
      if (exact && /\bmean\(| \/ /.test(e.expr) && !/ \/ 100\)?$/.test(e.expr)) push(`round(${e.expr}, ${hint.digits ?? (D || 2)})`, e.cost + 0.4);
      else if (exact) push(e.expr, e.cost);
      else if (e.v.every((v, i) => Number.isFinite(v) && roundTo(v, D) === yv[i])) push(`round(${e.expr}${D ? `, ${D}` : ""})`, e.cost + 0.5);
      else if (D === 0 && e.v.every((v, i) => Math.floor(v + 1e-9) === yv[i])) push(`floor(${e.expr})`, e.cost + 1);
      else if (D === 0 && e.v.every((v, i) => Math.ceil(v - 1e-9) === yv[i])) push(`ceil(${e.expr})`, e.cost + 1);
    };
    const spread = k > 1 && yv.some((v) => v !== yv[0]);
    const scaled = (e: Num) => {
      // y = e × c, with c read from the row where rounding matters least
      let p = -1;
      for (let i = 0; i < k; i++) if (e.v[i] !== 0 && (p < 0 || Math.abs(yv[i]) > Math.abs(yv[p]))) p = i;
      if (p < 0 || yv[p] === 0) return;
      const raw = yv[p] / e.v[p];
      const slack = half / Math.abs(e.v[p]);
      // Most pairs aren't a multiple of the target at all; leave before trying any constants.
      for (let i = 0; i < k; i++) if (!(Math.abs(yv[i] - raw * e.v[i]) <= (D === 0 ? 1 : half) + Math.abs(e.v[i]) * slack * (D === 0 ? 2 : 1) + 1e-9)) return;
      for (const c of constants(raw, slack)) {
        if (c === 1 || c === 0) continue;
        const odd = D === 0 && Math.abs(c - 1) < 0.1 && !spoken(c, hint.numbers) ? 5 : 0;
        const v = e.v.map((x) => x * c);
        const inv = nice(1 / c);
        const useInverse = inv !== undefined && (Number.isInteger(inv) || hint.numbers.has(inv)) && Math.abs(inv) > 1;
        const before = found.length;
        check({ expr: useInverse ? `${e.simple ? e.expr : `(${e.expr})`} / ${inv}` : `${e.simple ? e.expr : `(${e.expr})`} * ${c}`, v: useInverse ? e.v.map((x) => x / inv!) : v, cost: e.cost + 1 + odd + (useInverse && hint.numbers.has(inv!) ? 0.4 : constCost(useInverse ? inv! : c)), simple: false });
        if (found.length > before) return;
      }
    };
    const shifted = (e: Num) => {
      for (let i = 1; i < k; i++) if (!(Math.abs(yv[i] - e.v[i] - yv[0] + e.v[0]) <= 2 * half + (D === 0 ? 1 : 0))) return;
      const c = nice(yv[0] - e.v[0]);
      if (c === undefined || c === 0) return;
      check({ expr: `${e.expr} ${c < 0 ? "-" : "+"} ${Math.abs(c)}`, v: e.v.map((x) => x + c), cost: e.cost + 1.2 + constCost(c), simple: false });
    };
    function constants(raw: number, slack: number): number[] {
      const out: number[] = [];
      // "Over the 21.1 km": a number the sentence gives, to divide by.
      for (const h of hint.numbers) if (h > 1 && Math.abs(1 / h - raw) <= slack) out.push(1 / h);
      const exact = nice(raw);
      if (exact !== undefined) out.push(exact);
      // A sixtieth is likelier than 0.0166.
      for (const inv of [60, 7, 52, 12, 3, 6, 9]) if (Math.abs(1 / inv - raw) <= slack) out.push(1 / inv);
      for (let p = 0; p <= 5; p++) {
        const c = Number(raw.toFixed(p));
        if (Math.abs(c - raw) <= slack && !out.includes(c)) {
          out.push(c);
          break;
        }
      }
      return out;
    }
    for (const e of base) check(e);
    // A share of the whole is the commonest thing to work out.
    for (const t of totals) {
      const a = base.find((b) => t.expr === `sum(num(${b.expr}))`);
      if (!a || !t.v[0]) continue;
      check({ expr: `${a.expr} / ${t.expr} * 100`, v: a.v.map((x) => (x / t.v[0]) * 100), cost: a.cost + 2.2, simple: false });
      check({ expr: `${a.expr} / ${t.expr}`, v: a.v.map((x) => x / t.v[0]), cost: a.cost + 2, simple: false });
    }
    if (found.length && Math.min(...found.map((f) => f.cost)) < (quick ? 4.5 : 2.2)) return;
    // "Units used" is one reading less another before it is anything else.
    const gaps: Num[] = [];
    if (spread && k > 2)
      for (const a of base.slice(0, 10))
        for (const b of base.slice(0, 10)) if (a !== b && !/days_|minutes_|hours_/.test(a.expr + b.expr) && a.v.every((x, i) => x >= b.v[i]) && gaps.length < 24) gaps.push({ expr: `(${a.expr} - ${b.expr})`, v: a.v.map((x, i) => x - b.v[i]), cost: a.cost + b.cost + 0.5, simple: true });
    if (spread)
      for (const e of [...base, ...gaps]) {
        if (!gaps.includes(e)) scaled(e), shifted(e);
        // y = a·x + b
        const j = e.v.findIndex((x) => x !== e.v[0]);
        if (j > 0 && k > 2) {
          const a = nice((yv[j] - yv[0]) / (e.v[j] - e.v[0]));
          const b = a !== undefined ? nice(yv[0] - a * e.v[0]) : undefined;
          if (a !== undefined && b !== undefined && a !== 0 && a !== 1 && b !== 0) check({ expr: `${e.expr} * ${a} ${b < 0 ? "-" : "+"} ${Math.abs(b)}`, v: e.v.map((x) => x * a + b), cost: e.cost + 3 + constCost(a) + constCost(b), simple: false });
        }
      }
    const pairs: Num[] = [];
    const top = base.sort((a, b) => a.cost - b.cost).slice(0, 26);
    const wrap = (e: Num) => (e.simple ? e.expr : `(${e.expr})`);
    const combine = (a: Num, b: Num, sym: boolean, to: (n: Num) => void) => {
      const cost = a.cost + b.cost + 0.8;
      const both = nameBonus(a.expr, b.expr) ? 0.2 : 0;
      if (sym) {
        to({ expr: `${wrap(a)} + ${wrap(b)}`, v: a.v.map((x, i) => x + b.v[i]), cost: cost + both, simple: false });
        to({ expr: `${wrap(a)} * ${wrap(b)}`, v: a.v.map((x, i) => x * b.v[i]), cost, simple: false });
      }
      to({ expr: `${wrap(a)} - ${wrap(b)}`, v: a.v.map((x, i) => x - b.v[i]), cost: cost + 0.05, simple: false });
      if (b.v.every((x) => x !== 0)) to({ expr: `${wrap(a)} / ${wrap(b)}`, v: a.v.map((x, i) => x / b.v[i]), cost: cost + 0.1, simple: false });
    };
    for (let a = 0; a < top.length; a++)
      for (let b = 0; b < top.length; b++)
        if (a !== b) combine(top[a], top[b], a < b, (n) => pairs.push(n));
    for (const a of top) for (const t of totals) if (t.v[0] !== 0) pairs.push({ expr: `${wrap(a)} / ${t.expr}`, v: a.v.map((x, i) => x / t.v[i]), cost: a.cost + t.cost + 0.8, simple: false }, { expr: `${wrap(a)} - ${t.expr}`, v: a.v.map((x, i) => x - t.v[i]), cost: a.cost + t.cost + 1, simple: false });
    for (const p of pairs) check(p);
    if (!spread && (D > 0 || /\bper ?cent\w*|%/i.test(hint.text))) for (const p of pairs) if (/ \/ /.test(p.expr)) check({ expr: `${p.expr} * 100`, v: p.v.map((x) => x * 100), cost: p.cost + (/percent|rate|share|%/i.test(name) ? 0.4 : 1.5), simple: false });
    capped();
    if ((spread || k > 1) && (!quick || k > 3)) for (const p of pairs) scaled(p);
    // (1 - discount%), (1 + tax%)
    for (const a of top)
      for (const b of top) {
        if (a === b) continue;
        for (const [sign, s] of [["-", -1], ["+", 1]] as const) {
          check({ expr: `${wrap(a)} * (1 ${sign} ${wrap(b)} / 100)`, v: a.v.map((x, i) => x * (1 + (s * b.v[i]) / 100)), cost: a.cost + b.cost + 2, simple: false });
          check({ expr: `${wrap(a)} * (1 ${sign} ${wrap(b)})`, v: a.v.map((x, i) => x * (1 + s * b.v[i])), cost: a.cost + b.cost + 2, simple: false });
        }
        // growth between two columns
        if (b.v.every((x) => x !== 0)) check({ expr: `(${wrap(a)} - ${wrap(b)}) / ${wrap(b)} * 100`, v: a.v.map((x, i) => ((x - b.v[i]) / b.v[i]) * 100), cost: a.cost + b.cost + 2.2, simple: false });
        if (b.v.every((x) => x !== 0)) check({ expr: `(${wrap(a)} - ${wrap(b)}) / ${wrap(b)}`, v: a.v.map((x, i) => (x - b.v[i]) / b.v[i]), cost: a.cost + b.cost + 2.2, simple: false });
      }
    if (found.length && Math.min(...found.map((f) => f.cost)) < 6) return;
    across();
    tiered();
    floored(pairs);
    stepped(pairs);
    solved();
    topped(pairs);
    if (found.length && Math.min(...found.map((f) => f.cost)) < 7.5) return;
    if (k > (quick ? 3 : 1) && k <= MAX_TRIPLE_ROWS) {
      const small = top.slice(0, 12);
      const sizes = base.filter((b) => /^[\w`. ]+$/.test(b.expr) && b.v.some((x) => x !== b.v[0])).slice(0, 7);
      for (let a = 0; a < sizes.length; a++)
        for (let b = a + 1; b < sizes.length; b++)
          for (let c = b + 1; c < sizes.length; c++) {
            const e: Num = { expr: `${sizes[a].expr} * ${sizes[b].expr} * ${sizes[c].expr}`, v: sizes[a].v.map((x, i) => x * sizes[b].v[i] * sizes[c].v[i]), cost: sizes[a].cost + sizes[b].cost + sizes[c].cost + 1.2, simple: false };
            check(e);
            for (const n of [1e6, 1e3, 1e9, 100, 1e4]) check({ expr: `${e.expr} / ${n}`, v: e.v.map((x) => x / n), cost: e.cost + 1.2, simple: false });
            scaled(e);
          }
      const firsts = pairs.filter((p) => !/sum\(|mean\(|max\(/.test(p.expr)).sort((a, b) => a.cost - b.cost).slice(0, 700);
      const near = (x: number) => Math.abs(x - yv[0]) <= half;
      for (const p of firsts)
        for (const c of small) {
          const [x, z] = [p.v[0], c.v[0]];
          const cost = p.cost + c.cost + 0.8;
          if (near(x + z)) check({ expr: `${p.expr} + ${c.expr}`, v: p.v.map((u, i) => u + c.v[i]), cost, simple: false });
          if (near(x - z)) check({ expr: `${p.expr} - ${c.expr}`, v: p.v.map((u, i) => u - c.v[i]), cost, simple: false });
          if (near(z - x)) check({ expr: `${c.expr} - ${wrap(p)}`, v: p.v.map((u, i) => c.v[i] - u), cost, simple: false });
          if (near(x * z)) check({ expr: `${wrap(p)} * ${c.expr}`, v: p.v.map((u, i) => u * c.v[i]), cost, simple: false });
          if (z !== 0 && near(x / z)) check({ expr: `${wrap(p)} / ${c.expr}`, v: p.v.map((u, i) => u / c.v[i]), cost, simple: false });
          if (x !== 0 && near(z / x)) check({ expr: `${c.expr} / ${wrap(p)}`, v: p.v.map((u, i) => c.v[i] / u), cost, simple: false });
          if (z !== 0 && near((x / z) * 100)) check({ expr: `${wrap(p)} / ${c.expr} * 100`, v: p.v.map((u, i) => (u / c.v[i]) * 100), cost: cost + 1.5, simple: false });
          if (x !== 0 && near((z / x) * 100)) check({ expr: `${c.expr} / ${wrap(p)} * 100`, v: p.v.map((u, i) => (c.v[i] / u) * 100), cost: cost + 1.5, simple: false });
          if (near(x * (1 - z / 100))) check({ expr: `${wrap(p)} * (1 - ${c.expr} / 100)`, v: p.v.map((u, i) => u * (1 - c.v[i] / 100)), cost: cost + 1, simple: false });
          if (near(x * (1 + z / 100))) check({ expr: `${wrap(p)} * (1 + ${c.expr} / 100)`, v: p.v.map((u, i) => u * (1 + c.v[i] / 100)), cost: cost + 1, simple: false });
          if (near(x * (1 - z))) check({ expr: `${wrap(p)} * (1 - ${c.expr})`, v: p.v.map((u, i) => u * (1 - c.v[i])), cost: cost + 1, simple: false });
          if (near(x * (1 + z))) check({ expr: `${wrap(p)} * (1 + ${c.expr})`, v: p.v.map((u, i) => u * (1 + c.v[i])), cost: cost + 1, simple: false });
        }
    }

    /** The sum, average, best or worst of several columns side by side. */
    function across() {
      const cols = features.filter((f) => f.nums && f.column && !/^zq\d/.test(f.column) && rows.every((r) => f.nums![r] !== null));
      if (holes) return;
      for (let a = 0; a < Math.min(cols.length, 10); a++)
        for (let b = a + 1; b < Math.min(cols.length, 10); b++) {
          const [x, y] = [cols[a], cols[b]];
          const cost = x.cost + y.cost + 1.4;
          check({ expr: `greatest(num(${x.expr}), num(${y.expr}))`, v: Float64Array.from(rows, (r) => Math.max(x.nums![r]!, y.nums![r]!)), cost, simple: true });
          check({ expr: `least(num(${x.expr}), num(${y.expr}))`, v: Float64Array.from(rows, (r) => Math.min(x.nums![r]!, y.nums![r]!)), cost, simple: true });
        }
      if (cols.length < 3) return;
      for (let a = 0; a < cols.length; a++)
        for (let b = a + 2; b < Math.min(cols.length, a + 12); b++) {
          const set = cols.slice(a, b + 1);
          const v = Float64Array.from(rows, (r) => set.reduce((s, f) => s + f.nums![r]!, 0));
          const plus = set.map((f) => f.expr).join(" + ");
          const list = set.map((f) => `num(${f.expr})`).join(", ");
          const cost = 3.4 + 0.25 * set.length;
          check({ expr: plus, v, cost, simple: false });
          check({ expr: `(${plus}) / ${set.length}`, v: v.map((x) => x / set.length), cost: cost + 0.2, simple: false });
          check({ expr: `greatest(${list})`, v: Float64Array.from(rows, (r) => Math.max(...set.map((f) => f.nums![r]!))), cost: cost + 0.3, simple: true });
          check({ expr: `least(${list})`, v: Float64Array.from(rows, (r) => Math.min(...set.map((f) => f.nums![r]!))), cost: cost + 0.3, simple: true });
        }
    }
    /** "Food is capped at 30": a limit that holds for one kind of row, or for all of them. */
    function capped() {
      if (!spread || holes) return;
      const asked = /\b(minimum|maximum|at least|at most|cap\w*|never|limit\w*|no (?:more|less) than|up to)\b/i.test(hint.text);
      for (const e of [...(asked ? [...pairs].sort((a, b) => a.cost - b.cost).slice(0, 60) : []), ...top.slice(0, 8), ...base.filter((b) => !top.slice(0, 8).includes(b) && /_between\(/.test(b.expr)).slice(0, 8)])
        for (const n of new Set([...hint.numbers, 0]))
          for (const [fn, g] of [["least", Math.min], ["greatest", Math.max]] as const) {
            const v = e.v.map((x) => g(x, n));
            const held = [...v.keys()].filter((i) => Math.abs(v[i] - e.v[i]) > half);
            const met = held.filter((i) => Math.abs(yv[i] - v[i]) <= half);
            // "With a minimum charge of 50", though nothing in this file was that small.
            const told = fn === "greatest" ? /\b(minimum|never (?:less|under|below))\b/i : /\b(maximum|capped|cap|never (?:more|over|above))\b/i;
            if (!held.length && n > 0 && told.test(hint.text)) { check({ expr: `${fn}(${e.simple ? `num(${e.expr})` : e.expr}, ${n})`, v, cost: e.cost + 0.5, simple: true }); continue; }
            if (!met.length || n < 0 || (n === 0 && fn === "least")) continue;
            const inner = e.simple ? `num(${e.expr})` : e.expr;
            if (met.length === held.length) check({ expr: `${fn}(${inner}, ${n})`, v, cost: e.cost + (asked && n ? 0.8 : 2), simple: true });
            for (const f of features) {
              if (!f.column || f.nums || f.days) continue;
              const kinds = new Set(met.map((i) => f.keys[rows[i]]));
              if (kinds.size !== 1 || kinds.has("")) continue;
              const q = [...kinds][0];
              const label = String(f.values[rows[met[0]]]);
              check({ expr: `if(${f.expr} == ${quoteText(label)}, ${fn}(${inner}, ${n}), ${inner})`, v: Float64Array.from(rows, (r, i) => (f.keys[r] === q ? v[i] : e.v[i])), cost: e.cost + 2.6 + (hint.words.has(label.toLowerCase()) ? 0 : 1.2), simple: true });
            }
          }
    }
    /** "The first 200 cost 0.20, everything above that 0.32": one rate up to a limit, another past it. */
    function tiered() {
      if (!spread || holes || k < 4) return;
      const ones = new Float64Array(k).fill(1);
      for (const e of [...top.filter((t) => !/days_|minutes_/.test(t.expr)).slice(0, 8), ...base.filter((t) => /minutes_between/.test(t.expr)).slice(0, 4), ...gaps])
        for (const b of hint.numbers) {
          const [low, high] = [e.v.map((x) => Math.min(x, b)), e.v.map((x) => Math.max(0, x - b))];
          if (b <= 0 || !high.some((x) => x > 0) || !high.some((x) => x === 0)) continue;
          // "First 30 minutes free, and 2 more for guests."
          if (k >= 6)
            for (const f of features) {
              if (!f.column || f.nums || f.days) continue;
              const kinds = [...new Set(rows.map((r) => f.keys[r]))];
              if (kinds.length !== 2 || kinds.includes("")) continue;
              const on = Float64Array.from(rows, (r) => (f.keys[r] === kinds[0] ? 1 : 0));
              const cs = rates([low, high, on, on.map((x) => 1 - x)], yv, half);
              if (!cs || cs[0] === cs[1] || cs[2] === cs[3] || cs.some((c) => c !== 0 && !spoken(c, hint.numbers))) continue;
              const part = (x: string, c: number) => (c === 1 ? x : `${x} * ${c}`);
              const inside = e.simple && !/\(/.test(e.expr) ? `num(${e.expr})` : e.expr;
              check({ expr: [cs[0] && part(`least(${inside}, ${b})`, cs[0]), cs[1] && part(`greatest(${inside} - ${b}, 0)`, cs[1]), choice(f, kinds, cs.slice(2))].filter(Boolean).join(" + "), v: Float64Array.from(low, (x, i) => cs[0] * x + cs[1] * high[i] + (on[i] ? cs[2] : cs[3])), cost: e.cost + f.cost + 3, simple: false });
            }
          for (const fixed of [false, true]) {
            if (k < (fixed ? 5 : 4)) continue;
            const cs = rates(fixed ? [low, high, ones] : [low, high], yv, half);
            if (!cs || cs.some((c) => weight(c) > 4) || cs[0] === cs[1]) continue;
            const part = (x: string, c: number) => (c === 1 ? x : `${x} * ${c}`);
            const items = [cs[0] && part(`least(num(${e.expr}), ${b})`, cs[0]), cs[1] && part(`greatest(num(${e.expr}) - ${b}, 0)`, cs[1]), fixed && cs[2] && String(cs[2])].filter(Boolean);
            check({ expr: items.join(" + "), v: Float64Array.from(low, (x, i) => cs[0] * x + cs[1] * high[i] + (fixed ? cs[2] : 0)), cost: e.cost + 3 + cs.reduce((s, c) => s + (c === 0 || hint.numbers.has(c) ? 0.2 : 0.5 * weight(c)), 0), simple: false });
          }
        }
    }
    /** Whole months, whole boxes: divided and rounded down or up. */
    function floored(pairs: Num[]) {
      // "1.80 for every hour or part of an hour."
      if (spread)
        for (const e of [...top.slice(0, 10), ...base.filter((b) => /_between\(/.test(b.expr))])
          for (const n of new Set([60, 7, 30, ...[...hint.numbers].filter((h) => h > 1)]))
            for (const [name, g] of [["ceil", (x: number) => Math.ceil(x - 1e-9)], ["floor", (x: number) => Math.floor(x + 1e-9)]] as const) {
              const v = e.v.map((x) => g(x / n));
              if (v.every((x) => x === v[0])) continue;
              scaled({ expr: `${name}(${wrap(e)} / ${n})`, v, cost: e.cost + 1 + (hint.numbers.has(n) || n === 60 ? 0 : 1), simple: true });
            }
      if (D !== 0 || !spread) return;
      for (const e of [...top, ...pairs.slice(0, 60)])
        for (const n of new Set([...[...hint.numbers].filter((h) => h > 1), 7, 30, 365, 12, 60, 365.25, 10, 100])) {
          const v = e.v.map((x) => x / n);
          const cost = e.cost + 1.6 + (hint.numbers.has(n) ? 0 : 1.2);
          if (v.every((x, i) => Math.floor(x + 1e-9) === yv[i])) push(`floor(${wrap(e)} / ${n})`, cost);
          else if (v.every((x, i) => Math.ceil(x - 1e-9) === yv[i])) push(`ceil(${wrap(e)} / ${n})`, cost + 0.3);
        }
      // "Enough whole packs to cover the gap."
      for (const e of [...top.slice(0, 8), ...gaps])
        for (const c of top.slice(0, 8)) {
          if (c.expr === e.expr || e.expr.includes(c.expr) || c.v.some((x) => x <= 0)) continue;
          const cost = e.cost + c.cost + 1.4;
          if (e.v.every((x, i) => Math.ceil(x / c.v[i] - 1e-9) === yv[i])) push(`ceil(${e.expr} / ${c.expr})`, cost);
          if (e.v.every((x, i) => Math.floor(x / c.v[i] + 1e-9) === yv[i])) push(`floor(${e.expr} / ${c.expr})`, cost + 0.1);
          if (e.v.every((x, i) => Math.floor(x / c.v[i] + 1e-9) + 1 === yv[i])) push(`floor(${e.expr} / ${c.expr}) + 1`, cost + 0.9);
        }
    }
    /** "Five or more get 10% off", "delivery is free over 50": the same sum, changed for some of the rows. */
    function stepped(pairs: Num[]) {
      if (!spread || holes || k < 5) return;
      const local = features.filter((f) => f.column).slice(0, 16).map((f) => feature(f.expr, rows.map((r) => f.values[r]), f.cost, f.column));
      const end = Date.now() + 500;
      for (const e of [...top, ...pairs.filter((p) => !/sum\(|mean\(|max\(/.test(p.expr)).sort((a, b) => a.cost - b.cost).slice(0, 160)]) {
        if (Date.now() > end) return;
        for (const add of [false, true]) {
          if (!add && e.v.some((x) => x === 0)) continue;
          const gaps = Array.from({ length: k }, (_, i) => (add ? yv[i] - e.v[i] : yv[i] / e.v[i]));
          const slack = (i: number) => (add ? half : half / Math.abs(e.v[i])) + 1e-9;
          const kinds: { c: number; rows: number[] }[] = [];
          // The rows least blurred by rounding say what the rates are.
          for (const i of [...gaps.keys()].sort((a, b) => slack(a) - slack(b))) {
            const hit = kinds.find((q) => Math.abs(q.c - gaps[i]) <= slack(i) + 1e-9);
            if (hit) hit.rows.push(i);
            else {
              let c: number | undefined;
              for (let p = 0; p <= 3 && c === undefined; p++) if (Math.abs(Number(gaps[i].toFixed(p)) - gaps[i]) <= slack(i)) c = Number(gaps[i].toFixed(p));
              if (c === undefined || kinds.length === 2) { kinds.length = 0; break; }
              kinds.push({ c, rows: [i] });
            }
          }
          if (kinds.length !== 2 || kinds.some((q) => q.rows.length < 2)) continue;
          const plain = add ? 0 : 1;
          if (!kinds.some((q) => q.c === plain) && weight(kinds[0].c) + weight(kinds[1].c) > 4) continue;
          const [some, rest] = kinds[1].c === plain ? kinds : kinds[0].c === plain ? [kinds[1], kinds[0]] : kinds;
          const t = { n: k, classOf: new Int32Array(k).fill(-1), need: [some.rows.length], distinct: false };
          for (const i of some.rows) t.classOf[i] = 0;
          for (const a of learnFilter(atomsFor(local, t, hint), t, 6, hint)) {
            const on = new Set(some.rows);
            const pct = [...hint.numbers].some((h) => Math.abs(1 - h / 100 - some.c) < 1e-9 || Math.abs(1 + h / 100 - some.c) < 1e-9 || h === some.c || h === -some.c) ? 0.3 : 0.9 + 0.5 * weight(some.c);
            check({ expr: add ? `${wrap(e)} + if(${a.expr}, ${some.c}, ${rest.c})` : `${wrap(e)} * if(${a.expr}, ${some.c}, ${rest.c})`, v: e.v.map((x, i) => (add ? x + (on.has(i) ? some.c : rest.c) : x * (on.has(i) ? some.c : rest.c))), cost: e.cost + a.cost + 1.2 + pct, simple: false });
          }
        }
      }
    }
    /** "Nights at the room rate, and 9 a night more with breakfast": a product, plus a rate for each kind of row. */
    function topped(pairs: Num[]) {
      if (!spread || holes || k < 6) return;
      const cols = base.filter((b) => b.v.some((x) => x !== b.v[0])).slice(0, 6);
      const kindsOf = features.filter((f) => f.column && !f.nums && !f.days).map((f) => ({ f, kinds: [...new Set(rows.map((r) => f.keys[r]))] })).filter((q) => q.kinds.length > 1 && q.kinds.length < 5 && !q.kinds.includes(""));
      const end = Date.now() + 400;
      for (const e of pairs.filter((p) => / \* /.test(p.expr) && !/sum\(|mean\(|max\(/.test(p.expr)).sort((a, b) => a.cost - b.cost).slice(0, 40)) {
        const left = yv.map((y, i) => y - e.v[i]);
        for (const { f, kinds } of kindsOf)
          for (const by of [undefined, ...cols.filter((c) => e.expr.includes(c.expr))]) {
            if (Date.now() > end) return;
            const cs = rates(kinds.map((q) => Float64Array.from(rows, (r, i) => (f.keys[r] === q ? (by ? by.v[i] : 1) : 0))), left, half);
            if (!cs || new Set(cs).size < 2 || cs.some((c) => weight(c) > 3)) continue;
            const pick = choice(f, kinds, cs);
            check({ expr: `${e.expr} + ${by ? `${wrap(by)} * ` : ""}${pick}`, v: e.v.map((x, i) => x + cs[kinds.indexOf(f.keys[rows[i]])] * (by ? by.v[i] : 1)), cost: e.cost + 1.4 + (by?.cost ?? 0.6) * 0.5 + cs.reduce((s, c) => s + (c === 0 || hint.numbers.has(c) ? 0.2 : 0.8 + 0.5 * weight(c)), 0), simple: false });
          }
      }
    }
    /** A rate for each column plus a fixed part, or a rate that depends on a category. */
    function solved() {
      if (!spread || holes) return;
      const ones = new Float64Array(k).fill(1);
      const cols = base.filter((b) => b.v.some((x) => x !== b.v[0])).slice(0, 9);
      const said = (c: number) => (hint.numbers.has(Math.abs(c)) || [...hint.numbers].some((h) => Math.abs(Math.abs(c) - h / 100) < 1e-9) ? 0.3 : 0.9 + 0.5 * weight(c));
      const offer = (set: Num[], fixed: boolean) => {
        if (k < set.length + (fixed ? 1 : 0) + 2) return;
        const cs = rates([...set.map((s) => s.v), ...(fixed ? [ones] : [])], yv, half);
        if (!cs || cs.some((c) => c === 0) || cs.some((c) => weight(c) > (hint.numbers.has(Math.abs(c)) ? 6 : set.some((s) => /days_|minutes_/.test(s.expr)) ? 2 : 3))) return;
        const parts = cs.map((c, i) => (i < set.length ? (Math.abs(c) === 1 ? wrap(set[i]) : `${wrap(set[i])} * ${Math.abs(c)}`) : String(Math.abs(c))));
        const expr = parts.reduce((s, p, i) => (i === 0 ? (cs[0] < 0 ? `0 - ${p}` : p) : `${s} ${cs[i] < 0 ? "-" : "+"} ${p}`), "");
        const v = Float64Array.from({ length: k }, (_, i) => cs.reduce((s, c, j) => s + c * (j < set.length ? set[j].v[i] : 1), 0));
        check({ expr, v, cost: 1.6 + set.reduce((s, x) => s + x.cost, 0) + cs.reduce((s, c) => s + said(c), 0), simple: false });
      };
      for (let a = 0; a < cols.length; a++) {
        offer([cols[a]], true);
        for (let b = a + 1; b < cols.length; b++) {
          offer([cols[a], cols[b]], false);
          offer([cols[a], cols[b]], true);
          if (cols.length <= 7) for (let c = b + 1; c < cols.length; c++) offer([cols[a], cols[b], cols[c]], false);
        }
      }
      // "Adults 48, children 24, and 5 more by phone."
      const kindly = features.filter((f) => f.column && !f.nums && !f.days).map((f) => ({ f, kinds: [...new Set(rows.map((r) => f.keys[r]))] })).filter((q) => q.kinds.length > 1 && q.kinds.length < 4 && !q.kinds.includes("") && q.kinds.every((x) => rows.filter((r) => q.f.keys[r] === x).length > 1));
      const along = [...cols.slice(0, 7), ...base.filter((b) => !cols.slice(0, 7).includes(b) && /_between\(/.test(b.expr) && b.v.some((x) => x !== b.v[0])).slice(0, 8)];
      for (const { f, kinds } of kindly)
        for (let a = 0; a < along.length; a++)
          for (let b = a; b < (a < 7 ? Math.min(7, along.length) : a + 1); b++) {
            const set = a === b ? [along[a]] : [along[a], along[b]];
            if (k < set.length + kinds.length + 2) continue;
            const cs = rates([...set.map((s) => s.v), ...kinds.map((q) => Float64Array.from(rows, (r) => (f.keys[r] === q ? 1 : 0)))], yv, half);
            if (!cs || cs.slice(0, set.length).some((c) => c <= 0) || cs.some((c) => weight(c) > (hint.numbers.has(Math.abs(c)) ? 6 : 2))) continue;
            const extra = cs.slice(set.length);
            if (new Set(extra).size < 2) continue;
            check({ expr: `${set.map((s, i) => (cs[i] === 1 ? wrap(s) : `${wrap(s)} * ${cs[i]}`)).join(" + ")} + ${choice(f, kinds, extra)}`, v: Float64Array.from(rows, (r, i) => set.reduce((s, x, q) => s + cs[q] * x.v[i], 0) + extra[kinds.indexOf(f.keys[r])]), cost: 2.4 + f.cost + set.reduce((s, x) => s + x.cost, 0) + cs.reduce((s, c) => s + (c === 0 ? 0.1 : said(c)), 0), simple: false });
          }
      // "18 an hour, 24 for nights": one rate for each value of a category.
      for (const f of features) {
        if (!f.column || f.nums || f.days) continue;
        const kinds = [...new Set(rows.map((r) => f.keys[r]))];
        if (kinds.length < 2 || kinds.length > 6 || kinds.includes("") || k < kinds.length) continue;
        for (const by of [undefined, ...cols.slice(0, 6), ...base.filter((b) => !cols.slice(0, 6).includes(b) && /_between\(/.test(b.expr) && b.v.some((x) => x !== b.v[0]))]) {
          const split = kinds.map((q) => Float64Array.from(rows, (r, i) => (f.keys[r] === q ? (by ? by.v[i] : 1) : 0)));
          const cs = rates(split, yv, half);
          // One row for each kind proves nothing, unless the sentence gives those very rates.
          const told = cs?.every((c) => hint.numbers.has(c));
          if (!told && k < kinds.length * 2) continue;
          if (!cs || cs.some((c) => weight(c) > 5) || new Set(cs).size < 2) {
            // The same with a fixed part on top: a standing charge.
            const plus = by && k >= kinds.length * 2 + 1 ? rates([...split, ones], yv, half) : undefined;
            if (!plus || plus.some((c) => weight(c) > 4) || plus.at(-1) === 0) continue;
            const fixed = plus.at(-1)!;
            check({ expr: `${wrap(by!)} * ${choice(f, kinds, plus.slice(0, -1))} ${fixed < 0 ? "-" : "+"} ${Math.abs(fixed)}`, v: Float64Array.from(rows, (r, i) => plus[kinds.indexOf(f.keys[r])] * by!.v[i] + fixed), cost: 3 + f.cost + by!.cost + plus.reduce((s, c) => s + said(c), 0), simple: false });
            continue;
          }
          const pick = choice(f, kinds, cs);
          check({ expr: by ? `${wrap(by)} * ${pick}` : pick, v: Float64Array.from(rows, (r, i) => cs[kinds.indexOf(f.keys[r])] * (by ? by.v[i] : 1)), cost: 2.4 + f.cost + (by?.cost ?? 0.6) + cs.reduce((s, c) => s + said(c), 0), simple: false });
        }
      }
    }
  }

  /** A figure that has to be worked out on the way to something that isn't a figure. */
  function inner(v: number[], unit = 1): Formula | undefined {
    if (v.some((x) => !Number.isFinite(x))) return undefined;
    return formulasFor("", v.map((x) => x / unit), features.filter((f) => f.nums || f.days || clockOf(f)), rows, hint, 1, true).filter((f) => f.cost < 9)[0];
  }

  /** "11:30" from a start and a length; "5:07" from seconds shared over a distance. */
  function times() {
    const ts = target.map((t) => (typeof t === "string" ? /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(t.trim()) : null));
    if (ts.some((t) => !t) || new Set(keys).size < 2) return;
    const parts = ts.map((t) => t!.slice(1).filter((x) => x !== undefined).map(Number));
    const size = parts[0].length;
    if (parts.some((p) => p.length !== size || p.slice(1).some((x) => x > 59))) return;
    if (size === 2 && ts.every((t) => t![1].length === 2) && parts.every((p) => p[0] < 24))
      for (const f of features) {
        const at = f.column && !f.nums && !f.days ? clockOf(f) : undefined;
        if (!at || rows.some((r) => at[r] === null)) continue;
        const gap = parts.map((p, i) => (p[0] * 60 + p[1] - Math.floor(at[rows[i]]!) + 1440) % 1440);
        if (gap.every((g) => g === 0)) continue;
        if (new Set(gap).size === 1) { push(`add_minutes(${f.expr}, ${gap[0] > 720 ? gap[0] - 1440 : gap[0]})`, 3); continue; }
        const e = inner(gap);
        if (e) push(`add_minutes(${f.expr}, ${e.expr})`, 1.4 + e.cost);
      }
    if (found.length) return;
    const e = inner(parts.map((p) => p.reduce((s, x) => s * 60 + x, 0)));
    if (!e) return;
    const whole = /^[a-z_]+\((?:[^()]|\([^()]*\))*\)$/.test(e.expr) ? e.expr : `(${e.expr})`;
    const two = (s: string) => `right(concat('0', ${s}), 2)`;
    const wide = ts.every((t) => t![1].length === 2);
    const head = (s: string) => (wide ? two(s) : s);
    push(size === 2 ? `concat(${head(`floor(${whole} / 60)`)}, ':', ${two(`${whole} % 60`)})` : `concat(${head(`floor(${whole} / 3600)`)}, ':', ${two(`floor(${whole} % 3600 / 60)`)}, ':', ${two(`${whole} % 60`)})`, 1.6 + e.cost);
  }

  /** "overdue", or else "4 days left": a fixed word for some rows and something worked out for the rest. */
  function mixed() {
    if (m < 4 || quick) return;
    const texts = target.map((t) => (typeof t === "string" ? t : ""));
    for (const word of [...new Set(texts)].filter((t) => t && !/\d/.test(t)).slice(0, 3)) {
      const [on, off] = [texts.flatMap((t, i) => (t === word ? [i] : [])), texts.flatMap((t, i) => (t === word ? [] : [i]))];
      if (off.length < 2 || !off.every((i) => /\d/.test(texts[i]))) continue;
      const tests: { expr: string; cost: number }[] = [];
      for (const f of features) {
        if (f.column && f.keys.includes("") && rows.every((r, i) => (f.keys[r] === "") === (texts[i] === word))) tests.push({ expr: `is_empty(${f.expr})`, cost: 1 });
        if (!f.nums || f.test || rows.some((r) => f.nums![r] === null)) continue;
        for (const t of new Set([0, ...hint.numbers]))
          for (const [op, g] of [["==", (x: number) => x === t], ["<", (x: number) => x < t], ["<=", (x: number) => x <= t], [">", (x: number) => x > t], [">=", (x: number) => x >= t]] as const)
            if (on.every((i) => g(f.nums![rows[i]]!)) && !off.some((i) => g(f.nums![rows[i]]!))) tests.push({ expr: `${f.column ? `num(${f.expr})` : f.expr} ${op} ${t}`, cost: f.cost * 0.5 + (op === "==" ? -0.3 : (op.length - 1) * 0.1) });
      }
      if (!tests.length) continue;
      const rest = formulasFor(name, off.map((i) => target[i]), features, off.map((i) => rows[i]), hint, 1).filter((f) => f.cost < 9 && !/^if\(/.test(f.expr))[0];
      // Beside a word, 12.50 is written out in full: the column can't be dressed as figures afterwards.
      const places = new Set(off.map((i) => /^-?\d+\.(\d+)$/.exec(texts[i])?.[1].length ?? 0));
      if (rest && places.size === 1 && !places.has(0)) rest.expr = `fixed(${/^round\((.*), \d+\)$/.exec(rest.expr)?.[1] ?? rest.expr}, ${[...places][0]})`;
      if (rest) for (const t of tests.sort((a, b) => a.cost - b.cost).slice(0, 4)) push(`if(${t.expr}, ${quoteText(word)}, ${rest.expr})`, 1.6 + t.cost + rest.cost);
    }
  }

  function dates(y: (number | null)[]) {
    for (const { f, days } of mapped) {
      if (!days || !f.column) continue;
      let gap: number | undefined;
      let ok = true;
      for (let i = 0; i < m && ok; i++) {
        const d = days[rows[i]];
        if (y[i] === null || d === null) ok = y[i] === d;
        else if (gap === undefined) gap = y[i]! - d;
        else ok = y[i]! - d === gap;
      }
      if (ok && gap !== undefined) push(gap ? `add_days(${f.expr}, ${gap})` : `date(${f.expr})`, 2.5 + (gap ? 0.3 : 0));
      if (!ok || gap! > 2)
        for (let b = 1; b <= 30; b++)
          if (y.every((v, i) => v !== null && days[rows[i]] !== null && addBusinessDays(days[rows[i]]!, b) === v)) {
            push(`add_business_days(${f.expr}, ${b})`, 2.9 + (/business|working|weekday/i.test(hint.text) ? -0.5 : 0));
            break;
          }
      const ends = y.every((v, i) => v === null || (days[rows[i]] !== null && dayText(v + 1).endsWith("-01") && dayText(v).slice(0, 7) === dayText(days[rows[i]]!).slice(0, 7)));
      if (ends) push(`month_end(${f.expr})`, 2.5);
      // A number of days held in another column.
      for (const g of mapped) {
        if (!g.nums || !g.f.column) continue;
        if (y.every((v, i) => v !== null && days[rows[i]] !== null && g.nums![rows[i]] !== null && v === days[rows[i]]! + g.nums![rows[i]]!)) push(`add_days(${f.expr}, ${g.f.expr})`, 3.4);
      }
      // "Runs out": a number of days that has to be worked out first.
      const gaps = y.map((v, i) => (v === null || days[rows[i]] === null ? NaN : v - days[rows[i]]!));
      if (!found.length && new Set(gaps).size > 1 && gaps.every((g) => Math.abs(g) < 4000)) {
        const e = inner(gaps);
        if (e && !/_between|_until/.test(e.expr)) push(`add_days(${f.expr}, ${e.expr})`, 1.6 + e.cost);
      }
    }
  }

  /** Text built from parts of columns with fixed text between them. */
  function pieces() {
    const want = target.map((v) => (v === null ? "" : String(v)));
    if (m < 2 && want.join("").length < 3) return;
    const parts = features
      .map((f) => ({ f, t: rows.map((r) => (f.values[r] === null ? "" : typeof f.values[r] === "number" ? cellKey(f.values[r]).slice(1) : String(f.values[r]))) }))
      .concat(
        // 250000 written as 250k, 12.5 as 12.50.
        features.filter((f) => f.column && f.nums && rows.every((r) => f.nums![r] !== null)).slice(0, 8).flatMap((f) =>
          ([["num(X) / 1000", (x: number) => String(Number((x / 1000).toPrecision(12)))], ["round(num(X) / 1000)", (x: number) => String(roundTo(x / 1000, 0))], ["round(num(X))", (x: number) => String(roundTo(x, 0))], ["fixed(num(X), 2)", (x: number) => roundTo(x, 2).toFixed(2)], ["fixed(num(X), 0, ',')", (x: number) => roundTo(x, 0).toLocaleString("en-US")]] as [string, (x: number) => string][]).map(([e, g]) => ({ f: Object.assign(Object.create(f) as Feature, { expr: e.replace("X", f.expr), cost: f.cost + 1.2 }), t: rows.map((r) => g(f.nums![r]!)) })),
        ),
      )
      .filter((p) => p.t.some((t) => t !== "") && (new Set(p.t).size > (m > 2 ? 1 : 0) || (p.f.column && p.t[0].length > 3 && new Set(p.f.keys).size > 1)) && want.some((w, i) => p.t[i] !== "" && w.includes(p.t[i])))
      .sort((a, b) => a.f.cost - b.f.cost)
      .slice(0, 40);
    // "1h 05m", "12:07": a number of minutes or seconds written as a time.
    const spans: Feature[] = [...features.filter((f) => f.nums && (f.column || /_between\(/.test(f.expr))).slice(0, 12), ...clockGaps(features).map((g) => feature(g.expr, g.minutes, 2.5))];
    for (const f of spans) {
      const x = rows.map((r) => f.nums![r]);
      if (x.every((v) => v !== null && v >= 0) && x.some((v) => !Number.isInteger(v)) && want.some((w) => /\d:\d\d\.\d/.test(w))) {
        const e = f.column ? `num(${f.expr})` : f.expr;
        const cut = (v: number) => Number((v % 60).toFixed(6));
        for (const places of [1, 2, 3]) {
          const wide = (x as number[]).map((v) => roundTo(cut(v), places).toFixed(places).padStart(places + 3, "0"));
          if (want.every((w, i) => w.includes(wide[i]))) parts.push({ f: Object.assign(Object.create(f) as Feature, { expr: `right(concat('0', fixed(${e} % 60, ${places})), ${places + 3})`, cost: f.cost + 1 }), t: wide });
        }
        parts.push({ f: Object.assign(Object.create(f) as Feature, { expr: `floor(${e} / 60)`, cost: f.cost + 0.9 }), t: (x as number[]).map((v) => String(Math.floor(v / 60))) });
      }
      if (x.some((v) => v === null || v < 0 || !Number.isInteger(v)) || Math.max(...(x as number[])) < 60) continue;
      const e = f.column ? `num(${f.expr})` : f.expr;
      const two = (s: string) => `right(concat('0', ${s}), 2)`;
      for (const [expr, g] of [[`floor(${e} / 60)`, (v: number) => Math.floor(v / 60)], [`${e} % 60`, (v: number) => v % 60], [`floor(${e} / 3600)`, (v: number) => Math.floor(v / 3600)], [`floor(${e} % 3600 / 60)`, (v: number) => Math.floor((v % 3600) / 60)]] as const) {
        const v = (x as number[]).map(g);
        const plain = v.map(String);
        const wide = v.map((n) => String(n).padStart(2, "0"));
        if (want.every((w, i) => w.includes(plain[i]))) parts.push({ f: Object.assign(Object.create(f) as Feature, { expr, cost: f.cost + 1 }), t: plain });
        if (v.every((n) => n < 100) && want.every((w, i) => w.includes(wide[i]))) parts.push({ f: Object.assign(Object.create(f) as Feature, { expr: two(expr), cost: f.cost + (/%/.test(expr) ? 0.9 : 1.2) }), t: wide });
      }
    }
    // "ASH, Ari": a part in capitals.
    for (const f of features.filter((x) => !x.nums && !x.days).slice(0, 60)) {
      const t = rows.map((r) => String(f.values[r] ?? "").toUpperCase());
      if (t.every((x, i) => x && want[i].includes(x)) && t.some((x, i) => x !== String(f.values[rows[i]] ?? ""))) parts.push({ f: Object.assign(Object.create(f) as Feature, { expr: `upper(${f.expr})`, cost: f.cost + 0.8 }), t });
    }
    let budget = 20000;
    const best: { parts: string[]; cost: number }[] = [];
    const walk = (at: number[], acc: string[], cost: number, used: number) => {
      if (--budget < 0 || acc.length > 13 || (best.length && cost > best[0].cost + 1.5)) return;
      if (at.every((p, i) => p === want[i].length)) {
        if (used && acc.length > 1) best.push({ parts: acc, cost });
        best.sort((a, b) => a.cost - b.cost);
        return;
      }
      for (const p of parts) if (p.t.every((t, i) => want[i].startsWith(t, at[i]))) walk(at.map((x, i) => x + p.t[i].length), [...acc, p.f.expr], cost + p.f.cost + 0.4, used + 1);
      if (acc.length && acc.at(-1)!.startsWith("'")) return;
      let common = want[0].slice(at[0]);
      for (let i = 1; i < m && common; i++) {
        const rest = want[i].slice(at[i]);
        let k = 0;
        while (k < common.length && common[k] === rest[k]) k++;
        common = common.slice(0, k);
      }
      for (let n = common.length; n > 0 && n > common.length - 12; n--) walk(at.map((x) => x + n), [...acc, quoteText(common.slice(0, n))], cost + 1 + 0.06 * n + (n === common.length ? 0 : 0.5) + (/\d{4}-\d\d-\d\d/.test(common.slice(0, n)) ? 4 : 0), used);
    };
    // The same words in another case: "Ada Lowe" to "LOWE".
    for (const f of features) {
      if (f.column || f.nums || f.days) continue;
      const t = rows.map((r) => String(f.values[r] ?? ""));
      if (want.every((w, i) => w === t[i].toUpperCase())) push(`upper(${f.expr})`, f.cost + 1);
      else if (want.every((w, i) => w === t[i].toLowerCase())) push(`lower(${f.expr})`, f.cost + 1);
    }
    // The same words with something fixed taken out: "Echo (live)" to "Echo".
    for (const f of features) {
      if (!f.column || f.nums || f.days) continue;
      const t = rows.map((r) => String(f.values[r] ?? ""));
      const at = t.findIndex((x, i) => x.length > want[i].length && want[i] !== "");
      if (at < 0) continue;
      let p = 0;
      while (p < want[at].length && t[at][p] === want[at][p]) p++;
      const size = t[at].length - want[at].length;
      for (let q = p; q >= Math.max(0, p - size); q--) {
        const out = t[at].slice(q, q + size);
        if (t[at].slice(0, q) + t[at].slice(q + size) !== want[at]) continue;
        if (t.every((x, i) => x.replaceAll(out, "") === want[i])) { push(`replace(${f.expr}, ${quoteText(out)}, '')`, f.cost + 2 + 0.05 * size); break; }
      }
    }
    // Initials: the first letter of each word.
    for (const f of features.filter((x) => x.column && !x.nums && !x.days)) {
      const words = rows.map((r) => String(f.values[r] ?? "").trim().split(/\s+/));
      for (const [glue, end] of [["", ""], [".", "."], [". ", "."]])
        if (words.every((w, i) => w.length === 2 && want[i].toLowerCase() === (w.map((x) => x[0] ?? "").join(glue) + end).toLowerCase() && want[i].length > 1)) {
          const upper = rows.some((_, i) => want[i] !== words[i].map((x) => x[0]).join(glue) + end);
          const body = `concat(left(${f.expr}, 1), ${glue ? quoteText(glue) + ", " : ""}left(split_part(${f.expr}, ' ', 2), 1)${end ? ", " + quoteText(end) : ""})`;
          push(upper ? `upper(${body})` : body, 3);
        }
    }
    walk(new Array(m).fill(0), [], 0.6, 0);
    // "45 min, 18.00": a figure in the middle of the text that has to be worked out.
    if (!best.length && !quick && m > 2) {
      const tried = new Map<string, Formula | undefined>();
      const number = (at: number[]): { f: Formula; sizes: number[]; expr: string } | undefined => {
        const ns = want.map((w, i) => /^-?\d+(?:\.\d+)?(?![\d.]*\d)/.exec(w.slice(at[i]))?.[0]);
        if (ns.some((x) => !x) || new Set(ns).size < 2) return undefined;
        const id = at.join();
        if (!tried.has(id)) {
          if (tried.size > 6) return undefined;
          tried.set(id, formulasFor(name, ns as string[], features, rows, hint, 1, true).filter((f) => f.cost < 9 && !/^if\(.*'/.test(f.expr))[0]);
        }
        const f = tried.get(id);
        const places = new Set(ns.map((x) => x!.split(".")[1]?.length ?? 0));
        const bare = f && (/^round\((.*), \d+\)$/.exec(f.expr)?.[1] ?? f.expr);
        return f && { f, sizes: ns.map((x) => x!.length), expr: places.size === 1 && !places.has(0) ? `fixed(${bare}, ${[...places][0]})` : f.expr };
      };
      budget = 6000;
      const go = (at: number[], acc: string[], cost: number, used: number) => {
        if (--budget < 0 || acc.length > 13 || best.length) return;
        if (at.every((p, i) => p === want[i].length)) { if (used && acc.length > 1) best.push({ parts: acc, cost }); return; }
        for (const p of parts) if (p.t.every((t, i) => t !== "" && want[i].startsWith(t, at[i]))) go(at.map((x, i) => x + p.t[i].length), [...acc, p.f.expr], cost + p.f.cost + 0.4, used + 1);
        if (!acc.length || acc.at(-1)!.startsWith("'")) {
          const hit = number(at);
          if (hit) go(at.map((x, i) => x + hit.sizes[i]), [...acc, hit.expr], cost + hit.f.cost + 0.4, used + 1);
        }
        if (acc.length && acc.at(-1)!.startsWith("'")) return;
        let n = 0;
        while (n < 40 && at[0] + n < want[0].length && want.every((w, i) => w[at[i] + n] === want[0][at[0] + n])) n++;
        for (let k = n; k > 0 && k > n - 4; k--) go(at.map((x) => x + k), [...acc, quoteText(want[0].slice(at[0], at[0] + k))], cost + 1 + 0.06 * k, used);
      };
      go(new Array(m).fill(0), [], 0.6, 0);
    }
    for (const b of best.slice(0, 3)) {
      push(`concat(${b.parts.join(", ")})`, b.cost);
      for (const f of features) {
        const v = f.column && !f.nums ? f.values[rows[0]] : null;
        if (typeof v !== "string" || v.length < 3 || !rows.every((r) => f.values[r] === v) || new Set(f.keys).size < 2) continue;
        const at = b.parts.findIndex((p) => p.startsWith("'") && p.includes(v));
        if (at < 0) continue;
        const text = b.parts[at].slice(1, -1);
        const k = text.indexOf(v);
        if (/[\p{L}\p{N}]/u.test((text[k - 1] ?? " ") + (text[k + v.length] ?? " "))) continue;
        push(`concat(${[...b.parts.slice(0, at), ...(k ? [`'${text.slice(0, k)}'`] : []), f.expr, ...(k + v.length < text.length ? [`'${text.slice(k + v.length)}'`] : []), ...b.parts.slice(at + 1)].join(", ")})`, b.cost - 0.4);
      }
    }
  }

  /** "Who won": one column when the first figure is bigger, another when the second is. */
  function picked() {
    if (found.length || m < 4) return;
    const nums = features.filter((f) => f.column && f.nums && rows.every((r) => f.nums![r] !== null)).slice(0, 8);
    const from = features.filter((f) => f.column).slice(0, 20);
    const pick = (at: number[]): { expr: string; cost: number } | undefined => {
      if (!at.length) return { expr: "", cost: 0 };
      if (at.length > 1 && new Set(at.map((i) => keys[i])).size === 1) { const v = target[at[0]]; return { expr: v === null || v === "" ? "null" : keys[at[0]].startsWith("#") ? keys[at[0]].slice(1) : quoteText(String(v)), cost: 0.8 }; }
      const f = from.find((x) => at.every((i) => x.keys[rows[i]] === keys[i]));
      return f && { expr: f.expr, cost: 0.8 };
    };
    for (let a = 0; a < nums.length; a++)
      for (let b = a + 1; b < nums.length; b++) {
        const [x, y] = [nums[a], nums[b]];
        const [more, less, level] = [1, -1, 0].map((s) => rows.map((_, i) => i).filter((i) => Math.sign(x.nums![rows[i]]! - y.nums![rows[i]]!) === s));
        if (more.length < 2 || less.length < 2) continue;
        const [p, q, e] = [pick(more), pick(less), pick(level)];
        if (!p || !q || !e || p.expr === q.expr || (/^'/.test(p.expr) && /^'/.test(q.expr)) || (!/^[a-z_`]/i.test(p.expr) && !/^[a-z_`]/i.test(q.expr))) continue;
        const [l, r] = [`num(${x.expr})`, `num(${y.expr})`];
        push(e.expr ? `if(${l} > ${r}, ${p.expr}, if(${l} < ${r}, ${q.expr}, ${e.expr}))` : `if(${l} >= ${r}, ${p.expr}, ${q.expr})`, 3.2 + p.cost + q.cost + e.cost);
      }
  }

  /** Labels the sentence spells out, even one no row has earned yet. */
  function said() {
    const bands = saidBands(hint.text);
    if (!bands) return;
    const same = new Map(target.map((v) => [norm(String(v ?? "")), String(v ?? "")]));
    if (![...same.keys()].every((k) => bands.some((b) => norm(b.label) === k))) return;
    const labels = bands.map((b) => same.get(norm(b.label)) ?? b.label);
    for (const f of features) {
      if (!f.nums || f.test) continue;
      for (const unit of unitsIn(hint.text)) {
      const which = (x: number) => { const i = bands.findIndex((b) => b.to !== undefined && (b.op === "<" ? x < b.to * unit : x <= b.to * unit)); return labels[i < 0 ? labels.length - 1 : i]; };
      if (!rows.every((r, i) => f.nums![r] !== null && which(f.nums![r]!) === String(target[i]))) continue;
      const e = f.column && f.expr === printName(f.column) ? `num(${f.expr})` : f.expr;
      push(`${bands.slice(0, -1).map((b, i) => `if(${e} ${b.op} ${b.to! * unit}, ${quoteText(labels[i])}, `).join("")}${quoteText(labels.at(-1)!)}${")".repeat(bands.length - 1)}`, 1.2 + f.cost + 0.4 * bands.length + (unit === 1 ? 0 : 0.5));
      }
    }
  }

  /** Labels: "large" when the amount is at least 100, a name for each code, and so on. */
  function buckets() {
    const labels = [...new Set(keys)];
    if (labels.length < 2 || labels.length > 8 || m < 3) return partial();
    // A label for every row is the report copied out, not a rule.
    if (labels.length >= m) return partial();
    const copied = labels.every((k) => k.startsWith("#")) ? (labels.length > m / 2 ? 6 : 2) : labels.length > m / 2 ? 2 : 0;
    const text = (k: string) => {
      const v = target[keys.indexOf(k)];
      if (v === null || v === "") return "null";
      return typeof v === "string" && !(k.startsWith("#") && !/[^\d.-]/.test(v.trim())) ? quoteText(v) : typeof v === "string" ? v.trim() : String(v);
    };
    for (const f of features) {
      // one label per value
      const map = new Map<string, string>();
      let ok = true;
      for (let i = 0; i < m && ok; i++) {
        const k = f.keys[rows[i]];
        ok = (map.get(k) ?? keys[i]) === keys[i];
        map.set(k, keys[i]);
      }
      if (ok && f.column && !f.nums && map.size <= 8 && map.size < m && !map.has("")) {
        const common = labels.map((l) => [l, [...map.values()].filter((x) => x === l).length] as const).sort((a, b) => b[1] - a[1])[0][0];
        const rest = labels.filter((l) => l !== common);
        const tests = rest.map((l) => {
          const vs = [...map].filter(([, x]) => x === l).map(([k]) => quoteText(String(f.values[f.keys.indexOf(k)])));
          return `if(${vs.length === 1 ? `${f.expr} == ${vs[0]}` : `${f.expr} in [${vs.join(", ")}]`}, ${text(l)}, `;
        });
        push(tests.join("") + text(common) + ")".repeat(rest.length), 3 + copied + f.cost + map.size * 0.9 - (labels.length === 2 && map.size > 2 ? 0.5 : 0));
      }
    }
    // Ranges of a number: look for one with a single run per label.
    const ranged: Num[] = features.filter((f) => f.nums && f.column).slice(0, 12).map((f) => ({ expr: `num(${f.expr})`, v: Float64Array.from(rows, (r) => f.nums![r] ?? NaN), cost: f.cost, simple: true }));
    for (const f of features.filter((x) => x.nums && !x.column).slice(0, 12)) ranged.push({ expr: f.expr, v: Float64Array.from(rows, (r) => f.nums![r] ?? NaN), cost: f.cost, simple: true });
    const n0 = ranged.length;
    for (let a = 0; a < Math.min(n0, 8); a++)
      for (let b = 0; b < Math.min(n0, 8); b++)
        if (a !== b) {
          if (a < b) ranged.push({ expr: `${ranged[a].expr} * ${ranged[b].expr}`, v: ranged[a].v.map((x, i) => x * ranged[b].v[i]), cost: 3, simple: false });
          ranged.push({ expr: `${ranged[a].expr} - ${ranged[b].expr}`, v: ranged[a].v.map((x, i) => x - ranged[b].v[i]), cost: 3, simple: false });
          if (ranged[b].v.every((x) => x !== 0)) ranged.push({ expr: `${ranged[a].expr} / ${ranged[b].expr}`, v: ranged[a].v.map((x, i) => x / ranged[b].v[i]), cost: 3.2, simple: false });
        }
    for (const r of ranged) {
      if (r.v.some(Number.isNaN)) continue;
      const order = [...r.v.keys()].sort((a, b) => r.v[b] - r.v[a]);
      const runs: { label: string; low: number; high: number }[] = [];
      let ok = true;
      for (const i of order) {
        const last = runs.at(-1);
        if (last && last.label === keys[i]) last.low = r.v[i];
        else if (runs.some((x) => x.label === keys[i]) || (last && last.low === r.v[i])) {
          ok = false;
          break;
        } else runs.push({ label: keys[i], high: r.v[i], low: r.v[i] });
      }
      if (!ok || runs.length < 2) continue;
      let expr = text(runs.at(-1)!.label);
      let cost = 2.5 + r.cost;
      for (let j = runs.length - 2; j >= 0; j--) {
        const t = between(runs[j + 1].high, runs[j].low);
        expr = `if(${r.expr} ${upward(t, runs[j + 1].high, runs[j].low, hint)} ${t}, ${text(runs[j].label)}, ${expr})`;
        cost += 1.6;
      }
      push(expr, cost + copied);
    }
    if (labels.length > 2 && labels.length < 6) decisions();
    if (labels.length === 2) {
      for (const yes of labels) {
        const local = features.map((f) => feature(f.expr, rows.map((r) => f.values[r]), f.cost, f.column));
        const target2 = { n: m, classOf: Int32Array.from(keys, (k) => (k === yes ? 0 : -1)), need: [keys.filter((k) => k === yes).length], distinct: false };
        for (const a of learnFilter(atomsFor(local, target2, hint), target2, 7)) push(`if(${a.expr}, ${text(yes)}, ${text(labels.find((l) => l !== yes)!)})`, a.cost + 2 + copied);
        const truth = (k: string) => /^(true|yes|1|#1)$/i.test(k);
        if (truth(yes) && typeof target[0] === "boolean") for (const a of learnFilter(atomsFor(local, target2, hint), target2, 2)) push(a.expr, a.cost);
      }
    }
    partial();

    /** "Out when there are none, low under the reorder level, otherwise ok": one test at a time. */
    function decisions() {
      const local = features.filter((f) => f.column || f.cost < 2.4).slice(0, 24).map((f) => feature(f.expr, rows.map((r) => f.values[r]), f.cost, f.column));
      const end = Date.now() + 700;
      let best = Infinity;
      const walk = (left: string[], at: number[], head: string, cost: number, depth: number) => {
        if (Date.now() > end || cost > best + 2) return;
        if (left.length === 1) {
          best = Math.min(best, cost);
          push(`${head}${text(left[0])}${")".repeat(depth)}`, cost + copied);
          return;
        }
        const here = local.map((f) => feature(f.expr, at.map((i) => f.values[i]), f.cost, f.column));
        for (const yes of left) {
          const t = { n: at.length, classOf: Int32Array.from(at, (i) => (keys[i] === yes ? 0 : -1)), need: [at.filter((i) => keys[i] === yes).length], distinct: false };
          for (const a of atomsFor(here, t, hint).filter((x) => exact(x.bits, t)).slice(0, left.length > 2 ? 3 : 7)) walk(left.filter((l) => l !== yes), at.filter((i) => keys[i] !== yes), `${head}if(${a.expr}, ${text(yes)}, `, cost + a.cost * 0.8 + 0.6 + (!hint.dates?.length && /'\d{4}-\d\d-\d\d/.test(a.expr) ? 1.5 : 0), depth + 1);
        }
      };
      walk(labels, keys.map((_, i) => i), "", 1.5, 0);
    }
  }

  /** A formula for most rows and a fixed value for the rest: a late fee, or nothing. */
  function partial() {
    const count = new Map<string, number>();
    for (const k of keys) count.set(k, (count.get(k) ?? 0) + 1);
    // A dash among figures stands for "none", even once.
    const word = [...count].filter(([k]) => !k.startsWith("#"));
    const [fixed, times] = (word.length === 1 && count.size > 2 ? word[0] : [...count].sort((a, b) => b[1] - a[1])[0]) ?? ["", 0];
    if (times < (word.length === 1 && m > 4 ? 1 : 2) || times > m - 2) return;
    const rest = keys.map((k, i) => (k === fixed ? -1 : i)).filter((i) => i >= 0);
    const inner = formulasFor(name, rest.map((i) => target[i]), features.filter((f) => f.column), rest.map((i) => rows[i]), hint, 2).filter((f) => f.cost < 6 && !/^if\(|^'/.test(f.expr));
    if (!inner.length) return;
    const local = features.filter((f) => f.column).map((f) => feature(f.expr, rows.map((r) => f.values[r]), f.cost, f.column));
    const t = { n: m, classOf: Int32Array.from(keys, (k) => (k === fixed ? -1 : 0)), need: [rest.length], distinct: false };
    const v = target[keys.indexOf(fixed)];
    const shown = v === null || v === "" ? "null" : fixed.startsWith("#") ? fixed.slice(1) : quoteText(String(v));
    // Written out to full places, 12.50: beside a word the column can't be dressed as a whole.
    const ps = new Set(rest.map((i) => /^-?\d+\.(\d+)$/.exec(String(target[i] ?? ""))?.[1].length ?? 0));
    const full = (e: string) => (!fixed.startsWith("#") && fixed && typeof target[rest[0]] === "string" && ps.size === 1 && !ps.has(0) ? `fixed(${/^round\((.*), \d+\)$/.exec(e)?.[1] ?? e}, ${[...ps][0]})` : e);
    for (const a of learnFilter(atomsFor(local, t, hint), t, 2)) for (const f of inner) push(`if(${a.expr}, ${full(f.expr)}, ${shown})`, a.cost + f.cost + 2);
  }

  function between(low: number, high: number): number {
    for (const [h, ops] of [...(hint.limits ?? []), ...(hint.labels ?? [])]) if (h > low && h <= high && ops.has(">=")) return h;
    for (const h of hint.numbers) if (h >= low && h <= high) return h;
    for (let e = Math.ceil(Math.log10(Math.max(Math.abs(high), 1))) + 1; e > -7; e--)
      for (const s of [5, 2.5, 2, 1]) {
        const step = s * 10 ** e;
        const c = Math.floor(high / step + 1e-9) * step;
        if (c > low - 1e-12 && c <= high + 1e-12) return Number(c.toPrecision(12));
      }
    return high;
  }
}
