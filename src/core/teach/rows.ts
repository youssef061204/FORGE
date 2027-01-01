/**
 * Explains a report as rows of one table: which were kept, in what order, and
 * how each column was worked out. Grouped reports use this too, on a table
 * with one row per group.
 */
import type { Json, Table } from "../table";
import { profileTable, schemaOf } from "../profile";
import { compileRecipe, runPlan } from "../recipe/engine";
import { printName } from "../recipe/expr";
import { roundTo } from "../recipe/functions";
import { cellKey, feature, pairFeatures, type Feature } from "./features";
import { atomsFor, learnFilter, type Atom, type Target } from "./filters";
import { saidBands, type Hint } from "./hint";
import { formulasFor, nameBonus, type Formula } from "./formulas";

/** Stands for a cell nobody is sure of: it fits anything. */
export const UNSURE = "\u0000?";

/** The finished report, as cells. */
export type Report = { columns: string[]; values: Json[][]; keys: string[][]; rows: number };
export type RowPlan = {
  where?: string;
  /** keep the first row for each value of `by` once sorted by `sort` */
  best?: { by: string[]; sort: string; byGroup?: boolean; /** this many of each, rather than one */ n?: number };
  sort?: string[];
  distinct?: boolean;
  limit?: number;
  columns: { name: string; expr: string; column?: string }[];
  /** The report lists the same rows in an order no column explains. */
  anyOrder?: boolean;
  cost: number;
};

type Alignment = { picks: Map<number, Feature>; classOf: Int32Array; reportClass: number[]; need: number[]; have: number[]; cost: number };

const MAX_ALIGNMENTS = 14;

/** Pairs report columns with source columns so that every report row has a source row. */
export function align(report: Report, features: Feature[], n: number, hint: Hint, forced?: Map<number, Feature>): Alignment[] {
  const sets = new Map<Feature, Set<string>>();
  const setOf = (f: Feature) => sets.get(f) ?? (sets.set(f, new Set(f.keys)), sets.get(f)!);
  const options = report.columns.map((name, j) => {
    if (forced?.has(j)) return [forced.get(j)!];
    const want = new Set(report.keys[j]);
    if (want.has(UNSURE)) return [];
    if (want.size === 1 && want.has("")) return [];
    const fits = features.filter((f) => {
      const s = setOf(f);
      for (const k of want) if (!s.has(k)) return false;
      return true;
    });
    // "ASH, Ari" is "Ari Ash" in other words: enough to match the rows, though not yet a rule.
    if (!fits.length && want.size > report.rows * 0.6 && !report.keys[j].some((k) => k.startsWith("#"))) {
      const words = (v: unknown) => String(v ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(" ");
      const cells = new Map(report.values[j].map((v, i) => [words(v), report.keys[j][i]]));
      if (cells.size === want.size && ![...cells.keys()].some((w) => !w.includes(" ")))
        for (const f of features) {
          if (!f.column || f.nums || f.days) continue;
          const keys = f.values.map((v) => cells.get(words(v)) ?? "");
          if (new Set(keys.filter(Boolean)).size === cells.size) return [feature("", keys.map((k) => k || null), f.cost + 1)];
        }
    }
    const score = (f: Feature) => f.cost + nameBonus(name, f.column) * 2 + (hint.words.has((f.column ?? "").toLowerCase()) ? -0.3 : 0);
    return fits.sort((a, b) => score(a) - score(b)).slice(0, 5);
  });
  const order = report.columns.map((_, j) => j).sort((a, b) => Number(!!forced?.has(b)) - Number(!!forced?.has(a)) || new Set(report.keys[b]).size - new Set(report.keys[a]).size || options[a].length - options[b].length);
  const out: Alignment[] = [];
  let budget = 400;
  const refine = (rc: number[], sc: Int32Array, j: number, f: Feature): { rc: number[]; sc: Int32Array } | undefined => {
    const ids = new Map<string, number>();
    const nrc = rc.map((c, i) => {
      const k = c + "|" + report.keys[j][i];
      if (!ids.has(k)) ids.set(k, ids.size);
      return ids.get(k)!;
    });
    const hit = new Uint8Array(ids.size);
    const nsc = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const id = sc[i] < 0 ? undefined : ids.get(sc[i] + "|" + f.keys[i]);
      nsc[i] = id ?? -1;
      if (id !== undefined) hit[id] = 1;
    }
    return hit.every(Boolean) ? { rc: nrc, sc: nsc } : undefined;
  };
  const walk = (d: number, rc: number[], sc: Int32Array, picks: Map<number, Feature>, cost: number) => {
    if (out.length >= MAX_ALIGNMENTS || --budget < 0) return;
    if (d === order.length) {
      const classes = Math.max(-1, ...rc) + 1;
      const need = new Array<number>(classes).fill(0);
      rc.forEach((c) => need[c]++);
      const have = new Array<number>(classes).fill(0);
      sc.forEach((c) => c >= 0 && have[c]++);
      out.push({ picks: new Map(picks), classOf: sc, reportClass: rc, need, have, cost });
      return;
    }
    const j = order[d];
    let any = false;
    for (const f of options[j]) {
      const r = refine(rc, sc, j, f);
      if (!r) continue;
      any = true;
      if (f.expr) picks.set(j, f);
      walk(d + 1, r.rc, r.sc, picks, cost + f.cost + nameBonus(report.columns[j], f.column));
      picks.delete(j);
    }
    // A number that happens to appear in the source may still be worked out.
    const worked = !forced?.has(j) && (picks.size > 0 || order.length > 1);
    if (!any || (worked && report.keys[j][0]?.startsWith("#") && nameBonus(report.columns[j], options[j][0]?.column) === 0)) walk(d + 1, rc, sc, picks, cost + (any ? 2.5 : 1.5));
  };
  walk(0, new Array(report.rows).fill(0), new Int32Array(n), new Map(), 0);
  return out.filter((a) => a.picks.size > 0 || options.some((fs) => fs[0]?.expr === "") || report.columns.every((_, j) => !options[j].length)).sort((a, b) => a.cost - b.cost);
}

export type RowOptions = {
  hint: Hint;
  forced?: Map<number, Feature>;
  /** Grouped tables: sorting is likelier than coincidence, and filters read the report's own columns first. */
  grouped?: boolean;
  /** Rows may also be the best of each group. */
  best?: boolean;
  keep?: number;
  deadline?: number;
  /** Skip the slow guesses: labels by range, if-else. */
  quick?: boolean;
  /** Read columns only as they are when looking for filters. */
  filterFeatures?: Feature[];
};

export function explainRows(report: Report, features: Feature[], n: number, o: RowOptions): RowPlan[] {
  const plans: RowPlan[] = [];
  const late = () => o.deadline !== undefined && Date.now() > o.deadline;
  const filterFeatures = (o.filterFeatures ?? features).slice(0, 160);
  let cheapest = Infinity;
  // A report sorted by the very figure in doubt is bound to look out of order.
  const loose = report.keys.some((k) => k.includes(UNSURE)) ? 1.5 : 5;
  // Different ways of matching the rows often end at the same rows, and so the same formulas.
  const known = new Map<string, Formula[]>();
  const formulas = (j: number, rows: number[]) => {
    const id = `${j}|${rows.join()}`;
    let f = known.get(id);
    if (!f && report.keys[j].includes(UNSURE)) {
      const at = rows.map((_, i) => i).filter((i) => report.keys[j][i] !== UNSURE);
      known.set(id, (f = formulasFor(report.columns[j], at.map((i) => report.values[j][i]), features, at.map((i) => rows[i]), o.hint, 6, o.quick)));
    }
    if (!f) known.set(id, (f = formulasFor(report.columns[j], report.values[j], features, rows, o.hint, report.keys[j][0]?.startsWith("#") ? 4 : 9, o.quick)));
    return f;
  };
  /** No rule, an unlikely one, or one that hangs on a date nobody mentioned. */
  const bands = saidBands(o.hint.text);
  const spelled = bands !== undefined;
  /** The sentence names a label that this rule could never give. */
  const unsaid = (c: { options: Formula[] }, j: number) => !!bands && !!c.options.length && report.values[j].every((v) => bands.some((b) => b.label.toLowerCase() === String(v).toLowerCase())) && !bands.every((b) => c.options[0].expr.toLowerCase().includes(`'${b.label.toLowerCase()}'`));
  const vague = (c: { options: Formula[] }) => !c.options.length || (spelled && /^'(?:[^'\\]|\\.)*'$/.test(c.options[0].expr)) || c.options[0].cost > 6.5 || (!o.hint.dates?.length && /'\d{4}-\d\d-\d\d/.test(c.options[0].expr));
  const leaned = new Map<string, Formula[]>();
  const lean = (columns: { name: string; options: Formula[] }[], rows: number[]) => {
    const worked: Feature[] = [];
    columns.forEach((c, j) => {
      const best = c.options[0];
      // The days left until a date the report works out.
      if (best && /^add_(days|months)\(/.test(best.expr) && best.cost < 9) {
        const e = `days_until(${best.expr})`;
        const vs = evaluate(e, features, n, rows);
        if (vs) worked.push(feature(e, vs, 1.4 + best.cost * 0.15, report.columns[j]));
      }
      if (!best || best.column || best.cost > 8 || !report.keys[j].every((k) => k.startsWith("#"))) return;
      const inner = /^round\((.*?)(?:, \d+)?\)$/.exec(best.expr)?.[1];
      for (const e of new Set([inner, best.expr])) {
        const vs = e && (features.find((f) => f.expr === e)?.values ?? evaluate(e, features, n, rows));
        if (vs) worked.push(feature(`(${e})`, vs, 1.3 + best.cost * 0.15, report.columns[j]));
      }
    });
    if (!worked.length) return;
    columns.forEach((c, j) => {
      if (!vague(c) && !unsaid(c, j)) return;
      const id = `${j}|${rows.join()}`;
      let f = leaned.get(id);
      if (!f && !report.keys[j].includes(UNSURE)) leaned.set(id, (f = formulasFor(report.columns[j], report.values[j], [...worked.filter((w) => w.column !== c.name), ...features.filter((x) => x.column)], rows, o.hint, 4, false).filter((x) => vague({ options: [x] }) ? x.cost < (c.options[0]?.cost ?? Infinity) : true)));
      const all = [...(f ?? []), ...c.options].map((x) => (vague({ options: [x] }) && x.cost <= 6.5 ? { ...x, cost: x.cost + 2.5 } : x));
      c.options = all.filter((x, i) => all.findIndex((y) => y.expr === x.expr) === i).sort((x, y) => x.cost - y.cost);
    });
  };
  /** Two rows alike in every copied column, listed in an order that isn't the file's: the figure worked out says which is which. */
  const resolve = (a: Alignment, pools: number[][], rows: number[]): number[] | undefined => {
    if (o.grouped || pools.every((p) => p.length < 2)) return undefined;
    const solo = rows.map((_, i) => i).filter((i) => pools[a.reportClass[i]].length === 1);
    if (solo.length < 4) return undefined;
    for (let j = 0; j < report.columns.length; j++) {
      if (a.picks.has(j) || !/^#|^\d{4}-\d\d-\d\d|^\d\d:\d\d/.test(report.keys[j][0] ?? "") || report.keys[j].includes(UNSURE) || formulas(j, rows).length) continue;
      const id = `solo|${j}|${solo.map((i) => rows[i]).join()}`;
      let fs = known.get(id);
      if (!fs) known.set(id, (fs = formulasFor(report.columns[j], solo.map((i) => report.values[j][i]), features, solo.map((i) => rows[i]), o.hint, 3, true)));
      for (const f of fs) {
        const all = [...new Set(pools.flat())];
        const vs = evaluate(f.expr, features, n, all);
        if (!vs) continue;
        const left = pools.map((p) => p.slice());
        const next = rows.map((_, i) => {
          const p = left[a.reportClass[i]];
          const at = p.findIndex((r) => cellKey(vs[r]) === report.keys[j][i]);
          return at < 0 ? -1 : p.splice(at, 1)[0];
        });
        if (!next.includes(-1)) return next;
      }
    }
    return undefined;
  };
  for (const a of align(report, features, n, o.hint, o.forced)) {
    if (late()) break;
    if (plans.length > 6 && a.cost > cheapest + 4) break;
    const enough = a.need.every((k, c) => a.have[c] >= k);
    const once = a.need.every((k) => k === 1);
    const spare = a.have.some((h, c) => h > a.need[c]);
    const outsiders = a.classOf.some((c) => c < 0);
    const tries: { where?: Atom; firsts?: number[]; best?: RowPlan["best"]; bits?: Uint8Array; distinct: boolean; limit?: number; sort?: string[]; tied?: true; cost: number }[] = [];
    const complete = a.picks.size === report.columns.length;
    if (enough && !spare && !outsiders) {
      tries.push({ distinct: false, cost: 0 });
      // Every row was kept, yet the sentence may name a condition they all happened to meet.
      if ((o.hint.numbers.size || o.hint.values?.size))
        for (const w of atomsFor(filterFeatures, { n, classOf: a.classOf, need: a.need, distinct: false }, o.hint).filter((x) => x.said && x.bits.every((b, k) => b === (k === x.bits.length - 1 && n % 32 ? (1 << n % 32) - 1 : -1 >>> 0) || b === -1)).slice(0, 20)) tries.push({ where: w, distinct: false, cost: 0.3 + w.cost * 0.3 });
    }
    if (once && spare && !outsiders && complete) tries.push({ distinct: true, cost: 1 });
    if (enough && (spare || outsiders)) tries.push(...topRows(a, report, features, n, o.hint, o.grouped === true));
    // "The three fastest freestyle swims": some of the rows, then the first few of those.
    if (enough && outsiders && report.rows <= 20 && !o.grouped && (o.hint.numbers.has(report.rows) || o.hint.order))
      for (const w of atomsFor(filterFeatures.filter((f) => f.column && !f.nums), { n, classOf: a.classOf, need: a.need, distinct: false }, o.hint).filter((x) => x.cost < 3.6).slice(0, 40))
        for (const f of features) {
          if (!f.column || (!f.nums && !f.days)) continue;
          const v = f.nums ?? f.days!;
          const some = [...v.keys()].filter((i) => v[i] !== null && (w.bits[i >> 5] >>> (i & 31)) & 1);
          if (some.length <= report.rows || some.length === n) continue;
          for (const desc of [true, false]) {
            const order = some.slice().sort((x, y) => (desc ? v[y]! - v[x]! : v[x]! - v[y]!) || x - y).slice(0, report.rows);
            if (!order.every((i, k) => a.classOf[i] === a.reportClass[k])) continue;
            const bits = new Uint8Array(n);
            order.forEach((i) => (bits[i] = 1));
            tries.push({ where: w, bits, distinct: false, limit: report.rows, sort: [`${f.nums ? `num(${f.expr})` : f.expr}${desc ? " desc" : ""}`], cost: w.cost + (o.hint.numbers.has(report.rows) ? 1.4 : 2.8) + (f.cost - 1) });
          }
        }
    if (outsiders || (spare && !(once && complete))) {
      const target: Target = { n, classOf: a.classOf, need: a.need, distinct: false };
      // "Quicker in the second half": the condition may hang on a figure the report itself works out.
      const made: Feature[] = [];
      if (enough && outsiders && !spare && !o.grouped && report.rows > 2 && made.length < 3) {
        const at = a.reportClass.map(() => -1);
        const first = new Map<number, number[]>();
        a.classOf.forEach((c, i) => c >= 0 && first.set(c, [...(first.get(c) ?? []), i]));
        a.reportClass.forEach((c, i) => (at[i] = first.get(c)?.shift() ?? -1));
        if (!at.includes(-1))
          for (let j = 0; j < report.columns.length && made.length < 3; j++) {
            if (a.picks.has(j) || !report.keys[j][0]?.startsWith("#") || report.keys[j].includes(UNSURE)) continue;
            const f = formulas(j, at)[0];
            const vs = f && f.cost < 7 && !f.column && !/^if\(/.test(f.expr) ? evaluate(f.expr, features, n, [...Array(n).keys()]) : undefined;
            if (vs) made.push(feature(`(${f.expr})`, vs, 1.1));
          }
      }
      if (made.length) for (const w of learnFilter(atomsFor([...made, ...filterFeatures.slice(0, 40)], target, o.hint), target, 30, o.hint)) tries.push({ where: w, distinct: false, cost: w.cost });
      if (enough) for (const w of learnFilter(atomsFor(filterFeatures, target, o.hint), target, Math.max(60, o.keep ?? 0), o.hint)) tries.push({ where: w, distinct: false, cost: w.cost });
      if (once && spare && complete) {
        const loose: Target = { ...target, distinct: true };
        for (const w of learnFilter(atomsFor(filterFeatures, loose, o.hint), loose, 24, o.hint)) tries.push({ where: w, distinct: true, cost: w.cost + 1 });
      }
    }
    if (o.best && enough && (spare || outsiders)) tries.push(...bestRows(a, features, n, filterFeatures, o.hint, late));
    tries.sort((x, y) => x.cost - y.cost);
    for (const t of tries.slice(0, Math.max(70, o.keep ?? 0))) {
      if (late()) break;
      const kept: number[] = [];
      const taken = new Set<number>();
      for (let i = 0; i < n; i++) {
        if (a.classOf[i] < 0) continue;
        if (t.bits && !t.bits[i]) continue;
        if (t.where && !((t.where.bits[i >> 5] >>> (i & 31)) & 1)) continue;
        if (t.distinct) {
          if (taken.has(a.classOf[i])) continue;
          taken.add(a.classOf[i]);
        }
        kept.push(i);
      }
      if (kept.length !== report.rows) continue;
      // The k-th report row of a class comes from its k-th surviving source row.
      const queue = a.need.map(() => [] as number[]);
      for (const i of kept) queue[a.classOf[i]].push(i);
      const pools = queue.map((q) => q.slice());
      let rows = a.reportClass.map((c) => queue[c].shift()!);
      const settled = resolve(a, pools, rows);
      if (settled) rows = settled;
      const columns: { name: string; options: Formula[] }[] = [];
      let missing = 0;
      for (let j = 0; j < report.columns.length && missing < 3; j++) {
        const f = a.picks.get(j);
        const options = f ? [{ expr: f.expr, cost: f.cost + nameBonus(report.columns[j], f.column), column: f.column }] : formulas(j, rows);
        if (!options.length) missing++;
        columns.push({ name: report.columns[j], options });
      }
      // A share of the value, a pass mark for the total: one column of the report worked out from another.
      if (columns.length === report.columns.length && columns.some((c, j) => vague(c) || unsaid(c, j))) lean(columns, rows);
      if (columns.length < report.columns.length || columns.some((c) => !c.options.length)) continue;
      const grouped = t.firsts?.length && rows.every((r, i) => i === 0 || t.firsts![r] > t.firsts![rows[i - 1]]);
      const orders: ({ sort?: string[]; cost: number } | undefined)[] = t.sort ? [{ sort: t.sort, cost: t.tied ? 0.9 : 0 }, ...(o.grouped && !t.tied && t.limit && t.sort.length === 1 && a.picks.get(0)?.column ? [{ sort: [...t.sort, a.picks.get(0)!.expr], cost: 0.9 }] : [])] : orderOf(rows, features, report, kept, o.grouped === true, o.hint.order !== undefined, o.hint.ties);
      let order = orders[0];
      // Groups listed in the order they first appear.
      const byGroup = grouped && (!order || order.cost > 0.3);
      if (byGroup) { if (!orders[0]) orders.shift(); orders.unshift((order = { cost: 0.3 })); }
      const make = (pick: number[]) => {
        const cols = columns.map((c, j) => ({ name: c.name, expr: c.options[pick[j]].expr, column: c.options[pick[j]].column }));
        // A number already at work in a column isn't a limit as well.
        const twice = t.where?.said && [...t.where.expr.matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)].some((m) => cols.some((c) => new RegExp(`(?<![\\w.])${m[0].replace(".", "\\.")}(?![\\w.])`).test(c.expr))) ? 2.5 : 0;
        const cost = twice + t.cost + (order?.cost ?? loose) + 0.15 * a.cost + columns.reduce((s, c, j) => s + c.options[pick[j]].cost, 0);
        cheapest = Math.min(cheapest, cost);
        plans.push({ where: t.where?.expr, best: byGroup && !order?.sort ? { ...t.best!, byGroup: true } : t.best, distinct: t.distinct || undefined, limit: t.limit, sort: order?.sort, anyOrder: !order, columns: cols, cost });
      };
      const first = columns.map(() => 0);
      for (order of orders.slice(0, tries.indexOf(t) < 12 ? (o.hint.ties ? 30 : o.hint.order ? 9 : 5) : 1)) make(first);
      order = orders[0];
      if (!t.limit && !t.best && /\b(still|left|spare|spaces?|owe\w*|owing|missing|short|outstanding|remaining|available|unpaid|drop\w*|fell|worse|better|more|less|late|behind)\b/i.test(o.hint.text))
        columns.forEach((c, j) => {
          const m = /^([\w`. ]+?) - ([\w`. ]+)$/.exec(c.options[0].expr);
          if (!m || !report.keys[j].every((k) => k.startsWith("#") && Number(k.slice(1)) > 0) || t.where?.expr.includes(m[1])) return;
          make(first);
          const p = plans.at(-1)!;
          const more = `num(${m[1]}) > num(${m[2]})`;
          plans[plans.length - 1] = { ...p, where: p.where ? `${p.where} and ${more}` : more, cost: p.cost + 0.5 };
        });
      columns.forEach((c, j) => c.options.slice(1, report.keys[j][0]?.startsWith("#") ? 3 : 8).forEach((_, k) => make(first.map((x, i) => (i === j ? k + 1 : x)))));
    }
  }
  return plans.sort((a, b) => a.cost - b.cost).slice(0, o.keep ?? 90);
}

/** What an expression gives on some of the rows; the others stay empty. */
function evaluate(expr: string, features: Feature[], n: number, rows: number[]): Json[] | undefined {
  const cols = features.filter((f) => f.column && f.expr === printName(f.column));
  const table: Table = { columns: cols.map((f) => f.column!), rows: rows.map((r) => Object.fromEntries(cols.map((f) => [f.column!, f.values[r] ?? null]))) };
  try {
    const out = runPlan(compileRecipe({ inputs: [{ slot: "t" }], steps: [{ op: "derive", set: { zz_worth: expr } }], outputs: [{ kind: "file", name: "t.json", format: "json" }] }, { t: schemaOf(profileTable(table)) }, {}), { t: table }, {}).outputs[0];
    if (out.kind !== "file") return undefined;
    const vs: Json[] = new Array(n).fill(null);
    out.table.rows.forEach((r, i) => (vs[rows[i]] = r.zz_worth ?? null));
    return vs;
  } catch {
    return undefined;
  }
}

/** Sort keys that turn the kept rows, in their own order, into the report's order. */
function orderOf(rows: number[], features: Feature[], report: Report, kept: number[], grouped: boolean, told: boolean, ties = false): ({ sort?: string[]; cost: number } | undefined)[] {
  const place = new Map(kept.map((r, i) => [r, i]));
  const seq = rows.map((r) => place.get(r)!);
  const natural = seq.every((x, i) => i === 0 || x > seq[i - 1]);
  if (rows.length < 2) return [{ cost: 0 }];
  type Key = { expr: string; cmp: number[]; cost: number };
  const keys: Key[] = [];
  const add = (expr: string, val: (i: number) => number | string | null, cost: number) => {
    const vs = rows.map((_, i) => val(i));
    const c = new Array<number>(rows.length).fill(0);
    for (let i = 1; i < rows.length; i++) {
      const [p, q] = [vs[i - 1], vs[i]];
      c[i] = p === q ? 0 : p === null ? 9 : q === null ? -9 : p < q ? -1 : 1;
    }
    if (c.every((x) => x === 0)) return;
    keys.push({ expr, cmp: c, cost });
    // Names in Z to A order are nearly always something else.
    keys.push({ expr: `${expr} desc`, cmp: c.map((x) => (Math.abs(x) === 9 ? x : -x)), cost: cost + (vs.some((v) => typeof v === "string" && !/^\d{4}-\d/.test(v)) ? 1.6 : 0.1) });
  };
  const shown = new Set<string>();
  report.columns.forEach((name, j) => {
    if (report.keys[j].includes(UNSURE)) return;
    const vals = report.values[j];
    const nums = vals.map((v) => (typeof v === "number" ? v : report.keys[j][vals.indexOf(v)]?.startsWith("#") ? Number(report.keys[j][vals.indexOf(v)].slice(1)) : null));
    const numeric = nums.some((x) => x !== null) && vals.every((v, i) => nums[i] !== null || v === null || v === "");
    add(`\u0000${j}`, numeric ? (i) => nums[i] : (i) => (vals[i] === null || vals[i] === "" ? null : String(vals[i])), 1.1);
    shown.add(name);
  });
  for (const f of features) {
    if (!f.column) continue;
    if (f.nums) add(`num(${f.expr})`, (i) => f.nums![rows[i]], f.order ? 0.6 : 1.3);
    else if (f.days) add(f.values.some((v) => typeof v === "string" && v.includes("/")) ? `date(${f.expr})` : f.expr, (i) => (typeof f.values[rows[i]] === "string" && !(f.values[rows[i]] as string).includes("/") ? (f.values[rows[i]] as string) : f.days![rows[i]]), 1.3);
    else add(f.expr, (i) => (f.values[rows[i]] === null || f.values[rows[i]] === "" ? null : String(f.values[rows[i]])), 1.5);
  }
  // "Sorted by surname": part of a column.
  if (told) for (const f of features) if (!f.column && !f.nums && !f.days && /^split_part\(/.test(f.expr) && f.keys.every((k) => k !== "")) add(f.expr, (i) => String(f.values[rows[i]]), 1.9);
  const steady = (i: number) => seq[i] > seq[i - 1];
  const ok1 = keys.filter((k) => k.cmp.every((c, i) => i === 0 || c < 0 || (c === 0 && steady(i))));
  // "Ties in alphabetical order", "by date and time": a second key that settles nothing here may matter next month.
  const second = (k: Key) =>
    ties
      ? keys.filter((b) => b.expr.replace(/ desc$/, "") !== k.expr.replace(/ desc$/, "") && b.cmp.some((c, i) => Math.abs(c) !== Math.abs(k.cmp[i])) && k.cmp.every((c, i) => i === 0 || c < 0 || b.cmp[i] <= 0)).slice(0, 8).map((b) => ({ sort: [k.expr, b.expr], cost: k.cost + 0.2 + b.cost * 0.3 }))
      : [];
  const single = ok1.sort((x, y) => x.cost - y.cost).filter((k, i) => ok1.findIndex((o) => o.expr === k.expr) === i).slice(0, told ? 10 : 6);
  // A table already in date order needs no sort; a grouped table in A–Z order probably was sorted.
  // Counts and totals often tie; the group's own name then decides, but only a question can tell.
  const tie = (k: Key) => (!grouped || ties || !k.expr.endsWith(" desc") ? [] : keys.filter((b) => b.expr === "\u00000" && k.expr !== "\u00000 desc" && k.cmp.every((c, i) => i === 0 || c < 0 || b.cmp[i] <= 0)).map((b) => ({ sort: [k.expr, b.expr], cost: k.cost + 0.9 })));
  // "Month and subject": groups with two names are listed by the first, then the second.
  const [k0, k1] = ["\u00000", "\u00001"].map((e) => keys.find((k) => k.expr === e));
  if (grouped && !ties && !told && k0 && k1 && k0.cmp.some((c, i) => i > 0 && c === 0) && k0.cmp.every((c, i) => i === 0 || c < 0 || (c === 0 && k1.cmp[i] < 0))) return [{ sort: [k0.expr, k1.expr], cost: 0.3 }, { sort: [k0.expr], cost: 0.9 }, ...(natural ? [{ cost: 1 }] : [])];
  if (natural) {
    const strict = single.filter((k) => k.cmp.filter((c, i) => i > 0 && c < 0).length >= Math.max(1, (rows.length - 1) * 0.5));
    const few = 2 / rows.length;
    if (told) return [...strict.map((k) => ({ sort: [k.expr], cost: 0.3 + (k.cost - 1.1) * 0.5 })), { cost: 1 }, ...strict.slice(0, 3).flatMap(second), ...strict.slice(0, 2).flatMap(tie)];
    // Weeks and months are listed in order on purpose.
    const dated = grouped && strict.find((k) => /^\u0000\d+$/.test(k.expr) && report.keys[Number(k.expr.slice(1))].every((v) => /^\d{4}-\d{2}/.test(v)));
    if (dated) return [{ sort: [dated.expr], cost: 0.3 }, { cost: 0.6 }];
    const sorts = strict.map((k) => ({ sort: [k.expr], cost: k.cost < 0.8 ? 0.3 : (grouped && (rows.length >= 4 || k.expr === "\u00000") ? 0.4 : 1.2 + few) + k.cost - 1.1 }));
    return grouped && sorts.length ? [...sorts, { cost: rows.length >= 4 ? 0.9 : 0.7 }].sort((a, b) => a.cost - b.cost) : [{ cost: 0 }, ...sorts];
  }
  // "Most first" may hold with ties that only a second key puts in order.
  const tied = told && single.length ? keys.filter((k) => k.cmp.every((c) => c <= 0) && !single.some((s) => s.expr === k.expr)).slice(0, 4).flatMap((a) => keys.filter((b) => b.expr.replace(/ desc$/, "") !== a.expr.replace(/ desc$/, "") && a.cmp.every((c, i) => i === 0 || c < 0 || b.cmp[i] < 0 || (b.cmp[i] === 0 && steady(i)))).slice(0, 3).map((b) => ({ sort: [a.expr, b.expr], cost: a.cost + 0.2 + b.cost * 0.3 }))) : [];
  if (single.length) return [...tied, ...single.slice(0, 3).flatMap(second), ...single.map((k) => ({ sort: [k.expr], cost: k.cost })), ...single.slice(0, 2).flatMap(tie)];
  const loose = keys.filter((k) => k.cmp.every((c) => c <= 0));
  for (const a of loose)
    for (const b of keys)
      if (a !== b && a.cmp.every((c, i) => i === 0 || c < 0 || b.cmp[i] < 0 || (b.cmp[i] === 0 && steady(i)))) return [{ sort: [a.expr, b.expr], cost: a.cost + b.cost + 0.5 }];
  for (const a of loose)
    for (const b of keys.filter((k) => k !== a && a.cmp.every((c, i) => i === 0 || c < 0 || k.cmp[i] <= 0)))
      for (const c3 of keys)
        if (a.cmp.every((c, i) => i === 0 || c < 0 || b.cmp[i] < 0 || c3.cmp[i] < 0 || (c3.cmp[i] === 0 && steady(i)))) return [{ sort: [a.expr, b.expr, c3.expr], cost: a.cost + b.cost + c3.cost + 1 }];
  return [undefined];
}

/** "The five largest": the report is the start of a sorted table. */
function topRows(a: Alignment, report: Report, features: Feature[], n: number, hint: Hint, grouped = false) {
  const out: { bits: Uint8Array; distinct: boolean; limit: number; sort: string[]; cost: number; tied?: true }[] = [];
  const m = report.rows;
  if (m < 1 || m >= n) return out;
  // Groups level on the count, in the order of their names.
  const name = grouped ? features.find((f) => f.column && !f.nums && new Set(f.keys).size === n) : undefined;
  const plain = features.filter((f) => f.column && (f.nums || f.days));
  const big = /\b(most|top|biggest|highest|largest|longest|latest|newest|best|dearest|heaviest|busiest|slowest|greatest|recent)\b/i.test(hint.text);
  const little = /\b(least|lowest|smallest|fewest|shortest|earliest|oldest|cheapest|fastest|quickest|worst|bottom)\b/i.test(hint.text);
  /** "Used the most", with a column of what was used: that is what they are ranked by. */
  const shown = (f: Feature) => !!f.nums && report.columns.some((_, j) => a.reportClass.every((c, i) => { const r = a.classOf.indexOf(c); return r >= 0 && f.keys[r] === report.keys[j][i]; }));
  for (const f of [...plain, ...(hint.numbers.has(m) && !grouped ? pairFeatures(plain).filter((x) => x.nums) : [])]) {
    const v = f.nums ?? f.days!;
    for (const desc of [true, false]) {
      const order = [...v.keys()].filter((i) => v[i] !== null).sort((x, y) => (desc ? v[y]! - v[x]! : v[x]! - v[y]!) || x - y).slice(0, m);
      if (order.length < m || !order.every((i, k) => a.classOf[i] === a.reportClass[k])) continue;
      const bits = new Uint8Array(n);
      order.forEach((i) => (bits[i] = 1));
      const e = f.nums && f.column ? `num(${f.expr})` : f.expr;
      const cost = (shown(f) ? -0.8 : 0) + (big !== little && desc !== big ? 1.5 : 0) + (f.column ? 0 : 0.6) + (hint.numbers.has(m) ? 1.4 : 2.8 + ([1, 3, 5, 10, 20, 25, 50, 100].includes(m) ? 0 : 1.6)) + (desc ? 0 : 0.5) + (f.cost - 1);
      out.push({ bits, distinct: false, limit: m, sort: [desc ? `${e} desc` : e], cost });
    }
    if (name && name !== f) {
      const by = (x: number, y: number) => (name.keys[x] < name.keys[y] ? -1 : 1);
      const order = [...v.keys()].filter((i) => v[i] !== null).sort((x, y) => v[y]! - v[x]! || by(x, y)).slice(0, m);
      if (order.length < m || !order.every((i, k) => a.classOf[i] === a.reportClass[k])) continue;
      const bits = new Uint8Array(n);
      order.forEach((i) => (bits[i] = 1));
      const e = f.nums ? `num(${f.expr})` : f.expr;
      out.push({ bits, distinct: false, limit: m, sort: [`${e} desc`, name.expr], tied: true, cost: (hint.numbers.has(m) ? 1.4 : 2.8 + ([1, 3, 5, 10, 20, 25, 50, 100].includes(m) ? 0 : 1.6)) + (f.cost - 1) });
    }
  }
  if (a.reportClass.every((c, i) => a.classOf[i] === c)) {
    const bits = new Uint8Array(n);
    for (let i = 0; i < m; i++) bits[i] = 1;
    out.push({ bits, distinct: false, limit: m, sort: [], cost: 4.5 });
  }
  return out;
}

/** "The latest order of each customer": one row per group, chosen by a sort. */
const variety = new WeakMap<Feature, number>();
/** How many different values a reading has. */
const kindsOf = (f: Feature) => variety.get(f) ?? (variety.set(f, new Set(f.keys).size), variety.get(f)!);
function bestRows(a: Alignment, features: Feature[], n: number, filterFeatures: Feature[], hint: Hint, late: () => boolean) {
  const out: { bits: Uint8Array; best: { by: string[]; sort: string; byGroup?: boolean; n?: number }; firsts: number[]; where?: Atom; distinct: boolean; cost: number }[] = [];
  const plain = features.filter((f) => f.column).slice(0, 20);
  // The heaviest load net of its truck: best by a figure worked out from two columns.
  const worked = pairFeatures(plain).slice(0, 30);
  const groups: Feature[][] = [...plain.map((f) => [f]), ...plain.slice(0, 7).flatMap((f, i) => plain.slice(i + 1, 7).map((g) => [f, g]))];
  const loose: Target = { n, classOf: a.classOf, need: a.need, distinct: false };
  const wheres: (Atom | undefined)[] = [undefined, ...atomsFor(filterFeatures.filter((f) => f.column), loose, hint).filter((x) => x.cost < 4.5).slice(0, 40)];
  for (const where of wheres) {
    if ((where && out.length) || late()) break;
    const ok = (i: number) => !where || (where.bits[i >> 5] >>> (i & 31)) & 1;
    for (const g of groups) {
      // One report row for each group: a column with more values than that, or too few, can't be it.
      if (!where && (g.some((f) => kindsOf(f) > a.reportClass.length) || g.reduce((s, f) => s * kindsOf(f), 1) < a.reportClass.length)) continue;
      if (where && g.reduce((s, f) => s * kindsOf(f), 1) < a.reportClass.length) continue;
      const ids = new Map<string, number[]>();
      for (let i = 0; i < n; i++) {
        if (!ok(i)) continue;
        const k = g.map((f) => f.keys[i]).join("\u0001");
        if (!ids.has(k)) ids.set(k, []);
        ids.get(k)!.push(i);
      }
      if (ids.size !== a.reportClass.length || ids.size === n) continue;
      for (const s of out.length ? plain : [...plain, ...worked]) {
        if (g.includes(s)) continue;
        const v: (number | string | null)[] = s.nums ?? (s.days && !s.values.some((x) => typeof x === "string" && x.trim().length > 10) ? s.days : s.values.map((x) => (x === null || x === "" ? null : String(x))));
        for (const desc of [true, false]) {
          const count = a.need.map(() => 0);
          const bits = new Uint8Array(n);
          const firsts = new Array<number>(n).fill(-1);
          let fine = true;
          for (const rows of ids.values()) {
            let b = -1;
            for (const i of rows) if (v[i] !== null && (b < 0 || (desc ? v[i]! > v[b]! : v[i]! < v[b]!))) b = i;
            if (b < 0 || a.classOf[b] < 0) {
              fine = false;
              break;
            }
            count[a.classOf[b]]++;
            bits[b] = 1;
            firsts[b] = rows[0];
          }
          if (!fine || count.some((c, i) => c !== a.need[i])) continue;
          const e = !s.column ? s.expr : s.nums ? `num(${s.expr})` : s.values.some((x) => typeof x === "string" && /^\d+\/\d+\/\d{4}$/.test(x)) ? `date(${s.expr})` : s.expr;
          out.push({ bits, firsts, best: { by: g.map((f) => f.expr), sort: desc ? `${e} desc` : e }, where, distinct: false, cost: 4 + g.length * 0.8 + (desc ? 0 : 0.4) + (s.nums || s.days ? 0 : 1) + (s.column ? 0 : 1.2) + (where?.cost ?? 0) });
        }
      }
    }
  }
  // "The two biggest orders of each customer."
  if (a.reportClass.length > 2)
    for (const g of groups.slice(0, 12)) {
      if (late() || g.some((f) => kindsOf(f) > a.reportClass.length)) continue;
      const ids = new Map<string, number[]>();
      for (let i = 0; i < n; i++) {
        const k = g.map((f) => f.keys[i]).join("\u0001");
        const rows = ids.get(k);
        if (rows) rows.push(i);
        else ids.set(k, [i]);
      }
      for (const most of [2, 3, 5, 10]) {
        if (ids.size < 2 || [...ids.values()].reduce((s, r) => s + Math.min(most, r.length), 0) !== a.reportClass.length || ![...ids.values()].some((r) => r.length > most)) continue;
        for (const s of plain) {
          if (g.includes(s) || (!s.nums && !s.days)) continue;
          const v = s.nums ?? s.days!;
          for (const desc of [true, false]) {
            const bits = new Uint8Array(n);
            const count = a.need.map(() => 0);
            let fine = true;
            for (const rows of ids.values())
              for (const i of [...rows].sort((x, y) => (desc ? 1 : -1) * ((v[y] ?? -Infinity) - (v[x] ?? -Infinity)) || x - y).slice(0, most)) {
                if (a.classOf[i] < 0) fine = false;
                else count[a.classOf[i]]++;
                bits[i] = 1;
              }
            if (!fine || count.some((c, i) => c !== a.need[i])) continue;
            out.push({ bits, firsts: [], best: { by: g.map((f) => f.expr), sort: `${s.nums ? `num(${s.expr})` : s.expr}${desc ? " desc" : ""}`, n: most }, distinct: false, cost: (hint.numbers.has(most) ? 3 : 4.5) + g.length * 0.8 + (desc ? 0 : 0.4) });
          }
        }
      }
    }
  return out.sort((x, y) => x.cost - y.cost).slice(0, 6);
}

export const close = (a: number, b: number, digits: number) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a)) || roundTo(b, digits) === a;
