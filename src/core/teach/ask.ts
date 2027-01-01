/**
 * Two rules can rebuild the same report and still disagree about next month.
 * This finds one extra row they treat differently, so a person can settle it
 * by looking at a concrete line instead of reading rules.
 */
import { compileRecipe, runPlan, type InputSchemas } from "../recipe/engine";
import { printName } from "../recipe/expr";
import { dayText, toDay } from "../recipe/values";
import type { Json, Row, Table } from "../table";
import { cellKey } from "./features";
import { NO_HINT, type Hint } from "./hint";
import type { Lesson, TeachInput } from "./learn";

/** What the report would show for the file with one more row. */
export type Option = { rows: Row[]; columns: string[]; key: string; weight: number };
export type Question = { /** only about how figures are written: 12.50 or 12.5 */ style?: string[]; slot: string; row: Row; /** how many rows like this one, when one alone would settle nothing */ times?: number; /** the row this one stands in for; otherwise it is an extra row */ replaces?: number; /** asked about a file of just these few rows, because the real one is too long to check by eye */ small?: true; /** how evenly the rules are split, in bits */ score?: number; tables: Record<string, Table>; options: Option[] };
/** A settled question: these files must give this report. */
export type Settled = { tables: Record<string, Table>; key?: string; not?: string[] };

const weigh = (l: Lesson, best: number) => Math.exp(-(l.cost - best) / 1.5);

/** The report a recipe makes from some files, as one comparable string. */
export function outcome(l: Lesson, schemas: InputSchemas, tables: Record<string, Table>, now?: string): { key: string; table: Table } | undefined {
  try {
    const out = runPlan(compileRecipe(l.recipe, Object.fromEntries(l.recipe.inputs.map((i) => [i.slot, schemas[i.slot]])), { now }), tables, { now }).outputs[0];
    if (out.kind !== "file") return undefined;
    return { key: keyOfTable(out.table, l.anyOrder), table: out.table };
  } catch {
    return { key: "error", table: { columns: [], rows: [] } };
  }
}
export function keyOfTable(t: Table, anyOrder = false): string {
  const rows = t.rows.map((r) => t.columns.map((c) => cellKey(r[c] ?? null)).join("\u0001"));
  return (anyOrder ? rows.sort() : rows).join("\u0002");
}

const DATE = /^\d{4}-\d{2}-\d{2}/;
const shiftLike = (v: string, day: number) => dayText(day) + v.slice(10);

/** Rows worth asking about: real rows with one to three cells changed. */
function candidates(input: TeachInput, lessons: Lesson[], hint: Hint, now: string | undefined, seed: number): { row: Row; changes: number; replaces?: number }[] {
  const { columns, rows } = input.table;
  if (!rows.length) return [];
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: T[]) => xs[Math.floor(next() * xs.length)];
  const text = lessons.map((l) => JSON.stringify(l.recipe.steps)).join("\n");
  const marks = new Set<number>([...hint.numbers]);
  for (const m of text.matchAll(/(?<![\w'-])-?\d+(?:\.\d+)?(?![\w'-])/g)) marks.add(Number(m[0]));
  const today = now ? toDay(now.slice(0, 10)) : null;
  const dayMarks = new Set<number>();
  for (const m of text.matchAll(/'(\d{4}-\d{2}-\d{2})/g)) dayMarks.add(toDay(m[1])!);
  if (today !== null) for (const n of [0, ...marks]) if (Number.isInteger(n) && Math.abs(n) < 400) dayMarks.add(today + n), dayMarks.add(today - n);

  // A code that is looked up in another file keeps to codes that exist.
  const looked = new Set(lessons.flatMap((l) => l.recipe.steps.flatMap((s) => (s.op === "join" && l.recipe.inputs.some((i) => i.slot === s.with || i.slot === s.from) && !l.recipe.steps.some((x) => x.op === "summarize" && x.as === s.with) ? (Array.isArray(s.on) ? s.on : Object.entries(s.on).flat()) : []))));
  const fresher = new Set<string>();
  // A new name among the groups shows whether they are listed from A to Z or as they come.
  const grouping = new Set(lessons.flatMap((l) => l.recipe.steps.flatMap((s) => (s.op === "summarize" ? (s.by ?? []) : []))).map((c) => c.replace(/`/g, "")));
  // A price list has one line per product: a second line for the same one isn't a fair question, a changed line is.
  const only = columns.filter((c) => looked.has(c) && rows.length > 1 && rows.every((r) => r[c] !== null && r[c] !== "") && new Set(rows.map((r) => cellKey(r[c]))).size === rows.length);
  const repeats = /"dedupe"|count_distinct|group_rows|unseen/.test(text);
  const marked = new Set(columns.filter((c) => /status|state|type|kind|flag/i.test(c)));
  const pools = new Map<string, Json[]>();
  // "Within 15 minutes": two times exactly that far apart.
  const gaps = [...text.matchAll(/(minutes|hours|days)_between\((\w+|`[^`]+`), (\w+|`[^`]+`)\)/g)].map((m) => ({ unit: m[1] === "minutes" ? 1 : m[1] === "hours" ? 60 : 1440, a: m[2].replace(/`/g, ""), b: m[3].replace(/`/g, "") })).filter((g) => columns.includes(g.a) && columns.includes(g.b));
  const later = (v: Json, minutes: number): Json => {
    const t = String(v ?? "");
    if (/^\d{1,2}:\d{2}$/.test(t)) {
      const at = Number(t.split(":")[0]) * 60 + Number(t.split(":")[1]) + minutes;
      return at < 0 || at >= 1440 ? null : `${String(Math.floor(at / 60)).padStart(t.indexOf(":"), "0")}:${String(at % 60).padStart(2, "0")}`;
    }
    if (!DATE.test(t)) return null;
    if (t.length === 10) return minutes % 1440 ? null : shiftLike(t, toDay(t)! + minutes / 1440);
    const ms = Date.parse(t.replace(" ", "T").replace(/(:\d{2}(?:\.\d+)?)$/, "$1Z"));
    return Number.isNaN(ms) ? null : new Date(ms + minutes * 60000).toISOString().slice(0, 19).replace("T", t[10]).slice(0, Math.min(t.length, 19)) + t.slice(19);
  };
  for (const c of columns) {
    const vs = rows.map((r) => r[c]).filter((v) => v !== null && v !== "" && v !== undefined);
    const different = [...new Set(vs.map(cellKey))];
    const numeric = vs.length > 0 && vs.every((v) => cellKey(v).startsWith("#"));
    const like = (x: number) => (typeof vs[0] === "number" ? x : String(x));
    if (!vs.length) pools.set(c, []);
    else if (vs.every((v) => /^\d{1,2}:\d{2}$/.test(String(v)))) pools.set(c, [...new Set(vs)]);
    else if (looked.has(c) && different.length < rows.length) pools.set(c, [...new Map(vs.map((v) => [cellKey(v), v])).values()]);
    else if (numeric) {
      const xs = vs.map((v) => Number(cellKey(v).slice(1)));
      const whole = xs.every(Number.isInteger);
      const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
      const near = [...marks].filter((m) => m >= Math.min(0, lo) - 1 && m <= hi * 2 + 1);
      const step = whole ? 1 : 0.1;
      const mean = xs.reduce((p, q) => p + q, 0) / xs.length;
      const set = new Set<number>([...near, ...near.map((m) => m + step), ...near.map((m) => Math.max(lo < 0 ? -Infinity : 0, m - step)), Math.round((lo + hi) / 2), Math.round(mean), hi + 10, lo > 1 ? Math.floor(lo / 2) : lo]);
      pools.set(c, [...set].map((x) => like(whole ? Math.round(x) : Number(x.toFixed(2)))));
    } else if (vs.every((v) => typeof v === "string" && DATE.test(v))) {
      const shape = vs[0] as string;
      const days = vs.map((v) => toDay((v as string).slice(0, 10))!);
      const set = new Set<number>([...[...dayMarks].flatMap((d) => [d - 1, d, d + 1]), ...days, Math.min(...days) - 8, Math.min(...days) - 32, ...days.map((d) => d + 1), ...days.map((d) => d + 31), ...(today === null ? [] : [0, 1, 2, 3, 4, 5, 6].map((k) => today + k))]);
      const list: Json[] = [...set].map((d) => shiftLike(shape, d));
      if (shape.length > 10) for (const v of vs) for (const m of [1, 5, 10, 30, 90]) {
        const t = Date.parse(v as string);
        if (!Number.isNaN(t)) list.push(new Date(t + m * 60000).toISOString().slice(0, shape.length - (shape.endsWith("Z") ? 1 : 0)) + (shape.endsWith("Z") ? "Z" : ""));
      }
      pools.set(c, list);
    } else if (different.length > rows.length * 0.8 && rows.length > 3) {
      fresher.add(c);
      // Names and codes: one that isn't in the file yet, or a repeat.
      pools.set(c, [typeof vs[0] === "string" && /^[A-Za-z]{1,3}-?\d+$/.test(vs[0]) ? vs[0].replace(/\d+/, String(90 + (rows.length % 10)).padEnd(/\d+/.exec(vs[0])![0].length, "0")) : `Example ${rows.length}`, ...(repeats ? [pick(vs)] : [])]);
    } else pools.set(c, [...new Map(vs.map((v) => [cellKey(v), v])).values(), ...(typeof vs[0] === "string" && !marked.has(c) && (different.length > 3 || grouping.has(c)) ? ["Example"] : []), ...(typeof vs[0] === "string" && grouping.has(c) && !marked.has(c) ? ["Another"] : []), ...(rows.some((r) => r[c] === "" || r[c] === null) ? [""] : [])]);
  }
  const fresh = (r: Row): Row => {
    const row = { ...r };
    if (input.format === "text") return { ...row, number: rows.length + 1 };
    for (const c of columns) {
      const p = pools.get(c)!;
      if (fresher.has(c) && rows.some((x) => x[c] === row[c])) row[c] = p[0];
    }
    return row;
  };
  const open = columns.filter((c) => (pools.get(c)?.length ?? 0) > 0 && !(input.format === "text" && c === "number"));
  if (input.format === "text") {
    // Lines of a log: real ones with a word or a number borrowed from another line.
    const lines = rows.map((r) => String(r.line ?? "")).filter(Boolean);
    const words = lines.map((l) => l.split(/(\s+)/));
    const mixed = Array.from({ length: 80 }, () => {
      const w = [...pick(words)];
      const other = pick(words);
      const i = Math.floor(next() * w.length);
      if (other[i] !== undefined) w[i] = other[i].replace(/\d+/g, (n) => (next() < 0.5 ? String(Math.max(0, Number(n) + Math.floor(next() * 40) - 20)) : n));
      return w.join("");
    });
    pools.set("line", [...lines, ...mixed]);
  }
  // Nobody leaves before they arrive: where every row keeps two dates or times in order, so do the questions.
  const timed = columns.filter((c) => rows.some((r) => r[c]) && rows.every((r) => r[c] === null || r[c] === "" || DATE.test(String(r[c])) || /^\d{2}:\d{2}$/.test(String(r[c]))));
  const before = (a: string, b: string, r: Row) => r[a] === null || r[b] === null || r[a] === "" || r[b] === "" || String(r[a]) <= String(r[b]);
  const inOrder = rows.length < 5 ? [] : timed.flatMap((a) => timed.filter((b) => b !== a && rows.filter((r) => r[a] && r[b]).length > 4 && rows.every((r) => before(a, b, r)) && rows.some((r) => String(r[a]) < String(r[b]))).map((b) => [a, b]));
  const out: { row: Row; changes: number; replaces?: number }[] = rows.slice(0, 12).map((r) => ({ row: fresh(r), changes: 0 }));
  for (let k = 0; k < 260; k++) {
    const row = fresh(pick(rows));
    const n = 1 + Math.floor(next() * 3);
    for (let i = 0; i < n; i++) {
      const c = pick(open);
      row[c] = pick(pools.get(c)!);
    }
    if (gaps.length && k % 3 === 0) {
      const g = pick(gaps);
      const near = [...marks].filter((m) => m >= 0 && m < 1000);
      const v = !near.length ? null : later(row[g.a], (pick(near) + pick([0, 0, 0, 1, -1])) * g.unit);
      if (v !== null) row[g.b] = v;
    }
    if (inOrder.some(([a, b]) => !before(a, b, row))) continue;
    out.push({ row, changes: n });
  }
  if (only.length)
    for (const c of out) {
      const at = rows.findIndex((r) => only.some((k) => cellKey(r[k]) === cellKey(c.row[k])));
      if (at >= 0) c.replaces = at;
    }
  return out;
}

/** The row that best tells the remaining rules apart, or nothing when they agree. */
export function nextQuestion(lessons: Lesson[], inputs: TeachInput[], schemas: InputSchemas, o: { now?: string; hint?: Hint; seed?: number; sure?: number } = {}): Question | undefined {
  if (lessons.length < 2) return undefined;
  const best = lessons[0].cost;
  const live = lessons.filter((l) => l.cost < best + 9).slice(0, 40);
  const tables = Object.fromEntries(inputs.map((i) => [i.slot, i.table]));
  let pickOf: { q: Question; score: number } | undefined;
  // One more vote rarely changes who wins; ten more like it do.
  for (const times of [1, 4, 12]) {
  if (times > 1 && (pickOf || lessons.filter((l) => l.cost < best + 2).length < 2)) break;
  for (const input of inputs) {
    if (!live.some((l) => l.recipe.inputs.some((i) => i.slot === input.slot))) continue;
    const seen = new Set<string>();
    const started = Date.now();
    for (const c of candidates(input, live, o.hint ?? NO_HINT, o.now, (o.seed ?? 1) * 7919)) {
      const id = JSON.stringify(c.row);
      if (seen.has(id)) continue;
      seen.add(id);
      if (Date.now() - started > (times > 1 ? 400 : 1500)) break;
      if (times > 1 && c.replaces !== undefined) continue;
      const changed = { ...tables, [input.slot]: { columns: input.table.columns, rows: c.replaces === undefined ? [...input.table.rows, ...Array.from({ length: times }, () => c.row)] : input.table.rows.map((r, i) => (i === c.replaces ? c.row : r)) } };
      const groups = new Map<string, Option>();
      let all = 0;
      for (const l of live) {
        const r = outcome(l, schemas, changed, o.now);
        if (!r || r.key === "error") continue;
        const w = weigh(l, best);
        all += w;
        const g = groups.get(r.key);
        if (g) g.weight += w;
        else groups.set(r.key, { key: r.key, rows: r.table.rows, columns: r.table.columns, weight: w });
      }
      if (groups.size < 2) continue;
      const options = [...groups.values()].sort((a, b) => b.weight - a.weight);
      const entropy = options.reduce((s, g) => s - (g.weight / all) * Math.log2(g.weight / all), 0);
      const score = entropy - 0.03 * c.changes - 0.05 * Math.max(0, options.length - 2);
      if (!pickOf || score > pickOf.score) pickOf = { score, q: { score, slot: input.slot, row: c.row, ...(times > 1 ? { times } : {}), replaces: c.replaces, tables: changed, options: options.slice(0, 4).map((g) => ({ ...g, weight: g.weight / all })) } };
    }
  }
  }
  if (!pickOf || pickOf.q.options[0].weight > (o.sure ?? 0.97)) return undefined;
  return pickOf.q;
}

/** "12.50 or 12.5?": every figure shown so far has the same places, so the report alone can't say. */
export function styleQuestion(lesson: Lesson, doubt: { column: string; places: number }[], inputs: TeachInput[], schemas: InputSchemas, o: { now?: string; seed?: number } = {}): Question | undefined {
  const tables = Object.fromEntries(inputs.map((i) => [i.slot, i.table]));
  const end = Date.now() + 1500;
  let best: { q: Question; score: number } | undefined;
  for (const input of inputs) {
    if (!lesson.recipe.inputs.some((i) => i.slot === input.slot) || input.format === "text") continue;
    const plain = input.table.columns.filter((c) => input.table.rows.some((r) => r[c] !== null && r[c] !== "") && input.table.rows.every((r) => r[c] === null || r[c] === "" || cellKey(r[c]).startsWith("#")));
    const from: { row: Row; changes: number; replaces?: number }[] = candidates(input, [lesson], NO_HINT, o.now, (o.seed ?? 1) * 7919).filter((c) => c.changes < 3);
    // A real line with one figure nudged until the result comes out even.
    input.table.rows.slice(0, 20).forEach((r, at) => {
      for (const c of plain)
        for (const by of [0.1, 0.2, 0.3, 0.4, 0.5, 0.05, 0.01, 0.02, 0.03, 0.04, 0.06, 0.07, 0.08, 0.09, 1, 2, 3, 5]) {
          const x = Number(cellKey(r[c]).slice(1));
          if (Number.isInteger(x) !== Number.isInteger(by) || r[c] === null || r[c] === "") continue;
          const v = Number((x + by).toFixed(2));
          from.push({ row: { ...r, [c]: typeof r[c] === "number" ? v : String(v) }, changes: 0, replaces: at });
        }
    });
    for (const c of from) {
      if (Date.now() > end || (best && best.score >= 0)) break;
      const changed = { ...tables, [input.slot]: { columns: input.table.columns, rows: c.replaces === undefined ? [...input.table.rows, c.row] : input.table.rows.map((r, i) => (i === c.replaces ? c.row : r)) } };
      const bare = outcome(lesson, schemas, changed, o.now);
      if (!bare || bare.key === "error") continue;
      const even = bare.table.rows.reduce((n, r) => n + doubt.filter((d) => r[d.column] !== null && r[d.column] !== "" && r[d.column] !== undefined && (String(r[d.column]).split(".")[1] ?? "").length < d.places).length, 0);
      if (!even) continue;
      const full = outcome(padded(lesson, doubt), schemas, changed, o.now);
      if (!full || full.key === "error") continue;
      const score = -0.2 * c.changes - 0.1 * (even - 1);
      if (!best || score > best.score) best = { score, q: { style: doubt.map((d) => d.column), slot: input.slot, row: c.row, replaces: c.replaces, tables: changed, options: [full, bare].map((t, i) => ({ key: `${i ? "bare" : "full"}`, rows: t.table.rows, columns: t.table.columns, weight: 0.5 })) } };
    }
  }
  return best?.q;
}
/** The same rule with every figure written out to its full places. */
export function padded(l: Lesson, columns: { column: string; places: number }[]): Lesson {
  return { ...l, recipe: { ...l.recipe, steps: [...l.recipe.steps, { op: "derive", set: Object.fromEntries(columns.map((d) => [d.column, `fixed(num(${printName(d.column)}), ${d.places})`])) }] } };
}

/** For a long file: a few of its own rows that the rules would report differently. */
export function smallQuestion(lessons: Lesson[], inputs: TeachInput[], schemas: InputSchemas, o: { now?: string; hint?: Hint; seed?: number } = {}): Question | undefined {
  const text = lessons.slice(0, 40).map((l) => JSON.stringify(l.recipe.steps)).join("\n");
  const main = [...inputs].sort((a, b) => b.table.rows.length - a.table.rows.length)[0];
  const shared = (i: TeachInput) => i.table.columns.filter((c) => main.table.columns.includes(c) && text.includes(c));
  let best: Question | undefined;
  for (let k = 0; k < 5; k++) {
    const size = [6, 8, 5, 10, 7][k];
    const from = Math.floor((((o.seed ?? 1) * 7919 + k * 104729) % 9973) / 9973 * main.table.rows.length);
    const step = Math.max(1, Math.floor(main.table.rows.length / (size * 3.7)));
    // Spread over the file, taking rows that bring something new first.
    const pool = [...new Set(Array.from({ length: size * 12 }, (_, i) => (from + i * step + ((i * i) % 7)) % main.table.rows.length))];
    const few = main.table.columns.filter((c) => new Set(main.table.rows.slice(0, 400).map((r) => cellKey(r[c]))).size <= 12);
    const seen = new Set<string>();
    const fresh = (i: number) => few.filter((c) => !seen.has(c + "\u0001" + cellKey(main.table.rows[i][c]))).length;
    const chosen: number[] = [];
    while (chosen.length < size && pool.length) {
      const at = pool.reduce((b, i, x) => (fresh(i) > fresh(pool[b]) ? x : b), 0);
      const [i] = pool.splice(at, 1);
      chosen.push(i);
      for (const c of few) seen.add(c + "\u0001" + cellKey(main.table.rows[i][c]));
    }
    const rows = chosen.sort((a, b) => a - b).map((i) => main.table.rows[i]);
    const mini = inputs.map((i) => {
      if (i === main) return { ...i, table: { columns: i.table.columns, rows } };
      const on = shared(i).filter((c) => rows.some((r) => i.table.rows.some((x) => cellKey(x[c]) === cellKey(r[c]))));
      const near = i.table.rows.length <= 12 || !on.length ? i.table.rows.slice(0, 12) : i.table.rows.filter((x) => on.some((c) => rows.some((r) => cellKey(x[c]) === cellKey(r[c])))).slice(0, 24);
      return { ...i, table: { columns: i.table.columns, rows: near } };
    });
    const q = nextQuestion(lessons, mini, schemas, { ...o, seed: (o.seed ?? 1) + k * 31 });
    if (q && (!best || q.score! > best.score!)) best = { ...q, small: true };
    if (best && best.score! > 0.9) break;
  }
  return best;
}

/** Rules that agree with every settled question. */
export function agreeing(lessons: Lesson[], settled: Settled[], schemas: InputSchemas, now?: string): Lesson[] {
  return lessons.filter((l) =>
    settled.every((s) => {
      const key = outcome(l, schemas, s.tables, now)?.key;
      return key !== undefined && (s.key === undefined || key === s.key) && !s.not?.includes(key);
    }),
  );
}
