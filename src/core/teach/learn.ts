/**
 * Teach by example: from the files someone started with and the report they
 * made, work out the recipe that turns one into the other. No model is used.
 * The search proposes; FORGE's own engine has to reproduce the report exactly
 * before a recipe is offered.
 */
import { decode, encodeTable, type Format } from "../codec";
import { profileTable, schemaOf } from "../profile";
import { compileRecipe, runPlan } from "../recipe/engine";
import { roundTo } from "../recipe/functions";
import { printName, quoteText } from "../recipe/expr";
import type { FileShape, Recipe, Step } from "../recipe/schema";
import { isRecord, type Json, type Row, type Table } from "../table";
import { alongRows, datePatterns, cellKey, cellOf, clockGaps, numbersOf, clockFeatures, spelledDates, columnFeatures, derived, pairFeatures, feature, type Feature } from "./features";
import { atomsFor, has, isCode, type Atom } from "./filters";
import { DIFFERENT, disagreement, hintFrom, labelLimits, readAgainst, saidBands, type Hint } from "./hint";
import { agreeing, type Settled } from "./ask";
import { choice, nameBonus } from "./formulas";
import { rates, spoken, weight } from "./solve";
import { totalStep } from "./total";
import { explainRows, UNSURE, type Report, type RowPlan } from "./rows";

export type TeachInput = { slot: string; format: Format; table: Table };
export type TeachReport = { name: string; format: Format; text: string; /** the cells, when answers have been added since the file was written */ table?: Table };
export type Lesson = { recipe: Recipe; cost: number; anyOrder: boolean; /** how the files were put together first */ view?: string };
export type TeachResult = { lessons: Lesson[]; tried: number; ms: number };

type View = { steps: Step[]; from: string; table: Table; cost: number; used: Set<string> };
type Shape = { shape?: FileShape; table: Table };

/** Reads the finished report, whatever JSON shape it has. */
export function readReport(r: TeachReport, asRow = false): Shape {
  if (r.format === "json") {
    const v = JSON.parse(r.text) as Json;
    if (Array.isArray(v)) {
      if (v.every(isRecord)) return { table: { columns: [...new Set(v.flatMap((x) => Object.keys(x as object)))], rows: v as Row[] } };
      return { table: { columns: ["value"], rows: v.map((x) => ({ value: x })) }, shape: { values: "value" } };
    }
    if (isRecord(v)) {
      const inner = Object.values(v);
      const plain = inner.every((x) => x === null || typeof x !== "object");
      const kinds = new Set(inner.map((x) => typeof x));
      if (!asRow && plain && kinds.size === 1 && inner.length > 0 && kinds.has("number")) return { table: { columns: ["key", "value"], rows: Object.entries(v).map(([key, value]) => ({ key, value })) }, shape: { map: { key: "key", value: "value" } } };
      if (plain) return { table: { columns: Object.keys(v), rows: [v] }, shape: "row" };
      // {"Oslo": {"orders": 7, "total": 90}, …}: a row for each entry.
      if (inner.length && inner.every((x) => isRecord(x) && Object.values(x).every((y) => y === null || typeof y !== "object"))) {
        const inside = [...new Set(inner.flatMap((x) => Object.keys(x as object)))];
        const key = ["key", "name", "entry"].find((k) => !inside.includes(k)) ?? "the key";
        return { table: { columns: [key, ...inside], rows: Object.entries(v).map(([k, x]) => ({ [key]: k, ...(x as Row) })) }, shape: { map: { key } } };
      }
    }
    throw new Error("This JSON isn't a list of rows or a simple object, so it can't be learned yet.");
  }
  const t = decode(r.text, r.format).table;
  if (r.format === "text") return { table: { columns: ["line"], rows: t.rows.map((x) => ({ line: x.line })) }, shape: { values: "line" } };
  return { table: t };
}

const reportOf = (t: Table): Report => {
  const values = t.columns.map((c) => t.rows.map((r) => (Object.hasOwn(r, c) ? r[c] : null)));
  return { columns: t.columns, values, keys: values.map((v) => v.map(cellKey)), rows: t.rows.length };
};

export function learn(inputs: TeachInput[], report: TeachReport, options: LearnOptions = {}): TeachResult {
  const facts = report.format === "json" && JSON.stringify(readReport(report).shape) !== JSON.stringify(readReport(report, true).shape);
  const first = learnShape(inputs, report, facts ? { ...options, budgetMs: options.budgetMs ?? 4000 } : options, false);
  if (report.format === "text" && !options.unsure && !(first.lessons[0]?.cost < 20)) return asParts(inputs, report, options, first);
  // {"rows": 7, "total": 664} is one row of facts; {"Oslo": 7, "Bergen": 4} is a list. Both are tried.
  if (!facts) return first;
  const second = learnShape(inputs, report, { ...options, budgetMs: options.budgetMs ?? 4000 }, true);
  // A column called "2027-10" is far likelier to be a value from the file than a name someone chose.
  if (readReport(report, true).table.columns.some((c) => /\d/.test(c))) for (const l of second.lessons) l.cost += 5;
  return { lessons: [...first.lessons, ...second.lessons].sort((a, b) => a.cost - b.cost).slice(0, options.keep ?? 12), tried: first.tried + second.tried, ms: first.ms + second.ms };
}

/** "Duke, 3 walks, 33.00 due": lines made from totals. What changes from line to line is learned as a table, then put back into the words. */
function asParts(inputs: TeachInput[], report: TeachReport, options: LearnOptions, first: TeachResult): TeachResult {
  const lines = readReport(report).table.rows.map((r) => String(r.line ?? ""));
  const split = lines.map((l) => l.match(/[\p{L}\p{N}]+(?:[.:/@-][\p{L}\p{N}]+)*|[^\p{L}\p{N}]+/gu) ?? []);
  if (lines.length < 3 || split.some((s) => s.length !== split[0].length) || split[0].length > 60) return first;
  const moving = split[0].map((_, k) => split.some((s) => s[k] !== split[0][k]));
  // Two changing words with only a space between them are one name.
  const cells: { from: number; to: number }[] = [];
  moving.forEach((m, k) => {
    if (!m) return;
    const last = cells.at(-1);
    if (last && k === last.to + 2 && split[0][k - 1] === " " && split.every((s) => /^\p{L}/u.test(s[k]) && /\p{L}$/u.test(s[last.to]))) last.to = k;
    else cells.push({ from: k, to: k });
  });
  if (cells.length < 2 || cells.length > 8 || split[0].every((_, k) => moving[k] || !/[^\s,]/.test(split[0][k]))) return first;
  const name = (i: number) => `part_${i + 1}`;
  const rows = split.map((s) => Object.fromEntries(cells.map((c, i) => [name(i), s.slice(c.from, c.to + 1).join("")])));
  const columns = cells.map((_, i) => name(i));
  const text = encodeTable({ columns, rows }, "csv");
  const r = learnShape(inputs, { name: report.name, format: "csv", text }, { ...options, settled: undefined, original: undefined, budgetMs: options.budgetMs ?? 8000 }, false);
  const words: string[] = [];
  let at = 0;
  cells.forEach((c, i) => {
    if (c.from > at) words.push(quoteText(split[0].slice(at, c.from).join("")));
    words.push(name(i));
    at = c.to + 1;
  });
  if (at < split[0].length) words.push(quoteText(split[0].slice(at).join("")));
  const now = options.now;
  const tables = Object.fromEntries((options.original?.inputs ?? inputs).map((i) => [i.slot, i.table]));
  const schemas = Object.fromEntries((options.original?.inputs ?? inputs).map((i) => [i.slot, schemaOf(profileTable(i.table))]));
  const original = options.original?.report ?? report;
  const lessons = r.lessons.flatMap((l) => {
    const recipe: Recipe = { ...l.recipe, steps: [...l.recipe.steps, { op: "derive", set: { line: `concat(${words.join(", ")})` } }], outputs: [{ kind: "file", name: report.name, format: "text", columns: ["line"], shape: { values: "line" } }] };
    if (!reproduces(recipe, schemas, tables, reportOf(readReport(original).table), false, l.anyOrder, now)) return [];
    const lesson = { ...l, recipe, cost: l.cost + 1 };
    return options.settled?.length && !agreeing([lesson], options.settled, schemas, now).length ? [] : [lesson];
  });
  return { lessons: [...first.lessons, ...lessons].sort((a, b) => a.cost - b.cost).slice(0, options.keep ?? 12), tried: first.tried + r.tried, ms: first.ms + r.ms };
}

export type LearnOptions = { /** only these ways of putting the files together */ views?: Set<string>; /** conditions to try before any others */ wheres?: Set<string>; /** a cell of the report to leave out of account, by row and column */ unsure?: { row: number; column: string }; hint?: string; budgetMs?: number; keep?: number; now?: string; settled?: Settled[]; /** the example before any answers, which must still come out right */ original?: { inputs: TeachInput[]; report: TeachReport } };

function learnShape(inputs: TeachInput[], report: TeachReport, options: LearnOptions, asRow: boolean): TeachResult {
  const started = Date.now();
  // A longer file takes longer to read, so it gets longer.
  const budget = (options.budgetMs ?? 8000) * Math.min(4, Math.max(1, inputs.reduce((s, i) => s + i.table.rows.length, 0) / 2000));
  const deadline = started + budget;
  const hint = readAgainst(hintFrom(options.hint ?? ""), inputs.flatMap((i) => i.table.columns.map((name) => ({ name, values: i.table.rows.map((r) => r[name]).filter((v): v is string => typeof v === "string") }))));
  const shape = readReport(report, asRow);
  if (report.table) {
    if (report.table.columns.join("\u0001") !== shape.table.columns.join("\u0001")) return { lessons: [], tried: 0, ms: 0 };
    shape.table = report.table;
  }
  const full = reportOf(shape.table);
  if (options.unsure) {
    const j = full.columns.indexOf(options.unsure.column);
    if (j >= 0) full.keys[j][options.unsure.row] = UNSURE;
  }
  // 1, 2, 3 … down the page is a position, not something read from the file.
  const places = full.columns.filter((c, j) => full.rows > 2 && full.columns.length > 1 && full.keys[j].every((k, i) => k === `#${i + 1}`) && !inputs.some((i) => i.table.columns.includes(c)) && (/rank|position|place|^(no|nr|number|#)$/i.test(c) || !inputs.some((i) => i.table.columns.some((d) => i.table.rows.slice(0, full.rows).every((r, n) => cellKey(r[d]) === `#${n + 1}`)))));
  // "Total, 41, 1,209.50" at the bottom comes from the lines above it, not from the file.
  const total = report.format === "csv" || report.format === "tsv" ? totalStep(shape.table) : undefined;
  const rough = total && "step" in total ? total.rough : [];
  const ending: Step[] = total && "step" in total ? [total.step] : [];
  const want = places.length || ending.length ? reportOf({ columns: shape.table.columns.filter((c) => !places.includes(c)), rows: ending.length ? shape.table.rows.slice(0, -1) : shape.table.rows }) : full;
  const before = options.original && { want: reportOf(readReport(options.original.report, asRow).table), tables: Object.fromEntries(options.original.inputs.map((i) => [i.slot, i.table])) };
  const json = report.format === "json";
  const holds = (recipe: Recipe, anyOrder: boolean) => reproduces(recipe, schemas, tables, full, json && !report.table, anyOrder, now) && (!before || reproduces(recipe, schemas, before.tables, before.want, json, anyOrder, now));
  const spelled = new Set(want.values.flat().filter((v): v is string => typeof v === "string"));
  const dress = json ? [] : dressing(before?.want ?? full);
  hint.labels = labelLimits(want.columns.flatMap((_, j) => [...new Set(want.values[j].filter((v): v is string => typeof v === "string" && !want.keys[j][want.values[j].indexOf(v)].startsWith("#")))]).filter((v) => /\d/.test(v) && v.length < 24 && !/^\d{4}-\d/.test(v)).slice(0, 40));
  const lessons: Lesson[] = [];
  let tried = 0;
  const now = options.now;
  const tables = Object.fromEntries(inputs.map((i) => [i.slot, i.table]));
  const schemas = Object.fromEntries((options.original?.inputs ?? inputs).map((i) => [i.slot, schemaOf(profileTable(i.table))]));
  const seen = new Set<string>();

  const offer = (view: View, steps: Step[], cost: number, anyOrder: boolean, plain = false): void => {
    const asked = plain ? trim([...view.steps, ...steps]) : rounded(trim([...view.steps, ...steps]), hint);
    const recipe: Recipe = {
      inputs: inputs.filter((i) => view.used.has(i.slot)).map((i) => ({ slot: i.slot, format: i.format })),
      steps: [...asked, ...(places.length ? [{ op: "derive" as const, set: Object.fromEntries(places.map((c) => [c, "row_number()"])) }] : []), ...ending],
      outputs: [{ kind: "file", name: report.name, format: report.format, columns: shape.table.columns, ...(shape.shape ? { shape: shape.shape } : {}) }],
    };
    // The total was added up from the exact figures, so they are rounded after it.
    if (rough.length) {
      const at = recipe.steps.lastIndexOf(ending[0]);
      const steps = recipe.steps.map((s, i) => (i < at && (s.op === "derive" || s.op === "summarize") ? { ...s, set: Object.fromEntries(Object.entries(s.set).map(([k, e]) => [k, rough.some((r) => r.column === k) ? (/^round\((.*), \d+\)$/.exec(e)?.[1] ?? e) : e])) } : s));
      recipe.steps = [...steps.slice(0, at + 1), { op: "derive", set: Object.fromEntries(rough.map((r) => [r.column, `round(num(${printName(r.column)}), ${r.places})`])) }, ...steps.slice(at + 1)];
    }
    const key = JSON.stringify(recipe);
    if (seen.has(key)) return;
    seen.add(key);
    tried++;
    if (holds(recipe, anyOrder)) {
      const lesson: Lesson = { recipe: dressed(recipe, dress, schemas, before?.tables ?? tables, before?.want ?? full, now), cost: cost + view.cost + disagreement(recipe, hint), anyOrder, view: viewKey(view) };
      if (!options.settled?.length || agreeing([lesson], options.settled, schemas, now).length) lessons.push(lesson);
    } else if (!plain && hint.digits !== undefined) offer(view, steps, cost + 0.2, anyOrder, true);
  };

  const views = [...withReadings(baseViews(inputs, schemas, tables), hint.text, schemas, tables), ...sideViews(inputs, want, schemas, tables), ...repeatViews(inputs, want, hint, schemas, tables), ...listViews(inputs, want, schemas, tables), ...rankedViews(inputs, want, hint.text, schemas, tables)];
  if (options.views) views.splice(0, views.length, ...views.filter((v) => options.views!.has(viewKey(v))));
  const cheapest = () => lessons.reduce((s, l) => Math.min(s, l.cost), Infinity);
  const readings = new Map<View, { raw: Feature[]; all: Feature[] }>();
  const explain = (view: View, quick: boolean, slice: number, only?: "rows") => {
    let stop = deadline;
    if (options.views) slice = Math.max(slice, budget / 2);
    if (!want.rows || !want.columns.length || !view.table.rows.length) return;
    let read = readings.get(view);
    if (!read) {
      const raw = [...columnFeatures(view.table)];
      raw.push(...clockFeatures(raw, now));
      readings.set(view, (read = { raw, all: [...raw, ...derived(raw), ...(want.rows >= view.table.rows.length - 1 && want.rows > 1 ? alongRows(raw) : []), ...spelledDates(raw, spelled), ...bands(want, raw), ...saidGroups(want, raw, hint.text), ...pairedNames(want, raw), ...filledNames(want, raw), ...dressedNames(want, [...raw, ...derived(raw)])] }));
    }
    const { raw, all } = read;
    const n = view.table.rows.length;
    const asRows = () => {
      for (const p of explainRows(want, all, n, { hint, best: true, deadline: stop, quick, filterFeatures: [...raw, ...all.filter((f) => !f.column && f.cost < 3.4 && !/previous\(|running_total\(/.test(f.expr)).slice(0, 90), ...pairFeatures(raw)] })) offer(view, rowSteps(p, view, want, report.format), p.cost, !!p.anyOrder);
    };
    const asGroups = () => {
      for (const g of explainGroups(want, view, raw, all, hint, stop, cheapest() - view.cost, quick, options.wheres)) offer(view, g.steps(report.format), g.cost, g.anyOrder);
    };
    // A few lines from thousands of rows are totals; once those fit, single rows aren't worth the time.
    const long = n > 1500 && want.rows * 20 < n;
    // One line of totals is almost never one row copied out.
    for (const go of only ? [asRows] : (want.rows === 1 && n > 2) || want.rows * 20 < n ? [asGroups, asRows] : [asRows, asGroups]) {
      // Each way of reading the report gets its own share of the time.
      if (long && go === asRows && cheapest() < want.columns.length * 4) return;
      stop = Math.min(deadline, Date.now() + (long && go === asGroups ? Math.max(slice, budget / 3) : slice));
      go();
    }
  };
  const size = (v: View) => v.cost;
  // Every way of combining the files gets a turn before any gets a long one. Labels by range and
  // other if-else columns take longest, so they wait until the plain readings are in.
  views.sort((a, b) => size(a) - size(b));
  for (const [quick, slice, enough] of [[true, Math.max(250, budget / 14), Infinity], [true, budget / 3, 14], [false, budget / 2, 14]] as const) {
    if (cheapest() <= enough && enough < Infinity) break;
    // The file as it stands gets a proper look, labels and all, before the far-fetched ways of reading it.
    if (enough < Infinity && quick && !lessons.length) for (const v of views.slice(0, 2)) if (v.cost <= views[0].cost + 1) explain(v, false, budget / 5);
    for (const v of views) {
      if (Date.now() > deadline || v.cost > cheapest() + 2) break;
      if (enough === Infinity && v.cost > views[0].cost + 5) break;
      // A good plain reading makes the far-fetched combinations not worth the wait.
      if (v.cost > views[0].cost + (inputs.length > 1 ? 7 : 2) && cheapest() < views[0].cost + 13) break;
      explain(v, quick, slice);
    }
    // A row for every row of the file, and a column nothing plain explains: it's a label.
    if (enough === Infinity && cheapest() > 14) for (const v of views) if (v.table.rows.length === want.rows && v.cost <= views[0].cost + 4 && cheapest() > 14) explain(v, false, 1500, "rows");
  }
  // Conditions about a row's group: duplicates, the top of each team, more than two orders.
  const until = lessons.length ? Math.min(deadline, Date.now() + 1500) : deadline;
  const longest = Math.max(...inputs.map((i) => i.table.rows.length));
  if (!lessons.length || cheapest() > (longest > 1500 ? 4 * want.columns.length : 9))
    for (const v of views.slice(0, 6)) {
      if (Date.now() > until) break;
      for (const e of groupViews(v, schemas, tables)) {
        if (Date.now() > until || e.cost > cheapest() + 1) break;
        const raw = columnFeatures(e.table);
        raw.push(...clockFeatures(raw, now));
        for (const p of explainRows(want, [...raw, ...derived(raw, 60)], e.table.rows.length, { hint, deadline: until, keep: 4, quick: true })) offer(e, rowSteps(p, e, want, report.format), p.cost, !!p.anyOrder);
      }
    }
  // An average that came out even may still have been rounded; the next one will tell.
  if (hint.digits === undefined) {
    const shown = Math.max(0, ...want.values.flat().map((v) => /^-?\d+\.(\d+)$/.exec(String(v ?? "").trim())?.[1].length ?? 0));
    if (shown <= 2)
      for (const l of lessons.sort((a, b) => a.cost - b.cost).slice(0, 8))
        for (const places of new Set([shown, 1, 2])) {
          if (places < shown) continue;
          const recipe = { ...l.recipe, steps: rounded(l.recipe.steps, { ...hint, digits: places }, places === Math.max(shown, places) && places > 0) };
          const key = JSON.stringify(recipe);
          if (seen.has(key)) continue;
          seen.add(key);
          if (!holds(recipe, l.anyOrder)) continue;
          const lesson = { ...l, recipe, cost: l.cost + (places === 2 && shown === 1 ? -0.3 : places === shown ? -0.2 : 0.4) };
          if (!options.settled?.length || agreeing([lesson], options.settled, schemas, now).length) lessons.push(lesson);
        }
  }
  lessons.sort((a, b) => a.cost - b.cost);
  return { lessons: lessons.slice(0, options.keep ?? 12), tried, ms: Date.now() - started };
}

/** "No diet given means standard": the blanks of a column under a name of their own. */
function filledNames(want: Report, raw: Feature[]): Feature[] {
  const out: Feature[] = [];
  for (const f of raw) {
    if (!f.column || f.nums || f.days || !f.keys.includes("")) continue;
    const has = new Set(f.keys);
    want.values.forEach((values, j) => {
      const extra = [...new Set(values.filter((v, i) => typeof v === "string" && v !== "" && !has.has(want.keys[j][i])))] as string[];
      if (extra.length === 1 && values.some((_, i) => want.keys[j][i] !== "" && has.has(want.keys[j][i]))) out.push(feature(`if(is_empty(${f.expr}), ${quoteText(extra[0])}, ${f.expr})`, f.values.map((v, i) => (f.keys[i] === "" ? extra[0] : v)), 1.4));
    });
  }
  return out;
}

/** "1920s", "Room 3", "Week 12": a value from the file with the same words round it every time. */
function dressedNames(want: Report, from: Feature[]): Feature[] {
  const out: Feature[] = [];
  const sets = new Map(from.filter((f) => !f.test).map((f) => [f, new Set(f.values.map((v) => (v === null ? "" : String(v))))]));
  for (const values of want.values) {
    const given = [...new Set(values.map((v) => (typeof v === "string" ? v : "")))];
    if (given.length < 2 || given.includes("") || given.some((g) => /^-?[\d.,]+$/.test(g) || g.length > 60)) continue;
    const common = (xs: string[]) => { let k = 0; while (k < xs[0].length && xs.every((x) => x[k] === xs[0][k])) k++; return k; };
    const head = common(given);
    const tail = common(given.map((g) => [...g].reverse().join("")));
    const heads = new Set([0, head, given[0].slice(0, head).replace(/[\p{L}\p{N}]+$/u, "").length, given[0].slice(0, head).replace(/\d+$/, "").length]);
    const tails = new Set([0, tail, tail && /^\d/.test(given[0].slice(-tail)) ? given[0].slice(-tail).replace(/^\d+/, "").length : tail]);
    for (const p of heads)
      for (const q of tails) {
        if (!p && !q) continue;
        const rest = given.map((g) => (g.length > p + q ? g.slice(p, g.length - q) : ""));
        if (rest.includes("")) continue;
        const [before, after] = [given[0].slice(0, p), q ? given[0].slice(-q) : ""];
        for (const [f, has] of sets)
          if (out.length < 12 && rest.every((r) => has.has(r)))
            out.push(feature(`concat(${[...(before ? [quoteText(before)] : []), f.expr, ...(after ? [quoteText(after)] : [])].join(", ")})`, f.values.map((v) => (v === null ? null : `${before}${v}${after}`)), f.cost + 0.9));
      }
  }
  return out;
}

/** "Oslo > Faro": a group named from two columns. */
function pairedNames(want: Report, raw: Feature[]): Feature[] {
  const out: Feature[] = [];
  const texts = raw.filter((f) => f.column && !f.days && new Set(f.keys).size > 1 && f.values.every((v) => v !== null && v !== "")).slice(0, 12);
  for (const values of want.values) {
    const first = values[0];
    if (typeof first !== "string" || !values.every((v) => typeof v === "string") || first.length > 80) continue;
    const given = new Set(values);
    for (const a of texts)
      for (const b of texts) {
        if (a === b) continue;
        const seps = new Set<string>();
        a.values.forEach((x, i) => {
          const [p, q] = [String(x), String(b.values[i])];
          if (first.length > p.length + q.length && first.length - p.length - q.length < 6 && first.startsWith(p) && first.endsWith(q)) seps.add(first.slice(p.length, first.length - q.length));
        });
        for (const sep of [...seps].slice(0, 2)) {
          if (/[\p{L}\p{N}]/u.test(sep) && !/^ .* $/.test(sep)) continue;
          const vs = a.values.map((x, i) => `${x}${sep}${b.values[i]}`);
          const has = new Set(vs);
          if (![...given].every((v) => has.has(v as string))) continue;
          out.push(feature(`concat(${a.expr}, ${quoteText(sep)}, ${b.expr})`, vs, 1.8));
        }
      }
  }
  return out;
}

/** "A from 80, B from 65": bands the sentence spells out, for reports with one line for each. */
function saidGroups(want: Report, raw: Feature[], text: string): Feature[] {
  const said = saidBands(text);
  if (!said) return [];
  const out: Feature[] = [];
  for (const values of want.values) {
    const given = new Map(values.map((v) => [norm(String(v ?? "")), String(v ?? "")]));
    if (given.size < 2 || ![...given.keys()].every((k) => said.some((b) => norm(b.label) === k))) continue;
    const labels = said.map((b) => given.get(norm(b.label)) ?? b.label);
    for (const f of raw) {
      if (!f.nums || f.test) continue;
      const e = f.column ? `num(${f.expr})` : f.expr;
      const at = (x: number) => { const i = said.findIndex((b) => b.to !== undefined && (b.op === "<" ? x < b.to : x <= b.to)); return labels[i < 0 ? labels.length - 1 : i]; };
      const vs = f.nums.map((x) => (x === null ? null : at(x)));
      if (![...given.values()].every((l) => vs.includes(l))) continue;
      out.push(feature(`${said.slice(0, -1).map((b, i) => `if(${e} ${b.op} ${b.to}, ${quoteText(labels[i])}, `).join("")}${quoteText(labels.at(-1)!)}${")".repeat(said.length - 1)}`, vs, 1.8 + f.cost * 0.5));
    }
  }
  return out;
}

/** "The best day", beside a total: with the biggest first, it is simply the first one. */
function rankedViews(inputs: TeachInput[], want: Report, said: string, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>): View[] {
  const out: View[] = [];
  const words = `${said} ${want.columns.join(" ").replace(/_/g, " ")}`;
  const down = /\b(best|highest|biggest|largest|most|top|busiest|longest|heaviest|dearest|slowest|latest|newest|greatest|winner|worst|peak|max\w*|(?!earl)\w{2,}iest)\b/i.test(words);
  const up = /\b(lowest|smallest|fewest|least|cheapest|shortest|fastest|quickest|lightest|earliest|oldest|worst|min\w*)\b/i.test(words);
  if (!down && !up) return out;
  for (const i of inputs) {
    if (want.rows >= i.table.rows.length) continue;
    for (const f of columnFeatures(i.table).filter((x) => x.column && x.nums && new Set(x.keys).size > 1).slice(0, 7))
      for (const desc of [...(down ? [true] : []), ...(up ? [false] : [])]) {
        const v = build({ steps: [{ op: "sort", from: i.slot, by: [`num(${f.expr})${desc ? " desc" : ""}`] }], from: "", cost: (inputs.length - 1) * 2.5 + 1.6, used: new Set([i.slot]) }, schemas, tables);
        if (v) out.push(v);
      }
  }
  return out;
}

/** "0-30", "31-60", "60+": the labels say where each band ends, so any number in the file can be sorted into them. */
function bands(want: Report, raw: Feature[]): Feature[] {
  const out: Feature[] = [];
  for (const values of want.values) {
    const labels = [...new Set(values.filter((v): v is string => typeof v === "string" && v !== ""))];
    if (labels.length < 2 || labels.length > 8) continue;
    const cut = labels.map((label) => {
      const t = label.replace(/(\d),(?=\d{3})/g, "$1");
      const range = /(\d+(?:\.\d+)?)\s?(?:-|–|to)\s?(\d+(?:\.\d+)?)/.exec(t);
      const open = /(\d+(?:\.\d+)?)\s?\+|(?:over|above|more than|>)\s?(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?) or (?:more|over)/i.exec(t);
      const under = /(?:under|below|less than|<)\s?(\d+(?:\.\d+)?)/i.exec(t);
      return range ? { label, from: Number(range[1]), to: Number(range[2]), op: "<=" } : open ? { label, from: Number(open[1] ?? open[2] ?? open[3]), to: Infinity, op: "<=" } : under ? { label, from: -Infinity, to: Number(under[1]), op: "<" } : undefined;
    });
    if (cut.some((c) => !c) || cut.filter((c) => c!.to === Infinity).length > 1) continue;
    const order = (cut as { label: string; from: number; to: number; op: string }[]).sort((a, b) => a.from - b.from || a.to - b.to);
    const touching = order.some((c, i) => i && c.from === order[i - 1].to && c.to !== Infinity);
    for (const f of raw) {
      if (!f.nums || f.test) continue;
      for (const op of touching ? ["<", "<="] : ["<="]) {
        const last = order.at(-1)!;
        const e = f.column ? `num(${f.expr})` : f.expr;
        const how = (c: { op: string }) => (c.op === "<" ? "<" : op);
        const at = (x: number) => (order.slice(0, -1).find((c) => (how(c) === "<" ? x < c.to : x <= c.to)) ?? last).label;
        const vs = f.nums.map((x) => (x === null ? null : at(x)));
        if (!labels.every((l) => vs.includes(l))) continue;
        out.push(feature(`${order.slice(0, -1).map((c) => `if(${e} ${how(c)} ${c.to}, ${quoteText(c.label)}, `).join("")}${quoteText(last.label)}${")".repeat(order.length - 1)}`, vs, 2.2 + f.cost * 0.5 + (op === "<" ? 0 : 0.1)));
      }
    }
  }
  return out;
}

type Dress = { column: string; expr: string };
/** How the report writes its numbers: 12.50, 1,234.00, $8.00, 45%. */
function dressing(want: Report): Dress[] {
  const out: Dress[] = [];
  // Places every figure shows, and whether one of them ends in a nought nobody would write by accident.
  const shown = want.values.map((vs) => vs.filter((v): v is string => typeof v === "string" && v !== "").map((v) => /^[^\d\s.,-]*-?[\d,]+\.(\d+)(?:\s?%)?$/.exec(v)?.[1]));
  const padded = new Set(shown.filter((ps) => ps.length && ps.every((p) => p && p.length === ps[0]!.length) && ps.some((p) => p!.endsWith("0"))).map((ps) => ps[0]!.length));
  want.columns.forEach((column, j) => {
    const vs = want.values[j].filter((v): v is string => typeof v === "string" && v !== "");
    if (!vs.length || want.keys[j].some((k) => k !== "" && !k.startsWith("#"))) return;
    const m = vs.map((v) => /^([^\d\s.,-]*)(-?\d[\d,]*)(?:\.(\d+))?(\s?%)?$/.exec(v));
    if (m.some((x) => !x)) return;
    const one = (k: 1 | 4) => new Set(m.map((x) => x![k] ?? "")).size === 1;
    if (!one(1) || !one(4)) return;
    const places = new Set(m.map((x) => x![3]?.length ?? 0));
    const [before, after, commas] = [m[0]![1], m[0]![4] ?? "", m.some((x) => x![2].includes(","))];
    const even = places.size === 1 && padded.has([...places][0]);
    if (!before && !after && !commas && !even) return;
    const plain = `num(${printName(column)})`;
    const body = places.size === 1 ? `fixed(${plain}, ${[...places][0]}${commas ? ", ','" : ""})` : plain;
    const q = (s: string) => `'${s.replaceAll("'", "\\'")}'`;
    out.push({ column, expr: before || after ? `concat(${[before && q(before), body, after && q(after)].filter(Boolean).join(", ")})` : body });
  });
  return out;
}

/** Adds the report's own way of writing numbers, if the plain result is written differently. */
function dressed(recipe: Recipe, dress: Dress[], schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>, want: Report, now?: string): Recipe {
  const run = (r: Recipe) => {
    try {
      const out = runPlan(compileRecipe(r, Object.fromEntries(r.inputs.map((i) => [i.slot, schemas[i.slot]])), { now }), tables, { now }).outputs[0];
      return out.kind === "file" ? out.table.rows : undefined;
    } catch {
      return undefined;
    }
  };
  const wrong = (rows: Row[] | undefined, c: string) => !rows || JSON.stringify(rows.map((r) => String(r[c] ?? "")).sort()) !== JSON.stringify(want.values[want.columns.indexOf(c)].map((v) => String(v ?? "")).sort());
  const plain = run(recipe);
  // The file says £1,200.50 and the report says 1200.5: take the number out.
  const bare = want.columns.filter((c, j) => plain && !dress.some((d) => d.column === c) && want.keys[j].every((k) => k === "" || k.startsWith("#")) && want.values[j].every((v) => typeof v !== "string" || /^-?[\d.]*$/.test(v.trim())) && plain.some((r) => typeof r[c] === "string" && /[^\d.\s-]/.test(r[c] as string)));
  if (bare.length) return dressed({ ...recipe, steps: [...recipe.steps, { op: "derive" as const, set: Object.fromEntries(bare.map((c) => [c, `num(${printName(c)})`])) }] }, dress, schemas, tables, want, now);
  const need = dress.filter((d) => wrong(plain, d.column));
  if (!need.length) return recipe;
  const next = { ...recipe, steps: [...recipe.steps, { op: "derive" as const, set: Object.fromEntries(need.map((d) => [d.column, d.expr])) }] };
  const rows = run(next);
  return need.every((d) => !wrong(rows, d.column)) ? next : recipe;
}

/** Does this recipe give this finished report, read either way? */
export function givesReport(recipe: Recipe, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>, report: TeachReport, now?: string): boolean {
  return [false, true].some((asRow) => reproduces(recipe, schemas, tables, reportOf(readReport(report, asRow).table), report.format === "json", true, now));
}

/** Runs the recipe on the real engine and compares every cell. */
export function reproduces(recipe: Recipe, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>, want: Report, strictTypes: boolean, anyOrder: boolean, now?: string): boolean {
  try {
    const used = Object.fromEntries(recipe.inputs.map((i) => [i.slot, schemas[i.slot]]));
    const out = runPlan(compileRecipe(recipe, used, { now }), tables, { now }).outputs[0];
    if (out.kind !== "file" || out.table.rows.length !== want.rows) return false;
    const got = out.table.rows.map((r) => want.columns.map((c) => cellKey(r[c] ?? null)));
    if (strictTypes) {
      for (let i = 0; i < got.length && !anyOrder; i++) for (let j = 0; j < want.columns.length; j++) if (typeof (out.table.rows[i][want.columns[j]] ?? null) !== typeof want.values[j][i]) return false;
    }
    const expected = Array.from({ length: want.rows }, (_, i) => want.columns.map((_, j) => want.keys[j][i]));
    const flat = (rows: string[][]) => rows.map((r) => r.join("\u0001"));
    const [a, b] = [flat(got), flat(expected)];
    const doubt = want.columns.map((_, j) => want.keys[j].includes(UNSURE));
    if (doubt.some(Boolean)) {
      const left = got.slice();
      return expected.every((e, i) => {
        const fits = (g: string[]) => g.every((x, j) => e[j] === UNSURE || x === e[j]);
        if (!anyOrder) return fits(got[i]);
        const at = left.findIndex(fits);
        return at >= 0 && !!left.splice(at, 1);
      });
    }
    if (anyOrder) {
      a.sort();
      b.sort();
    }
    return a.every((x, i) => x === b[i]);
  } catch {
    return false;
  }
}

const viewKey = (v: Omit<View, "table">) => JSON.stringify([v.from, v.steps]);

function build(view: Omit<View, "table">, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>): View | undefined {
  try {
    const recipe: Recipe = { inputs: [...view.used].map((slot) => ({ slot })), steps: view.steps, outputs: [{ kind: "view", type: "table" }] };
    const out = runPlan(compileRecipe(recipe, Object.fromEntries([...view.used].map((s) => [s, schemas[s]]))), tables).outputs[0];
    if (out.kind !== "view" || !out.table.rows.length || out.table.rows.length > 20000) return undefined;
    return { ...view, table: { columns: out.table.columns, rows: out.table.rows } };
  } catch {
    return undefined;
  }
}

/** Each file by itself, files stacked together, and files matched up by a shared column. */
function baseViews(inputs: TeachInput[], schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>): View[] {
  const out: View[] = [];
  const keep = (v: View | undefined) => v && out.push(v);
  for (const i of inputs) {
    const v: View = { steps: [], from: i.slot, table: i.table, cost: (inputs.length - 1) * 2.5, used: new Set([i.slot]) };
    out.push(v);
    for (const c of i.table.columns)
      if (i.table.rows.some((r) => Array.isArray(r[c]))) keep(build({ steps: [{ op: "unnest", from: i.slot, column: c, as: "items" }], from: "items", cost: v.cost + 1.5, used: v.used }, schemas, tables));
  }
  for (const i of inputs)
    for (const c of i.table.columns)
      for (const sep of ["; ", ";", ", ", ",", "|", " "]) {
        const cells = i.table.rows.map((r) => r[c]).filter((v): v is string => typeof v === "string" && v !== "");
        if (cells.filter((v) => v.includes(sep)).length < Math.max(1, cells.length * 0.3)) continue;
        keep(build({ steps: [{ op: "derive", from: i.slot, set: { item: `split(${printName(c)}, '${sep}')` } }, { op: "unnest", column: "item", as: "items" }], from: "items", cost: (inputs.length - 1) * 2.5 + 2.5 + (sep === " " ? 4 : 0), used: new Set([i.slot]) }, schemas, tables));
        break;
      }
  const same = inputs.filter((i) => i.table.columns.join("\u0001") === inputs[0].table.columns.join("\u0001"));
  if (same.length > 1 && same.length === inputs.length) keep(build({ steps: same.slice(1).map((s, k) => ({ op: "union" as const, ...(k === 0 ? { from: same[0].slot } : {}), with: s.slot })), from: "", cost: 1, used: new Set(same.map((s) => s.slot)) }, schemas, tables));
  const pair = (left: View, right: TeachInput, depth: number) => {
    const joins: { on: Record<string, string>; cost: number }[] = [];
    const sets = new Map(right.table.columns.map((c) => [c, new Set(right.table.rows.map((r) => cellKey(r[c])).filter(Boolean))]));
    for (const a of left.table.columns) {
      const mine = new Set(left.table.rows.map((r) => cellKey(r[a])).filter(Boolean));
      if (!mine.size) continue;
      for (const [b, theirs] of sets) {
        let shared = 0;
        for (const k of mine) if (theirs.has(k)) shared++;
        if (shared < Math.min(mine.size, theirs.size) * 0.5 || shared === 0) continue;
        if (left.used.has(right.slot)) {
          // A file matched with itself needs a real reference, such as manager_id to id; equal amounts are chance.
          if (a === b || theirs.size < right.table.rows.length) continue;
          if (numbersOf(left.table.rows.map((r) => cellOf(r, a))) && !/(id|code|no|nr|ref|key|parent|manager|reports_to)$/i.test(a)) continue;
        }
        const named = nameBonus(a, b) < -0.8 ? 0 : nameBonus(`${right.slot}${b}`, a) < 0 || nameBonus(a, b) < 0 ? 0.6 : 1.8;
        const unique = theirs.size === right.table.rows.length ? 0 : mine.size === left.table.rows.length ? 0.3 : 1;
        joins.push({ on: { [a]: b }, cost: 1.5 + named + unique });
      }
    }
    joins.sort((x, y) => x.cost - y.cost);
    if (joins.length > 1 && joins[0].cost < 2.6 && joins[1].cost < 2.6) joins.splice(1, 0, { on: { ...joins[0].on, ...joins[1].on }, cost: joins[0].cost + 0.8 });
    for (const j of joins.slice(0, 4)) {
      {
        // What the other file adds up to for each row here: "the last payment of every member".
        const keys = Object.entries(j.on);
        const theirs = new Set(right.table.rows.map((r) => keys.map(([, b]) => cellKey(r[b])).join("\u0001")));
        const mine = new Set(left.table.rows.map((r) => keys.map(([a]) => cellKey(r[a])).join("\u0001")));
        if (depth === 1 && !left.used.has(right.slot) && theirs.size < right.table.rows.length && mine.size === left.table.rows.length) {
          const facts: Record<string, string> = { [`${right.slot}_rows`.replace(/\W+/g, "_")]: "count()" };
          for (const f of columnFeatures(right.table)) {
            if (!f.column || keys.some(([, b]) => b === f.column)) continue;
            const id = f.column.replace(/\W+/g, "_");
            if (f.nums && !isCode(f)) Object.assign(facts, { [`total_${id}`]: `sum(num(${f.expr}))`, [`most_${id}`]: `max(num(${f.expr}))`, [`mean_${id}`]: `mean(num(${f.expr}))` });
            else if (f.days && !f.values.some((x) => typeof x === "string" && x.includes("/"))) Object.assign(facts, { [`last_${id}`]: `max(${f.expr})`, [`first_${id}`]: `min(${f.expr})` });
          }
          const v = build({ steps: [...left.steps, { op: "summarize", from: right.slot, by: keys.map(([, b]) => b), set: facts, as: "groups" }, { op: "join", from: left.from || undefined, with: "groups", on: j.on, kind: "left", as: "with_groups" }], from: "with_groups", cost: left.cost - 1.5 + j.cost + 1, used: new Set([...left.used, right.slot]) }, schemas, tables);
          if (v) out.push(v);
        }
      }
      for (const kind of ["inner", "left", "semi", "anti"] as const) {
        const as = `joined_${depth}`;
        const v = build({ steps: [...left.steps, { op: "join", from: left.from || undefined, with: right.slot, on: j.on, kind, as }], from: as, cost: left.cost - 1.5 * (left.used.has(right.slot) ? 0 : 1) + j.cost + (kind === "inner" ? 0.2 : kind === "left" ? 0 : 0.6), used: new Set([...left.used, right.slot]) }, schemas, tables);
        // When every row matches, inner and left are the same table.
        if (v && !(kind === "inner" && out.some((o) => o.from === as && o.table.rows.length === v.table.rows.length && JSON.stringify(o.steps).replace('"left"', '"inner"') === JSON.stringify(v.steps)))) out.push(v);
      }
    }
  };
  if (inputs.length > 1) {
    const singles = out.filter((v) => !v.steps.length);
    for (const v of singles) for (const i of inputs) if (!v.used.has(i.slot)) pair(v, i, 1);
    if (inputs.length > 2) for (const v of out.filter((x) => x.used.size === 2 && x.from === "joined_1").sort((a, b) => a.cost - b.cost).slice(0, 8)) for (const i of inputs) if (!v.used.has(i.slot)) pair(v, i, 2);
  }
  for (const v of out.filter((x) => !x.steps.length).slice(0, 2)) pair({ ...v, cost: v.cost + 1 }, inputs.find((i) => i.slot === v.from)!, 1);
  return out;
}

/** The same tables with dates such as 31/03/2026 read, and log lines taken apart. */
function withReadings(views: View[], said: string, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>): View[] {
  return views.flatMap((v) => {
    const out = [v];
    if (views.length > 12 && v.steps.length > 1) return out;
    const from = v.from || undefined;
    const dated = v.table.columns.flatMap((c) => { const p = datePatterns(v.table.rows.map((r) => r[c] ?? null)); return p.length ? [{ c, p }] : []; });
    if (dated.length)
      for (const k of [0, 1]) {
        if (k && !dated.some((d) => d.p.length > 1)) break;
        const name = (c: string) => `${c}_read`;
        const w = build({ steps: [...v.steps, { op: "derive", from, set: Object.fromEntries(dated.map((d) => [name(d.c), `parse_date(${printName(d.c)}, '${d.p[k] ?? d.p[0]}')`])) }], from: "", cost: v.cost + 0.4 + k * 0.6, used: v.used }, schemas, tables);
        if (w) out.push(w);
      }
    // Nights, minutes, days off: how long something took is a figure like any other.
    const spans = v.table.rows.length > 1 ? pairFeatures(columnFeatures(v.table)).filter((f) => /^(days|minutes)_between/.test(f.expr) && f.nums!.every((x) => x === null || x >= 0) && new Set(f.nums).size > 1).slice(0, 3) : [];
    for (const f of spans) {
      const [, unit, a, b] = /^(days|minutes)_between\((.*), (.*)\)$/.exec(f.expr)!;
      const name = `${unit}_from_${a}_to_${b}`.replace(/`/g, "").replace(/\W+/g, "_");
      for (const [n, e, more] of [[name, f.expr, 0], ...(unit === "days" && /\b(both|inclusive|includ\w+|counting|first and (?:the )?last)\b/i.test(said) ? [[`${name}_inclusive`, `${f.expr} + 1`, 0.4]] : unit === "minutes" ? [[name.replace("minutes", "hours"), `${f.expr} / 60`, 0.2]] : [])] as [string, string, number][]) {
        const w = build({ steps: [...v.steps, { op: "derive", from, set: { [n]: e } }], from: "", cost: v.cost + 1.4 + more, used: v.used }, schemas, tables);
        if (w) out.push(w);
      }
    }
    for (const c of v.table.columns) {
      const t = lineTemplate(v.table.rows.map((r) => r[c] ?? null));
      const w = t && build({ steps: [...v.steps, { op: "match", from, column: c, pattern: t }], from: "", cost: v.cost + 0.4, used: v.used }, schemas, tables);
      if (w) out.unshift(w);
    }
    return out;
  });
}

/** What the lines of a log have in common, as a pattern with a name for each part that changes. */
export function lineTemplate(values: Json[]): string | undefined {
  const ls = values.filter((v): v is string => typeof v === "string" && v.trim() !== "");
  if (ls.length < 3) return undefined;
  const split = ls.map((l) => l.trim().split(/\s+/));
  const sizes = new Map<number, number>();
  for (const s of split) sizes.set(s.length, (sizes.get(s.length) ?? 0) + 1);
  const [size, times] = [...sizes].sort((a, b) => b[1] - a[1])[0];
  if (size < 4 || times < ls.length * 0.6) return undefined;
  const rows = split.filter((s) => s.length === size);
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = new Map<string, number>();
  const named = (kind: string) => { const n = (names.get(kind) ?? 0) + 1; names.set(kind, n); return n === 1 ? kind : `${kind}_${n}`; };
  let parts = 0;
  const out = Array.from({ length: size }, (_, k) => {
    const ts = rows.map((r) => r[k]);
    if (new Set(ts).size === 1 && !/\d/.test(ts[0])) return escape(ts[0]);
    // Brackets, colons, "ms" and "key=" are the same on every line, so they aren't part of the value.
    let [a, b] = [0, 0];
    const shortest = Math.min(...ts.map((t) => t.length));
    while (a < shortest - 1 && ts.every((t) => t[a] === ts[0][a])) a++;
    const head = /^(?:[^\p{L}\p{N}]*(?:\w+[=:])?[^\p{L}\p{N}]*)/u.exec(ts[0].slice(0, a))![0];
    while (b < shortest - head.length - 1 && ts.every((t) => t.at(-1 - b) === ts[0].at(-1 - b))) b++;
    const end = b ? ts[0].slice(-b) : "";
    const tail = ts.every((t) => /^\d[\d.]*$/.test(t.slice(head.length, t.length - b))) && /^[^\d.]+$/.test(end) ? end : (/[^\p{L}\p{N}]+$/u.exec(end)?.[0] ?? "");
    const inner = ts.map((t) => t.slice(head.length, t.length - tail.length));
    parts++;
    const [kind, body] = inner.every((t) => /^\d{4}-\d\d-\d\d$/.test(t)) ? ["date", "\\S+"] : inner.every((t) => /^\d\d:\d\d(:\d\d)?$/.test(t)) ? ["time", "\\S+"] : inner.every((t) => /^-?\d+(\.\d+)?$/.test(t)) ? ["number", "-?[0-9.]+"] : inner.every((t) => /^(debug|info|notice|warn|warning|error|fatal|critical)$/i.test(t)) ? ["level", "\\w+"] : ["part", tail ? "\\S+?" : "\\S+"];
    return `${escape(head)}(?<${named(kind)}>${body})${escape(tail)}`;
  });
  return parts > 1 ? `^\\s*${out.join("\\s+")}\\s*$` : undefined;
}

/** Columns turned into rows: one row for each student and subject, or for each side of a game. */
function sideViews(inputs: TeachInput[], want: Report, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>): View[] {
  const out: View[] = [];
  const list = (cs: string[]) => `[${cs.map((c) => `'${c.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`).join(", ")}]`;
  for (const i of inputs) {
    const cost = (inputs.length - 1) * 2.5;
    const used = new Set([i.slot]);
    want.columns.forEach((name, j) => {
      const names = [...new Set(want.values[j].map(String))];
      if (names.length < 2 || !names.every((v) => i.table.columns.includes(v))) return;
      const [key, value] = [i.table.columns.includes(name) ? `${name} name` : name, want.columns.find((c, k) => k !== j && !i.table.columns.includes(c)) ?? "value"];
      const cols = i.table.columns.filter((c) => names.includes(c));
      const pick = cols.slice(0, -1).map((c) => `if(${printName(key)} == ${list([c]).slice(1, -1)}, ${printName(c)}, `).join("") + printName(cols.at(-1)!) + ")".repeat(cols.length - 1);
      const v = build({ steps: [{ op: "derive", from: i.slot, set: { [key]: list(cols) } }, { op: "unnest", column: key, as: "long" }, { op: "derive", set: { [value]: pick } }], from: "", cost: cost + 1, used }, schemas, tables);
      if (v) out.push(v);
    });
    // home and away, buyer and seller: the same names in two columns.
    const texts = columnFeatures(i.table).filter((f) => f.column && !f.nums && !f.days);
    for (const a of texts)
      for (const b of texts) {
        if (a === b || i.table.columns.indexOf(a.column!) > i.table.columns.indexOf(b.column!)) continue;
        const [x, y] = [new Set(a.keys), new Set(b.keys)];
        const shared = [...x].filter((k) => k && y.has(k)).length;
        if (shared < 2 || shared < Math.min(x.size, y.size) * 0.5) continue;
        const both = new Set([...x, ...y]);
        const at = want.columns.findIndex((_, j) => want.keys[j].every((k) => both.has(k)) && new Set(want.keys[j]).size > 1);
        if (at < 0) continue;
        const [p, q] = [a.column!, b.column!];
        const who = i.table.columns.includes(want.columns[at]) ? `each ${want.columns[at]}` : want.columns[at];
        const set: Record<string, string> = {};
        for (const c of i.table.columns) {
          const d = c === p ? q : c.includes(p) ? c.replace(p, q) : undefined;
          if (!d || d === c || !i.table.columns.includes(d)) continue;
          const stem = c === p ? "opponent" : c.replace(p, "").replace(/^[_ -]+|[_ -]+$/g, "");
          if (c === p) set[stem] = `if(side == '${p}', ${printName(q)}, ${printName(p)})`;
          else {
            set[`${stem}_for`] = `if(side == '${p}', ${printName(c)}, ${printName(d)})`;
            set[`${stem}_against`] = `if(side == '${p}', ${printName(d)}, ${printName(c)})`;
          }
        }
        const v = build({ steps: [{ op: "derive", from: i.slot, set: { side: list([p, q]) } }, { op: "unnest", column: "side", as: "sides" }, { op: "derive", set: { [who]: `if(side == '${p}', ${printName(p)}, ${printName(q)})`, ...set } }], from: "", cost: cost + 3, used }, schemas, tables);
        if (v) out.push(v);
      }
  }
  return out;
}

/** One row for each date something repeats on, when the report is longer than the file. */
/** "maths, piano": the different values of one column for each value of another, each named once. */
function listViews(inputs: TeachInput[], want: Report, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>): View[] {
  const out: View[] = [];
  const lists = want.values.filter((vs) => vs.some((v) => typeof v === "string" && /[,;] ?\S/.test(v)) && vs.every((v) => v === null || typeof v === "string"));
  for (const i of inputs) {
    const kinds = new Map(i.table.columns.map((c) => [c, new Set(i.table.rows.map((r) => cellKey(r[c] ?? null)))]));
    for (const vs of lists) {
      const parts = new Set(vs.flatMap((v) => String(v ?? "").split(/[,;] ?/)).filter(Boolean));
      for (const [c, has] of kinds) {
        if (has.size > 30 || ![...parts].every((p) => has.has(p))) continue;
        for (const [k, names] of kinds) {
          if (k === c || out.length >= 6 || !want.keys.some((ks) => ks.every((x) => names.has(x)) && new Set(ks).size === want.rows)) continue;
          for (const sorted of [true, false]) {
            const v = build({ steps: [{ op: "dedupe", from: i.slot, by: [k, c], keep: "first" }, ...(sorted ? [{ op: "sort" as const, by: [c] }] : [])], from: "", cost: 1.5 + (sorted ? 0 : 0.2), used: new Set([i.slot]) }, schemas, tables);
            if (v) out.push(v);
          }
        }
      }
    }
  }
  return out;
}

function repeatViews(inputs: TeachInput[], want: Report, hint: Hint, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>): View[] {
  const out: View[] = [];
  const dates = want.values.flat().filter((v): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v));
  if (!dates.length) return out;
  const last = dates.reduce((a, b) => (b > a ? b : a)).slice(0, 10);
  for (const i of inputs) {
    if (want.rows <= i.table.rows.length) continue;
    const days = columnFeatures(i.table).filter((f) => f.column && f.days);
    const plain = columnFeatures(i.table).filter((f) => f.column && !f.days && !f.nums && f.values.every((v) => typeof v === "string" && /^(none|once|never|daily|weekly|monthly|yearly|weekdays?|days?|weeks?|months?|\d+ (days?|weeks?|months?)|biweekly|fortnight|quarterly)?$/i.test(v)));
    for (const start of days)
      for (const until of [...days.filter((d) => d !== start).map((d) => d.expr), ...[...(hint.dates ?? []).filter((d) => d > last), last].map((d) => `'${d}'`)])
        for (const every of [...plain.map((f) => f.expr), ..."week,2 weeks,day,weekday,month,3 weeks,4 weeks,quarter,year".split(",").map((e) => `'${e}'`)]) {
          const v = build({ steps: [{ op: "occurrences", from: i.slot, start: start.expr, every, until, as: "dates" } as Step], from: "dates", cost: 3 + (inputs.length - 1) * 2.5 + (until.startsWith("'") ? 1 : 0), used: new Set([i.slot]) }, schemas, tables);
          if (v && v.table.rows.length >= want.rows) out.push(v);
        }
  }
  return out;
}

/** The table with facts about each row's group beside it. */
function groupViews(v: View, schemas: Record<string, ReturnType<typeof schemaOf>>, tables: Record<string, Table>): View[] {
  const out: View[] = [];
  const raw = columnFeatures(v.table).filter((f) => f.column && v.table.columns.includes(f.column));
  const keys = raw.filter((f) => new Set(f.keys).size < f.keys.length);
  const sets = [...keys.map((k) => [k]), ...keys.slice(0, 5).flatMap((a, i) => keys.slice(i + 1, 5).map((b) => [a, b]))];
  for (const k of sets) {
    const facts: [string, string, number][] = [["group_rows", "count()", 1]];
    for (const f of raw) {
      if (k.includes(f)) continue;
      if (f.nums) facts.push([`group_max_${f.column}`, `max(num(${f.expr}))`, 1], [`group_min_${f.column}`, `min(num(${f.expr}))`, 1.2], [`group_mean_${f.column}`, `mean(num(${f.expr}))`, 1.4], [`group_total_${f.column}`, `sum(num(${f.expr}))`, 1.3]);
      else if (f.days && !f.values.some((x) => typeof x === "string" && x.includes("/"))) facts.push([`group_last_${f.column}`, `max(${f.expr})`, 1], [`group_first_${f.column}`, `min(${f.expr})`, 1.2]);
      const different = new Set(f.keys).size;
      if (different > 1) facts.push([`group_different_${f.column}`, `count_distinct(${f.expr})`, 1.6]);
      if (different > 1 && different <= 8 && !f.nums) for (const x of new Set(f.values.map((y) => (typeof y === "string" ? y : "")))) if (x) facts.push([`group_with_${x}`.replace(/[^\w]+/g, "_").slice(0, 40), `sum(if(${f.expr} == '${x.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}', 1, 0))`, 1.8]);
    }
    const by = k.map((f) => f.column!);
    const view = build({ steps: [...v.steps, { op: "summarize", from: v.from || undefined, by, set: Object.fromEntries(facts.slice(0, 40).map(([n, e]) => [n, e])), as: "groups" }, { op: "join", from: v.from || undefined, with: "groups", on: by, kind: "left", as: "with_groups" }], from: "with_groups", cost: v.cost + 2.5 + 0.8 * by.length, used: v.used }, schemas, tables);
    if (view) out.push(view);
  }
  return out.sort((a, b) => a.cost - b.cost);
}

/** "To 1 decimal": said aloud, even if every figure in this report happened to be exact. */
function rounded(steps: Step[], hint: Hint, money = false): Step[] {
  if (hint.digits === undefined) return steps;
  const fix = (e: string): string => /^round\((?:[^,]|, (?!\d+\)$))*\)$/.test(e) && hint.digits! > 0 ? `${e.slice(0, -1)}, ${hint.digits})` : ((/^mean\(|\/(?! 100\b)/.test(e) || (money && / [*+-] /.test(e))) && !/^(round|if|concat|upper|join)\(|^days_|^-?\w+ - \w+days/.test(e) && !/round\(/.test(e) ? `round(${e}, ${hint.digits})` : e);
  // Three shifts of 20 minutes are an hour, not 0.99: what is added up later is rounded after that.
  const later = (k: string, i: number) => steps.slice(i + 1).some((s) => s.op === "summarize" && Object.values(s.set).some((e) => new RegExp(`\\b(?:sum|mean)\\(.*(?<![\\w])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).test(e)));
  return steps.map((s, i) => (s.op === "derive" || s.op === "summarize" ? { ...s, set: Object.fromEntries(Object.entries(s.set).map(([k, e]) => [k, s.op === "derive" && later(k, i) ? e : fix(e)])) } : s));
}

/** Group facts nobody used are left out of the finished recipe. */
function trim(steps: Step[]): Step[] {
  const text = JSON.stringify(steps.map((s) => (s.op === "summarize" && s.as === "groups" ? { ...s, set: {} } : s)));
  return steps.map((s) => {
    if (s.op !== "summarize" || s.as !== "groups") return s;
    const set = Object.fromEntries(Object.entries(s.set).filter(([k]) => text.includes(k)));
    return Object.keys(set).length ? { ...s, set } : s;
  });
}

const AGG_WORDS: [RegExp, string][] = [[/total|sum|revenue|spent|spend|amount/i, "sum"], [/av(era)?g|mean|typical/i, "mean"], [/count|number|orders|how_?many|qty|n$/i, "count"], [/max|highest|latest|last|top|most/i, "max"], [/min|lowest|earliest|first|least/i, "min"], [/median/i, "median"]];

const bare = (e: string) => e.replace(/^`([\s\S]*)`$/, "$1");
/** The steps for a report made of rows of `view`. */
function rowSteps(p: RowPlan, view: View, want: Report, format: Format): Step[] {
  const steps: Step[] = [];
  const first = (s: Step) => (steps.length === 0 && !view.steps.length && view.from ? { ...s, from: view.from } : s) as Step;
  const put = (s: Step) => steps.push(first(s));
  if (p.where) put({ op: "filter", where: p.where });
  let back: string[] | undefined;
  if (p.best) {
    const natural = p.sort === undefined;
    if (natural) put({ op: "derive", set: { original_order: "row_number()" }, ...(p.best.byGroup ? { as: "numbered" } : {}) });
    if (p.best.byGroup) {
      put({ op: "summarize", by: p.best.by.map(bare), set: { group_order: "min(original_order)" }, as: "group_places" });
      put({ op: "join", from: "numbered", with: "group_places", on: p.best.by.map(bare), kind: "inner" });
    }
    put({ op: "sort", by: [p.best.sort] });
    put(p.best.n ? { op: "limit", n: p.best.n, by: p.best.by } : { op: "dedupe", by: p.best.by, keep: "first" });
    if (natural) back = [p.best.byGroup ? "group_order" : "original_order"];
  }
  return [...steps, ...finish(p, want, format, new Set(view.table.columns), back, steps.length === 0 && !view.steps.length ? view.from : undefined)];
}

/** Sorting, working out and naming the report's columns. */
function finish(p: RowPlan, want: Report, format: Format, existing: Set<string>, back?: string[], from?: string): Step[] {
  const steps: Step[] = [];
  const typed = (expr: string, j: number) => {
    if (format !== "json") return expr;
    const t = typeof want.values[j].find((v) => v !== null);
    if (t === "number" && !/^(num|round|floor|ceil|sum|count|mean|len|year|month|day|days_between|-?\d)/.test(expr) && !/[+*/-]/.test(expr)) return `num(${expr})`;
    return expr;
  };
  const cols = p.columns.map((c, j) => ({ ...c, expr: typed(c.expr, j) }));
  const changed = cols.filter((c) => c.expr !== printName(c.name));
  // Writing over a column another formula still reads would change that formula.
  const clash = changed.some((c) => existing.has(c.name) && (cols.some((o) => o !== c && o.expr.includes(printName(c.name))) || p.sort?.some((s) => s.includes(printName(c.name)) && !s.startsWith("\u0000"))));
  const temp = (name: string) => (clash ? `new ${name}` : name);
  const sortBy = (p.sort?.length ? p.sort : back)?.map((s) => {
    const m = /^\u0000(\d+)( desc)?$/.exec(s);
    if (!m) return s;
    const j = Number(m[1]);
    const name = printName(changed.includes(cols[j]) ? temp(cols[j].name) : cols[j].name);
    return (want.keys[j].some((k) => k.startsWith("#")) ? `num(${name})` : name) + (m[2] ?? "");
  });
  const put = (s: Step) => steps.push(steps.length === 0 && from ? ({ ...s, from } as Step) : s);
  if (changed.length) put({ op: "derive", set: Object.fromEntries(changed.map((c) => [temp(c.name), c.expr])) });
  if (sortBy?.length) put({ op: "sort", by: sortBy });
  if (p.limit) put({ op: "limit", n: p.limit });
  if (clash) {
    put({ op: "select", columns: cols.map((c) => (changed.includes(c) ? temp(c.name) : c.name)) });
    put({ op: "rename", map: Object.fromEntries(changed.map((c) => [temp(c.name), c.name])) });
  } else if (p.distinct) put({ op: "select", columns: cols.map((c) => c.name) });
  if (p.distinct) put({ op: "dedupe" });
  if (!steps.length && from) put({ op: "select", columns: cols.map((c) => c.name) });
  return steps;
}

type GroupPlan = { steps: (format: Format) => Step[]; cost: number; anyOrder: boolean };
type Agg = { expr: string; fn: string; of: string; cost: number; run: (rows: number[]) => Json };

/** Explains a report with one row per group, such as totals by month. */
function explainGroups(want: Report, view: View, raw: Feature[], all: Feature[], hint: Hint, deadline: number, best: number, quick = false, wheres?: Set<string>): GroupPlan[] {
  const n = view.table.rows.length;
  const out: GroupPlan[] = [];
  const sets = new Map<Feature, Set<string>>();
  const setOf = (f: Feature) => sets.get(f) ?? (sets.set(f, new Set(f.keys)), sets.get(f)!);
  const copies = want.columns.map((name, j) =>
    all
      .filter((f) => want.keys[j].every((k) => setOf(f).has(k)) && setOf(f).size < n + (n < 4 ? 1 : 0))
      .sort((a, b) => a.cost + 2 * nameBonus(name, a.column) - b.cost - 2 * nameBonus(name, b.column))
      .slice(0, 3),
  );
  const can = want.columns.map((_, j) => j).filter((j) => copies[j].length);
  const subsets: number[][] = [];
  const grow = (at: number, acc: number[]) => {
    if (at === can.length) return void subsets.push(acc);
    if (acc.length < 4) grow(at + 1, [...acc, can[at]]);
    grow(at + 1, acc);
  };
  if (can.length <= 7) grow(0, []);
  else subsets.push(can.slice(0, 4), []);
  const unique = (js: number[]) => new Set(Array.from({ length: want.rows }, (_, i) => js.map((j) => want.keys[j][i]).join("\u0001"))).size === want.rows;
  const keySets = subsets.filter((s) => s.length < want.columns.length + (want.columns.length === 1 ? 1 : 0) && (s.length ? unique(s) : want.rows === 1));
  // Names, months and categories make groups; an amount that happens to appear in the file rarely does.
  const keyish = (s: number[]) => s.reduce((t, j) => t + copies[j][0].cost + nameBonus(want.columns[j], copies[j][0].column) + (copies[j][0].nums && !/id|code|no|year|number/i.test(copies[j][0].column ?? copies[j][0].expr) ? 3 : 0), 0) - 1.2 * s.filter((j) => !copies[j][0].nums).length * 1.5;
  keySets.sort((a, b) => keyish(a) - keyish(b));

  // What can be added up.
  const nums = raw.filter((f) => f.nums);
  const items: { expr: string; values: (number | null)[]; cost: number; column?: string }[] = nums.map((f) => ({ expr: f.column ? `num(${f.expr})` : f.expr, values: f.nums!, cost: f.cost, column: f.column }));
  const two = nums.filter((f) => f.column).slice(0, 8);
  const zip = (a: Feature, b: Feature, g: (x: number, y: number) => number) => a.nums!.map((x, i) => (x === null || b.nums![i] === null ? null : g(x, b.nums![i]!)));
  for (let a = 0; a < two.length; a++)
    for (let b = 0; b < two.length; b++) {
      if (a === b) continue;
      if (a < b) {
        const product = zip(two[a], two[b], (x, y) => x * y);
        items.push({ expr: `${two[a].expr} * ${two[b].expr}`, values: product, cost: 2.4 });
        for (const c of two) {
          if (c === two[a] || c === two[b]) continue;
          items.push({ expr: `${two[a].expr} * ${two[b].expr} * (1 - ${c.expr} / 100)`, values: product.map((x, i) => (x === null || c.nums![i] === null ? null : x * (1 - c.nums![i]! / 100))), cost: 4.4 });
          items.push({ expr: `${two[a].expr} * ${two[b].expr} * (1 - ${c.expr})`, values: product.map((x, i) => (x === null || c.nums![i] === null ? null : x * (1 - c.nums![i]!))), cost: 4.4 });
        }
        for (const [x, y] of [[two[a], two[b]], [two[b], two[a]]]) for (const [sign, s] of [["+", 1], ["-", -1]] as const) items.push({ expr: `${x.expr} * (1 ${sign} ${y.expr} / 100)`, values: zip(x, y, (p, q) => p * (1 + (s * q) / 100)), cost: 3.2 });
        items.push({ expr: `${two[a].expr} + ${two[b].expr}`, values: zip(two[a], two[b], (x, y) => x + y), cost: 2.8 });
      }
      items.push({ expr: `${two[a].expr} - ${two[b].expr}`, values: zip(two[a], two[b], (x, y) => x - y), cost: 2.6 });
    }
  // Profit: how many, times what each one brings in less what it costs.
  const few = two.filter((f) => !isCode(f)).slice(0, 6);
  for (const a of few)
    for (const b of few)
      for (const c of few)
        if (a !== b && b !== c && a !== c) items.push({ expr: `${a.expr} * (${b.expr} - ${c.expr})`, values: a.nums!.map((x, i) => (x === null || b.nums![i] === null || c.nums![i] === null ? null : x * (b.nums![i]! - c.nums![i]!))), cost: 3.3 });
  const days = raw.filter((f) => f.days && f.column).slice(0, 4);
  for (const a of days) for (const b of days) if (a !== b) items.push({ expr: `days_between(${a.expr}, ${b.expr})`, values: a.days!.map((x, i) => (x === null || b.days![i] === null ? null : b.days![i]! - x)), cost: 2.8 });
  for (const g of clockGaps(raw)) items.unshift({ expr: g.expr.replaceAll("minutes_between", "hours_between"), values: g.minutes.map((x) => (x === null ? null : x / 60)), cost: 2.6 }, { expr: g.expr, values: g.minutes, cost: 2.7 });
  const some = (rows: number[], v: (number | null)[]) => rows.map((i) => v[i]).filter((x): x is number => x !== null);
  const aggs: Agg[] = [{ expr: "count()", fn: "count", of: "", cost: 1.2, run: (rows) => rows.length }];
  for (const it of items.sort((a, b) => a.cost - b.cost).slice(0, 120)) {
    const c = it.cost;
    const add = (fn: string, extra: number, run: (xs: number[]) => Json) => aggs.push({ expr: `${fn}(${it.expr})`, fn, of: it.column ?? it.expr, cost: c + extra, run: (rows) => run(some(rows, it.values)) });
    aggs.push({ expr: `sum(${it.expr})`, fn: "sum", of: it.column ?? it.expr, cost: c + 0.5, run: (rows) => {
      let t = 0;
      for (const i of rows) t += it.values[i] ?? 0;
      return t;
    } });
    add("mean", 0.7, (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null));
    if (it.column || /^(days|hours|minutes)|^\S+ [-*] \S+$/.test(it.expr)) {
      add("max", 0.7, (xs) => (xs.length ? xs.reduce((a, b) => (b > a ? b : a)) : null));
      add("min", 0.8, (xs) => (xs.length ? xs.reduce((a, b) => (b < a ? b : a)) : null));
      add("median", 1.4, (xs) => {
        const s = xs.sort((a, b) => a - b);
        const k = s.length >> 1;
        return s.length ? (s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2) : null;
      });
    }
  }
  for (const f of raw) {
    if (!f.column) continue;
    const e = f.expr;
    aggs.push({ expr: `count_distinct(${e})`, fn: "count_distinct", of: f.column, cost: hint.text && !DIFFERENT.test(hint.text) ? 3.4 : 2.2, run: (rows) => new Set(rows.map((i) => f.keys[i])).size });
    if (f.keys.includes("")) aggs.push({ expr: `sum(if(is_empty(${e}), 0, 1))`, fn: "count", of: f.column, cost: 3, run: (rows) => rows.filter((i) => f.keys[i] !== "").length });
    if (f.nums) {
      if (view.steps.at(-1)?.op === "sort") aggs.push({ expr: `first(${e})`, fn: "first", of: f.column, cost: 2.4, run: (rows) => f.values[rows[0]] ?? null });
      continue;
    }
    if (f.days && !f.values.some((v) => typeof v === "string" && v.includes("/"))) {
      const pick = (rows: number[], up: boolean) => rows.map((i) => f.values[i]).filter((v): v is string => typeof v === "string" && v !== "").reduce<string | null>((a, b) => (a === null || (up ? b > a : b < a) ? b : a), null);
      aggs.push({ expr: `max(${e})`, fn: "max", of: f.column, cost: 1.7, run: (rows) => pick(rows, true) }, { expr: `min(${e})`, fn: "min", of: f.column, cost: 1.8, run: (rows) => pick(rows, false) });
    }
    aggs.push({ expr: `first(${e})`, fn: "first", of: f.column, cost: 2.4, run: (rows) => f.values[rows[0]] ?? null }, { expr: `last(${e})`, fn: "last", of: f.column, cost: 2.6, run: (rows) => f.values[rows.at(-1)!] ?? null });
    for (const sep of [", ", ",", "; ", " "]) {
      aggs.push({ expr: `join(list(${e}), '${sep}')`, fn: "list", of: f.column, cost: 2.4 + (sep === ", " ? 0 : 0.3), run: (rows) => rows.map((i) => String(f.values[i] ?? "")).join(sep) });
    }
  }
  // Conditions worth trying before grouping: nothing here depends on the answer.
  const whole = { n, classOf: new Int32Array(n).fill(-1), need: [] as number[], distinct: true };
  let conditions: Atom[] | undefined;
  const allConditions = () => {
    if (conditions) return conditions;
    const list = atomsFor([...raw, ...all.filter((f) => /^(month_key|year|weekday|month)\(/.test(f.expr))], whole, hint);
    // How late, how long: a limit on the time between two columns.
    const gaps = pairFeatures(raw).filter((f) => /^\(?(days|minutes)_between/.test(f.expr));
    for (const f of [...raw.filter((x) => x.nums && x.column && !isCode(x)), ...gaps]) {
      const vs = [...new Set(f.nums!.filter((x): x is number => x !== null))].sort((a, b) => a - b);
      const marks = new Set<number>([0, ...hint.numbers, ...(vs.length <= 25 ? vs : [])]);
      for (let i = 1; i < vs.length && vs.length <= 60; i++) {
        const e = 10 ** Math.floor(Math.log10(Math.max(1e-6, vs[i] - vs[i - 1] || 1)));
        marks.add(Number((Math.floor(vs[i] / e) * e).toPrecision(10)));
      }
      for (const t of marks)
        for (const op of [">", ">=", "<", "<="] as const) {
          const bits = new Uint32Array((n + 31) >> 5);
          let on = 0;
          f.nums!.forEach((x, i) => {
            if (x !== null && (op === ">" ? x > t : op === ">=" ? x >= t : op === "<" ? x < t : x <= t)) (bits[i >> 5] |= 1 << (i & 31)), on++;
          });
          if (on && on < n) list.push({ expr: `${f.column ? `num(${f.expr})` : f.expr} ${op} ${t}`, bits, cost: 3.2 + 0.4 * String(t).replace(/0+$|\./g, "").length + (hint.numbers.has(t) ? -1.5 : 0) + (op.length > 1 ? 0.1 : 0), uses: f.expr });
        }
    }
    return (conditions = list.sort((a, b) => a.cost - b.cost).slice(0, 900));
  };

  const group = (keys: Feature[], keep?: (i: number) => unknown) => {
    const ids = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      if (keep && !keep(i)) continue;
      const k = keys.map((f) => f.keys[i]).join("\u0001");
      const g = ids.get(k);
      if (g) g.push(i);
      else ids.set(k, [i]);
    }
    return ids;
  };
  /** The groups with only the rows a condition keeps, worked out for a group when it is first looked at. */
  const narrowed = (groups: Map<string, number[]>, bits: Uint32Array) => {
    const done = new Map<string, number[]>();
    const get = (k: string) => {
      let rows = done.get(k);
      if (!rows) done.set(k, (rows = (groups.get(k) ?? []).filter((i) => has(bits, i))));
      return rows;
    };
    return { get };
  };
  const wordFor = (name: string) => AGG_WORDS.find(([re]) => re.test(name))?.[1];
  // The biggest of something is always asked for by name; a count that happens to equal it isn't.
  const extremes = !hint.text || /\b(most|max\w*|min\w*|median|typical|middle|\w{3,}est|best|worst|last|first|least|top|peak|since|until|from|up to)\b/i.test(hint.text);
  const aggCost = (a: Agg, name: string) => a.cost + (wordFor(name) === a.fn ? -0.6 : !extremes && /^(max|min|median)$/.test(a.fn) ? 1.2 : 0) + nameBonus(name, a.of) * 0.7;

  /** "18 an hour, 24 for nights", "3 for a win and 1 for a draw": a rate for each kind of row, added up. */
  const kinds = [
    ...raw.filter((f) => f.column && !f.nums && !f.days && new Set(f.keys).size > 1 && new Set(f.keys).size < 6 && !f.keys.includes("")).map((f) => ({ keys: f.keys, cost: f.cost, show: (ks: string[], cs: number[]) => choice(f, ks, cs) })),
    ...nums.filter((f) => f.column).slice(0, 7).flatMap((a, x) => nums.filter((f) => f.column).slice(x + 1, 7).map((b) => ({
      keys: a.nums!.map((v, i) => (v === null || b.nums![i] === null ? "" : v > b.nums![i]! ? ">" : v < b.nums![i]! ? "<" : "==")),
      cost: 2,
      show: (ks: string[], cs: number[]) => { const order = [">", "==", "<"].filter((k) => ks.includes(k)); const c = (k: string) => cs[ks.indexOf(k)]; return order.slice(0, -1).map((k) => `if(num(${a.expr}) ${k} num(${b.expr}), ${c(k)}, `).join("") + c(order.at(-1)!) + ")".repeat(order.length - 1); },
    }))),
  ];
  // "5%, or 8% on deals over 20000": a rate for the rows on each side of a number.
  for (const f of nums.filter((x) => x.column).slice(0, 7))
    for (const [t, ops] of hint.limits ?? []) {
      const op = ops.has(">=") ? ">=" : ">";
      const keys = f.nums!.map((x) => (x === null ? "" : (op === ">=" ? x >= t : x > t) ? "1" : "0"));
      if (new Set(keys).size === 2 && !keys.includes("")) kinds.push({ keys, cost: 1.8, show: (ks, cs) => `if(num(${f.expr}) ${op} ${t}, ${cs[ks.indexOf("1")]}, ${cs[ks.indexOf("0")]})` });
    }
  // "Tuesdays at half price", "double at weekends".
  for (const f of raw.filter((x) => x.days && x.column).slice(0, 3)) {
    const at = (d: number) => ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][(((d + 3) % 7) + 7) % 7];
    const tests: [string, (d: number) => boolean][] = [...hint.text.matchAll(/\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?\b/gi)].map((m) => { const name = `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()}day`; return [`weekday(${f.expr}) == '${name}'`, (d: number) => at(d) === name]; });
    if (/\bweekends?\b/i.test(hint.text)) tests.push([`is_weekend(${f.expr})`, (d) => /^S/.test(at(d))]);
    for (const [e, g] of tests) {
      const keys = f.days!.map((d) => (d === null ? "" : g(d) ? "1" : "0"));
      if (new Set(keys).size === 2 && !keys.includes("")) kinds.push({ keys, cost: 1.4, show: (ks, cs) => `if(${e}, ${cs[ks.indexOf("1")]}, ${cs[ks.indexOf("0")]})` });
    }
  }
  const byKind = (groups: Map<string, number[]>, wantKey: string[], j: number, D: number) => {
    const y = want.keys[j].map((k) => (k.startsWith("#") ? Number(k.slice(1)) : NaN));
    if (y.some(Number.isNaN) || new Set(y).size < 2) return [];
    const found: { agg: Agg; cost: number }[] = [];
    for (const f of kinds) {
      if (f.keys.includes("")) continue;
      const ks = [...new Set(f.keys)];
      if (ks.length < 2 || want.rows < ks.length) continue;
      // "Weekends cost 3 more": a figure added up, and something extra for some of the rows.
      if (ks.length === 2 && want.rows > 2)
        for (const it of items.slice(0, 8))
          for (const q of ks) {
            const cs = rates([wantKey.map((w) => groups.get(w)!.reduce((s, i) => s + (it.values[i] ?? 0), 0)), wantKey.map((w) => groups.get(w)!.filter((i) => f.keys[i] === q).length)], y, 0.5 * 10 ** -D + 1e-9);
            if (!cs || !cs[1] || (cs[0] !== 1 && !spoken(cs[0], hint.numbers)) || !spoken(cs[1], hint.numbers)) continue;
            const cost = 2.4 + f.cost + it.cost;
            const e = it.expr;
            found.push({ cost, agg: { expr: `sum(${cs[0] === 1 ? e : `(${e}) * ${cs[0]}`} + ${f.show(ks, ks.map((k) => (k === q ? cs[1] : 0)))})`, fn: "sum", of: "", cost, run: (rows) => rows.reduce((s, i) => s + cs[0] * (it.values[i] ?? 0) + (f.keys[i] === q ? cs[1] : 0), 0) } });
          }
      for (const it of [undefined, ...items.slice(0, 14)]) {
        const part = ks.map((k) => wantKey.map((w) => groups.get(w)!.reduce((s, i) => s + (f.keys[i] === k ? (it ? (it.values[i] ?? 0) : 1) : 0), 0)));
        const cs = rates(part, y, 0.5 * 10 ** -D + 1e-9);
        if (!cs || cs.some((c) => weight(c) > (spoken(c, hint.numbers) ? 5 : 2)) || new Set(cs).size < 2) continue;
        // As many rates as figures always fit; then only rates the sentence gives, or plain adding and taking off, will do.
        if (want.rows === ks.length && !cs.every((c) => Math.abs(c) === 1 || c === 0 || spoken(c, hint.numbers))) continue;
        const cost = 2 + f.cost + (it?.cost ?? 0.6) + cs.reduce((s, c) => s + (c === 0 || spoken(c, hint.numbers) ? 0.3 : 0.9 + 0.5 * weight(c)), 0);
        const expr = `sum(${it ? `${/ [-+] /.test(it.expr) ? `(${it.expr})` : it.expr} * ` : ""}${f.show(ks, cs)})`;
        found.push({ cost, agg: { expr, fn: "sum", of: "", cost, run: (rows) => rows.reduce((s, i) => s + cs[ks.indexOf(f.keys[i])] * (it ? (it.values[i] ?? 0) : 1), 0) } });
      }
    }
    return found;
  };

  // Plain groupings first, all of them; only then groupings of some of the rows.
  const later: { bar: number; run: () => void; after: () => void }[] = [];
  const cheapestPlan = () => out.reduce((s, o) => Math.min(s, o.cost), Infinity);
  for (const js of keySets) {
    if (Date.now() > deadline) break;
    const rest = want.columns.map((_, j) => j).filter((j) => !js.includes(j));
    const choices = js.map((j) => copies[j]);
    const combos: Feature[][] = [];
    const mix = (d: number, acc: Feature[]) => (d === choices.length ? void combos.push(acc) : choices[d].forEach((f) => acc.includes(f) || mix(d + 1, [...acc, f])));
    mix(0, []);
    for (const keys of combos.slice(0, 9)) {
      if (Date.now() > deadline) break;
      const keyCost = keys.reduce((s, f, d) => s + f.cost + nameBonus(want.columns[js[d]], f.column), 0) + 2;
      if (keyCost > best + 1 || (out.length && keyCost > Math.min(...out.map((o) => o.cost)) + 2)) continue;
      const wantKey = Array.from({ length: want.rows }, (_, i) => js.map((j) => want.keys[j][i]).join("\u0001"));
      const digitsOf = (j: number) => Math.min(6, Math.max(0, ...want.values[j].map((v) => /\.(\d+)$/.exec(String(v ?? ""))?.[1].length ?? 0)));
      const whole = group(keys);
      // The smallest groups first: most wrong ideas fail on the first one, after a few rows.
      const bySize = Array.from({ length: want.rows }, (_, i) => i).sort((a, b) => (whole.get(wantKey[a])?.length ?? 0) - (whole.get(wantKey[b])?.length ?? 0));
      const digits = want.columns.map((_, j) => digitsOf(j));
      const matches = (a: Agg, groups: { get(k: string): number[] | undefined }, j: number): 0 | 1 | 2 => {
        let exact = true;
        const D = digits[j];
        for (const i of bySize) {
          const rows = groups.get(wantKey[i]);
          if (!rows) return 0;
          const v = a.run(rows);
          const k = want.keys[j][i];
          if (k === UNSURE || cellKey(v) === k) continue;
          if (typeof v === "number" && k.startsWith("#") && roundTo(v, D) === Number(k.slice(1))) exact = false;
          else return 0;
        }
        return exact ? 2 : 1;
      };
      const both: Atom[] = [];
      const attempt = (where: Atom | undefined, sure = false) => {
        const groups = where ? group(keys, (i) => has(where.bits, i)) : whole;
        if (!wantKey.every((k) => groups.has(k))) return false;
        const direct = new Map<number, Agg[]>();
        for (const j of rest) direct.set(j, aggs.filter((a) => !(a.fn === "count_distinct" && keys.some((k) => k.column === a.of)) && matches(a, groups, j)).sort((a, b) => aggCost(a, want.columns[j]) - aggCost(b, want.columns[j])).slice(0, 2));
        const open = rest.filter((j) => !direct.get(j)!.length);
        if (where && !sure && open.length === rest.length && rest.length) return false;
        // A table with one row per group, holding whatever might explain the report.
        const order = [...groups.keys()];
        const names = new Map<string, string>();
        const local: Feature[] = [];
        js.forEach((j, d) => local.push(feature(printName(want.columns[j]), order.map((k) => keys[d].values[groups.get(k)![0]]), 1, want.columns[j])));
        const addAgg = (a: Agg, cost: number) => {
          if (names.has(a.expr)) return local.find((f) => f.expr === names.get(a.expr))!;
          const id = `zq${names.size + 1}_`;
          names.set(a.expr, id);
          const f = feature(id, order.map((k) => a.run(groups.get(k)!)), cost, id);
          local.push(f);
          return f;
        };
        for (const j of rest) for (const a of direct.get(j)!) addAgg(a, aggCost(a, want.columns[j]));
        // Some figures are plain totals, and the rest may simply be worked out from those.
        let early = false;
        const emit = (found: RowPlan[]) => {
          for (const p of found) out.push({ cost: keyCost + p.cost + (where?.cost ?? 0), anyOrder: !!p.anyOrder, steps: (format) => groupSteps(p, view, want, format, js, keys, names, where?.expr) });
          return found.length > 0;
        };
        if (open.length && open.length < rest.length) early = emit(explainRows(want, [...local], order.length, { hint, forced: new Map(js.map((j, d) => [j, local[d]])), grouped: true, keep: 8, deadline, quick: true }).filter((p) => p.cost < want.columns.length * 4 && !open.some((j) => /\bif\(|running_total|previous\(/.test(p.columns[j].expr) || [...p.columns[j].expr.matchAll(/round\(.*[*\/] (\d+(?:\.\d+)?)/g)].some((m) => ![100, 60, 1000, 24].includes(Number(m[1])) && !hint.numbers.has(Number(m[1]))))));
        // "How many of those are high priority": a figure the sentence ties to a value may match a plain count by luck.
        const spoken = (hint.values?.size && rest.length > 1) || want.rows === 1 ? rest.filter((j) => !direct.get(j)!.some((a) => nameBonus(want.columns[j], a.of) < 0 || a.cost < 1.3)) : rest.filter((j) => open.includes(j) || (direct.get(j)!.every((a) => aggCost(a, want.columns[j]) > 2.7)));
        // "dearest_unsold": the name itself says which rows, even when the dearest of all happens to be one of them.
        const blankOf = (j: number) => { const m = /(?:^|[^a-z])un([a-z]{3,})/i.exec(want.columns[j])?.[1].toLowerCase(); return m ? raw.find((f) => f.column && f.keys.includes("") && f.column.toLowerCase().startsWith(m)) : undefined; };
        const look = early ? spoken.filter((j) => !open.includes(j)) : [...new Set([...spoken, ...(where ? [] : rest.filter(blankOf))])];
        if (look.length) {
          // Totals of only some rows, one column at a time: "paid", "late".
          const still: number[] = [];
          const chosen = new Map<string, Atom>();
          const picks = aggs.filter((a) => /^(max|min|mean)$/.test(a.fn) && a.cost < 2).sort((a, b) => a.cost - b.cost).slice(0, 12);
          const heavy = aggs.filter((a) => a.fn === "sum" && a.cost < 3.3 && !/ - | \+ /.test(a.expr)).slice(0, 10).map((a) => ({ a, all: wantKey.map((k) => a.run(groups.get(k)!) as number) }));
          let common: Atom[] | undefined;
          for (const j of look) {
            const hits: { agg: Agg; cost: number; cond?: Atom }[] = [];
            const asked = norm(want.columns[j]);
            const blank = where ? undefined : blankOf(j);
            const D = digitsOf(j);
            // Only a column of figures up to 100 can be a percentage, and only an open one is worth the time.
            const shown = want.keys[j].filter((k) => k !== UNSURE).map((k) => (k.startsWith("#") ? Number(k.slice(1)) : NaN));
            const share = !open.includes(j) || new Set(shown).size < 2 || !shown.every((x) => x >= 0 && x <= 100) ? 0 : shown.every((x) => x <= 1) ? 1 : 100;
            if (Date.now() < deadline && (!where || where.cost < 4 || sure))
              for (const c of allConditions()) {
                if (c.cost > 5 || hits.length > 24) break;
                if (where && c.uses === where.uses && !(/ != /.test(where.expr) && / == /.test(c.expr))) continue;
                const part = narrowed(groups, c.bits);
                const literal = norm(/'([^']*)'/.exec(c.expr)?.[1] ?? "");
                const named = (literal.length > 1 && (literal.includes(asked) || asked.includes(literal)) ? -2 : asked.length > 2 && norm(c.expr).includes(asked.slice(0, 12)) ? -1.5 : 0) + (c.said ? -1 : 0) + (blank && c.expr === `is_empty(${blank.expr})` ? -3 : 0);
                // "Money out": the same total with its sign turned round.
                for (const a of aggs) {
                  if (a.fn !== "sum" || a.cost > 2) continue;
                  if (!want.keys[j].some((k) => k !== "#0")) break;
                  if (!bySize.every((i) => { const v = a.run(part.get(wantKey[i])); return typeof v === "number" && cellKey(roundTo(-v, D)) === want.keys[j][i]; })) continue;
                  hits.push({ agg: { expr: `sum(if(${c.expr}, 0 - ${a.expr.slice(4, -1)}, 0))`, fn: "sum", of: a.of, cost: a.cost + c.cost, run: (rows) => roundTo(-(a.run(rows.filter((i) => has(c.bits, i))) as number), 10) }, cost: a.cost + c.cost + 0.9 + named });
                  break;
                }
                for (const a of aggs) {
                  if (a.fn !== "count" && a.fn !== "sum") continue;
                  if (a.expr.includes("is_empty") || a.cost > 3.2) continue;
                  if (!matches(a, part, j)) continue;
                  const body = a.fn === "count" ? "1" : a.expr.slice(4, -1);
                  hits.push({ agg: { expr: `sum(if(${c.expr}, ${body}, 0))`, fn: "sum", of: a.of, cost: a.cost + c.cost, run: (rows) => a.run(rows.filter((i) => has(c.bits, i))) }, cost: a.cost + c.cost + 0.5 + named - (a.fn === "count" && /\b(how many|number of)\b/i.test(hint.text) ? 1 : 0), cond: c });
                  break;
                }
                // "The dearest thing still unsold."
                if ((open.includes(j) || (blank && c.uses === blank.expr)) && c.cost < 4)
                  for (const a of picks) {
                    if (!matches(a, part, j) || !wantKey.every((k) => part.get(k).length)) continue;
                    hits.push({ agg: { expr: `${a.fn}(if(${c.expr}, ${a.expr.slice(a.fn.length + 1, -1)}, null))`, fn: a.fn, of: a.of, cost: a.cost + c.cost, run: (rows) => a.run(rows.filter((i) => has(c.bits, i))) }, cost: a.cost + c.cost + 0.9 + named });
                    break;
                  }
                // The share of a group's amount that meets a condition.
                if (c.cost < 4 && share)
                  for (const { a, all } of heavy) {
                    if (!bySize.every((i) => want.keys[j][i] === UNSURE || (all[i] !== 0 && want.keys[j][i] === cellKey(roundTo((share * (a.run(part.get(wantKey[i])) as number)) / all[i], D))))) continue;
                    hits.push({ agg: { expr: `round(sum(if(${c.expr}, ${a.expr.slice(4, -1)}, 0)) / ${a.expr}${share === 100 ? " * 100" : ""}, ${D})`, fn: "mean", of: "", cost: 3.4 + c.cost, run: (rows) => roundTo((share * (a.run(rows.filter((i) => has(c.bits, i))) as number)) / ((a.run(rows) as number) || NaN), D) }, cost: 1.6 + a.cost * 0.5 + c.cost + named });
                  }
                // The share of a group's rows that meet a condition.
                for (const scale of [100, 1]) {
                  const rate = (rows: number[]) => (scale * rows.filter((i) => has(c.bits, i)).length) / rows.length;
                  if (!bySize.every((i) => want.keys[j][i] === UNSURE || want.keys[j][i] === cellKey(roundTo((scale * part.get(wantKey[i]).length) / groups.get(wantKey[i])!.length, D)))) continue;
                  hits.push({ agg: { expr: `round(mean(if(${c.expr}, ${scale}, 0)), ${D})`, fn: "mean", of: "", cost: 3 + c.cost, run: (rows) => roundTo(rate(rows), D) }, cost: 2 + c.cost + named });
                }
              }
            if (open.includes(j)) common = (common ?? hits.map((h) => h.cond)).filter((c): c is Atom => !!c && hits.some((h) => h.cond === c));
            if (!hits.length && open.includes(j)) hits.push(...byKind(groups, wantKey, j, D));
            // First half and second half: what one column counts, the next leaves out.
            for (const h of hits) {
              const turned = h.cond && / (<=|>=|<|>) /.test(h.cond.expr) ? h.cond.expr.replace(/ (<=|>=|<|>) /, (_, o: string) => ` ${({ "<=": ">", ">=": "<", "<": ">=", ">": "<=" } as Record<string, string>)[o]} `) : undefined;
              if (turned && chosen.has(turned)) h.cost -= 1;
            }
            // No row sits exactly on the limit, so "over 45" and "45 and over" look the same here: take the one that leaves no gap.
            for (const h of [...hits])
              for (const c of chosen.values()) {
                const m = /^(.+) (<=|>=|<|>) (\S+)$/.exec(c.expr);
                if (!m || !h.cond || h.cond.expr === c.expr || !h.agg.expr.includes(h.cond.expr) || h.cond.uses !== c.uses) continue;
                const rest = `${m[1]} ${({ "<=": ">", ">=": "<", "<": ">=", ">": "<=" } as Record<string, string>)[m[2]]} ${m[3]}`;
                if (rest === h.cond.expr || !Array.from({ length: n }, (_, i) => i).every((i) => has(h.cond!.bits, i) !== has(c.bits, i))) continue;
                const have = hits.find((x) => x.cond?.expr === rest);
                if (have) have.cost = Math.min(have.cost, h.cost - 1);
                else hits.push({ agg: { ...h.agg, expr: h.agg.expr.replace(h.cond.expr, rest) }, cost: h.cost - 1, cond: { ...h.cond, expr: rest } });
              }
            for (const h of hits.sort((x, y) => x.cost - y.cost).slice(0, 4)) addAgg(h.agg, h.cost);
            if (hits[0]?.cond) chosen.set(hits[0].cond.expr, hits[0].cond);
            const done = hits.length > 0;
            if (!done && open.includes(j)) still.push(j);
          }
          // One condition behind every figure may as well have picked the rows: then a group with none is left out.
          if (common?.length && open.length) for (const c of common.slice(0, 2)) both.push(where ? { expr: `${where.expr} and ${c.expr}`, bits: where.bits.map((x, i) => x & c.bits[i]), cost: where.cost + c.cost + 0.8, uses: where.uses } : c);
          if (still.length) for (const a of aggs.filter((x) => x.cost < 3.2 && x.fn !== "list").slice(0, 40)) addAgg(a, a.cost + 0.4);
        }
        // Bands are listed from the lowest up, whatever their names sort like.
        keys.forEach((f) => {
          const of = /^if\((.+?) <=? /.exec(f.expr)?.[1];
          const low = of && aggs.find((a) => a.expr === `min(${of})`);
          if (low) addAgg(low, 1.4).order = true;
        });
        // Weekdays go Monday to Sunday and months January to December, not A to Z.
        for (const f of keys) {
          const day = /^weekday\((.+)\)$/.exec(f.expr)?.[1] ?? /^format_date\((.+), 'D{3,4}'\)$/.exec(f.expr)?.[1];
          const mon = /^format_date\((.+), 'M{3,4}'\)$/.exec(f.expr)?.[1];
          const of = raw.find((x) => x.days && x.expr === (day ?? mon));
          if (!of) continue;
          const at = (i: number) => { const d = of.days![i]; return d === null ? null : day ? (((d + 3) % 7) + 7) % 7 : new Date(d * 864e5).getUTCMonth() + 1; };
          addAgg({ expr: day ? `min(days_between(week_start(${of.expr}), ${of.expr}))` : `min(month(${of.expr}))`, fn: "min", of: of.column ?? "", cost: 1.2, run: (rows) => at(rows[0]) }, 1.2);
        }
        // Groups left out of the report may depend on a count or a total.
        if (order.length > want.rows) for (const a of aggs.filter((x) => x.cost < 2.4 && x.fn !== "list" && x.fn !== "first" && x.fn !== "last").slice(0, 16)) addAgg(a, a.cost + 0.5);
        const forced = new Map(js.map((j, d) => [j, local[d]]));
        const plans = explainRows(want, [...local, ...derived(local.slice(0, js.length), 20).filter((f) => f.cost < 2.4), ...(open.length && order.length === want.rows && want.rows > 2 ? alongRows(local.slice(js.length, js.length + 14)).map((f) => { const base = local.find((l) => l.column?.startsWith("zq") && f.expr.includes(l.column)); return base ? Object.assign(Object.create(f) as Feature, { cost: f.cost + Math.max(0, base.cost - 1) }) : f; }) : [])], order.length, { hint, forced, grouped: true, keep: 14, deadline, quick, filterFeatures: local });
        for (const p of plans) {
          const cost = keyCost + p.cost + (where?.cost ?? 0);
          out.push({
            cost,
            anyOrder: !!p.anyOrder,
            steps: (format) => groupSteps(p, view, want, format, js, keys, names, where?.expr),
          });
        }
        return plans.length > 0 || early;
      };
      const plainFit = attempt(undefined);
      // "Only closed tickets count" can leave every figure as it was, yet matter next month.
      if (plainFit && rest.length)
        for (const c of allConditions().filter((x) => x.said || /is_empty\(/.test(x.expr)).slice(0, 14)) {
          if (Date.now() > deadline) break;
          const g = narrowed(whole, c.bits);
          if (wantKey.every((k) => g.get(k).length) && rest.every((j) => aggs.some((a) => matches(a, g, j)))) attempt(c);
        }
      // "Still in date": said, though nothing in this file was past it.
      if (plainFit && rest.length && /\b(still|current\w*|in date|valid|upcoming|not expired|past|overdue|expired|so far|future|active)\b/i.test(hint.text))
        for (const f of raw.filter((x) => /^days_until\(/.test(x.expr) && x.nums))
          for (const [op, g] of [[">=", (x: number) => x >= 0], ["<", (x: number) => x < 0]] as const) {
            if (Date.now() > deadline || !f.nums!.every((x) => x !== null && g(x))) continue;
            attempt({ expr: `${f.expr} ${op} 0`, bits: new Uint32Array((n + 31) >> 5).fill(0xffffffff), cost: 1.2, uses: f.expr }, true);
          }
      // A group missing from the report may have had no rows left: "deals won or lost", for someone with only open ones.
      if (plainFit && rest.length && whole.size > want.rows) {
        const wanted = new Set(wantKey);
        let hits = 0;
        // Not the group's own name, and not something nearly every row has to itself.
        const kindly = new Set(raw.filter((f) => f.column && !keys.includes(f) && !f.nums && new Set(f.keys).size <= Math.min(12, n * 0.5)).map((f) => f.expr));
        for (const c of allConditions().filter((x) => kindly.has(x.uses))) {
          if (Date.now() > deadline || hits >= 4) break;
          const g = narrowed(whole, c.bits);
          if (wantKey.every((k) => g.get(k).length) && [...whole.keys()].every((k) => wanted.has(k) || !g.get(k).length) && attempt(c, true)) hits++;
        }
      }
      const bar = keyCost + rest.length * 3 + 2;
      const after = () => {
        const tried = new Set<string>();
        for (const c of both.splice(0).sort((a, b) => a.cost - b.cost).slice(0, 4)) if (!tried.has(c.expr) && Date.now() < deadline) tried.add(c.expr), attempt(c, true);
      };
      if (!rest.length || (plainFit && cheapestPlan() < bar)) {
        after();
        continue;
      }
      later.push({ bar, after, run: () => {
      const list = wheres?.size ? [...allConditions()].sort((a, b) => Number(wheres.has(b.expr)) - Number(wheres.has(a.expr))) : allConditions();
      let hits = 0;
      const probe = rest.find((j) => want.keys[j].some((k) => k.startsWith("#"))) ?? rest[0];
      const probes = aggs.filter((a) => a.cost < 4);
      const figures = want.keys[probe].map((k) => (k.startsWith("#") ? Number(k.slice(1)) : NaN));
      const half = 0.5 * 10 ** -digitsOf(probe) + 1e-9;
      const shares = list.filter((c) => c.cost < 4 && /==|is_empty|> |< /.test(c.expr)).slice(0, 40);
      // "Bees" and "Owls" as headings: a count of the rows with that value.
      const pivots = list.filter((c) => / == '/.test(c.expr) && norm(/'([^']*)'/.exec(c.expr)?.[1] ?? "") === norm(want.columns[probe])).slice(0, 2);
      const good = (bits: Uint32Array) => {
        const g = narrowed(whole, bits);
        if (!g.get(wantKey[bySize[0]]).length) return false;
        for (const c of pivots) {
          const cell = narrowed(whole, bits.map((x, i) => x & c.bits[i]));
          if (want.keys[probe].some((k) => k !== "#0") && probes.some((a) => (a.fn === "count" || a.fn === "sum") && matches(a, cell, probe)) && wantKey.every((k) => g.get(k).length)) return true;
        }
        if (probes.some((a) => matches(a, g, probe))) return wantKey.every((k) => g.get(k).length);
        if (!wantKey.every((k) => g.get(k).length)) return false;
        if (figures.some(Number.isNaN) || figures.length < 2) return false;
        // Minutes shown as hours, or a percentage of the rows that are left.
        const rows = wantKey.map((k) => g.get(k));
        for (const a of probes) {
          if (a.fn !== "sum" && a.fn !== "mean") continue;
          if (bySize.every((i) => { const x = a.run(rows[i]); return typeof x === "number" && (Math.abs(x / 60 - figures[i]) <= half || Math.abs(x / 100 - figures[i]) <= half || Math.abs(x / 1000 - figures[i]) <= half); }) && new Set(figures).size > 1) return true;
        }
        return shares.some((c) => [100, 1].some((scale) => bySize.every((i) => { const r = rows[i]; return roundTo((scale * r.filter((x) => has(c.bits, x)).length) / r.length, digits[probe]) === figures[i]; })) && new Set(figures).size > 1);
      };
      for (const c of list) {
        if (Date.now() > deadline || hits >= 5) break;
        if (good(c.bits) && attempt(c, true)) hits++;
      }
      // "What does each dog owe?" with the cancelled walks left out, though nobody said so.
      if (!hits && rest.length === 1 && hint.text)
        for (const c of list.filter((x) => / [!=]= '/.test(x.expr) && x.cost < 4.5 && raw.some((f) => f.column && !f.nums && !f.days && f.expr === x.uses && new Set(f.keys).size <= 4)).slice(0, 10)) {
          if (Date.now() > deadline || hits >= 2) break;
          const g = narrowed(whole, c.bits);
          if (!wantKey.every((k) => g.get(k).length)) continue;
          if (byKind(new Map(wantKey.map((k) => [k, g.get(k)])), wantKey, rest[0], digits[rest[0]]).length && attempt(c, true)) hits++;
        }
      if (!hits && n <= 400) {
        const few = list.filter((c) => c.cost < 4.6).slice(0, 70);
        outer: for (let a = 0; a < few.length; a++)
          for (let b = a + 1; b < few.length; b++) {
            if (Date.now() > deadline || hits >= 3) break outer;
            if (few[a].uses === few[b].uses && /[!=]= /.test(few[a].expr + few[b].expr)) continue;
            const bits = few[a].bits.map((x, i) => x & few[b].bits[i]);
            if (good(bits) && attempt({ expr: `${few[a].expr} and ${few[b].expr}`, bits, cost: few[a].cost + few[b].cost + 0.8, uses: few[a].uses }, true)) hits++;
          }
      }
      } });
    }
  }
  for (const l of later) {
    if (cheapestPlan() >= l.bar && Date.now() < deadline) l.run();
    l.after();
  }
  return out.sort((a, b) => a.cost - b.cost).slice(0, 30);
}
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function groupSteps(p: RowPlan, view: View, want: Report, format: Format, js: number[], keys: Feature[], names: Map<string, string>, where?: string): Step[] {
  const steps: Step[] = [];
  const put = (s: Step) => steps.push(steps.length === 0 && !view.steps.length && view.from ? ({ ...s, from: view.from } as Step) : s);
  if (where) put({ op: "filter", where });
  const keyNames = js.map((j) => want.columns[j]);
  const columns = new Set(view.table.columns);
  const text = [p.where, ...(p.sort ?? []), ...p.columns.map((c) => c.expr)].join(" ");
  const used = [...names].filter(([, id]) => text.includes(id));
  // A key such as "month" read from "date" gets its own column first.
  const derive: Record<string, string> = {};
  const by = keys.map((f, d) => {
    if (f.expr === printName(keyNames[d])) return keyNames[d];
    const clash = columns.has(keyNames[d]);
    const name = clash ? `new ${keyNames[d]}` : keyNames[d];
    derive[name] = f.expr;
    return name;
  });
  if (Object.keys(derive).length) put({ op: "derive", set: derive });
  // Aggregates that are report columns take their names straight away.
  const label = new Map<string, string>();
  const taken = new Set(by);
  p.columns.forEach((c) => {
    const hit = used.find(([, id]) => c.expr === id);
    if (hit && !label.has(hit[1]) && !taken.has(c.name)) {
      label.set(hit[1], c.name);
      taken.add(c.name);
    }
  });
  for (const [expr, id] of used)
    if (!label.has(id)) {
      const base = expr.replace(/num\(([^()]*)\)/g, "$1").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "value";
      let name = base;
      for (let k = 2; taken.has(name) || want.columns.includes(name); k++) name = `${base}_${k}`;
      label.set(id, name);
      taken.add(name);
    }
  const say = (e: string) => e.replace(/\bzq\d+_(?![A-Za-z0-9])/g, (id) => printName(label.get(id) ?? id));
  const set = Object.fromEntries(used.map(([expr, id]) => [label.get(id)!, expr]));
  put(used.length ? { op: "summarize", by, set } : { op: "summarize", by, set: { rows: "count()" } });
  const back = Object.fromEntries(by.map((b, d) => [b, keyNames[d]]).filter(([a, b]) => a !== b));
  if (Object.keys(back).length) put({ op: "rename", map: back });
  if (p.where) put({ op: "filter", where: say(p.where) });
  const q: RowPlan = { ...p, sort: p.sort?.map(say), columns: p.columns.map((c) => ({ ...c, expr: say(c.expr) })) };
  return [...steps, ...finish(q, want, format, new Set([...keyNames, ...Object.keys(set)]))];
}
